import {
  UnitOfWorkPort,
  TransactionExecutionResult,
} from '../ports/unit-of-work.port';
import { InsufficientFundsError } from '../../domain/errors';
import { executeSingleAccountTransaction } from './single-account-transaction.helper';

export interface WithdrawMoneyCommand {
  accountId: string;
  userId: string;
  amount: string;
  description?: string;
  idempotencyKey?: string;
}

export class WithdrawMoneyUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
  ) {}

  async execute(command: WithdrawMoneyCommand): Promise<TransactionExecutionResult> {
    return executeSingleAccountTransaction(this.unitOfWork, {
      ...command,
      transactionType: 'DEBIT',
      referenceType: 'CASH_WITHDRAWAL',
      computeNextBalance: (currentMoney, withdrawMoney) => {
        if (!currentMoney.isGreaterThanOrEqual(withdrawMoney)) {
          throw new InsufficientFundsError();
        }
        return currentMoney.subtract(withdrawMoney);
      },
    });
  }
}
