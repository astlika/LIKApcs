/**
 * 0.32.0 — the stations layout (View ▼). Saved on the account and kept in the browser; this PC
 * seeds from the account only when it has no stored choice yet, so the view no longer resets
 * when leaving the page (going to the till) and back, or after a restart.
 */
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { storage } from '../../lib/storage';
import { DEFAULT_BOARD_VIEW, isBoardView, type BoardView } from '../../lib/station-board';

const LOCAL_KEY = 'stationsView';

export function useBoardView(): [BoardView, (view: BoardView) => void] {
  const queryClient = useQueryClient();
  const [view, setLocal] = useState<BoardView>(() => {
    const saved = storage.get(LOCAL_KEY);
    return isBoardView(saved) ? saved : DEFAULT_BOARD_VIEW;
  });
  const prefs = useQuery({
    queryKey: ['auth', 'preferences'],
    queryFn: () => api<{ stationsView?: string }>('/auth/preferences'),
    staleTime: Infinity,
  });
  useEffect(() => {
    // Seed from the account only when this PC has no stored choice yet (a fresh installation).
    // The old effect re-applied the cached account value on every remount — POS and back —
    // which flipped the View ▼ layout back to whatever the account last stored.
    if (isBoardView(storage.get(LOCAL_KEY))) return;
    const fromAccount = prefs.data?.stationsView;
    if (isBoardView(fromAccount)) {
      setLocal(fromAccount);
      storage.set(LOCAL_KEY, fromAccount);
    }
  }, [prefs.data]);

  const save = useMutation({
    mutationFn: (next: BoardView) =>
      api('/auth/preferences', { method: 'PUT', body: { stationsView: next } }),
    // Keep the cached account copy in step with what this PC actually picked.
    onSuccess: (_data, next) => {
      queryClient.setQueryData<{ stationsView?: string }>(['auth', 'preferences'], (old) => ({
        ...old,
        stationsView: next,
      }));
    },
  });
  const set = useCallback(
    (next: BoardView) => {
      setLocal(next);
      storage.set(LOCAL_KEY, next);
      save.mutate(next);
    },
    [save],
  );
  return [view, set];
}
