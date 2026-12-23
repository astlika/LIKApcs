import { describe, expect, it } from 'vitest';
import type { ProductSummary } from '@likapcs/shared';
import { changeSessionCart, sessionProductsRequirePayment } from './session-cart';
describe('PC product cart', () => {
  it('keeps all selected products across searches, adds repeatedly and removes without mutating', () => {
    const cola = { id: 'cola', name: 'Cola', sellingPriceCents: 100 } as ProductSummary;
    const water = { id: 'water', name: 'Water', sellingPriceCents: 50 } as ProductSummary;
    const first = changeSessionCart({}, cola, 1);
    const second = changeSessionCart(first, water, 1);
    const third = changeSessionCart(second, cola, 1);
    expect(first.cola?.quantity).toBe(1);
    expect(Object.keys(third)).toEqual(['cola', 'water']);
    expect(third.cola?.quantity).toBe(2);
    expect(changeSessionCart(third, water, -1)).not.toHaveProperty('water');
    expect(changeSessionCart(third, cola, 100).cola?.quantity).toBe(20);
  });
});

it('keeps products on the bill for active prepaid sessions but requires payment after billing', () => {
  expect(
    sessionProductsRequirePayment({
      billingMode: 'prepaid',
      status: 'active',
      billedAt: '2026-01-01',
    }),
  ).toBe(false);
  expect(
    sessionProductsRequirePayment({
      billingMode: 'prepaid',
      status: 'paused',
      billedAt: '2026-01-01',
    }),
  ).toBe(false);
  expect(
    sessionProductsRequirePayment({
      billingMode: 'prepaid',
      status: 'ended',
      billedAt: '2026-01-01',
    }),
  ).toBe(true);
  expect(
    sessionProductsRequirePayment({ billingMode: 'postpaid', status: 'active', billedAt: null }),
  ).toBe(false);
  expect(
    sessionProductsRequirePayment({
      billingMode: 'postpaid',
      status: 'active',
      billedAt: '2026-01-01',
    }),
  ).toBe(true);
});
