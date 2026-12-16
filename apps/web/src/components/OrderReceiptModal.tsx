import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, MessageSquare, Printer, Receipt, X } from 'lucide-react';
import { decCompare, formatIDR } from '@tokoku/shared/decimal';
import type { OrderItemRecord, StoreSettings } from '@tokoku/shared/types';
import { normalizeWaPhone } from '../lib/imageUpload';
import { useModalEscape } from '../lib/formatInput';

interface OrderReceiptModalProps {
  order: OrderItemRecord | null;
  storeSettings: StoreSettings;
  onClose: () => void;
  defaultFormat?: 'INVOICE_A4' | 'THERMAL_58MM';
}

const STATUS_ID_MAP: Record<string, string> = {
  PENDING: 'Menunggu Pembayaran',
  PAID: 'Lunas / Dibayar',
  PACKED: 'Dikemas',
  SHIPPED: 'Dikirim',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
  REFUNDED: 'Retur / Refund',
};

export function OrderReceiptModal({
  order,
  storeSettings,
  onClose,
  defaultFormat = 'INVOICE_A4',
}: OrderReceiptModalProps) {
  const [format, setFormat] = useState<'INVOICE_A4' | 'THERMAL_58MM'>(defaultFormat);
  const [waPhoneInput, setWaPhoneInput] = useState('');
  const [showWaPrompt, setShowWaPrompt] = useState(false);

  useEffect(() => {
    setWaPhoneInput(order?.customerWhatsapp && order.customerWhatsapp !== '-' ? order.customerWhatsapp : '');
    setShowWaPrompt(false);
  }, [order?.id, order?.customerWhatsapp]);

  useEffect(() => {
    const cleanup = () => document.body.classList.remove('print-mode-receipt');
    window.addEventListener('afterprint', cleanup);
    return () => {
      window.removeEventListener('afterprint', cleanup);
      cleanup();
    };
  }, []);

  useModalEscape(Boolean(order), onClose);

  if (!order) return null;

  const isVoidOrder = order.status === 'CANCELLED' || order.status === 'REFUNDED';
  const showRemainingBalance = !isVoidOrder && decCompare(order.remainingBalance, '0.00') > 0;

  const formattedDate = new Date(order.createdAt).toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const handlePrint = () => {
    document.body.classList.add('print-mode-receipt');
    window.print();
  };

  const buildWhatsappReceiptText = () => {
    const lines = [
      `*${storeSettings.storeName.toUpperCase()}*`,
      `${order.branchName}`,
      `----------------------------`,
      `No Nota : *${order.orderCode}*`,
      `Tanggal : ${formattedDate}`,
      `Pelanggan: ${order.customerName}`,
      `Status  : ${STATUS_ID_MAP[order.status] ?? order.status}`,
      `----------------------------`,
      ...order.items.map(
        (i) => `• ${i.productName} (${i.qty}x ${formatIDR(i.unitPrice)}) = ${formatIDR(i.lineSubtotal)}`
      ),
      `----------------------------`,
      `Subtotal: ${formatIDR(order.itemsSubtotal)}`,
    ];
    if (decCompare(order.discountTotal, '0.00') > 0) {
      lines.push(`Diskon  : -${formatIDR(order.discountTotal)}`);
    }
    if (decCompare(order.taxTotal, '0.00') > 0) {
      lines.push(`${storeSettings.taxName} : ${formatIDR(order.taxTotal)}`);
    }
    if (decCompare(order.shippingCost, '0.00') > 0) {
      lines.push(`Ongkir  : ${formatIDR(order.shippingCost)}`);
    }
    lines.push(`*TOTAL  : ${formatIDR(order.grandTotal)}*`);
    lines.push(`Dibayar : ${formatIDR(order.paidAmount)}`);
    if (showRemainingBalance) {
      lines.push(`Sisa    : *${formatIDR(order.remainingBalance)}*`);
    }
    if (storeSettings.bankAccountInfo && showRemainingBalance) {
      lines.push(`----------------------------`);
      lines.push(`Info Transfer:\n${storeSettings.bankAccountInfo}`);
    }
    lines.push(`----------------------------`);
    lines.push(`Terima kasih telah berbelanja di ${storeSettings.storeName}!`);
    return lines.join('\n');
  };

  const handleSendWhatsapp = (targetRaw?: string) => {
    const phone = normalizeWaPhone(targetRaw ?? waPhoneInput);
    const encoded = encodeURIComponent(buildWhatsappReceiptText());
    const url = phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setShowWaPrompt(false);
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 print-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden print-modal-shell">
        {/* Toolbar (hidden in print) */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 no-print">
          <div className="flex items-center gap-2 min-w-0">
            <h2 id="receipt-modal-title" className="text-sm font-semibold text-slate-900 truncate">
              Cetak Dokumen · <span className="font-mono">{order.orderCode}</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setFormat('INVOICE_A4')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                  format === 'INVOICE_A4'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                Nota A4
              </button>
              <button
                type="button"
                onClick={() => setFormat('THERMAL_58MM')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                  format === 'THERMAL_58MM'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Receipt className="w-3.5 h-3.5" />
                Thermal 58mm
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                if (normalizeWaPhone(waPhoneInput)) {
                  handleSendWhatsapp(waPhoneInput);
                } else {
                  setShowWaPrompt((v) => !v);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md whitespace-nowrap"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Kirim WA
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup jendela nota"
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Optional quick WA number prompt for walk-in POS receipts */}
        {showWaPrompt && (
          <div className="px-5 py-2.5 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center gap-2 no-print">
            <span className="text-xs font-medium text-emerald-900">Nomor WA Pembeli:</span>
            <input
              type="text"
              value={waPhoneInput}
              onChange={(e) => setWaPhoneInput(e.target.value)}
              placeholder="081234567890 (atau kosongkan pilih kontak)"
              className="flex-1 min-w-[180px] px-2.5 py-1 text-xs bg-white border border-emerald-300 rounded font-mono"
            />
            <button
              type="button"
              onClick={() => handleSendWhatsapp(waPhoneInput)}
              className="px-3 py-1 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
            >
              Buka WhatsApp
            </button>
          </div>
        )}

        {/* Printable Sheet */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-50 print:bg-white print:p-0">
          {format === 'INVOICE_A4' ? (
            <div className="receipt-print-sheet bg-white border border-slate-200 rounded-lg p-6 sm:p-8 space-y-6 print:border-none print:rounded-none print:p-0">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <div className="text-xl font-bold tracking-tight text-slate-900">
                    {storeSettings.storeName}
                  </div>
                  <div className="text-xs text-slate-600 mt-1">{order.branchName}</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Saluran: {order.channel} · Jenis: {order.orderType}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-medium text-slate-500">Nota / Invoice</div>
                  <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
                    {order.orderCode}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">{formattedDate}</div>
                  <div className="text-xs font-semibold text-teal-800 mt-1">
                    {STATUS_ID_MAP[order.status] ?? order.status}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="space-y-1">
                  <div className="font-medium text-slate-500">Kepada Pelanggan</div>
                  <div className="font-semibold text-slate-900">{order.customerName}</div>
                  <div className="text-slate-600 font-mono">{order.customerWhatsapp}</div>
                  {order.customerEmail && (
                    <div className="text-slate-600">{order.customerEmail}</div>
                  )}
                </div>
                <div className="space-y-1 sm:text-right">
                  <div className="font-medium text-slate-500">Pengiriman &amp; Resi</div>
                  <div className="font-semibold text-slate-900">{order.courierName}</div>
                  <div className="text-slate-600">{order.shippingAddress}</div>
                  {order.shippingNote && (
                    <div className="text-slate-600">Catatan Ongkir: {order.shippingNote}</div>
                  )}
                  {order.awbNumber && (
                    <div className="font-mono text-slate-800">Resi: {order.awbNumber}</div>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto -mx-2 px-2">
                <table className="w-full min-w-[420px] text-xs border-t border-b border-slate-200">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="text-left font-medium py-2.5 px-3">Produk &amp; SKU</th>
                      <th className="text-right font-medium py-2.5 px-2">Qty</th>
                      <th className="text-right font-medium py-2.5 px-2">Harga Satuan</th>
                      <th className="text-right font-medium py-2.5 px-3">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {order.items.map((item, idx) => (
                      <tr key={`${item.variantId}-${idx}`}>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          <div className="text-slate-500 font-mono">
                            {item.sku} · {item.variantName}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800">
                          {item.qty}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                          {formatIDR(item.unitPrice)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                          {formatIDR(item.lineSubtotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col sm:flex-row justify-between gap-6">
                <div className="text-xs text-slate-600 space-y-1.5 flex-1">
                  <div className="font-medium text-slate-800">Riwayat Pembayaran</div>
                  {order.payments.length === 0 ? (
                    <div className="text-slate-500">Belum ada pembayaran masuk (COD / Menunggu).</div>
                  ) : (
                    order.payments.map((p, idx) => (
                      <div key={idx} className="font-mono tabular-nums">
                        {p.method}: {formatIDR(p.amount)}
                      </div>
                    ))
                  )}
                  {order.buyerNote && (
                    <div className="pt-2 text-slate-500">Catatan: {order.buyerNote}</div>
                  )}
                  {order.cancelReason && (
                    <div className="pt-1 text-red-700">Alasan Batal/Retur: {order.cancelReason}</div>
                  )}
                </div>

                <div className="w-full sm:w-64 space-y-1.5 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal Barang</span>
                    <span className="font-mono tabular-nums">{formatIDR(order.itemsSubtotal)}</span>
                  </div>
                  {decCompare(order.discountTotal, '0.00') > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Diskon{order.voucherCode ? ` (${order.voucherCode})` : ''}</span>
                      <span className="font-mono tabular-nums">-{formatIDR(order.discountTotal)}</span>
                    </div>
                  )}
                  {decCompare(order.taxTotal, '0.00') > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>{storeSettings.taxName}</span>
                      <span className="font-mono tabular-nums">{formatIDR(order.taxTotal)}</span>
                    </div>
                  )}
                  {decCompare(order.shippingCost, '0.00') > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Ongkos Kirim</span>
                      <span className="font-mono tabular-nums">{formatIDR(order.shippingCost)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-200">
                    <span>Total Tagihan</span>
                    <span className="font-mono tabular-nums">{formatIDR(order.grandTotal)}</span>
                  </div>
                  <div className="flex justify-between text-teal-800 font-medium">
                    <span>Sudah Dibayar</span>
                    <span className="font-mono tabular-nums">{formatIDR(order.paidAmount)}</span>
                  </div>
                  {showRemainingBalance && (
                    <div className="flex justify-between text-amber-700 font-semibold">
                      <span>Sisa Tagihan</span>
                      <span className="font-mono tabular-nums">{formatIDR(order.remainingBalance)}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 text-[11px] text-slate-500 text-center">
                Terima kasih telah berbelanja di {storeSettings.storeName}. Simpan nota ini sebagai bukti transaksi resmi.
              </div>
            </div>
          ) : (
            <div className="receipt-print-sheet max-w-[300px] mx-auto bg-white border border-slate-200 rounded-md p-4 print:border-none print:mx-0">
              <pre className="text-[11px] font-mono whitespace-pre-wrap text-slate-900 leading-relaxed">
{`================================
${storeSettings.storeName.toUpperCase()}
${order.branchName}
================================
No     : ${order.orderCode}
Tgl    : ${formattedDate}
Plg    : ${order.customerName}
Status : ${STATUS_ID_MAP[order.status] ?? order.status}${
  order.courierName ? `\nKurir  : ${order.courierName}` : ''
}${
  order.awbNumber ? `\nResi   : ${order.awbNumber}` : ''
}
--------------------------------
${order.items
  .map(
    (i) =>
      `${i.productName}\n ${i.qty} x ${formatIDR(i.unitPrice)} = ${formatIDR(i.lineSubtotal)}`
  )
  .join('\n')}
--------------------------------
Subtotal : ${formatIDR(order.itemsSubtotal)}${
  decCompare(order.discountTotal, '0.00') > 0
    ? `\nDiskon   : -${formatIDR(order.discountTotal)}`
    : ''
}${
  decCompare(order.taxTotal, '0.00') > 0
    ? `\n${storeSettings.taxName.padEnd(8)} : ${formatIDR(order.taxTotal)}`
    : ''
}${
  decCompare(order.shippingCost, '0.00') > 0
    ? `\nOngkir   : ${formatIDR(order.shippingCost)}`
    : ''
}${
  order.shippingNote &&
  (decCompare(order.shippingCost, '0.00') > 0 || order.deliveryMethod === 'STORE_COURIER')
    ? `\nAntar    : ${order.shippingNote}`
    : ''
}
TOTAL    : ${formatIDR(order.grandTotal)}
Dibayar  : ${formatIDR(order.paidAmount)}${
  showRemainingBalance
    ? `\nSisa     : ${formatIDR(order.remainingBalance)}`
    : ''
}
${order.payments.map((p) => `${p.method.padEnd(9)}: ${formatIDR(p.amount)}`).join('\n')}
================================
 Terima kasih atas kunjungan!
================================`}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
