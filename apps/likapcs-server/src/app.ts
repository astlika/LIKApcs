import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CLIENT_DISPLAY_SETTING_KEYS, WS_CLOSE_CODES, type SettingsMap } from '@likapcs/shared';
import type { ServerConfig } from './config.js';
import type { DbPool } from './db/pool.js';
import { getMigrationStatus } from './db/migrate.js';
import authPlugin from './plugins/auth.js';
import errorHandlerPlugin from './plugins/error-handler.js';
import { AppError } from './errors.js';
import { RealtimeHub } from './realtime/hub.js';
import { CommandsService } from './services/commands.js';
import { WakeService, type WakeSender } from './services/wake.js';
import { PricingService } from './services/pricing.js';
import { SessionsService } from './services/sessions.js';
import { SessionRequestsService } from './services/requests.js';
import { registerPhoneRoutes } from './routes/phone.js';
import { requestRoutes } from './routes/requests.js';
import { OrdersService } from './services/orders.js';
import { AdVideoStore } from './services/ad-videos.js';
import { orderRoutes } from './routes/orders.js';
import { pricingRoutes } from './routes/pricing.js';
import { adsRoutes } from './routes/ads.js';
import { catalogRoutes } from './routes/catalog.js';
import { salesRoutes } from './routes/sales.js';
import { AdsService } from './services/ads.js';
import { CatalogService } from './services/catalog.js';
import { MaintenanceService } from './services/maintenance.js';
import { ProductImageStore } from './services/product-images.js';
import { SalesService } from './services/sales.js';
import { TimeCreditsService } from './services/time-credits.js';
import { CashService } from './services/cash.js';
import { ExpensesService } from './services/expenses.js';
import { StaffPurchasesService } from './services/staff-purchases.js';
import { InternetAccessService } from './services/internet-access.js';
import { OffersService } from './services/offers.js';
import { CustomersService } from './services/customers.js';
import { DebtsService } from './services/debts.js';
import { StatementService } from './services/statement.js';
import { WalletService } from './services/wallet.js';
import { debtRoutes } from './routes/debts.js';
import { ReportsService } from './services/reports.js';
import { DATA_EXPORT_FOLDER, DataExportService } from './services/data-export/service.js';
import { SERVER_VERSION } from './version.js';
import { LiveService } from './services/live.js';
import { PurchasingService } from './services/purchasing.js';
import { BackupService } from './services/backups.js';
import { UpdatesService } from './services/updates.js';
import { InvoiceService } from './services/invoices.js';
import { cashRoutes } from './routes/cash.js';
import { expenseRoutes } from './routes/expenses.js';
import { staffPurchaseRoutes } from './routes/staff-purchases.js';
import { internetAccessRoutes } from './routes/internet-access.js';
import { offerRoutes } from './routes/offers.js';
import { customerRoutes } from './routes/customers.js';
import { membershipRoutes } from './routes/memberships.js';
import { MembershipsService } from './services/memberships.js';
import { reportRoutes } from './routes/reports.js';
import { dataExportRoutes } from './routes/data-export.js';
import { liveRoutes } from './routes/live.js';
import { purchasingRoutes } from './routes/purchasing.js';
import { backupRoutes } from './routes/backups.js';
import { updateRoutes } from './routes/updates.js';
import { invoiceRoutes } from './routes/invoices.js';
import { sessionRoutes } from './routes/sessions.js';
import { adminSocketRoutes } from './realtime/admin-socket.js';
import { clientSocketRoutes } from './realtime/client-socket.js';
import { auditRoutes } from './routes/audit.js';
import { searchRoutes } from './routes/search.js';
import { importRoutes } from './routes/imports.js';
import { authRoutes } from './routes/auth.js';
import { settingsRoutes } from './routes/settings.js';
import { stationRoutes } from './routes/stations.js';
import { reservationRoutes } from './routes/reservations.js';
import { looksRoutes } from './routes/looks.js';
import { voiceRoutes } from './routes/voice.js';
import { lanUpdateRoutes } from './routes/lan-updates.js';
import { systemRoutes } from './routes/system.js';
import { ManagementClient, configFromEnvironment } from './commercial/management-client.js';
import { ManagementRuntime } from './commercial/management-runtime.js';
import { drainUsageOutbox } from './commercial/usage-outbox-worker.js';
import { userRoutes } from './routes/users.js';
import { AuditQueryService } from './services/audit-query.js';
import { SearchService } from './services/search.js';
import { ImportService } from './services/imports.js';
import { AuthService } from './services/auth.js';
import { UserPreferencesService } from './services/user-preferences.js';
import { DashboardService } from './services/dashboard.js';
import { DevicesService } from './services/devices.js';
import { SettingsService } from './services/settings.js';
import { ReservationsService } from './services/reservations.js';
import { StationsService } from './services/stations.js';
import { LooksService } from './services/looks.js';
import { VoiceClipStore, VoiceService } from './services/voice.js';
import { UsersService } from './services/users.js';

