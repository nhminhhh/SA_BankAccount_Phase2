import type { LoggerService } from '@src/common/observability/logger.service';
import type {
  CacheResult,
  MetricsService,
} from '@src/common/observability/metrics.service';
import {
  CircuitOpenError,
  type CircuitBreaker,
} from '@src/common/resilience/circuit-breaker';
import type { RedisCommands } from '@src/infrastructure/redis/redis.tokens';

import type { AccountPage } from '../../application/ports/account.repository.port';
import type {
  AccountListCacheKey,
  AccountReadCachePort,
} from '../../application/ports/account-read-cache.port';
import type { BankAccount } from '../../domain/entities/bank-account.entity';
import {
  decodeAccount,
  decodePage,
  encodeAccount,
  encodePage,
} from './account-cache.codec';

const CACHE_NAME = 'accounts';
const PREFIX = 'bank:accounts';

/** Bộ đếm toàn cục: tăng lên = vô hiệu hoá TOÀN BỘ cache accounts (xem pendingGlobalFlush). */
export const ACCOUNT_CACHE_EPOCH_KEY = `${PREFIX}:epoch`;

export function accountCacheVersionKey(userId: string): string {
  return `${PREFIX}:ver:${userId}`;
}

export function accountCacheDataKey(
  epoch: string,
  userId: string,
  version: string,
  suffix: string,
): string {
  return `${PREFIX}:e${epoch}:u:${userId}:v${version}:${suffix}`;
}

/** Version key phải sống lâu hơn data key rất nhiều (xem giải thích ở class). */
const MIN_VERSION_TTL_SECONDS = 24 * 60 * 60;

export interface RedisAccountReadCacheOptions {
  readonly ttlSeconds: number;
}

type Lookup<T> =
  | { kind: 'hit'; value: T }
  | { kind: 'miss'; key: string }
  | { kind: 'bypass' };

/**
 * Cache-aside cho query side của accounts (GET /accounts, GET /accounts/:id) trên Redis.
 *
 * ── Invalidate bằng VERSIONED KEY thay vì DEL ──────────────────────────────────────────
 * Mỗi user có bộ đếm `ver:{userId}`; mọi key dữ liệu của user đó chứa version hiện tại:
 *     bank:accounts:e{epoch}:u:{userId}:v{version}:detail:{accountId}
 *     bank:accounts:e{epoch}:u:{userId}:v{version}:list:{status}:{page}:{limit}
 * Sau khi transaction ghi COMMIT, chỉ cần `INCR ver:{userId}` → mọi entry cũ (detail + mọi trang
 * list) lập tức không còn được đọc tới, rồi tự hết hạn theo TTL. Không cần SCAN/DEL theo pattern.
 *
 * Cách này cũng chặn race kinh điển của cache-aside: request đọc lấy version TRƯỚC khi đọc DB và
 * ghi cache dưới đúng version đó. Nếu một giao dịch commit + INCR xen vào giữa, dữ liệu cũ bị ghi
 * dưới version CŨ → không ai đọc tới nữa (thay vì đè lên cache mới như DEL-then-set).
 *
 * ── Khi Redis lỗi ─────────────────────────────────────────────────────────────────────
 * - Mọi lệnh đi qua CircuitBreaker; lỗi/timeout/breaker OPEN → đọc thẳng DB (fallback), không lỗi request.
 * - Nếu INVALIDATE thất bại (tiền đã commit nhưng không INCR được), cache có thể giữ số dư cũ.
 *   Khi đó bật `pendingGlobalFlush`: process này BỎ QUA cache cho tới khi INCR được `epoch`
 *   toàn cục — đổi epoch làm mất hiệu lực toàn bộ cache accounts của mọi instance.
 */
export class RedisAccountReadCache implements AccountReadCachePort {
  private pendingGlobalFlush = false;
  private readonly versionTtlSeconds: number;

  constructor(
    private readonly redis: RedisCommands,
    private readonly breaker: CircuitBreaker,
    private readonly options: RedisAccountReadCacheOptions,
    private readonly metrics: MetricsService,
    private readonly logger: LoggerService,
  ) {
    if (!Number.isInteger(options.ttlSeconds) || options.ttlSeconds < 1) {
      throw new Error('ttlSeconds must be a positive integer');
    }
    this.versionTtlSeconds = Math.max(
      MIN_VERSION_TTL_SECONDS,
      options.ttlSeconds * 10,
    );
  }

