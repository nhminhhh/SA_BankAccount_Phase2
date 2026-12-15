import { Global, Injectable, Module, OnModuleInit } from "@nestjs/common";
import { MetricsService } from "@src/common/observability/metrics.service";
import { PrismaService } from "./prisma.service";

/** Nối số liệu pool của PrismaService vào MetricsService (gauge db_pool_*). */
@Injectable()
export class PrismaPoolMetrics implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: MetricsService,
  ) {}

  onModuleInit(): void {
    this.metrics.setDbPoolStatsProvider(() => this.prisma.getPoolStats());
  }
}

@Global()
@Module({
  providers: [PrismaService, PrismaPoolMetrics],
  exports: [PrismaService],
})
export class PrismaModule {}
