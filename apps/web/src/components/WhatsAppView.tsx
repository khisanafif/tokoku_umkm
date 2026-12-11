import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  CreditCard,
  Loader2,
  MessageSquare,
  PackageCheck,
  Plus,
  Printer,
  Search,
  Send,
  Sparkles,
  Truck,
  X,
} from 'lucide-react';
import { OrderStatus, PaymentMethod } from '@tokoku/shared/enums';
import { decCompare, formatIDR } from '@tokoku/shared/decimal';
import { DEFAULT_STORE_SETTINGS, renderWhatsAppTemplate } from '@tokoku/shared/engine';
import { OrderReceiptModal } from './OrderReceiptModal';
import { apiUrl } from '../lib/apiClient';
import type {
  BranchItem,
  MessageTemplateItem,
  OrderItemRecord,
  ProductVariantItem,
  StockInquiryItem,
  StoreSettings,
} from '@tokoku/shared/types';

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
  onAdvanceOrderStatus: (orderId: string, nextStatus: OrderStatus) => Promise<void> | void;
  onConfirmPayment?: (
    orderId: string,
    payload: { paymentMethod: PaymentMethod; amount?: string; note?: string }
  ) => Promise<void>;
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
    senderType: 'ADMIN_KASIR' | 'RESTOCKER',
    body: string
  ) => Promise<void> | void;
}

type OrderFilterStatus = 'ALL' | 'PENDING' | 'PAID' | 'PACKED' | 'SHIPPED' | 'COMPLETED' | 'CANCELLED';

