import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderArchive,
  ClipboardList,
  RefreshCw,
} from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';
import { GoogleSignInButton } from './GoogleSignInButton';
import { apiUrl } from '../lib/apiClient';
import { isCustomFirebaseGoogleEnabled } from '../lib/firebase';
import {
  addBranchTabToSpreadsheet,
  createOmnichannelMasterSpreadsheet,
  createPreOrderGoogleForm,
  fetchGoogleFormResponses,
  fetchSpreadsheetTabs,
  listDriveFiles,
  pullBranchStockFromSheet,
  pushBranchStockToSheet,
  uploadBackupSnapshotToDrive,
  type DriveFileItem,
  type FormResponseSummary,
} from '../lib/workspaceApi';
import type {
  BranchItem,
  BranchStockItem,
  OrderItemRecord,
  ProductVariantItem,
} from '@tokoku/shared/types';

interface IntegrationsSchemaViewProps {
  staffToken: string;
  storeName?: string;
  accessToken: string | null;
  userEmail: string | null;
  onGoogleSignIn: () => void;
  branches: BranchItem[];
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  orders: OrderItemRecord[];
  onAdjustStock?: (
    branchId: string,
    variantId: string,
    qtyDelta: number,
    unitCost: string,
    notes: string
  ) => Promise<void> | void;
}

interface PendingConfirm {
  title: string;
  description: string;
  details: string[];
  confirmLabel: string;
  action: () => Promise<void>;
}

