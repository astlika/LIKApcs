import { describe, expect, it } from 'vitest';
import { hasNewDebt, promotionPriceForTender } from '../src/discount-tender.js';

const restricted = { regularCents: 250, promoCents: 175, allowOnCredit: false };
describe('promotion eligibility by payment', () => {
  it('keeps an eligible discount for payment without a new debt', () => {
    expect(promotionPriceForTender(restricted, [{ method: 'cash', amountCents: 175 }])).toBe(175);
    expect(promotionPriceForTender(restricted, [{ method: 'card', amountCents: 175 }])).toBe(175);
    expect(promotionPriceForTender(restricted, [{ method: 'wallet', amountCents: 175 }])).toBe(175);
  });
  it('removes restricted promotions for a positive credit component even with cash', () => {
    expect(promotionPriceForTender(restricted, [{ method: 'credit', amountCents: 250 }])).toBe(250);
    expect(
      promotionPriceForTender(restricted, [
        { method: 'cash', amountCents: 249 },
        { method: 'credit', amountCents: 1 },
      ]),
    ).toBe(250);
    expect(hasNewDebt([{ method: 'credit', amountCents: 0 }])).toBe(false);
  });
  it('keeps the discount if the product explicitly permits credit and uses regular price without a promotion', () => {
    const credit = [{ method: 'credit', amountCents: 175 }];
    expect(promotionPriceForTender({ ...restricted, allowOnCredit: true }, credit)).toBe(175);
    expect(promotionPriceForTender({ ...restricted, promoCents: null }, credit)).toBe(250);
    expect(
      promotionPriceForTender({ ...restricted, promoCents: 0, allowOnCredit: true }, credit),
    ).toBe(0);
  });
});
