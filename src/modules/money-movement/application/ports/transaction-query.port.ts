export const TRANSACTION_QUERY = Symbol('TRANSACTION_QUERY');

/**
 * Vị trí keyset của một bút toán trong thứ tự (created_at DESC, id DESC).
 *
 * `createdAt` là timestamp UTC ĐỦ ĐỘ CHÍNH XÁC MICRO-GIÂY do PostgreSQL trả về
 * (VD: "2026-10-20T08:00:00.123456Z"), KHÔNG phải Date của JS (chỉ có mili-giây): cắt
 * micro-giây sẽ làm keyset bỏ sót các bút toán cùng mili-giây giữa hai trang.
 */
export interface TransactionCursorPosition {
  createdAt: string;
  id: string;
}

export interface TransactionFilter {
  accountId: string;
  type?: 'CREDIT' | 'DEBIT';
  from?: Date;
  to?: Date;
  limit: number;
  /** Chỉ lấy các bút toán đứng SAU vị trí này (cũ hơn). Không có = trang đầu. */
  after?: TransactionCursorPosition;
}

export interface TransactionItemDto {
  id: string;
  accountId: string;
  transferId: string | null;
  transactionType: string;
  referenceType: string;
  amount: string;
  balanceAfter: string;
  status: string;
  description: string | null;
  createdAt: string;
}

export interface TransactionPageResult {
  items: TransactionItemDto[];
  /** Còn bút toán cũ hơn sau trang này hay không. */
  hasMore: boolean;
  /** Vị trí của bút toán cuối trang (dùng làm cursor trang sau); null khi hết dữ liệu. */
  nextPosition: TransactionCursorPosition | null;
}

export interface TransactionQueryPort {
  findAccountOwner(accountId: string): Promise<string | null>;
  findTransactions(filter: TransactionFilter): Promise<TransactionPageResult>;
}
