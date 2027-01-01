/**
 * Membership levels (0.42.0): the window where the owner defines them (Standard, Premium, VIP —
 * any names), each with what it costs, how long one payment lasts and what it gives; and the
 * window of the till where a level is put in a sale.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { IdCard, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  MEMBERSHIP_DURATION_MAX,
  MEMBERSHIP_DURATION_UNITS,
  PERMISSIONS,
  parseMoneyInput,
  type CustomerSummary,
  type InternetAccessPackageSummary,
  type MembershipDurationUnit,
  type MembershipTypeSummary,
} from '@likapcs/shared';
import { api, ApiError, fieldError } from '../../lib/api';
import { useFormat } from '../../lib/format';
import { durationText, previewPeriod, shopToday } from '../../lib/membership';
import { useI18n, type TranslationKey } from '../../i18n';
import { useAppSettings } from '../../state/app-settings';
import { useAuth } from '../../state/auth';
import { useToast } from '../../state/toast';
import { CustomerPicker } from '../customers/CustomerPicker';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  Select,
  Switch,
} from '../ui/primitives';
import {
  LevelBadge,
  MemberBenefits,
  MEMBERSHIP_TYPES_KEY,
  useMembershipTypes,
} from './Memberships';
import { toastApiError } from '../../lib/toast-error';

const ERROR_KEYS: Record<string, TranslationKey> = {
  MEMBERSHIP_NEEDS_CUSTOMER: 'memberships.errors.needsCustomer',
  MEMBERSHIP_TYPE_INACTIVE: 'memberships.errors.inactive',
  MEMBERSHIP_NO_END: 'memberships.errors.noEnd',
  MEMBERSHIP_ONE_PER_SALE: 'memberships.errors.onePerSale',
  MEMBERSHIP_NOT_PARKABLE: 'memberships.errors.notParkable',
  MEMBERSHIP_NAME_TAKEN: 'memberships.errors.nameTaken',
  MEMBERSHIP_TYPE_IN_USE: 'memberships.errors.inUse',
  MEMBERSHIP_BY_HAND: 'memberships.errors.byHand',
  MEMBER_WIFI_NOT_MEMBER: 'memberships.errors.wifiNotMember',
  MEMBER_WIFI_OTHER_PRODUCT: 'memberships.errors.wifiOtherProduct',
  MEMBER_WIFI_USED: 'memberships.errors.wifiUsed',
  MEMBER_WIFI_ONE: 'memberships.errors.wifiOne',
  MEMBER_WIFI_NOT_INTERNET: 'memberships.errors.wifiNotInternet',
};

/** The words for a refusal that is about memberships; null when the error is about something else. */
export function membershipErrorText(
  err: unknown,
  t: (key: TranslationKey) => string,
): string | null {
  if (!(err instanceof ApiError)) return null;
  const code =
    typeof err.details === 'object' && err.details
      ? (err.details as { code?: unknown }).code
      : undefined;
  const key = typeof code === 'string' ? ERROR_KEYS[code] : undefined;
  return key ? t(key) : null;
}

// ─── The levels window ─────────────────────────────────────────────────────────

