/**
 * Customers: searchable directory (name / phone / code), create & edit, status (active,
 * blocked, archived) and a detail view with visit statistics, recent sales and sessions — and,
 * since 0.11.0, the account: prepaid balance (top up / pay out) and the full statement.
 * 0.42.0: membership levels (their own window), the level of a customer in the form, and the
 * customer's card with its barcode — a scanned card opens its customer.
 */
import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Banknote,
  CalendarClock,
  IdCard,
  KeyRound,
  Pencil,
  Plus,
  UserRound,
} from 'lucide-react';
import {
  CUSTOMER_LOGIN_MIN_PASSWORD,
  CUSTOMER_STATUSES,
  PERMISSIONS,
  customerLoginUsernameSchema,
  formatDuration,
  isCustomerCardNumber,
  membershipEndDate,
  parseMoneyInput,
  type CustomerDetail,
  type CustomerStatus,
  type CustomerSummary,
  type Paginated,
} from '@likapcs/shared';
import { api, ApiError, fieldError } from '../lib/api';
import { useOpenParam } from '../lib/open-param';
import { useFormat } from '../lib/format';
import { durationText, shopToday } from '../lib/membership';
import { useBarcodeScanner } from '../lib/scanner';
import { useI18n } from '../i18n';
import { useAppSettings } from '../state/app-settings';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import {
  StatementPanel,
  TopUpDialog,
  WalletLedgerPanel,
  WalletPill,
  WithdrawDialog,
} from '../components/customers/CustomerAccount';
import {
  CustomerCardPanel,
  LevelBadge,
  MemberBenefits,
  MembershipHistory,
  useCardLookup,
  useMembershipTypes,
} from '../components/memberships/Memberships';
import {
  MembershipTypesDialog,
  membershipErrorText,
} from '../components/memberships/MembershipTypes';
import { PayDebtDialog } from '../components/debts/PayDebtDialog';
import { RescheduleAllDialog } from '../components/debts/RescheduleAllDialog';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Select,
  StatTile,
  Switch,
  Tabs,
  Textarea,
} from '../components/ui/primitives';
import { toastApiError } from '../lib/toast-error';

const PAGE_SIZE = 50;
const STATUS_TONE: Record<CustomerStatus, 'success' | 'danger' | 'default'> = {
  active: 'success',
  blocked: 'danger',
  archived: 'default',
};

