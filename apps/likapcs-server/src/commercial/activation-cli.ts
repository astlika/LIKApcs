import fs from 'node:fs';
import { activateInstallation } from './activate-installation.js';
import { parseTrustedBootstrap } from './bootstrap-config.js';

const TRUSTED_SHA256 = 'e73b84ea56be64031c4073d2bfe05e533b4faef56ea8269ed7546d66fca6ef47';
async function main(): Promise<void> {
  const bootstrapBytes = fs.readFileSync(process.argv[2] ?? '');
  const bootstrap = parseTrustedBootstrap(bootstrapBytes, TRUSTED_SHA256);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > 4096) throw new Error('Invalid input');
    chunks.push(buffer);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { licenseKey?: unknown };
  if (typeof input.licenseKey !== 'string') throw new Error('Invalid input');
  const activated = await activateInstallation({
    bootstrapBytes,
    trustedBootstrapSha256: TRUSTED_SHA256,
    licenseKey: input.licenseKey,
    installedVersion: '0.42.18',
  });
  process.stdout.write(
    JSON.stringify({
      url: bootstrap.managementUrl,
      publicKeyPem: bootstrap.publicKeyPem,
      ...activated,
    }),
  );
}
main().catch(() => {
  // Never print request, response, token, key, URL, or upstream errors.
  process.stderr.write(
    'Activation failed. Check your key, Tailscale connection, and Management status.',
  );
  process.exitCode = 1;
});
