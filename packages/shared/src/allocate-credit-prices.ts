import type { SalePaymentInput } from './dto.js';

/**
 * Split a bulk tender into separate receipts. Each receipt uses its credit price only if its own
 * allocation contains positive credit; non-cash is consumed first, matching allocatePayments.
 * The caller must price each bill using frozen terms, and commit the whole batch atomically.
 */
export function allocateWithCreditPrices(
  payments: readonly SalePaymentInput[],
  bills: readonly { regularCents: number; creditCents: number }[],
): { allocations: SalePaymentInput[][]; totals: number[] } {
  const pools = [
    ...payments.filter((p) => p.method !== 'cash'),
    ...payments.filter((p) => p.method === 'cash'),
  ].map((p) => ({ template: p, left: p.amountCents }));
  const allocations: SalePaymentInput[][] = [];
  const totals: number[] = [];
  for (const bill of bills) {
    if (
      !Number.isSafeInteger(bill.regularCents) ||
      bill.regularCents < 0 ||
      !Number.isSafeInteger(bill.creditCents) ||
      bill.creditCents < bill.regularCents
    )
      throw new Error('Invalid bill prices');
    // Whether the ordinary-priced bill reaches a credit pool determines its actual tender.
    let probe = bill.regularCents;
    // A free promotional bill still becomes chargeable when a positive credit tender is supplied.
    let includesCredit =
      bill.regularCents === 0 &&
      bill.creditCents > 0 &&
      pools.some((pool) => pool.template.method === 'credit' && pool.left > 0);
    for (const pool of pools) {
      const take = Math.min(probe, pool.left);
      if (take > 0 && pool.template.method === 'credit') includesCredit = true;
      probe -= take;
      if (probe <= 0) break;
    }
    const total = includesCredit ? bill.creditCents : bill.regularCents;
    let due = total;
    const pieces: SalePaymentInput[] = [];
    for (const pool of pools) {
      const take = Math.min(due, pool.left);
      if (take > 0) {
        pieces.push({ ...pool.template, amountCents: take });
        pool.left -= take;
        due -= take;
      }
      if (due === 0) break;
    }
    if (due > 0) throw new Error('Tenders do not cover the bills');
    allocations.push(pieces);
    totals.push(total);
  }
  return { allocations, totals };
}
