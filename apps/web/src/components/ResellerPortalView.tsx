import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  MapPin,
  MessageSquare,
  Minus,
  Package,
  Plus,
  Printer,
  Search,
  Send,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Tag,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import {
  OrderStatus,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
} from '@tokoku/shared/enums';
import {
  decAdd,
  decCompare,
  decMulInt,
  decSub,
  decSum,
  formatIDR,
} from '@tokoku/shared/decimal';
import {
  DEFAULT_STORE_SETTINGS,
  calculateOptionalTax,
  calculateUmkmShippingFee,
  isPaymentMethodEnabled,
  resolveUnitPrice,
} from '@tokoku/shared/engine';
import type {
  BranchItem,
  BranchStockItem,
  DeliveryMethod,
  OrderItemRecord,
  ProductVariantItem,
  StockInquiryItem,
  StoreSettings,
  VoucherItem,
} from '@tokoku/shared/types';
import { apiUrl } from '../lib/apiClient';
import { normalizeWaPhone } from '../lib/imageUpload';
import { OrderReceiptModal } from './OrderReceiptModal';
import type { ActiveStaffSession } from './StaffLoginModal';

export interface ResellerOrderSubmitPayload {
  idempotencyKey: string;
  branchId: string;
  customerName: string;
  customerWhatsapp: string;
  shippingAddress: string;
  buyerNote?: string;
  deliveryMethod: DeliveryMethod;
  distanceKm?: number;
  shippingNote?: string;
  voucherCode?: string;
  paymentMethod: PaymentMethod;
  preorderPaymentOption?: PreOrderPaymentOption;
  items: Array<{ variantId: string; qty: number; tierType: PriceTierType }>;
}

interface ResellerPortalViewProps {
  session: ActiveStaffSession;
  storeSettings?: StoreSettings;
  branches: BranchItem[];
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  orders: OrderItemRecord[];
  inquiries: StockInquiryItem[];
  vouchers?: VoucherItem[];
  activeTab: 'catalog' | 'orders' | 'chat';
  onChangeTab: (tab: 'catalog' | 'orders' | 'chat') => void;
  onCreateResellerOrder: (payload: ResellerOrderSubmitPayload) => Promise<OrderItemRecord>;
  onCreateInquiry: (payload: {
    branchId: string;
    sku: string;
    productName: string;
    initialMessage: string;
  }) => Promise<StockInquiryItem | void>;
  onSendInquiryMessage: (
    inquiryId: string,
    senderType: 'ADMIN_KASIR' | 'RESTOCKER' | 'RESELLER',
    body: string
  ) => Promise<void> | void;
  onUpdateInquiryStatus: (
    inquiryId: string,
    status: 'OPEN' | 'RESOLVED'
  ) => Promise<void> | void;
}