export interface Services {
  settings: SettingsService;
  pricing: PricingService;
  sessions: SessionsService;
  catalog: CatalogService;
  internetAccess: InternetAccessService;
  offers: OffersService;
  ads: AdsService;
  maintenance: MaintenanceService;
  sales: SalesService;
  timeCredits: TimeCreditsService;
  cash: CashService;
  expenses: ExpensesService;
  staffPurchases: StaffPurchasesService;
  customers: CustomersService;
  memberships: MembershipsService;
  debts: DebtsService;
  wallet: WalletService;
  statements: StatementService;
  reports: ReportsService;
  dataExport: DataExportService;
  live: LiveService;
  reservations: ReservationsService;
  purchasing: PurchasingService;
  backups: BackupService;
  updates: UpdatesService;
  invoices: InvoiceService;
  users: UsersService;
  auth: AuthService;
  userPreferences: UserPreferencesService;
  stations: StationsService;
  looks: LooksService;
  voice: VoiceService;
  devices: DevicesService;
  audit: AuditQueryService;
  search: SearchService;
  imports: ImportService;
  dashboard: DashboardService;
  commands: CommandsService;
  wake: WakeService;
  requests: SessionRequestsService;
  orders: OrdersService;
}

declare module 'fastify' {
  interface FastifyInstance {
    config: ServerConfig;
    pool: DbPool;
    hub: RealtimeHub;
    services: Services;
    schemaVersion: number;
    startedAt: Date;
    /** Installation id from the embedded runtime (null with an external database). */
    installationId: string | null;
    /** Loopback-only control: token from the data directory, null when control is disabled. */
    control: { token: string | null; requestShutdown: (reason: string) => void };
  }
}

