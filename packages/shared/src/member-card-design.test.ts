import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PHONE_CARD,
  DEFAULT_PHYSICAL_CARD,
  memberCardDesignSchema,
  memberCardSvg,
} from './member-card-design.js';
import { validateSettingsPatch } from './settings.js';
const data = {
  shopName: 'Shop & Co',
  customerName: '<script>alert(1)</script>',
  cardNumber: '2012345670',
  level: 'Gold',
};
describe('member card artwork', () => {
  it('renders separate physical and phone sizes with escaped text and a high-contrast barcode', () => {
    const physical = memberCardSvg(data, DEFAULT_PHYSICAL_CARD, 'physical');
    const phone = memberCardSvg(data, DEFAULT_PHONE_CARD, 'phone');
    expect(physical).toContain('viewBox="0 0 856 540"');
    expect(phone).toContain('viewBox="0 0 1080 1920"');
    for (const svg of [physical, phone]) {
      expect(svg).toContain('&lt;script&gt;');
      expect(svg).not.toContain('<script>');
      expect(svg).toContain('shape-rendering="crispEdges"');
      expect(svg).toContain('2012 345 670');
    }
  });
  it('rejects injected colours and invalid presets', () => {
    expect(
      memberCardDesignSchema.safeParse({ template: 'aurora', accent: 'url(https://example.com)' })
        .success,
    ).toBe(false);
    expect(() =>
      validateSettingsPatch({
        'membership.card_phone_design': { template: 'bad', accent: '#000000' },
      }),
    ).toThrow();
    expect(validateSettingsPatch({ 'membership.card_phone_design': DEFAULT_PHONE_CARD })).toEqual({
      'membership.card_phone_design': DEFAULT_PHONE_CARD,
    });
  });
  it('only embeds validated inline PNG or JPEG artwork', () => {
    expect(
      memberCardDesignSchema.safeParse({
        ...DEFAULT_PHONE_CARD,
        background: 'https://attacker.invalid/image.png',
      }).success,
    ).toBe(false);
    expect(
      memberCardDesignSchema.safeParse({
        ...DEFAULT_PHONE_CARD,
        logo: 'data:image/svg+xml;base64,PHN2Zz4=',
      }).success,
    ).toBe(false);
    const svg = memberCardSvg(
      data,
      { ...DEFAULT_PHONE_CARD, logo: 'data:image/png;base64,iVBORw==' },
      'phone',
    );
    expect(svg).toContain('data:image/png;base64,iVBORw==');
  });
});
