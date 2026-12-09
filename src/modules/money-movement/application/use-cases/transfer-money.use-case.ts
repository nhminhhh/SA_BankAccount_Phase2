import { Money } from '../../../../common/domain/value-objects/money.value-object';
import { ValidationError } from '../../../../common/domain/errors/common.errors';
import { computeTransferRequestHash } from '../idempotency-hash.util';
import {
  UnitOfWorkPort,
  MoneyMovementTransactionContext,
  TransferExecutionResult,
} from '../ports/unit-of-work.port';
import {
  AccountNotFoundError,
  AccountClosedError,
  IdempotencyKeyConflictError,
  InsufficientFundsError,
  SameSourceDestinationError,
} from '../../domain/errors';

export interface TransferMoneyCommand {
  sourceAccountId: string;
  destinationAccountNumber: string;
  initiatedByUserId: string;
  amount: string;
  idempotencyKey: string;
  description?: string;
}

export class TransferMoneyUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
  ) {}

  async execute(command: TransferMoneyCommand): Promise<TransferExecutionResult> {
    const requestHash = computeTransferRequestHash({
      sourceAccountId: command.sourceAccountId,
      destinationAccountNumber: command.destinationAccountNumber,
      amount: command.amount,
      description: command.description ?? null,
    });

    const destAccountId = this.unitOfWork.findAccountIdByNumber
      ? await this.unitOfWork.findAccountIdByNumber(command.destinationAccountNumber)
      : null;
    const partitionKeys = destAccountId
      ? [command.sourceAccountId, destAccountId]
      : [command.sourceAccountId];

    return this.unitOfWork.execute(async (ctx: MoneyMovementTransactionContext) => {
      const destSnapshot = await ctx.accounts.findByAccountNumber(command.destinationAccountNumber);

      if (!destSnapshot || destSnapshot.id === command.sourceAccountId) {
        const sourceAccount = await ctx.accounts.lockForUpdate(command.sourceAccountId);
        if (!sourceAccount || sourceAccount.userId !== command.initiatedByUserId) {
          throw new AccountNotFoundError('Source account not found');
        }

        const existingTransfer = await ctx.transfers.findBySourceAndIdempotencyKey(
          command.sourceAccountId,
          command.idempotencyKey,
        );

        if (existingTransfer) {
          throw new IdempotencyKeyConflictError();
        }

        if (!destSnapshot) {
          throw new AccountNotFoundError('Destination account not found');
        }

        throw new SameSourceDestinationError();
      }

      const [firstId, secondId] =
        command.sourceAccountId < destSnapshot.id
          ? [command.sourceAccountId, destSnapshot.id]
          : [destSnapshot.id, command.sourceAccountId];

      const firstAccount = await ctx.accounts.lockForUpdate(firstId);
      const secondAccount = await ctx.accounts.lockForUpdate(secondId);

      const sourceAccount = firstId === command.sourceAccountId ? firstAccount : secondAccount;
      const destAccount = firstId === command.sourceAccountId ? secondAccount : firstAccount;

      if (!sourceAccount || sourceAccount.userId !== command.initiatedByUserId) {
        throw new AccountNotFoundError('Source account not found');
      }

      // Authorize ownership before returning a previous result. Account state
      // only gates new transfers, not replay of an already completed transfer.
      const existingTransfer = await ctx.transfers.findBySourceAndIdempotencyKey(
        command.sourceAccountId,
        command.idempotencyKey,
      );

      if (existingTransfer) {
        const matchesPayload = existingTransfer.requestHash !== null
          ? existingTransfer.requestHash === requestHash
          : (
              existingTransfer.destinationAccountId === destSnapshot.id &&
              existingTransfer.amount === command.amount &&
              (existingTransfer.description ?? null) === (command.description ?? null)
            );

        if (!matchesPayload) {
          throw new IdempotencyKeyConflictError();
        }

        return { transfer: existingTransfer, isReplay: true };
      }

      if (sourceAccount.status === 'CLOSED') {
        throw new AccountClosedError('Source account is closed');
      }

      if (!destAccount) {
        throw new AccountNotFoundError('Destination account not found');
      }

      if (destAccount.status === 'CLOSED') {
        throw new AccountClosedError('Destination account is closed');
      }

      const sourceBalance = Money.fromString(sourceAccount.currentBalance);
      const destBalance = Money.fromString(destAccount.currentBalance);
      const transferAmount = Money.fromString(command.amount, { allowZero: false });

      if (!sourceBalance.isGreaterThanOrEqual(transferAmount)) {
        throw new InsufficientFundsError();
      }

      const newSourceBalance = sourceBalance.subtract(transferAmount).toDecimalString();
      const newDestBalanceMoney = destBalance.add(transferAmount);
      if (newDestBalanceMoney.exceedsMax()) {
        throw new ValidationError([
          { field: 'amount', reason: 'amount_out_of_range' },
        ]);
      }
      const newDestBalance = newDestBalanceMoney.toDecimalString();

      await ctx.accounts.updateBalance(sourceAccount.id, newSourceBalance);
      await ctx.accounts.updateBalance(destAccount.id, newDestBalance);

      const transferRecord = await ctx.transfers.create({
        sourceAccountId: sourceAccount.id,
        destinationAccountId: destAccount.id,
        initiatedByUserId: command.initiatedByUserId,
        amount: command.amount,
        idempotencyKey: command.idempotencyKey,
        requestHash,
        description: command.description ?? null,
      });

      await ctx.transactions.create({
        accountId: sourceAccount.id,
        transferId: transferRecord.id,
        transactionType: 'DEBIT',
        referenceType: 'TRANSFER_OUT',
        amount: command.amount,
        balanceAfter: newSourceBalance,
        description: command.description ?? null,
        idempotencyKey: null,
        requestHash: null,
      });

      await ctx.transactions.create({
        accountId: destAccount.id,
        transferId: transferRecord.id,
        transactionType: 'CREDIT',
        referenceType: 'TRANSFER_IN',
        amount: command.amount,
        balanceAfter: newDestBalance,
        description: command.description ?? null,
        idempotencyKey: null,
        requestHash: null,
      });

      return { transfer: transferRecord, isReplay: false };
    }, { partitionKeys });
  }
}
