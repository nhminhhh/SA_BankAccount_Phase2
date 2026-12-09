import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ValidationError } from '@src/common/domain/errors/common.errors';
import { TransferMoneyDto } from '@src/modules/money-movement/presentation/http/dto/transfer-money.dto';
import { AccountIdParamsDto } from '@src/modules/money-movement/presentation/http/dto/account-id-params.dto';
import { parseIdempotencyKeyHeader } from '@src/modules/money-movement/presentation/http/idempotency-key.util';

describe('Money Movement HTTP Validation', () => {
  describe('TransferMoneyDto', () => {
    const validBase = {
      sourceAccountId: '81ed4895-3bc6-46c9-b7b2-c0e86b978a10',
      destinationAccountNumber: '100000012345',
      amount: '100000',
    };

    it('chấp nhận destinationAccountNumber hợp lệ (1-20 chữ số)', () => {
      for (const destinationAccountNumber of ['100000012345', '12345678901234567890']) {
        const dto = plainToInstance(TransferMoneyDto, {
          ...validBase,
          destinationAccountNumber,
        });
        expect(validateSync(dto)).toHaveLength(0);
      }
    });

    it.each(['', 'ACC12345', '1000 0001', '123456789012345678901'])(
      'từ chối destinationAccountNumber không hợp lệ: %p',
      (destinationAccountNumber) => {
        const dto = plainToInstance(TransferMoneyDto, {
          ...validBase,
          destinationAccountNumber,
        });
        const errors = validateSync(dto);
        expect(errors.some((e) => e.property === 'destinationAccountNumber')).toBe(true);
      },
    );
  });

  describe('AccountIdParamsDto', () => {
    it('chấp nhận UUID v4 hợp lệ', () => {
      const dto = plainToInstance(AccountIdParamsDto, {
        accountId: '81ed4895-3bc6-46c9-b7b2-c0e86b978a10',
      });
      expect(validateSync(dto)).toHaveLength(0);
    });

    it.each(['not-a-uuid', '81ed4895-3bc6-16c9-b7b2-c0e86b978a10'])(
      'từ chối accountId không phải UUID v4: %p',
      (accountId) => {
        const dto = plainToInstance(AccountIdParamsDto, { accountId });
        const errors = validateSync(dto);
        expect(errors.some((e) => e.property === 'accountId')).toBe(true);
      },
    );
  });

  describe('parseIdempotencyKeyHeader', () => {
    it('trả về key đã trim khi hợp lệ', () => {
      expect(
        parseIdempotencyKeyHeader('  transfer-20261208-001  ', { required: true }),
      ).toBe('transfer-20261208-001');
      expect(parseIdempotencyKeyHeader('x'.repeat(16), { required: true })).toBe(
        'x'.repeat(16),
      );
      expect(parseIdempotencyKeyHeader('x'.repeat(128), { required: true })).toBe(
        'x'.repeat(128),
      );
    });

    it.each([undefined, '', '   ', 'x'.repeat(15), 'x'.repeat(129)])(
      'ném ValidationError (400 VALIDATION_ERROR) khi required=true với giá trị %p',
      (raw) => {
        let caught: unknown;
        try {
          parseIdempotencyKeyHeader(raw, { required: true });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ValidationError);
        expect(caught).toMatchObject({
          errorCode: 'VALIDATION_ERROR',
          httpStatus: 400,
          details: [{ field: 'Idempotency-Key', reason: 'must_be_16_to_128_characters' }],
        });
      },
    );

    it('trả về undefined khi required=false và header bị bỏ qua', () => {
      expect(parseIdempotencyKeyHeader(undefined, { required: false })).toBeUndefined();
    });

    it.each(['', 'short', 'x'.repeat(129)])(
      'ném ValidationError khi required=false nhưng header có giá trị không hợp lệ: %p',
      (raw) => {
        expect(() => parseIdempotencyKeyHeader(raw, { required: false })).toThrow(
          ValidationError,
        );
      },
    );
  });
});
