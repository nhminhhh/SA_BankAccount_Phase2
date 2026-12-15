import { Money } from '../../../../common/domain/value-objects/money.value-object';
import { ValidationError } from '../../../../common/domain/errors/common.errors';
import { computeTransactionRequestHash } from '../idempotency-hash.util';
import {
  UnitOfWorkPort,
  TransactionExecutionResult,
} from '../ports/unit-of-work.port';
import {
  AccountNotFoundError,
  AccountClosedError,
  IdempotencyKeyConflictError,
} from '../../domain/errors';

export interface DepositMoneyCommand {
  accountId: string;
  userId: string;
  amount: string;
  description?: string;
  idempotencyKey?: string;
}

export class DepositMoneyUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
  ) {}

  async execute(command: DepositMoneyCommand): Promise<TransactionExecutionResult> {
    const requestHash = command.idempotencyKey !== undefined
      ? computeTransactionRequestHash({
          accountId: command.accountId,
          transactionType: 'CREDIT',
          amount: command.amount,
          description: command.description ?? null,
        })
      : null;

    return this.unitOfWork.execute(async (ctx) => {
      const account = await ctx.accounts.lockForUpdate(command.accountId);
      if (!account || account.userId !== command.userId) {
        throw new AccountNotFoundError();
      }

      if (command.idempotencyKey !== undefined) {
        const existing = await ctx.transactions.findByAccountAndIdempotencyKey(
          command.accountId,
          command.idempotencyKey,
        );

        if (existing) {
          const matchesPayload = existing.requestHash !== null
            ? existing.requestHash === requestHash
            : (
                existing.transactionType === 'CREDIT' &&
                existing.amount === command.amount &&
                (existing.description ?? null) === (command.description ?? null)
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
      const depositMoney = Money.fromString(command.amount, { allowZero: false });
      const newBalanceMoney = currentMoney.add(depositMoney);
      if (newBalanceMoney.exceedsMax()) {
        throw new ValidationError([
          { field: 'amount', reason: 'amount_out_of_range' },
        ]);
      }
      const newBalance = newBalanceMoney.toDecimalString();

      await ctx.accounts.updateBalance(account.id, newBalance);
      const transactionRecord = await ctx.transactions.create({
        accountId: account.id,
        transactionType: 'CREDIT',
        referenceType: 'CASH_DEPOSIT',
        amount: command.amount,
        balanceAfter: newBalance,
        description: command.description ?? null,
        idempotencyKey: command.idempotencyKey ?? null,
        requestHash,
      });

      return { transaction: transactionRecord, isReplay: false };
    }, { partitionKeys: [command.accountId] });
  }
}
