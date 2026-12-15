import { Redis } from "ioredis";
import type { ConfigService } from "@nestjs/config";
import type { LoggerService } from "@src/common/observability/logger.service";
import type { MetricsService } from "@src/common/observability/metrics.service";
import { CircuitBreaker } from "@src/common/resilience/circuit-breaker";
import type { CacheOptions } from "./redis.tokens";

const DEFAULTS = {
  ttlSeconds: 30,
  commandTimeoutMs: 200,
  breakerFailureThreshold: 5,
  breakerResetTimeoutMs: 10_000,
};

export function resolveCacheOptions(config: ConfigService): CacheOptions {
  const raw = config.get<Partial<CacheOptions>>("cache") ?? {};
  const redisUrl = raw.redisUrl?.trim() || undefined;
  return {
    enabled: redisUrl !== undefined,
    redisUrl,
    ttlSeconds: raw.ttlSeconds ?? DEFAULTS.ttlSeconds,
    commandTimeoutMs: raw.commandTimeoutMs ?? DEFAULTS.commandTimeoutMs,
    breakerFailureThreshold:
      raw.breakerFailureThreshold ?? DEFAULTS.breakerFailureThreshold,
    breakerResetTimeoutMs:
      raw.breakerResetTimeoutMs ?? DEFAULTS.breakerResetTimeoutMs,
  };
}

/**
 * Tạo ioredis client cho read cache. Redis là phụ thuộc TUỲ CHỌN nên client được cấu hình
 * để KHÔNG BAO GIỜ làm treo/sập app:
 * - enableOfflineQueue=false: mất kết nối → lệnh lỗi ngay (breaker đếm lỗi) thay vì xếp hàng.
 * - maxRetriesPerRequest=0 + commandTimeout: không retry trong request của người dùng.
 * - retryStrategy: vẫn tự kết nối lại ở nền (backoff tối đa 2s) để cache tự phục hồi.
 * - Lắng nghe "error": EventEmitter không có listener sẽ ném lỗi làm crash process.
 */
export function createRedisClient(
  options: CacheOptions,
  logger: LoggerService,
): Redis | null {
  if (!options.enabled || options.redisUrl === undefined) {
    logger.log("REDIS_URL not set — read cache disabled", "RedisModule");
    return null;
  }

  const client = new Redis(options.redisUrl, {
    lazyConnect: false,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: options.commandTimeoutMs,
    connectTimeout: 2_000,
    retryStrategy: (attempt: number) => Math.min(attempt * 200, 2_000),
  });

  let healthy: boolean | undefined;
  client.on("ready", () => {
    if (healthy !== true) logger.log("Redis connection ready", "RedisModule");
    healthy = true;
  });
  client.on("error", (error: Error) => {
    // Chỉ log khi chuyển trạng thái để Redis chết không xả log theo từng lần reconnect.
    if (healthy !== false) {
      logger.warn(`Redis unavailable: ${error.message}`, "RedisModule");
    }
    healthy = false;
  });

  return client;
}

export function createRedisCircuitBreaker(
  options: CacheOptions,
  metrics: MetricsService,
  logger: LoggerService,
): CircuitBreaker {
  const breaker = new CircuitBreaker({
    name: "redis",
    failureThreshold: options.breakerFailureThreshold,
    resetTimeoutMs: options.breakerResetTimeoutMs,
    callTimeoutMs: options.commandTimeoutMs,
    onStateChange: (state, previous) => {
      metrics.recordCircuitTransition("redis", state);
      const message = `Circuit breaker "redis": ${previous} -> ${state}`;
      if (state === "OPEN") logger.warn(message, "CircuitBreaker");
      else logger.log(message, "CircuitBreaker");
    },
  });
  metrics.setCircuitState("redis", breaker.state);
  return breaker;
}
