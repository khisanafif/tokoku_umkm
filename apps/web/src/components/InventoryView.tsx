import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Building2,
  Camera,
  Download,
  Edit3,
  Loader2,
  MapPin,
  Package,
  Plus,
  Power,
  Search,
  SlidersHorizontal,
  Tag,
  Upload,
  X,
} from 'lucide-react';
import { ValuationMethod } from '@tokoku/shared/enums';
import { decAdd, decCompare, decMulInt, decSub, formatIDR, type DecimalStr } from '@tokoku/shared/decimal';
import type { BarcodeSourceType } from '@tokoku/shared/barcode';
import { ProductLabelModal } from './ProductLabelModal';
import { CameraBarcodeScannerModal } from './CameraBarcodeScannerModal';
import { compressImageFileToDataUrl } from '../lib/imageUpload';
import { useModalEscape } from '../lib/formatInput';
import { apiUrl } from '../lib/apiClient';
import { parseCsvLine, parseCsvNumber, stripUtf8Bom } from '../lib/csvImport';
import type {
  BranchItem,
  BranchStockItem,
  PoPaymentPolicy,
  ProductVariantItem,
  StockMovementItem,
} from '@tokoku/shared/types';

export interface ProductFormPayload {
  sku: string;
  productName: string;
  variantName: string;
  category: string;
  imageUrl?: string;
  basePrice: string;
  memberPrice: string;
  wholesalePrice: string;
  wholesaleMinQty: number;
  defaultCostPrice: string;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  accentHex: string;
  factoryBarcode?: string;
  isPreorder: boolean;
  preorderBatchCode?: string;
  preorderMaxQuota?: number;
  preorderMinDpPercent?: string;
  poPaymentPolicy?: PoPaymentPolicy;
  preorderEstShipDate?: string;
  initialStockByBranch?: Record<string, number>;
}

export interface BulkImportProductRow {
  sku?: string;
  productName: string;
  variantName?: string;
  category?: string;
  basePrice: string;
  memberPrice?: string;
  wholesalePrice?: string;
  wholesaleMinQty?: number;
  defaultCostPrice: string;
  weightGrams?: number;
  factoryBarcode?: string;
  initialStock?: number;
}

interface InventoryViewProps {
  branches: BranchItem[];
  selectedBranchId: string;
  storeName?: string;
  storeWhatsapp?: string;
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  movements: StockMovementItem[];
  canManageCatalog?: boolean;
  canManageStock?: boolean;
  canViewCost?: boolean;
  canTransferStock?: boolean;
  onAddBranch: (branch: Omit<BranchItem, 'id' | 'isActive'>) => Promise<void> | void;
  onUpdateBranch?: (
    branchId: string,
    patch: Partial<Omit<BranchItem, 'id'>>
  ) => Promise<void> | void;
  onCreateProduct?: (payload: ProductFormPayload) => Promise<void> | void;
  onUpdateProduct?: (
    variantId: string,
    patch: Partial<ProductVariantItem>
  ) => Promise<void> | void;
  onDeactivateProduct?: (variantId: string) => Promise<void> | void;
  onBulkImportProducts?: (
    rows: BulkImportProductRow[]
  ) => Promise<{ createdCount: number; skipped: Array<{ row: number; productName: string; reason: string }> }>;
  onUpdateStockMeta?: (payload: {
    branchId: string;
    variantId: string;
    reorderPoint?: number;
    binLocation?: string;
  }) => Promise<void>;
  onAdjustStock: (
    branchId: string,
    variantId: string,
    qtyDelta: number,
    unitCost: string,
    notes: string
  ) => Promise<void> | void;
  onTransferStock: (
    fromBranchId: string,
    toBranchId: string,
    variantId: string,
    qty: number
  ) => Promise<void> | void;
  onUpdateVariantBarcode?: (
    variantId: string,
    payload: {
      factoryBarcode?: string;
      barcode?: string;
      barcodeSource: BarcodeSourceType;
    }
  ) => Promise<void> | void;
}

const ACCENT_PRESETS = ['#0F766E', '#1E293B', '#334155', '#92400E', '#1D4ED8', '#7C2D12'];

