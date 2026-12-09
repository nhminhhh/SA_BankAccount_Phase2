import {
  mapTransactionRecord,
  mapTransferRecord,
  PrismaUnitOfWork,
} from '@src/modules/money-movement/infrastructure/persistence/prisma-unit-of-work';
import { WriteQueuePort } from '@src/modules/money-movement/application/ports/write-queue.port';
import { DepositMoneyUseCase } from '@src/modules/money-movement/application/use-cases/deposit-money.use-case';
import { WithdrawMoneyUseCase } from '@src/modules/money-movement/application/use-cases/withdraw-money.use-case';
import { TransferMoneyUseCase } from '@src/modules/money-movement/application/use-cases/transfer-money.use-case';
import type { LoggerService } from '@src/common/observability';
import type { PrismaService } from '@src/infrastructure/prisma';

function fakeDecimal(value: string) {
  return {
    toString: () => value,
  };
}

describe('PrismaUnitOfWork & explicit mappers', () => {
  describe('mapTransactionRecord()', () => {
    it('chuyển Decimal thành string tường minh và giữ nguyên idempotency fields', () => {
      const createdAt = new Date('2026-12-08T10:00:00.000Z');
      const mapped = mapTransactionRecord({
        id: 'tx-1',
        accountId: 'acc-1',
        transferId: null,
        transactionType: 'CREDIT',
        referenceType: 'CASH_DEPOSIT',
        amount: fakeDecimal('250000'),
        balanceAfter: fakeDecimal('750000'),
        status: 'COMPLETED',
        description: 'Cash in',
        idempotencyKey: 'tx-key-000000000001',
        requestHash: 'a'.repeat(64),
        createdAt,
      } as unknown as Parameters<typeof mapTransactionRecord>[0]);

      expect(mapped).toEqual({
        id: 'tx-1',
        accountId: 'acc-1',
        transferId: null,
        transactionType: 'CREDIT',
        referenceType: 'CASH_DEPOSIT',
        amount: '250000',
        balanceAfter: '750000',
        status: 'COMPLETED',
        description: 'Cash in',
        idempotencyKey: 'tx-key-000000000001',
        requestHash: 'a'.repeat(64),
        createdAt,
      });
      expect(typeof mapped.amount).toBe('string');
      expect(typeof mapped.balanceAfter).toBe('string');
    });
  });

  describe('mapTransferRecord()', () => {
    it('chuyển Decimal thành string tường minh và map requestHash', () => {
      const createdAt = new Date('2026-12-08T10:00:00.000Z');
      const mapped = mapTransferRecord({
        id: 'tf-1',
        sourceAccountId: 'acc-1',
        destinationAccountId: 'acc-2',
        initiatedByUserId: 'user-1',
        amount: fakeDecimal('150000'),
        description: null,
        idempotencyKey: 'tf-key-000000000001',
        requestHash: 'b'.repeat(64),
        status: 'COMPLETED',
        createdAt,
      } as unknown as Parameters<typeof mapTransferRecord>[0]);

      expect(mapped).toEqual({
        id: 'tf-1',
        sourceAccountId: 'acc-1',
        destinationAccountId: 'acc-2',
        initiatedByUserId: 'user-1',
        amount: '150000',
        description: null,
        idempotencyKey: 'tf-key-000000000001',
        requestHash: 'b'.repeat(64),
        status: 'COMPLETED',
        createdAt,
      });
      expect(typeof mapped.amount).toBe('string');
    });
  });

  describe('PrismaUnitOfWork context operations', () => {
    it('findAccountIdByNumber trả về id hoặc null', async () => {
      const findUnique = jest
        .fn()
        .mockResolvedValueOnce({ id: 'acc-2' })
        .mockResolvedValueOnce(null);

      const prisma = {
        bankAccount: { findUnique },
      } as unknown as PrismaService;

      const uow = new PrismaUnitOfWork(prisma);
      await expect(uow.findAccountIdByNumber('100000012345')).resolves.toBe('acc-2');
      await expect(uow.findAccountIdByNumber('999999999999')).resolves.toBeNull();
    });

    it('map đầy đủ transaction và transfer create/find trong $transaction', async () => {
      const createdAt = new Date('2026-12-08T10:00:00.000Z');
      const txMock = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        bankAccount: {
          findUnique: jest.fn(),
          update: jest.fn(),
        },
        financialTransaction: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'tx-1',
            accountId: 'acc-1',
            transferId: null,
            transactionType: 'DEBIT',
            referenceType: 'CASH_WITHDRAWAL',
            amount: fakeDecimal('50000'),
            balanceAfter: fakeDecimal('50000'),
            status: 'COMPLETED',
            description: null,
            idempotencyKey: 'idem-tx-1234567890',
            requestHash: 'c'.repeat(64),
            createdAt,
          }),
          create: jest.fn().mockResolvedValue({
            id: 'tx-2',
            accountId: 'acc-1',
            transferId: null,
            transactionType: 'CREDIT',
            referenceType: 'CASH_DEPOSIT',
            amount: fakeDecimal('100000'),
            balanceAfter: fakeDecimal('150000'),
            status: 'COMPLETED',
            description: 'Topup',
            idempotencyKey: 'idem-tx-2234567890',
            requestHash: 'd'.repeat(64),
            createdAt,
          }),
        },
        transfer: {
          findUnique: jest.fn(),
          create: jest.fn().mockResolvedValue({
            id: 'tf-1',
            sourceAccountId: 'acc-1',
            destinationAccountId: 'acc-2',
            initiatedByUserId: 'user-1',
            amount: fakeDecimal('100000'),
            description: null,
            idempotencyKey: 'idem-tf-1234567890',
            requestHash: 'e'.repeat(64),
            status: 'COMPLETED',
            createdAt,
          }),
        },
      };

      const prisma = {
        $transaction: jest.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
      } as unknown as PrismaService;

      const uow = new PrismaUnitOfWork(prisma);
      await uow.execute(async (ctx) => {
        const foundTx = await ctx.transactions.findByAccountAndIdempotencyKey(
          'acc-1',
          'idem-tx-1234567890',
        );
        expect(foundTx?.amount).toBe('50000');
        expect(typeof foundTx?.amount).toBe('string');

        const createdTx = await ctx.transactions.create({
          accountId: 'acc-1',
          transactionType: 'CREDIT',
          referenceType: 'CASH_DEPOSIT',
          amount: '100000',
          balanceAfter: '150000',
          description: 'Topup',
          idempotencyKey: 'idem-tx-2234567890',
          requestHash: 'd'.repeat(64),
        });
        expect(createdTx.balanceAfter).toBe('150000');
        expect(typeof createdTx.balanceAfter).toBe('string');

        const createdTf = await ctx.transfers.create({
          sourceAccountId: 'acc-1',
          destinationAccountId: 'acc-2',
          initiatedByUserId: 'user-1',
          amount: '100000',
          idempotencyKey: 'idem-tf-1234567890',
          requestHash: 'e'.repeat(64),
        });
        expect(createdTf.amount).toBe('100000');
        expect(createdTf.requestHash).toBe('e'.repeat(64));
      });
    });

    it('thiết lập set_config lock_timeout trong $transaction khi lockTimeoutMs > 0 và bỏ qua khi = 0', async () => {
      const queryRawWithTimeout = jest.fn().mockResolvedValue([]);
      const prismaWithTimeout = {
        $transaction: jest.fn(async (fn: (tx: { $queryRaw: typeof queryRawWithTimeout }) => Promise<unknown>) =>
          fn({ $queryRaw: queryRawWithTimeout }),
        ),
      } as unknown as PrismaService;

      const uowWithTimeout = new PrismaUnitOfWork(prismaWithTimeout, undefined, {
        lockTimeoutMs: 3500,
      });
      await uowWithTimeout.execute(async () => 'done');
      expect(queryRawWithTimeout).toHaveBeenCalledTimes(1);

      const queryRawNoTimeout = jest.fn().mockResolvedValue([]);
      const prismaNoTimeout = {
        $transaction: jest.fn(async (fn: (tx: { $queryRaw: typeof queryRawNoTimeout }) => Promise<unknown>) =>
          fn({ $queryRaw: queryRawNoTimeout }),
        ),
      } as unknown as PrismaService;

      const uowNoTimeout = new PrismaUnitOfWork(prismaNoTimeout, undefined, {
        lockTimeoutMs: 0,
      });
      await uowNoTimeout.execute(async () => 'done');
      expect(queryRawNoTimeout).not.toHaveBeenCalled();
    });

    it('retry khi gặp lỗi DB thoáng qua, ghi log warn, và bọc ngoài bằng writeQueue.enqueue', async () => {
      const enqueueCalls: Array<readonly string[]> = [];
      const writeQueue: WriteQueuePort = {
        enqueue: jest.fn(async (partitionKeys, task) => {
          enqueueCalls.push(partitionKeys);
          return task();
        }),
      };

      const logger = {
        warn: jest.fn(),
      } as unknown as LoggerService;

      let txAttempts = 0;
      const prisma = {
        $transaction: jest.fn(async (fn: (tx: { $queryRaw: jest.Mock }) => Promise<unknown>) => {
          txAttempts += 1;
          if (txAttempts === 1) {
            throw { code: '40P01' };
          }
          return fn({ $queryRaw: jest.fn().mockResolvedValue([]) });
        }),
      } as unknown as PrismaService;

      const uow = new PrismaUnitOfWork(
        prisma,
        writeQueue,
        { lockTimeoutMs: 5000, retryMaxAttempts: 3, retryBaseDelayMs: 1, retryMaxDelayMs: 5 },
        logger,
      );

      const result = await uow.execute(async () => 'ok', {
        partitionKeys: ['acc-1'],
      });

      expect(result).toBe('ok');
      expect(enqueueCalls).toEqual([['acc-1']]);
      expect(writeQueue.enqueue).toHaveBeenCalledTimes(1);
      expect(txAttempts).toBe(2);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'db_transient_retry',
          attempt: 1,
          code: '40P01',
        }),
        PrismaUnitOfWork.name,
      );
    });

    it('Deposit, Withdraw và Transfer use cases truyền đúng partitionKeys xuống UnitOfWorkPort', async () => {
      const executeCalls: Array<readonly string[] | undefined> = [];
      const uowStub = {
        findAccountIdByNumber: jest.fn().mockResolvedValue('acc-dest'),
        execute: jest.fn(async (work, options) => {
          executeCalls.push(options?.partitionKeys);
          return work({
            accounts: {
              lockForUpdate: jest.fn(async (id: string) => ({
                id,
                userId: 'user-1',
                currentBalance: '500000',
                status: 'ACTIVE' as const,
              })),
              findByAccountNumber: jest.fn(async () => ({
                id: 'acc-dest',
                userId: 'user-2',
                currentBalance: '0',
                status: 'ACTIVE' as const,
                accountNumber: '100000012345',
              })),
              updateBalance: jest.fn(),
            },
            transactions: {
              findByAccountAndIdempotencyKey: jest.fn().mockResolvedValue(null),
              create: jest.fn(async (input) => ({
                ...input,
                id: 'tx-1',
                transferId: input.transferId ?? null,
                description: input.description ?? null,
                idempotencyKey: input.idempotencyKey ?? null,
                requestHash: input.requestHash ?? null,
                status: 'COMPLETED',
                createdAt: new Date(),
              })),
            },
            transfers: {
              findBySourceAndIdempotencyKey: jest.fn().mockResolvedValue(null),
              create: jest.fn(async (input) => ({
                ...input,
                id: 'tf-1',
                description: input.description ?? null,
                status: 'COMPLETED',
                createdAt: new Date(),
              })),
            },
          });
        }),
      };

      await new DepositMoneyUseCase(uowStub).execute({
        accountId: 'acc-src',
        userId: 'user-1',
        amount: '1000',
      });
      await new WithdrawMoneyUseCase(uowStub).execute({
        accountId: 'acc-src',
        userId: 'user-1',
        amount: '1000',
      });
      await new TransferMoneyUseCase(uowStub).execute({
        sourceAccountId: 'acc-src',
        destinationAccountNumber: '100000012345',
        initiatedByUserId: 'user-1',
        amount: '1000',
        idempotencyKey: 'tf-partition-key-001',
      });

      expect(executeCalls).toEqual([
        ['acc-src'],
        ['acc-src'],
        ['acc-src', 'acc-dest'],
      ]);
    });
  });
});
