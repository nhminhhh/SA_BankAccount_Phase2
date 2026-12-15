import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { PrismaModule } from "@src/infrastructure/prisma";
import { RedisModule } from "@src/infrastructure/redis/redis.module";
import { HealthModule } from "@src/infrastructure/health/health.module";
import { IdentityModule } from "@src/modules/identity/identity.module";
import { AccountsModule } from "@src/modules/accounts/accounts.module";
import { MoneyMovementModule } from "@src/modules/money-movement/money-movement.module";
import { AccessTokenGuard, RateLimitGuard } from "@src/common/security/guards";
import { ObservabilityModule } from "@src/common/observability";
import {
  validateEnv,
  appConfig,
  jwtConfig,
  databaseConfig,
  cacheConfig,
} from "@src/common/config";

const serviceRole = (process.env.SERVICE_ROLE ?? "all") as
  | "all"
  | "auth"
  | "core";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      load: [appConfig, jwtConfig, databaseConfig, cacheConfig],
    }),
    ObservabilityModule,
    PrismaModule,
    RedisModule,
    HealthModule,
    IdentityModule.register({ exposeHttp: serviceRole !== "core" }),
    ...(serviceRole !== "auth" ? [AccountsModule, MoneyMovementModule] : []),
  ],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AccessTokenGuard },
  ],
})
export class AppModule {}
