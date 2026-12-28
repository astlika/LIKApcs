import { createHash, createPublicKey, timingSafeEqual } from 'node:crypto';

/**
 * Parse public bootstrap data only after authenticating its exact bytes with a full SHA-256
 * digest obtained through a separate trusted channel. A digest beside the file is NOT trusted.
 * This validator does not activate a license or install a trust anchor.
 */
export function parseTrustedBootstrap(
  bytes: Buffer,
  trustedSha256: string,
): {
  managementUrl: string;
  publicKeyPem: string;
  keyId: string;
} {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 32_768)
    throw new Error('Invalid bootstrap configuration');
  if (!/^[a-fA-F0-9]{64}$/.test(trustedSha256)) throw new Error('Missing trusted bootstrap digest');
  const actual = createHash('sha256').update(bytes).digest();
  const expected = Buffer.from(trustedSha256, 'hex');
  if (!timingSafeEqual(actual, expected)) throw new Error('Bootstrap digest mismatch');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Invalid bootstrap configuration');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Invalid bootstrap configuration');
  const config = raw as Record<string, unknown>;
  if (
    config.schemaVersion !== 1 ||
    !['tailscale-test', 'production'].includes(String(config.environment)) ||
    typeof config.managementUrl !== 'string' ||
    config.managementUrl.length > 2048 ||
    config.activationEndpoint !== '/api/v1/licenses/activate' ||
    config.heartbeatEndpoint !== '/api/v1/installations/heartbeat' ||
    config.meteringEndpoint !== '/api/v1/metering/events' ||
    config.correctionsEndpoint !== '/api/v1/corrections' ||
    typeof config.createdAtUtc !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(config.createdAtUtc) ||
    !Number.isFinite(Date.parse(config.createdAtUtc))
  )
    throw new Error('Invalid bootstrap configuration');
  let url: URL;
  try {
    url = new URL(config.managementUrl);
  } catch {
    throw new Error('Invalid bootstrap URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid bootstrap URL');
  if (
    !config.signingKey ||
    typeof config.signingKey !== 'object' ||
    Array.isArray(config.signingKey)
  )
    throw new Error('Invalid bootstrap key');
  const key = config.signingKey as Record<string, unknown>;
  if (
    key.algorithm !== 'Ed25519' ||
    typeof key.publicKeyPem !== 'string' ||
    key.publicKeyPem.length > 8192 ||
    typeof key.keyId !== 'string' ||
    !/^[0-9a-f]{16}$/.test(key.keyId)
  )
    throw new Error('Invalid bootstrap key');
  try {
    const publicKey = createPublicKey(key.publicKeyPem);
    if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error();
    const der = publicKey.export({ format: 'der', type: 'spki' });
    if (createHash('sha256').update(der).digest('hex').slice(0, 16) !== key.keyId)
      throw new Error();
  } catch {
    throw new Error('Invalid bootstrap key');
  }
  return { managementUrl: url.origin, publicKeyPem: key.publicKeyPem, keyId: key.keyId };
}
