/**
 * Memberships (0.42.0) — the pieces every screen shows: the badge of a customer's level, what the
 * level gives, the customer's card with its barcode (print, save as a picture, a new number) and
 * the history of his memberships. And the one way a scanned card becomes a customer.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IdCard, ImageDown, Monitor, Percent, Printer, RefreshCw, Wifi } from 'lucide-react';
import {
  formatCardNumber,
  PERMISSIONS,
  memberCardDesignSchema,
  DEFAULT_PHYSICAL_CARD,
  type SettingsMap,
  isCustomerCardNumber,
  type CustomerMembership,
  type CustomerMembershipEntry,
  type CustomerSummary,
  type MembershipTypeSummary,
  type SessionMemberRate,
  type SessionQuoteResponse,
} from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { chooseSaveLocation } from '../../lib/backup-file';
import { useFormat } from '../../lib/format';
import {
  cardFileName,
  cardPng,
  cardPrintHtml,
  cardSvg,
  percentText,
  rememberScannedCustomer,
  type CardFace,
} from '../../lib/membership';
import { printHtmlDocument } from '../../lib/print';
import { useBarcodeScanner } from '../../lib/scanner';
import { useI18n } from '../../i18n';
import { useAppSettings } from '../../state/app-settings';
import { useToast } from '../../state/toast';
import { useAuth } from '../../state/auth';
import { CardDesigner } from './CardDesigner';
import { Badge, Button, ConfirmDialog, Loading } from '../ui/primitives';
import { toastApiError } from '../../lib/toast-error';

export const MEMBERSHIP_TYPES_KEY = ['membership-types'] as const;

/** The levels: all of them, or only the ones on sale (what the till offers). */
export function useMembershipTypes(only: 'all' | 'active' = 'all', enabled = true) {
  return useQuery({
    queryKey: [...MEMBERSHIP_TYPES_KEY, only],
    queryFn: async () =>
      (
        await api<{ items: MembershipTypeSummary[] }>('/membership-types', {
          query: only === 'active' ? { active: 'true' } : undefined,
        })
      ).items,
    enabled,
    staleTime: 30_000,
  });
}

type Holder = Pick<
  CustomerSummary,
  'member' | 'membership' | 'membershipExpired' | 'membershipUntil'
>;

/**
 * What a customer is: the level he holds today in the level's colour, a level that ran out, or
 * the old free-text label. Nothing when he has none of them.
 */
export function LevelBadge({ customer, until = false }: { customer: Holder; until?: boolean }) {
  const { t } = useI18n();
  const fmt = useFormat();
  if (customer.member) {
    return (
      <span
        className="level-badge"
        style={{ ['--level' as string]: customer.member.color }}
        data-testid="level-badge"
      >
        {customer.member.name}
        {until && customer.member.until && (
          <span className="level-badge__until">→ {fmt.date(customer.member.until)}</span>
        )}
      </span>
    );
  }
  if (customer.membershipExpired) {
    return (
      <span className="level-badge level-badge--expired" data-testid="level-badge-expired">
        {customer.membership} · {t('memberships.expired')}
        {until && customer.membershipUntil && (
          <span className="level-badge__until">{fmt.date(customer.membershipUntil)}</span>
        )}
      </span>
    );
  }
  if (customer.membership) return <Badge tone="info">{customer.membership}</Badge>;
  return null;
}

type Benefits = Pick<
  CustomerMembership | MembershipTypeSummary,
  'pcRateCentsPerHour' | 'productDiscountBp' | 'wifiProductId' | 'wifiProductName'
>;

