// src/modules/identity/identity.module.ts
import { DynamicModule, Module } from "@nestjs/common";
import { TOKEN_SERVICE, type TokenServicePort } from "@src/common/security/ports";
import { AuthController } from "./presentation/http/auth.controller";
import { RegisterUserUseCase } from "./application/use-cases/register-user.use-case";
import { LoginUseCase } from "./application/use-cases/login.use-case";
import { RefreshTokenUseCase } from "./application/use-cases/refresh-token.use-case";
import { LogoutUseCase } from "./application/use-cases/logout.use-case";
import { USER_REPOSITORY, type UserRepositoryPort } from "./application/ports/user.repository.port";
import { PASSWORD_HASHER, type PasswordHasherPort } from "./application/ports/password-hasher.port";
import {
  REFRESH_TOKEN_REPOSITORY,
  type RefreshTokenRepositoryPort,
} from "./application/ports/refresh-token.repository.port";
import { PrismaUserRepository } from "./infrastructure/persistence/prisma-user.repository";
import { PrismaRefreshTokenRepository } from "./infrastructure/persistence/prisma-refresh-token.repository";
import { BcryptPasswordHasher } from "./infrastructure/security/bcrypt-password-hasher";
import { JwtTokenService } from "./infrastructure/security/jwt-token.service";

export interface IdentityModuleOptions {
  exposeHttp?: boolean;
}

@Module({
  // PrismaModule la @Global() nen khong can import lai o day.
  controllers: [AuthController],
  providers: [
    {
      provide: RegisterUserUseCase,
      useFactory: (repository: UserRepositoryPort, hasher: PasswordHasherPort) =>
        new RegisterUserUseCase(repository, hasher),
      inject: [USER_REPOSITORY, PASSWORD_HASHER],
    },
    {
      provide: LoginUseCase,
      useFactory: (
        repository: UserRepositoryPort,
        hasher: PasswordHasherPort,
        tokens: TokenServicePort,
        refreshTokens: RefreshTokenRepositoryPort,
      ) => new LoginUseCase(repository, hasher, tokens, refreshTokens),
      inject: [
        USER_REPOSITORY,
        PASSWORD_HASHER,
        TOKEN_SERVICE,
        REFRESH_TOKEN_REPOSITORY,
      ],
    },
    {
      provide: RefreshTokenUseCase,
      useFactory: (
        refreshTokens: RefreshTokenRepositoryPort,
        tokens: TokenServicePort,
      ) => new RefreshTokenUseCase(refreshTokens, tokens),
      inject: [REFRESH_TOKEN_REPOSITORY, TOKEN_SERVICE],
    },
    {
      provide: LogoutUseCase,
      useFactory: (refreshTokens: RefreshTokenRepositoryPort) =>
        new LogoutUseCase(refreshTokens),
      inject: [REFRESH_TOKEN_REPOSITORY],
    },
    { provide: USER_REPOSITORY, useClass: PrismaUserRepository },
    {
      provide: REFRESH_TOKEN_REPOSITORY,
      useClass: PrismaRefreshTokenRepository,
    },
    { provide: PASSWORD_HASHER, useClass: BcryptPasswordHasher },
    JwtTokenService,
    { provide: TOKEN_SERVICE, useExisting: JwtTokenService },
  ],
  // export TOKEN_SERVICE de AccessTokenGuard (dang ky global o app.module.ts) inject duoc
  exports: [TOKEN_SERVICE],
})
export class IdentityModule {
  static register(options: IdentityModuleOptions = {}): DynamicModule {
    const exposeHttp = options.exposeHttp ?? true;
    return {
      module: IdentityModule,
      controllers: exposeHttp ? [AuthController] : [],
    };
  }
}