const ORDER_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Menunggu Bayar', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  PAID: { label: 'Dibayar', cls: 'bg-teal-50 text-teal-800 border-teal-200' },
  PACKED: { label: 'Dikemas', cls: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  SHIPPED: { label: 'Dikirim', cls: 'bg-sky-50 text-sky-800 border-sky-200' },
  COMPLETED: { label: 'Selesai', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  CANCELLED: { label: 'Dibatalkan', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
  REFUNDED: { label: 'Retur / Refund', cls: 'bg-rose-50 text-rose-800 border-rose-200' },
};

export function ResellerPortalView({
  session,
  storeSettings = DEFAULT_STORE_SETTINGS,
  branches,
  variants,
  stocks,
  orders,
  inquiries,
  vouchers = [],
  activeTab,
  onChangeTab,
  onCreateResellerOrder,
  onCreateInquiry,
  onSendInquiryMessage,
  onUpdateInquiryStatus,
}: ResellerPortalViewProps) {
  const activeBranches = useMemo(() => {
    const active = branches.filter((b) => b.isActive);
    return active.length > 0 ? active : branches;
  }, [branches]);

  const isLockedToBranch = Boolean(session.branchId && session.branchId !== 'ALL');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() => {
    if (isLockedToBranch) return session.branchId;
    return activeBranches[0]?.id ?? '';
  });

  const effectiveBranchId = useMemo(() => {
    if (isLockedToBranch) return session.branchId;
    if (activeBranches.some((b) => b.id === selectedBranchId)) return selectedBranchId;
    return activeBranches[0]?.id ?? '';
  }, [isLockedToBranch, session.branchId, activeBranches, selectedBranchId]);

  const activeBranch = useMemo(
    () => activeBranches.find((b) => b.id === effectiveBranchId) ?? activeBranches[0],
    [activeBranches, effectiveBranchId]
  );

  // Catalog & cart state
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [cart, setCart] = useState<Record<string, number>>({});
  const cartPanelRef = useRef<HTMLDivElement | null>(null);

  // Order form state
  const [customerName, setCustomerName] = useState('');
  const [customerWhatsapp, setCustomerWhatsapp] = useState('');
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>('STORE_COURIER');
  const [shippingAddress, setShippingAddress] = useState('');
  const [distanceKm, setDistanceKm] = useState<number>(0);
  const [shippingNote, setShippingNote] = useState('');
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoMsg, setGeoMsg] = useState<string | null>(null);
  const [buyerNote, setBuyerNote] = useState('');
  const [voucherInput, setVoucherInput] = useState('');
  const [appliedVoucher, setAppliedVoucher] = useState<{ code: string; discountAmount: string } | null>(null);
  const [voucherMsg, setVoucherMsg] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(PaymentMethod.BANK_TRANSFER);
  const [poOption, setPoOption] = useState<PreOrderPaymentOption>(PreOrderPaymentOption.FULL_PAYMENT);
  const [submitting, setSubmitting] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [lastCreatedOrder, setLastCreatedOrder] = useState<OrderItemRecord | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<OrderItemRecord | null>(null);

  // Order history filter
  const [orderSearch, setOrderSearch] = useState('');

  // Inquiry / chat state
  const [selectedInquiryId, setSelectedInquiryId] = useState<string>(inquiries[0]?.id ?? '');
  const [chatBody, setChatBody] = useState('');
  const [newInqOpen, setNewInqOpen] = useState(false);
  const [newInqVariantId, setNewInqVariantId] = useState<string>(variants[0]?.id ?? '');
  const [newInqMessage, setNewInqMessage] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatFeedback, setChatFeedback] = useState<string | null>(null);

  const resellerTier = useMemo<PriceTierType>(() => {
    if (storeSettings.enabledPriceTiers.WHOLESALE) return PriceTierType.WHOLESALE;
    if (storeSettings.enabledPriceTiers.MEMBER) return PriceTierType.MEMBER;
    return PriceTierType.RETAIL;
  }, [storeSettings.enabledPriceTiers]);

  const activeVariants = useMemo(
    () => variants.filter((v) => v.isActive !== false),
    [variants]
  );

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const v of activeVariants) {
      if (v.category) set.add(v.category);
    }
    return ['ALL', ...Array.from(set).sort()];
  }, [activeVariants]);

  const getAvailableQty = (variant: ProductVariantItem): number => {
    if (variant.isPreorder) {
      const maxQ = variant.preorderMaxQuota ?? 0;
      const resQ = variant.preorderReservedQty ?? 0;
      return maxQ > 0 ? Math.max(0, maxQ - resQ) : 999;
    }
    const st = stocks.find((s) => s.branchId === effectiveBranchId && s.variantId === variant.id);
    return st ? Math.max(0, st.physicalQty - st.lockedQty) : 0;
  };

  const getResellerUnitPrice = (variant: ProductVariantItem, qty = 1): string =>
    resolveUnitPrice(variant, qty, resellerTier, storeSettings.enabledPriceTiers);

  const filteredVariants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeVariants.filter((v) => {
      if (categoryFilter !== 'ALL' && v.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        v.productName.toLowerCase().includes(q) ||
        v.sku.toLowerCase().includes(q) ||
        v.variantName.toLowerCase().includes(q) ||
        v.category.toLowerCase().includes(q)
      );
    });
  }, [activeVariants, categoryFilter, search]);

  const availablePayMethods = useMemo(() => {
    const list = [
      { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank' },
      { value: PaymentMethod.QRIS, label: 'QRIS' },
      { value: PaymentMethod.E_WALLET, label: 'E-Wallet' },
      { value: PaymentMethod.VIRTUAL_ACCOUNT, label: 'Virtual Account' },
      { value: PaymentMethod.CASH, label: 'Tunai di Cabang' },
    ];
    const filtered = list.filter((m) => isPaymentMethodEnabled(m.value, storeSettings));
    return filtered.length > 0 ? filtered : [list[0]];
  }, [storeSettings]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([variantId, qty]) => {
        const variant = activeVariants.find((v) => v.id === variantId);
        if (!variant) return null;
        const unitPrice = getResellerUnitPrice(variant, qty);
        const retailUnit = variant.basePrice;
        const lineSubtotal = decMulInt(unitPrice, qty);
        const retailSubtotal = decMulInt(retailUnit, qty);
        const estProfit = decSub(retailSubtotal, lineSubtotal);
        return { variant, qty, unitPrice, retailUnit, lineSubtotal, estProfit };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, activeVariants, resellerTier, storeSettings.enabledPriceTiers]);

  const totalCartItems = useMemo(
    () => cartLines.reduce((acc, l) => acc + l.qty, 0),
    [cartLines]
  );

  const cartTotals = useMemo(() => {
    const subtotal = decSum(cartLines.map((l) => l.lineSubtotal));
    const estProfitTotal = decSum(
      cartLines.map((l) => (decCompare(l.estProfit, '0.00') > 0 ? l.estProfit : '0.00'))
    );
    const voucherDisc = appliedVoucher?.discountAmount ?? '0.00';
    const clampedDisc =
      decCompare(voucherDisc, subtotal) > 0 ? subtotal : voucherDisc;
    const afterDisc = decSub(subtotal, clampedDisc);
    const tax = calculateOptionalTax(afterDisc, storeSettings);
    const ship = calculateUmkmShippingFee(
      deliveryMethod,
      distanceKm,
      storeSettings,
      shippingNote ? { shippingNote } : undefined
    );
    const grandTotal = decSum([afterDisc, tax, ship.cost]);
    const isPurePo = cartLines.length > 0 && cartLines.every((l) => l.variant.isPreorder);
    return {
      subtotal,
      estProfitTotal,
      discount: clampedDisc,
      tax,
      shippingCost: ship.cost,
      shippingLabel: ship.courierLabel,
      grandTotal,
      isPurePo,
    };
  }, [cartLines, appliedVoucher, storeSettings, deliveryMethod, distanceKm, shippingNote]);

  const updateCartQty = (variant: ProductVariantItem, delta: number) => {
    const avail = getAvailableQty(variant);
    setCart((prev) => {
      const cur = prev[variant.id] ?? 0;
      const next = Math.max(0, Math.min(avail, cur + delta));
      if (next === 0) {
        const copy = { ...prev };
        delete copy[variant.id];
        return copy;
      }
      return { ...prev, [variant.id]: next };
    });
    setAppliedVoucher(null);
    setVoucherMsg(null);
  };

  const handleApplyVoucher = async () => {
    const code = voucherInput.trim().toUpperCase();
    if (!code || cartLines.length === 0) return;
    setVoucherMsg(null);
    try {
      const res = await fetch(apiUrl('/api/vouchers/validate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, itemsSubtotal: cartTotals.subtotal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAppliedVoucher(null);
        setVoucherMsg(data.error || 'Voucher tidak berlaku.');
        return;
      }
      setAppliedVoucher({
        code: data.voucher?.code ?? code,
        discountAmount: data.discountAmount ?? '0.00',
      });
      setVoucherMsg(`Voucher ${code} aktif: hemat ${formatIDR(data.discountAmount ?? '0.00')}`);
    } catch {
      setVoucherMsg('Gagal memeriksa kode voucher.');
    }
  };

  const handleEstimateDistance = async () => {
    if (shippingAddress.trim().length < 4) {
      setGeoMsg('Tulis alamat penerima minimal 4 karakter dulu untuk cek ongkir.');
      return;
    }
    setGeoLoading(true);
    setGeoMsg(null);
    try {
      const res = await fetch(apiUrl('/api/geo/estimate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: shippingAddress.trim(),
          cityHint: activeBranch?.city,
          branchId: effectiveBranchId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGeoMsg(data.error || 'Alamat belum ditemukan di peta.');
        return;
      }
      const km = typeof data.distanceKm === 'number' ? data.distanceKm : 0;
      setDistanceKm(km);
      setShippingNote(data.matchedAddress ? `Jarak ~${km} km (${data.matchedAddress.slice(0, 60)})` : `Jarak ~${km} km`);
      setGeoMsg(`Jarak terdeteksi ~${km} km dari ${activeBranch?.name ?? 'cabang'}.`);
    } catch {
      setGeoMsg('Gagal menghitung jarak otomatis.');
    } finally {
      setGeoLoading(false);
    }
  };

  const handleSubmitResellerOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setOrderError(null);
    if (cartLines.length === 0) {
      setOrderError('Pilih minimal 1 produk terlebih dahulu.');
      return;
    }
    if (!effectiveBranchId) {
      setOrderError('Cabang pengiriman belum tersedia.');
      return;
    }
    if (customerName.trim().length < 2) {
      setOrderError('Nama pembeli / penerima minimal 2 karakter.');
      return;
    }
    if (customerWhatsapp.replace(/\D/g, '').length < 6) {
      setOrderError('Nomor WhatsApp pembeli / penerima wajib diisi.');
      return;
    }
    if (deliveryMethod !== 'PICKUP' && shippingAddress.trim().length < 4) {
      setOrderError('Alamat pengiriman wajib diisi untuk layanan kurir/COD.');
      return;
    }

    setSubmitting(true);
    try {
      const effectivePay =
        deliveryMethod === 'COD'
          ? PaymentMethod.COD
          : availablePayMethods.some((m) => m.value === paymentMethod)
            ? paymentMethod
            : availablePayMethods[0].value;

      const created = await onCreateResellerOrder({
        idempotencyKey: `rsl-${session.username}-${Date.now()}`,
        branchId: effectiveBranchId,
        customerName: customerName.trim(),
        customerWhatsapp: customerWhatsapp.trim(),
        shippingAddress:
          deliveryMethod === 'PICKUP'
            ? `Ambil di ${activeBranch?.name ?? 'Cabang'}`
            : shippingAddress.trim(),
        buyerNote: buyerNote.trim() || undefined,
        deliveryMethod,
        distanceKm: deliveryMethod === 'PICKUP' ? 0 : distanceKm,
        shippingNote: shippingNote.trim() || undefined,
        voucherCode: appliedVoucher?.code,
        paymentMethod: effectivePay,
        preorderPaymentOption: cartTotals.isPurePo ? poOption : undefined,
        items: cartLines.map((l) => ({
          variantId: l.variant.id,
          qty: l.qty,
          tierType: resellerTier,
        })),
      });

      setLastCreatedOrder(created);
      setCart({});
      setCustomerName('');
      setCustomerWhatsapp('');
      setShippingAddress('');
      setBuyerNote('');
      setDistanceKm(0);
      setShippingNote('');
      setVoucherInput('');
      setAppliedVoucher(null);
      setVoucherMsg(null);
      setGeoMsg(null);
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : 'Gagal mengirim pesanan reseller.');
    } finally {
      setSubmitting(false);
    }
  };

  const buildAdminWaUrl = (order: OrderItemRecord) => {
    const adminWa = normalizeWaPhone(
      activeBranch?.whatsappOfficialNo || storeSettings.storeWhatsapp || ''
    );
    const itemsText = order.items
      .map((i) => `- ${i.productName} (${i.sku}) x${i.qty}`)
      .join('\n');
    const text = `Halo Admin ${storeSettings.storeName}, saya Reseller *${session.fullName}* (@${session.username}) ingin konfirmasi pesanan *${order.orderCode}*:\nPembeli: ${order.customerName} (${order.customerWhatsapp})\nTotal Tagihan Reseller: ${formatIDR(order.grandTotal)}\nItem:\n${itemsText}\nMohon dicek ya kak.`;
    return adminWa
      ? `https://wa.me/${adminWa}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`;
  };

  // Order history stats
  const orderStats = useMemo(() => {
    let pending = 0;
    let active = 0;
    let totalSpent = '0.00';
    for (const o of orders) {
      if (o.status === OrderStatus.PENDING) pending += 1;
      if (
        o.status === OrderStatus.PAID ||
        o.status === OrderStatus.PACKED ||
        o.status === OrderStatus.SHIPPED
      ) {
        active += 1;
      }
      if (o.status !== OrderStatus.CANCELLED && o.status !== OrderStatus.REFUNDED) {
        totalSpent = decAdd(totalSpent, o.grandTotal);
      }
    }
    return { total: orders.length, pending, active, totalSpent };
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter(
      (o) =>
        o.orderCode.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        o.customerWhatsapp.toLowerCase().includes(q) ||
        (o.awbNumber ?? '').toLowerCase().includes(q)
    );
  }, [orders, orderSearch]);

  const activeInquiry =
    inquiries.find((i) => i.id === selectedInquiryId) ?? inquiries[0];

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    const v = activeVariants.find((item) => item.id === newInqVariantId) ?? activeVariants[0];
    if (!effectiveBranchId || !v || !newInqMessage.trim()) return;
    setChatBusy(true);
    setChatFeedback(null);
    try {
      const created = await onCreateInquiry({
        branchId: effectiveBranchId,
        sku: v.sku,
        productName: v.productName,
        initialMessage: newInqMessage.trim(),
      });
      if (created && created.id) setSelectedInquiryId(created.id);
      setNewInqMessage('');
      setNewInqOpen(false);
      setChatFeedback('Pertanyaan stok berhasil dikirim ke Admin & Restocker cabang.');
    } catch (err) {
      setChatFeedback(err instanceof Error ? err.message : 'Gagal mengirim pertanyaan stok.');
    } finally {
      setChatBusy(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeInquiry || !chatBody.trim()) return;
    setChatBusy(true);
    try {
      await onSendInquiryMessage(activeInquiry.id, 'RESELLER', chatBody.trim());
      setChatBody('');
    } catch (err) {
      setChatFeedback(err instanceof Error ? err.message : 'Gagal mengirim balasan.');
    } finally {
      setChatBusy(false);
    }
  };

  return (
    <div className="space-y-5 pb-24 md:pb-6">
      {/* Reseller Welcome & Pricing Benefit Strip */}
      <div className="bg-gradient-to-br from-indigo-700 via-indigo-800 to-slate-900 text-white rounded-2xl p-4 sm:p-6 shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 border border-white/20 text-[11px] font-semibold text-indigo-100">
              <Sparkles className="w-3 h-3" />
              Portal Resmi Reseller / Penjual · {storeSettings.storeName}
            </div>
            <h1 className="text-lg sm:text-2xl font-bold tracking-tight">
              Halo, {session.fullName}!
            </h1>
            <p className="text-xs sm:text-sm text-indigo-100/90 max-w-2xl">
              Dapatkan <strong>Harga Reseller khusus</strong> otomatis pada semua produk, kirim
              dropship langsung ke alamat pembeli Anda, dan pantau status resi secara real-time.
            </p>
          </div>
          {activeBranches.length > 0 && (
            <div className="bg-white/10 border border-white/20 rounded-xl px-3.5 py-2.5 text-xs">
              <div className="text-indigo-200 text-[10px] uppercase tracking-wider font-semibold">
                Cabang Pengiriman
              </div>
              {isLockedToBranch || activeBranches.length === 1 ? (
                <div className="font-bold text-white mt-0.5">
                  {activeBranch?.name ?? session.branchId}
                </div>
              ) : (
                <select
                  aria-label="Pilih cabang pengiriman"
                  value={effectiveBranchId}
                  onChange={(e) => {
                    setSelectedBranchId(e.target.value);
                    setCart({});
                  }}
                  className="mt-1 bg-slate-900/60 border border-white/25 rounded-lg px-2 py-1 text-xs font-semibold text-white"
                >
                  {activeBranches.map((b) => (
                    <option key={b.id} value={b.id} className="text-slate-900">
                      {b.name} ({b.city})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Last Created Order Success Banner */}
      {lastCreatedOrder && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm text-emerald-950 space-y-0.5">
              <p className="font-bold">
                Pesanan Reseller {lastCreatedOrder.orderCode} berhasil dikirim!
              </p>
              <p className="text-emerald-800">
                Pembeli: <strong>{lastCreatedOrder.customerName}</strong> · Tagihan Reseller:{' '}
                <strong className="font-mono">{formatIDR(lastCreatedOrder.grandTotal)}</strong>{' '}
                (Status: Menunggu Konfirmasi Bayar Admin).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={buildAdminWaUrl(lastCreatedOrder)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-2xs"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Konfirmasi WA Admin
            </a>
            <button
              type="button"
              onClick={() => setReceiptOrder(lastCreatedOrder)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-2 text-xs font-semibold text-emerald-900 bg-white border border-emerald-300 hover:bg-emerald-100 rounded-xl"
            >
              <Printer className="w-3.5 h-3.5" />
              Nota
            </button>
            <button
              type="button"
              onClick={() => setLastCreatedOrder(null)}
              aria-label="Tutup ringkasan"
              className="p-2 text-emerald-700 hover:bg-emerald-100 rounded-xl"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: KATALOG & ORDER RESELLER (Split-Screen Tablet + 2-Col Android) */}
      {activeTab === 'catalog' && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
          {/* Left: Reseller Product Catalog */}
          <div className="md:col-span-7 space-y-4">
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-4 shadow-2xs space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari produk, SKU, atau kategori..."
                  className="w-full min-h-[42px] pl-10 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                />
              </div>
              {categories.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategoryFilter(cat)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 transition-colors ${
                        categoryFilter === cat
                          ? 'bg-indigo-700 text-white shadow-2xs'
                          : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {cat === 'ALL' ? 'Semua Kategori' : cat}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {filteredVariants.length === 0 ? (
              <div className="bg-white border border-slate-200/85 rounded-2xl p-8 text-center text-sm text-slate-500">
                Belum ada produk aktif yang cocok dengan pencarian Anda.
              </div>
            ) : (
              <div className="grid grid-cols-2 xl:grid-cols-3 gap-3">
                {filteredVariants.map((variant) => {
                  const avail = getAvailableQty(variant);
                  const inCart = cart[variant.id] ?? 0;
                  const resellerPrice = getResellerUnitPrice(variant, Math.max(1, inCart));
                  const margin = decSub(variant.basePrice, resellerPrice);
                  const hasMargin = decCompare(margin, '0.00') > 0;
                  const outOfStock = !variant.isPreorder && avail <= 0;

                  return (
                    <div
                      key={variant.id}
                      className={`bg-white border rounded-2xl overflow-hidden shadow-2xs flex flex-col justify-between transition-all ${
                        inCart > 0
                          ? 'border-indigo-400 ring-1 ring-indigo-300'
                          : 'border-slate-200/85'
                      }`}
                    >
                      <div>
                        <div className="relative h-28 sm:h-36 bg-slate-100 flex items-center justify-center overflow-hidden">
                          {variant.imageUrl ? (
                            <img
                              src={variant.imageUrl}
                              alt={variant.productName}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div
                              className="w-full h-full flex items-center justify-center text-white font-bold text-lg"
                              style={{ backgroundColor: variant.accentHex || '#4338ca' }}
                            >
                              {variant.productName.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <span
                            className={`absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-bold shadow-2xs ${
                              variant.isPreorder
                                ? 'bg-amber-100 text-amber-900'
                                : outOfStock
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-emerald-100 text-emerald-900'
                            }`}
                          >
                            {variant.isPreorder
                              ? `PO (${avail} slot)`
                              : outOfStock
                                ? 'Habis'
                                : `Stok ${avail}`}
                          </span>
                          {inCart > 0 && (
                            <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-700 text-white shadow-xs">
                              {inCart}×
                            </span>
                          )}
                        </div>

                        <div className="p-3 space-y-1.5">
                          <div className="text-[10px] font-mono text-slate-500 truncate">
                            {variant.sku} · {variant.category}
                          </div>
                          <h3 className="text-xs sm:text-sm font-bold text-slate-900 line-clamp-2 leading-snug">
                            {variant.productName}
                          </h3>
                          <div className="pt-1 space-y-0.5">
                            <div className="text-[10px] font-semibold text-indigo-700">
                              Harga Reseller
                            </div>
                            <div className="text-sm sm:text-base font-bold font-mono text-indigo-900 tabular-nums">
                              {formatIDR(resellerPrice)}
                            </div>
                            <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-x-1.5">
                              <span>Eceran {formatIDR(variant.basePrice)}</span>
                              {hasMargin && (
                                <span className="text-emerald-700 font-semibold">
                                  · Untung +{formatIDR(margin)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="px-3 pb-3 pt-1">
                        {inCart > 0 ? (
                          <div className="flex items-center justify-between gap-1 bg-indigo-50 border border-indigo-200 rounded-xl p-1">
                            <button
                              type="button"
                              onClick={() => updateCartQty(variant, -1)}
                              aria-label={`Kurangi ${variant.productName}`}
                              className="w-8 h-8 flex items-center justify-center rounded-lg bg-white text-indigo-800 hover:bg-indigo-100 shadow-2xs"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="text-xs font-bold font-mono text-indigo-950">
                              {inCart}
                            </span>
                            <button
                              type="button"
                              disabled={inCart >= avail}
                              onClick={() => updateCartQty(variant, 1)}
                              aria-label={`Tambah ${variant.productName}`}
                              className="w-8 h-8 flex items-center justify-center rounded-lg bg-indigo-700 text-white hover:bg-indigo-800 disabled:opacity-40 shadow-2xs"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => updateCartQty(variant, 1)}
                            className="w-full min-h-[38px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-white bg-indigo-700 hover:bg-indigo-800 disabled:bg-slate-200 disabled:text-slate-400 rounded-xl transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            {outOfStock ? 'Stok Habis' : 'Tambah Order'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Dropship / Reseller Checkout Panel */}
          <div
            ref={cartPanelRef}
            className="md:col-span-5 md:sticky md:top-20 bg-white border border-slate-200/85 rounded-2xl shadow-sm overflow-hidden"
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-indigo-700" />
                <h2 className="text-sm font-bold text-slate-900">
                  Keranjang Order Reseller ({totalCartItems})
                </h2>
              </div>
              {cartLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart({})}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600 hover:text-rose-800"
                >
                  <Trash2 className="w-3 h-3" />
                  Kosongkan
                </button>
              )}
            </div>

            <form onSubmit={handleSubmitResellerOrder} className="p-4 sm:p-5 space-y-4">
              {cartLines.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  Pilih produk di katalog untuk membuat pesanan reseller / dropship ke pembeli Anda.
                </div>
              ) : (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {cartLines.map((line) => (
                    <div
                      key={line.variant.id}
                      className="flex items-center justify-between gap-2 text-xs bg-slate-50 rounded-xl px-3 py-2 border border-slate-200/70"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {line.variant.productName}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {line.qty} × {formatIDR(line.unitPrice)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-slate-900">
                          {formatIDR(line.lineSubtotal)}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(line.variant, -line.qty)}
                          aria-label={`Hapus ${line.variant.productName}`}
                          className="p-1 text-slate-400 hover:text-rose-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Voucher Input */}
              {vouchers.length > 0 && cartLines.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Tag className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                      <input
                        type="text"
                        value={voucherInput}
                        onChange={(e) => setVoucherInput(e.target.value.toUpperCase())}
                        placeholder="Kode Voucher (opsional)"
                        className="w-full min-h-[38px] pl-8 pr-3 py-1.5 text-xs font-mono border border-slate-200 rounded-xl"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleApplyVoucher}
                      className="px-3.5 min-h-[38px] text-xs font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-xl"
                    >
                      Pakai
                    </button>
                  </div>
                  {voucherMsg && (
                    <div className="text-[11px] text-indigo-700 font-medium">{voucherMsg}</div>
                  )}
                </div>
              )}

              {/* Buyer / Dropship Recipient Form */}
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div className="text-xs font-bold text-slate-800">
                  Data Penerima / Pembeli (Bisa Dropship)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="rsl-cust-name"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Nama Pembeli / Penerima
                    </label>
                    <input
                      id="rsl-cust-name"
                      type="text"
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Contoh: Ibu Ani"
                      className="w-full min-h-[40px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="rsl-cust-wa"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      No. WhatsApp Penerima
                    </label>
                    <input
                      id="rsl-cust-wa"
                      type="tel"
                      required
                      value={customerWhatsapp}
                      onChange={(e) => setCustomerWhatsapp(e.target.value)}
                      placeholder="0812xxxxxxxx"
                      className="w-full min-h-[40px] px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Pengiriman
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'STORE_COURIER', label: 'Kurir / Antar' },
                        { id: 'COD', label: 'COD' },
                        { id: 'PICKUP', label: 'Ambil Cabang' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDeliveryMethod(opt.id)}
                        className={`min-h-[38px] px-2 py-1.5 text-[11px] font-semibold rounded-xl border transition-colors ${
                          deliveryMethod === opt.id
                            ? 'bg-indigo-700 text-white border-indigo-700'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {deliveryMethod !== 'PICKUP' && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="rsl-address"
                      className="block text-[11px] font-medium text-slate-600"
                    >
                      Alamat Pengiriman Lengkap
                    </label>
                    <textarea
                      id="rsl-address"
                      rows={2}
                      required
                      value={shippingAddress}
                      onChange={(e) => setShippingAddress(e.target.value)}
                      placeholder="Nama jalan, RT/RW, kelurahan, kecamatan, kota..."
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-600"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={geoLoading}
                        onClick={handleEstimateDistance}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-xl disabled:opacity-50"
                      >
                        {geoLoading ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <MapPin className="w-3 h-3" />
                        )}
                        Cek Ongkir Otomatis
                      </button>
                      {distanceKm > 0 && (
                        <span className="text-[11px] font-mono text-slate-600">
                          ~{distanceKm} km
                        </span>
                      )}
                    </div>
                    {geoMsg && <p className="text-[11px] text-slate-600">{geoMsg}</p>}
                  </div>
                )}

                {deliveryMethod !== 'COD' && (
                  <div>
                    <label
                      htmlFor="rsl-pay"
                      className="block text-[11px] font-medium text-slate-600 mb-1"
                    >
                      Metode Pembayaran ke Toko
                    </label>
                    <select
                      id="rsl-pay"
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl"
                    >
                      {availablePayMethods.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {cartTotals.isPurePo && (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Opsi Pembayaran Pre-Order
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPoOption(PreOrderPaymentOption.FULL_PAYMENT)}
                        className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-xl border ${
                          poOption === PreOrderPaymentOption.FULL_PAYMENT
                            ? 'bg-indigo-700 text-white border-indigo-700'
                            : 'bg-white text-slate-700 border-slate-200'
                        }`}
                      >
                        Lunas 100%
                      </button>
                      <button
                        type="button"
                        onClick={() => setPoOption(PreOrderPaymentOption.DOWN_PAYMENT)}
                        className={`min-h-[36px] px-2.5 py-1.5 text-xs font-semibold rounded-xl border ${
                          poOption === PreOrderPaymentOption.DOWN_PAYMENT
                            ? 'bg-indigo-700 text-white border-indigo-700'
                            : 'bg-white text-slate-700 border-slate-200'
                        }`}
                      >
                        DP ({storeSettings.poDpPercent}%)
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="rsl-note"
                    className="block text-[11px] font-medium text-slate-600 mb-1"
                  >
                    Catatan Dropship / Pengirim (opsional)
                  </label>
                  <input
                    id="rsl-note"
                    type="text"
                    value={buyerNote}
                    onChange={(e) => setBuyerNote(e.target.value)}
                    placeholder="Contoh: Kirim atas nama Toko Berkah (tanpa nota harga)"
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              {/* Totals Summary */}
              <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal Harga Reseller</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {formatIDR(cartTotals.subtotal)}
                  </span>
                </div>
                {decCompare(cartTotals.discount, '0.00') > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Diskon Voucher</span>
                    <span className="font-mono">-{formatIDR(cartTotals.discount)}</span>
                  </div>
                )}
                {decCompare(cartTotals.tax, '0.00') > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>{storeSettings.taxName}</span>
                    <span className="font-mono">{formatIDR(cartTotals.tax)}</span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>Ongkir ({cartTotals.shippingLabel})</span>
                  <span className="font-mono">{formatIDR(cartTotals.shippingCost)}</span>
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-slate-200 text-sm font-bold text-slate-900">
                  <span>Total Bayar Reseller</span>
                  <span className="font-mono text-indigo-800">
                    {formatIDR(cartTotals.grandTotal)}
                  </span>
                </div>
                {decCompare(cartTotals.estProfitTotal, '0.00') > 0 && (
                  <div className="flex justify-between text-[11px] font-semibold text-emerald-700 pt-1">
                    <span>Estimasi Margin Jual Eceran Anda</span>
                    <span className="font-mono">+{formatIDR(cartTotals.estProfitTotal)}</span>
                  </div>
                )}
              </div>

              {orderError && (
                <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl px-3 py-2.5">
                  {orderError}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || cartLines.length === 0}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-white bg-gradient-to-r from-indigo-700 to-teal-700 hover:from-indigo-800 hover:to-teal-800 disabled:opacity-50 rounded-xl shadow-sm"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShoppingBag className="w-4 h-4" />
                )}
                {submitting ? 'Mengirim Pesanan...' : 'Kirim Pesanan Reseller'}
              </button>
            </form>
          </div>

          {/* Mobile Quick Jump to Cart Pill */}
          {totalCartItems > 0 && (
            <div className="md:hidden fixed left-3 right-3 bottom-[calc(68px+env(safe-area-inset-bottom))] z-30">
              <button
                type="button"
                onClick={() => cartPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="w-full min-h-[48px] px-4 py-2.5 rounded-2xl bg-indigo-700 text-white shadow-lg flex items-center justify-between text-xs font-bold"
              >
                <span className="inline-flex items-center gap-2">
                  <ShoppingCart className="w-4 h-4" />
                  {totalCartItems} item · Form Dropship &amp; Kirim
                </span>
                <span className="font-mono">{formatIDR(cartTotals.grandTotal)}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PESANAN SAYA (RESELLER ORDER TRACKER) */}
      {activeTab === 'orders' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
              <div className="text-[11px] font-semibold text-slate-500">Total Pesanan Saya</div>
              <div className="text-lg font-bold font-mono text-slate-900 mt-0.5">
                {orderStats.total}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
              <div className="text-[11px] font-semibold text-amber-700">Menunggu Bayar</div>
              <div className="text-lg font-bold font-mono text-amber-800 mt-0.5">
                {orderStats.pending}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
              <div className="text-[11px] font-semibold text-sky-700">Diproses / Dikirim</div>
              <div className="text-lg font-bold font-mono text-sky-800 mt-0.5">
                {orderStats.active}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
              <div className="text-[11px] font-semibold text-indigo-700">Total Belanja Reseller</div>
              <div className="text-base sm:text-lg font-bold font-mono text-indigo-900 mt-0.5 truncate">
                {formatIDR(orderStats.totalSpent)}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs">
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Riwayat Pesanan Reseller</h2>
                <p className="text-xs text-slate-500">
                  Hanya menampilkan pesanan yang dibuat dari akun Reseller Anda.
                </p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Cari kode order, pembeli, resi..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>
            </div>

            {filteredOrders.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 space-y-3">
                <p>Belum ada pesanan reseller.</p>
                <button
                  type="button"
                  onClick={() => onChangeTab('catalog')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-indigo-700 hover:bg-indigo-800 rounded-xl"
                >
                  <ShoppingBag className="w-3.5 h-3.5" />
                  Buat Pesanan Pertama
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredOrders.map((order) => {
                  const badge = ORDER_STATUS_BADGE[order.status] ?? {
                    label: order.status,
                    cls: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  return (
                    <div
                      key={order.id}
                      className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-sm text-slate-900">
                            {order.orderCode}
                          </span>
                          <span
                            className={`px-2 py-0.5 text-[10px] font-bold rounded-full border ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <span className="text-xs text-slate-500">{order.branchName}</span>
                        </div>
                        <div className="text-xs text-slate-700">
                          Pembeli: <strong>{order.customerName}</strong> ({order.customerWhatsapp})
                        </div>
                        <div className="text-xs text-slate-500 font-mono truncate">
                          {order.items.map((i) => `${i.productName} ×${i.qty}`).join(' · ')}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono">
                          <span className="font-bold text-indigo-900">
                            Total: {formatIDR(order.grandTotal)}
                          </span>
                          {decCompare(order.remainingBalance, '0.00') > 0 && (
                            <span className="text-amber-700 font-semibold">
                              Sisa: {formatIDR(order.remainingBalance)}
                            </span>
                          )}
                          {order.awbNumber && (
                            <span className="inline-flex items-center gap-1 text-sky-700 font-semibold">
                              <Truck className="w-3.5 h-3.5" />
                              Resi: {order.awbNumber}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setReceiptOrder(order)}
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Cetak Nota
                        </button>
                        <a
                          href={buildAdminWaUrl(order)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          WA Admin
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TANYA STOK KE GUDANG / ADMIN */}
      {activeTab === 'chat' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Tanya Stok &amp; Koordinasi dengan Admin / Restocker
              </h2>
              <p className="text-xs text-slate-500">
                Tanyakan ketersediaan batch, rencana restock, atau info produk sebelum menawarkan ke pembeli.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNewInqOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-2 text-xs font-bold text-white bg-indigo-700 hover:bg-indigo-800 rounded-xl"
            >
              <Plus className="w-3.5 h-3.5" />
              {newInqOpen ? 'Tutup Form' : 'Tanya Stok Baru'}
            </button>
          </div>

          {chatFeedback && (
            <div className="text-xs bg-indigo-50 border border-indigo-200 text-indigo-900 rounded-xl px-4 py-3">
              {chatFeedback}
            </div>
          )}

          {newInqOpen && (
            <form
              onSubmit={handleCreateTicket}
              className="bg-white border border-indigo-200 rounded-2xl p-4 sm:p-5 space-y-3 shadow-2xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Produk yang Ditanyakan
                  </label>
                  <select
                    value={newInqVariantId}
                    onChange={(e) => setNewInqVariantId(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl"
                  >
                    {activeVariants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.sku} — {v.productName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Cabang Tujuan
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={activeBranch?.name ?? effectiveBranchId}
                    className="w-full min-h-[40px] px-3 py-2 text-xs bg-slate-100 border border-slate-200 rounded-xl text-slate-600"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pertanyaan Anda
                </label>
                <textarea
                  rows={2}
                  required
                  value={newInqMessage}
                  onChange={(e) => setNewInqMessage(e.target.value)}
                  placeholder="Contoh: Halo kak, apakah stok 15 pcs ready untuk dikirim besok?"
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>
              <button
                type="submit"
                disabled={chatBusy}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-4 py-2 text-xs font-bold text-white bg-indigo-700 hover:bg-indigo-800 rounded-xl disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                Kirim Pertanyaan
              </button>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-4 bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs">
              <div className="px-4 py-3 border-b border-slate-200/80 text-xs font-bold text-slate-700">
                Tiket Saya ({inquiries.length})
              </div>
              {inquiries.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Belum ada percakapan tanya stok.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {inquiries.map((inq) => (
                    <button
                      key={inq.id}
                      type="button"
                      onClick={() => setSelectedInquiryId(inq.id)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        activeInquiry?.id === inq.id ? 'bg-indigo-50/80' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-mono font-bold text-slate-900">{inq.ticketCode}</span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-bold rounded-full ${
                            inq.status === 'OPEN'
                              ? 'bg-emerald-50 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {inq.status}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-slate-800 mt-0.5 truncate">
                        {inq.productName}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">{inq.sku}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="md:col-span-8 bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs flex flex-col">
              {!activeInquiry ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  Pilih tiket di sebelah kiri atau klik <strong>Tanya Stok Baru</strong>.
                </div>
              ) : (
                <>
                  <div className="px-4 py-3 border-b border-slate-200/80 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-slate-900">
                        {activeInquiry.productName} ({activeInquiry.sku})
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {activeInquiry.branchName} · {activeInquiry.ticketCode}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateInquiryStatus(
                          activeInquiry.id,
                          activeInquiry.status === 'OPEN' ? 'RESOLVED' : 'OPEN'
                        )
                      }
                      className="px-3 py-1.5 text-[11px] font-semibold border border-slate-200 rounded-xl hover:bg-slate-50"
                    >
                      {activeInquiry.status === 'OPEN' ? 'Tandai Selesai' : 'Buka Lagi'}
                    </button>
                  </div>
                  <div className="p-4 space-y-2.5 max-h-80 overflow-y-auto bg-slate-50/50">
                    {activeInquiry.messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`rounded-xl px-3.5 py-2.5 text-xs max-w-[88%] ${
                          msg.senderType === 'RESELLER'
                            ? 'ml-auto bg-indigo-700 text-white'
                            : msg.senderType === 'SYSTEM'
                              ? 'mx-auto bg-slate-200/70 text-slate-700 text-center'
                              : 'bg-white border border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="text-[10px] opacity-80 font-semibold mb-0.5">
                          {msg.senderLabel} · {msg.timestamp}
                        </div>
                        <p className="whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                      </div>
                    ))}
                  </div>
                  <form
                    onSubmit={handleSendReply}
                    className="p-3 border-t border-slate-200/80 flex gap-2"
                  >
                    <input
                      type="text"
                      value={chatBody}
                      onChange={(e) => setChatBody(e.target.value)}
                      placeholder="Tulis balasan ke Admin / Restocker..."
                      className="flex-1 min-h-[40px] px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
                    />
                    <button
                      type="submit"
                      disabled={chatBusy || !chatBody.trim()}
                      className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-bold text-white bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 rounded-xl"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Kirim
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Android Bottom Tab Bar for Reseller Portal */}
      <nav
        aria-label="Navigasi Reseller"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t border-slate-200 safe-pb shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
      >
        <div className="grid grid-cols-3 h-16">
          <button
            type="button"
            onClick={() => onChangeTab('catalog')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
              activeTab === 'catalog' ? 'text-indigo-700' : 'text-slate-500'
            }`}
          >
            <Package className="w-5 h-5" />
            <span>Katalog</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('orders')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold relative ${
              activeTab === 'orders' ? 'text-indigo-700' : 'text-slate-500'
            }`}
          >
            <ShoppingBag className="w-5 h-5" />
            <span>Pesanan ({orders.length})</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('chat')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
              activeTab === 'chat' ? 'text-indigo-700' : 'text-slate-500'
            }`}
          >
            <MessageSquare className="w-5 h-5" />
            <span>Tanya Stok</span>
          </button>
        </div>
      </nav>

      {/* Receipt / Nota Modal */}
      {receiptOrder && (
        <OrderReceiptModal
          order={receiptOrder}
          storeSettings={storeSettings}
          onClose={() => setReceiptOrder(null)}
        />
      )}
    </div>
  );
}
