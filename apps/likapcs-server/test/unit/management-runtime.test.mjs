import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManagementRuntime } from '../../src/commercial/management-runtime.ts';

test('fails closed until signed authorization, permits short outage then blocks and recovers', async () => {
  let mono = 0,
    wall = Date.parse('2025-01-01T00:00:00Z'),
    failure = null;
  const runtime = new ManagementRuntime(
    {
      verifyLicense: async () => {
        if (failure) throw new Error(failure);
        return { licenseType: 'TRIAL', expiresAt: '2025-01-01T00:01:00Z' };
      },
    },
    5000,
    () => mono,
    () => wall,
  );
  assert.throws(() => runtime.assertAuthorized(), /Internet Connection Required/);
  await runtime.refresh();
  assert.equal(runtime.status().authorized, true);
  failure = 'Management request failed';
  mono = 5000;
  await runtime.refresh();
  assert.equal(runtime.status().authorized, true);
  mono = 5001;
  assert.throws(() => runtime.assertAuthorized(), /Internet Connection Required/);
  failure = null;
  await runtime.refresh();
  assert.equal(runtime.status().authorized, true);
  wall = Date.parse('2025-01-01T00:01:00Z');
  assert.equal(runtime.status().authorized, false);
  runtime.stop();
});
test('invalid signature or revoked authorization closes immediately and stop remains closed', async () => {
  let fail = false;
  const runtime = new ManagementRuntime(
    {
      verifyLicense: async () => {
        if (fail) throw new Error('License authorization failed');
        return { licenseType: 'LIFETIME', expiresAt: null };
      },
    },
    5000,
    () => 0,
    () => 1,
  );
  await runtime.refresh();
  assert.equal(runtime.status().authorized, true);
  fail = true;
  await runtime.refresh();
  assert.equal(runtime.status().authorized, false);
  runtime.stop();
  fail = false;
  await runtime.refresh();
  assert.equal(runtime.status().authorized, false);
});
