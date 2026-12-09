export const UNIT_OF_WORK = Symbol("UNIT_OF_WORK");

export type TransactionType = "CREDIT" | "DEBIT";

export type TransactionReferenceType =
  | "OPENING_DEPOSIT"
  | "CASH_DEPOSIT"
  | "CASH_WITHDRAWAL"
  | "TRANSFER_IN"
  | "TRANSFER_OUT";

export interface AccountSnapshot {
  id: string;
  userId: string;
  currentBalance: string;
  status: "ACTIVE" | "CLOSED";
  accountNumber?: string;
}

export interface CreateTransactionEntryInput {
  accountId: string;
  transferId?: string | null;
  transactionType: TransactionType;
  referenceType: TransactionReferenceType;
  amount: string;
  balanceAfter: string;
  description?: string | null;
  idempotencyKey?: string | null;
  requestHash?: string | null;
}

export interface TransactionEntryRecord {
  id: string;
  accountId: string;
  transferId: string | null;
  transactionType: TransactionType;
  referenceType: TransactionReferenceType;
  amount: string;
  balanceAfter: string;
  status: string;
  description: string | null;
  idempotencyKey: string | null;
  requestHash: string | null;
  createdAt: Date;
}

export interface TransactionExecutionResult {
  transaction: TransactionEntryRecord;
  isReplay: boolean;
}

export interface CreateTransferInput {
  sourceAccountId: string;
  destinationAccountId: string;
  initiatedByUserId: string;
  amount: string;
  description?: string | null;
  idempotencyKey: string;
  requestHash: string;
}

export interface TransferRecord {
  id: string;
  sourceAccountId: string;
  destinationAccountId: string;
  initiatedByUserId: string;
  amount: string;
  description: string | null;
  idempotencyKey: string;
  requestHash: string | null;
  status: string;
  createdAt: Date;
}

export interface TransferExecutionResult {
  transfer: TransferRecord;
  isReplay: boolean;
}

export interface MoneyMovementTransactionContext {
  accounts: {
    lockForUpdate(accountId: string): Promise<AccountSnapshot | null>;
    findByAccountNumber(accountNumber: string): Promise<AccountSnapshot | null>;
    updateBalance(accountId: string, newBalance: string): Promise<void>;
  };

  transactions: {
    findByAccountAndIdempotencyKey(
      accountId: string,
      idempotencyKey: string,
    ): Promise<TransactionEntryRecord | null>;
    create(input: CreateTransactionEntryInput): Promise<TransactionEntryRecord>;
  };

  transfers: {
    findBySourceAndIdempotencyKey(
      sourceAccountId: string,
      idempotencyKey: string,
    ): Promise<TransferRecord | null>;

    create(input: CreateTransferInput): Promise<TransferRecord>;
  };
}

export interface UnitOfWorkExecuteOptions {
  partitionKeys?: readonly string[];
}

export interface UnitOfWorkPort {
  findAccountIdByNumber?(accountNumber: string): Promise<string | null>;
  execute<T>(
    work: (ctx: MoneyMovementTransactionContext) => Promise<T>,
    options?: UnitOfWorkExecuteOptions,
  ): Promise<T>;
}
