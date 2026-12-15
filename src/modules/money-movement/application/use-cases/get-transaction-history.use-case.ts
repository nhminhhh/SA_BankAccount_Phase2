import { ValidationError } from '@src/common/domain/errors/common.errors';
import {
  TransactionQueryPort,
  TransactionItemDto,
} from '../ports/transaction-query.port';
import {
  decodeTransactionCursor,
  encodeTransactionCursor,
} from '../pagination/transaction-cursor';
import { AccountNotFoundError } from '../../domain/errors';

export const MAX_HISTORY_LIMIT = 100;
export const DEFAULT_HISTORY_LIMIT = 20;

export interface GetTransactionHistoryCommand {
  accountId: string;
  userId: string;
  limit: number;
  /** `pagination.nextCursor` của trang trước; không có = trang đầu (mới nhất). */
  cursor?: string;
  type?: 'CREDIT' | 'DEBIT';
  from?: Date;
  to?: Date;
}

export interface GetTransactionHistoryResult {
  items: TransactionItemDto[];
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Sao kê dùng KEYSET (cursor) pagination theo (created_at DESC, id DESC):
 * - Không dùng OFFSET (Postgres phải đọc rồi bỏ qua mọi dòng trước trang) và
 *   không COUNT(*) toàn bộ bút toán ở mỗi request → chi phí mỗi trang gần như hằng số,
 *   tận dụng index idx_transactions_account_created.
 * - Ổn định khi có giao dịch mới chen vào giữa lúc đang lật trang (không trùng/không sót).
 */
export class GetTransactionHistoryUseCase {
  constructor(
    private readonly queryPort: TransactionQueryPort,
  ) {}

  async execute(command: GetTransactionHistoryCommand): Promise<GetTransactionHistoryResult> {
    const limit = command.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
      throw new ValidationError([{ field: 'limit', reason: 'invalid_limit' }]);
    }

    for (const [field, value] of [['from', command.from], ['to', command.to]] as const) {
      if (value !== undefined && Number.isNaN(value.getTime())) {
        throw new ValidationError([{ field, reason: 'invalid_date' }]);
      }
    }

    // Khoảng thời gian rỗng là lỗi của client → 400 ngay, không chạm DB.
    if (
      command.from !== undefined &&
      command.to !== undefined &&
      command.from.getTime() > command.to.getTime()
    ) {
      throw new ValidationError([
        { field: 'from', reason: 'from_must_not_be_after_to' },
      ]);
    }

    // Decode trước khi chạm DB: cursor rác bị chặn ở 400, không tốn query nào.
    const after =
      command.cursor === undefined ? undefined : decodeTransactionCursor(command.cursor);

    const ownerUserId = await this.queryPort.findAccountOwner(command.accountId);
    if (!ownerUserId || ownerUserId !== command.userId) {
      throw new AccountNotFoundError('Account not found');
    }

    const page = await this.queryPort.findTransactions({
      accountId: command.accountId,
      type: command.type,
      from: command.from,
      to: command.to,
      limit,
      after,
    });

    return {
      items: page.items,
      limit,
      hasMore: page.hasMore,
      nextCursor:
        page.hasMore && page.nextPosition !== null
          ? encodeTransactionCursor(page.nextPosition)
          : null,
    };
  }
}
