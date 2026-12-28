import { useQueries, useQuery } from '@tanstack/react-query';
import {
  PERMISSIONS,
  type CustomerSummary,
  type DebtCustomerGroup,
  type DebtReminderSettings,
} from '@likapcs/shared';
import { useI18n } from '../../i18n';
import { api } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { CustomerPicker } from '../customers/CustomerPicker';
import { Button, Card, Field, Input, Select, Switch } from '../ui/primitives';

export function DebtReminderSettingsCard({
  value: c,
  onChange,
  disabled,
}: {
  value: DebtReminderSettings;
  onChange: (c: DebtReminderSettings) => void;
  disabled: boolean;
}) {
  const { language } = useI18n();
  const sq = language === 'sq';
  const { can } = useAuth();
  const customers = useQuery({
    queryKey: ['debts', 'by-customer', ''],
    queryFn: () => api<DebtCustomerGroup[]>('/debts/by-customer'),
    enabled: can(PERMISSIONS.CUSTOMERS_VIEW),
  });
  const selectedDetails = useQueries({
    queries: c.customerIds.map((id) => ({
      queryKey: ['customers', 'reminder-setting', id],
      queryFn: () => api<CustomerSummary>(`/customers/${id}`),
      enabled:
        can(PERMISSIONS.CUSTOMERS_VIEW) &&
        customers.isSuccess &&
        !customers.data.some((customer) => customer.customerId === id),
      staleTime: 60_000,
    })),
  });
  const set = (patch: Partial<DebtReminderSettings>) => onChange({ ...c, ...patch });
  const label = (al: string, en: string) => (sq ? al : en);
  const toggle = (
    key:
      | 'stations'
      | 'pos'
      | 'showOverdue'
      | 'showName'
      | 'showAmount'
      | 'showDue'
      | 'motion'
      | 'pauseOnHover'
      | 'showDate'
      | 'showCode'
      | 'showCount'
      | 'unlimitedDays',
    al: string,
    en: string,
  ) => (
    <Switch
      checked={c[key]}
      onChange={(v) => set({ [key]: v })}
      disabled={disabled}
      label={label(al, en)}
    />
  );
  const ordered = c.customerIds.map(
    (id, index) =>
      customers.data?.find((x) => x.customerId === id) ?? {
        customerId: id,
        name:
          selectedDetails[index]?.data?.name ??
          label('Klient i padisponueshëm', 'Customer unavailable'),
      },
  );
  return (
    <Card
      title={label('Kujtesa e borxheve', 'Debt reminders')}
      subtitle={label(
        'Vetëm stafi me leje për klientët i sheh njoftimet. Shuma është gjithsej për klientin; afati është më i afërti.',
        'Only staff with customer permission see reminders. Amount is the customer total; date is the earliest due date.',
      )}
    >
      <div className="form-grid">
        <div className="span-2">{toggle('stations', 'Shfaq te seancat', 'Show on stations')}</div>
        <div className="span-2">{toggle('pos', 'Shfaq te POS', 'Show on POS')}</div>
        <div className="span-2">
          <Switch
            checked={c.cash ?? c.pos}
            disabled={disabled}
            onChange={(v) => set({ cash: v })}
            label={label('Shfaq te arka e parave', 'Show on cash register')}
          />
        </div>
        <Field label={label('Filtro sipas afatit', 'Filter by due date')}>
          {(id) => (
            <Select
              id={id}
              value={c.debtFilter}
              disabled={disabled}
              onChange={(e) => {
                const debtFilter = e.target.value as DebtReminderSettings['debtFilter'];
                set({ debtFilter, ...(debtFilter === 'overdue' ? { showOverdue: true } : {}) });
              }}
            >
              <option value="all">{label('Të gjitha', 'All')}</option>
              <option value="overdue">{label('Vetëm të vonuara', 'Overdue only')}</option>
              <option value="today">{label('Afati sot', 'Due today')}</option>
              <option value="upcoming">{label('Afati në të ardhmen', 'Upcoming')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Shuma minimale (qindarka)', 'Minimum balance (cents)')}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={100000000}
              value={c.minDebtCents}
              disabled={disabled}
              onChange={(e) => set({ minDebtCents: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field
          label={label('Maksimumi i klientëve (0 = të gjithë)', 'Maximum customers (0 = all)')}
        >
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={500}
              value={c.maxItems}
              disabled={disabled}
              onChange={(e) => set({ maxItems: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field
          label={label(
            'Ditët maksimale të vonesës (0 = të gjitha)',
            'Maximum overdue days (0 = all)',
          )}
        >
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={3650}
              value={c.maxOverdueDays}
              disabled={disabled}
              onChange={(e) => set({ maxOverdueDays: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label={label('Përditëso çdo (sekonda)', 'Refresh every (seconds)')}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={10}
              max={300}
              value={c.refreshSeconds}
              disabled={disabled}
              onChange={(e) => set({ refreshSeconds: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label={label('Drejtimi i lëvizjes', 'Scroll direction')}>
          {(id) => (
            <Select
              id={id}
              value={c.direction}
              disabled={disabled}
              onChange={(e) =>
                set({ direction: e.target.value as DebtReminderSettings['direction'] })
              }
            >
              <option value="right">{label('Majtas → djathtas', 'Left → right')}</option>
              <option value="left">{label('Djathtas → majtas', 'Right → left')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Stili i shiritit', 'Strip style')}>
          {(id) => (
            <Select
              id={id}
              value={c.style}
              disabled={disabled}
              onChange={(e) => set({ style: e.target.value as DebtReminderSettings['style'] })}
            >
              <option value="outline">{label('Me kornizë', 'Outline')}</option>
              <option value="subtle">{label('I butë', 'Subtle')}</option>
              <option value="transparent">{label('Transparent', 'Transparent')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Trashësia e tekstit', 'Text weight')}>
          {(id) => (
            <Select
              id={id}
              value={c.textWeight}
              disabled={disabled}
              onChange={(e) =>
                set({ textWeight: e.target.value as DebtReminderSettings['textWeight'] })
              }
            >
              <option value="normal">{label('Normale', 'Normal')}</option>
              <option value="bold">{label('E trashë', 'Bold')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Ndarësi i të dhënave', 'Field separator')}>
          {(id) => (
            <Select
              id={id}
              value={c.separator}
              disabled={disabled}
              onChange={(e) =>
                set({ separator: e.target.value as DebtReminderSettings['separator'] })
              }
            >
              <option value="dot">•</option>
              <option value="line">|</option>
              <option value="space">{label('Hapësirë', 'Space')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Klientët', 'Customers')}>
          {(id) => (
            <Select
              id={id}
              value={c.scope}
              disabled={disabled}
              onChange={(e) => set({ scope: e.target.value as DebtReminderSettings['scope'] })}
            >
              <option value="all">{label('Të gjithë me borxh', 'All with debt')}</option>
              <option value="selected">{label('Vetëm të zgjedhurit', 'Selected only')}</option>
              <option value="except">{label('Përveç të zgjedhurve', 'Except selected')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Renditja', 'Order')}>
          {(id) => (
            <Select
              id={id}
              value={c.order}
              disabled={disabled}
              onChange={(e) => set({ order: e.target.value as DebtReminderSettings['order'] })}
            >
              <option value="due">{label('Afati më i afërt', 'Nearest due date')}</option>
              <option value="due_latest">{label('Afati më i largët', 'Latest due date')}</option>
              <option value="amount">{label('Borxhi më i madh', 'Largest balance')}</option>
              <option value="amount_low">{label('Borxhi më i vogël', 'Smallest balance')}</option>
              <option value="name">{label('Emri A–Z', 'Name A–Z')}</option>
              <option value="name_desc">{label('Emri Z–A', 'Name Z–A')}</option>
              <option value="manual">{label('Renditja ime', 'My order')}</option>
            </Select>
          )}
        </Field>
        <Field label={label('Shfaq deri në ditë para afatit', 'Show up to days before due')}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={365}
              value={c.daysBefore}
              disabled={disabled}
              onChange={(e) => set({ daysBefore: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label={label('Kohëzgjatja minimale (sekonda)', 'Minimum cycle duration (seconds)')}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={10}
              max={180}
              value={c.speed}
              disabled={disabled}
              onChange={(e) => set({ speed: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label={label('Madhësia e tekstit (px)', 'Text size (px)')}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={12}
              max={24}
              value={c.fontSize}
              disabled={disabled}
              onChange={(e) => set({ fontSize: Number(e.target.value) })}
            />
          )}
        </Field>
        <Field label={label('Ngjyra', 'Colour')}>
          {(id) => (
            <Select
              id={id}
              value={c.color}
              disabled={disabled}
              onChange={(e) => set({ color: e.target.value as DebtReminderSettings['color'] })}
            >
              <option value="auto">{label('Sipas afatit', 'By urgency')}</option>
              <option value="blue">{label('Blu', 'Blue')}</option>
              <option value="neutral">{label('Neutrale', 'Neutral')}</option>
              <option value="custom">{label('Ngjyra ime', 'Custom colour')}</option>
            </Select>
          )}
        </Field>
        {c.color === 'custom' && (
          <Field label={label('Zgjidh ngjyrën', 'Choose colour')}>
            {(id) => (
              <Input
                id={id}
                type="color"
                value={c.customColor}
                disabled={disabled}
                onChange={(e) => set({ customColor: e.target.value })}
              />
            )}
          </Field>
        )}
        <div className="span-2">
          {toggle('unlimitedDays', 'Mos kufizo ditët para afatit', 'No limit on days before due')}
        </div>
        <div className="span-2">
          {toggle('pauseOnHover', 'Ndalo kur miu është mbi shirit', 'Pause on hover')}
        </div>
        <div className="span-2">{toggle('showDate', 'Shfaq datën e afatit', 'Show due date')}</div>
        <div className="span-2">
          {toggle('showCode', 'Shfaq kodin e klientit', 'Show customer code')}
        </div>
        <div className="span-2">
          {toggle('showCount', 'Shfaq numrin e borxheve', 'Show number of debts')}
        </div>
        <div className="span-2">
          {toggle('showOverdue', 'Shfaq edhe borxhet me afat të kaluar', 'Include overdue debts')}
        </div>
        <div className="span-2">{toggle('showName', 'Shfaq emrin', 'Show name')}</div>
        <div className="span-2">{toggle('showAmount', 'Shfaq shumën', 'Show amount')}</div>
        <div className="span-2">{toggle('showDue', 'Shfaq afatin', 'Show due date')}</div>
        <div className="span-2">{toggle('motion', 'Lëviz shiritin', 'Animate ticker')}</div>
        <div className="span-2">
          <strong>{label('Përzgjedh dhe rendit klientët', 'Select and order customers')}</strong>
          <p className="muted">
            {label(
              'Për renditjen tënde, klientët e zgjedhur shfaqen të parët në këtë rend. Zgjedhja mund të shërbejë edhe për përjashtime.',
              'For custom order, selected customers appear first in this order. The selection can also be used to exclude customers.',
            )}
          </p>
          {customers.isError && (
            <p role="alert">
              {label('Lista e klientëve nuk u ngarkua.', 'Could not load customers.')}
            </p>
          )}
          {ordered.map((customer, i) => (
            <div
              key={customer.customerId}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}
            >
              <span>
                {i + 1}. {customer.name}
              </span>
              <Button
                size="sm"
                disabled={disabled || i === 0}
                onClick={() => {
                  const ids = [...c.customerIds];
                  const index = ids.indexOf(customer.customerId);
                  [ids[index - 1], ids[index]] = [ids[index]!, ids[index - 1]!];
                  set({ customerIds: ids });
                }}
              >
                ↑
              </Button>
              <Button
                size="sm"
                disabled={disabled}
                onClick={() =>
                  set({ customerIds: c.customerIds.filter((id) => id !== customer.customerId) })
                }
              >
                ×
              </Button>
            </div>
          ))}
          {!disabled && can(PERMISSIONS.CUSTOMERS_VIEW) && c.customerIds.length < 500 && (
            <CustomerPicker
              value={null}
              onChange={(customer) => {
                if (customer && !c.customerIds.includes(customer.id))
                  set({ customerIds: [...c.customerIds, customer.id] });
              }}
              placeholder={label('Kërko çdo klient…', 'Search any customer…')}
            />
          )}
          <Select
            aria-label={label('Shto klient me borxh', 'Add customer with debt')}
            value=""
            disabled={disabled || !customers.data || c.customerIds.length >= 500}
            onChange={(e) => {
              if (e.target.value) set({ customerIds: [...c.customerIds, e.target.value] });
            }}
          >
            <option value="">{label('Shto klient…', 'Add customer…')}</option>
            {customers.data
              ?.filter((x) => !c.customerIds.includes(x.customerId))
              .map((x) => (
                <option key={x.customerId} value={x.customerId}>
                  {x.name}
                  {x.code ? ` (${x.code})` : ''}
                </option>
              ))}
          </Select>
        </div>
      </div>
    </Card>
  );
}
