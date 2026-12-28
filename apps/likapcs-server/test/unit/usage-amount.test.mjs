import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEuroRateMicroEuro, usageAmountNanoEuro } from '../../src/commercial/usage-amount.ts';

// Independent expected values in billionths of a euro; not binary floating point.
test('calculates example rates for one and five whole product units exactly', () => {
  assert.equal(usageAmountNanoEuro(1000n, 1000n), 1_000_000n); // 1 × €0.001
  assert.equal(usageAmountNanoEuro(5000n, 1000n), 5_000_000n); // 5 × €0.001
  assert.equal(usageAmountNanoEuro(1000n, 10_000n), 10_000_000n); // 1 × €0.01
  assert.equal(usageAmountNanoEuro(5000n, 10_000n), 50_000_000n); // 5 × €0.01
});
test('calculates eleven units and one session without rounding', () => {
  assert.equal(usageAmountNanoEuro(11_000n, 1000n), 11_000_000n);
  assert.equal(usageAmountNanoEuro(1000n, 10_000n), 10_000_000n);
});
test('retains fractional quantities and handles zero and large integers exactly', () => {
  assert.equal(usageAmountNanoEuro(1250n, 1000n), 1_250_000n);
  assert.equal(usageAmountNanoEuro(0n, 1000n), 0n);
  assert.equal(usageAmountNanoEuro(1000n, 0n), 0n);
  assert.equal(usageAmountNanoEuro(9_007_199_254_740_993n, 10_000n), 90_071_992_547_409_930_000n);
});
test('rejects negative inputs and floating-point values', () => {
  assert.throws(() => usageAmountNanoEuro(-1n, 1n), RangeError);
  assert.throws(() => usageAmountNanoEuro(1n, -1n), RangeError);
  assert.throws(() => usageAmountNanoEuro(1, 1n), TypeError);
  assert.throws(() => usageAmountNanoEuro(1n, 0.001), TypeError);
});

test('parses configurable euro rates exactly without a default', () => {
  assert.equal(parseEuroRateMicroEuro('0.01'), 10_000n);
  assert.equal(parseEuroRateMicroEuro('0.001'), 1_000n);
  assert.equal(parseEuroRateMicroEuro('0.000001'), 1n);
  assert.equal(parseEuroRateMicroEuro('0'), 0n);
  assert.equal(parseEuroRateMicroEuro('123.45'), 123_450_000n);
  assert.equal(usageAmountNanoEuro(5000n, parseEuroRateMicroEuro('0.01')), 50_000_000n);
});
test('rejects imprecise, malformed, negative or excessively large rate input', () => {
  for (const rate of [
    '',
    '0.0000001',
    '-0.01',
    '1e-2',
    '01',
    '.01',
    '1.',
    ' 0.01',
    '1000000000000',
  ]) {
    assert.throws(() => parseEuroRateMicroEuro(rate), RangeError, rate);
  }
  assert.throws(() => parseEuroRateMicroEuro(0.01), TypeError);
});
