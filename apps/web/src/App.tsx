import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Boxes,
  Clock,
  FileSpreadsheet,
  LogOut,
  Menu,
  MessageSquare,
  MonitorSmartphone,
  PackageCheck,
  RefreshCw,
  Settings,
  ShoppingBag,
  Store,
  Tag,
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  OrderStatus,
  PaymentMethod,
  PriceTierType,
} from '@tokoku/shared/enums';
import { SEED_TEMPLATES } from '@tokoku/shared/seed';
import { DEFAULT_STORE_SETTINGS } from '@tokoku/shared/engine';
import {
  googleSignInCustomer,
  googleSignInWithWorkspace,
  initAuthListener,
  isCustomFirebaseGoogleEnabled,
  persistBranchToFirestore,
  persistJournalToFirestore,
  persistOrderToFirestore,
  persistStockMovementToFirestore,
  persistTemplateToFirestore,
  signOutUser,
} from './lib/firebase';
import { posDb, type OfflinePosQueueRecord } from './lib/posDb';
import { apiUrl } from './lib/apiClient';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  StorefrontView,
  type StorefrontCheckoutPayload,
  type StorefrontTab,
} from './components/StorefrontView';
import type { BulkImportProductRow, ProductFormPayload } from './components/InventoryView';
import type { ManualOrderCreatePayload } from './components/WhatsAppView';
import type { ResetDemoStorePayload } from './components/StoreSettingsView';
import type { ResellerOrderSubmitPayload } from './components/ResellerPortalView';
import { normalizeWaPhone } from './lib/imageUpload';
import { StaffLoginModal, type ActiveStaffSession } from './components/StaffLoginModal';
import {
  CustomerLoginModal,
  clearCustomerProfile,
  loadSavedCustomerProfile,
  type CustomerProfile,
} from './components/CustomerLoginModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

// Lazy-load staff/admin portals so customers on mobile Storefront never download Recharts, Accounting, or POS bundles
const AnalyticsView = lazy(() =>
  import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const PosView = lazy(() =>
  import('./components/PosView').then((m) => ({ default: m.PosView }))
);
const InventoryView = lazy(() =>
  import('./components/InventoryView').then((m) => ({ default: m.InventoryView }))
);
const WhatsAppView = lazy(() =>
  import('./components/WhatsAppView').then((m) => ({ default: m.WhatsAppView }))
);
const AccountingRbacView = lazy(() =>
  import('./components/AccountingRbacView').then((m) => ({ default: m.AccountingRbacView }))
);
const IntegrationsSchemaView = lazy(() =>
  import('./components/IntegrationsSchemaView').then((m) => ({ default: m.IntegrationsSchemaView }))
);
const StoreSettingsView = lazy(() =>
  import('./components/StoreSettingsView').then((m) => ({ default: m.StoreSettingsView }))
);
const ResellerPortalView = lazy(() =>
  import('./components/ResellerPortalView').then((m) => ({ default: m.ResellerPortalView }))
);
const PromoCustomersView = lazy(() =>
  import('./components/PromoCustomersView').then((m) => ({ default: m.PromoCustomersView }))
);

function ViewLoadingFallback() {
  return (
    <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
      <div className="w-6 h-6 rounded-full border-2 border-teal-600 border-t-transparent animate-spin" />
      <span>Memuat modul...</span>
    </div>
  );
}
import type {
  AuditLogItem,
  BranchItem,
  BranchStockItem,
  CustomerRecord,
  DeliveryMethod,
  EnabledPaymentMethodsConfig,
  EnabledPriceTiersConfig,
  JournalEntryItem,
  MessageTemplateItem,
  OrderItemRecord,
  PosShiftItem,
  ProductVariantItem,
  StockInquiryItem,
  StockMovementItem,
  StoreSettings,
  VoucherDiscountType,
  VoucherItem,
} from '@tokoku/shared/types';

type AdminNavSection =
  | 'analytics'
  | 'inventory'
  | 'whatsapp'
  | 'promo'
  | 'accounting'
  | 'settings'
  | 'integrations'
  | 'pos';

const ADMIN_NAV_ITEMS: Array<{
  id: AdminNavSection;
  label: string;
  shortLabel: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'analytics', label: 'Beranda Toko', shortLabel: 'Beranda', breadcrumb: 'Ringkasan Bisnis', icon: BarChart3 },
  { id: 'pos', label: 'Kasir (POS)', shortLabel: 'Kasir', breadcrumb: 'Kasir Fisik', icon: MonitorSmartphone },
  { id: 'whatsapp', label: 'Pesanan & WA', shortLabel: 'Pesanan', breadcrumb: 'Pesanan, Pelunasan & WA', icon: MessageSquare },
  { id: 'inventory', label: 'Produk & Stok', shortLabel: 'Produk', breadcrumb: 'Produk, Stok & Cabang', icon: Boxes },
  { id: 'promo', label: 'Pelanggan & Promo', shortLabel: 'Promo', breadcrumb: 'Voucher Promo & Buku Pelanggan', icon: Tag },
  { id: 'accounting', label: 'Keuangan & Staf', shortLabel: 'Keuangan', breadcrumb: 'Laporan Keuangan & Akun Staf', icon: BookOpen },
  { id: 'settings', label: 'Pengaturan Toko', shortLabel: 'Atur', breadcrumb: 'Pengaturan Toko & UMKM', icon: Settings },
  {
    id: 'integrations',
    label: 'Google Sheets',
    shortLabel: 'Sheets',
    breadcrumb: 'Google Sheets, Drive & Forms',
    icon: FileSpreadsheet,
  },
];

const STAFF_SESSION_STORAGE_KEY = 'niagaomni_staff_token';
const BOOTSTRAP_CACHE_KEY = 'tokoku_bootstrap_cache_v1';

function readStoredStaffToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return (
      window.localStorage.getItem(STAFF_SESSION_STORAGE_KEY) ||
      window.sessionStorage.getItem(STAFF_SESSION_STORAGE_KEY)
    );
  } catch {
    return null;
  }
}

function writeStoredStaffToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) {
      window.localStorage.setItem(STAFF_SESSION_STORAGE_KEY, token);
      window.sessionStorage.setItem(STAFF_SESSION_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(STAFF_SESSION_STORAGE_KEY);
      window.sessionStorage.removeItem(STAFF_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function readCachedBootstrap(): Partial<{
  storeSettings: StoreSettings;
  branches: BranchItem[];
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
}> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStaffPortalPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '').toLowerCase();
  return (
    normalized === '/staff' ||
    normalized.startsWith('/staff/') ||
    normalized === '/admin' ||
    normalized.startsWith('/admin/')
  );
}

export default function App() {
  // Portal & Navigation State
  const [staffSession, setStaffSession] = useState<ActiveStaffSession | null>(null);
  const [isStaffRoute, setIsStaffRoute] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isStaffPortalPath(window.location.pathname) : false
  );
  const [adminPreviewStorefront, setAdminPreviewStorefront] = useState(false);
  const [adminNav, setAdminNav] = useState<AdminNavSection>('analytics');
  const [restockerTab, setRestockerTab] = useState<'inventory' | 'picking'>('inventory');
  const [resellerTab, setResellerTab] = useState<'catalog' | 'orders' | 'chat'>('catalog');
  const [mobileAdminNavOpen, setMobileAdminNavOpen] = useState(false);

  // Customer Storefront UI State
  const [storefrontTab, setStorefrontTab] = useState<StorefrontTab>('CATALOG');
  const [cartOpen, setCartOpen] = useState(false);
  const [cartCount, setCartCount] = useState(0);
  const [customerLoginOpen, setCustomerLoginOpen] = useState(false);
  const [localCustomer, setLocalCustomer] = useState<CustomerProfile | null>(() =>
    loadSavedCustomerProfile()
  );

  // Firebase Auth (optional Google Sign-In when VITE_FIREBASE_* set; Workspace OAuth inside Admin)
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const lastSyncedAtRef = useRef<number>(0);
  const lastCacheJsonRef = useRef<string>('');

  const activeCustomer: CustomerProfile | null = user?.email
    ? {
        displayName: user.displayName || user.email.split('@')[0],
        email: user.email,
        whatsapp: localCustomer?.whatsapp,
      }
    : localCustomer;

  // Core Omnichannel State (hydrated from persistent backend /api/bootstrap with sanitized offline cache fallback)
  const cachedBoot = useRef(readCachedBootstrap()).current;
  const [staffRestoreDone, setStaffRestoreDone] = useState<boolean>(
    () => !readStoredStaffToken()
  );
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(
    cachedBoot?.storeSettings ?? DEFAULT_STORE_SETTINGS
  );
  const [branches, setBranches] = useState<BranchItem[]>(
    cachedBoot?.branches?.length ? cachedBoot.branches : []
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [variants, setVariants] = useState<ProductVariantItem[]>(
    cachedBoot?.variants ?? []
  );
  const [stocks, setStocks] = useState<BranchStockItem[]>(
    cachedBoot?.stocks ?? []
  );
  const [orders, setOrders] = useState<OrderItemRecord[]>([]);
  const [journals, setJournals] = useState<JournalEntryItem[]>([]);
  const [shifts, setShifts] = useState<PosShiftItem[]>([]);
  const [movements, setMovements] = useState<StockMovementItem[]>([]);
  const [templates, setTemplates] = useState<MessageTemplateItem[]>(SEED_TEMPLATES);
  const [inquiries, setInquiries] = useState<StockInquiryItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [vouchers, setVouchers] = useState<VoucherItem[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [storageStatus, setStorageStatus] = useState<{ driver: string; durable: boolean }>({
    driver: 'unknown',
    durable: true,
  });
  const [syncingData, setSyncingData] = useState(false);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const guestSessionOrderIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      setIsStaffRoute(isStaffPortalPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigatePath = useCallback((nextPath: string) => {
    if (typeof window !== 'undefined' && window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setIsStaffRoute(isStaffPortalPath(nextPath));
  }, []);

  useEffect(() => {
    const unsub = initAuthListener(({ user: u, accessToken: tok }) => {
      setUser(u);
      setAccessToken(tok);
    });
    return unsub;
  }, []);

  // Auto-restore persisted staff session on mount via GET /api/staff/me (persists across mobile PWA restarts)
  useEffect(() => {
    let active = true;
    const savedToken = readStoredStaffToken();
    if (!savedToken) return;

    void fetch(apiUrl('/api/staff/me'), {
      headers: { Authorization: `Bearer ${savedToken}` },
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            writeStoredStaffToken(null);
          }
          return;
        }
        const data = await res.json();
        if (data?.session) {
          const restored: ActiveStaffSession = {
            token: savedToken,
            username: data.session.username,
            fullName: data.session.fullName,
            role: data.session.role,
            branchId: data.session.branchId,
          };
          setStaffSession(restored);
          if (
            (restored.role === 'KASIR' ||
              restored.role === 'RESTOCKER' ||
              restored.role === 'RESELLER') &&
            restored.branchId !== 'ALL'
          ) {
            setSelectedBranchId(restored.branchId);
          }
        }
      })
      .catch(() => {
        // Offline or server temporarily unreachable; keep token for retry
      })
      .finally(() => {
        if (active) setStaffRestoreDone(true);
      });

    return () => {
      active = false;
    };
  }, []);

  const refreshBootstrap = useCallback(
    async (overrideToken?: string | null, overrideEmail?: string | null) => {
      setSyncingData(true);
      try {
        const token = overrideToken !== undefined ? overrideToken : staffSession?.token ?? null;
        const email = overrideEmail !== undefined ? overrideEmail : activeCustomer?.email ?? null;
        const params = new URLSearchParams();
        if (!token && email) {
          params.set('customerEmail', email);
        }
        params.set('_t', String(Date.now()));
        const url = apiUrl(`/api/bootstrap?${params.toString()}`);
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;

        const res = await fetch(url, { headers, cache: 'no-store' });
        if (!res.ok) {
          setSyncWarning('Server sedang sibuk atau belum merespons. Data terakhir yang tersimpan ditampilkan.');
          return;
        }
        const data = await res.json();
        lastSyncedAtRef.current = Date.now();
        setSyncWarning(null);
        if (data.storeSettings) setStoreSettings(data.storeSettings);
        if (Array.isArray(data.branches)) setBranches(data.branches);
        if (Array.isArray(data.variants)) setVariants(data.variants);
        if (Array.isArray(data.stocks)) setStocks(data.stocks);
        if (Array.isArray(data.orders)) {
          const incoming: OrderItemRecord[] = data.orders;
          if (token) {
            setOrders(incoming);
          } else {
            const incomingIds = new Set(incoming.map((o) => o.id));
            setOrders((prev) => [
              ...incoming,
              ...prev.filter(
                (o) => !incomingIds.has(o.id) && guestSessionOrderIdsRef.current.has(o.id)
              ),
            ]);
          }
        }
        if (Array.isArray(data.shifts)) setShifts(data.shifts);
        if (Array.isArray(data.movements)) setMovements(data.movements);
        if (Array.isArray(data.journals)) setJournals(data.journals);
        if (Array.isArray(data.templates)) setTemplates(data.templates);
        if (Array.isArray(data.inquiries)) setInquiries(data.inquiries);
        if (Array.isArray(data.auditLogs)) setAuditLogs(data.auditLogs);
        if (Array.isArray(data.vouchers)) setVouchers(data.vouchers);
        if (Array.isArray(data.customers)) setCustomers(data.customers);
        if (data.storageStatus && typeof data.storageStatus.durable === 'boolean') {
          setStorageStatus({
            driver: String(data.storageStatus.driver ?? 'unknown'),
            durable: Boolean(data.storageStatus.durable),
          });
        }

        // Always refresh public offline cache (sanitized, never stores HPP/FIFO/staff secrets)
        // so Admin resets/edits immediately overwrite any older cached demo catalog.
        if (typeof window !== 'undefined' && data.storeSettings) {
          try {
            const sanitizedVariants = Array.isArray(data.variants)
              ? (data.variants as ProductVariantItem[])
                  .filter((v) => v.isActive !== false)
                  .map((v) => ({ ...v, defaultCostPrice: '0.00' }))
              : [];
            const sanitizedStocks = Array.isArray(data.stocks)
              ? (data.stocks as BranchStockItem[]).map((s) => ({
                  ...s,
                  weightedAvgCost: '0.00',
                  fifoBatches: [],
                }))
              : [];
            const nextCacheJson = JSON.stringify({
              storeSettings: data.storeSettings,
              branches: Array.isArray(data.branches) ? data.branches : [],
              variants: sanitizedVariants,
              stocks: sanitizedStocks,
            });
            if (nextCacheJson !== lastCacheJsonRef.current) {
              window.localStorage.setItem(BOOTSTRAP_CACHE_KEY, nextCacheJson);
              lastCacheJsonRef.current = nextCacheJson;
            }
          } catch {
            // ignore storage quota
          }
        }
      } catch {
        setSyncWarning('Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu coba muat ulang.');
      } finally {
        setSyncingData(false);
      }
    },
    [staffSession?.token, activeCustomer?.email]
  );

  useEffect(() => {
    if (!staffRestoreDone) return;
    void refreshBootstrap();
  }, [staffRestoreDone, refreshBootstrap]);

  // Battery-friendly event-driven sync: NO continuous 45s polling timer waking Android radio/CPU.
  // Refreshes automatically when returning to the app or reconnecting if >= 90s elapsed since last sync.
  useEffect(() => {
    if (!staffSession?.token || typeof window === 'undefined') return;
    const MIN_STALE_MS = 90_000;
    const syncIfStale = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (Date.now() - lastSyncedAtRef.current >= MIN_STALE_MS) {
        void refreshBootstrap();
      }
    };
    document.addEventListener('visibilitychange', syncIfStale);
    window.addEventListener('online', syncIfStale);
    return () => {
      document.removeEventListener('visibilitychange', syncIfStale);
      window.removeEventListener('online', syncIfStale);
    };
  }, [staffSession?.token, refreshBootstrap]);

  useEffect(() => {
    if (typeof document !== 'undefined' && storeSettings.storeName) {
      document.title = `${storeSettings.storeName} — Belanja Online & Kasir UMKM`;
    }
  }, [storeSettings.storeName]);

  // Open Customer Login Modal (Email/Nama + optional Google Sign-In when configured)
  const handleOpenCustomerLogin = () => {
    setAuthError(null);
    setCustomerLoginOpen(true);
  };

  // Optional Google OAuth Sign-In for customers (only shown when VITE_FIREBASE_* is configured)
  const handleCustomerGoogleOAuth = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await googleSignInCustomer();
      setUser(res.user);
      setCustomerLoginOpen(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Gagal masuk dengan Google.');
    } finally {
      setAuthBusy(false);
    }
  };

  // Admin Workspace login (Google Sheets, Drive, Forms scopes — Admin portal only)
  const handleAdminWorkspaceSignIn = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await googleSignInWithWorkspace();
      setUser(res.user);
      setAccessToken(res.accessToken);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Gagal menghubungkan Google Workspace.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCustomerSignOut = async () => {
    clearCustomerProfile();
    setLocalCustomer(null);
    if (user) {
      await signOutUser();
      setUser(null);
      setAccessToken(null);
    }
  };

  const handleStaffLogout = async () => {
    const token = staffSession?.token;
    writeStoredStaffToken(null);
    setStaffSession(null);
    setAdminPreviewStorefront(false);
    setMobileAdminNavOpen(false);
    setSelectedBranchId('ALL');
    setAdminNav('analytics');
    setAuthError(null);
    navigatePath('/staff');
    if (token) {
      try {
        await fetch(apiUrl('/api/staff/logout'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Ignore network errors on logout
      }
    }
  };

  const staffHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSession?.token) {
      h.Authorization = `Bearer ${staffSession.token}`;
    }
    return h;
  }, [staffSession?.token]);

  const assertStaffToken = (): void => {
    if (!staffSession?.token) {
      throw new Error('Sesi staf telah berakhir. Silakan login kembali.');
    }
  };

  const handleStorefrontCheckout = async (
    payload: StorefrontCheckoutPayload
  ): Promise<OrderItemRecord> => {
    const res = await fetch(apiUrl('/api/orders/checkout'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Checkout gagal diproses di server.');
    }
    const created: OrderItemRecord = data.order;
    guestSessionOrderIdsRef.current.add(created.id);
    setOrders((prev) => [created, ...prev.filter((o) => o.id !== created.id)]);
    void persistOrderToFirestore(created).catch(() => {});
    void refreshBootstrap();
    return created;
  };

  const handleSubmitPosTransaction = async (payload: {
    branchId: string;
    posShiftId: string;
    offlineClientTxId?: string;
    customerName?: string;
    customerWhatsapp?: string;
    buyerNote?: string;
    deliveryMethod?: DeliveryMethod;
    manualShippingCost?: string;
    shippingNote?: string;
    discountTotal?: string;
    voucherCode?: string;
    items: Array<{ variantId: string; qty: number; tierType?: PriceTierType }>;
    payments: Array<{ method: PaymentMethod; amount: string; idempotencyKey?: string }>;
    createdAt?: string;
  }): Promise<OrderItemRecord> => {
    const res = await fetch(apiUrl('/api/pos/transactions'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Transaksi POS gagal disimpan ke server.');
    }
    const created: OrderItemRecord = data.order;
    void persistOrderToFirestore(created).catch(() => {});
    await refreshBootstrap();
    return created;
  };

  const handleSyncOfflineBatch = async (
    records: OfflinePosQueueRecord[],
    shiftId: string
  ): Promise<{ syncedIds: string[]; failedCount: number }> => {
    const res = await fetch(apiUrl('/api/pos/transactions/sync'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({
        transactions: records.map((rec) => {
          const rawName = rec.payload.customerName?.trim();
          const cleanName =
            rawName &&
            rawName.toLowerCase() !== 'pelanggan walk-in pos' &&
            rawName.toLowerCase() !== 'pelanggan walk-in'
              ? rawName
              : undefined;
          const rawWa = rec.payload.customerWhatsapp?.trim();
          const cleanWa = rawWa && rawWa !== '-' ? rawWa : undefined;
          const voucherCode = rec.voucherCode ?? rec.payload.voucherCode;
          const discountTotal =
            rec.manualDiscountTotal ?? (voucherCode ? undefined : rec.payload.discountTotal);
          return {
            branchId: rec.branchId,
            posShiftId: shiftId,
            offlineClientTxId: rec.offlineClientTxId,
            customerName: cleanName,
            customerWhatsapp: cleanWa,
            buyerNote: rec.payload.buyerNote,
            deliveryMethod: rec.payload.deliveryMethod,
            manualShippingCost:
              rec.payload.deliveryMethod === 'STORE_COURIER'
                ? rec.payload.shippingCost
                : undefined,
            shippingNote: rec.payload.shippingNote,
            discountTotal,
            voucherCode,
            items: rec.payload.items.map((item) => ({
              variantId: item.variantId,
              qty: item.qty,
              tierType: rec.priceTier,
            })),
            payments: rec.payload.payments.map((p) => ({
              method: p.method,
              amount: p.amount,
              idempotencyKey: p.idempotencyKey,
            })),
            createdAt: rec.payload.createdAt,
          };
        }),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Sinkronisasi antrean offline gagal.');
    }
    const syncedIds: string[] = Array.isArray(data.orders)
      ? data.orders
          .map((o: { offlineClientTxId?: string }) => o.offlineClientTxId)
          .filter((id: unknown): id is string => typeof id === 'string')
      : [];
    const failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
    await refreshBootstrap();
    return { syncedIds, failedCount };
  };

  const handleOpenShift = async (
    branchId: string,
    cashierName: string,
    openingCash: string
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/pos/shifts/open'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ branchId, cashierName, openingCash }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || 'Gagal membuka shift kasir di server.';
      setAuthError(message);
      throw new Error(message);
    }
    await refreshBootstrap();
  };

  // Escape key dismissal for Mobile Admin Drawer
  useEffect(() => {
    if (!mobileAdminNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileAdminNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileAdminNavOpen]);

  const handleCloseShift = async (
    shiftId: string,
    actualClosingCash: string
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/pos/shifts/${encodeURIComponent(shiftId)}/close`), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ actualClosingCash }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || 'Gagal menutup shift kasir di server.';
      setAuthError(message);
      throw new Error(message);
    }
    await refreshBootstrap();
  };

  const handleRecordShiftCashMovement = async (
    shiftId: string,
    payload: {
      type: 'CASH_IN' | 'CASH_OUT' | 'BANK_DROP';
      amount: string;
      category: string;
      notes: string;
    }
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(
      apiUrl(`/api/pos/shifts/${encodeURIComponent(shiftId)}/cash-movement`),
      {
        method: 'POST',
        headers: staffHeaders(),
        body: JSON.stringify(payload),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mencatat mutasi kas shift.');
    }
    if (data.journal) void persistJournalToFirestore(data.journal).catch(() => {});
    await refreshBootstrap();
  };

  const handleCreateVoucher = async (payload: {
    code: string;
    name: string;
    discountType: VoucherDiscountType;
    discountValue: string;
    maxDiscountAmount?: string;
    minOrderAmount?: string;
    maxUsageCount?: number;
    expiresAt?: string;
  }): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/vouchers'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat voucher promo.');
    }
    await refreshBootstrap();
  };

  const handleUpdateVoucher = async (
    voucherId: string,
    patch: { isActive?: boolean; name?: string }
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/vouchers/${encodeURIComponent(voucherId)}`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui voucher.');
    }
    await refreshBootstrap();
  };

  const handleDeleteVoucher = async (voucherId: string): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/vouchers/${encodeURIComponent(voucherId)}`), {
      method: 'DELETE',
      headers: staffHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menghapus voucher.');
    }
    await refreshBootstrap();
  };

  const handleSaveCustomer = async (payload: {
    name: string;
    whatsapp: string;
    email?: string;
    tier?: PriceTierType;
    notes?: string;
  }): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/customers'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menyimpan data pelanggan.');
    }
    await refreshBootstrap();
  };

  const handleUpdateCustomer = async (
    customerId: string,
    patch: { name?: string; tier?: PriceTierType; notes?: string }
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/customers/${encodeURIComponent(customerId)}`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui pelanggan.');
    }
    await refreshBootstrap();
  };

  const handleSaveStoreSettings = async (
    patch: Partial<
      Omit<StoreSettings, 'updatedAt' | 'enabledPaymentMethods' | 'enabledPriceTiers'>
    > & {
      enabledPaymentMethods?: Partial<EnabledPaymentMethodsConfig>;
      enabledPriceTiers?: Partial<EnabledPriceTiersConfig>;
    }
  ): Promise<StoreSettings> => {
    const res = await fetch(apiUrl('/api/settings'), {
      method: 'PUT',
      headers: staffHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menyimpan pengaturan toko.');
    }
    const saved: StoreSettings | undefined = data.storeSettings ?? data.settings;
    if (saved) {
      setStoreSettings(saved);
    }
    await refreshBootstrap();
    return saved ?? storeSettings;
  };

  const handleResetDemoStore = async (
    payload: ResetDemoStorePayload
  ): Promise<{ durablePersistence: boolean }> => {
    const res = await fetch(apiUrl('/api/store/reset-demo'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mereset data demo.');
    }
    const durable = data.durablePersistence !== false;
    setStorageStatus({
      driver: String(data.storageDriver ?? storageStatus.driver),
      durable,
    });
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem('tokoku_storefront_cart_v1');
        if (data.storeSettings && data.branch) {
          window.localStorage.setItem(
            BOOTSTRAP_CACHE_KEY,
            JSON.stringify({
              storeSettings: data.storeSettings,
              branches: [data.branch],
              variants: [],
              stocks: [],
            })
          );
        } else {
          window.localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
    try {
      await posDb.offlineQueue.clear();
    } catch {
      // ignore IndexedDB errors
    }
    if (data.storeSettings) setStoreSettings(data.storeSettings);
    if (data.branch) setBranches([data.branch]);
    setVariants([]);
    setStocks([]);
    setOrders([]);
    setJournals([]);
    setShifts([]);
    setMovements([]);
    setInquiries([]);
    setVouchers([]);
    setCustomers([]);
    setSelectedBranchId('ALL');
    await refreshBootstrap();
    return { durablePersistence: durable };
  };

  const handleRecordOperatingExpense = async (payload: {
    branchId: string;
    category: string;
    description: string;
    amount: string;
    paymentSource: 'CASH' | 'BANK';
  }): Promise<void> => {
    const res = await fetch(apiUrl('/api/accounting/expenses'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mencatat pengeluaran operasional.');
    }
    if (data.journal) void persistJournalToFirestore(data.journal).catch(() => {});
    await refreshBootstrap();
  };

  const handleCreateProduct = async (payload: ProductFormPayload): Promise<void> => {
    const res = await fetch(apiUrl('/api/products'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menambahkan produk baru.');
    }
    await refreshBootstrap();
  };

  const handleUpdateProduct = async (
    variantId: string,
    patch: Partial<ProductVariantItem>
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/products/${encodeURIComponent(variantId)}`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui produk.');
    }
    await refreshBootstrap();
  };

  const handleDeactivateProduct = async (variantId: string): Promise<void> => {
    const res = await fetch(apiUrl(`/api/products/${encodeURIComponent(variantId)}`), {
      method: 'DELETE',
      headers: staffHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menonaktifkan produk.');
    }
    await refreshBootstrap();
  };

  const handleBulkImportProducts = async (
    rows: BulkImportProductRow[]
  ): Promise<{
    createdCount: number;
    skipped: Array<{ row: number; productName: string; reason: string }>;
  }> => {
    const res = await fetch(apiUrl('/api/products/bulk-import'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ products: rows }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mengimpor produk CSV.');
    }
    await refreshBootstrap();
    return {
      createdCount: Number(data.createdCount) || 0,
      skipped: Array.isArray(data.skipped) ? data.skipped : [],
    };
  };

  const handleUpdateStockMeta = async (payload: {
    branchId: string;
    variantId: string;
    reorderPoint?: number;
    binLocation?: string;
  }): Promise<void> => {
    const res = await fetch(apiUrl('/api/inventory/stock-meta'), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui aturan stok cabang.');
    }
    await refreshBootstrap();
  };

  const handleAddBranch = async (
    newBranchInput: Omit<BranchItem, 'id' | 'isActive'>
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/branches'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(newBranchInput),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menambah cabang baru.');
    }
    if (data.branch) void persistBranchToFirestore(data.branch).catch(() => {});
    await refreshBootstrap();
  };

  const handleUpdateBranch = async (
    branchId: string,
    patch: Partial<Omit<BranchItem, 'id'>>
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/branches/${encodeURIComponent(branchId)}`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui data cabang.');
    }
    if (data.branch) void persistBranchToFirestore(data.branch).catch(() => {});
    await refreshBootstrap();
  };

  const handleAdjustStock = async (
    branchId: string,
    variantId: string,
    qtyDelta: number,
    unitCost: string,
    notes: string
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/inventory/adjust'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ branchId, variantId, qtyDelta, unitCost, notes }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menyimpan penyesuaian stok.');
    }
    if (data.movement) void persistStockMovementToFirestore(data.movement).catch(() => {});
    if (data.journal) void persistJournalToFirestore(data.journal).catch(() => {});
    await refreshBootstrap();
  };

  const handleTransferStock = async (
    fromBranchId: string,
    toBranchId: string,
    variantId: string,
    qty: number
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/inventory/transfer'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ fromBranchId, toBranchId, variantId, qty }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memindahkan stok antar cabang.');
    }
    if (Array.isArray(data.movements)) {
      for (const mv of data.movements) {
        void persistStockMovementToFirestore(mv).catch(() => {});
      }
    }
    await refreshBootstrap();
  };

  const handleAdvanceOrderStatus = async (
    orderId: string,
    nextStatus: OrderStatus,
    options?: { courierName?: string; awbNumber?: string }
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(orderId)}/status`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify({
        status: nextStatus,
        courierName: options?.courierName,
        awbNumber: options?.awbNumber,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui status pesanan.');
    }
    await refreshBootstrap();
  };

  const handleUpdateOrderShipping = async (
    orderId: string,
    payload: { shippingCost: string; shippingNote: string; deliveryMethod?: DeliveryMethod }
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(orderId)}/shipping`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui ongkir pesanan.');
    }
    if (data.order) void persistOrderToFirestore(data.order).catch(() => {});
    await refreshBootstrap();
  };

  const handleCreateManualOrder = async (
    payload: ManualOrderCreatePayload
  ): Promise<OrderItemRecord> => {
    const res = await fetch(apiUrl('/api/orders/manual'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat pesanan manual.');
    }
    const created: OrderItemRecord = data.order;
    void persistOrderToFirestore(created).catch(() => {});
    await refreshBootstrap();
    return created;
  };

  const handleConfirmOrderPayment = async (
    orderId: string,
    payload: { paymentMethod: PaymentMethod; amount?: string; note?: string }
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(orderId)}/confirm-payment`), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mengonfirmasi pelunasan.');
    }
    if (data.order) void persistOrderToFirestore(data.order).catch(() => {});
    if (data.journal) void persistJournalToFirestore(data.journal).catch(() => {});
    await refreshBootstrap();
  };

  const handleCancelOrder = async (
    orderId: string,
    payload: { reason?: string; restockItems?: boolean }
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(orderId)}/cancel`), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membatalkan pesanan.');
    }
    if (data.order) void persistOrderToFirestore(data.order).catch(() => {});
    if (Array.isArray(data.reversals)) {
      for (const rev of data.reversals) {
        void persistJournalToFirestore(rev).catch(() => {});
      }
    }
    await refreshBootstrap();
  };

  const handleUpdateTemplate = async (updated: MessageTemplateItem): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/templates/${encodeURIComponent(updated.id)}`), {
      method: 'PUT',
      headers: staffHeaders(),
      body: JSON.stringify({
        name: updated.name,
        bodyTemplate: updated.bodyTemplate,
        isActive: updated.isActive,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || 'Gagal menyimpan perubahan template pesan.';
      setAuthError(message);
      throw new Error(message);
    }
    void persistTemplateToFirestore(updated).catch(() => {});
    await refreshBootstrap();
  };

  const handleCreateInquiry = async (payload: {
    branchId: string;
    sku: string;
    productName: string;
    initialMessage: string;
  }): Promise<StockInquiryItem | void> => {
    const res = await fetch(apiUrl('/api/inquiries'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat tiket koordinasi gudang.');
    }
    await refreshBootstrap();
    return data.inquiry as StockInquiryItem | undefined;
  };

  const handleSendInquiryMessage = async (
    inquiryId: string,
    senderType: 'ADMIN_KASIR' | 'RESTOCKER' | 'RESELLER',
    body: string
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/inquiries/${encodeURIComponent(inquiryId)}/messages`), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify({ senderType, body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || 'Gagal mengirim pesan koordinasi.';
      setAuthError(message);
      throw new Error(message);
    }
    await refreshBootstrap();
  };

  const handleCreateResellerOrder = async (
    payload: ResellerOrderSubmitPayload
  ): Promise<OrderItemRecord> => {
    assertStaffToken();
    const res = await fetch(apiUrl('/api/orders/reseller'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat pesanan reseller.');
    }
    await refreshBootstrap();
    return data.order as OrderItemRecord;
  };

  const handleUpdateInquiryStatus = async (
    inquiryId: string,
    status: 'OPEN' | 'RESOLVED'
  ): Promise<void> => {
    const res = await fetch(apiUrl(`/api/inquiries/${encodeURIComponent(inquiryId)}/status`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify({ status }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || 'Gagal memperbarui status tiket koordinasi.';
      setAuthError(message);
      throw new Error(message);
    }
    await refreshBootstrap();
  };

  const handleReverseJournal = async (journalId: string): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/accounting/journals/${encodeURIComponent(journalId)}/reverse`), {
      method: 'POST',
      headers: staffHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat jurnal balik.');
    }
    if (data.reversal) void persistJournalToFirestore(data.reversal).catch(() => {});
    await refreshBootstrap();
  };

  const activeBranches = branches.filter((b) => b.isActive);
  const posSelectableBranches = activeBranches.length > 0 ? activeBranches : branches;
  const activePosBranch =
    selectedBranchId === 'ALL'
      ? posSelectableBranches[0]
      : posSelectableBranches.find((b) => b.id === selectedBranchId) ?? posSelectableBranches[0];

  const handleUpdateVariantBarcode = async (
    variantId: string,
    payload: {
      factoryBarcode?: string;
      barcode?: string;
      barcodeSource: 'FACTORY' | 'INTERNAL';
    }
  ): Promise<void> => {
    assertStaffToken();
    const res = await fetch(apiUrl(`/api/products/${encodeURIComponent(variantId)}/barcode`), {
      method: 'PATCH',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Gagal menyimpan barcode ke server.');
    }
    await refreshBootstrap();
  };

  const handleStaffAuthenticated = (session: ActiveStaffSession) => {
    writeStoredStaffToken(session.token);
    setStaffSession(session);
    setAdminPreviewStorefront(false);
    setAuthError(null);
    setAdminNav('analytics');
    if (
      (session.role === 'KASIR' || session.role === 'RESTOCKER' || session.role === 'RESELLER') &&
      session.branchId !== 'ALL'
    ) {
      setSelectedBranchId(session.branchId);
    } else {
      setSelectedBranchId('ALL');
    }
    void refreshBootstrap(session.token, null);
  };

  const pendingAttentionOrderCount = orders.filter(
    (o) =>
      (selectedBranchId === 'ALL' || o.branchId === selectedBranchId) &&
      (o.status === OrderStatus.PENDING || o.status === OrderStatus.PAID)
  ).length;

  const showStaffLoginPage = isStaffRoute && !staffSession;
  const showCustomerStorefront = (!staffSession && !isStaffRoute) || adminPreviewStorefront;
  const showKasirPortal = staffSession?.role === 'KASIR' && !adminPreviewStorefront;
  const showRestockerPortal = staffSession?.role === 'RESTOCKER' && !adminPreviewStorefront;
  const showResellerPortal = staffSession?.role === 'RESELLER' && !adminPreviewStorefront;
  const showAdminPortal = staffSession?.role === 'ADMIN' && !adminPreviewStorefront;

  const currentAdminMeta =
    ADMIN_NAV_ITEMS.find((n) => n.id === adminNav) ?? ADMIN_NAV_ITEMS[0];

  return (
    <ErrorBoundary>
      {/* ===================================================================== */}
      {/* PORTAL 1 (DEFAULT): TAMPILAN UTAMA USER / PELANGGAN ONLY              */}
      {/* ===================================================================== */}
      {showCustomerStorefront && (
        <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
          {/* Clean Modern E-Commerce Header */}
          <header className="sticky top-0 z-30 bg-white border-b border-slate-200/90 shadow-2xs safe-pt">
            <div className="max-w-7xl mx-auto h-14 sm:h-16 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-4">
              {/* Left: Brand */}
              <button
                type="button"
                onClick={() => setStorefrontTab('CATALOG')}
                className="flex items-center gap-2.5 text-left min-w-0 group"
              >
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-teal-700/20 group-hover:scale-105 transition-transform">
                  <Store className="w-4.5 h-4.5" />
                </span>
                <div className="min-w-0">
                  <span className="block text-sm sm:text-lg font-extrabold tracking-tight text-slate-900 truncate leading-tight">
                    {storeSettings.storeName}
                  </span>
                  <span className="hidden sm:block text-[11px] font-medium text-teal-700 leading-tight">
                    Belanja Langsung · Stok Real-Time
                  </span>
                </div>
              </button>

              {/* Center: Segmented Pill Storefront Navigation (Tablet & Desktop) */}
              <nav
                aria-label="Navigasi toko"
                className="hidden md:flex items-center gap-1 p-1 bg-slate-100/90 rounded-full border border-slate-200/60"
              >
                {(
                  [
                    { id: 'CATALOG', label: 'Katalog' },
                    { id: 'PREORDER', label: 'Pre-Order' },
                    { id: 'ORDERS', label: 'Pesanan Saya' },
                  ] as const
                ).map((item) => {
                  const active = storefrontTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setStorefrontTab(item.id)}
                      className={`px-4 py-1.5 text-sm font-semibold rounded-full whitespace-nowrap transition-all ${
                        active
                          ? 'text-teal-900 bg-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </nav>

              {/* Right: PWA Install + Cart + Customer Login */}
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <div className="hidden sm:block">
                  <PWAInstallButton />
                </div>
                <button
                  type="button"
                  onClick={() => setCartOpen(true)}
                  aria-label="Buka keranjang belanja"
                  className="hidden md:inline-flex relative items-center gap-1.5 px-3 py-2 text-sm font-semibold text-teal-950 bg-teal-50/90 border border-teal-200 hover:bg-teal-100 rounded-full whitespace-nowrap transition-colors min-h-[42px]"
                >
                  <ShoppingBag className="w-4 h-4 text-teal-700" />
                  <span>Keranjang</span>
                  {cartCount > 0 && (
                    <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 text-[11px] font-bold bg-teal-700 text-white rounded-full tabular-nums">
                      {cartCount}
                    </span>
                  )}
                </button>

                {activeCustomer ? (
                  <div className="flex items-center gap-1.5 sm:gap-2 pl-0.5 sm:pl-1">
                    <span className="hidden lg:inline text-xs font-medium text-slate-700 truncate max-w-[140px]">
                      {activeCustomer.displayName || activeCustomer.email}
                    </span>
                    <button
                      type="button"
                      onClick={handleCustomerSignOut}
                      aria-label="Keluar akun pelanggan"
                      className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap min-h-[40px]"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Keluar</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenCustomerLogin}
                    disabled={authBusy}
                    className="inline-flex items-center gap-1.5 sm:gap-2 px-3 py-2 text-xs sm:text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl whitespace-nowrap disabled:opacity-60 min-h-[40px]"
                  >
                    <UserIcon className="w-3.5 h-3.5 shrink-0" />
                    <span className="sm:hidden">Masuk</span>
                    <span className="hidden sm:inline">Masuk Pelanggan</span>
                  </button>
                )}

                {staffSession?.role === 'ADMIN' && (
                  <button
                    type="button"
                    onClick={() => setAdminPreviewStorefront(false)}
                    className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-xl whitespace-nowrap min-h-[40px]"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Kembali ke Admin</span>
                    <span className="sm:hidden">Admin</span>
                  </button>
                )}
              </div>
            </div>
          </header>

          {(authError || syncWarning) && (
            <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-4 space-y-2">
              {authError && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                  {authError}
                </div>
              )}
              {syncWarning && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                  <span>{syncWarning}</span>
                  <button
                    type="button"
                    onClick={() => void refreshBootstrap()}
                    className="px-2.5 py-1 text-xs font-semibold bg-white border border-amber-300 rounded hover:bg-amber-100 whitespace-nowrap"
                  >
                    Coba Lagi
                  </button>
                </div>
              )}
            </div>
          )}

          <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8">
            <StorefrontView
              branches={branches}
              variants={variants}
              stocks={stocks}
              orders={orders}
              vouchers={vouchers}
              storeSettings={storeSettings}
              activeTab={storefrontTab}
              onChangeTab={setStorefrontTab}
              cartOpen={cartOpen}
              onCartOpenChange={setCartOpen}
              onCartCountChange={setCartCount}
              customerUser={
                activeCustomer
                  ? {
                      displayName: activeCustomer.displayName,
                      email: activeCustomer.email,
                      whatsapp: activeCustomer.whatsapp,
                    }
                  : null
              }
              onCustomerGmailSignIn={handleOpenCustomerLogin}
              onSubmitCheckout={handleStorefrontCheckout}
            />
          </main>

          <footer
            className={`border-t border-slate-200 bg-white mt-8 sm:mt-12 ${
              cartCount > 0 ? 'pb-36 md:pb-0' : 'pb-24 md:pb-0'
            }`}
          >
            <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
              <div>
                <span className="font-semibold text-slate-800">{storeSettings.storeName}</span> — Belanja langsung dari{' '}
                {(() => {
                  const activeCities = Array.from(
                    new Set(branches.filter((b) => b.isActive).map((b) => b.city).filter(Boolean))
                  );
                  if (activeCities.length === 0) return 'cabang terdekat Anda.';
                  if (activeCities.length === 1) return `cabang kami di ${activeCities[0]}.`;
                  return `${activeCities.length} cabang aktif (${activeCities.slice(0, -1).join(', ')} & ${activeCities[activeCities.length - 1]}).`;
                })()}
              </div>
              {storeSettings.storeWhatsapp && (
                <a
                  href={`https://wa.me/${normalizeWaPhone(storeSettings.storeWhatsapp)}?text=${encodeURIComponent(`Halo ${storeSettings.storeName}, saya ingin bertanya mengenai produk & pemesanan.`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-xl whitespace-nowrap"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Chat WhatsApp Toko
                </a>
              )}
            </div>
          </footer>

          {/* Native Android Bottom Navigation Bar for Storefront Customers (< md) */}
          <nav
            aria-label="Navigasi cepat pelanggan"
            className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200/90 px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] grid grid-cols-4 gap-1 shadow-[0_-4px_20px_rgba(15,23,42,0.06)] no-print"
          >
            <button
              type="button"
              onClick={() => setStorefrontTab('CATALOG')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                storefrontTab === 'CATALOG'
                  ? 'text-teal-800 bg-teal-50'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Store className="w-4.5 h-4.5 mb-0.5" />
              <span>Katalog</span>
            </button>
            <button
              type="button"
              onClick={() => setStorefrontTab('PREORDER')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                storefrontTab === 'PREORDER'
                  ? 'text-teal-800 bg-teal-50'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Clock className="w-4.5 h-4.5 mb-0.5" />
              <span>Pre-Order</span>
            </button>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                cartOpen
                  ? 'text-teal-800 bg-teal-50'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <ShoppingBag className="w-4.5 h-4.5 mb-0.5" />
              <span>Keranjang</span>
              {cartCount > 0 && (
                <span className="absolute top-1 right-4 min-w-[18px] h-[18px] px-1 text-[10px] font-bold bg-teal-700 text-white rounded-full flex items-center justify-center tabular-nums">
                  {cartCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setStorefrontTab('ORDERS')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                storefrontTab === 'ORDERS'
                  ? 'text-teal-800 bg-teal-50'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <PackageCheck className="w-4.5 h-4.5 mb-0.5" />
              <span>Pesanan</span>
            </button>
          </nav>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 2: PORTAL KASIR (SIMPLE, FOKUS POS, TANPA SIDEBAR RIBET)        */}
      {/* ===================================================================== */}
      {showKasirPortal && staffSession && (
        <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
          <header className="sticky top-0 z-30 min-h-[56px] py-2 bg-white border-b border-slate-200/90 px-3 sm:px-6 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs safe-pt">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center shadow-xs">
                  <MonitorSmartphone className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-slate-900 truncate max-w-[140px] sm:max-w-none">
                  {storeSettings.storeName} · Kasir
                </span>
              </div>

              <span className="text-slate-300 hidden sm:inline">|</span>

              {staffSession.branchId && staffSession.branchId !== 'ALL' ? (
                <span className="px-2.5 py-1.5 text-xs font-semibold bg-teal-50 border border-teal-200 text-teal-900 rounded-lg truncate max-w-[160px] sm:max-w-[220px]">
                  {activePosBranch ? `${activePosBranch.code} — ${activePosBranch.city}` : 'Memuat cabang...'}
                </span>
              ) : activePosBranch ? (
                <select
                  aria-label="Pilih cabang kasir"
                  value={activePosBranch.id}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="px-2.5 py-1.5 min-h-[38px] text-xs font-semibold bg-slate-50 border border-slate-300 rounded-lg text-slate-900 max-w-[180px]"
                >
                  {posSelectableBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.city}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-slate-500">Memuat cabang...</span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void refreshBootstrap()}
                disabled={syncingData}
                title="Muat ulang data terbaru dari server"
                className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-xl whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingData ? 'animate-spin' : ''}`} />
                <span className="hidden md:inline">{syncingData ? 'Menyegarkan...' : 'Segarkan'}</span>
              </button>
              <div className="hidden sm:block">
                <PWAInstallButton />
              </div>
              <div className="hidden sm:flex flex-col text-right leading-tight">
                <span className="text-xs font-semibold text-slate-900">
                  {staffSession.fullName}
                </span>
                <span className="text-[11px] font-mono text-slate-500">
                  @{staffSession.username} · KASIR
                </span>
              </div>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </header>

          <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1440px] w-full mx-auto">
            <Suspense fallback={<ViewLoadingFallback />}>
              {activePosBranch ? (
                <PosView
                  branch={activePosBranch}
                  variants={variants}
                  stocks={stocks}
                  shifts={shifts}
                  orders={orders}
                  vouchers={vouchers}
                  customers={customers}
                  storeSettings={storeSettings}
                  cashierDefaultName={staffSession.fullName}
                  onOpenShift={handleOpenShift}
                  onCloseShift={handleCloseShift}
                  onRecordShiftCashMovement={handleRecordShiftCashMovement}
                  onSubmitPosTransaction={handleSubmitPosTransaction}
                  onSyncOfflineBatch={handleSyncOfflineBatch}
                  onUpdateVariantBarcode={handleUpdateVariantBarcode}
                />
              ) : (
                <ViewLoadingFallback />
              )}
            </Suspense>
          </main>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 2B: PORTAL RESTOCKER (PETUGAS TAMBAH & KELOLA STOK CABANG)     */}
      {/* ===================================================================== */}
      {showRestockerPortal && staffSession && (
        <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
          <header className="sticky top-0 z-30 min-h-[56px] py-2 bg-white border-b border-slate-200/90 px-3 sm:px-6 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs safe-pt">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-600 to-teal-700 text-white flex items-center justify-center shadow-xs">
                  <PackageCheck className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-slate-900 truncate max-w-[160px] sm:max-w-none">
                  {storeSettings.storeName} · Petugas Stok
                </span>
              </div>

              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setRestockerTab('inventory')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    restockerTab === 'inventory'
                      ? 'bg-white text-teal-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tambah &amp; Kelola Stok
                </button>
                <button
                  type="button"
                  onClick={() => setRestockerTab('picking')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    restockerTab === 'picking'
                      ? 'bg-white text-teal-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Picking &amp; Chat
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div className="hidden sm:flex flex-col text-right leading-tight">
                <span className="text-xs font-semibold text-slate-900">
                  {staffSession.fullName}
                </span>
                <span className="text-[11px] font-mono text-amber-800">
                  @{staffSession.username} · RESTOCKER (STOK)
                </span>
              </div>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </header>

          <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1360px] w-full mx-auto">
            <Suspense fallback={<ViewLoadingFallback />}>
            {restockerTab === 'inventory' ? (
              <InventoryView
                branches={branches}
                selectedBranchId={
                  staffSession.branchId === 'ALL' ? selectedBranchId : staffSession.branchId
                }
                storeName={storeSettings.storeName}
                storeWhatsapp={storeSettings.storeWhatsapp}
                variants={variants}
                stocks={stocks}
                movements={movements}
                canManageCatalog={false}
                canManageStock={true}
                canViewCost={false}
                canTransferStock={false}
                onAddBranch={handleAddBranch}
                onUpdateStockMeta={handleUpdateStockMeta}
                onAdjustStock={handleAdjustStock}
                onTransferStock={handleTransferStock}
              />
            ) : (
              <WhatsAppView
                staffToken={staffSession.token}
                selectedBranchId={
                  staffSession.branchId === 'ALL' ? selectedBranchId : staffSession.branchId
                }
                branches={branches}
                variants={variants}
                orders={orders}
                templates={templates}
                inquiries={inquiries}
                storeSettings={storeSettings}
                canManagePaymentsAndCancel={false}
                onAdvanceOrderStatus={handleAdvanceOrderStatus}
                onUpdateTemplate={handleUpdateTemplate}
                onCreateInquiry={handleCreateInquiry}
                onSendInquiryMessage={handleSendInquiryMessage}
                onUpdateInquiryStatus={handleUpdateInquiryStatus}
              />
            )}
            </Suspense>
          </main>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 2C: PORTAL RESELLER (PENJUAL / MITRA DROPSHIP HARGA KHUSUS)    */}
      {/* ===================================================================== */}
      {showResellerPortal && staffSession && (
        <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
          <header className="sticky top-0 z-30 min-h-[56px] py-2 bg-white border-b border-slate-200/90 px-3 sm:px-6 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-2xs safe-pt">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-teal-600 text-white flex items-center justify-center shadow-xs">
                  <ShoppingBag className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-slate-900 truncate max-w-[160px] sm:max-w-none">
                  {storeSettings.storeName} · Reseller
                </span>
              </div>

              <div className="hidden md:flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setResellerTab('catalog')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    resellerTab === 'catalog'
                      ? 'bg-white text-indigo-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Katalog &amp; Order
                </button>
                <button
                  type="button"
                  onClick={() => setResellerTab('orders')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    resellerTab === 'orders'
                      ? 'bg-white text-indigo-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Pesanan Saya ({orders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setResellerTab('chat')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                    resellerTab === 'chat'
                      ? 'bg-white text-indigo-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tanya Stok
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div className="hidden sm:flex flex-col text-right leading-tight">
                <span className="text-xs font-semibold text-slate-900">
                  {staffSession.fullName}
                </span>
                <span className="text-[11px] font-mono text-indigo-700">
                  @{staffSession.username} · RESELLER (PENJUAL)
                </span>
              </div>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </header>

          <main className="flex-1 p-3 sm:p-5 lg:p-6 max-w-[1360px] w-full mx-auto">
            <Suspense fallback={<ViewLoadingFallback />}>
              <ResellerPortalView
                session={staffSession}
                storeSettings={storeSettings}
                branches={branches}
                variants={variants}
                stocks={stocks}
                orders={orders}
                inquiries={inquiries}
                vouchers={vouchers}
                activeTab={resellerTab}
                onChangeTab={setResellerTab}
                onCreateResellerOrder={handleCreateResellerOrder}
                onCreateInquiry={handleCreateInquiry}
                onSendInquiryMessage={handleSendInquiryMessage}
                onUpdateInquiryStatus={handleUpdateInquiryStatus}
              />
            </Suspense>
          </main>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 3: PORTAL ADMIN (SIMPLE SIDEBAR + GOOGLE SHEETS/WORKSPACE ONLY) */}
      {/* ===================================================================== */}
      {showAdminPortal && staffSession && (
        <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex">
          {/* Tablet Material-Style Navigation Rail (768px - 1023px: Android Tablet & iPad) */}
          <aside className="hidden md:flex lg:hidden flex-col w-[86px] shrink-0 sticky top-0 h-dvh bg-white border-r border-slate-200/90 shadow-2xs no-print">
            <div className="h-16 flex items-center justify-center border-b border-slate-200/80 shrink-0">
              <span
                title={storeSettings.storeName}
                className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center text-sm font-extrabold shadow-xs"
              >
                {(storeSettings.storeName || 'T').slice(0, 1).toUpperCase()}
              </span>
            </div>

            <nav
              aria-label="Navigasi Tablet Admin"
              className="flex-1 py-2.5 px-1.5 space-y-1 overflow-y-auto no-scrollbar"
            >
              {ADMIN_NAV_ITEMS.filter(
                (item) => storeSettings.simpleMode === false || item.id !== 'integrations'
              ).map((item) => {
                const Icon = item.icon;
                const active = adminNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAdminNav(item.id)}
                    title={item.label}
                    className={`relative w-full flex flex-col items-center justify-center py-2 px-1 rounded-xl text-[10px] font-semibold transition-all ${
                      active
                        ? 'bg-teal-50 text-teal-900 ring-1 ring-teal-200/80'
                        : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    <Icon
                      className={`w-5 h-5 mb-1 ${active ? 'text-teal-700' : 'text-slate-400'}`}
                    />
                    <span className="leading-tight text-center truncate w-full">
                      {item.shortLabel}
                    </span>
                    {item.id === 'whatsapp' && pendingAttentionOrderCount > 0 && (
                      <span className="absolute top-1 right-2 min-w-[16px] h-4 px-1 text-[9px] font-bold bg-amber-500 text-white rounded-full flex items-center justify-center">
                        {pendingAttentionOrderCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="p-2 border-t border-slate-200/80 space-y-1 shrink-0">
              <button
                type="button"
                onClick={() => setAdminPreviewStorefront(true)}
                title="Lihat Toko User"
                className="w-full flex flex-col items-center justify-center py-2 rounded-xl text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
              >
                <Store className="w-4 h-4 mb-0.5 text-slate-500" />
                <span>Toko</span>
              </button>
              <button
                type="button"
                onClick={handleStaffLogout}
                title="Keluar Admin"
                className="w-full flex flex-col items-center justify-center py-2 rounded-xl text-[10px] font-semibold text-red-700 hover:bg-red-50"
              >
                <LogOut className="w-4 h-4 mb-0.5" />
                <span>Keluar</span>
              </button>
            </div>
          </aside>

          {/* Desktop Sidebar (256px, sticky full viewport height) */}
          <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 sticky top-0 h-dvh bg-white border-r border-slate-200/90 shadow-2xs no-print">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200/80 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center text-sm font-extrabold shadow-xs shrink-0">
                  {(storeSettings.storeName || 'T').slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-extrabold tracking-tight text-slate-900 leading-tight truncate">
                    {storeSettings.storeName}
                  </div>
                  <div className="text-[11px] font-medium text-teal-700 mt-0.5">Panel Admin</div>
                </div>
              </div>
            </div>

            <div className="p-3.5 border-b border-slate-100 shrink-0">
              <label
                htmlFor="admin-branch-select"
                className="block text-[11px] font-semibold text-slate-500 mb-1"
              >
                Filter Cabang
              </label>
              <select
                id="admin-branch-select"
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="w-full px-3 py-2 text-xs font-semibold bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600"
              >
                <option value="ALL">Semua Cabang ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.city}
                  </option>
                ))}
              </select>
            </div>

            <nav aria-label="Navigasi Admin" className="flex-1 p-3 space-y-1 overflow-y-auto">
              {ADMIN_NAV_ITEMS.filter(
                (item) => storeSettings.simpleMode === false || item.id !== 'integrations'
              ).map((item) => {
                const Icon = item.icon;
                const active = adminNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAdminNav(item.id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-xl transition-all whitespace-nowrap ${
                      active
                        ? 'bg-teal-50 text-teal-950 font-semibold border border-teal-200/80 shadow-2xs'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-teal-700' : 'text-slate-400'
                      }`}
                    />
                    <span className="truncate flex-1 text-left">{item.label}</span>
                    {item.id === 'whatsapp' && pendingAttentionOrderCount > 0 && (
                      <span className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-amber-500 text-white rounded-full">
                        {pendingAttentionOrderCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="p-3 border-t border-slate-200/80 space-y-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setAdminPreviewStorefront(true)}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-xl"
              >
                <Store className="w-3.5 h-3.5 text-slate-500" />
                Lihat Toko User
              </button>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 rounded-xl"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar Admin
              </button>
            </div>
          </aside>

          {/* Mobile Admin Drawer (Phones < md) */}
          {mobileAdminNavOpen && (
            <div
              className="fixed inset-0 z-40 md:hidden flex"
              role="dialog"
              aria-modal="true"
              aria-label="Menu Navigasi Admin"
            >
              <div
                className="fixed inset-0 bg-slate-900/50"
                onClick={() => setMobileAdminNavOpen(false)}
              />
              <div className="relative w-72 max-w-[85vw] bg-white h-dvh flex flex-col border-r border-slate-200 z-50 shadow-2xl">
                <div className="h-15 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
                  <span className="text-base font-bold text-slate-900">Menu Admin</span>
                  <button
                    type="button"
                    aria-label="Tutup menu admin"
                    onClick={() => setMobileAdminNavOpen(false)}
                    className="p-2 text-slate-500 hover:text-slate-900 rounded-xl"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-3.5 border-b border-slate-100 shrink-0">
                  <label
                    htmlFor="admin-branch-select-mobile"
                    className="block text-[11px] font-semibold text-slate-500 mb-1"
                  >
                    Filter Cabang
                  </label>
                  <select
                    id="admin-branch-select-mobile"
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="w-full px-3 py-2.5 text-xs font-semibold bg-slate-50 border border-slate-300 rounded-xl text-slate-900"
                  >
                    <option value="ALL">Semua Cabang ({branches.length})</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.city}
                      </option>
                    ))}
                  </select>
                </div>
                <nav className="p-3 space-y-1 flex-1 overflow-y-auto">
                  {ADMIN_NAV_ITEMS.filter(
                    (item) => storeSettings.simpleMode === false || item.id !== 'integrations'
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = adminNav === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setAdminNav(item.id);
                          setMobileAdminNavOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-3 py-3 text-sm font-medium rounded-xl ${
                          active ? 'bg-teal-50 text-teal-900 font-semibold' : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Icon className="w-4.5 h-4.5 shrink-0" />
                        <span className="flex-1 text-left">{item.label}</span>
                        {item.id === 'whatsapp' && pendingAttentionOrderCount > 0 && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-amber-500 text-white rounded-full">
                            {pendingAttentionOrderCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </nav>
                <div className="p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-slate-200 space-y-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileAdminNavOpen(false);
                      setAdminPreviewStorefront(true);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-xl"
                  >
                    <Store className="w-4 h-4" />
                    Lihat Toko User
                  </button>
                  <button
                    type="button"
                    onClick={handleStaffLogout}
                    className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-semibold text-red-700 hover:bg-red-50 rounded-xl"
                  >
                    <LogOut className="w-4 h-4" />
                    Keluar Admin
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Admin Main Viewport */}
          <div className="flex-1 flex flex-col min-w-0">
            <header className="sticky top-0 z-20 min-h-[56px] sm:h-16 bg-white border-b border-slate-200/90 px-3 sm:px-5 lg:px-8 flex items-center justify-between gap-2 sm:gap-4 shrink-0 shadow-2xs safe-pt">
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  type="button"
                  aria-label="Buka menu admin"
                  onClick={() => setMobileAdminNavOpen(true)}
                  className="md:hidden p-2 -ml-1 text-slate-600 hover:text-slate-900 rounded-xl"
                >
                  <Menu className="w-5 h-5" />
                </button>
                <div className="text-sm text-slate-500 truncate">
                  <span className="font-bold text-slate-900 hidden sm:inline">Admin</span>
                  <span className="mx-2 text-slate-300 hidden sm:inline">/</span>
                  <span className="font-semibold text-slate-900 sm:font-medium sm:text-slate-600">
                    {currentAdminMeta.breadcrumb}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                {/* Quick Branch Switcher visible on Tablet & Android Phone without opening drawer */}
                {branches.length > 1 && (
                  <select
                    aria-label="Pilih cabang aktif"
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="lg:hidden px-2 py-1.5 min-h-[36px] text-xs font-semibold bg-slate-50 border border-slate-300 rounded-xl text-slate-800 max-w-[120px] sm:max-w-[165px]"
                  >
                    <option value="ALL">Semua ({branches.length})</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.city}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => void refreshBootstrap()}
                  disabled={syncingData}
                  title="Muat ulang data terbaru dari server"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[36px] min-w-[36px] px-2.5 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-xl whitespace-nowrap disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingData ? 'animate-spin' : ''}`} />
                  <span className="hidden md:inline">{syncingData ? 'Menyegarkan...' : 'Segarkan'}</span>
                </button>
                <div className="hidden sm:flex flex-col text-right leading-tight">
                  <span className="text-xs font-semibold text-slate-900">
                    {staffSession.fullName}
                  </span>
                  <span className="text-[11px] font-mono text-slate-500">
                    @{staffSession.username}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleStaffLogout}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 sm:px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Keluar</span>
                </button>
              </div>
            </header>

            {(authError || syncWarning || !storageStatus.durable) && (
              <div className="mx-4 lg:mx-8 mt-4 space-y-2">
                {!storageStatus.durable && (
                  <div className="bg-red-50 border border-red-300 rounded-xl p-3.5 text-xs text-red-900 space-y-1">
                    <div className="font-bold">
                      Peringatan Penyimpanan Sementara (Database Belum Terhubung)
                    </div>
                    <p>
                      Backend Vercel Anda belum terhubung ke database permanen (<code>DATABASE_URL</code> kosong, driver: <code>{storageStatus.driver}</code>). Semua perubahan — termasuk <strong>Hapus Data Demo</strong>, produk baru, dan transaksi — akan kembali ke data contoh setiap kali halaman di-refresh atau server tidur. Hubungkan <strong>Neon Postgres / Supabase</strong> di tab <strong>Storage</strong> proyek Backend Vercel lalu <strong>Redeploy</strong>.
                    </p>
                  </div>
                )}
                {authError && (
                  <div className="bg-red-50 border border-red-200 rounded-md p-3 text-xs text-red-800">
                    {authError}
                  </div>
                )}
                {syncWarning && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                    <span>{syncWarning}</span>
                    <button
                      type="button"
                      onClick={() => void refreshBootstrap()}
                      className="px-2.5 py-1 text-xs font-semibold bg-white border border-amber-300 rounded hover:bg-amber-100 whitespace-nowrap"
                    >
                      Coba Lagi
                    </button>
                  </div>
                )}
              </div>
            )}

            <main className="flex-1 p-3.5 pb-24 md:p-5 md:pb-8 lg:p-8 max-w-[1360px] w-full mx-auto">
              <Suspense fallback={<ViewLoadingFallback />}>
              {adminNav === 'analytics' && (
                <AnalyticsView
                  staffToken={staffSession.token}
                  branches={branches}
                  selectedBranchId={selectedBranchId}
                  orders={orders}
                  journals={journals}
                  stocks={stocks}
                  variants={variants}
                  storeSettings={storeSettings}
                  onNavigateSection={(sec) => setAdminNav(sec)}
                />
              )}
              {adminNav === 'inventory' && (
                <InventoryView
                  branches={branches}
                  selectedBranchId={selectedBranchId}
                  storeName={storeSettings.storeName}
                  storeWhatsapp={storeSettings.storeWhatsapp}
                  variants={variants}
                  stocks={stocks}
                  movements={movements}
                  canManageCatalog={true}
                  onAddBranch={handleAddBranch}
                  onUpdateBranch={handleUpdateBranch}
                  onCreateProduct={handleCreateProduct}
                  onUpdateProduct={handleUpdateProduct}
                  onDeactivateProduct={handleDeactivateProduct}
                  onBulkImportProducts={handleBulkImportProducts}
                  onUpdateStockMeta={handleUpdateStockMeta}
                  onAdjustStock={handleAdjustStock}
                  onTransferStock={handleTransferStock}
                  onUpdateVariantBarcode={handleUpdateVariantBarcode}
                />
              )}
              {adminNav === 'whatsapp' && (
                <WhatsAppView
                  staffToken={staffSession.token}
                  selectedBranchId={selectedBranchId}
                  branches={branches}
                  variants={variants}
                  orders={orders}
                  templates={templates}
                  inquiries={inquiries}
                  storeSettings={storeSettings}
                  canManagePaymentsAndCancel={true}
                  onAdvanceOrderStatus={handleAdvanceOrderStatus}
                  onConfirmPayment={handleConfirmOrderPayment}
                  onUpdateOrderShipping={handleUpdateOrderShipping}
                  onCreateManualOrder={handleCreateManualOrder}
                  onCancelOrder={handleCancelOrder}
                  onUpdateTemplate={handleUpdateTemplate}
                  onCreateInquiry={handleCreateInquiry}
                  onSendInquiryMessage={handleSendInquiryMessage}
                  onUpdateInquiryStatus={handleUpdateInquiryStatus}
                />
              )}
              {adminNav === 'promo' && (
                <PromoCustomersView
                  storeSettings={storeSettings}
                  vouchers={vouchers}
                  customers={customers}
                  onCreateVoucher={handleCreateVoucher}
                  onUpdateVoucher={handleUpdateVoucher}
                  onDeleteVoucher={handleDeleteVoucher}
                  onSaveCustomer={handleSaveCustomer}
                  onUpdateCustomer={handleUpdateCustomer}
                />
              )}
              {adminNav === 'accounting' && (
                <AccountingRbacView
                  staffToken={staffSession.token}
                  branches={branches}
                  selectedBranchId={selectedBranchId}
                  storeSettings={storeSettings}
                  orders={orders}
                  journals={journals}
                  auditLogs={auditLogs}
                  onReverseJournal={handleReverseJournal}
                  onRecordExpense={handleRecordOperatingExpense}
                />
              )}
              {adminNav === 'settings' && (
                <StoreSettingsView
                  settings={storeSettings}
                  staffToken={staffSession.token}
                  durablePersistence={storageStatus.durable}
                  hasDemoProducts={variants.some(
                    (v) => v.sku === 'GRN-PRO-64M' || v.id === 'var-esp-grinder'
                  )}
                  onBackupRestored={() => refreshBootstrap()}
                  onSaveSettings={handleSaveStoreSettings}
                  onResetDemoStore={handleResetDemoStore}
                />
              )}
              {adminNav === 'integrations' && (
                <IntegrationsSchemaView
                  staffToken={staffSession.token}
                  storeName={storeSettings.storeName}
                  accessToken={accessToken}
                  userEmail={user?.email ?? null}
                  onGoogleSignIn={handleAdminWorkspaceSignIn}
                  branches={branches}
                  variants={variants}
                  stocks={stocks}
                  orders={orders}
                  onAdjustStock={handleAdjustStock}
                />
              )}
              {adminNav === 'pos' &&
                (activePosBranch ? (
                  <PosView
                    branch={activePosBranch}
                    variants={variants}
                    stocks={stocks}
                    shifts={shifts}
                    orders={orders}
                    vouchers={vouchers}
                    customers={customers}
                    storeSettings={storeSettings}
                    cashierDefaultName={staffSession.fullName}
                    hasBottomNav={true}
                    onOpenShift={handleOpenShift}
                    onCloseShift={handleCloseShift}
                    onRecordShiftCashMovement={handleRecordShiftCashMovement}
                    onSubmitPosTransaction={handleSubmitPosTransaction}
                    onSyncOfflineBatch={handleSyncOfflineBatch}
                    onUpdateVariantBarcode={handleUpdateVariantBarcode}
                  />
                ) : (
                  <ViewLoadingFallback />
                ))}
              </Suspense>
            </main>

            {/* Mobile Native-Style Bottom Navigation Bar for UMKM Admin on Android Phone (< md) */}
            <nav
              aria-label="Navigasi cepat mobile admin"
              className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200/90 px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] grid grid-cols-5 gap-1 shadow-[0_-4px_20px_rgba(15,23,42,0.06)] no-print"
            >
              {(
                [
                  { id: 'analytics', label: 'Beranda', icon: BarChart3 },
                  { id: 'pos', label: 'Kasir', icon: MonitorSmartphone },
                  { id: 'whatsapp', label: 'Pesanan', icon: MessageSquare },
                  { id: 'inventory', label: 'Produk', icon: Boxes },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = adminNav === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAdminNav(tab.id)}
                    className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                      active ? 'text-teal-800 bg-teal-50' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-4.5 h-4.5 mb-0.5" />
                    <span>{tab.label}</span>
                    {tab.id === 'whatsapp' && pendingAttentionOrderCount > 0 && (
                      <span className="absolute top-0.5 right-2 min-w-[16px] h-4 px-1 text-[9px] font-bold bg-amber-500 text-white rounded-full flex items-center justify-center">
                        {pendingAttentionOrderCount}
                      </span>
                    )}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setMobileAdminNavOpen(true)}
                className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-semibold transition-colors ${
                  adminNav === 'accounting' ||
                  adminNav === 'settings' ||
                  adminNav === 'integrations' ||
                  adminNav === 'promo'
                    ? 'text-teal-800 bg-teal-50'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Menu className="w-4.5 h-4.5 mb-0.5" />
                <span>Lainnya</span>
              </button>
            </nav>
          </div>
        </div>
      )}

      {/* Dedicated Staff Login Route (/staff or /admin) — Never shown on Customer Storefront */}
      {showStaffLoginPage && (
        <StaffLoginModal
          open
          fullPage
          storeName={storeSettings.storeName}
          onClose={() => navigatePath('/')}
          onBackToStore={() => navigatePath('/')}
          onAuthenticated={handleStaffAuthenticated}
        />
      )}

      {/* Customer Login Modal (Nama + Email/WhatsApp + Optional Google Sign-In) */}
      <CustomerLoginModal
        open={customerLoginOpen}
        onClose={() => setCustomerLoginOpen(false)}
        onSaveProfile={(profile) => {
          setLocalCustomer(profile);
          setAuthError(null);
        }}
        googleEnabled={isCustomFirebaseGoogleEnabled()}
        googleBusy={authBusy}
        googleError={authError}
        onGoogleSignIn={handleCustomerGoogleOAuth}
        storeName={storeSettings.storeName}
      />

      {/* Global PWA Offline Indicator */}
      <OfflineIndicator />
    </ErrorBoundary>
  );
}
