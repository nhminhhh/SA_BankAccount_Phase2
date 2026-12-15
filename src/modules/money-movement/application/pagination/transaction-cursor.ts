import { ValidationError } from '@src/common/domain/errors/common.errors';
import type { TransactionCursorPosition } from '../ports/transaction-query.port';

/**
 * Cursor của sao kê: chuỗi base64url "mờ" (opaque) bọc {t: createdAt micro-giây UTC, i: id}.
 * Client chỉ được truyền lại nguyên văn `pagination.nextCursor`, không tự tạo/sửa.
 * Cursor hỏng/bị sửa → 400 VALIDATION_ERROR (field "cursor"), không bao giờ lọt xuống SQL.
 */
export const MAX_CURSOR_LENGTH = 256;

const CURSOR_FORMAT = /^[A-Za-z0-9_-]+$/;
const MICROSECOND_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidCursor(): ValidationError {
  return new ValidationError([{ field: 'cursor', reason: 'invalid_cursor' }]);
}

export function isValidCursorPosition(
  value: unknown,
): value is TransactionCursorPosition {
  if (value === null || typeof value !== 'object') return false;
  const { createdAt, id } = value as Record<string, unknown>;
  return (
    typeof createdAt === 'string' &&
    MICROSECOND_UTC.test(createdAt) &&
    !Number.isNaN(Date.parse(createdAt)) &&
    typeof id === 'string' &&
    UUID.test(id)
  );
}

export function encodeTransactionCursor(position: TransactionCursorPosition): string {
  if (!isValidCursorPosition(position)) {
    throw new Error('Cannot encode an invalid transaction cursor position');
  }
  return Buffer.from(
    JSON.stringify({ t: position.createdAt, i: position.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeTransactionCursor(cursor: string): TransactionCursorPosition {
  if (
    typeof cursor !== 'string' ||
    cursor.length === 0 ||
    cursor.length > MAX_CURSOR_LENGTH ||
    !CURSOR_FORMAT.test(cursor)
  ) {
    throw invalidCursor();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidCursor();
  }
  const { t, i } = parsed as Record<string, unknown>;
  const position = { createdAt: t, id: i };
  if (!isValidCursorPosition(position)) {
    throw invalidCursor();
  }
  return position;
}
