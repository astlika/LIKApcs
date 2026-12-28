import { describe, expect, it } from 'vitest';
import { BitArray, Code128Reader } from '@zxing/library';
import { memberCardSvg, type MemberCardDesign } from '@likapcs/shared';

describe('membership card barcode', () => {
  it.each(['physical', 'phone'] as const)(
    'decodes the barcode rendered on the %s card',
    (format) => {
      const width = format === 'phone' ? 1080 : 856;
      const height = format === 'phone' ? 175 : 105;
      const y = format === 'phone' ? 1350 : 330;
      const data = {
        shopName: 'Arena',
        customerName: 'Arben',
        cardNumber: '2012345670',
        level: 'VIP',
      };
      for (const template of ['aurora', 'minimal', 'midnight'] as const) {
        const design: MemberCardDesign = {
          template,
          accent: '#6344ed',
          positions: { name: { x: 20, y: 20, scale: 1.5 } },
        };
        const svg = memberCardSvg(data, design, format);
        const row = new BitArray(width);
        const bars = [
          ...svg.matchAll(
            new RegExp(`<rect x="([0-9.]+)" y="${y}" width="([0-9.]+)" height="${height}"/>`, 'g'),
          ),
        ];
        expect(bars.length).toBeGreaterThan(10);
        for (const [, start, length] of bars) {
          for (let x = Number(start); x < Number(start) + Number(length); x += 1) row.set(x);
        }
        expect(new Code128Reader().decodeRow(0, row, new Map()).getText()).toBe(data.cardNumber);
      }
    },
  );
});
