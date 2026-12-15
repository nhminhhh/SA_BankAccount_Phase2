import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { PrismaModule } from "@src/infrastructure/prisma";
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
      load: [appConfig, jwtConfig, databaseConfig],
    }),
    ObservabilityModule,
    PrismaModule,
    IdentityModule.register({ exposeHttp: serviceRole !== "core" }),
    ...(serviceRole !== "auth" ? [AccountsModule, MoneyMovementModule] : []),
  ],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: AccessTokenGuard },
  ],
})
export class AppModule {}
