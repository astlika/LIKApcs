import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { StationCommandResponse, StationSummary } from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useI18n } from '../../i18n';
import { Button, Dialog } from '../ui/primitives';

type Outcome = { code: string; ok: boolean; error?: string };
export function Cs2Dialog({
  stations,
  onClose,
}: {
  stations: StationSummary[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [results, setResults] = useState<Outcome[] | null>(null);
  const run = useMutation({
    mutationFn: async () =>
      Promise.all(
        stations.map(async (s): Promise<Outcome> => {
          if (!s.device?.online)
            return { code: s.code, ok: false, error: t('stations.volume.offline') };
          try {
            const r = await api<StationCommandResponse>(`/stations/${s.id}/command`, {
              method: 'POST',
              body: { command: 'game.cs2' },
            });
            return { code: s.code, ok: r.ok, error: r.error ?? undefined };
          } catch (e) {
            return {
              code: s.code,
              ok: false,
              error: e instanceof ApiError ? e.message : String(e),
            };
          }
        }),
      ),
    onSuccess: setResults,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('stations.cs2.title')}
      description={t('stations.cs2.hint', { n: stations.length })}
      footer={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button variant="primary" loading={run.isPending} onClick={() => run.mutate()}>
            {t('stations.cs2.title')}
          </Button>
        </>
      }
    >
      <div role="note">{t('stations.cs2.warning')}</div>
      {results && (
        <div role="status">
          <strong>
            {t('stations.cs2.result', {
              ok: results.filter((r) => r.ok).length,
              failed: results.filter((r) => !r.ok).length,
            })}
          </strong>
          {results
            .filter((r) => !r.ok)
            .map((r) => (
              <div key={r.code} className="text-danger">
                {r.code}: {r.error}
              </div>
            ))}
        </div>
      )}
    </Dialog>
  );
}
