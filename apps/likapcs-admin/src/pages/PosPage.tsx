import { DebtReminder } from '../components/debts/DebtReminder';
/**
 * Point of sale. Keyboard-first and Enter-driven: scan or tap the products, **Enter** opens the
 * payment, **Enter** completes it (the exact amount is pre-filled, a tendered amount can be typed
 * or tapped), Enter / auto-finish starts the next sale. F2 focuses the search/scan field, F4
 * starts a new sale, F7 puts the sale on the customer's tab (pay later), Esc closes dialogs
 * (F6 / F8 still work as silent aliases for old habits).
 * USB barcode scanners act as keyboards — a fast burst ending in Enter is picked up anywhere on
 * the page (`useBarcodeScanner`), whatever has the focus, and is never mistaken for the Enter
 * that opens the payment; slower typing in the search field searches by name.
 *
 * After a payment the "sale completed" screen shows the change due with Print / Finish and starts
 * the next sale by itself after `pos.auto_finish_seconds`; printing is on demand unless
 * `pos.auto_print_receipt` is on. Tenders come from the shared `TenderPanel`: cash only unless
 * `pos.card_payments` is on; "pay later" (a customer debt with a due date) when the cashier's role
 * has `debts.give` and a customer is attached to the sale (a new customer can be added inline by name).
 *
 * 0.42.0 — memberships: a scanned customer card puts its customer on the sale (name and level
 * shown); a member's prices are previewed line by line; a level is sold as a line of the sale
 * and a member's free internet code of the day is a line at 0.00.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  Tag,
  Clock,
  Minus,
  PauseCircle,
  Plus,
  ScanLine,
  ShoppingCart,
  Trash2,
  X,
  Users,
  CalendarClock,
  IdCard,
  Tags,
  Wifi,
} from 'lucide-react';
import {
  PERMISSIONS,
  formatCardNumber,
  isCustomerCardNumber,
  parseMoneyInput,
  customerDiscountCents,
  type CategorySummary,
  type CustomerSummary,
  type OfferSummary,
  type ProductLookupResponse,
  type ProductSummary,
  type SettingsMap,
  type ReceiptData,
  type SaleDetail,
  type SalesListResponse,
  type SessionSummary,
  type StaffPurchaseSummary,
  type StationOrder,
} from '@likapcs/shared';
import { api, ApiError, fileUrl } from '../lib/api';
import { usePosFlags } from '../lib/pos-flags';
import { getLiveStatus } from '../lib/live-status';
import { stockShortageOf, stockShortageText } from '../lib/stock-error';
import {
  getOfflineSnapshot,
  OfflineRefusedError,
  queueOfflineSale,
  type OfflineSaleDraft,
  type QueuedSale,
} from '../lib/offline-sales';
import { OfflineQueueBar } from '../components/pos/OfflineQueueBar';
import { printOfflineSlip } from '../lib/offline-receipt';
import {
  addFreeItem,
  addMemberWifi,
  addOfferChecked,
  addTimeItem,
  addToCart,
  addToCartChecked,
  customerDiscounts,
  isMemberWifiLine,
  memberWifiOffer,
  membershipLineOf,
  setMembershipItem,
  setQuantityChecked,
  withCustomer,
  type StockRefusal,
  cartItemCount,
  cartToRequest,
  cartTotals,
  pcBlocker,
  pcItemsFromCart,
  type PcTarget,
  emptyCart,
  hasInternetAccess,
  hasOffer,
  isInternetAccess,
  lineKey,
  lineName,
  removeLine,
  setLineDiscount,
  type Cart,
  type CartLine,
  unitPriceOf,
} from '../lib/cart';
import { percentText, previewPeriod, shopToday } from '../lib/membership';
import {
  MemberBenefits,
  useCardGreeting,
  useCardLookup,
  useMembershipTypes,
} from '../components/memberships/Memberships';
import {
  MembershipSellDialog,
  membershipErrorText,
} from '../components/memberships/MembershipTypes';
import { FreeItemDialog } from '../components/pos/FreeItemDialog';
import { AddonDialog } from '../components/pos/AddonDialog';
import { TimeItemDialog } from '../components/pos/TimeItemDialog';
import { useFormat } from '../lib/format';
import { isEditableElement, useBarcodeScanner } from '../lib/scanner';
import { useI18n } from '../i18n';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import { useShiftGuard } from '../state/shift-guard';
import { usePosCart } from '../state/pos-cart';
import { displayCustomerOf, useCustomerDisplay } from '../state/customer-display';
import { useAppSettings } from '../state/app-settings';
import { SaleDoneDialog } from '../components/pos/SaleDoneDialog';
import { CustomerPicker } from '../components/customers/CustomerPicker';
import { TenderPanel, useTender, type TenderMode } from '../components/payments/TenderPanel';
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Kbd,
  Loading,
} from '../components/ui/primitives';
import { AwaitingPaymentStrip } from '../components/sessions/AwaitingPayment';
import { InternetBar } from '../components/pos/InternetBar';
import {
  announceOfferStarts,
  announceOfferWaiting,
  offerContents,
  refreshAfterOfferSale,
  useOffers,
} from '../components/pos/Offers';

/** 0.27.4: the PCs the desk can put products on: running, paused, or ended and not yet paid. */
async function fetchPcTargets(): Promise<PcTarget[]> {
  const query = { pageSize: 200 };
  const [live, paused, waiting] = await Promise.all([
    api<{ items: SessionSummary[] }>('/sessions', { query: { status: 'active', ...query } }),
    api<{ items: SessionSummary[] }>('/sessions', { query: { status: 'paused', ...query } }),
    api<{ items: SessionSummary[] }>('/sessions', { query: { awaitingPayment: 'true', ...query } }),
  ]);
  const byId = new Map<string, SessionSummary>();
  for (const x of [...live.items, ...paused.items, ...waiting.items]) byId.set(x.id, x);
  return [...byId.values()]
    .map((x) => ({
      sessionId: x.id,
      label: x.customerName ? `${x.stationName} · ${x.customerName}` : x.stationName,
      // 0.28.0: a prepaid PC's time is paid, but its products can still wait: "later" is open while
      // it runs, and once it has ended its products are paid at the desk.
      billed:
        x.billingMode === 'prepaid'
          ? x.status !== 'active' && x.status !== 'paused'
          : x.billedAt !== null,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

const PC_BLOCK_KEYS = {
  notPc: 'pos.pcBlock.notPc',
  internet: 'pos.pcBlock.internet',
  addons: 'pos.pcBlock.addons',
  whole: 'pos.pcBlock.whole',
  discount: 'pos.pcBlock.discount',
} as const;

export function PosPage() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { can } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const display = useCustomerDisplay();
  const walletEnabled = useAppSettings()['wallet.enabled'];
  const shopName = useAppSettings()['business.name'];
  const [params, setParams] = useSearchParams();
  const canDiscount = can(PERMISSIONS.POS_DISCOUNT);
  const canSuspend = can(PERMISSIONS.POS_SUSPEND);
  // 0.28.0: a staff purchase is optional and only for the roles given pos.staff_purchase.
  const canStaff = can(PERMISSIONS.POS_STAFF_PURCHASE);

  // The draft sale lives in PosCartProvider so it survives switching pages (F9 Stations ↔ POS).
  const {
    cart,
    setCart,
    customer,
    setCustomer,
    resumedId,
    setResumedId,
    categoryId,
    setCategoryId,
  } = usePosCart();
  const [search, setSearch] = useState('');
  // The tile grid filters on a debounced copy so scanner key bursts don't trigger a query per key.
  const [gridSearch, setGridSearch] = useState('');
  // The payment dialog's first mode: "Add to debt" (F7) opens it on pay later (0.20.8).
  const [payStart, setPayStart] = useState<TenderMode>('cash');
  const [dialog, setDialog] = useState<
    'payment' | 'confirmNew' | 'suspended' | 'freeItem' | 'timeItem' | 'membership' | null
  >(null);
  // 0.19.1: a product with extras opens the extras dialog before it is added to the cart.
  const [addonPick, setAddonPick] = useState<{
    product: ProductSummary;
    quantityMilli: number;
  } | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  // 0.36.0: offers. `offersOnly`: the "Ofertat" chip — the grid shows the offers alone.
  const [offersOnly, setOffersOnly] = useState(false);
  const offers = useOffers('active');
  const searchRef = useRef<HTMLInputElement>(null);
  // Keep the scan field focused whenever nothing else needs the keyboard, so the next scan (or
  // typed code) always has somewhere to go. Deferred: dialogs are still unmounting when called.
  const focusSearch = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = searchRef.current;
      if (el && document.activeElement !== el) el.focus();
    });
  }, []);

  const categories = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: () => api<CategorySummary[]>('/catalog/categories'),
    staleTime: 60_000,
  });
  useEffect(() => {
    const h = setTimeout(() => setGridSearch(search.trim()), 180);
    return () => clearTimeout(h);
  }, [search]);
  const flags = usePosFlags();
  const settings = useQuery({
    queryKey: ['settings', 'all'],
    queryFn: () => api<SettingsMap>('/settings'),
    staleTime: 60_000,
  });
  /** 0.19.0: off-inventory lines take the default tax rate, shown the same as the server computes. */
  const defaultTaxBp = settings.data?.['tax.default_rate_bp'] ?? 0;
  const products = useQuery({
    queryKey: ['products', 'pos', categoryId, gridSearch],
    queryFn: () =>
      api<{ items: ProductSummary[]; total: number }>('/products', {
        query: { q: gridSearch || undefined, categoryId: categoryId ?? undefined, pageSize: 200 },
      }),
    staleTime: 15_000,
    placeholderData: (prev) => prev,
  });
  const suspended = useQuery({
    queryKey: ['sales', 'suspended'],
    queryFn: () =>
      api<SalesListResponse>('/sales', { query: { status: 'suspended', pageSize: 50 } }),
    enabled: canSuspend,
    staleTime: 10_000,
  });

  const canGiveDebt = can(PERMISSIONS.DEBTS_GIVE);
  // The customer as the server has him now: his debt and balance move with every sale, so the cart
  // never shows the numbers from when he was picked (0.20.8).
  const liveCustomer = useQuery({
    queryKey: ['customers', 'pos', customer?.id ?? null],
    queryFn: () => api<CustomerSummary>(`/customers/${customer!.id}`),
    enabled: !!customer,
    staleTime: 0,
  });
  const shownCustomer =
    customer && liveCustomer.data?.id === customer.id ? liveCustomer.data : customer;
  // 0.42.0: the preview counts with what the customer holds today (his level's product discount
  // line by line, or else his own discount on the sale), as the server will.
  const totals = useMemo(
    () => cartTotals(cart, ...customerDiscounts(shownCustomer)),
    [cart, shownCustomer],
  );
  // The levels on sale (the "Anëtarësi" button shows only when there is one), and the shop's day.
  const levels = useMembershipTypes('active');
  const today = shopToday(useAppSettings()['locale.timezone']);
  const membershipLine = membershipLineOf(cart);
  const wifiOffer = memberWifiOffer(shownCustomer);
  /** Another customer on the sale (or none): a free code goes with the member it was for. */
  const changeCustomer = useCallback(
    (c: CustomerSummary | null) => {
      setCustomer(c);
      setCart((prev) => withCustomer(prev, c));
    },
    [setCart, setCustomer],
  );
  const resetCart = useCallback(() => {
    setCart(emptyCart());
    setCustomer(null);
    setResumedId(null);
    setSearch('');
    setDialog(null);
    focusSearch();
  }, [focusSearch, setCart, setCustomer, setResumedId]);

  // Staff purchase (0.20.7, 0.28.0): on, the items are taken at purchase cost, with no discounts and
  // no customer. Only stock items can go on it: a free item or PC time is refused.
  const toggleStaff = useCallback(() => {
    if (cart.staff) {
      setCart((c) => ({ ...c, staff: false }));
    } else {
      if (cart.lines.some((l) => l.kind !== 'product')) {
        toast.error(t('pos.staffNoFreeItems'));
        return;
      }
      // 0.34.0: a staff purchase shows no code; internet access is an ordinary sale.
      if (hasInternetAccess(cart)) {
        toast.error(t('pos.staffNoInternet'));
        return;
      }
      setCart((c) => ({
        ...c,
        staff: true,
        discountCents: 0,
        customerId: null,
        lines: c.lines.map((l) => ({ ...l, discountCents: 0 }) as CartLine),
      }));
      setCustomer(null);
    }
    focusSearch();
  }, [cart, focusSearch, setCart, setCustomer, t, toast]);

  // 0.33.4: a product that may not go below zero is not put in the sale beyond its stock — by a
  // click, a search, a barcode or a typed quantity. Products allowed below zero are not limited.
  const stockRefused = useCallback(
    (refusal: StockRefusal, internet = false) => {
      // 0.34.0: for internet access the stock is the codes that are left.
      if (internet) {
        toast.error(
          refusal.stockMilli > 0
            ? t('pos.codesOnly', { n: refusal.stockMilli / 1000, name: refusal.productName })
            : t('pos.codesNone', { name: refusal.productName }),
          t('pos.codesRefill'),
        );
        return;
      }
      toast.error(
        refusal.stockMilli > 0
          ? t('pos.stockOnly', { n: refusal.stockMilli / 1000, name: refusal.productName })
          : t('pos.stockNone', { name: refusal.productName }),
        t('pos.stockHint'),
      );
    },
    [t, toast],
  );
  /** A server answer "not enough stock" (the stock changed meanwhile): say it and refresh the tiles. */
  const stockError = useCallback(
    (err: unknown): boolean => {
      const shortage = stockShortageOf(err);
      if (!shortage) return false;
      toast.error(stockShortageText(shortage, t), t('pos.stockHint'));
      void queryClient.invalidateQueries({ queryKey: ['products'] });
      return true;
    },
    [queryClient, t, toast],
  );
  // The newest cart, also between two events of the same moment (two scans answered together, a
  // double click): the stock rule is judged against it, and every change is applied on the newest
  // state (a functional update), so one addition can never overwrite another.
  const latestCart = useRef(cart);
  useEffect(() => {
    latestCart.current = cart;
  }, [cart]);
  const add = useCallback(
    (product: ProductSummary, quantityMilli = 1000) => {
      if (!product.isActive) return;
      // 0.34.0: an internet code is handed over when a sale is paid at the till — so it never
      // goes on a staff purchase or on a PC's bill.
      if (isInternetAccess(product) && (latestCart.current.staff || latestCart.current.pc)) {
        toast.error(
          latestCart.current.staff ? t('pos.staffNoInternet') : t('pos.pcBlock.internet'),
        );
        focusSearch();
        return;
      }
      const checked = addToCartChecked(latestCart.current, product, quantityMilli);
      if (checked.refused) {
        stockRefused(checked.refused, isInternetAccess(product));
        focusSearch();
        return;
      }
      if (product.addons?.length) {
        setAddonPick({ product, quantityMilli });
        return;
      }
      latestCart.current = checked.cart;
      setCart((c) => addToCartChecked(c, product, quantityMilli).cart);
      focusSearch();
    },
    [focusSearch, setCart, stockRefused, t, toast],
  );
  const addWithExtras = useCallback(
    (product: ProductSummary, quantityMilli: number, addonIds: readonly string[]) => {
      const checked = addToCartChecked(latestCart.current, product, quantityMilli, addonIds);
      if (checked.refused) {
        stockRefused(checked.refused, isInternetAccess(product));
        return;
      }
      latestCart.current = checked.cart;
      setCart((c) => addToCartChecked(c, product, quantityMilli, addonIds).cart);
    },
    [setCart, stockRefused],
  );
  // 0.36.0: an offer goes in at its one price. 0.36.1: with one click, like a product — nothing
  // is asked; its PC minutes wait at the desk as paid time until a PC is started with them.
  const addOffer = useCallback(
    (offer: OfferSummary) => {
      // An offer is paid at the till: never on a staff purchase, never on a PC's bill.
      if (latestCart.current.staff || latestCart.current.pc) {
        toast.error(latestCart.current.staff ? t('offers.noStaff') : t('offers.noPcBill'));
        focusSearch();
        return;
      }
      const checked = addOfferChecked(latestCart.current, { offer, taxRateBp: defaultTaxBp });
      if (checked.refused) {
        stockRefused(checked.refused);
        focusSearch();
        return;
      }
      latestCart.current = checked.cart;
      setCart((c) => addOfferChecked(c, { offer, taxRateBp: defaultTaxBp }).cart);
      focusSearch();
    },
    [defaultTaxBp, focusSearch, setCart, stockRefused, t, toast],
  );
  const changeQuantity = useCallback(
    (key: string, quantityMilli: number) => {
      const checked = setQuantityChecked(latestCart.current, key, quantityMilli);
      if (checked.refused) {
        const line = latestCart.current.lines.find((l) => lineKey(l) === key);
        stockRefused(checked.refused, line?.kind === 'product' && isInternetAccess(line.product));
      }
      latestCart.current = checked.cart;
      setCart((c) => setQuantityChecked(c, key, quantityMilli).cart);
    },
    [setCart, stockRefused],
  );

  // Leaving the "sale completed" screen: refresh what the sale changed (stock on the tiles, the
  // sales list, dashboard and cash figures) only now, so the screen itself appears instantly.
  const finishSale = useCallback(() => {
    setReceipt(null);
    resetCart();
    void queryClient.invalidateQueries({ queryKey: ['products'] });
    void queryClient.invalidateQueries({ queryKey: ['sales'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    void queryClient.invalidateQueries({ queryKey: ['cash'] });
  }, [queryClient, resetCart]);

  const lookup = useMutation({
    mutationFn: (code: string) =>
      api<ProductLookupResponse>('/products/lookup', { query: { code } }),
    onSuccess: (r) => {
      add(r.product, r.quantityMilli);
      setSearch('');
    },
    onError: (err, code) => {
      // Clear the field either way so the next scan starts clean; the toast carries the code.
      setSearch('');
      toast.error(
        err instanceof ApiError && err.status === 404
          ? isCustomerCardNumber(code)
            ? t('memberships.scan.unknown', { code: formatCardNumber(code) })
            : t('pos.scanUnknown', { code })
          : t('common.errorGeneric'),
      );
    },
  });

  // 0.42.0: a customer card. A code with the shape of a card is asked about as a card first: the
  // customer goes on the sale and the till says who he is and what he holds. A code nobody
  // holds as a card may still be a product's, so it is looked up as one.
  const lookupCard = useCardLookup();
  const greetCard = useCardGreeting();
  const scanCard = useCallback(
    async (code: string) => {
      const found = await lookupCard(code, { quietUnknown: true });
      if (found === 'unknown') {
        lookup.mutate(code);
        return;
      }
      setSearch('');
      if (!found) return;
      if (latestCart.current.staff || latestCart.current.pc) {
        toast.error(t('memberships.scan.notHere'), found.name);
        return;
      }
      changeCustomer(found);
      greetCard(found);
    },
    [changeCustomer, greetCard, lookup, lookupCard, t, toast],
  );
  // The member's free internet code of the day: a line at 0.00, paid with the rest of the sale.
  const addFreeWifi = useCallback(async () => {
    if (!wifiOffer || wifiOffer.usedToday) return;
    try {
      const product = await api<ProductSummary>(`/products/${wifiOffer.productId}`);
      const checked = addMemberWifi(latestCart.current, product);
      if (checked.refused) {
        stockRefused(checked.refused, true);
        return;
      }
      latestCart.current = checked.cart;
      setCart((c) => addMemberWifi(c, product).cart);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    } finally {
      focusSearch();
    }
  }, [focusSearch, setCart, stockRefused, t, toast, wifiOffer]);
  // PC time in the cart costs what its customer pays: it is quoted again when the customer of
  // the sale changes (the server quotes it once more when the sale is made).
  const timeLinesKey = cart.lines
    .flatMap((l) => (l.kind === 'time' && !l.stationId ? [`${l.key}:${l.minutes}`] : []))
    .join('|');
  useEffect(() => {
    const lines = latestCart.current.lines.flatMap((l) =>
      l.kind === 'time' && !l.stationId ? [l] : [],
    );
    if (lines.length === 0) return;
    let stale = false;
    void Promise.all(
      lines.map((l) =>
        api<{ priceCents: number }>('/sales/time-quote', {
          query: { minutes: l.minutes, customerId: cart.customerId ?? undefined },
        })
          .then((q) => [l.key, q.priceCents] as const)
          .catch(() => null),
      ),
    ).then((quoted) => {
      if (stale) return;
      const prices = new Map(quoted.flatMap((q) => (q ? [q] : [])));
      setCart((c) => {
        let changed = false;
        const next = c.lines.map((l) => {
          const price = l.kind === 'time' ? prices.get(l.key) : undefined;
          if (l.kind !== 'time' || price === undefined || price === l.unitPriceCents) return l;
          changed = true;
          return { ...l, unitPriceCents: price };
        });
        return changed ? { ...c, lines: next } : c;
      });
    });
    return () => {
      stale = true;
    };
  }, [cart.customerId, timeLinesKey, setCart]);

  // Scans are caught page-wide, whatever has the focus. A scan on the "sale completed" screen
  // starts the next sale with that product; a scan while a dialog asks a question dismisses it;
  // a scan during payment adds the product (the total in the payment dialog follows the cart).
  const onScan = useCallback(
    (code: string) => {
      if (receipt) finishSale();
      else if (dialog === 'confirmNew' || dialog === 'suspended') setDialog(null);
      if (isCustomerCardNumber(code)) void scanCard(code);
      else lookup.mutate(code);
    },
    [receipt, dialog, finishSale, lookup, scanCard],
  );
  useBarcodeScanner({ onScan, focusTarget: searchRef });

  // Resume a parked sale from the Sales page (?resume=<id>).
  useEffect(() => {
    const id = params.get('resume');
    if (!id) return;
    params.delete('resume');
    setParams(params, { replace: true });
    void api<SaleDetail>(`/sales/${id}`).then(async (sale) => {
      let next = emptyCart();
      for (const item of sale.items) {
        if (!item.productId) {
          // Off-inventory line (0.19.0): it has no product row to reload — its snapshot is enough.
          next = addFreeItem(next, {
            name: item.description,
            unitPriceCents: item.unitPriceCents,
            taxRateBp: item.taxRateBp,
            quantityMilli: item.quantityMilli,
          });
          if (item.discountCents)
            next = setLineDiscount(
              next,
              lineKey(next.lines[next.lines.length - 1]!),
              item.discountCents,
            );
          continue;
        }
        const product = await api<ProductSummary>(`/products/${item.productId}`);
        next = addToCart(next, product, item.quantityMilli, item.addonIds ?? []);
        if (item.discountCents)
          next = setLineDiscount(
            next,
            lineKey(next.lines[next.lines.length - 1]!),
            item.discountCents,
          );
      }
      // A parked sale's discount may be the customer's default one (applied by the server); do
      // not resend it as an explicit discount, the server re-applies it on completion.
      let linked: CustomerSummary | null = null;
      let discountCents = sale.discountCents;
      if (sale.customerId) {
        linked = await api<CustomerSummary>(`/customers/${sale.customerId}`).catch(() => null);
        if (
          linked &&
          discountCents > 0 &&
          discountCents === customerDiscountCents(sale.subtotalCents, linked.discountBp)
        ) {
          discountCents = 0;
        }
      }
      setCustomer(linked);
      setCart({
        ...next,
        discountCents,
        customerId: linked?.id ?? null,
        notes: sale.notes ?? '',
      });
      setResumedId(sale.id);
    });
  }, [params, setParams, setCart, setCustomer, setResumedId]);

  // Global shortcuts. Enter opens the payment from anywhere on the page: a scanner burst never
  // gets here (`useBarcodeScanner` swallows it first), text typed into a field keeps its own
  // Enter (search looks the code up, a quantity field commits), and dialogs handle theirs.
  // Capture phase, so a focused product tile is not "clicked" again by the same Enter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        // F2 = customer (0.20.7). Nothing to pick on a staff purchase or while a dialog is open.
        if (dialog || cart.staff) return;
        document.querySelector<HTMLInputElement>('#pos-cart-customer input')?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        if (cart.lines.length) setDialog('confirmNew');
        else resetCart();
      } else if (e.key === 'F7') {
        // Add to debt (0.20.8): the whole sale goes on the customer's tab, the payment opens on pay later.
        e.preventDefault();
        if (cart.staff || !cart.lines.length || receipt || dialog || !customer || !canGiveDebt)
          return;
        setPayStart('credit');
        setDialog('payment');
      } else if (e.key === 'Enter' || e.key === 'F6') {
        if (e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('[role="dialog"]')) return;
        if (e.key === 'Enter' && isEditableElement(target)) {
          const value = 'value' in target ? String((target as HTMLInputElement).value) : '';
          if (value.trim()) return;
        }
        e.preventDefault();
        if (cart.lines.length && !receipt && !dialog && !(membershipLine && !customer)) {
          // The payment dialog mounts synchronously (discrete event): stop the same Enter from
          // reaching its own listener and completing the sale in one go.
          e.stopPropagation();
          setPayStart('cash');
          setDialog('payment');
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [
    cart.lines.length,
    cart.staff,
    receipt,
    dialog,
    resetCart,
    customer,
    canGiveDebt,
    membershipLine,
  ]);

  // Typed text confirmed with Enter (scanner bursts never get here — `useBarcodeScanner` takes
  // them first): a code is looked up exactly, otherwise the single visible match is added.
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = search.trim();
    if (!code) return;
    if (isCustomerCardNumber(code)) {
      void scanCard(code);
    } else if (/^[A-Za-z0-9._-]{3,64}$/.test(code)) {
      lookup.mutate(code);
    } else if (products.data?.items.length === 1) {
      add(products.data.items[0]!);
      setSearch('');
    }
  };

  const suspend = useMutation({
    mutationFn: () =>
      api<SaleDetail>('/sales/suspend', { method: 'POST', body: cartToRequest(cart) }),
    onSuccess: () => {
      toast.success(t('pos.parked'));
      void queryClient.invalidateQueries({ queryKey: ['sales'] });
      resetCart();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  const pcTargets = useQuery({
    queryKey: ['sessions', 'pos-pc-targets'],
    queryFn: fetchPcTargets,
    staleTime: 5_000,
    refetchInterval: 20_000,
  });
  // The PC order paid later: the lines join the PC's bill (no payment here).
  const addLater = useMutation({
    mutationFn: (v: { pc: PcTarget; items: { productId: string; quantity: number }[] }) =>
      api<StationOrder>(`/sessions/${v.pc.sessionId}/orders`, {
        method: 'POST',
        body: { items: v.items },
      }),
    onSuccess: (_order, v) => {
      toast.success(t('pos.pcAdded', { name: v.pc.label }));
      for (const key of ['sessions', 'stations', 'orders', 'sales', 'cash']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
      resetCart();
    },
    onError: (err) => {
      if (stockError(err)) return;
      if (err instanceof ApiError && err.code === 'price_changed') {
        toast.error(t('pos.priceChanged'));
        void queryClient.invalidateQueries({ queryKey: ['products'] });
        return;
      }
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    },
  });
  const voidSale = useMutation({
    mutationFn: (id: string) => api<void>(`/sales/${id}/void`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('pos.voided'));
      void queryClient.invalidateQueries({ queryKey: ['sales'] });
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  // 0.18.0: the grid can hide sold-out products (Settings → POS); a barcode scan still adds one
  // (the server decides at payment time), the grid is only the browsing surface.
  const hideOut = settings.data?.['pos.hide_out_of_stock'] ?? true;
  const list = useMemo(() => {
    // "Ofertat" alone: no product tiles.
    if (offersOnly) return [];
    const items = products.data?.items ?? [];
    return hideOut
      ? items.filter((p) => !(p.trackStock && !p.allowNegativeStock && p.stockMilli <= 0))
      : items;
  }, [products.data, hideOut, offersOnly]);
  // 0.36.0: the offers come first in the grid — under "All" and under "Ofertat", and by search.
  const offerTiles = useMemo(() => {
    if (cart.staff || cart.pc || (!offersOnly && categoryId !== null)) return [];
    const wanted = gridSearch.toLowerCase();
    return (offers.data ?? []).filter(
      (o) => wanted === '' || o.name.toLowerCase().includes(wanted),
    );
  }, [offers.data, offersOnly, categoryId, gridSearch, cart.staff, cart.pc]);

  return (
    <div className="pos">
      <section className="pos__catalog">
        <DebtReminder page="pos" />
        <OfflineQueueBar />
        {/* 0.36.0: a PC bill that waits reaches the till here too, not only on the Stations page. */}
        <AwaitingPaymentStrip testId="pos-awaiting" compact />
        <div className="pos__search">
          <ScanLine size={18} className="muted" />
          <input
            ref={searchRef}
            className="input pos__search-input"
            placeholder={t('pos.searchPlaceholder')}
            value={search}
            autoFocus
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onSearchKey}
            aria-label={t('pos.searchPlaceholder')}
          />
          {search && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setSearch('')}
              aria-label={t('common.close')}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="chips pos__categories">
          <button
            type="button"
            className="chip"
            aria-pressed={categoryId === null && !offersOnly}
            onClick={() => {
              setCategoryId(null);
              setOffersOnly(false);
            }}
          >
            {t('pos.allCategories')}
          </button>
          {(offers.data?.length ?? 0) > 0 && !cart.staff && !cart.pc && (
            <button
              type="button"
              className="chip chip--offers"
              aria-pressed={offersOnly}
              onClick={() => {
                setCategoryId(null);
                setOffersOnly(true);
              }}
              data-testid="pos-offers-chip"
            >
              <Tags size={13} /> {t('offers.chip')}
            </button>
          )}
          {(categories.data ?? [])
            .filter((c) => c.isActive)
            .map((c) => (
              <button
                key={c.id}
                type="button"
                className="chip"
                aria-pressed={categoryId === c.id && !offersOnly}
                style={c.color ? { borderColor: c.color } : undefined}
                onClick={() => {
                  setCategoryId(c.id);
                  setOffersOnly(false);
                }}
              >
                {c.name}
              </button>
            ))}
        </div>
        {products.isLoading && <Loading />}
        {products.isSuccess && list.length === 0 && offerTiles.length === 0 && (
          <EmptyState
            icon={<ShoppingCart size={22} />}
            title={search ? t('pos.noMatches') : t('pos.noProducts')}
          />
        )}
        <div className="pos__grid">
          {offerTiles.map((o) => (
            <button
              key={`offer:${o.id}`}
              type="button"
              className="tile tile--offer"
              disabled={!o.available}
              onClick={() => addOffer(o)}
              data-testid="pos-offer-tile"
            >
              <div className="tile__head">
                {o.items[0]?.imageUrl && (
                  <div className="tile__image" aria-hidden>
                    <img
                      src={fileUrl(o.items[0].imageThumbUrl ?? o.items[0].imageUrl) ?? undefined}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                )}
                <div className="tile__name" title={`${o.name} — ${offerContents(o)}`}>
                  <span className="tile__offer">
                    <Tags size={11} /> {t('offers.badge')}
                  </span>
                  {o.name}
                </div>
              </div>
              <div className="tile__meta">
                <span className="num">
                  {o.minutes === 0 && o.productsCents > o.priceCents && (
                    <>
                      <s className="faint">{fmt.money(o.productsCents)}</s>{' '}
                    </>
                  )}
                  <strong>{fmt.money(o.priceCents)}</strong>
                </span>
                {/* 0.36.1: how many of it the stock covers, like the stock on a product tile. */}
                {!o.available ? (
                  <span className="tile__stock text-danger">{t('offers.unavailable')}</span>
                ) : (
                  o.stockUnits !== null &&
                  o.stockUnits !== undefined && (
                    <span
                      className={`tile__stock ${o.stockUnits <= 0 ? 'text-warning' : 'faint'}`}
                      data-testid="pos-offer-stock"
                    >
                      {t('pos.stockLeft', { n: o.stockUnits })}
                    </span>
                  )
                )}
              </div>
            </button>
          ))}
          {list.map((p) => {
            const out = p.trackStock && !p.allowNegativeStock && p.stockMilli <= 0;
            return (
              <button
                key={p.id}
                type="button"
                className="tile"
                disabled={out}
                onClick={() => add(p)}
                style={
                  p.categoryColor ? { ['--tile-accent' as string]: p.categoryColor } : undefined
                }
              >
                <div className="tile__head">
                  {p.imageUrl && (
                    <div className="tile__image" aria-hidden>
                      {/* 0.37.0: the small copy when there is one (see lib/thumbs). */}
                      <img
                        src={fileUrl(p.imageThumbUrl ?? p.imageUrl) ?? undefined}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                  )}
                  <div className="tile__name" title={p.name}>
                    {isInternetAccess(p) && (
                      <Wifi size={13} className="tile__wifi" aria-label={t('internet.badge')} />
                    )}
                    {p.name}
                  </div>
                </div>
                <div className="tile__meta">
                  {p.promoPriceCents !== null && p.promoPriceCents < p.sellingPriceCents ? (
                    <span className="num tile__promo" data-testid="tile-promo">
                      <s className="faint">{fmt.money(p.sellingPriceCents)}</s>{' '}
                      <strong className="text-success">{fmt.money(p.promoPriceCents)}</strong>
                    </span>
                  ) : (
                    <span className="num">{fmt.money(p.sellingPriceCents)}</span>
                  )}
                  {p.trackStock && (
                    <span
                      className={`tile__stock ${out ? 'text-danger' : p.lowStock ? 'text-warning' : 'faint'}`}
                    >
                      {isInternetAccess(p)
                        ? out
                          ? t('pos.codesOut')
                          : t('pos.codesLeft', { n: p.stockMilli / 1000 })
                        : out
                          ? t('pos.outOfStock')
                          : t('pos.stockLeft', { n: p.stockMilli / 1000 })}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
        {/* 0.36.0: the internet packages, always in sight under the products. */}
        {!cart.staff && <InternetBar onPick={(pkg) => add(pkg.product)} />}
      </section>

      <aside
        className={`pos__cart${cart.staff ? ' pos__cart--staff' : ''}`}
        aria-label={t('pos.cart')}
      >
        <header className="pos__cart-head">
          <div className="pos__cart-title">
            <h2>
              <ShoppingCart size={16} /> {t('pos.cart')}
            </h2>
            <span className="pos__count num">{t('pos.items', { n: cartItemCount(cart) })}</span>
            {resumedId && <Badge tone="warning">{t('sales.status.suspended')}</Badge>}
          </div>
          <div className="pos__cart-tools">
            {flags.offInventory && !cart.staff && !cart.pc && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDialog('freeItem')}
                data-testid="pos-free-item"
                title={t('pos.freeItem')}
                aria-label={t('pos.freeItem')}
              >
                <Tag size={14} />
              </Button>
            )}
            {!cart.staff && !cart.pc && (levels.data?.length ?? 0) > 0 && (
              <Button
                size="sm"
                variant={membershipLine ? 'primary' : 'ghost'}
                onClick={() => setDialog('membership')}
                data-testid="pos-membership"
                title={t('memberships.pos.sell')}
                aria-label={t('memberships.pos.sell')}
              >
                <IdCard size={14} />
              </Button>
            )}
            {flags.timeItems && !cart.pc && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDialog('timeItem')}
                data-testid="pos-time-item"
                title={t('pos.timeItem')}
                aria-label={t('pos.timeItem')}
              >
                <Clock size={14} />
              </Button>
            )}
            {canStaff && (
              <Button
                size="sm"
                variant={cart.staff ? 'primary' : 'ghost'}
                aria-pressed={!!cart.staff}
                onClick={toggleStaff}
                disabled={!!cart.pc}
                data-testid="pos-staff-toggle"
                title={t('pos.staffPurchase')}
                aria-label={t('pos.staffPurchase')}
              >
                <Users size={14} />
              </Button>
            )}
          </div>
        </header>
        {cart.staff && (
          <div className="pos__staff-banner" role="status" data-testid="pos-staff-banner">
            <strong>{t('pos.staffBannerTitle')}</strong>
            <span>{t('pos.staffBanner')}</span>
          </div>
        )}
        {!cart.staff && (
          <div className="pos__pc" data-testid="pos-pc-row">
            <label className="pos__pc-label" htmlFor="pos-pc-select">
              {t('pos.pcLabel')}
            </label>
            <select
              id="pos-pc-select"
              className="input"
              data-testid="pos-pc-select"
              value={cart.pc?.sessionId ?? ''}
              disabled={!cart.pc && pcBlocker(cart) !== null}
              onChange={(e) => {
                const options = pcTargets.data ?? [];
                const picked = options.find((x) => x.sessionId === e.target.value) ?? null;
                setCart((c) => ({ ...c, pc: picked, customerId: picked ? null : c.customerId }));
                if (picked) setCustomer(null);
              }}
            >
              <option value="">{t('pos.pcNone')}</option>
              {(cart.pc && !(pcTargets.data ?? []).some((x) => x.sessionId === cart.pc?.sessionId)
                ? [cart.pc, ...(pcTargets.data ?? [])]
                : (pcTargets.data ?? [])
              ).map((x) => (
                <option key={x.sessionId} value={x.sessionId}>
                  {x.label} · {x.billed ? t('pos.pcTagPaid') : t('pos.pcTagLater')}
                </option>
              ))}
            </select>
            {!cart.pc && pcBlocker(cart) !== null && (
              <span className="faint pos__pc-hint">{t(PC_BLOCK_KEYS[pcBlocker(cart)!])}</span>
            )}
          </div>
        )}
        {!cart.staff && !cart.pc && (
          <div className="pos__customer" id="pos-cart-customer">
            <CustomerPicker
              value={shownCustomer}
              onChange={changeCustomer}
              placeholder={t('pos.customerPlaceholder')}
              showAccount
            />
            {/* 0.42.0: what the customer holds, and his free internet code of the day. */}
            {shownCustomer?.member && (
              <div className="pos__member" data-testid="pos-member">
                <span className="faint num">
                  {shownCustomer.member.until
                    ? t('memberships.pos.until', { date: fmt.date(shownCustomer.member.until) })
                    : t('memberships.noEnd')}
                </span>
                <MemberBenefits
                  level={shownCustomer.member}
                  wifiUsed={shownCustomer.member.wifiUsedToday}
                />
                {wifiOffer && !wifiOffer.usedToday && !cart.lines.some(isMemberWifiLine) && (
                  <Button size="sm" onClick={() => void addFreeWifi()} data-testid="pos-free-wifi">
                    <Wifi size={13} /> {t('memberships.pos.freeWifi')}
                  </Button>
                )}
              </div>
            )}
            {shownCustomer?.membershipExpired && (
              <div className="pos__member pos__member--expired" data-testid="pos-member-expired">
                {t('memberships.pos.expired', {
                  name: shownCustomer.membership ?? '',
                  date: shownCustomer.membershipUntil
                    ? fmt.date(shownCustomer.membershipUntil)
                    : '',
                })}
              </div>
            )}
          </div>
        )}
        <div className="pos__lines">
          {cart.lines.length === 0 && <div className="pos__empty">{t('pos.emptyCart')}</div>}
          {cart.lines.map((line, i) => {
            const computed = totals.lines[i]!;
            const key = lineKey(line);
            const unit = displayUnit(line, !!cart.staff);
            return (
              <div key={key} className="pos-line">
                <div className="pos-line__main">
                  <div className="pos-line__name">
                    {lineName(line)}
                    {line.kind === 'free' && (
                      <span className="faint"> · {t('pos.freeItemTag')}</span>
                    )}
                    {line.kind === 'time' && (
                      <span className="faint"> · {t('pos.timeItemTag')}</span>
                    )}
                    {line.kind === 'membership' && (
                      <span className="faint"> · {t('memberships.pos.lineTag')}</span>
                    )}
                    {isMemberWifiLine(line) && (
                      <span className="text-success"> · {t('memberships.pos.freeTag')}</span>
                    )}
                  </div>
                  <div className="pos-line__price faint num">
                    {line.kind === 'time' && cart.staff ? (
                      t('pos.staffFree')
                    ) : (
                      <>
                        {fmt.money(unit)} × {line.quantityMilli / 1000}
                      </>
                    )}
                    {line.kind === 'product' &&
                      !cart.staff &&
                      unit < line.product.sellingPriceCents && (
                        <span className="text-success"> · {t('pos.promo')}</span>
                      )}
                    {/* 0.42.0: what the member's level took off this line. */}
                    {line.kind === 'product' &&
                      totals.levelDiscountCents > 0 &&
                      line.discountCents === 0 &&
                      computed.discountCents > 0 && (
                        <span className="text-success" data-testid="pos-line-member">
                          {' '}
                          ·{' '}
                          {t('memberships.pos.lineOff', {
                            pct: percentText(shownCustomer?.member?.productDiscountBp ?? 0),
                            amount: fmt.money(computed.discountCents),
                          })}
                        </span>
                      )}
                  </div>
                  {line.kind === 'membership' && (
                    <div
                      className={`pos-line__note ${shownCustomer ? 'faint' : 'text-warning'}`}
                      data-testid="pos-line-membership"
                    >
                      <IdCard size={11} style={{ verticalAlign: '-1px' }} />{' '}
                      {(() => {
                        if (!shownCustomer) return t('memberships.pos.needsCustomer');
                        const period = previewPeriod(line.type, shownCustomer, today);
                        if (!period) return t('memberships.sell.hasNoEnd');
                        return period.renewal
                          ? t('memberships.sell.renewsTo', { date: fmt.date(period.endsOn) })
                          : t('memberships.sell.validTo', { date: fmt.date(period.endsOn) });
                      })()}
                    </div>
                  )}
                  {line.kind === 'offer' && (
                    <div className="pos-line__note faint" data-testid="pos-line-offer">
                      <Tags size={11} style={{ verticalAlign: '-1px' }} /> {t('offers.badge')}:{' '}
                      {offerContents(line.offer)}
                    </div>
                  )}
                  {line.kind === 'product' && isInternetAccess(line.product) && (
                    <div className="pos-line__note faint" data-testid="pos-line-internet">
                      <Wifi size={11} style={{ verticalAlign: '-1px' }} /> {t('pos.internetNote')}
                    </div>
                  )}
                </div>
                <div className="pos-line__qty">
                  {line.kind === 'time' || line.kind === 'membership' || isMemberWifiLine(line) ? (
                    <span className="faint num">1</span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => changeQuantity(key, line.quantityMilli - 1000)}
                        aria-label="−"
                      >
                        <Minus size={14} />
                      </button>
                      <QtyInput
                        quantityMilli={line.quantityMilli}
                        label={t('pos.qty')}
                        onCommit={(milli) => {
                          changeQuantity(key, milli);
                          focusSearch();
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => changeQuantity(key, line.quantityMilli + 1000)}
                        aria-label="+"
                      >
                        <Plus size={14} />
                      </button>
                    </>
                  )}
                </div>
                <div className="pos-line__total num">
                  {fmt.money(computed.lineTotalCents)}
                  {canDiscount &&
                    !cart.staff &&
                    !cart.pc &&
                    line.kind !== 'offer' &&
                    line.kind !== 'membership' &&
                    !isMemberWifiLine(line) && (
                      <input
                        className="input pos-line__discount"
                        placeholder="−0.00"
                        title={t('pos.lineDiscount')}
                        inputMode="decimal"
                        defaultValue={
                          line.discountCents ? (line.discountCents / 100).toFixed(2) : ''
                        }
                        onBlur={(e) => {
                          const cents = e.target.value.trim() ? parseMoneyInput(e.target.value) : 0;
                          if (cents !== null) setCart(setLineDiscount(cart, key, cents));
                        }}
                        aria-label={t('pos.lineDiscount')}
                      />
                    )}
                </div>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm pos-line__remove"
                  onClick={() => setCart(removeLine(cart, key))}
                  aria-label={t('common.delete')}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="pos__totals">
          {canDiscount && !cart.staff && !cart.pc && (
            <div className="row row--between">
              <span className="muted">{t('pos.saleDiscount')}</span>
              <input
                className="input pos__discount num"
                inputMode="decimal"
                placeholder="0.00"
                defaultValue={cart.discountCents ? (cart.discountCents / 100).toFixed(2) : ''}
                key={cart.clientRequestId}
                onBlur={(e) => {
                  const cents = e.target.value.trim() ? parseMoneyInput(e.target.value) : 0;
                  if (cents !== null) setCart({ ...cart, discountCents: cents });
                }}
                aria-label={t('pos.saleDiscount')}
              />
            </div>
          )}
          <div className="row row--between">
            <span className="muted">{t('pos.subtotal')}</span>
            {/* 0.42.0: before the member's discount, which has a row of its own just below. */}
            <span className="num" data-testid="pos-subtotal">
              {fmt.money(totals.subtotalCents + totals.levelDiscountCents)}
            </span>
          </div>
          {totals.levelDiscountCents > 0 && (
            <div className="row row--between text-success" data-testid="pos-member-discount">
              <span>
                {t('memberships.pos.included', {
                  name: shownCustomer?.member?.name ?? '',
                  pct: percentText(shownCustomer?.member?.productDiscountBp ?? 0),
                })}
              </span>
              <span className="num">−{fmt.money(totals.levelDiscountCents)}</span>
            </div>
          )}
          {totals.discountCents > 0 && (
            <div className="row row--between">
              <span className="muted">
                {totals.memberDiscount
                  ? t('pos.memberDiscount', { pct: ((customer?.discountBp ?? 0) / 100).toFixed(0) })
                  : t('pos.discount')}
              </span>
              <span className="num">−{fmt.money(totals.discountCents)}</span>
            </div>
          )}
          <div className="row row--between faint pos__tax">
            <span>{t('pos.tax')}</span>
            <span className="num">{fmt.money(totals.taxCents)}</span>
          </div>
          <div className="pos__grand">
            <span>{cart.staff ? t('pos.staffCostTotal') : t('pos.total')}</span>
            <span className="num" data-testid="pos-total">
              {fmt.money(totals.totalCents)}
            </span>
          </div>
        </div>
        <div className="pos__actions">
          <div className="pos__actions-row">
            <Button onClick={() => (cart.lines.length ? setDialog('confirmNew') : resetCart())}>
              {t('pos.newSale')} <Kbd>F4</Kbd>
            </Button>
            {canSuspend && !cart.pc && (
              <>
                <Button
                  disabled={
                    cart.lines.length === 0 ||
                    !!cart.staff ||
                    cart.lines.some((l) => l.kind === 'time') ||
                    hasOffer(cart) ||
                    !!membershipLine ||
                    cart.lines.some(isMemberWifiLine)
                  }
                  title={
                    cart.staff
                      ? t('pos.staffNoPark')
                      : cart.lines.some((l) => l.kind === 'time')
                        ? t('pos.timeItemNotParkable')
                        : hasOffer(cart)
                          ? t('offers.notParkable')
                          : membershipLine || cart.lines.some(isMemberWifiLine)
                            ? t('memberships.errors.notParkable')
                            : undefined
                  }
                  loading={suspend.isPending}
                  onClick={() => suspend.mutate()}
                >
                  <PauseCircle size={14} /> {t('pos.suspend')}
                </Button>
                <Button onClick={() => setDialog('suspended')}>
                  {t('pos.suspended')}
                  {(suspended.data?.total ?? 0) > 0 && (
                    <Badge tone="warning">{suspended.data!.total}</Badge>
                  )}
                </Button>
              </>
            )}
          </div>
          {!cart.staff && !cart.pc && canGiveDebt && (
            <Button
              size="lg"
              className="pos__tab"
              disabled={cart.lines.length === 0 || !customer}
              title={customer ? undefined : t('pos.addToTabNoCustomer')}
              onClick={() => {
                setPayStart('credit');
                setDialog('payment');
              }}
              data-testid="pos-add-to-tab"
            >
              <CalendarClock size={14} /> {t('pos.addToTab')} <Kbd>F7</Kbd>
            </Button>
          )}
          {cart.pc && !cart.pc.billed && (
            <Button
              size="lg"
              disabled={cart.lines.length === 0 || pcBlocker(cart) !== null}
              loading={addLater.isPending}
              onClick={() => addLater.mutate({ pc: cart.pc!, items: pcItemsFromCart(cart) })}
              data-testid="pos-pc-later"
            >
              <Clock size={14} /> {t('pos.pcLater', { name: cart.pc.label })}
            </Button>
          )}
          <Button
            variant="primary"
            size="lg"
            className="pos__pay"
            disabled={
              cart.lines.length === 0 ||
              (!!cart.pc && pcBlocker(cart) !== null) ||
              (!!membershipLine && !customer)
            }
            title={membershipLine && !customer ? t('memberships.pos.needsCustomer') : undefined}
            onClick={() => {
              setPayStart('cash');
              setDialog('payment');
            }}
            data-testid="pos-pay"
          >
            {cart.staff ? <Users size={16} /> : <Banknote size={16} />}{' '}
            {cart.staff
              ? t('pos.staffRecord')
              : cart.pc
                ? t('pos.pcPayNow', { name: cart.pc.label })
                : t('pos.pay')}{' '}
            <Kbd>Enter</Kbd>
          </Button>
        </div>
        <div className="pos__hint faint">{t('pos.shortcuts')}</div>
      </aside>

      {dialog === 'payment' && cart.staff && (
        <StaffPurchaseDialog
          cart={cart}
          totalCents={totals.totalCents}
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          onCompleted={() => {
            // No receipt and no money: the stock and the expenses are what changed.
            setDialog(null);
            resetCart();
            void queryClient.invalidateQueries({ queryKey: ['products'] });
            void queryClient.invalidateQueries({ queryKey: ['expenses'] });
            void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            focusSearch();
          }}
        />
      )}
      {dialog === 'payment' && !cart.staff && (
        <PaymentDialog
          cart={cart}
          resumedId={resumedId}
          totalCents={totals.totalCents}
          customer={shownCustomer}
          startMode={payStart}
          onCustomerChange={changeCustomer}
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          onOffline={(queued) => {
            setDialog(null);
            resetCart();
            toast.success(t('pos.offlineSaved', { number: queued.localNumber }));
            printOfflineSlip(queued, shopName);
            focusSearch();
          }}
          onCompleted={(sale, receiptData) => {
            setDialog(null);
            setReceipt({ ...receiptData, claimPins: sale.claimPins });
            // 0.36.1: the minutes of an offer wait at the desk as paid time — say so, and refresh
            // the PCs and the stock. (`offerStarts`: an offer sold for a PC, as Stations does.)
            if (hasOffer(cart)) {
              announceOfferStarts(sale.offerStarts, toast, t);
              announceOfferWaiting(
                cart.lines.flatMap((l) => (l.kind === 'offer' ? [l] : [])),
                toast,
                t,
              );
              refreshAfterOfferSale(queryClient);
            }
            // The customer's debt and balance moved: every view of them refetches.
            void queryClient.invalidateQueries({ queryKey: ['customers'] });
            if (membershipLineOf(cart))
              void queryClient.invalidateQueries({ queryKey: ['membership-types'] });
            // Customer display: "thank you" with what was paid / put on the tab.
            const paymentsNow = sale.payments.filter((p) => p.kind === 'sale');
            const creditCents = paymentsNow
              .filter((p) => p.method === 'credit')
              .reduce((a, p) => a + p.amountCents, 0);
            const walletCents = paymentsNow
              .filter((p) => p.method === 'wallet')
              .reduce((a, p) => a + p.amountCents, 0);
            const after = customer
              ? {
                  ...customer,
                  balanceDueCents: customer.balanceDueCents + creditCents,
                  walletBalanceCents: customer.walletBalanceCents - walletCents,
                }
              : null;
            display.setDone({
              receiptNo: sale.receiptNo,
              totalCents: sale.totalCents,
              paidCents: sale.paidCents - creditCents,
              changeCents: sale.changeCents,
              creditCents,
              customer: displayCustomerOf(after, walletEnabled),
            });
          }}
        />
      )}
      <ConfirmDialog
        open={dialog === 'confirmNew'}
        onClose={() => {
          setDialog(null);
          focusSearch();
        }}
        onConfirm={resetCart}
        title={t('pos.newSale')}
        body={t('pos.newSaleConfirm')}
        confirmLabel={t('pos.newSale')}
        danger
      />
      {addonPick && (
        <AddonDialog
          product={addonPick.product}
          onClose={() => {
            setAddonPick(null);
            focusSearch();
          }}
          onAdd={(addonIds) => {
            addWithExtras(addonPick.product, addonPick.quantityMilli, addonIds);
            setAddonPick(null);
            focusSearch();
          }}
        />
      )}
      {dialog === 'freeItem' && (
        <FreeItemDialog
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          onAdd={(item) => {
            setCart((c) => addFreeItem(c, { ...item, taxRateBp: defaultTaxBp }));
            setDialog(null);
            focusSearch();
          }}
        />
      )}
      {dialog === 'membership' && (
        <MembershipSellDialog
          customer={shownCustomer}
          onCustomerChange={changeCustomer}
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          onPick={(type) => {
            setCart((c) => setMembershipItem(c, { type, taxRateBp: defaultTaxBp }));
            setDialog(null);
            focusSearch();
          }}
        />
      )}
      {dialog === 'timeItem' && (
        <TimeItemDialog
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          customerId={customer?.id ?? null}
          customerName={customer?.name ?? null}
          onAdd={(item) => {
            setCart((c) => addTimeItem(c, { ...item, taxRateBp: defaultTaxBp }));
            setDialog(null);
            focusSearch();
          }}
        />
      )}
      {dialog === 'suspended' && (
        <Dialog
          open
          onClose={() => {
            setDialog(null);
            focusSearch();
          }}
          title={t('pos.suspended')}
          size="md"
        >
          {(suspended.data?.items.length ?? 0) === 0 && (
            <p className="muted">{t('pos.noSuspended')}</p>
          )}
          {(suspended.data?.items ?? []).map((s) => (
            <div
              key={s.id}
              className="row row--between"
              style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}
            >
              <div>
                <strong>{fmt.money(s.totalCents)}</strong>
                <span className="muted"> · {t('pos.items', { n: s.itemCount })}</span>
                {s.notes && <span className="faint"> · {s.notes}</span>}
                <div className="faint" style={{ fontSize: 12 }}>
                  {fmt.dateTime(s.createdAt)} · {s.cashierName}
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <Button size="sm" variant="ghost" onClick={() => voidSale.mutate(s.id)}>
                  <Trash2 size={14} /> {t('pos.voidSale')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setDialog(null);
                    setParams({ resume: s.id });
                  }}
                >
                  {t('pos.resume')}
                </Button>
              </div>
            </div>
          ))}
        </Dialog>
      )}
      {receipt && <SaleDoneDialog receipt={receipt} onFinish={finishSale} />}
    </div>
  );
}

// ─── Quantity field ────────────────────────────────────────────────────────────
/**
 * Edits the line quantity locally and commits on Enter / blur. Committing per keystroke made
 * "0.5" impossible to type (the "0." step was rounded to 0 and the line vanished) and turned a
 * scanner burst that landed in the field into an absurd quantity.
 */
function QtyInput({
  quantityMilli,
  label,
  onCommit,
}: {
  quantityMilli: number;
  label: string;
  onCommit: (quantityMilli: number) => void;
}) {
  const shown = String(quantityMilli / 1000);
  const [text, setText] = useState(shown);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(shown);
  }, [shown, editing]);
  const commit = () => {
    setEditing(false);
    const q = Number(text.replace(',', '.'));
    if (text.trim() && Number.isFinite(q) && q >= 0 && q <= 1_000_000) {
      const milli = Math.round(q * 1000);
      if (milli !== quantityMilli) onCommit(milli);
    } else setText(shown);
  };
  return (
    <input
      className="input pos-line__qty-input num"
      inputMode="decimal"
      value={text}
      onFocus={(e) => {
        setEditing(true);
        e.currentTarget.select();
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          setText(shown);
          setEditing(false);
        }
      }}
      aria-label={label}
    />
  );
}

/** The unit a line is shown at: the purchase cost on a staff purchase, PC time free. */
function displayUnit(line: CartLine, staff: boolean): number {
  if (line.kind === 'product')
    return staff ? line.product.purchaseCostCents : unitPriceOf(line.product);
  if (line.kind === 'time' && staff) return 0;
  if (line.kind === 'offer') return line.offer.priceCents;
  return line.unitPriceCents;
}

// ─── Staff purchase dialog ─────────────────────────────────────────────────────
/**
 * Records a staff purchase (0.20.7): no payment, the server takes the stock out at cost and books
 * the sale as a staff outflow with the user, date and time. Enter records it, Esc closes.
 */
function StaffPurchaseDialog({
  cart,
  totalCents,
  onClose,
  onCompleted,
}: {
  cart: Cart;
  totalCents: number;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const complete = useMutation({
    mutationFn: () =>
      api<StaffPurchaseSummary>('/staff-purchases', {
        method: 'POST',
        body: {
          items: cart.lines.flatMap((l) =>
            l.kind === 'product'
              ? [{ productId: l.product.id, quantityMilli: l.quantityMilli }]
              : [],
          ),
        },
      }),
    onSuccess: () => {
      toast.success(t('pos.staffRecorded'));
      onCompleted();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  const submit = () => {
    if (!complete.isPending) complete.mutate();
  };
  // Enter records the purchase from anywhere in the dialog; the Enter that opened it is ignored.
  const openedAt = useRef(performance.now());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.timeStamp <= openedAt.current) return;
      if (e.key === 'Enter' && !e.repeat && !isEditableElement(e.target as Element)) {
        e.preventDefault();
        submit();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('pos.staffConfirmTitle')}
      size="md"
      footer={
        <>
          <Button onClick={onClose}>
            {t('common.cancel')} <Kbd>Esc</Kbd>
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={complete.isPending}
            onClick={submit}
            data-testid="pos-staff-record"
          >
            <Users size={16} /> {t('pos.staffRecord')} <Kbd>Enter</Kbd>
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="muted pos-staff-hint">{t('pos.staffConfirmHint')}</p>
        <ul className="pos-staff-list">
          {cart.lines.map((line) => (
            <li key={lineKey(line)}>
              <span>
                {lineName(line)} <span className="faint num">× {line.quantityMilli / 1000}</span>
              </span>
              <span className="num">
                {line.kind === 'time'
                  ? t('pos.staffFree')
                  : fmt.money(displayUnit(line, true) * (line.quantityMilli / 1000))}
              </span>
            </li>
          ))}
        </ul>
        <div className="pos__grand" style={{ fontSize: 26 }}>
          <span>{t('pos.staffCostTotal')}</span>
          <span className="num">{fmt.money(totalCents)}</span>
        </div>
      </div>
    </Dialog>
  );
}

/** Selects a tender by its chip, so the panel's own switch (pre-fill, focus) runs. */
function clickMethod(mode: TenderMode): void {
  document.querySelector<HTMLButtonElement>(`[data-testid="pos-method-${mode}"]`)?.click();
}

/** F2 in the payment: the customer field of the panel; pay later or balance opens it if hidden. */
function focusDialogCustomer(modes: TenderMode[]): void {
  const find = () =>
    document.querySelector<HTMLInputElement>(
      '[role="dialog"] .tender-credit input, [role="dialog"] .tender-wallet input',
    );
  const input = find();
  if (input) {
    input.focus();
    return;
  }
  const fallback = (['credit', 'wallet'] as TenderMode[]).find((m) => modes.includes(m));
  if (!fallback) return;
  clickMethod(fallback);
  window.requestAnimationFrame(() => find()?.focus());
}

// ─── Payment dialog ────────────────────────────────────────────────────────────
/** A payment either completed the sale on the server, or was queued offline (Punkti 4). */
type CompletedOrOffline = { sale: SaleDetail; receipt: ReceiptData } | { offline: QueuedSale };

function PaymentDialog({
  cart,
  resumedId,
  totalCents,
  customer,
  onCustomerChange,
  onClose,
  onCompleted,
  onOffline,
  startMode = 'cash',
}: {
  cart: Cart;
  resumedId: string | null;
  totalCents: number;
  customer: CustomerSummary | null;
  /** "Pay later" needs a customer; picking one here attaches it to the sale as well. */
  onCustomerChange: (customer: CustomerSummary | null) => void;
  onClose: () => void;
  onCompleted: (sale: SaleDetail, receipt: ReceiptData) => void;
  /** Punkti 4: no connection, so the sale waits in the offline queue with its own number. */
  onOffline: (queued: QueuedSale) => void;
  /** 0.20.8: the first mode of the dialog ("Add to debt" opens on pay later). */
  startMode?: TenderMode;
}) {
  const { t, language } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const shiftGuard = useShiftGuard();
  const creditTotalCents = cartTotals(cart, ...customerDiscounts(customer), true).totalCents;
  const tender = useTender({ totalCents, creditTotalCents, customer, initialMode: startMode });
  const display = useCustomerDisplay();
  // `setTender` is stable; the `display` object is not (it changes whenever the tender does), so the
  // effects below depend on the setter only — depending on `display` looped on every render.
  const { setTender: reportTender } = display;

  // Customer display: what is being counted, live (cleared when the dialog closes).
  const { mode, paidCents, cashCents, walletCents, creditCents, changeCents, covered } = tender;
  useEffect(() => {
    reportTender({
      mode,
      paidCents,
      cashCents: cashCents ?? 0,
      walletCents: walletCents ?? 0,
      creditCents,
      changeCents: covered ? changeCents : paidCents - tender.totalCents,
      covered,
    });
  }, [
    reportTender,
    mode,
    paidCents,
    cashCents,
    walletCents,
    creditCents,
    changeCents,
    covered,
    tender.totalCents,
  ]);
  useEffect(() => () => reportTender(null), [reportTender]);

  // Punkti 4 (0.28.0): a sale made while this PC cannot reach the server waits in the offline
  // queue with its own number. Anything the server could not settle later is refused here.
  const queueOffline = (request: OfflineSaleDraft['request']): QueuedSale => {
    // 0.34.0: the code comes from the server — offline the customer would leave without one.
    if (hasInternetAccess(cart)) throw new OfflineRefusedError(t('pos.offlineInternet'));
    if (!getOfflineSnapshot().deviceCode) throw new OfflineRefusedError(t('pos.offlineNoDevice'));
    if (cart.lines.some((l) => l.kind !== 'product')) {
      throw new OfflineRefusedError(t('pos.offlineItems'));
    }
    if (
      request.customerId ||
      request.payments.some((p) => p.method === 'credit' || p.method === 'wallet')
    ) {
      throw new OfflineRefusedError(t('pos.offlineNoCustomer'));
    }
    const unitPrices = cart.lines.flatMap((l) =>
      l.kind === 'product'
        ? [{ productId: l.product.id, unitPriceCents: unitPriceOf(l.product) }]
        : [],
    );
    const lines = cart.lines.flatMap((l) => {
      if (l.kind !== 'product') return [];
      const unit = unitPriceOf(l.product);
      const lineCents = Math.max(0, Math.round((unit * l.quantityMilli) / 1000) - l.discountCents);
      return [
        { name: l.product.name, quantityMilli: l.quantityMilli, unitPriceCents: unit, lineCents },
      ];
    });
    return queueOfflineSale({ request, unitPrices, lines, totalCents });
  };

  const complete = useMutation({
    mutationFn: async (): Promise<CompletedOrOffline> => {
      if (cart.pc) {
        // Paid now at the till; the lines go on the PC's bill as a paid order.
        const order = await api<StationOrder>(`/sessions/${cart.pc.sessionId}/orders`, {
          method: 'POST',
          body: { items: pcItemsFromCart(cart), payments: tender.payments },
        });
        if (!order.saleId) throw new Error('The order has no sale');
        const sale = await api<SaleDetail>(`/sales/${order.saleId}`);
        const receipt = await api<ReceiptData>(`/sales/${order.saleId}/receipt`);
        return { sale, receipt };
      }
      // `accessCodes`: this till shows the internet codes a sale hands out (0.34.0).
      const request = cartToRequest(cart);
      const expected = new Map(
        cart.lines.flatMap((line) =>
          line.kind === 'product' && !line.memberWifi
            ? [
                [
                  line.product.id,
                  tender.creditCents > 0 && line.product.promoAllowOnCredit === false
                    ? line.product.sellingPriceCents
                    : unitPriceOf(line.product),
                ] as const,
              ]
            : [],
        ),
      );
      const body = {
        ...request,
        items: request.items.map((item) =>
          'productId' in item && !('memberWifi' in item) && expected.has(item.productId)
            ? { ...item, expectedPriceCents: expected.get(item.productId) }
            : item,
        ),
        payments: tender.payments,
        accessCodes: true,
      };
      if (!resumedId && getLiveStatus() !== 'connected') {
        return { offline: queueOffline(body as OfflineSaleDraft['request']) };
      }
      let sale: SaleDetail;
      try {
        sale = resumedId
          ? await api<SaleDetail>(`/sales/${resumedId}/complete`, { method: 'POST', body })
          : await api<SaleDetail>('/sales', { method: 'POST', body });
      } catch (err) {
        // The connection broke during the sale: it goes to the queue with the same
        // clientRequestId, so a retry can never sell twice (the server answers `duplicate`).
        // 0.34.0: with internet access the sale never goes to the offline queue (the cashier
        // would not see the code). The answer was lost, the sale may have been made: the same
        // request is sent again — it is made once, and its codes come back with it.
        if (err instanceof ApiError && err.status === 0 && hasInternetAccess(cart)) {
          throw new OfflineRefusedError(t('pos.internetRetry'));
        }
        if (!resumedId && err instanceof ApiError && err.status === 0) {
          return { offline: queueOffline(body as OfflineSaleDraft['request']) };
        }
        throw err;
      }
      const receipt = await api<ReceiptData>(`/sales/${sale.id}/receipt`);
      return { sale, receipt };
    },
    onSuccess: (res) => {
      if ('offline' in res) {
        onOffline(res.offline);
        return;
      }
      onCompleted(res.sale, res.receipt);
    },
    onError: (err) => {
      if (err instanceof OfflineRefusedError) {
        toast.error(err.message);
        return;
      }
      if (
        err instanceof ApiError &&
        ((err.details as { code?: string } | undefined)?.code === 'PRICE_CHANGED' ||
          err.code === 'price_changed')
      ) {
        toast.error(t('pos.priceChanged'));
        void queryClient.invalidateQueries({ queryKey: ['products'] });
        onClose();
        return;
      }
      if (shiftGuard.handle(err, () => complete.mutate())) return;
      const shortage = stockShortageOf(err);
      if (shortage) {
        // 0.34.0: for internet access "no stock" means the codes ran out (another till sold them).
        const internet = cart.lines.some(
          (l) =>
            l.kind === 'product' &&
            isInternetAccess(l.product) &&
            l.product.name === shortage.productName,
        );
        if (internet) {
          toast.error(
            shortage.availableMilli > 0
              ? t('pos.codesOnly', {
                  n: shortage.availableMilli / 1000,
                  name: shortage.productName,
                })
              : t('pos.codesNone', { name: shortage.productName }),
            t('pos.codesRefill'),
          );
          void queryClient.invalidateQueries({ queryKey: ['products'] });
          return;
        }
        // 0.33.4: the stock changed since the product was added: say it in the till's language.
        toast.error(stockShortageText(shortage, t), t('pos.stockHint'));
        void queryClient.invalidateQueries({ queryKey: ['products'] });
        return;
      }
      toast.error(
        membershipErrorText(err, t) ??
          (err instanceof ApiError ? err.message : t('common.errorGeneric')),
      );
      // The customer's membership or today's code may have changed meanwhile.
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });
  const submit = () => {
    if (tender.covered && !complete.isPending) complete.mutate();
  };

  // Enter completes from anywhere in the dialog (a tapped chip, the method row); the tendered
  // field handles its own Enter. F8 stays as a silent alias. Key events older than the dialog
  // (the Enter that opened it) are ignored.
  const openedAt = useRef(performance.now());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.timeStamp <= openedAt.current) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (
        e.key === 'F8' ||
        (e.key === 'Enter' && !e.repeat && !isEditableElement(e.target as Element))
      ) {
        e.preventDefault();
        submit();
        return;
      }
      // Methods without the mouse: ↑/↓ step through them (the cash field keeps its own caret and
      // ignores them), 1–9 pick one directly when no field is being typed in. Clicking the chip
      // reuses the panel's own switch, so the amounts are pre-filled exactly as with a tap.
      const modes = tender.modes;
      if (modes.length > 1 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const idx = Math.max(0, modes.indexOf(tender.mode));
        const next = (idx + (e.key === 'ArrowDown' ? 1 : -1) + modes.length) % modes.length;
        clickMethod(modes[next]!);
      } else if (
        modes.length > 1 &&
        /^[1-9]$/.test(e.key) &&
        Number(e.key) <= modes.length &&
        !isEditableElement(e.target as Element)
      ) {
        e.preventDefault();
        clickMethod(modes[Number(e.key) - 1]!);
      } else if (e.key === 'F2') {
        e.preventDefault();
        focusDialogCustomer(tender.modes);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('pos.paymentTitle')}
      size="md"
      footer={
        <>
          <Button onClick={onClose}>
            {t('common.cancel')} <Kbd>Esc</Kbd>
          </Button>
          <Button
            variant="primary"
            size="lg"
            disabled={!tender.covered}
            loading={complete.isPending}
            onClick={submit}
            data-testid="pos-complete"
          >
            {tender.mode === 'credit' && tender.creditCents > 0
              ? t('pos.completeOnTab')
              : t('pos.complete')}{' '}
            <Kbd>Enter</Kbd>
          </Button>
        </>
      }
    >
      <p className="faint pos-pay-keys">{t('pos.paymentKeys')}</p>
      {tender.totalCents !== totalCents && (
        <p className="text-warning">
          {t('pos.payLater')}: {tender.totalCents > totalCents ? '+' : ''}
          {((tender.totalCents - totalCents) / 100).toFixed(2)} —{' '}
          {language === 'sq' ? 'zbritja nuk lejohet me borxh' : 'discount not available on credit'}
        </p>
      )}
      <TenderPanel tender={tender} onSubmit={submit} onCustomerChange={onCustomerChange} />
    </Dialog>
  );
}
