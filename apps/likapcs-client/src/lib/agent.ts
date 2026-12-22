/**
 * The client agent: finds the server, registers this PC, keeps an authenticated WebSocket open,
 * applies commands and reports back. UI components subscribe to `agent` and only render.
 *
 * Safety rules (see docs/network-protocol.md):
 *  - the PC is locked until the server says otherwise; a reconnect never unlocks by itself;
 *  - every command is checked for replay/expiry and acknowledged exactly once;
 *  - a prepaid session that reaches zero locks the PC locally even when the server is unreachable;
 *  - the server address is pinned after pairing; discovery is only used to find it again by its
 *    installation id (a different server on the LAN cannot take over a paired PC).
 */
import {
  PROTOCOL_VERSION,
  WS_CLOSE_CODES,
  type ClientAdAlbum,
  type ClientAdItem,
  type ClientAdsFeed,
  type ClientCustomerInfo,
  type ClientMenu,
  type ClientMetrics,
  type ClientRequestOptions,
  type CustomerLoginResponse,
  type HardwareInfo,
  type OrderCreate,
  type RegisterDeviceResponse,
  type RegistrationPollResponse,
  type ServerCommand,
  type ServerOrderUpdate,
  type ServerRequestUpdate,
  type ServerToClientMessage,
  type SessionRequest,
  type SessionRequestCreate,
  type StationOrder,
  type ClientDisplayConfig,
  VOICE_SLOT_UP,
  volumeControlSchema,
  keyboardPolicySchema,
  KEYBOARD_SCANS,
  type KeyboardPolicy,
} from '@likapcs/shared';
import {
  APP_VERSION,
  applySelfUpdate,
  applySelfUpdateFromServer,
  checkForUpdate,
  checkUpdateFromServer,
  deviceIdentity,
  discoverServers,
  endTasks,
  firstReachable,
  hardwareInfo,
  hardwareMetrics,
  powerAction,
  probeServer,
  quitApp,
  randomToken,
  secretDelete,
  secretGet,
  secretSet,
  setWindowMode,
  setSystemVolume,
  launchCs2,
  cs2ProcessRunning,
  setKeyboardPolicy,
  setKeyboardActive,
  captureScreenFrame,
  sendRemoteInput,
  sha256Hex,
  trayUpdate,
  wolConfigure,
  type DeviceIdentity,
  type TrayLabels,
  type UpdateCheck,
  type WindowMode,
  widgetCheck,
} from './native';
import { RemoteStreamer } from './remote-stream';
import { voicePlayer } from './voice';
import { applyDesktopWallpaper } from './desktop-wallpaper';
import {
  ADMIN_GRANT_MS,
  adminBlockedFor,
  adminLoginProblem,
  afterAdminFailure,
  checkAdminLogin,
  createAdminLogin,
  isAdminUsername,
  isDefaultAdminLogin,
  parseAdminGuard,
  parseAdminLogin,
  type AdminLoginProblem,
} from './admin-login';
import {
  Clock,
  CommandGuard,
  applyDisplay,
  applyWelcome,
  withAbsoluteWallpaper,
  backoffMs,
  baseWindowModeOf,
  candidateServerUrls,
  discoveryOrder,
  initialState,
  mergeRequestPush,
  normalizeServerUrl,
  reduce,
  requestResultExpired,
  sessionView,
  type ClientState,
  type Effect,
  type OrderView,
} from './protocol';

export type Phase =
  | { phase: 'starting' }
  | { phase: 'no_server'; attempt: number }
  | { phase: 'registering'; registrationId: string | null }
  | { phase: 'rejected'; retryInSeconds: number }
  | { phase: 'needs_reissue' }
  | { phase: 'connecting'; attempt: number }
  | { phase: 'online' }
  | { phase: 'offline'; sinceMs: number; attempt: number }
  | { phase: 'incompatible'; detail: string }
  | { phase: 'updating'; percent: number | null };

export interface Pairing {
  serverUrl: string;
  installationId: string | null;
  /** 'manual' addresses are never replaced by discovery results. */
  source: 'discovery' | 'manual';
}

export interface AgentSnapshot {
  phase: Phase;
  /** Waiting after a wake request; process presence is not proof that the game is ready. */
  cs2Wake: 'waiting' | 'delayed' | 'error' | null;
  state: ClientState;
  pairing: Pairing | null;
  identity: DeviceIdentity | null;
  machineId: string | null;
  paired: boolean;
  serverNowMs: number;
  version: string;
  lastError: string | null;
  /** A server answered discovery but none of its addresses accept connections (firewall). */
  discoveryHint: { name: string; url: string } | null;
  /** Newer client version offered by the release feed (null = up to date / not checked). */
  updateAvailable: string | null;
  updateCheckedAt: number | null;
  updateError: string | null;
  /** Install updates by itself while the PC is locked and idle (default on). */
  autoUpdate: boolean;
  /** Which native window layout is showing ('panel' = settings opened from the tray). */
  windowMode: WindowMode;
  /** Lock-screen slideshow items (absolute image URLs, null for text slides); empty when ads are off. */
  ads: ClientAdItem[];
  /** 0.12.0: the same slides grouped into albums (each with its own look), in playback order. */
  adAlbums: ClientAdAlbum[];
  /** Customer signed in through the "Client" button (memory only; cleared when the PC locks). */
  customer: CustomerLoginState | null;
  /**
   * 0.11.0: the account this PC may show — the signed-in customer or the customer of the running
   * session: prepaid balance and what they owe. Fed by the login, `server.customer` pushes and
   * `GET /client/customer`; cleared when the PC locks.
   */
  account: ClientCustomerInfo | null;
  /** The customer's request on this PC: pending while the staff decide, then the answer until dismissed. */
  request: SessionRequest | null;
  /** Orders sent from this PC during the running session (newest first); cleared when the PC locks. */
  orders: OrderView[];
  /** A just-decided order the widget shows for a few seconds ("Order #3 accepted"). */
  orderFlash: { order: OrderView; untilMs: number } | null;
  /**
   * 0.42.1: this PC's admin signed in at the lock screen (Ctrl+Alt+A, checked on the PC itself,
   * no server): until this instant of the PC's clock the connection settings are open. Null =
   * nobody signed in.
   */
  adminUntil: number | null;
  /** The admin sign-in is still the one every PC starts with (shown to the admin only). */
  adminDefault: boolean;
}

/** What the lock screen's sign-in dialog learns about a name and password typed into it. */
export type AdminSignIn =
  /** This PC's admin: the settings open. */
  | { kind: 'granted' }
  /** The admin's name with a wrong password. The server may still know a staff account by it. */
  | { kind: 'wrong_password' }
  /** The admin's name after too many wrong passwords: not even looked at for `waitMs`. */
  | { kind: 'blocked'; waitMs: number }
  /** Somebody else's name: a matter for the server alone. */
  | { kind: 'other_user' };

/** Who is signed in at the PC. The token only lets this device create requests (20 min). */
export interface CustomerLoginState {
  token: string;
  expiresAt: string;
  customer: CustomerLoginResponse['customer'];
}

export type CustomerActionError =
  | 'not_paired'
  | 'network'
  | 'rate_limited'
  | 'bad_request'
  | 'invalid_credentials'
  | 'locked'
  | 'login_disabled'
  | 'blocked'
  | 'requests_disabled'
  | 'unauthorized'
  | 'session_active'
  | 'no_session'
  | 'request_pending'
  | 'conflict'
  | 'validation_error'
  | 'not_found'
  | 'orders_disabled'
  | 'out_of_stock'
  | 'price_changed'
  | 'pause_disabled'
  | 'resume_disabled'
  | 'generic';

export type ManualConnectResult =
  | { ok: true; url: string; name: string; version: string }
  | {
      ok: false;
      reason:
        'invalid' | 'timeout' | 'unreachable' | 'http' | 'not_likapcs' | 'different_installation';
      url?: string;
      name?: string;
    };

const KEYS = {
  pairing: 'pairing',
  registration: 'registration',
  token: 'device-token',
  machineFallback: 'machine-id-fallback',
  language: 'language',
  autoUpdate: 'auto-update',
  /** 0.42.1: salted hash of the admin sign-in the owner chose (absent = the starting one). */
  adminLogin: 'admin-login',
  /** 0.42.1: wrong admin passwords so far / blocked until. */
  adminGuard: 'admin-guard',
  /** 0.42.1: the installation this PC was last taken off: discovery looks at the others first. */
  leftInstallation: 'left-installation',
  keyboardPolicy: 'keyboard-policy',
} as const;

const REGISTRATION_POLL_MS = 5000;
const NO_SERVER_RETRY_MS = 6000;
const REJECTED_RETRY_S = 120;
const DISCOVERY_AFTER_FAILURES = 6;
const PROBE_TIMEOUT_MS = 2500;
/** First self-update check shortly after start, then periodically (also triggered by Admin). */
const UPDATE_FIRST_CHECK_MS = 2 * 60_000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60_000;
const UPDATE_RETRY_MS = 30 * 60_000;
/** Safety net behind the `server.display` push (a missed push must not keep stale ads for long). */
// 0.19.3: 60 s, so a product that runs out of stock leaves the screen within a minute.
const ADS_REFRESH_MS = 60_000;
/** How long "Order #3 accepted" stays in the widget. */
const ORDER_FLASH_MS = 8000;

