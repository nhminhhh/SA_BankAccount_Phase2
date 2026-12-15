import { successResponse, errorResponse } from '@src/common/http/swagger/response.schemas';
import { transferResponseSchema } from './dto/money-movement-response.schema';
import {
  Body,
  Controller,
  Post,
  Headers,
  Res,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags, ApiHeader } from '@nestjs/swagger';
import { CurrentUser, RateLimit } from '../../../../common/security/decorators';
import { AccessTokenPayload } from '../../../../common/security/ports';
import { TransferRecord } from '../../application/ports/unit-of-work.port';
import { TransferMoneyDto } from './dto/transfer-money.dto';
import { TransferMoneyUseCase } from '../../application/use-cases/transfer-money.use-case';
import { parseIdempotencyKeyHeader } from './idempotency-key.util';

function toTransferResponse(record: TransferRecord) {
  return {
    id: record.id,
    sourceAccountId: record.sourceAccountId,
    destinationAccountId: record.destinationAccountId,
    initiatedByUserId: record.initiatedByUserId,
    amount: record.amount,
    description: record.description,
    idempotencyKey: record.idempotencyKey,
    status: record.status,
    createdAt: record.createdAt,
  };
}

@ApiTags('Money Movement')
@ApiBearerAuth('access-token')
@ApiResponse(errorResponse(400, 'VALIDATION_ERROR: dữ liệu đầu vào không hợp lệ.'))
@ApiResponse(errorResponse(500, 'INTERNAL_ERROR: lỗi nội bộ hệ thống.'))
@ApiResponse(errorResponse(401, 'UNAUTHORIZED: thiếu hoặc không chấp nhận access token.'))
@Controller('transfers')
export class TransfersController {
  constructor(
    private readonly transferMoneyUseCase: TransferMoneyUseCase,
  ) {}

  @ApiOperation({ summary: 'Transfer money between two accounts (UC-08)' })
  @ApiHeader({
    name: 'Idempotency-Key',
    description: 'Khóa không rỗng do client tạo; được trim và dùng cùng tài khoản nguồn để nhận lại kết quả giao dịch trước đó. Khi thử lại, gửi cùng khóa và payload.',
    required: true,
    schema: { type: 'string', minLength: 16, maxLength: 128, example: 'transfer-20261020-001' },
  })
  @ApiResponse(successResponse(201, 'Transfer successfully created', transferResponseSchema))
  @ApiResponse(successResponse(200, 'Replay of existing transfer with identical Idempotency-Key', transferResponseSchema))
  @ApiResponse(errorResponse(400, 'VALIDATION_ERROR hoặc SAME_ACCOUNT_TRANSFER'))
  @ApiResponse(errorResponse(404, 'ACCOUNT_NOT_FOUND: Source or destination account not found'))
  @ApiResponse(errorResponse(409, 'INSUFFICIENT_FUNDS, ACCOUNT_NOT_ACTIVE hoặc IDEMPOTENCY_KEY_CONFLICT'))
  @ApiResponse(errorResponse(503, 'SERVICE_UNAVAILABLE: tài khoản tạm thời bận do tranh chấp khóa hoặc hàng đợi đầy'))
  @RateLimit({ max: 60, windowMs: 60_000 })
  @Post()
  async transfer(
    @Body() dto: TransferMoneyDto,
    @CurrentUser() user: AccessTokenPayload,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const normalizedKey = parseIdempotencyKeyHeader(idempotencyKey, { required: true });

    const result = await this.transferMoneyUseCase.execute({
      sourceAccountId: dto.sourceAccountId,
      destinationAccountNumber: dto.destinationAccountNumber,
      amount: dto.amount,
      description: dto.description,
      initiatedByUserId: user.sub,
      idempotencyKey: normalizedKey,
    });

    if (result.isReplay) {
      res.status(HttpStatus.OK);
    } else {
      res.status(HttpStatus.CREATED);
    }

    return toTransferResponse(result.transfer);
  }
}
