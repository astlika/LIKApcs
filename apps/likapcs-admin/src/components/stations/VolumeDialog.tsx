import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { StationCommandResponse, StationSummary } from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useI18n } from '../../i18n';
import { Button, Dialog } from '../ui/primitives';

type Outcome = { code: string; ok: boolean; error?: string };

/** One level for the selected PCs; offline and failed PCs stay visible in the result. */
export function VolumeDialog({
  stations,
  onClose,
}: {
  stations: StationSummary[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [level, setLevel] = useState(50);
  const [results, setResults] = useState<Outcome[] | null>(null);
  const apply = useMutation({
    mutationFn: async () =>
      Promise.all(
        stations.map(async (station): Promise<Outcome> => {
          if (!station.device?.online)
            return { code: station.code, ok: false, error: t('stations.volume.offline') };
          try {
            const result = await api<StationCommandResponse>(`/stations/${station.id}/command`, {
              method: 'POST',
              body: { command: 'volume.set', level },
            });
            return { code: station.code, ok: result.ok, error: result.error ?? undefined };
          } catch (error) {
            return {
              code: station.code,
              ok: false,
              error: error instanceof ApiError ? error.message : String(error),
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
      title={t('stations.volume.title')}
      description={t('stations.volume.description', { n: stations.length })}
      footer={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button variant="primary" loading={apply.isPending} onClick={() => apply.mutate()}>
            {t('stations.volume.apply')}
          </Button>
        </>
      }
    >
      <label htmlFor="station-volume">
        {t('stations.volume.level')}: <strong>{level}%</strong>
      </label>
      <input
        id="station-volume"
        type="range"
        min="0"
        max="100"
        step="1"
        value={level}
        onChange={(e) => {
          setLevel(Number(e.target.value));
          setResults(null);
        }}
      />
      <Button
        size="sm"
        onClick={() => {
          setLevel(0);
          setResults(null);
        }}
      >
        {t('stations.volume.mute')}
      </Button>
      {results && (
        <div role="status">
          <strong>
            {t('stations.volume.result', {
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
