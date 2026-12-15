import { CacheInvalidatingUnitOfWork } from '@src/modules/money-movement/infrastructure/cache/cache-invalidating-unit-of-work';
import type { AccountReadModelInvalidatorPort } from '@src/modules/money-movement/application/ports/account-read-model.port';
import type { UnitOfWorkPort } from '@src/modules/money-movement/application/ports/unit-of-work.port';
import { DepositMoneyUseCase } from '@src/modules/money-movement/application/use-cases/deposit-money.use-case';
import { WithdrawMoneyUseCase } from '@src/modules/money-movement/application/use-cases/withdraw-money.use-case';
import { TransferMoneyUseCase } from '@src/modules/money-movement/application/use-cases/transfer-money.use-case';
import { FakeUnitOfWork } from '../../helpers/fakes/fake-unit-of-work';

const SRC = '11111111-1111-4111-8111-111111111111';
const DST = '22222222-2222-4222-8222-222222222222';

describe('CacheInvalidatingUnitOfWork', () => {
  let fake: FakeUnitOfWork;
  let invalidator: jest.Mocked<AccountReadModelInvalidatorPort>;
  let logger: { warn: jest.Mock };
  let uow: CacheInvalidatingUnitOfWork;
  let events: string[];

  beforeEach(() => {
    events = [];
    fake = new FakeUnitOfWork();
    fake.accountsDb.set(SRC, { id: SRC, userId: 'owner-src', currentBalance: '1000', status: 'ACTIVE', accountNumber: '000000000001' });
    fake.accountsDb.set(DST, { id: DST, userId: 'owner-dst', currentBalance: '0', status: 'ACTIVE', accountNumber: '000000000002' });

    // Ghi lại thời điểm "commit" để chứng minh invalidate chạy SAU commit.
    const committing: UnitOfWorkPort = {
      execute: async (work) => {
        const result = await fake.execute(work);
        events.push('commit');
        return result;
      },
    };
    invalidator = {
      invalidateOwners: jest.fn(async (owners: readonly string[]) => {
        events.push(`invalidate:${[...owners].sort().join(',')}`);
      }),
    };
    logger = { warn: jest.fn() };
    uow = new CacheInvalidatingUnitOfWork(committing, invalidator, logger);
  });

  it('rút tiền thành công → invalidate chủ tài khoản SAU commit', async () => {
    await new WithdrawMoneyUseCase(uow).execute({ accountId: SRC, userId: 'owner-src', amount: '100' });
    expect(events).toEqual(['commit', 'invalidate:owner-src']);
  });

  it('nạp tiền thành công → invalidate chủ tài khoản', async () => {
    await new DepositMoneyUseCase(uow).execute({ accountId: SRC, userId: 'owner-src', amount: '5' });
    expect(invalidator.invalidateOwners).toHaveBeenCalledWith(['owner-src']);
  });

  it('chuyển khoản → invalidate CẢ chủ nguồn và chủ đích (một lần gọi)', async () => {
    await new TransferMoneyUseCase(uow).execute({
      sourceAccountId: SRC,
      destinationAccountNumber: '000000000002',
      initiatedByUserId: 'owner-src',
      amount: '100',
      idempotencyKey: 'k-1',
    });
    expect(invalidator.invalidateOwners).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['commit', 'invalidate:owner-dst,owner-src']);
  });

  it('replay idempotent (không đổi số dư) → KHÔNG invalidate', async () => {
    const transfer = new TransferMoneyUseCase(uow);
    const command = {
      sourceAccountId: SRC,
      destinationAccountNumber: '000000000002',
      initiatedByUserId: 'owner-src',
      amount: '100',
      idempotencyKey: 'k-replay',
    };
    await transfer.execute(command);
    invalidator.invalidateOwners.mockClear();

    const replay = await transfer.execute(command);
    expect(replay.isReplay).toBe(true);
    expect(invalidator.invalidateOwners).not.toHaveBeenCalled();
  });

  it('lỗi nghiệp vụ (rollback) → KHÔNG invalidate, lỗi được ném nguyên vẹn', async () => {
    await expect(
      new WithdrawMoneyUseCase(uow).execute({ accountId: SRC, userId: 'owner-src', amount: '999999' }),
    ).rejects.toMatchObject({ errorCode: 'INSUFFICIENT_FUNDS' });
    expect(invalidator.invalidateOwners).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('commit thất bại sau khi đã updateBalance → KHÔNG invalidate', async () => {
    const failingCommit: UnitOfWorkPort = {
      execute: async (work) => {
        await fake.execute(work);
        throw new Error('could not serialize access');
      },
    };
    const decorated = new CacheInvalidatingUnitOfWork(failingCommit, invalidator, logger);
    await expect(
      new WithdrawMoneyUseCase(decorated).execute({ accountId: SRC, userId: 'owner-src', amount: '1' }),
    ).rejects.toThrow('could not serialize access');
    expect(invalidator.invalidateOwners).not.toHaveBeenCalled();
  });

  it('invalidate lỗi SAU commit → nuốt lỗi + log, request vẫn thành công (tránh client retry trừ tiền 2 lần)', async () => {
    invalidator.invalidateOwners.mockRejectedValue(new Error('redis down'));
    const result = await new WithdrawMoneyUseCase(uow).execute({ accountId: SRC, userId: 'owner-src', amount: '100' });
    expect(result.transaction.balanceAfter).toBe('900');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('redis down'), 'CacheInvalidatingUnitOfWork');
  });

  it('updateBalance cho account không rõ chủ → log cảnh báo, không invalidate mù', async () => {
    await uow.execute(async (ctx) => {
      await ctx.accounts.updateBalance('unknown-account', '1');
    });
    expect(invalidator.invalidateOwners).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('unknown-account'), 'CacheInvalidatingUnitOfWork');
  });

  it('chuyển tiếp nguyên vẹn các phần khác của context (transactions/transfers) và kết quả', async () => {
    const result = await uow.execute(async (ctx) => {
      const found = await ctx.transfers.findBySourceAndIdempotencyKey(SRC, 'nope');
      return { found, marker: 42 };
    });
    expect(result).toEqual({ found: null, marker: 42 });
    expect(invalidator.invalidateOwners).not.toHaveBeenCalled();
  });

  it('chuyển tiếp partitionKeys và findAccountIdByNumber xuống inner UnitOfWork', async () => {
    const executeSpy = jest.fn();
    const innerFindAccountIdByNumber = jest.fn(async (accountNumber: string) =>
      fake.findAccountIdByNumber(accountNumber),
    );
    const inner: UnitOfWorkPort = {
      execute: (work, options) => {
        executeSpy(options);
        return fake.execute(work, options);
      },
      findAccountIdByNumber: innerFindAccountIdByNumber,
    };

    const decorated = new CacheInvalidatingUnitOfWork(inner, invalidator, logger);
    await new TransferMoneyUseCase(decorated).execute({
      sourceAccountId: SRC,
      destinationAccountNumber: '000000000002',
      initiatedByUserId: 'owner-src',
      amount: '50',
      idempotencyKey: 'k-partition',
    });

    expect(innerFindAccountIdByNumber).toHaveBeenCalledWith('000000000002');
    expect(executeSpy).toHaveBeenCalledWith({ partitionKeys: [SRC, DST] });
  });
});
