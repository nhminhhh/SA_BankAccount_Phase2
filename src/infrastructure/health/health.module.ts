import { Inject, Module, type OnModuleDestroy } from "@nestjs/common";
import type { Redis } from "ioredis";
import type { CircuitBreaker } from "@src/common/resilience/circuit-breaker";
import { PrismaService } from "@src/infrastructure/prisma/prisma.service";
import {
  REDIS_CIRCUIT_BREAKER,
  REDIS_CLIENT,
} from "@src/infrastructure/redis/redis.tokens";
import { HealthController } from "./health.controller";
import { HealthService } from "./health.service";

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: HealthService,
      useFactory: (
        prisma: PrismaService,
        redis: Redis | null,
        breaker: CircuitBreaker,
      ) =>
        new HealthService(
          { ping: () => prisma.ping() },
          redis,
          redis === null ? null : breaker,
        ),
      inject: [PrismaService, REDIS_CLIENT, REDIS_CIRCUIT_BREAKER],
    },
  ],
})
export class HealthModule implements OnModuleDestroy {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  /**
   * app.close() (SIGTERM) chạy onModuleDestroy của mọi module TRƯỚC khi đóng HTTP server.
   * Bật cờ ngay ở bước này để readiness trả 503 "shutting_down" trong lúc kết nối DB/Redis
   * đang được đóng → load balancer ngừng gửi request mới vào instance sắp tắt.
   */
  onModuleDestroy(): void {
    this.health.markShuttingDown();
  }
}
