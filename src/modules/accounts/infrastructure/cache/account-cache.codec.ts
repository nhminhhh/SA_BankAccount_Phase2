import { Money } from '@src/common/domain/value-objects/money.value-object';
import type { AccountPage } from '../../application/ports/account.repository.port';
import type { BankAccount } from '../../domain/entities/bank-account.entity';
import { ACCOUNT_STATUSES } from '../../domain/enums/account-status';
import { ACCOUNT_TYPES } from '../../domain/enums/account-type';

/**
 * Chuyển BankAccount (có Money/Date) <-> JSON để lưu Redis.
 * decode trả `undefined` khi payload hỏng/lệch schema → cache coi như MISS và đọc lại DB,
 * không bao giờ trả dữ liệu méo cho client.
 */
interface CachedAccount {
  id: string;
  userId: string;
  accountNumber: string;
  accountName: string;
  accountType: string;
  currentBalance: string;
  currency: string;
  status: string;
  createdAt: string;
  closedAt: string | null;
}

interface CachedPage {
  items: CachedAccount[];
  total: number;
}

function toCached(account: BankAccount): CachedAccount {
  return {
    id: account.id,
    userId: account.userId,
    accountNumber: account.accountNumber,
    accountName: account.accountName,
    accountType: account.accountType,
    currentBalance: account.currentBalance.toDecimalString(),
    currency: account.currency,
    status: account.status,
    createdAt: account.createdAt.toISOString(),
    closedAt: account.closedAt?.toISOString() ?? null,
  };
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function parseDate(value: unknown): Date | undefined {
  if (!isString(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function fromCached(value: unknown): BankAccount | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;

  if (
    !isString(raw.id) ||
    !isString(raw.userId) ||
    !isString(raw.accountNumber) ||
    !isString(raw.accountName) ||
    !isString(raw.accountType) ||
    !(ACCOUNT_TYPES as readonly string[]).includes(raw.accountType) ||
    !isString(raw.status) ||
    !(ACCOUNT_STATUSES as readonly string[]).includes(raw.status) ||
    raw.currency !== 'VND' ||
    !isString(raw.currentBalance) ||
    !/^\d+$/.test(raw.currentBalance)
  ) {
    return undefined;
  }

  const createdAt = parseDate(raw.createdAt);
  if (createdAt === undefined) return undefined;

  let closedAt: Date | null = null;
  if (raw.closedAt !== null) {
    const parsed = parseDate(raw.closedAt);
    if (parsed === undefined) return undefined;
    closedAt = parsed;
  }

  return {
    id: raw.id,
    userId: raw.userId,
    accountNumber: raw.accountNumber,
    accountName: raw.accountName,
    accountType: raw.accountType as BankAccount['accountType'],
    currentBalance: Money.fromString(raw.currentBalance),
    currency: 'VND',
    status: raw.status as BankAccount['status'],
    createdAt,
    closedAt,
  };
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function encodeAccount(account: BankAccount): string {
  return JSON.stringify(toCached(account));
}

export function decodeAccount(raw: string): BankAccount | undefined {
  return fromCached(safeParse(raw));
}

export function encodePage(page: AccountPage): string {
  const cached: CachedPage = {
    items: page.items.map(toCached),
    total: page.total,
  };
  return JSON.stringify(cached);
}

export function decodePage(raw: string): AccountPage | undefined {
  const parsed = safeParse(raw);
  if (parsed === null || typeof parsed !== 'object') return undefined;
  const { items, total } = parsed as Record<string, unknown>;
  if (!Array.isArray(items) || !Number.isInteger(total) || (total as number) < 0) {
    return undefined;
  }
  const accounts: BankAccount[] = [];
  for (const item of items) {
    const account = fromCached(item);
    if (account === undefined) return undefined;
    accounts.push(account);
  }
  return { items: accounts, total: total as number };
}
