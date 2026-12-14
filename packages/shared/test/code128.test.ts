import { describe, expect, it } from 'vitest';
import {
  CODE128_QUIET_MODULES,
  Code128Error,
  code128Bars,
  code128Modules,
  code128Values,
} from '../src/code128.js';

/**
 * The expected modules below were produced by an independent encoder (JsBarcode 3) and every one
 * of them was read back by an independent decoder (ZXing) while this file was written.
 */
describe('Code 128 — the barcode of a customer card', () => {
  it('packs a number of digits two per symbol (set C)', () => {
    expect(code128Values('2012345670')).toEqual([105, 20, 12, 34, 56, 70, 1]);
    expect(code128Modules('2012345670')).toBe(
      '110100111001100100111010110011100100010110001110001011010110000100110011011001100011101011',
    );
    expect(code128Modules('2099999993')).toBe(
      '110100111001100100111010111011110101110111101011101111010100011110110100010001100011101011',
    );
    expect(code128Modules('00')).toBe('1101001110011011001100110011001101100011101011');
    expect(code128Modules('9999')).toBe(
      '110100111001011101111010111011110101000111101100011101011',
    );
    expect(code128Modules('2000000000')).toBe(
      '110100111001100100111011011001100110110011001101100110011011001100110011101001100011101011',
    );
  });

  it('writes anything else a character per symbol (set B)', () => {
    expect(code128Modules('C-000001')).toBe(
      '110100100001000100011010011011100100111011001001110110010011101100100111011001001110110010011100110101111001001100011101011',
    );
    expect(code128Modules('LIKApcs')).toBe(
      '1101001000010001101110110001000101011000111010100011000101001111001000010110010111100100110010011101100011101011',
    );
    expect(code128Modules('a~ {')).toBe(
      '1101001000010010110000100010111101101100110011110110110110110011001100011101011',
    );
    // An odd number of digits cannot be packed in pairs.
    expect(code128Values('123')[0]).toBe(104);
  });

  it('is 11 modules a symbol and 13 for the stop, and starts and ends with a bar', () => {
    for (const text of ['2012345670', '20', 'C-000001', 'x']) {
      const modules = code128Modules(text);
      expect(modules.length).toBe(code128Values(text).length * 11 + 13);
      expect(modules.startsWith('11')).toBe(true);
      expect(modules.endsWith('11')).toBe(true);
      expect(modules).toMatch(/^[01]+$/);
    }
    // A card number: 90 modules, 110 with the quiet zones — three pixels a module fit a phone.
    expect(code128Modules('2012345670').length + 2 * CODE128_QUIET_MODULES).toBe(110);
  });

  it('gives the bars as rectangles that cover exactly the dark modules', () => {
    const text = '2099999993';
    const { modules, bars } = code128Bars(text);
    const drawn = Array.from({ length: modules }, () => '0');
    for (const bar of bars) for (let x = bar.x; x < bar.x + bar.width; x += 1) drawn[x] = '1';
    expect(drawn.join('')).toBe(code128Modules(text));
    // Bars never touch: between two of them there is at least one light module.
    for (let i = 1; i < bars.length; i += 1) {
      expect(bars[i]!.x).toBeGreaterThan(bars[i - 1]!.x + bars[i - 1]!.width);
    }
    // Three bars a symbol, four in the stop.
    expect(bars.length).toBe(code128Values(text).length * 3 + 4);
  });

  it('refuses what it cannot write', () => {
    expect(() => code128Modules('')).toThrow(Code128Error);
    expect(() => code128Modules('ë')).toThrow(Code128Error);
    expect(() => code128Modules('a\tb')).toThrow(Code128Error);
  });
});
