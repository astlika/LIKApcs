import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { sessionAdDimensions, type ProductSummary, type SettingsMap } from '@likapcs/shared';
import { SessionAdCard } from '../../../../likapcs-client/src/components/SessionAdCard';
import { api, fileUrl } from '../../lib/api';
import { useI18n } from '../../i18n';
import { Field, Input, Select, Switch } from '../ui/primitives';
import './session-ad-designer.css';

type Config = SettingsMap['client.session_ad'];
const labels = {
  sq: {
    design: 'Dizajno reklamën',
    imageSection: 'Fotoja',
    layoutSection: 'Madhësia dhe pozita',
    nameSection: 'Emri',
    priceSection: 'Çmimet',
    discountSection: 'Përqindja e zbritjes',
    squareContain: 'Përshtat foton e plotë në katror',
    squareContainHint:
      'Vendos formën katrore dhe shfaq të gjithë foton pa prerje. Mund t’i ndryshosh veçmas më poshtë.',
    discountHint: 'Shfaqet vetëm kur çmimi është aktiv dhe produkti ka zbritje.',
    preview: 'Parapamje gjatë seancës',
    sample: 'Shembull produkti',
    product: 'Produkt për parapamje',
    search: 'Kërko produktin për parapamje',
    width: 'Gjerësia e reklamës (px)',
    imageHeight: 'Madhësia e fotos (px)',
    imageWidth: 'Gjerësia e fotos (%)',
    shape: 'Forma e fotos',
    rectangle: 'Drejtkëndësh',
    square: 'Katror',
    fit: 'Përshtatja e fotos',
    contain: 'Shfaq të plotë',
    cover: 'Mbush hapësirën dhe prit',
    nameSize: 'Madhësia e emrit (px)',
    priceSize: 'Madhësia e çmimit të ri (px)',
    oldPriceSize: 'Madhësia e çmimit të vjetër (px)',
    discountSize: 'Madhësia e zbritjes (px)',
    align: 'Rreshtimi',
    left: 'Majtas',
    center: 'Në mes',
    right: 'Djathtas',
    position: 'Pozita në ekran',
    'top-left': 'Lart majtas',
    'top-center': 'Lart në mes',
    'top-right': 'Lart djathtas',
    'center-left': 'Në mes majtas',
    'center-right': 'Në mes djathtas',
    'bottom-left': 'Poshtë majtas',
    'bottom-center': 'Poshtë në mes',
    'bottom-right': 'Poshtë djathtas',
    old: 'Shfaq çmimin e vjetër',
    discount: 'Shfaq përqindjen e zbritjes',
    textColor: 'Ngjyra e emrit',
    priceColor: 'Ngjyra e çmimit',
    discountColor: 'Ngjyra e zbritjes',
    note: 'Pamja përdor produktin e zgjedhur. Ndryshimet ruhen me butonin Ruaj.',
  },
  en: {
    design: 'Design the advertisement',
    imageSection: 'Image',
    layoutSection: 'Size and position',
    nameSection: 'Name',
    priceSection: 'Prices',
    discountSection: 'Discount percentage',
    squareContain: 'Fit the complete image in a square',
    squareContainHint:
      'Sets a square shape and shows the entire image without cropping. You can change either option below.',
    discountHint: 'Shown only when price is enabled and the product has a discount.',
    preview: 'Session preview',
    sample: 'Sample product',
    product: 'Product for preview',
    search: 'Search products for preview',
    width: 'Advertisement width (px)',
    imageHeight: 'Image size (px)',
    imageWidth: 'Image width (%)',
    shape: 'Image shape',
    rectangle: 'Rectangle',
    square: 'Square',
    fit: 'Image fit',
    contain: 'Show complete image',
    cover: 'Fill and crop',
    nameSize: 'Name size (px)',
    priceSize: 'New price size (px)',
    oldPriceSize: 'Old price size (px)',
    discountSize: 'Discount size (px)',
    align: 'Alignment',
    left: 'Left',
    center: 'Center',
    right: 'Right',
    position: 'Screen position',
    'top-left': 'Top left',
    'top-center': 'Top center',
    'top-right': 'Top right',
    'center-left': 'Center left',
    'center-right': 'Center right',
    'bottom-left': 'Bottom left',
    'bottom-center': 'Bottom center',
    'bottom-right': 'Bottom right',
    old: 'Show old price',
    discount: 'Show discount percentage',
    textColor: 'Name color',
    priceColor: 'Price color',
    discountColor: 'Discount color',
    note: 'Preview uses the selected product. Use Save to apply your changes.',
  },
} as const;
const placeholder =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160"><rect width="240" height="160" rx="12" fill="#2f455c"/><circle cx="120" cy="68" r="35" fill="#83b7d6"/><path d="M20 148 90 82l38 34 30-25 62 57z" fill="#c8e0ec"/></svg>',
  );