export function CustomersPage() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { can } = useAuth();
  const canManage = can(PERMISSIONS.CUSTOMERS_MANAGE);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | CustomerStatus>('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<CustomerSummary | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // One-click debt actions straight from the list (0.16.0): pay everything / extend every due date.
  const [debtAction, setDebtAction] = useState<{
    kind: 'pay' | 'extend';
    customer: CustomerSummary;
  } | null>(null);
  const canCollect = can(PERMISSIONS.POS_SELL);
  useOpenParam('open', setOpenId);
  // 0.42.0: the levels are a price list — whoever sets the prices defines them.
  const canLevels = can(PERMISSIONS.PRICING_MANAGE);
  const [levelsOpen, setLevelsOpen] = useState(false);
  // A scanned card opens its customer; any other scanned code is searched for.
  const searchRef = useRef<HTMLInputElement>(null);
  const lookupCard = useCardLookup();
  useBarcodeScanner({
    enabled: !editing && !openId && !levelsOpen && !debtAction,
    focusTarget: searchRef,
    onScan: (code) => {
      if (!isCustomerCardNumber(code)) {
        setQ(code);
        setPage(1);
        return;
      }
      void lookupCard(code).then((c) => c && c !== 'unknown' && setOpenId(c.id));
    },
  });

  const query = useMemo(
    () => ({ q: q.trim() || undefined, status: status || undefined, page, pageSize: PAGE_SIZE }),
    [q, status, page],
  );
  const list = useQuery({
    queryKey: ['customers', 'list', query],
    queryFn: () => api<Paginated<CustomerSummary>>('/customers', { query }),
    placeholderData: (prev) => prev,
  });

  return (
    <>
      <PageHeader
        title={t('customers.title')}
        subtitle={t('customers.subtitle')}
        actions={
          <>
            {canLevels && (
              <Button onClick={() => setLevelsOpen(true)} data-testid="levels-open">
                <IdCard size={14} /> {t('memberships.types.title')}
              </Button>
            )}
            {canManage && (
              <Button variant="primary" onClick={() => setEditing('new')}>
                <Plus size={14} /> {t('customers.new')}
              </Button>
            )}
          </>
        }
      />
      <div className="toolbar">
        <Input
          ref={searchRef}
          placeholder={t('customers.search')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          style={{ maxWidth: 280 }}
          aria-label={t('customers.search')}
          autoFocus
        />
        <Select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | CustomerStatus);
            setPage(1);
          }}
          aria-label={t('common.status')}
        >
          <option value="">{t('customers.activeOnly')}</option>
          {CUSTOMER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`customers.status.${s}` as 'customers.status.active')}
            </option>
          ))}
        </Select>
      </div>
      {list.isLoading && <Loading />}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState
          icon={<UserRound size={22} />}
          title={t('customers.empty')}
          hint={canManage ? t('customers.emptyHint') : undefined}
        />
      )}
      {list.isSuccess && list.data.items.length > 0 && (
        <div className="card table-wrap">
          <table className="table table--clickable">
            <thead>
              <tr>
                <th>{t('customers.code')}</th>
                <th>{t('common.name')}</th>
                <th>{t('customers.phone')}</th>
                <th>{t('customers.membership')}</th>
                <th className="right">{t('customers.discount')}</th>
                <th className="right">{t('customers.balance')}</th>
                <th className="right">{t('customers.owes')}</th>
                <th>{t('common.status')}</th>
                <th>{t('common.created')}</th>
                {canManage && <th className="right">{t('common.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => setOpenId(c.id)}
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && setOpenId(c.id)}
                >
                  <td className="mono">{c.code}</td>
                  <td>
                    <strong>{c.name}</strong>
                    {c.loginUsername && (
                      <span
                        className={`badge ${c.loginEnabled ? 'badge--info' : ''}`}
                        style={{ marginLeft: 8 }}
                        title={`${t('customers.loginBadge')}: ${c.loginUsername}`}
                        data-testid="customer-login-badge"
                      >
                        <KeyRound size={11} /> {c.loginUsername}
                      </span>
                    )}
                    {c.email && (
                      <div className="faint" style={{ fontSize: 12 }}>
                        {c.email}
                      </div>
                    )}
                  </td>
                  <td className="num">{c.phone ?? '—'}</td>
                  <td data-testid="customer-level-cell">
                    {c.member || c.membershipExpired ? (
                      <LevelBadge customer={c} until />
                    ) : (
                      <>
                        {c.membership ?? '—'}
                        {c.membershipUntil && (
                          <span className="faint" style={{ marginLeft: 6, fontSize: 12 }}>
                            → {fmt.date(c.membershipUntil)}
                          </span>
                        )}
                      </>
                    )}
                  </td>
                  <td className="right num">{c.discountBp ? `${c.discountBp / 100}%` : '—'}</td>
                  <td className="right num" data-testid="customer-wallet-cell">
                    {c.walletBalanceCents > 0 ? (
                      <strong className="text-success">{fmt.money(c.walletBalanceCents)}</strong>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="right num">
                    {c.balanceDueCents > 0 ? (
                      <span className="debt-cell">
                        <Link
                          to={`/debts?customer=${c.id}`}
                          className="text-danger"
                          onClick={(e) => e.stopPropagation()}
                          title={t('customers.viewDebts')}
                        >
                          <strong>{fmt.money(c.balanceDueCents)}</strong>
                        </Link>
                        {canCollect && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t('debts.payEverything')}
                            data-testid="customer-pay-all"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDebtAction({ kind: 'pay', customer: c });
                            }}
                          >
                            <Banknote size={14} />
                          </Button>
                        )}
                        {canManage && (
                          <Button
                            size="sm"
                            variant="ghost"
                            title={t('debts.extendAll')}
                            data-testid="customer-extend-all"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDebtAction({ kind: 'extend', customer: c });
                            }}
                          >
                            <CalendarClock size={14} />
                          </Button>
                        )}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <Badge tone={STATUS_TONE[c.status]}>
                      {t(`customers.status.${c.status}` as 'customers.status.active')}
                    </Badge>
                  </td>
                  <td className="num muted">{fmt.date(c.createdAt)}</td>
                  {canManage && (
                    <td className="right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(c);
                        }}
                        title={t('common.edit')}
                      >
                        <Pencil size={14} />
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />
        </div>
      )}
      {editing && (
        <CustomerDialog
          customer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {levelsOpen && <MembershipTypesDialog onClose={() => setLevelsOpen(false)} />}
      {debtAction?.kind === 'pay' && (
        <PayDebtDialog
          customer={{ id: debtAction.customer.id, name: debtAction.customer.name }}
          onClose={() => setDebtAction(null)}
        />
      )}
      {debtAction?.kind === 'extend' && (
        <RescheduleAllDialog
          customer={{ id: debtAction.customer.id, name: debtAction.customer.name }}
          onClose={() => setDebtAction(null)}
        />
      )}
      {openId && (
        <CustomerDetailDialog
          customerId={openId}
          canManage={canManage}
          onEdit={(c) => {
            setOpenId(null);
            setEditing(c);
          }}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

// ─── Create / edit ─────────────────────────────────────────────────────────────
function CustomerDialog({
  customer,
  onClose,
}: {
  customer: CustomerSummary | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  // 0.42.0: the level. Sold at the till by anyone who sells; set here, by hand and with no sale,
  // only by whoever sets the prices.
  const canLevels = can(PERMISSIONS.PRICING_MANAGE);
  const types = useMembershipTypes('all');
  const today = shopToday(useAppSettings()['locale.timezone']);
  const heldTypeId = customer?.membershipTypeId ?? '';
  const [form, setForm] = useState({
    code: customer?.code ?? '',
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    membershipTypeId: heldTypeId,
    // With a level the label is the level's name; the free text is for a customer without one.
    membership: heldTypeId ? '' : (customer?.membership ?? ''),
    membershipUntil: customer?.membershipUntil ?? '',
    discountPct: customer ? String(customer.discountBp / 100) : '0',
    creditLimit:
      customer && customer.creditLimitCents > 0 ? (customer.creditLimitCents / 100).toFixed(2) : '',
    notes: customer?.notes ?? '',
    status: (customer?.status ?? 'active') as CustomerStatus,
    loginUsername: customer?.loginUsername ?? '',
    loginPassword: '',
    loginEnabled: customer?.loginEnabled ?? true,
  });
  const discountBp = Math.round(Number(form.discountPct.replace(',', '.')) * 100);
  const creditLimitCents = form.creditLimit.trim() ? parseMoneyInput(form.creditLimit) : 0;
  const hadLogin = Boolean(customer?.loginUsername);
  const loginUsername = form.loginUsername.trim();
  const loginUsernameOk =
    loginUsername === '' || customerLoginUsernameSchema.safeParse(loginUsername).success;
  const loginPasswordOk =
    form.loginPassword === '' || form.loginPassword.length >= CUSTOMER_LOGIN_MIN_PASSWORD;
  // A brand-new login needs a PIN; an existing one keeps its PIN when the field stays empty.
  const loginPinMissing = loginUsername !== '' && !hadLogin && form.loginPassword === '';
  const valid =
    form.name.trim().length > 0 &&
    Number.isFinite(discountBp) &&
    discountBp >= 0 &&
    discountBp <= 10_000 &&
    creditLimitCents !== null &&
    creditLimitCents >= 0 &&
    loginUsernameOk &&
    loginPasswordOk &&
    !loginPinMissing;
  // The levels the form offers: the ones on sale, and the one the customer holds whatever it is.
  const levelOptions = (types.data ?? []).filter((x) => x.isActive || x.id === heldTypeId);
  const chosenLevel = (types.data ?? []).find((x) => x.id === form.membershipTypeId) ?? null;
  const pickLevel = (typeId: string) => {
    const type = (types.data ?? []).find((x) => x.id === typeId) ?? null;
    setForm({
      ...form,
      membershipTypeId: typeId,
      membership: '',
      // Back to the level he holds: its own date. A new level: its duration from today, in the
      // field, so the date that will be saved is the date that is seen. No level: no date.
      membershipUntil:
        typeId === heldTypeId
          ? (customer?.membershipUntil ?? '')
          : type
            ? membershipEndDate(today, type.durationCount, type.durationUnit)
            : '',
    });
  };
  const levelChanged = form.membershipTypeId !== heldTypeId;
  const untilChanged = (form.membershipUntil || null) !== (customer?.membershipUntil ?? null);
  const mutation = useMutation({
    mutationFn: () => {
      const body = {
        code: form.code.trim() || undefined,
        name: form.name.trim(),
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        ...(form.membershipTypeId
          ? // A level: sent only when it, or its last day, was changed here (an empty date = no end).
            canLevels && (levelChanged || untilChanged)
            ? {
                membershipTypeId: form.membershipTypeId,
                membershipUntil: form.membershipUntil || null,
              }
            : {}
          : {
              ...(heldTypeId && canLevels ? { membershipTypeId: null } : {}),
              membership: form.membership.trim() || null,
              membershipUntil: form.membershipUntil || null,
            }),
        discountBp,
        creditLimitCents: creditLimitCents ?? 0,
        notes: form.notes.trim() || null,
        status: form.status,
        // Login: send the username only when it changed (or is removed), the PIN only when typed.
        ...(loginUsername !== (customer?.loginUsername ?? '')
          ? { loginUsername: loginUsername || null }
          : {}),
        ...(form.loginPassword ? { loginPassword: form.loginPassword } : {}),
        ...(loginUsername ? { loginEnabled: form.loginEnabled } : {}),
      };
      return customer
        ? api<CustomerSummary>(`/customers/${customer.id}`, { method: 'PATCH', body })
        : api<CustomerSummary>('/customers', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success(t('customers.saved'));
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['membership-types'] });
      onClose();
    },
    onError: (err) =>
      toast.error(
        membershipErrorText(err, t) ??
          (err instanceof ApiError ? err.message : t('common.errorGeneric')),
      ),
  });
  const err = mutation.error;
  return (
    <Dialog
      open
      onClose={onClose}
      title={customer ? t('customers.edit', { name: customer.name }) : t('customers.new')}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!valid}
            loading={mutation.isPending}
            onClick={() => mutation.mutate()}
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
          if (valid && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="grid grid--2">
          <Field label={t('common.name')} error={fieldError(err, 'name')}>
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                autoFocus
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                maxLength={120}
              />
            )}
          </Field>
          <Field
            label={t('customers.code')}
            hint={customer ? undefined : t('customers.codeHint')}
            error={fieldError(err, 'code')}
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                maxLength={32}
                placeholder={customer ? undefined : 'C-000001'}
              />
            )}
          </Field>
        </div>
        <div className="grid grid--2">
          <Field label={t('customers.phone')} optional error={fieldError(err, 'phone')}>
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                maxLength={40}
                inputMode="tel"
              />
            )}
          </Field>
          <Field label={t('customers.email')} optional error={fieldError(err, 'email')}>
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                maxLength={120}
                inputMode="email"
              />
            )}
          </Field>
        </div>
        <div className="grid grid--2" data-testid="customer-level-fields">
          {(levelOptions.length > 0 || heldTypeId) && (
            <Field
              label={t('memberships.form.level')}
              hint={
                !canLevels
                  ? t('memberships.form.levelByOwner')
                  : chosenLevel
                    ? `${fmt.money(chosenLevel.priceCents)} / ${durationText(
                        chosenLevel.durationCount,
                        chosenLevel.durationUnit,
                        t,
                      )} · ${t('memberships.form.byHandHint')}`
                    : t('memberships.form.levelHint')
              }
            >
              {(id) => (
                <Select
                  id={id}
                  value={form.membershipTypeId}
                  disabled={!canLevels}
                  onChange={(e) => pickLevel(e.target.value)}
                  data-testid="customer-level"
                >
                  <option value="">{t('memberships.form.none')}</option>
                  {levelOptions.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field
            label={t('customers.membershipUntil')}
            optional
            hint={form.membershipTypeId ? t('memberships.form.untilHint') : undefined}
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                type="date"
                value={form.membershipUntil}
                disabled={!!form.membershipTypeId && !canLevels}
                onChange={(e) => setForm({ ...form, membershipUntil: e.target.value })}
                data-testid="customer-level-until"
              />
            )}
          </Field>
          {!form.membershipTypeId && (
            <Field label={t('customers.membership')} optional hint={t('customers.membershipHint')}>
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid || undefined}
                  value={form.membership}
                  onChange={(e) => setForm({ ...form, membership: e.target.value })}
                  maxLength={40}
                />
              )}
            </Field>
          )}
          {chosenLevel && (
            <div className="customer-level-gives">
              <MemberBenefits level={chosenLevel} />
            </div>
          )}
        </div>
        <div className="grid grid--2">
          <Field
            label={t('customers.discount')}
            hint={t('customers.discountHint')}
            error={!valid && form.name.trim() ? t('common.invalid') : undefined}
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                inputMode="decimal"
                value={form.discountPct}
                onChange={(e) => setForm({ ...form, discountPct: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('common.status')}>
            {(id, invalid) => (
              <Select
                id={id}
                aria-invalid={invalid || undefined}
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as CustomerStatus })}
              >
                {CUSTOMER_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {t(`customers.status.${s}` as 'customers.status.active')}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="grid grid--2">
          <Field
            label={t('customers.creditLimit')}
            hint={t('customers.creditLimitHint')}
            error={creditLimitCents === null ? t('common.invalid') : undefined}
          >
            {(id, invalid) => (
              <Input
                id={id}
                aria-invalid={invalid || undefined}
                inputMode="decimal"
                className="num"
                placeholder="0.00"
                value={form.creditLimit}
                onChange={(e) => setForm({ ...form, creditLimit: e.target.value })}
              />
            )}
          </Field>
          {customer && customer.balanceDueCents > 0 && (
            <Field label={t('customers.owes')}>
              {(id) => (
                <Input
                  id={id}
                  className="num"
                  value={fmt.money(customer.balanceDueCents)}
                  readOnly
                />
              )}
            </Field>
          )}
        </div>
        <Field label={t('common.notes')} optional>
          {(id, invalid) => (
            <Textarea
              id={id}
              aria-invalid={invalid || undefined}
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              maxLength={1000}
            />
          )}
        </Field>

        <fieldset className="fieldset" data-testid="customer-login">
          <legend className="fieldset__legend">
            <KeyRound size={14} /> {t('customers.login')}
          </legend>
          <p className="faint" style={{ fontSize: 12, margin: '0 0 10px' }}>
            {t('customers.loginHint')}
          </p>
          <div className="grid grid--2">
            <Field
              label={t('customers.loginUsername')}
              optional
              error={
                !loginUsernameOk
                  ? t('common.invalid')
                  : err instanceof ApiError &&
                      err.status === 409 &&
                      fieldError(err, 'loginUsername')
                    ? t('customers.loginTaken')
                    : fieldError(err, 'loginUsername')
              }
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid || undefined}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="lika"
                  value={form.loginUsername}
                  onChange={(e) => setForm({ ...form, loginUsername: e.target.value })}
                  maxLength={32}
                  data-testid="customer-login-username"
                />
              )}
            </Field>
            <Field
              label={t('customers.loginPassword')}
              hint={hadLogin ? t('customers.loginPasswordKeep') : t('customers.loginPasswordHint')}
              optional={hadLogin}
              error={
                !loginPasswordOk || loginPinMissing
                  ? t('customers.loginPasswordHint')
                  : fieldError(err, 'loginPassword')
              }
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  type="password"
                  aria-invalid={invalid || undefined}
                  autoComplete="new-password"
                  placeholder={hadLogin ? '••••' : '1998'}
                  value={form.loginPassword}
                  onChange={(e) => setForm({ ...form, loginPassword: e.target.value })}
                  maxLength={128}
                  disabled={loginUsername === ''}
                  data-testid="customer-login-password"
                />
              )}
            </Field>
          </div>
          {loginUsername !== '' && (
            <div className="row row--between" style={{ marginTop: 6 }}>
              <Switch
                checked={form.loginEnabled}
                onChange={(v) => setForm({ ...form, loginEnabled: v })}
                label={
                  <span>
                    {t('customers.loginEnabled')}
                    <div className="faint" style={{ fontSize: 12 }}>
                      {t('customers.loginEnabledHint')}
                    </div>
                  </span>
                }
              />
              {hadLogin && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setForm({ ...form, loginUsername: '', loginPassword: '' })}
                  data-testid="customer-login-remove"
                >
                  {t('customers.loginRemove')}
                </Button>
              )}
            </div>
          )}
          {customer?.lastLoginAt && (
            <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
              {t('customers.lastLogin')}: {fmt.dateTime(customer.lastLoginAt)}
            </div>
          )}
        </fieldset>
      </form>
    </Dialog>
  );
}

