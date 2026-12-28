/** Standalone client; not connected to business operations until the real API contract is verified. */
import { createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { isIP } from 'node:net';
import os from 'node:os';

export interface ManagementConfig {
  url: string;
  licenseKey: string;
  installationToken: string;
  /** Trusted Ed25519 SPKI PEM provisioned independently of the Management HTTP response. */
  trustedPublicKeyPem: string;
  timeoutMs?: number;
  /** For local mock tests only. Never enable in production. */
  allowInsecureLoopback?: boolean;
  /** Explicit testing-only override: private IPv4/Tailscale HTTP sends credentials in cleartext. */
  allowInsecurePrivateHttp?: boolean;
}
export type MeterEvent = {
  eventId: string;
  eventType: 'PRODUCT_UNIT' | 'GAMING_SESSION';
  quantity: number;
};
export type Correction = {
  correctionId: string;
  originalEventId: string;
  correctionType:
    'PRODUCT_RETURN' | 'QUANTITY_ERROR' | 'ACCIDENTAL_SESSION' | 'DUPLICATE_SALE' | 'OTHER';
  quantityDelta: number;
  reason: string;
  reportedBy?: string;
};

export function configFromEnvironment(env: NodeJS.ProcessEnv): ManagementConfig {
  return {
    url: env.LIKAAPPS_MANAGEMENT_URL ?? '',
    licenseKey: env.LIKAAPPS_LICENSE_KEY ?? '',
    installationToken: env.LIKAAPPS_INSTALLATION_TOKEN ?? '',
    trustedPublicKeyPem: env.LIKAAPPS_PUBLIC_KEY_PEM ?? env.LIKAAPPS_TRUSTED_PUBLIC_KEY_PEM ?? '',
    allowInsecurePrivateHttp: env.LIKAAPPS_ALLOW_INSECURE_HTTP_TEST === 'true',
  };
}

export class ManagementClient {
  readonly #origin: string;
  readonly #licenseKey: string;
  readonly #installationToken: string;
  readonly #publicKey: ReturnType<typeof createPublicKey>;
  readonly #timeout: number;

  constructor(config: ManagementConfig) {
    const url = new URL(config.url);
    const localHttp =
      config.allowInsecureLoopback === true &&
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === '[::1]');
    const privateHttp =
      config.allowInsecurePrivateHttp === true &&
      url.protocol === 'http:' &&
      isPrivateIpv4(url.hostname);
    if (
      (url.protocol !== 'https:' && !localHttp && !privateHttp) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== '/' && url.pathname !== '')
    ) {
      throw new Error('Management URL must be an HTTPS origin without credentials or path');
    }
    for (const value of [config.licenseKey, config.installationToken]) {
      if (!value || value.length > 4096 || /[^\x21-\x7e]/.test(value)) {
        throw new Error('Missing or invalid installation credential');
      }
    }
    this.#publicKey = createPublicKey(config.trustedPublicKeyPem);
    if (this.#publicKey.asymmetricKeyType !== 'ed25519')
      throw new Error('Expected trusted Ed25519 public key');
    this.#origin = url.origin;
    this.#licenseKey = config.licenseKey;
    this.#installationToken = config.installationToken;
    this.#timeout = config.timeoutMs ?? 5000;
    if (!Number.isInteger(this.#timeout) || this.#timeout < 1 || this.#timeout > 60000)
      throw new Error('Invalid timeout');
  }

  async #request(
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
    authenticated = false,
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (authenticated) {
      headers['X-License-Key'] = this.#licenseKey;
      headers['X-Installation-Token'] = this.#installationToken;
    }
    let response: Response;
    try {
      response = await fetch(this.#origin + path, {
        method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(this.#timeout),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        if ([400, 401, 403, 404].includes(response.status))
          throw new Error('Management authorization rejected');
        throw new Error('non-success response');
      }
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536))
        throw new Error('response too large');
      if (!response.body) throw new Error('empty response');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 65536) {
          await reader.cancel();
          throw new Error('response too large');
        }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (error) {
      if (error instanceof Error && error.message === 'Management authorization rejected')
        throw error;
      // Do not include response bodies, request headers, credentials, or server-supplied messages.
      throw new Error('Management request failed');
    }
  }

  health(): Promise<unknown> {
    return this.#request('/api/v1/health', 'GET');
  }
  publicKey(): Promise<unknown> {
    return this.#request('/api/v1/public-key', 'GET');
  }
  validateLicense(): Promise<unknown> {
    // Response is untrusted until the real signed payload format and entitlement checks are known.
    return this.#request('/api/v1/licenses/validate', 'POST', { licenseKey: this.#licenseKey });
  }
  async heartbeat(): Promise<void> {
    const localIps = [
      ...new Set(
        Object.values(os.networkInterfaces()).flatMap((entries) =>
          (entries ?? [])
            .filter((entry) => !entry.internal && isIP(entry.address) !== 0)
            .map((entry) => entry.address),
        ),
      ),
    ].slice(0, 32);
    const result = await this.#request(
      '/api/v1/installations/heartbeat',
      'POST',
      {
        deviceName: os.hostname().slice(0, 128),
        osVersion: `${os.type()} ${os.release()}`.slice(0, 128),
        localIps,
      },
      true,
    );
    if (!result || typeof result !== 'object') throw new Error('Management authorization rejected');
    const heartbeat = result as Record<string, unknown>;
    // GRACE has not yet been specified as a signed entitlement. Fail closed until verified.
    if (
      heartbeat.authorized !== true ||
      heartbeat.status !== 'ACTIVE' ||
      heartbeat.inGracePeriod !== false
    )
      throw new Error('Management authorization rejected');
  }
  async submitEvent(event: MeterEvent): Promise<unknown> {
    if (
      !isIdentifier(event.eventId) ||
      !['PRODUCT_UNIT', 'GAMING_SESSION'].includes(event.eventType) ||
      !Number.isSafeInteger(event.quantity) ||
      event.quantity < 1 ||
      (event.eventType === 'GAMING_SESSION' && event.quantity !== 1)
    )
      throw new Error('Invalid metering event');
    const response = await this.#request(
      '/api/v1/metering/events',
      'POST',
      {
        eventId: event.eventId,
        eventType: event.eventType,
        quantity: event.quantity,
        licenseKey: this.#licenseKey,
      },
      true,
    );
    // Fail closed: a generic 2xx response alone cannot acknowledge a durable event.
    if (!response || typeof response !== 'object')
      throw new Error('Invalid metering acknowledgement');
    const envelope = response as Record<string, unknown>;
    const record =
      envelope.event && typeof envelope.event === 'object'
        ? (envelope.event as Record<string, unknown>)
        : envelope;
    if ((record.event_id ?? record.eventId) !== event.eventId)
      throw new Error('Invalid metering acknowledgement');
    return response;
  }
  submitCorrection(correction: Correction): Promise<unknown> {
    if (
      !isIdentifier(correction.correctionId) ||
      !isIdentifier(correction.originalEventId) ||
      ![
        'PRODUCT_RETURN',
        'QUANTITY_ERROR',
        'ACCIDENTAL_SESSION',
        'DUPLICATE_SALE',
        'OTHER',
      ].includes(correction.correctionType) ||
      !Number.isSafeInteger(correction.quantityDelta) ||
      correction.quantityDelta >= 0 ||
      typeof correction.reason !== 'string' ||
      !correction.reason.trim() ||
      correction.reason.length > 160 ||
      (correction.reportedBy !== undefined && !isIdentifier(correction.reportedBy))
    ) {
      throw new Error('Invalid correction');
    }
    // The caller must persist and reuse correctionId; this method does not retry automatically.
    return this.#request(
      '/api/v1/corrections',
      'POST',
      {
        correctionId: correction.correctionId,
        originalEventId: correction.originalEventId,
        correctionType: correction.correctionType,
        quantityDelta: correction.quantityDelta,
        reason: correction.reason,
        ...(correction.reportedBy === undefined ? {} : { reportedBy: correction.reportedBy }),
      },
      true,
    );
  }
  /** Validate the owner-supplied v0.2.4 response contract; fail closed on unknown states. */
  async verifyLicense(
    nowMs: number = Date.now(),
  ): Promise<{ licenseType: string; expiresAt: string | null }> {
    await this.heartbeat();
    const keyResponse = (await this.publicKey()) as Record<string, unknown>;
    const result = (await this.validateLicense()) as Record<string, unknown>;
    if (
      !keyResponse ||
      keyResponse.algorithm !== 'Ed25519' ||
      typeof keyResponse.publicKeyPem !== 'string' ||
      !result ||
      result.valid !== true ||
      !result.license ||
      typeof result.license !== 'object' ||
      !Number.isFinite(nowMs)
    )
      throw new Error('License authorization failed');
    const l = result.license as Record<string, unknown>;
    const nonempty = (x: unknown): x is string =>
      typeof x === 'string' && x.length > 0 && x.length <= 256;
    const nullableString = (x: unknown): x is string | null => x === null || nonempty(x);
    if (
      !nonempty(l.id) ||
      l.license_key !== this.#licenseKey ||
      !nonempty(l.tenant_id) ||
      !nonempty(l.customer_id) ||
      !nonempty(l.product_id) ||
      !['TRIAL', 'METERED', 'LIFETIME', 'EXPIRING'].includes(String(l.license_type)) ||
      l.status !== 'ACTIVE' ||
      !nonempty(l.starts_at) ||
      !nullableString(l.expires_at) ||
      !nullableString(l.current_period_start) ||
      !nullableString(l.current_period_end) ||
      !validRate(l.product_unit_rate_micro, l.license_type) ||
      !validRate(l.session_rate_micro, l.license_type) ||
      l.currency !== 'EUR' ||
      typeof l.signature !== 'string' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(l.signature)
    )
      throw new Error('License authorization failed');
    const start = Date.parse(l.starts_at);
    const expires = l.expires_at === null ? null : Date.parse(l.expires_at as string);
    if (
      !Number.isFinite(start) ||
      start > nowMs ||
      (expires !== null && (!Number.isFinite(expires) || expires <= nowMs)) ||
      (l.license_type === 'LIFETIME' && expires !== null) ||
      (['TRIAL', 'EXPIRING'].includes(String(l.license_type)) && expires === null)
    ) {
      throw new Error('License authorization failed');
    }
    // Property insertion order follows the specified JSON.stringify signature contract exactly.
    const signed = {
      id: l.id,
      licenseKey: l.license_key,
      tenantId: l.tenant_id,
      customerId: l.customer_id,
      productId: l.product_id,
      licenseType: l.license_type,
      status: l.status,
      startsAt: l.starts_at,
      expiresAt: l.expires_at,
      currentPeriodStart: l.current_period_start,
      currentPeriodEnd: l.current_period_end,
      productUnitRateMicro: l.product_unit_rate_micro,
      sessionRateMicro: l.session_rate_micro,
      currency: l.currency,
    };
    if (
      !this.verifySignedPayload(
        Buffer.from(JSON.stringify(signed)),
        Buffer.from(l.signature, 'base64'),
        keyResponse.publicKeyPem,
      )
    ) {
      throw new Error('License authorization failed');
    }
    return { licenseType: l.license_type as string, expiresAt: l.expires_at as string | null };
  }
  /** Verify exact bytes and only against a separately pinned key; fetched keys are never trusted automatically. */
  verifySignedPayload(
    payload: Uint8Array,
    signature: Uint8Array,
    fetchedPublicKeyPem: string,
  ): boolean {
    try {
      const remote = createPublicKey(fetchedPublicKeyPem);
      if (remote.asymmetricKeyType !== 'ed25519') return false;
      const pinned = this.#publicKey.export({ format: 'der', type: 'spki' });
      const candidate = remote.export({ format: 'der', type: 'spki' });
      return (
        pinned.length === candidate.length &&
        timingSafeEqual(pinned, candidate) &&
        verify(null, payload, this.#publicKey, signature)
      );
    } catch {
      return false;
    }
  }
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/** Private LAN and Tailscale IPv4 only; HTTP is still unencrypted and only for isolated tests. */
function isPrivateIpv4(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false;
  const parts = hostname.split('.').map(Number);
  const [a, b] = parts;
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
    (a === 100 && b !== undefined && b >= 64 && b <= 127)
  );
}

function validRate(value: unknown, licenseType: unknown): boolean {
  return (
    (value === null && licenseType !== 'METERED') ||
    (Number.isSafeInteger(value) && Number(value) >= 0)
  );
}