export function InventoryView({
  branches,
  selectedBranchId,
  storeName = 'Tokoku',
  storeWhatsapp = '',
  variants,
  stocks,
  movements,
  canManageCatalog = true,
  canManageStock = true,
  canViewCost,
  canTransferStock,
  onAddBranch,
  onUpdateBranch,
  onCreateProduct,
  onUpdateProduct,
  onDeactivateProduct,
  onBulkImportProducts,
  onUpdateStockMeta,
  onAdjustStock,
  onTransferStock,
  onUpdateVariantBarcode,
}: InventoryViewProps) {
  const showCostInfo = canViewCost ?? canManageStock;
  const allowTransfer = canTransferStock ?? canManageCatalog;
  const [activeTab, setActiveTab] = useState<'STOCKS' | 'PRODUCTS' | 'BRANCHES'>('STOCKS');
  const [productSearch, setProductSearch] = useState('');
  const [productFilter, setProductFilter] = useState<'ALL' | 'READY' | 'PO' | 'INACTIVE'>('ALL');
  const [stockSearch, setStockSearch] = useState('');
  const [stockAlertFilter, setStockAlertFilter] = useState<'ALL' | 'LOW' | 'OUT'>('ALL');
  const [labelModalOpen, setLabelModalOpen] = useState(false);
  const [labelVariantId, setLabelVariantId] = useState<string | null>(null);
  const [labelBranchId, setLabelBranchId] = useState<string | null>(null);
  const [barcodeCameraOpen, setBarcodeCameraOpen] = useState(false);

  // CSV Bulk Import modal state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [csvImportText, setCsvImportText] = useState('');
  const [importBusy, setImportBusy] = useState(false);

  // Stock Meta (Reorder Point & Bin Location) modal state
  const [metaModalStock, setMetaModalStock] = useState<{
    branchId: string;
    variantId: string;
    productName: string;
    branchCode: string;
    reorderPoint: string;
    binLocation: string;
  } | null>(null);
  const [metaBusy, setMetaBusy] = useState(false);
  const adjustFormRef = useRef<HTMLFormElement | null>(null);

  // Product modal state (Create / Edit)
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
  const [pSku, setPSku] = useState('');
  const [pName, setPName] = useState('');
  const [pVariant, setPVariant] = useState('');
  const [pCategory, setPCategory] = useState('');
  const [pImageUrl, setPImageUrl] = useState('');
  const [pImagePreviewError, setPImagePreviewError] = useState(false);
  const [pBasePrice, setPBasePrice] = useState('');
  const [pMemberPrice, setPMemberPrice] = useState('');
  const [pWholesalePrice, setPWholesalePrice] = useState('');
  const [pWholesaleMin, setPWholesaleMin] = useState('');
  const [pCostPrice, setPCostPrice] = useState('');
  const [pWeight, setPWeight] = useState('');
  const [pFactoryBarcode, setPFactoryBarcode] = useState('');
  const [pAccent, setPAccent] = useState('#0F766E');
  const [pIsPreorder, setPIsPreorder] = useState(false);
  const [pPoBatch, setPPoBatch] = useState('');
  const [pPoQuota, setPPoQuota] = useState('');
  const [pPoPolicy, setPPoPolicy] = useState<'' | PoPaymentPolicy>('');
  const [pPoDpPercent, setPPoDpPercent] = useState('');
  const [pPoEstShip, setPPoEstShip] = useState('');
  const [pInitialStock, setPInitialStock] = useState<Record<string, string>>({});

  // Branch create / edit state
  const [showAddBranch, setShowAddBranch] = useState(false);
  const [editingBranchId, setEditingBranchId] = useState<string | null>(null);
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchPhone, setBranchPhone] = useState('');
  const [branchWa, setBranchWa] = useState(storeWhatsapp || '');
  const [branchHours, setBranchHours] = useState('09:00–21:00 WIB');
  const [branchLat, setBranchLat] = useState('-6.2000');
  const [branchLon, setBranchLon] = useState('106.8166');
  const [branchGeoBusy, setBranchGeoBusy] = useState(false);
  const [branchValuation, setBranchValuation] = useState<ValuationMethod>(
    ValuationMethod.FIFO
  );

  // Stock adjust form
  const [adjBranchId, setAdjBranchId] = useState(branches[0]?.id ?? '');
  const [adjVariantId, setAdjVariantId] = useState(variants[0]?.id ?? '');
  const [adjDelta, setAdjDelta] = useState('10');
  const [adjCost, setAdjCost] = useState(() =>
    variants[0] ? String(Math.round(Number(variants[0].defaultCostPrice) || 0)) : '0'
  );
  const [adjNotes, setAdjNotes] = useState('Restock pembelian supplier batch baru');

  // Stock transfer form
  const [trFromBranch, setTrFromBranch] = useState(branches[0]?.id ?? '');
  const [trToBranch, setTrToBranch] = useState(branches[1]?.id ?? branches[0]?.id ?? '');
  const [trVariantId, setTrVariantId] = useState(
    variants.find((v) => !v.isPreorder)?.id ?? variants[0]?.id ?? ''
  );
  const [trQty, setTrQty] = useState('2');

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useModalEscape(Boolean(metaModalStock), () => setMetaModalStock(null));
  useModalEscape(productModalOpen, () => setProductModalOpen(false));
  useModalEscape(importModalOpen, () => setImportModalOpen(false));

  // Keep stock adjust/transfer selectors synced whenever branches/variants change (e.g. after Clean-Start Reset)
  useEffect(() => {
    if (branches.length > 0) {
      if (!branches.some((b) => b.id === adjBranchId)) {
        setAdjBranchId(selectedBranchId !== 'ALL' ? selectedBranchId : branches[0].id);
      }
      if (!branches.some((b) => b.id === trFromBranch)) {
        setTrFromBranch(branches[0].id);
      }
      if (!branches.some((b) => b.id === trToBranch)) {
        setTrToBranch(branches[1]?.id ?? branches[0].id);
      }
    }
  }, [branches, selectedBranchId, adjBranchId, trFromBranch, trToBranch]);

  useEffect(() => {
    if (variants.length === 0) {
      if (adjVariantId) setAdjVariantId('');
      if (trVariantId) setTrVariantId('');
      return;
    }
    if (!variants.some((v) => v.id === adjVariantId)) {
      setAdjVariantId(variants[0].id);
    }
    const readyList = variants.filter((v) => !v.isPreorder);
    if (readyList.length === 0) {
      if (trVariantId) setTrVariantId('');
    } else if (!readyList.some((v) => v.id === trVariantId)) {
      setTrVariantId(readyList[0].id);
    }
  }, [variants, adjVariantId, trVariantId]);

  // Auto-populate unit HPP cost when selected branch/SKU changes
  useEffect(() => {
    const matchedStock = stocks.find(
      (s) => s.branchId === adjBranchId && s.variantId === adjVariantId
    );
    const matchedVariant = variants.find((v) => v.id === adjVariantId);
    const bestCost = matchedStock?.weightedAvgCost || matchedVariant?.defaultCostPrice;
    if (bestCost !== undefined) {
      setAdjCost(String(Math.round(Number(bestCost) || 0)));
    }
  }, [adjBranchId, adjVariantId, stocks, variants]);

  const visibleStocks = useMemo(() => {
    const filtered =
      selectedBranchId === 'ALL'
        ? stocks
        : stocks.filter((s) => s.branchId === selectedBranchId);
    const q = stockSearch.trim().toLowerCase();
    return filtered
      .map((s) => ({
        ...s,
        branch: branches.find((b) => b.id === s.branchId),
        variant: variants.find((v) => v.id === s.variantId),
      }))
      .filter((row) => {
        if (!row.variant || row.variant.isActive === false) return false;
        if (stockAlertFilter === 'OUT' && row.physicalQty > 0) return false;
        if (
          stockAlertFilter === 'LOW' &&
          !(row.reorderPoint > 0 && row.physicalQty <= row.reorderPoint)
        ) {
          return false;
        }
        if (!q) return true;
        return (
          row.variant.productName.toLowerCase().includes(q) ||
          row.variant.sku.toLowerCase().includes(q) ||
          row.binLocation.toLowerCase().includes(q) ||
          (row.branch?.code ?? '').toLowerCase().includes(q) ||
          (row.branch?.name ?? '').toLowerCase().includes(q)
        );
      });
  }, [stocks, selectedBranchId, branches, variants, stockSearch, stockAlertFilter]);

  const stockValuationSummary = useMemo(() => {
    const branchRows =
      selectedBranchId === 'ALL'
        ? stocks
        : stocks.filter((s) => s.branchId === selectedBranchId);
    let totalUnits = 0;
    let totalAssetValue: DecimalStr = '0.00';
    let lowCount = 0;
    let outCount = 0;
    for (const s of branchRows) {
      const v = variants.find((item) => item.id === s.variantId);
      if (!v || v.isActive === false || v.isPreorder) continue;
      totalUnits += Math.max(0, s.physicalQty);
      if (s.physicalQty > 0) {
        totalAssetValue = decAdd(
          totalAssetValue,
          decMulInt(s.weightedAvgCost || v.defaultCostPrice || '0.00', s.physicalQty)
        );
      }
      if (s.physicalQty <= 0) outCount += 1;
      else if (s.reorderPoint > 0 && s.physicalQty <= s.reorderPoint) lowCount += 1;
    }
    return { totalUnits, totalAssetValue, lowCount, outCount };
  }, [stocks, selectedBranchId, variants]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return variants.filter((v) => {
      if (productFilter === 'READY' && (v.isPreorder || v.isActive === false)) return false;
      if (productFilter === 'PO' && (!v.isPreorder || v.isActive === false)) return false;
      if (productFilter === 'INACTIVE' && v.isActive !== false) return false;
      if (q) {
        return (
          v.sku.toLowerCase().includes(q) ||
          v.productName.toLowerCase().includes(q) ||
          v.variantName.toLowerCase().includes(q) ||
          v.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [variants, productSearch, productFilter]);

  const openLabelModalFor = (variantId: string, branchId?: string) => {
    setLabelVariantId(variantId);
    setLabelBranchId(branchId ?? (selectedBranchId !== 'ALL' ? selectedBranchId : branches[0]?.id ?? null));
    setLabelModalOpen(true);
  };

  const labelModalBranch =
    branches.find((b) => b.id === labelBranchId) ??
    (selectedBranchId !== 'ALL' ? branches.find((b) => b.id === selectedBranchId) : undefined) ??
    branches[0];

  const openCreateProductModal = () => {
    setEditingVariantId(null);
    setPSku('');
    setPName('');
    setPVariant('');
    setPCategory('');
    setPImageUrl('');
    setPImagePreviewError(false);
    setPBasePrice('');
    setPMemberPrice('');
    setPWholesalePrice('');
    setPWholesaleMin('');
    setPCostPrice('');
    setPWeight('');
    setPFactoryBarcode('');
    setPAccent('#0F766E');
    setPIsPreorder(false);
    setPPoBatch('');
    setPPoQuota('');
    setPPoPolicy('');
    setPPoDpPercent('');
    setPPoEstShip('');
    const initMap: Record<string, string> = {};
    for (const b of branches) initMap[b.id] = '';
    setPInitialStock(initMap);
    setErrorMsg(null);
    setProductModalOpen(true);
  };

  const openEditProductModal = (v: ProductVariantItem) => {
    setEditingVariantId(v.id);
    setPSku(v.sku);
    setPName(v.productName);
    setPVariant(v.variantName);
    setPCategory(v.category);
    setPImageUrl(v.imageUrl ?? '');
    setPImagePreviewError(false);
    setPBasePrice(String(Math.round(Number(v.basePrice))));
    setPMemberPrice(String(Math.round(Number(v.memberPrice))));
    setPWholesalePrice(String(Math.round(Number(v.wholesalePrice))));
    setPWholesaleMin(String(v.wholesaleMinQty));
    setPCostPrice(String(Math.round(Number(v.defaultCostPrice))));
    setPWeight(String(v.weightGrams));
    setPFactoryBarcode(v.factoryBarcode ?? '');
    setPAccent(v.accentHex || '#0F766E');
    setPIsPreorder(v.isPreorder);
    setPPoBatch(v.preorderBatchCode ?? '');
    setPPoQuota(v.preorderMaxQuota ? String(v.preorderMaxQuota) : '');
    setPPoPolicy(v.poPaymentPolicy ?? '');
    setPPoDpPercent(v.preorderMinDpPercent ? String(Number(v.preorderMinDpPercent)) : '');
    setPPoEstShip(v.preorderEstShipDate ?? '');
    setErrorMsg(null);
    setProductModalOpen(true);
  };

  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const handleProductPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(true);
    setErrorMsg(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, { maxDimension: 640, quality: 0.78 });
      setPImageUrl(dataUrl);
      setPImagePreviewError(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memproses foto produk.');
    } finally {
      setUploadingPhoto(false);
      e.target.value = '';
    }
  };

  const handleProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);

    const baseNum = Number(pBasePrice);
    const memberNum = Number(pMemberPrice || pBasePrice);
    const wholesaleNum = Number(pWholesalePrice || pBasePrice);
    const costNum = Number(pCostPrice);
    const autoSku =
      pSku.trim().toUpperCase() ||
      `${(pName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PRD')}-${Date.now().toString().slice(-4)}`;
    if (pName.trim().length < 2 || Number.isNaN(baseNum) || baseNum <= 0) {
      setErrorMsg('Nama produk (minimal 2 karakter) dan harga jual eceran (> Rp 0) wajib diisi.');
      return;
    }
    if (
      Number.isNaN(memberNum) ||
      memberNum < 0 ||
      Number.isNaN(wholesaleNum) ||
      wholesaleNum < 0 ||
      Number.isNaN(costNum) ||
      costNum < 0
    ) {
      setErrorMsg('Harga member, grosir, dan HPP tidak boleh bernilai negatif.');
      return;
    }

    setBusy(true);
    try {
      if (editingVariantId && onUpdateProduct) {
        await onUpdateProduct(editingVariantId, {
          sku: autoSku,
          productName: pName.trim(),
          variantName: pVariant.trim() || 'Standar',
          category: pCategory.trim() || 'Umum',
          imageUrl: pImageUrl.trim(),
          basePrice: baseNum.toFixed(2),
          memberPrice: (Number.isNaN(memberNum) ? baseNum : memberNum).toFixed(2),
          wholesalePrice: (Number.isNaN(wholesaleNum) ? baseNum : wholesaleNum).toFixed(2),
          wholesaleMinQty: Math.max(1, parseInt(pWholesaleMin, 10) || 5),
          defaultCostPrice: (Number.isNaN(costNum) ? 0 : costNum).toFixed(2),
          weightGrams: Math.max(1, parseInt(pWeight, 10) || 500),
          factoryBarcode: pFactoryBarcode.trim(),
          accentHex: pAccent,
          isPreorder: pIsPreorder,
          preorderBatchCode: pIsPreorder ? pPoBatch.trim() : '',
          preorderMaxQuota: pIsPreorder ? Math.max(1, parseInt(pPoQuota, 10) || 20) : undefined,
          poPaymentPolicy: pIsPreorder ? (pPoPolicy as PoPaymentPolicy) : ('' as unknown as PoPaymentPolicy),
          preorderMinDpPercent: pIsPreorder
            ? Math.min(99, Math.max(1, Number(pPoDpPercent) || 30)).toFixed(2)
            : undefined,
          preorderEstShipDate: pIsPreorder ? pPoEstShip.trim() : '',
        });
        setFeedback(`Produk ${pName.trim()} (${autoSku}) berhasil diperbarui.`);
      } else if (onCreateProduct) {
        const initStockByBranch: Record<string, number> = {};
        if (!pIsPreorder) {
          for (const b of branches) {
            initStockByBranch[b.id] = Math.max(0, parseInt(pInitialStock[b.id] ?? '0', 10) || 0);
          }
        }
        await onCreateProduct({
          sku: autoSku,
          productName: pName.trim(),
          variantName: pVariant.trim() || 'Standar',
          category: pCategory.trim() || 'Umum',
          imageUrl: pImageUrl.trim() || undefined,
          basePrice: baseNum.toFixed(2),
          memberPrice: (Number.isNaN(memberNum) ? baseNum : memberNum).toFixed(2),
          wholesalePrice: (Number.isNaN(wholesaleNum) ? baseNum : wholesaleNum).toFixed(2),
          wholesaleMinQty: Math.max(1, parseInt(pWholesaleMin, 10) || 5),
          defaultCostPrice: (Number.isNaN(costNum) ? 0 : costNum).toFixed(2),
          weightGrams: Math.max(1, parseInt(pWeight, 10) || 500),
          lengthCm: 15,
          widthCm: 15,
          heightCm: 15,
          accentHex: pAccent,
          factoryBarcode: pFactoryBarcode.trim() || undefined,
          isPreorder: pIsPreorder,
          preorderBatchCode: pIsPreorder ? pPoBatch.trim() || undefined : undefined,
          preorderMaxQuota: pIsPreorder ? Math.max(1, parseInt(pPoQuota, 10) || 20) : undefined,
          poPaymentPolicy: pIsPreorder && pPoPolicy ? pPoPolicy : undefined,
          preorderMinDpPercent: pIsPreorder
            ? Math.min(99, Math.max(1, Number(pPoDpPercent) || 30)).toFixed(2)
            : undefined,
          preorderEstShipDate: pIsPreorder ? pPoEstShip.trim() || undefined : undefined,
          initialStockByBranch: initStockByBranch,
        });
        setFeedback(
          `Produk baru ${pName.trim()} (${autoSku}) berhasil dibuat beserta pool stok di ${branches.length} cabang.`
        );
      }
      setProductModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan produk.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleProductActive = async (v: ProductVariantItem) => {
    setErrorMsg(null);
    setFeedback(null);
    setBusy(true);
    try {
      if (v.isActive === false) {
        if (onUpdateProduct) {
          await onUpdateProduct(v.id, { isActive: true });
          setFeedback(`Produk ${v.productName} diaktifkan kembali.`);
        }
      } else if (onDeactivateProduct) {
        await onDeactivateProduct(v.id);
        setFeedback(`Produk ${v.productName} dinonaktifkan dari katalog & POS.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengubah status produk.');
    } finally {
      setBusy(false);
    }
  };

  const openCreateBranchForm = () => {
    setEditingBranchId(null);
    setBranchCode('');
    setBranchName('');
    setBranchCity('');
    setBranchAddress('');
    setBranchPhone('');
    setBranchWa(storeWhatsapp || '');
    setBranchHours('09:00–21:00 WIB');
    setBranchLat('-6.2000');
    setBranchLon('106.8166');
    setBranchValuation(ValuationMethod.FIFO);
    setShowAddBranch(true);
    setActiveTab('BRANCHES');
  };

  const openEditBranchForm = (b: BranchItem) => {
    setEditingBranchId(b.id);
    setBranchCode(b.code);
    setBranchName(b.name);
    setBranchCity(b.city);
    setBranchAddress(b.address);
    setBranchPhone(b.phone);
    setBranchWa(b.whatsappOfficialNo);
    setBranchHours(b.operatingHours);
    setBranchLat(String(b.latitude));
    setBranchLon(String(b.longitude));
    setBranchValuation(b.valuationMethod);
    setShowAddBranch(true);
    setActiveTab('BRANCHES');
  };

  const handleAutoLocateBranchCoords = async () => {
    const query = [branchAddress.trim(), branchCity.trim()].filter(Boolean).join(', ');
    if (query.length < 3) {
      setErrorMsg('Isi alamat atau kota cabang terlebih dahulu untuk mendeteksi koordinat.');
      return;
    }
    setBranchGeoBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/geo/estimate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: query, cityHint: branchCity.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Koordinat alamat cabang tidak ditemukan.');
      }
      if (typeof data.latitude === 'number' && typeof data.longitude === 'number') {
        setBranchLat(data.latitude.toFixed(6));
        setBranchLon(data.longitude.toFixed(6));
        setFeedback(`Koordinat cabang ditemukan: ${data.matchedAddress || query}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mendeteksi koordinat cabang.');
    } finally {
      setBranchGeoBusy(false);
    }
  };

  const handleBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    if (branchCode.trim().length < 2 || branchName.trim().length < 2 || branchCity.trim().length < 2) {
      setErrorMsg('Kode, nama cabang, dan kota wajib diisi (minimal 2 karakter).');
      return;
    }
    const cleanCode = branchCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (cleanCode.length < 2) {
      setErrorMsg('Kode cabang minimal 2 karakter huruf/angka.');
      return;
    }
    const parsedLat = Number(branchLat.trim().replace(',', '.'));
    const parsedLon = Number(branchLon.trim().replace(',', '.'));
    if (
      !Number.isFinite(parsedLat) ||
      parsedLat < -90 ||
      parsedLat > 90 ||
      !Number.isFinite(parsedLon) ||
      parsedLon < -180 ||
      parsedLon > 180
    ) {
      setErrorMsg('Koordinat Latitude (-90 s.d. 90) atau Longitude (-180 s.d. 180) tidak valid.');
      return;
    }
    setBusy(true);
    try {
      if (editingBranchId && onUpdateBranch) {
        await onUpdateBranch(editingBranchId, {
          code: cleanCode,
          name: branchName.trim(),
          city: branchCity.trim(),
          address: branchAddress.trim() || `Alamat ${branchCity}`,
          phone: branchPhone.trim() || storeWhatsapp || '',
          whatsappOfficialNo: branchWa.trim() || storeWhatsapp || '',
          operatingHours: branchHours.trim() || '09:00–21:00 WIB',
          latitude: parsedLat,
          longitude: parsedLon,
          valuationMethod: branchValuation,
        });
        setFeedback(`Data cabang "${branchName.trim()}" (${cleanCode}) berhasil diperbarui.`);
      } else {
        const tabName = `Stok_Cabang_${cleanCode.replace(/-/g, '')}`;
        await onAddBranch({
          code: cleanCode,
          name: branchName.trim(),
          city: branchCity.trim(),
          address: branchAddress.trim() || `Alamat ${branchCity}`,
          phone: branchPhone.trim() || storeWhatsapp || '',
          whatsappOfficialNo: branchWa.trim() || storeWhatsapp || '',
          latitude: parsedLat,
          longitude: parsedLon,
          valuationMethod: branchValuation,
          googleSheetTabName: tabName,
          operatingHours: branchHours.trim() || '09:00–21:00 WIB',
        });
        setFeedback(
          `Cabang baru "${branchName.trim()}" (${cleanCode}) berhasil ditambahkan beserta pool stok (${variants.length} SKU).`
        );
      }
      setShowAddBranch(false);
      setEditingBranchId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan data cabang.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBranchActive = async (b: BranchItem) => {
    if (!onUpdateBranch) return;
    setErrorMsg(null);
    setFeedback(null);
    setBusy(true);
    try {
      await onUpdateBranch(b.id, { isActive: !b.isActive });
      setFeedback(`Cabang ${b.name} diubah menjadi ${!b.isActive ? 'Aktif' : 'Nonaktif'}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengubah status cabang.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportProductsCsv = () => {
    const headers = [
      'SKU',
      'NamaProduk',
      'Varian',
      'Kategori',
      'HargaEceran',
      'HargaMember',
      'HargaGrosir',
      'MinGrosir',
      'HPP',
      'BeratGram',
      'BarcodePabrik',
      'StokAwal',
    ];
    const esc = (v: string | number) => {
      const s = String(v ?? '');
      const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
      return safe.includes(',') || safe.includes('"') || safe.includes('\n')
        ? `"${safe.replace(/"/g, '""')}"`
        : safe;
    };
    const primaryBranchId =
      selectedBranchId !== 'ALL' ? selectedBranchId : branches[0]?.id ?? '';
    const lines = [
      headers.join(','),
      ...variants.map((v) => {
        const st = stocks.find((s) => s.branchId === primaryBranchId && s.variantId === v.id);
        return [
          v.sku,
          v.productName,
          v.variantName,
          v.category,
          Math.round(Number(v.basePrice)),
          Math.round(Number(v.memberPrice)),
          Math.round(Number(v.wholesalePrice)),
          v.wholesaleMinQty,
          Math.round(Number(v.defaultCostPrice)),
          v.weightGrams,
          v.factoryBarcode ?? '',
          st?.physicalQty ?? 0,
        ]
          .map(esc)
          .join(',');
      }),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `katalog-produk-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadCsvTemplate = () => {
    const sample = [
      'SKU,NamaProduk,Varian,Kategori,HargaEceran,HargaMember,HargaGrosir,MinGrosir,HPP,BeratGram,BarcodePabrik,StokAwal',
      'KRP-BLD-250,Keripik Singkong Balado,250g,Makanan Ringan,18000,16500,15000,10,11000,250,8991234560012,50',
      'SMB-TERI-150,Sambal Teri Medan,150g Pedas,Sambal & Bumbu,28000,26000,24000,6,17500,180,,30',
    ].join('\n');
    const blob = new Blob([`\uFEFF${sample}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'template-impor-produk-umkm.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleBulkImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onBulkImportProducts) return;
    setErrorMsg(null);
    setFeedback(null);
    const rawLines = stripUtf8Bom(csvImportText)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) {
      setErrorMsg('Tempel atau unggah isi file CSV terlebih dahulu.');
      return;
    }

    const startIdx = rawLines[0].toLowerCase().includes('namaproduk') || rawLines[0].toLowerCase().includes('hargaeceran') ? 1 : 0;
    const rows: BulkImportProductRow[] = [];
    for (let i = startIdx; i < rawLines.length; i += 1) {
      const cols = parseCsvLine(rawLines[i]);
      const [sku, productName, variantName, category, baseRaw, memberRaw, wsRaw, wsMinRaw, hppRaw, weightRaw, barcodeRaw, stockRaw] = cols;
      if (!productName || productName.trim().length < 2) continue;
      const baseNum = Math.max(0, parseCsvNumber(baseRaw, 0));
      const memberNum = Math.max(0, parseCsvNumber(memberRaw, baseNum));
      const wsNum = Math.max(0, parseCsvNumber(wsRaw, baseNum));
      const hppNum = Math.max(0, parseCsvNumber(hppRaw, 0));
      rows.push({
        sku: sku || undefined,
        productName: productName.trim(),
        variantName: variantName || 'Standar',
        category: category || 'Umum',
        basePrice: baseNum.toFixed(2),
        memberPrice: memberNum.toFixed(2),
        wholesalePrice: wsNum.toFixed(2),
        wholesaleMinQty: Math.max(1, Math.trunc(parseCsvNumber(wsMinRaw, 5)) || 5),
        defaultCostPrice: hppNum.toFixed(2),
        weightGrams: Math.max(1, Math.trunc(parseCsvNumber(weightRaw, 500)) || 500),
        factoryBarcode: barcodeRaw || undefined,
        initialStock: Math.max(0, Math.trunc(parseCsvNumber(stockRaw, 0)) || 0),
      });
    }

    if (rows.length === 0) {
      setErrorMsg('Tidak ada baris produk valid (nama minimal 2 karakter) yang dapat diimpor dari CSV.');
      return;
    }
    if (rows.length > 300) {
      setErrorMsg('Maksimal 300 baris produk per sekali impor CSV. Pecah file menjadi beberapa bagian.');
      return;
    }

    setImportBusy(true);
    try {
      const res = await onBulkImportProducts(rows);
      setImportModalOpen(false);
      setCsvImportText('');
      setFeedback(
        `Impor CSV selesai: ${res.createdCount} produk berhasil ditambahkan${res.skipped.length > 0 ? `, ${res.skipped.length} baris dilewati (${res.skipped[0]?.reason ?? ''})` : ''}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal mengimpor CSV.');
    } finally {
      setImportBusy(false);
    }
  };

  const handleSaveStockMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!metaModalStock || !onUpdateStockMeta) return;
    const minQty = Math.max(0, parseInt(metaModalStock.reorderPoint, 10) || 0);
    setMetaBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await onUpdateStockMeta({
        branchId: metaModalStock.branchId,
        variantId: metaModalStock.variantId,
        reorderPoint: minQty,
        binLocation: metaModalStock.binLocation.trim() || undefined,
      });
      setFeedback(
        `Aturan stok ${metaModalStock.productName} (${metaModalStock.branchCode}) diperbarui: Batas min ${minQty} pcs, Rak ${metaModalStock.binLocation.trim()}.`
      );
      setMetaModalStock(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal memperbarui aturan stok.');
    } finally {
      setMetaBusy(false);
    }
  };

  const handleQuickRestockRow = (branchId: string, variantId: string, unitCost: string) => {
    setAdjBranchId(branchId);
    setAdjVariantId(variantId);
    setAdjDelta('10');
    setAdjCost(String(Math.round(Number(unitCost) || 0)));
    setAdjNotes('Restock cepat dari tabel stok');
    adjustFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    const effectiveBranchId =
      selectedBranchId !== 'ALL' && !canManageCatalog ? selectedBranchId : adjBranchId;
    if (!effectiveBranchId || !adjVariantId) {
      setErrorMsg('Pilih cabang dan produk yang akan disesuaikan stoknya terlebih dahulu.');
      return;
    }
    const delta = parseInt(adjDelta, 10);
    const costNum = showCostInfo ? Number(adjCost || '0') : 0;
    if (Number.isNaN(delta) || delta === 0) {
      setErrorMsg('Perubahan qty harus berupa angka bulat bukan nol.');
      return;
    }
    if (showCostInfo && (Number.isNaN(costNum) || costNum < 0)) {
      setErrorMsg('HPP per unit tidak boleh bernilai negatif.');
      return;
    }
    setBusy(true);
    try {
      await onAdjustStock(
        effectiveBranchId,
        adjVariantId,
        delta,
        costNum.toFixed(2),
        adjNotes.trim() || 'Penyesuaian stok'
      );
      setFeedback(
        showCostInfo
          ? `Penyesuaian stok (${delta > 0 ? `+${delta}` : delta} pcs) berhasil dicatat ke mutasi & jurnal akuntansi.`
          : `Stok berhasil diperbarui (${delta > 0 ? `+${delta}` : delta} pcs) dan tercatat di riwayat mutasi cabang.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Gagal menyimpan penyesuaian stok.');
    } finally {
      setBusy(false);
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    if (branches.length < 2) {
      setErrorMsg('Minimal perlu 2 cabang untuk melakukan transfer stok antar-cabang.');
      return;
    }
    if (!trFromBranch || !trToBranch || !trVariantId) {
      setErrorMsg('Pilih cabang asal, cabang tujuan, dan SKU yang akan dipindahkan.');
      return;
    }
    const qty = parseInt(trQty, 10);
    if (trFromBranch === trToBranch) {
      setErrorMsg('Cabang asal dan cabang tujuan mutasi harus berbeda.');
      return;
    }
    if (Number.isNaN(qty) || qty <= 0) {
      setErrorMsg('Jumlah mutasi harus lebih dari 0.');
      return;
    }
    setBusy(true);
    try {
      await onTransferStock(trFromBranch, trToBranch, trVariantId, qty);
      setFeedback(
        `Mutasi antar-cabang sebanyak ${qty} pcs berhasil dieksekusi (TRANSFER_OUT & TRANSFER_IN tercatat).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Mutasi antar-cabang ditolak.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            {canManageCatalog
              ? 'Produk, Stok & Cabang Multi-Gudang'
              : canManageStock
                ? 'Tambah & Kelola Stok Cabang (Restocker)'
                : 'Ketersediaan Stok & Katalog Cabang'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {canManageCatalog
              ? 'Kelola katalog SKU & Pre-Order, opname FIFO/Weighted Average, mutasi antar-cabang, dan profil cabang.'
              : canManageStock
                ? 'Tambah barang masuk, catat stok opname, atur lokasi rak & batas stok minimum, serta cetak stiker barcode cabang.'
                : 'Pantau ketersediaan stok siap jual, harga eceran/member/grosir, dan lokasi cabang aktif (read-only).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <div className="inline-flex items-center p-1 bg-slate-100 border border-slate-200/80 rounded-xl max-w-full overflow-x-auto">
            {(
              [
                { id: 'STOCKS', label: canManageStock ? 'Stok & Mutasi' : 'Ketersediaan Stok' },
                { id: 'PRODUCTS', label: `Produk (${variants.length})` },
                { id: 'BRANCHES', label: `Cabang (${branches.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {canManageCatalog && onCreateProduct && (
            <button
              type="button"
              onClick={openCreateProductModal}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-800 hover:to-emerald-800 rounded-xl whitespace-nowrap shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              Tambah Produk
            </button>
          )}
          {canManageCatalog && onBulkImportProducts && (
            <button
              type="button"
              onClick={() => setImportModalOpen(true)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-semibold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-xl whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              Impor CSV
            </button>
          )}
          {canManageStock && variants.length > 0 && (
            <button
              type="button"
              onClick={handleExportProductsCsv}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Ekspor CSV
            </button>
          )}
          {canManageCatalog && (
            <button
              type="button"
              onClick={openCreateBranchForm}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl whitespace-nowrap"
            >
              <Building2 className="w-3.5 h-3.5" />
              Tambah Cabang
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="bg-teal-50 border border-teal-200 rounded-lg p-3.5 text-sm text-teal-900">
          {feedback}
        </div>
      )}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {/* TAB 1: PRODUK & SKU CRUD */}
      {activeTab === 'PRODUCTS' && (
        <div className="bg-white border border-slate-200/85 rounded-2xl overflow-hidden shadow-2xs">
          <div className="px-4 sm:px-5 py-4 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <label htmlFor="admin-product-search" className="sr-only">
                Cari SKU atau nama produk
              </label>
              <input
                id="admin-product-search"
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Cari SKU, nama produk, atau kategori..."
                className="w-full pl-9 pr-3 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            <div className="inline-flex items-center p-1 bg-slate-100 rounded-xl max-w-full overflow-x-auto">
              {(
                [
                  { id: 'ALL', label: 'Semua' },
                  { id: 'READY', label: 'Ready-Stock' },
                  { id: 'PO', label: 'Pre-Order' },
                  ...(canManageCatalog ? [{ id: 'INACTIVE', label: 'Nonaktif' }] : []),
                ] as Array<{ id: 'ALL' | 'READY' | 'PO' | 'INACTIVE'; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setProductFilter(f.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                    productFilter === f.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="text-left font-medium px-5 py-2.5">SKU &amp; Produk</th>
                  <th className="text-left font-medium px-3 py-2.5">Kategori / Jenis</th>
                  <th className="text-right font-medium px-3 py-2.5">Eceran</th>
                  <th className="text-right font-medium px-3 py-2.5">Member / Grosir</th>
                  {showCostInfo && (
                    <th className="text-right font-medium px-3 py-2.5">HPP Default</th>
                  )}
                  <th className="text-left font-medium px-3 py-2.5">Status</th>
                  {(canManageStock || canManageCatalog) && (
                    <th className="text-right font-medium px-5 py-2.5">Aksi</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProducts.length === 0 ? (
                  <tr>
                    <td
                      colSpan={showCostInfo ? 7 : canManageStock || canManageCatalog ? 6 : 5}
                      className="px-5 py-8 text-center text-sm text-slate-500"
                    >
                      Tidak ada produk yang cocok dengan filter saat ini.
                    </td>
                  </tr>
                ) : (
                  filteredProducts.map((v) => (
                    <tr key={v.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{v.productName}</div>
                        <div className="text-xs text-slate-500 font-mono">
                          {v.sku} · {v.variantName}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-600">
                        <div>{v.category}</div>
                        <div className="text-slate-500">
                          {v.isPreorder
                            ? `Pre-Order (Kuota ${v.preorderReservedQty ?? 0}/${v.preorderMaxQuota ?? 0})`
                            : 'Ready-Stock'}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatIDR(v.basePrice)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-xs text-slate-600">
                        <div>{formatIDR(v.memberPrice)}</div>
                        <div>
                          {formatIDR(v.wholesalePrice)} (≥{v.wholesaleMinQty})
                        </div>
                      </td>
                      {showCostInfo && (() => {
                        const unitProfit = decSub(v.basePrice, v.defaultCostPrice);
                        const baseNum = Number(v.basePrice);
                        const marginPct =
                          baseNum > 0 ? Math.round((Number(unitProfit) / baseNum) * 1000) / 10 : 0;
                        return (
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            <div className="text-slate-700">{formatIDR(v.defaultCostPrice)}</div>
                            <div
                              className={`text-[11px] font-medium ${
                                decCompare(unitProfit, '0.00') <= 0
                                  ? 'text-rose-700'
                                  : marginPct >= 25
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                              }`}
                            >
                              Untung {formatIDR(unitProfit)} ({marginPct}%)
                            </div>
                          </td>
                        );
                      })()}
                      <td className="px-3 py-3 text-xs font-medium">
                        {v.isActive === false ? (
                          <span className="text-red-700">Nonaktif</span>
                        ) : (
                          <span className="text-teal-800">Aktif</span>
                        )}
                      </td>
                      {(canManageStock || canManageCatalog) && (
                        <td className="px-5 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {canManageStock && (
                              <button
                                type="button"
                                onClick={() => openLabelModalFor(v.id)}
                                aria-label={`Cetak label ${v.productName}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded whitespace-nowrap"
                              >
                                <Tag className="w-3 h-3" />
                                Cetak Label
                              </button>
                            )}
                            {canManageCatalog && onUpdateProduct && (
                              <button
                                type="button"
                                onClick={() => openEditProductModal(v)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                            )}
                            {canManageCatalog && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleProductActive(v)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
                              >
                                <Power className="w-3 h-3" />
                                {v.isActive === false ? 'Aktifkan' : 'Nonaktifkan'}
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: CABANG CRUD */}
      {activeTab === 'BRANCHES' && (
        <div className="space-y-5">
          {showAddBranch && (
            <form
              onSubmit={handleBranchSubmit}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-teal-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    {editingBranchId ? 'Edit Profil Cabang' : 'Tambah Cabang Baru'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowAddBranch(false);
                    setEditingBranchId(null);
                  }}
                  aria-label="Tutup form cabang"
                  className="p-1 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div>
                  <label htmlFor="br-code" className="block text-xs font-medium text-slate-700 mb-1">
                    Kode Cabang
                  </label>
                  <input
                    id="br-code"
                    type="text"
                    required
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value)}
                    placeholder="MDN-04"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="br-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Cabang
                  </label>
                  <input
                    id="br-name"
                    type="text"
                    required
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    placeholder="Cabang Medan Kesawan"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="br-city" className="block text-xs font-medium text-slate-700 mb-1">
                    Kota
                  </label>
                  <input
                    id="br-city"
                    type="text"
                    required
                    value={branchCity}
                    onChange={(e) => setBranchCity(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="br-valuation" className="block text-xs font-medium text-slate-700 mb-1">
                    Metode Valuasi HPP
                  </label>
                  <select
                    id="br-valuation"
                    value={branchValuation}
                    onChange={(e) => setBranchValuation(e.target.value as ValuationMethod)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
                  >
                    <option value={ValuationMethod.FIFO}>FIFO (First-In First-Out)</option>
                    <option value={ValuationMethod.WEIGHTED_AVERAGE}>Weighted Average</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor="br-address" className="block text-xs font-medium text-slate-700">
                      Alamat Lengkap
                    </label>
                    <button
                      type="button"
                      disabled={branchGeoBusy}
                      onClick={() => void handleAutoLocateBranchCoords()}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded disabled:opacity-50"
                    >
                      {branchGeoBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <MapPin className="w-3 h-3" />
                      )}
                      {branchGeoBusy ? 'Mencari...' : 'Deteksi Koordinat Otomatis'}
                    </button>
                  </div>
                  <input
                    id="br-address"
                    type="text"
                    value={branchAddress}
                    onChange={(e) => setBranchAddress(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="br-wa" className="block text-xs font-medium text-slate-700 mb-1">
                    WA Resmi Cabang
                  </label>
                  <input
                    id="br-wa"
                    type="text"
                    value={branchWa}
                    onChange={(e) => setBranchWa(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="br-hours" className="block text-xs font-medium text-slate-700 mb-1">
                    Jam Operasional
                  </label>
                  <input
                    id="br-hours"
                    type="text"
                    value={branchHours}
                    onChange={(e) => setBranchHours(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="br-phone" className="block text-xs font-medium text-slate-700 mb-1">
                    Telepon
                  </label>
                  <input
                    id="br-phone"
                    type="text"
                    value={branchPhone}
                    onChange={(e) => setBranchPhone(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="br-lat" className="block text-xs font-medium text-slate-700 mb-1">
                    Latitude (Ongkir)
                  </label>
                  <input
                    id="br-lat"
                    type="text"
                    value={branchLat}
                    onChange={(e) => setBranchLat(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="br-lon" className="block text-xs font-medium text-slate-700 mb-1">
                    Longitude (Ongkir)
                  </label>
                  <input
                    id="br-lon"
                    type="text"
                    value={branchLon}
                    onChange={(e) => setBranchLon(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddBranch(false);
                    setEditingBranchId(null);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {editingBranchId ? 'Simpan Perubahan Cabang' : 'Simpan Cabang & Buat Pool Stok'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {branches.map((b) => (
              <div
                key={b.id}
                className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-500 font-mono">
                    <span>
                      {b.code} · {b.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                    {showCostInfo && <span>HPP: {b.valuationMethod}</span>}
                  </div>
                  <div className="text-base font-semibold text-slate-900">{b.name}</div>
                  <div className="text-xs text-slate-600">{b.address}</div>
                  <div className="text-xs text-slate-500 font-mono">
                    WA: {b.whatsappOfficialNo} · {b.operatingHours}
                  </div>
                  <div className="text-xs text-slate-500 font-mono">
                    Tab Sheets: {b.googleSheetTabName}
                  </div>
                </div>

                {canManageCatalog && onUpdateBranch && (
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => openEditBranchForm(b)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                    >
                      <Edit3 className="w-3 h-3" />
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleToggleBranchActive(b)}
                      className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
                    >
                      {b.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: STOK & MUTASI */}
      {activeTab === 'STOCKS' && (
        <div className="space-y-6">
          {/* Inventory Valuation & Alert KPI Strip */}
          <div className={`grid grid-cols-2 ${showCostInfo ? 'lg:grid-cols-4' : 'sm:grid-cols-3'} gap-3`}>
            <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
              <div className="text-[11px] font-semibold text-slate-500">Total Unit Ready-Stock</div>
              <div className="text-lg font-bold font-mono text-slate-900 mt-0.5 tabular-nums">
                {stockValuationSummary.totalUnits.toLocaleString('id-ID')} pcs
              </div>
            </div>
            {showCostInfo && (
              <div className="bg-white border border-slate-200/85 rounded-2xl p-3.5 shadow-2xs">
                <div className="text-[11px] font-semibold text-slate-500">Valuasi Modal Persediaan</div>
                <div className="text-lg font-bold font-mono text-teal-800 mt-0.5 tabular-nums">
                  {formatIDR(stockValuationSummary.totalAssetValue)}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => setStockAlertFilter((prev) => (prev === 'LOW' ? 'ALL' : 'LOW'))}
              className={`text-left border rounded-2xl p-3.5 shadow-2xs transition-colors ${
                stockAlertFilter === 'LOW'
                  ? 'bg-amber-50 border-amber-300'
                  : 'bg-white border-slate-200/85 hover:bg-amber-50/40'
              }`}
            >
              <div className="text-[11px] font-semibold text-amber-800">Stok Menipis</div>
              <div className="text-lg font-bold font-mono text-amber-700 mt-0.5 tabular-nums">
                {stockValuationSummary.lowCount} SKU
              </div>
            </button>
            <button
              type="button"
              onClick={() => setStockAlertFilter((prev) => (prev === 'OUT' ? 'ALL' : 'OUT'))}
              className={`text-left border rounded-2xl p-3.5 shadow-2xs transition-colors ${
                stockAlertFilter === 'OUT'
                  ? 'bg-rose-50 border-rose-300'
                  : 'bg-white border-slate-200/85 hover:bg-rose-50/40'
              }`}
            >
              <div className="text-[11px] font-semibold text-rose-800">Stok Habis (0)</div>
              <div className="text-lg font-bold font-mono text-rose-700 mt-0.5 tabular-nums">
                {stockValuationSummary.outCount} SKU
              </div>
            </button>
          </div>

          {/* Adjust (+ Transfer for Admin) Panels */}
          {canManageStock && (
          <div className={`grid grid-cols-1 ${allowTransfer ? 'lg:grid-cols-2' : ''} gap-5`}>
            <form
              ref={adjustFormRef}
              onSubmit={handleAdjustSubmit}
              className="bg-white border border-slate-200/85 rounded-2xl p-5 space-y-3.5 shadow-2xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-teal-700" />
                  <h2 className="text-sm font-bold text-slate-900">
                    {showCostInfo
                      ? 'Barang Masuk / Opname Stok (Update HPP & GL Otomatis)'
                      : 'Tambah Stok Masuk / Catat Opname Cabang'}
                  </h2>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="adj-branch" className="block text-xs font-medium text-slate-600 mb-1">
                    Cabang
                  </label>
                  <select
                    id="adj-branch"
                    value={selectedBranchId !== 'ALL' && !canManageCatalog ? selectedBranchId : adjBranchId}
                    disabled={selectedBranchId !== 'ALL' && !canManageCatalog}
                    onChange={(e) => setAdjBranchId(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white disabled:bg-slate-100"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="adj-sku" className="block text-xs font-medium text-slate-600 mb-1">
                    Produk / SKU
                  </label>
                  <select
                    id="adj-sku"
                    value={adjVariantId}
                    onChange={(e) => setAdjVariantId(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl bg-white"
                  >
                    {variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.sku} — {v.productName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="adj-delta" className="block text-xs font-medium text-slate-600 mb-1">
                    Jumlah Tambah / Kurang (+/-)
                  </label>
                  <input
                    id="adj-delta"
                    type="number"
                    value={adjDelta}
                    onChange={(e) => setAdjDelta(e.target.value)}
                    className="w-full min-h-[38px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                {showCostInfo && (
                  <div>
                    <label htmlFor="adj-cost" className="block text-xs font-medium text-slate-600 mb-1">
                      HPP Unit (Rp)
                    </label>
                    <input
                      id="adj-cost"
                      type="number"
                      value={adjCost}
                      onChange={(e) => setAdjCost(e.target.value)}
                      className="w-full min-h-[38px] px-2.5 py-1.5 text-xs border border-slate-300 rounded-xl font-mono"
                    />
                  </div>
                )}
              </div>
              <div>
                <label htmlFor="adj-notes" className="block text-xs font-medium text-slate-600 mb-1">
                  Catatan Barang Masuk / Opname
                </label>
                <input
                  id="adj-notes"
                  type="text"
                  value={adjNotes}
                  onChange={(e) => setAdjNotes(e.target.value)}
                  placeholder="Contoh: Restock dari supplier / opname gudang pagi"
                  className="w-full min-h-[38px] px-3 py-1.5 text-xs border border-slate-300 rounded-xl"
                />
              </div>
              <button
                type="submit"
                disabled={busy || !adjBranchId || !adjVariantId}
                className="min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-800 hover:to-emerald-800 disabled:opacity-60 rounded-xl shadow-xs"
              >
                Simpan Penambahan / Penyesuaian Stok
              </button>
            </form>

            {allowTransfer && (
            <form
              onSubmit={handleTransferSubmit}
              className="bg-white border border-slate-200/85 rounded-2xl p-5 space-y-3.5 shadow-2xs"
            >
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-slate-700" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Mutasi / Transfer Stok Antar-Cabang
                </h2>
              </div>
              {branches.length < 2 && (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                  Toko Anda saat ini memiliki 1 cabang. Tambahkan cabang kedua di tab <strong>Cabang</strong> untuk memindahkan stok antar cabang.
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="tr-from" className="block text-xs text-slate-600 mb-1">
                    Dari Cabang
                  </label>
                  <select
                    id="tr-from"
                    value={trFromBranch}
                    onChange={(e) => setTrFromBranch(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="tr-to" className="block text-xs text-slate-600 mb-1">
                    Ke Cabang
                  </label>
                  <select
                    id="tr-to"
                    value={trToBranch}
                    onChange={(e) => setTrToBranch(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="tr-sku" className="block text-xs text-slate-600 mb-1">
                    SKU Dipindahkan
                  </label>
                  <select
                    id="tr-sku"
                    value={trVariantId}
                    onChange={(e) => setTrVariantId(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    {variants
                      .filter((v) => !v.isPreorder)
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.sku} — {v.productName}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="tr-qty" className="block text-xs text-slate-600 mb-1">
                    Jumlah Unit
                  </label>
                  <input
                    id="tr-qty"
                    type="number"
                    min="1"
                    value={trQty}
                    onChange={(e) => setTrQty(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy || branches.length < 2 || !trVariantId}
                className="min-h-[40px] px-4 py-2 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-xl"
              >
                Eksekusi Mutasi Antar-Cabang
              </button>
            </form>
            )}
          </div>
          )}

          {/* Branch Stocks Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {canManageStock
                    ? 'Pool Stok Cabang & Alert Stok Minimum'
                    : 'Ketersediaan Stok Cabang (Read-Only)'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Menampilkan {visibleStocks.length} baris stok aktif
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={stockSearch}
                    onChange={(e) => setStockSearch(e.target.value)}
                    placeholder="Cari SKU, produk, rak..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-full sm:w-52"
                  />
                </div>
                <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md">
                  {(
                    [
                      { id: 'ALL', label: 'Semua' },
                      { id: 'LOW', label: 'Menipis' },
                      { id: 'OUT', label: 'Habis' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setStockAlertFilter(f.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap ${
                        stockAlertFilter === f.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">Cabang &amp; Rak</th>
                    <th className="text-left font-medium px-3 py-2.5">SKU &amp; Produk</th>
                    <th className="text-right font-medium px-3 py-2.5">Fisik / Min</th>
                    <th className="text-right font-medium px-3 py-2.5">Terjual</th>
                    {showCostInfo && (
                      <th className="text-right font-medium px-3 py-2.5">HPP Rata-rata</th>
                    )}
                    {canManageStock && (
                      <th className="text-right font-medium px-5 py-2.5">Aksi</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleStocks.length === 0 ? (
                    <tr>
                      <td
                        colSpan={showCostInfo ? 6 : canManageStock ? 5 : 4}
                        className="px-5 py-8 text-center text-sm text-slate-500"
                      >
                        Tidak ada stok produk yang cocok dengan filter saat ini.
                      </td>
                    </tr>
                  ) : (
                    visibleStocks.map((row) => {
                      const isOut = row.physicalQty <= 0;
                      const isLow = row.reorderPoint > 0 && row.physicalQty <= row.reorderPoint;
                      return (
                        <tr key={`${row.branchId}-${row.variantId}`} className="hover:bg-slate-50">
                          <td className="px-5 py-3">
                            <div className="font-medium text-slate-900">{row.branch?.code}</div>
                            <div className="text-xs text-slate-500 font-mono">Rak {row.binLocation}</div>
                          </td>
                          <td className="px-3 py-3">
                            <div className="font-medium text-slate-900">
                              {row.variant?.productName}
                            </div>
                            <div className="text-xs text-slate-500 font-mono">{row.variant?.sku}</div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            <span
                              className={`font-semibold ${
                                isOut
                                  ? 'text-red-700'
                                  : isLow
                                    ? 'text-amber-700'
                                    : 'text-slate-900'
                              }`}
                            >
                              {row.physicalQty}
                            </span>
                            <span className="text-xs text-slate-400"> / min {row.reorderPoint}</span>
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                            {row.soldQtyCumulative}
                          </td>
                          {showCostInfo && (
                            <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-900">
                              {formatIDR(row.weightedAvgCost)}
                            </td>
                          )}
                          {canManageStock && (
                            <td className="px-5 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleQuickRestockRow(
                                      row.branchId,
                                      row.variantId,
                                      row.weightedAvgCost
                                    )
                                  }
                                  className="px-2 py-1 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded whitespace-nowrap"
                                >
                                  + Restock
                                </button>
                                {onUpdateStockMeta && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMetaModalStock({
                                        branchId: row.branchId,
                                        variantId: row.variantId,
                                        productName: row.variant?.productName ?? row.variantId,
                                        branchCode: row.branch?.code ?? row.branchId,
                                        reorderPoint: String(row.reorderPoint),
                                        binLocation: row.binLocation,
                                      })
                                    }
                                    className="px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded whitespace-nowrap"
                                  >
                                    Rak/Min
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openLabelModalFor(row.variantId, row.branchId)}
                                  aria-label={`Cetak label ${row.variant?.productName ?? row.variantId}`}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded whitespace-nowrap"
                                >
                                  <Tag className="w-3 h-3" />
                                  Label
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Stock Movements Audit (Admin only) */}
          {canManageStock && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">
                  Log Audit Mutasi Stok Terbaru
                </h2>
              </div>
              <div className="divide-y divide-slate-100">
                {(() => {
                  const visibleMovements = movements
                    .filter((mv) => selectedBranchId === 'ALL' || mv.branchId === selectedBranchId)
                    .slice(0, 15);
                  if (visibleMovements.length === 0) {
                    return (
                      <div className="px-5 py-6 text-center text-xs text-slate-500">
                        Belum ada riwayat mutasi stok untuk filter cabang saat ini.
                      </div>
                    );
                  }
                  return visibleMovements.map((mv) => {
                    const brCode =
                      branches.find((b) => b.id === mv.branchId)?.code ?? mv.branchId;
                    return (
                      <div
                        key={mv.id}
                        className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <span className="font-mono font-semibold text-teal-800 mr-1.5">
                            [{brCode}]
                          </span>
                          <span className="font-mono font-medium text-slate-900">{mv.sku}</span>
                          {' · '}
                          <span className="text-slate-700">{mv.movementType}</span>
                          {' · '}
                          <span className="text-slate-500">{mv.notes}</span>
                        </div>
                        <div className="font-mono tabular-nums text-slate-800 whitespace-nowrap">
                          {mv.qtyDelta > 0 ? `+${mv.qtyDelta}` : mv.qtyDelta} pcs (Saldo:{' '}
                          {mv.qtyAfter}) · HPP {formatIDR(mv.unitCost)} ·{' '}
                          <span className="text-slate-500">
                            {new Date(mv.createdAt).toLocaleString('id-ID', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })}
                          </span>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PRODUCT CREATE / EDIT MODAL */}
      {productModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProductModalOpen(false);
          }}
        >
          <form
            onSubmit={handleProductSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-teal-700" />
                <h2 id="product-modal-title" className="text-base font-semibold text-slate-900">
                  {editingVariantId ? 'Edit Produk / Varian SKU' : 'Tambah Produk Baru'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                aria-label="Tutup form produk"
                className="p-1 text-slate-400 hover:text-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {errorMsg && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                  {errorMsg}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label htmlFor="prod-sku" className="block text-xs font-medium text-slate-700 mb-1">
                    Kode SKU
                  </label>
                  <input
                    id="prod-sku"
                    type="text"
                    value={pSku}
                    onChange={(e) => setPSku(e.target.value)}
                    placeholder="Kosongkan untuk SKU otomatis"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-cat" className="block text-xs font-medium text-slate-700 mb-1">
                    Kategori
                  </label>
                  <input
                    id="prod-cat"
                    type="text"
                    required
                    value={pCategory}
                    onChange={(e) => setPCategory(e.target.value)}
                    placeholder="Makanan / Minuman / Fashion / Sembako"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="prod-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Produk
                  </label>
                  <input
                    id="prod-name"
                    type="text"
                    required
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    placeholder="Contoh: Keripik Singkong Balado 250g"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="prod-var" className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Varian (Opsional)
                  </label>
                  <input
                    id="prod-var"
                    type="text"
                    value={pVariant}
                    onChange={(e) => setPVariant(e.target.value)}
                    placeholder="Standar / Pedas / Ukuran L"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="prod-base" className="block text-xs font-medium text-slate-700 mb-1">
                    Harga Eceran (Rp)
                  </label>
                  <input
                    id="prod-base"
                    type="number"
                    required
                    min="1"
                    value={pBasePrice}
                    onChange={(e) => setPBasePrice(e.target.value)}
                    placeholder="Contoh: 250000"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-member" className="block text-xs font-medium text-slate-700 mb-1">
                    Harga Member (Rp)
                  </label>
                  <input
                    id="prod-member"
                    type="number"
                    min="1"
                    value={pMemberPrice}
                    onChange={(e) => setPMemberPrice(e.target.value)}
                    placeholder="Opsional"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-wholesale" className="block text-xs font-medium text-slate-700 mb-1">
                    Harga Grosir (Rp)
                  </label>
                  <input
                    id="prod-wholesale"
                    type="number"
                    min="1"
                    value={pWholesalePrice}
                    onChange={(e) => setPWholesalePrice(e.target.value)}
                    placeholder="Opsional"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-cost" className="block text-xs font-medium text-slate-700 mb-1">
                    HPP Default (Rp)
                  </label>
                  <input
                    id="prod-cost"
                    type="number"
                    required
                    min="0"
                    value={pCostPrice}
                    onChange={(e) => setPCostPrice(e.target.value)}
                    placeholder="Contoh: 160000"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="prod-min-ws" className="block text-xs font-medium text-slate-700 mb-1">
                    Min Qty Grosir
                  </label>
                  <input
                    id="prod-min-ws"
                    type="number"
                    min="1"
                    value={pWholesaleMin}
                    onChange={(e) => setPWholesaleMin(e.target.value)}
                    placeholder="Contoh: 5"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-weight" className="block text-xs font-medium text-slate-700 mb-1">
                    Berat (gram)
                  </label>
                  <input
                    id="prod-weight"
                    type="number"
                    min="1"
                    value={pWeight}
                    onChange={(e) => setPWeight(e.target.value)}
                    placeholder="Contoh: 500"
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="prod-barcode" className="block text-xs font-medium text-slate-700 mb-1">
                    Barcode Pabrik (Opsional)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="prod-barcode"
                      type="text"
                      value={pFactoryBarcode}
                      onChange={(e) => setPFactoryBarcode(e.target.value)}
                      placeholder="EAN-13 pabrik"
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setBarcodeCameraOpen(true)}
                      title="Scan barcode dengan kamera HP"
                      className="inline-flex items-center justify-center px-2.5 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md shrink-0"
                    >
                      <Camera className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Upload Foto Produk dari HP/Galeri atau URL + Thumbnail Preview */}
              <div className="flex items-start gap-3">
                <div className="flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="prod-image-url" className="block text-xs font-medium text-slate-700">
                      Foto Produk (Upload dari HP/Komputer atau URL)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md cursor-pointer">
                        <Camera className="w-3.5 h-3.5" />
                        {uploadingPhoto ? 'Mengompres...' : 'Upload Foto'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={handleProductPhotoUpload}
                          disabled={uploadingPhoto}
                          className="hidden"
                        />
                      </label>
                      {pImageUrl.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            setPImageUrl('');
                            setPImagePreviewError(false);
                          }}
                          className="px-2 py-1 text-[11px] text-red-700 hover:bg-red-50 border border-red-200 rounded-md"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    id="prod-image-url"
                    type="text"
                    value={pImageUrl.startsWith('data:image/') ? '(Foto tersimpan dari galeri)' : pImageUrl}
                    readOnly={pImageUrl.startsWith('data:image/')}
                    onChange={(e) => {
                      setPImageUrl(e.target.value);
                      setPImagePreviewError(false);
                    }}
                    placeholder="Klik Upload Foto di atas, atau tempel link https://..."
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md read-only:bg-slate-50 read-only:text-slate-600"
                  />
                  {pImageUrl.trim() && pImagePreviewError && (
                    <p className="text-[11px] text-amber-700 mt-1">
                      Pratinjau gambar gagal dimuat. Coba klik Upload Foto langsung dari perangkat Anda.
                    </p>
                  )}
                </div>
                <div className="w-16 h-16 mt-5 shrink-0 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center">
                  {pImageUrl.trim() && !pImagePreviewError ? (
                    <img
                      src={pImageUrl.trim()}
                      alt="Pratinjau foto produk"
                      onError={() => setPImagePreviewError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Package className="w-5 h-5 text-slate-400" />
                  )}
                </div>
              </div>

              {/* Warna Aksen Kartu */}
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <span>Warna Ikon Katalog:</span>
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Pilih warna ${hex}`}
                    onClick={() => setPAccent(hex)}
                    className={`w-8 h-8 rounded-lg border-2 ${
                      pAccent === hex ? 'border-slate-900 scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>

              {/* Pre-Order Toggle & Config */}
              <div className="border-t border-slate-100 pt-3 space-y-3">
                <label className="flex items-center gap-2.5 text-sm font-medium text-slate-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pIsPreorder}
                    onChange={(e) => setPIsPreorder(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <span>Jadikan Produk Pre-Order (PO Batch)</span>
                </label>

                {pIsPreorder ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                    <div>
                      <label htmlFor="po-batch" className="block text-xs text-slate-700 mb-1">
                        Kode Batch PO
                      </label>
                      <input
                        id="po-batch"
                        type="text"
                        value={pPoBatch}
                        onChange={(e) => setPPoBatch(e.target.value)}
                        placeholder="PO-Q1-2027"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono bg-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="po-quota" className="block text-xs text-slate-700 mb-1">
                        Kuota Maksimal Slot
                      </label>
                        <input
                          id="po-quota"
                          type="number"
                          min="1"
                          value={pPoQuota}
                          onChange={(e) => setPPoQuota(e.target.value)}
                          placeholder="Contoh: 20"
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono bg-white"
                        />
                    </div>
                    <div>
                      <label htmlFor="po-policy" className="block text-xs text-slate-700 mb-1">
                        Kebijakan Bayar PO
                      </label>
                      <select
                        id="po-policy"
                        value={pPoPolicy}
                        onChange={(e) => setPPoPolicy(e.target.value as '' | PoPaymentPolicy)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Ikuti Pengaturan Global Toko</option>
                        <option value="DP_OR_FULL">Bisa DP atau Lunas 100%</option>
                        <option value="FULL_ONLY">Wajib Lunas 100%</option>
                        <option value="DP_ONLY">Wajib DP</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="po-ship" className="block text-xs text-slate-700 mb-1">
                        Estimasi Kirim (YYYY-MM-DD)
                      </label>
                      <input
                        id="po-ship"
                        type="text"
                        value={pPoEstShip}
                        onChange={(e) => setPPoEstShip(e.target.value)}
                        placeholder="2027-02-15"
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono bg-white"
                      />
                    </div>
                    {pPoPolicy && pPoPolicy !== 'FULL_ONLY' && (
                      <div>
                        <label htmlFor="po-dp-pct" className="block text-xs text-slate-700 mb-1">
                          Persen DP Khusus Produk (%)
                        </label>
                        <input
                          id="po-dp-pct"
                          type="number"
                          min="1"
                          max="99"
                          value={pPoDpPercent}
                          onChange={(e) => setPPoDpPercent(e.target.value)}
                          placeholder="Contoh: 30"
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md font-mono bg-white"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  !editingVariantId && (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
                      <div className="text-xs font-medium text-slate-700">
                        Stok Awal Ready-Stock per Cabang
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {branches.map((b) => (
                          <div key={b.id}>
                            <label
                              htmlFor={`init-stock-${b.id}`}
                              className="block text-[11px] text-slate-600 mb-1"
                            >
                              {b.code} ({b.city})
                            </label>
                            <input
                              id={`init-stock-${b.id}`}
                              type="number"
                              min="0"
                              value={pInitialStock[b.id] ?? ''}
                              onChange={(e) =>
                                setPInitialStock((prev) => ({
                                  ...prev,
                                  [b.id]: e.target.value,
                                }))
                              }
                              placeholder="0"
                              className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded-md font-mono bg-white"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {editingVariantId ? 'Simpan Perubahan' : 'Simpan Produk Baru'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Camera Barcode Scanner for Add/Edit Product Modal */}
      <CameraBarcodeScannerModal
        open={barcodeCameraOpen}
        onClose={() => setBarcodeCameraOpen(false)}
        continuous={false}
        title="Scan Barcode Kemasan Produk"
        subtitle="Arahkan kamera ke barcode pabrik pada kemasan produk."
        onDetected={(code) => {
          setPFactoryBarcode(code);
          return `Barcode terbaca: ${code}`;
        }}
      />

      {/* Modal: Edit Reorder Point & Bin Location */}
      {metaModalStock && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stock-meta-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMetaModalStock(null);
          }}
        >
          <form
            onSubmit={handleSaveStockMeta}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-sm max-h-[90vh] overflow-y-auto shadow-xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 id="stock-meta-title" className="text-sm font-semibold text-slate-900">
                Atur Rak &amp; Batas Stok Minimum
              </h3>
              <button
                type="button"
                onClick={() => setMetaModalStock(null)}
                aria-label="Tutup modal rak"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {errorMsg && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                  {errorMsg}
                </div>
              )}
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2.5">
                <strong className="text-slate-900">{metaModalStock.productName}</strong> · Cabang{' '}
                <span className="font-mono">{metaModalStock.branchCode}</span>
              </div>
              <div>
                <label htmlFor="meta-reorder" className="block text-xs font-medium text-slate-700 mb-1">
                  Batas Stok Menipis (Reorder Point, pcs)
                </label>
                <input
                  id="meta-reorder"
                  type="number"
                  min="0"
                  required
                  value={metaModalStock.reorderPoint}
                  onChange={(e) =>
                    setMetaModalStock((prev) =>
                      prev ? { ...prev, reorderPoint: e.target.value } : null
                    )
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label htmlFor="meta-bin" className="block text-xs font-medium text-slate-700 mb-1">
                  Kode Rak / Lokasi Penyimpanan
                </label>
                <input
                  id="meta-bin"
                  type="text"
                  maxLength={32}
                  value={metaModalStock.binLocation}
                  onChange={(e) =>
                    setMetaModalStock((prev) =>
                      prev ? { ...prev, binLocation: e.target.value } : null
                    )
                  }
                  placeholder="Contoh: RAK-A1 / ETALASE-2"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMetaModalStock(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={metaBusy}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-60"
              >
                {metaBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Impor Produk Massal via CSV */}
      {importModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="csv-import-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportModalOpen(false);
          }}
        >
          <form
            onSubmit={handleBulkImportSubmit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <Upload className="w-4 h-4 text-teal-700" />
                <h3 id="csv-import-title" className="text-base font-semibold text-slate-900">
                  Impor Produk Massal (CSV / Excel)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                aria-label="Tutup modal impor CSV"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {errorMsg && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                  {errorMsg}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-teal-50 border border-teal-200 rounded-lg p-3 text-xs text-teal-950">
                <span>
                  Unduh template CSV, isi daftar produk di Excel/Google Sheets, lalu unggah file `.csv` di sini.
                </span>
                <button
                  type="button"
                  onClick={handleDownloadCsvTemplate}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-teal-900 bg-white border border-teal-300 hover:bg-teal-100 rounded whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh Template CSV
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Pilih File CSV (atau tempel teks CSV di bawah)
                </label>
                <input
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      setCsvImportText(String(reader.result ?? ''));
                    };
                    reader.readAsText(file, 'utf-8');
                    e.target.value = '';
                  }}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-slate-50 hover:file:bg-slate-100"
                />
              </div>

              <div>
                <label htmlFor="csv-import-textarea" className="block text-xs font-medium text-slate-700 mb-1">
                  Isi CSV (Kolom: SKU, NamaProduk, Varian, Kategori, HargaEceran, HargaMember, HargaGrosir, MinGrosir, HPP, BeratGram, BarcodePabrik, StokAwal)
                </label>
                <textarea
                  id="csv-import-textarea"
                  rows={8}
                  value={csvImportText}
                  onChange={(e) => setCsvImportText(e.target.value)}
                  placeholder="KRP-BLD-250,Keripik Singkong Balado,250g,Makanan Ringan,18000,16500,15000,10,11000,250,8991234560012,50"
                  className="w-full p-3 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={importBusy || !csvImportText.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-md disabled:opacity-50"
              >
                {importBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Mulai Impor Produk
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cetak Label / Stiker Barcode Modal (hanya jika canManageStock) */}
      {canManageStock && labelModalBranch && (
        <ProductLabelModal
          open={labelModalOpen}
          onClose={() => setLabelModalOpen(false)}
          branch={labelModalBranch}
          storeName={storeName}
          variants={variants}
          initialVariantId={labelVariantId}
          onUpdateVariantBarcode={(variantId, payload) =>
            onUpdateVariantBarcode?.(variantId, payload)
          }
        />
      )}
    </div>
  );
}
