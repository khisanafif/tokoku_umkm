import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { PriceTierType } from '@tokoku/shared/enums';
import { formatIDR } from '@tokoku/shared/decimal';
import type {
  CustomerRecord,
  StoreSettings,
  VoucherDiscountType,
  VoucherItem,
} from '@tokoku/shared/types';
import { ConfirmDialog } from './ConfirmDialog';
import { normalizeWaPhone } from '../lib/imageUpload';
import { parseRupiahToDecimalStr, useModalEscape } from '../lib/formatInput';

interface PromoCustomersViewProps {
  storeSettings: StoreSettings;
  vouchers: VoucherItem[];
  customers: CustomerRecord[];
  onCreateVoucher: (payload: {
    code: string;
    name: string;
    discountType: VoucherDiscountType;
    discountValue: string;
    maxDiscountAmount?: string;
    minOrderAmount?: string;
    maxUsageCount?: number;
    expiresAt?: string;
  }) => Promise<void>;
  onUpdateVoucher: (
    voucherId: string,
    patch: { isActive?: boolean; name?: string }
  ) => Promise<void>;
  onDeleteVoucher: (voucherId: string) => Promise<void>;
  onSaveCustomer: (payload: {
    name: string;
    whatsapp: string;
    email?: string;
    tier?: PriceTierType;
    notes?: string;
  }) => Promise<void>;
  onUpdateCustomer: (
    customerId: string,
    patch: { name?: string; tier?: PriceTierType; notes?: string }
  ) => Promise<void>;
}

