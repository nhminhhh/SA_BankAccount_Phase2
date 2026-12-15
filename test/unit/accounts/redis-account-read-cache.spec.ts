import { Money } from '@src/common/domain/value-objects/money.value-object';
import { MetricsService } from '@src/common/observability/metrics.service';
import { CircuitBreaker } from '@src/common/resilience/circuit-breaker';
import type { LoggerService } from '@src/common/observability/logger.service';
import {
  ACCOUNT_CACHE_EPOCH_KEY,
  RedisAccountReadCache,
  accountCacheVersionKey,
} from '@src/modules/accounts/infrastructure/cache/redis-account-read-cache';
import type { AccountPage } from '@src/modules/accounts/application/ports/account.repository.port';
import { FakeRedis } from '../../helpers/fake-redis';
import { makeAccount } from '../../helpers/fake-account-repository';

describe('RedisAccountReadCache', () => {
  let redis: FakeRedis;
  let breaker: CircuitBreaker;
  let metrics: MetricsService;
  let logger: jest.Mocked<Pick<LoggerService, 'warn' | 'log'>>;
  let cache: RedisAccountReadCache;
  let clock: number;

  const userA = 'user-A';
  const userB = 'user-B';
  const account = makeAccount({
    id: '550e8400-e29b-41d4-a716-446655440010',
    userId: userA,
    currentBalance: Money.fromString('1000'),
  });

  async function cacheCount(operation: string, result: string): Promise<number> {
    const metric = await metrics.cacheOperations.get();
    return (
      metric.values.find(
        (v) => v.labels.operation === operation && v.labels.result === result,
      )?.value ?? 0
    );
  }

  function build(ttlSeconds = 30, failureThreshold = 3) {
    clock = 0;
    breaker = new CircuitBreaker({
      name: 'redis',
      failureThreshold,
      resetTimeoutMs: 1000,
      callTimeoutMs: 0,
      now: () => clock,
    });
    cache = new RedisAccountReadCache(
      redis,
      breaker,
      { ttlSeconds },
      metrics,
      logger as unknown as LoggerService,
    );
  }

  beforeEach(() => {
    redis = new FakeRedis();
    metrics = new MetricsService();
    logger = { warn: jest.fn(), log: jest.fn() };
    build();
  });

  it('từ chối ttlSeconds không hợp lệ', () => {
    expect(
      () => new RedisAccountReadCache(redis, breaker, { ttlSeconds: 0 }, metrics, logger as unknown as LoggerService),
    ).toThrow('ttlSeconds');
  });

  describe('getOrLoadAccount', () => {
    it('miss → gọi loader, lưu cache với TTL; lần sau hit không chạm loader', async () => {
      const loader = jest.fn().mockResolvedValue(account);

      const first = await cache.getOrLoadAccount(userA, account.id, loader);
      const second = await cache.getOrLoadAccount(userA, account.id, loader);

      expect(loader).toHaveBeenCalledTimes(1);
      expect(first).toEqual(account);
      expect(second).toEqual(account);
      // Money/Date được khôi phục đúng kiểu, không phải chuỗi thô.
      expect(second!.currentBalance.equals(Money.fromString('1000'))).toBe(true);
      expect(second!.createdAt).toBeInstanceOf(Date);

      const [key] = redis.keys(/:detail:/);
      expect(key).toBe(`bank:accounts:e0:u:${userA}:v0:detail:${account.id}`);
      expect(redis.ttlSeconds(key)).toBe(30);
      expect(await cacheCount('read', 'miss')).toBe(1);
      expect(await cacheCount('read', 'hit')).toBe(1);
      expect(await cacheCount('write', 'ok')).toBe(1);
    });

    it('KHÔNG cache kết quả null (không tồn tại / không thuộc user)', async () => {
      const loader = jest.fn().mockResolvedValue(null);
      await expect(cache.getOrLoadAccount(userA, 'x', loader)).resolves.toBeNull();
      await expect(cache.getOrLoadAccount(userA, 'x', loader)).resolves.toBeNull();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(redis.calls).not.toContain('set');
    });

    it('cache phân vùng theo user: entry của A không bao giờ trả cho B', async () => {
      await cache.getOrLoadAccount(userA, account.id, async () => account);
      const loaderB = jest.fn().mockResolvedValue(null);

      await expect(cache.getOrLoadAccount(userB, account.id, loaderB)).resolves.toBeNull();
      expect(loaderB).toHaveBeenCalledTimes(1);
    });

    it('entry hết TTL → miss và đọc lại DB', async () => {
      const loader = jest.fn().mockResolvedValue(account);
      await cache.getOrLoadAccount(userA, account.id, loader);
      redis.now = 30_000;
      await cache.getOrLoadAccount(userA, account.id, loader);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('entry hỏng (JSON sai/lệch schema) bị bỏ qua như miss, không trả dữ liệu méo', async () => {
      const key = `bank:accounts:e0:u:${userA}:v0:detail:${account.id}`;
      await redis.set(key, '{"id":1', 'EX', 30);
      const loader = jest.fn().mockResolvedValue(account);

      await expect(cache.getOrLoadAccount(userA, account.id, loader)).resolves.toEqual(account);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalled();
    });

    it('lỗi của loader (DB) được ném nguyên vẹn, không bị cache che đi', async () => {
      const dbError = new Error('db down');
      await expect(
        cache.getOrLoadAccount(userA, account.id, () => Promise.reject(dbError)),
      ).rejects.toBe(dbError);
    });
  });

  describe('getOrLoadList', () => {
    const page: AccountPage = { items: [account], total: 1 };

    it('key theo status/page/limit; khác tham số → entry khác', async () => {
      const loader = jest.fn().mockResolvedValue(page);
      await cache.getOrLoadList(userA, { page: 1, limit: 20 }, loader);
      await cache.getOrLoadList(userA, { page: 1, limit: 20 }, loader);
      await cache.getOrLoadList(userA, { status: 'ACTIVE', page: 1, limit: 20 }, loader);
      await cache.getOrLoadList(userA, { page: 2, limit: 20 }, loader);

      expect(loader).toHaveBeenCalledTimes(3);
      expect(redis.keys(/:list:/).sort()).toEqual([
        `bank:accounts:e0:u:${userA}:v0:list:ACTIVE:1:20`,
        `bank:accounts:e0:u:${userA}:v0:list:ALL:1:20`,
        `bank:accounts:e0:u:${userA}:v0:list:ALL:2:20`,
      ]);
    });

    it('cache cả trang rỗng (total=0) và khôi phục đúng', async () => {
      const loader = jest.fn().mockResolvedValue({ items: [], total: 0 });
      await cache.getOrLoadList(userA, { page: 1, limit: 20 }, loader);
      await expect(cache.getOrLoadList(userA, { page: 1, limit: 20 }, loader)).resolves.toEqual({ items: [], total: 0 });
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });

  describe('invalidateOwners', () => {
    it('INCR version của user → mọi entry cũ (detail + list) không còn được đọc', async () => {
      const detailLoader = jest.fn().mockResolvedValue(account);
      const listLoader = jest.fn().mockResolvedValue({ items: [account], total: 1 });
      await cache.getOrLoadAccount(userA, account.id, detailLoader);
      await cache.getOrLoadList(userA, { page: 1, limit: 20 }, listLoader);

      await cache.invalidateOwners([userA]);

      await cache.getOrLoadAccount(userA, account.id, detailLoader);
      await cache.getOrLoadList(userA, { page: 1, limit: 20 }, listLoader);
      expect(detailLoader).toHaveBeenCalledTimes(2);
      expect(listLoader).toHaveBeenCalledTimes(2);
      expect(redis.keys(/:v1:detail:/)).toHaveLength(1);
      expect(await cacheCount('invalidate', 'ok')).toBe(1);
    });

    it('chỉ ảnh hưởng user được invalidate', async () => {
      const loaderB = jest.fn().mockResolvedValue(makeAccount({ userId: userB }));
      await cache.getOrLoadAccount(userB, 'acc-b', loaderB);
      await cache.invalidateOwners([userA]);
      await cache.getOrLoadAccount(userB, 'acc-b', loaderB);
      expect(loaderB).toHaveBeenCalledTimes(1);
    });

    it('khử trùng lặp user, bỏ giá trị rỗng; version key có TTL dài hơn data TTL', async () => {
      await cache.invalidateOwners([userA, userA, '', userB]);
      expect(await redis.get(accountCacheVersionKey(userA))).toBe('1');
      expect(await redis.get(accountCacheVersionKey(userB))).toBe('1');
      expect(redis.ttlSeconds(accountCacheVersionKey(userA))).toBe(24 * 60 * 60);
    });

    it('danh sách rỗng → không gọi Redis', async () => {
      await cache.invalidateOwners([]);
      expect(redis.calls).toHaveLength(0);
    });

    it('race kinh điển: đọc DB cũ xen giữa commit+invalidate KHÔNG làm bẩn cache mới', async () => {
      const stale = makeAccount({ id: account.id, userId: userA, currentBalance: Money.fromString('1000') });
      const fresh = makeAccount({ id: account.id, userId: userA, currentBalance: Money.fromString('900') });

      // Reader chậm: đã lấy version (v0) và đọc DB TRƯỚC commit, nhưng ghi cache SAU invalidate.
      let releaseSlowRead!: () => void;
      const slowRead = cache.getOrLoadAccount(userA, account.id, () =>
        new Promise((resolve) => { releaseSlowRead = () => resolve(stale); }),
      );
      await new Promise((r) => setImmediate(r));

      await cache.invalidateOwners([userA]); // giao dịch rút 100 vừa commit
      releaseSlowRead();
      await expect(slowRead).resolves.toEqual(stale);

      const loader = jest.fn().mockResolvedValue(fresh);
      const afterWrite = await cache.getOrLoadAccount(userA, account.id, loader);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(afterWrite!.currentBalance.toDecimalString()).toBe('900');
    });
  });

  describe('khi Redis lỗi (fallback + circuit breaker)', () => {
    it('đọc lỗi → fallback loader (DB), request vẫn thành công', async () => {
      redis.mode = 'fail';
      const loader = jest.fn().mockResolvedValue(account);
      await expect(cache.getOrLoadAccount(userA, account.id, loader)).resolves.toEqual(account);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(await cacheCount('read', 'error')).toBe(1);
      expect(redis.calls).not.toContain('set');
    });

    it('ghi cache lỗi không làm request lỗi', async () => {
      redis.mode = 'fail';
      redis.failOnly = new Set(['set']);
      await expect(cache.getOrLoadAccount(userA, account.id, async () => account)).resolves.toEqual(account);
      expect(await cacheCount('write', 'error')).toBe(1);
    });

    it('lỗi liên tiếp mở breaker → các request sau bỏ qua Redis hoàn toàn (bypass)', async () => {
      redis.mode = 'fail';
      const loader = jest.fn().mockResolvedValue(account);
      for (let i = 0; i < 3; i += 1) {
        await cache.getOrLoadAccount(userA, account.id, loader);
      }
      expect(breaker.state).toBe('OPEN');
      const callsBefore = redis.calls.length;

      await expect(cache.getOrLoadAccount(userA, account.id, loader)).resolves.toEqual(account);
      expect(redis.calls.length).toBe(callsBefore);
      expect(await cacheCount('read', 'bypass')).toBe(1);
    });

    it('breaker tự phục hồi: Redis sống lại → cache hoạt động lại sau resetTimeout', async () => {
      redis.mode = 'fail';
      const loader = jest.fn().mockResolvedValue(account);
      for (let i = 0; i < 3; i += 1) await cache.getOrLoadAccount(userA, account.id, loader);
      redis.mode = 'ok';
      clock = 1000;

      await cache.getOrLoadAccount(userA, account.id, loader); // probe + miss + set
      await cache.getOrLoadAccount(userA, account.id, loader); // hit
      expect(breaker.state).toBe('CLOSED');
      expect(loader).toHaveBeenCalledTimes(4);
    });

    it('invalidate lỗi KHÔNG ném lỗi (tiền đã commit) và bật bypass tới khi flush epoch được', async () => {
      const loader = jest.fn().mockResolvedValue(account);
      await cache.getOrLoadAccount(userA, account.id, loader); // cache v0 (số dư cũ)

      redis.mode = 'fail';
      redis.failOnly = new Set(['exec', 'incr']);
      await expect(cache.invalidateOwners([userA])).resolves.toBeUndefined();
      expect(await cacheCount('invalidate', 'error')).toBe(1);
      expect(logger.warn).toHaveBeenCalled();

      // Chưa flush được → không đọc entry cũ, đi thẳng DB.
      await cache.getOrLoadAccount(userA, account.id, loader);
      expect(loader).toHaveBeenCalledTimes(2);
      expect(redis.calls.filter((c) => c === 'mget')).toHaveLength(1);

      // Redis hồi phục → INCR epoch toàn cục rồi mới dùng cache lại; entry cũ (e0) không còn đọc tới.
      redis.mode = 'ok';
      clock = 1000;
      await cache.getOrLoadAccount(userA, account.id, loader);
      expect(await redis.get(ACCOUNT_CACHE_EPOCH_KEY)).toBe('1');
      expect(loader).toHaveBeenCalledTimes(3);
      await cache.getOrLoadAccount(userA, account.id, loader);
      expect(loader).toHaveBeenCalledTimes(3);
    });

    it('MULTI bị Redis trả lỗi từng lệnh cũng được coi là invalidate thất bại', async () => {
      const failing = new FakeRedis();
      failing.multi = () => {
        const tx = {
          incr: () => tx,
          expire: () => tx,
          exec: async () => [[new Error('WRONGTYPE'), null]] as [Error | null, unknown][],
        };
        return tx;
      };
      const c = new RedisAccountReadCache(failing, breaker, { ttlSeconds: 30 }, metrics, logger as unknown as LoggerService);
      await c.invalidateOwners([userA]);
      expect(await cacheCount('invalidate', 'error')).toBe(1);
    });
  });
});