/** The PC keeps only what it shows of an order (no ids of staff, sales or customers). */
function orderViewOf(order: StationOrder | ServerOrderUpdate['order']): OrderView {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    settlement: order.settlement,
    totalCents: order.totalCents,
    reason: order.reason,
    items: order.items.map((i) => ({
      name: i.name,
      quantity: 'quantity' in i ? i.quantity : Math.round(i.quantityMilli / 1000),
      lineTotalCents: i.lineTotalCents,
    })),
    requestedAt: order.requestedAt,
    decidedAt: order.decidedAt,
    preparedAt: 'preparedAt' in order ? (order.preparedAt ?? null) : null,
  };
}

type Listener = () => void;

export class Agent {
  private snapshot: AgentSnapshot = {
    phase: { phase: 'starting' },
    cs2Wake: null,
    state: initialState,
    pairing: null,
    identity: null,
    machineId: null,
    paired: false,
    serverNowMs: Date.now(),
    version: APP_VERSION,
    lastError: null,
    discoveryHint: null,
    updateAvailable: null,
    updateCheckedAt: null,
    updateError: null,
    autoUpdate: true,
    windowMode: 'locked',
    ads: [],
    adAlbums: [],
    customer: null,
    account: null,
    request: null,
    orders: [],
    orderFlash: null,
    adminUntil: null,
    adminDefault: false,
  };
  private readonly listeners = new Set<Listener>();
  private cs2WakeTimer: ReturnType<typeof setTimeout> | null = null;
  private cs2WakeGeneration = 0;

  private startWakeCs2(): void {
    const generation = ++this.cs2WakeGeneration;
    if (this.cs2WakeTimer) clearTimeout(this.cs2WakeTimer);
    const started = Date.now();
    this.set({ cs2Wake: 'waiting' });
    let launched = false;
    const step = async (): Promise<void> => {
      if (generation !== this.cs2WakeGeneration || this.stopped) return;
      try {
        if (!launched) {
          await launchCs2();
          launched = true;
        }
        const running = await cs2ProcessRunning();
        if (generation !== this.cs2WakeGeneration || this.stopped) return;
        if (running && Date.now() - started >= 30_000) {
          this.set({ cs2Wake: null });
          return;
        }
        this.set({ cs2Wake: Date.now() - started >= 30_000 ? 'delayed' : 'waiting' });
      } catch {
        if (generation !== this.cs2WakeGeneration || this.stopped) return;
        this.set({ cs2Wake: 'error' });
      }
      this.cs2WakeTimer = setTimeout(() => void step(), launched ? 5_000 : 30_000);
    };
    void step();
  }

  private updateTimer: ReturnType<typeof setTimeout> | null = null;
  private trayLabels: ((snap: AgentSnapshot) => TrayLabels) | null = null;
  private lastTrayKey = '';
  private readonly clock = new Clock();
  private guard = new CommandGuard();
  private socket: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastAckAt = 0;
  private heartbeatIntervalMs = 10_000;
  private started = false;
  private stopped = false;
  /** Live screen (remote view): sends frames only while the server asks for them. */
  private readonly remoteStreamer = new RemoteStreamer({
    capture: captureScreenFrame,
    send: (frame) => this.send(frame),
  });
  private wake: (() => void) | null = null;
  private readonly startedAt = Date.now();
  private tick: ReturnType<typeof setInterval> | null = null;
  private keyboardQueue: Promise<void> = Promise.resolve();
  private keyboardEnabled = false;
  private queueKeyboard(job: () => Promise<void>): void {
    this.keyboardQueue = this.keyboardQueue.then(job).catch((err: unknown) => {
      console.error('keyboard policy:', err);
    });
  }
  private applyKeyboard(policy: KeyboardPolicy, offset: number, persist: boolean): void {
    const parsed = keyboardPolicySchema.safeParse(policy);
    if (!parsed.success) return;
    const rules = parsed.data.rules.map((r) => ({
      scan: KEYBOARD_SCANS[r.code]!,
      blockAt: Math.max(0, r.blockAt - offset),
    }));
    const installationId = this.snapshot.pairing?.installationId ?? null;
    this.queueKeyboard(async () => {
      await setKeyboardPolicy(rules);
      if (persist)
        await secretSet(
          KEYS.keyboardPolicy,
          JSON.stringify({ policy: parsed.data, installationId, offset }),
        );
    });
  }

  private hardware: HardwareInfo | null = null;
  private metricsInFlight = false;
  private ads: ClientAdItem[] = [];
  private adAlbums: ClientAdAlbum[] = [];
  private adsLoadedAt = 0;
  /** A timed-out feed must never leave stale promotional prices on screen. */
  adsFresh(): boolean {
    return this.adsLoadedAt > 0 && Date.now() - this.adsLoadedAt < ADS_REFRESH_MS + 15_000;
  }
  private adsLoading = false;
  /** Server-announced instant the slideshow changes by itself (a promo or schedule starts/ends). */
  private adsNextChangeTimer: ReturnType<typeof setTimeout> | null = null;

