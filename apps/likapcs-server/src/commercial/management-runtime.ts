import { OnlineAuthorizationGate } from './online-authorization-gate.js';
import { AppError } from '../errors.js';

export interface LicenseVerifier {
  verifyLicense(): Promise<{ licenseType: string; expiresAt: string | null }>;
}

/** An opt-in runtime controller. Start with no authorization, never on HTTP health alone. */
export class ManagementRuntime {
  readonly #gate: OnlineAuthorizationGate;
  readonly #verify: LicenseVerifier;
  readonly #wallClock: () => number;
  #expiresAt: number | null = null;
  #busy = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;

  constructor(
    verify: LicenseVerifier,
    toleranceMs = 45_000,
    monotonicClock?: () => number,
    wallClock: () => number = Date.now,
  ) {
    this.#verify = verify;
    this.#gate = new OnlineAuthorizationGate(toleranceMs, monotonicClock);
    this.#wallClock = wallClock;
  }
  status(): { enabled: true; authorized: boolean } {
    try {
      const now = this.#wallClock();
      if (!Number.isFinite(now) || (this.#expiresAt !== null && now >= this.#expiresAt))
        this.#gate.invalidate();
      return { enabled: true, authorized: this.#gate.isAuthorized() };
    } catch {
      this.#gate.invalidate();
      return { enabled: true, authorized: false };
    }
  }
  assertAuthorized(): void {
    if (!this.status().authorized)
      throw new AppError(503, 'internet_connection_required', 'Internet Connection Required');
  }
  async refresh(): Promise<void> {
    if (this.#busy || this.#stopped) return;
    this.#busy = true;
    try {
      const result = await this.#verify.verifyLicense();
      if (this.#stopped) return;
      const expiry = result.expiresAt === null ? null : Date.parse(result.expiresAt);
      const now = this.#wallClock();
      if (
        !Number.isFinite(now) ||
        (expiry !== null && (!Number.isFinite(expiry) || expiry <= now))
      ) {
        this.#gate.invalidate();
        return;
      }
      this.#expiresAt = expiry;
      this.#gate.recordVerifiedAuthorization();
    } catch (error) {
      // Only transport failures receive the short tolerance. Invalid or revoked credentials
      // and signature failures are closed immediately. Never log credential-bearing bodies.
      if (!(error instanceof Error) || error.message !== 'Management request failed')
        this.#gate.invalidate();
    } finally {
      this.#busy = false;
    }
  }
  start(intervalMs = 15_000): void {
    if (
      this.#timer ||
      this.#stopped ||
      !Number.isSafeInteger(intervalMs) ||
      intervalMs < 1000 ||
      intervalMs > 30_000
    )
      throw new Error('Invalid runtime start');
    void this.refresh();
    this.#timer = setInterval(() => void this.refresh(), intervalMs);
    this.#timer.unref?.();
  }
  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#gate.invalidate();
  }
}
