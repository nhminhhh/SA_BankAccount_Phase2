import type {
  RedisCommands,
  RedisTransaction,
} from '@src/infrastructure/redis/redis.tokens';

/**
 * Redis giả trong bộ nhớ cho unit test: đủ các lệnh app dùng (GET/MGET/SET EX/INCR/MULTI),
 * có TTL theo đồng hồ giả, và có thể bật chế độ lỗi/treo để kiểm thử fallback + circuit breaker.
 */
export class FakeRedis implements RedisCommands {
  readonly store = new Map<string, { value: string; expiresAt: number | null }>();
  readonly calls: string[] = [];
  /** 'ok' | 'fail' (reject ngay) | 'hang' (không bao giờ trả lời). */
  mode: 'ok' | 'fail' | 'hang' = 'ok';
  /** Lỗi chỉ áp dụng cho các lệnh có tên trong set này (rỗng = mọi lệnh). */
  failOnly = new Set<string>();
  now = 0;

  private gate<T>(command: string, run: () => T): Promise<T> {
    this.calls.push(command);
    const affected = this.failOnly.size === 0 || this.failOnly.has(command);
    if (affected && this.mode === 'fail') {
      return Promise.reject(new Error(`redis ${command} failed`));
    }
    if (affected && this.mode === 'hang') {
      return new Promise<T>(() => undefined);
    }
    return Promise.resolve(run());
  }

  private read(key: string): string | null {
    const entry = this.store.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= this.now) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  private incrSync(key: string): number {
    const current = this.read(key);
    const next = (current === null ? 0 : Number(current)) + 1;
    const expiresAt = this.store.get(key)?.expiresAt ?? null;
    this.store.set(key, { value: String(next), expiresAt });
    return next;
  }

  private expireSync(key: string, seconds: number): number {
    const entry = this.store.get(key);
    if (entry === undefined) return 0;
    entry.expiresAt = this.now + seconds * 1000;
    return 1;
  }

  ttlSeconds(key: string): number | null {
    const entry = this.store.get(key);
    if (entry === undefined || entry.expiresAt === null) return null;
    return (entry.expiresAt - this.now) / 1000;
  }

  keys(pattern: RegExp): string[] {
    return [...this.store.keys()].filter((key) => pattern.test(key) && this.read(key) !== null);
  }

  get(key: string): Promise<string | null> {
    return this.gate('get', () => this.read(key));
  }

  mget(...keys: string[]): Promise<(string | null)[]> {
    return this.gate('mget', () => keys.map((key) => this.read(key)));
  }

  set(key: string, value: string, _mode: 'EX', seconds: number): Promise<unknown> {
    return this.gate('set', () => {
      this.store.set(key, { value, expiresAt: this.now + seconds * 1000 });
      return 'OK';
    });
  }

  incr(key: string): Promise<number> {
    return this.gate('incr', () => this.incrSync(key));
  }

  ping(): Promise<string> {
    return this.gate('ping', () => 'PONG');
  }

  multi(): RedisTransaction {
    const queued: Array<() => unknown> = [];
    const tx: RedisTransaction = {
      incr: (key: string) => {
        queued.push(() => this.incrSync(key));
        return tx;
      },
      expire: (key: string, seconds: number) => {
        queued.push(() => this.expireSync(key, seconds));
        return tx;
      },
      exec: () =>
        this.gate('exec', () =>
          queued.map((run): [Error | null, unknown] => [null, run()]),
        ),
    };
    return tx;
  }
}
