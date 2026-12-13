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
