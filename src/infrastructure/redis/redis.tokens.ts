/** ioredis client, hoặc `null` khi REDIS_URL không được cấu hình (cache tắt). */
export const REDIS_CLIENT = Symbol("REDIS_CLIENT");

/** Circuit breaker dùng chung cho MỌI lời gọi Redis trong process. */
export const REDIS_CIRCUIT_BREAKER = Symbol("REDIS_CIRCUIT_BREAKER");

/** Tuỳ chọn cache đã resolve từ ConfigService (namespace "cache"). */
export const CACHE_OPTIONS = Symbol("CACHE_OPTIONS");

export interface CacheOptions {
  readonly enabled: boolean;
  readonly redisUrl?: string;
  readonly ttlSeconds: number;
  readonly commandTimeoutMs: number;
  readonly breakerFailureThreshold: number;
  readonly breakerResetTimeoutMs: number;
}

/**
 * Tập lệnh Redis tối thiểu mà app dùng. Code nghiệp vụ phụ thuộc vào interface này
 * thay vì cả class ioredis → unit test dùng fake trong bộ nhớ, không cần Redis thật.
 */
export interface RedisCommands {
  get(key: string): Promise<string | null>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  incr(key: string): Promise<number>;
  ping(): Promise<string>;
  multi(): RedisTransaction;
}

export interface RedisTransaction {
  incr(key: string): RedisTransaction;
  expire(key: string, seconds: number): RedisTransaction;
  exec(): Promise<[Error | null, unknown][] | null>;
}
