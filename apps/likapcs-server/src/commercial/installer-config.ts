import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Only the explicitly marked experimental Windows installer can activate this path. The two
// secrets are DPAPI-protected for the Windows user; PowerShell decrypts locally over a pipe, not
// command-line arguments, and no returned content is logged.
const READ_CONFIG = String.raw`
$ErrorActionPreference = 'Stop'
$config = Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'LIKApcs-Commercial-Test\commercial-config.json') | ConvertFrom-Json
function Reveal([string]$value) {
  $secure = ConvertTo-SecureString $value
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}
$result = @{ url = $config.url; license = (Reveal $config.license); token = (Reveal $config.token); publicKeyPem = $config.publicKeyPem; allowPrivateHttp = [bool]$config.allowPrivateHttp }
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Out.Write((ConvertTo-Json -InputObject $result -Compress))
`;

export function applyInstallerCommercialConfig(env: NodeJS.ProcessEnv, value: unknown): void {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid experimental installer configuration');
  const config = value as Record<string, unknown>;
  for (const name of ['url', 'license', 'token', 'publicKeyPem']) {
    if (
      typeof config[name] !== 'string' ||
      !(config[name] as string).trim() ||
      (config[name] as string).length > 8192
    ) {
      throw new Error('Invalid experimental installer configuration');
    }
  }
  if (typeof config.allowPrivateHttp !== 'boolean')
    throw new Error('Invalid experimental installer configuration');
  env.LIKAAPPS_MANAGEMENT_URL = config.url as string;
  env.LIKAAPPS_LICENSE_KEY = config.license as string;
  env.LIKAAPPS_INSTALLATION_TOKEN = config.token as string;
  env.LIKAAPPS_PUBLIC_KEY_PEM = config.publicKeyPem as string;
  env.LIKAAPPS_ALLOW_INSECURE_HTTP_TEST = config.allowPrivateHttp ? 'true' : 'false';
  env.LIKAAPPS_COMMERCIAL_ENABLED = 'true';
  // No experimental installer may transmit billable events until the integration is verified.
  env.LIKAAPPS_WORKER_ENABLED = 'false';
}

export function loadInstallerCommercialConfig(): void {
  if (
    process.platform !== 'win32' ||
    !fs.existsSync(path.join(process.cwd(), 'commercial-test-enabled'))
  )
    return;
  const result = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', READ_CONFIG],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 32768,
    },
  );
  if (result.status !== 0 || result.error)
    throw new Error('Could not read experimental installer configuration');
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    throw new Error('Invalid experimental installer configuration');
  }
  applyInstallerCommercialConfig(process.env, value);
}
