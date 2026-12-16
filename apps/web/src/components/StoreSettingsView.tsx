import React, { useEffect, useState } from 'react';
import { AlertTriangle, Camera, CheckCircle2, Download, Loader2, RotateCcw, Save, Upload } from 'lucide-react';
import { formatIDR } from '@tokoku/shared/decimal';
import type {
  EnabledPaymentMethodsConfig,
  EnabledPriceTiersConfig,
  OnlinePaymentVerificationMode,
  PoPaymentPolicy,
  StoreSettings,
} from '@tokoku/shared/types';
import { compressImageFileToDataUrl } from '../lib/imageUpload';
import { apiUrl } from '../lib/apiClient';
import { ConfirmDialog } from './ConfirmDialog';

export interface ResetDemoStorePayload {
  storeName: string;
  branchName: string;
  branchCity: string;
  branchAddress: string;
  storeWhatsapp: string;
  bankAccountInfo?: string;
  operatingHours?: string;
}

interface StoreSettingsViewProps {
  settings: StoreSettings;
  staffToken?: string;
  durablePersistence?: boolean;
  hasDemoProducts?: boolean;
  onBackupRestored?: () => Promise<void> | void;
  onSaveSettings: (
    patch: Partial<
      Omit<StoreSettings, 'updatedAt' | 'enabledPaymentMethods' | 'enabledPriceTiers'>
    > & {
      enabledPaymentMethods?: Partial<EnabledPaymentMethodsConfig>;
      enabledPriceTiers?: Partial<EnabledPriceTiersConfig>;
    }
  ) => Promise<StoreSettings>;
  onResetDemoStore?: (
    payload: ResetDemoStorePayload
  ) => Promise<{ durablePersistence: boolean } | void>;
}

const PAYMENT_OPTIONS: Array<{
  key: keyof EnabledPaymentMethodsConfig;
  label: string;
  desc: string;
}> = [
  { key: 'CASH', label: 'Tunai (Cash)', desc: 'Pembayaran kasir fisik & pelunasan di tempat' },
  { key: 'QRIS', label: 'QRIS', desc: 'Scan QRIS toko untuk Storefront & POS' },
  { key: 'VIRTUAL_ACCOUNT', label: 'Virtual Account Bank', desc: 'Pembayaran via nomor VA / rekening bank' },
  { key: 'BANK_TRANSFER', label: 'Transfer Bank Manual', desc: 'Konfirmasi pelunasan manual oleh Admin' },
  { key: 'E_WALLET', label: 'E-Wallet', desc: 'GoPay, OVO, DANA, ShopeePay' },
  { key: 'CARD_DEBIT_CREDIT', label: 'Kartu Debit & Kredit', desc: 'Mesin EDC kasir fisik' },
  { key: 'COD', label: 'COD / Ketemuan (Bayar di Tempat)', desc: 'Ketemuan & bayar tunai di tempat (gratis ongkir)' },
];

