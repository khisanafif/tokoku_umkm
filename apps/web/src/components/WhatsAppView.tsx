import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Loader2,
  MessageSquare,
  PackageCheck,
  Pencil,
  Plus,
  Printer,
  Save,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { OrderStatus, PaymentMethod, PriceTierType, SalesChannel } from '@tokoku/shared/enums';
import { decAdd, decCompare, decMulInt, decSub, decSum, formatIDR } from '@tokoku/shared/decimal';
import {
  DEFAULT_STORE_SETTINGS,
  calculateOptionalTax,
  isPaymentMethodEnabled,
  renderWhatsAppTemplate,
  resolveUnitPrice,
} from '@tokoku/shared/engine';
import { OrderReceiptModal } from './OrderReceiptModal';
import { apiUrl } from '../lib/apiClient';
import { parseRupiahToDecimalStr, parseRupiahToInt, useModalEscape } from '../lib/formatInput';
import { normalizeWaPhone } from '../lib/imageUpload';
import type {
  BranchItem,
  DeliveryMethod,
  MessageTemplateItem,
  OrderItemRecord,
  ProductVariantItem,
  StockInquiryItem,
  StoreSettings,
} from '@tokoku/shared/types';

export interface ManualOrderCreatePayload {
  branchId: string;
  channel: SalesChannel;
  customerName: string;
  customerWhatsapp: string;
  shippingAddress: string;
  buyerNote?: string;
  deliveryMethod: DeliveryMethod;
  manualShippingCost?: string;
  shippingNote?: string;
  discountTotal?: string;
  paymentMethod: PaymentMethod;
  markPaidImmediately?: boolean;
  items: Array<{ variantId: string; qty: number; tierType: PriceTierType }>;
}

