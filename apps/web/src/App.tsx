import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Boxes,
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
  User as UserIcon,
  X,
} from 'lucide-react';
import {
  JournalStatus,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PriceTierType,
  UserRole,
} from '@tokoku/shared/enums';
import { decAdd, decSub, decSum } from '@tokoku/shared/decimal';
import { SEED_TEMPLATES } from '@tokoku/shared/seed';
import {
  calculateFifoCogs,
  calculateWeightedAverageCost,
  createReversalJournal,
  DEFAULT_STORE_SETTINGS,
  generateDoubleEntryJournalForOrder,
} from '@tokoku/shared/engine';
import {
  googleSignInCustomer,
  googleSignInWithWorkspace,
  initAuthListener,
  isCustomFirebaseGoogleEnabled,
  persistAuditLogToFirestore,
  persistBranchToFirestore,
  persistJournalToFirestore,
  persistOrderToFirestore,
  persistStockMovementToFirestore,
  persistTemplateToFirestore,
  signOutUser,
} from './lib/firebase';
import type { OfflinePosQueueRecord } from './lib/posDb';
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
} from '@tokoku/shared/types';

type AdminNavSection =
  | 'analytics'
  | 'inventory'
  | 'whatsapp'
  | 'accounting'
  | 'settings'
  | 'integrations'
  | 'pos';

