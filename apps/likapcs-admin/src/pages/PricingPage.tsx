/**
 * Pricing: hourly rules (per station / weekday / time window, happy hours) and prepaid packages.
 * Money is edited as decimal text and converted to integer cents with the shared parser.
 */
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clock, Package, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
import {
  PERMISSIONS,
  formatMoney,
  parseMoneyInput,
  type GamingPackageSummary,
  type PricingRuleSummary,
  type StationGroupSummary,
  type StationSummary,
} from '@likapcs/shared';
import { api, ApiError, fieldError } from '../lib/api';
import { useFormat } from '../lib/format';
import { useI18n } from '../i18n';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  Loading,
  Select,
  Switch,
} from '../components/ui/primitives';
import { toastApiError } from '../lib/toast-error';

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

export function PricingPage() {
  const { t, td } = useI18n();
  const { can } = useAuth();
  const canManage = can(PERMISSIONS.PRICING_MANAGE);
  const queryClient = useQueryClient();
  const toast = useToast();
  const fmt = useFormat();

  const rules = useQuery({
    queryKey: ['pricing', 'rules'],
    queryFn: () => api<PricingRuleSummary[]>('/pricing/rules'),
  });
  const packages = useQuery({
    queryKey: ['pricing', 'packages'],
    queryFn: () => api<GamingPackageSummary[]>('/pricing/packages'),
  });
  const stations = useQuery({
    queryKey: ['stations'],
    queryFn: () => api<StationSummary[]>('/stations'),
  });
  const groups = useQuery({
    queryKey: ['station-groups'],
    queryFn: () => api<StationGroupSummary[]>('/station-groups'),
  });
  const stationList = stations.data ?? [];
  const groupList = groups.data ?? [];

  const [ruleDialog, setRuleDialog] = useState<{ rule: PricingRuleSummary | null } | null>(null);
  const [packageDialog, setPackageDialog] = useState<{ pkg: GamingPackageSummary | null } | null>(
    null,
  );
  const [remove, setRemove] = useState<{ kind: 'rule' | 'package'; id: string } | null>(null);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['pricing'] });
  const deletion = useMutation({
    mutationFn: ({ kind, id }: { kind: 'rule' | 'package'; id: string }) =>
      api<void>(`/pricing/${kind === 'rule' ? 'rules' : 'packages'}/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('pricing.deleted'));
      setRemove(null);
      invalidate();
    },
    onError: (err) => toastApiError(toast, err, t),
  });

  const dayLabel = (days: number[]) =>
    days.length === 7
      ? t('pricing.allDays')
      : days.map((d) => td(`pricing.weekdays.${d}`, String(d))).join(' ');
  const windowLabel = (start: string | null, end: string | null) =>
    start && end ? `${start}–${end}` : t('pricing.allDay');
  const stationNames = (p: GamingPackageSummary) =>
    p.groupId
      ? `◉ ${p.groupName ?? groupList.find((g) => g.id === p.groupId)?.name ?? '?'}`
      : p.stationIds === null
        ? t('pricing.allStations')
        : p.stationIds.map((id) => stationList.find((s) => s.id === id)?.code ?? '?').join(', ');
  const ruleTarget = (r: PricingRuleSummary) =>
    r.stationId
      ? (r.stationCode ?? '?')
      : r.groupId
        ? `◉ ${r.groupName ?? groupList.find((g) => g.id === r.groupId)?.name ?? '?'}`
        : t('pricing.allStations');

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{t('pricing.title')}</h1>
          <p className="page-header__sub">{t('pricing.subtitle')}</p>
        </div>
      </div>

      <div className="stack" style={{ gap: 20 }}>
        <Card
          title={t('pricing.packages')}
          actions={
            canManage ? (
              <Button variant="primary" size="sm" onClick={() => setPackageDialog({ pkg: null })}>
                <Plus size={14} /> {t('pricing.addPackage')}
              </Button>
            ) : undefined
          }
        >
          <p className="muted" style={{ marginTop: 0 }}>
            {t('pricing.packagesHint')}
          </p>
          {packages.isLoading && <Loading />}
          {packages.isSuccess && packages.data.length === 0 && (
            <EmptyState icon={<Package size={22} />} title={t('pricing.noPackages')} />
          )}
          {packages.isSuccess && packages.data.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('pricing.name')}</th>
                  <th className="right">{t('pricing.duration')}</th>
                  <th className="right">{t('pricing.price')}</th>
                  <th>{t('pricing.stations')}</th>
                  <th>{t('pricing.days')}</th>
                  <th>{t('pricing.timeWindow')}</th>
                  <th>{t('common.status')}</th>
                  {canManage && <th className="right">{t('common.actions')}</th>}
                </tr>
              </thead>
              <tbody>
                {packages.data.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      {p.isPromotional && (
                        <span style={{ marginLeft: 8 }}>
                          <Badge tone="accent">{t('pricing.promotional')}</Badge>
                        </span>
                      )}
                    </td>
                    <td className="right num">{p.durationMinutes} min</td>
                    <td className="right num">{fmt.money(p.priceCents)}</td>
                    <td>{stationNames(p)}</td>
                    <td>{dayLabel(p.daysOfWeek)}</td>
                    <td className="num">{windowLabel(p.startTime, p.endTime)}</td>
                    <td>
                      <Badge tone={p.isActive ? 'success' : 'default'}>
                        {p.isActive ? t('pricing.active') : t('pricing.inactive')}
                      </Badge>
                    </td>
                    {canManage && (
                      <td className="right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setPackageDialog({ pkg: p })}
                          aria-label={t('pricing.editPackage')}
                        >
                          <Pencil size={14} />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRemove({ kind: 'package', id: p.id })}
                          aria-label={t('common.delete')}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card
          title={t('pricing.rules')}
          actions={
            canManage ? (
              <Button variant="primary" size="sm" onClick={() => setRuleDialog({ rule: null })}>
                <Plus size={14} /> {t('pricing.addRule')}
              </Button>
            ) : undefined
          }
        >
          <p className="muted" style={{ marginTop: 0 }}>
            {t('pricing.rulesHint')}
          </p>
          {rules.isLoading && <Loading />}
          {rules.isSuccess && rules.data.length === 0 && (
            <Alert tone="warning">{t('pricing.noRules')}</Alert>
          )}
          {rules.isSuccess && rules.data.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('pricing.name')}</th>
                  <th>{t('pricing.station')}</th>
                  <th>{t('pricing.days')}</th>
                  <th>{t('pricing.timeWindow')}</th>
                  <th className="right">{t('pricing.rate')}</th>
                  <th className="right">{t('pricing.priority')}</th>
                  <th>{t('common.status')}</th>
                  {canManage && <th className="right">{t('common.actions')}</th>}
                </tr>
              </thead>
              <tbody>
                {rules.data.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{r.name}</strong>
                      {r.isHappyHour && (
                        <span style={{ marginLeft: 8 }}>
                          <Badge tone="purple">{t('pricing.happyHour')}</Badge>
                        </span>
                      )}
                      <div className="faint" style={{ fontSize: 12 }}>
                        {r.billingIncrementMinutes} min · min {r.minimumMinutes} min ·{' '}
                        {fmt.money(r.minimumChargeCents)}
                        {r.freeMinutes > 0 && ` · ${t('pricing.freeShort', { n: r.freeMinutes })}`}
                        {(r.validFrom || r.validTo) &&
                          ` · ${r.validFrom ?? '…'} → ${r.validTo ?? '…'}`}
                      </div>
                    </td>
                    <td>{ruleTarget(r)}</td>
                    <td>{dayLabel(r.daysOfWeek)}</td>
                    <td className="num">{windowLabel(r.startTime, r.endTime)}</td>
                    <td className="right num">
                      {r.rateMode === 'ladder' ? (
                        <span
                          title={r.tiers
                            .map((x) => `${x.upToMinutes}′ → ${fmt.money(x.priceCents)}`)
                            .join(' · ')}
                        >
                          <Badge tone="accent">{t('pricing.ladder')}</Badge>
                          <div className="faint" style={{ fontSize: 11 }}>
                            {r.tiers.length > 0 &&
                              `${fmt.money(r.tiers[0]!.priceCents)} → ${fmt.money(r.tiers[r.tiers.length - 1]!.priceCents)}`}
                          </div>
                        </span>
                      ) : (
                        <>
                          {fmt.money(r.rateCentsPerHour)}
                          {t('sessions.perHour')}
                        </>
                      )}
                    </td>
                    <td className="right num">{r.priority}</td>
                    <td>
                      <Badge tone={r.isActive ? 'success' : 'default'}>
                        {r.isActive ? t('pricing.active') : t('pricing.inactive')}
                      </Badge>
                    </td>
                    {canManage && (
                      <td className="right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRuleDialog({ rule: r })}
                          aria-label={t('pricing.editRule')}
                        >
                          <Pencil size={14} />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRemove({ kind: 'rule', id: r.id })}
                          aria-label={t('common.delete')}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      {ruleDialog && (
        <RuleDialog
          rule={ruleDialog.rule}
          stations={stationList}
          groups={groupList}
          onClose={() => setRuleDialog(null)}
          onSaved={() => {
            setRuleDialog(null);
            toast.success(t('pricing.saved'));
            invalidate();
          }}
        />
      )}
      {packageDialog && (
        <PackageDialog
          pkg={packageDialog.pkg}
          stations={stationList}
          groups={groupList}
          onClose={() => setPackageDialog(null)}
          onSaved={() => {
            setPackageDialog(null);
            toast.success(t('pricing.saved'));
            invalidate();
          }}
        />
      )}
      <ConfirmDialog
        open={remove !== null}
        onClose={() => setRemove(null)}
        onConfirm={() => remove && deletion.mutate(remove)}
        title={
          remove?.kind === 'rule' ? t('pricing.deleteRuleTitle') : t('pricing.deletePackageTitle')
        }
        body={
          remove?.kind === 'rule' ? t('pricing.deleteRuleBody') : t('pricing.deletePackageBody')
        }
        confirmLabel={t('common.delete')}
        danger
        loading={deletion.isPending}
      />
    </>
  );
}

// ─── Shared form bits ──────────────────────────────────────────────────────────
function DayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const { td } = useI18n();
  return (
    <div className="chips">
      {ALL_DAYS.map((d) => (
        <button
          key={d}
          type="button"
          className="chip"
          aria-pressed={value.includes(d)}
          onClick={() =>
            onChange(
              value.includes(d)
                ? value.filter((x) => x !== d)
                : [...value, d].sort((a, b) => a - b),
            )
          }
        >
          {td(`pricing.weekdays.${d}`, String(d))}
        </button>
      ))}
    </div>
  );
}

const centsToInput = (cents: number) =>
  formatMoney(cents, { showSymbol: true }).replace(/[^\d.,-]/g, '');
const toInt = (v: string) => (v.trim() === '' ? NaN : Number(v));
const inRange = (v: number, min: number, max: number) =>
  Number.isInteger(v) && v >= min && v <= max;

/**
 * Validation messages shown under the fields. Local checks run when Save is pressed (the button
 * is never silently disabled); server-side issues are merged in by field path, and anything that
 * targets a field we do not show is listed in the alert at the top — a rule must never fail to
 * save without saying why.
 */
type Issues = Partial<Record<string, string>>;
const KNOWN_RULE_FIELDS = [
  'name',
  'stationId',
  'groupId',
  'rateMode',
  'tiers',
  'rateCentsPerHour',
  'billingIncrementMinutes',
  'minimumMinutes',
  'freeMinutes',
  'minimumChargeCents',
  'roundingMode',
  'roundingIncrementCents',
  'daysOfWeek',
  'startTime',
  'endTime',
  'validFrom',
  'validTo',
  'priority',
];
const KNOWN_PACKAGE_FIELDS = [
  'name',
  'sortOrder',
  'durationMinutes',
  'priceCents',
  'stationIds',
  'groupId',
  'daysOfWeek',
  'startTime',
  'endTime',
  'validFrom',
  'validTo',
];

/** Server issues that no visible field claims (so they still get shown). */
function unclaimedIssues(err: unknown, known: string[]): string[] {
  if (!(err instanceof ApiError)) return err ? [String((err as Error)?.message ?? err)] : [];
  if (Array.isArray(err.details)) {
    const issues = err.details as { path: string; message: string }[];
    const unclaimed = issues.filter(
      (i) => !known.some((f) => i.path === f || i.path.endsWith(`.${f}`)),
    );
    return unclaimed.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message));
  }
  if (typeof err.details === 'object' && err.details && (err.details as { field?: string }).field)
    return [];
  return [err.message];
}

/** Scrolls the first invalid field of the dialog into view and focuses it. */
function focusFirstInvalid() {
  window.requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>('.dialog [aria-invalid="true"]');
    el?.scrollIntoView({ block: 'center' });
    el?.focus();
  });
}

// ─── Rule dialog ───────────────────────────────────────────────────────────────
type RuleTarget = 'all' | 'group' | 'station';

interface RuleForm {
  name: string;
  /** 0.44.0: what the rule prices: every PC, one group, or one PC. */
  target: RuleTarget;
  stationId: string;
  groupId: string;
  /** 0.44.0: flat hourly rate, or the ladder of absolute price points. */
  rateMode: 'flat' | 'ladder';
  tiers: { upToMinutes: string; price: string }[];
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  rate: string;
  billingIncrementMinutes: string;
  minimumMinutes: string;
  /** 0.36.0: "up to N minutes free". */
  freeMinutes: string;
  minimumCharge: string;
  roundingMode: 'up' | 'down' | 'nearest';
  roundingIncrementCents: string;
  isHappyHour: boolean;
  priority: string;
  isActive: boolean;
  validFrom: string;
  validTo: string;
}

/** Collapsible group for rarely-needed settings (rounding, minimums, validity, priority…). */
function AdvancedSection({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="span-2 adv">
      <button type="button" className="adv__toggle" aria-expanded={open} onClick={onToggle}>
        <ChevronDown
          size={16}
          className={open ? 'adv__chev adv__chev--open' : 'adv__chev'}
          aria-hidden
        />
        <span className="adv__title">{t('pricing.advanced')}</span>
        <span className="adv__hint muted">{t('pricing.advancedHint')}</span>
      </button>
      {open && <div className="grid grid--2 adv__body">{children}</div>}
    </div>
  );
}

/** Fields that live under "Advanced" in the rule dialog. */
const RULE_ADVANCED_FIELDS = [
  'billingIncrementMinutes',
  'minimumMinutes',
  'minimumChargeCents',
  'roundingMode',
  'roundingIncrementCents',
  'validFrom',
  'validTo',
  'priority',
];
/** True when an advanced rule setting differs from the default, so the section starts open. */
function ruleHasAdvanced(f: RuleForm) {
  const minCharge = f.minimumCharge.trim();
  return (
    f.billingIncrementMinutes !== '1' ||
    f.minimumMinutes !== '0' ||
    (minCharge !== '' && minCharge !== '0' && minCharge !== '0.00' && minCharge !== '0,00') ||
    f.roundingMode !== 'up' ||
    f.roundingIncrementCents !== '1' ||
    f.priority !== '0' ||
    f.validFrom !== '' ||
    f.validTo !== '' ||
    f.isHappyHour
  );
}

/** Fields that live under "Advanced" in the package dialog. */
const PACKAGE_ADVANCED_FIELDS = [
  'sortOrder',
  'daysOfWeek',
  'startTime',
  'endTime',
  'validFrom',
  'validTo',
];
function packageHasAdvanced(f: PackageForm) {
  return (
    f.sortOrder !== '0' ||
    f.daysOfWeek.length !== 7 ||
    f.startTime !== '' ||
    f.endTime !== '' ||
    f.validFrom !== '' ||
    f.validTo !== '' ||
    f.isPromotional
  );
}

function RuleDialog({
  rule,
  stations,
  groups,
  onClose,
  onSaved,
}: {
  rule: PricingRuleSummary | null;
  stations: StationSummary[];
  groups: StationGroupSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState<RuleForm>({
    name: rule?.name ?? '',
    target: rule?.stationId ? 'station' : rule?.groupId ? 'group' : 'all',
    stationId: rule?.stationId ?? '',
    groupId: rule?.groupId ?? '',
    rateMode: rule?.rateMode ?? 'flat',
    tiers: rule?.tiers.map((x) => ({
      upToMinutes: String(x.upToMinutes),
      price: centsToInput(x.priceCents),
    })) ?? [
      { upToMinutes: '6', price: '0.10' },
      { upToMinutes: '15', price: '0.25' },
      { upToMinutes: '30', price: '0.45' },
      { upToMinutes: '60', price: '0.80' },
    ],
    daysOfWeek: rule?.daysOfWeek ?? ALL_DAYS,
    startTime: rule?.startTime ?? '',
    endTime: rule?.endTime ?? '',
    rate: rule ? centsToInput(rule.rateCentsPerHour) : '',
    billingIncrementMinutes: String(rule?.billingIncrementMinutes ?? 1),
    minimumMinutes: String(rule?.minimumMinutes ?? 0),
    freeMinutes: String(rule?.freeMinutes ?? 0),
    minimumCharge: centsToInput(rule?.minimumChargeCents ?? 0),
    roundingMode: rule?.roundingMode ?? 'up',
    roundingIncrementCents: String(rule?.roundingIncrementCents ?? 1),
    isHappyHour: rule?.isHappyHour ?? false,
    priority: String(rule?.priority ?? 0),
    isActive: rule?.isActive ?? true,
    validFrom: rule?.validFrom ?? '',
    validTo: rule?.validTo ?? '',
  });
  const set = <K extends keyof RuleForm>(key: K, value: RuleForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const rateCents = parseMoneyInput(form.rate);
  const minimumCents = form.minimumCharge.trim() ? parseMoneyInput(form.minimumCharge) : 0;
  // The ladder: parse the rows; every minute must ascend, every price must not decrease.
  const parsedTiers = form.tiers.map((x) => ({
    upToMinutes: toInt(x.upToMinutes),
    priceCents: parseMoneyInput(x.price),
  }));

  // Local validation (mirrors the server schema) — shown after the first Save attempt.
  const local: Issues = {};
  if (!form.name.trim()) local.name = t('common.required');
  if (rateCents === null || rateCents < 0) local.rateCentsPerHour = t('pricing.errors.money');
  if (minimumCents === null || minimumCents < 0)
    local.minimumChargeCents = t('pricing.errors.money');
  if (!inRange(toInt(form.billingIncrementMinutes), 1, 120))
    local.billingIncrementMinutes = t('pricing.errors.range', { min: 1, max: 120 });
  if (!inRange(toInt(form.minimumMinutes), 0, 600))
    local.minimumMinutes = t('pricing.errors.range', { min: 0, max: 600 });
  if (!inRange(toInt(form.freeMinutes), 0, 60))
    local.freeMinutes = t('pricing.errors.range', { min: 0, max: 60 });
  if (!inRange(toInt(form.roundingIncrementCents), 1, 1000))
    local.roundingIncrementCents = t('pricing.errors.range', { min: 1, max: 1000 });
  if (!inRange(toInt(form.priority), -100, 100))
    local.priority = t('pricing.errors.range', { min: -100, max: 100 });
  if (form.daysOfWeek.length === 0) local.daysOfWeek = t('pricing.errors.days');
  if ((form.startTime === '') !== (form.endTime === '')) {
    local[form.startTime === '' ? 'startTime' : 'endTime'] = t('pricing.errors.timeWindow');
  }
  if (form.validFrom && form.validTo && form.validTo < form.validFrom)
    local.validTo = t('pricing.errors.validRange');
  if (form.target === 'group' && !form.groupId) local.groupId = t('pricing.errors.group');
  if (form.target === 'station' && !form.stationId) local.stationId = t('pricing.errors.station');
  if (form.rateMode === 'ladder') {
    if (parsedTiers.length === 0) local.tiers = t('pricing.errors.tiersEmpty');
    for (const x of parsedTiers) {
      if (!Number.isInteger(x.upToMinutes) || x.upToMinutes < 1 || x.upToMinutes > 1440)
        local.tiers = t('pricing.errors.tiersMinutes');
      else if (x.priceCents === null || x.priceCents < 0) local.tiers = t('pricing.errors.money');
    }
    if (!local.tiers) {
      for (let i = 1; i < parsedTiers.length; i++) {
        const prev = parsedTiers[i - 1]!;
        const cur = parsedTiers[i]!;
        if (cur.upToMinutes <= prev.upToMinutes || (cur.priceCents ?? 0) < (prev.priceCents ?? 0))
          local.tiers = t('pricing.errors.tiersOrder');
      }
    }
  }
  const issue = (field: string) =>
    (attempted ? local[field] : undefined) ?? fieldError(error, field);
  // Advanced settings stay folded unless non-default or invalid.
  const [advOpen, setAdvOpen] = useState(() => ruleHasAdvanced(form));
  const advancedOpen = advOpen || RULE_ADVANCED_FIELDS.some((f) => issue(f));
  const hasLocalIssues = Object.keys(local).length > 0;
  const unclaimed = unclaimedIssues(error, KNOWN_RULE_FIELDS);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        stationId: form.target === 'station' ? form.stationId || null : null,
        groupId: form.target === 'group' ? form.groupId || null : null,
        rateMode: form.rateMode,
        tiers:
          form.rateMode === 'ladder'
            ? parsedTiers.map((x) => ({
                upToMinutes: x.upToMinutes,
                priceCents: x.priceCents ?? 0,
              }))
            : [],
        daysOfWeek: form.daysOfWeek,
        startTime: form.startTime || null,
        endTime: form.endTime || null,
        rateCentsPerHour: rateCents,
        billingIncrementMinutes: toInt(form.billingIncrementMinutes),
        minimumMinutes: toInt(form.minimumMinutes),
        freeMinutes: toInt(form.freeMinutes),
        minimumChargeCents: minimumCents,
        roundingMode: form.roundingMode,
        roundingIncrementCents: toInt(form.roundingIncrementCents),
        isHappyHour: form.isHappyHour,
        priority: toInt(form.priority),
        isActive: form.isActive,
        validFrom: form.validFrom || null,
        validTo: form.validTo || null,
      };
      return rule
        ? api<PricingRuleSummary>(`/pricing/rules/${rule.id}`, { method: 'PATCH', body })
        : api<PricingRuleSummary>('/pricing/rules', { method: 'POST', body });
    },
    onSuccess: onSaved,
    onError: (err) => {
      setError(err);
      focusFirstInvalid();
    },
  });
  const submit = () => {
    setAttempted(true);
    setError(null);
    if (hasLocalIssues) {
      focusFirstInvalid();
      return;
    }
    save.mutate();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={rule ? t('pricing.editRule') : t('pricing.addRule')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      {attempted && hasLocalIssues && <Alert tone="danger">{t('pricing.errors.fixFields')}</Alert>}
      {unclaimed.length > 0 && (
        <Alert tone="danger">
          {unclaimed.length === 1 ? (
            unclaimed[0]
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {unclaimed.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <form
        className="grid grid--2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t('pricing.name')} error={issue('name')}>
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              autoFocus
              value={form.name}
              maxLength={80}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
        <Field
          label={t('pricing.appliesTo')}
          className="span-2"
          error={issue('stationId') ?? issue('groupId')}
        >
          {() => (
            <div className="stack" style={{ gap: 8 }}>
              <div className="chips" role="radiogroup" aria-label={t('pricing.appliesTo')}>
                {(['all', 'group', 'station'] as const).map((target) => (
                  <button
                    key={target}
                    type="button"
                    className="chip"
                    role="radio"
                    aria-checked={form.target === target}
                    aria-pressed={form.target === target}
                    onClick={() => set('target', target)}
                  >
                    {t(`pricing.applies.${target}`)}
                  </button>
                ))}
              </div>
              {form.target === 'group' && (
                <Select
                  aria-label={t('pricing.applies.group')}
                  value={form.groupId}
                  onChange={(e) => set('groupId', e.target.value)}
                >
                  <option value="">{t('pricing.selectGroup')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              )}
              {form.target === 'station' && (
                <Select
                  aria-label={t('pricing.station')}
                  value={form.stationId}
                  onChange={(e) => set('stationId', e.target.value)}
                >
                  <option value="">{t('pricing.selectStation')}</option>
                  {stations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          )}
        </Field>
        <Field label={t('pricing.rateMode')} className="span-2" error={issue('rateMode')}>
          {() => (
            <div className="chips" role="radiogroup" aria-label={t('pricing.rateMode')}>
              {(['flat', 'ladder'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className="chip"
                  role="radio"
                  aria-checked={form.rateMode === mode}
                  aria-pressed={form.rateMode === mode}
                  onClick={() => set('rateMode', mode)}
                >
                  {t(`pricing.rateModes.${mode}`)}
                </button>
              ))}
            </div>
          )}
        </Field>
        {form.rateMode === 'ladder' && (
          <div className="span-2 ladder" data-testid="ladder-editor">
            <Field
              label={t('pricing.ladderTitle')}
              hint={t('pricing.ladderHint')}
              error={issue('tiers')}
            >
              {() => (
                <div className="ladder__body">
                  {form.tiers.map((tier, i) => (
                    <div className="ladder__row" key={i}>
                      <span className="faint ladder__upto">{t('pricing.ladderUpTo')}</span>
                      <Input
                        type="number"
                        min={1}
                        max={1440}
                        aria-label={t('pricing.ladderMinutes')}
                        value={tier.upToMinutes}
                        onChange={(e) =>
                          set(
                            'tiers',
                            form.tiers.map((x, j) =>
                              j === i ? { ...x, upToMinutes: e.target.value } : x,
                            ),
                          )
                        }
                      />
                      <span className="faint">{t('pricing.ladderMinutesSuffix')} →</span>
                      <Input
                        inputMode="decimal"
                        placeholder="0.10"
                        aria-label={t('pricing.ladderPrice')}
                        value={tier.price}
                        onChange={(e) =>
                          set(
                            'tiers',
                            form.tiers.map((x, j) =>
                              j === i ? { ...x, price: e.target.value } : x,
                            ),
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t('pricing.ladderRemove')}
                        onClick={() =>
                          set(
                            'tiers',
                            form.tiers.filter((_, j) => j !== i),
                          )
                        }
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  ))}
                  <div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => set('tiers', [...form.tiers, { upToMinutes: '', price: '' }])}
                    >
                      <Plus size={14} /> {t('pricing.ladderAdd')}
                    </Button>
                  </div>
                  <p className="ladder__preview" data-testid="ladder-preview">
                    {parsedTiers.every(
                      (x) =>
                        Number.isInteger(x.upToMinutes) &&
                        x.upToMinutes > 0 &&
                        x.priceCents !== null &&
                        x.priceCents >= 0,
                    ) && parsedTiers.length > 0
                      ? `${parsedTiers
                          .map((x) => `${x.upToMinutes}′ → ${formatMoney(x.priceCents ?? 0)}`)
                          .join('  ·  ')}${
                          rateCents !== null && rateCents > 0
                            ? `  ·  ${t('pricing.ladderPast', { rate: formatMoney(rateCents) })}`
                            : ''
                        }`
                      : t('pricing.ladderIncomplete')}
                  </p>
                </div>
              )}
            </Field>
          </div>
        )}
        <Field
          label={form.rateMode === 'ladder' ? t('pricing.rateAfter') : t('pricing.rate')}
          hint={form.rateMode === 'ladder' ? t('pricing.rateAfterHint') : t('pricing.rateHint')}
          error={issue('rateCentsPerHour')}
        >
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv || (form.rate !== '' && rateCents === null)}
              inputMode="decimal"
              placeholder="1.50"
              value={form.rate}
              onChange={(e) => set('rate', e.target.value)}
            />
          )}
        </Field>
        <div className="stack" style={{ justifyContent: 'flex-end' }}>
          <Switch
            checked={form.isActive}
            onChange={(v) => set('isActive', v)}
            label={t('pricing.active')}
          />
        </div>
        {/* 0.36.0: next to the price on purpose — "up to 3 minutes free" is part of the price. */}
        <Field
          label={t('pricing.freeMinutes')}
          hint={t('pricing.freeMinutesHint')}
          error={issue('freeMinutes')}
          className="span-2"
        >
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              type="number"
              min={0}
              max={60}
              style={{ maxWidth: 160 }}
              value={form.freeMinutes}
              onChange={(e) => set('freeMinutes', e.target.value)}
              data-testid="rule-free-minutes"
            />
          )}
        </Field>
        <Field label={t('pricing.days')} className="span-2" error={issue('daysOfWeek')}>
          {() => <DayPicker value={form.daysOfWeek} onChange={(d) => set('daysOfWeek', d)} />}
        </Field>
        <Field
          label={`${t('pricing.timeWindow')} · ${t('pricing.from')}`}
          hint={t('pricing.timeWindowHint')}
          optional
          error={issue('startTime')}
        >
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              type="time"
              value={form.startTime}
              onChange={(e) => set('startTime', e.target.value)}
            />
          )}
        </Field>
        <Field
          label={`${t('pricing.timeWindow')} · ${t('pricing.to')}`}
          optional
          error={issue('endTime')}
        >
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              type="time"
              value={form.endTime}
              onChange={(e) => set('endTime', e.target.value)}
            />
          )}
        </Field>
        <AdvancedSection open={advancedOpen} onToggle={() => setAdvOpen(!advancedOpen)}>
          <Field
            label={t('pricing.increment')}
            hint={t('pricing.incrementHint')}
            error={issue('billingIncrementMinutes')}
          >
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="number"
                min={1}
                max={120}
                value={form.billingIncrementMinutes}
                onChange={(e) => set('billingIncrementMinutes', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.minimumMinutes')} error={issue('minimumMinutes')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="number"
                min={0}
                max={600}
                value={form.minimumMinutes}
                onChange={(e) => set('minimumMinutes', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.minimumCharge')} error={issue('minimumChargeCents')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                inputMode="decimal"
                value={form.minimumCharge}
                onChange={(e) => set('minimumCharge', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.rounding')} error={issue('roundingMode')}>
            {(id) => (
              <Select
                id={id}
                value={form.roundingMode}
                onChange={(e) => set('roundingMode', e.target.value as RuleForm['roundingMode'])}
              >
                {(['up', 'down', 'nearest'] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`pricing.roundingModes.${m}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('pricing.roundingIncrement')} error={issue('roundingIncrementCents')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="number"
                min={1}
                max={1000}
                value={form.roundingIncrementCents}
                onChange={(e) => set('roundingIncrementCents', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.validFrom')} optional error={issue('validFrom')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="date"
                value={form.validFrom}
                onChange={(e) => set('validFrom', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.validTo')} optional error={issue('validTo')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="date"
                value={form.validTo}
                onChange={(e) => set('validTo', e.target.value)}
              />
            )}
          </Field>
          <Field
            label={t('pricing.priority')}
            hint={t('pricing.priorityHint')}
            error={issue('priority')}
          >
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="number"
                min={-100}
                max={100}
                value={form.priority}
                onChange={(e) => set('priority', e.target.value)}
              />
            )}
          </Field>
          <div className="stack" style={{ justifyContent: 'flex-end' }}>
            <Switch
              checked={form.isHappyHour}
              onChange={(v) => set('isHappyHour', v)}
              label={
                <>
                  <Clock size={14} /> {t('pricing.happyHour')}
                </>
              }
            />
          </div>
        </AdvancedSection>
        {/* Enter in any field submits (the footer button lives outside the form). */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

// ─── Package dialog ────────────────────────────────────────────────────────────
type PackageTarget = 'all' | 'group' | 'stations';

interface PackageForm {
  name: string;
  durationMinutes: string;
  price: string;
  target: PackageTarget;
  groupId: string;
  stationIds: string[] | null;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  isPromotional: boolean;
  validFrom: string;
  validTo: string;
  isActive: boolean;
  sortOrder: string;
}

function PackageDialog({
  pkg,
  stations,
  groups,
  onClose,
  onSaved,
}: {
  pkg: GamingPackageSummary | null;
  stations: StationSummary[];
  groups: StationGroupSummary[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState<PackageForm>({
    name: pkg?.name ?? '',
    durationMinutes: String(pkg?.durationMinutes ?? 60),
    price: pkg ? centsToInput(pkg.priceCents) : '',
    target: pkg?.groupId ? 'group' : pkg?.stationIds?.length ? 'stations' : 'all',
    groupId: pkg?.groupId ?? '',
    stationIds: pkg?.stationIds ?? null,
    daysOfWeek: pkg?.daysOfWeek ?? ALL_DAYS,
    startTime: pkg?.startTime ?? '',
    endTime: pkg?.endTime ?? '',
    isPromotional: pkg?.isPromotional ?? false,
    validFrom: pkg?.validFrom ?? '',
    validTo: pkg?.validTo ?? '',
    isActive: pkg?.isActive ?? true,
    sortOrder: String(pkg?.sortOrder ?? 0),
  });
  const set = <K extends keyof PackageForm>(key: K, value: PackageForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const [error, setError] = useState<unknown>(null);
  const [attempted, setAttempted] = useState(false);
  const priceCents = parseMoneyInput(form.price);

  const local: Issues = {};
  if (!form.name.trim()) local.name = t('common.required');
  if (priceCents === null || priceCents < 0) local.priceCents = t('pricing.errors.money');
  if (!inRange(toInt(form.durationMinutes), 1, 1440))
    local.durationMinutes = t('pricing.errors.range', { min: 1, max: 1440 });
  if (!inRange(toInt(form.sortOrder), 0, 1000))
    local.sortOrder = t('pricing.errors.range', { min: 0, max: 1000 });
  if (form.target === 'group' && !form.groupId) local.groupId = t('pricing.errors.group');
  if (form.daysOfWeek.length === 0) local.daysOfWeek = t('pricing.errors.days');
  if ((form.startTime === '') !== (form.endTime === '')) {
    local[form.startTime === '' ? 'startTime' : 'endTime'] = t('pricing.errors.timeWindow');
  }
  if (form.validFrom && form.validTo && form.validTo < form.validFrom)
    local.validTo = t('pricing.errors.validRange');
  const issue = (field: string) =>
    (attempted ? local[field] : undefined) ?? fieldError(error, field);
  // Advanced settings stay folded unless non-default or invalid.
  const [advOpen, setAdvOpen] = useState(() => packageHasAdvanced(form));
  const advancedOpen = advOpen || PACKAGE_ADVANCED_FIELDS.some((f) => issue(f));
  const hasLocalIssues = Object.keys(local).length > 0;
  const unclaimed = unclaimedIssues(error, KNOWN_PACKAGE_FIELDS);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        durationMinutes: toInt(form.durationMinutes),
        priceCents,
        stationIds:
          form.target === 'stations' && form.stationIds && form.stationIds.length > 0
            ? form.stationIds
            : null,
        groupId: form.target === 'group' ? form.groupId || null : null,
        daysOfWeek: form.daysOfWeek,
        startTime: form.startTime || null,
        endTime: form.endTime || null,
        isPromotional: form.isPromotional,
        validFrom: form.validFrom || null,
        validTo: form.validTo || null,
        isActive: form.isActive,
        sortOrder: toInt(form.sortOrder),
      };
      return pkg
        ? api<GamingPackageSummary>(`/pricing/packages/${pkg.id}`, { method: 'PATCH', body })
        : api<GamingPackageSummary>('/pricing/packages', { method: 'POST', body });
    },
    onSuccess: onSaved,
    onError: (err) => {
      setError(err);
      focusFirstInvalid();
    },
  });
  const submit = () => {
    setAttempted(true);
    setError(null);
    if (hasLocalIssues) {
      focusFirstInvalid();
      return;
    }
    save.mutate();
  };
  const toggleStation = (id: string) => {
    const current = form.stationIds ?? [];
    set('stationIds', current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={pkg ? t('pricing.editPackage') : t('pricing.addPackage')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      {attempted && hasLocalIssues && <Alert tone="danger">{t('pricing.errors.fixFields')}</Alert>}
      {unclaimed.length > 0 && (
        <Alert tone="danger">
          {unclaimed.length === 1 ? (
            unclaimed[0]
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {unclaimed.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <form
        className="grid grid--2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t('pricing.name')} error={issue('name')}>
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              autoFocus
              value={form.name}
              maxLength={80}
              onChange={(e) => set('name', e.target.value)}
            />
          )}
        </Field>
        <Field label={t('pricing.duration')} error={issue('durationMinutes')}>
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv}
              type="number"
              min={1}
              max={1440}
              value={form.durationMinutes}
              onChange={(e) => set('durationMinutes', e.target.value)}
            />
          )}
        </Field>
        <Field label={t('pricing.price')} hint={t('pricing.rateHint')} error={issue('priceCents')}>
          {(id, inv) => (
            <Input
              id={id}
              aria-invalid={inv || (form.price !== '' && priceCents === null)}
              inputMode="decimal"
              placeholder="5.00"
              value={form.price}
              onChange={(e) => set('price', e.target.value)}
            />
          )}
        </Field>
        <div className="stack" style={{ justifyContent: 'flex-end' }}>
          <Switch
            checked={form.isActive}
            onChange={(v) => set('isActive', v)}
            label={t('pricing.active')}
          />
        </div>
        <Field
          label={t('pricing.appliesTo')}
          className="span-2"
          error={issue('groupId') ?? issue('stationIds')}
        >
          {() => (
            <div className="stack" style={{ gap: 8 }}>
              <div className="chips" role="radiogroup" aria-label={t('pricing.appliesTo')}>
                {(['all', 'group', 'stations'] as const).map((target) => (
                  <button
                    key={target}
                    type="button"
                    className="chip"
                    role="radio"
                    aria-checked={form.target === target}
                    aria-pressed={form.target === target}
                    onClick={() => set('target', target)}
                  >
                    {t(`pricing.applies.${target === 'stations' ? 'stationPlural' : target}`)}
                  </button>
                ))}
              </div>
              {form.target === 'group' && (
                <Select
                  aria-label={t('pricing.applies.group')}
                  value={form.groupId}
                  onChange={(e) => set('groupId', e.target.value)}
                >
                  <option value="">{t('pricing.selectGroup')}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </Select>
              )}
              {form.target === 'stations' && (
                <div className="chips" aria-label={t('pricing.stations')}>
                  {stations.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="chip"
                      aria-pressed={form.stationIds?.includes(s.id) ?? false}
                      onClick={() => toggleStation(s.id)}
                    >
                      {s.code}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </Field>
        <AdvancedSection open={advancedOpen} onToggle={() => setAdvOpen(!advancedOpen)}>
          <Field label={t('pricing.sortOrder')} error={issue('sortOrder')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="number"
                min={0}
                max={1000}
                value={form.sortOrder}
                onChange={(e) => set('sortOrder', e.target.value)}
              />
            )}
          </Field>
          <div />
          <Field label={t('pricing.days')} className="span-2" error={issue('daysOfWeek')}>
            {() => <DayPicker value={form.daysOfWeek} onChange={(d) => set('daysOfWeek', d)} />}
          </Field>
          <Field
            label={`${t('pricing.timeWindow')} · ${t('pricing.from')}`}
            hint={t('pricing.timeWindowHint')}
            optional
            error={issue('startTime')}
          >
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="time"
                value={form.startTime}
                onChange={(e) => set('startTime', e.target.value)}
              />
            )}
          </Field>
          <Field
            label={`${t('pricing.timeWindow')} · ${t('pricing.to')}`}
            optional
            error={issue('endTime')}
          >
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="time"
                value={form.endTime}
                onChange={(e) => set('endTime', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.validFrom')} optional error={issue('validFrom')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="date"
                value={form.validFrom}
                onChange={(e) => set('validFrom', e.target.value)}
              />
            )}
          </Field>
          <Field label={t('pricing.validTo')} optional error={issue('validTo')}>
            {(id, inv) => (
              <Input
                id={id}
                aria-invalid={inv}
                type="date"
                value={form.validTo}
                onChange={(e) => set('validTo', e.target.value)}
              />
            )}
          </Field>
          <div className="stack span-2">
            <Switch
              checked={form.isPromotional}
              onChange={(v) => set('isPromotional', v)}
              label={
                <>
                  <Tag size={14} /> {t('pricing.promotional')}
                </>
              }
            />
          </div>
        </AdvancedSection>
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}
