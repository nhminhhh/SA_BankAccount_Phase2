import type { AccountRepositoryPort } from '../ports/account.repository.port';
import {
  PassThroughAccountReadCache,
  type AccountReadCachePort,
} from '../ports/account-read-cache.port';
import type { BankAccount } from '../../domain/entities/bank-account.entity';
import { AccountNotFoundError } from '../../domain/errors/account-not-found.error';

/**
 * Query side (CQRS nhẹ): đọc qua cache-aside, miss mới chạm PostgreSQL.
 * Kiểm tra quyền sở hữu nằm TRONG loader nên chỉ account đúng chủ mới được cache,
 * và cache entry luôn gắn với userId của người gọi.
 */
export class GetAccountUseCase {
  constructor(
    private readonly accounts: AccountRepositoryPort,
    private readonly cache: AccountReadCachePort = new PassThroughAccountReadCache(),
  ) {}

  async execute(
    currentUserId: string,
    accountId: string,
  ): Promise<BankAccount> {
    const account = await this.cache.getOrLoadAccount(
      currentUserId,
      accountId,
      async () => {
        const found = await this.accounts.findById(accountId);
        return found !== null && found.userId === currentUserId ? found : null;
      },
    );

    if (account === null || account.userId !== currentUserId) {
      throw new AccountNotFoundError();
    }

    return account;
  }
}
