import {
  PrismaTransactionQuery,
  buildTransactionPageQuery,
} from '@src/modules/money-movement/infrastructure/persistence/prisma-transaction-query';
import type { PrismaService } from '@src/infrastructure/prisma/prisma.service';

const ACC = '81ed4895-3bc6-46c9-b7b2-c0e86b978a10';

function compact(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function row(n: number) {
  return {
    id: `00000000-0000-4000-8000-00000000000${n}`,
    accountId: ACC,
    transferId: null,
    transactionType: 'DEBIT',
    referenceType: 'CASH_WITHDRAWAL',
    amount: '1',
    balanceAfter: String(100 - n),
    status: 'COMPLETED',
    description: null,
    createdAt: new Date(`2026-10-20T08:00:0${n}.123Z`),
    cursorCreatedAt: `2026-10-20T08:00:0${n}.123456Z`,
  };
}

describe('buildTransactionPageQuery (keyset SQL)', () => {
  it('trang đầu: chỉ lọc account, ORDER BY khớp index, LIMIT = limit + 1, không OFFSET/COUNT', () => {
    const query = buildTransactionPageQuery({ accountId: ACC, limit: 20 });
    const text = compact(query.text);

    expect(text).toContain('FROM financial_transactions WHERE account_id = $1');
    expect(text).toContain('ORDER BY created_at DESC, id DESC');
    expect(text).toContain('LIMIT CAST($2 AS integer)');
    expect(text).not.toMatch(/OFFSET|COUNT\(/i);
    expect(text).toContain(`to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
    expect(query.values).toEqual([ACC, 21]);
  });

  it('đủ bộ lọc + cursor: mọi giá trị đều là tham số bind (không nối chuỗi SQL)', () => {
    const query = buildTransactionPageQuery({
      accountId: ACC,
      limit: 5,
      type: 'CREDIT',
      from: new Date('2026-01-01T00:00:00.000Z'),
      to: new Date('2026-01-31T23:59:59.999Z'),
      after: { createdAt: '2026-01-15T10:00:00.000001Z', id: ACC },
    });
    const text = compact(query.text);

    expect(text).toContain('transaction_type = CAST($2 AS "TransactionType")');
    expect(text).toContain('created_at >= CAST($3 AS timestamptz)');
    expect(text).toContain('created_at <= CAST($4 AS timestamptz)');
    expect(text).toContain('(created_at, id) < (CAST($5 AS timestamptz), $6)');
    expect(text).toContain('LIMIT CAST($7 AS integer)');
    expect(query.values).toEqual([
      ACC,
      'CREDIT',
      '2026-01-01T00:00:00.000Z',
      '2026-01-31T23:59:59.999Z',
      '2026-01-15T10:00:00.000001Z',
      ACC,
      6,
    ]);
  });
});

describe('PrismaTransactionQuery.findTransactions', () => {
  function adapter(rows: unknown[]) {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue(rows) };
    return { prisma, query: new PrismaTransactionQuery(prisma as unknown as PrismaService) };
  }

  it('nhận limit+1 dòng → cắt còn limit, hasMore=true, nextPosition = dòng cuối trang (micro-giây)', async () => {
    const { query } = adapter([row(3), row(2), row(1)]);
    const page = await query.findTransactions({ accountId: ACC, limit: 2 });

    expect(page.items.map((i) => i.id)).toEqual([row(3).id, row(2).id]);
    expect(page.hasMore).toBe(true);
    expect(page.nextPosition).toEqual({ createdAt: row(2).cursorCreatedAt, id: row(2).id });
  });

  it('ít hơn hoặc bằng limit → hasMore=false, nextPosition=null', async () => {
    const { query } = adapter([row(2), row(1)]);
    const page = await query.findTransactions({ accountId: ACC, limit: 2 });
    expect(page.hasMore).toBe(false);
    expect(page.nextPosition).toBeNull();
    expect(page.items).toHaveLength(2);
  });

  it('trang rỗng', async () => {
    const { query } = adapter([]);
    await expect(query.findTransactions({ accountId: ACC, limit: 10 }))
      .resolves.toEqual({ items: [], hasMore: false, nextPosition: null });
  });

  it('map dòng sang DTO: số tiền giữ dạng chuỗi, createdAt ISO, không lộ field nội bộ cursorCreatedAt', async () => {
    const { query } = adapter([row(1)]);
    const [item] = (await query.findTransactions({ accountId: ACC, limit: 10 })).items;
    expect(item).toEqual({
      id: row(1).id,
      accountId: ACC,
      transferId: null,
      transactionType: 'DEBIT',
      referenceType: 'CASH_WITHDRAWAL',
      amount: '1',
      balanceAfter: '99',
      status: 'COMPLETED',
      description: null,
      createdAt: '2026-10-20T08:00:01.123Z',
    });
    expect(item).not.toHaveProperty('cursorCreatedAt');
  });
});