export interface BuildAppOptions {
  config: ServerConfig;
  pool: DbPool;
  logger?: boolean | object;
  /** Enables POST /system/control/stop for local tooling (installer, Admin app). */
  controlToken?: string | null;
  /** Stable installation id (embedded runtime); reported by /system/health and /system/network. */
  installationId?: string | null;
  /**
   * 0.38.0: called after a backup of ANOTHER installation was restored, with that installation's
   * id. The caller stores it (config.json, LAN discovery); from then on this server answers as
   * that installation, so the gaming PCs paired with it find this PC by themselves.
   */
  adoptInstallationId?: (installationId: string) => void | Promise<void>;
  requestShutdown?: (reason: string) => void;
  /** Set to false in tests to drive the session clock manually. */
  sessionTicker?: boolean;
  /** Set to false in tests (they call `backups.tick()` themselves). */
  backupScheduler?: boolean;
  /** Release feed for the updates dashboard (tests point it at a local server). */
  updateFeedBaseUrl?: string;
  /** Set to false in tests: no start-up update check against the feed. */
  updateCheckOnStartup?: boolean;
  /** Wake-on-LAN packet sender (tests inject a recorder instead of UDP). */
  wakeSender?: WakeSender;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, pool } = options;
  const app = Fastify({
    logger: options.logger ?? { level: config.logLevel },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    ...(config.tls
      ? {
          https: {
            cert: fs.readFileSync(config.tls.certFile),
            key: fs.readFileSync(config.tls.keyFile),
          },
        }
      : {}),
  });

  // Commercial operation is explicit opt-in; construction fails if trust/config is incomplete.
  const commercialClient =
    process.env.LIKAAPPS_COMMERCIAL_ENABLED === 'true'
      ? new ManagementClient(configFromEnvironment(process.env))
      : null;
  const commercial = commercialClient ? new ManagementRuntime(commercialClient) : null;
  const commercialWorkerEnabled = process.env.LIKAAPPS_WORKER_ENABLED === 'true';
  if (commercialWorkerEnabled && !commercial)
    throw new Error('Commercial worker requires commercial mode');
  const hub = new RealtimeHub();
  const settings = new SettingsService(pool);
  const users = new UsersService(pool, settings, hub);
  const auth = new AuthService(pool, users, settings, config.sessionHours, config.rememberDays);
  const userPreferences = new UserPreferencesService(pool);
  const stations = new StationsService(pool, hub);
  const devices = new DevicesService(pool, hub, stations);
  // 0.32.0: PC reservations (holds on PCs, released by the sweep below).
  const reservations = new ReservationsService(pool, hub, settings, stations);
  // 0.20.0: per-PC looks, wallpapers and layout presets.
  const looks = new LooksService(
    pool,
    hub,
    settings,
    stations,
    new ProductImageStore(path.join(config.uploadDir, 'wallpapers')),
  );
  // 0.35.0: the owner's own recordings for the spoken time warnings on the PCs.
  const voice = new VoiceService(
    settings,
    new VoiceClipStore(path.join(config.uploadDir, 'voice')),
  );
  // Archive / delete take the PC off the station: StationsService asks DevicesService to revoke.
  stations.useRevokeDevice((deviceId, actor) => devices.revoke(deviceId, actor));
  const audit = new AuditQueryService(pool);
  const search = new SearchService(pool);
  const dashboard = new DashboardService(pool, settings, stations, audit);
  const maintenance = new MaintenanceService(pool, hub, stations, auth, users, settings);
  const commands = new CommandsService(pool, hub, maintenance, settings);
  const wake = new WakeService(pool, stations, options.wakeSender);
  const pricing = new PricingService(pool, settings);
  const cash = new CashService(pool, settings);
  // Customer balance (0.11.0): spent inside sale / bill / debt transactions, told to the PCs.
  const wallet = new WalletService(pool, settings, cash, hub);
  const debts = new DebtsService(pool, settings, cash, wallet);
  // 0.19.0: prepaid PC time sold at the till (sales create credits, sessions redeem them).
  const timeCredits = new TimeCreditsService(pool);
  // 0.42.0: membership levels — what a member pays at the PCs and at the till.
  const memberships = new MembershipsService(pool);
  const sessions = new SessionsService(
    pool,
    hub,
    settings,
    pricing,
    stations,
    cash,
    debts,
    wallet,
    timeCredits,
    app.log,
  );
  const requests = new SessionRequestsService(pool, hub, settings, stations, {
    quote: (req) => sessions.quote(req),
    availablePackages: (stationId) => pricing.availablePackages(stationId),
  });
  sessions.useRequests(requests);
  sessions.useMemberships(memberships);
  sessions.useReservations(reservations);
  sessions.useEndTasks((stationId, actor) => commands.endTasks(stationId, 'auto', actor));
  // A revoked PC cannot show an answer any more: its waiting request is cancelled.
  devices.onRevoked(async (stationId, _deviceId, actor) => {
    await requests.cancelAndAnnounce(stationId, 'device_revoked', actor);
  });
  const productImages = new ProductImageStore(path.join(config.uploadDir, 'products'));
  const catalog = new CatalogService(pool, settings, productImages);
  const internetAccess = new InternetAccessService(pool, catalog);
  // 0.36.0: offers (products + PC minutes at one price); the sales service sells them.
  // 0.36.1: what an offer earns needs the price of its minutes outside it — the quote a sale
  // asks for PC time sold without a PC.
  const offers = new OffersService(
    pool,
    settings,
    async (minutes) =>
      (await sessions.quote({ stationId: '', billingMode: 'prepaid', minutes })).priceCents,
  );
  const ads = new AdsService(
    pool,
    productImages,
    new AdVideoStore(path.join(config.uploadDir, 'videos')),
  );
  const sales = new SalesService(pool, settings, cash, debts, wallet, timeCredits, sessions);
  sales.useMemberships(memberships);
  if (commercial) {
    sales.useCommercialGuard(() => commercial.assertAuthorized());
    sessions.useCommercialGuard(() => commercial.assertAuthorized());
  }
  // Orders from the PC (0.10.0): accepted "pay now" through the sales service, "on the bill"
  // settled inside the session's end transaction.
  const orders = new OrdersService(pool, hub, settings, stations, sales);
  sessions.useOrders(orders);
  const expenses = new ExpensesService(pool, cash);
  const staffPurchases = new StaffPurchasesService(pool);
  const customers = new CustomersService(pool, sales, sessions, memberships);
  const statements = new StatementService(pool);
  const reports = new ReportsService(pool, cash, settings);
  // 0.39.0: «Skedar për AI» — the whole business in one JSON / text file.
  const dataExport = new DataExportService(pool, settings, {
    dir: path.join(config.dataDir, DATA_EXPORT_FOLDER),
    version: SERVER_VERSION,
    log: app.log,
  });
  // Files of an earlier run cannot be reached any more (the jobs lived in memory).
  await dataExport.clearLeftovers();
  const live = new LiveService(pool, settings, cash, reports);
  const purchasing = new PurchasingService(pool, cash);
  // 0.38.0: the id can change while the server runs (a restore of another installation's backup).
  let installationId = options.installationId ?? null;
  const backups = new BackupService(pool, config.backupDir, settings, {
    schemaVersion: () => app.schemaVersion,
    uploadDir: config.uploadDir,
    keyFile: path.join(config.dataDir, 'backup-keys.json'),
    migrationsDir: config.migrationsDir,
    installationId: () => installationId,
    adoptInstallationId: async (id) => {
      await options.adoptInstallationId?.(id);
      installationId = id;
    },
    wipeUploads: async () => {
      for (const dir of ['wallpapers', 'products', 'videos', 'voice']) {
        const target = path.join(config.uploadDir, dir);
        await fsp.rm(target, { recursive: true, force: true });
        await fsp.mkdir(target, { recursive: true });
      }
    },
    afterRestore: () => {
      settings.invalidate();
      hub.broadcastToAdmins('system.restored', { at: new Date().toISOString() });
      hub.closeDevices(WS_CLOSE_CODES.SERVER_SHUTDOWN, 'data restored — reconnect');
    },
    log: app.log,
  });
  const invoices = new InvoiceService(pool, sales, settings);
  const imports = new ImportService(pool, backups, productImages);
  const updates = new UpdatesService(pool, settings, {
    schemaVersion: () => app.schemaVersion,
    startedAt: () => app.startedAt,
    onlineDeviceIds: () => hub.onlineDeviceIds(),
    deviceLastSeen: (deviceId) => hub.lastSeen(deviceId),
    feedBaseUrl: options.updateFeedBaseUrl ?? config.updateFeedBaseUrl ?? undefined,
    log: app.log,
  });

  await settings.ensureDefaults();
  const migrationStatus = await getMigrationStatus(pool, config.migrationsDir);

  app.decorate('config', config);
  app.decorate('pool', pool);
  app.decorate('hub', hub);
  app.decorate('services', {
    settings,
    users,
    auth,
    userPreferences,
    stations,
    devices,
    audit,
    search,
    imports,
    dashboard,
    commands,
    wake,
    maintenance,
    pricing,
    sessions,
    catalog,
    internetAccess,
    offers,
    ads,
    sales,
    timeCredits,
    cash,
    expenses,
    staffPurchases,
    customers,
    memberships,
    debts,
    wallet,
    statements,
    reports,
    dataExport,
    live,
    reservations,
    purchasing,
    backups,
    updates,
    invoices,
    requests,
    orders,
    looks,
    voice,
  });
  app.decorate('schemaVersion', migrationStatus.currentVersion);
  app.decorate('startedAt', new Date());
  app.decorate('installationId', { getter: () => installationId });
  app.decorate('control', {
    token: options.controlToken ?? null,
    requestShutdown: options.requestShutdown ?? (() => undefined),
  });

  // Same-origin browser requests (the phone PWA at /phone is served by this server) need no CORS
  // handling. Their Origin is this server's own host:port, so drop it before the allowlist check.
  // Any other site sends its own Origin, which never equals our Host, and is still refused.
  // 0.30.0 — after a successful write that moves money or stock (PCs and requests do not), tell the open screens (admin,
  // desktop and the phone's reports) to refresh. It is sent after the response, so the data is committed.
  const reportWrites =
    /^\/api\/v1\/(sales|cash|expenses|sessions|debts|wallet|purchasing|orders|products|stock|customers\/[^/?]+\/membership\/wifi)(\/|\?|$)/;
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || reply.statusCode >= 300) return;
    if (!reportWrites.test(request.url)) return;
    hub.broadcastToAdmins('reports.changed', null);
  });

  app.addHook('onRequest', async (request) => {
    const origin = request.headers.origin;
    if (!origin || !request.headers.host) return;
    try {
      if (new URL(origin).host === request.headers.host) delete request.headers.origin;
    } catch {
      // malformed Origin: leave it to the allowlist check below
    }
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      // Non-browser clients (Tauri on Windows, Node, curl) send no Origin header.
      if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
      return callback(
        new AppError(
          403,
          'origin_not_allowed',
          `Origin ${origin} is not allowed; add it to LIKAPCS_CORS_ORIGINS`,
        ),
        false,
      );
    },
    credentials: false,
  });
  await app.register(rateLimit, { global: false });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(errorHandlerPlugin);
  await app.register(authPlugin);

  await app.register(
    async (api) => {
      api.get('/system/commercial-status', { preHandler: api.requireAuth }, async () =>
        commercial ? commercial.status() : { enabled: false, authorized: true },
      );
      await api.register(systemRoutes);
      await api.register(authRoutes);
      await api.register(userRoutes);
      await api.register(settingsRoutes);
      await api.register(stationRoutes);
      await api.register(looksRoutes);
      await api.register(voiceRoutes);
      await api.register(lanUpdateRoutes);
      await api.register(pricingRoutes);
      await api.register(sessionRoutes);
      await api.register(requestRoutes);
      await api.register(orderRoutes);
      await api.register(catalogRoutes);
      await api.register(internetAccessRoutes);
      await api.register(offerRoutes);
      await api.register(adsRoutes);
      await api.register(salesRoutes);
      await api.register(cashRoutes);
      await api.register(expenseRoutes);
      await api.register(staffPurchaseRoutes);
      await api.register(customerRoutes);
      await api.register(membershipRoutes);
      await api.register(debtRoutes);
      await api.register(reportRoutes);
      await api.register(dataExportRoutes);
      await api.register(liveRoutes);
      await api.register(reservationRoutes);
      await api.register(purchasingRoutes);
      await api.register(backupRoutes);
      await api.register(updateRoutes);
      await api.register(invoiceRoutes);
      await api.register(auditRoutes);
      await api.register(searchRoutes);
      await api.register(importRoutes);
    },
    { prefix: '/api/v1' },
  );
  await app.register(clientSocketRoutes);
  await app.register(adminSocketRoutes);
  if (config.phoneDir) registerPhoneRoutes(app, config.phoneDir);
  if (config.desktopDir) registerPhoneRoutes(app, config.desktopDir, '/desktop');
  if (config.tabDir) registerPhoneRoutes(app, config.tabDir, '/tab');

  // Customer-screen settings → every connected PC, instantly (no reconnect needed).
  // Each PC gets its own display: the house settings plus its look and wallpaper (0.20.0).
  const pushDisplay = (all: SettingsMap) =>
    looks.pushAll(all).catch((err: unknown) => app.log.warn({ err }, 'display push failed'));
  settings.onChange((keys, all) => {
    if (!keys.some((k) => CLIENT_DISPLAY_SETTING_KEYS.includes(k))) return;
    void pushDisplay(all);
  });
  // Ads changed → same push; the PCs refetch `/client/ads` on it.
  ads.onChange(() => {
    void settings
      .getAll()
      .then(pushDisplay)
      .catch((err: unknown) => app.log.warn({ err }, 'ads push failed'));
    // Admin windows (the counter's customer display refetches `/ads/feed`).
    hub.broadcastToAdmins('ads.changed', null);
  });

  // Presence → station status broadcasts
  hub.on('device.online', (presence) => void stations.broadcastStation(presence.stationId));
  hub.on('device.offline', ({ stationId, deviceId, reason, lastHeartbeatAt }) => {
    app.log.info({ deviceId, reason }, 'device offline');
    void stations.broadcastStation(stationId);
    // 0.37.0: a connected PC is written to the database once a minute; when it goes, its exact
    // "last seen" is.
    void devices
      .deviceGone(deviceId, lastHeartbeatAt ?? null)
      .catch((err: unknown) => app.log.warn({ err, deviceId }, 'could not record last seen'));
  });

  // Background maintenance
  let sweepTimer: NodeJS.Timeout | null = null;
  let dailyTimer: NodeJS.Timeout | null = null;
  let sessionTimer: NodeJS.Timeout | null = null;
  let backupTimer: NodeJS.Timeout | null = null;
  let commercialWorkerTimer: NodeJS.Timeout | null = null;
  let commercialWorkerBusy = false;
  let firstCleanUp: NodeJS.Timeout | null = null;
  app.addHook('onReady', async () => {
    commercial?.start();
    if (commercialWorkerEnabled && commercial && commercialClient) {
      commercialWorkerTimer = setInterval(() => {
        if (commercialWorkerBusy || !commercial.status().authorized) return;
        commercialWorkerBusy = true;
        void drainUsageOutbox(pool, commercialClient)
          .catch(() => app.log.warn('Commercial outbox drain failed'))
          .finally(() => {
            commercialWorkerBusy = false;
          });
      }, 15_000);
      commercialWorkerTimer.unref();
    }
    // Version bookkeeping + optional start-up check of the release feed (never blocks start-up).
    void updates
      .recordServerStart()
      .catch((err: unknown) => app.log.error({ err }, 'could not record server version'));
    if (options.updateCheckOnStartup !== false) {
      void settings
        .get('updates.check_on_startup')
        .then((enabled) => (enabled ? updates.checkRemote(null) : null))
        .catch((err: unknown) => app.log.warn({ err }, 'start-up update check failed'));
    }
    if (options.backupScheduler !== false) {
      backupTimer = setInterval(() => {
        void backups
          .tick()
          .catch((err: unknown) => app.log.error({ err }, 'scheduled backup failed'));
      }, 30_000);
    }
    // Session clock: prepaid expiries, expiry warnings, grace handling. Not started under tests
    // (they drive `sessions.tick()` with explicit times).
    if (options.sessionTicker !== false) {
      sessionTimer = setInterval(() => void sessions.tick(), 1_000);
    }
    sweepTimer = setInterval(() => {
      void settings
        .get('stations.offline_after_seconds')
        .then((seconds) => hub.sweep(seconds * 1000))
        .catch((err: unknown) => app.log.error({ err }, 'presence sweep failed'));
      void maintenance
        .sweep()
        .catch((err: unknown) => app.log.error({ err }, 'maintenance sweep failed'));
      void reservations
        .sweep()
        .catch((err: unknown) => app.log.error({ err }, 'reservation sweep failed'));
    }, 5_000);
    // 0.37.0: the clean-up used to run only after 24 hours without a restart — a main PC that is
    // switched off every night never got there, and the heartbeat table grew without end. It now
    // runs a minute after start-up (start-up itself stays quick) and every 6 hours after that.
    const cleanUp = () => {
      void Promise.all([devices.pruneHeartbeats(7), auth.revokeExpiredSessions()]).catch(
        (err: unknown) => app.log.error({ err }, 'maintenance job failed'),
      );
    };
    firstCleanUp = setTimeout(cleanUp, 60_000);
    firstCleanUp.unref();
    dailyTimer = setInterval(cleanUp, 6 * 3600 * 1000);
  });
  app.addHook('onClose', async () => {
    commercial?.stop();
    if (commercialWorkerTimer) clearInterval(commercialWorkerTimer);
    if (sweepTimer) clearInterval(sweepTimer);
    if (dailyTimer) clearInterval(dailyTimer);
    if (sessionTimer) clearInterval(sessionTimer);
    if (backupTimer) clearInterval(backupTimer);
    if (firstCleanUp) clearTimeout(firstCleanUp);
    hub.closeAll(WS_CLOSE_CODES.SERVER_SHUTDOWN, 'server shutting down');
  });

  return app;
}