export function IntegrationsSchemaView({
  staffToken,
  storeName = 'Tokoku UMKM',
  accessToken,
  userEmail,
  onGoogleSignIn,
  branches,
  variants,
  stocks,
  orders,
  onAdjustStock,
}: IntegrationsSchemaViewProps) {
  const [subTab, setSubTab] = useState<'WORKSPACE' | 'PRISMA'>('WORKSPACE');

  // Prisma Schema state
  const [schemaData, setSchemaData] = useState<{
    path: string;
    schema: string;
    lineCount: number;
    modelCount: number;
    enumCount: number;
    decimalCount: number;
  } | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaSearch, setSchemaSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const googleWorkspaceConfigured = isCustomFirebaseGoogleEnabled();

  // Google Sheets state (persisted locally so Admin keeps linked Spreadsheet ID)
  const [spreadsheetId, setSpreadsheetId] = useState(() =>
    typeof window !== 'undefined' ? window.localStorage.getItem('niagaomni_ws_sheet_id') ?? '' : ''
  );
  const [spreadsheetUrl, setSpreadsheetUrl] = useState('');
  const [sheetTabs, setSheetTabs] = useState<string[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState(branches[0]?.id ?? '');
  const [pulledRows, setPulledRows] = useState<string[][]>([]);

  // Google Drive state
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);

  // Google Forms state
  const [formId, setFormId] = useState(() =>
    typeof window !== 'undefined' ? window.localStorage.getItem('niagaomni_ws_form_id') ?? '' : ''
  );
  const [formUrl, setFormUrl] = useState('');
  const [formResponses, setFormResponses] = useState<FormResponseSummary[]>([]);

  // Shared status & confirmation modal
  const [busy, setBusy] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      if (spreadsheetId.trim()) {
        window.localStorage.setItem('niagaomni_ws_sheet_id', spreadsheetId.trim());
      } else {
        window.localStorage.removeItem('niagaomni_ws_sheet_id');
      }
    }
  }, [spreadsheetId]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      if (formId.trim()) {
        window.localStorage.setItem('niagaomni_ws_form_id', formId.trim());
      } else {
        window.localStorage.removeItem('niagaomni_ws_form_id');
      }
    }
  }, [formId]);

  useEffect(() => {
    setSchemaError(null);
    fetch(apiUrl('/api/prisma-schema'), {
      headers: { Authorization: `Bearer ${staffToken}` },
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || 'Skema Prisma tidak tersedia pada runtime ini.');
        }
        if (data.schema) setSchemaData(data);
      })
      .catch((err) => {
        setSchemaError(
          err instanceof Error ? err.message : 'Gagal memuat skema Prisma dari server.'
        );
      });
  }, [staffToken]);

  useEffect(() => {
    if (branches.length > 0 && !branches.some((b) => b.id === selectedBranchId)) {
      setSelectedBranchId(branches[0].id);
    }
  }, [branches, selectedBranchId]);

  const selectedBranch = branches.find((b) => b.id === selectedBranchId) ?? branches[0];

  const handleCopySchema = async () => {
    if (!schemaData?.schema) return;
    try {
      await navigator.clipboard.writeText(schemaData.schema);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setSchemaError('Gagal menyalin skema ke clipboard browser.');
    }
  };

  const handleDownloadSchema = () => {
    if (!schemaData?.schema) return;
    const blob = new Blob([schemaData.schema], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'schema.prisma';
    a.click();
    URL.revokeObjectURL(url);
  };

  const runConfirmedAction = async () => {
    if (!pendingConfirm) return;
    setBusy(true);
    setWorkspaceError(null);
    setWorkspaceNotice(null);
    try {
      await pendingConfirm.action();
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Operasi Google Workspace gagal.');
    } finally {
      setBusy(false);
      setPendingConfirm(null);
    }
  };

  const requireToken = () => {
    if (!accessToken) {
      setWorkspaceError('Silakan klik "Sign in with Google" terlebih dahulu untuk mengaktifkan akses Google Sheets, Drive, dan Forms.');
      return false;
    }
    return true;
  };

  const requestCreateMasterSheet = () => {
    if (!requireToken()) return;
    const tabNames = branches.map((b) => b.googleSheetTabName);
    setPendingConfirm({
      title: 'Buat Workbook Master Google Sheets?',
      description:
        'Aksi ini akan membuat file Google Sheets baru di akun Google Anda dengan tab stok terpisah untuk setiap cabang aktif.',
      details: [
        `Nama File: ${storeName} — Master Stok Multi-Cabang`,
        `Tab dibuat (${tabNames.length}): ${tabNames.join(', ')}`,
      ],
      confirmLabel: 'Buat Google Sheets',
      action: async () => {
        const res = await createOmnichannelMasterSpreadsheet(
          accessToken!,
          `${storeName} — Master Stok Multi-Cabang`,
          tabNames
        );
        setSpreadsheetId(res.spreadsheetId);
        setSpreadsheetUrl(res.spreadsheetUrl);
        setSheetTabs(res.tabs.map((t) => t.title));
        setWorkspaceNotice(
          `Spreadsheet berhasil dibuat (ID: ${res.spreadsheetId}) dengan ${res.tabs.length} tab cabang.`
        );
      },
    });
  };

  const requestAddBranchTab = () => {
    if (!requireToken()) return;
    if (!selectedBranch) {
      setWorkspaceError('Belum ada cabang toko yang tersedia.');
      return;
    }
    if (!spreadsheetId.trim()) {
      setWorkspaceError('Masukkan Spreadsheet ID atau buat Workbook Master terlebih dahulu.');
      return;
    }
    const tabName = selectedBranch.googleSheetTabName;
    setPendingConfirm({
      title: `Tambahkan Tab "${tabName}" ke Google Sheets?`,
      description:
        'Aksi ini akan memodifikasi Spreadsheet Anda dengan menambahkan worksheet baru untuk cabang terpilih.',
      details: [`Spreadsheet ID: ${spreadsheetId.trim()}`, `Tab Baru: ${tabName}`],
      confirmLabel: 'Tambahkan Tab',
      action: async () => {
        await addBranchTabToSpreadsheet(accessToken!, spreadsheetId, tabName);
        const meta = await fetchSpreadsheetTabs(accessToken!, spreadsheetId);
        setSheetTabs(meta.tabs.map((t) => t.title));
        setWorkspaceNotice(`Tab "${tabName}" berhasil ditambahkan ke "${meta.title}".`);
      },
    });
  };

  const requestPushStockToSheet = () => {
    if (!requireToken()) return;
    if (!selectedBranch) {
      setWorkspaceError('Belum ada cabang toko yang tersedia.');
      return;
    }
    if (!spreadsheetId.trim()) {
      setWorkspaceError('Masukkan Spreadsheet ID terlebih dahulu.');
      return;
    }
    const branchStocks = stocks.filter((s) => s.branchId === selectedBranch.id);
    const rows: Array<Array<string | number>> = [
      [
        'SKU_ID',
        'Produk',
        'Lokasi Rak',
        'Stok Fisik',
        'Stok Terkunci (RO)',
        'Stok Terjual (RO)',
        'Reorder Point',
        'HPP (Decimal)',
        'Last_Synced_At',
      ],
      ...branchStocks.map((s) => {
        const v = variants.find((x) => x.id === s.variantId);
        return [
          v?.sku ?? s.variantId,
          v?.productName ?? '-',
          s.binLocation,
          s.physicalQty,
          s.lockedQty,
          s.soldQtyCumulative,
          s.reorderPoint,
          s.weightedAvgCost,
          new Date().toISOString(),
        ];
      }),
    ];

    setPendingConfirm({
      title: `Sinkronkan (Push) Stok ${selectedBranch.name} ke Sheets?`,
      description:
        'Aksi ini akan menimpa rentang sel A1:I pada tab cabang di Google Sheets dengan data stok terbaru dari sistem.',
      details: [
        `Spreadsheet ID: ${spreadsheetId.trim()}`,
        `Tab Target: ${selectedBranch.googleSheetTabName}`,
        `Jumlah Baris SKU: ${branchStocks.length} baris (+ header)`,
      ],
      confirmLabel: 'Push ke Google Sheets',
      action: async () => {
        const res = await pushBranchStockToSheet(
          accessToken!,
          spreadsheetId,
          selectedBranch.googleSheetTabName,
          rows
        );
        setWorkspaceNotice(
          `Batch update selesai: ${res.updatedCells} sel diperbarui di tab ${selectedBranch.googleSheetTabName}.`
        );
      },
    });
  };

  const handlePullStockFromSheet = async () => {
    if (!requireToken()) return;
    if (!selectedBranch) {
      setWorkspaceError('Belum ada cabang toko yang tersedia.');
      return;
    }
    if (!spreadsheetId.trim()) {
      setWorkspaceError('Masukkan Spreadsheet ID terlebih dahulu.');
      return;
    }
    setBusy(true);
    setWorkspaceError(null);
    try {
      const meta = await fetchSpreadsheetTabs(accessToken!, spreadsheetId);
      const tabNames = meta.tabs.map((t) => t.title);
      setSheetTabs(tabNames);
      const targetTab = tabNames.includes(selectedBranch.googleSheetTabName)
        ? selectedBranch.googleSheetTabName
        : tabNames[0];
      if (!targetTab) throw new Error('Spreadsheet tidak memiliki tab.');
      const values = await pullBranchStockFromSheet(accessToken!, spreadsheetId, targetTab);
      setPulledRows(values);
      setWorkspaceNotice(`Berhasil menarik ${values.length} baris dari tab "${targetTab}".`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Gagal menarik data dari Sheets.');
    } finally {
      setBusy(false);
    }
  };

  const pulledStockDiffs = useMemo(() => {
    if (pulledRows.length <= 1 || !selectedBranch) return [];
    const diffs: Array<{
      variantId: string;
      sku: string;
      productName: string;
      systemQty: number;
      sheetQty: number;
      delta: number;
      unitCost: string;
    }> = [];
    for (const row of pulledRows.slice(1)) {
      const sku = String(row[0] ?? '').trim();
      const sheetQtyRaw = Number(row[3]);
      if (!sku || !Number.isInteger(sheetQtyRaw) || sheetQtyRaw < 0) continue;
      const variant = variants.find((v) => v.sku.toLowerCase() === sku.toLowerCase());
      if (!variant) continue;
      if (variant.isPreorder) continue;
      const current = stocks.find(
        (s) => s.branchId === selectedBranch.id && s.variantId === variant.id
      );
      const systemQty = current?.physicalQty ?? 0;
      const delta = sheetQtyRaw - systemQty;
      if (delta !== 0) {
        diffs.push({
          variantId: variant.id,
          sku: variant.sku,
          productName: variant.productName,
          systemQty,
          sheetQty: sheetQtyRaw,
          delta,
          unitCost: current?.weightedAvgCost ?? variant.defaultCostPrice,
        });
      }
    }
    return diffs;
  }, [pulledRows, selectedBranch, variants, stocks]);

  const requestApplyPulledDiffs = () => {
    if (!onAdjustStock || !selectedBranch || pulledStockDiffs.length === 0) return;
    setPendingConfirm({
      title: `Terapkan ${pulledStockDiffs.length} Selisih Stok dari Google Sheets?`,
      description: `Stok fisik di cabang ${selectedBranch.name} akan disesuaikan sesuai angka terbaru dari Google Sheets dan otomatis dicatat di Kartu Stok serta Jurnal Penyesuaian.`,
      details: pulledStockDiffs
        .slice(0, 6)
        .map(
          (d) =>
            `${d.sku} (${d.productName}): ${d.systemQty} → ${d.sheetQty} (${d.delta > 0 ? `+${d.delta}` : d.delta})`
        ),
      confirmLabel: 'Terapkan ke Sistem',
      action: async () => {
        for (const d of pulledStockDiffs) {
          await onAdjustStock(
            selectedBranch.id,
            d.variantId,
            d.delta,
            d.unitCost,
            `Sync 2-arah dari Google Sheets (${selectedBranch.googleSheetTabName})`
          );
        }
        setWorkspaceNotice(
          `${pulledStockDiffs.length} SKU berhasil disinkronkan dari Google Sheets ke stok sistem ${selectedBranch.name}.`
        );
        setPulledRows([]);
      },
    });
  };

  const handleLoadDriveFiles = async () => {
    if (!requireToken()) return;
    setBusy(true);
    setWorkspaceError(null);
    try {
      const files = await listDriveFiles(accessToken!);
      setDriveFiles(files);
      setWorkspaceNotice(`Memuat ${files.length} file terbaru dari Google Drive Anda.`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Gagal membaca Google Drive.');
    } finally {
      setBusy(false);
    }
  };

  const requestUploadDriveBackup = () => {
    if (!requireToken()) return;
    const slug = storeName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tokoku';
    const fileName = `${slug}-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const snapshotJson = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        branchCount: branches.length,
        orderCount: orders.length,
        branches,
        orders,
      },
      null,
      2
    );
    setPendingConfirm({
      title: 'Unggah Snapshot Backup ke Google Drive?',
      description:
        'Aksi ini akan membuat file backup JSON baru di Google Drive Anda berisi ringkasan cabang dan transaksi.',
      details: [
        `Nama File: ${fileName}`,
        `Isi: ${branches.length} cabang, ${orders.length} transaksi`,
      ],
      confirmLabel: 'Unggah ke Google Drive',
      action: async () => {
        const res = await uploadBackupSnapshotToDrive(accessToken!, fileName, snapshotJson);
        setWorkspaceNotice(`Backup "${res.name}" berhasil diunggah ke Google Drive (File ID: ${res.id}).`);
        const updatedFiles = await listDriveFiles(accessToken!);
        setDriveFiles(updatedFiles);
      },
    });
  };

  const requestCreatePreOrderForm = () => {
    if (!requireToken()) return;
    const title = `Form Pre-Order & Request Restock — ${storeName} (${new Date().getFullYear()})`;
    const activeBranches = branches.filter((b) => b.isActive);
    if (activeBranches.length === 0) {
      setWorkspaceError('Tidak ada cabang aktif untuk dimasukkan ke Form Pre-Order.');
      return;
    }
    const branchLabels = activeBranches.map((b) => `${b.name} (${b.code})`);
    setPendingConfirm({
      title: 'Buat Formulir Pre-Order di Google Forms?',
      description:
        'Aksi ini akan membuat Google Form baru di akun Google Anda berisi pertanyaan nama/WA, SKU Pre-Order, dan pilihan cabang aktif.',
      details: [`Judul Form: ${title}`, `Opsi Cabang (${branchLabels.length}): ${branchLabels.join(', ')}`],
      confirmLabel: 'Buat Google Form',
      action: async () => {
        const res = await createPreOrderGoogleForm(accessToken!, title, branchLabels);
        setFormId(res.formId);
        setFormUrl(res.responderUri);
        setWorkspaceNotice(`Google Form "${res.title}" berhasil dibuat (ID: ${res.formId}).`);
      },
    });
  };

  const handleLoadFormResponses = async () => {
    if (!requireToken()) return;
    if (!formId.trim()) {
      setWorkspaceError('Masukkan Form ID atau buat Google Form terlebih dahulu.');
      return;
    }
    setBusy(true);
    setWorkspaceError(null);
    try {
      const responses = await fetchGoogleFormResponses(accessToken!, formId);
      setFormResponses(responses);
      setWorkspaceNotice(`Berhasil membaca ${responses.length} respons dari Google Form.`);
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : 'Gagal membaca respons Google Form.');
    } finally {
      setBusy(false);
    }
  };

  const filteredSchemaLines = schemaData
    ? schemaSearch.trim()
      ? schemaData.schema
          .split('\n')
          .filter((l) => l.toLowerCase().includes(schemaSearch.trim().toLowerCase()))
          .join('\n')
      : schemaData.schema
    : '';

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={pendingConfirm !== null}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description ?? ''}
        details={pendingConfirm?.details}
        confirmLabel={pendingConfirm?.confirmLabel}
        busy={busy}
        onConfirm={runConfirmedAction}
        onCancel={() => setPendingConfirm(null)}
      />

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Integrasi Google Sheets, Drive &amp; Forms (Khusus Admin)
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Hubungkan akun Google Admin untuk sinkronisasi stok ke Google Sheets, backup Drive, Form Pre-Order, dan lihat skema Prisma.
          </p>
        </div>

        <div className="inline-flex items-center p-1 bg-slate-100 border border-slate-200 rounded-md max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('WORKSPACE')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              subTab === 'WORKSPACE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Google Sheets, Drive &amp; Forms
          </button>
          <button
            type="button"
            onClick={() => setSubTab('PRISMA')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              subTab === 'PRISMA' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Skema Prisma (PostgreSQL)
          </button>
        </div>
      </div>

      {subTab === 'PRISMA' ? (
        <div className="space-y-4">
          {schemaData && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs text-slate-500">Total Model Entitas</p>
                <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  {schemaData.modelCount} Model
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs text-slate-500">Enum Strict TypeScript</p>
                <p className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                  {schemaData.enumCount} Enum
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs text-slate-500">Kolom @db.Decimal</p>
                <p className="text-xl font-semibold font-mono tabular-nums text-teal-800 mt-1">
                  {schemaData.decimalCount} Kolom
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <p className="text-xs text-slate-500">Lokasi File Monorepo</p>
                <p className="text-xs font-mono text-slate-800 mt-2 truncate">
                  {schemaData.path}
                </p>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-teal-700" />
                <span className="text-sm font-semibold font-mono text-slate-900">
                  apps/api/prisma/schema.prisma
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="schema-search" className="sr-only">
                  Cari model atau kolom Prisma
                </label>
                <input
                  id="schema-search"
                  type="text"
                  value={schemaSearch}
                  onChange={(e) => setSchemaSearch(e.target.value)}
                  placeholder="Filter baris (mis: Decimal, BranchStock)..."
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
                />
                <button
                  type="button"
                  onClick={handleCopySchema}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-teal-700" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Tersalin' : 'Salin Skema'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSchema}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh .prisma
                </button>
              </div>
            </div>
            <pre className="p-5 text-xs font-mono bg-slate-950 text-slate-100 overflow-x-auto max-h-[540px] overflow-y-auto leading-relaxed">
              {filteredSchemaLines || schemaError || 'Memuat apps/api/prisma/schema.prisma...'}
            </pre>
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Google Workspace Auth Bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Koneksi Google Workspace (Sheets · Drive · Forms)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {accessToken && userEmail
                  ? `Terhubung sebagai ${userEmail}. Semua mutasi data Google memerlukan konfirmasi eksplisit.`
                  : googleWorkspaceConfigured
                    ? 'Masuk dengan Google untuk menyinkronkan stok 2-arah ke Sheets, backup ke Drive, dan membuat Form Pre-Order.'
                    : 'Integrasi Google Workspace bersifat opsional (memerlukan konfigurasi VITE_FIREBASE_*). Fitur Impor/Ekspor CSV di Inventaris & Backup/Restore JSON di Pengaturan Toko sudah aktif penuh tanpa Google.'}
              </p>
            </div>
            {!accessToken && googleWorkspaceConfigured && (
              <GoogleSignInButton onClick={onGoogleSignIn} />
            )}
          </div>

          {workspaceNotice && (
            <div className="bg-teal-50 border border-teal-200 rounded-lg p-3.5 text-sm text-teal-900">
              {workspaceNotice}
            </div>
          )}
          {workspaceError && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-800">
              {workspaceError}
            </div>
          )}

          {/* 1. Google Sheets Two-Way Sync (only shown when Firebase Google OAuth is configured) */}
          {!googleWorkspaceConfigured && !accessToken ? (
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-5 text-xs text-slate-600 space-y-2">
              <div className="font-semibold text-slate-900">
                Integrasi Google Sheets / Drive / Forms belum diaktifkan di server ini
              </div>
              <p>
                Fitur operasional utama sudah berjalan penuh tanpa Google Workspace: gunakan{' '}
                <strong>Impor/Ekspor CSV</strong> di menu <em>Produk &amp; Stok</em> dan{' '}
                <strong>Unduh/Pulihkan Backup JSON</strong> di menu <em>Pengaturan Toko</em>.
              </p>
              <p className="text-[11px] text-slate-500">
                Untuk mengaktifkan sinkronisasi Google Workspace, tambahkan kredensial{' '}
                <code className="font-mono bg-white px-1 py-0.5 rounded border border-slate-200">
                  VITE_FIREBASE_*
                </code>{' '}
                di Environment Variables frontend Vercel.
              </p>
            </div>
          ) : (
            <>
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-teal-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Google Sheets Two-Way Stock Sync
                </h3>
              </div>
              {spreadsheetUrl && (
                <a
                  href={spreadsheetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-teal-700 hover:underline"
                >
                  Buka Spreadsheet <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="md:col-span-2">
                <label htmlFor="ws-sheet-id" className="block text-xs text-slate-600 mb-1">
                  Spreadsheet ID
                </label>
                <input
                  id="ws-sheet-id"
                  type="text"
                  value={spreadsheetId}
                  onChange={(e) => setSpreadsheetId(e.target.value)}
                  placeholder="Klik 'Buat Master Workbook' atau tempel Spreadsheet ID Anda"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="ws-branch-sel" className="block text-xs text-slate-600 mb-1">
                  Cabang Target Sync
                </label>
                <select
                  id="ws-branch-sel"
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.googleSheetTabName})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={requestCreateMasterSheet}
                className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
              >
                Buat Master Workbook (Semua Tab Cabang)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={requestAddBranchTab}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                Tambah Tab Cabang Terpilih
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={requestPushStockToSheet}
                className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md"
              >
                Push Stok Cabang ke Sheets
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handlePullStockFromSheet}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Pull Stok dari Sheets
              </button>
            </div>

            {sheetTabs.length > 0 && (
              <p className="text-xs text-slate-500 font-mono">
                Tab Terdeteksi: {sheetTabs.join(' · ')}
              </p>
            )}

            {pulledRows.length > 0 && (
              <div className="space-y-3">
                {onAdjustStock && pulledStockDiffs.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5 text-xs">
                    <span className="text-amber-900">
                      Terdeteksi <strong>{pulledStockDiffs.length} SKU</strong> dengan jumlah stok berbeda antara Google Sheets dan sistem.
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={requestApplyPulledDiffs}
                      className="px-3 py-1.5 font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-md whitespace-nowrap disabled:opacity-60"
                    >
                      Terapkan Selisih ke Sistem ({pulledStockDiffs.length})
                    </button>
                  </div>
                )}
                <div className="overflow-x-auto border border-slate-200 rounded-md">
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {pulledRows.slice(0, 8).map((row, rIdx) => (
                        <tr key={rIdx} className={rIdx === 0 ? 'bg-slate-50 font-semibold' : ''}>
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap"
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* 2. Google Drive & 3. Google Forms */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center gap-2">
                <FolderArchive className="w-4 h-4 text-teal-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Google Drive — Arsip &amp; Backup Snapshot
                </h3>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLoadDriveFiles}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  Muat Daftar File Drive
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={requestUploadDriveBackup}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
                >
                  Unggah Backup Snapshot JSON
                </button>
              </div>
              {driveFiles.length > 0 ? (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-56 overflow-y-auto">
                  {driveFiles.map((f) => (
                    <div key={f.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-slate-800">{f.name}</span>
                      {f.webViewLink && (
                        <a
                          href={f.webViewLink}
                          target="_blank"
                          rel="noreferrer"
                          className="text-teal-700 hover:underline shrink-0"
                        >
                          Buka
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  Klik "Muat Daftar File Drive" untuk menelusuri arsip Drive Anda atau unggah snapshot backup transaksi.
                </p>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-teal-700" />
                  <h3 className="text-base font-semibold text-slate-900">
                    Google Forms — Pre-Order &amp; Request Restock
                  </h3>
                </div>
                {formUrl && (
                  <a
                    href={formUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-teal-700 hover:underline"
                  >
                    Buka Form <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              <div>
                <label htmlFor="ws-form-id" className="block text-xs text-slate-600 mb-1">
                  Google Form ID
                </label>
                <input
                  id="ws-form-id"
                  type="text"
                  value={formId}
                  onChange={(e) => setFormId(e.target.value)}
                  placeholder="Klik 'Buat Form Pre-Order' atau masukkan Form ID"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={requestCreatePreOrderForm}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
                >
                  Buat Form Pre-Order Baru
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleLoadFormResponses}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                >
                  Baca Respons Form
                </button>
              </div>
              {formResponses.length > 0 ? (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-48 overflow-y-auto">
                  {formResponses.map((r) => (
                    <div key={r.responseId} className="p-3 text-xs space-y-1">
                      <div className="font-mono text-slate-500">{r.lastSubmittedTime}</div>
                      <div className="text-slate-800">
                        {r.answers.map((a) => a.value).join(' · ')}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  Buat Google Form pemesanan Pre-Order cabang dan pantau respons pelanggan langsung dari sini.
                </p>
              )}
            </div>
          </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
