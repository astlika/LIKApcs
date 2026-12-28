/**
 * 0.42.1: the agent's pairing and this PC's admin sign-in, with the native layer, the network
 * and the clock replaced. What is checked here is what the screen cannot show at a glance: after
 * the pairing is forgotten, the PC must really have left its server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerWelcomeToClient } from '@likapcs/shared';
import type * as Native from './native';
import type { DiscoveredServer, ServerProbe } from './native';
import { ADMIN_BLOCK_MS, ADMIN_GRANT_MS } from './admin-login';

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  discover: vi.fn(),
  probe: vi.fn(),
  volume: vi.fn(),
  launchCs2: vi.fn(),
  cs2Running: vi.fn(),
  keyboardPolicy: vi.fn(),
  keyboardActive: vi.fn(),
  /** The secret store of the PC refuses to read / to write (a broken Credential Manager). */
  failReads: false,
  failWrites: false,
}));

vi.mock('./native', async (importOriginal) => {
  const actual = await importOriginal<typeof Native>();
  return {
    ...actual,
    deviceIdentity: async () => ({ machineId: 'machine-1', hostname: 'PC-TEST', osInfo: 'test' }),
    secretGet: async (name: string) => {
      if (h.failReads) throw new Error('secret store unavailable');
      return h.store.get(name) ?? null;
    },
    secretSet: async (name: string, value: string) => {
      if (h.failWrites) throw new Error('secret store unavailable');
      h.store.set(name, value);
    },
    secretDelete: async (name: string) => {
      h.store.delete(name);
    },
    setWindowMode: async () => undefined,
    setSystemVolume: (level: number) => h.volume(level) as Promise<void>,
    launchCs2: () => h.launchCs2() as Promise<void>,
    cs2ProcessRunning: () => h.cs2Running() as Promise<boolean>,
    setKeyboardPolicy: (rules: unknown) => h.keyboardPolicy(rules) as Promise<void>,
    setKeyboardActive: (active: boolean) => h.keyboardActive(active) as Promise<void>,
    trayUpdate: async () => undefined,
    hardwareInfo: async () => null,
    hardwareMetrics: async () => null,
    widgetCheck: async () => ({ ok: true, detail: 'test' }),
    checkForUpdate: async () => ({ status: 'none' }),
    checkUpdateFromServer: async () => ({ status: 'none' }),
    discoverServers: (timeoutMs?: number) => h.discover(timeoutMs) as Promise<DiscoveredServer[]>,
    probeServer: (url: string) => h.probe(url) as Promise<ServerProbe>,
    firstReachable: async (urls: string[]) => {
      for (const url of urls) {
        const answer = (await h.probe(url)) as ServerProbe;
        if (answer.ok) return answer;
      }
      return null;
    },
  };
});

import { Agent } from './agent';

const T0 = Date.parse('2026-12-12T20:00:00.000Z');
const OLD = 'http://192.168.1.10:4700';
const NEW = 'http://192.168.1.20:4700';

/** A WebSocket the test plays the server for. Closing behaves as it does in a browser. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  closedWith: { code: number; reason: string } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code = 1000, reason = ''): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    const wasOpen = this.readyState === FakeSocket.OPEN;
    this.readyState = FakeSocket.CLOSED;
    this.closedWith = { code, reason };
    // Closed before it ever opened: browsers report 1006 and no reason, whatever was passed.
    queueMicrotask(() => this.onclose?.(wasOpen ? { code, reason } : { code: 1006, reason: '' }));
  }
  /** The server accepts the connection and greets the PC. */
  welcome(message: ServerWelcomeToClient): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  /** The server never answered / the connection dropped. */
  drop(): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code: 1006, reason: '' });
  }
}

const welcome: ServerWelcomeToClient = {
  type: 'server.welcome',
  protocolVersion: 1,
  serverVersion: '0.42.1',
  serverTime: new Date(T0).toISOString(),
  station: { id: 's1', number: 3, code: 'PC 03', name: 'Salla 3' },
  heartbeatIntervalSeconds: 10,
  offlineAfterSeconds: 30,
  language: 'sq',
  welcomeMessage: 'Mirë se vini',
  businessName: 'Lokali i vjetër',
  session: null,
};