const STATUS_FILTER_TABS: Array<{ id: OrderFilterStatus; label: string }> = [
  { id: 'ALL', label: 'Semua' },
  { id: 'PENDING', label: 'Menunggu / COD' },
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
  onCancelOrder,
  onUpdateTemplate,
  onCreateInquiry,
  onSendInquiryMessage,
}: WhatsAppViewProps) {
  const [orderSearch, setOrderSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderFilterStatus>('ALL');
  const [selectedOrderId, setSelectedOrderId] = useState(orders[0]?.id ?? '');
  const [selectedTemplateId, setSelectedTemplateId] = useState(templates[0]?.id ?? '');
  const [draftInstruction, setDraftInstruction] = useState(
    'Buat template konfirmasi pesanan lunas yang ramah dengan pengingat cek ketersediaan stok bersama tim cabang.'
  );
  const [draftLoading, setDraftLoading] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const [activeInquiryId, setActiveInquiryId] = useState(inquiries[0]?.id ?? '');
  const [chatSender, setChatSender] = useState<'ADMIN_KASIR' | 'RESTOCKER'>(
    canManagePaymentsAndCancel ? 'ADMIN_KASIR' : 'RESTOCKER'
  );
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

  const [paymentModalOrder, setPaymentModalOrder] = useState<OrderItemRecord | null>(null);
  const [settlementMethod, setSettlementMethod] = useState<PaymentMethod>(PaymentMethod.CASH);
  const [settlementAmount, setSettlementAmount] = useState('');
  const [settlementNote, setSettlementNote] = useState('');
  const [settlementBusy, setSettlementBusy] = useState(false);

  const [cancelModalOrder, setCancelModalOrder] = useState<OrderItemRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelRestock, setCancelRestock] = useState(true);
  const [cancelBusy, setCancelBusy] = useState(false);

  const scopedOrders = useMemo(() => {
    const byBranch =
      selectedBranchId === 'ALL'
        ? orders
        : orders.filter((o) => o.branchId === selectedBranchId);
    const q = orderSearch.trim().toLowerCase();

    return byBranch.filter((o) => {
      if (statusFilter === 'CANCELLED') {
        if (o.status !== OrderStatus.CANCELLED && o.status !== OrderStatus.REFUNDED) return false;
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
    orders.find((o) => o.id === selectedOrderId) ?? scopedOrders[0] ?? orders[0];
  const activeTemplate =
    templates.find((t) => t.id === selectedTemplateId) ?? templates[0];
  const activeInquiry =
    inquiries.find((i) => i.id === activeInquiryId) ?? inquiries[0];

  const renderedPreview = useMemo(() => {
    if (!activeOrder || !activeTemplate) return '';
    return renderWhatsAppTemplate(activeTemplate.bodyTemplate, activeOrder);
  }, [activeOrder, activeTemplate]);

  const handleAdvanceStatus = async (order: OrderItemRecord, nextStatus: OrderStatus) => {
    setActionFeedback(null);
    setBusyOrderId(order.id);
    try {
      await onAdvanceOrderStatus(order.id, nextStatus);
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

  const openPaymentModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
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
    setActionFeedback(null);
    try {
      await onConfirmPayment(paymentModalOrder.id, {
        paymentMethod: settlementMethod,
        amount: settlementAmount.trim() || paymentModalOrder.remainingBalance,
        note: settlementNote.trim() || undefined,
      });
      setActionFeedback({
        type: 'success',
        message: `Pelunasan pesanan ${paymentModalOrder.orderCode} berhasil dicatat dan dijurnal otomatis.`,
      });
      setPaymentModalOrder(null);
    } catch (err) {
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal mencatat pelunasan.',
      });
    } finally {
      setSettlementBusy(false);
    }
  };

  const openCancelModal = (order: OrderItemRecord) => {
    setActionFeedback(null);
    setCancelModalOrder(order);
    setCancelReason('');
    setCancelRestock(true);
  };

  const handleCancelOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelModalOrder || !onCancelOrder) return;
    setCancelBusy(true);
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
      setActionFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal membatalkan pesanan.',
      });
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
      const data = await res.json();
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
      ? chatSender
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
    const selectedVar = variants.find((v) => v.id === newTicketVariantId);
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
        const data = await res.json();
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
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Pesanan, Pelunasan &amp; WhatsApp Operasional
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Kelola antrean pesanan, konfirmasi pelunasan COD/PO, cetak nota, batal/retur otomatis, serta template WhatsApp &amp; koordinasi internal.
        </p>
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

      {/* Picking List & Order Lifecycle Queue */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Antrean Pesanan, Pelunasan &amp; Pengiriman
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Menampilkan {scopedOrders.length} pesanan sesuai filter aktif
              </p>
            </div>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <label htmlFor="wa-order-search" className="sr-only">
                Cari kode pesanan, pelanggan, WA, atau SKU
              </label>
              <input
                id="wa-order-search"
                type="text"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Cari kode pesanan, pelanggan, WA..."
                className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>

          <div className="flex flex-nowrap overflow-x-auto pb-1 sm:flex-wrap items-center gap-1.5 max-w-full">
            {STATUS_FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.id
                    ? 'bg-slate-900 text-white'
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

                    {canManagePaymentsAndCancel && order.status === OrderStatus.PAID && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleAdvanceStatus(order, OrderStatus.PACKED)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <PackageCheck className="w-3.5 h-3.5" />
                        Konfirmasi Siap (PACKED)
                      </button>
                    )}

                    {canManagePaymentsAndCancel && order.status === OrderStatus.PACKED && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleAdvanceStatus(order, OrderStatus.SHIPPED)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        Terbitkan Auto-AWB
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

          <div className="flex gap-2">
            <label htmlFor="ai-tpl-prompt" className="sr-only">
              Instruksi draf template Gemini
            </label>
            <input
              id="ai-tpl-prompt"
              type="text"
              value={draftInstruction}
              onChange={(e) => setDraftInstruction(e.target.value)}
              className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-md"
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
          {draftError && <p className="text-xs text-red-700">{draftError}</p>}

          {activeTemplate && (
            <textarea
              aria-label="Isi template pesan WhatsApp"
              rows={10}
              value={activeTemplate.bodyTemplate}
              onChange={(e) => {
                setDraftError(null);
                void Promise.resolve(
                  onUpdateTemplate({ ...activeTemplate, bodyTemplate: e.target.value })
                ).catch((err) => {
                  setDraftError(
                    err instanceof Error ? err.message : 'Gagal menyimpan perubahan template pesan.'
                  );
                });
              }}
              className="w-full p-3 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          )}
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Hasil Render Otomatis (WA Preview)
            </h2>
            {activeOrder && (
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {activeOrder.orderCode} · {formatIDR(activeOrder.grandTotal)}
              </span>
            )}
          </div>
          <pre className="p-4 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md whitespace-pre-wrap text-slate-800 leading-relaxed min-h-[240px]">
            {renderedPreview}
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
                if (!newTicketVariantId && variants[0]) {
                  setNewTicketVariantId(variants[0].id);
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
              {variants.length > 0 ? (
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
                    {variants
                      .filter((v) => v.isActive !== false)
                      .map((v) => (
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
            <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
              {activeInquiry.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`p-3 rounded-md border text-sm ${
                    msg.senderType === 'SYSTEM'
                      ? 'bg-slate-50 border-slate-200 text-xs text-slate-600'
                      : msg.senderType === 'RESTOCKER'
                        ? 'bg-teal-50/60 border-teal-200 text-slate-900 ml-3 sm:ml-8'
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
              {canManagePaymentsAndCancel ? (
                <select
                  aria-label="Kirim pesan internal sebagai"
                  value={chatSender}
                  onChange={(e) => setChatSender(e.target.value as 'ADMIN_KASIR' | 'RESTOCKER')}
                  className="min-h-[40px] px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="ADMIN_KASIR">Kirim sbg Admin / Kasir</option>
                  <option value="RESTOCKER">Simulasi Balasan Restocker</option>
                </select>
              ) : (
                <span className="inline-flex items-center min-h-[40px] px-3 py-2 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-md whitespace-nowrap">
                  Pengirim: Restocker
                </span>
              )}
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

      {/* Printable Nota A4 / Thermal 58mm Modal */}
      <OrderReceiptModal
        order={receiptOrder}
        storeSettings={storeSettings}
        onClose={() => setReceiptOrder(null)}
      />
    </div>
  );
}
