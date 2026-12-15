export const ACCOUNT_READ_MODEL_INVALIDATOR = Symbol('ACCOUNT_READ_MODEL_INVALIDATOR');

/**
 * Port để money-movement báo cho read model của accounts (cache GET /accounts) biết số dư
 * của các chủ tài khoản này vừa đổi. Money-movement không biết cache là Redis hay gì khác.
 *
 * Implementation KHÔNG được ném lỗi: nó được gọi SAU khi tiền đã commit.
 */
export interface AccountReadModelInvalidatorPort {
  invalidateOwners(userIds: readonly string[]): Promise<void>;
}
