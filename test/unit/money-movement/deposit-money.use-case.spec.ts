import { describe, beforeEach, it, expect } from '@jest/globals';
import { FakeUnitOfWork } from '../../helpers/fakes/fake-unit-of-work';
import { DepositMoneyUseCase } from '@src/modules/money-movement/application/use-cases/deposit-money.use-case';
import { WithdrawMoneyUseCase } from '@src/modules/money-movement/application/use-cases/withdraw-money.use-case';
import {
  AccountNotFoundError,
  AccountClosedError,
  IdempotencyKeyConflictError,
} from '@src/modules/money-movement/domain/errors';
import { ValidationError } from '@src/common/domain/errors/common.errors';

describe('DepositMoneyUseCase (Unit Tests)', () => {
  let fakeUnitOfWork: FakeUnitOfWork;
  let useCase: DepositMoneyUseCase;

  beforeEach(() => {
    fakeUnitOfWork = new FakeUnitOfWork();
    useCase = new DepositMoneyUseCase(fakeUnitOfWork);

    fakeUnitOfWork.accountsDb.set('ACC_1', {
      id: 'ACC_1',
      userId: 'USER_1',
      accountNumber: 'ACC_NUM_1',
      currentBalance: '100000',
      status: 'ACTIVE',
    });
  });

  it('nạp tiền thành công: số dư tăng, ghi nhận giao dịch CREDIT CASH_DEPOSIT', async () => {
    const result = await useCase.execute({
      accountId: 'ACC_1',
      userId: 'USER_1',
      amount: '50000',
      description: 'Deposit test',
    });

    expect(result.isReplay).toBe(false);
    expect(result.transaction.status).toBe('COMPLETED');
    expect(result.transaction.transactionType).toBe('CREDIT');
    expect(result.transaction.referenceType).toBe('CASH_DEPOSIT');
    expect(result.transaction.amount).toBe('50000');
    expect(result.transaction.balanceAfter).toBe('150000');
    expect(fakeUnitOfWork.accountsDb.get('ACC_1')?.currentBalance).toBe('150000');
    expect(fakeUnitOfWork.transactionsDb.size).toBe(1);
  });

  it('ném AccountNotFoundError khi tài khoản không tồn tại', async () => {
    await expect(
      useCase.execute({
        accountId: 'NON_EXISTENT_ACC',
        userId: 'USER_1',
        amount: '50000',
      }),
    ).rejects.toThrow(AccountNotFoundError);
  });

  it('ném AccountNotFoundError khi người dùng không sở hữu tài khoản (ownership check)', async () => {
    await expect(
      useCase.execute({
        accountId: 'ACC_1',
        userId: 'OTHER_USER',
        amount: '50000',
      }),
    ).rejects.toThrow(AccountNotFoundError);
  });

  it('ném AccountClosedError khi tài khoản đã bị đóng (CLOSED)', async () => {
    fakeUnitOfWork.accountsDb.get('ACC_1')!.status = 'CLOSED';

    await expect(
      useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
      }),
    ).rejects.toThrow(AccountClosedError);
  });

  it('ném lỗi khi số tiền nạp không hợp lệ (bằng 0 hoặc âm)', async () => {
    await expect(
      useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '0',
      }),
    ).rejects.toThrow('Amount must be greater than 0');
  });

  it('ném ValidationError khi số dư sau cộng vượt quá NUMERIC(18,0)', async () => {
    fakeUnitOfWork.accountsDb.get('ACC_1')!.currentBalance = '999999999999999999';

    await expect(
      useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '1',
      }),
    ).rejects.toThrow(ValidationError);
  });

  describe('Idempotency-Key', () => {
    const key = 'deposit-idem-key-0001';

    it('replay giao dịch nạp tiền khi trùng Idempotency-Key và payload', async () => {
      const first = await useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
        description: 'Retry deposit',
        idempotencyKey: key,
      });

      const replay = await useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
        description: 'Retry deposit',
        idempotencyKey: key,
      });

      expect(first.isReplay).toBe(false);
      expect(replay.isReplay).toBe(true);
      expect(replay.transaction.id).toBe(first.transaction.id);
      expect(fakeUnitOfWork.accountsDb.get('ACC_1')?.currentBalance).toBe('150000');
      expect(fakeUnitOfWork.transactionsDb.size).toBe(1);
    });

    it('ném 409 IDEMPOTENCY_KEY_CONFLICT khi trùng key nhưng khác amount hoặc description', async () => {
      await useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
        description: 'Original',
        idempotencyKey: key,
      });

      await expect(
        useCase.execute({
          accountId: 'ACC_1',
          userId: 'USER_1',
          amount: '60000',
          description: 'Original',
          idempotencyKey: key,
        }),
      ).rejects.toMatchObject({
        errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
        httpStatus: 409,
      });

      await expect(
        useCase.execute({
          accountId: 'ACC_1',
          userId: 'USER_1',
          amount: '50000',
          description: 'Changed',
          idempotencyKey: key,
        }),
      ).rejects.toThrow(IdempotencyKeyConflictError);

      expect(fakeUnitOfWork.accountsDb.get('ACC_1')?.currentBalance).toBe('150000');
      expect(fakeUnitOfWork.transactionsDb.size).toBe(1);
    });

    it('ném 409 IDEMPOTENCY_KEY_CONFLICT khi dùng lại key của giao dịch DEBIT cho CREDIT', async () => {
      const withdrawUseCase = new WithdrawMoneyUseCase(fakeUnitOfWork);
      await withdrawUseCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '20000',
        idempotencyKey: key,
      });

      await expect(
        useCase.execute({
          accountId: 'ACC_1',
          userId: 'USER_1',
          amount: '20000',
          idempotencyKey: key,
        }),
      ).rejects.toMatchObject({
        errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
        httpStatus: 409,
      });
    });

    it('vẫn replay sau khi tài khoản đã CLOSED và từ chối 404 với user khác', async () => {
      const first = await useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
        idempotencyKey: key,
      });
      fakeUnitOfWork.accountsDb.get('ACC_1')!.status = 'CLOSED';

      const replay = await useCase.execute({
        accountId: 'ACC_1',
        userId: 'USER_1',
        amount: '50000',
        idempotencyKey: key,
      });
      expect(replay.isReplay).toBe(true);
      expect(replay.transaction.id).toBe(first.transaction.id);

      await expect(
        useCase.execute({
          accountId: 'ACC_1',
          userId: 'OTHER_USER',
          amount: '50000',
          idempotencyKey: key,
        }),
      ).rejects.toThrow(AccountNotFoundError);
    });
  });
});
