import type { CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  PERMISSIONS,
  debtReminderSchema,
  type DebtCustomerGroup,
  type DebtReminderSettings,
} from '@likapcs/shared';
import { useI18n } from '../../i18n';
import { useFormat } from '../../lib/format';
import { api } from '../../lib/api';
import { useAppSettings } from '../../state/app-settings';
import { useAuth } from '../../state/auth';
import { daysUntil, reminderRows } from './reminder-model';
import './debt-reminder.css';

export function DebtReminder({ page }: { page: 'stations' | 'pos' | 'cash' }) {
  const { can } = useAuth();
  const { language } = useI18n();
  const fmt = useFormat();
  const settings = useAppSettings();
  const allowed = can(PERMISSIONS.CUSTOMERS_VIEW);
  const config = useQuery({
    queryKey: ['debt-reminder-settings'],
    queryFn: async () =>
      debtReminderSchema.parse(await api<DebtReminderSettings>('/debts/reminder-settings')),
    enabled: allowed,
    refetchInterval: 60_000,
  });
  const visible = page === 'cash' ? (config.data?.cash ?? config.data?.pos) : config.data?.[page];
  const debts = useQuery({
    queryKey: ['debts', 'by-customer', ''],
    queryFn: () => api<DebtCustomerGroup[]>('/debts/by-customer'),
    enabled: allowed && !!visible,
    refetchInterval: (config.data?.refreshSeconds ?? 15) * 1000,
  });
  if (!allowed || !visible) return null;
  if (debts.isError || config.isError)
    return (
      <div role="status" className="text-danger">
        {language === 'sq'
          ? 'Kujtesa e borxheve nuk mund të përditësohet.'
          : 'Debt reminders could not be refreshed.'}
      </div>
    );
  if (!debts.data) return null;
  const c = config.data!;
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
      className={`debt-reminder debt-reminder--${c.style} ${c.pauseOnHover ? 'debt-reminder--pause' : ''}`}
      style={
        {
          fontSize: c.fontSize,
          '--reminder-custom': c.customColor,
          fontWeight: c.textWeight === 'bold' ? 600 : 400,
        } as CSSProperties
      }
      aria-label={language === 'sq' ? 'Kujtesë për borxhet' : 'Debt reminders'}
    >
      <div
        className={`debt-reminder__track ${c.motion ? `debt-reminder__track--moving debt-reminder__track--${c.direction}` : ''}`}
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
              c.showCode && row.code ? row.code : null,
              c.showCount ? `${row.count} ${language === 'sq' ? 'borxhe' : 'debts'}` : null,
              c.showAmount
                ? `${language === 'sq' ? 'Gjithsej' : 'Total'}: ${fmt.money(row.totalCents)}`
                : null,
              c.showDue
                ? `${language === 'sq' ? 'Afati më i afërt' : 'Earliest due'}: ${status}`
                : null,
              c.showDate ? row.oldestDue!.split('-').reverse().join('.') : null,
            ]
              .filter(Boolean)
              .join(c.separator === 'dot' ? ' · ' : c.separator === 'line' ? ' | ' : '   ') ||
            (language === 'sq' ? 'Borxh i hapur' : 'Open debt');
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
