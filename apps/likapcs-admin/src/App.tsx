import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ShieldOff } from 'lucide-react';
import { PERMISSIONS, type PermissionCode, type SetupStatusResponse } from '@likapcs/shared';
import { api } from './lib/api';
import { initFullscreen, isFullscreenKey, toggleFullscreen } from './lib/fullscreen';
import { useAuth } from './state/auth';
import { useI18n } from './i18n';
import { Card, EmptyState, Loading } from './components/ui/primitives';
import { AppShell } from './components/layout/AppShell';
import { ServerGate } from './components/ServerGate';
import { LoginPage } from './pages/LoginPage';
import { SetupPage } from './pages/SetupPage';
import { DashboardPage } from './pages/DashboardPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ShiftGuardProvider } from './state/shift-guard';
import { PosCartProvider } from './state/pos-cart';
import { CustomerDisplayProvider } from './state/customer-display';

// Route-level code splitting: the till mostly needs the Stations board and itself; every other
// screen ships as its own chunk and loads on first visit instead of inflating the main bundle.
const StationsPage = lazy(() =>
  import('./pages/StationsPage').then((m) => ({ default: m.StationsPage })),
);
const RemotePage = lazy(() => import('./pages/RemotePage').then((m) => ({ default: m.RemotePage })));
const PosPage = lazy(() => import('./pages/PosPage').then((m) => ({ default: m.PosPage })));
const SalesPage = lazy(() => import('./pages/SalesPage').then((m) => ({ default: m.SalesPage })));
const ProductsPage = lazy(() =>
  import('./pages/ProductsPage').then((m) => ({ default: m.ProductsPage })),
);
const AdsPage = lazy(() => import('./pages/AdsPage').then((m) => ({ default: m.AdsPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const PurchasesPage = lazy(() =>
  import('./pages/PurchasesPage').then((m) => ({ default: m.PurchasesPage })),
);
const SuppliersPage = lazy(() =>
  import('./pages/SuppliersPage').then((m) => ({ default: m.SuppliersPage })),
);
const CashPage = lazy(() => import('./pages/CashPage').then((m) => ({ default: m.CashPage })));
const ExpensesPage = lazy(() =>
  import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })),
);
const CustomersPage = lazy(() =>
  import('./pages/CustomersPage').then((m) => ({ default: m.CustomersPage })),
);
const DebtsPage = lazy(() => import('./pages/DebtsPage').then((m) => ({ default: m.DebtsPage })));
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const LivePage = lazy(() => import('./pages/LivePage').then((m) => ({ default: m.LivePage })));
const PricingPage = lazy(() =>
  import('./pages/PricingPage').then((m) => ({ default: m.PricingPage })),
);
const EmployeesPage = lazy(() =>
  import('./pages/EmployeesPage').then((m) => ({ default: m.EmployeesPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const AuditLogPage = lazy(() =>
  import('./pages/AuditLogPage').then((m) => ({ default: m.AuditLogPage })),
);
const BackupsPage = lazy(() =>
  import('./pages/BackupsPage').then((m) => ({ default: m.BackupsPage })),
);
const UpdatesPage = lazy(() =>
  import('./pages/UpdatesPage').then((m) => ({ default: m.UpdatesPage })),
);
const InvoicesPage = lazy(() =>
  import('./pages/InvoicesPage').then((m) => ({ default: m.InvoicesPage })),
);

/** Redirects anonymous visitors to /login (or /setup on a fresh server). */
function RequireAuth({ children }: { children: JSX.Element }) {
  const auth = useAuth();
  const location = useLocation();
  const setup = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => api<SetupStatusResponse>('/system/setup-status', { auth: false }),
    enabled: auth.status === 'anonymous',
    retry: false,
    staleTime: 30_000,
  });
  if (auth.status === 'loading') return <Loading />;
  if (auth.status === 'anonymous') {
    if (setup.isLoading) return <Loading />;
    if (setup.data?.needsSetup) return <Navigate to="/setup" replace />;
    return <Navigate to="/login" replace state={{ from: location }} />;
  }
  return children;
}

/** Where "/" lands for staff who may not see the dashboard — first page they are allowed to use. */
const HOME_FALLBACKS: [PermissionCode, string][] = [
  [PERMISSIONS.STATIONS_VIEW, '/stations'],
  [PERMISSIONS.POS_SELL, '/pos'],
  [PERMISSIONS.CASH_VIEW, '/cash'],
  [PERMISSIONS.PRODUCTS_VIEW, '/products'],
  [PERMISSIONS.PURCHASES_VIEW, '/purchases'],
  [PERMISSIONS.CUSTOMERS_VIEW, '/customers'],
  [PERMISSIONS.INVOICES_VIEW, '/invoices'],
  [PERMISSIONS.EXPENSES_VIEW, '/expenses'],
  [PERMISSIONS.REPORTS_VIEW, '/reports'],
  [PERMISSIONS.USERS_VIEW, '/employees'],
  [PERMISSIONS.SETTINGS_VIEW, '/settings'],
  [PERMISSIONS.AUDIT_VIEW, '/audit'],
];

function HomeRoute() {
  const { can } = useAuth();
  const { t } = useI18n();
  if (can(PERMISSIONS.DASHBOARD_VIEW)) return <DashboardPage />;
  const fallback = HOME_FALLBACKS.find(([permission]) => can(permission));
  if (fallback) return <Navigate to={fallback[1]} replace />;
  return (
    <Card>
      <EmptyState
        icon={<ShieldOff size={24} />}
        title={t('common.noAccessTitle')}
        hint={t('common.noAccessHint')}
      />
    </Card>
  );
}

/** F11 / F12 toggle whole-app full screen on every screen, including sign-in. */
function useFullscreenShortcut() {
  useEffect(() => {
    const stop = initFullscreen();
    const onKey = (e: KeyboardEvent) => {
      if (!isFullscreenKey(e)) return;
      e.preventDefault();
      void toggleFullscreen().catch(() => undefined);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      stop();
      document.removeEventListener('keydown', onKey);
    };
  }, []);
}

export function App() {
  useFullscreenShortcut();
  const { t } = useI18n();
  useEffect(() => {
    document.title = t('app.name');
  }, [t]);

  return (
    <ServerGate>
      <Suspense fallback={<Loading />}>
        <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/setup" element={<SetupPage />} />
        <Route
          element={
            <RequireAuth>
              <ShiftGuardProvider>
                <PosCartProvider>
                  <CustomerDisplayProvider>
                    <AppShell />
                  </CustomerDisplayProvider>
                </PosCartProvider>
              </ShiftGuardProvider>
            </RequireAuth>
          }
        >
          <Route index element={<HomeRoute />} />
          <Route path="stations" element={<StationsPage />} />
          <Route path="remote" element={<RemotePage />} />
          <Route path="pos" element={<PosPage />} />
          <Route path="sales" element={<SalesPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="ads" element={<AdsPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="purchases" element={<PurchasesPage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="cash" element={<CashPage />} />
          <Route path="expenses" element={<ExpensesPage />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="debts" element={<DebtsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="live" element={<LivePage />} />
          <Route path="pricing" element={<PricingPage />} />
          <Route path="employees" element={<EmployeesPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="backups" element={<BackupsPage />} />
          <Route path="updates" element={<UpdatesPage />} />
          <Route path="invoices" element={<InvoicesPage />} />
          <Route path="audit" element={<AuditLogPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
        </Routes>
      </Suspense>
    </ServerGate>
  );
}
