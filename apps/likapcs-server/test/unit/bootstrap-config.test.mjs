import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { parseTrustedBootstrap } from '../../src/commercial/bootstrap-config.ts';

const publicKey = generateKeyPairSync('ed25519').publicKey;
const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' });
const keyId = createHash('sha256')
  .update(publicKey.export({ format: 'der', type: 'spki' }))
  .digest('hex')
  .slice(0, 16);
const config = {
  schemaVersion: 1,
  environment: 'tailscale-test',
  managementUrl: 'https://test.example.invalid',
  signingKey: { algorithm: 'Ed25519', keyId, publicKeyPem },
  activationEndpoint: '/api/v1/licenses/activate',
  heartbeatEndpoint: '/api/v1/installations/heartbeat',
  meteringEndpoint: '/api/v1/metering/events',
  correctionsEndpoint: '/api/v1/corrections',
  createdAtUtc: '2026-01-01T00:00:00.000Z',
};
const bytes = (value) => Buffer.from(JSON.stringify(value));
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');
const parse = (value) => {
  const buffer = bytes(value);
  return parseTrustedBootstrap(buffer, digest(buffer));
};

test('accepts validated public bootstrap with an independently trusted digest', () => {
  assert.deepEqual(parse(config), { managementUrl: config.managementUrl, publicKeyPem, keyId });
});
test('requires exact bytes and a full independently supplied digest', () => {
  assert.throws(() => parseTrustedBootstrap(bytes(config), ''));
  assert.throws(() =>
    parseTrustedBootstrap(
      bytes({ ...config, managementUrl: 'https://attacker.invalid' }),
      digest(bytes(config)),
    ),
  );
  assert.throws(() => parseTrustedBootstrap(Buffer.alloc(32769), '0'.repeat(64)));
});
test('rejects invalid URLs, endpoints and key identifiers even with matching digest', () => {
  for (const managementUrl of [
    'http://10.0.0.1',
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com/?x=1',
  ]) {
    assert.throws(() => parse({ ...config, managementUrl }));
  }
  assert.throws(() => parse({ ...config, activationEndpoint: '/attacker' }));
  assert.throws(() =>
    parse({ ...config, signingKey: { ...config.signingKey, keyId: '0'.repeat(16) } }),
  );
  assert.throws(() =>
    parse({
      ...config,
      signingKey: {
        ...config.signingKey,
        publicKeyPem: generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({
          format: 'pem',
          type: 'spki',
        }),
      },
    }),
  );
});
