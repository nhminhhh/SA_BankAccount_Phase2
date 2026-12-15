import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TransactionTypeDto } from './create-transaction.dto';
import { MAX_CURSOR_LENGTH } from '../../../application/pagination/transaction-cursor';

function parsePositiveInteger(value: unknown): unknown {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    return Number(value);
  }
  return value;
}

/**
 * Query sao kê — keyset (cursor) pagination. Không còn `page`: gửi `?page=` sẽ bị 400
 * (forbidNonWhitelisted) để client cũ phát hiện ngay thay vì âm thầm nhận sai trang.
 */
export class ListTransactionsQueryDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, example: 20, default: 20, description: 'Số bút toán mỗi trang (tối đa 100)' })
  @IsOptional()
  @Transform(({ value }) => parsePositiveInteger(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    type: 'string',
    maxLength: MAX_CURSOR_LENGTH,
    pattern: '^[A-Za-z0-9_-]+$',
    description: 'Cursor mờ lấy từ `pagination.nextCursor` của trang trước. Bỏ trống để lấy trang đầu (mới nhất).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CURSOR_LENGTH)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'cursor must be a base64url string' })
  cursor?: string;

  @ApiPropertyOptional({
    enum: TransactionTypeDto,
    description: 'Filter by transaction type: CREDIT (deposit/transfer in) or DEBIT (withdraw/transfer out)'
  })
  @IsOptional()
  @IsEnum(TransactionTypeDto)
  type?: TransactionTypeDto;

  @ApiPropertyOptional({
    format: 'date-time', example: '2026-09-01T00:00:00.000Z',
    description: 'Filter start date (ISO 8601 format), phải <= to'
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time', example: '2026-09-30T23:59:59.999Z',
    description: 'Filter end date (ISO 8601 format), phải >= from'
  })
  @IsOptional()
  @IsISO8601()
  to?: string;
}
