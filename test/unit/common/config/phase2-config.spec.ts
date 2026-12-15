import { validateEnv } from '@src/common/config/env.schema';
import cacheConfig from '@src/common/config/cache.config';
import databaseConfig, { DEFAULT_DATABASE_POOL } from '@src/common/config/database.config';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
};

describe('validateEnv — biến Phase 2', () => {
  it('không khai báo gì → hợp lệ (cache tắt, pool mặc định)', () => {
    const result = validateEnv(base);
    expect(result.REDIS_URL).toBeUndefined();
    expect(result.DB_POOL_MAX).toBeUndefined();
  });

  it('chuỗi rỗng được coi như không khai báo (không bị ép thành 0)', () => {
    expect(() => validateEnv({ ...base, DB_POOL_MAX: '', REDIS_URL: '', CACHE_TTL_SECONDS: ' ', LOG_FORMAT: '' })).not.toThrow();
  });

  it('nhận giá trị hợp lệ và convert sang number', () => {
    const result = validateEnv({
      ...base,
      DB_POOL_MAX: '25',
      DB_POOL_IDLE_TIMEOUT_MS: '30000',
      DB_POOL_CONNECTION_TIMEOUT_MS: '2000',
      REDIS_URL: 'redis://redis:6379/0',
      CACHE_TTL_SECONDS: '60',
      REDIS_COMMAND_TIMEOUT_MS: '100',
      CACHE_BREAKER_FAILURE_THRESHOLD: '3',
      CACHE_BREAKER_RESET_TIMEOUT_MS: '5000',
      LOG_FORMAT: 'json',
    });
    expect(result.DB_POOL_MAX).toBe(25);
    expect(result.CACHE_TTL_SECONDS).toBe(60);
    expect(result.REDIS_URL).toBe('redis://redis:6379/0');
    expect(result.LOG_FORMAT).toBe('json');
  });

  it('chấp nhận rediss:// (TLS)', () => {
    expect(() => validateEnv({ ...base, REDIS_URL: 'rediss://user:pw@cache.example:6380' })).not.toThrow();
  });

  it.each([
    ['DB_POOL_MAX', '0'],
    ['DB_POOL_MAX', '201'],
    ['DB_POOL_MAX', 'abc'],
    ['DB_POOL_MAX', '2.5'],
    ['DB_POOL_IDLE_TIMEOUT_MS', '10'],
    ['DB_POOL_CONNECTION_TIMEOUT_MS', '99999999'],
    ['REDIS_URL', 'http://redis:6379'],
    ['REDIS_URL', 'redis://'],
    ['CACHE_TTL_SECONDS', '0'],
    ['CACHE_TTL_SECONDS', '3601'],
    ['REDIS_COMMAND_TIMEOUT_MS', '5'],
    ['CACHE_BREAKER_FAILURE_THRESHOLD', '0'],
    ['CACHE_BREAKER_RESET_TIMEOUT_MS', '50'],
    ['LOG_FORMAT', 'xml'],
  ])('fail-fast khi %s=%s', (key, value) => {
    expect(() => validateEnv({ ...base, [key]: value })).toThrow(new RegExp(`Invalid environment variables[\\s\\S]*${key}`));
  });
});

describe('config factories', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('cache.config: mặc định khi env trống; REDIS_URL rỗng = tắt cache', () => {
    for (const key of ['REDIS_URL', 'CACHE_TTL_SECONDS', 'REDIS_COMMAND_TIMEOUT_MS', 'CACHE_BREAKER_FAILURE_THRESHOLD', 'CACHE_BREAKER_RESET_TIMEOUT_MS']) {
      delete process.env[key];
    }
    process.env.REDIS_URL = '  ';
    expect(cacheConfig()).toEqual({
      redisUrl: undefined,
      ttlSeconds: 30,
      commandTimeoutMs: 200,
      breakerFailureThreshold: 5,
      breakerResetTimeoutMs: 10000,
    });
  });

  it('cache.config: đọc giá trị từ env', () => {
    Object.assign(process.env, {
      REDIS_URL: 'redis://r:6379', CACHE_TTL_SECONDS: '5', REDIS_COMMAND_TIMEOUT_MS: '50',
      CACHE_BREAKER_FAILURE_THRESHOLD: '2', CACHE_BREAKER_RESET_TIMEOUT_MS: '1000',
    });
    expect(cacheConfig()).toEqual({
      redisUrl: 'redis://r:6379', ttlSeconds: 5, commandTimeoutMs: 50,
      breakerFailureThreshold: 2, breakerResetTimeoutMs: 1000,
    });
  });

  it('database.config: pool mặc định và ghi đè từ env', () => {
    delete process.env.DB_POOL_MAX;
    delete process.env.DB_POOL_IDLE_TIMEOUT_MS;
    process.env.DB_POOL_CONNECTION_TIMEOUT_MS = '';
    expect(databaseConfig().pool).toEqual(DEFAULT_DATABASE_POOL);

    process.env.DB_POOL_MAX = '40';
    expect(databaseConfig().pool.max).toBe(40);
  });
});
