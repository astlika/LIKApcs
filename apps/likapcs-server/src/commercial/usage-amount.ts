/**
 * Exact arithmetic for a potential future central usage ledger.
 *
 * quantityMilli: thousandths of a unit (LIKApcs already stores quantities in this form).
 * rateMicroEuro: millionths of one euro per unit; provided by the applicable policy.
 * Result: billionths of a euro. No rounding, currency conversion or billing policy is implied.
 *
 * This standalone helper is not connected to sales, sessions, networking or billing. The
 * treatment of fractional units and approved corrections must be agreed in the central contract.
 */
export function usageAmountNanoEuro(quantityMilli: bigint, rateMicroEuro: bigint): bigint {
  if (typeof quantityMilli !== 'bigint' || typeof rateMicroEuro !== 'bigint') {
    throw new TypeError('quantityMilli and rateMicroEuro must be bigint');
  }
  if (quantityMilli < 0n || rateMicroEuro < 0n) {
    throw new RangeError('quantity and rate must be non-negative');
  }
  return quantityMilli * rateMicroEuro;
}

/** Parse a user-configured non-negative EUR rate with up to six decimal places, exactly.
 * No default rate is supplied. A rate must be obtained from an authorized central policy.
 * The integer part is limited to 12 digits to bound input size; currency is explicitly EUR.
 */
export function parseEuroRateMicroEuro(value: string): bigint {
  if (typeof value !== 'string') throw new TypeError('rate must be a decimal string');
  const match = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,6}))?$/.exec(value);
  if (!match) throw new RangeError('invalid EUR rate');
  return BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}
