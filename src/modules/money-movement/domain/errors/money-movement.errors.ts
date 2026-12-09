import { AppError, ErrorDetail } from '../../../../common/domain/errors/app.error';

export class InsufficientFundsError extends AppError {
  readonly errorCode = 'INSUFFICIENT_FUNDS';
  readonly httpStatus = 409;

  constructor(message = 'Insufficient funds', details?: ErrorDetail[]) {
    super(
      message,
      details ?? [{ field: 'amount', reason: 'exceeds_available_balance' }],
    );
  }
}

export class AccountNotFoundError extends AppError {
  readonly errorCode = 'ACCOUNT_NOT_FOUND';
  readonly httpStatus = 404;

  constructor(message = 'Account not found') {
    super(message);
  }
}

export class AccountClosedError extends AppError {
  readonly errorCode = 'ACCOUNT_NOT_ACTIVE';
  readonly httpStatus = 409;

  constructor(message = 'Account is closed or not active') {
    super(message);
  }
}

export class SameSourceDestinationError extends AppError {
  readonly errorCode = 'SAME_ACCOUNT_TRANSFER';
  readonly httpStatus = 400;

  constructor(message = 'Source and destination accounts must be different') {
    super(message);
  }
}

export class IdempotencyKeyConflictError extends AppError {
  readonly errorCode = 'IDEMPOTENCY_KEY_CONFLICT';
  readonly httpStatus = 409;

  constructor(
    message = 'Idempotency key has already been used with a different request payload',
  ) {
    super(message);
  }
}

/** @deprecated Use IdempotencyKeyConflictError */
export { IdempotencyKeyConflictError as IdempotencyKeyReusedError };

export class ServiceBusyError extends AppError {
  readonly errorCode = 'SERVICE_UNAVAILABLE';
  readonly httpStatus = 503;

  constructor(
    message = 'Account is temporarily busy under high contention; please retry',
  ) {
    super(message);
  }
}
