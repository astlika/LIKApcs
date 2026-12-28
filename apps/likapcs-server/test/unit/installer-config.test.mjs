import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyInstallerCommercialConfig } from '../../src/commercial/installer-config.ts';

test('experimental installer config maps fields and cannot enable billing delivery', () => {
  const env = { LIKAAPPS_WORKER_ENABLED: 'true' };
  applyInstallerCommercialConfig(env, {
    url: 'https://example.invalid',
    license: 'key',
    token: 'token',
    publicKeyPem: 'pem',
    allowPrivateHttp: false,
  });
  assert.deepEqual(env, {
    LIKAAPPS_WORKER_ENABLED: 'false',
    LIKAAPPS_COMMERCIAL_ENABLED: 'true',
    LIKAAPPS_MANAGEMENT_URL: 'https://example.invalid',
    LIKAAPPS_LICENSE_KEY: 'key',
    LIKAAPPS_INSTALLATION_TOKEN: 'token',
    LIKAAPPS_PUBLIC_KEY_PEM: 'pem',
    LIKAAPPS_ALLOW_INSECURE_HTTP_TEST: 'false',
  });
});
test('rejects missing fields, oversized values, and non-boolean HTTP option', () => {
  const cfg = {
    url: 'https://example.invalid',
    license: 'key',
    token: 'token',
    publicKeyPem: 'pem',
    allowPrivateHttp: false,
  };
  for (const bad of [
    null,
    { ...cfg, token: '' },
    { ...cfg, publicKeyPem: 'x'.repeat(8193) },
    { ...cfg, allowPrivateHttp: 'true' },
  ]) {
    assert.throws(
      () => applyInstallerCommercialConfig({}, bad),
      /Invalid experimental installer configuration/,
    );
  }
});
