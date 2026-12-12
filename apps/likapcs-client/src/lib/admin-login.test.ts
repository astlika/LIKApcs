import { describe, expect, it } from 'vitest';
import {
  ADMIN_BLOCK_MS,
  ADMIN_MAX_FAILURES,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  EMPTY_ADMIN_GUARD,
  adminBlockedFor,
  adminLoginProblem,
  afterAdminFailure,
  checkAdminLogin,
  createAdminLogin,
  isAdminUsername,
  isDefaultAdminLogin,
  normalizeAdminUsername,
  parseAdminGuard,
  parseAdminLogin,
} from './admin-login';

const T0 = Date.parse('2026-12-12T20:00:00.000Z');

describe('the sign-in every PC starts with', () => {
  it('is admin / admin while nothing is stored', async () => {
    expect(DEFAULT_ADMIN_USERNAME).toBe('admin');
    expect(DEFAULT_ADMIN_PASSWORD).toBe('admin');
    expect(await checkAdminLogin(null, 'admin', 'admin')).toBe('ok');
  });

  it('takes the name in any case and with spaces around it, the password exactly', async () => {
    expect(await checkAdminLogin(null, '  Admin ', 'admin')).toBe('ok');
    expect(await checkAdminLogin(null, 'ADMIN', 'admin')).toBe('ok');
    expect(await checkAdminLogin(null, 'admin', 'Admin')).toBe('wrong_password');
    expect(await checkAdminLogin(null, 'admin', 'admin ')).toBe('wrong_password');
    expect(await checkAdminLogin(null, 'admin', '')).toBe('wrong_password');
  });

  it('leaves every other name to the server', async () => {
    expect(await checkAdminLogin(null, 'owner', 'admin')).toBe('other_user');
    expect(await checkAdminLogin(null, 'kasjere', 'Owner12345')).toBe('other_user');
    expect(isAdminUsername(null, 'Admin')).toBe(true);
    expect(isAdminUsername(null, 'owner')).toBe(false);
  });

  it('is recognised when the owner types it as his new sign-in', () => {
    expect(isDefaultAdminLogin(' Admin', 'admin')).toBe(true);
    expect(isDefaultAdminLogin('admin', 'admin1')).toBe(false);
    expect(isDefaultAdminLogin('pronari', 'admin')).toBe(false);
  });
});

describe('a sign-in the owner chose', () => {
  it('replaces the starting one: admin / admin no longer opens anything', async () => {
    const stored = await createAdminLogin('Pronari', 'Sekret-2026');
    expect(stored.username).toBe('pronari');
    expect(await checkAdminLogin(stored, 'pronari', 'Sekret-2026')).toBe('ok');
    expect(await checkAdminLogin(stored, ' PRONARI ', 'Sekret-2026')).toBe('ok');
    expect(await checkAdminLogin(stored, 'pronari', 'sekret-2026')).toBe('wrong_password');
    expect(await checkAdminLogin(stored, 'admin', 'admin')).toBe('other_user');
    expect(isAdminUsername(stored, 'admin')).toBe(false);
    expect(isAdminUsername(stored, 'Pronari')).toBe(true);
  });

  it('keeps the name admin with another password', async () => {
    const stored = await createAdminLogin('admin', 'tjetër-1');
    expect(await checkAdminLogin(stored, 'admin', 'admin')).toBe('wrong_password');
    expect(await checkAdminLogin(stored, 'admin', 'tjetër-1')).toBe('ok');
  });

  it('stores a salted hash, never the password, and a new salt every time', async () => {
    const a = await createAdminLogin('admin', 'Sekret-2026');
    const b = await createAdminLogin('admin', 'Sekret-2026');
    const text = JSON.stringify(a);
    expect(text).not.toContain('Sekret-2026');
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(a.iterations).toBeGreaterThanOrEqual(100_000);
    // Windows keeps at most 1280 characters in one entry of the Credential Manager.
    expect(text.length).toBeLessThan(400);
  });

  it('survives the round trip through the secret store', async () => {
    const stored = await createAdminLogin('pronari', 'Sekret-2026');
    const back = parseAdminLogin(JSON.stringify(stored));
    expect(back).toEqual(stored);
    expect(await checkAdminLogin(back, 'pronari', 'Sekret-2026')).toBe('ok');
  });

  it('treats the same letters typed in another Unicode form as the same', async () => {
    const stored = await createAdminLogin('Çelësi', 'fjalë-kalim');
    const decomposed = 'fjale\u0308-kalim';
    expect(decomposed).not.toBe('fjalë-kalim');
    expect(await checkAdminLogin(stored, 'C\u0327ele\u0308si', decomposed)).toBe('ok');
  });
});