  // ─── store ────────────────────────────────────────────────────────────────
  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = (): AgentSnapshot => this.snapshot;
  private set(patch: Partial<AgentSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) l();
    this.refreshTray();
  }
  private setPhase(phase: Phase): void {
    this.set({ phase });
  }
  private setState(state: ClientState): void {
    const keyboardEnabled = state.mode === 'session' && state.session?.status === 'active';
    if (keyboardEnabled !== this.keyboardEnabled) {
      this.keyboardEnabled = keyboardEnabled;
      this.queueKeyboard(() => setKeyboardActive(keyboardEnabled));
    }
    const modeChanged = state.mode !== this.snapshot.state.mode;
    // Locking signs the customer out: the next person at the PC must not inherit the login.
    const customer = modeChanged && state.mode === 'locked' ? null : this.snapshot.customer;
    // A lock ⇄ session flip is the answer itself (approved → the session runs; ended → locked):
    // an already-decided request would only linger as stale text, so it goes with the flip.
    const request =
      modeChanged && this.snapshot.request?.status !== 'pending' ? null : this.snapshot.request;
    // Orders belong to the session: once the PC locks they are the desk's business, not the screen's.
    const orders = modeChanged && state.mode === 'locked' ? [] : this.snapshot.orders;
    const orderFlash = modeChanged && state.mode === 'locked' ? null : this.snapshot.orderFlash;
    const account = modeChanged && state.mode === 'locked' ? null : this.snapshot.account;
    // 0.42.1: the admin's sign-in belongs to the lock screen and ends when the PC leaves it.
    const adminUntil = state.mode === 'locked' ? this.snapshot.adminUntil : null;
    this.set({ state, customer, request, orders, orderFlash, account, adminUntil });
    // A session just started (approved request, staff start): find out whose it is so the widget
    // can show their balance. Nothing is shown until the server answers.
    if (modeChanged && state.mode === 'session') void this.refreshAccount();
    // Locked PC or paused session → full-screen cover; otherwise the widget. A pause that arrives
    // while the order / settings panel is open closes it: nothing is usable while paused.
    const base = baseWindowModeOf(state);
    if (base !== this.baseMode) {
      this.baseMode = base;
      void this.applyWindowMode(base);
    }
  }
  private baseMode: WindowMode | null = null;

  private async applyWindowMode(mode: WindowMode): Promise<void> {
    this.set({ windowMode: mode });
    await setWindowMode(mode);
    this.syncWidgetReports(mode);
  }

  /**
   * 0.17.1: while the widget is the visible window, the PC reports every 15 s (and on every
   * change) whether the customer can really see it — the desk reads the answer and the cause on
   * the station, without walking to the PC.
   */
  /** Server URL that offered the newest signed client (LAN updates, 0.17.1). */
  private lanUpdateBase: string | null = null;
  private widgetReportTimer: ReturnType<typeof setInterval> | null = null;
  /** The last answer sent (`ok` and the cause): a new cause is news to the desk too (0.35.1). */
  private lastWidgetReport: string | null = null;
  private syncWidgetReports(mode: WindowMode): void {
    if (this.widgetReportTimer) {
      clearInterval(this.widgetReportTimer);
      this.widgetReportTimer = null;
    }
    if (mode !== 'overlay') {
      this.lastWidgetReport = null;
      return;
    }
    const run = async () => {
      try {
        const check = await widgetCheck();
        const answer = `${check.ok ? 1 : 0}:${check.detail}`;
        if (answer === this.lastWidgetReport) return;
        this.lastWidgetReport = answer;
        this.send({
          type: 'client.event',
          event: 'widget_report',
          payload: { ok: check.ok, detail: check.detail, at: new Date().toISOString() },
        });
      } catch {
        /* an older native shell has nothing to report */
      }
    };
    void run();
    this.widgetReportTimer = setInterval(() => void run(), 15_000);
  }

  /**
   * Settings panel opened from the tray. Only possible while the PC is unlocked (session or
   * staff maintenance) — the lock screen itself hosts the panel otherwise (Ctrl+Alt+S).
   */
  async openPanel(): Promise<boolean> {
    if (baseWindowModeOf(this.snapshot.state) === 'locked') return false;
    await this.applyWindowMode('panel');
    return true;
  }
  async closePanel(): Promise<void> {
    if (this.snapshot.windowMode !== 'panel') return;
    await this.applyWindowMode(baseWindowModeOf(this.snapshot.state));
  }

  /**
   * Quits the client. Allowed only during a staff unlock (maintenance) or while the PC is not
   * paired yet (a technician setting it up) — never under a customer session, and never while a
   * paired PC is locked (the native side refuses that too).
   */
  async quit(): Promise<boolean> {
    const { state, paired } = this.snapshot;
    const allowed = state.mode === 'free' || !paired;
    if (!allowed) return false;
    try {
      await quitApp(!paired);
    } catch {
      return false;
    }
    this.stop();
    return true;
  }

  // ─── tray ─────────────────────────────────────────────────────────────────
  /** The UI provides translated tray texts; the agent pushes them whenever the status changes. */
  setTrayLabels(provider: (snap: AgentSnapshot) => TrayLabels): void {
    this.trayLabels = provider;
    this.lastTrayKey = '';
    this.refreshTray();
  }
  private refreshTray(): void {
    if (!this.trayLabels) return;
    const labels = this.trayLabels(this.snapshot);
    const key = JSON.stringify(labels);
    if (key === this.lastTrayKey) return;
    this.lastTrayKey = key;
    void trayUpdate(labels).catch(() => undefined);
  }

  // ─── lifecycle ────────────────────────────────────────────────────────────
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    void setWindowMode('locked');
    // A reconnect is not required to keep this PC's previous rules after a restart.
    try {
      const cached = JSON.parse((await secretGet(KEYS.keyboardPolicy)) ?? 'null') as {
        policy?: KeyboardPolicy;
        installationId?: string | null;
        offset?: number;
      } | null;
      const pairing = await this.loadPairing();
      if (
        cached?.policy &&
        pairing &&
        cached.installationId === pairing.installationId &&
        Number.isFinite(cached.offset)
      )
        this.applyKeyboard(cached.policy, cached.offset!, false);
    } catch {
      /* A damaged cache never prevents the client from starting. */
    }
    const identity = await deviceIdentity();
    let raw = identity.machineId;
    if (!raw) {
      raw = (await secretGet(KEYS.machineFallback)) ?? randomToken(16);
      await secretSet(KEYS.machineFallback, raw);
    }
    const machineId = await sha256Hex(`likapcs-client:${raw}`);
    const language = (await secretGet(KEYS.language)) === 'sq' ? 'sq' : 'en';
    const autoUpdate = (await secretGet(KEYS.autoUpdate)) !== 'off';
    this.set({ identity, machineId, autoUpdate, state: { ...this.snapshot.state, language } });
    // Hardware facts are collected once (GPU names need a short WMI query) and sent with every
    // hello. The first hello usually wins the race, so when the facts arrive while we are already
    // online they go out as an event — the Admin shows the specs without waiting for a reconnect.
    void hardwareInfo().then((hardware) => {
      this.hardware = hardware;
      if (hardware && this.snapshot.phase.phase === 'online') {
        this.send({ type: 'client.event', event: 'hardware', payload: hardware });
      }
    });
    this.tick = setInterval(() => this.onTick(), 1000);
    this.scheduleUpdateCheck(UPDATE_FIRST_CHECK_MS);
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.cs2WakeGeneration += 1;
    if (this.cs2WakeTimer) clearTimeout(this.cs2WakeTimer);
    if (this.tick) clearInterval(this.tick);
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.closeSocket(1000, 'client stopping');
    this.wake?.();
  }

  /**
   * Staff typed a server address (lock screen while unpaired, or the settings panel). The
   * address is normalised and probed first so the answer is precise: unreachable (firewall /
   * wrong network), not a LIKApcs server, or a *different* installation than the one this PC
   * is paired with (its device token would be useless there — revoke/forget first).
   */
  async connectManually(input: string): Promise<ManualConnectResult> {
    const url = normalizeServerUrl(input);
    if (!url) return { ok: false, reason: 'invalid' };
    const probe = await probeServer(url, 4000);
    if (!probe.ok) return { ok: false, reason: probe.error ?? 'unreachable', url };
    const current = this.snapshot.pairing;
    if (
      this.snapshot.paired &&
      current?.installationId &&
      probe.installationId &&
      probe.installationId !== current.installationId
    ) {
      return { ok: false, reason: 'different_installation', url, name: probe.name };
    }
    await this.savePairing({
      serverUrl: url,
      installationId: probe.installationId ?? null,
      source: 'manual',
    });
    // A typed address is the staff's own choice: it wins over "not that server again".
    await secretDelete(KEYS.leftInstallation);
    this.set({ lastError: null, discoveryHint: null });
    this.pairingEpoch += 1;
    this.closeSocket(4000, 'server changed');
    this.wake?.();
    return { ok: true, url, name: probe.name ?? 'LIKApcs', version: probe.version ?? '' };
  }

  /**
   * Forgets the pairing, device token and registration so this PC registers again (used to
   * move a PC to another server). Offered while the PC is unlocked by staff, and since 0.42.1 to
   * this PC's admin at the lock screen (no server needed: the old one may be gone for good).
   *
   * 0.42.1: it takes effect at once. Before, the running connection kept the token it had been
   * started with and simply connected again; the PC only left its server at the next restart.
   * Whatever the old server had put on the screen goes with it, and discovery looks at other
   * installations before it returns to the one just left.
   */
  async forgetPairing(): Promise<void> {
    const left = this.snapshot.pairing?.installationId ?? null;
    this.pairingEpoch += 1;
    await secretDelete(KEYS.token);
    await secretDelete(KEYS.registration);
    await secretDelete(KEYS.pairing);
    await secretDelete(KEYS.keyboardPolicy).catch(() => undefined);
    this.applyKeyboard({ rules: [] }, 0, false);
    this.queueKeyboard(() => secretDelete(KEYS.keyboardPolicy));
    if (left) await secretSet(KEYS.leftInstallation, left);
    const { state } = this.snapshot;
    // A PC unlocked by staff stays unlocked until that unlock runs out, as before.
    const kept = state.mode === 'free' ? { mode: state.mode, maintenance: state.maintenance } : {};
    this.setState({ ...initialState, language: state.language, ...kept });
    this.setAds([], []);
    if (this.adsNextChangeTimer) clearTimeout(this.adsNextChangeTimer);
    this.adsNextChangeTimer = null;
    this.set({
      pairing: null,
      paired: false,
      lastError: null,
      discoveryHint: null,
      customer: null,
      account: null,
      request: null,
      orders: [],
      orderFlash: null,
    });
    this.setPhase({ phase: 'no_server', attempt: 0 });
    void applyDesktopWallpaper(null);
    this.closeSocket(4000, 'pairing reset');
    this.wake?.();
  }

  // ─── this PC's admin (0.42.1) ─────────────────────────────────────────────
  /**
   * Counts every change of the pairing (forgotten, another address typed). The connection and
   * registration loops remember the count they started with and stop when it has moved on.
   */
  private pairingEpoch = 0;

  /**
   * The name and password typed at the lock screen (Ctrl+Alt+A), looked at on this PC before
   * anything goes to the server. A match opens the connection settings for a few minutes; no
   * server is asked, so it also works on a PC whose server will never answer again.
   */
  async adminSignIn(username: string, password: string): Promise<AdminSignIn> {
    // The lock screen only: a running session or a staff unlock is the server's business.
    if (this.snapshot.state.mode !== 'locked') return { kind: 'other_user' };
    try {
      const stored = parseAdminLogin(await secretGet(KEYS.adminLogin));
      if (!isAdminUsername(stored, username)) return { kind: 'other_user' };
      const guard = parseAdminGuard(await secretGet(KEYS.adminGuard));
      const waitMs = adminBlockedFor(guard, Date.now());
      if (waitMs > 0) return { kind: 'blocked', waitMs };
      if ((await checkAdminLogin(stored, username, password)) !== 'ok')
        return { kind: 'wrong_password' };
      if (this.snapshot.state.mode !== 'locked') return { kind: 'other_user' };
      await secretDelete(KEYS.adminGuard);
      this.set({ adminUntil: Date.now() + ADMIN_GRANT_MS, adminDefault: stored === null });
      return { kind: 'granted' };
    } catch {
      // The secret store did not answer: the dialog goes on to the server, as before 0.42.1.
      return { kind: 'other_user' };
    }
  }

  /** Local emergency maintenance unlock: no session and no server request are created. */
  async localAdminUnlock(username: string, password: string): Promise<AdminSignIn> {
    const result = await this.adminSignIn(username, password);
    if (result.kind !== 'granted') return result;
    if (this.snapshot.state.mode !== 'locked' || this.snapshot.state.session) {
      this.adminSignOut();
      return { kind: 'other_user' };
    }
    this.setState({
      ...this.snapshot.state,
      mode: 'free',
      maintenance: { untilServerMs: this.clock.now() + 15 * 60_000, byName: username.trim() },
    });
    return result;
  }

  /**
   * A wrong admin password that the server did not accept as a staff account either. Counted
   * across restarts; answers how long the sign-in now stays shut (0 = not yet).
   */
  async adminFailed(): Promise<number> {
    const now = Date.now();
    try {
      const guard = afterAdminFailure(parseAdminGuard(await secretGet(KEYS.adminGuard)), now);
      await secretSet(KEYS.adminGuard, JSON.stringify(guard));
      return adminBlockedFor(guard, now);
    } catch {
      return 0;
    }
  }

  adminSignOut(): void {
    if (this.snapshot.adminUntil !== null) this.set({ adminUntil: null });
  }

  private adminActive(): boolean {
    const { adminUntil } = this.snapshot;
    return adminUntil !== null && adminUntil > Date.now();
  }

  /**
   * The admin chooses another name and password for this PC. Typing the starting pair again
   * removes the record, so the PC says truthfully that it is back on the starting sign-in.
   */
  async adminChangeLogin(
    username: string,
    password: string,
    repeat: string,
  ): Promise<'ok' | 'expired' | 'not_saved' | AdminLoginProblem> {
    if (!this.adminActive()) return 'expired';
    const problem = adminLoginProblem(username, password, repeat);
    if (problem) return problem;
    try {
      if (isDefaultAdminLogin(username, password)) {
        await secretDelete(KEYS.adminLogin);
        this.set({ adminDefault: true });
        return 'ok';
      }
      const record = await createAdminLogin(username, password);
      await secretSet(KEYS.adminLogin, JSON.stringify(record));
      // Read back: "saved" must mean the next sign-in really is the new one.
      if (
        (await checkAdminLogin(
          parseAdminLogin(await secretGet(KEYS.adminLogin)),
          username,
          password,
        )) !== 'ok'
      )
        return 'not_saved';
      this.set({ adminDefault: false });
      return 'ok';
    } catch {
      return 'not_saved';
    }
  }

  // ─── self-update ──────────────────────────────────────────────────────────
  private scheduleUpdateCheck(delayMs: number): void {
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => void this.checkUpdates('scheduled'), delayMs);
  }

  /**
   * Looks for a newer signed client. Scheduled checks install it by themselves only when the
   * PC is locked with no session (never under a customer) and auto-update is on; otherwise
   * the version is just remembered and offered in the settings panel.
   */
  async checkUpdates(trigger: 'scheduled' | 'manual'): Promise<UpdateCheck> {
    // LAN first (0.17.1): an offline PC never reaches GitHub; the desk publishes the installer
    // to the server instead. GitHub stays the fallback when the server has nothing newer.
    let result: UpdateCheck = { status: 'none' };
    const pairing = this.snapshot.pairing;
    if (pairing) {
      const lan = await checkUpdateFromServer(pairing.serverUrl);
      if (lan.status === 'available') {
        this.lanUpdateBase = pairing.serverUrl;
        result = lan;
      }
    }
    if (result.status !== 'available') {
      this.lanUpdateBase = null;
      result = await checkForUpdate();
    }
    this.set({
      updateCheckedAt: Date.now(),
      updateAvailable: result.status === 'available' ? (result.version ?? null) : null,
      updateError: result.status === 'failed' ? (result.error ?? 'failed') : null,
    });
    if (result.status === 'available' && trigger === 'scheduled' && this.canAutoInstall()) {
      await this.selfUpdate('scheduled');
    }
    const next =
      result.status === 'failed' || result.status === 'available'
        ? UPDATE_RETRY_MS
        : UPDATE_CHECK_INTERVAL_MS;
    this.scheduleUpdateCheck(next);
    return result;
  }

  private canAutoInstall(): boolean {
    const { state, phase } = this.snapshot;
    return (
      this.snapshot.autoUpdate &&
      state.mode === 'locked' &&
      !state.session &&
      phase.phase !== 'updating' &&
      this.snapshot.windowMode !== 'panel'
    );
  }

  /** Staff pressed "Install now". Refused during a customer session. */
  async installUpdateNow(): Promise<boolean> {
    if (this.snapshot.state.session || this.snapshot.phase.phase === 'updating') return false;
    await this.selfUpdate('manual');
    return true;
  }

  async setAutoUpdate(on: boolean): Promise<void> {
    await secretSet(KEYS.autoUpdate, on ? 'on' : 'off');
    this.set({ autoUpdate: on });
  }

  async setLanguage(language: 'en' | 'sq'): Promise<void> {
    await secretSet(KEYS.language, language);
    this.setState({ ...this.snapshot.state, language });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private async loop(): Promise<void> {
    let noServerAttempt = 0;
    while (!this.stopped) {
      // 0.42.1: one round works with the pairing as it stood when the round began. Forgetting
      // it or typing another address moves `pairingEpoch` on; whatever this round still holds
      // (an address, a registration, a token) is then history and the next round starts over.
      const epoch = this.pairingEpoch;
      try {
        const pairing = await this.resolveServer(noServerAttempt);
        if (this.pairingEpoch !== epoch) continue;
        if (!pairing) {
          noServerAttempt += 1;
          await this.sleep(NO_SERVER_RETRY_MS);
          continue;
        }
        noServerAttempt = 0;
        const token = await this.ensureToken(pairing, epoch);
        if (!token) continue; // server unreachable or registration state changed → re-resolve
        await this.runConnection(pairing, token, epoch);
      } catch (err) {
        // 0.42.1: something outside the protocol failed (the PC's secret store did not answer,
        // for one). Before, that ended this loop for good and the PC sat on "connecting" until
        // the client was restarted; now the round is given up and the next one tries again.
        if (this.stopped) return;
        this.set({ lastError: err instanceof Error ? err.message : String(err) });
        await this.sleep(NO_SERVER_RETRY_MS);
      }
    }
  }

  // ─── server resolution ────────────────────────────────────────────────────
  private async loadPairing(): Promise<Pairing | null> {
    const raw = await secretGet(KEYS.pairing);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Pairing;
    } catch {
      return null;
    }
  }
  private async savePairing(pairing: Pairing): Promise<void> {
    await secretSet(KEYS.pairing, JSON.stringify(pairing));
    this.set({ pairing });
  }

  private async resolveServer(attempt: number): Promise<Pairing | null> {
    const stored = this.snapshot.pairing ?? (await this.loadPairing());
    if (stored) {
      this.set({ pairing: stored });
      return stored;
    }
    // Browser/dev build: same origin via the Vite proxy.
    if (typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
      const pairing: Pairing = {
        serverUrl: window.location.origin,
        installationId: null,
        source: 'manual',
      };
      await this.savePairing(pairing);
      return pairing;
    }
    this.setPhase({ phase: 'no_server', attempt });
    const epoch = this.pairingEpoch;
    const answered = await discoverServers(2500).catch(() => []);
    // 0.42.1: a PC taken off a server looks at every other installation first. (The note is a
    // preference only: when it cannot be read, the answers are taken as they came.)
    const left = await secretGet(KEYS.leftInstallation).catch(() => null);
    const found = discoveryOrder(answered, left);
    for (const server of found) {
      // The staff typed an address (or forgot the pairing again) while the search ran: what
      // they chose stands, a discovered server must not replace it (`loop()` starts over).
      if (this.pairingEpoch !== epoch) return null;
      // A server may advertise several addresses (virtual adapters, Wi-Fi + Ethernet); only an
      // address that actually answers HTTP is saved — the reply's source address is tried first.
      const candidates = candidateServerUrls(server);
      const probe = await firstReachable(candidates, PROBE_TIMEOUT_MS);
      if (this.pairingEpoch !== epoch) return null;
      if (!probe) {
        this.set({
          discoveryHint: { name: server.name, url: candidates[0] ?? '' },
          lastError: null,
        });
        continue;
      }
      const pairing: Pairing = {
        serverUrl: probe.url,
        installationId: server.installationId,
        source: 'discovery',
      };
      await this.savePairing(pairing);
      this.set({ discoveryHint: null, lastError: null });
      return pairing;
    }
    return null;
  }

  /** After repeated failures, look for the pinned installation again (its IP may have changed). */
  private async rediscover(pairing: Pairing): Promise<void> {
    if (pairing.source !== 'discovery' || !pairing.installationId) return;
    const epoch = this.pairingEpoch;
    const found = await discoverServers(2500).catch(() => []);
    const same = found.find((s) => s.installationId === pairing.installationId);
    if (!same) return;
    const probe = await firstReachable(candidateServerUrls(same), PROBE_TIMEOUT_MS);
    // Forgotten or changed while the search ran: the old pairing must not come back.
    if (this.pairingEpoch !== epoch) return;
    if (probe && probe.url !== pairing.serverUrl) {
      await this.savePairing({ ...pairing, serverUrl: probe.url });
    }
  }

  // ─── registration ─────────────────────────────────────────────────────────
  private async api<T>(
    pairing: Pairing,
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${pairing.serverUrl}/api/v1${path}`, {
        ...init,
        signal: controller.signal,
      });
      const text = await res.text();
      return { status: res.status, body: text ? (JSON.parse(text) as T) : null };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 0.42.1 (`epoch`): a pairing forgotten or changed while this waits ends the wait; nothing the
   * old server still answers is stored or acted on, and a token read a moment before it was
   * deleted is not used.
   */
  private async ensureToken(pairing: Pairing, epoch: number): Promise<string | null> {
    const existing = await secretGet(KEYS.token);
    if (this.pairingEpoch !== epoch) return null;
    if (existing) {
      this.set({ paired: true });
      return existing;
    }
    this.set({ paired: false });
    const identity = this.snapshot.identity!;
    const machineId = this.snapshot.machineId!;

    // Registration record survives restarts so the same registration keeps polling.
    let registration: { id: string; secret: string } | null = null;
    const storedReg = await secretGet(KEYS.registration);
    if (storedReg) {
      try {
        registration = JSON.parse(storedReg) as { id: string; secret: string };
      } catch {
        registration = null;
      }
    }

    try {
      if (!registration) {
        const secret = randomToken(32);
        this.setPhase({ phase: 'registering', registrationId: null });
        const res = await this.api<RegisterDeviceResponse>(pairing, '/client/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            machineId,
            hostname: identity.hostname,
            osInfo: identity.osInfo,
            appVersion: APP_VERSION,
            registrationSecret: secret,
          }),
        });
        if (this.pairingEpoch !== epoch) return null;
        if (!res.body || (res.status !== 202 && res.status !== 200))
          throw new Error(`registration failed (${res.status})`);
        registration = { id: res.body.registrationId, secret };
        await secretSet(KEYS.registration, JSON.stringify(registration));
      }
      this.setPhase({ phase: 'registering', registrationId: registration.id });

      while (!this.stopped) {
        if (this.pairingEpoch !== epoch) return null;
        const poll = await this.api<RegistrationPollResponse>(
          pairing,
          `/client/registration/${registration.id}?secret=${encodeURIComponent(registration.secret)}`,
        );
        if (this.pairingEpoch !== epoch) return null;
        if (poll.status === 401 || poll.status === 404) {
          // Secret no longer matches (reinstalled PC whose token is still outstanding elsewhere).
          await secretDelete(KEYS.registration);
          this.setPhase({ phase: 'needs_reissue' });
          await this.sleep(15_000);
          return null;
        }
        if (poll.status !== 200 || !poll.body)
          throw new Error(`registration poll failed (${poll.status})`);
        const body = poll.body;
        if (body.status === 'approved' && body.deviceToken) {
          await secretSet(KEYS.token, body.deviceToken);
          await secretDelete(KEYS.registration);
          await secretDelete(KEYS.leftInstallation);
          this.set({ paired: true, lastError: null });
          return body.deviceToken;
        }
        if (body.status === 'approved') {
          // Approved earlier and the token was already collected by another install of this PC.
          await secretDelete(KEYS.registration);
          this.setPhase({ phase: 'needs_reissue' });
          await this.sleep(15_000);
          return null;
        }
        if (body.status === 'rejected' || body.status === 'revoked') {
          await secretDelete(KEYS.registration);
          this.setPhase({ phase: 'rejected', retryInSeconds: REJECTED_RETRY_S });
          await this.sleep(REJECTED_RETRY_S * 1000);
          return null;
        }
        this.setPhase({ phase: 'registering', registrationId: registration.id });
        await this.sleep(REGISTRATION_POLL_MS);
      }
      return null;
    } catch (err) {
      if (this.pairingEpoch !== epoch) return null;
      this.set({ lastError: err instanceof Error ? err.message : String(err) });
      this.setPhase({ phase: 'no_server', attempt: 0 });
      await this.rediscover(pairing);
      await this.sleep(NO_SERVER_RETRY_MS);
      return null;
    }
  }

  // ─── realtime connection ──────────────────────────────────────────────────
  private closeSocket(code: number, reason: string): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    if (this.widgetReportTimer) clearInterval(this.widgetReportTimer);
    this.widgetReportTimer = null;
    const s = this.socket;
    this.socket = null;
    if (s && (s.readyState === WebSocket.OPEN || s.readyState === WebSocket.CONNECTING)) {
      try {
        s.close(code >= 3000 && code < 5000 ? code : 1000, reason);
      } catch {
        /* ignore */
      }
    }
  }

  private send(message: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  /**
   * 0.42.1 (`epoch`): this loop holds the address and token it was started with. Once the
   * pairing is forgotten or another address is typed they are history, whatever the socket was
   * doing (open, still connecting, or waiting to try again): leave, and `loop()` starts over.
   */
  private async runConnection(pairing: Pairing, token: string, epoch: number): Promise<void> {
    let attempt = 0;
    let wasOnline = false;
    let offlineSince = 0;
    while (!this.stopped) {
      if (this.pairingEpoch !== epoch) return;
      if (wasOnline) this.setPhase({ phase: 'offline', sinceMs: offlineSince, attempt });
      else this.setPhase({ phase: 'connecting', attempt });

      const outcome = await this.connectOnce(pairing, token);
      if (this.stopped || this.pairingEpoch !== epoch) return;

      switch (outcome.kind) {
        case 'reregister':
          await secretDelete(KEYS.token);
          this.set({ paired: false, lastError: outcome.detail });
          return;
        case 'incompatible': {
          this.setPhase({ phase: 'incompatible', detail: outcome.detail });
          await this.selfUpdate('incompatible');
          await this.sleep(60_000);
          attempt = 0;
          break;
        }
        case 'server_changed':
          return;
        case 'closed': {
          if (outcome.wasOnline) {
            wasOnline = true;
            offlineSince = Date.now();
            attempt = 0;
          } else attempt += 1;
          if (attempt > 0 && attempt % DISCOVERY_AFTER_FAILURES === 0) {
            await this.rediscover(pairing);
            const current = this.snapshot.pairing;
            if (current && current.serverUrl !== pairing.serverUrl) return; // reconnect to the new address
          }
          await this.sleep(backoffMs(attempt));
          break;
        }
      }
    }
  }

  private connectOnce(
    pairing: Pairing,
    token: string,
  ): Promise<
    | { kind: 'closed'; wasOnline: boolean }
    | { kind: 'reregister'; detail: string }
    | { kind: 'incompatible'; detail: string }
    | { kind: 'server_changed' }
  > {
    return new Promise((resolve) => {
      const url = `${pairing.serverUrl.replace(/^http/, 'ws')}/ws/client`;
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch (err) {
        this.set({ lastError: err instanceof Error ? err.message : String(err) });
        resolve({ kind: 'closed', wasOnline: false });
        return;
      }
      this.socket = socket;
      this.guard = new CommandGuard();
      let online = false;
      let lastServerError: string | null = null;
      // A push can arrive while the server is still assembling an older welcome snapshot.
      let pendingKeyboardPush: KeyboardPolicy | null = null;

      const connectTimer = setTimeout(() => {
        if (!online) socket.close(4000, 'handshake timeout');
      }, 15_000);

      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: 'client.hello',
            token,
            appVersion: APP_VERSION,
            protocolVersion: PROTOCOL_VERSION,
            machineId: this.snapshot.machineId,
            ...(this.hardware ? { hardware: this.hardware } : {}),
          }),
        );
      };

      socket.onmessage = (ev) => {
        // A socket this agent already let go of (pairing forgotten, address changed) may still
        // deliver what was on its way: none of it may reach the screen any more.
        if (this.socket !== socket) return;
        let message: ServerToClientMessage;
        try {
          message = JSON.parse(String(ev.data)) as ServerToClientMessage;
        } catch {
          return;
        }
        switch (message.type) {
          case 'server.welcome': {
            online = true;
            clearTimeout(connectTimer);
            this.clock.sync(message.serverTime);
            const keyboardPolicy = pendingKeyboardPush ?? message.keyboardPolicy;
            if (keyboardPolicy) this.applyKeyboard(keyboardPolicy, this.clock.offset, true);
            pendingKeyboardPush = null;
            this.heartbeatIntervalMs = Math.max(3, message.heartbeatIntervalSeconds) * 1000;
            this.lastAckAt = Date.now();
            this.setState(applyWelcome(this.snapshot.state, this.withWallpaper(message)));
            void applyDesktopWallpaper(this.snapshot.state.display?.desktopWallpaperUrl ?? null);
            void secretSet(KEYS.language, message.language);
            this.set({ lastError: null, serverNowMs: this.clock.now() });
            this.setPhase({ phase: 'online' });
            this.startHeartbeat();
            this.refreshAds(true);
            void this.reconcileRequest(message.request?.id ?? null);
            if (message.orders) this.set({ orders: message.orders });
            if (this.snapshot.state.mode === 'session' || this.snapshot.customer)
              void this.refreshAccount();
            break;
          }
          case 'server.request':
            this.onRequestPush(message.request);
            break;
          case 'server.customer':
            // Only the customer of the running session is pushed; a signed-in customer keeps
            // their own account when the push says "nobody".
            if (message.customer || !this.snapshot.customer)
              this.set({ account: message.customer });
            break;
          case 'server.order':
            this.onOrderPush(message.order);
            break;
          case 'server.heartbeat_ack':
            this.clock.sync(message.serverTime);
            this.lastAckAt = Date.now();
            break;
          case 'server.stream':
            this.remoteStreamer.apply(message);
            break;
          case 'server.input':
            // Live control: the Admin is controlling this PC. A refused event (UAC, lock screen) is
            // dropped; the Admin sees nothing else.
            void sendRemoteInput(message.event).catch(() => undefined);
            break;
          case 'server.display':
            this.setState(applyDisplay(this.snapshot.state, this.withWallpaper(message)));
            void applyDesktopWallpaper(this.snapshot.state.display?.desktopWallpaperUrl ?? null);
            void secretSet(KEYS.language, message.language);
            this.refreshAds(true);
            break;
          case 'server.keyboard':
            if (online) this.applyKeyboard(message.policy, this.clock.offset, true);
            else pendingKeyboardPush = message.policy;
            break;
          case 'server.command':
            this.handleCommand(message);
            break;
          case 'server.error':
            lastServerError = `${message.code}: ${message.message}`;
            break;
        }
      };

      socket.onerror = () => {
        /* onclose follows */
      };

      socket.onclose = (ev) => {
        clearTimeout(connectTimer);
        this.remoteStreamer.stop();
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        if (this.socket === socket) this.socket = null;
        if (lastServerError) this.set({ lastError: lastServerError });
        if (ev.code === 4000 && ev.reason === 'server changed')
          return resolve({ kind: 'server_changed' });
        if (ev.code === WS_CLOSE_CODES.UNAUTHORIZED || ev.code === WS_CLOSE_CODES.DEVICE_REVOKED)
          return resolve({ kind: 'reregister', detail: lastServerError ?? `closed ${ev.code}` });
        if (ev.code === WS_CLOSE_CODES.INCOMPATIBLE_VERSION)
          return resolve({ kind: 'incompatible', detail: lastServerError ?? ev.reason });
        resolve({ kind: 'closed', wasOnline: online });
      };
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (Date.now() - this.lastAckAt > this.heartbeatIntervalMs * 3) {
        this.closeSocket(4000, 'heartbeat timeout');
        return;
      }
      void this.sendHeartbeat();
    }, this.heartbeatIntervalMs);
  }

  /** One heartbeat with the live load attached (never waits on a slow sensor read twice). */
  private async sendHeartbeat(): Promise<void> {
    let live: Omit<ClientMetrics, 'uptimeSeconds'> | null = null;
    if (!this.metricsInFlight) {
      this.metricsInFlight = true;
      try {
        live = await hardwareMetrics();
      } finally {
        this.metricsInFlight = false;
      }
    }
    const { state } = this.snapshot;
    this.send({
      type: 'client.heartbeat',
      ts: new Date(this.clock.now()).toISOString(),
      sessionId: state.session?.id ?? null,
      locked: state.mode === 'locked',
      metrics: { ...(live ?? {}), uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000) },
    });
  }

  // ─── Lock-screen slideshow ───────────────────────────────────────────────────

  /** Makes this PC's wallpaper URL absolute (0.20.0) on the welcome and display messages. */
  private withWallpaper<T extends { display?: ClientDisplayConfig }>(message: T): T {
    if (!message.display) return message;
    const base = this.snapshot.pairing?.serverUrl ?? '';
    return { ...message, display: withAbsoluteWallpaper(message.display, base) };
  }

  /** The owner's ads (Admin › Ads) for the lock screen; refreshed on connect, on `server.display`, every 10 min. */
  private refreshAds(force = false): void {
    const { pairing, state } = this.snapshot;
    if (!pairing || !(state.display?.ads.enabled || state.display?.sessionAd?.enabled)) {
      if (!(state.display?.ads.enabled || state.display?.sessionAd?.enabled) && this.ads.length > 0)
        this.setAds([], []);
      return;
    }
    if (this.adsLoading || (!force && Date.now() - this.adsLoadedAt < ADS_REFRESH_MS)) return;
    this.adsLoading = true;
    void (async () => {
      try {
        const token = await secretGet(KEYS.token);
        if (!token) return;
        const res = await this.api<Partial<ClientAdsFeed> & { items: ClientAdItem[] }>(
          pairing,
          '/client/ads',
          { headers: { authorization: `Bearer ${token}` } },
        );
        if (res.status === 200 && res.body) {
          this.adsLoadedAt = Date.now();
          const absolute = (url: string | null) =>
            url && url.startsWith('/') ? `${pairing.serverUrl}${url}` : url;
          const withUrls = (item: ClientAdItem): ClientAdItem => ({
            ...item,
            imageUrl: absolute(item.imageUrl),
            videoUrl: absolute(item.videoUrl ?? null) ?? null,
          });
          // A server older than 0.12 sends no albums: the flat list is the whole show.
          this.setAds(
            res.body.items.map(withUrls),
            (res.body.albums ?? []).map((album) => ({
              ...album,
              items: album.items.map(withUrls),
            })),
          );
          this.scheduleAdsChange(res.body.nextChangeAt ?? null);
        }
      } catch {
        /* keep the previous list; the next refresh will retry */
      } finally {
        this.adsLoading = false;
      }
    })();
  }

  /**
   * The server knows when the list changes next by itself (a promo ends at 18:00, a weekday
   * slide starts at 20:00): re-fetch right after that instant instead of waiting for the 10-min net.
   */
  private scheduleAdsChange(at: string | null): void {
    if (this.adsNextChangeTimer) clearTimeout(this.adsNextChangeTimer);
    this.adsNextChangeTimer = null;
    if (!at) return;
    const delay = Date.parse(at) - this.clock.now();
    if (!Number.isFinite(delay) || delay > ADS_REFRESH_MS) return;
    this.adsNextChangeTimer = setTimeout(
      () => {
        this.adsNextChangeTimer = null;
        // At a schedule boundary the cached price/slide is no longer trustworthy.
        this.setAds([], []);
        this.refreshAds(true);
      },
      Math.max(0, delay),
    );
  }

  private setAds(ads: ClientAdItem[], adAlbums: ClientAdAlbum[]): void {
    // Same list again (hourly refresh) → no re-render, the slideshow keeps its rhythm.
    if (
      JSON.stringify(ads) === JSON.stringify(this.ads) &&
      JSON.stringify(adAlbums) === JSON.stringify(this.adAlbums)
    )
      return;
    this.ads = ads;
    this.adAlbums = adAlbums;
    this.set({ ads, adAlbums });
  }

  private handleCommand(command: ServerCommand): void {
    const now = this.clock.now();
    const decision = this.guard.check(command, now);
    if (!decision.accept) {
      // Duplicates were already acknowledged once; everything else is reported as a failure.
      if (decision.reason !== 'duplicate')
        this.send({
          type: 'client.ack',
          commandId: command.commandId,
          ok: false,
          error: decision.reason,
        });
      return;
    }
    if (command.command === 'game.cs2') {
      if (command.payload.afterWake === true) {
        this.startWakeCs2();
        this.send({ type: 'client.ack', commandId: command.commandId, ok: true });
        return;
      }
      // Launching is independent of session/maintenance state. Never change the lock state,
      // including when talking to an older server that sends a maintenance payload.
      void launchCs2().then(
        () => this.send({ type: 'client.ack', commandId: command.commandId, ok: true }),
        (error: unknown) =>
          this.send({
            type: 'client.ack',
            commandId: command.commandId,
            ok: false,
            error: String(error),
          }),
      );
      return;
    }
    if (command.command === 'volume.set') {
      const parsed = volumeControlSchema.safeParse(command.payload);
      if (!parsed.success) {
        this.send({
          type: 'client.ack',
          commandId: command.commandId,
          ok: false,
          error: 'invalid volume',
        });
        return;
      }
      // Unlike fire-and-forget effects, acknowledge only after Windows has applied the level.
      void setSystemVolume(parsed.data.level).then(
        () => this.send({ type: 'client.ack', commandId: command.commandId, ok: true }),
        (error: unknown) =>
          this.send({
            type: 'client.ack',
            commandId: command.commandId,
            ok: false,
            error: String(error),
          }),
      );
      return;
    }
    const result = reduce(this.snapshot.state, command, now);
    this.send({
      type: 'client.ack',
      commandId: command.commandId,
      ok: result.ok,
      error: result.error,
    });
    if (!result.ok) return;
    this.setState(result.state);
    for (const effect of result.effects) void this.runEffect(effect);
  }

  private async runEffect(effect: Effect): Promise<void> {
    switch (effect.type) {
      case 'event':
        this.send({ type: 'client.event', event: effect.event, payload: effect.payload ?? {} });
        break;
      case 'power':
        // The ack went out first so staff see "ok" before the PC goes down.
        await new Promise((r) => setTimeout(r, 800));
        await powerAction(effect.action).catch((err: unknown) =>
          this.send({
            type: 'client.event',
            event: 'error',
            payload: { action: effect.action, error: String(err) },
          }),
        );
        break;
      case 'update':
        await this.selfUpdate('command');
        break;
      case 'voice':
        // 0.35.0: say it ("Edhe 5 minuta"); the settings decide what is played, if anything.
        void voicePlayer.announce(this.snapshot.state.display?.voice, effect.slot);
        break;
      case 'end_tasks': {
        // End Task (0.17.0): `taskkill` needs a moment per program; the ack already went out, so
        // the desk first sees the button pressed and then what the PC actually closed.
        const outcome = await endTasks(effect.exes).catch((err: unknown) => ({
          closed: [],
          notRunning: [] as string[],
          failed: effect.exes.map((exe) => ({ exe, error: String(err) })),
          skipped: effect.skipped,
        }));
        this.send({
          type: 'client.event',
          event: 'tasks_ended',
          payload: {
            ...outcome,
            // Both layers filter on their own (protocol.ts and the Rust side): report the union.
            skipped: [...new Set([...effect.skipped, ...outcome.skipped])],
          },
        });
        break;
      }
      case 'wol_configure': {
        // Can take a while (UAC prompt on this PC); the ack already went out, the outcome is
        // reported as an event and the adapters are re-sent so the Admin's badge updates.
        const outcome = await wolConfigure().catch((err: unknown) => ({
          ok: false,
          message: String(err),
          elevated: false,
          hardware: null,
        }));
        this.send({
          type: 'client.event',
          event: 'wol_configured',
          payload: { ok: outcome.ok, message: outcome.message, elevated: outcome.elevated },
        });
        if (outcome.hardware)
          this.send({ type: 'client.event', event: 'hardware', payload: outcome.hardware });
        break;
      }
    }
  }

  private async selfUpdate(
    trigger: 'command' | 'incompatible' | 'scheduled' | 'manual',
  ): Promise<void> {
    const previous = this.snapshot.phase;
    this.setPhase({ phase: 'updating', percent: null });
    this.send({
      type: 'client.event',
      event: 'update_status',
      payload: { status: 'checking', trigger },
    });
    const outcome = this.lanUpdateBase
      ? await applySelfUpdateFromServer(this.lanUpdateBase, (percent) =>
          this.setPhase({ phase: 'updating', percent }),
        )
      : await applySelfUpdate((percent) => this.setPhase({ phase: 'updating', percent }));
    this.send({
      type: 'client.event',
      event: 'update_status',
      payload: {
        status: outcome.status,
        version: outcome.version ?? null,
        error: outcome.error ?? null,
        trigger,
      },
    });
    if (outcome.status !== 'installed')
      this.setPhase(previous.phase === 'updating' ? { phase: 'online' } : previous);
  }

  // ─── staff unlock at the PC (maintenance) ─────────────────────────────────
  /**
   * Sends the staff member's own credentials to the server, which verifies them, checks the
   * `stations.unlock` permission and answers with the `unlock` command over the WebSocket. The
   * client never decides on its own; this just relays. Resolves with the grant end time.
   */
  async staffUnlock(
    username: string,
    password: string,
  ): Promise<{ ok: true; until: string; byName: string } | { ok: false; error: string }> {
    const { pairing } = this.snapshot;
    const token = await secretGet(KEYS.token);
    if (!pairing || !token) return { ok: false, error: 'not_paired' };
    try {
      const res = await this.api<
        { until: string; byName: string } | { error: { code: string; message: string } }
      >(pairing, '/client/staff-unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ username, password }),
      });
      if (res.status === 200 && res.body && 'until' in res.body) {
        return { ok: true, until: res.body.until, byName: res.body.byName };
      }
      const code =
        res.body && 'error' in res.body
          ? res.body.error.code
          : res.status === 429
            ? 'rate_limited'
            : `http_${res.status}`;
      return { ok: false, error: code };
    } catch {
      return { ok: false, error: 'network' };
    }
  }

  /** Staff ended the maintenance unlock: lock immediately, then tell the server. */
  async staffLock(): Promise<void> {
    const { state } = this.snapshot;
    if (state.mode === 'free') {
      this.setState({ ...state, mode: 'locked', maintenance: null });
      this.send({ type: 'client.event', event: 'maintenance_ended', payload: { reason: 'staff' } });
    }
    const { pairing } = this.snapshot;
    const token = await secretGet(KEYS.token);
    if (!pairing || !token) return;
    await this.api(pairing, '/client/staff-lock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: '{}',
    }).catch(() => undefined);
  }

  // ─── customer login + session requests (0.9.0) ────────────────────────────
  // The PC never unlocks or extends by itself here: these calls only create / cancel a request
  // record on the server. Staff answer in LIKApcs; an approval arrives as the usual
  // `session.start` / `session.extend` command, the decision itself as `server.request`.

  private async customerCall<T>(
    path: string,
    init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; customer?: boolean },
  ): Promise<{ ok: true; body: T } | { ok: false; error: CustomerActionError; until?: string }> {
    const { pairing } = this.snapshot;
    const token = await secretGet(KEYS.token);
    if (!pairing || !token) return { ok: false, error: 'not_paired' };
    // No content-type without a body: Fastify rejects an empty JSON body (DELETE / GET).
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    };
    if (init.customer) {
      const customer = this.snapshot.customer;
      if (!customer || Date.parse(customer.expiresAt) <= Date.now()) {
        this.set({ customer: null });
        return { ok: false, error: 'unauthorized' };
      }
      headers['x-customer-token'] = customer.token;
    }
    try {
      const res = await this.api<T | { error: { code: string; details?: { until?: string } } }>(
        pairing,
        path,
        {
          method: init.method,
          headers,
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        },
      );
      if (res.status >= 200 && res.status < 300) return { ok: true, body: res.body as T };
      const err =
        res.body && typeof res.body === 'object' && 'error' in res.body ? res.body.error : null;
      const code = err?.code ?? (res.status === 429 ? 'rate_limited' : 'generic');
      if (code === 'unauthorized' && init.customer) this.set({ customer: null });
      const known: CustomerActionError[] = [
        'rate_limited',
        'bad_request',
        'invalid_credentials',
        'locked',
        'login_disabled',
        'blocked',
        'requests_disabled',
        'unauthorized',
        'session_active',
        'no_session',
        'request_pending',
        'conflict',
        'validation_error',
        'not_found',
        'orders_disabled',
        'out_of_stock',
        'price_changed',
        'pause_disabled',
        'resume_disabled',
      ];
      return {
        ok: false,
        error: known.includes(code as CustomerActionError)
          ? (code as CustomerActionError)
          : 'generic',
        ...(err?.details?.until ? { until: err.details.until } : {}),
      };
    } catch {
      return { ok: false, error: 'network' };
    }
  }

  /** Customer signs in with the username + PIN the staff gave them (verified by the server). */
  async customerLogin(
    username: string,
    password: string,
  ): Promise<
    | { ok: true; customer: CustomerLoginResponse['customer']; pending: SessionRequest | null }
    | { ok: false; error: CustomerActionError; until?: string }
  > {
    const res = await this.customerCall<CustomerLoginResponse>('/client/customer-login', {
      method: 'POST',
      body: { username: username.trim().toLowerCase(), password },
    });
    if (!res.ok) return res;
    this.set({
      customer: {
        token: res.body.customerToken,
        expiresAt: res.body.expiresAt,
        customer: res.body.customer,
      },
      account: res.body.customer,
      request: res.body.pending ?? this.snapshot.request,
    });
    return { ok: true, customer: res.body.customer, pending: res.body.pending };
  }

  /** 0.20.8: starts the PC time bought without a PC — the name and the PIN from the receipt. */
  async claimTimeCredit(
    name: string,
    pin: string,
  ): Promise<{ ok: true; minutes: number } | { ok: false; error: CustomerActionError }> {
    const res = await this.customerCall<{ ok: true; minutes: number }>(
      '/client/time-credit/claim',
      { method: 'POST', body: { name: name.trim(), pin } },
    );
    return res.ok ? { ok: true, minutes: res.body.minutes } : res;
  }

  async customerLogout(): Promise<void> {
    const { customer } = this.snapshot;
    this.set({ customer: null, account: null });
    if (!customer) return;
    await this.customerCall('/client/customer-logout', { method: 'POST', body: {} }).catch(
      () => undefined,
    );
    // The running session may still belong to somebody — their balance stays on the widget.
    if (this.snapshot.state.mode === 'session') await this.refreshAccount();
  }

  /**
   * Re-reads the account the PC may show (`GET /client/customer`): the signed-in customer, else
   * the customer of the running session, else nobody. Called on session start, reconnect and when
   * the customer dialog opens — pushes may have been missed while offline.
   */
  async refreshAccount(): Promise<void> {
    const signedIn = this.customerSignedIn();
    const res = await this.customerCall<{ customer: ClientCustomerInfo | null }>(
      '/client/customer',
      { method: 'GET', ...(signedIn ? { customer: true } : {}) },
    );
    if (res.ok) this.set({ account: res.body.customer });
  }

  /** A signed-in customer whose token is still valid (null otherwise). */
  customerSignedIn(): CustomerLoginState | null {
    const { customer } = this.snapshot;
    return customer && Date.parse(customer.expiresAt) > Date.now() ? customer : null;
  }

  /** What may be requested on this PC right now (quick durations with prices, packages). */
  async requestOptions(): Promise<
    { ok: true; options: ClientRequestOptions } | { ok: false; error: CustomerActionError }
  > {
    const res = await this.customerCall<ClientRequestOptions>('/client/request-options', {
      method: 'GET',
    });
    return res.ok ? { ok: true, options: res.body } : res;
  }

  async createRequest(
    input: SessionRequestCreate,
  ): Promise<{ ok: true; request: SessionRequest } | { ok: false; error: CustomerActionError }> {
    const res = await this.customerCall<SessionRequest>('/client/session-request', {
      method: 'POST',
      body: input,
      customer: true,
    });
    if (!res.ok) return res;
    this.set({ request: res.body });
    return { ok: true, request: res.body };
  }

  /** The customer takes the waiting request back (device-scoped — no customer token needed). */
  async cancelRequest(): Promise<boolean> {
    const current = this.snapshot.request;
    if (!current || current.status !== 'pending') return false;
    const res = await this.customerCall<SessionRequest>(`/client/session-request/${current.id}`, {
      method: 'DELETE',
    });
    // The customer took it back themselves — nothing to announce on screen. (A request the staff
    // answered in the meantime comes back with its real status and stays visible.)
    if (res.ok) this.set({ request: res.body.status === 'cancelled' ? null : res.body });
    else if (res.error === 'not_found') this.set({ request: null });
    return res.ok;
  }

  /** Clears an answered request from the screen. */
  dismissRequest(): void {
    if (this.snapshot.request?.status !== 'pending') this.set({ request: null });
  }

  // ─── Orders from the seat + customer pause / resume (0.10.0) ─────────────────
  // The PC only *asks*: the menu, prices and every status come from the server; staff accept,
  // reject and settle in LIKApcs. Money never moves here.

  /** What can be ordered right now (needs a running session on this PC). */
  async loadMenu(): Promise<
    { ok: true; menu: ClientMenu } | { ok: false; error: CustomerActionError }
  > {
    const res = await this.customerCall<ClientMenu>('/client/menu', { method: 'GET' });
    if (!res.ok) return res;
    const { pairing } = this.snapshot;
    const base = pairing?.serverUrl ?? '';
    return {
      ok: true,
      menu: {
        ...res.body,
        items: res.body.items.map((item) => ({
          ...item,
          imageUrl: item.imageUrl?.startsWith('/') ? `${base}${item.imageUrl}` : item.imageUrl,
        })),
      },
    };
  }

  async placeOrder(
    input: OrderCreate,
  ): Promise<{ ok: true; order: OrderView } | { ok: false; error: CustomerActionError }> {
    const res = await this.customerCall<StationOrder>('/client/orders', {
      method: 'POST',
      body: input,
      customer: Boolean(this.customerSignedIn()),
    });
    if (!res.ok) return res;
    const order = orderViewOf(res.body);
    this.upsertOrder(order);
    return { ok: true, order };
  }

  /** The customer takes a still-pending order back. */
  async cancelOrder(id: string): Promise<boolean> {
    const res = await this.customerCall<StationOrder>(`/client/orders/${id}`, { method: 'DELETE' });
    if (res.ok) this.upsertOrder(orderViewOf(res.body));
    else if (res.error === 'not_found')
      this.set({ orders: this.snapshot.orders.filter((o) => o.id !== id) });
    return res.ok;
  }

  /** Re-reads the session's orders (panel opened, reconnect) — pushes may have been missed. */
  async refreshOrders(): Promise<void> {
    const res = await this.customerCall<{ items: StationOrder[] }>('/client/orders', {
      method: 'GET',
    });
    if (res.ok) this.set({ orders: res.body.items.map(orderViewOf) });
  }

  private upsertOrder(order: OrderView): void {
    const rest = this.snapshot.orders.filter((o) => o.id !== order.id);
    this.set({ orders: [order, ...rest].sort((a, b) => b.number - a.number).slice(0, 30) });
  }

  /** `server.order`: the desk answered — list + a short flash in the widget. */
  private onOrderPush(order: OrderView): void {
    const before = this.snapshot.orders.find((o) => o.id === order.id);
    this.upsertOrder(order);
    // A status change or the desk finishing the preparation ("on its way", 0.13.0) flashes.
    const prepared = Boolean(order.preparedAt) && !before?.preparedAt;
    if ((before?.status !== order.status && order.status !== 'pending') || prepared)
      this.set({ orderFlash: { order, untilMs: this.clock.now() + ORDER_FLASH_MS } });
  }

  dismissOrderFlash(): void {
    if (this.snapshot.orderFlash) this.set({ orderFlash: null });
  }

  /** "Pause" in the widget: the server pauses the session and mirrors `session.pause` back. */
  async customerPause(): Promise<{ ok: true } | { ok: false; error: CustomerActionError }> {
    const res = await this.customerCall<unknown>('/client/session-pause', { method: 'POST' });
    return res.ok ? { ok: true } : res;
  }

  /** "Resume" on the covered screen. */
  async customerResume(): Promise<{ ok: true } | { ok: false; error: CustomerActionError }> {
    const res = await this.customerCall<unknown>('/client/session-resume', { method: 'POST' });
    return res.ok ? { ok: true } : res;
  }

  /** On every welcome: the server's view of the pending request wins (restart / reconnect). */
  private async reconcileRequest(pendingId: string | null): Promise<void> {
    const local = this.snapshot.request;
    const id = pendingId ?? (local?.status === 'pending' ? local.id : null);
    if (!id) return;
    const res = await this.customerCall<SessionRequest>(`/client/session-request/${id}`, {
      method: 'GET',
    });
    if (res.ok) this.set({ request: res.body });
    else if (res.error === 'not_found') this.set({ request: null });
  }

  /** `server.request`: the staff answered (or the server cancelled) — show it instantly. */
  private onRequestPush(push: ServerRequestUpdate['request']): void {
    const merged = mergeRequestPush(this.snapshot.request, push);
    if (!merged) return;
    if ('request' in merged) this.set({ request: merged.request });
    else void this.reconcileRequest(merged.fetch);
  }

  // ─── 1 s tick: countdown, local expiry, notice expiry ─────────────────────
  private onTick(): void {
    const now = this.clock.now();
    const { state } = this.snapshot;
    // Offline or failed refresh: stop showing old prices after the freshness window.
    if (this.ads.length && !this.adsFresh()) this.setAds([], []);
    // 0.19.3: keep the lock-screen ads fresh (stock changes do not push to PCs).
    if (this.snapshot.phase.phase === 'online') this.refreshAds();
    let next = state;
    if (state.session && sessionView(state.session, now).expired) {
      next = { ...state, mode: 'locked', session: null };
      // 0.35.0: "Koha juaj mbaroi" — said here, where the PC locks itself; the server's
      // `session.end` that follows finds no session and stays silent.
      void voicePlayer.announce(state.display?.voice, VOICE_SLOT_UP);
      this.send({
        type: 'client.event',
        event: 'session_expired_locally',
        payload: { sessionId: state.session.id },
      });
    }
    if (state.mode === 'free' && state.maintenance && state.maintenance.untilServerMs <= now) {
      // The staff unlock ran out: lock locally right away (the server sends `lock` as well).
      next = { ...next, mode: 'locked', maintenance: null };
      this.send({
        type: 'client.event',
        event: 'maintenance_ended',
        payload: { reason: 'expired' },
      });
    }
    if (state.notice && state.notice.untilServerMs <= now) next = { ...next, notice: null };
    if (next !== state) this.setState(next);
    if (requestResultExpired(this.snapshot.request, now)) this.set({ request: null });
    if (this.snapshot.orderFlash && this.snapshot.orderFlash.untilMs <= now)
      this.set({ orderFlash: null });
    // 0.42.1: the admin's few minutes are over (the PC's own clock: no server is involved).
    if (this.snapshot.adminUntil !== null && this.snapshot.adminUntil <= Date.now())
      this.set({ adminUntil: null });
    this.set({ serverNowMs: now });
    // Periodic slideshow refresh while locked (new products / photos appear without a reconnect).
    if (next.mode === 'locked' && this.snapshot.phase.phase === 'online') this.refreshAds();
  }
}

export const agent = new Agent();
