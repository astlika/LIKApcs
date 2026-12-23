import type { ProductSummary } from '@likapcs/shared';
export type SessionCart = Record<string, { product: ProductSummary; quantity: number }>;
/** Selected items live independently of the current catalogue/search results. */
export function changeSessionCart(
  current: SessionCart,
  product: ProductSummary,
  delta: number,
): SessionCart {
  const quantity = Math.max(0, Math.min(20, (current[product.id]?.quantity ?? 0) + delta));
  const next = { ...current };
  if (quantity === 0) delete next[product.id];
  else next[product.id] = { product, quantity };
  return next;
}

/** Must match OrdersService.addToSession: prepaid sessions accept bill items while still live. */
export function sessionProductsRequirePayment(session: {
  billingMode: string;
  status: string;
  billedAt: string | null;
}): boolean {
  if (
    session.billingMode === 'prepaid' &&
    (session.status === 'active' || session.status === 'paused')
  )
    return false;
  return session.billedAt !== null;
}
