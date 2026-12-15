import { ValidationError } from '@src/common/domain/errors/common.errors';
import type {
  AccountPage,
  AccountRepositoryPort,
} from '../ports/account.repository.port';
import {
  PassThroughAccountReadCache,
  type AccountReadCachePort,
} from '../ports/account-read-cache.port';
import {
  ACCOUNT_STATUSES,
  type AccountStatus,
} from '../../domain/enums/account-status';

export interface ListAccountsQuery {
  status?: AccountStatus;
  page?: number;
  limit?: number;
}

export class ListAccountsUseCase {
  constructor(
    private readonly accounts: AccountRepositoryPort,
    private readonly cache: AccountReadCachePort = new PassThroughAccountReadCache(),
  ) {}

  execute(
    currentUserId: string,
    query: ListAccountsQuery,
  ): Promise<AccountPage> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    if (
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw new ValidationError([
        {
          field: 'pagination',
          reason: 'invalid_page_or_limit',
        },
      ]);
    }

    if (
      query.status !== undefined &&
      !ACCOUNT_STATUSES.includes(query.status)
    ) {
      throw new ValidationError([
        {
          field: 'status',
          reason: 'unsupported_account_status',
        },
      ]);
    }

    // Validate TRƯỚC khi chạm cache để input xấu không tạo cache key rác.
    const key = { status: query.status, page, limit };
    return this.cache.getOrLoadList(currentUserId, key, () =>
      this.accounts.listByOwner(currentUserId, key),
    );
  }
}