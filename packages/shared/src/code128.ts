/**
 * Code 128 — the barcode on a customer's card (0.42.0).
 *
 * Why Code 128: every scanner reads it out of the box, it carries its own check character, and a
 * number made of digits only is written two digits per symbol (code set C), which keeps the bars
 * wide enough to be read from a phone screen. Pure arithmetic, no drawing: the Admin turns the
 * modules into an SVG, a canvas (the card as a picture) or a printed slip.
 *
 * A symbol is 11 modules wide: three bars and three spaces, written here as their six widths,
 * bar first. The stop symbol has a seventh width (13 modules).
 */
const PATTERNS: readonly string[] = [
  '212222',
  '222122',
  '222221',
  '121223',
  '121322',
  '131222',
  '122213',
  '122312',
  '132212',
  '221213',
  '221312',
  '231212',
  '112232',
  '122132',
  '122231',
  '113222',
  '123122',
  '123221',
  '223211',
  '221132',
  '221231',
  '213212',
  '223112',
  '312131',
  '311222',
  '321122',
  '321221',
  '312212',
  '322112',
  '322211',
  '212123',
  '212321',
  '232121',
  '111323',
  '131123',
  '131321',
  '112313',
  '132113',
  '132311',
  '211313',
  '231113',
  '231311',
  '112133',
  '112331',
  '132131',
  '113123',
  '113321',
  '133121',
  '313121',
  '211331',
  '231131',
  '213113',
  '213311',
  '213131',
  '311123',
  '311321',
  '331121',
  '312113',
  '312311',
  '332111',
  '314111',
  '221411',
  '431111',
  '111224',
  '111422',
  '121124',
  '121421',
  '141122',
  '141221',
  '112214',
  '112412',
  '122114',
  '122411',
  '142112',
  '142211',
  '241211',
  '221114',
  '413111',
  '241112',
  '134111',
  '111242',
  '121142',
  '121241',
  '114212',
  '124112',
  '124211',
  '411212',
  '421112',
  '421211',
  '212141',
  '214121',
  '412121',
  '111143',
  '111341',
  '131141',
  '114113',
  '114311',
  '411113',
  '411311',
  '113141',
  '114131',
  '311141',
  '411131',
  '211412', // 103: start A
  '211214', // 104: start B
  '211232', // 105: start C
];
const STOP = '2331112';
const START_B = 104;
const START_C = 105;

/** The quiet zone a scanner needs on each side of the bars, in modules. */
export const CODE128_QUIET_MODULES = 10;

export class Code128Error extends Error {}

/**
 * The symbol values of `text`: the start symbol, the data, the check character. (The stop symbol
 * is not a value; `code128Modules` adds it.) Digits in an even number are packed two per symbol
 * (set C); anything else is written a character per symbol (set B: printable ASCII).
 */
export function code128Values(text: string): number[] {
  if (text.length === 0) throw new Code128Error('Nothing to encode');
  const values: number[] = [];
  if (/^\d+$/.test(text) && text.length % 2 === 0) {
    values.push(START_C);
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)));
  } else {
    values.push(START_B);
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (ch.length !== 1 || code < 32 || code > 126) {
        throw new Code128Error(`Code 128 (set B) cannot write the character "${ch}"`);
      }
      values.push(code - 32);
    }
  }
  let sum = values[0]!;
  for (let i = 1; i < values.length; i += 1) sum += values[i]! * i;
  values.push(sum % 103);
  return values;
}

/**
 * The barcode as modules, left to right: '1' is a bar, '0' a space. Without the quiet zones —
 * whoever draws it leaves `CODE128_QUIET_MODULES` empty modules on each side.
 */
export function code128Modules(text: string): string {
  let out = '';
  const write = (pattern: string) => {
    for (let i = 0; i < pattern.length; i += 1) {
      out += (i % 2 === 0 ? '1' : '0').repeat(Number(pattern[i]));
    }
  };
  for (const value of code128Values(text)) write(PATTERNS[value]!);
  write(STOP);
  return out;
}

/** The bars as rectangles in module units — what an SVG or a canvas draws. */
export function code128Bars(text: string): {
  modules: number;
  bars: { x: number; width: number }[];
} {
  const modules = code128Modules(text);
  const bars: { x: number; width: number }[] = [];
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === '0') {
      i += 1;
      continue;
    }
    let end = i;
    while (end < modules.length && modules[end] === '1') end += 1;
    bars.push({ x: i, width: end - i });
    i = end;
  }
  return { modules: modules.length, bars };
}
