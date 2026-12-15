import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@src/infrastructure/prisma';
import {
  TransactionQueryPort,
  TransactionFilter,
  TransactionPageResult,
} from '../../application/ports/transaction-query.port';

interface TransactionRow {
  id: string;
  accountId: string;
  transferId: string | null;
  transactionType: string;
  referenceType: string;
  amount: string;
  balanceAfter: string;
  status: string;
  description: string | null;
  createdAt: Date;
  /** created_at định dạng UTC đủ micro-giây, chỉ dùng để dựng cursor. */
  cursorCreatedAt: string;
}

/** Dựng câu SQL keyset — tách riêng để unit test kiểm tra được SQL và tham số. */
export function buildTransactionPageQuery(filter: TransactionFilter): Prisma.Sql {
  const conditions: Prisma.Sql[] = [Prisma.sql`account_id = ${filter.accountId}`];

  if (filter.type) {
    conditions.push(
      Prisma.sql`transaction_type = CAST(${filter.type} AS "TransactionType")`,
    );
  }
  if (filter.from) {
    conditions.push(
      Prisma.sql`created_at >= CAST(${filter.from.toISOString()} AS timestamptz)`,
    );
  }
  if (filter.to) {
    conditions.push(
      Prisma.sql`created_at <= CAST(${filter.to.toISOString()} AS timestamptz)`,
    );
  }
  if (filter.after) {
    // Row-value comparison khớp đúng thứ tự ORDER BY (created_at DESC, id DESC) và
    // index (account_id, created_at DESC, id DESC) → Postgres seek thẳng tới vị trí cursor.
    conditions.push(
      Prisma.sql`(created_at, id) < (CAST(${filter.after.createdAt} AS timestamptz), ${filter.after.id})`,
    );
  }

  // Lấy dư 1 dòng để biết còn trang sau mà không cần COUNT(*).
  return Prisma.sql`
    SELECT
      id,
      account_id AS "accountId",
      transfer_id AS "transferId",
      transaction_type::text AS "transactionType",
      reference_type::text AS "referenceType",
      amount::text AS "amount",
      balance_after::text AS "balanceAfter",
      status::text AS "status",
      description,
      created_at AS "createdAt",
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"
    FROM financial_transactions
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY created_at DESC, id DESC
    LIMIT CAST(${filter.limit + 1} AS integer)
  `;
}

@Injectable()
export class PrismaTransactionQuery implements TransactionQueryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAccountOwner(accountId: string): Promise<string | null> {
    const account = await this.prisma.bankAccount.findUnique({
      where: { id: accountId },
      select: { userId: true },
    });
    return account ? account.userId : null;
  }

  async findTransactions(filter: TransactionFilter): Promise<TransactionPageResult> {
    const rows = await this.prisma.$queryRaw<TransactionRow[]>(
      buildTransactionPageQuery(filter),
    );

    const hasMore = rows.length > filter.limit;
    const pageRows = hasMore ? rows.slice(0, filter.limit) : rows;
    const last = pageRows[pageRows.length - 1];

    return {
      hasMore,
      nextPosition:
        hasMore && last !== undefined
          ? { createdAt: last.cursorCreatedAt, id: last.id }
          : null,
      items: pageRows.map((r) => ({
        id: r.id,
        accountId: r.accountId,
        transferId: r.transferId,
        transactionType: r.transactionType,
        referenceType: r.referenceType,
        amount: r.amount,
        balanceAfter: r.balanceAfter,
        status: r.status,
        description: r.description,
        createdAt: new Date(r.createdAt).toISOString(),
      })),
    };
  }
}
