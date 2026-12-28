/** A payment that creates new customer debt, not a customer's pre-existing balance. */
export interface DiscountTender {
  method: string;
  amountCents: number;
}

/** A positive credit component disqualifies restricted promotions for the whole sale. */
export function hasNewDebt(payments: readonly DiscountTender[]): boolean {
  return payments.some((payment) => payment.method === 'credit' && payment.amountCents > 0);
}

/**
 * Choose the price for a new product sale using the terms in force when it is agreed.
 * Historical orders and offline sales must retain their stored snapshots instead of calling this
 * with current catalog values. Other types of discounts are outside this promotion rule.
 */
export function promotionPriceForTender(
  product: { regularCents: number; promoCents: number | null; allowOnCredit: boolean },
  payments: readonly DiscountTender[],
): number {
  if (product.promoCents === null || (!product.allowOnCredit && hasNewDebt(payments))) {
    return product.regularCents;
  }
  return product.promoCents;
}