// ─── Detail ────────────────────────────────────────────────────────────────────
function CustomerDetailDialog({
  customerId,
  canManage,
  onEdit,
  onClose,
}: {
  customerId: string;
  canManage: boolean;
  onEdit: (c: CustomerSummary) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const settings = useAppSettings();
  const walletOn = settings['wallet.enabled'];
  const [archiving, setArchiving] = useState(false);
  const [tab, setTab] = useState<'overview' | 'statement' | 'wallet'>('overview');
  const [money, setMoney] = useState<'topup' | 'withdraw' | null>(null);
  const [debtAction, setDebtAction] = useState<'pay' | 'extend' | null>(null);
  const detail = useQuery({
    queryKey: ['customers', 'detail', customerId],
    queryFn: () => api<CustomerDetail>(`/customers/${customerId}`),
  });
  const archive = useMutation({
    mutationFn: () => api<CustomerSummary>(`/customers/${customerId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('customers.archived'));
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      onClose();
    },
    onError: (err) => toastApiError(toast, err, t),
  });
  const c = detail.data;
  return (
    <Dialog
      open
      onClose={onClose}
      title={c ? `${c.name} · ${c.code}` : '…'}
      size="xl"
      footer={
        c && (
          <>
            {c.balanceDueCents > 0 && can(PERMISSIONS.POS_SELL) && (
              <Button onClick={() => setDebtAction('pay')} data-testid="customer-detail-pay-all">
                <Banknote size={14} /> {t('debts.payEverything')} · {fmt.money(c.balanceDueCents)}
              </Button>
            )}
            {c.balanceDueCents > 0 && canManage && (
              <Button
                onClick={() => setDebtAction('extend')}
                data-testid="customer-detail-extend-all"
              >
                <CalendarClock size={14} /> {t('debts.extendAll')}
              </Button>
            )}
            {walletOn && can(PERMISSIONS.WALLET_REFUND) && c.walletBalanceCents > 0 && (
              <Button onClick={() => setMoney('withdraw')} data-testid="customer-withdraw">
                <ArrowUpFromLine size={14} /> {t('customers.withdraw')}
              </Button>
            )}
            {walletOn && can(PERMISSIONS.WALLET_TOPUP) && c.status === 'active' && (
              <Button
                variant={canManage ? 'default' : 'primary'}
                onClick={() => setMoney('topup')}
                data-testid="customer-topup"
              >
                <ArrowDownToLine size={14} /> {t('customers.topUp')}
              </Button>
            )}
            {canManage && c.status !== 'archived' && (
              <Button variant="danger" onClick={() => setArchiving(true)}>
                <Archive size={14} /> {t('customers.archive')}
              </Button>
            )}
            {canManage && (
              <Button variant="primary" onClick={() => onEdit(c)}>
                <Pencil size={14} /> {t('common.edit')}
              </Button>
            )}
          </>
        )
      }
    >
      {detail.isLoading && <Loading />}
      {c && debtAction === 'pay' && (
        <PayDebtDialog customer={{ id: c.id, name: c.name }} onClose={() => setDebtAction(null)} />
      )}
      {c && debtAction === 'extend' && (
        <RescheduleAllDialog
          customer={{ id: c.id, name: c.name }}
          onClose={() => setDebtAction(null)}
        />
      )}
      {c && (
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: t('customers.tabOverview') },
            { id: 'statement', label: t('customers.tabStatement') },
            ...(walletOn || c.walletBalanceCents > 0
              ? [{ id: 'wallet' as const, label: t('customers.tabWallet') }]
              : []),
          ]}
        />
      )}
      {c && tab === 'statement' && <StatementPanel customer={c} />}
      {c && tab === 'wallet' && <WalletLedgerPanel customer={c} />}
      {c && tab === 'overview' && (
        <div className="stack">
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <Badge tone={STATUS_TONE[c.status]}>
              {t(`customers.status.${c.status}` as 'customers.status.active')}
            </Badge>
            <WalletPill cents={c.walletBalanceCents} testId="customer-wallet-pill" />
            {c.phone && <span className="muted">{c.phone}</span>}
            {c.email && <span className="muted">{c.email}</span>}
            <LevelBadge customer={c} until />
            {c.discountBp > 0 && (
              <span className="muted">
                {t('customers.discount')}: {c.discountBp / 100}%
              </span>
            )}
          </div>
          {c.notes && (
            <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>
              {c.notes}
            </p>
          )}
          <div className="grid grid--stats">
            <StatTile label={t('customers.visits')} value={String(c.stats.salesCount)} />
            <StatTile label={t('customers.spent')} value={fmt.money(c.stats.salesTotalCents)} />
            {(walletOn || c.walletBalanceCents > 0) && (
              <StatTile
                label={t('customers.balance')}
                value={fmt.money(c.walletBalanceCents)}
                sub={t('customers.balanceHint')}
                tone={c.walletBalanceCents > 0 ? 'success' : undefined}
                onClick={() => setTab('wallet')}
              />
            )}
            {(c.balanceDueCents > 0 || c.creditLimitCents > 0) && (
              <StatTile
                label={t('customers.owes')}
                value={fmt.money(c.balanceDueCents)}
                sub={
                  c.creditLimitCents > 0
                    ? `${t('customers.creditLimit')}: ${fmt.money(c.creditLimitCents)}`
                    : `${t('customers.creditLimit')}: ${t('customers.noLimit')}`
                }
                tone={c.balanceDueCents > 0 ? 'danger' : undefined}
                to={`/debts?customer=${c.id}`}
              />
            )}
            <StatTile
              label={t('customers.playTime')}
              value={formatDuration(c.stats.sessionsMinutes * 60)}
              sub={t('customers.sessionsCount', { count: c.stats.sessionsCount })}
            />
            <StatTile
              label={t('customers.lastVisit')}
              value={c.stats.lastVisitAt ? fmt.date(c.stats.lastVisitAt) : '—'}
            />
          </div>
          <Card title={t('memberships.detail.title')}>
            <div className="member-detail" data-testid="customer-membership">
              <div className="member-detail__status">
                {c.member ? (
                  <>
                    <div className="row row--wrap" style={{ gap: 8 }}>
                      <LevelBadge customer={c} />
                      <span data-testid="customer-membership-until">
                        {c.member.until
                          ? t('memberships.detail.until', {
                              date: fmt.date(c.member.until),
                              days: c.member.daysLeft ?? 0,
                            })
                          : t('memberships.detail.noEnd')}
                      </span>
                    </div>
                    <MemberBenefits level={c.member} wifiUsed={c.member.wifiUsedToday} />
                  </>
                ) : c.membershipExpired ? (
                  <>
                    <LevelBadge customer={c} until />
                    <span className="muted">{t('memberships.detail.expiredHint')}</span>
                  </>
                ) : (
                  <span className="muted">{t('memberships.detail.none')}</span>
                )}
                <MembershipHistory customerId={c.id} />
              </div>
              <CustomerCardPanel customer={c} canManage={canManage} />
            </div>
          </Card>
          <div className="grid grid--2" style={{ alignItems: 'start' }}>
            <Card title={t('customers.recentSales')}>
              {c.recentSales.length === 0 ? (
                <p className="muted">{t('common.none')}</p>
              ) : (
                <table className="table table--compact">
                  <tbody>
                    {c.recentSales.map((s) => (
                      <tr key={s.id}>
                        <td className="mono">{s.receiptNo ?? '—'}</td>
                        <td className="num muted">{fmt.dateTime(s.completedAt ?? s.createdAt)}</td>
                        <td className="right num">{fmt.money(s.totalCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card title={t('customers.recentSessions')}>
              {c.recentSessions.length === 0 ? (
                <p className="muted">{t('common.none')}</p>
              ) : (
                <table className="table table--compact">
                  <tbody>
                    {c.recentSessions.map((s) => (
                      <tr key={s.id}>
                        <td className="mono">{s.stationCode}</td>
                        <td className="num muted">{fmt.dateTime(s.startedAt)}</td>
                        <td className="num">{formatDuration(s.billableSeconds)}</td>
                        <td className="right num">
                          {fmt.money(s.finalPriceCents ?? s.currentPriceCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={archiving}
        onClose={() => setArchiving(false)}
        onConfirm={() => archive.mutate()}
        title={t('customers.archive')}
        body={t('customers.archiveConfirm', { name: c?.name ?? '' })}
        confirmLabel={t('customers.archive')}
        danger
        loading={archive.isPending}
      />
      {c && money === 'topup' && <TopUpDialog customer={c} onClose={() => setMoney(null)} />}
      {c && money === 'withdraw' && <WithdrawDialog customer={c} onClose={() => setMoney(null)} />}
    </Dialog>
  );
}