export function StoreSettingsView({
  settings,
  staffToken,
  durablePersistence = true,
  hasDemoProducts = false,
  onBackupRestored,
  onSaveSettings,
  onResetDemoStore,
}: StoreSettingsViewProps) {
  const [storeName, setStoreName] = useState(settings.storeName);
  const [storeWhatsapp, setStoreWhatsapp] = useState(settings.storeWhatsapp ?? '');
  const [bankAccountInfo, setBankAccountInfo] = useState(settings.bankAccountInfo ?? '');
  const [qrisImageUrl, setQrisImageUrl] = useState(settings.qrisImageUrl ?? '');
  const [onlinePaymentVerification, setOnlinePaymentVerification] =
    useState<OnlinePaymentVerificationMode>(
      settings.onlinePaymentVerification ?? 'AUTO_PAID'
    );
  const [simpleMode, setSimpleMode] = useState<boolean>(settings.simpleMode ?? true);
  const [uploadingQris, setUploadingQris] = useState(false);

  // Clean-start UMKM onboarding reset form
  const [showResetBox, setShowResetBox] = useState(false);
  const [resetStoreName, setResetStoreName] = useState('');
  const [resetBranchName, setResetBranchName] = useState('Cabang Utama');
  const [resetBranchCity, setResetBranchCity] = useState('');
  const [resetBranchAddress, setResetBranchAddress] = useState('');
  const [resetWhatsapp, setResetWhatsapp] = useState('');
  const [resetBankInfo, setResetBankInfo] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const [taxEnabled, setTaxEnabled] = useState(settings.taxEnabled);
  const [taxName, setTaxName] = useState(settings.taxName);
  const [taxRatePercent, setTaxRatePercent] = useState(settings.taxRatePercent);
  const [shippingRatePerKm, setShippingRatePerKm] = useState(
    String(Math.round(Number(settings.shippingRatePerKm)))
  );
  const [minShippingFee, setMinShippingFee] = useState(
    String(Math.round(Number(settings.minShippingFee)))
  );
  const [freeShippingRadiusKm, setFreeShippingRadiusKm] = useState(
    String(settings.freeShippingRadiusKm)
  );
  const [poPaymentPolicy, setPoPaymentPolicy] = useState<PoPaymentPolicy>(
    settings.poPaymentPolicy
  );
  const [poDpPercent, setPoDpPercent] = useState(String(Number(settings.poDpPercent)));
  const [enabledPaymentMethods, setEnabledPaymentMethods] =
    useState<EnabledPaymentMethodsConfig>(settings.enabledPaymentMethods);
  const [enabledPriceTiers, setEnabledPriceTiers] = useState<EnabledPriceTiersConfig>(
    settings.enabledPriceTiers
  );

  const [saving, setSaving] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [pendingRestoreFile, setPendingRestoreFile] = useState<File | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRestoreBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !staffToken) return;
    setPendingRestoreFile(file);
  };

  const executeRestoreBackup = async () => {
    const file = pendingRestoreFile;
    setPendingRestoreFile(null);
    if (!file || !staffToken) return;

    setRestoreBusy(true);
    setErrorMsg(null);
    setSavedNotice(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      const res = await fetch(apiUrl('/api/store/restore'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal memulihkan file backup JSON.');
      }
      if (onBackupRestored) await onBackupRestored();
      setSavedNotice(
        `Backup berhasil dipulihkan: ${data.restoredBranches} cabang, ${data.restoredVariants} produk, ${data.restoredOrders} pesanan, ${data.restoredJournals} jurnal.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'File JSON backup tidak valid atau gagal dipulihkan.'
      );
    } finally {
      setRestoreBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    if (!staffToken) return;
    setBackupBusy(true);
    setErrorMsg(null);
    setSavedNotice(null);
    try {
      const res = await fetch(apiUrl('/api/store/backup'), {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      if (!res.ok) throw new Error('Gagal mengunduh cadangan data dari server.');
      const data = await res.json().catch(() => ({}));
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `backup-${(settings.storeName || 'tokoku').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setSavedNotice('Cadangan data lengkap toko (JSON) berhasil diunduh ke perangkat Anda.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengunduh backup data.');
    } finally {
      setBackupBusy(false);
    }
  };

  useEffect(() => {
    setStoreName(settings.storeName);
    setStoreWhatsapp(settings.storeWhatsapp ?? '');
    setBankAccountInfo(settings.bankAccountInfo ?? '');
    setQrisImageUrl(settings.qrisImageUrl ?? '');
    setOnlinePaymentVerification(settings.onlinePaymentVerification ?? 'AUTO_PAID');
    setSimpleMode(settings.simpleMode ?? true);
    setTaxEnabled(settings.taxEnabled);
    setTaxName(settings.taxName);
    setTaxRatePercent(settings.taxRatePercent);
    setShippingRatePerKm(String(Math.round(Number(settings.shippingRatePerKm))));
    setMinShippingFee(String(Math.round(Number(settings.minShippingFee))));
    setFreeShippingRadiusKm(String(settings.freeShippingRadiusKm));
    setPoPaymentPolicy(settings.poPaymentPolicy);
    setPoDpPercent(String(Number(settings.poDpPercent)));
    setEnabledPaymentMethods(settings.enabledPaymentMethods);
    setEnabledPriceTiers(settings.enabledPriceTiers);
  }, [settings]);

  const togglePayment = (key: keyof EnabledPaymentMethodsConfig) => {
    setEnabledPaymentMethods((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleUploadQris = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingQris(true);
    setErrorMsg(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, { maxDimension: 520, quality: 0.85 });
      setQrisImageUrl(dataUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memproses gambar QRIS.');
    } finally {
      setUploadingQris(false);
      e.target.value = '';
    }
  };

  const handleResetDemoSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!onResetDemoStore) return;
    setResetError(null);
    setResetNotice(null);
    setErrorMsg(null);
    setSavedNotice(null);
    if (
      resetStoreName.trim().length < 2 ||
      resetBranchName.trim().length < 2 ||
      resetBranchCity.trim().length < 2 ||
      resetBranchAddress.trim().length < 4 ||
      resetWhatsapp.trim().length < 6
    ) {
      const msg =
        'Lengkapi Nama Toko (min 2 huruf), Cabang Utama, Kota, Alamat (min 4 huruf), dan Nomor WA (min 6 angka) untuk menghapus data demo.';
      setResetError(msg);
      setErrorMsg(msg);
      return;
    }
    setResetBusy(true);
    try {
      const res = await onResetDemoStore({
        storeName: resetStoreName.trim(),
        branchName: resetBranchName.trim(),
        branchCity: resetBranchCity.trim(),
        branchAddress: resetBranchAddress.trim(),
        storeWhatsapp: resetWhatsapp.trim(),
        bankAccountInfo: resetBankInfo.trim() || undefined,
      });
      setShowResetBox(false);
      if (res && res.durablePersistence === false) {
        const warnMsg =
          'Data demo dibersihkan sementara di memori, TETAPI backend Vercel belum terhubung ke database Postgres (DATABASE_URL). Data akan kembali ke demo saat refresh sampai Neon/Supabase Postgres dihubungkan di Storage Vercel.';
        setResetError(warnMsg);
        setErrorMsg(warnMsg);
      } else {
        const okMsg = `Toko "${resetStoreName.trim()}" siap dipakai! Seluruh data demo sudah dibersihkan secara permanen dan verifikasi pembayaran manual diaktifkan.`;
        setResetNotice(okMsg);
        setSavedNotice(okMsg);
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Gagal mereset data demo.';
      setResetError(errText);
      setErrorMsg(errText);
    } finally {
      setResetBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavedNotice(null);

    if (storeName.trim().length < 2) {
      setErrorMsg('Nama toko minimal 2 karakter.');
      return;
    }

    const anyPaymentEnabled = Object.values(enabledPaymentMethods).some(Boolean);
    if (!anyPaymentEnabled) {
      setErrorMsg('Minimal satu metode pembayaran harus aktif.');
      return;
    }

    const rateNum = Number(taxRatePercent);
    const dpNum = Number(poDpPercent);
    const shipPerKmNum = Number(shippingRatePerKm);
    const minShipNum = Number(minShippingFee);
    const freeRadiusNum = Number(freeShippingRadiusKm);

    if (taxEnabled && (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 100)) {
      setErrorMsg('Tarif pajak harus di antara 0% sampai 100%.');
      return;
    }
    if (
      shippingRatePerKm.trim() === '' ||
      !Number.isFinite(shipPerKmNum) ||
      shipPerKmNum < 0
    ) {
      setErrorMsg('Tarif ongkir per KM harus berupa angka valid minimal 0.');
      return;
    }
    if (minShippingFee.trim() === '' || !Number.isFinite(minShipNum) || minShipNum < 0) {
      setErrorMsg('Ongkir minimum harus berupa angka valid minimal 0.');
      return;
    }
    if (
      freeShippingRadiusKm.trim() === '' ||
      !Number.isFinite(freeRadiusNum) ||
      freeRadiusNum < 0 ||
      freeRadiusNum > 500
    ) {
      setErrorMsg('Radius gratis ongkir harus di antara 0 sampai 500 km.');
      return;
    }
    if (
      poPaymentPolicy !== 'FULL_ONLY' &&
      (poDpPercent.trim() === '' || !Number.isFinite(dpNum) || dpNum < 1 || dpNum > 99)
    ) {
      setErrorMsg('Persentase DP Pre-Order harus di antara 1% sampai 99%.');
      return;
    }

    const safeTaxRate = Number.isFinite(rateNum) ? Math.min(100, Math.max(0, rateNum)) : 0;
    const safeDpPercent =
      poPaymentPolicy === 'FULL_ONLY'
        ? Math.min(99, Math.max(1, Number(settings.poDpPercent) || 30))
        : dpNum;

    setSaving(true);
    try {
      await onSaveSettings({
        storeName: storeName.trim() || 'Tokoku UMKM',
        storeWhatsapp: storeWhatsapp.trim(),
        bankAccountInfo: bankAccountInfo.trim(),
        qrisImageUrl: qrisImageUrl.trim(),
        onlinePaymentVerification,
        simpleMode,
        taxEnabled,
        taxName: taxName.trim() || 'PPN',
        taxRatePercent: safeTaxRate.toFixed(2),
        shippingRatePerKm: shipPerKmNum.toFixed(2),
        minShippingFee: minShipNum.toFixed(2),
        freeShippingRadiusKm: freeRadiusNum,
        poPaymentPolicy,
        poDpPercent: safeDpPercent.toFixed(2),
        enabledPaymentMethods,
        enabledPriceTiers,
      });
      setSavedNotice('Pengaturan toko tersimpan dan langsung berlaku pada Storefront, POS, dan pembukuan.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan toko.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Pengaturan Toko Fleksibel (UMKM)
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Atur identitas toko, pajak opsional, tarif ongkir kurir toko, kebijakan Pre-Order, metode pembayaran, dan tier harga.
          </p>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
        </button>
      </div>

      {savedNotice && (
        <div className="bg-teal-50 border border-teal-200 rounded-lg p-3.5 text-sm text-teal-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
          <span>{savedNotice}</span>
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Identitas & Pajak */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Identitas &amp; Pajak Opsional</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Nonaktifkan pajak jika usaha belum PKP. Pajak aktif otomatis masuk ke akun Utang Pajak (2102).
            </p>
          </div>

          <div>
            <label htmlFor="set-store-name" className="block text-xs font-medium text-slate-700 mb-1">
              Nama Toko (tampil di Header, Nota &amp; Struk)
            </label>
            <input
              id="set-store-name"
              type="text"
              required
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="set-store-wa" className="block text-xs font-medium text-slate-700 mb-1">
                Nomor WhatsApp Resmi Toko
              </label>
              <input
                id="set-store-wa"
                type="text"
                value={storeWhatsapp}
                onChange={(e) => setStoreWhatsapp(e.target.value)}
                placeholder="081234567890"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label htmlFor="set-pay-verify" className="block text-xs font-medium text-slate-700 mb-1">
                Verifikasi Bayar Online
              </label>
              <select
                id="set-pay-verify"
                value={onlinePaymentVerification}
                onChange={(e) =>
                  setOnlinePaymentVerification(e.target.value as OnlinePaymentVerificationMode)
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="MANUAL_PENDING">Verifikasi Manual (Direkomendasikan UMKM)</option>
                <option value="AUTO_PAID">Langsung Tercatat Lunas (Gateway / Tanpa Verifikasi)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="set-bank-info" className="block text-xs font-medium text-slate-700 mb-1">
              Info Rekening Transfer Bank (tampil di instruksi checkout &amp; struk WA)
            </label>
            <textarea
              id="set-bank-info"
              rows={2}
              value={bankAccountInfo}
              onChange={(e) => setBankAccountInfo(e.target.value)}
              placeholder="Contoh: BCA 1234567890 a.n. Toko Maju Jaya / BRI 0987654321"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
            <div className="space-y-1">
              <div className="text-xs font-medium text-slate-800">Gambar QRIS Statis Toko (Opsional)</div>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-teal-800 bg-white hover:bg-teal-50 border border-teal-300 rounded cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  {uploadingQris ? 'Mengompres...' : 'Upload QRIS'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleUploadQris}
                    disabled={uploadingQris}
                    className="hidden"
                  />
                </label>
                {qrisImageUrl && (
                  <button
                    type="button"
                    onClick={() => setQrisImageUrl('')}
                    className="px-2 py-1 text-xs text-red-700 hover:bg-red-50 border border-red-200 rounded"
                  >
                    Hapus QRIS
                  </button>
                )}
              </div>
            </div>
            {qrisImageUrl && (
              <img
                src={qrisImageUrl}
                alt="QRIS Toko"
                className="w-16 h-16 object-contain rounded border border-slate-200 bg-white p-0.5 shrink-0"
              />
            )}
          </div>

          <label className="flex items-start gap-3 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={simpleMode}
              onChange={(e) => setSimpleMode(e.target.checked)}
              className="mt-1 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <span className="text-sm text-slate-800">
              <span className="font-medium block">Mode UMKM Sederhana</span>
              <span className="text-xs text-slate-500">
                Sembunyikan menu teknis (Google Sheets / Prisma Schema) dari sidebar agar tampilan Admin lebih fokus.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-3 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={taxEnabled}
              onChange={(e) => setTaxEnabled(e.target.checked)}
              className="mt-1 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            <span className="text-sm text-slate-800">
              <span className="font-medium block">Aktifkan Pajak Penjualan</span>
              <span className="text-xs text-slate-500">
                Jika nonaktif, harga di kasir dan checkout tanpa tambahan pajak (0%).
              </span>
            </span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="set-tax-name" className="block text-xs font-medium text-slate-700 mb-1">
                Label Pajak
              </label>
              <input
                id="set-tax-name"
                type="text"
                disabled={!taxEnabled}
                value={taxName}
                onChange={(e) => setTaxName(e.target.value)}
                placeholder="PPN / PB1"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md disabled:bg-slate-100"
              />
            </div>
            <div>
              <label htmlFor="set-tax-rate" className="block text-xs font-medium text-slate-700 mb-1">
                Tarif Pajak (%)
              </label>
              <input
                id="set-tax-rate"
                type="number"
                step="0.5"
                min="0"
                max="100"
                disabled={!taxEnabled}
                value={taxRatePercent}
                onChange={(e) => setTaxRatePercent(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono disabled:bg-slate-100"
              />
            </div>
          </div>
        </section>

        {/* Ongkir UMKM */}
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Tarif Ongkir Kurir Toko</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Ambil di Toko (Pickup) dan COD / Ketemuan gratis ongkir (Rp 0). Tarif per km hanya berlaku untuk Antar Kurir Toko.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="set-ship-km" className="block text-xs font-medium text-slate-700 mb-1">
                Tarif per KM (Rp)
              </label>
              <input
                id="set-ship-km"
                type="number"
                min="0"
                value={shippingRatePerKm}
                onChange={(e) => setShippingRatePerKm(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label htmlFor="set-ship-min" className="block text-xs font-medium text-slate-700 mb-1">
                Ongkir Minimum (Rp)
              </label>
              <input
                id="set-ship-min"
                type="number"
                min="0"
                value={minShippingFee}
                onChange={(e) => setMinShippingFee(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <div>
              <label htmlFor="set-ship-free" className="block text-xs font-medium text-slate-700 mb-1">
                Gratis Radius (KM)
              </label>
              <input
                id="set-ship-free"
                type="number"
                min="0"
                step="0.5"
                value={freeShippingRadiusKm}
                onChange={(e) => setFreeShippingRadiusKm(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
          </div>

          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md p-3 font-mono tabular-nums">
            Contoh tarif 5 km: {Number(freeShippingRadiusKm) >= 5 ? 'Rp 0 (Gratis radius)' : formatIDR(Math.max(Number(minShippingFee) || 0, Math.round(5 * (Number(shippingRatePerKm) || 0))).toFixed(2))}
          </div>
        </section>
      </div>

      {/* Kebijakan PO & Tier Harga */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Kebijakan Pembayaran Pre-Order</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Mengatur pilihan pembayaran PO di Storefront (DP dicatat sebagai Liabilitas Akun 2103 hingga barang dikirim).
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="set-po-policy" className="block text-xs font-medium text-slate-700 mb-1">
                Aturan Pembayaran PO
              </label>
              <select
                id="set-po-policy"
                value={poPaymentPolicy}
                onChange={(e) => setPoPaymentPolicy(e.target.value as PoPaymentPolicy)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="DP_OR_FULL">Bebas Pilih DP atau Lunas 100%</option>
                <option value="FULL_ONLY">Wajib Lunas 100% di Awal</option>
                <option value="DP_ONLY">Wajib DP (Pelunasan Saat Kirim)</option>
              </select>
            </div>
            <div>
              <label htmlFor="set-po-dp" className="block text-xs font-medium text-slate-700 mb-1">
                Persentase DP Default (%)
              </label>
              <input
                id="set-po-dp"
                type="number"
                min="1"
                max="99"
                disabled={poPaymentPolicy === 'FULL_ONLY'}
                value={poDpPercent}
                onChange={(e) => setPoDpPercent(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2.5">
            <div className="text-xs font-semibold text-slate-800">Tier Harga Aktif</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabledPriceTiers.MEMBER}
                  onChange={(e) =>
                    setEnabledPriceTiers((prev) => ({ ...prev, MEMBER: e.target.checked }))
                  }
                  className="mt-0.5 rounded border-slate-300 text-teal-700"
                />
                <span className="text-xs text-slate-700">
                  <strong className="block text-slate-900">Harga Member</strong>
                  Tampilkan opsi harga khusus member di Storefront &amp; POS
                </span>
              </label>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabledPriceTiers.WHOLESALE}
                  onChange={(e) =>
                    setEnabledPriceTiers((prev) => ({ ...prev, WHOLESALE: e.target.checked }))
                  }
                  className="mt-0.5 rounded border-slate-300 text-teal-700"
                />
                <span className="text-xs text-slate-700">
                  <strong className="block text-slate-900">Harga Grosir</strong>
                  Potongan otomatis jika kuantitas memenuhi batas minimal grosir
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* Metode Pembayaran Aktif */}
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">Metode Pembayaran Aktif</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Metode yang dinonaktifkan disembunyikan di halaman pembeli &amp; kasir serta ditolak otomatis oleh server.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {PAYMENT_OPTIONS.map((opt) => (
              <label
                key={opt.key}
                className="flex items-start gap-2.5 p-2.5 rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={enabledPaymentMethods[opt.key]}
                  onChange={() => togglePayment(opt.key)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700"
                />
                <span className="text-xs">
                  <strong className="block text-slate-900">{opt.label}</strong>
                  <span className="text-slate-500">{opt.desc}</span>
                </span>
              </label>
            ))}
          </div>
        </section>
      </div>
    </form>

      {/* Cadangan & Pemulihan Data Toko (Backup / Restore JSON) */}
      {staffToken && (
        <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl">
            <h2 className="text-base font-semibold text-slate-900">
              Cadangkan &amp; Pulihkan Data Toko (Arsip JSON)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Unduh salinan lengkap produk, stok cabang, pesanan, jurnal akuntansi, dan pengaturan toko untuk arsip bulanan — atau pulihkan kembali dari file backup JSON kapan saja (password staf tetap aman).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={backupBusy || restoreBusy}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 disabled:opacity-60 rounded-md whitespace-nowrap"
            >
              {backupBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              {backupBusy ? 'Mengunduh...' : 'Unduh Backup JSON'}
            </button>
            <label
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-md whitespace-nowrap cursor-pointer ${
                restoreBusy || backupBusy ? 'opacity-60 pointer-events-none' : ''
              }`}
            >
              {restoreBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{restoreBusy ? 'Memulihkan...' : 'Pulihkan Backup (.json)'}</span>
              <input
                type="file"
                accept=".json,application/json"
                disabled={restoreBusy || backupBusy}
                onChange={(e) => void handleRestoreBackupFile(e)}
                className="sr-only"
              />
            </label>
          </div>
        </section>
      )}

      {/* Mulai Toko Baru / Bersihkan Data Demo */}
      {onResetDemoStore && (
        <section
          className={`border rounded-lg p-5 space-y-4 ${
            settings.demoCleared && !hasDemoProducts
              ? 'bg-emerald-50/60 border-emerald-200'
              : 'bg-amber-50/70 border-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              {settings.demoCleared && !hasDemoProducts ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              )}
              <div>
                <h2
                  className={`text-base font-semibold ${
                    settings.demoCleared && !hasDemoProducts
                      ? 'text-emerald-950'
                      : 'text-amber-950'
                  }`}
                >
                  {settings.demoCleared && !hasDemoProducts
                    ? `Toko "${settings.storeName}" Aktif (Data Contoh Sudah Dihapus)`
                    : 'Mulai Toko Sendiri (Hapus Data Contoh)'}
                </h2>
                <p
                  className={`text-xs mt-0.5 ${
                    settings.demoCleared && !hasDemoProducts
                      ? 'text-emerald-800'
                      : 'text-amber-800'
                  }`}
                >
                  {settings.demoCleared && !hasDemoProducts
                    ? 'Seluruh produk dan transaksi contoh sudah dibersihkan. Anda bisa langsung menambah produk dan melayani pelanggan. Gunakan tombol di kanan hanya jika ingin menghapus ulang semua data dari nol.'
                    : 'Bersihkan seluruh produk kopi demo, cabang contoh, dan transaksi dummy agar toko siap dipakai operasional UMKM nyata. Akun staf tetap aman dan diarahkan ke cabang utama baru.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowResetBox((prev) => {
                  const next = !prev;
                  if (next) {
                    if (!resetStoreName.trim() && settings.storeName && settings.storeName !== 'Tokoku UMKM') {
                      setResetStoreName(settings.storeName);
                    }
                    if (!resetWhatsapp.trim() && settings.storeWhatsapp) {
                      setResetWhatsapp(settings.storeWhatsapp);
                    }
                    if (!resetBankInfo.trim() && settings.bankAccountInfo) {
                      setResetBankInfo(settings.bankAccountInfo);
                    }
                  }
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border rounded-md whitespace-nowrap ${
                settings.demoCleared && !hasDemoProducts
                  ? 'text-slate-700 border-slate-300 hover:bg-slate-50'
                  : 'text-amber-950 border-amber-300 hover:bg-amber-100'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {showResetBox
                ? 'Tutup Form'
                : settings.demoCleared && !hasDemoProducts
                  ? 'Reset Ulang Toko'
                  : 'Atur Toko Baru'}
            </button>
          </div>

          {!durablePersistence && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-900">
              <strong>Perhatian:</strong> Server backend belum terhubung ke database permanen (<code>DATABASE_URL</code> belum diset di Vercel). Jika Anda membersihkan data demo sekarang, data akan kembali muncul setelah refresh/cold-start. Hubungkan Neon/Supabase Postgres di Vercel Storage lalu Redeploy backend terlebih dahulu.
            </div>
          )}

          {resetNotice && (
            <div className="bg-teal-50 border border-teal-200 rounded-lg p-3 text-xs text-teal-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
              <span>{resetNotice}</span>
            </div>
          )}

          {showResetBox && (
            <form
              onSubmit={handleResetDemoSubmit}
              className="bg-white border border-amber-200 rounded-lg p-4 space-y-3"
            >
              {resetError && (
                <div className="bg-red-50 border border-red-200 rounded-md p-2.5 text-xs text-red-800">
                  {resetError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reset-store-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Toko Usaha Anda *
                  </label>
                  <input
                    id="reset-store-name"
                    type="text"
                    required
                    minLength={2}
                    value={resetStoreName}
                    onChange={(e) => setResetStoreName(e.target.value)}
                    placeholder="Contoh: Toko Berkah Jaya"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="reset-wa" className="block text-xs font-medium text-slate-700 mb-1">
                    Nomor WhatsApp Toko *
                  </label>
                  <input
                    id="reset-wa"
                    type="text"
                    required
                    minLength={6}
                    value={resetWhatsapp}
                    onChange={(e) => setResetWhatsapp(e.target.value)}
                    placeholder="081234567890"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="reset-branch-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Cabang Utama *
                  </label>
                  <input
                    id="reset-branch-name"
                    type="text"
                    required
                    minLength={2}
                    value={resetBranchName}
                    onChange={(e) => setResetBranchName(e.target.value)}
                    placeholder="Cabang Pusat"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="reset-branch-city" className="block text-xs font-medium text-slate-700 mb-1">
                    Kota / Kabupaten *
                  </label>
                  <input
                    id="reset-branch-city"
                    type="text"
                    required
                    minLength={2}
                    value={resetBranchCity}
                    onChange={(e) => setResetBranchCity(e.target.value)}
                    placeholder="Contoh: Semarang"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="reset-branch-addr" className="block text-xs font-medium text-slate-700 mb-1">
                  Alamat Lengkap Cabang Utama *
                </label>
                <input
                  id="reset-branch-addr"
                  type="text"
                  required
                  minLength={4}
                  value={resetBranchAddress}
                  onChange={(e) => setResetBranchAddress(e.target.value)}
                  placeholder="Jl. Merdeka No. 10, Kec. ..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="reset-bank-info" className="block text-xs font-medium text-slate-700 mb-1">
                  Info Rekening Bank (Opsional)
                </label>
                <input
                  id="reset-bank-info"
                  type="text"
                  value={resetBankInfo}
                  onChange={(e) => setResetBankInfo(e.target.value)}
                  placeholder="BCA 1234567890 a.n. Nama Pemilik"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowResetBox(false);
                    setResetError(null);
                  }}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-60 rounded-md"
                >
                  {resetBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Bersihkan Demo &amp; Aktifkan Toko Saya
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      <ConfirmDialog
        open={Boolean(pendingRestoreFile)}
        title={`Pulihkan backup "${pendingRestoreFile?.name ?? ''}"?`}
        description="Data produk, stok, pesanan, voucher, pelanggan, dan pembukuan saat ini akan diganti dengan isi file backup. Akun login staf Anda tetap aman."
        confirmLabel="Ya, Pulihkan Data"
        tone="warning"
        onCancel={() => setPendingRestoreFile(null)}
        onConfirm={() => void executeRestoreBackup()}
      />
    </div>
  );
}
