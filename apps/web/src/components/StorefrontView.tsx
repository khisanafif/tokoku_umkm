import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Coffee,
  Gauge,
  Loader2,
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
  ProductVariantItem,
  StoreSettings,
} from '@tokoku/shared/types';
import { OrderReceiptModal } from './OrderReceiptModal';
import { apiUrl } from '../lib/apiClient';
import { normalizeWaPhone } from '../lib/imageUpload';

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
  storeSettings?: StoreSettings;
  activeTab: StorefrontTab;
  onChangeTab: (tab: StorefrontTab) => void;
  cartOpen: boolean;
  onCartOpenChange: (open: boolean) => void;
  onCartCountChange?: (count: number) => void;
  customerUser: { displayName: string | null; email: string | null } | null;
  onCustomerGmailSignIn: () => void;
  onCompleteOrder: (order: OrderItemRecord) => void;
  onSubmitCheckout?: (payload: StorefrontCheckoutPayload) => Promise<OrderItemRecord>;
}

const BUYER_LOCATIONS = [
  { id: 'loc-jks', label: 'Jakarta Selatan', detail: 'Kebayoran Baru', lat: -6.2442, lon: 106.8006 },
  { id: 'loc-bdg', label: 'Bandung Kota', detail: 'Cihampelas', lat: -6.8938, lon: 107.6054 },
  { id: 'loc-sby', label: 'Surabaya Barat', detail: 'Citraland', lat: -7.2892, lon: 112.6561 },
];

