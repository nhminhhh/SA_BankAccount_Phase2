import { generateAccountNumber } from '@src/modules/accounts/infrastructure/persistence/prisma-account.repository';

describe('generateAccountNumber', () => {
  afterEach(() => {
    jest.resetModules();
    jest.dontMock('node:crypto');
  });

  it('sinh chuỗi đúng 12 chữ số và không bao giờ toàn số 0', () => {
    for (let i = 0; i < 50; i += 1) {
      const accountNumber = generateAccountNumber();
      expect(accountNumber).toMatch(/^\d{12}$/);
      expect(accountNumber).not.toBe('000000000000');
    }
  });

  it('gọi randomInt với cận dưới 1 và cận trên 1_000_000_000_000', () => {
    const mockRandomInt = jest.fn(() => 1);
    let isolatedGenerateAccountNumber!: typeof generateAccountNumber;

    jest.isolateModules(() => {
      jest.doMock('node:crypto', () => ({
        randomInt: mockRandomInt,
      }));
      ({
        generateAccountNumber: isolatedGenerateAccountNumber,
      } = require('@src/modules/accounts/infrastructure/persistence/prisma-account.repository'));
    });

    const accountNumber = isolatedGenerateAccountNumber();

    expect(mockRandomInt).toHaveBeenCalledWith(1, 1_000_000_000_000);
    expect(accountNumber).toBe('000000000001');
  });
});
