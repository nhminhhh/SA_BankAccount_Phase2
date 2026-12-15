import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { LoggerService } from "@src/common/observability";
import type { DbPoolStats } from "@src/common/observability/metrics.service";
import {
  DEFAULT_DATABASE_POOL,
  type DatabasePoolConfig,
} from "@src/common/config/database.config";

/**
 * Đọc cấu hình pool từ ConfigService (namespace "database.pool"), thiếu field nào thì dùng mặc định.
 * Chấp nhận ConfigService chỉ có getOrThrow (các integration test tự dựng config giả).
 */
export function resolveDatabasePoolConfig(
  configService: Pick<ConfigService, "getOrThrow"> & Partial<Pick<ConfigService, "get">>,
): DatabasePoolConfig {
  const configured =
    typeof configService.get === "function"
      ? configService.get<Partial<DatabasePoolConfig>>("database.pool")
      : undefined;
  return {
    max: configured?.max ?? DEFAULT_DATABASE_POOL.max,
    idleTimeoutMillis:
      configured?.idleTimeoutMillis ?? DEFAULT_DATABASE_POOL.idleTimeoutMillis,
    connectionTimeoutMillis:
      configured?.connectionTimeoutMillis ??
      DEFAULT_DATABASE_POOL.connectionTimeoutMillis,
  };
}

/**
 * PrismaService
 *
 * Bọc PrismaClient, gắn lifecycle hook với NestJS module lifecycle:
 * - OnModuleInit: $connect() khi app khởi động (fail-fast nếu DB không sẵn sàng)
 * - OnModuleDestroy: $disconnect() khi app shutdown (cần app.enableShutdownHooks()
 *   trong main.ts để hook này thực sự được gọi khi nhận SIGTERM, ví dụ docker compose down)
 *
 * Không chứa transaction helper, không chứa middleware query logging.
 * Việc bọc prisma.$transaction() thuộc về UnitOfWorkPort/PrismaUnitOfWork
 * ở modules/money-movement — KHÔNG đặt ở đây (xem db.md mục 3.4 và mục 9).
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  /** Pool `pg` do app tự tạo để cấu hình được giới hạn và đọc số liệu cho /metrics. */
  private readonly pool: Pool;
  private readonly poolConfig: DatabasePoolConfig;

  constructor(
    configService: ConfigService,
    private readonly logger: LoggerService,
  ) {
    const connectionString = configService.getOrThrow<string>("database.url");
    const poolConfig = resolveDatabasePoolConfig(configService);
    // Pool có giới hạn rõ ràng thay vì mặc định ngầm của pg:
    // - max: trần connection/process → bảo vệ max_connections của PostgreSQL khi scale nhiều instance.
    // - connectionTimeoutMillis: pool cạn thì fail-fast, không treo request vô hạn.
    // - idleTimeoutMillis: trả connection rảnh về cho DB.
    const pool = new Pool({ connectionString, ...poolConfig });
    // disposeExternalPool: $disconnect() (onModuleDestroy) sẽ gọi pool.end().
    const adapter = new PrismaPg(pool, { disposeExternalPool: true });

    super({ adapter });
    this.pool = pool;
    this.poolConfig = poolConfig;
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log("Database connection established", PrismaService.name);
    } catch (error) {
      this.logger.error(
        "Failed to establish database connection",
        error instanceof Error ? error.stack : undefined,
        PrismaService.name,
      );
      // Re-throw để app crash ngay lúc startup thay vì chạy "trông như bình thường"
      // với kết nối DB hỏng — đúng nguyên tắc fail-fast.
      throw error;
    }
  }

  //   async onModuleDestroy(): Promise<void> {
  //     await this.$disconnect();
  //     this.logger.log("Database connection closed", PrismaService.name);
  //   }
  // }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.$disconnect();
      this.logger.log("Database connection closed", PrismaService.name);
    } catch (error) {
      this.logger.error(
        "Error during database disconnection",
        error instanceof Error ? error.stack : undefined,
        PrismaService.name,
      );
      // KHÔNG re-throw ở đây — app đang shutdown rồi, crash thêm không có ích
    }
  }

  /** Readiness probe: một round-trip tối thiểu tới PostgreSQL. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  /** Số liệu pool cho Prometheus (db_pool_*). */
  getPoolStats(): DbPoolStats {
    return {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
      max: this.poolConfig.max,
    };
  }
}
