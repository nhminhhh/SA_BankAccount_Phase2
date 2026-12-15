import type { BankAccount } from '../../domain/entities/bank-account.entity';
import type { AccountStatus } from '../../domain/enums/account-status';
import type { AccountPage } from './account.repository.port';

export const ACCOUNT_READ_CACHE = Symbol('ACCOUNT_READ_CACHE');

export interface AccountListCacheKey {
  readonly status?: AccountStatus;
  readonly page: number;
  readonly limit: number;
}

/**
 * Read-side cache của module accounts (CQRS nhẹ: query side đọc qua cache-aside,
 * command side vẫn ghi thẳng vào PostgreSQL rồi invalidate).
 *
 * Hợp đồng bắt buộc với mọi implementation:
 * - Cache được phân vùng theo `userId` của người đang gọi → dữ liệu của user A không bao giờ
 *   được trả cho user B, kể cả khi trùng accountId.
 * - `loader` chỉ được gọi khi miss/cache lỗi; lỗi của loader (DB) được ném nguyên vẹn.
 * - Cache hỏng/không sẵn sàng KHÔNG được làm request lỗi: luôn fallback về `loader`.
 * - `invalidateOwners` không bao giờ ném lỗi (gọi SAU khi DB đã commit — không được biến một
 *   giao dịch đã thành công thành response lỗi khiến client retry).
 */
export interface AccountReadCachePort {
  /** `loader` phải trả `null` nếu account không tồn tại HOẶC không thuộc `userId`. */
  getOrLoadAccount(
    userId: string,
    accountId: string,
    loader: () => Promise<BankAccount | null>,
  ): Promise<BankAccount | null>;

  getOrLoadList(
    userId: string,
    key: AccountListCacheKey,
    loader: () => Promise<AccountPage>,
  ): Promise<AccountPage>;

  /** Làm mất hiệu lực MỌI entry đã cache của các user này (detail + list). */
  invalidateOwners(userIds: readonly string[]): Promise<void>;
}

/** Không cache — dùng khi chưa cấu hình REDIS_URL (dev, unit test, CI không có Redis). */
export class PassThroughAccountReadCache implements AccountReadCachePort {
  getOrLoadAccount(
    _userId: string,
    _accountId: string,
    loader: () => Promise<BankAccount | null>,
  ): Promise<BankAccount | null> {
    return loader();
  }

  getOrLoadList(
    _userId: string,
    _key: AccountListCacheKey,
    loader: () => Promise<AccountPage>,
  ): Promise<AccountPage> {
    return loader();
  }

  async invalidateOwners(_userIds: readonly string[]): Promise<void> {
    // Không có gì để invalidate.
  }
}
