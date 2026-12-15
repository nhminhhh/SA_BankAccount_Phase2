import { Money } from '@src/common/domain/value-objects/money.value-object';
import type { AccountRepositoryPort } from '../ports/account.repository.port';
import { AccountCloseConflictError } from '../../domain/errors/account-close-conflict.error';
import { AccountHasBalanceError } from '../../domain/errors/account-has-balance.error';
import { AccountNotFoundError } from '../../domain/errors/account-not-found.error';

const DEFAULT_MAX_CLOSE_ATTEMPTS = 3;

export class CloseAccountUseCase {
  constructor(
    private readonly accounts: AccountRepositoryPort,
    private readonly maxAttempts = DEFAULT_MAX_CLOSE_ATTEMPTS,
  ) {}

  async execute(currentUserId: string, accountId: string): Promise<void> {
    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      const account = await this.accounts.findById(accountId);

      if (account === null || account.userId !== currentUserId) {
        throw new AccountNotFoundError();
      }

      // Chọn cách xử lý DELETE lặp lại: account đã đóng trả 204.
      if (account.status === 'CLOSED') {
        return;
      }

      if (!account.currentBalance.equals(Money.zero())) {
        throw new AccountHasBalanceError();
      }

      const closed = await this.accounts.closeIfZeroBalance(
        accountId,
        currentUserId,
      );

      if (closed) {
        return;
      }
    }

    // Dữ liệu có thể đổi sau findById(): ví dụ request khác vừa nạp tiền
    // hoặc vừa đóng account. Đọc lại để trả đúng kết quả.
    const latest = await this.accounts.findById(accountId);

    if (latest === null || latest.userId !== currentUserId) {
      throw new AccountNotFoundError();
    }

    if (latest.status === 'CLOSED') {
      return;
    }

    if (!latest.currentBalance.equals(Money.zero())) {
      throw new AccountHasBalanceError();
    }

    throw new AccountCloseConflictError();
  }
}
