/** Frozen catalogue prices for a cart: a positive debt tender removes only restricted promotions. */
export function phoneProductPrice(
  product: {
    sellingPriceCents: number;
    promoPriceCents: number | null;
    promoAllowOnCredit?: boolean;
  },
  hasCredit: boolean,
): number {
  return hasCredit && product.promoAllowOnCredit === false
    ? product.sellingPriceCents
    : (product.promoPriceCents ?? product.sellingPriceCents);
}
