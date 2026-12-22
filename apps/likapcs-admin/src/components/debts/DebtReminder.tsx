import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { PERMISSIONS, type DebtCustomerGroup, type DebtReminderSettings } from '@likapcs/shared';
import { useI18n } from '../../i18n';
import { useFormat } from '../../lib/format';
import { api } from '../../lib/api';
import { useAppSettings } from '../../state/app-settings';
import { useAuth } from '../../state/auth';
import { daysUntil, reminderRows } from './reminder-model';
import './debt-reminder.css';

export function DebtReminder({ page }: { page: 'stations' | 'pos' }) {
  const { can } = useAuth();
  const { language } = useI18n();
  const fmt = useFormat();
  const settings = useAppSettings();
  const allowed = can(PERMISSIONS.CUSTOMERS_VIEW);
  const config = useQuery({
    queryKey: ['debt-reminder-settings'],
    queryFn: () => api<DebtReminderSettings>('/debts/reminder-settings'),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  const debts = useQuery({
    queryKey: ['debts', 'by-customer', ''],
    queryFn: () => api<DebtCustomerGroup[]>('/debts/by-customer'),
    enabled: allowed && !!config.data?.[page],
    refetchInterval: 15_000,
  });
  if (!allowed || !config.data?.[page]) return null;
  if (debts.isError || config.isError)
    return (
      <div role="status" className="text-danger">
        {language === 'sq'
          ? 'Kujtesa e borxheve nuk mund të përditësohet.'
          : 'Debt reminders could not be refreshed.'}
      </div>
    );
  if (!debts.data) return null;
  const c = config.data;
  // en-CA yields an ISO date in the configured business timezone.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: settings['locale.timezone'],
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  const rows = reminderRows(debts.data, c, today);
  if (!rows.length) return null;
  return (
    <div
      className="debt-reminder"
      style={{ fontSize: c.fontSize }}
      aria-label={language === 'sq' ? 'Kujtesë për borxhet' : 'Debt reminders'}
    >
      <div
        className={`debt-reminder__track ${c.motion ? 'debt-reminder__track--moving' : ''}`}
        style={{ animationDuration: `${Math.max(c.speed, rows.length * 8)}s` }}
      >
        {rows.map((row) => {
          const days = daysUntil(row.oldestDue!, today);
          const status =
            days < 0
              ? language === 'sq'
                ? `Afati ka kaluar ${-days} ditë`
                : `${-days} days overdue`
              : days === 0
                ? language === 'sq'
                  ? 'Afati sot'
                  : 'Due today'
                : language === 'sq'
                  ? `Afati edhe ${days} ditë`
                  : `Due in ${days} days`;
          const content =
            [
              c.showName ? row.name : null,
              c.showAmount
                ? `${language === 'sq' ? 'Gjithsej' : 'Total'}: ${fmt.money(row.totalCents)}`
                : null,
              c.showDue
                ? `${language === 'sq' ? 'Afati më i afërt' : 'Earliest due'}: ${status}`
                : null,
            ]
              .filter(Boolean)
              .join(' · ') || (language === 'sq' ? 'Borxh i hapur' : 'Open debt');
          return (
            <Link
              key={row.customerId}
              className="debt-reminder__item"
              data-tone={
                c.color === 'auto' ? (days < 0 ? 'late' : days <= 3 ? 'soon' : 'normal') : c.color
              }
              to={`/debts?customer=${encodeURIComponent(row.customerId)}`}
            >
              {content}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