export function SessionAdDesigner({
  value,
  onChange,
  disabled,
  currency,
}: {
  value: Config;
  onChange: (next: Config) => void;
  disabled: boolean;
  currency: string;
}) {
  const { language } = useI18n();
  const l = labels[language];
  const [id, setId] = useState('');
  const [search, setSearch] = useState('');
  const products = useQuery({
    queryKey: ['products', 'session-ad-preview', search],
    queryFn: () =>
      api<{ items: ProductSummary[] }>('/products', {
        query: { pageSize: 100, active: 'active', q: search || undefined },
      }),
  });
  const items = (products.data?.items ?? []).filter((p) => p.imageUrl);
  const selected = items.find((p) => p.id === id);
  const regular = selected?.sellingPriceCents ?? 250;
  const promo = selected?.promoPriceCents ?? (selected ? null : 175);
  const item = {
    name: selected?.name ?? l.sample,
    imageUrl: selected?.imageUrl ? fileUrl(selected.imageUrl) : placeholder,
    priceCents: promo ?? regular,
    oldPriceCents: promo !== null && promo < regular ? regular : null,
  };
  const set = <K extends keyof Config>(key: K, next: Config[K]) =>
    onChange({ ...value, [key]: next });
  const numberField = (
    key:
      | 'width'
      | 'imageHeight'
      | 'imageWidth'
      | 'nameSize'
      | 'priceSize'
      | 'oldPriceSize'
      | 'discountSize',
    min: number,
    max: number,
    label: string,
  ) => (
    <Field label={`${label}: ${value[key]}`}>
      {(id) => (
        <Input
          id={id}
          type="range"
          min={min}
          max={max}
          value={value[key]}
          disabled={disabled}
          onChange={(event) => set(key, Number(event.target.value))}
        />
      )}
    </Field>
  );
  const colorField = (key: 'textColor' | 'priceColor' | 'discountColor') => (
    <Field key={key} label={l[key]}>
      {(id) => (
        <Input
          id={id}
          type="color"
          value={value[key]}
          disabled={disabled}
          onChange={(e) => set(key, e.target.value)}
        />
      )}
    </Field>
  );
  const positions = [
    'top-left',
    'top-center',
    'top-right',
    'center-left',
    'center-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
  ] as const;
  const dimensions = sessionAdDimensions(value);
  return (
    <div className="stack">
      <h4>{l.design}</h4>
      <details className="session-ad-options">
        <summary>{l.imageSection}</summary>
        <div className="stack session-ad-options__body">
          <button
            type="button"
            className="btn btn--sm"
            disabled={disabled}
            onClick={() => onChange({ ...value, imageShape: 'square', imageFit: 'contain' })}
          >
            {l.squareContain}
          </button>
          <p className="faint">{l.squareContainHint}</p>
          <div className="form-grid">
            {numberField('imageHeight', 50, 320, l.imageHeight)}
            {numberField('imageWidth', 40, 100, l.imageWidth)}
            <Field label={l.shape}>
              {(id) => (
                <Select
                  id={id}
                  value={value.imageShape}
                  disabled={disabled}
                  onChange={(e) => set('imageShape', e.target.value as Config['imageShape'])}
                >
                  <option value="rectangle">{l.rectangle}</option>
                  <option value="square">{l.square}</option>
                </Select>
              )}
            </Field>
            <Field label={l.fit}>
              {(id) => (
                <Select
                  id={id}
                  value={value.imageFit}
                  disabled={disabled}
                  onChange={(e) => set('imageFit', e.target.value as Config['imageFit'])}
                >
                  <option value="contain">{l.contain}</option>
                  <option value="cover">{l.cover}</option>
                </Select>
              )}
            </Field>
          </div>
        </div>
      </details>
      <details className="session-ad-options">
        <summary>{l.layoutSection}</summary>
        <div className="form-grid session-ad-options__body">
          {numberField('width', 140, 480, l.width)}
          <Field label={l.position}>
            {(id) => (
              <Select
                id={id}
                value={value.position}
                disabled={disabled}
                onChange={(e) => set('position', e.target.value as Config['position'])}
              >
                {positions.map((p) => (
                  <option key={p} value={p}>
                    {l[p]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={l.align}>
            {(id) => (
              <Select
                id={id}
                value={value.alignment}
                disabled={disabled}
                onChange={(e) => set('alignment', e.target.value as Config['alignment'])}
              >
                {(['left', 'center', 'right'] as const).map((p) => (
                  <option key={p} value={p}>
                    {l[p]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </details>
      <details className="session-ad-options">
        <summary>{l.nameSection}</summary>
        <div className="form-grid session-ad-options__body">
          {numberField('nameSize', 10, 26, l.nameSize)}
          {colorField('textColor')}
        </div>
      </details>
      <details className="session-ad-options">
        <summary>{l.priceSection}</summary>
        <div className="stack session-ad-options__body">
          <Switch
            checked={value.showOldPrice}
            label={l.old}
            disabled={disabled}
            onChange={(v) => set('showOldPrice', v)}
          />
          <div className="form-grid">
            {numberField('priceSize', 12, 36, l.priceSize)}
            {numberField('oldPriceSize', 10, 26, l.oldPriceSize)}
            {colorField('priceColor')}
          </div>
        </div>
      </details>
      <details className="session-ad-options">
        <summary>{l.discountSection}</summary>
        <div className="stack session-ad-options__body">
          <Switch
            checked={value.showDiscount}
            label={l.discount}
            disabled={disabled}
            onChange={(v) => set('showDiscount', v)}
          />
          <p className="faint">{l.discountHint}</p>
          <div className="form-grid">
            {numberField('discountSize', 10, 26, l.discountSize)}
            {colorField('discountColor')}
          </div>
        </div>
      </details>
      <Field label={l.search}>
        {(fieldId) => (
          <Input id={fieldId} value={search} onChange={(e) => setSearch(e.target.value)} />
        )}
      </Field>
      <Field label={l.product}>
        {(fieldId) => (
          <Select id={fieldId} value={id} onChange={(e) => setId(e.target.value)}>
            <option value="">{l.sample}</option>
            {items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <strong>{l.preview}</strong>
      <p className="faint">{l.note}</p>
      <div
        style={{
          background: 'linear-gradient(130deg, #153850, #17212c)',
          padding: 16,
          overflow: 'auto',
          borderRadius: 10,
        }}
      >
        <div
          style={{
            width: dimensions.width,
            height: dimensions.height,
            maxWidth: '100%',
            margin: 'auto',
          }}
        >
          <SessionAdCard item={item} config={value} currency={currency} language={language} />
        </div>
      </div>
    </div>
  );
}
