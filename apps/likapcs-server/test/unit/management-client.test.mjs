import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { ManagementClient, configFromEnvironment } from '../../src/commercial/management-client.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ format: 'pem', type: 'spki' });
const requests = [];
const corrections = new Map();
const license = {
  id: 'license-id',
  license_key: 'license-test',
  tenant_id: 'tenant-id',
  customer_id: 'customer-id',
  product_id: 'product-id',
  license_type: 'LIFETIME',
  status: 'ACTIVE',
  starts_at: '2020-01-01T00:00:00.000Z',
  expires_at: null,
  current_period_start: null,
  current_period_end: null,
  product_unit_rate_micro: 1000,
  session_rate_micro: 10000,
  currency: 'EUR',
};
function signedLicense(fields = license) {
  const payload = {
    id: fields.id,
    licenseKey: fields.license_key,
    tenantId: fields.tenant_id,
    customerId: fields.customer_id,
    productId: fields.product_id,
    licenseType: fields.license_type,
    status: fields.status,
    startsAt: fields.starts_at,
    expiresAt: fields.expires_at,
    currentPeriodStart: fields.current_period_start,
    currentPeriodEnd: fields.current_period_end,
    productUnitRateMicro: fields.product_unit_rate_micro,
    sessionRateMicro: fields.session_rate_micro,
    currency: fields.currency,
  };
  return {
    ...fields,
    signature: sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64'),
  };
}
let validation = { valid: true, license: signedLicense() };
let servedKey = pem;
let malformedAck = false;
let heartbeatStatus = 200;
let heartbeatPayload = { authorized: true, status: 'ACTIVE', inGracePeriod: false };
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: body ? JSON.parse(body) : null,
  });
  if (req.url === '/api/v1/installations/heartbeat') {
    res.writeHead(heartbeatStatus, { 'content-type': 'application/json' });
    res.end(JSON.stringify(heartbeatPayload));
    return;
  }
  if (req.url === '/api/v1/metering/events') {
    const input = JSON.parse(body);
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify(malformedAck ? { ok: true } : { event: { event_id: input.eventId } }));
    return;
  }
  if (req.url === '/api/v1/corrections') {
    const input = JSON.parse(body);
    const duplicate = corrections.has(input.correctionId);
    if (!duplicate) corrections.set(input.correctionId, input);
    res.writeHead(duplicate ? 200 : 201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ duplicate, ...corrections.get(input.correctionId) }));
    return;
  }
  if (req.url === '/api/v1/health' && failHealth) {
    res.writeHead(503);
    res.end('private details');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      req.url === '/api/v1/public-key'
        ? { algorithm: 'Ed25519', publicKeyPem: servedKey, ephemeral: true }
        : req.url === '/api/v1/licenses/validate'
          ? validation
          : { ok: true },
    ),
  );
});
let client,
  baseUrl,
  failHealth = false;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  client = new ManagementClient({
    url: baseUrl,
    licenseKey: 'license-test',
    installationToken: 'install-test',
    trustedPublicKeyPem: pem,
    allowInsecureLoopback: true,
  });
});
after(async () => {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

test('health and public key use expected endpoints without credentials', async () => {
  assert.deepEqual(await client.health(), { ok: true });
  assert.deepEqual(await client.publicKey(), {
    algorithm: 'Ed25519',
    publicKeyPem: pem,
    ephemeral: true,
  });
  for (const request of requests.slice(-2)) {
    assert.equal(request.headers['x-license-key'], undefined);
    assert.equal(request.headers['x-installation-token'], undefined);
  }
});
test('validation sends only license key in requested JSON body', async () => {
  await client.validateLicense();
  const request = requests.at(-1);
  assert.equal(request.url, '/api/v1/licenses/validate');
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.body, { licenseKey: 'license-test' });
  assert.equal(request.headers['x-installation-token'], undefined);
});
test('metering and correction send limited headers and explicit data only', async () => {
  await client.submitEvent({
    eventId: 'event-1',
    eventType: 'PRODUCT_UNIT',
    quantity: 5,
    productName: 'must-not-leak',
  });
  let request = requests.at(-1);
  assert.equal(request.url, '/api/v1/metering/events');
  assert.equal(request.headers['x-license-key'], 'license-test');
  assert.equal(request.headers['x-installation-token'], 'install-test');
  assert.deepEqual(request.body, {
    eventId: 'event-1',
    eventType: 'PRODUCT_UNIT',
    quantity: 5,
    licenseKey: 'license-test',
  });
  await client.submitCorrection({
    correctionId: 'fix-1',
    originalEventId: 'event-1',
    correctionType: 'PRODUCT_RETURN',
    quantityDelta: -1,
    reason: 'Returned item',
  });
  request = requests.at(-1);
  assert.equal(request.url, '/api/v1/corrections');
  assert.equal(request.headers['x-installation-token'], 'install-test');
  assert.deepEqual(request.body, {
    correctionId: 'fix-1',
    originalEventId: 'event-1',
    correctionType: 'PRODUCT_RETURN',
    quantityDelta: -1,
    reason: 'Returned item',
  });
});
test('invalid events and corrections do not send requests', async () => {
  const count = requests.length;
  await assert.rejects(
    client.submitEvent({ eventId: 'x', eventType: 'GAMING_SESSION', quantity: 2 }),
  );
  await assert.rejects(
    client.submitEvent({ eventId: 'x', eventType: 'PRODUCT_UNIT', quantity: 0 }),
  );
  assert.throws(() =>
    client.submitCorrection({
      correctionId: 'fix-bad',
      originalEventId: 'y',
      correctionType: 'PRODUCT_RETURN',
      quantityDelta: 1,
      reason: 'bad',
    }),
  );
  assert.equal(requests.length, count);
});
test('signature requires exact payload and pinned Ed25519 key', () => {
  const payload = Buffer.from('{"type":"LIFETIME","active":true}');
  const sig = sign(null, payload, privateKey);
  assert.equal(client.verifySignedPayload(payload, sig, pem), true);
  assert.equal(client.verifySignedPayload(Buffer.from('tampered'), sig, pem), false);
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' });
  assert.equal(client.verifySignedPayload(payload, sig, other), false);
  assert.equal(client.verifySignedPayload(payload, Buffer.alloc(64), pem), false);
});
test('configuration is environment-based and forbids insecure production URLs', () => {
  assert.deepEqual(
    configFromEnvironment({
      LIKAAPPS_MANAGEMENT_URL: 'https://example.invalid',
      LIKAAPPS_LICENSE_KEY: 'l',
      LIKAAPPS_INSTALLATION_TOKEN: 'i',
      LIKAAPPS_TRUSTED_PUBLIC_KEY_PEM: pem,
    }),
    {
      url: 'https://example.invalid',
      licenseKey: 'l',
      installationToken: 'i',
      trustedPublicKeyPem: pem,
      allowInsecurePrivateHttp: false,
    },
  );
  assert.throws(
    () =>
      new ManagementClient({
        url: baseUrl,
        licenseKey: 'l',
        installationToken: 'i',
        trustedPublicKeyPem: pem,
      }),
  );
  assert.throws(
    () =>
      new ManagementClient({
        url: 'http://example.invalid',
        licenseKey: 'l',
        installationToken: 'i',
        trustedPublicKeyPem: pem,
        allowInsecureLoopback: true,
      }),
  );
  assert.throws(
    () =>
      new ManagementClient({
        url: 'https://example.invalid/path',
        licenseKey: 'l',
        installationToken: 'i',
        trustedPublicKeyPem: pem,
      }),
  );
});
test('errors do not expose remote content or credentials', async () => {
  failHealth = true;
  await assert.rejects(client.health(), { message: 'Management request failed' });
  failHealth = false;
});

test('validates v0.2.4 signed payload and rejects tampering, expiry and unpinned key', async () => {
  assert.deepEqual(await client.verifyLicense(Date.parse('2025-01-01T00:00:00Z')), {
    licenseType: 'LIFETIME',
    expiresAt: null,
  });
  validation = { valid: true, license: { ...signedLicense(), session_rate_micro: 12345 } };
  await assert.rejects(client.verifyLicense(), /License authorization failed/);
  validation = {
    valid: true,
    license: signedLicense({
      ...license,
      license_type: 'EXPIRING',
      expires_at: '2024-01-01T00:00:00.000Z',
    }),
  };
  await assert.rejects(
    client.verifyLicense(Date.parse('2025-01-01T00:00:00Z')),
    /License authorization failed/,
  );
  validation = { valid: true, license: signedLicense({ ...license, status: 'GRACE' }) };
  await assert.rejects(client.verifyLicense(), /License authorization failed/);
  validation = { valid: true, license: signedLicense() };
  servedKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' });
  await assert.rejects(client.verifyLicense(), /License authorization failed/);
  servedKey = pem;
});

test('recognizes all four signed active license types and rejects invalid responses', async () => {
  const now = Date.parse('2025-01-01T00:00:00Z');
  for (const type of ['TRIAL', 'METERED', 'LIFETIME', 'EXPIRING']) {
    const expires = type === 'TRIAL' || type === 'EXPIRING' ? '2026-01-01T00:00:00.000Z' : null;
    validation = {
      valid: true,
      license: signedLicense({ ...license, license_type: type, expires_at: expires }),
    };
    assert.equal((await client.verifyLicense(now)).licenseType, type);
  }
  validation = { valid: false, license: signedLicense() };
  await assert.rejects(client.verifyLicense(now), /License authorization failed/);
  validation = {
    valid: true,
    license: signedLicense({ ...license, license_key: 'other-license' }),
  };
  await assert.rejects(client.verifyLicense(now), /License authorization failed/);
  validation = { valid: true, license: signedLicense() };
});

test('reuses caller-persisted correction id and mock reports duplicate without another correction', async () => {
  const correction = {
    correctionId: 'fix-replay-1',
    originalEventId: 'event-2',
    correctionType: 'PRODUCT_RETURN',
    quantityDelta: -1,
    reason: 'Customer returned the item.',
  };
  assert.equal((await client.submitCorrection(correction)).duplicate, false);
  assert.equal((await client.submitCorrection(correction)).duplicate, true);
  assert.equal([...corrections.keys()].filter((key) => key === correction.correctionId).length, 1);
  assert.throws(() => client.submitCorrection({ ...correction, correctionId: '' }));
});

test('never acknowledges an arbitrary successful HTTP response without matching event id', async () => {
  malformedAck = true;
  await assert.rejects(
    client.submitEvent({ eventId: 'ack-test', eventType: 'PRODUCT_UNIT', quantity: 1 }),
    /Invalid metering acknowledgement/,
  );
  malformedAck = false;
});

test('plaintext HTTP private addresses require explicit test override and public hosts remain forbidden', () => {
  const conf = { licenseKey: 'l', installationToken: 'i', trustedPublicKeyPem: pem };
  for (const host of ['192.168.1.10', '100.64.1.10', '10.1.2.3', '172.16.2.5']) {
    assert.throws(() => new ManagementClient({ ...conf, url: `http://${host}:3000` }));
    assert.doesNotThrow(
      () =>
        new ManagementClient({
          ...conf,
          url: `http://${host}:3000`,
          allowInsecurePrivateHttp: true,
        }),
    );
  }
  for (const host of ['8.8.8.8', '100.128.1.1', '172.32.1.1', 'example.invalid']) {
    assert.throws(
      () =>
        new ManagementClient({
          ...conf,
          url: `http://${host}:3000`,
          allowInsecurePrivateHttp: true,
        }),
    );
  }
  assert.equal(
    configFromEnvironment({
      LIKAAPPS_PUBLIC_KEY_PEM: pem,
      LIKAAPPS_ALLOW_INSECURE_HTTP_TEST: 'true',
    }).trustedPublicKeyPem,
    pem,
  );
});

test('heartbeat sends installation credentials and rejects revocation immediately', async () => {
  await client.heartbeat();
  const request = requests.at(-1);
  assert.equal(request.url, '/api/v1/installations/heartbeat');
  assert.equal(request.headers['x-license-key'], 'license-test');
  assert.equal(request.headers['x-installation-token'], 'install-test');
  assert.ok(Array.isArray(request.body.localIps));
  heartbeatStatus = 401;
  await assert.rejects(client.verifyLicense(), /Management authorization rejected/);
  heartbeatStatus = 200;
  heartbeatPayload = { authorized: true, status: 'ACTIVE', inGracePeriod: true };
  await assert.rejects(client.verifyLicense(), /Management authorization rejected/);
  heartbeatPayload = { authorized: true, status: 'ACTIVE', inGracePeriod: false };
});

test('nullable rates are accepted only for non-metered signed licenses', async () => {
  validation = {
    valid: true,
    license: signedLicense({ ...license, product_unit_rate_micro: null, session_rate_micro: null }),
  };
  assert.equal((await client.verifyLicense()).licenseType, 'LIFETIME');
  validation = {
    valid: true,
    license: signedLicense({
      ...license,
      license_type: 'METERED',
      product_unit_rate_micro: null,
      session_rate_micro: null,
    }),
  };
  await assert.rejects(client.verifyLicense(), /License authorization failed/);
  validation = { valid: true, license: signedLicense() };
});
