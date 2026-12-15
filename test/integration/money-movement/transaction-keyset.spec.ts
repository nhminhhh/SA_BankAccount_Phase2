import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { config as loadEnv } from 'dotenv';
import { describe, beforeAll, afterAll, it, expect, jest } from '@jest/globals';

import type { LoggerService } from '@src/common/observability/logger.service';
import { PrismaService } from '@src/infrastructure/prisma/prisma.service';
import { PrismaTransactionQuery } from '@src/modules/money-movement/infrastructure/persistence/prisma-transaction-query';
import { GetTransactionHistoryUseCase } from '@src/modules/money-movement/application/use-cases/get-transaction-history.use-case';

loadEnv({ quiet: true });

/**
 * Keyset pagination trên PostgreSQL THẬT, với dữ liệu "khó":
 * - nhiều bút toán cùng MỘT mili-giây nhưng khác micro-giây (JS Date sẽ cắt mất phần này),
 * - nhiều bút toán trùng HẲN timestamp (phải phân xử bằng id),
 * và đối chiếu với thứ tự chuẩn `ORDER BY created_at DESC, id DESC` của chính PostgreSQL.
 */
describe('Transaction history keyset pagination (Real Postgres)', () => {
  let prisma: PrismaService;
  let history: GetTransactionHistoryUseCase;
  let userId: string;
  let accountId: string;
  let expectedOrder: string[];

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('DATABASE_URL is required for integration tests');
    const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
    if (!databaseName.endsWith('_test')) {
      throw new Error('Integration tests require a dedicated *_test database');
    }

    const config = { getOrThrow: () => databaseUrl } as unknown as ConfigService;
    const logger = { log: jest.fn(), error: jest.fn() } as unknown as LoggerService;
    prisma = new PrismaService(config, logger);
    await prisma.$connect();
    history = new GetTransactionHistoryUseCase(new PrismaTransactionQuery(prisma));

    const user = await prisma.user.create({
      data: { email: `keyset-${randomUUID()}@bank.test`, fullName: 'Keyset Test', passwordHash: 'x' },
    });
    userId = user.id;
    const account = await prisma.bankAccount.create({
      data: {
        userId,
        accountNumber: `KS${Date.now().toString().slice(-10)}`,
        accountName: 'Keyset',
        accountType: 'PAYMENT',
        currentBalance: '1000',
      },
    });
    accountId = account.id;

    // 12 bút toán trong CÙNG mili-giây .123 (micro-giây khác nhau) + 4 bút toán trùng hẳn timestamp
    // + 4 bút toán ở giây khác. Tổng 20.
    const timestamps = [
      ...Array.from({ length: 12 }, (_, i) => `2026-10-20 08:00:00.123${String(100 + i * 37).padStart(3, '0')}+00`),
      ...Array.from({ length: 4 }, () => '2026-10-20 08:00:00.123999+00'),
      ...Array.from({ length: 4 }, (_, i) => `2026-10-20 07:59:5${i}.000001+00`),
    ];
    for (const [index, ts] of timestamps.entries()) {
      await prisma.$executeRaw`
        INSERT INTO financial_transactions
          (id, account_id, transaction_type, reference_type, amount, balance_after, status, created_at)
        VALUES
          (${randomUUID()}, ${accountId}, CAST(${index % 2 === 0 ? 'CREDIT' : 'DEBIT'} AS "TransactionType"),
           CAST(${index % 2 === 0 ? 'CASH_DEPOSIT' : 'CASH_WITHDRAWAL'} AS "ReferenceType"),
           1, 1000, 'COMPLETED', CAST(${ts} AS timestamptz))`;
    }

    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM financial_transactions WHERE account_id = ${accountId}
      ORDER BY created_at DESC, id DESC`;
    expectedOrder = rows.map((r) => r.id);
    expect(expectedOrder).toHaveLength(20);
  });

  afterAll(async () => {
    if (!prisma) return;
    if (accountId) {
      await prisma.financialTransaction.deleteMany({ where: { accountId } });
      await prisma.bankAccount.deleteMany({ where: { id: accountId } });
    }
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  async function walk(limit: number, extra: { type?: 'CREDIT' | 'DEBIT'; from?: Date; to?: Date } = {}) {
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await history.execute({ accountId, userId, limit, cursor, ...extra });
      ids.push(...page.items.map((i) => i.id));
      expect(page.items.length).toBeLessThanOrEqual(limit);
      cursor = page.nextCursor ?? undefined;
      pages += 1;
      expect(pages).toBeLessThan(50);
    } while (cursor);
    return { ids, pages };
  }

  it.each([1, 2, 3, 5, 7, 20, 100])(
    'limit=%i: duyệt hết các trang ra đúng thứ tự Postgres, không trùng, không sót (kể cả cùng mili-giây)',
    async (limit) => {
      const { ids, pages } = await walk(limit);
      expect(ids).toEqual(expectedOrder);
      expect(pages).toBe(Math.max(1, Math.ceil(20 / limit)));
    },
  );

  it('kết hợp cursor với bộ lọc type', async () => {
    const { ids } = await walk(3, { type: 'CREDIT' });
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM financial_transactions WHERE account_id = ${accountId} AND transaction_type = 'CREDIT'
      ORDER BY created_at DESC, id DESC`;
    expect(ids).toEqual(rows.map((r) => r.id));
    expect(ids).toHaveLength(10);
  });

  it('kết hợp cursor với khoảng thời gian from/to (bao gồm biên)', async () => {
    const from = new Date('2026-10-20T07:59:51.000Z');
    const to = new Date('2026-10-20T08:00:00.123Z');
    const { ids } = await walk(2, { from, to });
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM financial_transactions WHERE account_id = ${accountId}
        AND created_at >= ${from.toISOString()}::timestamptz AND created_at <= ${to.toISOString()}::timestamptz
      ORDER BY created_at DESC, id DESC`;
    expect(ids).toEqual(rows.map((r) => r.id));
    expect(ids.length).toBe(3); // 07:59:51, :52, :53 — 08:00:00.123xxx > .123000 nên bị loại
  });

  it('truy vấn keyset có thể dùng index idx_transactions_account_created (không cần OFFSET/COUNT)', async () => {
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT id FROM financial_transactions
           WHERE account_id = $1 AND (created_at, id) < ($2::timestamptz, $3)
           ORDER BY created_at DESC, id DESC LIMIT 21`,
        accountId,
        '2026-10-20T08:00:00.123500Z',
        expectedOrder[0],
      );
    });
    const text = plan.map((row) => row['QUERY PLAN']).join('\n');
    expect(text).toContain('idx_transactions_account_created');
    expect(text).not.toMatch(/Sort/);
  });
});
