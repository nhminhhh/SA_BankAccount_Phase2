import { GetAccountUseCase } from '@src/modules/accounts/application/use-cases/get-account.use-case';
import { ListAccountsUseCase } from '@src/modules/accounts/application/use-cases/list-accounts.use-case';
import type { AccountReadCachePort } from '@src/modules/accounts/application/ports/account-read-cache.port';
import { PassThroughAccountReadCache } from '@src/modules/accounts/application/ports/account-read-cache.port';
import { fakeAccountRepository, makeAccount } from '../../helpers/fake-account-repository';

/** Cache giả: ghi lại lời gọi và cho phép giả lập hit. */
function recordingCache(hit?: { account?: unknown; page?: unknown }) {
  const cache: jest.Mocked<AccountReadCachePort> = {
    getOrLoadAccount: jest.fn(async (_u, _id, loader) =>
      hit?.account !== undefined ? (hit.account as never) : loader()),
    getOrLoadList: jest.fn(async (_u, _key, loader) =>
      hit?.page !== undefined ? (hit.page as never) : loader()),
    invalidateOwners: jest.fn(async (_userIds: readonly string[]) => undefined),
  };
  return cache;
}

describe('Query side đọc qua cache (CQRS nhẹ)', () => {
  describe('GetAccountUseCase', () => {
    it('cache hit → không chạm repository', async () => {
      const repo = fakeAccountRepository();
      const account = makeAccount({ userId: 'user-A' });
      const cache = recordingCache({ account });

      await expect(new GetAccountUseCase(repo, cache).execute('user-A', account.id)).resolves.toEqual(account);
      expect(repo.findById).not.toHaveBeenCalled();
      expect(cache.getOrLoadAccount).toHaveBeenCalledWith('user-A', account.id, expect.any(Function));
    });

    it('loader chỉ trả account khi đúng chủ → account của người khác không bao giờ được cache', async () => {
      const repo = fakeAccountRepository();
      repo.findById.mockResolvedValue(makeAccount({ userId: 'user-B' }));
      const cache = recordingCache();

      await expect(new GetAccountUseCase(repo, cache).execute('user-A', 'id')).rejects.toMatchObject({
        errorCode: 'ACCOUNT_NOT_FOUND',
        httpStatus: 404,
      });
      const loader = cache.getOrLoadAccount.mock.calls[0][2];
      await expect(loader()).resolves.toBeNull();
    });

    it('phòng thủ: cache trả nhầm account của user khác vẫn bị chặn 404', async () => {
      const repo = fakeAccountRepository();
      const cache = recordingCache({ account: makeAccount({ userId: 'user-B' }) });
      await expect(new GetAccountUseCase(repo, cache).execute('user-A', 'id')).rejects.toMatchObject({
        errorCode: 'ACCOUNT_NOT_FOUND',
      });
    });

    it('mặc định (không truyền cache) dùng pass-through, hành vi như Pha 1', async () => {
      const repo = fakeAccountRepository();
      const account = makeAccount({ userId: 'user-A' });
      repo.findById.mockResolvedValue(account);
      await expect(new GetAccountUseCase(repo).execute('user-A', account.id)).resolves.toEqual(account);
      expect(repo.findById).toHaveBeenCalledTimes(1);
    });
  });

  describe('ListAccountsUseCase', () => {
    it('cache hit → không chạm repository; key gồm status/page/limit đã chuẩn hoá', async () => {
      const repo = fakeAccountRepository();
      const page = { items: [makeAccount()], total: 1 };
      const cache = recordingCache({ page });

      await expect(new ListAccountsUseCase(repo, cache).execute('user-A', { status: 'ACTIVE' })).resolves.toBe(page);
      expect(repo.listByOwner).not.toHaveBeenCalled();
      expect(cache.getOrLoadList).toHaveBeenCalledWith(
        'user-A',
        { status: 'ACTIVE', page: 1, limit: 20 },
        expect.any(Function),
      );
    });

    it('miss → loader gọi repository với đúng tham số', async () => {
      const repo = fakeAccountRepository();
      repo.listByOwner.mockResolvedValue({ items: [], total: 0 });
      const cache = recordingCache();
      await new ListAccountsUseCase(repo, cache).execute('user-A', { page: 2, limit: 5 });
      expect(repo.listByOwner).toHaveBeenCalledWith('user-A', { status: undefined, page: 2, limit: 5 });
    });

    it('input không hợp lệ bị chặn TRƯỚC khi chạm cache', async () => {
      const cache = recordingCache();
      // execute() validate đồng bộ (hành vi có sẵn từ Pha 1) nên ném ngay khi gọi.
      expect(() =>
        new ListAccountsUseCase(fakeAccountRepository(), cache).execute('user-A', { limit: 101 }),
      ).toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR' }));
      expect(cache.getOrLoadList).not.toHaveBeenCalled();
    });
  });

  it('PassThroughAccountReadCache luôn gọi loader và invalidate là no-op', async () => {
    const cache = new PassThroughAccountReadCache();
    const loader = jest.fn().mockResolvedValue(null);
    await cache.getOrLoadAccount('u', 'a', loader);
    await cache.getOrLoadList('u', { page: 1, limit: 1 }, jest.fn().mockResolvedValue({ items: [], total: 0 }));
    await expect(cache.invalidateOwners(['u'])).resolves.toBeUndefined();
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
