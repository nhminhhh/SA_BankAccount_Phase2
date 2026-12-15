import { successResponse, errorResponse } from '@src/common/http/swagger/response.schemas';
import { transactionResponseSchema } from './dto/money-movement-response.schema';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CursorPaginated } from '../../../../common/http/interceptors/response-envelope.interceptor';
import { CurrentUser } from '../../../../common/security/decorators';
import { AccessTokenPayload } from '../../../../common/security/ports';
import { TransactionEntryRecord } from '../../application/ports/unit-of-work.port';
import { AccountIdParamsDto } from './dto/account-id-params.dto';
import { CreateTransactionDto, TransactionTypeDto } from './dto/create-transaction.dto';
import { ListTransactionsQueryDto } from './dto/list-transactions-query.dto';
import { DepositMoneyUseCase } from '../../application/use-cases/deposit-money.use-case';
import { WithdrawMoneyUseCase } from '../../application/use-cases/withdraw-money.use-case';
import { GetTransactionHistoryUseCase } from '../../application/use-cases/get-transaction-history.use-case';
import { parseIdempotencyKeyHeader } from './idempotency-key.util';

function toTransactionResponse(record: TransactionEntryRecord) {
  return {
    id: record.id,
    accountId: record.accountId,
    transferId: record.transferId,
    transactionType: record.transactionType,
    referenceType: record.referenceType,
    amount: record.amount,
    balanceAfter: record.balanceAfter,
    status: record.status,
    description: record.description,
    createdAt: record.createdAt,
  };
}

@ApiTags('Money Movement')
@ApiBearerAuth('access-token')
@ApiResponse(errorResponse(400, 'VALIDATION_ERROR: dữ liệu đầu vào không hợp lệ.'))
@ApiResponse(errorResponse(500, 'INTERNAL_ERROR: lỗi nội bộ hệ thống.'))
@ApiResponse(errorResponse(401, 'UNAUTHORIZED: thiếu hoặc không chấp nhận access token.'))
@Controller('accounts')
export class TransactionController {
  constructor(
    private readonly depositMoneyUseCase: DepositMoneyUseCase,
    private readonly withdrawMoneyUseCase: WithdrawMoneyUseCase,
    private readonly getTransactionHistoryUseCase: GetTransactionHistoryUseCase,
  ) {}

  @ApiOperation({ summary: 'Create a deposit or withdrawal transaction (UC-05, UC-06)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Khóa idempotency tùy chọn (16–128 ký tự sau trim). Nếu gửi lại cùng khóa và payload sẽ trả HTTP 200 với giao dịch cũ; khác payload trả 409 IDEMPOTENCY_KEY_CONFLICT.',
    schema: { type: 'string', minLength: 16, maxLength: 128, example: 'tx-20261208-000001' },
  })
  @ApiResponse(successResponse(200, 'Replay of existing transaction with identical Idempotency-Key', transactionResponseSchema))
  @ApiResponse(successResponse(201, 'Transaction executed successfully', transactionResponseSchema))
  @ApiResponse(errorResponse(400, 'VALIDATION_ERROR: Invalid amount, transaction type or Idempotency-Key'))
  @ApiResponse(errorResponse(404, 'ACCOUNT_NOT_FOUND: Account not found or not owned by user'))
  @ApiResponse(errorResponse(409, 'INSUFFICIENT_FUNDS, ACCOUNT_NOT_ACTIVE hoặc IDEMPOTENCY_KEY_CONFLICT'))
  @ApiResponse(errorResponse(503, 'SERVICE_UNAVAILABLE: tài khoản tạm thời bận do tranh chấp khóa hoặc hàng đợi đầy'))
  @ApiParam({ name: 'accountId', description: 'UUID of the bank account', format: 'uuid' })
  @Post(':accountId/transactions')
  async createTransaction(
    @Param() params: AccountIdParamsDto,
    @Body() dto: CreateTransactionDto,
    @CurrentUser() user: AccessTokenPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const normalizedKey = parseIdempotencyKeyHeader(idempotencyKey, { required: false });

    const result = dto.type === TransactionTypeDto.CREDIT
      ? await this.depositMoneyUseCase.execute({
          accountId: params.accountId,
          userId: user.sub,
          amount: dto.amount,
          description: dto.description,
          idempotencyKey: normalizedKey,
        })
      : await this.withdrawMoneyUseCase.execute({
          accountId: params.accountId,
          userId: user.sub,
          amount: dto.amount,
          description: dto.description,
          idempotencyKey: normalizedKey,
        });

    res.status(result.isReplay ? HttpStatus.OK : HttpStatus.CREATED);
    return toTransactionResponse(result.transaction);
  }

  @ApiOperation({
    summary: 'Get transaction history with cursor (keyset) pagination and filters (UC-06)',
    description: 'Sắp xếp mới nhất trước. Lật trang bằng cách gửi lại pagination.nextCursor vào ?cursor=; hasMore=false là trang cuối. from phải <= to.',
  })
  @ApiParam({ name: 'accountId', description: 'UUID of the bank account', format: 'uuid' })
  @ApiResponse(successResponse(200, 'Cursor-paginated list of transactions', transactionResponseSchema, 'cursor'))
  @ApiResponse(errorResponse(404, 'ACCOUNT_NOT_FOUND: Account not found or not owned by authenticated user'))
  @Get(':accountId/transactions')
  async getTransactions(
    @Param() params: AccountIdParamsDto,
    @Query() query: ListTransactionsQueryDto,
    @CurrentUser() user: AccessTokenPayload,
  ) {
    const result = await this.getTransactionHistoryUseCase.execute({
      accountId: params.accountId,
      userId: user.sub,
      limit: query.limit ?? 20,
      cursor: query.cursor,
      type: query.type,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
    });

    return new CursorPaginated(
      result.items,
      result.limit,
      result.nextCursor,
      result.hasMore,
    );
  }
}