/** What a level gives, as three short marks: the PC hour, the products, the internet. */
export function MemberBenefits({
  level,
  wifiUsed,
}: {
  level: Benefits;
  wifiUsed?: boolean | null;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const nothing =
    level.pcRateCentsPerHour === null && level.productDiscountBp === 0 && !level.wifiProductId;
  if (nothing) return <span className="faint">{t('memberships.benefit.none')}</span>;
  return (
    <span className="member-benefits" data-testid="member-benefits">
      {level.pcRateCentsPerHour !== null && (
        <span className="member-benefits__item">
          <Monitor size={12} aria-hidden />
          {t('memberships.benefit.pc', { price: fmt.money(level.pcRateCentsPerHour) })}
        </span>
      )}
      {level.productDiscountBp > 0 && (
        <span className="member-benefits__item">
          <Percent size={12} aria-hidden />
          {t('memberships.benefit.products', { pct: percentText(level.productDiscountBp) })}
        </span>
      )}
      {level.wifiProductId && (
        <span className="member-benefits__item" data-used={wifiUsed === true || undefined}>
          <Wifi size={12} aria-hidden />
          {wifiUsed === true ? t('memberships.benefit.wifiUsed') : t('memberships.benefit.wifi')}
        </span>
      )}
    </span>
  );
}

/** The face of a customer's card, as it is printed and saved. */
export function useCardFace(customer: CustomerSummary): CardFace {
  const shopName = useAppSettings()['business.name'];
  return useMemo(
    () => ({
      shopName: shopName || 'LIKApcs',
      customerName: customer.name,
      cardNumber: customer.cardNumber,
      level: customer.member ? { name: customer.member.name, color: customer.member.color } : null,
    }),
    [shopName, customer.name, customer.cardNumber, customer.member],
  );
}

/**
 * Saves a picture where the owner chooses ("save as"), or as a download where no such window
 * exists. The window is asked for first — it must open straight from the click — and the picture
 * is made only once a place is chosen.
 */
async function savePicture(
  name: string,
  make: () => Promise<Blob>,
): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const handle = await chooseSaveLocation(name);
  if (handle === 'cancelled') return 'cancelled';
  const blob = await make();
  if (handle) {
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return 'saved';
  }
  const a = document.createElement('a');
  const href = URL.createObjectURL(blob);
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return 'downloaded';
}

/**
 * The customer's card: the barcode a scanner reads at the till and at the PCs. Printed at the
 * size of a bank card, or saved as a picture the customer keeps on his phone.
 */
