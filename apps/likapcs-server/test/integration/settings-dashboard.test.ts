import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_DEBT_REMINDER,
  type DashboardSummary,
  type LoginResponse,
  type SettingsMap,
} from '@likapcs/shared';
import { authHeader, createTestContext, login, runSetup, type TestContext } from '../helpers.js';

describe('settings and dashboard', () => {
  let ctx: TestContext;
  let owner: LoginResponse;

  beforeAll(async () => {
    ctx = await createTestContext();
    owner = await runSetup(ctx.app, 'Neon Arena');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('exposes only whitelisted settings publicly', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/settings/public' });
    expect(res.statusCode).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body['business.name']).toBe('Neon Arena');
    expect(body['locale.currency']).toBe('EUR');
    expect(body).not.toHaveProperty('security.session_hours');
  });

  it('preserves older session ad settings and fills the new layout defaults', async () => {
    const legacy = {
      enabled: true,
      size: 'large',
      seconds: 12,
      background: 'dark',
      showName: true,
      showPrice: true,
    };
    await ctx.pool.query("UPDATE settings SET value = $1::jsonb WHERE key = 'client.session_ad'", [
      JSON.stringify(legacy),
    ]);
    ctx.app.services.settings.invalidate();
    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()['client.session_ad']).toMatchObject({
      ...legacy,
      width: 270,
      imageFit: 'contain',
      imageShape: 'rectangle',
    });
    const saved = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: {
        'client.session_ad': {
          ...read.json()['client.session_ad'],
          width: 330,
          imageShape: 'square',
          imageFit: 'cover',
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()['client.session_ad']).toMatchObject({
      width: 330,
      imageShape: 'square',
      imageFit: 'cover',
    });
  });

  it('persists and validates a free widget position, including resetting to a corner', async () => {
    const patch = (value: unknown) =>
      ctx.app.inject({
        method: 'PATCH',
        url: '/api/v1/settings',
        headers: authHeader(owner.token),
        payload: { 'client.widget_custom_position': value },
      });
    expect((await patch({ x: 0.25, y: 0.75 })).statusCode).toBe(200);
    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
    });
    expect(read.json()['client.widget_custom_position']).toEqual({ x: 0.25, y: 0.75 });
    expect((await patch({ x: 1.5, y: 0 })).statusCode).toBe(400);
    expect((await patch(null)).statusCode).toBe(200);
  });

  it('keeps debt reminders private, validates and saves staff preferences', async () => {
    const config = { ...DEFAULT_DEBT_REMINDER, stations: true, daysBefore: 5 };
    const publicSettings = await ctx.app.inject({ method: 'GET', url: '/api/v1/settings/public' });
    expect(publicSettings.json()).not.toHaveProperty('debt.reminder');
    const anonymous = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/debts/reminder-settings',
    });
    expect(anonymous.statusCode).toBe(401);
    for (const role of ['cashier', 'inventory']) {
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/users',
        headers: authHeader(owner.token),
        payload: {
          username: `reminder_${role}`,
          password: 'Reminder123!',
          fullName: `Reminder ${role}`,
          roles: [role],
          mustChangePassword: false,
        },
      });
      expect(created.statusCode).toBe(201);
      const user = await login(ctx.app, `reminder_${role}`, 'Reminder123!');
      const result = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/debts/reminder-settings',
        headers: authHeader(user.token),
      });
      expect(result.statusCode).toBe(role === 'cashier' ? 200 : 403);
    }

    const saved = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: { 'debt.reminder': config },
    });
    expect(saved.statusCode).toBe(200);
    const read = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/debts/reminder-settings',
      headers: authHeader(owner.token),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(config);
    const invalid = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: { 'debt.reminder': { ...config, daysBefore: -1 } },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('upgrades existing reminder settings without losing the stored choices', async () => {
    const old = {
      stations: true,
      pos: true,
      scope: 'all',
      customerIds: [],
      order: 'due',
      daysBefore: 30,
      showOverdue: true,
      showName: true,
      showAmount: true,
      showDue: true,
      motion: true,
      speed: 45,
      fontSize: 14,
      color: 'auto',
    };
    await ctx.pool.query("UPDATE settings SET value = $1::jsonb WHERE key = 'debt.reminder'", [
      JSON.stringify(old),
    ]);
    ctx.app.services.settings.invalidate();
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/debts/reminder-settings',
      headers: authHeader(owner.token),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ...old,
      direction: 'right',
      maxItems: 0,
      pauseOnHover: true,
    });
    expect(response.json().cash ?? response.json().pos).toBe(true);
  });

  it('persists separate validated card designs and exposes them to the phone', async () => {
    const physical = { template: 'minimal', accent: '#123456' };
    const phone = { template: 'aurora', accent: '#abcdef' };
    const saved = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: {
        'membership.card_physical_design': physical,
        'membership.card_phone_design': phone,
      },
    });
    expect(saved.statusCode).toBe(200);
    const publicSettings = (
      await ctx.app.inject({ method: 'GET', url: '/api/v1/settings/public' })
    ).json();
    expect(publicSettings['membership.card_physical_design']).toEqual(physical);
    expect(publicSettings['membership.card_phone_design']).toEqual(phone);
    const bad = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: { 'membership.card_phone_design': { template: 'bad', accent: '#ffffff' } },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('returns the full settings map to authorised users and defaults to EUR / DD.MM.YYYY', async () => {
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
    });
    expect(res.statusCode).toBe(200);
    const settings = res.json<SettingsMap>();
    expect(settings['locale.currency']).toBe('EUR');
    expect(settings['locale.date_format']).toBe('DD.MM.YYYY');
    expect(settings['tax.default_rate_bp']).toBe(1800);
  });

  it('validates patches, persists them and audits the change', async () => {
    const bad = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: { 'tax.default_rate_bp': 'eighteen' },
    });
    expect(bad.statusCode).toBe(400);
    const unknown = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: { 'hack.me': true },
    });
    expect(unknown.statusCode).toBe(400);

    const ok = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      headers: authHeader(owner.token),
      payload: {
        'business.phone': '+383 44 000 000',
        'locale.default_language': 'sq',
        'tax.default_rate_bp': 800,
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<SettingsMap>()['locale.default_language']).toBe('sq');

    const stored = await ctx.pool.query<{ value: unknown }>(
      "SELECT value FROM settings WHERE key = 'tax.default_rate_bp'",
    );
    expect(stored.rows[0]!.value).toBe(800);
    const audit = await ctx.pool.query<{ details: { changed: Record<string, unknown> } }>(
      "SELECT details FROM audit_logs WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
    );
    expect(Object.keys(audit.rows[0]!.details.changed).sort()).toEqual([
      'business.phone',
      'locale.default_language',
      'tax.default_rate_bp',
    ]);
  });

  it('computes the dashboard from real tables (zero money, live station counts)', async () => {
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/stations',
      headers: authHeader(owner.token),
      payload: { number: 1, name: 'PC 01' },
    });
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/stations',
      headers: authHeader(owner.token),
      payload: { number: 2, name: 'PC 02', isEnabled: false },
    });
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary?date=2026-10-09',
      headers: authHeader(owner.token),
    });
    expect(res.statusCode).toBe(200);
    const s = res.json<DashboardSummary>();
    expect(s.date).toBe('2026-10-09');
    expect(s.revenue.totalCents).toBe(0);
    expect(s.grossProfitCents).toBe(0);
    expect(s.operatingProfitCents).toBe(0);
    expect(s.cashRegisterBalanceCents).toBeNull();
    expect(s.stations).toMatchObject({
      total: 2,
      enabled: 1,
      online: 0,
      offline: 1,
      available: 0,
      activeSessions: 0,
    });
    expect(s.recentAudit.length).toBeGreaterThan(0);
    const badDate = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/dashboard/summary?date=09.10.2026',
      headers: authHeader(owner.token),
    });
    expect(badDate.statusCode).toBe(400);
  });

  it('health endpoint is public and reports schema version', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/system/health' });
    expect(res.statusCode).toBe(200);
    // The schema version is the number of migration files — never hard-code it here.
    expect(res.json()).toMatchObject({
      status: 'ok',
      database: 'ok',
      schemaVersion: ctx.app.schemaVersion,
    });
    expect(ctx.app.schemaVersion).toBeGreaterThanOrEqual(10);
  });

  it('health names the installation so a client PC can show which server answered', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/system/health' });
    const body = res.json() as { name: string; installationId: string | null };
    expect(body.name).toBe('Neon Arena');
    // Tests run against an external database → no embedded installation id.
    expect(body.installationId).toBeNull();
  });

  it('GET /system/network lists the addresses staff type into a gaming PC (devices.manage)', async () => {
    const anon = await ctx.app.inject({ method: 'GET', url: '/api/v1/system/network' });
    expect(anon.statusCode).toBe(401);
    const res = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/system/network',
      headers: authHeader(owner.token),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      port: number;
      discoveryPort: number;
      discoveryEnabled: boolean;
      addresses: string[];
    };
    expect(body.port).toBe(ctx.app.config.port);
    expect(body.discoveryPort).toBe(ctx.app.config.discovery.port);
    expect(Array.isArray(body.addresses)).toBe(true);
    for (const ip of body.addresses) expect(ip).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });
});
