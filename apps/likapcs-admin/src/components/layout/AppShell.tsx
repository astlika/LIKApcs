import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Contact,
  DatabaseBackup,
  RefreshCw,
  KeyRound,
  CircleHelp,
  Lock,
  LockOpen,
  Receipt,
  FileText,
  LayoutDashboard,
  LogOut,
  Maximize,
  Minimize,
  Monitor,
  Moon,
  Package,
  ReceiptText,
  Rocket,
  ScrollText,
  Search,
  Settings,
  ShoppingBag,
  ShoppingCart,
  Tag,
  Sun,
  Truck,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  HandCoins,
  Megaphone,
  Activity,
} from 'lucide-react';
import {
  PERMISSIONS,
  type CashStatusBrief,
  type DebtsOverview,
  type HealthResponse,
  type PermissionCode,
  type StationDeviceSummary,
} from '@likapcs/shared';
import { api } from '../../lib/api';
import { storage } from '../../lib/storage';
import { backfillThumbs } from '../../lib/thumbs';
import { useAdminSocket } from '../../lib/ws';
import { publishLiveStatus } from '../../lib/live-status';
import { flushOfflineQueue, getOfflineSnapshot } from '../../lib/offline-sales';
import { toggleFullscreen, useFullscreen } from '../../lib/fullscreen';
import { useI18n } from '../../i18n';
import { useAuth } from '../../state/auth';
import { useUpdates } from '../../state/updates';
import { Badge, Button, Kbd, Segmented, WebLink } from '../ui/primitives';
import { ChangePasswordDialog } from './ChangePasswordDialog';
import { CommandPalette } from './CommandPalette';
import { ShortcutsOverlay } from './ShortcutsOverlay';
import { LIKA_WEBSITE_URL } from '../../lib/desktop';
import { RequestsBell } from '../requests/requests';
import { AwaitingBillSignal } from '../sessions/AwaitingPayment';
import { LiveSaleNotifier } from '../live/LiveSaleNotifier';
import { ReservationAlerts } from '../stations/ReservationAlerts';
import { usePendingOrders } from '../orders/orders';

const ADMIN_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.0.0-dev';

interface NavEntry {
  to: string;
  icon: typeof Monitor;
  label: string;
  permission?: PermissionCode;
  badge?: number;
}

