import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { LoggerService, MetricsService } from '@src/common/observability';
import type { CircuitBreaker } from '@src/common/resilience/circuit-breaker';
import {
  CACHE_OPTIONS,
  REDIS_CIRCUIT_BREAKER,
  REDIS_CLIENT,
  type CacheOptions,
} from '@src/infrastructure/redis/redis.tokens';

import {
  ACCOUNT_REPOSITORY,
  type AccountRepositoryPort,
} from './application/ports/account.repository.port';
import {
  ACCOUNTS_FACADE,
  type AccountsFacade,
} from './application/ports/accounts.facade';
import { GetAccountUseCase } from './application/use-cases/get-account.use-case';
import { ListAccountsUseCase } from './application/use-cases/list-accounts.use-case';
import { OpenAccountUseCase } from './application/use-cases/open-account.use-case';
import { AccountLookupFacade } from './infrastructure/adapters/account-lookup.facade';
import { PrismaAccountRepository } from './infrastructure/persistence/prisma-account.repository';
import { AccountsController } from './presentation/http/accounts.controller';
import { CloseAccountUseCase } from './application/use-cases/close-account.use-case';
import {
  ACCOUNT_READ_CACHE,
  PassThroughAccountReadCache,
  type AccountReadCachePort,
} from './application/ports/account-read-cache.port';
import { RedisAccountReadCache } from './infrastructure/cache/redis-account-read-cache';
import { CacheInvalidatingAccountRepository } from './infrastructure/cache/cache-invalidating-account.repository';

@Module({
  controllers: [AccountsController],
  providers: [
    PrismaAccountRepository,

    // Read cache (CQRS nhẹ): Redis nếu có REDIS_URL, ngược lại pass-through (đọc DB như cũ).
    {
      provide: ACCOUNT_READ_CACHE,
      useFactory: (
        redis: Redis | null,
        breaker: CircuitBreaker,
        options: CacheOptions,
        metrics: MetricsService,
        logger: LoggerService,
      ): AccountReadCachePort =>
        redis === null
          ? new PassThroughAccountReadCache()
          : new RedisAccountReadCache(
              redis,
              breaker,
              { ttlSeconds: options.ttlSeconds },
              metrics,
              logger,
            ),
      inject: [
        REDIS_CLIENT,
        REDIS_CIRCUIT_BREAKER,
        CACHE_OPTIONS,
        MetricsService,
        LoggerService,
      ],
    },

    // Command side: mọi lệnh ghi qua repository đều invalidate cache SAU khi commit.
    {
      provide: ACCOUNT_REPOSITORY,
      useFactory: (
        repository: PrismaAccountRepository,
        cache: AccountReadCachePort,
      ): AccountRepositoryPort =>
        new CacheInvalidatingAccountRepository(repository, cache),
      inject: [PrismaAccountRepository, ACCOUNT_READ_CACHE],
    },

    {
      provide: OpenAccountUseCase,
      useFactory: (repository: AccountRepositoryPort) =>
        new OpenAccountUseCase(repository),
      inject: [ACCOUNT_REPOSITORY],
    },
    {
      provide: ListAccountsUseCase,
      useFactory: (
        repository: AccountRepositoryPort,
        cache: AccountReadCachePort,
      ) => new ListAccountsUseCase(repository, cache),
      inject: [ACCOUNT_REPOSITORY, ACCOUNT_READ_CACHE],
    },
    {
      provide: GetAccountUseCase,
      useFactory: (
        repository: AccountRepositoryPort,
        cache: AccountReadCachePort,
      ) => new GetAccountUseCase(repository, cache),
      inject: [ACCOUNT_REPOSITORY, ACCOUNT_READ_CACHE],
    },
    {
      provide: ACCOUNTS_FACADE,
      useFactory: (repository: AccountRepositoryPort): AccountsFacade =>
        new AccountLookupFacade(repository),
      inject: [ACCOUNT_REPOSITORY],
    },
    {
      provide: CloseAccountUseCase,
      useFactory: (repository: AccountRepositoryPort) =>
        new CloseAccountUseCase(repository),
      inject: [ACCOUNT_REPOSITORY],
    },
  ],
  // ACCOUNT_READ_CACHE được export để money-movement invalidate sau khi nạp/rút/chuyển commit.
  exports: [ACCOUNTS_FACADE, ACCOUNT_READ_CACHE],
})
export class AccountsModule {}