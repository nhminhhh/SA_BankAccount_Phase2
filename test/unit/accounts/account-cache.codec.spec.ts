import { Money } from '@src/common/domain/value-objects/money.value-object';
import {
  decodeAccount,
  decodePage,
  encodeAccount,
  encodePage,
} from '@src/modules/accounts/infrastructure/cache/account-cache.codec';
import { makeAccount } from '../../helpers/fake-account-repository';

describe('account cache codec', () => {
  const closed = makeAccount({
    status: 'CLOSED',
    accountType: 'SAVINGS',
    currentBalance: Money.fromString('123456789012345678'),
    closedAt: new Date('2026-11-01T10:00:00.000Z'),
  });

  it('round-trip giữ nguyên mọi field, kể cả số tiền lớn và closedAt', () => {
    const decoded = decodeAccount(encodeAccount(closed));
    expect(decoded).toEqual(closed);
    expect(decoded!.currentBalance.toDecimalString()).toBe('123456789012345678');
    expect(decoded!.closedAt).toEqual(new Date('2026-11-01T10:00:00.000Z'));
  });

  it('round-trip account đang mở (closedAt null)', () => {
    const open = makeAccount();
    expect(decodeAccount(encodeAccount(open))).toEqual(open);
  });

  it('round-trip trang danh sách', () => {
    const page = { items: [makeAccount(), closed], total: 7 };
    expect(decodePage(encodePage(page))).toEqual(page);
  });

  const valid = JSON.parse(encodeAccount(makeAccount()));
  it.each([
    ['JSON hỏng', '{'],
    ['không phải object', '"x"'],
    ['null', 'null'],
    ['thiếu id', JSON.stringify({ ...valid, id: undefined })],
    ['currency lạ', JSON.stringify({ ...valid, currency: 'USD' })],
    ['status lạ', JSON.stringify({ ...valid, status: 'FROZEN' })],
    ['type lạ', JSON.stringify({ ...valid, accountType: 'LOAN' })],
    ['số dư âm', JSON.stringify({ ...valid, currentBalance: '-1' })],
    ['số dư thập phân', JSON.stringify({ ...valid, currentBalance: '1.5' })],
    ['createdAt sai', JSON.stringify({ ...valid, createdAt: 'yesterday' })],
    ['closedAt sai', JSON.stringify({ ...valid, closedAt: 42 })],
  ])('decodeAccount trả undefined khi %s', (_name, raw) => {
    expect(decodeAccount(raw)).toBeUndefined();
  });

  it.each([
    ['JSON hỏng', 'nope'],
    ['items không phải mảng', JSON.stringify({ items: {}, total: 1 })],
    ['total âm', JSON.stringify({ items: [], total: -1 })],
    ['total không nguyên', JSON.stringify({ items: [], total: 1.5 })],
    ['một item hỏng', JSON.stringify({ items: [valid, { id: 'x' }], total: 2 })],
  ])('decodePage trả undefined khi %s', (_name, raw) => {
    expect(decodePage(raw)).toBeUndefined();
  });
});
