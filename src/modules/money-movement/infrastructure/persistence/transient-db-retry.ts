import { AppError } from '@src/common/domain/errors/app.error';
import { ServiceBusyError } from '../../domain/errors';

const TRANSIENT_PRISMA_CODES = new Set(['P2034', 'P2024']);
const TRANSIENT_PG_CODES = new Set(['40P01', '40001', '55P03']);
const MAX_CAUSE_DEPTH = 4;

export interface TransientDbRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function extractDbErrorCode(error: unknown): string | undefined {
  const visited = new Set<unknown>();
  let current: unknown = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && isRecord(current); depth += 1) {
    if (visited.has(current)) break;
    visited.add(current);

    if (typeof current.code === 'string' && current.code.length > 0) {
      if (
        TRANSIENT_PRISMA_CODES.has(current.code) ||
        TRANSIENT_PG_CODES.has(current.code)
      ) {
        return current.code;
      }
    }

    if (isRecord(current.meta)) {
      if (typeof current.meta.code === 'string' && TRANSIENT_PG_CODES.has(current.meta.code)) {
        return current.meta.code;
      }
      if (
        isRecord(current.meta.driverAdapterError) &&
        isRecord(current.meta.driverAdapterError.cause) &&
        typeof current.meta.driverAdapterError.cause.originalCode === 'string' &&
        TRANSIENT_PG_CODES.has(current.meta.driverAdapterError.cause.originalCode)
      ) {
        return current.meta.driverAdapterError.cause.originalCode;
      }
    }

    if (typeof current.code === 'string' && current.code.length > 0 && depth === 0) {
      // Check cause chain before returning non-transient code
      const nested = current.cause;
      if (isRecord(nested)) {
        current = nested;
        continue;
      }
      return current.code;
    }

    current = current.cause;
  }

  return undefined;
}

export function isTransientDbError(error: unknown): boolean {
  if (error instanceof AppError) {
    return false;
  }

  const visited = new Set<unknown>();
  let current: unknown = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && isRecord(current); depth += 1) {
    if (visited.has(current)) break;
    visited.add(current);

    if (
      typeof current.code === 'string' &&
      (TRANSIENT_PRISMA_CODES.has(current.code) ||
        TRANSIENT_PG_CODES.has(current.code))
    ) {
      return true;
    }

    if (isRecord(current.meta)) {
      if (
        typeof current.meta.code === 'string' &&
        TRANSIENT_PG_CODES.has(current.meta.code)
      ) {
        return true;
      }
      if (
        isRecord(current.meta.driverAdapterError) &&
        isRecord(current.meta.driverAdapterError.cause) &&
        typeof current.meta.driverAdapterError.cause.originalCode === 'string' &&
        TRANSIENT_PG_CODES.has(current.meta.driverAdapterError.cause.originalCode)
      ) {
        return true;
      }
    }

    current = current.cause;
  }

  return false;
}

export async function withTransientDbRetry<T>(
  operation: () => Promise<T>,
  options: TransientDbRetryOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 500;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientDbError(error)) {
        throw error;
      }

      if (attempt >= maxAttempts) {
        throw new ServiceBusyError();
      }

      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const delayMs = Math.floor(expDelay * (0.5 + random() * 0.5));
      options.onRetry?.(attempt, delayMs, error);
      await sleep(delayMs);
    }
  }

  throw new ServiceBusyError();
}
