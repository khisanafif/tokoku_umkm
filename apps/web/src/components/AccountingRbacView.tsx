import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Download,
  FileBarChart2,
  Loader2,
  PlusCircle,
  Printer,
  RotateCcw,
  X,
} from 'lucide-react';
import { JournalStatus } from '@tokoku/shared/enums';
import { decCompare, formatIDR } from '@tokoku/shared/decimal';
import {
  buildBalanceSheetSummary,
  buildIncomeStatement,
  buildIncomeStatementCsv,
  buildJournalCsv,
  buildTrialBalance,
  buildTrialBalanceCsv,
} from '@tokoku/shared/financial';
import { DEFAULT_STORE_SETTINGS } from '@tokoku/shared/engine';
import { StaffAccountsCard } from './StaffAccountsCard';
import type {
  AuditLogItem,
  BranchItem,
  JournalEntryItem,
  StoreSettings,
} from '@tokoku/shared/types';

interface AccountingRbacViewProps {
  staffToken: string;
  branches: BranchItem[];
  selectedBranchId: string;
  selectedBranchLabel?: string;
  storeSettings?: StoreSettings;
  journals: JournalEntryItem[];
  auditLogs: AuditLogItem[];
  onReverseJournal: (journalId: string) => Promise<void> | void;
  onRecordExpense?: (payload: {
    branchId: string;
    category: string;
    description: string;
    amount: string;
    paymentSource: 'CASH' | 'BANK';
  }) => Promise<void>;
}

