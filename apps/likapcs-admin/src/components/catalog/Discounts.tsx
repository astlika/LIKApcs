import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductSummary } from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useToast } from '../../state/toast';
import { Alert, Button, Card, Dialog, Field, Input } from '../ui/primitives';

type Discount = {
  id: string;
  productId: string;
  productName: string;
  priceCents: number;
  regularPriceCents: number;
  startsAt: string;
  endsAt: string;
  hideAdAfter: boolean;
  state: 'active' | 'planned' | 'ended' | 'stopped';
};

const words = {
  sq: {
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
  },
  en: {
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
                    {new Date(d.endsAt).toLocaleString(language)}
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
  const [end, setEnd] = useState(discount ? localDate(discount.endsAt) : '');
  const [error, setError] = useState<string | null>(null);
  const [hideAdAfter, setHideAdAfter] = useState(discount?.hideAdAfter ?? false);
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
    Number.isFinite(endMs) &&
    endMs > startMs &&
    endMs > Date.now();
  const save = useMutation({
    mutationFn: () =>
      api(discount ? `/discounts/${discount.id}` : '/discounts', {
        method: discount ? 'PATCH' : 'POST',
        body: {
          productId: product.id,
          hideAdAfter,
          priceCents: cents,
          startsAt: new Date(startMs).toISOString(),
          endsAt: new Date(endMs).toISOString(),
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
        <Field label={w.end}>
          {(id) => (
            <Input
              id={id}
              type="datetime-local"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          )}
        </Field>
        <label>
          <input
            type="checkbox"
            checked={hideAdAfter}
            onChange={(e) => setHideAdAfter(e.target.checked)}
          />{' '}
          {w.hideAd}
        </label>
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
