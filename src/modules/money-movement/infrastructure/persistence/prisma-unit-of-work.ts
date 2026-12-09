import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type FinancialTransaction as PrismaFinancialTransaction,
  type Transfer as PrismaTransfer,
} from "@prisma/client";
import { LoggerService } from "@src/common/observability";
import { PrismaService } from "@src/infrastructure/prisma";
import {
  AccountSnapshot,
  CreateTransactionEntryInput,
  CreateTransferInput,
  MoneyMovementTransactionContext,
  TransactionEntryRecord,
  TransferRecord,
  UnitOfWorkExecuteOptions,
  UnitOfWorkPort,
} from "../../application/ports/unit-of-work.port";
import { WriteQueuePort } from "../../application/ports/write-queue.port";
import { extractDbErrorCode, withTransientDbRetry } from "./transient-db-retry";

export interface PrismaUnitOfWorkOptions {
  lockTimeoutMs?: number;
  retryMaxAttempts?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
}

type PrismaTx = Prisma.TransactionClient;

interface RawAccountLockRow {
  id: string;
  userId: string;
  currentBalance: string;
  status: "ACTIVE" | "CLOSED";
}

export function mapTransactionRecord(
  record: PrismaFinancialTransaction,
): TransactionEntryRecord {
  return {
    id: record.id,
    accountId: record.accountId,
    transferId: record.transferId,
    transactionType: record.transactionType,
    referenceType: record.referenceType,
    amount: record.amount.toString(),
    balanceAfter: record.balanceAfter.toString(),
    status: record.status,
    description: record.description,
    idempotencyKey: record.idempotencyKey,
    requestHash: record.requestHash,
    createdAt: record.createdAt,
  };
}

export function mapTransferRecord(record: PrismaTransfer): TransferRecord {
  return {
    id: record.id,
    sourceAccountId: record.sourceAccountId,
    destinationAccountId: record.destinationAccountId,
    initiatedByUserId: record.initiatedByUserId,
    amount: record.amount.toString(),
    description: record.description,
    idempotencyKey: record.idempotencyKey,
    requestHash: record.requestHash,
    status: record.status,
    createdAt: record.createdAt,
  };
}

@Injectable()
export class PrismaUnitOfWork implements UnitOfWorkPort {
  private readonly lockTimeoutMs: number;
  private readonly retryMaxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly writeQueue?: WriteQueuePort,
    options: PrismaUnitOfWorkOptions = {},
    private readonly logger?: LoggerService,
  ) {
    this.lockTimeoutMs = options.lockTimeoutMs ?? 5000;
    this.retryMaxAttempts = options.retryMaxAttempts ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 50;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 500;
  }

  async findAccountIdByNumber(accountNumber: string): Promise<string | null> {
    const account = await this.prisma.bankAccount.findUnique({
      where: { accountNumber },
      select: { id: true },
    });
    return account?.id ?? null;
  }

  async execute<T>(
    work: (ctx: MoneyMovementTransactionContext) => Promise<T>,
    options?: UnitOfWorkExecuteOptions,
  ): Promise<T> {
    const runWithRetry = () =>
      withTransientDbRetry(
        () =>
          this.prisma.$transaction(async (tx) => {
            if (this.lockTimeoutMs > 0) {
              await tx.$queryRaw(
                Prisma.sql`SELECT set_config('lock_timeout', ${`${this.lockTimeoutMs}ms`}, true)`,
              );
            }
            const ctx = this.buildContext(tx);
            return work(ctx);
          }),
        {
          maxAttempts: this.retryMaxAttempts,
          baseDelayMs: this.retryBaseDelayMs,
          maxDelayMs: this.retryMaxDelayMs,
          onRetry: (attempt, delayMs, error) => {
            this.logger?.warn(
              {
                event: "db_transient_retry",
                attempt,
                delayMs,
                code: extractDbErrorCode(error),
              },
              PrismaUnitOfWork.name,
            );
          },
        },
      );

    if (this.writeQueue && options?.partitionKeys?.length) {
      return this.writeQueue.enqueue(options.partitionKeys, runWithRetry);
    }

    return runWithRetry();
  }

  private buildContext(tx: PrismaTx): MoneyMovementTransactionContext {
    return {
      accounts: {
        lockForUpdate: async (
          accountId: string,
        ): Promise<AccountSnapshot | null> => {
          const rows = await tx.$queryRaw<RawAccountLockRow[]>(
            Prisma.sql`
              SELECT  
                id,
                user_id AS "userId",
                current_balance::text AS "currentBalance",
                status  
              FROM bank_accounts
              WHERE id = ${accountId}
              FOR UPDATE
            `,
          );
          return rows[0] ?? null;
        },

        findByAccountNumber: async (
          accountNumber: string,
        ): Promise<AccountSnapshot | null> => {
          const acc = await tx.bankAccount.findUnique({
            where: { accountNumber },
            select: {
              id: true,
              userId: true,
              currentBalance: true,
              status: true,
              accountNumber: true,
            },
          });
          if (!acc) return null;
          return {
            id: acc.id,
            userId: acc.userId,
            currentBalance: acc.currentBalance.toString(),
            status: acc.status,
            accountNumber: acc.accountNumber,
          };
        },

        updateBalance: async (
          accountId: string,
          newBalance: string,
        ): Promise<void> => {
          await tx.bankAccount.update({
            where: { id: accountId },
            data: { currentBalance: newBalance },
          });
        },
      },

      transactions: {
        findByAccountAndIdempotencyKey: async (
          accountId: string,
          idempotencyKey: string,
        ): Promise<TransactionEntryRecord | null> => {
          const record = await tx.financialTransaction.findUnique({
            where: {
              uq_transaction_idempotency: {
                accountId,
                idempotencyKey,
              },
            },
          });
          return record ? mapTransactionRecord(record) : null;
        },

        create: async (
          input: CreateTransactionEntryInput,
        ): Promise<TransactionEntryRecord> => {
          const record = await tx.financialTransaction.create({
            data: {
              accountId: input.accountId,
              transferId: input.transferId ?? null,
              transactionType: input.transactionType,
              referenceType: input.referenceType,
              amount: input.amount,
              balanceAfter: input.balanceAfter,
              description: input.description ?? null,
              idempotencyKey: input.idempotencyKey ?? null,
              requestHash: input.requestHash ?? null,
            },
          });
          return mapTransactionRecord(record);
        },
      },

      transfers: {
        findBySourceAndIdempotencyKey: async (
          sourceAccountId: string,
          idempotencyKey: string,
        ): Promise<TransferRecord | null> => {
          const record = await tx.transfer.findUnique({
            where: {
              uq_transfer_idempotency: {
                sourceAccountId,
                idempotencyKey,
              },
            },
          });
          return record ? mapTransferRecord(record) : null;
        },

        create: async (input: CreateTransferInput): Promise<TransferRecord> => {
          const record = await tx.transfer.create({
            data: {
              sourceAccountId: input.sourceAccountId,
              destinationAccountId: input.destinationAccountId,
              initiatedByUserId: input.initiatedByUserId,
              amount: input.amount,
              description: input.description ?? null,
              idempotencyKey: input.idempotencyKey,
              requestHash: input.requestHash,
            },
          });
          return mapTransferRecord(record);
        },
      },
    };
  }
}
