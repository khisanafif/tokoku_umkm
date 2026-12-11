import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, ExternalLink, Search, Sparkles } from 'lucide-react';
import { formatIDR } from '@tokoku/shared/decimal';
import {
  buildOrdersExportCsv,
  computeBranchComparison,
  computeConsolidatedMetrics,
} from '@tokoku/shared/analytics';
import type {
  BranchItem,
  BranchStockItem,
  OrderItemRecord,
  ProductVariantItem,
} from '@tokoku/shared/types';
import { apiUrl } from '../lib/apiClient';

interface AnalyticsViewProps {
  staffToken: string;
  branches: BranchItem[];
  selectedBranchId: string;
  orders: OrderItemRecord[];
  stocks: BranchStockItem[];
  variants: ProductVariantItem[];
}

export function AnalyticsView({
  staffToken,
  branches,
  selectedBranchId,
  orders,
  stocks,
  variants,
}: AnalyticsViewProps) {
  const [searchQuery, setSearchQuery] = useState(
    'Tren harga kopi arabika & tarif ekspedisi JNE SiCepat Indonesia 2026'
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

  const scopedOrders = useMemo(() => {
    if (selectedBranchId === 'ALL') return orders;
    return orders.filter((o) => o.branchId === selectedBranchId);
  }, [orders, selectedBranchId]);

  const scopedStocks = useMemo(() => {
    if (selectedBranchId === 'ALL') return stocks;
    return stocks.filter((s) => s.branchId === selectedBranchId);
  }, [stocks, selectedBranchId]);

  const metrics = useMemo(() => computeConsolidatedMetrics(scopedOrders), [scopedOrders]);

  const branchComparisonData = useMemo(
    () => computeBranchComparison(branches, orders),
    [branches, orders]
  );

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
    link.download = `niagaomni-laporan-${selectedBranchId.toLowerCase()}.csv`;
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
      const data = await res.json();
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
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menjalankan analisis operasional.');
      setOpsInsight(data.text);
    } catch (err) {
      setOpsError(err instanceof Error ? err.message : 'Gagal terhubung ke server AI.');
    } finally {
      setOpsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Dashboard &amp; Analisis Konsolidasi
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            {selectedBranchId === 'ALL'
              ? `Konsolidasi seluruh ${branches.length} cabang aktif · Pesanan batal/retur otomatis dikecualikan`
              : `Laporan cabang: ${branches.find((b) => b.id === selectedBranchId)?.name ?? selectedBranchId}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleRunOpsAnalysis}
            disabled={opsLoading}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <Sparkles className="w-4 h-4" />
            {opsLoading ? 'Menganalisis...' : 'Analisis AI Operasional'}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            Ekspor CSV
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Pendapatan Diakui</p>
          <p className="text-2xl font-semibold text-slate-900 mt-2 font-mono tabular-nums">
            {formatIDR(metrics.recognizedRevenue)}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            Kas Online {formatIDR(metrics.onlineCashflow)} · POS {formatIDR(metrics.posCashflow)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Margin Kotor Bersih</p>
          <p className="text-2xl font-semibold text-teal-800 mt-2 font-mono tabular-nums">
            {formatIDR(metrics.grossMargin)}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            HPP: <span className="font-mono tabular-nums">{formatIDR(metrics.totalCogs)}</span> · Fee:{' '}
            <span className="font-mono tabular-nums">{formatIDR(metrics.totalGatewayFee)}</span>
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Liabilitas DP PO &amp; Piutang COD</p>
          <p className="text-2xl font-semibold text-slate-900 mt-2 font-mono tabular-nums">
            {formatIDR(metrics.poUnearnedLiability)}
          </p>
          <p className="text-xs text-slate-500 mt-2">
            Sisa Tagihan / COD:{' '}
            <span className="font-mono tabular-nums text-amber-700 font-medium">
              {formatIDR(metrics.codReceivable)}
            </span>
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Pesanan Aktif &amp; Alert Stok</p>
          <p className="text-2xl font-semibold text-slate-900 mt-2 font-mono tabular-nums">
            {metrics.activeOrderCount} Aktif / {lowStockItems.length} Alert
          </p>
          <p className="text-xs text-slate-500 mt-2">
            {metrics.cancelledOrderCount > 0
              ? `${metrics.cancelledOrderCount} pesanan dibatalkan/retur · `
              : ''}
            {lowStockItems.length > 0
              ? `${lowStockItems.length} SKU di bawah reorder point`
              : 'Seluruh stok di atas ambang aman'}
          </p>
        </div>
      </div>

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
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Komparasi Performa Antar-Cabang
              </h2>
              <p className="text-xs text-slate-500">
                Perbandingan arus kas Online, POS, dan HPP aktif (dalam Rupiah)
              </p>
            </div>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={branchComparisonData}
                margin={{ top: 8, right: 12, left: 12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#475569' }} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#475569' }}
                  tickFormatter={(v: number) => `${Math.round(v / 1000000)}jt`}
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
                placeholder="Contoh: Harga pasar espresso grinder 64mm di Indonesia"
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

      {/* Fast Moving vs Low Stock Table */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Peringkat Produk Fast-Moving vs Pre-Order
            </h2>
          </div>
          <div className="overflow-x-auto">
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
                {fastMovingItems.map((item) => (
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
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Restock Alert Cabang (Di Bawah Reorder Point)
            </h2>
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
