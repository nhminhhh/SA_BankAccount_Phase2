import { ValidationError } from '@src/common/domain/errors/common.errors';
import {
  AccountClosedError,
  IdempotencyKeyConflictError,
  InsufficientFundsError,
  ServiceBusyError,
} from '@src/modules/money-movement/domain/errors';
import {
  isTransientDbError,
  withTransientDbRetry,
} from '@src/modules/money-movement/infrastructure/persistence/transient-db-retry';

describe('transient-db-retry', () => {
  describe('isTransientDbError()', () => {
    it.each([
      ['Prisma P2034', { code: 'P2034' }],
      ['Prisma P2024', { code: 'P2024' }],
      ['Prisma P2010 meta.code 55P03', { code: 'P2010', meta: { code: '55P03' } }],
      [
        'Prisma 7 driverAdapterError 40P01',
        {
          code: 'P2010',
          meta: { driverAdapterError: { cause: { originalCode: '40P01' } } },
        },
      ],
      ['PG deadlock 40P01', { code: '40P01' }],
      ['PG serialization_failure 40001', { code: '40001' }],
      ['Nested cause 55P03', { cause: { code: '55P03' } }],
    ])('nhận diện đúng lỗi thoáng qua: %s', (_label, error) => {
      expect(isTransientDbError(error)).toBe(true);
    });

    it.each([
      ['AppError InsufficientFundsError', new InsufficientFundsError()],
      ['AppError AccountClosedError', new AccountClosedError()],
      ['AppError ValidationError', new ValidationError([{ field: 'a', reason: 'b' }])],
      ['AppError IdempotencyKeyConflictError', new IdempotencyKeyConflictError()],
      ['Prisma unique constraint P2002', { code: 'P2002' }],
      ['PG unique_violation 23505', { code: '23505' }],
      ['PG check_violation 23514', { code: '23514' }],
      ['PG foreign_key_violation 23503', { code: '23503' }],
      ['Generic Error', new Error('unexpected')],
    ])('KHÔNG nhận diện là lỗi thoáng qua: %s', (_label, error) => {
      expect(isTransientDbError(error)).toBe(false);
    });
  });

  describe('withTransientDbRetry()', () => {
    it('retry khi gặp lỗi thoáng qua và thành công ở lần thử tiếp theo', async () => {
      const sleeps: number[] = [];
      const retries: Array<{ attempt: number; delayMs: number }> = [];
      let calls = 0;

      const result = await withTransientDbRetry(
        async () => {
          calls += 1;
          if (calls < 3) {
            throw Object.assign(new Error('deadlock'), { code: '40P01' });
          }
          return 'ok';
        },
        {
          maxAttempts: 3,
          baseDelayMs: 40,
          maxDelayMs: 500,
          random: () => 0.5, // factor = 0.75 -> attempt 1: 30ms, attempt 2: 60ms
          sleep: async (ms) => {
            sleeps.push(ms);
          },
          onRetry: (attempt, delayMs) => {
            retries.push({ attempt, delayMs });
          },
        },
      );

      expect(result).toBe('ok');
      expect(calls).toBe(3);
      expect(sleeps).toEqual([30, 60]);
      expect(retries).toEqual([
        { attempt: 1, delayMs: 30 },
        { attempt: 2, delayMs: 60 },
      ]);
    });

    it('ném 503 ServiceBusyError khi hết maxAttempts mà vẫn gặp lỗi thoáng qua', async () => {
      let calls = 0;
      const sleeps: number[] = [];

      await expect(
        withTransientDbRetry(
          async () => {
            calls += 1;
            throw { code: 'P2034' };
          },
          {
            maxAttempts: 3,
            baseDelayMs: 100,
            maxDelayMs: 150,
            random: () => 1, // capped at maxDelayMs = 150
            sleep: async (ms) => {
              sleeps.push(ms);
            },
          },
        ),
      ).rejects.toThrow(ServiceBusyError);

      expect(calls).toBe(3);
      expect(sleeps).toEqual([100, 150]);
    });

    it('ném lại ngay lập tức (1 lần gọi) đối với lỗi nghiệp vụ và lỗi ràng buộc dữ liệu', async () => {
      const domainError = new InsufficientFundsError();
      let domainCalls = 0;

      await expect(
        withTransientDbRetry(async () => {
          domainCalls += 1;
          throw domainError;
        }),
      ).rejects.toBe(domainError);
      expect(domainCalls).toBe(1);

      const uniqueError = { code: 'P2002' };
      let dbCalls = 0;
      await expect(
        withTransientDbRetry(async () => {
          dbCalls += 1;
          throw uniqueError;
        }),
      ).rejects.toBe(uniqueError);
      expect(dbCalls).toBe(1);
    });
  });
});
