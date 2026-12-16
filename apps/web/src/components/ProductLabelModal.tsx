import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Barcode,
  Camera,
  Check,
  Download,
  ImageDown,
  Plus,
  Printer,
  RefreshCw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { formatIDR } from '@tokoku/shared/decimal';
import {
  buildStickerSvgMarkup,
  generateInternalStoreBarcode,
  resolveEffectiveBarcode,
  type BarcodeSourceType,
} from '@tokoku/shared/barcode';
import { BarcodeSvg } from './BarcodeSvg';
import { useModalEscape } from '../lib/formatInput';
import { CameraBarcodeScannerModal } from './CameraBarcodeScannerModal';
import type { BranchItem, ProductVariantItem } from '@tokoku/shared/types';

export type StickerSizePreset = '50x30' | '58x40' | '70x40' | 'A4_GRID';

interface LabelQueueItem {
  queueId: string;
  variantId: string;
  copies: number;
  source: BarcodeSourceType;
  codeOverride?: string;
}

interface ProductLabelModalProps {
  open: boolean;
  onClose: () => void;
  branch: BranchItem;
  storeName?: string;
  variants: ProductVariantItem[];
  initialVariantId: string | null;
  onUpdateVariantBarcode: (
    variantId: string,
    payload: {
      factoryBarcode?: string;
      barcode?: string;
      barcodeSource: BarcodeSourceType;
    }
  ) => Promise<void> | void;
}

const SIZE_PRESETS: Array<{
  id: StickerSizePreset;
  label: string;
  dimension: string;
  colsClass: string;
  cardWidthClass: string;
}> = [
  {
    id: '50x30',
    label: '50 × 30 mm',
    dimension: 'Stiker Rak / Kemasan Kecil',
    colsClass: 'grid-cols-2 sm:grid-cols-3',
    cardWidthClass: 'max-w-[210px]',
  },
  {
    id: '58x40',
    label: '58 × 40 mm',
    dimension: 'Thermal Roll 58mm',
    colsClass: 'grid-cols-1 sm:grid-cols-2',
    cardWidthClass: 'max-w-[260px]',
  },
  {
    id: '70x40',
    label: '70 × 40 mm',
    dimension: 'Label Dus / Mesin Besar',
    colsClass: 'grid-cols-1 sm:grid-cols-2',
    cardWidthClass: 'max-w-[300px]',
  },
  {
    id: 'A4_GRID',
    label: 'A4 (3 Kolom)',
    dimension: 'Kertas Stiker A4 Tom & Jerry',
    colsClass: 'grid-cols-2 sm:grid-cols-3',
    cardWidthClass: 'w-full',
  },
];

