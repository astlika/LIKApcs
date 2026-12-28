import { describe, expect, it } from 'vitest';
import type { ClientAdItem } from '@likapcs/shared';
import { selectSessionAd } from './session-ad';

const item = (id: string, overrides: Partial<ClientAdItem> = {}) =>
  ({ id, kind: 'product', imageUrl: '/image.png', endsAt: null, ...overrides }) as ClientAdItem;
describe('small session promotion', () => {
  it('rotates products with photos and excludes custom slides, missing images, invalid and expired offers', () => {
    const list = [
      item('a'),
      item('b'),
      item('custom', { kind: 'custom' }),
      item('empty', { imageUrl: null }),
      item('expired', { endsAt: '2020-01-01T00:00:00Z' }),
      item('bad', { endsAt: 'invalid' }),
    ];
    expect(selectSessionAd(list, Date.parse('2026-01-01T00:00:00Z'), 0, 5)?.id).toBe('a');
    expect(selectSessionAd(list, Date.parse('2026-01-01T00:00:00Z'), 5, 5)?.id).toBe('b');
    expect(selectSessionAd(list, Date.parse('2026-01-01T00:00:00Z'), 10, 5)?.id).toBe('a');
    expect(
      selectSessionAd([item('expired', { endsAt: '2020-01-01T00:00:00Z' })], Date.now(), 0, 5),
    ).toBeNull();
  });
});
