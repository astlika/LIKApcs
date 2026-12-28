import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { activateInstallation } from '../../src/commercial/activate-installation.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' });
const keyId = createHash('sha256')
  .update(publicKey.export({ format: 'der', type: 'spki' }))
  .digest('hex')
  .slice(0, 16);
const bootstrapBytes = Buffer.from(
  JSON.stringify({
    schemaVersion: 1,
    environment: 'tailscale-test',
    managementUrl: 'https://management.invalid',
    signingKey: { algorithm: 'Ed25519', publicKeyPem, keyId },
    activationEndpoint: '/api/v1/licenses/activate',
    heartbeatEndpoint: '/api/v1/installations/heartbeat',
    meteringEndpoint: '/api/v1/metering/events',
    correctionsEndpoint: '/api/v1/corrections',
    createdAtUtc: '2026-01-01T00:00:00.000Z',
  }),
);
const trustedBootstrapSha256 = createHash('sha256').update(bootstrapBytes).digest('hex');
const signed = {
  id: 'id',
  licenseKey: 'license-test',
  tenantId: 'tenant',
  customerId: 'customer',
  productId: 'product',
  licenseType: 'LIFETIME',
  status: 'ACTIVE',
  startsAt: '2020-01-01T00:00:00.000Z',
  expiresAt: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  productUnitRateMicro: null,
  sessionRateMicro: null,
  currency: 'EUR',
};
const license = {
  id: signed.id,
  license_key: signed.licenseKey,
  tenant_id: signed.tenantId,
  customer_id: signed.customerId,
  product_id: signed.productId,
  license_type: signed.licenseType,
  status: signed.status,
  starts_at: signed.startsAt,
  expires_at: null,
  current_period_start: null,
  current_period_end: null,
  product_unit_rate_micro: null,
  session_rate_micro: null,
  currency: 'EUR',
  signature: sign(null, Buffer.from(JSON.stringify(signed)), privateKey).toString('base64'),
};
const args = {
  bootstrapBytes,
  trustedBootstrapSha256,
  licenseKey: 'license-test',
  installedVersion: '0.42.18',
};

test('activation verifies heartbeat and signed license with pinned bootstrap key', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/licenses/activate'))
      return Response.json(
        { activated: true, installationId: 'installation-1', installationToken: 'test-token' },
        { status: 201 },
      );
    if (url.endsWith('/installations/heartbeat'))
      return Response.json({ authorized: true, status: 'ACTIVE', inGracePeriod: false });
    if (url.endsWith('/public-key')) return Response.json({ algorithm: 'Ed25519', publicKeyPem });
    if (url.endsWith('/licenses/validate')) return Response.json({ valid: true, license });
    throw new Error('unexpected request');
  };
  try {
    assert.deepEqual(await activateInstallation(args), {
      installationId: 'installation-1',
      installationToken: 'test-token',
    });
    assert.equal(calls.length, 4);
    assert.equal(JSON.parse(calls[0].options.body).licenseKey, 'license-test');
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.headers['X-Installation-Token'], undefined);
    assert.equal(calls[1].options.headers['X-Installation-Token'], 'test-token');
  } finally {
    globalThis.fetch = original;
  }
});

test('does not contact Management for untrusted bootstrap; rejects failed activation without leaking response', async () => {
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = async () => {
    count++;
    return new Response('sensitive server error', { status: 403 });
  };
  try {
    await assert.rejects(
      activateInstallation({ ...args, trustedBootstrapSha256: '0'.repeat(64) }),
      /digest mismatch/,
    );
    assert.equal(count, 0);
    await assert.rejects(activateInstallation(args), { message: 'Activation rejected' });
    assert.equal(count, 1);
  } finally {
    globalThis.fetch = original;
  }
});
