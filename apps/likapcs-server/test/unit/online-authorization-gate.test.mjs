import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OnlineAuthorizationGate } from '../../src/commercial/online-authorization-gate.ts';

test('starts closed, allows only a verified authorization, expires after tolerance', () => {
  let now = 10;
  const gate = new OnlineAuthorizationGate(5000, () => now);
  assert.throws(() => gate.assertAuthorized(), /Internet Connection Required/);
  gate.recordVerifiedAuthorization();
  assert.equal(gate.isAuthorized(), true);
  now = 5010;
  assert.equal(gate.isAuthorized(), true);
  now = 5011;
  assert.equal(gate.isAuthorized(), false);
  assert.throws(() => gate.assertAuthorized(), /Internet Connection Required/);
  gate.recordVerifiedAuthorization();
  assert.equal(gate.isAuthorized(), true);
});
test('invalid or revoked authorization fails immediately without a grace period', () => {
  const gate = new OnlineAuthorizationGate(5000, () => 10);
  gate.recordVerifiedAuthorization();
  gate.invalidate();
  assert.equal(gate.isAuthorized(), false);
  gate.recordVerifiedAuthorization();
  assert.equal(gate.isAuthorized(), true);
});
test('invalid or backwards clock is rejected and clears prior authorization', () => {
  let now = 100;
  const gate = new OnlineAuthorizationGate(5000, () => now);
  gate.recordVerifiedAuthorization();
  now = 99;
  assert.throws(() => gate.isAuthorized(), /Invalid monotonic clock/);
  now = 101;
  assert.equal(gate.isAuthorized(), false);
});
test('invalid tolerance is rejected', () => {
  for (const value of [-1, 60001, 1.5, Infinity, NaN]) {
    assert.throws(() => new OnlineAuthorizationGate(value), RangeError);
  }
});
