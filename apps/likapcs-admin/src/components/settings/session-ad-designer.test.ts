import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SETTING_DEFAULTS } from '@likapcs/shared';
import { SessionAdDesigner } from './SessionAdDesigner';

vi.mock('../../i18n', () => ({ useI18n: () => ({ language: 'sq' }) }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { items: [] } }) }));

describe('session advertisement designer', () => {
  it('offers collapsed sections, optional discount and a square full-image preset with a live preview', () => {
    const html = renderToStaticMarkup(
      createElement(SessionAdDesigner, {
        value: SETTING_DEFAULTS['client.session_ad'],
        onChange: vi.fn(),
        disabled: false,
        currency: 'EUR',
      }),
    );
    expect(html.match(/<details class="session-ad-options"/g) ?? []).toHaveLength(5);
    expect(html).toContain('Përshtat foton e plotë në katror');
    expect(html).toContain('Shfaq përqindjen e zbritjes');
    expect(html).toContain('Madhësia e zbritjes');
    expect(html).toContain('Ngjyra e zbritjes');
    expect(html).toContain('session-promo');
  });
});
