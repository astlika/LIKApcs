/**
 * Isolated, fail-closed online authorization state. Not wired to live transactions.
 * A caller may record success only after authenticating Management and verifying the
 * complete signed entitlement against the independently trusted key and current license.
 * Health checks and unverified HTTP 200 responses are never authorization.
 */
export class OnlineAuthorizationGate {
  readonly #toleranceMs: number;
  readonly #clock: () => number;
  #lastVerifiedAt: number | null = null;
  #lastObservedAt: number | null = null;
  #invalidated = false;

  constructor(toleranceMs: number, clock: () => number = () => performance.now()) {
    if (!Number.isSafeInteger(toleranceMs) || toleranceMs < 0 || toleranceMs > 60_000) {
      throw new RangeError('Invalid network tolerance');
    }
    this.#toleranceMs = toleranceMs;
    this.#clock = clock;
  }

  #now(): number {
    const now = this.#clock();
    if (
      !Number.isFinite(now) ||
      now < 0 ||
      (this.#lastObservedAt !== null && now < this.#lastObservedAt)
    ) {
      this.#lastVerifiedAt = null;
      this.#invalidated = true;
      throw new Error('Invalid monotonic clock');
    }
    this.#lastObservedAt = now;
    return now;
  }

  /** Only call after a complete signature, identity and entitlement validation. */
  recordVerifiedAuthorization(): void {
    this.#lastVerifiedAt = this.#now();
    this.#invalidated = false;
  }

  /** Explicit invalid, revoked or expired entitlement fails immediately, without tolerance. */
  invalidate(): void {
    this.#lastVerifiedAt = null;
    this.#invalidated = true;
  }

  isAuthorized(): boolean {
    const now = this.#now();
    return (
      !this.#invalidated &&
      this.#lastVerifiedAt !== null &&
      now - this.#lastVerifiedAt <= this.#toleranceMs
    );
  }

  assertAuthorized(): void {
    if (!this.isAuthorized()) throw new Error('Internet Connection Required');
  }
}
