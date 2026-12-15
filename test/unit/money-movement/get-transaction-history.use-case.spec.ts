import { describe, beforeEach, it, expect, jest } from '@jest/globals';
import { GetTransactionHistoryUseCase } from '@src/modules/money-movement/application/use-cases/get-transaction-history.use-case';
import { TransactionQueryPort } from '@src/modules/money-movement/application/ports/transaction-query.port';
import { encodeTransactionCursor } from '@src/modules/money-movement/application/pagination/transaction-cursor';
import { AccountNotFoundError } from '@src/modules/money-movement/domain/errors';

const item = {
  id: '81ed4895-3bc6-46c9-b7b2-c0e86b978a10',
  accountId: 'ACC_1',
  transferId: null,
  transactionType: 'CREDIT',
  referenceType: 'CASH_DEPOSIT',
  amount: '100000',
  balanceAfter: '100000',
  status: 'COMPLETED',
  description: 'Initial deposit',
  createdAt: '2026-10-20T08:00:00.123Z',
};
const position = { createdAt: '2026-10-20T08:00:00.123456Z', id: item.id };

describe('GetTransactionHistoryUseCase (cursor pagination)', () => {
  let queryPort: jest.Mocked<TransactionQueryPort>;
  let useCase: GetTransactionHistoryUseCase;

  beforeEach(() => {
    queryPort = {
      findAccountOwner: jest.fn<TransactionQueryPort['findAccountOwner']>(),
      findTransactions: jest.fn<TransactionQueryPort['findTransactions']>(),
    };
    useCase = new GetTransactionHistoryUseCase(queryPort);
  });

  it('trang đầu: không truyền `after`, trả nextCursor khi còn dữ liệu', async () => {
    queryPort.findAccountOwner.mockResolvedValue('USER_1');
    queryPort.findTransactions.mockResolvedValue({ items: [item], hasMore: true, nextPosition: position });

    const result = await useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit: 1 });

    expect(queryPort.findTransactions).toHaveBeenCalledWith({
      accountId: 'ACC_1', type: undefined, from: undefined, to: undefined, limit: 1, after: undefined,
    });
    expect(result).toEqual({
      items: [item],
      limit: 1,
      hasMore: true,
      nextCursor: encodeTransactionCursor(position),
    });
  });

  it('trang sau: decode cursor thành vị trí keyset và truyền đủ bộ lọc', async () => {
    queryPort.findAccountOwner.mockResolvedValue('USER_1');
    queryPort.findTransactions.mockResolvedValue({ items: [], hasMore: false, nextPosition: null });
    const from = new Date('2026-01-01T00:00:00.000Z');
    const to = new Date('2026-01-31T23:59:59.999Z');

    const result = await useCase.execute({
      accountId: 'ACC_1', userId: 'USER_1', limit: 20, type: 'DEBIT', from, to,
      cursor: encodeTransactionCursor(position),
    });

    expect(queryPort.findTransactions).toHaveBeenCalledWith({
      accountId: 'ACC_1', type: 'DEBIT', from, to, limit: 20, after: position,
    });
    expect(result.nextCursor).toBeNull();
    expect(result.hasMore).toBe(false);
  });

  it('hasMore=false → nextCursor null kể cả khi adapter trả vị trí', async () => {
    queryPort.findAccountOwner.mockResolvedValue('USER_1');
    queryPort.findTransactions.mockResolvedValue({ items: [item], hasMore: false, nextPosition: position });
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit: 5 }))
      .resolves.toMatchObject({ nextCursor: null, hasMore: false });
  });

  it('from = to (một thời điểm) hợp lệ', async () => {
    queryPort.findAccountOwner.mockResolvedValue('USER_1');
    queryPort.findTransactions.mockResolvedValue({ items: [], hasMore: false, nextPosition: null });
    const instant = new Date('2026-01-01T00:00:00.000Z');
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit: 5, from: instant, to: new Date(instant) }))
      .resolves.toBeDefined();
  });

  it('from > to → 400 VALIDATION_ERROR, KHÔNG chạm DB', async () => {
    await expect(useCase.execute({
      accountId: 'ACC_1', userId: 'USER_1', limit: 20,
      from: new Date('2026-02-01T00:00:00.000Z'), to: new Date('2026-01-01T00:00:00.000Z'),
    })).rejects.toMatchObject({
      errorCode: 'VALIDATION_ERROR',
      httpStatus: 400,
      details: [{ field: 'from', reason: 'from_must_not_be_after_to' }],
    });
    expect(queryPort.findAccountOwner).not.toHaveBeenCalled();
    expect(queryPort.findTransactions).not.toHaveBeenCalled();
  });

  it('Date không hợp lệ → 400', async () => {
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit: 20, to: new Date('nope') }))
      .rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR', details: [{ field: 'to', reason: 'invalid_date' }] });
  });

  it.each([0, 101, 1.5, Number.NaN])('limit %p không hợp lệ → 400', async (limit) => {
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit }))
      .rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR' });
    expect(queryPort.findAccountOwner).not.toHaveBeenCalled();
  });

  it('cursor rác → 400 trước khi chạm DB', async () => {
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'USER_1', limit: 20, cursor: 'garbage' }))
      .rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR', details: [{ field: 'cursor', reason: 'invalid_cursor' }] });
    expect(queryPort.findAccountOwner).not.toHaveBeenCalled();
  });

  it('ném AccountNotFoundError khi tài khoản không tồn tại', async () => {
    queryPort.findAccountOwner.mockResolvedValue(null);
    await expect(useCase.execute({ accountId: 'NON_EXISTENT_ACC', userId: 'USER_1', limit: 10 }))
      .rejects.toThrow(AccountNotFoundError);
    expect(queryPort.findTransactions).not.toHaveBeenCalled();
  });

  it('ném AccountNotFoundError khi user không phải chủ sở hữu (ownership check)', async () => {
    queryPort.findAccountOwner.mockResolvedValue('USER_1');
    await expect(useCase.execute({ accountId: 'ACC_1', userId: 'ATTACKER_USER', limit: 10 }))
      .rejects.toThrow(AccountNotFoundError);
    expect(queryPort.findTransactions).not.toHaveBeenCalled();
  });
});
