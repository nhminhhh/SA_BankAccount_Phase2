import { Money } from '../../../../common/domain/value-objects/money.value-object';
import { computeTransactionRequestHash } from '../idempotency-hash.util';
import {
  UnitOfWorkPort,
  TransactionExecutionResult,
  TransactionReferenceType,
  TransactionType,
} from '../ports/unit-of-work.port';
import {
  AccountNotFoundError,
  AccountClosedError,
  IdempotencyKeyConflictError,
} from '../../domain/errors';

export interface SingleAccountTransactionInput {
  accountId: string;
  userId: string;
  amount: string;
  description?: string;
  idempotencyKey?: string;
  transactionType: TransactionType;
  referenceType: TransactionReferenceType;
  computeNextBalance: (currentBalance: Money, txAmount: Money) => Money;
}

/**
 * Shared atomic execution for single-account money movements (deposit / withdrawal):
 * locks the account row, enforces ownership, checks idempotency replay/conflict,
 * validates active status, and persists the balance update + ledger entry.
 */
export async function executeSingleAccountTransaction(
  unitOfWork: UnitOfWorkPort,
  input: SingleAccountTransactionInput,
): Promise<TransactionExecutionResult> {
  const requestHash = input.idempotencyKey !== undefined
    ? computeTransactionRequestHash({
        accountId: input.accountId,
        transactionType: input.transactionType,
        amount: input.amount,
        description: input.description ?? null,
      })
    : null;

  return unitOfWork.execute(async (ctx) => {
    const account = await ctx.accounts.lockForUpdate(input.accountId);
    if (!account || account.userId !== input.userId) {
      throw new AccountNotFoundError();
    }

    if (input.idempotencyKey !== undefined) {
      const existing = await ctx.transactions.findByAccountAndIdempotencyKey(
        input.accountId,
        input.idempotencyKey,
      );

      if (existing) {
        const matchesPayload = existing.requestHash !== null
          ? existing.requestHash === requestHash
          : (
              existing.transactionType === input.transactionType &&
              existing.amount === input.amount &&
              (existing.description ?? null) === (input.description ?? null)
            );

        if (!matchesPayload) {
          throw new IdempotencyKeyConflictError();
        }

        return { transaction: existing, isReplay: true };
      }
    }

    if (account.status === 'CLOSED') {
      throw new AccountClosedError();
    }

    const currentMoney = Money.fromString(account.currentBalance);
    const txAmount = Money.fromString(input.amount, { allowZero: false });
    const newBalance = input.computeNextBalance(currentMoney, txAmount).toDecimalString();

    await ctx.accounts.updateBalance(account.id, newBalance);
    const transactionRecord = await ctx.transactions.create({
      accountId: account.id,
      transactionType: input.transactionType,
      referenceType: input.referenceType,
      amount: input.amount,
      balanceAfter: newBalance,
      description: input.description ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      requestHash,
    });

    return { transaction: transactionRecord, isReplay: false };
  }, { partitionKeys: [input.accountId] });
}
