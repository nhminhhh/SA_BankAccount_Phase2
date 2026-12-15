import { Module } from "@nestjs/common";
import { PrismaModule } from "@src/infrastructure/prisma/prisma.module";
import { LoggerService } from "@src/common/observability";
import { AccountsModule } from "@src/modules/accounts/accounts.module";
import {
  ACCOUNT_READ_CACHE,
  type AccountReadCachePort,
} from "@src/modules/accounts/application/ports/account-read-cache.port";
import { TransactionController } from "./presentation/http/transactions.controller";
import { TransfersController } from "./presentation/http/transfers.controller";
import { DepositMoneyUseCase } from "./application/use-cases/deposit-money.use-case";
import { WithdrawMoneyUseCase } from "./application/use-cases/withdraw-money.use-case";
import { TransferMoneyUseCase } from "./application/use-cases/transfer-money.use-case";
import { GetTransactionHistoryUseCase } from "./application/use-cases/get-transaction-history.use-case";
import { UNIT_OF_WORK, UnitOfWorkPort } from "./application/ports/unit-of-work.port";
import { TRANSACTION_QUERY, TransactionQueryPort } from "./application/ports/transaction-query.port";
import { PrismaUnitOfWork } from "./infrastructure/persistence/prisma-unit-of-work";
import { PrismaTransactionQuery } from "./infrastructure/persistence/prisma-transaction-query";
import { CacheInvalidatingUnitOfWork } from "./infrastructure/cache/cache-invalidating-unit-of-work";
import {
  ACCOUNT_READ_MODEL_INVALIDATOR,
  type AccountReadModelInvalidatorPort,
} from "./application/ports/account-read-model.port";

@Module({
  imports: [PrismaModule, AccountsModule],
  controllers: [
    TransactionController,
    TransfersController,
  ],
  providers: [
    PrismaUnitOfWork,
    // Read model của accounts (cache GET /accounts) — money-movement chỉ thấy port invalidate.
    {
      provide: ACCOUNT_READ_MODEL_INVALIDATOR,
      useFactory: (cache: AccountReadCachePort): AccountReadModelInvalidatorPort => cache,
      inject: [ACCOUNT_READ_CACHE],
    },
    // UnitOfWork thật (Prisma) được bọc decorator: invalidate cache số dư SAU KHI commit.
    {
      provide: UNIT_OF_WORK,
      useFactory: (
        uow: PrismaUnitOfWork,
        invalidator: AccountReadModelInvalidatorPort,
        logger: LoggerService,
      ): UnitOfWorkPort => new CacheInvalidatingUnitOfWork(uow, invalidator, logger),
      inject: [PrismaUnitOfWork, ACCOUNT_READ_MODEL_INVALIDATOR, LoggerService],
    },
    {
      provide: TRANSACTION_QUERY,
      useClass: PrismaTransactionQuery,
    },
    {
      provide: DepositMoneyUseCase,
      useFactory: (uow: UnitOfWorkPort) => new DepositMoneyUseCase(uow),
      inject: [UNIT_OF_WORK],
    },
    {
      provide: WithdrawMoneyUseCase,
      useFactory: (uow: UnitOfWorkPort) => new WithdrawMoneyUseCase(uow),
      inject: [UNIT_OF_WORK],
    },
    {
      provide: TransferMoneyUseCase,
      useFactory: (uow: UnitOfWorkPort) => new TransferMoneyUseCase(uow),
      inject: [UNIT_OF_WORK],
    },
    {
      provide: GetTransactionHistoryUseCase,
      useFactory: (query: TransactionQueryPort) => new GetTransactionHistoryUseCase(query),
      inject: [TRANSACTION_QUERY],
    },
  ],
  exports: [],
})
export class MoneyMovementModule {}