export function MembershipTypesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const types = useMembershipTypes('all');
  const [editing, setEditing] = useState<MembershipTypeSummary | 'new' | null>(null);
  const [deleting, setDeleting] = useState<MembershipTypeSummary | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: MEMBERSHIP_TYPES_KEY });
    // A renamed or changed level shows on every customer who holds it.
    void queryClient.invalidateQueries({ queryKey: ['customers'] });
  };
  const remove = useMutation({
    mutationFn: (type: MembershipTypeSummary) =>
      api<void>(`/membership-types/${type.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('memberships.types.deleted'));
      setDeleting(null);
      refresh();
    },
    onError: (err) => {
      setDeleting(null);
      toast.error(
        membershipErrorText(err, t) ??
          (err instanceof ApiError ? err.message : t('common.errorGeneric')),
      );
    },
  });
  const toggle = useMutation({
    mutationFn: (type: MembershipTypeSummary) =>
      api<MembershipTypeSummary>(`/membership-types/${type.id}`, {
        method: 'PATCH',
        body: { isActive: !type.isActive },
      }),
    onSuccess: refresh,
    onError: (err) => toastApiError(toast, err, t),
  });
  const items = types.data ?? [];
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('memberships.types.title')}
      description={t('memberships.types.subtitle')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button variant="primary" onClick={() => setEditing('new')} data-testid="level-new">
            <Plus size={14} /> {t('memberships.types.new')}
          </Button>
        </>
      }
    >
      {types.isLoading && <Loading />}
      {types.isSuccess && items.length === 0 && (
        <EmptyState
          icon={<IdCard size={22} />}
          title={t('memberships.types.empty')}
          hint={t('memberships.types.emptyHint')}
        />
      )}
      {items.length > 0 && (
        <div className="level-list" data-testid="level-list">
          {items.map((type) => (
            <div key={type.id} className="level-row" data-inactive={!type.isActive || undefined}>
              <span className="level-row__dot" style={{ background: type.color }} aria-hidden />
              <div className="level-row__main">
                <div className="level-row__name">
                  <strong>{type.name}</strong>
                  <span className="num">{fmt.money(type.priceCents)}</span>
                  <span className="faint">
                    / {durationText(type.durationCount, type.durationUnit, t)}
                  </span>
                </div>
                <MemberBenefits level={type} />
                <div className="faint" style={{ fontSize: 12 }}>
                  {t('memberships.types.members', { n: type.activeMembers })}
                </div>
              </div>
              <Switch
                checked={type.isActive}
                onChange={() => toggle.mutate(type)}
                label={t('memberships.types.onSale')}
                disabled={toggle.isPending}
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setEditing(type)}
                title={t('common.edit')}
                aria-label={t('common.edit')}
                data-testid="level-edit"
              >
                <Pencil size={14} />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDeleting(type)}
                title={t('common.delete')}
                aria-label={t('common.delete')}
              >
                <Trash2 size={14} />
              </Button>
            </div>
          ))}
        </div>
      )}
      {editing && (
        <LevelFormDialog
          type={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting)}
        title={t('memberships.types.delete')}
        body={t('memberships.types.deleteConfirm', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')}
        danger
        loading={remove.isPending}
      />
    </Dialog>
  );
}

const COLORS = ['#6366f1', '#0ea5e9', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#64748b'];

function LevelFormDialog({
  type,
  onClose,
  onSaved,
}: {
  type: MembershipTypeSummary | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const { can } = useAuth();
  const [form, setForm] = useState({
    name: type?.name ?? '',
    color: type?.color ?? COLORS[0]!,
    price: type ? (type.priceCents / 100).toFixed(2) : '',
    durationCount: String(type?.durationCount ?? 1),
    durationUnit: (type?.durationUnit ?? 'month') as MembershipDurationUnit,
    pcRate:
      type && type.pcRateCentsPerHour !== null ? (type.pcRateCentsPerHour / 100).toFixed(2) : '',
    discountPct: type && type.productDiscountBp > 0 ? String(type.productDiscountBp / 100) : '',
    wifiProductId: type?.wifiProductId ?? '',
    isActive: type?.isActive ?? true,
  });
  const packages = useQuery({
    queryKey: ['internet-access', 'packages'],
    queryFn: () => api<{ items: InternetAccessPackageSummary[] }>('/internet-access/packages'),
    enabled: can(PERMISSIONS.POS_SELL) && can(PERMISSIONS.PRODUCTS_VIEW),
    staleTime: 15_000,
  });
  const priceCents = form.price.trim() ? parseMoneyInput(form.price) : 0;
  const pcRateCents = form.pcRate.trim() ? parseMoneyInput(form.pcRate) : null;
  const pcRateOk = form.pcRate.trim() === '' || (pcRateCents !== null && pcRateCents >= 0);
  const count = Number.parseInt(form.durationCount, 10);
  const countOk =
    /^\d+$/.test(form.durationCount.trim()) &&
    count >= 1 &&
    count <= MEMBERSHIP_DURATION_MAX[form.durationUnit];
  const discountBp = form.discountPct.trim()
    ? Math.round(Number(form.discountPct.replace(',', '.')) * 100)
    : 0;
  const discountOk = Number.isFinite(discountBp) && discountBp >= 0 && discountBp <= 10_000;
  const valid =
    form.name.trim().length > 0 &&
    priceCents !== null &&
    priceCents >= 0 &&
    pcRateOk &&
    countOk &&
    discountOk;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name.trim(),
        color: form.color,
        priceCents: priceCents ?? 0,
        durationCount: count,
        durationUnit: form.durationUnit,
        pcRateCentsPerHour: pcRateCents,
        productDiscountBp: discountBp,
        wifiProductId: form.wifiProductId || null,
        isActive: form.isActive,
      };
      return type
        ? api<MembershipTypeSummary>(`/membership-types/${type.id}`, { method: 'PATCH', body })
        : api<MembershipTypeSummary>('/membership-types', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success(t('memberships.types.saved'));
      onSaved();
    },
    onError: (err) =>
      toast.error(
        membershipErrorText(err, t) ??
          (err instanceof ApiError ? err.message : t('common.errorGeneric')),
      ),
  });
  const err = save.error;
  // The package the level already gives stays in the list even when it has no codes left.
  const wifiOptions = packages.data?.items ?? [];
  const heldWifiMissing =
    !!type?.wifiProductId && !wifiOptions.some((p) => p.product.id === type.wifiProductId);
  return (
    <Dialog
      open
      onClose={onClose}
      title={type ? t('memberships.types.edit', { name: type.name }) : t('memberships.types.new')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!valid}
            loading={save.isPending}
            onClick={() => save.mutate()}
            data-testid="level-save"
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !save.isPending) save.mutate();
        }}
      >
        <div className="grid grid--2">
          <Field
            label={t('memberships.types.name')}
            hint={t('memberships.types.nameHint')}
            error={
              membershipErrorText(err, t) && fieldError(err, 'name')
                ? (membershipErrorText(err, t) ?? undefined)
                : fieldError(err, 'name')
            }
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                autoFocus
                value={form.name}
                maxLength={40}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                data-testid="level-name"
              />
            )}
          </Field>
          <Field label={t('memberships.types.color')}>
            {(id) => (
              <div className="level-colors" id={id}>
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="level-colors__swatch"
                    style={{ background: c }}
                    aria-pressed={form.color.toLowerCase() === c}
                    aria-label={c}
                    onClick={() => setForm({ ...form, color: c })}
                  />
                ))}
                <input
                  type="color"
                  className="level-colors__custom"
                  value={form.color}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                  aria-label={t('memberships.types.color')}
                />
              </div>
            )}
          </Field>
        </div>
        <div className="grid grid--2">
          <Field
            label={t('memberships.types.price')}
            hint={t('memberships.types.priceHint')}
            error={priceCents === null ? t('common.invalid') : undefined}
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                className="num"
                inputMode="decimal"
                placeholder="0.00"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                data-testid="level-price"
              />
            )}
          </Field>
          <Field
            label={t('memberships.types.duration')}
            hint={t('memberships.types.durationHint')}
            error={!countOk ? t('memberships.types.durationInvalid') : undefined}
          >
            {(id, invalid) => (
              <div className="row" style={{ gap: 8 }}>
                <Input
                  id={id}
                  aria-invalid={invalid || undefined}
                  className="num"
                  inputMode="numeric"
                  style={{ width: 84 }}
                  value={form.durationCount}
                  onChange={(e) => setForm({ ...form, durationCount: e.target.value })}
                  data-testid="level-duration"
                />
                <Select
                  value={form.durationUnit}
                  onChange={(e) =>
                    setForm({ ...form, durationUnit: e.target.value as MembershipDurationUnit })
                  }
                  aria-label={t('memberships.types.duration')}
                  data-testid="level-duration-unit"
                >
                  {MEMBERSHIP_DURATION_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {t(`memberships.unit.${u}` as 'memberships.unit.day')}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </Field>
        </div>
        <fieldset className="fieldset">
          <legend className="fieldset__legend">{t('memberships.types.gives')}</legend>
          <div className="grid grid--2">
            <Field
              label={t('memberships.types.pcRate')}
              hint={t('memberships.types.pcRateHint')}
              optional
              error={!pcRateOk ? t('common.invalid') : undefined}
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid || undefined}
                  className="num"
                  inputMode="decimal"
                  placeholder={t('memberships.types.pcRateNone')}
                  value={form.pcRate}
                  onChange={(e) => setForm({ ...form, pcRate: e.target.value })}
                  data-testid="level-pc-rate"
                />
              )}
            </Field>
            <Field
              label={t('memberships.types.discount')}
              hint={t('memberships.types.discountHint')}
              optional
              error={!discountOk ? t('common.invalid') : undefined}
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid || undefined}
                  className="num"
                  inputMode="decimal"
                  placeholder="0"
                  value={form.discountPct}
                  onChange={(e) => setForm({ ...form, discountPct: e.target.value })}
                  data-testid="level-discount"
                />
              )}
            </Field>
          </div>
          <Field
            label={t('memberships.types.wifi')}
            hint={
              wifiOptions.length === 0 && !heldWifiMissing
                ? t('memberships.types.wifiNoPackages')
                : t('memberships.types.wifiHint')
            }
            optional
          >
            {(id) => (
              <Select
                id={id}
                value={form.wifiProductId}
                onChange={(e) => setForm({ ...form, wifiProductId: e.target.value })}
                data-testid="level-wifi"
              >
                <option value="">{t('memberships.types.wifiNone')}</option>
                {heldWifiMissing && type?.wifiProductId && (
                  <option value={type.wifiProductId}>{type.wifiProductName ?? '—'}</option>
                )}
                {wifiOptions.map((p) => (
                  <option key={p.product.id} value={p.product.id}>
                    {p.product.name} · {fmt.money(p.product.sellingPriceCents)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </fieldset>
        <Switch
          checked={form.isActive}
          onChange={(v) => setForm({ ...form, isActive: v })}
          label={
            <span>
              {t('memberships.types.onSale')}
              <div className="faint" style={{ fontSize: 12 }}>
                {t('memberships.types.onSaleHint')}
              </div>
            </span>
          }
        />
      </form>
    </Dialog>
  );
}

// ─── The till: put a level in the sale ─────────────────────────────────────────

/**
 * Picks the level to sell and who it is for. The customer can be chosen (or his card scanned)
 * right here; each level says to which day it would count for him.
 */
export function MembershipSellDialog({
  customer,
  onCustomerChange,
  onPick,
  onClose,
}: {
  customer: CustomerSummary | null;
  onCustomerChange: (customer: CustomerSummary | null) => void;
  onPick: (type: MembershipTypeSummary) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const types = useMembershipTypes('active');
  const today = shopToday(useAppSettings()['locale.timezone']);
  const items = types.data ?? [];
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('memberships.sell.title')}
      description={t('memberships.sell.subtitle')}
      size="md"
    >
      <div className="stack">
        <div className="row row--wrap" style={{ gap: 10 }}>
          <CustomerPicker
            value={customer}
            onChange={onCustomerChange}
            allowCreate
            scanCard
            autoFocus={!customer}
            placeholder={t('memberships.sell.customer')}
            style={{ minWidth: 260 }}
          />
          {customer && <LevelBadge customer={customer} until />}
        </div>
        {!customer && <p className="faint">{t('memberships.sell.customerHint')}</p>}
        {types.isLoading && <Loading />}
        {types.isSuccess && items.length === 0 && (
          <p className="muted">{t('memberships.sell.none')}</p>
        )}
        <div className="level-pick" data-testid="level-pick">
          {items.map((type) => {
            const period = previewPeriod(type, customer, today);
            return (
              <button
                key={type.id}
                type="button"
                className="level-pick__item"
                style={{ ['--level' as string]: type.color }}
                disabled={period === null}
                onClick={() => onPick(type)}
                data-testid="level-pick-item"
              >
                <span className="level-pick__head">
                  <strong>{type.name}</strong>
                  <span className="num">{fmt.money(type.priceCents)}</span>
                </span>
                <span className="faint">
                  {durationText(type.durationCount, type.durationUnit, t)}
                  {period === null
                    ? ` · ${t('memberships.sell.hasNoEnd')}`
                    : customer
                      ? ` · ${
                          period.renewal
                            ? t('memberships.sell.renewsTo', { date: fmt.date(period.endsOn) })
                            : t('memberships.sell.validTo', { date: fmt.date(period.endsOn) })
                        }`
                      : ''}
                </span>
                <MemberBenefits level={type} />
              </button>
            );
          })}
        </div>
      </div>
    </Dialog>
  );
}
