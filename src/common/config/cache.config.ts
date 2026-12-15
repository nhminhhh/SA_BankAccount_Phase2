import { registerAs } from "@nestjs/config";

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : fallback;
}

/**
 * Cấu hình read cache (Redis) + circuit breaker bảo vệ Redis.
 * REDIS_URL để trống → cache TẮT, app đọc thẳng PostgreSQL như Pha 1.
 * Giá trị đã được validate trong env.schema.ts.
 */
export default registerAs("cache", () => ({
  redisUrl: process.env.REDIS_URL?.trim() || undefined,
  ttlSeconds: intFromEnv("CACHE_TTL_SECONDS", 30),
  commandTimeoutMs: intFromEnv("REDIS_COMMAND_TIMEOUT_MS", 200),
  breakerFailureThreshold: intFromEnv("CACHE_BREAKER_FAILURE_THRESHOLD", 5),
  breakerResetTimeoutMs: intFromEnv("CACHE_BREAKER_RESET_TIMEOUT_MS", 10000),
}));
