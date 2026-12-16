import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Coffee,
  Copy,
  Gauge,
  Loader2,
  LocateFixed,
  MapPin,
  MessageSquare,
  Package,
  PackageCheck,
  Plus,
  Printer,
  Scale,
  Search,
  ShoppingBag,
  Sparkles,
  Tag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  SalesChannel,
} from '@tokoku/shared/enums';
import {
  decAdd,
  decCompare,
  decMulInt,
  decPercent,
  decSub,
  decSum,
  formatIDR,
} from '@tokoku/shared/decimal';
import {
  calculateGatewayFee,
  calculateOptionalTax,
  calculateUmkmShippingFee,
  calculateVoucherDiscount,
  DEFAULT_STORE_SETTINGS,
  filterOrdersForCustomer,
  isPaymentMethodEnabled,
  resolveEffectivePoPolicy,
  resolveUnitPrice,
  selectNearestFulfillmentBranch,
} from '@tokoku/shared/engine';
import type {
  BranchItem,
  BranchStockItem,
  CartItem,
  DeliveryMethod,
  OrderItemRecord,
  PoPaymentPolicy,
  ProductVariantItem,
  StoreSettings,
  VoucherItem,
} from '@tokoku/shared/types';
import { OrderReceiptModal } from './OrderReceiptModal';
import { apiUrl } from '../lib/apiClient';
import { normalizeWaPhone } from '../lib/imageUpload';
import { useModalEscape } from '../lib/formatInput';

export type StorefrontTab = 'CATALOG' | 'PREORDER' | 'ORDERS';

export interface StorefrontCheckoutPayload {
  idempotencyKey?: string;
  branchId: string;
  customerName: string;
  customerEmail?: string;
  customerWhatsapp: string;
  shippingAddress: string;
  buyerNote?: string;
  deliveryMethod: DeliveryMethod;
  distanceKm: number;
  shippingNote?: string;
  voucherCode?: string;
  paymentMethod: PaymentMethod;
  preorderPaymentOption?: PreOrderPaymentOption;
  items: Array<{
    variantId: string;
    qty: number;
    tierType: PriceTierType;
  }>;
}

function createCartIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `chk-${crypto.randomUUID()}`;
  }
  return `chk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

interface StorefrontViewProps {
  branches: BranchItem[];
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  orders: OrderItemRecord[];
  vouchers?: VoucherItem[];
  storeSettings?: StoreSettings;
  activeTab: StorefrontTab;
  onChangeTab: (tab: StorefrontTab) => void;
  cartOpen: boolean;
  onCartOpenChange: (open: boolean) => void;
  onCartCountChange?: (count: number) => void;
  customerUser: { displayName: string | null; email: string | null; whatsapp?: string | null } | null;
  onCustomerGmailSignIn: () => void;
  onSubmitCheckout: (payload: StorefrontCheckoutPayload) => Promise<OrderItemRecord>;
}

const ORDER_STEPS: Array<{ status: OrderStatus; label: string }> = [
  { status: OrderStatus.PENDING, label: 'Dipesan' },
  { status: OrderStatus.PAID, label: 'Dibayar' },
  { status: OrderStatus.PACKED, label: 'Dikemas' },
  { status: OrderStatus.SHIPPED, label: 'Dikirim' },
  { status: OrderStatus.COMPLETED, label: 'Selesai' },
];

function OrderProgressBar({ status }: { status: OrderStatus }) {
  if (status === OrderStatus.CANCELLED || status === OrderStatus.REFUNDED) {
    return (
      <div className="px-2.5 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-800">
        {status === OrderStatus.CANCELLED ? 'Pesanan Dibatalkan' : 'Pesanan Diretur / Refund'}
      </div>
    );
  }
  const currentIdx = ORDER_STEPS.findIndex((s) => s.status === status);
  return (
    <div className="grid grid-cols-5 gap-1 pt-1" aria-label="Progres pesanan">
      {ORDER_STEPS.map((step, idx) => {
        const done = idx <= currentIdx;
        return (
          <div key={step.status} className="space-y-1 text-center">
            <div
              className={`h-1.5 rounded-full transition-colors ${
                done ? 'bg-teal-600' : 'bg-slate-200'
              }`}
            />
            <div
              className={`text-[10px] leading-tight truncate ${
                done ? 'font-semibold text-teal-800' : 'text-slate-400'
              }`}
            >
              {step.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ProductIllustration({ variant }: { variant: ProductVariantItem }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [variant.imageUrl]);

  const cat = variant.category.toLowerCase();
  const hasValidImage = Boolean(variant.imageUrl && variant.imageUrl.trim() && !imgFailed);

  return (
    <div className="relative h-32 sm:h-44 w-full rounded-xl bg-gradient-to-br from-slate-100 via-slate-50 to-teal-50/40 border border-slate-100 flex items-center justify-center overflow-hidden">
      {hasValidImage ? (
        <img
          src={variant.imageUrl}
          alt={variant.productName}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
        />
      ) : (
        <div
          className="w-14 h-14 sm:w-20 sm:h-20 rounded-2xl flex items-center justify-center shadow-md ring-4 ring-white/90 transition-transform duration-300 group-hover:scale-105"
          style={{ backgroundColor: variant.accentHex }}
        >
          {cat.includes('biji') || cat.includes('kopi') ? (
            <Coffee className="w-7 h-7 sm:w-9 sm:h-9 text-white" />
          ) : cat.includes('aksesoris') ? (
            <Scale className="w-7 h-7 sm:w-9 sm:h-9 text-white" />
          ) : cat.includes('mesin') || cat.includes('pre-order') ? (
            <Gauge className="w-7 h-7 sm:w-9 sm:h-9 text-white" />
          ) : cat.includes('seduh') ? (
            <Sparkles className="w-7 h-7 sm:w-9 sm:h-9 text-white" />
          ) : (
            <Package className="w-7 h-7 sm:w-9 sm:h-9 text-white" />
          )}
        </div>
      )}
      <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-white/92 backdrop-blur-sm shadow-xs text-[10px] sm:text-[11px] font-semibold text-slate-700 max-w-[75%] truncate">
        {variant.category}
      </div>
      {variant.isPreorder && (
        <div className="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-indigo-600/90 backdrop-blur-sm text-[10px] sm:text-[11px] font-semibold text-white shadow-xs">
          PO
        </div>
      )}
    </div>
  );
}

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Menunggu Pembayaran',
  PENDING_PAYMENT: 'Menunggu Pembayaran',
  PAID: 'Dibayar · Diproses Cabang',
  PACKED: 'Siap Kirim',
  SHIPPED: 'Dalam Pengiriman',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
  REFUNDED: 'Retur / Refund',
};

const CART_STORAGE_KEY = 'tokoku_storefront_cart_v1';

function loadSavedCart(): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (i): i is CartItem =>
        Boolean(i) &&
        typeof i.variantId === 'string' &&
        typeof i.qty === 'number' &&
        i.qty > 0
    );
  } catch {
    return [];
  }
}

export function StorefrontView({
  branches,
  variants,
  stocks,
  orders,
  vouchers = [],
  storeSettings = DEFAULT_STORE_SETTINGS,
  activeTab,
  onChangeTab,
  cartOpen,
  onCartOpenChange,
  onCartCountChange,
  customerUser,
  onCustomerGmailSignIn,
  onSubmitCheckout,
}: StorefrontViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'DEFAULT' | 'PRICE_ASC' | 'PRICE_DESC'>('DEFAULT');
  const [priceTier, setPriceTier] = useState<PriceTierType>(PriceTierType.RETAIL);
  const activeBranches = useMemo(() => branches.filter((b) => b.isActive), [branches]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    () => branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? ''
  );
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number; label: string } | null>(
    null
  );
  const [gpsBusy, setGpsBusy] = useState(false);
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoEstimate, setGeoEstimate] = useState<{
    distanceKm: number;
    matchedAddress: string;
    source: 'OSRM_ROAD' | 'HAVERSINE_ESTIMATE';
    durationMinutes?: number;
    nearestBranchId?: string | null;
    nearestBranchName?: string | null;
    via: 'ADDRESS' | 'GPS';
  } | null>(null);
  const [showManualDistance, setShowManualDistance] = useState(false);
  const [manualDistanceKm, setManualDistanceKm] = useState<string>('3');
  const lastEstimatedKeyRef = useRef<string>('');
  const [cart, setCart] = useState<CartItem[]>(() => loadSavedCart());
  const [customerName, setCustomerName] = useState('');
  const [customerWhatsapp, setCustomerWhatsapp] = useState('');
  const lastAutofilledProfileRef = useRef<string | null>(null);
  const [shippingAddress, setShippingAddress] = useState('');
  const [buyerNote, setBuyerNote] = useState('');
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>('STORE_COURIER');
  const [poPaymentOption, setPoPaymentOption] = useState<PreOrderPaymentOption>(
    PreOrderPaymentOption.DOWN_PAYMENT
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(PaymentMethod.QRIS);
  const [cartIdempotencyKey, setCartIdempotencyKey] = useState<string>(() =>
    createCartIdempotencyKey()
  );
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [sessionOrderIds, setSessionOrderIds] = useState<string[]>([]);
  const [lookupCode, setLookupCode] = useState('');
  const [lookupWhatsapp, setLookupWhatsapp] = useState('');
  const [lookupOrders, setLookupOrders] = useState<OrderItemRecord[]>([]);
  const [lookupFeedback, setLookupFeedback] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [checkoutFeedback, setCheckoutFeedback] = useState<{
    order: OrderItemRecord;
    orderCode: string;
    branchName: string;
    grandTotal: string;
    remainingBalance: string;
    isPending: boolean;
    isPreorder: boolean;
  } | null>(null);
  const [copiedBank, setCopiedBank] = useState(false);
  const [copiedOrderCode, setCopiedOrderCode] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<OrderItemRecord | null>(null);

  // Persist cart in localStorage so mobile refresh never wipes buyer's items
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);

  // Autofill recipient details only when customer profile logs in / switches (never fights manual edits)
  useEffect(() => {
    const profileKey = customerUser?.email || customerUser?.displayName || null;
    if (!profileKey) {
      lastAutofilledProfileRef.current = null;
      return;
    }
    if (lastAutofilledProfileRef.current === profileKey) return;
    lastAutofilledProfileRef.current = profileKey;
    if (customerUser?.displayName) {
      setCustomerName((prev) => (prev.trim() ? prev : customerUser.displayName || ''));
    }
    if (customerUser?.whatsapp) {
      setCustomerWhatsapp((prev) => (prev.trim() ? prev : customerUser.whatsapp || ''));
    }
  }, [customerUser]);

  // Keep price tier synchronized with enabledPriceTiers
  useEffect(() => {
    if (priceTier === PriceTierType.MEMBER && !storeSettings.enabledPriceTiers.MEMBER) {
      setPriceTier(PriceTierType.RETAIL);
    } else if (
      priceTier === PriceTierType.WHOLESALE &&
      !storeSettings.enabledPriceTiers.WHOLESALE
    ) {
      setPriceTier(PriceTierType.RETAIL);
    }
  }, [priceTier, storeSettings.enabledPriceTiers]);

  const [voucherCodeInput, setVoucherCodeInput] = useState('');
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);

  useModalEscape(cartOpen, () => onCartOpenChange(false));

  const availableOnlinePayments = useMemo(() => {
    const options = [
      { value: PaymentMethod.QRIS, label: 'QRIS' },
      { value: PaymentMethod.VIRTUAL_ACCOUNT, label: 'Virtual Account Bank' },
      { value: PaymentMethod.E_WALLET, label: 'E-Wallet (GoPay / OVO / DANA)' },
      { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank' },
    ];
    return options.filter((opt) => isPaymentMethodEnabled(opt.value, storeSettings));
  }, [storeSettings]);

  const codEnabled = isPaymentMethodEnabled(PaymentMethod.COD, storeSettings);

  useEffect(() => {
    if (
      availableOnlinePayments.length > 0 &&
      !availableOnlinePayments.some((m) => m.value === paymentMethod)
    ) {
      setPaymentMethod(availableOnlinePayments[0].value);
    }
  }, [availableOnlinePayments, paymentMethod]);

  useEffect(() => {
    if (deliveryMethod === 'COD' && !codEnabled) {
      setDeliveryMethod('STORE_COURIER');
    }
  }, [deliveryMethod, codEnabled]);

  useEffect(() => {
    setCategoryFilter('ALL');
  }, [activeTab]);

  useEffect(() => {
    const list = activeBranches.length > 0 ? activeBranches : branches;
    if (list.length > 0 && !list.some((b) => b.id === selectedBranchId)) {
      setSelectedBranchId(list[0].id);
    }
  }, [activeBranches, branches, selectedBranchId]);

  const estimateDistanceFromAddress = async (
    rawAddress: string,
    branchIdOverride?: string
  ): Promise<number | null> => {
    const clean = rawAddress.trim();
    if (clean.length < 3) {
      setGeoError('Masukkan alamat minimal 3 karakter (mis. nama jalan / kecamatan / kota).');
      return null;
    }
    const targetBranchId = branchIdOverride ?? selectedBranchId;
    const reqKey = `ADDR:${targetBranchId}:${clean.toLowerCase()}`;
    lastEstimatedKeyRef.current = reqKey;
    setGeoLoading(true);
    setGeoError(null);
    try {
      const res = await fetch(apiUrl('/api/geo/estimate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: clean,
          branchId: targetBranchId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGeoEstimate(null);
        setShowManualDistance(true);
        setGeoError(
          data.error ||
            'Alamat belum terdeteksi di peta. Anda tetap bisa mengisi perkiraan jarak manual.'
        );
        return null;
      }
      if (typeof data.latitude === 'number' && typeof data.longitude === 'number') {
        setGpsCoords({
          lat: data.latitude,
          lon: data.longitude,
          label: data.matchedAddress || clean,
        });
      }
      const km = Math.max(0.1, Number(data.distanceKm) || 0.1);
      setGeoEstimate({
        distanceKm: km,
        matchedAddress: data.matchedAddress || clean,
        source: data.distanceSource === 'OSRM_ROAD' ? 'OSRM_ROAD' : 'HAVERSINE_ESTIMATE',
        durationMinutes: typeof data.durationMinutes === 'number' ? data.durationMinutes : undefined,
        nearestBranchId: data.nearestBranchId ?? null,
        nearestBranchName: data.nearestBranchName ?? null,
        via: 'ADDRESS',
      });
      setManualDistanceKm(String(km));
      setShowManualDistance(false);
      setGeoError(null);
      return km;
    } catch {
      setShowManualDistance(true);
      setGeoError(
        'Gagal menghitung jarak otomatis. Periksa koneksi atau atur perkiraan jarak manual.'
      );
      return null;
    } finally {
      setGeoLoading(false);
    }
  };

  const handleUseMyGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoError('Browser Anda tidak mendukung GPS otomatis.');
      return;
    }
    setGpsBusy(true);
    setGeoError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const coords = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          label: 'Lokasi GPS Anda',
        };
        setGpsCoords(coords);
        const nearest = selectNearestFulfillmentBranch(
          coords.lat,
          coords.lon,
          branches,
          stocks,
          cartDetails.map((c) => ({
            variantId: c.variantId,
            qty: c.qty,
            isPreorder: c.variant.isPreorder,
          }))
        );
        const targetBranchId = nearest?.branch.id ?? selectedBranchId;
        if (nearest) {
          setSelectedBranchId(nearest.branch.id);
          setManualDistanceKm(String(Math.max(0.1, Math.round(nearest.distanceKm * 10) / 10)));
        }

        // Fetch real road distance + reverse-geocoded Indonesian street address
        try {
          const res = await fetch(apiUrl('/api/geo/estimate'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              latitude: coords.lat,
              longitude: coords.lon,
              branchId: targetBranchId || undefined,
            }),
          });
          if (res.ok) {
            const data = await res.json();
            const km = Math.max(0.1, Number(data.distanceKm) || nearest?.distanceKm || 1);
            const matchedAddr = typeof data.matchedAddress === 'string' ? data.matchedAddress : '';
            setGeoEstimate({
              distanceKm: km,
              matchedAddress: matchedAddr || 'Lokasi GPS Anda',
              source: data.distanceSource === 'OSRM_ROAD' ? 'OSRM_ROAD' : 'HAVERSINE_ESTIMATE',
              durationMinutes:
                typeof data.durationMinutes === 'number' ? data.durationMinutes : undefined,
              nearestBranchId: data.nearestBranchId ?? null,
              nearestBranchName: data.nearestBranchName ?? null,
              via: 'GPS',
            });
            setManualDistanceKm(String(km));
            setShowManualDistance(false);
            if (matchedAddr && !shippingAddress.trim()) {
              setShippingAddress(matchedAddr);
              lastEstimatedKeyRef.current = `ADDR:${targetBranchId}:${matchedAddr.toLowerCase()}`;
            }
          }
        } catch {
          // Keep Haversine GPS fallback
        } finally {
          setGpsBusy(false);
        }
      },
      () => {
        setGpsBusy(false);
        setGeoError('Izin lokasi GPS ditolak. Ketik alamat Anda lalu klik "Hitung Jarak".');
      },
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  // Auto-estimate distance shortly after buyer finishes typing a real address for courier delivery
  useEffect(() => {
    if (!cartOpen || deliveryMethod !== 'STORE_COURIER') return;
    const clean = shippingAddress.trim();
    if (clean.length < 8) return;
    const reqKey = `ADDR:${selectedBranchId}:${clean.toLowerCase()}`;
    if (lastEstimatedKeyRef.current === reqKey) return;
    const timer = window.setTimeout(() => {
      void estimateDistanceFromAddress(clean, selectedBranchId);
    }, 950);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shippingAddress, selectedBranchId, cartOpen, deliveryMethod]);

  const categories = useMemo(() => {
    const base =
      activeTab === 'PREORDER'
        ? variants.filter((v) => v.isPreorder && v.isActive !== false)
        : variants.filter((v) => v.isActive !== false);
    return Array.from(new Set(base.map((v) => v.category)));
  }, [variants, activeTab]);

  const filteredVariants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = variants.filter((v) => {
      if (v.isActive === false) return false;
      if (activeTab === 'PREORDER' && !v.isPreorder) return false;
      if (categoryFilter !== 'ALL' && v.category !== categoryFilter) return false;
      if (q) {
        return (
          v.productName.toLowerCase().includes(q) ||
          v.variantName.toLowerCase().includes(q) ||
          v.category.toLowerCase().includes(q) ||
          v.sku.toLowerCase().includes(q)
        );
      }
      return true;
    });
    if (sortBy === 'PRICE_ASC') {
      return [...list].sort((a, b) => Number(a.basePrice) - Number(b.basePrice));
    }
    if (sortBy === 'PRICE_DESC') {
      return [...list].sort((a, b) => Number(b.basePrice) - Number(a.basePrice));
    }
    return list;
  }, [variants, activeTab, categoryFilter, searchQuery, sortBy]);

  const cartDetails = useMemo(() => {
    return cart
      .map((c) => {
        const variant = variants.find((v) => v.id === c.variantId && v.isActive !== false);
        if (!variant) return null;
        const unitPrice = resolveUnitPrice(
          variant,
          c.qty,
          priceTier,
          storeSettings.enabledPriceTiers
        );
        const lineSubtotal = decMulInt(unitPrice, c.qty);
        return { ...c, variant, unitPrice, lineSubtotal };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [cart, variants, priceTier, storeSettings.enabledPriceTiers]);

  // Auto-prune cart items whose product was deactivated or removed after catalog loads
  useEffect(() => {
    if (variants.length === 0 || cart.length === 0) return;
    const validIds = new Set(variants.filter((v) => v.isActive !== false).map((v) => v.id));
    if (cart.some((item) => !validIds.has(item.variantId))) {
      setCart((prev) => prev.filter((item) => validIds.has(item.variantId)));
    }
  }, [variants, cart]);

  const totalCartItems = useMemo(
    () => cartDetails.reduce((acc, item) => acc + item.qty, 0),
    [cartDetails]
  );

  useEffect(() => {
    onCartCountChange?.(totalCartItems);
    if (totalCartItems === 0) {
      setCartIdempotencyKey(createCartIdempotencyKey());
    }
  }, [totalCartItems, onCartCountChange]);

  const hasPreorderInCart = cartDetails.some((c) => c.variant.isPreorder);

  const routedCandidate = useMemo(() => {
    const reqs = cartDetails.map((c) => ({
      variantId: c.variantId,
      qty: c.qty,
      isPreorder: c.variant.isPreorder,
    }));
    if (gpsCoords) {
      return selectNearestFulfillmentBranch(gpsCoords.lat, gpsCoords.lon, branches, stocks, reqs);
    }
    const chosen =
      activeBranches.find((b) => b.id === selectedBranchId) ?? activeBranches[0] ?? branches[0];
    if (!chosen) return null;
    const dist = Math.max(0, Number(manualDistanceKm) || 0);
    return { branch: chosen, distanceKm: dist, hasSufficientStock: true };
  }, [gpsCoords, activeBranches, branches, stocks, cartDetails, selectedBranchId, manualDistanceKm]);

  const activeFulfillmentBranch =
    activeBranches.find((b) => b.id === selectedBranchId) ??
    routedCandidate?.branch ??
    activeBranches[0] ??
    branches[0];

  const activeBranchesSummary = useMemo(() => {
    const list = activeBranches.length > 0 ? activeBranches : branches;
    const cities = Array.from(new Set(list.map((b) => b.city).filter(Boolean)));
    if (cities.length === 0) return 'cabang aktif kami';
    if (cities.length === 1) return `cabang ${cities[0]}`;
    if (cities.length === 2) return `2 cabang aktif (${cities[0]} dan ${cities[1]})`;
    const head = cities.slice(0, -1).join(', ');
    const last = cities[cities.length - 1];
    return `${list.length} cabang aktif (${head}, dan ${last})`;
  }, [activeBranches, branches]);

  const heroPoSummary = useMemo(() => {
    const dpNum = Math.round(Number(storeSettings.poDpPercent) || 30);
    if (storeSettings.poPaymentPolicy === 'FULL_ONLY') {
      return {
        sentence: 'Pre-Order dengan pembayaran lunas 100%',
        highlight: 'Pilih kirim instan hari ini atau pesan batch PO (lunas 100%)',
      };
    }
    if (storeSettings.poPaymentPolicy === 'DP_ONLY') {
      return {
        sentence: `Pre-Order dengan DP ${dpNum}%`,
        highlight: `Pilih kirim instan hari ini atau pesan batch PO dengan DP ${dpNum}%`,
      };
    }
    return {
      sentence: `Pre-Order dengan opsi DP ${dpNum}% atau lunas`,
      highlight: `Pilih kirim instan hari ini atau pesan batch PO mulai DP ${dpNum}%`,
    };
  }, [storeSettings.poPaymentPolicy, storeSettings.poDpPercent]);

  const hasResolvedCourierDistance =
    deliveryMethod === 'STORE_COURIER' &&
    Boolean(geoEstimate || gpsCoords || showManualDistance);

  const courierDistanceKm =
    !showManualDistance && geoEstimate
      ? geoEstimate.distanceKm
      : !showManualDistance && gpsCoords
        ? (routedCandidate?.distanceKm ?? 0)
        : showManualDistance
          ? Math.max(0, Number(manualDistanceKm) || 0)
          : 0;

  const activeDistanceKm =
    deliveryMethod === 'STORE_COURIER' ? courierDistanceKm : 0;

  const umkmShipping = useMemo(() => {
    const base = calculateUmkmShippingFee(deliveryMethod, activeDistanceKm, storeSettings);
    if (deliveryMethod === 'STORE_COURIER' && !hasResolvedCourierDistance) {
      return {
        ...base,
        shippingNote: 'Antar Kurir Toko — ongkir final dikonfirmasi sesuai alamat',
      };
    }
    return base;
  }, [deliveryMethod, activeDistanceKm, storeSettings, hasResolvedCourierDistance]);

  const hasReadyInCart = cartDetails.some((c) => !c.variant.isPreorder);
  const isPurePreorderCart = hasPreorderInCart && !hasReadyInCart;

  const effectivePoConfig = useMemo(() => {
    const poVariants = cartDetails.filter((c) => c.variant.isPreorder).map((c) => c.variant);
    if (poVariants.length === 0) return resolveEffectivePoPolicy(undefined, storeSettings);
    const configs = poVariants.map((v) => resolveEffectivePoPolicy(v, storeSettings));
    const policy: PoPaymentPolicy = configs.some((c) => c.policy === 'FULL_ONLY')
      ? 'FULL_ONLY'
      : configs.some((c) => c.policy === 'DP_ONLY')
        ? 'DP_ONLY'
        : 'DP_OR_FULL';
    const dpPercent = configs.reduce(
      (max, cur) => (decCompare(cur.dpPercent, max) > 0 ? cur.dpPercent : max),
      configs[0].dpPercent
    );
    return { policy, dpPercent };
  }, [cartDetails, storeSettings]);

  const activeStoreVouchers = useMemo(
    () => vouchers.filter((v) => v.isActive),
    [vouchers]
  );

  const itemsSubtotalRaw = useMemo(
    () => decSum(cartDetails.map((c) => c.lineSubtotal)),
    [cartDetails]
  );

  const voucherEvaluation = useMemo(() => {
    const code = voucherCodeInput.trim().toUpperCase();
    if (!code) {
      return { applied: null as VoucherItem | null, discountAmount: '0.00', error: null as string | null };
    }
    const found = activeStoreVouchers.find((v) => v.code.toUpperCase() === code);
    if (!found) {
      return {
        applied: null,
        discountAmount: '0.00',
        error: `Kode promo "${code}" tidak ditemukan atau tidak aktif.`,
      };
    }
    const res = calculateVoucherDiscount(found, itemsSubtotalRaw);
    if (!res.valid) {
      return {
        applied: null,
        discountAmount: '0.00',
        error: res.error ?? 'Kode promo belum memenuhi syarat.',
      };
    }
    return { applied: found, discountAmount: res.discountAmount, error: null };
  }, [voucherCodeInput, activeStoreVouchers, itemsSubtotalRaw]);

  useEffect(() => {
    if (!isPurePreorderCart) return;
    if (effectivePoConfig.policy === 'FULL_ONLY') {
      setPoPaymentOption(PreOrderPaymentOption.FULL_PAYMENT);
    } else if (effectivePoConfig.policy === 'DP_ONLY') {
      setPoPaymentOption(PreOrderPaymentOption.DOWN_PAYMENT);
    }
  }, [isPurePreorderCart, effectivePoConfig.policy]);

  const effectivePoOption =
    effectivePoConfig.policy === 'FULL_ONLY'
      ? PreOrderPaymentOption.FULL_PAYMENT
      : effectivePoConfig.policy === 'DP_ONLY'
        ? PreOrderPaymentOption.DOWN_PAYMENT
        : poPaymentOption;

  const totals = useMemo(() => {
    const itemsSubtotal = itemsSubtotalRaw;
    const discountTotal = voucherEvaluation.discountAmount;
    const taxableBase = decSub(itemsSubtotal, discountTotal);
    const taxTotal = calculateOptionalTax(taxableBase, storeSettings);
    const shippingCost = cartDetails.length > 0 ? umkmShipping.cost : '0.00';
    const grandTotal = decAdd(decAdd(taxableBase, taxTotal), shippingCost);
    const isCod = deliveryMethod === 'COD';
    const paidAmount = isCod
      ? '0.00'
      : isPurePreorderCart && effectivePoOption === PreOrderPaymentOption.DOWN_PAYMENT
        ? decPercent(grandTotal, effectivePoConfig.dpPercent)
        : grandTotal;
    const remainingBalance = decSub(grandTotal, paidAmount);
    const gatewayFee = isCod ? '0.00' : calculateGatewayFee(paymentMethod, paidAmount);
    return {
      itemsSubtotal,
      discountTotal,
      taxTotal,
      shippingCost,
      grandTotal,
      paidAmount,
      remainingBalance,
      gatewayFee,
    };
  }, [
    itemsSubtotalRaw,
    voucherEvaluation.discountAmount,
    cartDetails.length,
    storeSettings,
    umkmShipping,
    deliveryMethod,
    isPurePreorderCart,
    effectivePoOption,
    effectivePoConfig.dpPercent,
    paymentMethod,
  ]);

  // Strict privacy filter: customer ONLY sees orders belonging to their Gmail, placed in this session, or explicitly looked up via Kode Pesanan + No. WA
  const myOrders = useMemo(() => {
    const own = filterOrdersForCustomer(orders, {
      email: customerUser?.email,
      sessionOrderIds,
    });
    const combined = [...own];
    for (const found of lookupOrders) {
      if (!combined.some((o) => o.id === found.id)) {
        combined.push(found);
      }
    }
    return combined;
  }, [orders, customerUser?.email, sessionOrderIds, lookupOrders]);

  const handleLookupOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupFeedback(null);
    if (!lookupCode.trim() || !lookupWhatsapp.trim()) {
      setLookupFeedback('Masukkan Kode Pesanan dan Nomor WhatsApp yang dipakai saat memesan.');
      return;
    }
    setLookupBusy(true);
    try {
      const qs = new URLSearchParams({
        orderCode: lookupCode.trim(),
        whatsapp: lookupWhatsapp.trim(),
      });
      const res = await fetch(apiUrl(`/api/orders/lookup?${qs.toString()}`));
      const data = await res.json().catch(() => ({}));
      const found: OrderItemRecord[] = Array.isArray(data.orders) ? data.orders : [];
      if (found.length === 0) {
        setLookupFeedback('Pesanan tidak ditemukan. Periksa kembali Kode Pesanan dan Nomor WhatsApp Anda.');
      } else {
        setLookupOrders((prev) => {
          const next = [...prev];
          for (const item of found) {
            if (!next.some((x) => x.id === item.id)) next.unshift(item);
          }
          return next;
        });
        setLookupFeedback(`Berhasil menemukan ${found.length} pesanan Anda.`);
      }
    } catch {
      setLookupFeedback('Gagal memeriksa pesanan. Coba lagi sesaat lagi.');
    } finally {
      setLookupBusy(false);
    }
  };

  const buildAdminWhatsappHref = (variant: ProductVariantItem) => {
    const cleanNumber = normalizeWaPhone(
      activeFulfillmentBranch?.whatsappOfficialNo || storeSettings.storeWhatsapp || ''
    );
    const msg = `Halo Admin ${activeFulfillmentBranch?.name ?? storeSettings.storeName}, saya ingin bertanya mengenai produk ${variant.productName} (${variant.variantName} · SKU: ${variant.sku}).`;
    return cleanNumber
      ? `https://wa.me/${cleanNumber}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
  };

  const getMaxAllowedQty = (variantId: string): number => {
    const variant = variants.find((v) => v.id === variantId);
    if (!variant) return 0;
    if (variant.isPreorder) {
      const maxQuota = variant.preorderMaxQuota ?? 0;
      if (maxQuota <= 0) return 9999;
      return Math.max(0, maxQuota - (variant.preorderReservedQty ?? 0));
    }
    if (!activeFulfillmentBranch) return 0;
    const st = stocks.find(
      (s) => s.branchId === activeFulfillmentBranch.id && s.variantId === variantId
    );
    return Math.max(0, (st?.physicalQty ?? 0) - (st?.lockedQty ?? 0));
  };

  const handleAddToCart = (variantId: string) => {
    setFormError(null);
    const maxAllowed = getMaxAllowedQty(variantId);
    if (maxAllowed <= 0) return;
    setCart((prev) => {
      const existing = prev.find((i) => i.variantId === variantId);
      if (existing) {
        if (existing.qty >= maxAllowed) return prev;
        return prev.map((i) => (i.variantId === variantId ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, { variantId, qty: 1, tierType: priceTier }];
    });
  };

  const handleUpdateQty = (variantId: string, delta: number) => {
    setFormError(null);
    const maxAllowed = delta > 0 ? getMaxAllowedQty(variantId) : Infinity;
    setCart((prev) =>
      prev
        .map((i) => {
          if (i.variantId !== variantId) return i;
          const nextQty = i.qty + delta;
          if (delta > 0 && nextQty > maxAllowed) {
            return { ...i, qty: Math.max(i.qty, maxAllowed) };
          }
          return { ...i, qty: nextQty };
        })
        .filter((i) => i.qty > 0)
    );
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (cartDetails.length === 0) {
      setFormError('Keranjang masih kosong.');
      return;
    }
    if (deliveryMethod !== 'COD' && availableOnlinePayments.length === 0) {
      setFormError(
        'Metode pembayaran non-tunai sedang tidak aktif. Pilih COD / Ketemuan atau hubungi admin via WhatsApp.'
      );
      return;
    }
    const finalName = customerName.trim() || customerUser?.displayName || '';
    if (finalName.length < 2) {
      setFormError('Nama lengkap penerima minimal 2 karakter.');
      return;
    }
    if (customerWhatsapp.replace(/\D/g, '').length < 6) {
      setFormError('Masukkan nomor WhatsApp yang valid (minimal 6 digit angka).');
      return;
    }
    if (deliveryMethod !== 'PICKUP' && !shippingAddress.trim()) {
      setFormError(
        deliveryMethod === 'COD'
          ? 'Lokasi ketemuan COD wajib diisi.'
          : 'Alamat pengiriman lengkap wajib diisi untuk pengiriman kurir.'
      );
      return;
    }

    if (!activeFulfillmentBranch) {
      setFormError('Data cabang toko sedang dimuat. Silakan coba beberapa detik lagi.');
      return;
    }

    setSubmittingCheckout(true);
    try {
      // Ensure real road distance is resolved if buyer clicked submit right after typing address for courier delivery
      let resolvedDistanceKm = activeDistanceKm;
      let resolvedShippingNote = umkmShipping.shippingNote;
      const addrKey = `ADDR:${activeFulfillmentBranch.id}:${shippingAddress.trim().toLowerCase()}`;
      if (
        deliveryMethod === 'STORE_COURIER' &&
        !showManualDistance &&
        shippingAddress.trim().length >= 3 &&
        (!geoEstimate || (geoEstimate.via === 'ADDRESS' && lastEstimatedKeyRef.current !== addrKey))
      ) {
        const freshKm = await estimateDistanceFromAddress(
          shippingAddress,
          activeFulfillmentBranch.id
        );
        if (freshKm !== null) {
          resolvedDistanceKm = freshKm;
          resolvedShippingNote = calculateUmkmShippingFee(
            deliveryMethod,
            freshKm,
            storeSettings
          ).shippingNote;
        }
      }

      const payload: StorefrontCheckoutPayload = {
        idempotencyKey: cartIdempotencyKey,
        branchId: activeFulfillmentBranch.id,
        customerName: finalName,
        customerEmail: customerUser?.email || undefined,
        customerWhatsapp: customerWhatsapp.trim(),
        shippingAddress:
          deliveryMethod === 'PICKUP'
            ? `Ambil di ${activeFulfillmentBranch.name}`
            : shippingAddress.trim(),
        buyerNote: buyerNote.trim() || undefined,
        deliveryMethod,
        distanceKm: resolvedDistanceKm,
        shippingNote: resolvedShippingNote,
        voucherCode: voucherEvaluation.applied ? voucherEvaluation.applied.code : undefined,
        paymentMethod: deliveryMethod === 'COD' ? PaymentMethod.COD : paymentMethod,
        preorderPaymentOption: isPurePreorderCart ? effectivePoOption : undefined,
        items: cartDetails.map((c) => ({
          variantId: c.variantId,
          qty: c.qty,
          tierType: priceTier,
        })),
      };
      const createdOrder = await onSubmitCheckout(payload);

      setSessionOrderIds((prev) => [createdOrder.id, ...prev]);
      setCart([]);
      setCartIdempotencyKey(createCartIdempotencyKey());
      setBuyerNote('');
      setVoucherCodeInput('');
      onCartOpenChange(false);
      setCheckoutFeedback({
        order: createdOrder,
        orderCode: createdOrder.orderCode,
        branchName: createdOrder.branchName,
        grandTotal: createdOrder.grandTotal,
        remainingBalance: createdOrder.remainingBalance,
        isPending: createdOrder.status === OrderStatus.PENDING,
        isPreorder: createdOrder.orderType === OrderType.PRE_ORDER,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Checkout gagal diproses.');
    } finally {
      setSubmittingCheckout(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Checkout Confirmation & Payment Instruction Banner */}
      {checkoutFeedback && (() => {
        const storeWa = normalizeWaPhone(
          storeSettings.storeWhatsapp || activeFulfillmentBranch?.whatsappOfficialNo || ''
        );
        const waOrderText = encodeURIComponent(
          [
            `Halo *${storeSettings.storeName}* (${checkoutFeedback.branchName}), saya baru saja membuat pesanan:`,
            `• Kode Pesanan: *${checkoutFeedback.orderCode}*`,
            `• Nama: ${checkoutFeedback.order.customerName}`,
            `• Pengiriman: ${checkoutFeedback.order.courierName} (${checkoutFeedback.order.shippingAddress})`,
            ...checkoutFeedback.order.items.map(
              (i) => `  - ${i.productName} x${i.qty} = ${formatIDR(i.lineSubtotal)}`
            ),
            `• Total Tagihan: *${formatIDR(checkoutFeedback.grandTotal)}*`,
            checkoutFeedback.isPending
              ? `Mohon konfirmasi pembayaran/proses pesanan saya ya. Terima kasih!`
              : `Pesanan sudah masuk. Mohon diproses ya. Terima kasih!`,
          ].join('\n')
        );
        const waConfirmUrl = storeWa
          ? `https://wa.me/${storeWa}?text=${waOrderText}`
          : `https://wa.me/?text=${waOrderText}`;

        return (
          <div className="bg-teal-50 border border-teal-200 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
                <div className="text-sm text-teal-950">
                  <div className="flex flex-wrap items-center gap-2 font-semibold">
                    <span>Pesanan {checkoutFeedback.orderCode} berhasil dibuat!</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(checkoutFeedback.orderCode);
                        setCopiedOrderCode(true);
                        window.setTimeout(() => setCopiedOrderCode(false), 2000);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-white border border-teal-300 text-teal-900 hover:bg-teal-100 rounded"
                    >
                      {copiedOrderCode ? 'Tersalin!' : 'Salin Kode'}
                    </button>
                  </div>
                  <p className="text-xs text-teal-800 mt-0.5">
                    Diproses oleh <strong>{checkoutFeedback.branchName}</strong> · Total{' '}
                    <strong className="font-mono">{formatIDR(checkoutFeedback.grandTotal)}</strong> ·{' '}
                    {checkoutFeedback.isPending
                      ? 'Menunggu pembayaran / konfirmasi toko'
                      : 'Pembayaran tercatat'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutFeedback(null)}
                aria-label="Tutup notifikasi pesanan"
                className="p-1 text-teal-700 hover:text-teal-950"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {checkoutFeedback.isPending &&
              checkoutFeedback.order.deliveryMethod !== 'COD' &&
              (storeSettings.qrisImageUrl || storeSettings.bankAccountInfo) && (
                <div className="bg-white border border-teal-200 rounded-lg p-3.5 flex flex-col sm:flex-row items-start gap-4">
                  {storeSettings.qrisImageUrl && (
                    <img
                      src={storeSettings.qrisImageUrl}
                      alt="QRIS Pembayaran Toko"
                      className="w-32 h-32 object-contain rounded border border-slate-200 bg-white p-1 shrink-0"
                    />
                  )}
                  <div className="space-y-2 text-xs text-slate-700 flex-1">
                    {checkoutFeedback.isPreorder &&
                    checkoutFeedback.order.preorderPaymentOption ===
                      PreOrderPaymentOption.DOWN_PAYMENT ? (
                      <div className="font-semibold text-slate-900">
                        Instruksi Pembayaran DP {Number(storeSettings.poDpPercent)}%:{' '}
                        <span className="font-mono text-teal-900">
                          {formatIDR(
                            decPercent(
                              checkoutFeedback.order.grandTotal,
                              storeSettings.poDpPercent
                            )
                          )}
                        </span>{' '}
                        <span className="text-[11px] font-normal text-slate-500">
                          (Total tagihan {formatIDR(checkoutFeedback.remainingBalance)})
                        </span>
                      </div>
                    ) : (
                      <div className="font-semibold text-slate-900">
                        Instruksi Pembayaran ({formatIDR(checkoutFeedback.remainingBalance)})
                      </div>
                    )}
                    {storeSettings.bankAccountInfo && (
                      <div className="bg-slate-50 border border-slate-200 rounded p-2.5 flex items-start justify-between gap-2">
                        <pre className="whitespace-pre-wrap font-mono text-[11px] text-slate-800">
                          {storeSettings.bankAccountInfo}
                        </pre>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(storeSettings.bankAccountInfo || '');
                            setCopiedBank(true);
                            window.setTimeout(() => setCopiedBank(false), 2000);
                          }}
                          className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-100 shrink-0"
                        >
                          {copiedBank ? 'Tersalin' : 'Salin'}
                        </button>
                      </div>
                    )}
                    <p className="text-[11px] text-slate-500">
                      Setelah transfer/scan QRIS, klik tombol WhatsApp di bawah untuk kirim bukti bayar ke toko.
                    </p>
                  </div>
                </div>
              )}

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={waConfirmUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-md whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Konfirmasi via WhatsApp Toko
              </a>
              <button
                type="button"
                onClick={() => setReceiptOrder(checkoutFeedback.order)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-900 bg-white border border-teal-300 hover:bg-teal-100 rounded-md whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Lihat / Cetak Nota
              </button>
              <button
                type="button"
                onClick={() => onChangeTab('ORDERS')}
                className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                Lihat Pesanan Saya
              </button>
            </div>
          </div>
        );
      })()}

      {activeTab === 'ORDERS' ? (
        <section className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Pesanan Saya
              </h1>
              <p className="text-sm text-slate-500 mt-1">
                {customerUser?.email
                  ? `Riwayat pesanan untuk akun ${customerUser.email}`
                  : 'Pantau status pesanan Anda atau masuk dengan akun pelanggan agar riwayat tersimpan otomatis.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onChangeTab('CATALOG')}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap"
            >
              Lanjut Belanja
            </button>
          </div>

          {/* Privacy-safe Order Lookup (Kode Pesanan + No. WhatsApp) */}
          <form
            onSubmit={handleLookupOrder}
            className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
          >
            <div>
              <label htmlFor="lookup-order-code" className="block text-xs font-medium text-slate-700 mb-1">
                Lacak dengan Kode Pesanan
              </label>
              <input
                id="lookup-order-code"
                type="text"
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                placeholder="Contoh: ORD-JKT0-123456"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label htmlFor="lookup-order-wa" className="block text-xs font-medium text-slate-700 mb-1">
                Nomor WhatsApp Pemesan
              </label>
              <input
                id="lookup-order-wa"
                type="text"
                value={lookupWhatsapp}
                onChange={(e) => setLookupWhatsapp(e.target.value)}
                placeholder="0812..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={lookupBusy}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg h-[38px]"
            >
              {lookupBusy ? 'Mencari...' : 'Lacak Pesanan Saya'}
            </button>
            {lookupFeedback && (
              <p className="sm:col-span-3 text-xs text-slate-600">{lookupFeedback}</p>
            )}
          </form>

          {myOrders.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-12 text-center space-y-3">
              <p className="text-sm text-slate-600">
                {customerUser?.email
                  ? 'Belum ada pesanan yang terhubung dengan email Anda.'
                  : 'Masuk dengan Email Anda atau lacak menggunakan Kode Pesanan & Nomor WhatsApp di atas.'}
              </p>
              <div className="flex items-center justify-center gap-2">
                {!customerUser && (
                  <button
                    type="button"
                    onClick={onCustomerGmailSignIn}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                  >
                    Masuk Pelanggan
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangeTab('CATALOG')}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  Jelajahi Katalog Produk
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {myOrders.map((order) => (
                <div
                  key={order.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold font-mono text-slate-900">
                        {order.orderCode}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {order.branchName} · {order.courierName}
                      </div>
                    </div>
                    <span className="text-xs font-medium text-teal-800 whitespace-nowrap">
                      {STATUS_LABELS[order.status] ?? order.status}
                    </span>
                  </div>

                  <OrderProgressBar status={order.status} />

                  <div className="border-t border-b border-slate-100 py-2.5 space-y-1.5">
                    {order.items.map((item, idx) => (
                      <div key={idx} className="flex justify-between text-xs text-slate-700">
                        <span className="truncate pr-2">
                          {item.qty}× {item.productName}
                        </span>
                        <span className="font-mono tabular-nums shrink-0">
                          {formatIDR(item.lineSubtotal)}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500 font-mono">
                      {order.awbNumber ? `Resi: ${order.awbNumber}` : 'Menunggu resi kurir'}
                    </span>
                    <div className="flex items-center gap-3">
                      <div className="text-right">
                        <span className="text-slate-500 mr-1.5">Total:</span>
                        <span className="text-sm font-bold font-mono tabular-nums text-slate-900">
                          {formatIDR(order.grandTotal)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReceiptOrder(order)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Cetak Nota
                      </button>
                    </div>
                  </div>

                  {/* Persistent Payment Instructions & WA Confirmation for Unpaid Non-COD Orders */}
                  {order.status === OrderStatus.PENDING &&
                    order.deliveryMethod !== 'COD' &&
                    (() => {
                      const storeWa = normalizeWaPhone(
                        storeSettings.storeWhatsapp ||
                          branches.find((b) => b.id === order.branchId)?.whatsappOfficialNo ||
                          ''
                      );
                      const confirmMsg = encodeURIComponent(
                        `Halo ${storeSettings.storeName}, saya ingin mengonfirmasi pembayaran untuk pesanan *${order.orderCode}* a.n. ${order.customerName} sebesar *${formatIDR(order.remainingBalance)}*.`
                      );
                      const waUrl = storeWa
                        ? `https://wa.me/${storeWa}?text=${confirmMsg}`
                        : `https://wa.me/?text=${confirmMsg}`;
                      return (
                        <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 space-y-2 text-xs">
                          <div className="flex items-start gap-3">
                            {storeSettings.qrisImageUrl && (
                              <img
                                src={storeSettings.qrisImageUrl}
                                alt="QRIS Toko"
                                className="w-16 h-16 object-contain rounded border border-amber-200 bg-white p-0.5 shrink-0"
                              />
                            )}
                            <div className="space-y-1 flex-1 min-w-0">
                              <div className="font-semibold text-amber-950">
                                {order.orderType === OrderType.PRE_ORDER &&
                                order.preorderPaymentOption ===
                                  PreOrderPaymentOption.DOWN_PAYMENT &&
                                decCompare(order.paidAmount, '0.00') === 0
                                  ? `Menunggu DP ${Number(storeSettings.poDpPercent)}%: ${formatIDR(
                                      decPercent(order.grandTotal, storeSettings.poDpPercent)
                                    )} (Total: ${formatIDR(order.remainingBalance)})`
                                  : `Menunggu Pembayaran · ${formatIDR(order.remainingBalance)}`}
                              </div>
                              {storeSettings.bankAccountInfo && (
                                <div className="space-y-1">
                                  <pre className="whitespace-pre-wrap font-mono text-[11px] text-amber-900 bg-white/80 rounded px-2 py-1 border border-amber-200/70">
                                    {storeSettings.bankAccountInfo}
                                  </pre>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (typeof navigator !== 'undefined' && navigator.clipboard) {
                                        void navigator.clipboard.writeText(
                                          storeSettings.bankAccountInfo || ''
                                        );
                                      }
                                      setCopiedBankId(order.id);
                                      window.setTimeout(() => setCopiedBankId(null), 1800);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-md"
                                  >
                                    {copiedBankId === order.id ? (
                                      <Check className="w-3 h-3 text-emerald-700" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                    {copiedBankId === order.id ? 'Info Rekening Tersalin!' : 'Salin Info Rekening'}
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            Kirim Bukti Bayar via WhatsApp
                          </a>
                        </div>
                      );
                    })()}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Modern Storefront Hero (Compact on Android Phone so products appear fast above the fold) */}
          <section className="relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-slate-900 via-teal-950 to-slate-900 text-white p-4 sm:p-8 lg:p-10 shadow-xl shadow-slate-900/10">
            {/* Subtle ambient glow */}
            <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-teal-500/20 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 -left-16 w-64 h-64 rounded-full bg-emerald-500/15 blur-3xl" />

            <div className="relative grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-8 items-center">
              <div className="lg:col-span-7 space-y-3 sm:space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] sm:text-xs font-medium text-teal-200 backdrop-blur-sm">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  {activeTab === 'PREORDER'
                    ? 'Program Pre-Order Batch Terbatas'
                    : `Stok Real-Time · ${activeBranchesSummary}`}
                </div>
                <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight leading-[1.18] max-w-xl">
                  {activeTab === 'PREORDER'
                    ? `Pre-Order Eksklusif — ${storeSettings.storeName}`
                    : `Belanja Lebih Cepat di ${storeSettings.storeName}`}
                </h1>
                <p className="hidden sm:block text-sm sm:text-base text-slate-300 max-w-lg leading-relaxed">
                  Pilih produk favoritmu, ambil langsung di cabang terdekat atau antar pakai kurir toko. Mudah, transparan, dan bisa konfirmasi langsung lewat WhatsApp.
                </p>

                {/* Integrated Search + Branch Selector + GPS Bar */}
                <div className="bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl p-2 flex flex-col sm:flex-row gap-2 max-w-2xl">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <label htmlFor="storefront-search" className="sr-only">
                      Cari produk berdasarkan nama, kategori, atau SKU
                    </label>
                    <input
                      id="storefront-search"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Cari produk apa hari ini?"
                      className="w-full min-h-[44px] pl-10 pr-4 py-2.5 text-sm bg-white text-slate-900 placeholder:text-slate-400 rounded-xl shadow-xs focus:outline-none focus:ring-2 focus:ring-teal-400"
                    />
                  </div>
                  <div className="flex gap-1.5 sm:w-64">
                    <div className="relative flex-1">
                      <MapPin className="w-4 h-4 text-teal-300 absolute left-3 top-3.5 pointer-events-none" />
                      <label htmlFor="buyer-branch-select" className="sr-only">
                        Pilih cabang toko
                      </label>
                      <select
                        id="buyer-branch-select"
                        value={selectedBranchId}
                        onChange={(e) => {
                          setSelectedBranchId(e.target.value);
                          setGpsCoords(null);
                          setGeoEstimate(null);
                          lastEstimatedKeyRef.current = '';
                        }}
                        className="w-full min-h-[44px] pl-9 pr-3 py-2.5 text-sm bg-slate-900/75 text-white border border-white/15 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-400"
                      >
                        {(activeBranches.length > 0 ? activeBranches : branches).map((b) => (
                          <option key={b.id} value={b.id} className="bg-slate-900 text-white">
                            {b.name} ({b.city})
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      onClick={handleUseMyGps}
                      disabled={gpsBusy}
                      aria-busy={gpsBusy}
                      aria-label="Deteksi cabang terdekat dengan GPS"
                      title="Cari cabang terdekat pakai GPS"
                      className="min-h-[44px] px-3.5 py-2.5 text-xs font-semibold bg-teal-500/20 hover:bg-teal-500/30 text-teal-200 border border-teal-400/30 rounded-xl whitespace-nowrap transition-colors"
                    >
                      {gpsBusy ? 'Mencari...' : 'GPS'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Right Hero Trust Highlights (Horizontal Scrollable Pills on Mobile/Tablet, Stacked on Desktop) */}
              <div className="lg:col-span-5 flex overflow-x-auto no-scrollbar gap-2.5 pb-0.5 lg:grid lg:grid-cols-1 lg:gap-3">
                <div className="min-w-[215px] lg:min-w-0 flex items-start gap-3 p-3 sm:p-3.5 rounded-2xl bg-white/[0.06] border border-white/10 backdrop-blur-sm shrink-0">
                  <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-teal-500/20 text-teal-300 flex items-center justify-center shrink-0">
                    <Truck className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-white truncate">
                      {activeFulfillmentBranch?.name ?? storeSettings.storeName}
                    </div>
                    <div className="text-[11px] sm:text-xs text-slate-300 mt-0.5">
                      Ambil di toko Rp 0 · Kurir &amp; COD
                    </div>
                  </div>
                </div>
                <div className="min-w-[215px] lg:min-w-0 flex items-start gap-3 p-3 sm:p-3.5 rounded-2xl bg-white/[0.06] border border-white/10 backdrop-blur-sm shrink-0">
                  <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs sm:text-sm font-semibold text-white">Ready-Stock &amp; Pre-Order</div>
                    <div className="text-[11px] sm:text-xs text-slate-300 mt-0.5 line-clamp-2">{heroPoSummary.highlight}</div>
                  </div>
                </div>
                <div className="min-w-[215px] lg:min-w-0 flex items-start gap-3 p-3 sm:p-3.5 rounded-2xl bg-white/[0.06] border border-white/10 backdrop-blur-sm shrink-0">
                  <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-amber-500/20 text-amber-300 flex items-center justify-center shrink-0">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-xs sm:text-sm font-semibold text-white">Bayar Praktis &amp; Aman</div>
                    <div className="text-[11px] sm:text-xs text-slate-300 mt-0.5">
                      QRIS, Transfer, COD &amp; Nota WA
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Filter Bar */}
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="no-scrollbar flex flex-nowrap overflow-x-auto pb-1 sm:flex-wrap items-center gap-2 max-w-full">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('ALL')}
                  className={`px-4 py-2 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 ${
                    categoryFilter === 'ALL'
                      ? 'bg-teal-700 text-white shadow-sm shadow-teal-700/25'
                      : 'bg-white border border-slate-200 text-slate-600 hover:border-teal-300 hover:text-teal-800'
                  }`}
                >
                  Semua (
                  {activeTab === 'PREORDER'
                    ? variants.filter((v) => v.isPreorder && v.isActive !== false).length
                    : variants.filter((v) => v.isActive !== false).length}
                  )
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-4 py-2 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 ${
                      categoryFilter === cat
                        ? 'bg-teal-700 text-white shadow-sm shadow-teal-700/25'
                        : 'bg-white border border-slate-200 text-slate-600 hover:border-teal-300 hover:text-teal-800'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                  <span>Urutkan:</span>
                  <select
                    aria-label="Urutkan produk"
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as 'DEFAULT' | 'PRICE_ASC' | 'PRICE_DESC')
                    }
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                  >
                    <option value="DEFAULT">Rekomendasi</option>
                    <option value="PRICE_ASC">Harga Termurah</option>
                    <option value="PRICE_DESC">Harga Termahal</option>
                  </select>
                </label>

                {(storeSettings.enabledPriceTiers.MEMBER ||
                  storeSettings.enabledPriceTiers.WHOLESALE) && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                    <span>Tipe Harga:</span>
                    <select
                      aria-label="Pilih tipe harga"
                      value={priceTier}
                      onChange={(e) => setPriceTier(e.target.value as PriceTierType)}
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
                    >
                      <option value={PriceTierType.RETAIL}>Eceran</option>
                      {storeSettings.enabledPriceTiers.MEMBER && (
                        <option value={PriceTierType.MEMBER}>Member</option>
                      )}
                      {storeSettings.enabledPriceTiers.WHOLESALE && (
                        <option value={PriceTierType.WHOLESALE}>Grosir</option>
                      )}
                    </select>
                  </label>
                )}
              </div>
            </div>

            {/* Clean 3-Column Product Grid */}
            {filteredVariants.length === 0 ? (
              <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center space-y-3">
                {variants.filter((v) => v.isActive !== false).length === 0 ? (
                  <>
                    <Package className="w-10 h-10 text-teal-600 mx-auto" />
                    <div className="text-base font-bold text-slate-900">
                      Katalog {storeSettings.storeName} Sedang Disiapkan
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Produk terbaru akan segera tampil di sini. Hubungi kami langsung lewat WhatsApp untuk pemesanan cepat.
                    </p>
                    {storeSettings.storeWhatsapp && (
                      <a
                        href={`https://wa.me/${normalizeWaPhone(storeSettings.storeWhatsapp)}?text=${encodeURIComponent(`Halo ${storeSettings.storeName}, saya mau tanya produk yang tersedia.`)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Chat WhatsApp Toko
                      </a>
                    )}
                  </>
                ) : activeTab === 'PREORDER' &&
                  !searchQuery.trim() &&
                  categoryFilter === 'ALL' ? (
                  <>
                    <Clock className="w-10 h-10 text-indigo-500 mx-auto" />
                    <div className="text-base font-bold text-slate-900">
                      Belum Ada Produk Pre-Order Aktif
                    </div>
                    <p className="text-xs text-slate-500 max-w-md mx-auto">
                      Saat ini belum ada batch Pre-Order yang dibuka. Lihat produk Ready-Stock yang siap kirim hari ini.
                    </p>
                    <button
                      type="button"
                      onClick={() => onChangeTab('CATALOG')}
                      className="px-4 py-2 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 rounded-xl"
                    >
                      Lihat Katalog Ready-Stock
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-slate-600">
                      {searchQuery.trim()
                        ? `Tidak ada produk yang cocok dengan pencarian “${searchQuery}”.`
                        : 'Tidak ada produk pada kategori yang dipilih.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setCategoryFilter('ALL');
                      }}
                      className="px-4 py-2 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 rounded-xl"
                    >
                      Tampilkan Semua Produk
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-5">
                {filteredVariants.map((variant) => {
                  const branchStock = activeFulfillmentBranch
                    ? stocks.find(
                        (s) => s.branchId === activeFulfillmentBranch.id && s.variantId === variant.id
                      )
                    : undefined;
                  const availableQty = Math.max(
                    0,
                    (branchStock?.physicalQty ?? 0) - (branchStock?.lockedQty ?? 0)
                  );
                  const displayPrice = resolveUnitPrice(
                    variant,
                    1,
                    priceTier,
                    storeSettings.enabledPriceTiers
                  );
                  const poQuotaLeft =
                    (variant.preorderMaxQuota ?? 0) - (variant.preorderReservedQty ?? 0);
                  const qtyInCart =
                    cart.find((c) => c.variantId === variant.id)?.qty ?? 0;
                  const reorderThreshold = branchStock?.reorderPoint ?? 5;
                  const stockStatus = variant.isPreorder
                    ? {
                        label: poQuotaLeft > 0 ? 'Pre-Order' : 'Kuota Penuh',
                        tone:
                          poQuotaLeft > 0
                            ? 'text-indigo-700 bg-indigo-50 border-indigo-200'
                            : 'text-rose-700 bg-rose-50 border-rose-200',
                      }
                    : availableQty <= 0
                      ? {
                          label: 'Habis',
                          tone: 'text-rose-700 bg-rose-50 border-rose-200',
                        }
                      : availableQty <= reorderThreshold
                        ? {
                            label: 'Menipis',
                            tone: 'text-amber-800 bg-amber-50 border-amber-200',
                          }
                        : {
                            label: 'Ready',
                            tone: 'text-emerald-800 bg-emerald-50 border-emerald-200',
                          };

                  const isSoldOut = variant.isPreorder ? poQuotaLeft <= 0 : availableQty <= 0;
                  const altStockBranch =
                    !variant.isPreorder && availableQty <= 0
                      ? activeBranches.find((b) => {
                          if (b.id === activeFulfillmentBranch?.id) return false;
                          const st = stocks.find(
                            (s) => s.branchId === b.id && s.variantId === variant.id
                          );
                          return st && st.physicalQty - st.lockedQty > 0;
                        })
                      : undefined;

                  return (
                    <article
                      key={variant.id}
                      className="group h-full bg-white border border-slate-200/90 hover:border-teal-300/80 hover:shadow-lg hover:shadow-slate-900/5 rounded-2xl p-2.5 sm:p-4 flex flex-col justify-between gap-2.5 sm:gap-4 transition-all duration-200"
                    >
                      <div className="space-y-2.5 sm:space-y-3">
                        <ProductIllustration variant={variant} />

                        <div className="space-y-1">
                          <div className="flex items-start justify-between gap-1.5">
                            <h2 className="text-xs sm:text-sm lg:text-base font-bold text-slate-900 leading-snug line-clamp-2 group-hover:text-teal-800 transition-colors">
                              {variant.productName}
                            </h2>
                            <span
                              className={`shrink-0 inline-flex items-center px-1.5 sm:px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold rounded-full border whitespace-nowrap ${stockStatus.tone}`}
                            >
                              {stockStatus.label}
                            </span>
                          </div>
                          <p className="text-[11px] sm:text-xs text-slate-500 truncate">{variant.variantName}</p>
                        </div>

                        <div className="text-[11px] sm:text-xs text-slate-500 flex flex-wrap items-center justify-between gap-1 bg-slate-50 rounded-lg px-2 py-1.5">
                          {variant.isPreorder ? (
                            <>
                              <span>Kuota <strong className="text-slate-800 font-mono">{Math.max(0, poQuotaLeft)}</strong></span>
                              <span className="font-mono text-[10px] sm:text-[11px] truncate">{variant.preorderEstShipDate || 'Segera'}</span>
                            </>
                          ) : (
                            <>
                              <span>
                                Stok:{' '}
                                <strong className="text-slate-900 font-mono">{availableQty}</strong>
                              </span>
                              {availableQty > 0 ? (
                                <span className="text-emerald-700 font-medium">Siap</span>
                              ) : altStockBranch ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedBranchId(altStockBranch.id);
                                    setGpsCoords(null);
                                    setGeoEstimate(null);
                                    lastEstimatedKeyRef.current = '';
                                  }}
                                  className="text-teal-700 hover:underline font-semibold truncate"
                                >
                                  Di {altStockBranch.city} →
                                </button>
                              ) : (
                                <span className="text-rose-600">Habis</span>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2.5 pt-2.5 border-t border-slate-100">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-baseline justify-between gap-1">
                            <span className="hidden sm:inline text-[11px] font-medium text-slate-500">
                              {priceTier === PriceTierType.MEMBER
                                ? 'Member'
                                : priceTier === PriceTierType.WHOLESALE
                                  ? `Grosir (≥${variant.wholesaleMinQty})`
                                  : 'Harga'}
                            </span>
                            <span className="text-sm sm:text-base lg:text-lg font-extrabold text-teal-900 sm:text-slate-900 font-mono tabular-nums whitespace-nowrap">
                              {formatIDR(displayPrice)}
                            </span>
                          </div>
                          {priceTier === PriceTierType.RETAIL &&
                            storeSettings.enabledPriceTiers.WHOLESALE &&
                            decCompare(variant.wholesalePrice, variant.basePrice) < 0 && (
                              <div className="text-[10px] sm:text-[11px] text-teal-700 font-medium sm:text-right truncate">
                                Grosir ≥{variant.wholesaleMinQty}:{' '}
                                <span className="font-mono font-semibold">
                                  {formatIDR(variant.wholesalePrice)}
                                </span>
                              </div>
                            )}
                        </div>

                        <div className="flex items-center gap-1.5 sm:gap-2">
                          <a
                            href={buildAdminWhatsappHref(variant)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Tanya Admin WhatsApp tentang ${variant.productName}`}
                            title="Tanya lewat WhatsApp"
                            className="inline-flex items-center justify-center w-9 h-9 sm:w-10 sm:h-10 shrink-0 text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl transition-colors"
                          >
                            <MessageSquare className="w-4 h-4" />
                          </a>
                          {qtyInCart > 0 ? (
                            <div className="flex-1 flex items-center justify-between h-9 sm:h-10 px-1 bg-teal-50 border border-teal-300 rounded-xl">
                              <button
                                type="button"
                                onClick={() => handleUpdateQty(variant.id, -1)}
                                aria-label={`Kurangi ${variant.productName}`}
                                className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-white text-teal-900 font-bold hover:bg-teal-100 transition-colors shadow-2xs"
                              >
                                −
                              </button>
                              <span className="text-xs sm:text-sm font-bold font-mono tabular-nums text-teal-950">
                                {qtyInCart}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleUpdateQty(variant.id, 1)}
                                disabled={qtyInCart >= getMaxAllowedQty(variant.id)}
                                aria-label={`Tambah ${variant.productName}`}
                                className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-teal-700 text-white font-bold hover:bg-teal-800 disabled:opacity-40 transition-colors shadow-2xs"
                              >
                                +
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isSoldOut}
                              onClick={() => handleAddToCart(variant.id)}
                              aria-label={`Tambah ${variant.productName} ke keranjang`}
                              className="flex-1 inline-flex items-center justify-center gap-1 h-9 sm:h-10 px-2.5 sm:px-3 text-[11px] sm:text-xs font-semibold text-white bg-gradient-to-r from-teal-700 to-emerald-600 hover:from-teal-800 hover:to-emerald-700 disabled:from-slate-300 disabled:to-slate-300 disabled:text-slate-500 rounded-xl shadow-xs transition-all whitespace-nowrap"
                            >
                              <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                              <span>
                                {isSoldOut
                                  ? 'Habis'
                                  : variant.isPreorder
                                    ? 'Pre-Order'
                                    : 'Tambah'}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Floating Quick Cart Pill Bar (Docked cleanly above Android Bottom Nav on < md) */}
      {totalCartItems > 0 && !cartOpen && (
        <div className="fixed bottom-[calc(68px+env(safe-area-inset-bottom))] md:bottom-6 left-3 right-3 sm:left-auto sm:right-6 z-30">
          <button
            type="button"
            onClick={() => onCartOpenChange(true)}
            className="w-full sm:w-auto inline-flex items-center justify-between gap-4 px-4 sm:px-5 py-3 min-h-[50px] text-sm font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-600 hover:from-teal-800 hover:to-emerald-700 rounded-2xl sm:rounded-full shadow-xl shadow-teal-900/25 transition-all"
          >
            <span className="inline-flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center text-xs font-extrabold tabular-nums">
                {totalCartItems}
              </span>
              <span>Lihat Keranjang</span>
            </span>
            <span className="inline-flex items-center gap-2 font-mono tabular-nums">
              <span>{formatIDR(totals.grandTotal)}</span>
              <span className="text-xs font-sans font-semibold bg-white/20 px-2.5 py-0.5 rounded-full">
                Checkout →
              </span>
            </span>
          </button>
        </div>
      )}

      {/* Simple Slide-Over Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cart-drawer-title"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => onCartOpenChange(false)}
          />
          <form
            onSubmit={handleCheckout}
            className="relative z-10 w-full max-w-md bg-white h-[100dvh] flex flex-col shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-teal-700" />
                <h2 id="cart-drawer-title" className="text-base font-semibold text-slate-900">
                  Keranjang Belanja ({totalCartItems})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onCartOpenChange(false)}
                aria-label="Tutup keranjang belanja"
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded-md"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {!customerUser && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-600">
                    Masuk dengan Email untuk isi otomatis &amp; simpan riwayat pesanan.
                  </span>
                  <button
                    type="button"
                    onClick={onCustomerGmailSignIn}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-md whitespace-nowrap"
                  >
                    Masuk
                  </button>
                </div>
              )}

              {cartDetails.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-sm text-slate-500">Keranjang belanja Anda masih kosong.</p>
                  <button
                    type="button"
                    onClick={() => onCartOpenChange(false)}
                    className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                  >
                    Pilih Produk
                  </button>
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    {cartDetails.map((item) => {
                      const itemCap = getMaxAllowedQty(item.variantId);
                      return (
                      <div
                        key={item.variantId}
                        className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900 truncate">
                            {item.variant.productName}
                          </div>
                          <div className="text-xs text-slate-500 font-mono">
                            {formatIDR(item.unitPrice)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleUpdateQty(item.variantId, -1)}
                            aria-label={`Kurangi jumlah ${item.variant.productName}`}
                            className="min-w-[36px] min-h-[36px] border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 font-semibold"
                          >
                            −
                          </button>
                          <span className="w-7 text-center font-mono tabular-nums text-xs font-semibold">
                            {item.qty}
                          </span>
                          <button
                            type="button"
                            disabled={item.qty >= itemCap}
                            onClick={() => handleUpdateQty(item.variantId, 1)}
                            aria-label={`Tambah jumlah ${item.variant.productName}`}
                            className="min-w-[36px] min-h-[36px] border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40 font-semibold"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdateQty(item.variantId, -item.qty)}
                            aria-label={`Hapus ${item.variant.productName}`}
                            className="p-2 text-slate-400 hover:text-red-600 rounded-lg"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                    })}
                  </div>

                  {/* Buyer Details -> Address & Live Distance -> Delivery Method -> Payment */}
                  <div className="space-y-3.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="checkout-name" className="block text-xs font-medium text-slate-700 mb-1">
                          Nama Penerima
                        </label>
                        <input
                          id="checkout-name"
                          type="text"
                          required
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Nama lengkap Anda"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label htmlFor="checkout-wa" className="block text-xs font-medium text-slate-700 mb-1">
                          Nomor WhatsApp
                        </label>
                        <input
                          id="checkout-wa"
                          type="text"
                          required
                          value={customerWhatsapp}
                          onChange={(e) => setCustomerWhatsapp(e.target.value)}
                          placeholder="081234567890"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                    </div>

                    {/* Step 1: Alamat / Lokasi Ketemuan & Estimasi Jarak Otomatis SEBELUM Pilih Pengiriman */}
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor="checkout-address"
                          className="text-xs font-semibold text-slate-800"
                        >
                          {deliveryMethod === 'COD'
                            ? 'Lokasi Ketemuan COD'
                            : deliveryMethod === 'PICKUP'
                              ? 'Alamat (Opsional — Ambil di Toko)'
                              : 'Alamat Pengiriman'}
                        </label>
                        {deliveryMethod === 'STORE_COURIER' && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={gpsBusy || geoLoading}
                              onClick={handleUseMyGps}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-teal-800 bg-white hover:bg-teal-50 border border-teal-200 rounded-md disabled:opacity-50"
                            >
                              <LocateFixed className="w-3 h-3" />
                              {gpsBusy ? 'Mencari GPS...' : 'Pakai GPS'}
                            </button>
                            <button
                              type="button"
                              disabled={geoLoading || shippingAddress.trim().length < 3}
                              onClick={() => void estimateDistanceFromAddress(shippingAddress)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-50"
                            >
                              {geoLoading ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <MapPin className="w-3 h-3" />
                              )}
                              {geoLoading ? 'Menghitung...' : 'Hitung Jarak'}
                            </button>
                          </div>
                        )}
                      </div>

                      <textarea
                        id="checkout-address"
                        rows={2}
                        required={deliveryMethod !== 'PICKUP'}
                        value={shippingAddress}
                        onChange={(e) => {
                          setShippingAddress(e.target.value);
                          setGeoError(null);
                        }}
                        placeholder={
                          deliveryMethod === 'COD'
                            ? `Contoh: Depan minimarket / alun-alun / titik ketemuan di ${activeFulfillmentBranch?.city ?? 'kota Anda'}...`
                            : `Contoh: Jl. Sudirman No. 15, Kec. ..., ${activeFulfillmentBranch?.city ?? 'kota Anda'}`
                        }
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />

                      {/* Live Distance Result & Branch Info */}
                      <div className="text-[11px] text-slate-600 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span>
                            Cabang pengirim:{' '}
                            <strong className="text-slate-900">{activeFulfillmentBranch?.name ?? storeSettings.storeName}</strong>{' '}
                            {activeFulfillmentBranch?.city ? `(${activeFulfillmentBranch.city})` : ''}
                          </span>
                          {deliveryMethod === 'STORE_COURIER' && (
                            <button
                              type="button"
                              onClick={() => setShowManualDistance((prev) => !prev)}
                              className="text-teal-700 hover:underline font-medium"
                            >
                              {showManualDistance ? 'Sembunyikan input manual' : 'Ubah jarak manual'}
                            </button>
                          )}
                        </div>

                        {deliveryMethod === 'COD' && (
                          <p className="text-[11px] text-teal-800 bg-teal-50/70 border border-teal-200 rounded-lg px-2.5 py-1.5">
                            COD dilakukan dengan <strong>ketemuan / bayar di tempat</strong> (gratis ongkir). Tulis lokasi ketemuan &amp; konfirmasi waktu lewat WhatsApp setelah pesan.
                          </p>
                        )}

                        {deliveryMethod === 'STORE_COURIER' && geoEstimate && !showManualDistance && (
                          <div className="bg-teal-50/80 border border-teal-200 rounded-lg px-2.5 py-2 text-teal-950 space-y-1">
                            <div className="flex items-center justify-between gap-2 font-semibold">
                              <span>
                                Jarak terdeteksi: <span className="font-mono">{geoEstimate.distanceKm} km</span>
                                {geoEstimate.durationMinutes
                                  ? ` (~${geoEstimate.durationMinutes} mnt)`
                                  : ''}
                              </span>
                              <span className="text-[10px] font-medium px-1.5 py-0.5 bg-white border border-teal-200 rounded text-teal-800">
                                {geoEstimate.source === 'OSRM_ROAD'
                                  ? 'Rute Jalan'
                                  : geoEstimate.via === 'GPS'
                                    ? 'GPS'
                                    : 'Peta'}
                              </span>
                            </div>
                            <p className="text-[10px] text-teal-800 line-clamp-2">
                              Titik peta: {geoEstimate.matchedAddress}
                            </p>
                            {geoEstimate.nearestBranchId &&
                              geoEstimate.nearestBranchId !== activeFulfillmentBranch?.id &&
                              geoEstimate.nearestBranchName && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextId = geoEstimate.nearestBranchId!;
                                    setSelectedBranchId(nextId);
                                    void estimateDistanceFromAddress(shippingAddress, nextId);
                                  }}
                                  className="text-[11px] font-semibold text-teal-800 underline hover:text-teal-950"
                                >
                                  Pindah ke cabang lebih dekat: {geoEstimate.nearestBranchName} →
                                </button>
                              )}
                          </div>
                        )}

                        {deliveryMethod === 'STORE_COURIER' && geoError && (
                          <div className="bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 text-amber-900">
                            {geoError}
                          </div>
                        )}

                        {deliveryMethod === 'STORE_COURIER' && !geoEstimate && !geoLoading && !showManualDistance && (
                          <p className="text-[11px] text-slate-500">
                            Ketik alamat lengkap (jalan, kecamatan, kota) atau klik <strong>Pakai GPS</strong> untuk menghitung jarak &amp; ongkir kurir otomatis.
                          </p>
                        )}

                        {deliveryMethod === 'STORE_COURIER' && showManualDistance && (
                          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200">
                            <label htmlFor="checkout-distance-km" className="text-[11px] text-slate-700">
                              Perkiraan jarak manual ke cabang (km):
                            </label>
                            <input
                              id="checkout-distance-km"
                              type="number"
                              step="0.5"
                              min="0"
                              max="100"
                              value={manualDistanceKm}
                              onChange={(e) => setManualDistanceKm(e.target.value)}
                              className="w-20 px-2 py-1 text-xs bg-white border border-slate-300 rounded font-mono text-right"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Step 2: Pilih Metode Pengiriman */}
                    <div>
                      <div className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Pilih Metode Pengiriman
                      </div>
                      <div className="grid grid-cols-1 gap-2">
                        <button
                          type="button"
                          onClick={() => setDeliveryMethod('PICKUP')}
                          className={`flex items-center justify-between px-3 py-2.5 text-left rounded-xl border transition-all ${
                            deliveryMethod === 'PICKUP'
                              ? 'bg-teal-50 border-teal-600 text-teal-950 ring-1 ring-teal-600/20'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          <span className="text-xs font-semibold">Ambil di Toko (Pickup)</span>
                          <span className="text-xs font-bold font-mono text-emerald-700">Gratis</span>
                        </button>
                        {codEnabled && (
                          <button
                            type="button"
                            onClick={() => setDeliveryMethod('COD')}
                            className={`flex items-center justify-between px-3 py-2.5 text-left rounded-xl border transition-all ${
                              deliveryMethod === 'COD'
                                ? 'bg-teal-50 border-teal-600 text-teal-950 ring-1 ring-teal-600/20'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <div>
                              <span className="text-xs font-semibold block">
                                COD / Ketemuan (Bayar di Tempat)
                              </span>
                              <span className="text-[10px] text-slate-500">
                                Janjian ketemuan &amp; bayar langsung saat barang diterima
                              </span>
                            </div>
                            <span className="text-xs font-bold font-mono text-emerald-700 shrink-0">
                              Gratis
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeliveryMethod('STORE_COURIER')}
                          className={`flex items-center justify-between px-3 py-2.5 text-left rounded-xl border transition-all ${
                            deliveryMethod === 'STORE_COURIER'
                              ? 'bg-teal-50 border-teal-600 text-teal-950 ring-1 ring-teal-600/20'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          <div>
                            <span className="text-xs font-semibold block">
                              Antar Kurir Toko
                              {hasResolvedCourierDistance ? ` (${courierDistanceKm} km)` : ''}
                            </span>
                            {!hasResolvedCourierDistance && (
                              <span className="text-[10px] text-slate-500">
                                Isi alamat di atas untuk hitung jarak otomatis
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-bold font-mono shrink-0">
                            {hasResolvedCourierDistance
                              ? formatIDR(
                                  calculateUmkmShippingFee(
                                    'STORE_COURIER',
                                    courierDistanceKm,
                                    storeSettings
                                  ).cost
                                )
                              : `Mulai ${formatIDR(storeSettings.minShippingFee)}`}
                          </span>
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1.5">{umkmShipping.shippingNote}</p>
                    </div>

                    {isPurePreorderCart && deliveryMethod !== 'COD' && (
                      <div>
                        <div className="text-xs font-medium text-slate-700 mb-1.5">
                          Pembayaran Pre-Order
                        </div>
                        {effectivePoConfig.policy === 'FULL_ONLY' ? (
                          <div className="px-3 py-2 text-xs font-medium rounded-lg border bg-teal-50 border-teal-700 text-teal-900">
                            Wajib Lunas 100% (sesuai kebijakan Pre-Order toko)
                          </div>
                        ) : effectivePoConfig.policy === 'DP_ONLY' ? (
                          <div className="px-3 py-2 text-xs font-medium rounded-lg border bg-teal-50 border-teal-700 text-teal-900">
                            DP {Number(effectivePoConfig.dpPercent)}% Sekarang (Pelunasan saat barang siap kirim)
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setPoPaymentOption(PreOrderPaymentOption.DOWN_PAYMENT)}
                              className={`px-3 py-2 text-xs font-medium rounded-lg border ${
                                effectivePoOption === PreOrderPaymentOption.DOWN_PAYMENT
                                  ? 'bg-teal-50 border-teal-700 text-teal-900'
                                  : 'bg-white border-slate-300 text-slate-700'
                              }`}
                            >
                              DP {Number(effectivePoConfig.dpPercent)}%
                            </button>
                            <button
                              type="button"
                              onClick={() => setPoPaymentOption(PreOrderPaymentOption.FULL_PAYMENT)}
                              className={`px-3 py-2 text-xs font-medium rounded-lg border ${
                                effectivePoOption === PreOrderPaymentOption.FULL_PAYMENT
                                  ? 'bg-teal-50 border-teal-700 text-teal-900'
                                  : 'bg-white border-slate-300 text-slate-700'
                              }`}
                            >
                              Lunas 100%
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {deliveryMethod !== 'COD' && (
                      <div>
                        <label htmlFor="checkout-payment" className="block text-xs font-medium text-slate-700 mb-1">
                          Metode Pembayaran
                        </label>
                        {availableOnlinePayments.length === 0 ? (
                          <div className="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg">
                            Pembayaran non-tunai belum diaktifkan toko. Pilih COD / Ketemuan atau hubungi admin via WhatsApp.
                          </div>
                        ) : (
                          <select
                            id="checkout-payment"
                            value={paymentMethod}
                            onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                          >
                            {availableOnlinePayments.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}

                    {/* Voucher / Kode Promo */}
                    <div className="bg-teal-50/50 border border-teal-200/80 rounded-xl p-3 space-y-2">
                      <label
                        htmlFor="checkout-voucher"
                        className="flex items-center gap-1.5 text-xs font-semibold text-teal-900"
                      >
                        <Tag className="w-3.5 h-3.5" />
                        Punya Kode Promo / Voucher? (Opsional)
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="checkout-voucher"
                          type="text"
                          value={voucherCodeInput}
                          onChange={(e) => setVoucherCodeInput(e.target.value.toUpperCase())}
                          placeholder="Ketik kode promo, mis: HEMAT10"
                          className="flex-1 px-3 py-2 text-xs font-mono uppercase bg-white border border-slate-300 rounded-lg"
                        />
                        {voucherCodeInput && (
                          <button
                            type="button"
                            onClick={() => setVoucherCodeInput('')}
                            className="px-2.5 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                          >
                            Hapus
                          </button>
                        )}
                      </div>
                      {activeStoreVouchers.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {activeStoreVouchers.slice(0, 4).map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => setVoucherCodeInput(v.code)}
                              className={`px-2 py-1 text-[11px] font-mono font-semibold rounded-md border transition-colors ${
                                voucherCodeInput.toUpperCase() === v.code
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white text-teal-800 border-teal-200 hover:bg-teal-100'
                              }`}
                            >
                              {v.code} · {v.discountType === 'PERCENT' ? `${Number(v.discountValue)}%` : formatIDR(v.discountValue)}
                            </button>
                          ))}
                        </div>
                      )}
                      {voucherEvaluation.applied && (
                        <div className="text-[11px] font-semibold text-emerald-700">
                          Promo {voucherEvaluation.applied.code} aktif! Hemat {formatIDR(voucherEvaluation.discountAmount)}.
                        </div>
                      )}
                      {voucherEvaluation.error && (
                        <div className="text-[11px] text-amber-800">{voucherEvaluation.error}</div>
                      )}
                    </div>

                    <div>
                      <label htmlFor="checkout-note" className="block text-xs font-medium text-slate-700 mb-1">
                        Catatan (Opsional)
                      </label>
                      <input
                        id="checkout-note"
                        type="text"
                        value={buyerNote}
                        onChange={(e) => setBuyerNote(e.target.value)}
                        placeholder="Contoh: bubble wrap tebal"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {cartDetails.length > 0 && (
              <div className="p-4 sm:p-5 pb-[max(1.125rem,env(safe-area-inset-bottom))] border-t border-slate-200 bg-slate-50 space-y-3 shrink-0">
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatIDR(totals.itemsSubtotal)}</span>
                  </div>
                  {decCompare(totals.discountTotal, '0.00') > 0 && (
                    <div className="flex justify-between text-emerald-700 font-medium">
                      <span>Promo ({voucherEvaluation.applied?.code})</span>
                      <span className="font-mono tabular-nums">-{formatIDR(totals.discountTotal)}</span>
                    </div>
                  )}
                  {storeSettings.taxEnabled && (
                    <div className="flex justify-between text-slate-600">
                      <span>
                        {storeSettings.taxName} ({storeSettings.taxRatePercent}%)
                      </span>
                      <span className="font-mono tabular-nums">{formatIDR(totals.taxTotal)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600">
                    <span>Ongkos Kirim ({umkmShipping.courierLabel})</span>
                    <span className="font-mono tabular-nums">{formatIDR(totals.shippingCost)}</span>
                  </div>
                  <div className="flex justify-between text-base font-bold text-slate-900 pt-1.5 border-t border-slate-200">
                    <span>
                      {deliveryMethod === 'COD'
                        ? 'Total COD (Bayar di Tempat)'
                        : totals.remainingBalance !== '0.00'
                          ? 'Bayar DP Sekarang'
                          : 'Total Bayar'}
                    </span>
                    <span className="font-mono tabular-nums text-teal-800">
                      {formatIDR(deliveryMethod === 'COD' ? totals.grandTotal : totals.paidAmount)}
                    </span>
                  </div>
                </div>

                {formError && <p className="text-xs text-red-700">{formError}</p>}

                <button
                  type="submit"
                  disabled={
                    submittingCheckout ||
                    (deliveryMethod !== 'COD' && availableOnlinePayments.length === 0)
                  }
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors"
                >
                  {submittingCheckout ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <PackageCheck className="w-4 h-4" />
                  )}
                  {submittingCheckout
                    ? 'Memproses Pesanan...'
                    : deliveryMethod === 'COD'
                      ? 'Buat Pesanan COD'
                      : storeSettings.onlinePaymentVerification === 'MANUAL_PENDING'
                        ? 'Buat Pesanan & Lihat Instruksi Bayar'
                        : 'Bayar Sekarang'}
                </button>
              </div>
            )}
          </form>
        </div>
      )}

      {/* Printable Nota A4 / Struk Thermal 58mm */}
      <OrderReceiptModal
        order={receiptOrder}
        storeSettings={storeSettings}
        onClose={() => setReceiptOrder(null)}
      />
    </div>
  );
}
