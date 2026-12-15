import { AppError } from '@src/common/domain/errors/app.error';

export class AccountCloseConflictError extends AppError {
  readonly errorCode = 'ACCOUNT_CLOSE_CONFLICT';
  readonly httpStatus = 409;

  constructor(
    message = 'Account state changed concurrently during close; please retry',
  ) {
    super(message);
  }
}