function ProductIllustration({ variant }: { variant: ProductVariantItem }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [variant.imageUrl]);

  const cat = variant.category.toLowerCase();
  const hasValidImage = Boolean(variant.imageUrl && variant.imageUrl.trim() && !imgFailed);

  return (
    <div className="relative h-44 w-full rounded-lg bg-gradient-to-br from-slate-50 via-slate-100/80 to-slate-100 border border-slate-200/70 flex items-center justify-center overflow-hidden group-hover:border-slate-300 transition-colors">
      {hasValidImage ? (
        <img
          src={variant.imageUrl}
          alt={variant.productName}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <div
          className="w-20 h-20 rounded-2xl flex items-center justify-center shadow-sm ring-4 ring-white/80 transition-transform duration-200 group-hover:-translate-y-0.5"
          style={{ backgroundColor: variant.accentHex }}
        >
          {cat.includes('biji') ? (
            <Coffee className="w-9 h-9 text-white" />
          ) : cat.includes('aksesoris') ? (
            <Scale className="w-9 h-9 text-white" />
          ) : cat.includes('mesin') || cat.includes('pre-order') ? (
            <Gauge className="w-9 h-9 text-white" />
          ) : cat.includes('seduh') ? (
            <Sparkles className="w-9 h-9 text-white" />
          ) : (
            <Package className="w-9 h-9 text-white" />
          )}
        </div>
      )}
      <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-white/90 backdrop-blur-xs text-[11px] font-medium text-slate-700">
        {variant.category}
      </div>
      <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-white/90 backdrop-blur-xs text-[11px] font-mono text-slate-600">
        {variant.isPreorder ? 'Pre-Order' : 'Ready'}
      </div>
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

export function StorefrontView({
  branches,
  variants,
  stocks,
  orders,
  storeSettings = DEFAULT_STORE_SETTINGS,
  activeTab,
  onChangeTab,
  cartOpen,
  onCartOpenChange,
  onCartCountChange,
  customerUser,
  onCustomerGmailSignIn,
  onCompleteOrder,
  onSubmitCheckout,
}: StorefrontViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [priceTier, setPriceTier] = useState<PriceTierType>(PriceTierType.RETAIL);
  const activeBranches = useMemo(() => branches.filter((b) => b.isActive), [branches]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    () => branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? ''
  );
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lon: number; label: string } | null>(
    null
  );
  const [gpsBusy, setGpsBusy] = useState(false);
  const [manualDistanceKm, setManualDistanceKm] = useState<string>('3');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerWhatsapp, setCustomerWhatsapp] = useState('');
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
  const [formError, setFormError] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<OrderItemRecord | null>(null);

  useEffect(() => {
    if (customerUser?.displayName && !customerName) {
      setCustomerName(customerUser.displayName);
    }
  }, [customerUser, customerName]);

  const totalCartItems = useMemo(
    () => cart.reduce((acc, item) => acc + item.qty, 0),
    [cart]
  );

  useEffect(() => {
    onCartCountChange?.(totalCartItems);
    if (totalCartItems === 0) {
      setCartIdempotencyKey(createCartIdempotencyKey());
    }
  }, [totalCartItems, onCartCountChange]);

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

  const availableOnlinePayments = useMemo(() => {
    const options = [
      { value: PaymentMethod.QRIS, label: 'QRIS' },
      { value: PaymentMethod.VIRTUAL_ACCOUNT, label: 'Virtual Account Bank' },
      { value: PaymentMethod.E_WALLET, label: 'E-Wallet (GoPay / OVO / DANA)' },
      { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank' },
    ];
    const filtered = options.filter((opt) => isPaymentMethodEnabled(opt.value, storeSettings));
    return filtered.length > 0 ? filtered : [options[0]];
  }, [storeSettings]);

  const codEnabled = isPaymentMethodEnabled(PaymentMethod.COD, storeSettings);

  useEffect(() => {
    if (!availableOnlinePayments.some((m) => m.value === paymentMethod)) {
      setPaymentMethod(availableOnlinePayments[0].value);
    }
  }, [availableOnlinePayments, paymentMethod]);

  useEffect(() => {
    if (deliveryMethod === 'COD' && !codEnabled) {
      setDeliveryMethod('STORE_COURIER');
    }
  }, [deliveryMethod, codEnabled]);

  useEffect(() => {
    const list = activeBranches.length > 0 ? activeBranches : branches;
    if (list.length > 0 && !list.some((b) => b.id === selectedBranchId)) {
      setSelectedBranchId(list[0].id);
    }
  }, [activeBranches, branches, selectedBranchId]);

  const handleUseMyGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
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
        if (nearest) {
          setSelectedBranchId(nearest.branch.id);
          setManualDistanceKm(String(Math.max(1, Math.round(nearest.distanceKm))));
        }
        setGpsBusy(false);
      },
      () => {
        setGpsBusy(false);
      },
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  const categories = useMemo(() => {
    const base =
      activeTab === 'PREORDER'
        ? variants.filter((v) => v.isPreorder && v.isActive !== false)
        : variants.filter((v) => v.isActive !== false);
    return Array.from(new Set(base.map((v) => v.category)));
  }, [variants, activeTab]);

  const filteredVariants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return variants.filter((v) => {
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
  }, [variants, activeTab, categoryFilter, searchQuery]);

  const cartDetails = useMemo(() => {
    return cart
      .map((c) => {
        const variant = variants.find((v) => v.id === c.variantId);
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

  const activeDistanceKm =
    deliveryMethod === 'PICKUP'
      ? 0
      : gpsCoords
        ? (routedCandidate?.distanceKm ?? 3)
        : Math.max(0, Number(manualDistanceKm) || 0);

  const umkmShipping = useMemo(() => {
    return calculateUmkmShippingFee(deliveryMethod, activeDistanceKm, storeSettings);
  }, [deliveryMethod, activeDistanceKm, storeSettings]);

  const hasReadyInCart = cartDetails.some((c) => !c.variant.isPreorder);
  const isPurePreorderCart = hasPreorderInCart && !hasReadyInCart;

  const effectivePoConfig = useMemo(() => {
    const firstPo = cartDetails.find((c) => c.variant.isPreorder)?.variant;
    return resolveEffectivePoPolicy(firstPo, storeSettings);
  }, [cartDetails, storeSettings]);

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
    const itemsSubtotal = decSum(cartDetails.map((c) => c.lineSubtotal));
    const taxTotal = calculateOptionalTax(itemsSubtotal, storeSettings);
    const shippingCost = cartDetails.length > 0 ? umkmShipping.cost : '0.00';
    const grandTotal = decAdd(decAdd(itemsSubtotal, taxTotal), shippingCost);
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
      taxTotal,
      shippingCost,
      grandTotal,
      paidAmount,
      remainingBalance,
      gatewayFee,
    };
  }, [
    cartDetails,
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
      const data = await res.json();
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
    const cleanNumber = (activeFulfillmentBranch?.whatsappOfficialNo || '').replace(/[^\d]/g, '');
    const msg = `Halo Admin ${activeFulfillmentBranch?.name ?? storeSettings.storeName}, saya ingin bertanya mengenai produk ${variant.productName} (${variant.variantName} · SKU: ${variant.sku}).`;
    return `https://wa.me/${cleanNumber}?text=${encodeURIComponent(msg)}`;
  };

  const handleAddToCart = (variantId: string) => {
    setFormError(null);
    setCart((prev) => {
      const existing = prev.find((i) => i.variantId === variantId);
      if (existing) {
        return prev.map((i) => (i.variantId === variantId ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, { variantId, qty: 1, tierType: priceTier }];
    });
  };

  const handleUpdateQty = (variantId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((i) => (i.variantId === variantId ? { ...i, qty: i.qty + delta } : i))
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
    const finalName = customerName.trim() || customerUser?.displayName || '';
    if (!finalName || !customerWhatsapp.trim()) {
      setFormError('Nama lengkap dan nomor WhatsApp wajib diisi.');
      return;
    }
    if (deliveryMethod !== 'PICKUP' && !shippingAddress.trim()) {
      setFormError('Alamat pengiriman lengkap wajib diisi untuk opsi antar / COD.');
      return;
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
      distanceKm: activeDistanceKm,
      shippingNote: umkmShipping.shippingNote,
      paymentMethod: deliveryMethod === 'COD' ? PaymentMethod.COD : paymentMethod,
      preorderPaymentOption: isPurePreorderCart ? effectivePoOption : undefined,
      items: cartDetails.map((c) => ({
        variantId: c.variantId,
        qty: c.qty,
        tierType: priceTier,
      })),
    };

    setSubmittingCheckout(true);
    try {
      let createdOrder: OrderItemRecord;
      if (onSubmitCheckout) {
        createdOrder = await onSubmitCheckout(payload);
      } else {
        const res = await fetch(apiUrl('/api/orders/checkout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Gagal memproses checkout.');
        }
        createdOrder = data.order as OrderItemRecord;
        onCompleteOrder(createdOrder);
      }

      setSessionOrderIds((prev) => [createdOrder.id, ...prev]);
      setCart([]);
      setCartIdempotencyKey(createCartIdempotencyKey());
      setBuyerNote('');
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
                  <div className="font-semibold">
                    Pesanan {checkoutFeedback.orderCode} berhasil dibuat!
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
                    <div className="font-semibold text-slate-900">
                      Instruksi Pembayaran ({formatIDR(checkoutFeedback.remainingBalance)})
                    </div>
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
                  : 'Pantau status pesanan Anda atau masuk dengan Gmail agar tersimpan otomatis.'}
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
                  ? 'Belum ada pesanan yang terhubung dengan akun Gmail Anda.'
                  : 'Masuk dengan Gmail atau lacak menggunakan Kode Pesanan & Nomor WhatsApp Anda di atas.'}
              </p>
              <div className="flex items-center justify-center gap-2">
                {!customerUser && (
                  <button
                    type="button"
                    onClick={onCustomerGmailSignIn}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                  >
                    Masuk Gmail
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
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Clean Editorial Storefront Hero */}
          <section className="rounded-2xl bg-slate-900 text-white p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-5">
              <div className="text-xs font-medium text-teal-300 tracking-wide">
                {activeTab === 'PREORDER'
                  ? 'Program Pre-Order Batch Terbatas'
                  : 'Pengiriman Cepat dari Cabang Terdekat'}
              </div>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight leading-tight max-w-xl">
                {activeTab === 'PREORDER'
                  ? `Pre-Order Eksklusif — ${storeSettings.storeName}`
                  : `Belanja Online Mudah di ${storeSettings.storeName}`}
              </h1>
              <p className="text-sm text-slate-300 max-w-lg leading-relaxed">
                Stok real-time dari {activeBranchesSummary}. Pesan Ready-Stock untuk ambil di toko/antar hari ini atau {heroPoSummary.sentence}.
              </p>

              {/* Inline Search + Dynamic Branch Selector + Optional GPS */}
              <div className="flex flex-col sm:flex-row gap-2.5 max-w-xl pt-1">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <label htmlFor="storefront-search" className="sr-only">
                    Cari produk berdasarkan nama, kategori, atau SKU
                  </label>
                  <input
                    id="storefront-search"
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari nama produk, kategori, atau SKU..."
                    className="w-full pl-10 pr-4 py-2.5 text-sm bg-white text-slate-900 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div className="flex gap-1.5 sm:w-64">
                  <div className="relative flex-1">
                    <MapPin className="w-4 h-4 text-teal-400 absolute left-3 top-3 pointer-events-none" />
                    <label htmlFor="buyer-branch-select" className="sr-only">
                      Pilih cabang toko
                    </label>
                    <select
                      id="buyer-branch-select"
                      value={selectedBranchId}
                      onChange={(e) => {
                        setSelectedBranchId(e.target.value);
                        setGpsCoords(null);
                      }}
                      className="w-full pl-9 pr-3 py-2.5 text-sm bg-slate-800 text-white border border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
                    >
                      {(activeBranches.length > 0 ? activeBranches : branches).map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.city})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={handleUseMyGps}
                    disabled={gpsBusy}
                    title="Cari cabang terdekat pakai GPS"
                    className="px-2.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-teal-300 border border-slate-700 rounded-lg whitespace-nowrap"
                  >
                    {gpsBusy ? '...' : 'GPS'}
                  </button>
                </div>
              </div>
            </div>

            {/* Right Hero Highlight Panel */}
            <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-3 border-t lg:border-t-0 lg:border-l border-slate-800 pt-6 lg:pt-0 lg:pl-8">
              <div className="flex items-start gap-3">
                <Truck className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-white">
                    {activeFulfillmentBranch.name}
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    Cabang terdekat ({routedCandidate?.distanceKm ?? 0} km) · Ongkir otomatis lebih hemat
                  </div>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-white">Ready-Stock &amp; Pre-Order</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {heroPoSummary.highlight}
                  </div>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Sparkles className="w-5 h-5 text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-white">Harga Member &amp; Grosir</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    Potongan otomatis untuk akun member dan pembelian kedai
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Filter Bar */}
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-nowrap overflow-x-auto pb-1 sm:flex-wrap items-center gap-1.5 max-w-full">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('ALL')}
                  className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === 'ALL'
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Semua ({activeTab === 'PREORDER' ? variants.filter((v) => v.isPreorder).length : variants.length})
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                      categoryFilter === cat
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {(storeSettings.enabledPriceTiers.MEMBER ||
                storeSettings.enabledPriceTiers.WHOLESALE) && (
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-600">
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
                </div>
              )}
            </div>

            {/* Clean 3-Column Product Grid */}
            {filteredVariants.length === 0 ? (
              <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center space-y-3">
                <p className="text-sm text-slate-600">
                  Tidak ada produk yang cocok dengan pencarian &ldquo;{searchQuery}&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setCategoryFilter('ALL');
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Tampilkan Semua Produk
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredVariants.map((variant) => {
                  const branchStock = stocks.find(
                    (s) => s.branchId === activeFulfillmentBranch.id && s.variantId === variant.id
                  );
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
                          label: 'Stok Habis',
                          tone: 'text-rose-700 bg-rose-50 border-rose-200',
                        }
                      : availableQty <= reorderThreshold
                        ? {
                            label: 'Stok Menipis',
                            tone: 'text-amber-800 bg-amber-50 border-amber-200',
                          }
                        : {
                            label: 'Ready-Stock',
                            tone: 'text-emerald-800 bg-emerald-50 border-emerald-200',
                          };

                  return (
                    <article
                      key={variant.id}
                      className="group h-full bg-white border border-slate-200 hover:border-slate-300 hover:shadow-md rounded-xl p-4 flex flex-col justify-between gap-4 transition-all"
                    >
                      <div className="space-y-3.5">
                        <ProductIllustration variant={variant} />

                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <h2 className="text-base font-semibold text-slate-900 leading-snug">
                              {variant.productName}
                            </h2>
                            <span
                              className={`shrink-0 inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap ${stockStatus.tone}`}
                            >
                              {stockStatus.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500">{variant.variantName}</p>
                        </div>

                        <div className="text-xs text-slate-500 flex flex-wrap items-center justify-between gap-1 pt-1">
                          {variant.isPreorder ? (
                            <>
                              <span>Sisa kuota {Math.max(0, poQuotaLeft)} slot</span>
                              <span className="font-mono">Kirim {variant.preorderEstShipDate}</span>
                            </>
                          ) : (
                            <>
                              <span>
                                Stok {activeFulfillmentBranch.city}:{' '}
                                <strong className="text-slate-800 font-mono">{availableQty}</strong>
                              </span>
                              <span className="text-slate-500">
                                {availableQty > 0 ? 'Siap kirim hari ini' : 'Hubungi Admin'}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="space-y-3 pt-3 border-t border-slate-100">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[11px] text-slate-500">
                            {priceTier === PriceTierType.MEMBER
                              ? 'Harga Member'
                              : priceTier === PriceTierType.WHOLESALE
                                ? `Grosir (≥${variant.wholesaleMinQty} pcs)`
                                : 'Harga'}
                          </span>
                          <span className="text-base font-bold text-slate-900 font-mono tabular-nums whitespace-nowrap">
                            {formatIDR(displayPrice)}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <a
                            href={buildAdminWhatsappHref(variant)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Tanya Admin WhatsApp tentang ${variant.productName}`}
                            title="Tanya Admin (WA)"
                            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                            <span>Tanya Admin (WA)</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => handleAddToCart(variant.id)}
                            aria-label={`Tambah ${variant.productName} ke keranjang`}
                            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {qtyInCart > 0
                                ? `Di Keranjang (${qtyInCart})`
                                : variant.isPreorder
                                  ? 'Pesan PO'
                                  : 'Keranjang'}
                            </span>
                          </button>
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

      {/* Floating Quick Cart Bar (shown when items are in cart & drawer closed) */}
      {totalCartItems > 0 && !cartOpen && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 z-30">
          <button
            type="button"
            onClick={() => onCartOpenChange(true)}
            className="w-full sm:w-auto inline-flex items-center justify-between gap-3 px-5 py-3 min-h-[46px] text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl sm:rounded-full shadow-lg transition-transform hover:-translate-y-0.5"
          >
            <span className="inline-flex items-center gap-2">
              <ShoppingBag className="w-4 h-4 text-teal-400 shrink-0" />
              <span>{totalCartItems} Produk</span>
            </span>
            <span className="text-slate-400 hidden sm:inline">·</span>
            <span className="font-mono tabular-nums">{formatIDR(totals.paidAmount)}</span>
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
            className="relative z-10 w-full max-w-md bg-white h-full flex flex-col shadow-2xl"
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
                    Masuk dengan Gmail untuk simpan riwayat pesanan.
                  </span>
                  <button
                    type="button"
                    onClick={onCustomerGmailSignIn}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-md whitespace-nowrap"
                  >
                    Masuk Gmail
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
                    {cartDetails.map((item) => (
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
                            className="w-7 h-7 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
                          >
                            −
                          </button>
                          <span className="w-6 text-center font-mono tabular-nums text-xs">
                            {item.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleUpdateQty(item.variantId, 1)}
                            aria-label={`Tambah jumlah ${item.variant.productName}`}
                            className="w-7 h-7 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUpdateQty(item.variantId, -item.qty)}
                            aria-label={`Hapus ${item.variant.productName}`}
                            className="p-1 text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Clean Shipping Info */}
                  <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                    <div>
                      Diproses oleh <strong className="text-slate-900">{activeFulfillmentBranch.name}</strong> ({activeFulfillmentBranch.city})
                      {gpsCoords ? ` · ${activeDistanceKm} km via GPS` : ''}.
                    </div>
                    {deliveryMethod !== 'PICKUP' && !gpsCoords && (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200">
                        <label htmlFor="checkout-distance-km" className="text-[11px] text-slate-600">
                          Perkiraan jarak ke cabang (km):
                        </label>
                        <input
                          id="checkout-distance-km"
                          type="number"
                          min="0"
                          max="100"
                          value={manualDistanceKm}
                          onChange={(e) => setManualDistanceKm(e.target.value)}
                          className="w-20 px-2 py-1 text-xs bg-white border border-slate-300 rounded font-mono text-right"
                        />
                      </div>
                    )}
                  </div>

                  {/* Simple Buyer Details */}
                  <div className="space-y-3">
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
                    <div>
                      <label htmlFor="checkout-delivery" className="block text-xs font-medium text-slate-700 mb-1">
                        Opsi Pengiriman
                      </label>
                      <select
                        id="checkout-delivery"
                        value={deliveryMethod}
                        onChange={(e) => setDeliveryMethod(e.target.value as DeliveryMethod)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="PICKUP">Ambil di Toko (Pickup) — Rp 0</option>
                        <option value="STORE_COURIER">
                          Antar / Kurir Toko ({activeDistanceKm} km) — {formatIDR(calculateUmkmShippingFee('STORE_COURIER', activeDistanceKm, storeSettings).cost)}
                        </option>
                        {codEnabled && (
                          <option value="COD">
                            COD / Bayar di Tempat ({activeDistanceKm} km) — {formatIDR(calculateUmkmShippingFee('COD', activeDistanceKm, storeSettings).cost)}
                          </option>
                        )}
                      </select>
                      <p className="text-[11px] text-slate-500 mt-1">{umkmShipping.shippingNote}</p>
                    </div>

                    {deliveryMethod !== 'PICKUP' && (
                      <div>
                        <label htmlFor="checkout-address" className="block text-xs font-medium text-slate-700 mb-1">
                          Alamat Pengiriman Lengkap
                        </label>
                        <textarea
                          id="checkout-address"
                          rows={2}
                          required
                          value={shippingAddress}
                          onChange={(e) => setShippingAddress(e.target.value)}
                          placeholder="Jalan, nomor rumah, RT/RW, patokan..."
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}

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
                      </div>
                    )}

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
              <div className="p-5 border-t border-slate-200 bg-slate-50 space-y-3 shrink-0">
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatIDR(totals.itemsSubtotal)}</span>
                  </div>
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
                  disabled={submittingCheckout}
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
