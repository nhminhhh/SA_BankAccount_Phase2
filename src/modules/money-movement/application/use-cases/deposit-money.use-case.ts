import { ValidationError } from '../../../../common/domain/errors/common.errors';
import {
  UnitOfWorkPort,
  TransactionExecutionResult,
} from '../ports/unit-of-work.port';
import { executeSingleAccountTransaction } from './single-account-transaction.helper';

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
    return executeSingleAccountTransaction(this.unitOfWork, {
      ...command,
      transactionType: 'CREDIT',
      referenceType: 'CASH_DEPOSIT',
      computeNextBalance: (currentMoney, depositMoney) => {
        const next = currentMoney.add(depositMoney);
        if (next.exceedsMax()) {
          throw new ValidationError([
            { field: 'amount', reason: 'amount_out_of_range' },
          ]);
        }
        return next;
      },
    });
  }
}