export function CustomerCardPanel({
  customer,
  canManage,
}: {
  customer: CustomerSummary;
  canManage: boolean;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const face = useCardFace(customer);
  const { can } = useAuth();
  const [designing, setDesigning] = useState(false);
  const settings = useQuery({
    queryKey: ['settings', 'public'],
    queryFn: () => api<Partial<SettingsMap>>('/settings/public', { auth: false }),
  });
  const levelDesign = useQuery({
    queryKey: ['card-design', customer.membershipTypeId],
    queryFn: () =>
      api<{ physical: unknown; phone: unknown }>(
        `/membership-types/${customer.membershipTypeId}/card-design`,
      ),
    enabled: !!customer.membershipTypeId,
  });
  const parsedDesign = memberCardDesignSchema.safeParse(
    levelDesign.data?.physical ?? settings.data?.['membership.card_physical_design'],
  );
  const design = parsedDesign.success ? parsedDesign.data : DEFAULT_PHYSICAL_CARD;
  const [renewing, setRenewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const src = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cardSvg(face, design))}`,
    [face, design],
  );
  const renew = useMutation({
    mutationFn: () => api<CustomerSummary>(`/customers/${customer.id}/card`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('memberships.card.renewed'));
      setRenewing(false);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (err) => toastApiError(toast, err, t),
  });
  const save = async () => {
    setSaving(true);
    try {
      const name = cardFileName(customer.name, customer.cardNumber);
      const how = await savePicture(name, () => cardPng(face, 3, design));
      if (how === 'saved') toast.success(t('memberships.card.saved'));
      else if (how === 'downloaded') toast.success(t('memberships.card.downloaded', { name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('common.errorGeneric'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="member-card-panel" data-testid="customer-card">
      <img className="member-card" src={src} alt={t('memberships.card.title')} />
      <div className="member-card-panel__side">
        {levelDesign.isError && <p role="alert">Dizajni i nivelit nuk u lexua; provo përsëri.</p>}
        <div>
          <div className="faint" style={{ fontSize: 12 }}>
            {t('memberships.card.number')}
          </div>
          <div className="mono member-card-panel__number" data-testid="customer-card-number">
            {formatCardNumber(customer.cardNumber)}
          </div>
        </div>
        <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>
          {t('memberships.card.hint')}
        </p>
        <div className="row row--wrap" style={{ gap: 8 }}>
          <Button
            disabled={!!customer.membershipTypeId && (levelDesign.isLoading || levelDesign.isError)}
            onClick={() => void printHtmlDocument(cardPrintHtml(face, design))}
            data-testid="customer-card-print"
          >
            <Printer size={14} /> {t('memberships.card.print')}
          </Button>
          <Button
            disabled={!!customer.membershipTypeId && (levelDesign.isLoading || levelDesign.isError)}
            onClick={() => void save()}
            loading={saving}
            data-testid="customer-card-save"
          >
            <ImageDown size={14} /> {t('memberships.card.save')}
          </Button>
          {can(PERMISSIONS.SETTINGS_MANAGE) && (
            <Button variant="ghost" onClick={() => setDesigning(true)}>
              Dizajno kartelat
            </Button>
          )}
          {canManage && (
            <Button
              variant="ghost"
              onClick={() => setRenewing(true)}
              data-testid="customer-card-renew"
            >
              <RefreshCw size={14} /> {t('memberships.card.renew')}
            </Button>
          )}
        </div>
      </div>
      <CardDesigner face={face} open={designing} onClose={() => setDesigning(false)} />
      <ConfirmDialog
        open={renewing}
        onClose={() => setRenewing(false)}
        onConfirm={() => renew.mutate()}
        title={t('memberships.card.renew')}
        body={t('memberships.card.renewConfirm', { name: customer.name })}
        confirmLabel={t('memberships.card.renew')}
        loading={renew.isPending}
      />
    </div>
  );
}

/** Every time the customer got a level: sold at the till or set by hand; newest first. */
export function MembershipHistory({ customerId }: { customerId: string }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const history = useQuery({
    queryKey: ['customers', 'memberships', customerId],
    queryFn: async () =>
      (await api<{ items: CustomerMembershipEntry[] }>(`/customers/${customerId}/memberships`))
        .items,
    staleTime: 10_000,
  });
  if (history.isLoading) return <Loading />;
  const items = history.data ?? [];
  if (items.length === 0) return <p className="muted">{t('memberships.history.empty')}</p>;
  return (
    <table className="table table--compact" data-testid="membership-history">
      <tbody>
        {items.map((h) => (
          <tr key={h.id} className={h.cancelledAt ? 'is-cancelled' : undefined}>
            <td>
              <strong>{h.typeName}</strong>
            </td>
            <td className="num muted">
              {fmt.date(h.startsOn)} → {h.endsOn ? fmt.date(h.endsOn) : t('memberships.noEnd')}
            </td>
            <td className="muted">
              {h.cancelledAt
                ? t('memberships.history.cancelled')
                : h.source === 'sale'
                  ? `${t('memberships.history.sold')}${h.receiptNo ? ` · ${h.receiptNo}` : ''}`
                  : `${t('memberships.history.manual')}${h.createdByName ? ` · ${h.createdByName}` : ''}`}
            </td>
            <td className="right num">{h.source === 'sale' ? fmt.money(h.priceCents) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * A scanned (or typed) code that has the shape of a customer card → the customer it belongs to.
 * `null`: nobody to pick, and a toast said why. With `quietUnknown` a card nobody holds answers
 * `'unknown'` without a toast — the till then asks whether the code is a product's.
 */
export function useCardLookup() {
  const { t } = useI18n();
  const toast = useToast();
  return useCallback(
    async (
      code: string,
      options: { quietUnknown?: boolean } = {},
    ): Promise<CustomerSummary | 'unknown' | null> => {
      try {
        const customer = await api<CustomerSummary>(`/customers/card/${encodeURIComponent(code)}`);
        if (customer.status !== 'active') {
          toast.error(
            t('memberships.scan.notActive', { name: customer.name }),
            t(`customers.status.${customer.status}`),
          );
          return null;
        }
        return customer;
      } catch (err) {
        const unknown = err instanceof ApiError && err.status === 404;
        if (unknown && options.quietUnknown) return 'unknown';
        toast.error(
          unknown
            ? t('memberships.scan.unknown', { code: formatCardNumber(code) })
            : err instanceof ApiError
              ? err.message
              : t('common.errorGeneric'),
        );
        return null;
      }
    },
    [t, toast],
  );
}

/** What a toast says about the customer a card found: who he is and what he holds. */
export function useCardGreeting() {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  return useCallback(
    (customer: CustomerSummary, extra?: string) => {
      const m = customer.member;
      const what = m
        ? [
            m.until
              ? t('memberships.scan.until', { name: m.name, date: fmt.date(m.until) })
              : t('memberships.scan.noEnd', { name: m.name }),
            m.pcRateCentsPerHour !== null
              ? t('memberships.benefit.pc', { price: fmt.money(m.pcRateCentsPerHour) })
              : null,
            m.productDiscountBp > 0
              ? t('memberships.benefit.products', { pct: percentText(m.productDiscountBp) })
              : null,
            m.wifiProductId
              ? m.wifiUsedToday
                ? t('memberships.benefit.wifiUsed')
                : t('memberships.benefit.wifi')
              : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : customer.membershipExpired
          ? t('memberships.scan.expired', {
              name: customer.membership ?? '',
              date: customer.membershipUntil ? fmt.date(customer.membershipUntil) : '',
            })
          : t('memberships.scan.noLevel');
      const detail = extra ? `${what} — ${extra}` : what;
      toast.toast(customer.membershipExpired ? 'warning' : 'success', customer.name, detail);
    },
    [fmt, t, toast],
  );
}

/**
 * While it is on the screen, a scanned customer card is handed to `onCustomer` and a toast says
 * who it is — whatever has the focus. For the windows of the PCs (start, add time, pay): there
 * is nothing else to scan there, so any other code is dropped. The till does not use it (its own
 * page-wide scanner tells cards from products).
 */
export function CardScan({
  onCustomer,
  enabled = true,
}: {
  onCustomer: (customer: CustomerSummary) => void;
  enabled?: boolean;
}) {
  const lookup = useCardLookup();
  const greet = useCardGreeting();
  const handler = useRef(onCustomer);
  handler.current = onCustomer;
  useBarcodeScanner({
    enabled,
    exclusive: true,
    onScan: (code) => {
      if (!isCustomerCardNumber(code)) return;
      void lookup(code).then((customer) => {
        if (!customer || customer === 'unknown') return;
        handler.current(customer);
        greet(customer);
      });
    },
  });
  return null;
}

/**
 * A page with nothing to put a customer on yet (the PCs): a scanned card says who it is, and the
 * window opened next — start a PC — begins with that customer. Quiet while a window with its own
 * `CardScan` is open.
 */
export function CardScanRemember() {
  const { t } = useI18n();
  const lookup = useCardLookup();
  const greet = useCardGreeting();
  useBarcodeScanner({
    onScan: (code) => {
      if (!isCustomerCardNumber(code)) return;
      void lookup(code).then((customer) => {
        if (!customer || customer === 'unknown') return;
        rememberScannedCustomer(customer);
        greet(customer, t('memberships.scan.remembered'));
      });
    },
  });
  return null;
}

/**
 * The member line of a quote. By the hour: his price for an hour. A package: only when it costs
 * him less than its own price (its minutes at his price are cheaper) — what he pays, and the
 * package's price struck through.
 */
export function QuoteMemberNote({ quote }: { quote: SessionQuoteResponse }) {
  const { t } = useI18n();
  const fmt = useFormat();
  if (!quote.member) return null;
  if (!quote.package) return <MemberPriceNote member={quote.member} />;
  const own = quote.package.priceCents;
  if (own === undefined || quote.priceCents >= own) return null;
  return (
    <div className="member-price" data-testid="member-price">
      <IdCard size={13} aria-hidden />
      <span>
        {t('memberships.pc.memberPackage', {
          name: quote.member.typeName,
          price: fmt.money(quote.priceCents),
        })}
      </span>
      <s className="faint num">{fmt.money(own)}</s>
    </div>
  );
}

/** "Member price · Standard: 0.70 €/h" beside a PC price that a membership lowered. */
export function MemberPriceNote({ member }: { member: SessionMemberRate | null | undefined }) {
  const { t } = useI18n();
  const fmt = useFormat();
  if (!member) return null;
  return (
    <div className="member-price" data-testid="member-price">
      <IdCard size={13} aria-hidden />
      <span>
        {t('memberships.pc.memberPrice', {
          name: member.typeName,
          price: fmt.money(member.rateCentsPerHour),
        })}
      </span>
      <s className="faint num">{fmt.money(member.normalRateCentsPerHour)}</s>
    </div>
  );
}
