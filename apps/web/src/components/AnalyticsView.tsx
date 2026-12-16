import React, { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  MessageSquare,
  MonitorSmartphone,
  Plus,
  Search,
  Sparkles,
  Tag,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { decCompare, formatIDR } from '@tokoku/shared/decimal';
import {
  buildOrdersExportCsv,
  computeBranchComparison,
  computeConsolidatedMetrics,
  computeDailySalesTrend,
  computePaymentMethodBreakdown,
  computeProductProfitability,
} from '@tokoku/shared/analytics';
import {
  buildIncomeStatement,
  filterItemsByDateRange,
  type DateRangePreset,
} from '@tokoku/shared/financial';
import type {
  BranchItem,
  BranchStockItem,
  JournalEntryItem,
  OrderItemRecord,
  ProductVariantItem,
  StoreSettings,
} from '@tokoku/shared/types';
import { apiUrl } from '../lib/apiClient';

interface AnalyticsViewProps {
  staffToken: string;
  branches: BranchItem[];
  selectedBranchId: string;
  orders: OrderItemRecord[];
  journals?: JournalEntryItem[];
  stocks: BranchStockItem[];
  variants: ProductVariantItem[];
  storeSettings?: StoreSettings;
  onNavigateSection?: (
    section: 'inventory' | 'settings' | 'pos' | 'whatsapp' | 'accounting' | 'promo'
  ) => void;
}

const ANALYTICS_DATE_PRESETS: Array<{ id: DateRangePreset; label: string }> = [
  { id: 'ALL', label: 'Semua' },
  { id: 'TODAY', label: 'Hari Ini' },
  { id: '7D', label: '7 Hari' },
  { id: 'THIS_MONTH', label: 'Bulan Ini' },
  { id: 'LAST_MONTH', label: 'Bulan Lalu' },
  { id: '30D', label: '30 Hari' },
  { id: 'CUSTOM', label: 'Pilih Tanggal' },
];

export function AnalyticsView({
  staffToken,
  branches,
  selectedBranchId,
  orders,
  journals = [],
  stocks,
  variants,
  storeSettings,
  onNavigateSection,
}: AnalyticsViewProps) {
  const [dateRange, setDateRange] = useState<DateRangePreset>('ALL');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [chartMode, setChartMode] = useState<'DAILY' | 'BRANCH'>('DAILY');
  const [copiedStoreUrl, setCopiedStoreUrl] = useState(false);
  const [searchQuery, setSearchQuery] = useState(
    'Strategi promosi UMKM dan perbandingan ongkir kurir lokal Indonesia'
  );
  const [searchResult, setSearchResult] = useState<{
    text: string;
    sources: Array<{ title: string; uri: string }>;
  } | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [opsInsight, setOpsInsight] = useState<string | null>(null);
  const [opsLoading, setOpsLoading] = useState(false);
  const [opsError, setOpsError] = useState<string | null>(null);

  const customDateObj = useMemo(
    () => ({ startDate: customStartDate || undefined, endDate: customEndDate || undefined }),
    [customStartDate, customEndDate]
  );

  const dateFilteredOrders = useMemo(
    () =>
      filterItemsByDateRange(orders, (o) => o.createdAt, dateRange, new Date(), customDateObj),
    [orders, dateRange, customDateObj]
  );

  const scopedOrders = useMemo(() => {
    if (selectedBranchId === 'ALL') return dateFilteredOrders;
    return dateFilteredOrders.filter((o) => o.branchId === selectedBranchId);
  }, [dateFilteredOrders, selectedBranchId]);

  const scopedJournals = useMemo(() => {
    const byBranch =
      selectedBranchId === 'ALL'
        ? journals
        : journals.filter((j) => j.branchId === selectedBranchId);
    return filterItemsByDateRange(byBranch, (j) => j.entryDate, dateRange, new Date(), customDateObj);
  }, [journals, selectedBranchId, dateRange, customDateObj]);

  const scopedStocks = useMemo(() => {
    if (selectedBranchId === 'ALL') return stocks;
    return stocks.filter((s) => s.branchId === selectedBranchId);
  }, [stocks, selectedBranchId]);

  const metrics = useMemo(() => computeConsolidatedMetrics(scopedOrders), [scopedOrders]);
  const incomeStatement = useMemo(() => buildIncomeStatement(scopedJournals), [scopedJournals]);
  const dailyTrendData = useMemo(() => computeDailySalesTrend(scopedOrders), [scopedOrders]);
  const paymentBreakdown = useMemo(
    () => computePaymentMethodBreakdown(scopedOrders),
    [scopedOrders]
  );

  const stockMapByVariant = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of scopedStocks) {
      m.set(s.variantId, (m.get(s.variantId) ?? 0) + s.physicalQty);
    }
    return m;
  }, [scopedStocks]);

  const productProfitability = useMemo(
    () => computeProductProfitability(scopedOrders, variants, stockMapByVariant),
    [scopedOrders, variants, stockMapByVariant]
  );

  const branchComparisonData = useMemo(
    () => computeBranchComparison(branches, dateFilteredOrders),
    [branches, dateFilteredOrders]
  );

  const setupChecklist = useMemo(() => {
    const hasCustomProfile =
      Boolean(storeSettings?.storeWhatsapp?.trim()) &&
      Boolean(storeSettings?.bankAccountInfo?.trim() || storeSettings?.qrisImageUrl?.trim());
    const hasProducts = variants.filter((v) => v.isActive !== false).length > 0;
    const hasOrders = orders.length > 0;
    const isDemoCatalog = variants.some(
      (v) => v.sku === 'GRN-PRO-64M' || v.id === 'var-esp-grinder'
    );
    return {
      hasCustomProfile,
      hasProducts,
      hasOrders,
      isDemoCatalog,
      showChecklist: !hasCustomProfile || !hasProducts || isDemoCatalog,
    };
  }, [storeSettings, variants, orders.length]);

  const handleCopyStoreUrl = () => {
    if (typeof window === 'undefined') return;
    const url = window.location.origin;
    void navigator.clipboard?.writeText(url);
    setCopiedStoreUrl(true);
    window.setTimeout(() => setCopiedStoreUrl(false), 2000);
  };

  const lowStockItems = useMemo(() => {
    return scopedStocks
      .filter((s) => s.reorderPoint > 0 && s.physicalQty <= s.reorderPoint)
      .map((s) => {
        const variant = variants.find((v) => v.id === s.variantId);
        const branch = branches.find((b) => b.id === s.branchId);
        return {
          ...s,
          sku: variant?.sku ?? s.variantId,
          productName: variant?.productName ?? 'Produk',
          branchName: branch?.name ?? s.branchId,
        };
      });
  }, [scopedStocks, variants, branches]);

  const fastMovingItems = useMemo(() => {
    return variants
      .filter((v) => v.isActive !== false)
      .map((v) => {
        const matching = scopedStocks.filter((s) => s.variantId === v.id);
        const totalSold = matching.reduce((acc, s) => acc + s.soldQtyCumulative, 0);
        const totalStock = matching.reduce((acc, s) => acc + s.physicalQty, 0);
        return {
          sku: v.sku,
          productName: v.productName,
          isPreorder: v.isPreorder,
          totalSold,
          totalStock,
          basePrice: v.basePrice,
        };
      })
      .sort((a, b) => b.totalSold - a.totalSold);
  }, [variants, scopedStocks]);

  const handleExportCsv = () => {
    const csv = buildOrdersExportCsv(scopedOrders);
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tokoku-laporan-${selectedBranchId.toLowerCase()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleRunMarketResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearchLoading(true);
    setSearchError(null);
    try {
      const res = await fetch(apiUrl('/api/ai/market-research'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ query: searchQuery.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal menjalankan riset pasar.');
      setSearchResult({ text: data.text, sources: data.sources ?? [] });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Gagal terhubung ke server AI.');
    } finally {
      setSearchLoading(false);
    }
  };

  const handleRunOpsAnalysis = async () => {
    setOpsLoading(true);
    setOpsError(null);
    try {
      const res = await fetch(apiUrl('/api/ai/analyze-operations'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          summary: {
            scope: selectedBranchId,
            recognizedRevenue: metrics.recognizedRevenue,
            cogs: metrics.totalCogs,
            grossMargin: metrics.grossMargin,
            poUnearnedRevenue: metrics.poUnearnedLiability,
            codReceivable: metrics.codReceivable,
            activeOrders: metrics.activeOrderCount,
            cancelledOrders: metrics.cancelledOrderCount,
            lowStockCount: lowStockItems.length,
            lowStockSkus: lowStockItems.map(
              (i) => `${i.sku} (${i.branchName}: ${i.physicalQty}/${i.reorderPoint})`
            ),
            branches: branchComparisonData,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal menjalankan analisis operasional.');
      setOpsInsight(data.text);
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : 'Gagal terhubung ke server AI.');
    } finally {
      setOpsLoading(false);
    }
  };

  const effectiveChartMode = branches.length > 1 ? chartMode : 'DAILY';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Beranda Bisnis · {storeSettings?.storeName || 'Toko Anda'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            {selectedBranchId === 'ALL'
              ? `Ringkasan seluruh ${branches.length} cabang aktif · Pesanan batal otomatis dikecualikan`
              : `Laporan cabang: ${branches.find((b) => b.id === selectedBranchId)?.name ?? selectedBranchId}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyStoreUrl}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md transition-colors whitespace-nowrap"
          >
            {copiedStoreUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedStoreUrl ? 'Link Toko Tersalin!' : 'Salin Link Toko'}
          </button>
          <button
            type="button"
            onClick={handleRunOpsAnalysis}
            disabled={opsLoading}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {opsLoading ? 'Menganalisis...' : 'Analisis AI'}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Unduh Excel (CSV)
          </button>
        </div>
      </div>

      {/* Quick Action Bar for Non-IT Owners & Admins */}
      {onNavigateSection && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          {(
            [
              {
                sec: 'pos' as const,
                title: 'Buka Kasir',
                sub: 'Jual langsung di toko',
                icon: MonitorSmartphone,
                tone: 'bg-teal-50/90 text-teal-900 border-teal-200/90 hover:bg-teal-100/80',
                iconBg: 'bg-teal-600 text-white',
              },
              {
                sec: 'whatsapp' as const,
                title: 'Pesanan & WA',
                sub: 'Proses order & catat WA',
                icon: MessageSquare,
                tone: 'bg-emerald-50/90 text-emerald-900 border-emerald-200/90 hover:bg-emerald-100/80',
                iconBg: 'bg-emerald-600 text-white',
              },
              {
                sec: 'inventory' as const,
                title: 'Produk & Stok',
                sub: 'Tambah barang & harga',
                icon: Plus,
                tone: 'bg-sky-50/90 text-sky-900 border-sky-200/90 hover:bg-sky-100/80',
                iconBg: 'bg-sky-600 text-white',
              },
              {
                sec: 'promo' as const,
                title: 'Promo & Pelanggan',
                sub: 'Voucher & daftar member',
                icon: Tag,
                tone: 'bg-indigo-50/90 text-indigo-900 border-indigo-200/90 hover:bg-indigo-100/80',
                iconBg: 'bg-indigo-600 text-white',
              },
              {
                sec: 'accounting' as const,
                title: 'Catat Pengeluaran',
                sub: 'Listrik, sewa, & laba',
                icon: Wallet,
                tone: 'bg-amber-50/90 text-amber-950 border-amber-200/90 hover:bg-amber-100/80',
                iconBg: 'bg-amber-600 text-white',
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.sec}
                type="button"
                onClick={() => onNavigateSection(item.sec)}
                className={`min-h-[62px] p-3 sm:p-3.5 rounded-2xl border text-left transition-all shadow-2xs flex items-center gap-3 ${item.tone}`}
              >
                <span className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-2xs ${item.iconBg}`}>
                  <Icon className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold leading-tight truncate">{item.title}</div>
                  <div className="text-[11px] opacity-80 leading-tight mt-0.5 line-clamp-1">
                    {item.sub}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Period Filter Strip */}
      <div className="bg-white border border-slate-200/85 rounded-2xl px-4 py-3 space-y-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl max-w-full overflow-x-auto">
            <Calendar className="w-3.5 h-3.5 text-slate-500 ml-1.5 mr-0.5 shrink-0" />
            {ANALYTICS_DATE_PRESETS.map((p) => (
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
          <span className="text-xs text-slate-500">
            Menampilkan <strong className="text-slate-800 font-mono">{scopedOrders.length}</strong> transaksi
          </span>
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

      {/* UMKM Quick Setup Guide (only shown while onboarding or still on demo data) */}
      {setupChecklist.showChecklist && onNavigateSection && (
        <div className="bg-teal-50/70 border border-teal-200 rounded-xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-teal-950">
                Panduan Cepat Siap Jualan UMKM
              </h2>
              <p className="text-xs text-teal-800">
                {setupChecklist.isDemoCatalog
                  ? 'Saat ini toko masih berisi data contoh kopi. Bersihkan data demo di Pengaturan Toko saat siap mulai berjualan.'
                  : 'Lengkapi langkah singkat berikut agar toko online & kasir siap melayani pembeli.'}
              </p>
            </div>
            {setupChecklist.isDemoCatalog && (
              <button
                type="button"
                onClick={() => onNavigateSection('settings')}
                className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-md whitespace-nowrap"
              >
                Bersihkan Data Demo →
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => onNavigateSection('settings')}
              className="flex items-center gap-2 p-2.5 bg-white border border-teal-200/80 hover:border-teal-400 rounded-lg text-left"
            >
              {setupChecklist.hasCustomProfile ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Circle className="w-4 h-4 text-slate-300 shrink-0" />
              )}
              <span>
                <strong className="block text-slate-900">1. Profil WA, Rekening &amp; QRIS</strong>
                <span className="text-slate-500">Atur di Pengaturan Toko</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection('inventory')}
              className="flex items-center gap-2 p-2.5 bg-white border border-teal-200/80 hover:border-teal-400 rounded-lg text-left"
            >
              {setupChecklist.hasProducts && !setupChecklist.isDemoCatalog ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Circle className="w-4 h-4 text-slate-300 shrink-0" />
              )}
              <span>
                <strong className="block text-slate-900">2. Tambah / Impor Produk CSV</strong>
                <span className="text-slate-500">Input katalog &amp; stok awal</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection('pos')}
              className="flex items-center gap-2 p-2.5 bg-white border border-teal-200/80 hover:border-teal-400 rounded-lg text-left"
            >
              {setupChecklist.hasOrders && !setupChecklist.isDemoCatalog ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Circle className="w-4 h-4 text-slate-300 shrink-0" />
              )}
              <span>
                <strong className="block text-slate-900">3. Mulai Transaksi Kasir / Share Link</strong>
                <span className="text-slate-500">Buka shift kasir atau bagikan toko</span>
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-5 shadow-2xs">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Omzet Bersih Diakui</p>
          <p className="text-base sm:text-xl lg:text-2xl font-bold text-slate-900 mt-1.5 sm:mt-2 font-mono tabular-nums truncate">
            {formatIDR(metrics.recognizedRevenue)}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 mt-1.5 sm:mt-2 leading-snug">
            Online/WA {formatIDR(metrics.onlineCashflow)} · POS {formatIDR(metrics.posCashflow)}
            {decCompare(metrics.totalDiscount, '0.00') > 0
              ? ` · Diskon ${formatIDR(metrics.totalDiscount)}`
              : ''}
          </p>
        </div>
        <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-1.5">
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
              {journals.length > 0 ? 'Untung Bersih' : 'Margin Kotor'}
            </p>
            {journals.length > 0 && (
              <span
                className={`px-1.5 py-0.5 text-[10px] font-bold font-mono rounded-full shrink-0 ${
                  decCompare(incomeStatement.netProfit, '0.00') < 0
                    ? 'bg-red-50 text-red-700'
                    : 'bg-teal-50 text-teal-800'
                }`}
              >
                {incomeStatement.netMarginPercent}%
              </span>
            )}
          </div>
          <p
            className={`text-base sm:text-xl lg:text-2xl font-bold mt-1.5 sm:mt-2 font-mono tabular-nums truncate ${
              journals.length > 0 && decCompare(incomeStatement.netProfit, '0.00') < 0
                ? 'text-red-700'
                : 'text-teal-800'
            }`}
          >
            {formatIDR(journals.length > 0 ? incomeStatement.netProfit : metrics.grossMargin)}
          </p>
          <div className="text-[11px] sm:text-xs text-slate-500 mt-1.5 sm:mt-2 flex flex-wrap items-center justify-between gap-1">
            <span className="leading-snug">
              HPP: <span className="font-mono tabular-nums">{formatIDR(metrics.totalCogs)}</span>
              {journals.length > 0 &&
              decCompare(incomeStatement.totalOperatingExpense, '0.00') > 0
                ? ` · Beban ${formatIDR(incomeStatement.totalOperatingExpense)}`
                : ` · Fee ${formatIDR(metrics.totalGatewayFee)}`}
            </span>
            {onNavigateSection && (
              <button
                type="button"
                onClick={() => onNavigateSection('accounting')}
                className="text-teal-700 hover:underline font-semibold inline-flex items-center gap-0.5"
              >
                Laba Rugi <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
        <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-5 shadow-2xs">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">DP Pre-Order &amp; COD</p>
          <p className="text-base sm:text-xl lg:text-2xl font-bold text-slate-900 mt-1.5 sm:mt-2 font-mono tabular-nums truncate">
            {formatIDR(metrics.poUnearnedLiability)}
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 mt-1.5 sm:mt-2 leading-snug">
            Sisa Tagihan:{' '}
            <span className="font-mono tabular-nums text-amber-700 font-semibold">
              {formatIDR(metrics.codReceivable)}
            </span>
          </p>
        </div>
        <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 sm:p-5 shadow-2xs">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">Pesanan &amp; Alert Stok</p>
          <p className="text-base sm:text-xl lg:text-2xl font-bold text-slate-900 mt-1.5 sm:mt-2 font-mono tabular-nums truncate">
            {metrics.activeOrderCount} Aktif · {lowStockItems.length} Alert
          </p>
          <p className="text-[11px] sm:text-xs text-slate-500 mt-1.5 sm:mt-2 leading-snug">
            {metrics.cancelledOrderCount > 0
              ? `${metrics.cancelledOrderCount} batal/retur · `
              : ''}
            {lowStockItems.length > 0
              ? `${lowStockItems.length} SKU perlu restok`
              : 'Seluruh stok aman'}
          </p>
        </div>
      </div>

      {/* Payment Method Strip */}
      {paymentBreakdown.length > 0 && (
        <div className="bg-white border border-slate-200/85 rounded-2xl p-4 sm:p-5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-1.5">
              <CreditCard className="w-4 h-4 text-teal-700" />
              <h2 className="text-xs font-bold text-slate-900">
                Rekap Pembayaran Masuk (Periode Terpilih)
              </h2>
            </div>
            <span className="text-[11px] text-slate-500">
              Cocokkan dengan laci kasir &amp; mutasi bank/QRIS
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {paymentBreakdown.map((pm) => (
              <div
                key={pm.method}
                className="bg-slate-50/90 border border-slate-200/80 rounded-xl px-3 py-2.5"
              >
                <div className="text-[11px] font-medium text-slate-600 truncate">{pm.label}</div>
                <div className="text-sm font-bold font-mono text-slate-900 mt-0.5 tabular-nums truncate">
                  {formatIDR(pm.amount)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {pm.count} transaksi
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Optional AI Operational Analysis Banner */}
      {(opsInsight || opsError) && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Ringkasan Strategis Omnichannel (Gemini)
            </h2>
            <button
              type="button"
              onClick={() => {
                setOpsInsight(null);
                setOpsError(null);
              }}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              Tutup
            </button>
          </div>
          {opsError ? (
            <p className="text-sm text-red-700">{opsError}</p>
          ) : (
            <p className="text-sm text-slate-700 whitespace-pre-line leading-relaxed">
              {opsInsight}
            </p>
          )}
        </div>
      )}

      {/* Charts + Market Search Grounding */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-teal-700" />
                {effectiveChartMode === 'DAILY'
                  ? 'Tren Omzet & Untung Harian'
                  : 'Komparasi Performa Antar-Cabang'}
              </h2>
              <p className="text-xs text-slate-500">
                {effectiveChartMode === 'DAILY'
                  ? 'Perkembangan omzet bersih vs estimasi untung kotor harian (maks 30 hari terakhir)'
                  : 'Perbandingan arus kas Online/WA, POS, dan HPP aktif antar cabang'}
              </p>
            </div>
            {branches.length > 1 && (
              <div className="inline-flex p-0.5 bg-slate-100 rounded-md text-xs">
                <button
                  type="button"
                  onClick={() => setChartMode('DAILY')}
                  className={`px-2.5 py-1 rounded font-medium ${
                    chartMode === 'DAILY' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Tren Harian
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode('BRANCH')}
                  className={`px-2.5 py-1 rounded font-medium ${
                    chartMode === 'BRANCH' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Antar-Cabang
                </button>
              </div>
            )}
          </div>
          <div className="h-72 w-full">
            {effectiveChartMode === 'DAILY' ? (
              dailyTrendData.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-dashed border-slate-200">
                  Belum ada data transaksi pada periode terpilih untuk menampilkan grafik tren.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={dailyTrendData}
                    margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis
                      dataKey="label"
                      interval="preserveStartEnd"
                      minTickGap={24}
                      tick={{ fontSize: 11, fill: '#475569' }}
                    />
                    <YAxis
                      width={48}
                      tick={{ fontSize: 11, fill: '#475569' }}
                      tickFormatter={(v: number) =>
                        v >= 1_000_000
                          ? `${(v / 1_000_000).toFixed(1)}jt`
                          : v >= 1_000
                            ? `${Math.round(v / 1_000)}rb`
                            : String(v)
                      }
                    />
                    <Tooltip
                      formatter={(value: unknown) => formatIDR(Number(value ?? 0).toFixed(2))}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Area
                      type="monotone"
                      dataKey="Omzet"
                      name="Omzet Bersih"
                      stroke="#0f766e"
                      fill="#ccfbf1"
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="UntungKotor"
                      name="Untung Kotor"
                      stroke="#059669"
                      fill="#d1fae5"
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={branchComparisonData}
                  margin={{ top: 8, right: 8, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="name"
                    interval="preserveStartEnd"
                    minTickGap={16}
                    tick={{ fontSize: 11, fill: '#475569' }}
                  />
                  <YAxis
                    width={48}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    tickFormatter={(v: number) =>
                      v >= 1_000_000
                        ? `${(v / 1_000_000).toFixed(1)}jt`
                        : `${Math.round(v / 1_000)}rb`
                    }
                  />
                  <Tooltip
                    formatter={(value: unknown) => formatIDR(Number(value ?? 0).toFixed(2))}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Online" fill="#0f766e" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="POS" fill="#334155" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="HPP" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Google Search Grounding Panel */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Riset Harga Pasar &amp; Logistik (Google Search)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Grounding data web real-time untuk cek harga kompetitor, tarif kurir, &amp; tren produk.
              </p>
            </div>
            <form onSubmit={handleRunMarketResearch} className="space-y-2.5">
              <label htmlFor="market-search-input" className="sr-only">
                Pertanyaan riset pasar
              </label>
              <input
                id="market-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Contoh: Harga pasar snack kemasan 250g atau tarif kurir lokal"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
              <button
                type="submit"
                disabled={searchLoading}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors disabled:opacity-60"
              >
                <Search className="w-4 h-4" />
                {searchLoading ? 'Mencari Data Terkini...' : 'Cari dengan Google Search'}
              </button>
            </form>

            {searchError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2.5">
                {searchError}
              </p>
            )}

            {searchResult ? (
              <div className="space-y-2.5 pt-1">
                <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed max-h-44 overflow-y-auto pr-1">
                  {searchResult.text}
                </p>
                {searchResult.sources.length > 0 && (
                  <div className="border-t border-slate-100 pt-2 space-y-1">
                    <p className="text-xs font-medium text-slate-500">Sumber Google Search:</p>
                    <div className="space-y-1 max-h-24 overflow-y-auto">
                      {searchResult.sources.slice(0, 4).map((src, idx) => (
                        <a
                          key={idx}
                          href={src.uri}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 text-xs text-teal-700 hover:underline truncate"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          <span className="truncate">{src.title}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded p-3">
                Masukkan kata kunci produk, komoditas, atau tarif ekspedisi lalu klik tombol cari untuk mendapatkan ringkasan berbasis Google Search.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Product Profitability vs Low Stock Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {productProfitability.length > 0
                  ? 'Produk Paling Menguntungkan (Periode Terpilih)'
                  : 'Peringkat Produk Fast-Moving vs Pre-Order'}
              </h2>
              <p className="text-xs text-slate-500">
                {productProfitability.length > 0
                  ? 'Diurutkan dari kontribusi untung kotor tertinggi'
                  : 'Rekap kumulatif katalog aktif'}
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            {productProfitability.length > 0 ? (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">Produk</th>
                    <th className="text-right font-medium px-3 py-2.5">Terjual</th>
                    <th className="text-right font-medium px-3 py-2.5">Omzet</th>
                    <th className="text-right font-medium px-3 py-2.5">Untung Kotor</th>
                    <th className="text-right font-medium px-5 py-2.5">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {productProfitability.slice(0, 10).map((item) => (
                    <tr key={item.variantId} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{item.productName}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {item.sku} · Sisa {item.currentStock} pcs
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-900">
                        {item.qtySold} pcs
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                        {formatIDR(item.revenue)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums font-semibold text-teal-800">
                        {formatIDR(item.grossProfit)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <span
                          className={`inline-block px-1.5 py-0.5 text-[11px] font-semibold font-mono rounded ${
                            item.marginPercent >= 30
                              ? 'bg-emerald-50 text-emerald-800'
                              : item.marginPercent >= 15
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-rose-50 text-rose-800'
                          }`}
                        >
                          {item.marginPercent}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">SKU &amp; Produk</th>
                    <th className="text-left font-medium px-3 py-2.5">Program</th>
                    <th className="text-right font-medium px-3 py-2.5">Terjual</th>
                    <th className="text-right font-medium px-3 py-2.5">Stok Fisik</th>
                    <th className="text-right font-medium px-5 py-2.5">Harga Eceran</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fastMovingItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-5 py-8 text-center text-xs text-slate-500"
                      >
                        Belum ada produk aktif di katalog. Tambahkan produk pertama di menu{' '}
                        <strong>Produk &amp; Stok</strong>.
                      </td>
                    </tr>
                  ) : (
                    fastMovingItems.map((item) => (
                      <tr key={item.sku} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          <div className="text-xs text-slate-500 font-mono">{item.sku}</div>
                        </td>
                        <td className="px-3 py-3 text-xs text-slate-600">
                          {item.isPreorder ? 'Pre-Order' : 'Ready-Stock'}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-900">
                          {item.totalSold} pcs
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">
                          {item.totalStock} pcs
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-900">
                          {formatIDR(item.basePrice)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Restock Alert Cabang
            </h2>
            {onNavigateSection && lowStockItems.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigateSection('inventory')}
                className="text-xs font-semibold text-teal-700 hover:underline whitespace-nowrap"
              >
                Kelola Stok →
              </button>
            )}
          </div>
          {lowStockItems.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              Tidak ada SKU yang berada di bawah batas reorder point pada filter cabang ini.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {lowStockItems.map((item) => (
                <div
                  key={`${item.branchId}-${item.variantId}`}
                  className="px-5 py-3.5 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-900">{item.productName}</div>
                    <div className="text-xs text-slate-500">
                      {item.branchName} · <span className="font-mono">{item.sku}</span> · Rak{' '}
                      {item.binLocation}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-semibold text-amber-700 font-mono tabular-nums">
                      Sisa {item.physicalQty} pcs
                    </div>
                    <div className="text-xs text-slate-500 font-mono tabular-nums">
                      Min: {item.reorderPoint} pcs
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
