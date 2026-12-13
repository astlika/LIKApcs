/**
 * Physical keys for the staff keyboard editor. `code` names the position, not the character
 * produced by the current Windows keyboard language (the key above Tab is always Backquote).
 * The native client must map these positions to Windows scan codes, not virtual characters.
 */
import { z } from 'zod';

export interface KeyboardKey {
  code: string;
  label: string;
  width?: number;
}

export const KEYBOARD_ROWS: readonly (readonly KeyboardKey[])[] = [
  [
    { code: 'Escape', label: 'Esc' },
    ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, label: `F${i + 1}` })),
    { code: 'PrintScreen', label: 'PrtSc' },
    { code: 'ScrollLock', label: 'ScrLk' },
    { code: 'Pause', label: 'Pause' },
  ],
  [
    { code: 'Backquote', label: '` ~' },
    ...Array.from({ length: 10 }, (_, i) => ({
      code: `Digit${(i + 1) % 10}`,
      label: `${(i + 1) % 10}`,
    })),
    { code: 'Minus', label: '- _' },
    { code: 'Equal', label: '= +' },
    { code: 'Backspace', label: 'Backspace', width: 2 },
    { code: 'Insert', label: 'Ins' },
    { code: 'Home', label: 'Home' },
    { code: 'PageUp', label: 'PgUp' },
    { code: 'NumLock', label: 'Num' },
    { code: 'NumpadDivide', label: '/' },
    { code: 'NumpadMultiply', label: '*' },
    { code: 'NumpadSubtract', label: '-' },
  ],
  [
    { code: 'Tab', label: 'Tab', width: 1.5 },
    ...'QWERTYUIOP'.split('').map((label) => ({ code: `Key${label}`, label })),
    { code: 'BracketLeft', label: '[ {' },
    { code: 'BracketRight', label: '] }' },
    { code: 'Backslash', label: '\\ |', width: 1.5 },
    { code: 'Delete', label: 'Del' },
    { code: 'End', label: 'End' },
    { code: 'PageDown', label: 'PgDn' },
    ...[7, 8, 9].map((n) => ({ code: `Numpad${n}`, label: String(n) })),
    { code: 'NumpadAdd', label: '+' },
  ],
  [
    { code: 'CapsLock', label: 'Caps', width: 1.75 },
    ...'ASDFGHJKL'.split('').map((label) => ({ code: `Key${label}`, label })),
    { code: 'Semicolon', label: '; :' },
    { code: 'Quote', label: '\' "' },
    { code: 'Enter', label: 'Enter', width: 2.25 },
    ...[4, 5, 6].map((n) => ({ code: `Numpad${n}`, label: String(n) })),
  ],
  [
    { code: 'ShiftLeft', label: 'Shift', width: 1.5 },
    { code: 'IntlBackslash', label: '\\ |' },
    ...'ZXCVBNM'.split('').map((label) => ({ code: `Key${label}`, label })),
    { code: 'Comma', label: ', <' },
    { code: 'Period', label: '. >' },
    { code: 'Slash', label: '/ ?' },
    { code: 'ShiftRight', label: 'Shift', width: 2 },
    { code: 'ArrowUp', label: '↑' },
    ...[1, 2, 3].map((n) => ({ code: `Numpad${n}`, label: String(n) })),
    { code: 'NumpadEnter', label: 'Enter' },
  ],
  [
    { code: 'ControlLeft', label: 'Ctrl', width: 1.25 },
    { code: 'MetaLeft', label: 'Win' },
    { code: 'AltLeft', label: 'Alt', width: 1.25 },
    { code: 'Space', label: 'Space', width: 5 },
    { code: 'AltRight', label: 'AltGr', width: 1.25 },
    { code: 'MetaRight', label: 'Win' },
    { code: 'ContextMenu', label: 'Menu' },
    { code: 'ControlRight', label: 'Ctrl', width: 1.25 },
    { code: 'ArrowLeft', label: '←' },
    { code: 'ArrowDown', label: '↓' },
    { code: 'ArrowRight', label: '→' },
    { code: 'Numpad0', label: '0', width: 2 },
    { code: 'NumpadDecimal', label: '.' },
  ],
];

export const KEYBOARD_CODES = new Set(KEYBOARD_ROWS.flat().map((key) => key.code));

/** A deadline is absolute UTC milliseconds, so a restart never restarts a countdown. */
export const keyboardRuleSchema = z.object({
  code: z.string().refine((code) => KEYBOARD_CODES.has(code), 'Unknown physical key'),
  blockAt: z.number().int().nonnegative().max(8_640_000_000_000_000),
});
export const keyboardPolicySchema = z
  .object({ rules: z.array(keyboardRuleSchema).max(KEYBOARD_CODES.size) })
  .superRefine(({ rules }, ctx) => {
    const seen = new Set<string>();
    for (const [index, rule] of rules.entries()) {
      if (seen.has(rule.code))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rules', index, 'code'],
          message: 'Duplicate key',
        });
      seen.add(rule.code);
    }
  });
