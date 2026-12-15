import type {
  AccountSnapshot,
  MoneyMovementTransactionContext,
  UnitOfWorkExecuteOptions,
  UnitOfWorkPort,
} from '../../application/ports/unit-of-work.port';
import type { AccountReadModelInvalidatorPort } from '../../application/ports/account-read-model.port';

export interface InvalidationLogger {
  warn(message: string, context?: string): void;
}

/**
 * Decorator cho UnitOfWorkPort: theo dõi những tài khoản bị đổi số dư TRONG transaction và chỉ
 * invalidate read cache của chủ các tài khoản đó SAU KHI transaction COMMIT thành công.
 *
 * - Rollback (work ném lỗi / commit lỗi) → không invalidate gì (DB không đổi).
 * - Replay idempotent của transfer (không gọi updateBalance) → không invalidate.
 * - Chuyển khoản: invalidate cả chủ tài khoản nguồn LẪN chủ tài khoản đích.
 * - Lỗi khi invalidate được nuốt + log: tiền đã commit, tuyệt đối không biến thành response lỗi
 *   (client sẽ retry và có thể trừ tiền lần nữa). Read cache tự bảo vệ bằng epoch flush + TTL.
 *
 * Là decorator ở tầng hạ tầng nên KHÔNG cần sửa PrismaUnitOfWork hay các use case.
 */
export class CacheInvalidatingUnitOfWork implements UnitOfWorkPort {
  constructor(
    private readonly inner: UnitOfWorkPort,
    private readonly invalidator: AccountReadModelInvalidatorPort,
    private readonly logger?: InvalidationLogger,
  ) {}

  async findAccountIdByNumber(accountNumber: string): Promise<string | null> {
    if (!this.inner.findAccountIdByNumber) {
      return null;
    }
    return this.inner.findAccountIdByNumber(accountNumber);
  }

  async execute<T>(
    work: (ctx: MoneyMovementTransactionContext) => Promise<T>,
    options?: UnitOfWorkExecuteOptions,
  ): Promise<T> {
    const ownerByAccountId = new Map<string, string>();
    const changedAccountIds = new Set<string>();

    const result = await this.inner.execute(
      (ctx) => work(this.track(ctx, ownerByAccountId, changedAccountIds)),
      options,
    );

    // Tới đây inner.execute đã resolve ⇒ transaction đã commit.
    const owners: string[] = [];
    for (const accountId of changedAccountIds) {
      const owner = ownerByAccountId.get(accountId);
      if (owner !== undefined) {
        owners.push(owner);
      } else {
        this.logger?.warn(
          `Balance of account ${accountId} changed without a known owner; cache entry relies on TTL`,
          CacheInvalidatingUnitOfWork.name,
        );
      }
    }

    if (owners.length > 0) {
      try {
        await this.invalidator.invalidateOwners(owners);
      } catch (error) {
        this.logger?.warn(
          `Read model invalidation failed after commit: ${
            error instanceof Error ? error.message : String(error)
          }`,
          CacheInvalidatingUnitOfWork.name,
        );
      }
    }

    return result;
  }

  private track(
    ctx: MoneyMovementTransactionContext,
    ownerByAccountId: Map<string, string>,
    changedAccountIds: Set<string>,
  ): MoneyMovementTransactionContext {
    const remember = (snapshot: AccountSnapshot | null) => {
      if (snapshot !== null) ownerByAccountId.set(snapshot.id, snapshot.userId);
      return snapshot;
    };

    return {
      ...ctx,
      accounts: {
        ...ctx.accounts,
        lockForUpdate: async (accountId) =>
          remember(await ctx.accounts.lockForUpdate(accountId)),
        findByAccountNumber: async (accountNumber) =>
          remember(await ctx.accounts.findByAccountNumber(accountNumber)),
        updateBalance: async (accountId, newBalance) => {
          await ctx.accounts.updateBalance(accountId, newBalance);
          changedAccountIds.add(accountId);
        },
      },
    };
  }
}
