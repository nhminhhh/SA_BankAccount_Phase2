import type { ConfigService } from '@nestjs/config';
import { MetricsService } from '@src/common/observability/metrics.service';
import type { LoggerService } from '@src/common/observability/logger.service';
import {
  createRedisCircuitBreaker,
  createRedisClient,
  resolveCacheOptions,
} from '@src/infrastructure/redis/redis.factory';

const config = (value: unknown) => ({ get: jest.fn(() => value) }) as unknown as ConfigService;
const logger = () => ({ log: jest.fn(), warn: jest.fn() }) as unknown as jest.Mocked<LoggerService>;

describe('resolveCacheOptions', () => {
  it('không có REDIS_URL → enabled=false + mặc định', () => {
    expect(resolveCacheOptions(config(undefined))).toEqual({
      enabled: false, redisUrl: undefined, ttlSeconds: 30, commandTimeoutMs: 200,
      breakerFailureThreshold: 5, breakerResetTimeoutMs: 10000,
    });
  });

  it('có REDIS_URL → enabled=true, giữ cấu hình', () => {
    const options = resolveCacheOptions(config({ redisUrl: ' redis://r:6379 ', ttlSeconds: 5 }));
    expect(options).toMatchObject({ enabled: true, redisUrl: 'redis://r:6379', ttlSeconds: 5, commandTimeoutMs: 200 });
  });
});

describe('createRedisClient', () => {
  it('cache tắt → null, không tạo kết nối', () => {
    const log = logger();
    expect(createRedisClient(resolveCacheOptions(config(undefined)), log)).toBeNull();
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining('disabled'), 'RedisModule');
  });

  it('cấu hình fail-fast: không offline queue, không retry trong request, có commandTimeout; lỗi kết nối không crash process', async () => {
    const log = logger();
    const client = createRedisClient(
      resolveCacheOptions(config({ redisUrl: 'redis://127.0.0.1:1', commandTimeoutMs: 123 })),
      log,
    )!;
    try {
      expect(client.options.enableOfflineQueue).toBe(false);
      expect(client.options.maxRetriesPerRequest).toBe(0);
      expect(client.options.commandTimeout).toBe(123);
      expect(client.listenerCount('error')).toBeGreaterThan(0);

      // Không có kết nối → lệnh bị từ chối ngay (không treo chờ hàng đợi).
      await expect(client.get('k')).rejects.toThrow();

      client.emit('error', new Error('ECONNREFUSED'));
      client.emit('error', new Error('ECONNREFUSED'));
      // Chỉ log khi đổi trạng thái, không spam theo từng lần reconnect.
      expect(log.warn).toHaveBeenCalledTimes(1);
    } finally {
      client.disconnect();
    }
  });
});

describe('createRedisCircuitBreaker', () => {
  it('đẩy trạng thái breaker sang metrics và log khi OPEN', async () => {
    const metrics = new MetricsService();
    const log = logger();
    const breaker = createRedisCircuitBreaker(
      { enabled: true, ttlSeconds: 30, commandTimeoutMs: 0, breakerFailureThreshold: 1, breakerResetTimeoutMs: 1000 },
      metrics,
      log,
    );
    expect(await metrics.render()).toContain('circuit_breaker_state{breaker="redis"} 0');

    await expect(breaker.execute(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(breaker.state).toBe('OPEN');
    expect(await metrics.render()).toContain('circuit_breaker_state{breaker="redis"} 2');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('CLOSED -> OPEN'), 'CircuitBreaker');
  });
});
