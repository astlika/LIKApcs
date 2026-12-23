import { changeSessionCart, type SessionCart } from './session-cart';
/**
 * 0.27.1: the desk adds products to a PC's bill. Unbilled session (running, or ended but not yet
 * collected): the products go onto its bill and are paid with the time. Billed session (prepaid, or
 * already collected): the products are paid now, here, as a sale.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShoppingBag } from 'lucide-react';
import {
  parseMoneyInput,
  type ProductSummary,
  type SettingsMap,
  type StationOrder,
} from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useToast } from '../../state/toast';
import { Alert, Button, Dialog, Field, Input } from '../ui/primitives';

type Method = 'cash' | 'card' | 'bank_transfer' | 'other';
const METHODS: Method[] = ['cash', 'card', 'bank_transfer', 'other'];

const priceOf = (p: ProductSummary) => p.promoPriceCents ?? p.sellingPriceCents;
const inStock = (p: ProductSummary) => !p.trackStock || p.allowNegativeStock || p.stockMilli > 0;

export function AddToSessionDialog({
  sessionId,
  billed,
  onClose,
  onDone,
}: {
  sessionId: string;
  /** Prepaid or already collected: the products are paid now. */
  billed: boolean;
  onClose: () => void;
  onDone: (order: StationOrder) => void;
}) {
  const { t, language } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<SessionCart>({});
  const [method, setMethod] = useState<Method>('cash');
  const [amount, setAmount] = useState('');

  const products = useQuery({
    queryKey: ['products', 'session-add', search],
    queryFn: () =>
      api<{ items: ProductSummary[]; total: number }>('/products', {
        // `standard`: internet access is sold at the till only (its code is handed over on payment).
        query: { q: search || undefined, pageSize: 200, kind: 'standard' },
      }),
    staleTime: 15_000,
  });

  // Keep selected products independently of search results: changing search must never silently
  // remove items from the order or understate the total.
  const quickSettings = useQuery({
    queryKey: ['settings', 'public'],
    queryFn: () => api<Partial<SettingsMap>>('/settings/public', { auth: false }),
    staleTime: 30_000,
  });
  const quickIds = quickSettings.data?.['pos.quick_products'] ?? [];
  const quick = useQueries({
    queries: quickIds.map((id) => ({
      queryKey: ['products', 'quick', id],
      queryFn: () => api<ProductSummary>(`/products/${id}`),
      staleTime: 10_000,
    })),
  });

  const lines = useMemo(
    () =>
      Object.values(cart).map(({ product, quantity }) => ({
        product,
        quantity,
        total: priceOf(product) * quantity,
      })),
    [cart],
  );
  const total = lines.reduce((acc, l) => acc + l.total, 0);
  const amountCents = amount.trim() ? parseMoneyInput(amount) : null;
  const paidNow = billed ? (amountCents ?? total) : 0;
  const valid = lines.length > 0 && (!billed || paidNow >= total);

  const changeQty = (product: ProductSummary, delta: number) =>
    setCart((current) => changeSessionCart(current, product, delta));

  const save = useMutation({
    mutationFn: () =>
      api<StationOrder>(`/sessions/${sessionId}/orders`, {
        method: 'POST',
        body: {
          items: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity })),
          ...(billed ? { payments: [{ method, amountCents: paidNow }] } : {}),
        },
      }),
    onSuccess: (order) => {
      toast.success(t('addItems.added'));
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['sales'] });
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      void queryClient.invalidateQueries({ queryKey: ['cash'] });
      onDone(order);
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={t('addItems.title')}
      footer={
        <>
          <Button onClick={onClose} disabled={save.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={!valid || save.isPending}
            onClick={() => save.mutate()}
            data-testid="add-items-confirm"
          >
            <ShoppingBag size={14} /> {t('addItems.confirm')}
            {lines.length > 0 ? ` · ${fmt.money(total)}` : ''}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          {billed ? t('addItems.hintBilled') : t('addItems.hintOnBill')}
        </p>
        {quick.some((q) => q.data?.isActive) && (
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {quick.map((q) =>
              q.data?.isActive ? (
                <Button
                  key={q.data.id}
                  size="sm"
                  disabled={
                    !inStock(q.data) || (cart[q.data.id]?.quantity ?? 0) >= 20 || save.isPending
                  }
                  onClick={() => changeQty(q.data!, 1)}
                >
                  {q.data.name} · {fmt.money(priceOf(q.data))} +
                </Button>
              ) : null,
            )}
          </div>
        )}
        <Field label={t('addItems.search')}>
          {(id) => (
            <Input
              id={id}
              value={search}
              autoFocus
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                const matches = products.data?.items ?? [];
                const product = matches[0];
                if (
                  !search.trim() ||
                  products.isFetching ||
                  matches.length !== 1 ||
                  !product?.isActive ||
                  !inStock(product) ||
                  (cart[product.id]?.quantity ?? 0) >= 20 ||
                  save.isPending
                )
                  return;
                changeQty(product, 1);
              }}
              data-testid="add-items-search"
            />
          )}
        </Field>
        <small className="faint">
          {language === 'sq'
            ? 'Enter shton produktin kur kërkimi gjen vetëm një rezultat.'
            : 'Enter adds the product when exactly one result matches.'}
        </small>
        <div style={{ maxHeight: 280, overflowY: 'auto' }} data-testid="add-items-list">
          {products.data?.items.length === 0 && <p className="muted">{t('addItems.empty')}</p>}
          {(products.data?.items ?? []).map((p) => {
            const qty = cart[p.id]?.quantity ?? 0;
            const available = inStock(p);
            return (
              <div
                key={p.id}
                className="row row--between"
                style={{ padding: '6px 0', borderBottom: '1px solid var(--border, #eee)' }}
              >
                <div>
                  <strong>{p.name}</strong>{' '}
                  <span className="faint num">{fmt.money(priceOf(p))}</span>
                  {!available && <span className="faint"> · {t('addItems.outOfStock')}</span>}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <Button size="sm" disabled={qty === 0} onClick={() => changeQty(p, -1)}>
                    −
                  </Button>
                  <span className="num" style={{ minWidth: 24, textAlign: 'center' }}>
                    {qty}
                  </span>
                  <Button
                    size="sm"
                    disabled={!available || qty >= 20}
                    onClick={() => changeQty(p, 1)}
                  >
                    +
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        {lines.length > 0 && (
          <div aria-live="polite" className="stack">
            <strong>{language === 'sq' ? 'Të zgjedhura' : 'Selected'}</strong>
            {lines.map((line) => (
              <div className="row row--between" key={line.product.id}>
                <span>
                  {line.product.name} × {line.quantity} · {fmt.money(line.total)}
                </span>
                <Button
                  size="sm"
                  disabled={save.isPending}
                  onClick={() => changeQty(line.product, -1)}
                  aria-label={`${language === 'sq' ? 'Largo një' : 'Remove one'} ${line.product.name}`}
                >
                  −
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="row row--between">
          <span className="muted">{t('addItems.total')}</span>
          <strong className="num" data-testid="add-items-total">
            {fmt.money(total)}
          </strong>
        </div>
        {billed && (
          <>
            <Field label={t('addItems.payMethod')}>
              {(id) => (
                <select
                  id={id}
                  className="input"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as Method)}
                  style={{ maxWidth: 240 }}
                >
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {t(`adjustPrice.${m}`)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('addItems.amount')}>
              {(id) => (
                <Input
                  id={id}
                  inputMode="decimal"
                  value={amount}
                  placeholder={fmt.money(total)}
                  style={{ maxWidth: 200 }}
                  onChange={(e) => setAmount(e.target.value)}
                />
              )}
            </Field>
            {lines.length > 0 && paidNow < total && (
              <Alert tone="warning">{t('addItems.notEnough')}</Alert>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
