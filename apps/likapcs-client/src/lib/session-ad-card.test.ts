import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SETTING_DEFAULTS } from '@likapcs/shared';
import { SessionAdCard } from '../components/SessionAdCard';

describe('session promotion card', () => {
  const item = {
    name: 'Long product name',
    imageUrl: '/product.png',
    priceCents: 100,
    oldPriceCents: 200,
  };
  it('shows the product, separate price and old price, and the discount', () => {
    const html = renderToStaticMarkup(
      createElement(SessionAdCard, {
        item,
        config: SETTING_DEFAULTS['client.session_ad'],
        currency: 'EUR',
        language: 'sq',
      }),
    );
    expect(html).toContain('Long product name');
    expect(html).toContain('session-promo__old');
    expect(html).toContain('session-promo__price');
    expect(html).toContain('−50%');
  });
  it('honours crop, shape and visibility switches', () => {
    const config = {
      ...SETTING_DEFAULTS['client.session_ad'],
      imageFit: 'cover' as const,
      imageShape: 'square' as const,
      showName: false,
      showOldPrice: false,
      showDiscount: false,
    };
    const html = renderToStaticMarkup(
      createElement(SessionAdCard, { item, config, currency: 'EUR', language: 'en' }),
    );
    expect(html).toContain('session-promo--square');
    expect(html).toContain('--session-image-fit:cover');
    expect(html).not.toContain('Long product name');
    expect(html).not.toContain('session-promo__old');
    expect(html).not.toContain('−50%');
  });
  it('shows only real discounts and allows percentage to be hidden independently of prices', () => {
    const config = {
      ...SETTING_DEFAULTS['client.session_ad'],
      imageFit: 'contain' as const,
      imageShape: 'square' as const,
      showDiscount: false,
      showOldPrice: true,
    };
    const render = (product: typeof item, settings = config) =>
      renderToStaticMarkup(
        createElement(SessionAdCard, {
          item: product,
          config: settings,
          currency: 'EUR',
          language: 'en',
        }),
      );
    const html = render(item);
    expect(html).toContain('session-promo--square');
    expect(html).toContain('--session-image-fit:contain');
    expect(html).toContain('session-promo__old');
    expect(html).toContain('session-promo__price');
    expect(html).not.toContain('session-promo__discount');
    expect(
      render({ ...item, oldPriceCents: 100 }, { ...config, showDiscount: true }),
    ).not.toContain('session-promo__discount');
    expect(render(item, { ...config, showDiscount: true })).toContain('−50%');
  });
});
