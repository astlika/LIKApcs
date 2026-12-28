/**
 * 0.42.1: the admin sign-in of this PC.
 *
 * It is checked on the PC itself, with no server: a PC whose server is gone (a new main PC, a
 * lost database) could otherwise never be moved, because the staff unlock that opens the
 * connection settings is verified by the very server that no longer answers.
 *
 * Every PC starts with the same name and password (below) until the owner changes them in the
 * client's settings. What is kept is a salted PBKDF2 hash in the client's secret store, never the
 * password. A PC whose record is missing or unreadable is back on the starting sign-in: that is
 * the way out for an owner who forgot the one he chose (docs/network-protocol.md, server pinning).
 */

/** The sign-in every PC starts with. Public knowledge: this file is in a public repository. */
export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = 'admin';

export const ADMIN_USERNAME_MAX = 40;
export const ADMIN_PASSWORD_MIN = 4;
export const ADMIN_PASSWORD_MAX = 128;
/** Wrong passwords in a row before the sign-in stops answering for a while. */
export const ADMIN_MAX_FAILURES = 5;
export const ADMIN_BLOCK_MS = 5 * 60_000;
/** How long the settings stay open for the admin after a sign-in. */
export const ADMIN_GRANT_MS = 5 * 60_000;

const PBKDF2_ITERATIONS = 150_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

/** What the secret store holds once the owner chose his own sign-in. */
export interface StoredAdminLogin {
  v: 1;
  /** Normalised (trimmed, lower case): the name is not case sensitive. */
  username: string;
  salt: string;
  hash: string;
  iterations: number;
}

/** Wrong tries so far and, after too many, the instant the sign-in answers again. */
export interface AdminGuard {
  failures: number;
  blockedUntil: number;
}

export const EMPTY_ADMIN_GUARD: AdminGuard = { failures: 0, blockedUntil: 0 };

export function normalizeAdminUsername(input: string): string {
  return input.normalize('NFC').trim().toLowerCase();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

/** Same length and same bytes, without stopping at the first difference. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/** True when this name and password are the ones every PC starts with. */
export function isDefaultAdminLogin(username: string, password: string): boolean {
  return (
    normalizeAdminUsername(username) === DEFAULT_ADMIN_USERNAME &&
    password === DEFAULT_ADMIN_PASSWORD
  );
}

export async function createAdminLogin(
  username: string,
  password: string,
): Promise<StoredAdminLogin> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return {
    v: 1,
    username: normalizeAdminUsername(username),
    salt: toBase64(salt),
    hash: toBase64(hash),
    iterations: PBKDF2_ITERATIONS,
  };
}

/** The stored record, or null (= the starting sign-in) when there is none or it cannot be read. */
export function parseAdminLogin(raw: string | null): StoredAdminLogin | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredAdminLogin> | null;
    if (
      !value ||
      value.v !== 1 ||
      typeof value.username !== 'string' ||
      value.username === '' ||
      typeof value.salt !== 'string' ||
      typeof value.hash !== 'string' ||
      typeof value.iterations !== 'number' ||
      !Number.isInteger(value.iterations) ||
      value.iterations < 1 ||
      value.iterations > 10_000_000
    )
      return null;
    // Both must decode: a damaged record must not lock the owner out for good.
    if (fromBase64(value.salt).length === 0 || fromBase64(value.hash).length === 0) return null;
    return {
      v: 1,
      username: value.username,
      salt: value.salt,
      hash: value.hash,
      iterations: value.iterations,
    };
  } catch {
    return null;
  }
}

export type AdminCheck = 'ok' | 'wrong_password' | 'other_user';

/**
 * Checks a typed name and password against this PC's admin sign-in. `other_user` means the name
 * is somebody else's (a staff account of the server): the caller leaves it to the server.
 */
export async function checkAdminLogin(
  stored: StoredAdminLogin | null,
  username: string,
  password: string,
): Promise<AdminCheck> {
  const name = normalizeAdminUsername(username);
  if (!stored) {
    if (name !== DEFAULT_ADMIN_USERNAME) return 'other_user';
    return password === DEFAULT_ADMIN_PASSWORD ? 'ok' : 'wrong_password';
  }
  if (name !== stored.username) return 'other_user';
  const hash = await pbkdf2(password, fromBase64(stored.salt), stored.iterations);
  return sameBytes(hash, fromBase64(stored.hash)) ? 'ok' : 'wrong_password';
}

/** True when the typed name is the admin's on this PC (whatever the password). */
export function isAdminUsername(stored: StoredAdminLogin | null, username: string): boolean {
  return normalizeAdminUsername(username) === (stored?.username ?? DEFAULT_ADMIN_USERNAME);
}

export type AdminLoginProblem =
  'username_empty' | 'username_long' | 'password_short' | 'password_long' | 'mismatch';

/** What is wrong with a new sign-in the owner typed, or null when it can be saved. */
export function adminLoginProblem(
  username: string,
  password: string,
  repeat: string,
): AdminLoginProblem | null {
  const name = normalizeAdminUsername(username);
  if (name === '') return 'username_empty';
  if ([...name].length > ADMIN_USERNAME_MAX) return 'username_long';
  if ([...password].length < ADMIN_PASSWORD_MIN) return 'password_short';
  if ([...password].length > ADMIN_PASSWORD_MAX) return 'password_long';
  if (password !== repeat) return 'mismatch';
  return null;
}

export function parseAdminGuard(raw: string | null): AdminGuard {
  if (!raw) return EMPTY_ADMIN_GUARD;
  try {
    const value = JSON.parse(raw) as Partial<AdminGuard> | null;
    const failures = Number(value?.failures);
    const blockedUntil = Number(value?.blockedUntil);
    return {
      failures:
        Number.isInteger(failures) && failures > 0 ? Math.min(failures, ADMIN_MAX_FAILURES) : 0,
      blockedUntil: Number.isFinite(blockedUntil) && blockedUntil > 0 ? blockedUntil : 0,
    };
  } catch {
    return EMPTY_ADMIN_GUARD;
  }
}

/**
 * Milliseconds until the sign-in answers again (0 = it answers now). Never more than one block:
 * a PC clock that was set back must not keep the owner out for days.
 */
export function adminBlockedFor(guard: AdminGuard, nowMs: number): number {
  if (guard.blockedUntil <= nowMs) return 0;
  return Math.min(guard.blockedUntil - nowMs, ADMIN_BLOCK_MS);
}

/** One more wrong password. The fifth in a row starts a block and the count begins again. */
export function afterAdminFailure(guard: AdminGuard, nowMs: number): AdminGuard {
  const failures = guard.failures + 1;
  if (failures >= ADMIN_MAX_FAILURES) return { failures: 0, blockedUntil: nowMs + ADMIN_BLOCK_MS };
  return { failures, blockedUntil: 0 };
}
