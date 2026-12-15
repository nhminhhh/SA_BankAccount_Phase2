import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Redis } from "ioredis";
import { LoggerService, MetricsService } from "@src/common/observability";
import {
  CACHE_OPTIONS,
  REDIS_CIRCUIT_BREAKER,
  REDIS_CLIENT,
  type CacheOptions,
} from "./redis.tokens";
import {
  createRedisCircuitBreaker,
  createRedisClient,
  resolveCacheOptions,
} from "./redis.factory";

/**
 * RedisModule — client Redis + circuit breaker dùng chung (global).
 * Không cấu hình REDIS_URL → REDIS_CLIENT = null, mọi cache tự chuyển sang pass-through.
 */
@Global()
@Module({
  providers: [
    {
      provide: CACHE_OPTIONS,
      useFactory: (config: ConfigService): CacheOptions =>
        resolveCacheOptions(config),
      inject: [ConfigService],
    },
    {
      provide: REDIS_CLIENT,
      useFactory: (options: CacheOptions, logger: LoggerService) =>
        createRedisClient(options, logger),
      inject: [CACHE_OPTIONS, LoggerService],
    },
    {
      provide: REDIS_CIRCUIT_BREAKER,
      useFactory: (
        options: CacheOptions,
        metrics: MetricsService,
        logger: LoggerService,
      ) => createRedisCircuitBreaker(options, metrics, logger),
      inject: [CACHE_OPTIONS, MetricsService, LoggerService],
    },
  ],
  exports: [CACHE_OPTIONS, REDIS_CLIENT, REDIS_CIRCUIT_BREAKER],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly client: Redis | null) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.client === null) return;
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