const TIER_LABELS: Record<PriceTierType, { label: string; badgeClass: string }> = {
  [PriceTierType.RETAIL]: {
    label: 'Pelanggan Biasa',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  [PriceTierType.MEMBER]: {
    label: 'Member',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200',
  },
  [PriceTierType.WHOLESALE]: {
    label: 'Reseller / Grosir',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
};

export function PromoCustomersView({
  storeSettings,
  vouchers,
  customers,
  onCreateVoucher,
  onUpdateVoucher,
  onDeleteVoucher,
  onSaveCustomer,
  onUpdateCustomer,
}: PromoCustomersViewProps) {
  const [activeTab, setActiveTab] = useState<'VOUCHERS' | 'CUSTOMERS'>('VOUCHERS');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Voucher form state
  const [voucherCode, setVoucherCode] = useState('');
  const [voucherName, setVoucherName] = useState('');
  const [discountType, setDiscountType] = useState<VoucherDiscountType>('PERCENT');
  const [discountValue, setDiscountValue] = useState('10');
  const [maxDiscount, setMaxDiscount] = useState('');
  const [minOrder, setMinOrder] = useState('50000');
  const [maxUsage, setMaxUsage] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [voucherBusy, setVoucherBusy] = useState(false);
  const [togglingVoucherId, setTogglingVoucherId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [deleteVoucherTarget, setDeleteVoucherTarget] = useState<VoucherItem | null>(null);

  // Customer directory state
  const [customerSearch, setCustomerSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'ALL' | PriceTierType>('ALL');
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [custName, setCustName] = useState('');
  const [custWa, setCustWa] = useState('');
  const [custEmail, setCustEmail] = useState('');
  const [custTier, setCustTier] = useState<PriceTierType>(PriceTierType.MEMBER);
  const [custNotes, setCustNotes] = useState('');
  const [custBusy, setCustBusy] = useState(false);
  const [custModalError, setCustModalError] = useState<string | null>(null);
  const [updatingCustomerId, setUpdatingCustomerId] = useState<string | null>(null);

  useModalEscape(customerModalOpen, () => setCustomerModalOpen(false));

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    return customers.filter((c) => {
      if (tierFilter !== 'ALL' && c.tier !== tierFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.whatsapp.toLowerCase().includes(q) ||
        (c.email ?? '').toLowerCase().includes(q) ||
        c.notes.toLowerCase().includes(q)
      );
    });
  }, [customers, customerSearch, tierFilter]);

  const memberCount = useMemo(
    () => customers.filter((c) => c.tier === PriceTierType.MEMBER || c.tier === PriceTierType.WHOLESALE).length,
    [customers]
  );

  const activeVoucherCount = useMemo(
    () => vouchers.filter((v) => v.isActive).length,
    [vouchers]
  );

  const applyQuickPreset = (preset: 'PCT10' | 'OFF10K' | 'ONGKIR15K') => {
    setFeedback(null);
    if (preset === 'PCT10') {
      setVoucherCode('HEMAT10');
      setVoucherName('Diskon Hemat 10%');
      setDiscountType('PERCENT');
      setDiscountValue('10');
      setMaxDiscount('25000');
      setMinOrder('50000');
    } else if (preset === 'OFF10K') {
      setVoucherCode('POTONG10RB');
      setVoucherName('Potongan Langsung Rp 10.000');
      setDiscountType('FIXED');
      setDiscountValue('10000');
      setMaxDiscount('');
      setMinOrder('75000');
    } else {
      setVoucherCode('PROMO15RB');
      setVoucherName('Subsidi Belanja Rp 15.000');
      setDiscountType('FIXED');
      setDiscountValue('15000');
      setMaxDiscount('');
      setMinOrder('100000');
    }
  };

  const handleCreateVoucherSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const cleanCode = voucherCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (cleanCode.length < 3 || cleanCode.length > 24) {
      setFeedback({ type: 'error', text: 'Kode promo harus 3–24 huruf/angka.' });
      return;
    }
    const valStr = parseRupiahToDecimalStr(discountValue);
    const valNum = Number(valStr);
    if (!Number.isFinite(valNum) || valNum <= 0) {
      setFeedback({ type: 'error', text: 'Nilai potongan promo harus lebih dari 0.' });
      return;
    }
    if (discountType === 'PERCENT' && valNum > 100) {
      setFeedback({ type: 'error', text: 'Diskon persentase maksimal 100%.' });
      return;
    }
    const parsedQuota = maxUsage.trim() ? Math.trunc(Number(maxUsage)) : undefined;
    if (parsedQuota !== undefined && (!Number.isFinite(parsedQuota) || parsedQuota < 1)) {
      setFeedback({ type: 'error', text: 'Batas kuota pemakaian minimal 1 kali.' });
      return;
    }
    setVoucherBusy(true);
    try {
      await onCreateVoucher({
        code: cleanCode,
        name: voucherName.trim() || `Promo ${cleanCode}`,
        discountType,
        discountValue: valStr,
        maxDiscountAmount:
          discountType === 'PERCENT' && maxDiscount.trim()
            ? parseRupiahToDecimalStr(maxDiscount)
            : undefined,
        minOrderAmount: minOrder.trim() ? parseRupiahToDecimalStr(minOrder) : '0.00',
        maxUsageCount: parsedQuota,
        expiresAt: expiresAt.trim() || undefined,
      });
      setVoucherCode('');
      setVoucherName('');
      setMaxDiscount('');
      setMaxUsage('');
      setExpiresAt('');
      setFeedback({
        type: 'success',
        text: 'Kode promo berhasil dibuat! Pelanggan & kasir bisa langsung memakainya sekarang.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal membuat kode promo.',
      });
    } finally {
      setVoucherBusy(false);
    }
  };

  const handleShareVoucherWa = (v: VoucherItem) => {
    const discLabel =
      v.discountType === 'PERCENT'
        ? `Diskon ${Number(v.discountValue)}%${v.maxDiscountAmount ? ` (maks ${formatIDR(v.maxDiscountAmount)})` : ''}`
        : `Potongan ${formatIDR(v.discountValue)}`;
    const minLabel =
      Number(v.minOrderAmount) > 0 ? `\nMinimal belanja: ${formatIDR(v.minOrderAmount)}` : '';
    const storeUrl = typeof window !== 'undefined' ? window.location.origin : '';
    const text = `Halo Kak! Ada promo spesial dari *${storeSettings.storeName}* 🎉\n\n*${v.name}*\n${discLabel}${minLabel}\n\nGunakan kode voucher: *${v.code}*\nBelanja sekarang di: ${storeUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  };

  const handleCopyCode = (code: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCode(code);
    window.setTimeout(() => setCopiedCode(null), 1800);
  };

  const handleSaveCustomerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustModalError(null);
    setFeedback(null);
    if (custName.trim().length < 2) {
      setCustModalError('Nama pelanggan minimal 2 karakter.');
      return;
    }
    if (custWa.replace(/\D/g, '').length < 6 && !custEmail.trim()) {
      setCustModalError('Masukkan nomor WhatsApp (minimal 6 digit) atau email pelanggan.');
      return;
    }
    setCustBusy(true);
    try {
      await onSaveCustomer({
        name: custName.trim(),
        whatsapp: custWa.trim(),
        email: custEmail.trim() || undefined,
        tier: custTier,
        notes: custNotes.trim(),
      });
      setCustName('');
      setCustWa('');
      setCustEmail('');
      setCustNotes('');
      setCustModalError(null);
      setCustomerModalOpen(false);
      setFeedback({ type: 'success', text: 'Data pelanggan berhasil disimpan ke Buku Pelanggan.' });
    } catch (err) {
      setCustModalError(err instanceof Error ? err.message : 'Gagal menyimpan pelanggan.');
    } finally {
      setCustBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Pelanggan &amp; Kode Promo
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Buat voucher diskon untuk menarik pembeli dan kelola daftar pelanggan tetap / member Anda.
          </p>
        </div>
        <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setActiveTab('VOUCHERS')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
              activeTab === 'VOUCHERS'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            Voucher Promo ({activeVoucherCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('CUSTOMERS')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
              activeTab === 'CUSTOMERS'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Buku Pelanggan ({customers.length})
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-medium border flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Tutup notifikasi"
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: VOUCHER & PROMO                                            */}
      {/* ================================================================= */}
      {activeTab === 'VOUCHERS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Quick Create Form */}
          <form
            onSubmit={handleCreateVoucherSubmit}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 space-y-4 self-start"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-teal-700" />
                Buat Kode Promo Baru
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Pilih contoh cepat di bawah atau isi sendiri sesuai kebutuhan toko.
              </p>
            </div>

            {/* 1-click presets for non-IT owners */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => applyQuickPreset('PCT10')}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg"
              >
                Contoh: Diskon 10%
              </button>
              <button
                type="button"
                onClick={() => applyQuickPreset('OFF10K')}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg"
              >
                Contoh: Potong Rp 10rb
              </button>
              <button
                type="button"
                onClick={() => applyQuickPreset('ONGKIR15K')}
                className="px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg"
              >
                Contoh: Potong Rp 15rb
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="vch-code" className="block text-xs font-semibold text-slate-700 mb-1">
                  Kode Promo (huruf &amp; angka)
                </label>
                <input
                  id="vch-code"
                  type="text"
                  required
                  minLength={3}
                  maxLength={24}
                  value={voucherCode}
                  onChange={(e) => setVoucherCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
                  placeholder="HEMAT10"
                  className="w-full px-3 py-2 text-sm font-mono uppercase border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
              <div>
                <label htmlFor="vch-name" className="block text-xs font-semibold text-slate-700 mb-1">
                  Nama Promo
                </label>
                <input
                  id="vch-name"
                  type="text"
                  required
                  value={voucherName}
                  onChange={(e) => setVoucherName(e.target.value)}
                  placeholder="Promo Akhir Pekan"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="vch-type" className="block text-xs font-semibold text-slate-700 mb-1">
                  Jenis Potongan
                </label>
                <select
                  id="vch-type"
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as VoucherDiscountType)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="PERCENT">Persentase (%)</option>
                  <option value="FIXED">Potongan Rupiah (Rp)</option>
                </select>
              </div>
              <div>
                <label htmlFor="vch-value" className="block text-xs font-semibold text-slate-700 mb-1">
                  {discountType === 'PERCENT' ? 'Besar Diskon (%)' : 'Nominal Potongan (Rp)'}
                </label>
                <input
                  id="vch-value"
                  type="text"
                  inputMode="numeric"
                  required
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  placeholder={discountType === 'PERCENT' ? '10' : '15000'}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="vch-min" className="block text-xs font-semibold text-slate-700 mb-1">
                  Minimal Belanja (Rp)
                </label>
                <input
                  id="vch-min"
                  type="text"
                  inputMode="numeric"
                  value={minOrder}
                  onChange={(e) => setMinOrder(e.target.value)}
                  placeholder="0 (tanpa minimal)"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              {discountType === 'PERCENT' ? (
                <div>
                  <label htmlFor="vch-cap" className="block text-xs font-semibold text-slate-700 mb-1">
                    Maksimal Potongan (Rp, opsional)
                  </label>
                  <input
                    id="vch-cap"
                    type="text"
                    inputMode="numeric"
                    value={maxDiscount}
                    onChange={(e) => setMaxDiscount(e.target.value)}
                    placeholder="Contoh: 25000"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="vch-quota" className="block text-xs font-semibold text-slate-700 mb-1">
                    Batas Kuota (opsional)
                  </label>
                  <input
                    id="vch-quota"
                    type="number"
                    min={1}
                    value={maxUsage}
                    onChange={(e) => setMaxUsage(e.target.value)}
                    placeholder="Kosong = tanpa batas"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {discountType === 'PERCENT' && (
                <div>
                  <label htmlFor="vch-quota2" className="block text-xs font-semibold text-slate-700 mb-1">
                    Batas Kuota (opsional)
                  </label>
                  <input
                    id="vch-quota2"
                    type="number"
                    min={1}
                    value={maxUsage}
                    onChange={(e) => setMaxUsage(e.target.value)}
                    placeholder="Kosong = tanpa batas"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <div className={discountType === 'FIXED' ? 'sm:col-span-2' : ''}>
                <label htmlFor="vch-exp" className="block text-xs font-semibold text-slate-700 mb-1">
                  Berlaku Sampai Tanggal (opsional)
                </label>
                <input
                  id="vch-exp"
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={voucherBusy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-xl disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              {voucherBusy ? 'Menyimpan...' : 'Simpan & Aktifkan Promo'}
            </button>
          </form>

          {/* Active & Inactive Vouchers List */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">
                Daftar Kode Promo ({vouchers.length})
              </h2>
            </div>

            {vouchers.length === 0 ? (
              <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-8 text-center space-y-2">
                <Tag className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-700">Belum ada voucher promo</div>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Klik salah satu tombol contoh cepat di samping untuk membuat promo pertama Anda dalam 5 detik.
                </p>
              </div>
            ) : (
              vouchers.map((v) => (
                <div
                  key={v.id}
                  className={`bg-white border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    v.isActive ? 'border-slate-200' : 'border-slate-200 opacity-65 bg-slate-50'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 text-xs font-bold font-mono bg-teal-50 text-teal-900 border border-teal-200 rounded-lg">
                        {v.code}
                      </span>
                      <span className="text-sm font-bold text-slate-900 truncate">{v.name}</span>
                      <span
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded-full ${
                          v.isActive
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {v.isActive ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      {v.discountType === 'PERCENT'
                        ? `Diskon ${Number(v.discountValue)}%${v.maxDiscountAmount ? ` (maks ${formatIDR(v.maxDiscountAmount)})` : ''}`
                        : `Potongan ${formatIDR(v.discountValue)}`}{' '}
                      · Min. belanja {formatIDR(v.minOrderAmount)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Dipakai: <strong className="font-mono">{v.usedCount}</strong>
                      {v.maxUsageCount ? ` / ${v.maxUsageCount} kuota` : ' kali (tanpa batas)'}
                      {v.expiresAt ? ` · Berlaku s/d ${v.expiresAt}` : ''}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleCopyCode(v.code)}
                      className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      {copiedCode === v.code ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedCode === v.code ? 'Tersalin' : 'Salin'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleShareVoucherWa(v)}
                      className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Bagikan WA
                    </button>
                    <button
                      type="button"
                      disabled={togglingVoucherId === v.id}
                      onClick={async () => {
                        setTogglingVoucherId(v.id);
                        setFeedback(null);
                        try {
                          await onUpdateVoucher(v.id, { isActive: !v.isActive });
                          setFeedback({
                            type: 'success',
                            text: `Voucher ${v.code} ${!v.isActive ? 'diaktifkan' : 'dinonaktifkan'}.`,
                          });
                        } catch (err) {
                          setFeedback({
                            type: 'error',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Gagal mengubah status voucher.',
                          });
                        } finally {
                          setTogglingVoucherId(null);
                        }
                      }}
                      className="px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg"
                    >
                      {togglingVoucherId === v.id
                        ? 'Menyimpan...'
                        : v.isActive
                          ? 'Matikan'
                          : 'Aktifkan'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteVoucherTarget(v)}
                      aria-label={`Hapus voucher ${v.code}`}
                      className="p-2 text-red-600 hover:bg-red-50 rounded-lg"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: BUKU PELANGGAN & MEMBER                                    */}
      {/* ================================================================= */}
      {activeTab === 'CUSTOMERS' && (
        <div className="space-y-4">
          {/* Summary KPI strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-medium text-slate-500">Total Pelanggan Tercatat</div>
              <div className="text-2xl font-bold font-mono text-slate-900 mt-1">
                {customers.length}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Otomatis bertambah setiap ada pesanan masuk
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-medium text-slate-500">Member &amp; Reseller Aktif</div>
              <div className="text-2xl font-bold font-mono text-teal-800 mt-1">{memberCount}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Otomatis dapat harga khusus saat belanja pakai nomor WA-nya
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-900">Daftarkan Member Baru</div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Tambahkan pelanggan tetap agar langsung dapat harga Member di Kasir &amp; Toko Online.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustModalError(null);
                  setCustomerModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-xl whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-4 h-4" />
                Tambah
              </button>
            </div>
          </div>

          {/* Search & Tier filter */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-white border border-slate-200 rounded-2xl p-3.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Cari nama pelanggan, nomor WhatsApp, atau catatan..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'ALL', label: 'Semua' },
                  { id: PriceTierType.MEMBER, label: 'Member' },
                  { id: PriceTierType.WHOLESALE, label: 'Grosir' },
                  { id: PriceTierType.RETAIL, label: 'Biasa' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setTierFilter(f.id)}
                  className={`px-3 py-2 text-xs font-semibold rounded-xl border ${
                    tierFilter === f.id
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Customer Cards (Mobile-first & crystal clear!) */}
          {filteredCustomers.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center space-y-2">
              <Users className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="text-sm font-semibold text-slate-700">
                Belum ada pelanggan pada filter ini
              </div>
              <p className="text-xs text-slate-500">
                Pelanggan otomatis masuk ke sini begitu mereka checkout di Toko Online, pesan via WA, atau dimasukkan di Kasir.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredCustomers.map((c) => {
                const tierMeta = TIER_LABELS[c.tier] ?? TIER_LABELS[PriceTierType.RETAIL];
                const waPhone = normalizeWaPhone(c.whatsapp);
                return (
                  <div
                    key={c.id}
                    className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-slate-900 truncate">{c.name}</span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-full border ${tierMeta.badgeClass}`}
                          >
                            {c.tier !== PriceTierType.RETAIL && <Crown className="w-3 h-3" />}
                            {tierMeta.label}
                          </span>
                        </div>
                        <div className="text-xs font-mono text-slate-600 mt-1">
                          {c.whatsapp || '—'} {c.email ? `· ${c.email}` : ''}
                        </div>
                        {c.notes && (
                          <div className="text-xs text-slate-500 mt-1 italic">“{c.notes}”</div>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-xs font-bold font-mono text-teal-800">
                          {formatIDR(c.totalSpent)}
                        </div>
                        <div className="text-[11px] text-slate-500">{c.orderCount}x belanja</div>
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <label
                          htmlFor={`tier-${c.id}`}
                          className="text-[11px] font-medium text-slate-500"
                        >
                          Level Harga:
                        </label>
                        <select
                          id={`tier-${c.id}`}
                          value={c.tier}
                          disabled={updatingCustomerId === c.id}
                          onChange={async (e) => {
                            const nextTier = e.target.value as PriceTierType;
                            setUpdatingCustomerId(c.id);
                            setFeedback(null);
                            try {
                              await onUpdateCustomer(c.id, { tier: nextTier });
                              setFeedback({
                                type: 'success',
                                text: `Level ${c.name} diubah menjadi ${TIER_LABELS[nextTier].label}.`,
                              });
                            } catch (err) {
                              setFeedback({
                                type: 'error',
                                text:
                                  err instanceof Error
                                    ? err.message
                                    : 'Gagal memperbarui level pelanggan.',
                              });
                            } finally {
                              setUpdatingCustomerId(null);
                            }
                          }}
                          className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-slate-50 disabled:opacity-60"
                        >
                          <option value={PriceTierType.RETAIL}>Biasa (Eceran)</option>
                          <option value={PriceTierType.MEMBER}>Member</option>
                          <option value={PriceTierType.WHOLESALE}>Reseller / Grosir</option>
                        </select>
                      </div>

                      {waPhone && (
                        <button
                          type="button"
                          onClick={() => {
                            const msg = `Halo Kak ${c.name}, terima kasih sudah menjadi pelanggan ${storeSettings.storeName}! Ada yang bisa kami bantu hari ini?`;
                            window.open(
                              `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`,
                              '_blank',
                              'noopener,noreferrer'
                            );
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Chat WA
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Add Customer Modal */}
      {customerModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-customer-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCustomerModalOpen(false);
          }}
        >
          <form
            onSubmit={handleSaveCustomerSubmit}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 id="add-customer-title" className="text-base font-bold text-slate-900">
                Tambah Pelanggan / Member
              </h2>
              <button
                type="button"
                onClick={() => setCustomerModalOpen(false)}
                aria-label="Tutup jendela pelanggan"
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {custModalError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                {custModalError}
              </div>
            )}

            <div>
              <label htmlFor="cust-name" className="block text-xs font-semibold text-slate-700 mb-1">
                Nama Pelanggan
              </label>
              <input
                id="cust-name"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={custName}
                onChange={(e) => setCustName(e.target.value)}
                placeholder="Ibu Rina / Warung Berkah"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="cust-wa" className="block text-xs font-semibold text-slate-700 mb-1">
                Nomor WhatsApp
              </label>
              <input
                id="cust-wa"
                type="tel"
                required
                value={custWa}
                onChange={(e) => setCustWa(e.target.value)}
                placeholder="081234567890"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="cust-tier" className="block text-xs font-semibold text-slate-700 mb-1">
                  Level Harga
                </label>
                <select
                  id="cust-tier"
                  value={custTier}
                  onChange={(e) => setCustTier(e.target.value as PriceTierType)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value={PriceTierType.RETAIL}>Pelanggan Biasa</option>
                  <option value={PriceTierType.MEMBER}>Member</option>
                  <option value={PriceTierType.WHOLESALE}>Reseller / Grosir</option>
                </select>
              </div>
              <div>
                <label htmlFor="cust-email" className="block text-xs font-semibold text-slate-700 mb-1">
                  Email (opsional)
                </label>
                <input
                  id="cust-email"
                  type="email"
                  value={custEmail}
                  onChange={(e) => setCustEmail(e.target.value)}
                  placeholder="nama@email.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label htmlFor="cust-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                Catatan (opsional)
              </label>
              <input
                id="cust-notes"
                type="text"
                value={custNotes}
                onChange={(e) => setCustNotes(e.target.value)}
                placeholder="Misal: langganan tiap hari Senin, suka kemasan 1kg"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCustomerModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={custBusy}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-xl disabled:opacity-60"
              >
                {custBusy ? 'Menyimpan...' : 'Simpan Pelanggan'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteVoucherTarget)}
        title={`Hapus voucher ${deleteVoucherTarget?.code ?? ''}?`}
        description="Kode promo ini akan dihapus dan tidak bisa digunakan lagi oleh pelanggan maupun kasir."
        confirmLabel="Hapus Voucher"
        tone="danger"
        onCancel={() => setDeleteVoucherTarget(null)}
        onConfirm={() => {
          if (!deleteVoucherTarget) return;
          const id = deleteVoucherTarget.id;
          setDeleteVoucherTarget(null);
          void onDeleteVoucher(id)
            .then(() => setFeedback({ type: 'success', text: 'Kode promo berhasil dihapus.' }))
            .catch((err) =>
              setFeedback({
                type: 'error',
                text: err instanceof Error ? err.message : 'Gagal menghapus kode promo.',
              })
            );
        }}
      />
    </div>
  );
}
