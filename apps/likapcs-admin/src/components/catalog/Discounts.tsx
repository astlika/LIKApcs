import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdSummary, ProductSummary } from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useToast } from '../../state/toast';
import { Alert, Button, Card, Dialog, Field, Input, Switch } from '../ui/primitives';

type Discount = {
  id: string;
  productId: string;
  productName: string;
  priceCents: number;
  regularPriceCents: number;
  startsAt: string;
  endsAt: string | null;
  allowOnCredit: boolean;
  hideAdAfter: boolean;
  state: 'active' | 'planned' | 'ended' | 'stopped';
};

const words = {
  sq: {
    allowCredit: 'Lejo këtë zbritje edhe me borxh',
    creditHint:
      'Nëse një pjesë paguhet me borxh, produktet me këtë opsion të fikur llogariten me çmimin normal.',
    title: 'Zbritjet e produkteve',
    hint: 'Çmimi zbatohet në katalog, arkë, porosi dhe reklama.',
    empty: 'Nuk ka zbritje.',
    new: 'Vendos në zbritje',
    price: 'Çmimi me zbritje',
    percent: 'Zbritja %',
    start: 'Fillimi',
    now: 'Fillo tani',
    end: 'Mbarimi',
    save: 'Ruaj',
    cancel: 'Anulo',
    stop: 'Ndalo',
    edit: 'Ndrysho / zgjat',
    active: 'Aktive',
    planned: 'Planifikuar',
    ended: 'Përfunduar',
    stopped: 'Ndaluar',
    saving: 'Kursimi',
    cost: 'Kujdes: çmimi është nën koston e produktit.',
    invalid: 'Vendos çmim të vlefshëm dhe një datë mbarimi pas fillimit.',
    error: 'Nuk u ruajt zbritja.',
    confirm: 'A dëshiron ta ndalosh këtë zbritje?',
    regular: 'Çmimi normal',
    hideAd: 'Fshihe reklamën kur të përfundojë zbritja',
    manual: 'Pa datë mbarimi — derisa ta heq unë',
    endOptional: 'Mbarimi (opsional)',
    remove: 'Hiq zbritjen',
    removeLegacy: 'Hiq zbritjen e vjetër të reklamës',
    removed: 'Zbritja u hoq.',
    legacy: 'Zbritje e vendosur te reklama',
  },
  en: {
    allowCredit: 'Allow this discount when buying on credit',
    creditHint: 'If any part is paid later, products with this option off use their regular price.',
    title: 'Product discounts',
    hint: 'The price applies to catalogue, POS, orders and advertisements.',
    empty: 'No discounts.',
    new: 'Schedule discount',
    price: 'Discount price',
    percent: 'Discount %',
    start: 'Start',
    now: 'Start now',
    end: 'End',
    save: 'Save',
    cancel: 'Cancel',
    stop: 'Stop',
    edit: 'Edit / extend',
    active: 'Active',
    planned: 'Planned',
    ended: 'Ended',
    stopped: 'Stopped',
    saving: 'Saving',
    cost: 'Warning: the price is below product cost.',
    invalid: 'Enter a valid price and an end after the start.',
    error: 'Could not save the discount.',
    confirm: 'Stop this discount?',
    regular: 'Regular price',
    hideAd: 'Hide the advertisement when the discount ends',
    manual: 'No end date — until I remove it',
    endOptional: 'End (optional)',
    remove: 'Remove discount',
    removeLegacy: 'Remove old advertisement discount',
    removed: 'Discount removed.',
    legacy: 'Discount set on the advertisement',
  },
};

