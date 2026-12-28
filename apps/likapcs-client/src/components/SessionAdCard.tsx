import type { CSSProperties } from 'react';
import { formatMoney, type ClientAdItem, type ClientDisplayConfig } from '@likapcs/shared';
import './session-ad-card.css';

type AdConfig = NonNullable<ClientDisplayConfig['sessionAd']>;
type Item = Pick<ClientAdItem, 'name' | 'imageUrl' | 'priceCents' | 'oldPriceCents'>;

/** The same card is used in the customer window and in the owner's live preview. */
export function SessionAdCard({
  item,
  config,
  currency,
  language,
}: {
  item: Item;
  config: AdConfig;
  currency: string;
  language: 'sq' | 'en';
}) {
  const price = item.priceCents;
  const old = item.oldPriceCents;
  const discounted = price !== null && old !== null && old > price;
  const percent = discounted && old > 0 ? Math.round((1 - price / old) * 100) : 0;
  const money = (n: number) => formatMoney(n, { currency, locale: language });
  const style = {
    '--session-image-width': `${config.imageWidth ?? 85}%`,
    '--session-image-height': `${config.imageHeight ?? 115}px`,
    '--session-image-fit': config.imageFit ?? 'contain',
    '--session-name-size': `${config.nameSize ?? 14}px`,
    '--session-price-size': `${config.priceSize ?? 22}px`,
    '--session-old-size': `${config.oldPriceSize ?? 14}px`,
    '--session-discount-size': `${config.discountSize ?? 14}px`,
    '--session-text-color': config.textColor ?? '#ffffff',
    '--session-price-color': config.priceColor ?? '#ffffff',
    '--session-discount-color': config.discountColor ?? '#ffdc55',
    '--session-align': config.alignment ?? 'center',
  } as CSSProperties;
  return (
    <div
      className={`session-promo session-promo--${config.background} session-promo--${config.imageShape ?? 'rectangle'}`}
      style={style}
    >
      {item.imageUrl && <img className="session-promo__image" src={item.imageUrl} alt="" />}
      {config.showName && (
        <strong className="session-promo__name" title={item.name}>
          {item.name}
        </strong>
      )}
      {config.showPrice && price !== null && (
        <div className="session-promo__prices">
          {discounted && (config.showOldPrice ?? true) && (
            <s className="session-promo__old">{money(old)}</s>
          )}
          <strong className="session-promo__price">{money(price)}</strong>
          {discounted && percent > 0 && (config.showDiscount ?? true) && (
            <b className="session-promo__discount">−{percent}%</b>
          )}
        </div>
      )}
    </div>
  );
}
