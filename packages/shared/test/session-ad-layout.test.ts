import { describe, expect, it } from 'vitest';
import { SETTING_DEFAULTS } from '../src/settings.js';
import { sessionAdDimensions } from '../src/session-ad-layout.js';

describe('session ad layout', () => {
  it('leaves separate space for the image, two name lines and prices', () => {
    const config = {
      ...SETTING_DEFAULTS['client.session_ad'],
      width: 300,
      imageHeight: 200,
      nameSize: 20,
      priceSize: 30,
    };
    expect(sessionAdDimensions(config)).toEqual({ width: 300, height: 360 });
    expect(sessionAdDimensions({ ...config, showName: false, showPrice: false }).height).toBe(226);
  });
  it('bounds window size even when a client receives unexpected values', () => {
    const config = {
      ...SETTING_DEFAULTS['client.session_ad'],
      width: 999,
      imageHeight: 999,
      nameSize: -10,
      priceSize: 999,
    };
    expect(sessionAdDimensions(config)).toEqual({ width: 480, height: 463 });
  });
});
