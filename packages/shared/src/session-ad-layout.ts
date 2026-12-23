import type { ClientDisplayConfig } from './protocol.js';

type Config = NonNullable<ClientDisplayConfig['sessionAd']>;
const clamp = (value: number | undefined, fallback: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : fallback;

/** Logical-pixel footprint of the click-through window; mirrored by the native window sizing. */
export function sessionAdDimensions(config: Config): { width: number; height: number } {
  const legacy = config.size === 'small' ? 140 : config.size === 'large' ? 270 : 200;
  const width = clamp(config.width, legacy, 140, 480);
  const image = clamp(config.imageHeight, 115, 50, 320);
  const name = clamp(config.nameSize, 14, 10, 26);
  const price = clamp(config.priceSize, 22, 12, 36);
  const old = clamp(config.oldPriceSize, 14, 10, 26);
  const discount = clamp(config.discountSize, 14, 10, 26);
  return {
    width,
    height: Math.ceil(
      26 +
        image +
        (config.showName ? name * 2.4 + 5 : 0) +
        (config.showPrice ? (price + old + discount) * 1.2 + 11 : 0),
    ),
  };
}
