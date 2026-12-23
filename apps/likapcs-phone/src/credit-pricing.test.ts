import { describe, expect, it } from 'vitest';
import { phoneProductPrice } from './credit-pricing';

describe('phone product promotion and debt', () => {
  const product = { sellingPriceCents: 200, promoPriceCents: 125, promoAllowOnCredit: false };
  it('keeps the promo for cash and uses the regular price if any debt is created', () => {
    expect(phoneProductPrice(product, false)).toBe(125);
    expect(phoneProductPrice(product, true)).toBe(200);
  });
  it('keeps allowed promotions and handles missing or zero prices', () => {
    expect(phoneProductPrice({ ...product, promoAllowOnCredit: true }, true)).toBe(125);
    expect(phoneProductPrice({ ...product, promoPriceCents: null }, true)).toBe(200);
    expect(phoneProductPrice({ ...product, promoPriceCents: 0 }, false)).toBe(0);
  });
});
