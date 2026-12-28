import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { type ClientAdItem, type ClientDisplayConfig } from '@likapcs/shared';
import { SessionAdCard } from './components/SessionAdCard';
import './session-ad.css';
import { selectSessionAd } from './lib/session-ad';

type Payload = {
  items: ClientAdItem[];
  config: NonNullable<ClientDisplayConfig['sessionAd']>;
  currency: string;
  language: 'sq' | 'en';
  serverOffset: number;
};
function Promotion() {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    void (async () => {
      let updates = 0;
      const fn = await listen<Payload | null>('session-ad-update', (event) => {
        updates += 1;
        if (live) setPayload(event.payload);
      });
      if (!live) {
        fn();
        return;
      }
      unlisten = fn;
      const start = updates;
      const data = await invoke<Payload | null>('session_ad_data');
      if (live && updates === start) setPayload(data);
    })().catch(() => undefined);
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);
  useEffect(() => {
    const id = setInterval(() => setTick((v) => v + 1), 1000);
    return () => clearInterval(id);
  }, []);
  if (!payload) return null;
  const item = selectSessionAd(
    payload.items,
    Date.now() + payload.serverOffset,
    tick,
    payload.config.seconds,
  );
  if (!item) return null;
  return (
    <SessionAdCard
      item={item}
      config={payload.config}
      currency={payload.currency}
      language={payload.language}
    />
  );
}
createRoot(document.getElementById('root')!).render(<Promotion />);
