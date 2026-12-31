/**
 * 0.44.0 — station groups: the managed, priced grouping of the PCs ("Fixed", "VIP", …). Replaces
 * the free-text zone. Each group has a name, a color (used on the map and in reports), an icon
 * and a sort order; a PC belongs to at most one group (picked in the station form).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Gamepad2, Lock, Plus, Star, Tag, Trash2 } from 'lucide-react';
import type { StationGroupIcon, StationGroupSummary } from '@likapcs/shared';
import { STATION_GROUP_ICONS, PERMISSIONS } from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useI18n } from '../../i18n';
import { useAuth } from '../../state/auth';
import { useToast } from '../../state/toast';
import { Button, Card, Field, Input, Select } from '../ui/primitives';

const GROUP_ICONS: Record<StationGroupIcon, typeof Tag> = {
  tag: Tag,
  vip: Crown,
  star: Star,
  lock: Lock,
  gamepad: Gamepad2,
};

const COLORS = [
  '#f59e0b', // amber — the default
  '#ef4444', // red
  '#22c55e', // green
  '#3b82f6', // blue
  '#a855f7', // purple
  '#ec4899', // pink
  '#14b8a6', // teal
  '#eab308', // yellow
];

function GroupIcon({ icon, size = 14 }: { icon: StationGroupIcon; size?: number }) {
  const Icon = GROUP_ICONS[icon] ?? Tag;
  return <Icon size={size} aria-hidden />;
}

export function StationGroupsCard() {
  const { t } = useI18n();
  const { can } = useAuth();
  const toast = useToast();
  const canManage = can(PERMISSIONS.STATIONS_MANAGE);
  const queryClient = useQueryClient();
  const groups = useQuery({
    queryKey: ['station-groups'],
    queryFn: () => api<StationGroupSummary[]>('/station-groups'),
  });
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [icon, setIcon] = useState<StationGroupIcon>('tag');
  const [sortOrder, setSortOrder] = useState('0');
  const [deleting, setDeleting] = useState<StationGroupSummary | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['station-groups'] });
    void queryClient.invalidateQueries({ queryKey: ['stations'] });
  };
  const list = groups.data ?? [];

  const create = useMutation({
    mutationFn: () =>
      api<StationGroupSummary>('/station-groups', {
        method: 'POST',
        body: {
          name: name.trim(),
          color,
          icon,
          sortOrder: Number(sortOrder) || 0,
        },
      }),
    onSuccess: () => {
      setName('');
      setColor(COLORS[0]);
      setIcon('tag');
      setSortOrder('0');
      toast.success(t('settings.stationGroups.created'));
      invalidate();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<StationGroupSummary> }) =>
      api<StationGroupSummary>(`/station-groups/${id}`, { method: 'PATCH', body: patch }),
    onSuccess: invalidate,
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/station-groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null);
      toast.success(t('settings.stationGroups.deleted'));
      invalidate();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  return (
    <Card title={t('settings.stationGroups.title')} subtitle={t('settings.stationGroups.subtitle')}>
      <div className="stack">
        {canManage && (
          <form
            className="group-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) create.mutate();
            }}
          >
            <Field
              label={t('settings.stationGroups.name')}
              hint={t('settings.stationGroups.nameHint')}
            >
              {(id) => (
                <Input
                  id={id}
                  data-testid="station-group-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('settings.stationGroups.namePlaceholder')}
                  maxLength={60}
                />
              )}
            </Field>
            <Field label={t('settings.stationGroups.color')}>
              {(id) => (
                <div className="group-form__colors" id={id}>
                  {COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className="color-swatch"
                      data-active={color === c || undefined}
                      style={{ background: c }}
                      aria-label={c}
                      aria-pressed={color === c}
                      onClick={() => setColor(c)}
                    />
                  ))}
                  <input
                    type="color"
                    className="color-swatch color-swatch--custom"
                    value={color}
                    aria-label={t('settings.stationGroups.colorCustom')}
                    onChange={(e) => setColor(e.target.value)}
                  />
                </div>
              )}
            </Field>
            <Field label={t('settings.stationGroups.icon')}>
              {(id) => (
                <Select
                  id={id}
                  data-testid="station-group-icon"
                  value={icon}
                  onChange={(e) => setIcon(e.target.value as StationGroupIcon)}
                >
                  {STATION_GROUP_ICONS.map((i) => (
                    <option key={i} value={i}>
                      {t(`settings.stationGroups.icons.${i}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('settings.stationGroups.sortOrder')}>
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={0}
                  max={9999}
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                />
              )}
            </Field>
            <div className="group-form__add">
              <Button
                type="submit"
                variant="primary"
                loading={create.isPending}
                disabled={!name.trim()}
              >
                <Plus size={14} /> {t('settings.stationGroups.add')}
              </Button>
            </div>
          </form>
        )}
        {list.length === 0 && groups.isSuccess && (
          <p className="faint" style={{ margin: 0 }}>
            {t('settings.stationGroups.empty')}
          </p>
        )}
        <ul className="group-list" data-testid="station-groups">
          {list.map((g) => (
            <li key={g.id} className="group-list__row">
              <span className="group-list__dot" style={{ background: g.color }} aria-hidden />
              <GroupIcon icon={g.icon} />
              <span className="group-list__name" title={g.name}>
                {g.name}
              </span>
              <span className="group-list__count num">
                {t('settings.stationGroups.memberCount', { n: g.stationCount })}
              </span>
              {canManage && (
                <>
                  <input
                    type="color"
                    className="color-swatch color-swatch--mini"
                    value={g.color}
                    title={t('settings.stationGroups.color')}
                    aria-label={t('settings.stationGroups.color')}
                    onChange={(e) => update.mutate({ id: g.id, patch: { color: e.target.value } })}
                  />
                  <Select
                    className="group-list__icon"
                    value={g.icon}
                    aria-label={t('settings.stationGroups.icon')}
                    onChange={(e) =>
                      update.mutate({
                        id: g.id,
                        patch: { icon: e.target.value as StationGroupIcon },
                      })
                    }
                  >
                    {STATION_GROUP_ICONS.map((i) => (
                      <option key={i} value={i}>
                        {t(`settings.stationGroups.icons.${i}`)}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('settings.stationGroups.delete', { name: g.name })}
                    data-testid="station-group-delete"
                    onClick={() => setDeleting(g)}
                  >
                    <Trash2 size={14} />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
        {deleting && (
          <div role="alertdialog" className="group-delete-note">
            <p>{t('settings.stationGroups.deleteConfirm', { name: deleting.name })}</p>
            <div className="form-actions">
              <Button onClick={() => setDeleting(null)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                loading={remove.isPending}
                onClick={() => remove.mutate(deleting.id)}
              >
                {t('common.delete')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
