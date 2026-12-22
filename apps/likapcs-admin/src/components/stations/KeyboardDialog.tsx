import { useMutation, useQuery } from '@tanstack/react-query';
import type { KeyboardPolicy, StationSummary, SystemInfoResponse } from '@likapcs/shared';
import { useState } from 'react';
import { api } from '../../lib/api';
import { useI18n } from '../../i18n';
import { Button, Dialog, Loading } from '../ui/primitives';
import { KeyboardEditor } from './KeyboardEditor';

export function KeyboardDialog({
  stations,
  onClose,
}: {
  stations: StationSummary[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [failures, setFailures] = useState<string[]>([]);
  const data = useQuery({
    queryKey: ['keyboard-policies', ...stations.map((s) => s.id)],
    queryFn: async () => {
      const [info, policies] = await Promise.all([
        api<SystemInfoResponse>('/system/info'),
        Promise.all(stations.map((s) => api<KeyboardPolicy>(`/stations/${s.id}/keyboard`))),
      ]);
      return { policies, serverTime: Date.parse(info.time), recorded: performance.now() };
    },
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const save = useMutation({
    mutationFn: async (policy: KeyboardPolicy) =>
      Promise.all(
        stations.map(async (s) => {
          try {
            await api(`/stations/${s.id}/keyboard`, { method: 'PUT', body: policy });
            return null;
          } catch {
            return s.code;
          }
        }),
      ),
    onSuccess: (results) => {
      const failed = results.filter((x): x is string => x !== null);
      if (failed.length === 0) onClose();
      else setFailures(failed);
    },
  });
  // Never mount the editor with stale cached policy: its draft is initialized only once.
  if (data.isFetching || !data.data || data.isError)
    return (
      <Dialog open onClose={onClose} title={t('stations.keyboardEditor.title')}>
        {data.isError ? (
          <div role="alert">
            {t('common.errorGeneric')}{' '}
            <Button onClick={() => void data.refetch()}>{t('gate.retry')}</Button>
          </div>
        ) : (
          <Loading />
        )}
      </Dialog>
    );
  const { policies, serverTime, recorded } = data.data;
  return (
    <KeyboardEditor
      initial={policies[0] ?? { rules: [] }}
      saving={save.isPending}
      serverNow={() => Math.round(serverTime + performance.now() - recorded)}
      notice={
        stations.length > 1
          ? t('stations.keyboardEditor.replaceAll', { n: stations.length })
          : undefined
      }
      failures={failures}
      onSave={(policy) => save.mutate(policy)}
      onClose={onClose}
    />
  );
}