export function ProductLabelModal({
  open,
  onClose,
  branch,
  storeName = 'Tokoku',
  variants,
  initialVariantId,
  onUpdateVariantBarcode,
}: ProductLabelModalProps) {
  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    initialVariantId ?? variants[0]?.id ?? ''
  );
  const [barcodeSource, setBarcodeSource] = useState<BarcodeSourceType>('FACTORY');
  const [factoryBarcodeDraft, setFactoryBarcodeDraft] = useState('');
  const [internalBarcodeDraft, setInternalBarcodeDraft] = useState('');
  const [copies, setCopies] = useState<number>(2);
  const [sizePreset, setSizePreset] = useState<StickerSizePreset>('58x40');
  const [showPrice, setShowPrice] = useState(true);
  const [showId, setShowId] = useState(true);
  const [showStoreHeader, setShowStoreHeader] = useState(true);
  const [showBarcodeText, setShowBarcodeText] = useState(true);
  const [queue, setQueue] = useState<LabelQueueItem[]>([]);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingBarcode, setSavingBarcode] = useState(false);
  const [cameraScanOpen, setCameraScanOpen] = useState(false);

  const selectedVariant = useMemo(
    () => variants.find((v) => v.id === selectedVariantId) ?? variants[0] ?? null,
    [variants, selectedVariantId]
  );

  // Sync selected product only when the modal opens or initialVariantId changes
  useEffect(() => {
    if (!open) return;
    if (initialVariantId) {
      setSelectedVariantId(initialVariantId);
    } else if (variants[0]?.id) {
      setSelectedVariantId(variants[0].id);
    }
  }, [open, initialVariantId]);

  // Reset barcode draft inputs only when switching to a different product or reopening modal
  useEffect(() => {
    if (!open) return;
    const current = variants.find((v) => v.id === selectedVariantId) ?? variants[0];
    if (!current) return;
    const defaultSource: BarcodeSourceType =
      current.barcodeSource ?? (current.factoryBarcode ? 'FACTORY' : 'INTERNAL');
    setBarcodeSource(defaultSource);
    setFactoryBarcodeDraft(current.factoryBarcode ?? '');
    setInternalBarcodeDraft(current.barcode);
    setSaveFeedback(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedVariantId]);

  useModalEscape(open, onClose);

  useEffect(() => {
    return () => {
      document.body.classList.remove('print-mode-stickers');
    };
  }, []);

  if (!open) return null;

  if (!selectedVariant) {
    const emptyDialog = (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
        role="dialog"
        aria-modal="true"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="bg-white border border-slate-200 rounded-xl w-full max-w-sm p-6 text-center space-y-3 shadow-xl">
          <h3 className="text-base font-semibold text-slate-900">Belum Ada Produk</h3>
          <p className="text-xs text-slate-600">
            Tambahkan minimal 1 produk di menu <strong>Produk &amp; Stok</strong> terlebih dahulu sebelum mencetak stiker barcode.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            Mengerti
          </button>
        </div>
      </div>
    );
    return typeof document !== 'undefined' ? createPortal(emptyDialog, document.body) : emptyDialog;
  }

  const previewResolution = resolveEffectiveBarcode(
    {
      productId: selectedVariant.productId,
      sku: selectedVariant.sku,
      barcode: internalBarcodeDraft.trim() || selectedVariant.barcode,
      factoryBarcode: factoryBarcodeDraft.trim() || undefined,
      barcodeSource,
    },
    barcodeSource
  );

  const handleSaveBarcodeConfig = async () => {
    const cleanFactory = factoryBarcodeDraft.trim() || undefined;
    const cleanInternal =
      internalBarcodeDraft.trim() ||
      generateInternalStoreBarcode(selectedVariant.productId, selectedVariant.sku);

    const effectiveSource: BarcodeSourceType =
      barcodeSource === 'FACTORY' && !cleanFactory ? 'INTERNAL' : barcodeSource;

    setSaveError(null);
    setSaveFeedback(null);
    setSavingBarcode(true);
    try {
      await onUpdateVariantBarcode(selectedVariant.id, {
        factoryBarcode: cleanFactory,
        barcode: cleanInternal,
        barcodeSource: effectiveSource,
      });
      setInternalBarcodeDraft(cleanInternal);
      setBarcodeSource(effectiveSource);
      setSaveFeedback(
        effectiveSource === 'FACTORY'
          ? `Barcode pabrik "${cleanFactory}" tersimpan dan siap dipindai di kasir.`
          : `Barcode internal "${cleanInternal}" tersimpan untuk produk ini.`
      );
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Gagal menyimpan barcode ke server.');
    } finally {
      setSavingBarcode(false);
    }
  };

  const handleGenerateInternalCode = () => {
    const regenerated = generateInternalStoreBarcode(
      selectedVariant.productId,
      `${selectedVariant.sku}-${Math.floor(10 + Math.random() * 89)}`
    );
    setInternalBarcodeDraft(regenerated);
    setBarcodeSource('INTERNAL');
    setSaveFeedback('Kode barcode toko (GS1 200) baru dibuat. Klik "Simpan Barcode" untuk menyimpan permanen.');
  };

  const handleAddToQueue = () => {
    const safeCopies = Math.max(1, Math.min(40, Math.round(copies) || 1));
    setQueue((prev) => [
      ...prev,
      {
        queueId: `q-${Date.now()}-${Math.floor(Math.random() * 999)}`,
        variantId: selectedVariant.id,
        copies: safeCopies,
        source: previewResolution.source,
        codeOverride: previewResolution.code,
      },
    ]);
  };

  const handleRemoveQueueItem = (queueId: string) => {
    setQueue((prev) => prev.filter((item) => item.queueId !== queueId));
  };

  // Build flat list of stickers to render in preview & print area
  const stickersToPrint = (() => {
    const sourceItems: LabelQueueItem[] =
      queue.length > 0
        ? queue
        : [
            {
              queueId: 'active-preview',
              variantId: selectedVariant.id,
              copies: Math.max(1, Math.min(40, Math.round(copies) || 1)),
              source: previewResolution.source,
              codeOverride: previewResolution.code,
            },
          ];

    const expanded: Array<{
      key: string;
      variant: ProductVariantItem;
      code: string;
      sourceLabel: string;
    }> = [];

    for (const qItem of sourceItems) {
      const v = variants.find((item) => item.id === qItem.variantId);
      if (!v) continue;
      const resolved = qItem.codeOverride
        ? {
            code: qItem.codeOverride,
            label: qItem.source === 'FACTORY' ? 'Barcode Pabrik' : 'Barcode Toko',
          }
        : resolveEffectiveBarcode(v, qItem.source);
      for (let i = 0; i < qItem.copies; i++) {
        expanded.push({
          key: `${qItem.queueId}-${i}`,
          variant: v,
          code: resolved.code,
          sourceLabel: resolved.label,
        });
      }
    }
    return expanded;
  })();

  const activeSizeMeta =
    SIZE_PRESETS.find((p) => p.id === sizePreset) ?? SIZE_PRESETS[1];

  const handlePrintStickers = () => {
    document.body.classList.add('print-mode-stickers');
    const cleanup = () => {
      document.body.classList.remove('print-mode-stickers');
    };
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
  };

  const buildCurrentStickerSvg = () =>
    buildStickerSvgMarkup({
      storeHeader: `${storeName.toUpperCase()} · ${branch.code}`,
      productName: selectedVariant.productName,
      variantName: selectedVariant.variantName,
      productId: selectedVariant.productId,
      sku: selectedVariant.sku,
      priceFormatted: formatIDR(selectedVariant.basePrice),
      barcodeCode: previewResolution.code,
      barcodeSourceLabel: previewResolution.label,
      showPrice,
      showId,
      showStoreHeader,
    });

  const handleDownloadSvg = () => {
    const svgContent = buildCurrentStickerSvg();
    const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `label-${selectedVariant.sku}-${previewResolution.code}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadPng = () => {
    const svgContent = buildCurrentStickerSvg();
    const scale = 3; // 3x resolution (~300 DPI crisp thermal/label print)
    const width = 320;
    const height = 190;
    const svgBlob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width * scale;
      canvas.height = height * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((pngBlob) => {
          URL.revokeObjectURL(svgUrl);
          if (!pngBlob) return;
          const pngUrl = URL.createObjectURL(pngBlob);
          const a = document.createElement('a');
          a.href = pngUrl;
          a.download = `label-${selectedVariant.sku}-${previewResolution.code}.png`;
          a.click();
          URL.revokeObjectURL(pngUrl);
        }, 'image/png');
      } else {
        URL.revokeObjectURL(svgUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
    };
    img.src = svgUrl;
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-6 overflow-y-auto print-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="label-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden print-modal-shell">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0 print:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <Tag className="w-5 h-5 text-teal-700 shrink-0" />
            <div className="min-w-0">
              <h2
                id="label-modal-title"
                className="text-base font-semibold text-slate-900 truncate"
              >
                Cetak Stiker &amp; Label Produk — {branch.name}
              </h2>
              <p className="text-xs text-slate-500">
                Cetak stiker harga, ID produk, SKU, dan barcode (bawaan pabrik atau barcode toko internal).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog cetak label stiker"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 print:block print:overflow-visible">
          {/* Left Panel: Configuration */}
          <div className="lg:col-span-5 p-5 space-y-5 bg-white print:hidden">
            {/* Product Selector */}
            <div>
              <label
                htmlFor="label-product-select"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Pilih Produk
              </label>
              <select
                id="label-product-select"
                value={selectedVariant.id}
                onChange={(e) => setSelectedVariantId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white text-slate-900"
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    [{v.productId} / {v.sku}] {v.productName}
                  </option>
                ))}
              </select>
              <div className="mt-1.5 text-xs text-slate-500 font-mono">
                ID: {selectedVariant.productId} · SKU: {selectedVariant.sku} · Harga:{' '}
                <span className="font-semibold text-slate-800">
                  {formatIDR(selectedVariant.basePrice)}
                </span>
              </div>
            </div>

            {/* Barcode Source Switcher */}
            <div className="space-y-3 pt-3 border-t border-slate-100">
              <div className="text-xs font-semibold text-slate-700">
                Sumber Barcode Stiker
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    setBarcodeSource('FACTORY');
                    setSaveFeedback(null);
                  }}
                  className={`px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    barcodeSource === 'FACTORY'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Barcode Pabrik
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBarcodeSource('INTERNAL');
                    setSaveFeedback(null);
                  }}
                  className={`px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    barcodeSource === 'INTERNAL'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Barcode Toko (Internal)
                </button>
              </div>

              {barcodeSource === 'FACTORY' ? (
                <div className="space-y-2">
                  <label
                    htmlFor="factory-barcode-input"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Kode Barcode Bawaan Pabrik (EAN-13 / UPC / Code128)
                  </label>
                  <div className="flex flex-wrap sm:flex-nowrap gap-2">
                    <input
                      id="factory-barcode-input"
                      type="text"
                      value={factoryBarcodeDraft}
                      onChange={(e) => setFactoryBarcodeDraft(e.target.value)}
                      placeholder="Scan atau ketik barcode kemasan pabrik..."
                      className="flex-1 min-w-[160px] px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    <button
                      type="button"
                      onClick={() => setCameraScanOpen(true)}
                      title="Scan barcode kemasan pakai kamera HP"
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md whitespace-nowrap"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      Kamera
                    </button>
                    <button
                      type="button"
                      disabled={savingBarcode}
                      onClick={() => void handleSaveBarcodeConfig()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Simpan
                    </button>
                  </div>
                  {!factoryBarcodeDraft.trim() && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-2">
                      Produk ini belum memiliki barcode pabrik. Masukkan kode dari kemasan pabrik lalu klik Simpan, atau beralih ke Barcode Toko (Internal).
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <label
                    htmlFor="internal-barcode-input"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Kode Barcode Internal Toko
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="internal-barcode-input"
                      type="text"
                      value={internalBarcodeDraft}
                      onChange={(e) => setInternalBarcodeDraft(e.target.value)}
                      className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    <button
                      type="button"
                      onClick={handleGenerateInternalCode}
                      aria-label="Generate kode barcode internal baru"
                      className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Buat Baru
                    </button>
                    <button
                      type="button"
                      disabled={savingBarcode}
                      onClick={() => void handleSaveBarcodeConfig()}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {savingBarcode ? 'Menyimpan...' : 'Simpan'}
                    </button>
                  </div>
                </div>
              )}

              {saveError && (
                <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded px-2.5 py-2">
                  {saveError}
                </div>
              )}
              {saveFeedback && (
                <div className="text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded px-2.5 py-2">
                  {saveFeedback}
                </div>
              )}
            </div>

            {/* Copies & Print Queue */}
            <div className="space-y-3 pt-3 border-t border-slate-100">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label
                    htmlFor="label-copies-input"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Jumlah Stiker (Lembar)
                  </label>
                  <input
                    id="label-copies-input"
                    type="number"
                    min={1}
                    max={40}
                    value={copies}
                    onChange={(e) => setCopies(Math.max(1, Math.min(40, Number(e.target.value) || 1)))}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddToQueue}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Tambah ke Antrean
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[1, 2, 4, 6, 8, 12].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCopies(preset)}
                    className={`px-2.5 py-1 text-xs font-mono rounded border transition-colors ${
                      copies === preset
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {preset} pcs
                  </button>
                ))}
              </div>

              {queue.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span className="font-semibold text-slate-700">
                      Antrean Cetak ({queue.reduce((acc, q) => acc + q.copies, 0)} stiker)
                    </span>
                    <button
                      type="button"
                      onClick={() => setQueue([])}
                      className="text-xs text-red-700 hover:underline"
                    >
                      Kosongkan
                    </button>
                  </div>
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {queue.map((item) => {
                      const v = variants.find((x) => x.id === item.variantId);
                      return (
                        <div
                          key={item.queueId}
                          className="flex items-center justify-between text-xs bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium text-slate-900">
                              {v?.productName ?? item.variantId}
                            </span>
                            <span className="text-slate-500 font-mono">
                              {' '}
                              · {item.copies}× · {item.source === 'FACTORY' ? 'Pabrik' : 'Toko'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveQueueItem(item.queueId)}
                            aria-label={`Hapus ${v?.productName ?? 'item'} dari antrean cetak`}
                            className="p-1 text-slate-400 hover:text-red-600 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Sticker Size & Content Toggles */}
            <div className="space-y-3 pt-3 border-t border-slate-100">
              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">
                  Ukuran Kertas Stiker
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {SIZE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setSizePreset(preset.id)}
                      className={`text-left px-2.5 py-2 rounded-md border transition-colors ${
                        sizePreset === preset.id
                          ? 'bg-teal-50 border-teal-600 text-teal-950'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold font-mono">{preset.label}</div>
                      <div className="text-[11px] text-slate-500 truncate">{preset.dimension}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs text-slate-700">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showPrice}
                    onChange={(e) => setShowPrice(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Tampilkan Harga
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showId}
                    onChange={(e) => setShowId(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Tampilkan ID &amp; SKU
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showStoreHeader}
                    onChange={(e) => setShowStoreHeader(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Header Cabang
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showBarcodeText}
                    onChange={(e) => setShowBarcodeText(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Angka Barcode
                </label>
              </div>
            </div>
          </div>

          {/* Right Panel: Printable Sticker Preview Sheet */}
          <div className="lg:col-span-7 p-5 bg-slate-50 flex flex-col gap-4 print:bg-white print:p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Pratinjau Lembar Stiker ({stickersToPrint.length} label)
                </div>
                <div className="text-xs text-slate-500 font-mono">
                  Ukuran {activeSizeMeta.label} · Sumber aktif: {previewResolution.label} ({previewResolution.code})
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh SVG
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPng}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md whitespace-nowrap"
                >
                  <ImageDown className="w-3.5 h-3.5" />
                  Unduh PNG
                </button>
                <button
                  type="button"
                  onClick={handlePrintStickers}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Cetak Stiker ({stickersToPrint.length})
                </button>
              </div>
            </div>

            {/* Actual Printable Sticker Grid */}
            <div
              data-testid="sticker-preview-sheet"
              className={`sticker-print-area grid ${activeSizeMeta.colsClass} gap-3 bg-white border border-slate-200 rounded-lg p-4 print:border-0 print:p-0 print:gap-2`}
            >
              {stickersToPrint.map((sticker) => (
                <div
                  key={sticker.key}
                  className={`${activeSizeMeta.cardWidthClass} mx-auto w-full bg-white border border-dashed border-slate-300 rounded-md p-3 flex flex-col justify-between gap-1.5 print:border-slate-400 break-inside-avoid`}
                >
                  {showStoreHeader && (
                    <div className="flex items-center justify-between text-[10px] text-slate-500 font-medium border-b border-slate-100 pb-1">
                      <span className="truncate">{storeName.toUpperCase()} · {branch.code}</span>
                      <span className="font-mono shrink-0">{sticker.sourceLabel}</span>
                    </div>
                  )}

                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-slate-900 leading-snug line-clamp-2">
                      {sticker.variant.productName}
                    </div>
                    {showId && (
                      <div className="text-[10px] font-mono text-slate-600 truncate">
                        ID: {sticker.variant.productId} · SKU: {sticker.variant.sku}
                      </div>
                    )}
                  </div>

                  {showPrice && (
                    <div className="text-base font-bold font-mono tabular-nums text-slate-950 tracking-tight">
                      {formatIDR(sticker.variant.basePrice)}
                    </div>
                  )}

                  <div className="pt-0.5">
                    <BarcodeSvg
                      code={sticker.code}
                      height={sizePreset === '50x30' ? 38 : 46}
                      showText={showBarcodeText}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="text-xs text-slate-500 flex items-center gap-2 print:hidden">
              <Barcode className="w-4 h-4 text-slate-400 shrink-0" />
              <span>
                Barcode dirender dalam format vektor standar (EAN-13 / Code 128B) agar tetap tajam saat dicetak pada printer stiker thermal maupun kertas label A4.
              </span>
            </div>
          </div>
        </div>
      </div>
      <CameraBarcodeScannerModal
        open={cameraScanOpen}
        onClose={() => setCameraScanOpen(false)}
        continuous={false}
        title="Scan Barcode Kemasan Pabrik"
        subtitle="Arahkan kamera HP ke barcode pada kemasan untuk mendaftarkan otomatis."
        onDetected={(code) => {
          setFactoryBarcodeDraft(code);
          setBarcodeSource('FACTORY');
          setSaveError(null);
          setSaveFeedback(`Kode "${code}" terbaca dari kamera. Klik "Simpan" untuk mendaftarkan.`);
          return `Terbaca: ${code}`;
        }}
      />
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
