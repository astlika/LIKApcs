import { expect, it, vi } from 'vitest';
import type { DbPool } from '../../src/db/pool.js';
import type { RealtimeHub } from '../../src/realtime/hub.js';
import type { SettingsService } from '../../src/services/settings.js';
import type { StationsService } from '../../src/services/stations.js';
import type { ProductImageStore } from '../../src/services/product-images.js';
import { LooksService } from '../../src/services/looks.js';

it('serializes simultaneous keyboard saves and pushes, even when an audit is slow', async () => {
  let finishAudit!: () => void;
  const wait = new Promise<void>((resolve) => {
    finishAudit = resolve;
  });
  const query = vi.fn(async (sql: string) => {
    if (
      sql.includes('INSERT INTO audit_logs') &&
      query.mock.calls.filter(([s]) => s.includes('INSERT INTO audit_logs')).length === 1
    )
      await wait;
    return { rowCount: 1, rows: [{ id: 'pc' }] };
  });
  const send = vi.fn();
  const hub = { listDevices: () => [{ stationId: 'pc', deviceId: 'device' }], sendToDevice: send };
  const service = new LooksService(
    { query } as unknown as DbPool,
    hub as unknown as RealtimeHub,
    {} as SettingsService,
    {} as StationsService,
    {} as ProductImageStore,
  );
  const blocked = { rules: [{ code: 'KeyX', blockAt: 0 }] };
  const unblocked = { rules: [] };
  const first = service.setKeyboard('pc', blocked, {});
  const second = service.setKeyboard('pc', unblocked, {});
  await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  expect(send).not.toHaveBeenCalled();
  finishAudit();
  await Promise.all([first, second]);
  expect(send.mock.calls.map(([, message]) => message.policy)).toEqual([blocked, unblocked]);
});
