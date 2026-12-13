import { describe, expect, it } from 'vitest';
import {
  KEYBOARD_CODES,
  KEYBOARD_ROWS,
  KEYBOARD_SCANS,
  keyboardBlockAt,
  keyboardBlocked,
  keyboardPolicySchema,
} from './keyboard-control';

describe('keyboard control', () => {
  it('lists unique physical keys including punctuation, navigation and numpad', () => {
    expect(KEYBOARD_CODES.size).toBe(KEYBOARD_ROWS.flat().length);
    expect([...KEYBOARD_CODES].filter((code) => KEYBOARD_SCANS[code] === undefined)).toEqual([]);
    expect(new Set(Object.values(KEYBOARD_SCANS)).size).toBe(KEYBOARD_CODES.size);
    for (const code of [
      'Escape',
      'Backquote',
      'Quote',
      'KeyM',
      'KeyX',
      'IntlBackslash',
      'NumpadEnter',
    ])
      expect(KEYBOARD_CODES.has(code)).toBe(true);
  });
  it('validates policies and rejects duplicates and unknown keys', () => {
    expect(
      keyboardPolicySchema.safeParse({ rules: [{ code: 'KeyM', blockAt: 123 }] }).success,
    ).toBe(true);
    expect(
      keyboardPolicySchema.safeParse({
        rules: [
          { code: 'KeyM', blockAt: 123 },
          { code: 'KeyM', blockAt: 124 },
        ],
      }).success,
    ).toBe(false);
    expect(
      keyboardPolicySchema.safeParse({ rules: [{ code: 'made-up', blockAt: 123 }] }).success,
    ).toBe(false);
    expect(
      keyboardPolicySchema.safeParse({ rules: [{ code: 'Escape', blockAt: -1 }] }).success,
    ).toBe(false);
  });
  it('counts independently from saving, only during a session, including after a restart', () => {
    const savedAt = 1_700_000_000_000;
    const policy = keyboardPolicySchema.parse({
      rules: [
        { code: 'KeyX', blockAt: keyboardBlockAt(savedAt, 10) },
        { code: 'KeyM', blockAt: keyboardBlockAt(savedAt, 20) },
        { code: 'Escape', blockAt: keyboardBlockAt(savedAt, 0) },
      ],
    });
    expect(keyboardBlocked(policy, 'Escape', savedAt, true)).toBe(true);
    expect(keyboardBlocked(policy, 'Escape', savedAt, false)).toBe(false);
    expect(keyboardBlocked(policy, 'KeyX', savedAt + 599999, true)).toBe(false);
    const restored = keyboardPolicySchema.parse(JSON.parse(JSON.stringify(policy)));
    expect(keyboardBlocked(restored, 'KeyX', savedAt + 600000, true)).toBe(true);
    expect(keyboardBlocked(restored, 'KeyM', savedAt + 600000, true)).toBe(false);
    expect(keyboardBlocked(restored, 'KeyM', savedAt + 1200000, true)).toBe(true);
  });
  it('rejects bad scheduling values', () => {
    for (const delay of [-1, 0.5, 10081, NaN]) expect(() => keyboardBlockAt(1000, delay)).toThrow();
    expect(() => keyboardBlockAt(NaN, 1)).toThrow();
  });
});
