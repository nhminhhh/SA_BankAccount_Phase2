import {
  MAX_CURSOR_LENGTH,
  decodeTransactionCursor,
  encodeTransactionCursor,
} from '@src/modules/money-movement/application/pagination/transaction-cursor';

const position = {
  createdAt: '2026-10-20T08:00:00.123456Z',
  id: '81ed4895-3bc6-46c9-b7b2-c0e86b978a10',
};

function rawCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

describe('transaction cursor', () => {
  it('round-trip giữ nguyên timestamp micro-giây và id', () => {
    const cursor = encodeTransactionCursor(position);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursor.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
    expect(decodeTransactionCursor(cursor)).toEqual(position);
  });

  it('không encode vị trí không hợp lệ (lỗi lập trình)', () => {
    expect(() => encodeTransactionCursor({ createdAt: '2026-10-20T08:00:00.123Z', id: position.id })).toThrow();
    expect(() => encodeTransactionCursor({ createdAt: position.createdAt, id: 'abc' })).toThrow();
  });

  it.each([
    ['rỗng', ''],
    ['ký tự ngoài base64url', 'abc+/='],
    ['quá dài', 'a'.repeat(MAX_CURSOR_LENGTH + 1)],
    ['không phải JSON', Buffer.from('hello').toString('base64url')],
    ['JSON là mảng', rawCursor([1, 2])],
    ['JSON null', rawCursor(null)],
    ['thiếu id', rawCursor({ t: position.createdAt })],
    ['id không phải UUID (thử SQL injection)', rawCursor({ t: position.createdAt, i: "x' OR '1'='1" })],
    ['timestamp chỉ có mili-giây', rawCursor({ t: '2026-10-20T08:00:00.123Z', i: position.id })],
    ['timestamp không có Z', rawCursor({ t: '2026-10-20T08:00:00.123456', i: position.id })],
    ['timestamp vô nghĩa', rawCursor({ t: '2026-13-45T99:99:99.123456Z', i: position.id })],
    ['t là số', rawCursor({ t: 123, i: position.id })],
  ])('cursor %s → 400 VALIDATION_ERROR field cursor', (_name, cursor) => {
    try {
      decodeTransactionCursor(cursor);
      throw new Error('expected decode to fail');
    } catch (error) {
      expect(error).toMatchObject({
        errorCode: 'VALIDATION_ERROR',
        httpStatus: 400,
        details: [{ field: 'cursor', reason: 'invalid_cursor' }],
      });
    }
  });
});
