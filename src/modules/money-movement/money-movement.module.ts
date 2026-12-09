import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { LoggerService } from "@src/common/observability";
import { PrismaModule } from "@src/infrastructure/prisma/prisma.module";
import { PrismaService } from "@src/infrastructure/prisma/prisma.service";
import { TransactionController } from "./presentation/http/transactions.controller";
import { TransfersController } from "./presentation/http/transfers.controller";
import { DepositMoneyUseCase } from "./application/use-cases/deposit-money.use-case";
import { WithdrawMoneyUseCase } from "./application/use-cases/withdraw-money.use-case";
import { TransferMoneyUseCase } from "./application/use-cases/transfer-money.use-case";
import { GetTransactionHistoryUseCase } from "./application/use-cases/get-transaction-history.use-case";
import { UNIT_OF_WORK, UnitOfWorkPort } from "./application/ports/unit-of-work.port";
import { WRITE_QUEUE, WriteQueuePort } from "./application/ports/write-queue.port";
import { TRANSACTION_QUERY, TransactionQueryPort } from "./application/ports/transaction-query.port";
import { InProcessPartitionedWriteQueue } from "./infrastructure/concurrency/in-process-partitioned-write-queue";
import { PrismaUnitOfWork } from "./infrastructure/persistence/prisma-unit-of-work";
import { PrismaTransactionQuery } from "./infrastructure/persistence/prisma-transaction-query";

@Module({
  imports: [PrismaModule],
  controllers: [
    TransactionController,
    TransfersController,
  ],
  providers: [
    {
      provide: WRITE_QUEUE,
      useFactory: (config: ConfigService) =>
        new InProcessPartitionedWriteQueue({
          enabled: config.get<boolean>("database.writeQueueEnabled") ?? true,
          maxDepthPerAccount: config.get<number>("database.writeQueueMaxDepth") ?? 200,
          acquireTimeoutMs: config.get<number>("database.writeQueueTimeoutMs") ?? 15000,
        }),
      inject: [ConfigService],
    },
    {
      provide: UNIT_OF_WORK,
      useFactory: (
        prisma: PrismaService,
        writeQueue: WriteQueuePort,
        config: ConfigService,
        logger: LoggerService,
      ) =>
        new PrismaUnitOfWork(
          prisma,
          writeQueue,
          {
            lockTimeoutMs: config.get<number>("database.lockTimeoutMs") ?? 5000,
            retryMaxAttempts: config.get<number>("database.retryMaxAttempts") ?? 3,
            retryBaseDelayMs: config.get<number>("database.retryBaseDelayMs") ?? 50,
            retryMaxDelayMs: config.get<number>("database.retryMaxDelayMs") ?? 500,
          },
          logger,
        ),
      inject: [PrismaService, WRITE_QUEUE, ConfigService, LoggerService],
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