const ADMIN_NAV_ITEMS: Array<{
  id: AdminNavSection;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'analytics', label: 'Ringkasan', breadcrumb: 'Ringkasan Bisnis', icon: BarChart3 },
  { id: 'pos', label: 'Kasir (POS)', breadcrumb: 'Kasir Fisik', icon: MonitorSmartphone },
  { id: 'whatsapp', label: 'Pesanan & WA', breadcrumb: 'Pesanan, Pelunasan & WA', icon: MessageSquare },
  { id: 'inventory', label: 'Produk & Stok', breadcrumb: 'Produk, Stok & Cabang', icon: Boxes },
  { id: 'accounting', label: 'Keuangan & Staf', breadcrumb: 'Laporan Keuangan & Akun Staf', icon: BookOpen },
  { id: 'settings', label: 'Pengaturan Toko', breadcrumb: 'Pengaturan Toko & UMKM', icon: Settings },
  {
    id: 'integrations',
    label: 'Google Sheets',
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
  const [restockerTab, setRestockerTab] = useState<'picking' | 'inventory'>('picking');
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
            (restored.role === 'KASIR' || restored.role === 'RESTOCKER') &&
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
        const url = apiUrl(params.toString() ? `/api/bootstrap?${params.toString()}` : '/api/bootstrap');
        const headers: Record<string, string> = {};
        if (token) headers.Authorization = `Bearer ${token}`;

        const res = await fetch(url, { headers, cache: 'no-store' });
        if (!res.ok) {
          setSyncWarning('Server sedang sibuk atau belum merespons. Data terakhir yang tersimpan ditampilkan.');
          return;
        }
        const data = await res.json();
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
            window.localStorage.setItem(
              BOOTSTRAP_CACHE_KEY,
              JSON.stringify({
                storeSettings: data.storeSettings,
                branches: Array.isArray(data.branches) ? data.branches : [],
                variants: sanitizedVariants,
                stocks: sanitizedStocks,
              })
            );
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

  // Smart background refresh every 45s in Staff portals when browser tab is visible
  useEffect(() => {
    if (!staffSession?.token || typeof window === 'undefined') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void refreshBootstrap();
      }
    }, 45_000);
    return () => window.clearInterval(timer);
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

  const appendAudit = (
    branchId: string,
    action: string,
    entityType: string,
    entityId: string,
    summary: string
  ) => {
    const actorName = staffSession?.fullName || user?.displayName || 'Sistem NiagaOmni';
    const actorRole =
      staffSession?.role === 'KASIR'
        ? UserRole.KASIR
        : staffSession?.role === 'ADMIN'
          ? UserRole.ADMIN
          : staffSession?.role === 'RESTOCKER'
            ? UserRole.RESTOCKER
            : UserRole.PEMBELI;
    const entry: AuditLogItem = {
      id: `aud-${Date.now()}-${Math.floor(Math.random() * 999)}`,
      branchId,
      actorName,
      actorRole,
      action,
      entityType,
      entityId,
      summary,
      createdAt: new Date().toISOString(),
    };
    setAuditLogs((prev) => [entry, ...prev]);
    void persistAuditLogToFirestore(entry).catch(() => {});
  };

  const staffHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (staffSession?.token) {
      h.Authorization = `Bearer ${staffSession.token}`;
    }
    return h;
  }, [staffSession?.token]);

  const handleStorefrontCheckout = async (
    payload: StorefrontCheckoutPayload
  ): Promise<OrderItemRecord> => {
    const res = await fetch(apiUrl('/api/orders/checkout'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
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
    items: Array<{ variantId: string; qty: number; tierType?: PriceTierType }>;
    payments: Array<{ method: PaymentMethod; amount: string; idempotencyKey?: string }>;
    createdAt?: string;
  }): Promise<OrderItemRecord> => {
    const res = await fetch(apiUrl('/api/pos/transactions'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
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
        transactions: records.map((rec) => ({
          branchId: rec.branchId,
          posShiftId: shiftId,
          offlineClientTxId: rec.offlineClientTxId,
          customerName: rec.payload.customerName,
          customerWhatsapp: rec.payload.customerWhatsapp,
          buyerNote: rec.payload.buyerNote,
          deliveryMethod: rec.payload.deliveryMethod,
          manualShippingCost:
            rec.payload.deliveryMethod === 'STORE_COURIER'
              ? rec.payload.shippingCost
              : undefined,
          shippingNote: rec.payload.shippingNote,
          discountTotal: rec.payload.discountTotal,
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
        })),
      }),
    });
    const data = await res.json();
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

  const handleCompleteOrder = (order: OrderItemRecord, posShiftId?: string) => {
    setOrders((prev) => [order, ...prev]);
    void persistOrderToFirestore(order).catch(() => {});

    const readyItems = order.items.filter((i) => !i.isPreorder);
    const preorderItems = order.items.filter((i) => Boolean(i.isPreorder));

    if (order.orderType === OrderType.READY_STOCK && readyItems.length > 0) {
      setStocks((prev) =>
        prev.map((s) => {
          if (s.branchId !== order.branchId) return s;
          const line = readyItems.find((i) => i.variantId === s.variantId);
          if (!line) return s;
          const fifo = calculateFifoCogs(s.fifoBatches, line.qty, s.weightedAvgCost);
          return {
            ...s,
            physicalQty: Math.max(0, s.physicalQty - line.qty),
            soldQtyCumulative: s.soldQtyCumulative + line.qty,
            fifoBatches: fifo.updatedBatches,
            version: s.version + 1,
            lastSyncedAt: new Date().toISOString(),
          };
        })
      );
      for (const item of readyItems) {
        const mv: StockMovementItem = {
          id: `sm-${Date.now()}-${item.sku}`,
          branchId: order.branchId,
          sku: item.sku,
          productName: item.productName,
          movementType: order.channel === 'POS' ? 'SALE_OUT_POS' : 'SALE_OUT_ONLINE',
          qtyDelta: -item.qty,
          qtyAfter: Math.max(
            0,
            (stocks.find((s) => s.branchId === order.branchId && s.variantId === item.variantId)
              ?.physicalQty ?? item.qty) - item.qty
          ),
          unitCost: item.unitCogs,
          notes: `Transaksi ${order.orderCode}`,
          createdAt: new Date().toISOString(),
        };
        setMovements((prev) => [mv, ...prev]);
        void persistStockMovementToFirestore(mv).catch(() => {});
      }
    }

    if (preorderItems.length > 0 || order.orderType === OrderType.PRE_ORDER) {
      const poLines = preorderItems.length > 0 ? preorderItems : order.items;
      setVariants((prev) =>
        prev.map((v) => {
          const line = poLines.find((i) => i.variantId === v.id);
          if (!line) return v;
          return {
            ...v,
            preorderReservedQty: (v.preorderReservedQty ?? 0) + line.qty,
          };
        })
      );
    }

    const journal = generateDoubleEntryJournalForOrder(
      order,
      journals.length + 1,
      storeSettings.taxName,
      storeSettings.taxRatePercent
    );
    setJournals((prev) => [journal, ...prev]);
    void persistJournalToFirestore(journal).catch(() => {});

    if (posShiftId) {
      const cashPaid = decSum(
        order.payments.filter((p) => p.method === PaymentMethod.CASH).map((p) => p.amount)
      );
      const nonCashPaid = decSum(
        order.payments.filter((p) => p.method !== PaymentMethod.CASH).map((p) => p.amount)
      );
      setShifts((prev) =>
        prev.map((sh) => {
          if (sh.id !== posShiftId) return sh;
          const nextCashSales = decAdd(sh.totalCashSales, cashPaid);
          const nextNonCashSales = decAdd(sh.totalNonCashSales, nonCashPaid);
          return {
            ...sh,
            totalCashSales: nextCashSales,
            totalNonCashSales: nextNonCashSales,
            expectedCash: decAdd(sh.openingCash, nextCashSales),
            transactionCount: sh.transactionCount + 1,
          };
        })
      );
    }
  };

  const handleOpenShift = async (
    branchId: string,
    cashierName: string,
    openingCash: string
  ): Promise<void> => {
    if (staffSession?.token) {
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
      return;
    }
    const branch = branches.find((b) => b.id === branchId);
    const shift: PosShiftItem = {
      id: `shf-${Date.now()}`,
      shiftCode: `SHF-${(branch?.code ?? 'BR').slice(0, 3)}-${String(Math.floor(100 + Math.random() * 899))}`,
      branchId,
      cashierName,
      status: 'OPEN',
      openingCash,
      totalCashSales: '0.00',
      totalNonCashSales: '0.00',
      expectedCash: openingCash,
      transactionCount: 0,
      openedAt: new Date().toISOString(),
    };
    setShifts((prev) => [shift, ...prev]);
    appendAudit(
      branchId,
      'POS_SHIFT_OPEN',
      'PosShift',
      shift.shiftCode,
      `Kasir ${cashierName} membuka shift dengan modal awal Rp ${openingCash}.`
    );
  };

  const handleCloseShift = async (
    shiftId: string,
    actualClosingCash: string
  ): Promise<void> => {
    if (staffSession?.token) {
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
      return;
    }
    const target = shifts.find((s) => s.id === shiftId);
    if (!target) return;
    const variance = decSub(actualClosingCash, target.expectedCash);
    setShifts((prev) =>
      prev.map((s) =>
        s.id === shiftId
          ? {
              ...s,
              status: 'CLOSED',
              actualClosingCash,
              cashVariance: variance,
              closedAt: new Date().toISOString(),
            }
          : s
      )
    );
    appendAudit(
      target.branchId,
      'POS_SHIFT_CLOSE',
      'PosShift',
      target.shiftCode,
      `Shift ditutup. Kas sistem ${target.expectedCash}, kas fisik ${actualClosingCash}, selisih ${variance}.`
    );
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
    const data = await res.json();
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

  const handleResetDemoStore = async (payload: ResetDemoStorePayload): Promise<void> => {
    const res = await fetch(apiUrl('/api/store/reset-demo'), {
      method: 'POST',
      headers: staffHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Gagal mereset data demo.');
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
      } catch {
        // ignore storage errors
      }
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
    setSelectedBranchId('ALL');
    await refreshBootstrap();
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Gagal memperbarui aturan stok cabang.');
    }
    await refreshBootstrap();
  };

  const handleAddBranch = async (
    newBranchInput: Omit<BranchItem, 'id' | 'isActive'>
  ): Promise<void> => {
    if (staffSession?.token) {
      const res = await fetch(apiUrl('/api/branches'), {
        method: 'POST',
        headers: staffHeaders(),
        body: JSON.stringify(newBranchInput),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menambah cabang baru.');
      }
      if (data.branch) void persistBranchToFirestore(data.branch).catch(() => {});
      await refreshBootstrap();
      return;
    }

    const newId = `br-${newBranchInput.code.toLowerCase().replace(/[^a-z0-9]/g, '')}-${Date.now().toString().slice(-3)}`;
    const branch: BranchItem = {
      ...newBranchInput,
      id: newId,
      isActive: true,
    };
    setBranches((prev) => [...prev, branch]);
    void persistBranchToFirestore(branch).catch(() => {});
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
    const data = await res.json();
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
    if (staffSession?.token) {
      const res = await fetch(apiUrl('/api/inventory/adjust'), {
        method: 'POST',
        headers: staffHeaders(),
        body: JSON.stringify({ branchId, variantId, qtyDelta, unitCost, notes }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menyimpan penyesuaian stok.');
      }
      if (data.movement) void persistStockMovementToFirestore(data.movement).catch(() => {});
      if (data.journal) void persistJournalToFirestore(data.journal).catch(() => {});
      await refreshBootstrap();
      return;
    }

    const variant = variants.find((v) => v.id === variantId);
    const currentStock = stocks.find((s) => s.branchId === branchId && s.variantId === variantId);
    const nextQtyAfter = Math.max(0, (currentStock?.physicalQty ?? 0) + qtyDelta);
    const nowIso = new Date().toISOString();
    setStocks((prev) =>
      prev.map((s) => {
        if (s.branchId !== branchId || s.variantId !== variantId) return s;
        const nextAvg =
          qtyDelta > 0
            ? calculateWeightedAverageCost(s.physicalQty, s.weightedAvgCost, qtyDelta, unitCost)
            : s.weightedAvgCost;
        const nextFifoBatches =
          qtyDelta > 0
            ? [
                ...s.fifoBatches,
                {
                  id: `fb-${Date.now()}-${Math.floor(Math.random() * 999)}`,
                  batchRef: `ADJ-${Date.now().toString().slice(-6)}`,
                  remainingQty: qtyDelta,
                  unitCost,
                  receivedAt: nowIso.slice(0, 10),
                },
              ]
            : qtyDelta < 0
              ? calculateFifoCogs(s.fifoBatches, Math.abs(qtyDelta), s.weightedAvgCost)
                  .updatedBatches
              : s.fifoBatches;
        return {
          ...s,
          physicalQty: nextQtyAfter,
          weightedAvgCost: nextAvg,
          fifoBatches: nextFifoBatches,
          version: s.version + 1,
          lastSyncedAt: nowIso,
        };
      })
    );

    const mv: StockMovementItem = {
      id: `sm-${Date.now()}`,
      branchId,
      sku: variant?.sku ?? variantId,
      productName: variant?.productName ?? 'Produk',
      movementType: qtyDelta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
      qtyDelta,
      qtyAfter: nextQtyAfter,
      unitCost,
      notes,
      createdAt: new Date().toISOString(),
    };
    setMovements((prev) => [mv, ...prev]);
    void persistStockMovementToFirestore(mv).catch(() => {});
  };

  const handleTransferStock = async (
    fromBranchId: string,
    toBranchId: string,
    variantId: string,
    qty: number
  ): Promise<void> => {
    if (staffSession?.token) {
      const res = await fetch(apiUrl('/api/inventory/transfer'), {
        method: 'POST',
        headers: staffHeaders(),
        body: JSON.stringify({ fromBranchId, toBranchId, variantId, qty }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memindahkan stok antar cabang.');
      }
      if (data.movementOut) void persistStockMovementToFirestore(data.movementOut).catch(() => {});
      await refreshBootstrap();
      return;
    }

    const variant = variants.find((v) => v.id === variantId);
    const sourceStock = stocks.find(
      (s) => s.branchId === fromBranchId && s.variantId === variantId
    );
    const unitCost = sourceStock?.weightedAvgCost ?? variant?.defaultCostPrice ?? '100000.00';

    setStocks((prev) =>
      prev.map((s) => {
        if (s.variantId !== variantId) return s;
        if (s.branchId === fromBranchId) {
          return {
            ...s,
            physicalQty: Math.max(0, s.physicalQty - qty),
            version: s.version + 1,
          };
        }
        if (s.branchId === toBranchId) {
          return {
            ...s,
            physicalQty: s.physicalQty + qty,
            weightedAvgCost: calculateWeightedAverageCost(
              s.physicalQty,
              s.weightedAvgCost,
              qty,
              unitCost
            ),
            version: s.version + 1,
          };
        }
        return s;
      })
    );
  };

  const handleAdvanceOrderStatus = async (
    orderId: string,
    nextStatus: OrderStatus,
    options?: { courierName?: string; awbNumber?: string }
  ): Promise<void> => {
    if (staffSession?.token) {
      const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(orderId)}/status`), {
        method: 'PATCH',
        headers: staffHeaders(),
        body: JSON.stringify({
          status: nextStatus,
          courierName: options?.courierName,
          awbNumber: options?.awbNumber,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memperbarui status pesanan.');
      }
      await refreshBootstrap();
      return;
    }
    setOrders((prev) =>
      prev.map((o) =>
        o.id === orderId
          ? {
              ...o,
              status: nextStatus,
              courierName: options?.courierName || o.courierName,
              awbNumber: options?.awbNumber || o.awbNumber,
            }
          : o
      )
    );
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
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
    const data = await res.json();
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
    setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    if (staffSession?.token) {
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
    }
    void persistTemplateToFirestore(updated).catch(() => {});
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
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Gagal membuat tiket koordinasi gudang.');
    }
    await refreshBootstrap();
    return data.inquiry as StockInquiryItem | undefined;
  };

  const handleSendInquiryMessage = async (
    inquiryId: string,
    senderType: 'ADMIN_KASIR' | 'RESTOCKER',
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
    if (staffSession?.token) {
      const res = await fetch(apiUrl(`/api/accounting/journals/${encodeURIComponent(journalId)}/reverse`), {
        method: 'POST',
        headers: staffHeaders(),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal membuat jurnal balik.');
      }
      if (data.reversal) void persistJournalToFirestore(data.reversal).catch(() => {});
      await refreshBootstrap();
      return;
    }
    const target = journals.find((j) => j.id === journalId);
    if (!target || target.status === JournalStatus.REVERSED) return;
    const rev = createReversalJournal(target, journals.length + 1);
    setJournals((prev) => [
      rev,
      ...prev.map((j) => (j.id === journalId ? { ...j, status: JournalStatus.REVERSED } : j)),
    ]);
    void persistJournalToFirestore(rev).catch(() => {});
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
    if (staffSession?.token) {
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
      return;
    }
    setVariants((prev) =>
      prev.map((v) => {
        if (v.id !== variantId) return v;
        return {
          ...v,
          factoryBarcode: payload.factoryBarcode,
          barcode: payload.barcode ?? v.barcode,
          barcodeSource: payload.barcodeSource,
        };
      })
    );
  };

  const handleStaffAuthenticated = (session: ActiveStaffSession) => {
    writeStoredStaffToken(session.token);
    setStaffSession(session);
    setAdminPreviewStorefront(false);
    if ((session.role === 'KASIR' || session.role === 'RESTOCKER') && session.branchId !== 'ALL') {
      setSelectedBranchId(session.branchId);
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
  const showAdminPortal = staffSession?.role === 'ADMIN' && !adminPreviewStorefront;

  const currentAdminMeta =
    ADMIN_NAV_ITEMS.find((n) => n.id === adminNav) ?? ADMIN_NAV_ITEMS[0];

  return (
    <ErrorBoundary>
      {/* ===================================================================== */}
      {/* PORTAL 1 (DEFAULT): TAMPILAN UTAMA USER / PELANGGAN ONLY              */}
      {/* ===================================================================== */}
      {showCustomerStorefront && (
        <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
          {/* Clean Modern E-Commerce Header */}
          <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-slate-200/80 shadow-2xs">
            <div className="max-w-7xl mx-auto h-16 px-3 sm:px-6 lg:px-8 flex items-center justify-between gap-2 sm:gap-4">
              {/* Left: Brand */}
              <button
                type="button"
                onClick={() => setStorefrontTab('CATALOG')}
                className="flex items-center gap-2.5 text-left min-w-0 group"
              >
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm shadow-teal-700/20 group-hover:scale-105 transition-transform">
                  <Store className="w-4.5 h-4.5" />
                </span>
                <span className="text-base sm:text-lg font-extrabold tracking-tight text-slate-900 truncate">
                  {storeSettings.storeName}
                </span>
              </button>

              {/* Center: Segmented Pill Storefront Navigation */}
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

              {/* Right: PWA Install + Cart + Gmail Customer Login */}
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <PWAInstallButton />
                <button
                  type="button"
                  onClick={() => setCartOpen(true)}
                  aria-label="Buka keranjang belanja"
                  className="relative inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold text-teal-950 bg-teal-50/80 border border-teal-200 hover:bg-teal-100 rounded-full whitespace-nowrap transition-colors"
                >
                  <ShoppingBag className="w-4 h-4 text-teal-700" />
                  <span className="hidden sm:inline">Keranjang</span>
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
                      className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Keluar</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleOpenCustomerLogin}
                    disabled={authBusy}
                    className="inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap disabled:opacity-60"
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
                    className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Kembali ke Admin</span>
                    <span className="sm:hidden">Admin</span>
                  </button>
                )}
              </div>
            </div>

            {/* Compact Mobile Storefront Tabs */}
            <div className="md:hidden border-t border-slate-100 bg-white px-4 py-1.5 flex items-center gap-1">
              {(
                [
                  { id: 'CATALOG', label: 'Katalog' },
                  { id: 'PREORDER', label: 'Pre-Order' },
                  { id: 'ORDERS', label: 'Pesanan Saya' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStorefrontTab(item.id)}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md ${
                    storefrontTab === item.id
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600'
                  }`}
                >
                  {item.label}
                </button>
              ))}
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

          <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            <StorefrontView
              branches={branches}
              variants={variants}
              stocks={stocks}
              orders={orders}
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
              onCompleteOrder={(o) => handleCompleteOrder(o)}
              onSubmitCheckout={handleStorefrontCheckout}
            />
          </main>

          <footer className="border-t border-slate-200 bg-white mt-12">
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Chat WhatsApp Toko
                </a>
              )}
            </div>
          </footer>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 2: PORTAL KASIR (SIMPLE, FOKUS POS, TANPA SIDEBAR RIBET)        */}
      {/* ===================================================================== */}
      {showKasirPortal && staffSession && (
        <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
          <header className="min-h-[56px] py-2 bg-white border-b border-slate-200 px-4 sm:px-6 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-7 h-7 rounded-md bg-teal-700 text-white flex items-center justify-center">
                  <MonitorSmartphone className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-slate-900 whitespace-nowrap">
                  {storeSettings.storeName} · Kasir
                </span>
              </div>

              <span className="text-slate-300 hidden sm:inline">|</span>

              {staffSession.branchId && staffSession.branchId !== 'ALL' ? (
                <span className="px-2.5 py-1 text-xs font-semibold bg-teal-50 border border-teal-200 text-teal-900 rounded-md truncate max-w-[200px]">
                  {activePosBranch.code} — {activePosBranch.city}
                </span>
              ) : (
                <select
                  aria-label="Pilih cabang kasir"
                  value={activePosBranch.id}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md text-slate-900 max-w-[180px]"
                >
                  {branches
                    .filter((b) => b.isActive)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.city}
                      </option>
                    ))}
                </select>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <PWAInstallButton />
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
            <Suspense fallback={<ViewLoadingFallback />}>
              <PosView
              branch={activePosBranch}
              variants={variants}
              stocks={stocks}
              shifts={shifts}
              orders={orders}
              storeSettings={storeSettings}
              cashierDefaultName={staffSession.fullName}
              onOpenShift={handleOpenShift}
              onCloseShift={handleCloseShift}
              onCompletePosOrder={(o, shfId) => handleCompleteOrder(o, shfId)}
              onSubmitPosTransaction={handleSubmitPosTransaction}
              onSyncOfflineBatch={handleSyncOfflineBatch}
              onUpdateVariantBarcode={handleUpdateVariantBarcode}
            />
            </Suspense>
          </main>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 2B: PORTAL RESTOCKER (FOKUS PICKING LIST, STOK & CHAT CABANG)  */}
      {/* ===================================================================== */}
      {showRestockerPortal && staffSession && (
        <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
          <header className="min-h-[56px] py-2 bg-white border-b border-slate-200 px-4 sm:px-6 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-center gap-2 shrink-0">
                <span className="w-7 h-7 rounded-md bg-emerald-700 text-white flex items-center justify-center">
                  <PackageCheck className="w-4 h-4" />
                </span>
                <span className="text-sm font-bold text-slate-900 whitespace-nowrap">
                  {storeSettings.storeName} · Restocker
                </span>
              </div>

              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md">
                <button
                  type="button"
                  onClick={() => setRestockerTab('picking')}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    restockerTab === 'picking'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Picking &amp; WA
                </button>
                <button
                  type="button"
                  onClick={() => setRestockerTab('inventory')}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    restockerTab === 'inventory'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Stok Cabang
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:flex flex-col text-right leading-tight">
                <span className="text-xs font-semibold text-slate-900">
                  {staffSession.fullName}
                </span>
                <span className="text-[11px] font-mono text-slate-500">
                  @{staffSession.username} · RESTOCKER
                </span>
              </div>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto">
            <Suspense fallback={<ViewLoadingFallback />}>
            {restockerTab === 'picking' ? (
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
            ) : (
              <InventoryView
                branches={branches}
                selectedBranchId={
                  staffSession.branchId === 'ALL' ? selectedBranchId : staffSession.branchId
                }
                variants={variants}
                stocks={stocks}
                movements={movements}
                canManageCatalog={false}
                canManageStock={false}
                onAddBranch={handleAddBranch}
                onAdjustStock={handleAdjustStock}
                onTransferStock={handleTransferStock}
              />
            )}
            </Suspense>
          </main>
        </div>
      )}

      {/* ===================================================================== */}
      {/* PORTAL 3: PORTAL ADMIN (SIMPLE SIDEBAR + GOOGLE SHEETS/WORKSPACE ONLY) */}
      {/* ===================================================================== */}
      {showAdminPortal && staffSession && (
        <div className="min-h-screen bg-slate-50 text-slate-900 flex">
          {/* Simple Desktop Sidebar (240px) */}
          <aside className="hidden lg:flex lg:flex-col w-60 shrink-0 bg-white border-r border-slate-200">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-md bg-slate-900 text-white flex items-center justify-center text-xs font-bold">
                  {(storeSettings.storeName || 'T').slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-bold tracking-tight text-slate-900 leading-none truncate max-w-[140px]">
                    {storeSettings.storeName}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Panel Admin</div>
                </div>
              </div>
            </div>

            <div className="p-3.5 border-b border-slate-100">
              <label
                htmlFor="admin-branch-select"
                className="block text-[11px] font-medium text-slate-500 mb-1"
              >
                Filter Cabang
              </label>
              <select
                id="admin-branch-select"
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md text-slate-900"
              >
                <option value="ALL">Semua Cabang ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.city}
                  </option>
                ))}
              </select>
            </div>

            <nav aria-label="Navigasi Admin" className="flex-1 p-3 space-y-1">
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
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-teal-50 text-teal-900 font-semibold border border-teal-200/70'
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

            <div className="p-3 border-t border-slate-200 space-y-1.5">
              <button
                type="button"
                onClick={() => setAdminPreviewStorefront(true)}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
              >
                <Store className="w-3.5 h-3.5 text-slate-500" />
                Lihat Toko User
              </button>
              <button
                type="button"
                onClick={handleStaffLogout}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar Admin
              </button>
            </div>
          </aside>

          {/* Mobile Admin Drawer */}
          {mobileAdminNavOpen && (
            <div className="fixed inset-0 z-40 lg:hidden flex">
              <div
                className="fixed inset-0 bg-slate-900/40"
                onClick={() => setMobileAdminNavOpen(false)}
              />
              <div className="relative w-64 max-w-full bg-white h-full flex flex-col border-r border-slate-200 z-50">
                <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
                  <span className="text-base font-bold text-slate-900">Panel Admin</span>
                  <button
                    type="button"
                    aria-label="Tutup menu admin"
                    onClick={() => setMobileAdminNavOpen(false)}
                    className="p-1.5 text-slate-500 hover:text-slate-900"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-3.5 border-b border-slate-100 shrink-0">
                  <label
                    htmlFor="admin-branch-select-mobile"
                    className="block text-[11px] font-medium text-slate-500 mb-1"
                  >
                    Filter Cabang
                  </label>
                  <select
                    id="admin-branch-select-mobile"
                    value={selectedBranchId}
                    onChange={(e) => setSelectedBranchId(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-medium bg-slate-50 border border-slate-300 rounded-md text-slate-900"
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
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md ${
                          active ? 'bg-teal-50 text-teal-900' : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </nav>
                <div className="p-3 border-t border-slate-200 space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileAdminNavOpen(false);
                      setAdminPreviewStorefront(true);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md"
                  >
                    <Store className="w-3.5 h-3.5" />
                    Lihat Toko User
                  </button>
                  <button
                    type="button"
                    onClick={handleStaffLogout}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-md"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Keluar Admin
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Admin Main Viewport */}
          <div className="flex-1 flex flex-col min-w-0">
            <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  aria-label="Buka menu admin"
                  onClick={() => setMobileAdminNavOpen(true)}
                  className="lg:hidden p-2 -ml-1 text-slate-600 hover:text-slate-900 rounded-md"
                >
                  <Menu className="w-5 h-5" />
                </button>
                <div className="text-sm text-slate-500 truncate">
                  <span className="font-semibold text-slate-900">Admin</span>
                  <span className="mx-2 text-slate-300">/</span>
                  <span>{currentAdminMeta.breadcrumb}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => void refreshBootstrap()}
                  disabled={syncingData}
                  title="Muat ulang data terbaru dari server"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-md whitespace-nowrap disabled:opacity-60"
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Keluar
                </button>
              </div>
            </header>

            {(authError || syncWarning) && (
              <div className="mx-4 lg:mx-8 mt-4 space-y-2">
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

            <main className="flex-1 p-4 pb-24 lg:p-8 max-w-[1360px] w-full mx-auto">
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
              {adminNav === 'pos' && (
                <PosView
                  branch={activePosBranch}
                  variants={variants}
                  stocks={stocks}
                  shifts={shifts}
                  orders={orders}
                  storeSettings={storeSettings}
                  cashierDefaultName={staffSession.fullName}
                  hasBottomNav={true}
                  onOpenShift={handleOpenShift}
                  onCloseShift={handleCloseShift}
                  onCompletePosOrder={(o, shfId) => handleCompleteOrder(o, shfId)}
                  onSubmitPosTransaction={handleSubmitPosTransaction}
                  onSyncOfflineBatch={handleSyncOfflineBatch}
                  onUpdateVariantBarcode={handleUpdateVariantBarcode}
                />
              )}
              </Suspense>
            </main>

            {/* Mobile Native-Style Bottom Navigation Bar for UMKM Admin on Phone */}
            <nav
              aria-label="Navigasi cepat mobile admin"
              className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 px-2 py-1.5 grid grid-cols-5 gap-1 shadow-lg no-print"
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
                    className={`relative flex flex-col items-center justify-center py-1 rounded-xl text-[11px] font-semibold transition-colors ${
                      active ? 'text-teal-700 bg-teal-50' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4 mb-0.5" />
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
                className={`flex flex-col items-center justify-center py-1 rounded-xl text-[11px] font-semibold transition-colors ${
                  adminNav === 'accounting' || adminNav === 'settings' || adminNav === 'integrations'
                    ? 'text-teal-700 bg-teal-50'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Menu className="w-4 h-4 mb-0.5" />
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