export function DiscountsCard({ canManage }: { canManage: boolean }) {
  const { language } = useI18n();
  const w = words[language];
  const fmt = useFormat();
  const toast = useToast();
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<{ product: ProductSummary; discount: Discount } | null>(
    null,
  );
  const edit = useMutation({
    mutationFn: async (discount: Discount) => ({
      discount,
      product: await api<ProductSummary>(`/products/${discount.productId}`),
    }),
    onSuccess: setEditing,
    onError: (err) => toast.error(err instanceof ApiError ? err.message : w.error),
  });
  const discounts = useQuery({
    queryKey: ['discounts'],
    queryFn: () => api<{ items: Discount[] }>('/discounts'),
    refetchInterval: 30_000,
  });
  const stop = useMutation({
    mutationFn: (id: string) => api(`/discounts/${id}/stop`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['discounts'] });
      void qc.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : w.error),
  });
  return (
    <>
      <Card
        title={w.title}
        subtitle={w.hint}
        actions={
          <Button size="sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? '−' : '+'}
          </Button>
        }
      >
        {expanded && (
          <div className="stack">
            {discounts.isError && <Alert tone="danger">{w.error}</Alert>}
            {discounts.data?.items.length === 0 && <span className="faint">{w.empty}</span>}
            {discounts.data?.items.map((d) => (
              <div
                key={d.id}
                className="row"
                style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
              >
                <span>
                  <strong>{d.productName}</strong> · {fmt.money(d.regularPriceCents)} →{' '}
                  {fmt.money(d.priceCents)} · {w[d.state]}
                  <br />
                  <small>
                    {new Date(d.startsAt).toLocaleString(language)} –{' '}
                    {d.endsAt ? new Date(d.endsAt).toLocaleString(language) : w.manual}
                  </small>
                </span>
                {canManage && (d.state === 'active' || d.state === 'planned') && (
                  <div className="row" style={{ gap: 6 }}>
                    <Button size="sm" disabled={edit.isPending} onClick={() => edit.mutate(d)}>
                      {w.edit}
                    </Button>
                    <Button
                      size="sm"
                      disabled={stop.isPending}
                      onClick={() => {
                        if (window.confirm(w.confirm)) stop.mutate(d.id);
                      }}
                    >
                      {w.stop}
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
      {editing && (
        <DiscountDialog
          product={editing.product}
          discount={editing.discount}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

const localDate = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function DiscountDialog({
  product,
  discount,
  onClose,
}: {
  product: ProductSummary;
  discount?: Discount;
  onClose: () => void;
}) {
  const { language } = useI18n();
  const w = words[language];
  const fmt = useFormat();
  const qc = useQueryClient();
  const [price, setPrice] = useState(discount ? (discount.priceCents / 100).toFixed(2) : '');
  const [pct, setPct] = useState(
    discount && product.sellingPriceCents
      ? String(Math.round((1 - discount.priceCents / product.sellingPriceCents) * 10000) / 100)
      : '',
  );
  const [now, setNow] = useState(!discount);
  const [start, setStart] = useState(discount ? localDate(discount.startsAt) : '');
  const [end, setEnd] = useState(discount?.endsAt ? localDate(discount.endsAt) : '');
  const [error, setError] = useState<string | null>(null);
  const [hideAdAfter, setHideAdAfter] = useState(discount?.hideAdAfter ?? false);
  const [allowOnCredit, setAllowOnCredit] = useState(discount?.allowOnCredit ?? true);
  const regular = product.sellingPriceCents;
  const number = (value: string) => Number(value.replace(',', '.'));
  const cents = price.trim() ? Math.round(number(price) * 100) : NaN;
  const startMs = now ? Date.now() : Date.parse(start);
  const endMs = Date.parse(end);
  const valid =
    Number.isSafeInteger(cents) &&
    cents >= 0 &&
    cents < regular &&
    Number.isFinite(startMs) &&
    (!end || (Number.isFinite(endMs) && endMs > startMs && endMs > Date.now()));
  const save = useMutation({
    mutationFn: () =>
      api(discount ? `/discounts/${discount.id}` : '/discounts', {
        method: discount ? 'PATCH' : 'POST',
        body: {
          productId: product.id,
          hideAdAfter: Boolean(end) && hideAdAfter,
          allowOnCredit,
          priceCents: cents,
          startsAt: new Date(startMs).toISOString(),
          endsAt: end ? new Date(endMs).toISOString() : null,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['discounts'] });
      void qc.invalidateQueries({ queryKey: ['products'] });
      onClose();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : w.error),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${discount ? w.edit : w.new} · ${product.name}`}
      description={w.hint}
      footer={
        <>
          <Button onClick={onClose}>{w.cancel}</Button>
          <Button
            variant="primary"
            disabled={!valid}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            {w.save}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div>
          {w.regular}: <strong>{fmt.money(regular)}</strong>
        </div>
        <Field label={w.price}>
          {(id) => (
            <Input
              id={id}
              inputMode="decimal"
              value={price}
              onChange={(e) => {
                const value = e.target.value;
                setPrice(value);
                const n = number(value);
                setPct(
                  value.trim() && Number.isFinite(n) && regular
                    ? String(Math.round((1 - (n * 100) / regular) * 10000) / 100)
                    : '',
                );
              }}
            />
          )}
        </Field>
        <Field label={w.percent}>
          {(id) => (
            <Input
              id={id}
              inputMode="decimal"
              value={pct}
              onChange={(e) => {
                const value = e.target.value;
                setPct(value);
                const n = number(value);
                setPrice(
                  value.trim() && Number.isFinite(n) && n >= 0 && n <= 100
                    ? (Math.round(regular * (1 - n / 100)) / 100).toFixed(2)
                    : '',
                );
              }}
            />
          )}
        </Field>
        <label>
          <input type="checkbox" checked={now} onChange={(e) => setNow(e.target.checked)} /> {w.now}
        </label>
        {!now && (
          <Field label={w.start}>
            {(id) => (
              <Input
                id={id}
                type="datetime-local"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            )}
          </Field>
        )}
        <Switch
          checked={allowOnCredit}
          onChange={setAllowOnCredit}
          label={w.allowCredit}
          disabled
        />
        <p className="faint">
          {language === 'sq'
            ? 'Ky opsion është në zhvillim dhe nuk është ende i disponueshëm.'
            : 'This option is under development and is not yet available.'}
        </p>
        <p className="faint">{w.creditHint}</p>
        <Field label={w.endOptional}>
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          )}
        </Field>
        {!end && <p className="faint">{w.manual}</p>}
        {end && (
          <label>
            <input
              type="checkbox"
              checked={hideAdAfter}
              onChange={(e) => setHideAdAfter(e.target.checked)}
            />{' '}
            {w.hideAd}
          </label>
        )}
        {Number.isFinite(cents) && cents >= 0 && cents < regular && (
          <p>
            {w.saving}: <strong>{fmt.money(regular - cents)}</strong>
          </p>
        )}
        {Number.isFinite(cents) &&
          cents < (product.averageCostCents || product.purchaseCostCents) && (
            <Alert tone="warning">{w.cost}</Alert>
          )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Dialog>
  );
}

/** Product-row control: create, modify or remove a specific current or planned price. */
export function ProductDiscountManager({
  product,
  onClose,
}: {
  product: ProductSummary;
  onClose: () => void;
}) {
  const { language } = useI18n();
  const w = words[language];
  const fmt = useFormat();
  const toast = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Discount | 'new' | null>(null);
  const discounts = useQuery({
    queryKey: ['discounts', product.id],
    queryFn: () => api<{ items: Discount[] }>('/discounts', { query: { productId: product.id } }),
  });
  const ads = useQuery({ queryKey: ['ads'], queryFn: () => api<{ items: AdSummary[] }>('/ads') });
  const legacy = ads.data?.items.find(
    (ad) => ad.productId === product.id && ad.promoPriceCents !== null,
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['discounts'] });
    void qc.invalidateQueries({ queryKey: ['products'] });
    void qc.invalidateQueries({ queryKey: ['ads'] });
  };
  const remove = useMutation({
    mutationFn: (target: { id: string; legacy: boolean }) =>
      target.legacy
        ? api(`/ads/${target.id}`, { method: 'PATCH', body: { promoPriceCents: null } })
        : api(`/discounts/${target.id}/stop`, { method: 'POST' }),
    onSuccess: () => {
      refresh();
      toast.success(w.removed);
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : w.error),
  });
  const rows =
    discounts.data?.items.filter((item) => item.state === 'active' || item.state === 'planned') ??
    [];
  return (
    <>
      <Dialog
        open
        onClose={onClose}
        title={`${w.title} · ${product.name}`}
        description={w.hint}
        footer={<Button onClick={onClose}>{w.cancel}</Button>}
      >
        <div className="stack">
          <p>
            {w.regular}: <strong>{fmt.money(product.sellingPriceCents)}</strong>
          </p>
          {(discounts.isLoading || ads.isLoading) && <span>...</span>}
          {(discounts.isError || ads.isError) && <Alert tone="danger">{w.error}</Alert>}
          {legacy && (
            <div className="stack">
              <span>
                {w.legacy}: <strong>{fmt.money(legacy.promoPriceCents!)}</strong>
              </span>
              <Button
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(w.confirm)) remove.mutate({ id: legacy.id, legacy: true });
                }}
              >
                {w.removeLegacy}
              </Button>
            </div>
          )}
          {rows.map((d) => (
            <div key={d.id} className="stack" style={{ gap: 6 }}>
              <span>
                <strong>{fmt.money(d.priceCents)}</strong> · {w[d.state]} ·{' '}
                {new Date(d.startsAt).toLocaleString(language)} –{' '}
                {d.endsAt ? new Date(d.endsAt).toLocaleString(language) : w.manual}
              </span>
              <div className="row" style={{ gap: 6 }}>
                <Button size="sm" onClick={() => setDraft(d)}>
                  {w.edit}
                </Button>
                <Button
                  size="sm"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(w.confirm)) remove.mutate({ id: d.id, legacy: false });
                  }}
                >
                  {w.remove}
                </Button>
              </div>
            </div>
          ))}
          {!legacy && rows.length === 0 && !discounts.isLoading && !ads.isLoading && (
            <span className="faint">{w.empty}</span>
          )}
          <Button
            variant="primary"
            disabled={
              Boolean(legacy) ||
              discounts.isLoading ||
              ads.isLoading ||
              discounts.isError ||
              ads.isError
            }
            onClick={() => setDraft('new')}
          >
            {w.new}
          </Button>
        </div>
      </Dialog>
      {draft && (
        <DiscountDialog
          product={product}
          discount={draft === 'new' ? undefined : draft}
          onClose={() => {
            setDraft(null);
            refresh();
          }}
        />
      )}
    </>
  );
}