interface WhatsAppViewProps {
  staffToken: string;
  selectedBranchId: string;
  branches?: BranchItem[];
  variants?: ProductVariantItem[];
  orders: OrderItemRecord[];
  templates: MessageTemplateItem[];
  inquiries: StockInquiryItem[];
  storeSettings?: StoreSettings;
  canManagePaymentsAndCancel?: boolean;
  onAdvanceOrderStatus: (
    orderId: string,
    nextStatus: OrderStatus,
    options?: { courierName?: string; awbNumber?: string }
  ) => Promise<void> | void;
  onConfirmPayment?: (
    orderId: string,
    payload: { paymentMethod: PaymentMethod; amount?: string; note?: string }
  ) => Promise<void>;
  onUpdateOrderShipping?: (
    orderId: string,
    payload: { shippingCost: string; shippingNote: string; deliveryMethod?: DeliveryMethod }
  ) => Promise<void>;
  onCreateManualOrder?: (payload: ManualOrderCreatePayload) => Promise<OrderItemRecord>;
  onCancelOrder?: (
    orderId: string,
    payload: { reason?: string; restockItems?: boolean }
  ) => Promise<void>;
  onUpdateTemplate: (template: MessageTemplateItem) => Promise<void> | void;
  onCreateInquiry?: (payload: {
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
  onUpdateInquiryStatus?: (
    inquiryId: string,
    status: 'OPEN' | 'RESOLVED'
  ) => Promise<void> | void;
}

type OrderFilterStatus =
  | 'ALL'
  | 'PENDING'
  | 'UNPAID'
  | 'PAID'
  | 'PACKED'
  | 'SHIPPED'
  | 'COMPLETED'
  | 'CANCELLED';

const STATUS_FILTER_TABS: Array<{ id: OrderFilterStatus; label: string }> = [
  { id: 'ALL', label: 'Semua' },
  { id: 'PENDING', label: 'Menunggu / COD' },
  { id: 'UNPAID', label: 'Belum Lunas' },
  { id: 'PAID', label: 'Dibayar' },
  { id: 'PACKED', label: 'Dikemas' },
  { id: 'SHIPPED', label: 'Dikirim' },
  { id: 'COMPLETED', label: 'Selesai' },
  { id: 'CANCELLED', label: 'Batal / Retur' },
];

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Menunggu Bayar / COD',
  PAID: 'Dibayar',
  PACKED: 'Siap Kirim',
  SHIPPED: 'Dikirim',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
  REFUNDED: 'Retur / Refund',
};

const SETTLEMENT_METHODS: Array<{ value: PaymentMethod; label: string }> = [
  { value: PaymentMethod.CASH, label: 'Tunai (Cash / COD Diterima)' },
  { value: PaymentMethod.QRIS, label: 'QRIS' },
  { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank Manual' },
  { value: PaymentMethod.VIRTUAL_ACCOUNT, label: 'Virtual Account' },
  { value: PaymentMethod.E_WALLET, label: 'E-Wallet (GoPay / OVO / DANA)' },
];

export function WhatsAppView({
  staffToken,
  selectedBranchId,
  branches = [],
  variants = [],
  orders,
  templates,
  inquiries,
  storeSettings = DEFAULT_STORE_SETTINGS,
  canManagePaymentsAndCancel = true,
  onAdvanceOrderStatus,
  onConfirmPayment,
  onUpdateOrderShipping,
  onCreateManualOrder,
  onCancelOrder,
  onUpdateTemplate,
  onCreateInquiry,
  onSendInquiryMessage,
  onUpdateInquiryStatus,
}: WhatsAppViewProps) {
  const [orderSearch, setOrderSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderFilterStatus>('ALL');
  const [selectedOrderId, setSelectedOrderId] = useState(orders[0]?.id ?? '');
  const [selectedTemplateId, setSelectedTemplateId] = useState(templates[0]?.id ?? '');
  const [templateDraft, setTemplateDraft] = useState(templates[0]?.bodyTemplate ?? '');
  const [templateSaving, setTemplateSaving] = useState(false);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [draftInstruction, setDraftInstruction] = useState(
    'Buat template konfirmasi pesanan lunas yang ramah dengan pengingat cek ketersediaan stok bersama tim cabang.'
  );
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const [activeInquiryId, setActiveInquiryId] = useState(inquiries[0]?.id ?? '');
  const [chatMessage, setChatMessage] = useState('');

  // Internal warehouse ticket creation form
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const [newTicketBranchId, setNewTicketBranchId] = useState(
    selectedBranchId !== 'ALL' ? selectedBranchId : branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? ''
  );
  const [newTicketVariantId, setNewTicketVariantId] = useState(variants[0]?.id ?? '');
  const [newTicketManualSku, setNewTicketManualSku] = useState('');
  const [newTicketManualProduct, setNewTicketManualProduct] = useState('');
  const [newTicketMessage, setNewTicketMessage] = useState('');
  const [newTicketBusy, setNewTicketBusy] = useState(false);

  // Order action modals & status feedback
  const [receiptOrder, setReceiptOrder] = useState<OrderItemRecord | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const activeVariants = useMemo(
    () => variants.filter((v) => v.isActive !== false),
    [variants]
  );

  useEffect(() => {
    const activeBrList = branches.filter((b) => b.isActive);
    const pool = activeBrList.length > 0 ? activeBrList : branches;
    if (pool.length === 0) return;
    if (selectedBranchId !== 'ALL' && pool.some((b) => b.id === selectedBranchId)) {
      setNewTicketBranchId(selectedBranchId);
    } else if (!pool.some((b) => b.id === newTicketBranchId)) {
      setNewTicketBranchId(pool[0].id);
    }
  }, [branches, selectedBranchId, newTicketBranchId]);

  useEffect(() => {
    if (activeVariants.length === 0) {
      if (newTicketVariantId) setNewTicketVariantId('');
    } else if (!activeVariants.some((v) => v.id === newTicketVariantId)) {
      setNewTicketVariantId(activeVariants[0].id);
    }
  }, [activeVariants, newTicketVariantId]);

  const [paymentModalOrder, setPaymentModalOrder] = useState<OrderItemRecord | null>(null);
  const [settlementMethod, setSettlementMethod] = useState<PaymentMethod>(PaymentMethod.CASH);
  const [settlementAmount, setSettlementAmount] = useState('');
  const [settlementNote, setSettlementNote] = useState('');
  const [settlementBusy, setSettlementBusy] = useState(false);

  // Custom Ship / Courier + Resi Modal
  const [shipModalOrder, setShipModalOrder] = useState<OrderItemRecord | null>(null);
  const [shipCourier, setShipCourier] = useState('Kurir Toko');
  const [shipAwb, setShipAwb] = useState('');
  const [shipBusy, setShipBusy] = useState(false);

  // Edit Shipping Cost Modal
  const [editShipModalOrder, setEditShipModalOrder] = useState<OrderItemRecord | null>(null);
  const [editShipCost, setEditShipCost] = useState('0');
  const [editShipNote, setEditShipNote] = useState('');
  const [editShipMethod, setEditShipMethod] = useState<DeliveryMethod>('STORE_COURIER');
  const [editShipBusy, setEditShipBusy] = useState(false);

  // Manual WA / IG Order Modal
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualBranchId, setManualBranchId] = useState(
    selectedBranchId !== 'ALL'
      ? selectedBranchId
      : branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? ''
  );
  const [manualCustomerName, setManualCustomerName] = useState('');
  const [manualCustomerWa, setManualCustomerWa] = useState('');
  const [manualDelivery, setManualDelivery] = useState<DeliveryMethod>('STORE_COURIER');
  const [manualAddress, setManualAddress] = useState('');
  const [manualShipCost, setManualShipCost] = useState('0');
  const [manualShipNote, setManualShipNote] = useState('');
  const [manualDiscount, setManualDiscount] = useState('0');
  const [manualPayMethod, setManualPayMethod] = useState<PaymentMethod>(PaymentMethod.BANK_TRANSFER);
  const [manualPriceTier, setManualPriceTier] = useState<PriceTierType>(PriceTierType.RETAIL);
  const [manualMarkPaid, setManualMarkPaid] = useState(false);
  const [manualBuyerNote, setManualBuyerNote] = useState('');
  const [manualSelectedVariantId, setManualSelectedVariantId] = useState(
    variants.find((v) => v.isActive !== false)?.id ?? ''
  );
  const [manualQtyInput, setManualQtyInput] = useState('1');
  const [manualItems, setManualItems] = useState<Array<{ variantId: string; qty: number }>>([]);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const availableManualPayMethods = useMemo(() => {
    const candidates = [
      { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank' },
      { value: PaymentMethod.QRIS, label: 'QRIS' },
      { value: PaymentMethod.CASH, label: 'Tunai (Cash)' },
      { value: PaymentMethod.E_WALLET, label: 'E-Wallet' },
      { value: PaymentMethod.VIRTUAL_ACCOUNT, label: 'Virtual Account' },
    ];
    const filtered = candidates.filter((c) => isPaymentMethodEnabled(c.value, storeSettings));
    return filtered.length > 0 ? filtered : [candidates[0]];
  }, [storeSettings]);

  const manualOrderSummary = useMemo(() => {
    const lines = manualItems
      .map((item) => {
        const v = variants.find((x) => x.id === item.variantId);
        if (!v) return null;
        const unitPrice = resolveUnitPrice(
          v,
          item.qty,
          manualPriceTier,
          storeSettings.enabledPriceTiers
        );
        return {
          ...item,
          variant: v,
          unitPrice,
          lineSubtotal: decMulInt(unitPrice, item.qty),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const subtotal = decSum(lines.map((l) => l.lineSubtotal));
    const rawDisc = parseRupiahToInt(manualDiscount);
    const clampedDisc = Math.min(rawDisc, Number(subtotal)).toFixed(2);
    const taxable = decSub(subtotal, clampedDisc);
    const tax = calculateOptionalTax(taxable, storeSettings);
    const ship =
      manualDelivery === 'PICKUP'
        ? '0.00'
        : parseRupiahToDecimalStr(manualShipCost);
    const grandTotal = decAdd(decAdd(taxable, tax), ship);
    return { lines, subtotal, discount: clampedDisc, tax, ship, grandTotal };
  }, [manualItems, variants, manualPriceTier, manualDiscount, manualDelivery, manualShipCost, storeSettings]);

  const [cancelModalOrder, setCancelModalOrder] = useState<OrderItemRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelRestock, setCancelRestock] = useState(true);
  const [cancelBusy, setCancelBusy] = useState(false);

  useModalEscape(Boolean(shipModalOrder), () => setShipModalOrder(null));
  useModalEscape(Boolean(editShipModalOrder), () => setEditShipModalOrder(null));
  useModalEscape(Boolean(paymentModalOrder), () => setPaymentModalOrder(null));
  useModalEscape(Boolean(cancelModalOrder), () => setCancelModalOrder(null));
  useModalEscape(manualModalOpen, () => setManualModalOpen(false));

  const branchOrders = useMemo(() => {
    return selectedBranchId === 'ALL'
      ? orders
      : orders.filter((o) => o.branchId === selectedBranchId);
  }, [orders, selectedBranchId]);

  const orderQueueStats = useMemo(() => {
    let pendingCount = 0;
    let paidCount = 0;
    let shippedCount = 0;
    let unpaidCount = 0;
    let unpaidTotal = '0.00';
    for (const o of branchOrders) {
      if (o.status === OrderStatus.PENDING) pendingCount += 1;
      if (o.status === OrderStatus.PAID) paidCount += 1;
      if (o.status === OrderStatus.SHIPPED) shippedCount += 1;
      if (
        o.status !== OrderStatus.CANCELLED &&
        o.status !== OrderStatus.REFUNDED &&
        decCompare(o.remainingBalance, '0.00') > 0
      ) {
        unpaidCount += 1;
        unpaidTotal = decAdd(unpaidTotal, o.remainingBalance);
      }
    }
    return { pendingCount, paidCount, shippedCount, unpaidCount, unpaidTotal };
  }, [branchOrders]);

  const scopedOrders = useMemo(() => {
    const byBranch = branchOrders;
    const q = orderSearch.trim().toLowerCase();

    return byBranch.filter((o) => {
      if (statusFilter === 'CANCELLED') {
        if (o.status !== OrderStatus.CANCELLED && o.status !== OrderStatus.REFUNDED) return false;
      } else if (statusFilter === 'UNPAID') {
        if (
          o.status === OrderStatus.CANCELLED ||
          o.status === OrderStatus.REFUNDED ||
          decCompare(o.remainingBalance, '0.00') <= 0
        ) {
          return false;
        }
      } else if (statusFilter !== 'ALL' && o.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        o.orderCode.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        o.customerWhatsapp.toLowerCase().includes(q) ||
        (o.awbNumber ?? '').toLowerCase().includes(q) ||
        o.items.some(
          (i) => i.sku.toLowerCase().includes(q) || i.productName.toLowerCase().includes(q)
        )
      );
    });
  }, [orders, selectedBranchId, statusFilter, orderSearch]);

  const activeOrder =
    scopedOrders.find((o) => o.id === selectedOrderId) ?? scopedOrders[0];
  const activeTemplate =
    templates.find((t) => t.id === selectedTemplateId) ?? templates[0];
  const activeInquiry =
    inquiries.find((i) => i.id === activeInquiryId) ?? inquiries[0];

  useEffect(() => {
    setTemplateDraft(activeTemplate?.bodyTemplate ?? '');
  }, [activeTemplate?.id, activeTemplate?.bodyTemplate]);

  const templateDirty = Boolean(
    activeTemplate && templateDraft !== activeTemplate.bodyTemplate
  );

  const renderedPreview = useMemo(() => {
    if (!activeOrder || !activeTemplate) return '';
    return renderWhatsAppTemplate(templateDraft, activeOrder, storeSettings.taxName);
  }, [activeOrder, activeTemplate, templateDraft, storeSettings.taxName]);

  const handleSaveTemplateDraft = async () => {
    if (!activeTemplate) return;
    setDraftError(null);
    setTemplateSaving(true);
    try {
      await onUpdateTemplate({ ...activeTemplate, bodyTemplate: templateDraft });
      setActionFeedback({
        type: 'success',
        message: `Template "${activeTemplate.name}" berhasil disimpan.`,
      });
    } catch (err) {
      setDraftError(
        err instanceof Error ? err.message : 'Gagal menyimpan perubahan template pesan.'
      );
    } finally {
      setTemplateSaving(false);
    }
  };

  const handleAdvanceStatus = async (
    order: OrderItemRecord,
    nextStatus: OrderStatus,
    options?: { courierName?: string; awbNumber?: string }
  ) => {
    setActionFeedback(null);
    setBusyOrderId(order.id);
    try {
      await onAdvanceOrderStatus(order.id, nextStatus, options);
      setActionFeedback({
        type: 'success',
        message: `Status pesanan ${order.orderCode} diperbarui menjadi ${STATUS_LABELS[nextStatus] ?? nextStatus}.`,
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal memperbarui status pesanan.',
      });
    } finally {
      setBusyOrderId(null);
    }
  };

  const openShipModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
    setModalError(null);
    setShipModalOrder(order);
    setShipCourier(order.courierName || 'Kurir Toko');
    setShipAwb(order.awbNumber || '');
  };

  const handleShipOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shipModalOrder) return;
    setShipBusy(true);
    setModalError(null);
    setActionFeedback(null);
    setBusyOrderId(shipModalOrder.id);
    try {
      await onAdvanceOrderStatus(shipModalOrder.id, OrderStatus.SHIPPED, {
        courierName: shipCourier.trim() || undefined,
        awbNumber: shipAwb.trim() || undefined,
      });
      setActionFeedback({
        type: 'success',
        message: `Pesanan ${shipModalOrder.orderCode} berhasil ditandai Dikirim.`,
      });
      setShipModalOrder(null);
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Gagal memperbarui status pengiriman pesanan.'
      );
    } finally {
      setShipBusy(false);
      setBusyOrderId(null);
    }
  };

  const openEditShippingModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
    setModalError(null);
    setEditShipModalOrder(order);
    setEditShipCost(String(Math.round(Number(order.shippingCost) || 0)));
    setEditShipNote(order.shippingNote || '');
    setEditShipMethod(order.deliveryMethod ?? 'STORE_COURIER');
  };