  getOrLoadAccount(
    userId: string,
    accountId: string,
    loader: () => Promise<BankAccount | null>,
  ): Promise<BankAccount | null> {
    return this.getOrLoad(
      userId,
      `detail:${accountId}`,
      loader,
      (account) => (account === null ? undefined : encodeAccount(account)),
      decodeAccount,
    );
  }

  getOrLoadList(
    userId: string,
    key: AccountListCacheKey,
    loader: () => Promise<AccountPage>,
  ): Promise<AccountPage> {
    return this.getOrLoad(
      userId,
      `list:${key.status ?? 'ALL'}:${key.page}:${key.limit}`,
      loader,
      encodePage,
      decodePage,
    );
  }

  async invalidateOwners(userIds: readonly string[]): Promise<void> {
    const owners = [
      ...new Set(userIds.filter((id) => typeof id === 'string' && id !== '')),
    ];
    if (owners.length === 0) return;

    try {
      const results = await this.breaker.execute(() => {
        const tx = this.redis.multi();
        for (const owner of owners) {
          const key = accountCacheVersionKey(owner);
          tx.incr(key).expire(key, this.versionTtlSeconds);
        }
        return tx.exec();
      });
      if (results === null || results.some(([error]) => error !== null)) {
        throw new Error('Redis MULTI for cache invalidation was not applied');
      }
      this.record('invalidate', 'ok');
    } catch (error) {
      this.pendingGlobalFlush = true;
      this.record('invalidate', error instanceof CircuitOpenError ? 'bypass' : 'error');
      this.logger.warn(
        `Account cache invalidation failed; bypassing cache until a global flush succeeds: ${describe(error)}`,
        RedisAccountReadCache.name,
      );
    }
  }

  private async getOrLoad<T>(
    userId: string,
    suffix: string,
    loader: () => Promise<T>,
    encode: (value: T) => string | undefined,
    decode: (raw: string) => T | undefined,
  ): Promise<T> {
    const lookup = await this.lookup(userId, suffix, decode);
    if (lookup.kind === 'hit') return lookup.value;

    // Lỗi DB của loader được ném nguyên vẹn — cache không che lỗi của nguồn dữ liệu chính.
    const value = await loader();

    if (lookup.kind === 'miss') {
      const encoded = encode(value);
      if (encoded !== undefined) {
        await this.write(lookup.key, encoded);
      }
    }
    return value;
  }

  private async lookup<T>(
    userId: string,
    suffix: string,
    decode: (raw: string) => T | undefined,
  ): Promise<Lookup<T>> {
    if (!(await this.ensureGlobalFlush())) {
      this.record('read', 'bypass');
      return { kind: 'bypass' };
    }

    try {
      const [epoch, version] = await this.breaker.execute(() =>
        this.redis.mget(ACCOUNT_CACHE_EPOCH_KEY, accountCacheVersionKey(userId)),
      );
      const key = accountCacheDataKey(epoch ?? '0', userId, version ?? '0', suffix);
      const raw = await this.breaker.execute(() => this.redis.get(key));

      if (raw !== null) {
        const value = decode(raw);
        if (value !== undefined) {
          this.record('read', 'hit');
          return { kind: 'hit', value };
        }
        this.logger.warn(
          `Discarding malformed account cache entry ${key}`,
          RedisAccountReadCache.name,
        );
      }
      this.record('read', 'miss');
      return { kind: 'miss', key };
    } catch (error) {
      this.record('read', error instanceof CircuitOpenError ? 'bypass' : 'error');
      return { kind: 'bypass' };
    }
  }

  private async write(key: string, value: string): Promise<void> {
    try {
      await this.breaker.execute(() =>
        this.redis.set(key, value, 'EX', this.options.ttlSeconds),
      );
      this.record('write', 'ok');
    } catch (error) {
      this.record('write', error instanceof CircuitOpenError ? 'bypass' : 'error');
    }
  }

  /** true = được phép dùng cache; false = đang chờ flush toàn cục và flush vẫn chưa được. */
  private async ensureGlobalFlush(): Promise<boolean> {
    if (!this.pendingGlobalFlush) return true;
    try {
      await this.breaker.execute(() => this.redis.incr(ACCOUNT_CACHE_EPOCH_KEY));
      this.pendingGlobalFlush = false;
      this.logger.warn(
        'Account cache epoch bumped after a failed invalidation; cache re-enabled',
        RedisAccountReadCache.name,
      );
      return true;
    } catch {
      return false;
    }
  }

  private record(
    operation: 'read' | 'write' | 'invalidate',
    result: CacheResult,
  ): void {
    this.metrics.recordCache(CACHE_NAME, operation, result);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
