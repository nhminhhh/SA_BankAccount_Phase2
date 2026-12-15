import type {
  AccountPage,
  AccountRepositoryPort,
  CreateAccountInput,
} from '../../application/ports/account.repository.port';
import type { AccountReadCachePort } from '../../application/ports/account-read-cache.port';
import type { BankAccount } from '../../domain/entities/bank-account.entity';
import type { AccountStatus } from '../../domain/enums/account-status';

/**
 * Decorator cho AccountRepositoryPort (command side của accounts): sau khi lệnh ghi COMMIT
 * thành công thì invalidate read cache của chủ tài khoản. Các lệnh đọc đi thẳng xuống repository
 * thật — đường ghi (VD: CloseAccountUseCase.findById) KHÔNG bao giờ đọc từ cache.
 *
 * Mở/đóng tài khoản đều là lệnh một câu SQL/một $transaction tự commit trong repository,
 * nên "sau khi await xong" chính là "sau commit".
 */
export class CacheInvalidatingAccountRepository implements AccountRepositoryPort {
  constructor(
    private readonly inner: AccountRepositoryPort,
    private readonly cache: AccountReadCachePort,
  ) {}

  async createWithOpeningDeposit(input: CreateAccountInput): Promise<BankAccount> {
    const account = await this.inner.createWithOpeningDeposit(input);
    await this.cache.invalidateOwners([account.userId]);
    return account;
  }

  findById(id: string): Promise<BankAccount | null> {
    return this.inner.findById(id);
  }

  findByAccountNumber(accountNumber: string): Promise<BankAccount | null> {
    return this.inner.findByAccountNumber(accountNumber);
  }

  listByOwner(
    userId: string,
    options: { status?: AccountStatus; page: number; limit: number },
  ): Promise<AccountPage> {
    return this.inner.listByOwner(userId, options);
  }

  async closeIfZeroBalance(id: string, userId: string): Promise<boolean> {
    const closed = await this.inner.closeIfZeroBalance(id, userId);
    if (closed) {
      await this.cache.invalidateOwners([userId]);
    }
    return closed;
  }
}
