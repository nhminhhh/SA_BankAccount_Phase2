import { ValidationError } from '@src/common/domain/errors/common.errors';

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 128;

export function parseIdempotencyKeyHeader(
  raw: string | undefined,
  options: { required: true },
): string;
export function parseIdempotencyKeyHeader(
  raw: string | undefined,
  options: { required: false },
): string | undefined;
export function parseIdempotencyKeyHeader(
  raw: string | undefined,
  options: { required: boolean },
): string | undefined {
  if (raw === undefined) {
    if (options.required) {
      throw new ValidationError([
        { field: 'Idempotency-Key', reason: 'must_be_16_to_128_characters' },
      ]);
    }
    return undefined;
  }

  const trimmed = raw.trim();
  if (trimmed.length < MIN_KEY_LENGTH || trimmed.length > MAX_KEY_LENGTH) {
    throw new ValidationError([
      { field: 'Idempotency-Key', reason: 'must_be_16_to_128_characters' },
    ]);
  }

  return trimmed;
}