export type KeyboardPolicy = z.infer<typeof keyboardPolicySchema>;

/** Build a deadline at the time the administrator saves, never from a client-local timer. */
export function keyboardBlockAt(savedAtMs: number, delayMinutes: number): number {
  if (
    !Number.isSafeInteger(savedAtMs) ||
    savedAtMs < 0 ||
    !Number.isInteger(delayMinutes) ||
    delayMinutes < 0 ||
    delayMinutes > 10080
  )
    throw new RangeError('Invalid keyboard block deadline');
  const deadline = savedAtMs + delayMinutes * 60_000;
  if (!Number.isSafeInteger(deadline) || deadline > 8_640_000_000_000_000)
    throw new RangeError('Invalid keyboard block deadline');
  return deadline;
}

/** Pure decision used for previews/tests; native enforcement also protects staff shortcuts. */
export function keyboardBlocked(
  policy: KeyboardPolicy,
  code: string,
  nowMs: number,
  inSession: boolean,
): boolean {
  return inSession && policy.rules.some((rule) => rule.code === code && nowMs >= rule.blockAt);
}

/** Windows set-1 scan code plus bit 8 for E0/extended keys. Physical positions, not characters. */
export const KEYBOARD_SCANS: Readonly<Record<string, number>> = {
  Escape: 0x01,
  F1: 0x3b,
  F2: 0x3c,
  F3: 0x3d,
  F4: 0x3e,
  F5: 0x3f,
  F6: 0x40,
  F7: 0x41,
  F8: 0x42,
  F9: 0x43,
  F10: 0x44,
  F11: 0x57,
  F12: 0x58,
  PrintScreen: 0x137,
  ScrollLock: 0x46,
  Pause: 0x45,
  Backquote: 0x29,
  Digit1: 0x02,
  Digit2: 0x03,
  Digit3: 0x04,
  Digit4: 0x05,
  Digit5: 0x06,
  Digit6: 0x07,
  Digit7: 0x08,
  Digit8: 0x09,
  Digit9: 0x0a,
  Digit0: 0x0b,
  Minus: 0x0c,
  Equal: 0x0d,
  Backspace: 0x0e,
  Tab: 0x0f,
  KeyQ: 0x10,
  KeyW: 0x11,
  KeyE: 0x12,
  KeyR: 0x13,
  KeyT: 0x14,
  KeyY: 0x15,
  KeyU: 0x16,
  KeyI: 0x17,
  KeyO: 0x18,
  KeyP: 0x19,
  BracketLeft: 0x1a,
  BracketRight: 0x1b,
  Backslash: 0x2b,
  CapsLock: 0x3a,
  KeyA: 0x1e,
  KeyS: 0x1f,
  KeyD: 0x20,
  KeyF: 0x21,
  KeyG: 0x22,
  KeyH: 0x23,
  KeyJ: 0x24,
  KeyK: 0x25,
  KeyL: 0x26,
  Semicolon: 0x27,
  Quote: 0x28,
  Enter: 0x1c,
  ShiftLeft: 0x2a,
  IntlBackslash: 0x56,
  KeyZ: 0x2c,
  KeyX: 0x2d,
  KeyC: 0x2e,
  KeyV: 0x2f,
  KeyB: 0x30,
  KeyN: 0x31,
  KeyM: 0x32,
  Comma: 0x33,
  Period: 0x34,
  Slash: 0x35,
  ShiftRight: 0x36,
  ControlLeft: 0x1d,
  ControlRight: 0x11d,
  MetaLeft: 0x15b,
  MetaRight: 0x15c,
  AltLeft: 0x38,
  AltRight: 0x138,
  Space: 0x39,
  ContextMenu: 0x15d,
  Insert: 0x152,
  Home: 0x147,
  PageUp: 0x149,
  Delete: 0x153,
  End: 0x14f,
  PageDown: 0x151,
  ArrowUp: 0x148,
  ArrowLeft: 0x14b,
  ArrowDown: 0x150,
  ArrowRight: 0x14d,
  NumLock: 0x145,
  NumpadDivide: 0x135,
  NumpadMultiply: 0x37,
  NumpadSubtract: 0x4a,
  NumpadAdd: 0x4e,
  NumpadEnter: 0x11c,
  NumpadDecimal: 0x53,
  Numpad0: 0x52,
  Numpad1: 0x4f,
  Numpad2: 0x50,
  Numpad3: 0x51,
  Numpad4: 0x4b,
  Numpad5: 0x4c,
  Numpad6: 0x4d,
  Numpad7: 0x47,
  Numpad8: 0x48,
  Numpad9: 0x49,
};