function downloadCsvFile(filename: string, csvContent: string) {
  const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function AccountingRbacView({
  staffToken,
  branches,
  selectedBranchId,
  selectedBranchLabel,
  storeSettings = DEFAULT_STORE_SETTINGS,
  journals,
  auditLogs,
  onReverseJournal,
  onRecordExpense,
}: AccountingRbacViewProps) {
  const [activeTab, setActiveTab] = useState<'REPORTS' | 'JOURNALS' | 'RBAC'>('REPORTS');
  const [journalFilter, setJournalFilter] = useState<'ALL' | 'POSTED' | 'REVERSED'>('ALL');
  const [journalBusyId, setJournalBusyId] = useState<string | null>(null);
  const [expOpen, setExpOpen] = useState(false);
  const [expBranchId, setExpBranchId] = useState(
    selectedBranchId !== 'ALL' ? selectedBranchId : branches[0]?.id ?? ''
  );
  const [expCategory, setExpCategory] = useState('Listrik & Air');
  const [expSource, setExpSource] = useState<'CASH' | 'BANK'>('CASH');
  const [expAmount, setExpAmount] = useState('');
  const [expDescription, setExpDescription] = useState('');
  const [expBusy, setExpBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const scopeLabel = useMemo(() => {
    if (selectedBranchLabel) return selectedBranchLabel;
    if (selectedBranchId === 'ALL') return 'Konsolidasi Semua Cabang';
    const b = branches.find((item) => item.id === selectedBranchId);
    return b ? `${b.name} (${b.code})` : selectedBranchId;
  }, [selectedBranchId, selectedBranchLabel, branches]);

  const scopedJournals = useMemo(() => {
    if (selectedBranchId === 'ALL') return journals;
    return journals.filter((j) => j.branchId === selectedBranchId);
  }, [journals, selectedBranchId]);

  const filteredJournals = useMemo(() => {
    if (journalFilter === 'ALL') return scopedJournals;
    return scopedJournals.filter((j) => j.status === journalFilter);
  }, [scopedJournals, journalFilter]);

  const trialBalance = useMemo(() => buildTrialBalance(scopedJournals), [scopedJournals]);
  const incomeStatement = useMemo(() => buildIncomeStatement(scopedJournals), [scopedJournals]);
  const balanceSheet = useMemo(() => buildBalanceSheetSummary(scopedJournals), [scopedJournals]);

  const handlePrintReport = () => {
    document.body.classList.add('print-mode-report');
    window.print();
    window.setTimeout(() => {
      document.body.classList.remove('print-mode-report');
    }, 500);
  };

  const handleExportIncomeCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(
      `laba-rugi-${stamp}.csv`,
      buildIncomeStatementCsv(incomeStatement, `${storeSettings.storeName} - ${scopeLabel}`)
    );
  };

  const handleExportTrialBalanceCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`neraca-saldo-${stamp}.csv`, buildTrialBalanceCsv(trialBalance));
  };

  const handleExportJournalCsv = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`jurnal-umum-${stamp}.csv`, buildJournalCsv(scopedJournals));
  };

  const handleReverse = async (journalId: string) => {
    setFeedback(null);
    setJournalBusyId(journalId);
    try {
      await onReverseJournal(journalId);
      setFeedback({
        type: 'success',
        message: 'Jurnal balik berhasil dibuat dan saldo akun telah disesuaikan.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal membuat jurnal balik.',
      });
    } finally {
      setJournalBusyId(null);
    }
  };

  const handleExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRecordExpense) return;
    const numeric = Number(expAmount.replace(/[^0-9]/g, ''));
    const targetBranch =
      selectedBranchId !== 'ALL' ? selectedBranchId : expBranchId || branches[0]?.id || '';
    if (!targetBranch || !numeric || numeric <= 0 || !expDescription.trim()) {
      setFeedback({
        type: 'error',
        message: 'Lengkapi cabang, nominal pengeluaran (> 0), dan keterangan.',
      });
      return;
    }
    setExpBusy(true);
    setFeedback(null);
    try {
      await onRecordExpense({
        branchId: targetBranch,
        category: expCategory,
        description: expDescription.trim(),
        amount: numeric.toFixed(2),
        paymentSource: expSource,
      });
      setExpAmount('');
      setExpDescription('');
      setExpOpen(false);
      setFeedback({
        type: 'success',
        message: `Pengeluaran ${expCategory} sebesar ${formatIDR(numeric.toFixed(2))} dicatat & langsung memengaruhi Laba Bersih.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal mencatat pengeluaran.',
      });
    } finally {
      setExpBusy(false);
    }
  };

  const netProfitIsNegative = decCompare(incomeStatement.netProfit, '0.00') < 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Laporan Keuangan, Jurnal &amp; Staf
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Laporan Laba Rugi, Posisi Keuangan, Neraca Saldo berpasangan, jurnal umum immutable, dan manajemen akun staf.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRecordExpense && (
            <button
              type="button"
              onClick={() => setExpOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {expOpen ? 'Tutup Form Pengeluaran' : 'Catat Pengeluaran'}
            </button>
          )}
          <div className="inline-flex items-center p-1 bg-slate-100 border border-slate-200 rounded-md max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('REPORTS')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              activeTab === 'REPORTS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Laporan Keuangan
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('JOURNALS')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              activeTab === 'JOURNALS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Jurnal Umum ({scopedJournals.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('RBAC')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded whitespace-nowrap ${
              activeTab === 'RBAC' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Staf &amp; Audit
          </button>
          </div>
        </div>
      </div>

      {/* Quick UMKM Operating Expense Form */}
      {expOpen && onRecordExpense && (
        <form
          onSubmit={handleExpenseSubmit}
          className="bg-white border border-teal-200 rounded-xl p-4 sm:p-5 space-y-3 shadow-xs no-print"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Catat Pengeluaran Operasional Toko
              </h2>
              <p className="text-xs text-slate-500">
                Otomatis tercatat sebagai Beban Operasional (6101) dan mengurangi Kas/Bank &amp; Laba Bersih.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setExpOpen(false)}
              className="p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Cabang</label>
              <select
                value={selectedBranchId !== 'ALL' ? selectedBranchId : expBranchId}
                disabled={selectedBranchId !== 'ALL'}
                onChange={(e) => setExpBranchId(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Kategori</label>
              <select
                value={expCategory}
                onChange={(e) => setExpCategory(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="Listrik & Air">Listrik &amp; Air</option>
                <option value="Sewa Tempat">Sewa Tempat</option>
                <option value="Gaji Karyawan">Gaji Karyawan</option>
                <option value="Bahan & Kemasan">Bahan &amp; Kemasan</option>
                <option value="Transportasi & Kurir">Transportasi &amp; Kurir</option>
                <option value="Promosi & Iklan">Promosi &amp; Iklan</option>
                <option value="Operasional Lainnya">Operasional Lainnya</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Sumber Dana</label>
              <select
                value={expSource}
                onChange={(e) => setExpSource(e.target.value as 'CASH' | 'BANK')}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="CASH">Kas Tunai (1101)</option>
                <option value="BANK">Rekening Bank (1102)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nominal (Rp)</label>
              <input
                type="number"
                required
                min="1"
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
                placeholder="Contoh: 150000"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              required
              maxLength={180}
              value={expDescription}
              onChange={(e) => setExpDescription(e.target.value)}
              placeholder="Keterangan singkat (mis: Beli token listrik ruko bulan ini / plastik kemasan)"
              className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              disabled={expBusy}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
            >
              {expBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Simpan Pengeluaran
            </button>
          </div>
        </form>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`no-print flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-sm ${
            feedback.type === 'success'
              ? 'bg-teal-50 border-teal-200 text-teal-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{feedback.message}</span>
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

      {activeTab === 'REPORTS' && (
        <div className="space-y-6 report-print-root">
          {/* Print-only Header */}
          <div className="hidden print:block border-b border-slate-300 pb-3 mb-4">
            <h2 className="text-lg font-bold text-slate-900">
              Laporan Keuangan — {storeSettings.storeName}
            </h2>
            <p className="text-xs text-slate-600">
              Cakupan: {scopeLabel} · Dicetak {new Date().toLocaleString('id-ID')}
            </p>
          </div>

          {/* Export & Print Action Bar */}
          <div className="bg-white border border-slate-200 rounded-lg px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 no-print">
            <div className="text-xs text-slate-600">
              Cakupan Laporan: <strong className="text-slate-900">{scopeLabel}</strong> ·{' '}
              <span className="font-mono">{scopedJournals.length} jurnal tercatat</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportIncomeCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                CSV Laba Rugi
              </button>
              <button
                type="button"
                onClick={handleExportTrialBalanceCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                CSV Neraca Saldo
              </button>
              <button
                type="button"
                onClick={handleExportJournalCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                CSV Jurnal
              </button>
              <button
                type="button"
                onClick={handlePrintReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Cetak Laporan
              </button>
            </div>
          </div>

          {/* 4-Card Financial KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Total Pendapatan</div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatIDR(incomeStatement.totalRevenue)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">Penjualan + Ongkir Kurir Toko</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Laba Kotor</div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatIDR(incomeStatement.grossProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Setelah HPP {formatIDR(incomeStatement.cogsExpense)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Laba Bersih</div>
              <div
                className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                  netProfitIsNegative ? 'text-red-700' : 'text-teal-800'
                }`}
              >
                {formatIDR(incomeStatement.netProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Beban Ops {formatIDR(incomeStatement.totalOperatingExpense)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs font-medium text-slate-500">Kas &amp; Bank</div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {formatIDR(balanceSheet.cashAndBank)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                Piutang COD {formatIDR(balanceSheet.codReceivable)}
              </div>
            </div>
          </div>

          {/* Laporan Laba Rugi & Ringkasan Posisi Keuangan */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
                <FileBarChart2 className="w-4 h-4 text-teal-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Laporan Laba Rugi (Income Statement)
                </h2>
              </div>
              <div className="p-5 space-y-3 text-sm">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-500">Pendapatan</div>
                  <div className="flex justify-between text-slate-700">
                    <span>Pendapatan Penjualan (4101)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.salesRevenue)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Pendapatan Ongkir Kurir Toko (4102)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.shippingRevenue)}
                    </span>
                  </div>
                  {decCompare(incomeStatement.otherRevenue, '0.00') !== 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Pendapatan Lainnya</span>
                      <span className="font-mono tabular-nums">
                        {formatIDR(incomeStatement.otherRevenue)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-100">
                    <span>Total Pendapatan</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.totalRevenue)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-500">
                    Harga Pokok Penjualan (HPP)
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Harga Pokok Penjualan / COGS (5101)</span>
                    <span className="font-mono tabular-nums">
                      ({formatIDR(incomeStatement.cogsExpense)})
                    </span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-100">
                    <span>Laba Kotor</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.grossProfit)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-500">Beban Operasional</div>
                  <div className="flex justify-between text-slate-700">
                    <span>Beban Admin Payment Gateway (5201)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.gatewayFeeExpense)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Beban Selisih / Susut Stok (5202)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.inventoryLossExpense)}
                    </span>
                  </div>
                  {decCompare(incomeStatement.otherExpense, '0.00') !== 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Beban Operasional Lainnya</span>
                      <span className="font-mono tabular-nums">
                        {formatIDR(incomeStatement.otherExpense)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between font-medium text-slate-800 pt-1.5 border-t border-slate-100">
                    <span>Total Beban Operasional</span>
                    <span className="font-mono tabular-nums">
                      ({formatIDR(incomeStatement.totalOperatingExpense)})
                    </span>
                  </div>
                </div>

                <div className="flex justify-between text-base font-bold pt-3 border-t-2 border-slate-900">
                  <span className="text-slate-900">Laba Bersih</span>
                  <span
                    className={`font-mono tabular-nums ${
                      netProfitIsNegative ? 'text-red-700' : 'text-teal-800'
                    }`}
                  >
                    {formatIDR(incomeStatement.netProfit)}
                  </span>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-teal-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Ringkasan Posisi Keuangan
                </h2>
              </div>
              <div className="p-5 space-y-4 text-sm">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-500">Aset Tercatat di GL</div>
                  <div className="flex justify-between text-slate-700">
                    <span>Kas &amp; Bank (1101 + 1102)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.cashAndBank)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Piutang COD Belum Lunas (1103)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.codReceivable)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Mutasi Persediaan GL (1201)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.inventoryAsset)}
                    </span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-100">
                    <span>Total Aset GL</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.totalAssets)}
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5 pt-3 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-500">Liabilitas / Kewajiban</div>
                  <div className="flex justify-between text-slate-700">
                    <span>Utang Pajak / PPN Keluaran (2102)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.taxPayable)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Uang Muka / DP Pre-Order (2103)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.preorderUnearnedLiability)}
                    </span>
                  </div>
                  {decCompare(balanceSheet.otherLiability, '0.00') !== 0 && (
                    <div className="flex justify-between text-slate-700">
                      <span>Liabilitas Lainnya</span>
                      <span className="font-mono tabular-nums">
                        {formatIDR(balanceSheet.otherLiability)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-100">
                    <span>Total Liabilitas</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.totalLiabilities)}
                    </span>
                  </div>
                </div>

                <div className="flex justify-between text-sm font-bold pt-3 border-t border-slate-200 text-slate-900">
                  <span>Posisi Bersih (Aset − Liabilitas)</span>
                  <span className="font-mono tabular-nums">
                    {formatIDR(balanceSheet.netPosition)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Neraca Saldo (Trial Balance) */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-teal-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Neraca Saldo (Trial Balance)
                </h2>
              </div>
              <span
                className={`text-xs font-medium ${
                  trialBalance.isBalanced ? 'text-teal-800' : 'text-red-700'
                }`}
              >
                {trialBalance.isBalanced
                  ? 'Seimbang (Total Debit = Total Kredit)'
                  : 'Perhatian: Selisih Debit & Kredit'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">Kode Akun</th>
                    <th className="text-left font-medium px-3 py-2.5">Nama Akun</th>
                    <th className="text-left font-medium px-3 py-2.5">Tipe</th>
                    <th className="text-right font-medium px-3 py-2.5">Total Debit</th>
                    <th className="text-right font-medium px-3 py-2.5">Total Kredit</th>
                    <th className="text-right font-medium px-5 py-2.5">Saldo Normal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {trialBalance.rows.map((acc) => (
                    <tr key={acc.accountCode} className="hover:bg-slate-50">
                      <td className="px-5 py-2.5 font-mono text-slate-700">{acc.accountCode}</td>
                      <td className="px-3 py-2.5 font-medium text-slate-900">{acc.accountName}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-500">{acc.accountType}</td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                        {formatIDR(acc.totalDebit)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                        {formatIDR(acc.totalCredit)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatIDR(acc.netBalance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 border-t-2 border-slate-200 text-sm font-semibold text-slate-900">
                  <tr>
                    <td colSpan={3} className="px-5 py-3">
                      Total Neraca Saldo
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatIDR(trialBalance.totalDebit)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatIDR(trialBalance.totalCredit)}
                    </td>
                    <td className="px-5 py-3 text-right text-xs font-medium text-teal-800">
                      {trialBalance.isBalanced ? 'SEIMBANG' : 'SELISIH'}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'JOURNALS' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-lg px-5 py-3.5">
            <div className="flex items-center gap-1.5 max-w-full overflow-x-auto pb-0.5">
              {(
                [
                  { id: 'ALL', label: 'Semua Jurnal' },
                  { id: 'POSTED', label: 'Aktif (POSTED)' },
                  { id: 'REVERSED', label: 'Dibalik (REVERSED)' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setJournalFilter(f.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    journalFilter === f.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleExportJournalCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Ekspor CSV Jurnal
            </button>
          </div>

          {filteredJournals.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
              Belum ada jurnal pada filter ini.
            </div>
          ) : (
            filteredJournals.map((entry) => (
              <div
                key={entry.id}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden"
              >
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      <span className="font-mono">{entry.journalNumber}</span> · {entry.description}
                    </div>
                    <div className="text-xs text-slate-500">
                      {entry.branchName} · Ref:{' '}
                      <span className="font-mono">
                        {entry.referenceType}/{entry.referenceId}
                      </span>{' '}
                      · Status: <span className="font-medium text-slate-800">{entry.status}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-xs font-mono tabular-nums text-slate-700">
                      Debit = Kredit: {formatIDR(entry.totalDebit)}
                    </div>
                    {entry.status === JournalStatus.POSTED && !entry.reversalOfId && (
                      <button
                        type="button"
                        disabled={journalBusyId === entry.id}
                        onClick={() => handleReverse(entry.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap disabled:opacity-60"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Buat Jurnal Balik
                      </button>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-100 text-slate-500">
                      <tr>
                        <th className="text-left font-medium px-5 py-2">Akun</th>
                        <th className="text-left font-medium px-3 py-2">Memo</th>
                        <th className="text-right font-medium px-3 py-2">Debit</th>
                        <th className="text-right font-medium px-5 py-2">Kredit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {entry.lines.map((line, idx) => (
                        <tr key={idx}>
                          <td className="px-5 py-2 font-medium text-slate-800 whitespace-nowrap">
                            <span className="font-mono text-slate-500 mr-2">{line.accountCode}</span>
                            {line.accountName}
                          </td>
                          <td className="px-3 py-2 text-slate-500">{line.memo}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {line.debit !== '0.00' ? formatIDR(line.debit) : '—'}
                          </td>
                          <td className="px-5 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {line.credit !== '0.00' ? formatIDR(line.credit) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'RBAC' && (
        <div className="space-y-6">
          {/* Authoritative Server-Persisted Staff Accounts (Admin, Kasir & Restocker) */}
          <StaffAccountsCard staffToken={staffToken} branches={branches} />

          {/* Audit Logs */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Rekam Jejak Aktivitas (Audit Trail)
              </h2>
              <span className="text-xs font-mono text-slate-500">
                {auditLogs.length} catatan tersimpan
              </span>
            </div>
            {auditLogs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">Belum ada aktivitas tercatat.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {auditLogs.slice(0, 25).map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3 flex flex-wrap justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-mono font-medium text-slate-900">{log.action}</span>
                      {' · '}
                      <span className="text-slate-700">{log.summary}</span>
                    </div>
                    <div className="text-slate-500 font-mono">
                      {log.actorName} ({log.actorRole})
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
