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
    key: 'stations' | 'pos' | 'showOverdue' | 'showName' | 'showAmount' | 'showDue' | 'motion',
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
        <div className="span-2">
          {toggle('pos', 'Shfaq te POS dhe arka', 'Show on POS and cash register')}
        </div>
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
              <option value="amount">{label('Borxhi më i madh', 'Largest balance')}</option>
              <option value="name">{label('Emri', 'Name')}</option>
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
            </Select>
          )}
        </Field>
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
              'Për renditjen tënde, klientët e zgjedhur shfaqen të parët në këtë rend. Te “vetëm të zgjedhurit” shfaqen vetëm këta.',
              'For custom order, selected customers appear first in this order. Selected-only limits reminders to these customers.',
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
