import { createHash } from 'node:crypto';

export interface TransferRequestHashInput {
  sourceAccountId: string;
  destinationAccountNumber: string;
  amount: string;
  description?: string | null;
}

export interface TransactionRequestHashInput {
  accountId: string;
  transactionType: 'CREDIT' | 'DEBIT';
  amount: string;
  description?: string | null;
}

export function computeTransferRequestHash(input: TransferRequestHashInput): string {
  const canonicalPayload = JSON.stringify({
    sourceAccountId: input.sourceAccountId,
    destinationAccountNumber: input.destinationAccountNumber,
    amount: input.amount,
    description: input.description ?? null,
  });
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

export function computeTransactionRequestHash(input: TransactionRequestHashInput): string {
  const canonicalPayload = JSON.stringify({
    accountId: input.accountId,
    transactionType: input.transactionType,
    amount: input.amount,
    description: input.description ?? null,
  });
  return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}
