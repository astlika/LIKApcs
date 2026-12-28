import os from 'node:os';
import { isIP } from 'node:net';
import { parseTrustedBootstrap } from './bootstrap-config.js';
import { ManagementClient } from './management-client.js';

/** Experimental preparation only; the caller must persist returned credentials securely.
 * A failed or interrupted request may already have created an installation on Management.
 * Do not automatically retry: reconcile activation semantics with Management first.
 */
export async function activateInstallation(input: {
  bootstrapBytes: Buffer;
  trustedBootstrapSha256: string;
  licenseKey: string;
  installedVersion: string;
}): Promise<{ installationId: string; installationToken: string }> {
  const bootstrap = parseTrustedBootstrap(input.bootstrapBytes, input.trustedBootstrapSha256);
  if (!/^[\x21-\x7e]{1,256}$/.test(input.licenseKey)) throw new Error('Invalid license key');
  if (!/^[0-9A-Za-z.+_-]{1,64}$/.test(input.installedVersion)) throw new Error('Invalid version');
  const localIps = [
    ...new Set(
      Object.values(os.networkInterfaces()).flatMap((entries) =>
        (entries ?? [])
          .filter((item) => !item.internal && isIP(item.address) !== 0)
          .map((item) => item.address),
      ),
    ),
  ].slice(0, 32);
  let response: Response;
  try {
    response = await fetch(`${bootstrap.managementUrl}/api/v1/licenses/activate`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        licenseKey: input.licenseKey,
        deviceName: os.hostname().slice(0, 128),
        osVersion: `${os.type()} ${os.release()}`.slice(0, 128),
        installedVersion: input.installedVersion,
        localIps,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Activation request failed');
  }
  if (response.status !== 200 && response.status !== 201) throw new Error('Activation rejected');
  let payload: unknown;
  try {
    const length = response.headers.get('content-length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536)) throw new Error();
    if (!response.body) throw new Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(value);
    }
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new Error('Invalid activation response');
  }
  if (!payload || typeof payload !== 'object') throw new Error('Invalid activation response');
  const result = payload as Record<string, unknown>;
  if (
    result.activated !== true ||
    typeof result.installationId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(result.installationId) ||
    typeof result.installationToken !== 'string' ||
    !/^[\x21-\x7e]{1,4096}$/.test(result.installationToken)
  )
    throw new Error('Invalid activation response');
  // Do not trust the key delivered by activation. Heartbeat and signed license verification
  // use the separately authenticated bootstrap key before returning any credential to caller.
  const client = new ManagementClient({
    url: bootstrap.managementUrl,
    trustedPublicKeyPem: bootstrap.publicKeyPem,
    licenseKey: input.licenseKey,
    installationToken: result.installationToken,
    timeoutMs: 15000,
  });
  await client.verifyLicense();
  return { installationId: result.installationId, installationToken: result.installationToken };
}
