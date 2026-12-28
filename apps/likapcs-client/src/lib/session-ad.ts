import type { ClientAdItem } from '@likapcs/shared';

/** No custom slides, videos or already-expired offers: only a product with a usable image. */
export function selectSessionAd(
  items: readonly ClientAdItem[],
  now: number,
  tick: number,
  seconds: number,
): ClientAdItem | null {
  const usable = items.filter(
    (item) =>
      item.kind === 'product' &&
      item.imageUrl &&
      (!item.endsAt || (Number.isFinite(Date.parse(item.endsAt)) && Date.parse(item.endsAt) > now)),
  );
  if (!usable.length) return null;
  return usable[Math.floor(Math.max(0, tick) / Math.max(3, seconds)) % usable.length] ?? null;
}