describe('a missing or damaged record', () => {
  it('means the starting sign-in again', async () => {
    for (const raw of [
      null,
      '',
      'not json',
      'null',
      '{}',
      '{"v":2,"username":"x","salt":"AAAA","hash":"AAAA","iterations":1000}',
      '{"v":1,"username":"","salt":"AAAA","hash":"AAAA","iterations":1000}',
      '{"v":1,"username":"x","salt":"***","hash":"AAAA","iterations":1000}',
      '{"v":1,"username":"x","salt":"AAAA","hash":"","iterations":1000}',
      '{"v":1,"username":"x","salt":"AAAA","hash":"AAAA","iterations":0}',
      '{"v":1,"username":"x","salt":"AAAA","hash":"AAAA","iterations":1.5}',
      '{"v":1,"username":"x","salt":"AAAA","hash":"AAAA","iterations":99999999999}',
    ]) {
      const stored = parseAdminLogin(raw);
      expect(stored, String(raw)).toBeNull();
      expect(await checkAdminLogin(stored, 'admin', 'admin')).toBe('ok');
    }
  });
});

describe('a new sign-in is checked before it is saved', () => {
  it('names what is wrong', () => {
    expect(adminLoginProblem('  ', 'abcd', 'abcd')).toBe('username_empty');
    expect(adminLoginProblem('a'.repeat(41), 'abcd', 'abcd')).toBe('username_long');
    expect(adminLoginProblem('admin', 'abc', 'abc')).toBe('password_short');
    expect(adminLoginProblem('admin', 'a'.repeat(129), 'a'.repeat(129))).toBe('password_long');
    expect(adminLoginProblem('admin', 'abcd', 'abce')).toBe('mismatch');
  });

  it('accepts four characters and more, spaces in the password included', () => {
    expect(adminLoginProblem('a', '1234', '1234')).toBeNull();
    expect(adminLoginProblem('a'.repeat(40), 'a'.repeat(128), 'a'.repeat(128))).toBeNull();
    expect(adminLoginProblem(' Pronari ', 'dy fjalë', 'dy fjalë')).toBeNull();
    expect(normalizeAdminUsername(' Pronari ')).toBe('pronari');
  });
});

describe('wrong passwords', () => {
  it('block the sign-in for five minutes after the fifth in a row', () => {
    let guard = EMPTY_ADMIN_GUARD;
    for (let i = 1; i < ADMIN_MAX_FAILURES; i += 1) {
      guard = afterAdminFailure(guard, T0);
      expect(guard).toEqual({ failures: i, blockedUntil: 0 });
      expect(adminBlockedFor(guard, T0)).toBe(0);
    }
    guard = afterAdminFailure(guard, T0);
    expect(guard).toEqual({ failures: 0, blockedUntil: T0 + ADMIN_BLOCK_MS });
    expect(adminBlockedFor(guard, T0)).toBe(ADMIN_BLOCK_MS);
    expect(adminBlockedFor(guard, T0 + ADMIN_BLOCK_MS - 1)).toBe(1);
    expect(adminBlockedFor(guard, T0 + ADMIN_BLOCK_MS)).toBe(0);
  });

  it('give five new tries once the block is over', () => {
    let guard = { failures: 0, blockedUntil: T0 };
    const later = T0 + 1;
    for (let i = 1; i < ADMIN_MAX_FAILURES; i += 1) guard = afterAdminFailure(guard, later);
    expect(adminBlockedFor(guard, later)).toBe(0);
    guard = afterAdminFailure(guard, later);
    expect(adminBlockedFor(guard, later)).toBe(ADMIN_BLOCK_MS);
  });

  it('never keep the owner out longer than one block when the PC clock was set back', () => {
    const guard = { failures: 0, blockedUntil: T0 + 30 * 24 * 60 * 60_000 };
    expect(adminBlockedFor(guard, T0)).toBe(ADMIN_BLOCK_MS);
  });

  it('are read back from the store, and nonsense counts as a clean slate', () => {
    expect(parseAdminGuard(JSON.stringify({ failures: 3, blockedUntil: 0 }))).toEqual({
      failures: 3,
      blockedUntil: 0,
    });
    expect(parseAdminGuard(JSON.stringify({ failures: 0, blockedUntil: T0 }))).toEqual({
      failures: 0,
      blockedUntil: T0,
    });
    expect(parseAdminGuard(JSON.stringify({ failures: 99, blockedUntil: -5 }))).toEqual({
      failures: ADMIN_MAX_FAILURES,
      blockedUntil: 0,
    });
    for (const raw of [null, '', 'x', 'null', '[]', '{"failures":"a","blockedUntil":"b"}'])
      expect(parseAdminGuard(raw), String(raw)).toEqual(EMPTY_ADMIN_GUARD);
  });
});