  const handleEditShippingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editShipModalOrder || !onUpdateOrderShipping) return;
    const costStr = editShipMethod === 'PICKUP' ? '0.00' : parseRupiahToDecimalStr(editShipCost);
    setEditShipBusy(true);
    setModalError(null);
    setActionFeedback(null);
    try {
      await onUpdateOrderShipping(editShipModalOrder.id, {
        shippingCost: costStr,
        shippingNote: editShipNote.trim() || 'Ongkir disesuaikan admin',
        deliveryMethod: editShipMethod,
      });
      setActionFeedback({
        type: 'success',
        message: `Ongkir pesanan ${editShipModalOrder.orderCode} diperbarui dan jurnal penyesuaian dicatat.`,
      });
      setEditShipModalOrder(null);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal memperbarui ongkir.');
    } finally {
      setEditShipBusy(false);
    }
  };

  const openManualOrderModal = () => {
    const activeBr =
      selectedBranchId !== 'ALL'
        ? selectedBranchId
        : branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? '';
    setManualBranchId(activeBr);
    setManualCustomerName('');
    setManualCustomerWa('');
    setManualDelivery('STORE_COURIER');
    setManualAddress('');
    setManualShipCost('0');
    setManualShipNote('');
    setManualDiscount('0');
    setManualPayMethod(availableManualPayMethods[0]?.value ?? PaymentMethod.BANK_TRANSFER);
    setManualPriceTier(PriceTierType.RETAIL);
    setManualMarkPaid(false);
    setManualBuyerNote('');
    setManualSelectedVariantId(variants.find((v) => v.isActive !== false)?.id ?? '');
    setManualQtyInput('1');
    setManualItems([]);
    setManualError(null);
    setActionFeedback(null);
    setManualModalOpen(true);
  };

  const handleAddManualItem = () => {
    const qty = Math.max(1, parseInt(manualQtyInput, 10) || 1);
    if (!manualSelectedVariantId) return;
    setManualItems((prev) => {
      const existing = prev.find((i) => i.variantId === manualSelectedVariantId);
      if (existing) {
        return prev.map((i) =>
          i.variantId === manualSelectedVariantId ? { ...i, qty: i.qty + qty } : i
        );
      }
      return [...prev, { variantId: manualSelectedVariantId, qty }];
    });
    setManualQtyInput('1');
  };

  const handleCreateManualOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateManualOrder) return;
    setManualError(null);
    if (manualItems.length === 0) {
      setManualError('Tambahkan minimal 1 produk ke pesanan manual.');
      return;
    }
    if (!manualCustomerName.trim() || !manualCustomerWa.trim()) {
      setManualError('Nama pelanggan dan nomor WhatsApp wajib diisi.');
      return;
    }
    if (manualDelivery !== 'PICKUP' && !manualAddress.trim()) {
      setManualError('Alamat pengiriman wajib diisi untuk opsi antar/COD.');
      return;
    }
    const shipStr = manualDelivery === 'PICKUP' ? '0.00' : parseRupiahToDecimalStr(manualShipCost);
    const discNum = parseRupiahToInt(manualDiscount);
    if (discNum > Number(manualOrderSummary.subtotal)) {
      setManualError('Nominal diskon tidak boleh melebihi subtotal produk.');
      return;
    }
    setManualBusy(true);
    setActionFeedback(null);
    try {
      const created = await onCreateManualOrder({
        branchId: manualBranchId,
        channel: SalesChannel.WHATSAPP,
        customerName: manualCustomerName.trim(),
        customerWhatsapp: manualCustomerWa.trim(),
        shippingAddress:
          manualDelivery === 'PICKUP' ? 'Ambil di Toko' : manualAddress.trim(),
        buyerNote: manualBuyerNote.trim() || undefined,
        deliveryMethod: manualDelivery,
        manualShippingCost: shipStr,
        shippingNote: manualShipNote.trim() || undefined,
        discountTotal: discNum > 0 ? discNum.toFixed(2) : undefined,
        paymentMethod: manualDelivery === 'COD' ? PaymentMethod.COD : manualPayMethod,
        markPaidImmediately: manualDelivery !== 'COD' && manualMarkPaid,
        items: manualItems.map((i) => ({
          variantId: i.variantId,
          qty: i.qty,
          tierType: manualPriceTier,
        })),
      });
      setSelectedOrderId(created.id);
      setManualModalOpen(false);
      setManualError(null);
      setActionFeedback({
        type: 'success',
        message: `Pesanan WhatsApp ${created.orderCode} berhasil dibuat (${formatIDR(created.grandTotal)}). Stok & jurnal otomatis tercatat.`,
      });
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Gagal membuat pesanan manual.');
    } finally {
      setManualBusy(false);
    }
  };

  const openPaymentModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
    setModalError(null);
    setPaymentModalOrder(order);
    setSettlementMethod(
      order.deliveryMethod === 'COD' ? PaymentMethod.CASH : PaymentMethod.BANK_TRANSFER
    );
    setSettlementAmount(order.remainingBalance);
    setSettlementNote('');
  };

  const handleConfirmPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalOrder || !onConfirmPayment) return;
    setSettlementBusy(true);
    setModalError(null);
    setActionFeedback(null);
    try {
      const normalizedSettlement = settlementAmount.trim()
        ? parseRupiahToDecimalStr(settlementAmount)
        : paymentModalOrder.remainingBalance;
      await onConfirmPayment(paymentModalOrder.id, {
        paymentMethod: settlementMethod,
        amount: normalizedSettlement,
        note: settlementNote.trim() || undefined,
      });
      setActionFeedback({
        type: 'success',
        message: `Pelunasan pesanan ${paymentModalOrder.orderCode} berhasil dicatat dan dijurnal otomatis.`,
      });
      setPaymentModalOrder(null);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal mencatat pelunasan.');
    } finally {
      setSettlementBusy(false);
    }
  };

  const openCancelModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
    setModalError(null);
    setCancelModalOrder(order);
    setCancelReason('');
    setCancelRestock(true);
  };

  const handleCancelOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelModalOrder || !onCancelOrder) return;
    setCancelBusy(true);
    setModalError(null);
    setActionFeedback(null);
    try {
      await onCancelOrder(cancelModalOrder.id, {
        reason: cancelReason.trim() || 'Dibatalkan oleh admin',
        restockItems: cancelRestock,
      });
      setActionFeedback({
        type: 'success',
        message: `Pesanan ${cancelModalOrder.orderCode} telah dibatalkan${cancelRestock ? ' dan stok dikembalikan' : ''} beserta jurnal baliknya.`,
      });
      setCancelModalOrder(null);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal membatalkan pesanan.');
    } finally {
      setCancelBusy(false);
    }
  };

  const handleDraftWithGemini = async () => {
    if (!activeTemplate || !draftInstruction.trim()) return;
    setDraftLoading(true);
    setDraftError(null);
    try {
      const res = await fetch(apiUrl('/api/ai/draft-template'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ instruction: draftInstruction.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal membuat draf template.');
      if (data.text) {
        await onUpdateTemplate({ ...activeTemplate, bodyTemplate: data.text });
      }
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : 'Gagal menghubungi server AI.');
    } finally {
      setDraftLoading(false);
    }
  };

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeInquiry || !chatMessage.trim()) return;
    setActionFeedback(null);
    const effectiveSender: 'ADMIN_KASIR' | 'RESTOCKER' = canManagePaymentsAndCancel
      ? 'ADMIN_KASIR'
      : 'RESTOCKER';
    try {
      await onSendInquiryMessage(activeInquiry.id, effectiveSender, chatMessage.trim());
      setChatMessage('');
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal mengirim pesan koordinasi.',
      });
    }
  };

  const handleCreateTicketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetBranchId =
      newTicketBranchId ||
      (selectedBranchId !== 'ALL'
        ? selectedBranchId
        : branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? '');
    const selectedVar = activeVariants.find((v) => v.id === newTicketVariantId);
    const sku = selectedVar ? selectedVar.sku : newTicketManualSku.trim();
    const productName = selectedVar ? selectedVar.productName : newTicketManualProduct.trim();
    const initialMessage = newTicketMessage.trim();

    if (!targetBranchId || !sku || !productName || !initialMessage) {
      setActionFeedback({
        type: 'error',
        message: 'Cabang, produk/SKU, dan pesan koordinasi awal wajib diisi.',
      });
      return;
    }

    setNewTicketBusy(true);
    setActionFeedback(null);
    try {
      let created: StockInquiryItem | undefined;
      if (onCreateInquiry) {
        const res = await onCreateInquiry({
          branchId: targetBranchId,
          sku,
          productName,
          initialMessage,
        });
        if (res) created = res;
      } else {
        const res = await fetch(apiUrl('/api/inquiries'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${staffToken}`,
          },
          body: JSON.stringify({
            branchId: targetBranchId,
            sku,
            productName,
            initialMessage,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Gagal membuat tiket koordinasi baru.');
        created = data.inquiry;
      }

      if (created?.id) {
        setActiveInquiryId(created.id);
      }
      setNewTicketMessage('');
      setNewTicketManualSku('');
      setNewTicketManualProduct('');
      setNewTicketOpen(false);
      setActionFeedback({
        type: 'success',
        message: `Tiket koordinasi ${created?.ticketCode ?? ''} berhasil dibuat.`,
      });
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal membuat tiket koordinasi baru.',
      });
    } finally {
      setNewTicketBusy(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Pesanan, Pelunasan &amp; WhatsApp Operasional
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Kelola antrean pesanan, input order WA/IG manual, konfirmasi pelunasan COD/PO, ubah ongkir &amp; resi, serta kirim pesan WhatsApp langsung.
          </p>
        </div>
        {canManagePaymentsAndCancel && onCreateManualOrder && (
          <button
            type="button"
            onClick={openManualOrderModal}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-800 hover:to-emerald-800 rounded-xl whitespace-nowrap shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Catat Pesanan WA / Manual
          </button>
        )}
      </div>

      {actionFeedback && (
        <div
          role={actionFeedback.type === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-sm ${
            actionFeedback.type === 'success'
              ? 'bg-teal-50 border-teal-200 text-teal-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{actionFeedback.message}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            aria-label="Tutup notifikasi"
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Clickable Order Action Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === OrderStatus.PENDING ? 'ALL' : OrderStatus.PENDING))}
          className={`text-left border rounded-2xl p-3.5 sm:p-4 shadow-2xs transition-all ${
            statusFilter === OrderStatus.PENDING
              ? 'bg-amber-50 border-amber-300 ring-1 ring-amber-300'
              : 'bg-white border-slate-200/85 hover:bg-amber-50/40'
          }`}
        >
          <div className="text-[11px] font-semibold text-amber-800 truncate">Menunggu Bayar / COD</div>
          <div className="text-base sm:text-lg font-bold font-mono text-amber-900 mt-0.5 tabular-nums">
            {orderQueueStats.pendingCount} pesanan
          </div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === OrderStatus.PAID ? 'ALL' : OrderStatus.PAID))}
          className={`text-left border rounded-2xl p-3.5 sm:p-4 shadow-2xs transition-all ${
            statusFilter === OrderStatus.PAID
              ? 'bg-teal-50 border-teal-300 ring-1 ring-teal-300'
              : 'bg-white border-slate-200/85 hover:bg-teal-50/40'
          }`}
        >
          <div className="text-[11px] font-semibold text-teal-800 truncate">Sudah Dibayar (Siap Kemas)</div>
          <div className="text-base sm:text-lg font-bold font-mono text-teal-900 mt-0.5 tabular-nums">
            {orderQueueStats.paidCount} pesanan
          </div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === OrderStatus.SHIPPED ? 'ALL' : OrderStatus.SHIPPED))}
          className={`text-left border rounded-2xl p-3.5 sm:p-4 shadow-2xs transition-all ${
            statusFilter === OrderStatus.SHIPPED
              ? 'bg-sky-50 border-sky-300 ring-1 ring-sky-300'
              : 'bg-white border-slate-200/85 hover:bg-sky-50/40'
          }`}
        >
          <div className="text-[11px] font-semibold text-sky-800 truncate">Sedang Dikirim</div>
          <div className="text-base sm:text-lg font-bold font-mono text-sky-900 mt-0.5 tabular-nums">
            {orderQueueStats.shippedCount} pesanan
          </div>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter((prev) => (prev === 'UNPAID' ? 'ALL' : 'UNPAID'))}
          className={`text-left border rounded-2xl p-3.5 sm:p-4 shadow-2xs transition-all ${
            statusFilter === 'UNPAID'
              ? 'bg-rose-50 border-rose-300 ring-1 ring-rose-300'
              : 'bg-white border-slate-200/85 hover:bg-rose-50/40'
          }`}
        >
          <div className="text-[11px] font-semibold text-rose-800 truncate">
            Tagihan Belum Lunas ({orderQueueStats.unpaidCount})
          </div>
          <div className="text-base sm:text-lg font-bold font-mono text-rose-900 mt-0.5 tabular-nums truncate">
            {formatIDR(orderQueueStats.unpaidTotal)}
          </div>
        </button>
      </div>

      {/* Picking List & Order Lifecycle Queue */}
      <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs">
        <div className="px-4 sm:px-5 py-4 border-b border-slate-200/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Antrean Pesanan, Pelunasan &amp; Pengiriman
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Menampilkan {scopedOrders.length} pesanan sesuai filter aktif
              </p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <label htmlFor="wa-order-search" className="sr-only">
                Cari kode pesanan, pelanggan, WA, atau SKU
              </label>
              <input
                id="wa-order-search"
                type="text"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Cari kode pesanan, pelanggan, WA..."
                className="w-full pl-9 pr-3 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>

          <div className="flex flex-nowrap overflow-x-auto pb-1 sm:flex-wrap items-center gap-1.5 max-w-full">
            {STATUS_FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {scopedOrders.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            Tidak ada pesanan yang cocok dengan filter saat ini.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {scopedOrders.map((order) => {
              const hasBalance = decCompare(order.remainingBalance, '0.00') > 0;
              const isTerminal =
                order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED;
              const isBusy = busyOrderId === order.id;

              return (
                <div
                  key={order.id}
                  className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold text-slate-900">
                      <span className="font-mono">{order.orderCode}</span>
                      {order.resellerName && (
                        <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200">
                          Reseller: {order.resellerName}
                        </span>
                      )}
                      <span className="text-slate-300">·</span>
                      <span>{order.customerName}</span>
                      <span className="text-xs font-mono font-normal text-slate-500">
                        ({order.customerWhatsapp})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
                      <span>{order.branchName}</span>
                      <span>·</span>
                      <span>{order.orderType}</span>
                      <span>·</span>
                      <span className="font-semibold text-slate-900">
                        {STATUS_LABELS[order.status] ?? order.status}
                      </span>
                      {order.awbNumber && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-slate-700">Resi: {order.awbNumber}</span>
                        </>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 font-mono truncate">
                      {order.items
                        .map((i) => `[${i.sku}] ×${i.qty} (Rak ${i.binLocation})`)
                        .join(' | ')}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums pt-0.5">
                      <span className="text-slate-700 font-mono font-medium">
                        Total: {formatIDR(order.grandTotal)}
                      </span>
                      <span className="text-teal-800 font-mono">
                        Dibayar: {formatIDR(order.paidAmount)}
                      </span>
                      {hasBalance && !isTerminal && (
                        <span className="text-amber-700 font-mono font-semibold">
                          Sisa Tagihan: {formatIDR(order.remainingBalance)}
                        </span>
                      )}
                      {order.cancelReason && (
                        <span className="text-red-700">Alasan: {order.cancelReason}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setReceiptOrder(order)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Cetak Nota
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedOrderId(order.id)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                    >
                      Pratinjau WA
                    </button>

                    {canManagePaymentsAndCancel &&
                      onUpdateOrderShipping &&
                      !isTerminal &&
                      order.status !== OrderStatus.SHIPPED &&
                      order.status !== OrderStatus.COMPLETED && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openEditShippingModal(order)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <Pencil className="w-3 h-3" />
                        Ubah Ongkir
                      </button>
                    )}

                    {canManagePaymentsAndCancel && onConfirmPayment && hasBalance && !isTerminal && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openPaymentModal(order)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        Konfirmasi Pelunasan
                      </button>
                    )}

                    {canManagePaymentsAndCancel &&
                      (order.status === OrderStatus.PAID ||
                        (order.status === OrderStatus.PENDING && order.deliveryMethod === 'COD')) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleAdvanceStatus(order, OrderStatus.PACKED)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <PackageCheck className="w-3.5 h-3.5" />
                        Siap Kirim (PACKED)
                      </button>
                    )}

                    {canManagePaymentsAndCancel && order.status === OrderStatus.PACKED && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openShipModal(order)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        Kirim &amp; Input Resi
                      </button>
                    )}

                    {canManagePaymentsAndCancel && order.status === OrderStatus.SHIPPED && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleAdvanceStatus(order, OrderStatus.COMPLETED)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Tandai Selesai
                      </button>
                    )}

                    {canManagePaymentsAndCancel && onCancelOrder && !isTerminal && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openCancelModal(order)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Batal / Retur
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Template Engine & Live Renderer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Editor Template Pesan WhatsApp
            </h2>
            <select
              aria-label="Pilih template pesan"
              value={activeTemplate?.id ?? ''}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          {canManagePaymentsAndCancel && (
            <div className="flex flex-wrap gap-2">
              <label htmlFor="ai-tpl-prompt" className="sr-only">
                Instruksi draf template Gemini
              </label>
              <input
                id="ai-tpl-prompt"
                type="text"
                value={draftInstruction}
                onChange={(e) => setDraftInstruction(e.target.value)}
                className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
              <button
                type="button"
                disabled={draftLoading}
                onClick={handleDraftWithGemini}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {draftLoading ? 'Menyusun...' : 'Draf Gemini'}
              </button>
            </div>
          )}
          {draftError && <p className="text-xs text-red-700">{draftError}</p>}

          {activeTemplate && (
            <div className="space-y-2.5">
              <textarea
                aria-label="Isi template pesan WhatsApp"
                rows={9}
                readOnly={!canManagePaymentsAndCancel}
                value={templateDraft}
                onChange={(e) => {
                  if (!canManagePaymentsAndCancel) return;
                  setDraftError(null);
                  setTemplateDraft(e.target.value);
                }}
                className={`w-full p-3 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600 ${
                  !canManagePaymentsAndCancel ? 'bg-slate-50 text-slate-700' : ''
                }`}
              />
              {canManagePaymentsAndCancel && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {['{{customer_name}}', '{{order_code}}', '{{grand_total}}', '{{awb_number}}'].map(
                      (ph) => (
                        <button
                          key={ph}
                          type="button"
                          onClick={() => setTemplateDraft((prev) => `${prev}${prev.endsWith(' ') ? '' : ' '}${ph}`)}
                          className="px-1.5 py-0.5 text-[10px] font-mono text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                        >
                          {ph}
                        </button>
                      )
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={templateSaving || !templateDirty}
                    onClick={() => void handleSaveTemplateDraft()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md whitespace-nowrap"
                  >
                    {templateSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    {templateSaving ? 'Menyimpan...' : templateDirty ? 'Simpan Template' : 'Tersimpan'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Hasil Render Otomatis (WA Preview)
              </h2>
              {activeOrder && (
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {activeOrder.orderCode} · {activeOrder.customerName} ({activeOrder.customerWhatsapp})
                </span>
              )}
            </div>
            {activeOrder && renderedPreview && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(renderedPreview);
                    setCopiedPreview(true);
                    window.setTimeout(() => setCopiedPreview(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                >
                  {copiedPreview ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedPreview ? 'Tersalin' : 'Salin'}
                </button>
                <a
                  href={(() => {
                    const phone = normalizeWaPhone(activeOrder.customerWhatsapp || '');
                    const encoded = encodeURIComponent(renderedPreview);
                    return phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
                  })()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Kirim ke WA Pembeli
                </a>
              </div>
            )}
          </div>
          <pre className="p-4 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md whitespace-pre-wrap text-slate-800 leading-relaxed min-h-[240px]">
            {renderedPreview || 'Pilih pesanan di atas untuk melihat pratinjau pesan WhatsApp.'}
          </pre>
        </div>
      </div>

      {/* Internal Staff Chat: Admin/Kasir <-> Restocker */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare className="w-4 h-4 text-teal-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Chat Internal Admin/Kasir ↔ Restocker
              {activeInquiry ? ` (${activeInquiry.ticketCode})` : ''}
            </h2>
            {inquiries.length > 1 && (
              <select
                aria-label="Pilih tiket koordinasi internal"
                value={activeInquiry?.id ?? ''}
                onChange={(e) => setActiveInquiryId(e.target.value)}
                className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white font-mono"
              >
                {inquiries.map((inq) => (
                  <option key={inq.id} value={inq.id}>
                    {inq.ticketCode} · {inq.sku}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {activeInquiry && (
              <div className="text-xs text-slate-500">
                Konteks SKU: <span className="font-mono text-slate-800">{activeInquiry.sku}</span> ·{' '}
                {activeInquiry.branchName}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                setNewTicketOpen((prev) => !prev);
                if (!newTicketBranchId) {
                  setNewTicketBranchId(
                    selectedBranchId !== 'ALL'
                      ? selectedBranchId
                      : branches.find((b) => b.isActive)?.id ?? branches[0]?.id ?? ''
                  );
                }
                if (!newTicketVariantId && activeVariants[0]) {
                  setNewTicketVariantId(activeVariants[0].id);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Tiket Koordinasi Baru
            </button>
          </div>
        </div>

        {newTicketOpen && (
          <form
            onSubmit={handleCreateTicketSubmit}
            className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Buat Tiket Koordinasi Stok Internal
              </h3>
              <button
                type="button"
                onClick={() => setNewTicketOpen(false)}
                aria-label="Tutup form tiket koordinasi baru"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="new-ticket-branch"
                  className="block text-[11px] font-medium text-slate-700 mb-1"
                >
                  Cabang Terkait
                </label>
                <select
                  id="new-ticket-branch"
                  required
                  value={newTicketBranchId}
                  onChange={(e) => setNewTicketBranchId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  {(branches.filter((b) => b.isActive).length > 0
                    ? branches.filter((b) => b.isActive)
                    : branches
                  ).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </div>
              {activeVariants.length > 0 ? (
                <div>
                  <label
                    htmlFor="new-ticket-variant"
                    className="block text-[11px] font-medium text-slate-700 mb-1"
                  >
                    Produk / SKU
                  </label>
                  <select
                    id="new-ticket-variant"
                    required
                    value={newTicketVariantId}
                    onChange={(e) => setNewTicketVariantId(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {activeVariants.map((v) => (
                      <option key={v.id} value={v.id}>
                        [{v.sku}] {v.productName} ({v.variantName})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={newTicketManualSku}
                    onChange={(e) => setNewTicketManualSku(e.target.value)}
                    placeholder="Kode SKU"
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md font-mono"
                  />
                  <input
                    type="text"
                    required
                    value={newTicketManualProduct}
                    onChange={(e) => setNewTicketManualProduct(e.target.value)}
                    placeholder="Nama Produk"
                    className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <label htmlFor="new-ticket-message" className="sr-only">
                Pesan koordinasi awal
              </label>
              <input
                id="new-ticket-message"
                type="text"
                required
                value={newTicketMessage}
                onChange={(e) => setNewTicketMessage(e.target.value)}
                placeholder="Contoh: Mohon konfirmasi ketersediaan stok siap jual sebelum pesanan grosir..."
                className="flex-1 min-w-[220px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={newTicketBusy}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap disabled:opacity-60"
              >
                {newTicketBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Buat Tiket
              </button>
            </div>
          </form>
        )}

        {activeInquiry ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold text-slate-800">
                  {activeInquiry.ticketCode}
                </span>
                <span className="text-slate-600">
                  {activeInquiry.productName} ({activeInquiry.sku}) · {activeInquiry.branchName}
                </span>
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-semibold rounded ${
                    activeInquiry.status === 'RESOLVED'
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                  }`}
                >
                  {activeInquiry.status === 'RESOLVED' ? 'Selesai' : 'Aktif'}
                </span>
              </div>
              {onUpdateInquiryStatus && (
                <button
                  type="button"
                  onClick={async () => {
                    setActionFeedback(null);
                    try {
                      await onUpdateInquiryStatus(
                        activeInquiry.id,
                        activeInquiry.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED'
                      );
                    } catch (err) {
                      setActionFeedback({
                        type: 'error',
                        message:
                          err instanceof Error
                            ? err.message
                            : 'Gagal memperbarui status tiket koordinasi.',
                      });
                    }
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded whitespace-nowrap"
                >
                  {activeInquiry.status === 'RESOLVED' ? 'Buka Lagi' : 'Tandai Selesai'}
                </button>
              )}
            </div>

            <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
              {activeInquiry.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`p-3 rounded-md border text-sm ${
                    msg.senderType === 'SYSTEM'
                      ? 'bg-slate-50 border-slate-200 text-xs text-slate-600'
                      : msg.senderType === 'RESTOCKER'
                        ? 'bg-teal-50/60 border-teal-200 text-slate-900 ml-3 sm:ml-8'
                        : msg.senderType === 'RESELLER'
                          ? 'bg-indigo-50/70 border-indigo-200 text-slate-900 mr-3 sm:mr-8'
                          : 'bg-white border-slate-200 text-slate-900 mr-3 sm:mr-8'
                  }`}
                >
                  <div className="flex justify-between gap-2 text-xs text-slate-500 mb-1">
                    <span className="font-medium text-slate-700">{msg.senderLabel}</span>
                    <span className="font-mono shrink-0">{msg.timestamp}</span>
                  </div>
                  <p className="leading-relaxed">{msg.body}</p>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleChatSubmit}
              className="flex flex-wrap gap-2 pt-2 border-t border-slate-100"
            >
              <span className="inline-flex items-center min-h-[40px] px-3 py-2 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-md whitespace-nowrap">
                Pengirim: {canManagePaymentsAndCancel ? 'Admin / Kasir' : 'Restocker'}
              </span>
              <label htmlFor="wa-chat-input" className="sr-only">
                Pesan chat internal
              </label>
              <input
                id="wa-chat-input"
                type="text"
                value={chatMessage}
                onChange={(e) => setChatMessage(e.target.value)}
                placeholder="Tulis koordinasi ketersediaan stok, estimasi kirim, atau pesanan..."
                className="flex-1 min-w-[200px] min-h-[40px] px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                Kirim
              </button>
            </form>
          </>
        ) : (
          <p className="text-xs text-slate-500 py-4 text-center">
            Belum ada tiket koordinasi internal. Klik &ldquo;Tiket Koordinasi Baru&rdquo; untuk memulai.
          </p>
        )}
      </div>

      {/* Modal: Konfirmasi Pelunasan COD / Transfer / PO */}
      {paymentModalOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settle-payment-title"
        >
          <form
            onSubmit={handleConfirmPaymentSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="settle-payment-title" className="text-base font-semibold text-slate-900">
                Konfirmasi Pelunasan
              </h3>
              <button
                type="button"
                onClick={() => setPaymentModalOrder(null)}
                aria-label="Tutup modal pelunasan"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {modalError && (
                <div className="bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs text-red-800">
                  {modalError}
                </div>
              )}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1">
                <div className="font-semibold text-slate-900 font-mono">
                  {paymentModalOrder.orderCode} · {paymentModalOrder.customerName}
                </div>
                <div className="flex justify-between text-slate-600 tabular-nums">
                  <span>Total Tagihan:</span>
                  <span className="font-mono">{formatIDR(paymentModalOrder.grandTotal)}</span>
                </div>
                <div className="flex justify-between text-amber-800 font-semibold tabular-nums">
                  <span>Sisa Tagihan:</span>
                  <span className="font-mono">{formatIDR(paymentModalOrder.remainingBalance)}</span>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settle-method"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Metode Pembayaran Diterima
                </label>
                <select
                  id="settle-method"
                  value={settlementMethod}
                  onChange={(e) => setSettlementMethod(e.target.value as PaymentMethod)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  {SETTLEMENT_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="settle-amount"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Nominal Diterima (IDR)
                </label>
                <input
                  id="settle-amount"
                  type="text"
                  required
                  value={settlementAmount}
                  onChange={(e) => setSettlementAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label
                  htmlFor="settle-note"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Catatan Bukti Bayar (Opsional)
                </label>
                <input
                  id="settle-note"
                  type="text"
                  value={settlementNote}
                  onChange={(e) => setSettlementNote(e.target.value)}
                  placeholder="Contoh: Transfer BCA a.n. Budi / COD diterima kurir"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPaymentModalOrder(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={settlementBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-60"
              >
                {settlementBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Simpan Pelunasan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Batal / Retur Pesanan */}
      {cancelModalOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-order-title"
        >
          <form
            onSubmit={handleCancelOrderSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="cancel-order-title" className="text-base font-semibold text-slate-900">
                Batalkan / Retur Pesanan
              </h3>
              <button
                type="button"
                onClick={() => setCancelModalOrder(null)}
                aria-label="Tutup modal batal pesanan"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              {modalError && (
                <div className="bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs text-red-800">
                  {modalError}
                </div>
              )}
              <p className="text-xs text-slate-600 leading-relaxed">
                Pesanan <span className="font-mono font-semibold text-slate-900">{cancelModalOrder.orderCode}</span>{' '}
                ({cancelModalOrder.customerName}) akan dibatalkan dan sistem akan membuat jurnal balik otomatis agar laporan keuangan tetap seimbang.
              </p>

              <div>
                <label
                  htmlFor="cancel-reason-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  Alasan Pembatalan / Retur
                </label>
                <input
                  id="cancel-reason-input"
                  type="text"
                  required
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Contoh: Pembeli membatalkan sebelum kirim / barang retur"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cancelRestock}
                  onChange={(e) => setCancelRestock(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                <span>
                  Kembalikan stok Ready-Stock (atau kuota Pre-Order) ke cabang{' '}
                  <strong className="text-slate-900">{cancelModalOrder.branchName}</strong>
                </span>
              </label>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelModalOrder(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md"
              >
                Tutup
              </button>
              <button
                type="submit"
                disabled={cancelBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md disabled:opacity-60"
              >
                {cancelBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Konfirmasi Batal / Retur
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Kirim & Input Kurir / Nomor Resi */}
      {shipModalOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ship-order-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShipModalOrder(null);
          }}
        >
          <form
            onSubmit={handleShipOrderSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="ship-order-title" className="text-base font-semibold text-slate-900">
                Kirim Pesanan &amp; Input Resi
              </h3>
              <button
                type="button"
                onClick={() => setShipModalOrder(null)}
                aria-label="Tutup modal kirim"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              {modalError && (
                <div className="bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs text-red-800">
                  {modalError}
                </div>
              )}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                <div className="font-mono font-semibold text-slate-900">
                  {shipModalOrder.orderCode} · {shipModalOrder.customerName}
                </div>
                <div className="text-slate-600 mt-0.5">{shipModalOrder.shippingAddress}</div>
              </div>
              <div>
                <label htmlFor="ship-courier" className="block text-xs font-medium text-slate-700 mb-1">
                  Nama Ekspedisi / Kurir
                </label>
                <input
                  id="ship-courier"
                  type="text"
                  list="umkm-courier-list"
                  value={shipCourier}
                  onChange={(e) => setShipCourier(e.target.value)}
                  placeholder="Contoh: JNE Reguler / J&T / Kurir Toko"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
                <datalist id="umkm-courier-list">
                  <option value="Kurir Toko" />
                  <option value="JNE" />
                  <option value="J&T Express" />
                  <option value="SiCepat" />
                  <option value="AnterAja" />
                  <option value="SPX Express" />
                  <option value="GoSend / GrabExpress" />
                  <option value="Ambil di Toko (Pickup)" />
                </datalist>
              </div>
              <div>
                <label htmlFor="ship-awb" className="block text-xs font-medium text-slate-700 mb-1">
                  Nomor Resi / AWB (opsional — kosongkan untuk Auto-AWB)
                </label>
                <input
                  id="ship-awb"
                  type="text"
                  value={shipAwb}
                  onChange={(e) => setShipAwb(e.target.value)}
                  placeholder="Misal: JP1234567890 atau kosongkan"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShipModalOrder(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={shipBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-60"
              >
                {shipBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Tandai Dikirim
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Ubah Ongkir Pesanan */}
      {editShipModalOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-ship-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditShipModalOrder(null);
          }}
        >
          <form
            onSubmit={handleEditShippingSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="edit-ship-title" className="text-base font-semibold text-slate-900">
                Ubah Ongkos Kirim · {editShipModalOrder.orderCode}
              </h3>
              <button
                type="button"
                onClick={() => setEditShipModalOrder(null)}
                aria-label="Tutup modal ongkir"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              {modalError && (
                <div className="bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs text-red-800">
                  {modalError}
                </div>
              )}
              <div>
                <label htmlFor="edit-ship-method" className="block text-xs font-medium text-slate-700 mb-1">
                  Metode Pengiriman
                </label>
                <select
                  id="edit-ship-method"
                  value={editShipMethod}
                  onChange={(e) => setEditShipMethod(e.target.value as DeliveryMethod)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="STORE_COURIER">Antar / Kurir Toko / Ekspedisi</option>
                  <option value="COD">COD / Ketemuan (Bayar di Tempat)</option>
                  <option value="PICKUP">Ambil di Toko (Rp 0)</option>
                </select>
              </div>
              <div>
                <label htmlFor="edit-ship-cost" className="block text-xs font-medium text-slate-700 mb-1">
                  Ongkos Kirim Aktual (Rp)
                </label>
                <input
                  id="edit-ship-cost"
                  type="text"
                  inputMode="numeric"
                  disabled={editShipMethod === 'PICKUP'}
                  value={editShipMethod === 'PICKUP' ? '0' : editShipCost}
                  onChange={(e) => setEditShipCost(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label htmlFor="edit-ship-note" className="block text-xs font-medium text-slate-700 mb-1">
                  Catatan Ongkir / Kurir
                </label>
                <input
                  id="edit-ship-note"
                  type="text"
                  maxLength={160}
                  value={editShipNote}
                  onChange={(e) => setEditShipNote(e.target.value)}
                  placeholder="Contoh: GoSend Instan 6 km / JNE REG 2 kg"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditShipModalOrder(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={editShipBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-60"
              >
                {editShipBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Simpan Ongkir
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Catat Pesanan Manual (WhatsApp / IG / Telepon) */}
      {manualModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-order-title"
        >
          <form
            onSubmit={handleCreateManualOrderSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-teal-700" />
                <h3 id="manual-order-title" className="text-base font-semibold text-slate-900">
                  Catat Pesanan Manual (WhatsApp / IG / Telepon)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                aria-label="Tutup form pesanan manual"
                className="p-1 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {manualError && (
                <div className="bg-red-50 border border-red-200 rounded-md px-3 py-2 text-xs text-red-800">
                  {manualError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cabang</label>
                  <select
                    value={manualBranchId}
                    onChange={(e) => setManualBranchId(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {(branches.filter((b) => b.isActive).length > 0
                      ? branches.filter((b) => b.isActive)
                      : branches
                    ).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.code} — {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Pelanggan
                  </label>
                  <input
                    type="text"
                    required
                    value={manualCustomerName}
                    onChange={(e) => setManualCustomerName(e.target.value)}
                    placeholder="Ibu Siti / Pak Budi"
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    No. WhatsApp Pembeli
                  </label>
                  <input
                    type="text"
                    required
                    value={manualCustomerWa}
                    onChange={(e) => setManualCustomerWa(e.target.value)}
                    placeholder="081234567890"
                    className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {/* Add Items */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800">Item Pesanan</div>
                  {(storeSettings.enabledPriceTiers.MEMBER ||
                    storeSettings.enabledPriceTiers.WHOLESALE) && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                      <span>Harga:</span>
                      <select
                        value={manualPriceTier}
                        onChange={(e) => setManualPriceTier(e.target.value as PriceTierType)}
                        className="px-2 py-1 text-[11px] bg-white border border-slate-300 rounded"
                      >
                        <option value={PriceTierType.RETAIL}>Eceran</option>
                        {storeSettings.enabledPriceTiers.MEMBER && (
                          <option value={PriceTierType.MEMBER}>Member</option>
                        )}
                        {storeSettings.enabledPriceTiers.WHOLESALE && (
                          <option value={PriceTierType.WHOLESALE}>Grosir / Reseller</option>
                        )}
                      </select>
                    </label>
                  )}
                </div>
                {activeVariants.length === 0 ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-md px-3 py-2 text-xs text-amber-900">
                    Belum ada produk aktif di katalog. Tambahkan produk dulu di menu <strong>Produk &amp; Stok</strong> sebelum mencatat pesanan manual.
                  </div>
                ) : (
                  <div className="flex flex-wrap sm:flex-nowrap gap-2">
                    <select
                      value={manualSelectedVariantId}
                      onChange={(e) => setManualSelectedVariantId(e.target.value)}
                      className="flex-1 min-w-[200px] px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      {activeVariants.map((v) => (
                        <option key={v.id} value={v.id}>
                          [{v.sku}] {v.productName} ({v.variantName}) — {formatIDR(v.basePrice)}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="1"
                      value={manualQtyInput}
                      onChange={(e) => setManualQtyInput(e.target.value)}
                      className="w-20 px-2.5 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md text-center"
                    />
                    <button
                      type="button"
                      onClick={handleAddManualItem}
                      className="px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap"
                    >
                      + Tambah
                    </button>
                  </div>
                )}

                {manualOrderSummary.lines.length > 0 && (
                  <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-md">
                    {manualOrderSummary.lines.map((line) => (
                      <div
                        key={line.variantId}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate font-medium text-slate-800">
                          {line.variant.productName} × {line.qty}{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            (@ {formatIDR(line.unitPrice)})
                          </span>
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-slate-700">
                            {formatIDR(line.lineSubtotal)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setManualItems((prev) =>
                                prev.filter((i) => i.variantId !== line.variantId)
                              )
                            }
                            aria-label="Hapus item"
                            className="p-1 text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Pengiriman</label>
                  <select
                    value={manualDelivery}
                    onChange={(e) => {
                      const next = e.target.value as DeliveryMethod;
                      setManualDelivery(next);
                      if (next === 'COD' || next === 'PICKUP') {
                        setManualShipCost('0');
                      }
                    }}
                    className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    <option value="STORE_COURIER">Kurir Toko / Ekspedisi</option>
                    <option value="COD">COD / Ketemuan (Gratis / Bayar di Tempat)</option>
                    <option value="PICKUP">Ambil di Toko (Rp 0)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Ongkir (Rp)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    disabled={manualDelivery === 'PICKUP'}
                    value={manualDelivery === 'PICKUP' ? '0' : manualShipCost}
                    onChange={(e) => setManualShipCost(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Diskon (Rp)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={manualDiscount}
                    onChange={(e) => setManualDiscount(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {manualDelivery !== 'PICKUP' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {manualDelivery === 'COD' ? 'Lokasi Ketemuan COD' : 'Alamat Pengiriman'}
                    </label>
                    <input
                      type="text"
                      required
                      value={manualAddress}
                      onChange={(e) => setManualAddress(e.target.value)}
                      placeholder={
                        manualDelivery === 'COD'
                          ? 'Contoh: Depan Masjid / Alun-alun / patokan ketemuan'
                          : 'Jl. Mawar No. 5, Kec. ...'
                      }
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {manualDelivery === 'COD' ? 'Catatan Ketemuan (Opsional)' : 'Keterangan Kurir / Ongkir'}
                    </label>
                    <input
                      type="text"
                      value={manualShipNote}
                      onChange={(e) => setManualShipNote(e.target.value)}
                      placeholder={
                        manualDelivery === 'COD'
                          ? 'Misal: Ketemuan jam 16.00'
                          : 'Misal: GoSend / JNE REG'
                      }
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                {manualDelivery !== 'COD' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Metode Pembayaran
                    </label>
                    <select
                      value={manualPayMethod}
                      onChange={(e) => setManualPayMethod(e.target.value as PaymentMethod)}
                      className="w-full px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      {availableManualPayMethods.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Catatan Pesanan (Opsional)
                  </label>
                  <input
                    type="text"
                    value={manualBuyerNote}
                    onChange={(e) => setManualBuyerNote(e.target.value)}
                    placeholder="Order via WA / tanpa pedas / dll"
                    className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {manualDelivery !== 'COD' && (
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualMarkPaid}
                    onChange={(e) => setManualMarkPaid(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <span>Pembeli sudah transfer / bayar lunas (langsung status Dibayar)</span>
                </label>
              )}

              {manualOrderSummary.lines.length > 0 && (
                <div className="bg-teal-50/70 border border-teal-200 rounded-lg p-3 space-y-1 text-xs">
                  <div className="flex justify-between text-slate-700">
                    <span>Subtotal Produk</span>
                    <span className="font-mono">{formatIDR(manualOrderSummary.subtotal)}</span>
                  </div>
                  {decCompare(manualOrderSummary.discount, '0.00') > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Diskon</span>
                      <span className="font-mono">-{formatIDR(manualOrderSummary.discount)}</span>
                    </div>
                  )}
                  {decCompare(manualOrderSummary.tax, '0.00') > 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>{storeSettings.taxName}</span>
                      <span className="font-mono">{formatIDR(manualOrderSummary.tax)}</span>
                    </div>
                  )}
                  {decCompare(manualOrderSummary.ship, '0.00') > 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Ongkir</span>
                      <span className="font-mono">{formatIDR(manualOrderSummary.ship)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-bold text-teal-950 pt-1.5 border-t border-teal-200">
                    <span>Total Tagihan</span>
                    <span className="font-mono">{formatIDR(manualOrderSummary.grandTotal)}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={manualBusy || manualItems.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-50"
              >
                {manualBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Simpan Pesanan WA
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable Nota A4 / Thermal 58mm Modal */}
      <OrderReceiptModal
        order={receiptOrder}
        storeSettings={storeSettings}
        onClose={() => setReceiptOrder(null)}
      />
    </div>
  );
}
