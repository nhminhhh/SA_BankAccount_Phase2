import { Money } from '@src/common/domain/value-objects/money.value-object';
import { CacheInvalidatingAccountRepository } from '@src/modules/accounts/infrastructure/cache/cache-invalidating-account.repository';
import type { AccountReadCachePort } from '@src/modules/accounts/application/ports/account-read-cache.port';
import { fakeAccountRepository, makeAccount } from '../../helpers/fake-account-repository';

describe('CacheInvalidatingAccountRepository (command side)', () => {
  function setup() {
    const inner = fakeAccountRepository();
    const order: string[] = [];
    const cache: jest.Mocked<AccountReadCachePort> = {
      getOrLoadAccount: jest.fn(),
      getOrLoadList: jest.fn(),
      invalidateOwners: jest.fn(async (_userIds: readonly string[]) => {
        order.push('invalidate');
      }),
    };
    return { inner, cache, order, repo: new CacheInvalidatingAccountRepository(inner, cache) };
  }

  it('mở tài khoản: invalidate chủ tài khoản SAU khi tạo thành công', async () => {
    const { inner, cache, order, repo } = setup();
    const created = makeAccount({ userId: 'user-A' });
    inner.createWithOpeningDeposit.mockImplementation(async () => {
      order.push('create');
      return created;
    });

    const input = { userId: 'user-A', accountName: 'A', accountType: 'PAYMENT' as const, initialDeposit: Money.zero() };
    await expect(repo.createWithOpeningDeposit(input)).resolves.toBe(created);
    expect(cache.invalidateOwners).toHaveBeenCalledWith(['user-A']);
    expect(order).toEqual(['create', 'invalidate']);
  });

  it('tạo thất bại (rollback) → không invalidate', async () => {
    const { inner, cache, repo } = setup();
    inner.createWithOpeningDeposit.mockRejectedValue(new Error('db'));
    await expect(
      repo.createWithOpeningDeposit({ userId: 'u', accountName: 'A', accountType: 'PAYMENT', initialDeposit: Money.zero() }),
    ).rejects.toThrow('db');
    expect(cache.invalidateOwners).not.toHaveBeenCalled();
  });

  it('đóng tài khoản thành công → invalidate; không đóng được → không invalidate', async () => {
    const { inner, cache, repo } = setup();
    inner.closeIfZeroBalance.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(repo.closeIfZeroBalance('acc', 'user-A')).resolves.toBe(true);
    await expect(repo.closeIfZeroBalance('acc', 'user-A')).resolves.toBe(false);
    expect(cache.invalidateOwners).toHaveBeenCalledTimes(1);
    expect(cache.invalidateOwners).toHaveBeenCalledWith(['user-A']);
  });

  it('các lệnh đọc đi thẳng xuống repository thật, không qua cache', async () => {
    const { inner, cache, repo } = setup();
    const account = makeAccount();
    inner.findById.mockResolvedValue(account);
    inner.findByAccountNumber.mockResolvedValue(account);
    inner.listByOwner.mockResolvedValue({ items: [account], total: 1 });

    await expect(repo.findById('id')).resolves.toBe(account);
    await expect(repo.findByAccountNumber('001')).resolves.toBe(account);
    await expect(repo.listByOwner('u', { page: 1, limit: 1 })).resolves.toEqual({ items: [account], total: 1 });
    expect(cache.getOrLoadAccount).not.toHaveBeenCalled();
    expect(cache.getOrLoadList).not.toHaveBeenCalled();
  });
});
