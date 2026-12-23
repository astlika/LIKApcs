import { describe, expect, it } from 'vitest';
import { allocateWithCreditPrices } from '../src/allocate-credit-prices.js';

describe('bulk allocation with credit-specific prices', () => {
  const bills = [
    { regularCents: 125, creditCents: 200 },
    { regularCents: 125, creditCents: 200 },
  ];
  it('keeps promotions on receipts paid with cash only', () => {
    const result = allocateWithCreditPrices([{ method: 'cash', amountCents: 250 }], bills);
    expect(result.totals).toEqual([125, 125]);
  });
  it('reprices only receipts whose allocation contains credit', () => {
    const result = allocateWithCreditPrices(
      [
        { method: 'credit', amountCents: 50 },
        { method: 'cash', amountCents: 275 },
      ],
      bills,
    );
    expect(result.totals).toEqual([200, 125]);
    expect(result.allocations).toEqual([
      [
        { method: 'credit', amountCents: 50 },
        { method: 'cash', amountCents: 150 },
      ],
      [{ method: 'cash', amountCents: 125 }],
    ]);
  });
  it('rejects a tender that only covers the promotional amount', () => {
    expect(() =>
      allocateWithCreditPrices([{ method: 'credit', amountCents: 250 }], bills),
    ).toThrow();
  });
  it('does not ignore a credit tender for a free but restricted promotional item', () => {
    const result = allocateWithCreditPrices(
      [{ method: 'credit', amountCents: 200 }],
      [{ regularCents: 0, creditCents: 200 }],
    );
    expect(result.totals).toEqual([200]);
    expect(result.allocations[0]).toEqual([{ method: 'credit', amountCents: 200 }]);
  });
});