export function useTheme() {
  const [theme, setThemeState] = useState<'dark' | 'light'>(
    () => (storage.get('theme') as 'dark' | 'light' | null) ?? 'dark',
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const setTheme = useCallback((next: 'dark' | 'light') => {
    storage.set('theme', next);
    setThemeState(next);
  }, []);
  return { theme, setTheme };
}

/** True while the user is typing in a field — global single-key shortcuts stay out of the way. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function AppShell() {
  const { t, language, setLanguage } = useI18n();
  const { user, can, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const location = useLocation();
  // Respect an explicit user preference; otherwise start the sidebar collapsed on
  // compact laptop resolutions (e.g. 1366×768) to give dense tables/screens more room.
  const [collapsed, setCollapsed] = useState(() => {
    const saved = storage.get('sidebarCollapsed');
    if (saved !== null) return saved === '1';
    return typeof window !== 'undefined' && window.innerWidth <= 1366;
  });
  // On a phone-width window the sidebar is an icon rail, so the page keeps its width (0.33.0).
  const narrow = useNarrow(760);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const live = useAdminSocket(Boolean(user));
  // Punkti 4 (0.28.0): the POS reads this to choose between a live sale and the offline queue.
  // While the connection is up, queued offline sales are sent (now, then every 30 s).
  useEffect(() => {
    publishLiveStatus(live);
  }, [live]);
  useEffect(() => {
    if (live !== 'connected') return;
    const run = () => {
      if (getOfflineSnapshot().queue.some((q) => q.status === 'pending')) {
        void flushOfflineQueue();
      }
    };
    run();
    const timer = window.setInterval(run, 30_000);
    return () => window.clearInterval(timer);
  }, [live]);
  const fullscreen = useFullscreen();
  const updates = useUpdates();

  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<HealthResponse>('/system/health', { auth: false }),
    refetchInterval: 15_000,
    retry: false,
  });
  const pendingDevices = useQuery({
    queryKey: ['devices', 'pending'],
    queryFn: () => api<StationDeviceSummary[]>('/devices', { query: { status: 'pending' } }),
    enabled: can(PERMISSIONS.STATIONS_VIEW),
    refetchInterval: 30_000,
  });
  // Orders waiting from the PCs (same source as the bell).
  const pendingOrders = usePendingOrders(can(PERMISSIONS.STATIONS_VIEW));
  // Overdue "pay later" debts show as a badge so they are not forgotten.
  const debtsOverview = useQuery({
    queryKey: ['debts', 'overview'],
    queryFn: () => api<DebtsOverview>('/debts/overview'),
    enabled: can(PERMISSIONS.CUSTOMERS_VIEW),
    refetchInterval: 60_000,
  });
  // 0.37.0: only "is a shift open?" — the full status carries every movement of the shift
  // (hundreds of kB on a busy day) and this is asked every half minute and after every sale.
  const cashStatus = useQuery({
    queryKey: ['cash', 'status', 'brief'],
    queryFn: () => api<CashStatusBrief>('/cash/status', { query: { brief: true } }),
    enabled: can(PERMISSIONS.CASH_VIEW),
    refetchInterval: 30_000,
  });
  // 0.37.0: small copies of the product pictures, for the tiles (see lib/thumbs). Made in the
  // background: a while after start-up, then now and then for pictures that arrived since.
  const queryClient = useQueryClient();
  const canManageProducts = can(PERMISSIONS.PRODUCTS_MANAGE);
  useEffect(() => {
    if (!canManageProducts) return;
    const first = window.setTimeout(() => void backfillThumbs(queryClient), 15_000);
    const later = window.setInterval(() => void backfillThumbs(queryClient), 10 * 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(later);
    };
  }, [canManageProducts, queryClient]);

  // F9 flips between the two operational screens from anywhere (the POS draft survives the trip,
  // see PosCartProvider). Only offered to users who may open both.
  const navigate = useNavigate();
  const canSwitch = can(PERMISSIONS.STATIONS_VIEW) && can(PERMISSIONS.POS_SELL);
  const switchTarget = location.pathname === '/pos' ? '/stations' : '/pos';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'F9' && !e.ctrlKey && !e.altKey && !e.metaKey && canSwitch) {
        e.preventDefault();
        navigate(switchTarget);
      } else if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [canSwitch, switchTarget, navigate]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);
  useEffect(() => setMenuOpen(false), [location.pathname]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    storage.set('sidebarCollapsed', next ? '1' : '0');
  };

  const sections: { label: string; items: NavEntry[] }[] = [
    {
      label: t('nav.overview'),
      items: [
        {
          to: '/',
          icon: LayoutDashboard,
          label: t('nav.dashboard'),
          permission: PERMISSIONS.DASHBOARD_VIEW,
        },
        {
          to: '/live',
          icon: Activity,
          label: t('nav.live'),
          permission: PERMISSIONS.LIVE_VIEW,
        },
      ],
    },
    {
      label: t('nav.operations'),
      items: [
        {
          to: '/stations',
          icon: Monitor,
          label: t('nav.stations'),
          permission: PERMISSIONS.STATIONS_VIEW,
          badge: pendingDevices.data?.length,
        },
        {
          to: '/pos',
          icon: ShoppingCart,
          label: t('nav.pos'),
          permission: PERMISSIONS.POS_SELL,
        },
        {
          to: '/sales',
          icon: ReceiptText,
          label: t('nav.sales'),
          permission: PERMISSIONS.POS_SELL,
        },
        {
          to: '/orders',
          icon: ShoppingBag,
          label: t('nav.orders'),
          permission: PERMISSIONS.STATIONS_VIEW,
          badge: pendingOrders.data?.length,
        },
        {
          to: '/products',
          icon: Package,
          label: t('nav.products'),
          permission: PERMISSIONS.PRODUCTS_VIEW,
        },
        {
          to: '/ads',
          icon: Megaphone,
          label: t('nav.ads'),
          permission: PERMISSIONS.PRODUCTS_VIEW,
        },
        {
          to: '/purchases',
          icon: ShoppingBag,
          label: t('nav.purchases'),
          permission: PERMISSIONS.PURCHASES_VIEW,
        },
        {
          to: '/suppliers',
          icon: Truck,
          label: t('nav.suppliers'),
          permission: PERMISSIONS.PURCHASES_VIEW,
        },
        {
          to: '/pricing',
          icon: Tag,
          label: t('nav.pricing'),
          permission: PERMISSIONS.PRICING_MANAGE,
        },
      ],
    },
    {
      label: t('nav.finance'),
      items: [
        {
          to: '/cash',
          icon: Wallet,
          label: t('nav.cash'),
          permission: PERMISSIONS.CASH_VIEW,
        },
        {
          to: '/invoices',
          icon: FileText,
          label: t('nav.invoices'),
          permission: PERMISSIONS.INVOICES_VIEW,
        },
        {
          to: '/expenses',
          icon: Receipt,
          label: t('nav.expenses'),
          permission: PERMISSIONS.EXPENSES_VIEW,
        },
        {
          to: '/customers',
          icon: Contact,
          label: t('nav.customers'),
          permission: PERMISSIONS.CUSTOMERS_VIEW,
        },
        {
          to: '/debts',
          icon: HandCoins,
          label: t('nav.debts'),
          permission: PERMISSIONS.CUSTOMERS_VIEW,
          badge: debtsOverview.data?.overdueCount || undefined,
        },
        {
          to: '/reports',
          icon: BarChart3,
          label: t('nav.reports'),
          permission: PERMISSIONS.REPORTS_VIEW,
        },
      ],
    },
    {
      label: t('nav.management'),
      items: [
        {
          to: '/employees',
          icon: Users,
          label: t('nav.employees'),
          permission: PERMISSIONS.USERS_VIEW,
        },
        {
          to: '/audit',
          icon: ScrollText,
          label: t('nav.audit'),
          permission: PERMISSIONS.AUDIT_VIEW,
        },
        {
          to: '/backups',
          icon: DatabaseBackup,
          label: t('nav.backups'),
          permission: PERMISSIONS.BACKUPS_MANAGE,
        },
        {
          to: '/updates',
          icon: RefreshCw,
          label: t('nav.updates'),
          permission: PERMISSIONS.UPDATES_MANAGE,
        },
        {
          to: '/settings',
          icon: Settings,
          label: t('nav.settings'),
          permission: PERMISSIONS.SETTINGS_VIEW,
        },
      ],
    },
  ];

  const titles: Record<string, string> = {
    '/': t('nav.dashboard'),
    '/stations': t('nav.stations'),
    '/pos': t('nav.pos'),
    '/sales': t('nav.sales'),
    '/orders': t('nav.orders'),
    '/products': t('nav.products'),
    '/ads': t('nav.ads'),
    '/purchases': t('nav.purchases'),
    '/suppliers': t('nav.suppliers'),
    '/pricing': t('nav.pricing'),
    '/cash': t('nav.cash'),
    '/expenses': t('nav.expenses'),
    '/invoices': t('nav.invoices'),
    '/customers': t('nav.customers'),
    '/debts': t('nav.debts'),
    '/reports': t('nav.reports'),
    '/live': t('nav.live'),
    '/employees': t('nav.employees'),
    '/audit': t('nav.audit'),
    '/settings': t('nav.settings'),
    '/backups': t('nav.backups'),
    '/updates': t('nav.updates'),
  };
  const serverOk = health.isSuccess && health.data.status === 'ok';
  const initials = (user?.fullName ?? '?')
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="shell" data-collapsed={collapsed || narrow}>
      <aside className="sidebar">
        <div className="sidebar__brand">
          <div className="brand-mark">LK</div>
          <div className="brand-name">
            LIKA<span>pcs</span>
          </div>
        </div>
        <nav className="sidebar__nav">
          {sections.map((section) => {
            const visible = section.items.filter((i) => !i.permission || can(i.permission));
            if (!visible.length) return null;
            return (
              <div key={section.label}>
                <div className="nav-section">{section.label}</div>
                {visible.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                      title={collapsed ? item.label : undefined}
                    >
                      <Icon size={18} />
                      <span className="nav-item__label">{item.label}</span>
                      {item.badge ? <span className="nav-item__badge">{item.badge}</span> : null}
                    </NavLink>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="sidebar__footer">
          <span className="sidebar__footer-text">
            v{ADMIN_VERSION} ·{' '}
            <WebLink href={LIKA_WEBSITE_URL} className="sidebar__site">
              likaapps.com
            </WebLink>
          </span>
          <Button
            variant="ghost"
            icon
            size="sm"
            onClick={toggleCollapsed}
            aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </Button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar__title">{titles[location.pathname] ?? t('app.name')}</div>
          {canSwitch && (
            <div
              className="quick-switch"
              role="group"
              aria-label={t('topbar.quickSwitch')}
              title={t('topbar.quickSwitchHint')}
            >
              <NavLink to="/stations" className="quick-switch__btn" end>
                <Monitor size={15} /> <span>{t('topbar.switchStations')}</span>
              </NavLink>
              <NavLink to="/pos" className="quick-switch__btn" end>
                <ShoppingCart size={15} /> <span>{t('topbar.switchPos')}</span>
              </NavLink>
              <Kbd>F9</Kbd>
            </div>
          )}
          <div className="topbar__spacer" />
          {updates.update &&
            (updates.status === 'available' ||
              updates.status === 'downloading' ||
              updates.status === 'installing') && (
              <Link
                to="/settings?tab=about"
                className="update-badge"
                title={t('settings.updates.available', { version: updates.update.version })}
              >
                <Rocket size={13} /> {t('settings.updates.badge')} · v{updates.update.version}
              </Link>
            )}
          <Button variant="ghost" size="sm" onClick={() => setPaletteOpen(true)}>
            <Search size={15} /> {t('topbar.search')} <Kbd>{t('topbar.searchHint')}</Kbd>
          </Button>
          <RequestsBell />
          <AwaitingBillSignal />
          <LiveSaleNotifier />
          <ReservationAlerts />

          {cashStatus.isSuccess && (
            <Link
              to="/cash"
              className="status-pill"
              data-testid="shift-pill"
              title={cashStatus.data.current ? t('topbar.shiftOpen') : t('topbar.shiftClosed')}
            >
              {cashStatus.data.current ? (
                <LockOpen size={15} className="text-success" />
              ) : (
                <Lock
                  size={15}
                  className={cashStatus.data.requireOpenShift ? 'text-warning' : ''}
                />
              )}
              <span className="muted">
                {cashStatus.data.current ? t('topbar.shiftOpen') : t('topbar.shiftClosed')}
              </span>
            </Link>
          )}
          <span
            className="status-pill"
            title={serverOk ? t('topbar.serverOnline') : t('topbar.serverOffline')}
          >
            {serverOk ? (
              <Wifi size={15} className="text-success" />
            ) : (
              <WifiOff size={15} className="text-danger" />
            )}
            <span className="muted">
              {serverOk ? t('topbar.serverOnline') : t('topbar.serverOffline')}
            </span>
          </span>
          <Badge
            tone={
              live === 'connected'
                ? 'success'
                : live === 'reconnecting' || live === 'connecting'
                  ? 'warning'
                  : 'default'
            }
            dot
          >
            {live === 'connected'
              ? t('topbar.liveConnected')
              : live === 'disconnected'
                ? t('topbar.liveDisconnected')
                : t('topbar.liveReconnecting')}
          </Badge>
          <Segmented
            value={language}
            onChange={setLanguage}
            ariaLabel={t('topbar.language')}
            options={[
              { value: 'en', label: 'EN' },
              { value: 'sq', label: 'SQ' },
            ]}
          />
          <Button
            variant="ghost"
            icon
            size="sm"
            data-testid="fullscreen-toggle"
            aria-pressed={fullscreen}
            title={`${fullscreen ? t('topbar.exitFullscreen') : t('topbar.fullscreen')} · F11 / F12`}
            aria-label={fullscreen ? t('topbar.exitFullscreen') : t('topbar.fullscreen')}
            onClick={() => void toggleFullscreen().catch(() => undefined)}
          >
            {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </Button>
          <Button
            variant="ghost"
            icon
            size="sm"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={t('topbar.theme')}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </Button>
          <div ref={menuRef} style={{ position: 'relative' }}>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <span
                className="brand-mark"
                style={{
                  width: 28,
                  height: 28,
                  fontSize: 11,
                  boxShadow: 'none',
                  background: 'var(--bg-active)',
                  color: 'var(--text)',
                }}
              >
                {initials}
              </span>
              <span style={{ fontWeight: 600 }}>{user?.fullName}</span>
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <div className="menu__header">
                  <div style={{ fontWeight: 600 }}>{user?.fullName}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    @{user?.username} ·{' '}
                    {user?.roles
                      .map((r) => t(`employees.roleNames.${r}` as 'employees.roleNames.owner'))
                      .join(', ')}
                  </div>
                </div>
                <button
                  type="button"
                  className="menu__item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setShortcutsOpen(true);
                  }}
                >
                  <CircleHelp size={16} /> {t('shortcuts.title')}
                </button>
                <button
                  type="button"
                  className="menu__item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setPasswordOpen(true);
                  }}
                >
                  <KeyRound size={16} /> {t('topbar.changePassword')}
                </button>
                <button
                  type="button"
                  className="menu__item menu__item--danger"
                  role="menuitem"
                  onClick={() => void logout()}
                >
                  <LogOut size={16} /> {t('topbar.logout')}
                </button>
              </div>
            )}
          </div>
        </header>
        <main className={`content ${location.pathname === '/pos' ? 'content--flush' : ''}`}>
          <Outlet />
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ShortcutsOverlay open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ChangePasswordDialog
        open={passwordOpen || Boolean(user?.mustChangePassword)}
        forced={Boolean(user?.mustChangePassword)}
        onClose={() => setPasswordOpen(false)}
      />
    </div>
  );
}

/** True while the window is at most `maxWidth` px wide (a phone-sized window). */
function useNarrow(maxWidth: number): boolean {
  const query = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setNarrow(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, [query]);
  return narrow;
}