/** What the test's servers answer to the registration calls, and what they were asked. */
const http = {
  calls: [] as string[],
  /** Token handed out by the registration poll; null = "still pending". */
  approveWith: null as string | null,
};

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  http.calls.push(`${init?.method ?? 'GET'} ${url.replace(/\?.*$/, '')}`);
  const json = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  if (url.endsWith('/api/v1/client/register')) return json(202, { registrationId: 'reg-1' });
  if (url.includes('/api/v1/client/registration/reg-1'))
    return json(
      200,
      http.approveWith
        ? { status: 'approved', deviceToken: http.approveWith }
        : { status: 'pending' },
    );
  return json(404, { error: { code: 'not_found', message: 'not found' } });
}

const server = (installationId: string, ip: string): DiscoveredServer => ({
  installationId,
  name: installationId,
  port: 4700,
  urls: [`http://${ip}:4700`],
  version: '0.42.1',
  from: ip,
});

/** Lets everything that is ready to run (promises, zero-delay timers) run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

function pairedWithOld(): void {
  h.store.set(
    'pairing',
    JSON.stringify({ serverUrl: OLD, installationId: 'old', source: 'discovery' }),
  );
  h.store.set('device-token', 'token-old');
}

let agent: Agent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  h.store.clear();
  h.failReads = false;
  h.failWrites = false;
  h.discover.mockReset();
  h.discover.mockResolvedValue([]);
  h.probe.mockReset();
  h.keyboardPolicy.mockReset();
  h.keyboardPolicy.mockResolvedValue(undefined);
  h.keyboardActive.mockReset();
  h.keyboardActive.mockResolvedValue(undefined);
  h.cs2Running.mockReset();
  h.cs2Running.mockResolvedValue(false);
  h.launchCs2.mockReset();
  h.launchCs2.mockResolvedValue(undefined);
  h.volume.mockReset();
  h.volume.mockResolvedValue(undefined);
  h.probe.mockImplementation(async (url: string) => ({ ok: true, url, version: '0.42.1' }));
  FakeSocket.all = [];
  http.calls = [];
  http.approveWith = null;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('fetch', fakeFetch);
  agent = new Agent();
});

afterEach(() => {
  agent.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('forgetting the pairing', () => {
  it('takes a connected PC off its server at once, and it never goes back by itself', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    expect(FakeSocket.all).toHaveLength(1);
    const socket = FakeSocket.all[0]!;
    expect(socket.url).toBe('ws://192.168.1.10:4700/ws/client');
    socket.welcome(welcome);
    await settle();
    expect(agent.getSnapshot().phase.phase).toBe('online');
    expect(agent.getSnapshot().paired).toBe(true);
    expect(agent.getSnapshot().state.station?.code).toBe('PC 03');

    await agent.forgetPairing();
    await settle();

    expect(socket.closedWith).toEqual({ code: 4000, reason: 'pairing reset' });
    const snap = agent.getSnapshot();
    expect(snap.paired).toBe(false);
    expect(snap.pairing).toBeNull();
    expect(snap.phase.phase).toBe('no_server');
    // Nothing of the old shop stays on the screen.
    expect(snap.state.station).toBeNull();
    expect(snap.state.businessName).toBe('');
    expect(snap.state.mode).toBe('locked');
    expect(snap.state.language).toBe('sq');
    expect([...h.store.keys()].sort()).toEqual(['language', 'left-installation']);
    expect(h.store.get('left-installation')).toBe('old');

    // Up to 0.42.0 the connection loop still held the old address and token, and simply
    // connected again: the PC stayed with its server until the client was restarted.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(h.discover).toHaveBeenCalled();
    expect(agent.getSnapshot().paired).toBe(false);
  });

  it('works on a PC whose server no longer answers, while it waits to try again', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    // The old main PC is gone: every attempt fails and the next one is scheduled.
    for (let i = 0; i < 3; i += 1) {
      FakeSocket.all.at(-1)!.drop();
      await vi.advanceTimersByTimeAsync(40_000);
    }
    const attempts = FakeSocket.all.length;
    expect(attempts).toBeGreaterThanOrEqual(3);
    FakeSocket.all.at(-1)!.drop();
    await settle();
    expect(agent.getSnapshot().paired).toBe(true);

    await agent.forgetPairing();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(FakeSocket.all).toHaveLength(attempts);
    expect(agent.getSnapshot().paired).toBe(false);
    expect(agent.getSnapshot().phase.phase).toBe('no_server');
    expect(h.store.has('device-token')).toBe(false);
    expect(h.store.has('pairing')).toBe(false);
  });

  it('works while a connection attempt is still under way', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    expect(socket.readyState).toBe(FakeSocket.CONNECTING);

    await agent.forgetPairing();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(socket.readyState).toBe(FakeSocket.CLOSED);
    expect(FakeSocket.all).toHaveLength(1);
    expect(agent.getSnapshot().paired).toBe(false);
  });

  it('ignores what the old server still sends on the socket that was let go', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();

    await agent.forgetPairing();
    // Already on its way when the socket was closed.
    socket.onmessage?.({ data: JSON.stringify({ ...welcome, businessName: 'Lokali i vjetër' }) });
    await settle();

    expect(agent.getSnapshot().state.businessName).toBe('');
    expect(agent.getSnapshot().state.station).toBeNull();
    expect(agent.getSnapshot().phase.phase).toBe('no_server');
  });

  it('keeps a PC that staff unlocked for maintenance unlocked until that runs out', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    FakeSocket.all[0]!.welcome({
      ...welcome,
      maintenance: { until: new Date(T0 + 10 * 60_000).toISOString(), byName: 'Arta' },
    });
    await settle();
    expect(agent.getSnapshot().state.mode).toBe('free');

    await agent.forgetPairing();
    await settle();
    expect(agent.getSnapshot().state.mode).toBe('free');
    expect(agent.getSnapshot().paired).toBe(false);

    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(agent.getSnapshot().state.mode).toBe('locked');
  });
});

describe('after the pairing is forgotten', () => {
  it('goes to the new main PC, not back to the one it left, when both answer', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    FakeSocket.all[0]!.drop();
    await settle();
    await agent.forgetPairing();
    await settle();

    // Both are switched on; the old one happens to answer first.
    h.discover.mockResolvedValue([server('old', '192.168.1.10'), server('new', '192.168.1.20')]);
    await vi.advanceTimersByTimeAsync(7_000);

    expect(agent.getSnapshot().pairing).toEqual({
      serverUrl: NEW,
      installationId: 'new',
      source: 'discovery',
    });
    expect(agent.getSnapshot().phase.phase).toBe('registering');
    expect(http.calls).toContain(`POST ${NEW}/api/v1/client/register`);
    expect(http.calls.some((c) => c.includes(OLD))).toBe(false);

    // The staff assign it to a station in the new Admin.
    http.approveWith = 'token-new';
    await vi.advanceTimersByTimeAsync(6_000);
    expect(agent.getSnapshot().paired).toBe(true);
    expect(h.store.get('device-token')).toBe('token-new');
    expect(h.store.has('left-installation')).toBe(false);
    const socket = FakeSocket.all.at(-1)!;
    expect(socket.url).toBe('ws://192.168.1.20:4700/ws/client');
    expect(socket.readyState).toBe(FakeSocket.CONNECTING);
  });

  it('still returns to the server it left when no other one answers', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    await agent.forgetPairing();
    await settle();

    h.discover.mockResolvedValue([server('old', '192.168.1.10')]);
    await vi.advanceTimersByTimeAsync(7_000);

    expect(agent.getSnapshot().pairing?.installationId).toBe('old');
    expect(http.calls).toContain(`POST ${OLD}/api/v1/client/register`);
  });

  it('keeps an address the staff typed while the search was still running', async () => {
    let answer: (found: DiscoveredServer[]) => void = () => undefined;
    h.discover.mockImplementation(
      () =>
        new Promise<DiscoveredServer[]>((resolve) => {
          answer = resolve;
        }),
    );
    h.probe.mockImplementation(async (url: string) => ({
      ok: true,
      url,
      installationId: url === NEW ? 'new' : 'other',
      name: 'Laptopi i ri',
      version: '0.42.1',
    }));
    await agent.start();
    await settle();
    expect(h.discover).toHaveBeenCalledTimes(1);

    const typed = await agent.connectManually('192.168.1.20');
    expect(typed).toMatchObject({ ok: true, url: NEW });
    // Only now does the search answer, with another server.
    answer([server('other', '192.168.1.99')]);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(agent.getSnapshot().pairing).toEqual({
      serverUrl: NEW,
      installationId: 'new',
      source: 'manual',
    });
    expect(http.calls).toContain(`POST ${NEW}/api/v1/client/register`);
    expect(http.calls.some((c) => c.includes('192.168.1.99'))).toBe(false);
  });

  it('leaves a registration it was waiting on when another address is typed', async () => {
    h.discover.mockResolvedValue([server('old', '192.168.1.10')]);
    await agent.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(agent.getSnapshot().phase.phase).toBe('registering');
    expect(http.calls).toContain(`POST ${OLD}/api/v1/client/register`);

    h.probe.mockImplementation(async (url: string) => ({
      ok: true,
      url,
      installationId: 'new',
      name: 'Laptopi i ri',
      version: '0.42.1',
    }));
    await agent.connectManually('192.168.1.20');
    http.calls = [];
    await vi.advanceTimersByTimeAsync(60_000);

    expect(agent.getSnapshot().pairing?.serverUrl).toBe(NEW);
    expect(http.calls.length).toBeGreaterThan(0);
    expect(http.calls.some((c) => c.includes(OLD))).toBe(false);
  });
});

describe('a paired PC whose server moved', () => {
  it('follows a typed address of the same installation at once and keeps its token', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    // The main PC got another address: every attempt at the old one fails.
    FakeSocket.all[0]!.drop();
    await vi.advanceTimersByTimeAsync(3_000);
    FakeSocket.all.at(-1)!.drop();
    await settle();
    const before = FakeSocket.all.length;

    h.probe.mockImplementation(async (url: string) => ({
      ok: true,
      url,
      installationId: 'old',
      name: 'Lokali',
      version: '0.42.1',
    }));
    expect(await agent.connectManually('192.168.1.30')).toMatchObject({ ok: true });
    await settle();

    // No waiting for the next retry of the dead address: the new one is tried straight away.
    expect(FakeSocket.all).toHaveLength(before + 1);
    const socket = FakeSocket.all.at(-1)!;
    expect(socket.url).toBe('ws://192.168.1.30:4700/ws/client');
    expect(h.store.get('device-token')).toBe('token-old');
    expect(agent.getSnapshot().paired).toBe(true);
    expect(http.calls).toEqual([]);
    socket.welcome(welcome);
    await settle();
    expect(agent.getSnapshot().phase.phase).toBe('online');
    expect(JSON.parse(h.store.get('pairing')!)).toEqual({
      serverUrl: 'http://192.168.1.30:4700',
      installationId: 'old',
      source: 'manual',
    });
  });

  it('refuses the address of another installation until the pairing is forgotten', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    FakeSocket.all[0]!.drop();
    await settle();
    h.probe.mockImplementation(async (url: string) => ({
      ok: true,
      url,
      installationId: 'new',
      name: 'Laptopi i ri',
      version: '0.42.1',
    }));

    expect(await agent.connectManually('192.168.1.20')).toEqual({
      ok: false,
      reason: 'different_installation',
      url: NEW,
      name: 'Laptopi i ri',
    });
    expect(agent.getSnapshot().pairing?.serverUrl).toBe(OLD);
    expect(h.store.get('device-token')).toBe('token-old');

    await agent.forgetPairing();
    expect(await agent.connectManually('192.168.1.20')).toMatchObject({ ok: true, url: NEW });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(agent.getSnapshot().pairing).toEqual({
      serverUrl: NEW,
      installationId: 'new',
      source: 'manual',
    });
    expect(agent.getSnapshot().phase.phase).toBe('registering');
    expect(http.calls).toContain(`POST ${NEW}/api/v1/client/register`);
    // The address was the staff's own choice: nothing is "left" any more.
    expect(h.store.has('left-installation')).toBe(false);
  });
});

describe('a secret store that fails for a while', () => {
  it('does not stop the PC from looking for its server: it goes on once the store answers again', async () => {
    await agent.start();
    await settle();
    expect(agent.getSnapshot().phase.phase).toBe('no_server');
    const searches = h.discover.mock.calls.length;

    // The Credential Manager refuses to answer for half a minute.
    h.failReads = true;
    h.failWrites = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(agent.getSnapshot().lastError).toBe('secret store unavailable');

    h.failReads = false;
    h.failWrites = false;
    h.discover.mockResolvedValue([server('new', '192.168.1.20')]);
    await vi.advanceTimersByTimeAsync(15_000);

    // Up to 0.42.0 the first failure ended the loop: no further search, no registration.
    expect(h.discover.mock.calls.length).toBeGreaterThan(searches);
    expect(agent.getSnapshot().pairing?.serverUrl).toBe(NEW);
    expect(agent.getSnapshot().phase.phase).toBe('registering');
    expect(http.calls).toContain(`POST ${NEW}/api/v1/client/register`);
  });

  it('still finds a server when only the note about the installation left cannot be read', async () => {
    h.discover.mockResolvedValue([server('old', '192.168.1.10')]);
    const realGet = h.store.get.bind(h.store);
    h.store.get = (name: string) => {
      if (name === 'left-installation') throw new Error('entry damaged');
      return realGet(name);
    };
    try {
      await agent.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(agent.getSnapshot().pairing?.serverUrl).toBe(OLD);
      expect(agent.getSnapshot().phase.phase).toBe('registering');
    } finally {
      h.store.get = realGet;
    }
  });
});

describe("this PC's admin", () => {
  it('signs in with the starting name and password, with no server at all', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    FakeSocket.all[0]!.drop();
    await settle();

    expect(await agent.adminSignIn('owner', 'Owner12345')).toEqual({ kind: 'other_user' });
    expect(await agent.adminSignIn('admin', 'gabim')).toEqual({ kind: 'wrong_password' });
    expect(agent.getSnapshot().adminUntil).toBeNull();

    expect(await agent.adminSignIn(' Admin ', 'admin')).toEqual({ kind: 'granted' });
    expect(agent.getSnapshot().adminUntil).toBe(T0 + ADMIN_GRANT_MS);
    expect(agent.getSnapshot().adminDefault).toBe(true);
    expect(http.calls).toEqual([]);
  });

  it('is signed out by itself when the few minutes are over', async () => {
    await agent.start();
    await agent.adminSignIn('admin', 'admin');
    await vi.advanceTimersByTimeAsync(ADMIN_GRANT_MS - 2_000);
    expect(agent.getSnapshot().adminUntil).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(agent.getSnapshot().adminUntil).toBeNull();
    expect(await agent.adminChangeLogin('pronari', 'Sekret-2026', 'Sekret-2026')).toBe('expired');
    expect(h.store.has('admin-login')).toBe(false);
  });

  it('is signed out when the PC leaves the lock screen', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    await agent.adminSignIn('admin', 'admin');
    expect(agent.getSnapshot().adminUntil).not.toBeNull();

    // A session or a staff unlock arrives from the server.
    FakeSocket.all[0]!.welcome({
      ...welcome,
      maintenance: { until: new Date(T0 + 10 * 60_000).toISOString(), byName: 'Arta' },
    });
    await settle();
    expect(agent.getSnapshot().state.mode).toBe('free');
    expect(agent.getSnapshot().adminUntil).toBeNull();
    // And it cannot be opened from there.
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({ kind: 'other_user' });
  });

  it('chooses its own name and password, kept as a hash on the PC', async () => {
    await agent.start();
    expect(await agent.adminChangeLogin('pronari', 'Sekret-2026', 'Sekret-2026')).toBe('expired');
    await agent.adminSignIn('admin', 'admin');
    expect(await agent.adminChangeLogin('pronari', 'abc', 'abc')).toBe('password_short');
    expect(await agent.adminChangeLogin('pronari', 'Sekret-2026', 'Sekret-2027')).toBe('mismatch');
    expect(h.store.has('admin-login')).toBe(false);

    expect(await agent.adminChangeLogin('Pronari', 'Sekret-2026', 'Sekret-2026')).toBe('ok');
    expect(agent.getSnapshot().adminDefault).toBe(false);
    expect(h.store.get('admin-login')).not.toContain('Sekret-2026');
    agent.adminSignOut();
    expect(agent.getSnapshot().adminUntil).toBeNull();

    expect(await agent.adminSignIn('admin', 'admin')).toEqual({ kind: 'other_user' });
    expect(await agent.adminSignIn('pronari', 'admin')).toEqual({ kind: 'wrong_password' });
    expect(await agent.adminSignIn('PRONARI', 'Sekret-2026')).toEqual({ kind: 'granted' });
    expect(agent.getSnapshot().adminDefault).toBe(false);

    // Typing the starting pair again removes the record: the PC is truthfully back on it.
    expect(await agent.adminChangeLogin('admin', 'admin', 'admin')).toBe('ok');
    expect(h.store.has('admin-login')).toBe(false);
    expect(agent.getSnapshot().adminDefault).toBe(true);
  });

  it('says so when the PC cannot store the new sign-in, and the old one still counts', async () => {
    await agent.adminSignIn('admin', 'admin');
    h.failWrites = true;
    expect(await agent.adminChangeLogin('pronari', 'Sekret-2026', 'Sekret-2026')).toBe('not_saved');
    h.failWrites = false;
    expect(agent.getSnapshot().adminDefault).toBe(true);
    agent.adminSignOut();
    expect(await agent.adminSignIn('pronari', 'Sekret-2026')).toEqual({ kind: 'other_user' });
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({ kind: 'granted' });
  });

  it('leaves the dialog to the server, as before, when the secret store does not answer', async () => {
    h.failReads = true;
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({ kind: 'other_user' });
    expect(await agent.adminFailed()).toBe(0);
    expect(agent.getSnapshot().adminUntil).toBeNull();
  });

  it('stops answering for five minutes after five wrong passwords, also across a restart', async () => {
    await agent.start();
    for (let i = 1; i <= 4; i += 1) {
      expect(await agent.adminSignIn('admin', `gabim-${i}`)).toEqual({ kind: 'wrong_password' });
      expect(await agent.adminFailed()).toBe(0);
    }
    expect(await agent.adminSignIn('admin', 'gabim-5')).toEqual({ kind: 'wrong_password' });
    expect(await agent.adminFailed()).toBe(ADMIN_BLOCK_MS);
    // Not even the right password is looked at now.
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({
      kind: 'blocked',
      waitMs: ADMIN_BLOCK_MS,
    });

    // The client is restarted: the count was kept on the PC, not in memory.
    agent.stop();
    agent = new Agent();
    await agent.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({
      kind: 'blocked',
      waitMs: ADMIN_BLOCK_MS - 60_000,
    });
    expect(await agent.adminSignIn('owner', 'x')).toEqual({ kind: 'other_user' });

    await vi.advanceTimersByTimeAsync(ADMIN_BLOCK_MS - 60_000);
    expect(await agent.adminSignIn('admin', 'admin')).toEqual({ kind: 'granted' });
    expect(h.store.has('admin-guard')).toBe(false);
  });

  it('forgets the pairing from the lock screen and keeps its own sign-in', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    FakeSocket.all[0]!.drop();
    await settle();
    await agent.adminSignIn('admin', 'admin');
    await agent.adminChangeLogin('pronari', 'Sekret-2026', 'Sekret-2026');

    await agent.forgetPairing();
    await settle();

    expect(agent.getSnapshot().paired).toBe(false);
    // Still signed in (the PC stays on the lock screen), and the sign-in he chose survives.
    expect(agent.getSnapshot().adminUntil).not.toBeNull();
    expect(h.store.has('admin-login')).toBe(true);
    expect([...h.store.keys()].sort()).toEqual(['admin-login', 'left-installation']);
  });
});

describe('Windows volume commands', () => {
  it('acknowledges only after the native volume call, and reports invalid values and native errors', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    const send = (id: string, seq: number, level: unknown) =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'server.command',
          command: 'volume.set',
          commandId: id,
          seq,
          payload: { level },
          issuedAt: new Date(T0).toISOString(),
          expiresAt: new Date(T0 + 30000).toISOString(),
        }),
      });
    const acks = () => socket.sent.map((m) => JSON.parse(m)).filter((m) => m.type === 'client.ack');
    send('volume-1', 1, 75);
    await settle();
    expect(h.volume).toHaveBeenCalledWith(75);
    expect(acks()).toContainEqual(expect.objectContaining({ commandId: 'volume-1', ok: true }));
    send('volume-2', 2, 101);
    await settle();
    expect(h.volume).toHaveBeenCalledTimes(1);
    expect(acks()).toContainEqual(expect.objectContaining({ commandId: 'volume-2', ok: false }));
    h.volume.mockRejectedValueOnce(new Error('no output device'));
    send('volume-3', 3, 0);
    await settle();
    expect(acks()).toContainEqual(
      expect.objectContaining({
        commandId: 'volume-3',
        ok: false,
        error: expect.stringContaining('no output device'),
      }),
    );
  });
});

describe('local administrator maintenance unlock', () => {
  it('opens without a server or a session and locks again after 15 minutes', async () => {
    const res = await agent.localAdminUnlock('admin', 'admin');
    expect(res.kind).toBe('granted');
    expect(agent.getSnapshot().state.mode).toBe('free');
    expect(agent.getSnapshot().state.session).toBeNull();
    expect(agent.getSnapshot().state.maintenance?.untilServerMs).toBe(T0 + 15 * 60_000);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    agent['onTick']();
    expect(agent.getSnapshot().state.mode).toBe('locked');
  });
  it('refuses the wrong password without opening the PC', async () => {
    const result = await agent.localAdminUnlock('admin', 'wrong');
    expect(result.kind).toBe('wrong_password');
    expect(agent.getSnapshot().state.mode).toBe('locked');
  });
});

describe('CS2 request', () => {
  it('asks the native client to launch and reports a launch failure to the server', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    h.launchCs2.mockRejectedValueOnce(new Error('Steam unavailable'));
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'game.cs2',
        commandId: 'cs2-1',
        seq: 1,
        payload: { maintenance: { until: new Date(T0 + 900_000).toISOString(), byName: 'owner' } },
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(h.launchCs2).toHaveBeenCalledTimes(1);
    const acks = socket.sent.map((m) => JSON.parse(m)).filter((m) => m.type === 'client.ack');
    expect(acks).toContainEqual(
      expect.objectContaining({
        commandId: 'cs2-1',
        ok: false,
        error: expect.stringContaining('Steam unavailable'),
      }),
    );
    expect(agent.getSnapshot().state.mode).toBe('locked');
    expect(agent.getSnapshot().state.session).toBeNull();
  });
});

describe('per-PC keyboard policy', () => {
  it('applies newer pushes instead of a stale welcome, and replaces rules on one update', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.keyboard',
        policy: { rules: [{ code: 'KeyX', blockAt: T0 }] },
      }),
    });
    socket.welcome({ ...welcome, keyboardPolicy: { rules: [{ code: 'KeyM', blockAt: T0 }] } });
    await settle();
    expect(h.keyboardPolicy).toHaveBeenLastCalledWith([{ scan: 0x2d, blockAt: T0 }]);
    socket.onmessage?.({
      data: JSON.stringify({ type: 'server.keyboard', policy: { rules: [] } }),
    });
    await settle();
    expect(h.keyboardPolicy).toHaveBeenLastCalledWith([]);
    expect(JSON.parse(h.store.get('keyboard-policy')!).policy.rules).toEqual([]);
  });

  it('receives and stores policy, activates only during a running session, and removes it on forget', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome({
      ...welcome,
      keyboardPolicy: { rules: [{ code: 'KeyM', blockAt: T0 + 600_000 }] },
    });
    await settle();
    expect(h.keyboardPolicy).toHaveBeenCalledWith([{ scan: 0x32, blockAt: T0 + 600_000 }]);
    expect(JSON.parse(h.store.get('keyboard-policy')!).policy.rules[0].code).toBe('KeyM');
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'session.start',
        commandId: 'start-kbd',
        seq: 1,
        payload: { sessionId: 'session-test', startedAt: new Date(T0).toISOString() },
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(h.keyboardActive).toHaveBeenCalledWith(true);
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'session.end',
        commandId: 'end-kbd',
        seq: 2,
        payload: {},
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(h.keyboardActive).toHaveBeenLastCalledWith(false);
    await agent.forgetPairing();
    await settle();
    expect(h.keyboardPolicy).toHaveBeenLastCalledWith([]);
    expect(h.store.has('keyboard-policy')).toBe(false);
  });
});

describe('CS2 after Wake-on-LAN', () => {
  it('waits at least 30 seconds and until the process is detected without unlocking', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'game.cs2',
        commandId: 'after-wake',
        seq: 1,
        payload: { afterWake: true },
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(h.launchCs2).toHaveBeenCalledTimes(1);
    expect(agent.getSnapshot().cs2Wake).toBe('waiting');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(agent.getSnapshot().cs2Wake).toBe('delayed');
    expect(agent.getSnapshot().state.mode).toBe('locked');
    h.cs2Running.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(agent.getSnapshot().cs2Wake).toBeNull();
    expect(agent.getSnapshot().state.session).toBeNull();
    expect(agent.getSnapshot().state.mode).toBe('locked');
  });
  it('reports an error and retries when Steam fails', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    h.launchCs2.mockRejectedValueOnce(new Error('Steam missing'));
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'game.cs2',
        commandId: 'fail-wake',
        seq: 1,
        payload: { afterWake: true },
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(agent.getSnapshot().cs2Wake).toBe('error');
    await vi.advanceTimersByTimeAsync(30000);
    expect(h.launchCs2).toHaveBeenCalledTimes(2);
    expect(agent.getSnapshot().state.mode).toBe('locked');
  });
});

describe('CS2 background launch safety', () => {
  it('stays locked even if an older server sends a maintenance grant', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'game.cs2',
        commandId: 'cs2-success',
        seq: 1,
        payload: { maintenance: { until: new Date(T0 + 900_000).toISOString(), byName: 'owner' } },
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(agent.getSnapshot().state.mode).toBe('locked');
    expect(agent.getSnapshot().state.session).toBeNull();
    expect(agent.getSnapshot().state.maintenance).toBeNull();
    expect(socket.sent.map((m) => JSON.parse(m))).toContainEqual(
      expect.objectContaining({ type: 'client.ack', commandId: 'cs2-success', ok: true }),
    );
  });
  it('launches with no grant while keeping the idle PC locked', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'server.command',
        command: 'game.cs2',
        commandId: 'idle',
        seq: 1,
        payload: {},
        issuedAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30000).toISOString(),
      }),
    });
    await settle();
    expect(h.launchCs2).toHaveBeenCalledTimes(1);
    expect(agent.getSnapshot().state).toMatchObject({
      mode: 'locked',
      session: null,
      maintenance: null,
    });
    expect(socket.sent.map((m) => JSON.parse(m))).toContainEqual(
      expect.objectContaining({ commandId: 'idle', ok: true }),
    );
  });
  it('does not resume a paused session', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    const send = (command: string, commandId: string, seq: number, payload: object) =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'server.command',
          command,
          commandId,
          seq,
          payload,
          issuedAt: new Date(T0).toISOString(),
          expiresAt: new Date(T0 + 30000).toISOString(),
        }),
      });
    send('session.start', 'start', 1, {
      sessionId: 'paying-session',
      startedAt: new Date(T0).toISOString(),
    });
    send('session.pause', 'pause', 2, { sessionId: 'paying-session' });
    await settle();
    expect(agent.getSnapshot().state.session?.status).toBe('paused');
    const before = agent.getSnapshot().state;
    send('game.cs2', 'paused-cs2', 3, {});
    await settle();
    expect(h.launchCs2).toHaveBeenCalledTimes(1);
    expect(agent.getSnapshot().state).toEqual(before);
    expect(socket.sent.map((m) => JSON.parse(m))).toContainEqual(
      expect.objectContaining({ commandId: 'paused-cs2', ok: true }),
    );
  });
  it('never replaces a session that starts while Steam is opening', async () => {
    pairedWithOld();
    await agent.start();
    await settle();
    const socket = FakeSocket.all[0]!;
    socket.welcome(welcome);
    await settle();
    let resolve!: () => void;
    h.launchCs2.mockReturnValueOnce(
      new Promise<void>((r) => {
        resolve = r;
      }),
    );
    const send = (command: string, commandId: string, seq: number, payload: object) =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'server.command',
          command,
          commandId,
          seq,
          payload,
          issuedAt: new Date(T0).toISOString(),
          expiresAt: new Date(T0 + 30000).toISOString(),
        }),
      });
    send('game.cs2', 'cs2-race', 1, {
      maintenance: { until: new Date(T0 + 900_000).toISOString(), byName: 'owner' },
    });
    send('session.start', 'start-race', 2, {
      sessionId: 'paying-session',
      startedAt: new Date(T0).toISOString(),
    });
    resolve();
    await settle();
    expect(agent.getSnapshot().state.mode).toBe('session');
    expect(agent.getSnapshot().state.session?.id).toBe('paying-session');
  });
});
