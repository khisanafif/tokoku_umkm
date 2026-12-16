import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CreditCard,
  Download,
  FileBarChart2,
  Loader2,
  PlusCircle,
  Printer,
  RotateCcw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { JournalStatus, OrderStatus } from '@tokoku/shared/enums';
import { decAdd, decCompare, decSum, formatIDR, type DecimalStr } from '@tokoku/shared/decimal';
import { parseRupiahToDecimalStr } from '../lib/formatInput';
import {
  buildBalanceSheetSummary,
  buildIncomeStatement,
  buildIncomeStatementCsv,
  buildJournalCsv,
  buildTrialBalance,
  buildTrialBalanceCsv,
  filterItemsByDateRange,
  type DateRangePreset,
} from '@tokoku/shared/financial';
import { computePaymentMethodBreakdown } from '@tokoku/shared/analytics';
import { DEFAULT_STORE_SETTINGS } from '@tokoku/shared/engine';
import { StaffAccountsCard } from './StaffAccountsCard';
import type {
  AuditLogItem,
  BranchItem,
  JournalEntryItem,
  OrderItemRecord,
  StoreSettings,
} from '@tokoku/shared/types';

interface AccountingRbacViewProps {
  staffToken: string;
  branches: BranchItem[];
  selectedBranchId: string;
  selectedBranchLabel?: string;
  storeSettings?: StoreSettings;
  orders?: OrderItemRecord[];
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

const DATE_PRESETS: Array<{ id: DateRangePreset; label: string }> = [
  { id: 'ALL', label: 'Semua' },
  { id: 'TODAY', label: 'Hari Ini' },
  { id: '7D', label: '7 Hari' },
  { id: 'THIS_MONTH', label: 'Bulan Ini' },
  { id: 'LAST_MONTH', label: 'Bulan Lalu' },
  { id: '30D', label: '30 Hari' },
  { id: 'CUSTOM', label: 'Pilih Tanggal' },
];

export function AccountingRbacView({
  staffToken,
  branches,
  selectedBranchId,
  selectedBranchLabel,
  storeSettings = DEFAULT_STORE_SETTINGS,
  orders = [],
  journals,
  auditLogs,
  onReverseJournal,
  onRecordExpense,
}: AccountingRbacViewProps) {
  const [activeTab, setActiveTab] = useState<'REPORTS' | 'JOURNALS' | 'RBAC'>('REPORTS');
  const [dateRange, setDateRange] = useState<DateRangePreset>('ALL');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [journalFilter, setJournalFilter] = useState<'ALL' | 'POSTED' | 'REVERSED'>('ALL');
  const [journalSearch, setJournalSearch] = useState('');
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

  useEffect(() => {
    if (selectedBranchId !== 'ALL') {
      setExpBranchId(selectedBranchId);
    } else if (branches.length > 0 && !branches.some((b) => b.id === expBranchId)) {
      setExpBranchId(branches[0].id);
    }
  }, [branches, selectedBranchId, expBranchId]);

  const scopeLabel = useMemo(() => {
    if (selectedBranchLabel) return selectedBranchLabel;
    if (selectedBranchId === 'ALL') return 'Konsolidasi Semua Cabang';
    const b = branches.find((item) => item.id === selectedBranchId);
    return b ? `${b.name} (${b.code})` : selectedBranchId;
  }, [selectedBranchId, selectedBranchLabel, branches]);

  const branchScopedJournals = useMemo(() => {
    if (selectedBranchId === 'ALL') return journals;
    return journals.filter((j) => j.branchId === selectedBranchId);
  }, [journals, selectedBranchId]);

  const customDateObj = useMemo(
    () => ({ startDate: customStartDate || undefined, endDate: customEndDate || undefined }),
    [customStartDate, customEndDate]
  );

  const scopedJournals = useMemo(
    () =>
      filterItemsByDateRange(
        branchScopedJournals,
        (j) => j.entryDate,
        dateRange,
        new Date(),
        customDateObj
      ),
    [branchScopedJournals, dateRange, customDateObj]
  );

  const branchScopedOrders = useMemo(() => {
    if (selectedBranchId === 'ALL') return orders;
    return orders.filter((o) => o.branchId === selectedBranchId);
  }, [orders, selectedBranchId]);

  const scopedOrders = useMemo(
    () =>
      filterItemsByDateRange(
        branchScopedOrders,
        (o) => o.createdAt,
        dateRange,
        new Date(),
        customDateObj
      ),
    [branchScopedOrders, dateRange, customDateObj]
  );

  const paymentBreakdown = useMemo(
    () => computePaymentMethodBreakdown(scopedOrders),
    [scopedOrders]
  );

  const unpaidOrders = useMemo(
    () =>
      branchScopedOrders.filter(
        (o) =>
          o.status !== OrderStatus.CANCELLED &&
          o.status !== OrderStatus.REFUNDED &&
          decCompare(o.remainingBalance, '0.00') > 0
      ),
    [branchScopedOrders]
  );

  const operatingExpenseEntries = useMemo(
    () =>
      scopedJournals.filter(
        (j) => j.referenceType === 'OPERATING_EXPENSE' && j.status === JournalStatus.POSTED
      ),
    [scopedJournals]
  );

  const expenseByCategory = useMemo(() => {
    const map = new Map<string, DecimalStr>();
    for (const exp of operatingExpenseEntries) {
      let cat = exp.expenseCategory?.trim() || '';
      if (!cat) {
        const lineMatch = exp.lines[0]?.accountName?.match(/\(([^)]+)\)/);
        if (lineMatch?.[1]) {
          cat = lineMatch[1].trim();
        } else {
          const descMatch = exp.description.match(/^Pengeluaran\s+(?:Operasional\s+\[)?([^:\]]+)/i);
          cat = descMatch?.[1]?.trim() || 'Operasional Lainnya';
        }
      }
      map.set(cat, decAdd(map.get(cat) ?? '0.00', exp.totalDebit));
    }
    return Array.from(map.entries())
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => decCompare(b.amount, a.amount));
  }, [operatingExpenseEntries]);

  const scopedAuditLogs = useMemo(() => {
    if (selectedBranchId === 'ALL') return auditLogs;
    return auditLogs.filter((log) => log.branchId === selectedBranchId || log.branchId === 'ALL');
  }, [auditLogs, selectedBranchId]);

  const filteredJournals = useMemo(() => {
    const q = journalSearch.trim().toLowerCase();
    return scopedJournals.filter((j) => {
      if (journalFilter !== 'ALL' && j.status !== journalFilter) return false;
      if (!q) return true;
      return (
        j.journalNumber.toLowerCase().includes(q) ||
        j.description.toLowerCase().includes(q) ||
        j.referenceId.toLowerCase().includes(q) ||
        j.lines.some(
          (l) =>
            l.accountCode.toLowerCase().includes(q) ||
            l.accountName.toLowerCase().includes(q)
        )
      );
    });
  }, [scopedJournals, journalFilter, journalSearch]);

  const trialBalance = useMemo(() => buildTrialBalance(scopedJournals), [scopedJournals]);
  const incomeStatement = useMemo(() => buildIncomeStatement(scopedJournals), [scopedJournals]);
  // Balance Sheet is always point-in-time cumulative across the selected branch scope
  const balanceSheet = useMemo(
    () => buildBalanceSheetSummary(branchScopedJournals),
    [branchScopedJournals]
  );

  const handlePrintReport = () => {
    document.body.classList.add('print-mode-report');
    const cleanup = () => {
      document.body.classList.remove('print-mode-report');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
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
    const amountStr = parseRupiahToDecimalStr(expAmount);
    const targetBranch =
      selectedBranchId !== 'ALL' ? selectedBranchId : expBranchId || branches[0]?.id || '';
    if (
      !targetBranch ||
      decCompare(amountStr, '0.00') <= 0 ||
      expDescription.trim().length < 2
    ) {
      setFeedback({
        type: 'error',
        message: 'Lengkapi cabang, nominal pengeluaran (> Rp 0), dan keterangan minimal 2 karakter.',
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
        amount: amountStr,
        paymentSource: expSource,
      });
      setExpAmount('');
      setExpDescription('');
      setExpOpen(false);
      setFeedback({
        type: 'success',
        message: `Pengeluaran ${expCategory} sebesar ${formatIDR(amountStr)} dicatat & langsung memengaruhi Laba Bersih.`,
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

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          {onRecordExpense && (
            <button
              type="button"
              onClick={() => setExpOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-800 hover:to-emerald-800 rounded-xl whitespace-nowrap shadow-xs"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {expOpen ? 'Tutup Form Pengeluaran' : 'Catat Pengeluaran'}
            </button>
          )}
          <div className="inline-flex items-center p-1 bg-slate-100 border border-slate-200/80 rounded-xl max-w-full overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('REPORTS')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              activeTab === 'REPORTS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Laporan Keuangan
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('JOURNALS')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              activeTab === 'JOURNALS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Jurnal Umum ({scopedJournals.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('RBAC')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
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
              <label htmlFor="exp-branch" className="block text-xs font-medium text-slate-700 mb-1">
                Cabang
              </label>
              <select
                id="exp-branch"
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
              <label htmlFor="exp-category" className="block text-xs font-medium text-slate-700 mb-1">
                Kategori
              </label>
              <select
                id="exp-category"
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
              <label htmlFor="exp-source" className="block text-xs font-medium text-slate-700 mb-1">
                Sumber Dana
              </label>
              <select
                id="exp-source"
                value={expSource}
                onChange={(e) => setExpSource(e.target.value as 'CASH' | 'BANK')}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="CASH">Kas Tunai (Laci Toko)</option>
                <option value="BANK">Rekening Bank</option>
              </select>
            </div>
            <div>
              <label htmlFor="exp-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Nominal (Rp)
              </label>
              <input
                id="exp-amount"
                type="text"
                inputMode="numeric"
                required
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
                placeholder="Contoh: 150000"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5">
            <label htmlFor="exp-desc" className="sr-only">
              Keterangan Pengeluaran
            </label>
            <input
              id="exp-desc"
              type="text"
              required
              minLength={2}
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

          {/* Export & Print Action Bar + Period Filter */}
          <div className="bg-white border border-slate-200/85 rounded-2xl px-4 sm:px-5 py-3.5 space-y-3 shadow-2xs no-print">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl max-w-full overflow-x-auto">
                  <Calendar className="w-3.5 h-3.5 text-slate-500 ml-1.5 mr-0.5 shrink-0" />
                  {DATE_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setDateRange(p.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                        dateRange === p.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <span>
                  <strong className="text-slate-900">{scopeLabel}</strong> ·{' '}
                  <span className="font-mono">{scopedJournals.length} jurnal</span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportIncomeCsv}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV Laba Rugi
                </button>
                <button
                  type="button"
                  onClick={handleExportTrialBalanceCsv}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV Neraca Saldo
                </button>
                <button
                  type="button"
                  onClick={handleExportJournalCsv}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV Jurnal
                </button>
                <button
                  type="button"
                  onClick={handlePrintReport}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl whitespace-nowrap shadow-2xs"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Cetak Laporan
                </button>
              </div>
            </div>
            {dateRange === 'CUSTOM' && (
              <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5">
                  <span>Dari:</span>
                  <input
                    type="date"
                    value={customStartDate}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                    className="px-2.5 py-1 border border-slate-300 rounded text-slate-900 font-mono"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <span>Sampai:</span>
                  <input
                    type="date"
                    value={customEndDate}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                    className="px-2.5 py-1 border border-slate-300 rounded text-slate-900 font-mono"
                  />
                </label>
              </div>
            )}
          </div>

          {/* 4-Card Financial KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Total Pendapatan</div>
              <div className="text-base sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1 truncate">
                {formatIDR(incomeStatement.totalRevenue)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                Penjualan {formatIDR(incomeStatement.salesRevenue)} · Ongkir{' '}
                {formatIDR(incomeStatement.shippingRevenue)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Laba Kotor</span>
                <span className="px-1.5 py-0.5 text-[10px] font-bold font-mono bg-slate-100 text-slate-700 rounded-full shrink-0">
                  {incomeStatement.grossMarginPercent}%
                </span>
              </div>
              <div className="text-base sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1 truncate">
                {formatIDR(incomeStatement.grossProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                Setelah HPP {formatIDR(incomeStatement.cogsExpense)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Laba Bersih</span>
                <span
                  className={`px-1.5 py-0.5 text-[10px] font-bold font-mono rounded-full shrink-0 ${
                    netProfitIsNegative
                      ? 'bg-red-50 text-red-700'
                      : 'bg-teal-50 text-teal-800'
                  }`}
                >
                  {incomeStatement.netMarginPercent}%
                </span>
              </div>
              <div
                className={`text-base sm:text-xl font-bold font-mono tabular-nums mt-1 truncate ${
                  netProfitIsNegative ? 'text-red-700' : 'text-teal-800'
                }`}
              >
                {formatIDR(incomeStatement.netProfit)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                Beban Ops {formatIDR(incomeStatement.totalOperatingExpense)}
              </div>
            </div>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-4 shadow-2xs">
              <div className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Kas &amp; Bank (Total)</div>
              <div className="text-base sm:text-xl font-bold font-mono tabular-nums text-slate-900 mt-1 truncate">
                {formatIDR(balanceSheet.cashAndBank)}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                Tunai {formatIDR(balanceSheet.cashDrawer)} · Bank {formatIDR(balanceSheet.bankAndGateway)}
              </div>
            </div>
          </div>

          {/* Laporan Laba Rugi & Ringkasan Posisi Keuangan */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6">
            <div className="lg:col-span-7 bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs">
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
                    <span>Beban Operasional Toko (6101)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.operatingExpense)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Beban Admin Payment Gateway (6102)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(incomeStatement.gatewayFeeExpense)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Beban Selisih / Susut Stok (5102)</span>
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
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-teal-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Ringkasan Posisi Keuangan
                  </h2>
                </div>
                <span className="px-2 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 rounded">
                  Saldo Kumulatif
                </span>
              </div>
              <div className="p-5 space-y-4 text-sm">
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-500">Aset Tercatat di GL</div>
                  <div className="flex justify-between text-slate-700">
                    <span>Kas Laci Tunai (1101)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.cashDrawer)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Rekening Bank / QRIS / Gateway (1102)</span>
                    <span className="font-mono tabular-nums">
                      {formatIDR(balanceSheet.bankAndGateway)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Piutang Pelanggan / COD (1103)</span>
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

          {/* Metode Pembayaran & Daftar Tagihan/Piutang Belum Lunas */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-teal-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    Rekap Uang Masuk per Metode Pembayaran
                  </h2>
                </div>
                <span className="text-[11px] text-slate-500">Periode terpilih</span>
              </div>
              {paymentBreakdown.length === 0 ? (
                <div className="p-5 text-xs text-slate-500">
                  Belum ada pembayaran tercatat pada periode ini.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {paymentBreakdown.map((row) => (
                    <div
                      key={row.method}
                      className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div>
                        <div className="font-medium text-slate-900">{row.label}</div>
                        <div className="text-[11px] text-slate-500">
                          {row.count} transaksi
                          {decCompare(row.gatewayFee, '0.00') > 0
                            ? ` · Biaya gateway ${formatIDR(row.gatewayFee)}`
                            : ''}
                        </div>
                      </div>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatIDR(row.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-amber-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    Daftar Piutang / Tagihan Belum Lunas ({unpaidOrders.length})
                  </h2>
                </div>
                <span className="text-xs font-mono font-semibold text-amber-800">
                  {formatIDR(decSum(unpaidOrders.map((o) => o.remainingBalance)))}
                </span>
              </div>
              {unpaidOrders.length === 0 ? (
                <div className="p-5 text-xs text-slate-500">
                  Semua pesanan aktif sudah lunas. Tidak ada piutang tertunda.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
                  {unpaidOrders.slice(0, 12).map((ord) => (
                    <div
                      key={ord.id}
                      className="px-5 py-3 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">
                          {ord.customerName} ·{' '}
                          <span className="font-mono text-slate-600">{ord.orderCode}</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {ord.branchName} · {ord.deliveryMethod === 'COD' ? 'COD' : ord.orderType} ·{' '}
                          {new Date(ord.createdAt).toLocaleDateString('id-ID')}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-semibold text-amber-800 tabular-nums">
                          {formatIDR(ord.remainingBalance)}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          dari {formatIDR(ord.grandTotal)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Riwayat & Ringkasan Pengeluaran Operasional Toko */}
          {operatingExpenseEntries.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  Ringkasan &amp; Riwayat Pengeluaran Operasional ({operatingExpenseEntries.length} catatan)
                </h2>
                <span className="text-xs font-mono font-semibold text-slate-700">
                  Total: {formatIDR(incomeStatement.operatingExpense)}
                </span>
              </div>
              {expenseByCategory.length > 0 && (
                <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {expenseByCategory.map((cat) => {
                    const totalOpsNum = Number(incomeStatement.operatingExpense) || 1;
                    const pct = Math.min(100, Math.round((Number(cat.amount) / totalOpsNum) * 100));
                    return (
                      <div key={cat.category} className="bg-white border border-slate-200 rounded p-2.5 space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-800 truncate">{cat.category}</span>
                          <span className="font-mono text-slate-700 shrink-0">{pct}%</span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div className="h-full bg-rose-500 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="text-[11px] font-mono font-semibold text-rose-700">
                          {formatIDR(cat.amount)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="divide-y divide-slate-100">
                {operatingExpenseEntries.slice(0, 12).map((exp) => (
                  <div
                    key={exp.id}
                    className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-slate-900">{exp.description}</div>
                      <div className="text-slate-500">
                        {exp.branchName} · <span className="font-mono">{exp.journalNumber}</span> ·{' '}
                        {new Date(exp.entryDate).toLocaleDateString('id-ID')}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono font-semibold text-red-700 tabular-nums">
                        -{formatIDR(exp.totalDebit)}
                      </span>
                      <button
                        type="button"
                        disabled={journalBusyId === exp.id}
                        onClick={() => void handleReverse(exp.id)}
                        className="no-print px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 bg-slate-50 hover:bg-red-50 border border-slate-200 rounded"
                        title="Buat jurnal balik jika pengeluaran salah input"
                      >
                        Balik
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:flex-none">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={journalSearch}
                  onChange={(e) => setJournalSearch(e.target.value)}
                  placeholder="Cari no. jurnal / COA / ket..."
                  className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-full sm:w-56 focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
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
                {scopedAuditLogs.length} catatan tersimpan
              </span>
            </div>
            {scopedAuditLogs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">Belum ada aktivitas tercatat pada filter cabang ini.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {scopedAuditLogs.slice(0, 30).map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-3 flex flex-wrap justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-mono font-medium text-slate-900">{log.action}</span>
                      {' · '}
                      <span className="text-slate-700">{log.summary}</span>
                    </div>
                    <div className="text-slate-500 font-mono whitespace-nowrap">
                      {log.actorName} ({log.actorRole}) ·{' '}
                      {new Date(log.createdAt).toLocaleString('id-ID', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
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
