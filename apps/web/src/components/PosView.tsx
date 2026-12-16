import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Camera,
  CloudOff,
  History,
  Loader2,
  Minus,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  Tag,
  Trash2,
  Truck,
  User as UserIcon,
  Wifi,
  X,
} from 'lucide-react';
import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PriceTierType,
  SalesChannel,
} from '@tokoku/shared/enums';
import {
  decAdd,
  decCompare,
  decMulInt,
  decSub,
  decSum,
  formatIDR,
  type DecimalStr,
} from '@tokoku/shared/decimal';
import {
  calculateFifoCogs,
  calculateGatewayFee,
  calculateOptionalTax,
  calculateVoucherDiscount,
  DEFAULT_STORE_SETTINGS,
  isPaymentMethodEnabled,
  resolveUnitPrice,
} from '@tokoku/shared/engine';
import {
  matchScannedVariant,
  resolveEffectiveBarcode,
  searchPosVariants,
  type BarcodeSourceType,
  type PosSearchField,
} from '@tokoku/shared/barcode';
import { posDb, type OfflinePosQueueRecord } from '../lib/posDb';
import { parseRupiahToDecimalStr, parseRupiahToInt, useModalEscape } from '../lib/formatInput';
import { OrderReceiptModal } from './OrderReceiptModal';
import { ProductLabelModal } from './ProductLabelModal';
import {
  CameraBarcodeScannerModal,
  playCashierBeep,
} from './CameraBarcodeScannerModal';
import type {
  BranchItem,
  BranchStockItem,
  CustomerRecord,
  DeliveryMethod,
  OrderItemRecord,
  OrderLineItem,
  PosShiftItem,
  ProductVariantItem,
  StoreSettings,
  VoucherItem,
} from '@tokoku/shared/types';

interface PosViewProps {
  branch: BranchItem;
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  shifts: PosShiftItem[];
  orders?: OrderItemRecord[];
  vouchers?: VoucherItem[];
  customers?: CustomerRecord[];
  storeSettings?: StoreSettings;
  cashierDefaultName?: string;
  hasBottomNav?: boolean;
  onOpenShift: (branchId: string, cashierName: string, openingCash: string) => Promise<void> | void;
  onCloseShift: (shiftId: string, actualClosingCash: string) => Promise<void> | void;
  onRecordShiftCashMovement?: (
    shiftId: string,
    payload: {
      type: 'CASH_IN' | 'CASH_OUT' | 'BANK_DROP';
      amount: string;
      category: string;
      notes: string;
    }
  ) => Promise<void>;
  onSubmitPosTransaction: (payload: {
    branchId: string;
    posShiftId: string;
    offlineClientTxId?: string;
    customerName?: string;
    customerWhatsapp?: string;
    buyerNote?: string;
    deliveryMethod?: DeliveryMethod;
    manualShippingCost?: string;
    shippingNote?: string;
    discountTotal?: string;
    voucherCode?: string;
    items: Array<{ variantId: string; qty: number; tierType?: PriceTierType }>;
    payments: Array<{ method: PaymentMethod; amount: string; idempotencyKey?: string }>;
    createdAt?: string;
  }) => Promise<OrderItemRecord>;
  onSyncOfflineBatch: (
    records: OfflinePosQueueRecord[],
    shiftId: string
  ) => Promise<{ syncedIds: string[]; failedCount: number }>;
  onUpdateVariantBarcode: (
    variantId: string,
    payload: {
      factoryBarcode?: string;
      barcode?: string;
      barcodeSource: BarcodeSourceType;
    }
  ) => Promise<void> | void;
}

function createUniquePosTxCode(branchCode: string): string {
  const prefix = branchCode.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 3) || 'POS';
  const uuidPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()
      : `${Date.now().toString(36).toUpperCase()}${Math.floor(1000 + Math.random() * 8999)}`;
  return `POS-${prefix}-${uuidPart}`;
}

export function PosView({
  branch,
  variants,
  stocks,
  shifts,
  orders = [],
  vouchers = [],
  customers = [],
  storeSettings = DEFAULT_STORE_SETTINGS,
  cashierDefaultName = '',
  hasBottomNav = false,
  onOpenShift,
  onCloseShift,
  onRecordShiftCashMovement,
  onSubmitPosTransaction,
  onSyncOfflineBatch,
  onUpdateVariantBarcode,
}: PosViewProps) {
  const [inputMode, setInputMode] = useState<'scan' | 'search'>('scan');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchField, setSearchField] = useState<PosSearchField>('ALL');
  const [lastScanNotice, setLastScanNotice] = useState<string | null>(null);
  const [labelModalOpen, setLabelModalOpen] = useState(false);
  const [labelVariantId, setLabelVariantId] = useState<string | null>(null);
  const [receiptModalOrder, setReceiptModalOrder] = useState<OrderItemRecord | null>(null);
  const [qrisModalOpen, setQrisModalOpen] = useState(false);
  const [cameraScanOpen, setCameraScanOpen] = useState(false);
  const barcodeInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const receiptSectionRef = useRef<HTMLDivElement | null>(null);
  const [cart, setCart] = useState<Array<{ variantId: string; qty: number }>>([]);
  const [posPriceTier, setPosPriceTier] = useState<PriceTierType>(PriceTierType.RETAIL);
  const [cartTxCode, setCartTxCode] = useState<string>(() => createUniquePosTxCode(branch.code));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cashierName, setCashierName] = useState(cashierDefaultName || 'Kasir Cabang');
  const [openingCashInput, setOpeningCashInput] = useState('500000');
  const [closingCashInput, setClosingCashInput] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [posVoucherCode, setPosVoucherCode] = useState('');
  const [posCustomerName, setPosCustomerName] = useState('');
  const [posCustomerWa, setPosCustomerWa] = useState('');
  const [customerPickerQuery, setCustomerPickerQuery] = useState('');
  const [showCustomerFields, setShowCustomerFields] = useState(false);
  const [cashMoveModalOpen, setCashMoveModalOpen] = useState(false);
  const [cashMoveType, setCashMoveType] = useState<'CASH_OUT' | 'BANK_DROP' | 'CASH_IN'>('CASH_OUT');
  const [cashMoveAmount, setCashMoveAmount] = useState('');
  const [cashMoveCategory, setCashMoveCategory] = useState('Beli Keperluan Toko');
  const [cashMoveNotes, setCashMoveNotes] = useState('');
  const [cashMoveBusy, setCashMoveBusy] = useState(false);
  const [cashMoveError, setCashMoveError] = useState<string | null>(null);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [cashSplitInput, setCashSplitInput] = useState('');

  useModalEscape(qrisModalOpen, () => setQrisModalOpen(false));
  useModalEscape(cashMoveModalOpen, () => setCashMoveModalOpen(false));
  const [secondaryMethod, setSecondaryMethod] = useState<PaymentMethod>(PaymentMethod.QRIS);
  const [deliveryMode, setDeliveryMode] = useState<'PICKUP' | 'STORE_COURIER'>('PICKUP');
  const [manualShippingInput, setManualShippingInput] = useState('');
  const [shippingNoteInput, setShippingNoteInput] = useState('');
  const [isOfflineMode, setIsOfflineMode] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine
  );
  const [offlineQueue, setOfflineQueue] = useState<OfflinePosQueueRecord[]>([]);
  const [lastReceipt, setLastReceipt] = useState<OrderItemRecord | null>(null);
  const [lastCashChange, setLastCashChange] = useState<DecimalStr>('0.00');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [posError, setPosError] = useState<string | null>(null);

  // Auto-detect real browser offline/online state so POS never stalls when Wi-Fi drops
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOffline = () => {
      setIsOfflineMode(true);
      setStatusMessage(
        'Koneksi internet terputus — Mode Offline IndexedDB aktif otomatis. Kasir tetap bisa bertransaksi.'
      );
    };
    const handleOnline = () => {
      setIsOfflineMode(false);
      setStatusMessage(
        'Koneksi internet kembali online! Jika ada antrean offline, klik "Sinkronkan Antrean Offline".'
      );
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  useEffect(() => {
    if (cashierDefaultName) {
      setCashierName(cashierDefaultName);
    }
  }, [cashierDefaultName]);

  useEffect(() => {
    if (cart.length === 0) {
      setCartTxCode(createUniquePosTxCode(branch.code));
    }
  }, [cart.length, branch.code]);

  // Keep selected price tier valid when store settings toggle tiers
  useEffect(() => {
    if (posPriceTier === PriceTierType.MEMBER && !storeSettings.enabledPriceTiers.MEMBER) {
      setPosPriceTier(PriceTierType.RETAIL);
    } else if (
      posPriceTier === PriceTierType.WHOLESALE &&
      !storeSettings.enabledPriceTiers.WHOLESALE
    ) {
      setPosPriceTier(PriceTierType.RETAIL);
    }
  }, [posPriceTier, storeSettings.enabledPriceTiers]);

  const availableNonCashMethods = useMemo(() => {
    const candidates = [
      { value: PaymentMethod.QRIS, label: 'QRIS' },
      { value: PaymentMethod.DEBIT_CARD, label: 'Kartu Debit' },
      { value: PaymentMethod.CREDIT_CARD, label: 'Kartu Kredit' },
      { value: PaymentMethod.BANK_TRANSFER, label: 'Transfer Bank' },
      { value: PaymentMethod.E_WALLET, label: 'E-Wallet' },
    ];
    return candidates.filter((c) => isPaymentMethodEnabled(c.value, storeSettings));
  }, [storeSettings]);

  useEffect(() => {
    if (
      availableNonCashMethods.length > 0 &&
      !availableNonCashMethods.some((m) => m.value === secondaryMethod)
    ) {
      setSecondaryMethod(availableNonCashMethods[0].value);
    }
  }, [availableNonCashMethods, secondaryMethod]);

  const activeShift = useMemo(
    () => shifts.find((s) => s.branchId === branch.id && s.status === 'OPEN') ?? null,
    [shifts, branch.id]
  );

  const recentPosOrders = useMemo(
    () =>
      orders
        .filter((o) => o.branchId === branch.id && o.channel === SalesChannel.POS)
        .slice(0, 8),
    [orders, branch.id]
  );

  const readyVariants = useMemo(
    () => variants.filter((v) => !v.isPreorder && v.isActive !== false),
    [variants]
  );

  const getBranchAvailableStock = (variantId: string): number => {
    const st = stocks.find((s) => s.branchId === branch.id && s.variantId === variantId);
    return Math.max(0, (st?.physicalQty ?? 0) - (st?.lockedQty ?? 0));
  };

  const loadOfflineQueue = async (targetBranchId = branch.id) => {
    try {
      const pending = await posDb.offlineQueue
        .where('synced')
        .equals(0)
        .filter((rec) => rec.branchId === targetBranchId)
        .toArray();
      setOfflineQueue(pending);
    } catch {
      // IndexedDB unavailable fallback
    }
  };

  useEffect(() => {
    void loadOfflineQueue(branch.id);
    setCart([]);
    setLastReceipt(null);
    setLastCashChange('0.00');
    setClosingCashInput('');
    setPosError(null);
    setStatusMessage(null);
    setLastScanNotice(null);
    setCartTxCode(createUniquePosTxCode(branch.code));
  }, [branch.id, branch.code]);

  const cartLines = useMemo(() => {
    return cart
      .map((item) => {
        const variant = variants.find((v) => v.id === item.variantId);
        if (!variant) return null;
        const unitPrice = resolveUnitPrice(
          variant,
          item.qty,
          posPriceTier,
          storeSettings.enabledPriceTiers
        );
        return {
          ...item,
          variant,
          unitPrice,
          lineSubtotal: decMulInt(unitPrice, item.qty),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [cart, variants, posPriceTier, storeSettings.enabledPriceTiers]);

  const subtotal = useMemo(
    () => decSum(cartLines.map((l) => l.lineSubtotal)),
    [cartLines]
  );
  const activeVouchers = useMemo(() => vouchers.filter((v) => v.isActive), [vouchers]);
  const voucherEval = useMemo(() => {
    const code = posVoucherCode.trim().toUpperCase();
    if (!code) return { applied: null as VoucherItem | null, amount: '0.00' as DecimalStr, error: null as string | null };
    const found = activeVouchers.find((v) => v.code.toUpperCase() === code);
    if (!found) {
      return { applied: null, amount: '0.00' as DecimalStr, error: `Kode "${code}" tidak ditemukan.` };
    }
    const res = calculateVoucherDiscount(found, subtotal);
    if (!res.valid) {
      return { applied: null, amount: '0.00' as DecimalStr, error: res.error ?? 'Voucher tidak berlaku.' };
    }
    return { applied: found, amount: res.discountAmount, error: null };
  }, [posVoucherCode, activeVouchers, subtotal]);

  const manualDiscountTotal = useMemo<DecimalStr>(() => {
    const num = parseRupiahToInt(discountInput);
    if (!discountInput.trim() || num <= 0) return '0.00';
    const clamped = Math.min(num, Number(subtotal));
    return clamped.toFixed(2);
  }, [discountInput, subtotal]);

  const discountTotal = useMemo<DecimalStr>(() => {
    const combined = decAdd(manualDiscountTotal, voucherEval.amount);
    return decCompare(combined, subtotal) > 0 ? subtotal : combined;
  }, [manualDiscountTotal, voucherEval.amount, subtotal]);

  const taxableBase = useMemo(
    () => decSub(subtotal, discountTotal),
    [subtotal, discountTotal]
  );
  const tax = useMemo(
    () => calculateOptionalTax(taxableBase, storeSettings),
    [taxableBase, storeSettings]
  );
  const shippingCost = useMemo<DecimalStr>(() => {
    if (deliveryMode !== 'STORE_COURIER') return '0.00';
    const numeric = parseRupiahToInt(manualShippingInput);
    if (!manualShippingInput.trim() || numeric <= 0) return '0.00';
    return numeric.toFixed(2);
  }, [deliveryMode, manualShippingInput]);
  const grandTotal = useMemo(
    () => decAdd(decAdd(taxableBase, tax), shippingCost),
    [taxableBase, tax, shippingCost]
  );

  const cashReceivedAmount = useMemo<DecimalStr>(() => {
    const cashEnabled = isPaymentMethodEnabled(PaymentMethod.CASH, storeSettings);
    if (!cashEnabled) return '0.00';
    if (!cashSplitInput.trim()) return grandTotal;
    const dec = parseRupiahToDecimalStr(cashSplitInput);
    return decCompare(dec, '0.00') < 0 ? '0.00' : dec;
  }, [cashSplitInput, grandTotal, storeSettings]);

  const normalizedCashSplit = useMemo(() => {
    const cashEnabled = isPaymentMethodEnabled(PaymentMethod.CASH, storeSettings);
    if (!cashEnabled) return '0.00';
    if (!cashSplitInput.trim()) return grandTotal;
    const dec = parseRupiahToDecimalStr(cashSplitInput);
    return decCompare(dec, grandTotal) > 0 ? grandTotal : dec;
  }, [cashSplitInput, grandTotal, storeSettings]);

  const filteredCustomers = useMemo(() => {
    const q = customerPickerQuery.trim().toLowerCase();
    if (!q) return customers.slice(0, 5);
    return customers
      .filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.whatsapp.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [customers, customerPickerQuery]);

  const cashChange = useMemo<DecimalStr>(() => {
    const diff = decSub(cashReceivedAmount, grandTotal);
    return decCompare(diff, '0.00') > 0 ? diff : '0.00';
  }, [cashReceivedAmount, grandTotal]);

  const nonCashRemainder = useMemo(() => {
    const diff = decSub(grandTotal, normalizedCashSplit);
    return decCompare(diff, '0.00') > 0 ? diff : '0.00';
  }, [grandTotal, normalizedCashSplit]);

  const addVariantToPosCart = (variantId: string) => {
    setPosError(null);
    setStatusMessage(null);
    const available = getBranchAvailableStock(variantId);
    const variant = variants.find((v) => v.id === variantId);
    const currentInCart = cart.find((i) => i.variantId === variantId)?.qty ?? 0;
    if (available <= 0 || currentInCart + 1 > available) {
      setPosError(
        `Stok ${variant?.productName ?? variantId} di ${branch.name} tidak mencukupi (tersedia ${available} unit).`
      );
      return;
    }
    setCart((prev) => {
      const exists = prev.find((i) => i.variantId === variantId);
      if (exists) {
        return prev.map((i) =>
          i.variantId === variantId ? { ...i, qty: i.qty + 1 } : i
        );
      }
      return [...prev, { variantId, qty: 1 }];
    });
  };

  const filteredReadyVariants = useMemo(() => {
    if (inputMode !== 'search' || !searchQuery.trim()) return readyVariants;
    return searchPosVariants(readyVariants, searchQuery, searchField);
  }, [readyVariants, inputMode, searchQuery, searchField]);

  const handleSwitchInputMode = (nextMode: 'scan' | 'search') => {
    setInputMode(nextMode);
    setPosError(null);
    window.setTimeout(() => {
      if (nextMode === 'scan') {
        barcodeInputRef.current?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }, 30);
  };

  const openLabelModalFor = (variantId?: string) => {
    setLabelVariantId(variantId ?? readyVariants[0]?.id ?? variants[0]?.id ?? null);
    setLabelModalOpen(true);
  };

  const processScannedCode = (raw: string): string => {
    const matched = matchScannedVariant(readyVariants, raw);
    if (!matched) {
      playCashierBeep('error');
      const errMsg = `Kode "${raw}" tidak cocok dengan barcode pabrik, barcode toko, SKU, atau ID produk Ready-Stock.`;
      setPosError(errMsg);
      setLastScanNotice(null);
      return `Tidak ditemukan: ${raw}`;
    }

    addVariantToPosCart(matched.variant.id);
    playCashierBeep('success');
    const sourceText =
      matched.matchedBy === 'FACTORY_BARCODE'
        ? 'Barcode Pabrik'
        : matched.matchedBy === 'INTERNAL_BARCODE'
          ? 'Barcode Toko (Internal)'
          : matched.matchedBy === 'SKU'
            ? 'SKU'
            : 'ID Produk';
    const notice = `Berhasil scan (${sourceText}): ${matched.variant.productName} [${matched.variant.productId} · ${matched.variant.sku}]`;
    setLastScanNotice(notice);
    return `+1 ${matched.variant.productName} (${formatIDR(matched.variant.basePrice)})`;
  };

  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = barcodeInput.trim();
    if (!raw) return;

    processScannedCode(raw);
    setBarcodeInput('');
    barcodeInputRef.current?.focus();
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (filteredReadyVariants.length === 0) {
      setPosError(`Tidak ditemukan produk untuk pencarian "${searchQuery}".`);
      return;
    }
    const first = filteredReadyVariants[0];
    addVariantToPosCart(first.id);
    setStatusMessage(
      `Ditambahkan ke keranjang dari pencarian: ${first.productName} (${first.productId} · ${first.sku}).`
    );
  };

  const handleAdjustCartQty = (variantId: string, delta: number) => {
    setPosError(null);
    if (delta > 0) {
      const available = getBranchAvailableStock(variantId);
      const currentQty = cart.find((i) => i.variantId === variantId)?.qty ?? 0;
      if (currentQty + delta > available) {
        const variant = variants.find((v) => v.id === variantId);
        setPosError(
          `Stok ${variant?.productName ?? variantId} di ${branch.name} tersisa ${available} unit.`
        );
        return;
      }
    }
    setCart((prev) =>
      prev
        .map((item) =>
          item.variantId === variantId ? { ...item, qty: item.qty + delta } : item
        )
        .filter((item) => item.qty > 0)
    );
  };

  const handleOpenShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const openingDecimal = parseRupiahToDecimalStr(openingCashInput);
    if (!cashierName.trim() || decCompare(openingDecimal, '0.00') < 0) {
      setPosError('Nama kasir dan modal awal kas wajib diisi dengan benar.');
      return;
    }
    setPosError(null);
    try {
      await onOpenShift(branch.id, cashierName.trim(), openingDecimal);
      setStatusMessage(
        `Shift kasir dibuka untuk ${branch.name} dengan modal awal ${formatIDR(openingDecimal)}.`
      );
    } catch (err) {
      setStatusMessage(null);
      setPosError(err instanceof Error ? err.message : 'Gagal membuka shift kasir.');
    }
  };

  const handleCloseShiftSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShift) return;
    const closingDecimal = parseRupiahToDecimalStr(closingCashInput);
    if (!closingCashInput.trim() || decCompare(closingDecimal, '0.00') < 0) {
      setPosError('Masukkan nominal kas fisik aktual di laci sebelum menutup shift.');
      return;
    }
    setPosError(null);
    try {
      await onCloseShift(activeShift.id, closingDecimal);
      setClosingCashInput('');
      setStatusMessage(
        `Shift ${activeShift.shiftCode} telah ditutup dan selisih kas dicatat ke audit log.`
      );
    } catch (err) {
      setStatusMessage(null);
      setPosError(err instanceof Error ? err.message : 'Gagal menutup shift kasir.');
    }
  };

  const handleProcessPosPayment = async () => {
    if (isSubmitting) return;
    setPosError(null);
    if (!activeShift) {
      setPosError('Buka Shift Kasir terlebih dahulu sebelum memproses transaksi POS.');
      return;
    }
    if (cartLines.length === 0) {
      setPosError('Keranjang POS masih kosong.');
      return;
    }
    if (decCompare(nonCashRemainder, '0.00') > 0 && availableNonCashMethods.length === 0) {
      setPosError(
        'Semua metode non-tunai sedang dinonaktifkan di Pengaturan Toko. Masukkan uang tunai minimal sebesar total tagihan.'
      );
      return;
    }

    for (const line of cartLines) {
      const avail = getBranchAvailableStock(line.variantId);
      if (line.qty > avail) {
        setPosError(
          `Stok ${line.variant.productName} di ${branch.name} hanya tersisa ${avail} unit.`
        );
        return;
      }
    }

    const orderLines: OrderLineItem[] = cartLines.map((line) => {
      const st = stocks.find(
        (s) => s.branchId === branch.id && s.variantId === line.variantId
      );
      const fifo = calculateFifoCogs(
        st?.fifoBatches ?? [],
        line.qty,
        st?.weightedAvgCost ?? line.variant.defaultCostPrice
      );
      return {
        variantId: line.variantId,
        sku: line.variant.sku,
        productName: line.variant.productName,
        variantName: line.variant.variantName,
        binLocation: st?.binLocation ?? 'POS-DISP',
        qty: line.qty,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        unitCogs: fifo.unitCogsAverage,
        lineCogs: fifo.totalCogs,
        weightGramsTotal: line.variant.weightGrams * line.qty,
      };
    });

    const totalCogs = decSum(orderLines.map((l) => l.lineCogs));
    const txCode = cartTxCode;
    const payments = [];

    if (decCompare(normalizedCashSplit, '0.00') > 0) {
      payments.push({
        method: PaymentMethod.CASH,
        amount: normalizedCashSplit,
        gatewayFee: '0.00',
        idempotencyKey: `IDEM-${txCode}-CASH`,
      });
    }
    if (decCompare(nonCashRemainder, '0.00') > 0) {
      payments.push({
        method: secondaryMethod,
        amount: nonCashRemainder,
        gatewayFee: calculateGatewayFee(secondaryMethod, nonCashRemainder),
        idempotencyKey: `IDEM-${txCode}-${secondaryMethod}`,
      });
    }

    const totalGatewayFee = decSum(payments.map((p) => p.gatewayFee));
    const resolvedShippingNote =
      deliveryMode === 'STORE_COURIER'
        ? shippingNoteInput.trim() || 'Antar / Kurir Toko'
        : 'Ambil di Toko (POS)';
    const orderRecord: OrderItemRecord = {
      id: `pos-${Date.now()}`,
      orderCode: txCode,
      offlineClientTxId: txCode,
      branchId: branch.id,
      branchName: branch.name,
      channel: SalesChannel.POS,
      orderType: OrderType.READY_STOCK,
      status: OrderStatus.COMPLETED,
      customerName: posCustomerName.trim() || 'Pelanggan Walk-In',
      customerWhatsapp: posCustomerWa.trim() || '-',
      shippingAddress:
        deliveryMode === 'STORE_COURIER'
          ? `Antar Kurir Toko (${resolvedShippingNote})`
          : `Kasir Fisik ${branch.name}`,
      buyerNote:
        payments.length > 1
          ? `Split Payment (${payments.map((p) => p.method).join(' + ')})`
          : `Pembayaran ${payments[0]?.method ?? 'CASH'}`,
      deliveryMethod: deliveryMode,
      courierName:
        deliveryMode === 'STORE_COURIER'
          ? 'Antar / Kurir Toko (POS)'
          : 'Ambil di Toko (POS)',
      shippingNote: resolvedShippingNote,
      itemsSubtotal: subtotal,
      discountTotal,
      voucherCode: voucherEval.applied ? voucherEval.applied.code : undefined,
      taxTotal: tax,
      shippingCost,
      gatewayAdminFee: totalGatewayFee,
      grandTotal,
      paidAmount: grandTotal,
      remainingBalance: '0.00',
      totalCogs,
      items: orderLines,
      payments,
      offlineQueued: isOfflineMode,
      createdAt: new Date().toISOString(),
    };

    const changeSnapshot = cashChange;
    const resetPosCheckoutForm = () => {
      setCart([]);
      setCartTxCode(createUniquePosTxCode(branch.code));
      setDiscountInput('');
      setPosVoucherCode('');
      setPosCustomerName('');
      setPosCustomerWa('');
      setCustomerPickerQuery('');
      setShowCustomerFields(false);
      setCashSplitInput('');
      setDeliveryMode('PICKUP');
      setManualShippingInput('');
      setShippingNoteInput('');
    };

    const queueToOfflineDb = async (reasonPrefix: string) => {
      const queuedOrder: OrderItemRecord = { ...orderRecord, offlineQueued: true };
      await posDb.offlineQueue.add({
        offlineClientTxId: txCode,
        branchId: branch.id,
        priceTier: posPriceTier,
        voucherCode: voucherEval.applied ? voucherEval.applied.code : undefined,
        manualDiscountTotal:
          decCompare(manualDiscountTotal, '0.00') > 0 ? manualDiscountTotal : undefined,
        payload: queuedOrder,
        synced: 0,
        queuedAt: new Date().toISOString(),
      });
      await loadOfflineQueue(branch.id);
      setLastReceipt(queuedOrder);
      setLastCashChange(changeSnapshot);
      resetPosCheckoutForm();
      setStatusMessage(
        `${reasonPrefix} Transaksi ${txCode} disimpan aman ke IndexedDB (offline). Klik "Sinkronkan Antrean Offline" saat internet pulih.`
      );
    };

    setIsSubmitting(true);
    try {
      if (isOfflineMode) {
        await queueToOfflineDb('Mode Offline aktif:');
        return;
      }

      try {
        const persistedOrder = await onSubmitPosTransaction({
          branchId: branch.id,
          posShiftId: activeShift.id,
          offlineClientTxId: txCode,
          customerName: posCustomerName.trim() || undefined,
          customerWhatsapp: posCustomerWa.trim() || undefined,
          deliveryMethod: deliveryMode,
          manualShippingCost: deliveryMode === 'STORE_COURIER' ? shippingCost : undefined,
          shippingNote: deliveryMode === 'STORE_COURIER' ? resolvedShippingNote : undefined,
          discountTotal: decCompare(manualDiscountTotal, '0.00') > 0 ? manualDiscountTotal : undefined,
          voucherCode: voucherEval.applied ? voucherEval.applied.code : undefined,
          items: cartLines.map((l) => ({
            variantId: l.variantId,
            qty: l.qty,
            tierType: posPriceTier,
          })),
          payments: payments.map((p) => ({
            method: p.method,
            amount: p.amount,
            idempotencyKey: p.idempotencyKey,
          })),
        });
        setLastReceipt(persistedOrder);
        setLastCashChange(changeSnapshot);
        resetPosCheckoutForm();
        setStatusMessage(
          `Transaksi POS ${persistedOrder.orderCode} tersimpan (${formatIDR(persistedOrder.grandTotal)})${decCompare(changeSnapshot, '0.00') > 0 ? ` · Kembalian: ${formatIDR(changeSnapshot)}` : ''}.`
        );
        return;
      } catch (submitErr) {
        const isNetworkError =
          submitErr instanceof TypeError ||
          (typeof navigator !== 'undefined' && !navigator.onLine);
        if (isNetworkError) {
          setIsOfflineMode(true);
          await queueToOfflineDb('Koneksi terputus saat pembayaran:');
          return;
        }
        throw submitErr;
      }
    } catch (err) {
      setPosError(
        err instanceof Error ? err.message : 'Gagal menyimpan transaksi POS.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (syncingOffline) return;
    if (isOfflineMode) {
      setPosError('Matikan Mode Offline terlebih dahulu untuk menyinkronkan antrean ke server.');
      return;
    }
    if (!activeShift) {
      setPosError('Buka shift kasir di cabang ini untuk menyinkronkan transaksi offline.');
      return;
    }
    setSyncingOffline(true);
    setPosError(null);
    try {
      const pending = await posDb.offlineQueue
        .where('synced')
        .equals(0)
        .filter((rec) => rec.branchId === branch.id)
        .toArray();
      if (pending.length === 0) {
        setStatusMessage(`Tidak ada transaksi offline cabang ${branch.code} yang menunggu sinkronisasi.`);
        return;
      }

      const res = await onSyncOfflineBatch(pending, activeShift.id);
      const syncedSet = new Set(res.syncedIds);
      for (const rec of pending) {
        if (rec.localId !== undefined && syncedSet.has(rec.offlineClientTxId)) {
          await posDb.offlineQueue.update(rec.localId, {
            synced: 1,
            syncedAt: new Date().toISOString(),
          });
        }
      }
      await loadOfflineQueue();
      if (res.failedCount > 0) {
        setPosError(
          `${res.syncedIds.length} transaksi tersinkron, ${res.failedCount} gagal (periksa stok cabang).`
        );
      } else {
        setStatusMessage(
          `${res.syncedIds.length} transaksi offline berhasil disinkronkan secara idempoten ke server.`
        );
      }
    } catch (err) {
      setPosError(
        err instanceof Error ? err.message : 'Gagal menyinkronkan antrean offline.'
      );
    } finally {
      setSyncingOffline(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-xl">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            Kasir — {branch.name}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Scan barcode atau pilih produk, hitung kembalian otomatis, dan cetak struk dengan cepat.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => openLabelModalFor()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md transition-colors whitespace-nowrap"
          >
            <Tag className="w-4 h-4" />
            Cetak Stiker / Label
          </button>

          <button
            type="button"
            title="Aktifkan mode antrean lokal jika Wi-Fi kasir sedang tidak stabil agar transaksi tetap tercatat di IndexedDB."
            onClick={() => {
              setIsOfflineMode((prev) => !prev);
              setPosError(null);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              isOfflineMode
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {isOfflineMode ? <CloudOff className="w-4 h-4" /> : <Wifi className="w-4 h-4 text-emerald-600" />}
            {isOfflineMode ? 'Antrean Offline Aktif (Lokal)' : 'Online · Sinkron Otomatis'}
          </button>

          {offlineQueue.length > 0 && (
            <button
              type="button"
              disabled={syncingOffline}
              onClick={handleSyncOfflineQueue}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingOffline ? 'animate-spin' : ''}`} />
              {syncingOffline
                ? 'Menyinkronkan...'
                : `Sinkronkan Antrean Offline (${offlineQueue.length})`}
            </button>
          )}
        </div>
      </div>

      {/* Shift Management Bar */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-2xs">
        {!activeShift ? (
          <form onSubmit={handleOpenShiftSubmit} className="flex flex-wrap items-end gap-4">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="pos-cashier-name" className="block text-xs font-medium text-slate-700 mb-1">
                Kasir Bertugas (Cabang {branch.code})
              </label>
              <input
                id="pos-cashier-name"
                type="text"
                required
                value={cashierName}
                onChange={(e) => setCashierName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </div>
            <div className="w-56">
              <label htmlFor="pos-opening-cash" className="block text-xs font-medium text-slate-700 mb-1">
                Modal Awal Laci Kas (Rp)
              </label>
              <input
                id="pos-opening-cash"
                type="text"
                inputMode="numeric"
                required
                value={openingCashInput}
                onChange={(e) => setOpeningCashInput(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md whitespace-nowrap"
            >
              Buka Shift Kasir
            </button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-slate-900">
                Shift Aktif: <span className="font-mono">{activeShift.shiftCode}</span> · Kasir: {activeShift.cashierName}
              </div>
              <div className="text-xs text-slate-600 font-mono tabular-nums">
                Modal Awal: {formatIDR(activeShift.openingCash)} · Tunai: {formatIDR(activeShift.totalCashSales)} · Non-Tunai: {formatIDR(activeShift.totalNonCashSales)} · Uang di Laci: <strong>{formatIDR(activeShift.expectedCash)}</strong> ({activeShift.transactionCount} transaksi{(activeShift.cashMovements?.length ?? 0) > 0 ? ` · ${activeShift.cashMovements?.length} mutasi kas` : ''})
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onRecordShiftCashMovement && (
                <button
                  type="button"
                  onClick={() => {
                    setCashMoveAmount('');
                    setCashMoveNotes('');
                    setCashMoveError(null);
                    setCashMoveModalOpen(true);
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-md whitespace-nowrap"
                >
                  Catat Kas Masuk / Keluar
                </button>
              )}
              <form onSubmit={handleCloseShiftSubmit} className="flex flex-wrap items-center gap-2">
                <label htmlFor="pos-closing-cash" className="sr-only">
                  Kas Fisik Aktual
                </label>
                <input
                  id="pos-closing-cash"
                  type="text"
                  inputMode="numeric"
                  placeholder="Hitung uang laci (Rp)"
                  value={closingCashInput}
                  onChange={(e) => setClosingCashInput(e.target.value)}
                  className="w-44 px-3 py-1.5 text-xs border border-slate-300 rounded-md font-mono"
                />
                <button
                  type="submit"
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md whitespace-nowrap"
                >
                  Tutup Shift
                </button>
              </form>
            </div>
          </div>
        )}
      </div>

      {statusMessage && (
        <div className="bg-teal-50 border border-teal-200 rounded-lg p-3.5 text-sm text-teal-900">
          {statusMessage}
        </div>
      )}
      {posError && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-800">
          {posError}
        </div>
      )}

      <div className={`grid grid-cols-1 md:grid-cols-12 gap-4 lg:gap-6 items-start ${cartLines.length > 0 ? 'pb-24 md:pb-0' : ''}`}>
        {/* Left: Input Mode Switcher (Scan Barcode / Search by ID or Name) & Product Grid */}
        <div className="md:col-span-7 space-y-4">
          <div className="bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-2xs">
            {/* Mode Switcher Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Mode input produk kasir"
                className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md max-w-full overflow-x-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={inputMode === 'scan'}
                  onClick={() => handleSwitchInputMode('scan')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    inputMode === 'scan'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Barcode className="w-3.5 h-3.5" />
                  Scan Barcode
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inputMode === 'search'}
                  onClick={() => handleSwitchInputMode('search')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    inputMode === 'search'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                  Cari Produk (ID / Nama)
                </button>
              </div>

              <span className="text-xs text-slate-500 font-mono">
                {inputMode === 'scan'
                  ? 'Mendukung Barcode Pabrik · Internal · SKU · ID'
                  : `Menampilkan ${filteredReadyVariants.length} dari ${readyVariants.length} produk`}
              </span>
            </div>

            {inputMode === 'scan' ? (
              <div className="space-y-2.5">
                <form onSubmit={handleBarcodeSubmit} className="flex flex-wrap sm:flex-nowrap gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <label htmlFor="pos-barcode-input" className="sr-only">
                      Scan Barcode Pabrik, Barcode Toko, SKU, atau ID Produk
                    </label>
                    <input
                      ref={barcodeInputRef}
                      id="pos-barcode-input"
                      type="text"
                      value={barcodeInput}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      placeholder="Scan barcode atau ketik SKU / ID lalu Enter..."
                      className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                  <div className="flex gap-2 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => setCameraScanOpen(true)}
                      className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3.5 py-2 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
                    >
                      <Camera className="w-4 h-4 shrink-0" />
                      Scan Kamera
                    </button>
                    <button
                      type="submit"
                      className="flex-1 sm:flex-none min-h-[42px] px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap"
                    >
                      Tambah
                    </button>
                  </div>
                </form>

                {lastScanNotice && (
                  <div className="text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded px-3 py-2 font-medium">
                    {lastScanNotice}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <form onSubmit={handleSearchSubmit} className="flex flex-wrap sm:flex-nowrap gap-2.5">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <label htmlFor="pos-search-input" className="sr-only">
                      Cari produk berdasarkan ID, SKU, atau Nama
                    </label>
                    <input
                      ref={searchInputRef}
                      id="pos-search-input"
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        searchField === 'ID'
                          ? 'Ketik ID Produk atau SKU (mis: prod-3, GRN-PRO-64M)...'
                          : searchField === 'NAME'
                            ? 'Ketik nama produk atau kategori (mis: Grinder, Gayo, Kettle)...'
                            : 'Cari berdasarkan ID, SKU, nama produk, atau barcode...'
                      }
                      className="w-full pl-9 pr-8 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Bersihkan pencarian produk"
                        className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md shrink-0">
                    {(
                      [
                        { id: 'ALL', label: 'Semua' },
                        { id: 'ID', label: 'ID / SKU' },
                        { id: 'NAME', label: 'Nama' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSearchField(opt.id)}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                          searchField === opt.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </form>
              </div>
            )}
          </div>

          {readyVariants.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-lg p-8 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800">
                Belum ada produk siap jual di katalog
              </p>
              <p className="text-xs text-slate-500">
                Tambahkan produk &amp; stok cabang terlebih dahulu di menu <strong>Produk &amp; Stok</strong> agar bisa ditransaksikan di Kasir.
              </p>
            </div>
          ) : filteredReadyVariants.length === 0 ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-lg p-8 text-center space-y-3">
              <p className="text-sm text-slate-600">
                Tidak ada produk Ready-Stock yang cocok dengan kata kunci{' '}
                <span className="font-mono font-semibold text-slate-900">"{searchQuery}"</span> pada filter{' '}
                <span className="font-medium text-slate-900">
                  {searchField === 'ID' ? 'ID / SKU' : searchField === 'NAME' ? 'Nama Produk' : 'Semua'}
                </span>
                .
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchField('ALL');
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-md"
              >
                Reset Pencarian
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-3">
              {filteredReadyVariants.map((variant) => {
                const st = stocks.find(
                  (s) => s.branchId === branch.id && s.variantId === variant.id
                );
                const avail = Math.max(0, (st?.physicalQty ?? 0) - (st?.lockedQty ?? 0));
                const inCartQty = cart.find((i) => i.variantId === variant.id)?.qty ?? 0;
                const activeBarcode = resolveEffectiveBarcode(variant);
                const stockTone =
                  avail <= 0
                    ? 'bg-rose-50 text-rose-700 border-rose-200'
                    : avail <= (st?.reorderPoint ?? 5)
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-emerald-50 text-emerald-800 border-emerald-200';
                return (
                  <div
                    key={variant.id}
                    className={`relative bg-white border rounded-2xl p-3 sm:p-3.5 transition-all flex flex-col justify-between gap-2.5 shadow-2xs ${
                      inCartQty > 0
                        ? 'border-teal-500 ring-1 ring-teal-500/25 bg-teal-50/20'
                        : 'border-slate-200/90 hover:border-teal-400 hover:shadow-sm'
                    }`}
                  >
                    {inCartQty > 0 && (
                      <span className="absolute -top-2 -right-2 min-w-[24px] h-6 px-1.5 rounded-full bg-teal-700 text-white text-[11px] font-extrabold font-mono flex items-center justify-center shadow-sm">
                        {inCartQty}×
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => addVariantToPosCart(variant.id)}
                      aria-label={`Tambah ${variant.productName} ke keranjang POS`}
                      className="text-left space-y-1.5 w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 rounded-lg"
                    >
                      <div className="flex items-center justify-between gap-1.5 text-[11px] font-mono">
                        <span className="truncate text-slate-500">{variant.sku}</span>
                        <span
                          className={`shrink-0 px-1.5 py-0.5 text-[10px] font-semibold rounded-full border ${stockTone}`}
                        >
                          {avail > 0 ? `Stok ${avail}` : 'Habis'}
                        </span>
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-slate-900 line-clamp-2 leading-snug">
                        {variant.productName}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{variant.variantName}</div>
                      <div className="hidden sm:block text-[10px] font-mono text-slate-400 truncate">
                        {activeBarcode.source === 'FACTORY' ? 'Pabrik' : 'Toko'}:{' '}
                        {activeBarcode.code}
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-slate-100">
                      <span className="text-xs sm:text-sm font-extrabold text-teal-800 font-mono tabular-nums">
                        {formatIDR(
                          resolveUnitPrice(variant, 1, posPriceTier, storeSettings.enabledPriceTiers)
                        )}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openLabelModalFor(variant.id)}
                          aria-label={`Cetak label stiker ${variant.productName}`}
                          title="Cetak stiker barcode"
                          className="inline-flex items-center justify-center min-h-[32px] px-2 py-1 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                        >
                          <Tag className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => addVariantToPosCart(variant.id)}
                          disabled={avail <= 0}
                          aria-label={`Tambah cepat ${variant.productName}`}
                          className="inline-flex items-center justify-center gap-1 min-h-[32px] px-2.5 py-1 text-[11px] font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Tambah</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Split Payment & Thermal Receipt (Sticky on Tablet & Desktop) */}
        <div
          ref={receiptSectionRef}
          className="md:col-span-5 space-y-4 md:sticky md:top-20 scroll-mt-4"
        >
          <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 space-y-4 shadow-2xs">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-slate-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Struk Kasir &amp; Split Payment
                </h2>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {cartLines.reduce((a, b) => a + b.qty, 0)} item
              </span>
            </div>

            {cartLines.length === 0 ? (
              <p className="text-sm text-slate-500 py-6 text-center border border-dashed border-slate-200 rounded">
                Scan barcode atau cari produk di kiri untuk memulai transaksi kasir.
              </p>
            ) : (
              <div className="space-y-3">
                {cartLines.map((line) => (
                  <div
                    key={line.variantId}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm pb-2.5 border-b border-slate-100"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 truncate">
                        {line.variant.productName}
                      </div>
                      <div className="text-xs text-slate-500 font-mono">
                        {line.variant.variantName} · {formatIDR(line.unitPrice)}
                      </div>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                      <div className="inline-flex items-center border border-slate-200 rounded-lg overflow-hidden">
                        <button
                          type="button"
                          onClick={() => handleAdjustCartQty(line.variantId, -1)}
                          aria-label={`Kurangi jumlah ${line.variant.productName}`}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-600 hover:bg-slate-100"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2.5 text-xs font-mono tabular-nums font-semibold text-slate-900">
                          {line.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAdjustCartQty(line.variantId, 1)}
                          aria-label={`Tambah jumlah ${line.variant.productName}`}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-600 hover:bg-slate-100"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 min-w-[84px] text-right">
                        {formatIDR(line.lineSubtotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCart((prev) => prev.filter((i) => i.variantId !== line.variantId))
                        }
                        aria-label={`Hapus ${line.variant.productName} dari POS`}
                        className="p-2 text-slate-400 hover:text-red-600 rounded-lg"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}

                {(storeSettings.enabledPriceTiers.MEMBER ||
                  storeSettings.enabledPriceTiers.WHOLESALE) && (
                  <div className="flex items-center justify-between gap-2 text-xs pt-1">
                    <label htmlFor="pos-price-tier" className="text-slate-600 font-medium">
                      Tier Harga POS
                    </label>
                    <select
                      id="pos-price-tier"
                      value={posPriceTier}
                      onChange={(e) => setPosPriceTier(e.target.value as PriceTierType)}
                      className="px-2 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-900"
                    >
                      <option value={PriceTierType.RETAIL}>Eceran</option>
                      {storeSettings.enabledPriceTiers.MEMBER && (
                        <option value={PriceTierType.MEMBER}>Member</option>
                      )}
                      {storeSettings.enabledPriceTiers.WHOLESALE && (
                        <option value={PriceTierType.WHOLESALE}>Grosir</option>
                      )}
                    </select>
                  </div>
                )}

                {/* Optional Customer Info (for WA Receipt & Member Tracking) */}
                <div className="pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowCustomerFields((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800 hover:text-teal-900"
                  >
                    <UserIcon className="w-3.5 h-3.5" />
                    {showCustomerFields
                      ? 'Sembunyikan Info Pelanggan'
                      : posCustomerName || posCustomerWa
                        ? `Pelanggan: ${posCustomerName || posCustomerWa} (Ubah)`
                        : '+ Tambah Nama / No. WA Pelanggan (untuk Nota WA)'}
                  </button>
                  {showCustomerFields && (
                    <div className="mt-2 bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-2">
                      {customers.length > 0 && (
                        <div className="space-y-1.5">
                          <label htmlFor="pos-cust-picker" className="block text-[11px] font-medium text-slate-600">
                            Pilih dari Buku Pelanggan (otomatis harga Member/Grosir)
                          </label>
                          <input
                            id="pos-cust-picker"
                            type="text"
                            value={customerPickerQuery}
                            onChange={(e) => setCustomerPickerQuery(e.target.value)}
                            placeholder="Cari nama atau no. WA pelanggan tetap..."
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                          />
                          <div className="flex flex-wrap gap-1">
                            {filteredCustomers.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => {
                                  setPosCustomerName(c.name);
                                  setPosCustomerWa(c.whatsapp);
                                  if (
                                    c.tier === PriceTierType.MEMBER &&
                                    storeSettings.enabledPriceTiers.MEMBER
                                  ) {
                                    setPosPriceTier(PriceTierType.MEMBER);
                                  } else if (
                                    c.tier === PriceTierType.WHOLESALE &&
                                    storeSettings.enabledPriceTiers.WHOLESALE
                                  ) {
                                    setPosPriceTier(PriceTierType.WHOLESALE);
                                  } else {
                                    setPosPriceTier(PriceTierType.RETAIL);
                                  }
                                }}
                                className="px-2 py-1 text-[11px] font-medium bg-white border border-slate-300 hover:border-teal-500 hover:bg-teal-50 rounded-md text-slate-800"
                              >
                                {c.name}
                                {c.tier !== PriceTierType.RETAIL ? ` (${c.tier})` : ''}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label htmlFor="pos-cust-name" className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Nama Pelanggan
                          </label>
                          <input
                            id="pos-cust-name"
                            type="text"
                            value={posCustomerName}
                            onChange={(e) => setPosCustomerName(e.target.value)}
                            placeholder="Nama pelanggan (opsional)"
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                        <div>
                          <label htmlFor="pos-cust-wa" className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            No. WhatsApp
                          </label>
                          <input
                            id="pos-cust-wa"
                            type="text"
                            value={posCustomerWa}
                            onChange={(e) => setPosCustomerWa(e.target.value)}
                            placeholder="No. WA (mis: 0812...)"
                            className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Delivery Option (Ambil di Toko vs Antar / Kurir Toko) */}
                <div className="pt-2 border-t border-slate-100 space-y-2.5">
                  <div className="text-xs font-medium text-slate-700">Pengiriman POS</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDeliveryMode('PICKUP');
                        setManualShippingInput('');
                        setShippingNoteInput('');
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 text-xs font-medium rounded-md border transition-colors ${
                        deliveryMode === 'PICKUP'
                          ? 'bg-teal-50 border-teal-600 text-teal-900'
                          : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <Store className="w-3.5 h-3.5 shrink-0" />
                      Ambil di Toko (Rp 0)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeliveryMode('STORE_COURIER')}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-2.5 py-2 text-xs font-medium rounded-md border transition-colors ${
                        deliveryMode === 'STORE_COURIER'
                          ? 'bg-teal-50 border-teal-600 text-teal-900'
                          : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      <Truck className="w-3.5 h-3.5 shrink-0" />
                      Antar / Kurir Toko
                    </button>
                  </div>

                  {deliveryMode === 'STORE_COURIER' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-slate-50 border border-slate-200 rounded-md p-2.5">
                      <div>
                        <label
                          htmlFor="pos-manual-shipping"
                          className="block text-[11px] font-medium text-slate-700 mb-1"
                        >
                          Ongkir Manual (Rp)
                        </label>
                        <input
                          id="pos-manual-shipping"
                          type="text"
                          inputMode="numeric"
                          placeholder="mis: 15000"
                          value={manualShippingInput}
                          onChange={(e) => setManualShippingInput(e.target.value)}
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md font-mono"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="pos-shipping-note"
                          className="block text-[11px] font-medium text-slate-700 mb-1"
                        >
                          Catatan Ongkir
                        </label>
                        <input
                          id="pos-shipping-note"
                          type="text"
                          maxLength={160}
                          placeholder="Kurir toko 4 km"
                          value={shippingNoteInput}
                          onChange={(e) => setShippingNoteInput(e.target.value)}
                          className="w-full min-h-[40px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="text-xs space-y-1.5 pt-1">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatIDR(subtotal)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-slate-600">
                    <label htmlFor="pos-discount" className="shrink-0">
                      Diskon Kasir (Rp)
                    </label>
                    <input
                      id="pos-discount"
                      type="text"
                      inputMode="numeric"
                      placeholder="0"
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                      className="w-28 px-2 py-1 text-xs text-right bg-white border border-slate-300 rounded font-mono"
                    />
                  </div>
                  {activeVouchers.length > 0 && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-slate-600">
                        <label htmlFor="pos-voucher" className="shrink-0">
                          Kode Promo
                        </label>
                        <input
                          id="pos-voucher"
                          type="text"
                          placeholder="Ketik kode..."
                          value={posVoucherCode}
                          onChange={(e) => setPosVoucherCode(e.target.value.toUpperCase())}
                          className="w-32 px-2 py-1 text-xs text-right uppercase bg-white border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div className="flex flex-wrap gap-1 justify-end">
                        {activeVouchers.slice(0, 4).map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() =>
                              setPosVoucherCode((prev) => (prev === v.code ? '' : v.code))
                            }
                            className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${
                              posVoucherCode === v.code
                                ? 'bg-teal-700 text-white border-teal-700'
                                : 'bg-teal-50 text-teal-800 border-teal-200 hover:bg-teal-100'
                            }`}
                          >
                            {v.code}
                          </button>
                        ))}
                      </div>
                      {voucherEval.error && (
                        <div className="text-[11px] text-amber-700 text-right">{voucherEval.error}</div>
                      )}
                    </div>
                  )}
                  {decCompare(discountTotal, '0.00') > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>
                        Potongan Diskon{voucherEval.applied ? ` (${voucherEval.applied.code})` : ''}
                      </span>
                      <span className="font-mono tabular-nums">-{formatIDR(discountTotal)}</span>
                    </div>
                  )}
                  {storeSettings.taxEnabled && (
                    <div className="flex justify-between text-slate-600">
                      <span>
                        {storeSettings.taxName} ({storeSettings.taxRatePercent}%)
                      </span>
                      <span className="font-mono tabular-nums">{formatIDR(tax)}</span>
                    </div>
                  )}
                  {deliveryMode === 'STORE_COURIER' && (
                    <div className="flex justify-between text-slate-600">
                      <span className="truncate pr-2">
                        Ongkos Kirim
                        {shippingNoteInput.trim() ? ` (${shippingNoteInput.trim()})` : ''}
                      </span>
                      <span className="font-mono tabular-nums shrink-0">
                        {formatIDR(shippingCost)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-semibold text-slate-900 pt-2 border-t border-slate-200">
                    <span>Total Tagihan</span>
                    <span className="font-mono tabular-nums">{formatIDR(grandTotal)}</span>
                  </div>
                </div>

                {/* Split payment + Quick Cash + Change Calculator */}
                {isPaymentMethodEnabled(PaymentMethod.CASH, storeSettings) && (
                  <div className="pt-2 border-t border-slate-100 space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500">Tombol Uang Cepat (Tunai)</div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCashSplitInput(String(Math.round(Number(grandTotal))))}
                        className="min-h-[36px] px-2.5 py-1 text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100 rounded-lg"
                      >
                        Uang Pas
                      </button>
                      {[10000, 20000, 50000, 100000].map((nom) => (
                        <button
                          key={nom}
                          type="button"
                          onClick={() => setCashSplitInput(String(nom))}
                          className="min-h-[36px] px-2.5 py-1 text-xs font-mono font-semibold bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-lg"
                        >
                          {nom / 1000}rb
                        </button>
                      ))}
                      {availableNonCashMethods.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setCashSplitInput('0')}
                          className="min-h-[36px] px-2.5 py-1 text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200 rounded-lg"
                        >
                          Full Non-Tunai
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label htmlFor="pos-cash-split" className="block text-xs font-medium text-slate-700 mb-1">
                      Uang Tunai Diterima (Rp)
                    </label>
                    <input
                      id="pos-cash-split"
                      type="text"
                      inputMode="numeric"
                      disabled={!isPaymentMethodEnabled(PaymentMethod.CASH, storeSettings)}
                      placeholder={
                        isPaymentMethodEnabled(PaymentMethod.CASH, storeSettings)
                          ? String(Math.round(Number(grandTotal)))
                          : 'Tunai nonaktif'
                      }
                      value={cashSplitInput}
                      onChange={(e) => setCashSplitInput(e.target.value)}
                      className="w-full min-h-[40px] px-2.5 py-2 text-sm border border-slate-300 rounded-md font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="pos-secondary-method" className="block text-xs font-medium text-slate-700 mb-1">
                      Sisa Non-Tunai
                    </label>
                    <select
                      id="pos-secondary-method"
                      disabled={availableNonCashMethods.length === 0}
                      value={availableNonCashMethods.length > 0 ? secondaryMethod : ''}
                      onChange={(e) => setSecondaryMethod(e.target.value as PaymentMethod)}
                      className="w-full min-h-[40px] px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white disabled:bg-slate-100 disabled:text-slate-500"
                    >
                      {availableNonCashMethods.length === 0 ? (
                        <option value="">Hanya Tunai</option>
                      ) : (
                        availableNonCashMethods.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>

                {decCompare(cashChange, '0.00') > 0 ? (
                  <div className="flex items-center justify-between text-sm font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2">
                    <span>Kembalian Tunai</span>
                    <span className="font-mono tabular-nums text-base">{formatIDR(cashChange)}</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded p-2.5 font-mono tabular-nums">
                    <span>
                      Tunai: {formatIDR(normalizedCashSplit)} · {secondaryMethod}:{' '}
                      {formatIDR(nonCashRemainder)}
                    </span>
                    {storeSettings.qrisImageUrl &&
                      secondaryMethod === PaymentMethod.QRIS &&
                      decCompare(nonCashRemainder, '0.00') > 0 && (
                        <button
                          type="button"
                          onClick={() => setQrisModalOpen(true)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-sans font-semibold text-teal-900 bg-teal-100 hover:bg-teal-200 rounded"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          Tampilkan QRIS
                        </button>
                      )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleProcessPosPayment}
                  className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 py-3 px-4 text-sm font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-600 hover:from-teal-800 hover:to-emerald-700 disabled:opacity-60 rounded-xl shadow-sm transition-all"
                >
                  {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  {isSubmitting
                    ? 'Memproses Transaksi...'
                    : isOfflineMode
                      ? 'Simpan Transaksi ke Antrean Offline'
                      : 'Proses Pembayaran & Cetak Struk'}
                </button>
              </div>
            )}
          </div>

          {/* Thermal ESC/POS Receipt Preview */}
          {lastReceipt && (
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Pratinjau Struk Thermal 58mm (ESC/POS)
                </h3>
                <button
                  type="button"
                  onClick={() => setReceiptModalOrder(lastReceipt)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Cetak / Kirim WA
                </button>
              </div>
              <pre className="text-xs font-mono bg-slate-50 border border-slate-200 rounded p-3.5 whitespace-pre-wrap text-slate-800 leading-relaxed">
{`================================
        ${storeSettings.storeName.toUpperCase()}
     ${lastReceipt.branchName}
================================
No   : ${lastReceipt.orderCode}
Plg  : ${lastReceipt.customerName}
Mode : ${lastReceipt.offlineQueued ? 'OFFLINE QUEUED' : 'ONLINE SYNCED'}
--------------------------------
${lastReceipt.items
  .map((i) => `${i.productName}\n  ${i.qty} x ${formatIDR(i.unitPrice)} = ${formatIDR(i.lineSubtotal)}`)
  .join('\n')}
--------------------------------
Subtotal : ${formatIDR(lastReceipt.itemsSubtotal)}${
  decCompare(lastReceipt.discountTotal, '0.00') > 0
    ? `\nDiskon   : -${formatIDR(lastReceipt.discountTotal)}`
    : ''
}${
  decCompare(lastReceipt.taxTotal, '0.00') > 0
    ? `\n${storeSettings.taxName.padEnd(8)} : ${formatIDR(lastReceipt.taxTotal)}`
    : ''
}${
  decCompare(lastReceipt.shippingCost, '0.00') > 0
    ? `\nOngkir   : ${formatIDR(lastReceipt.shippingCost)}`
    : ''
}${
  lastReceipt.deliveryMethod === 'STORE_COURIER' && lastReceipt.shippingNote
    ? `\nAntar    : ${lastReceipt.shippingNote}`
    : ''
}
TOTAL    : ${formatIDR(lastReceipt.grandTotal)}
${lastReceipt.payments.map((p) => `${p.method.padEnd(9)}: ${formatIDR(p.amount)}`).join('\n')}${
  decCompare(lastCashChange, '0.00') > 0 ? `\nKEMBALI  : ${formatIDR(lastCashChange)}` : ''
}
================================
   Terima kasih atas kunjungan!
================================`}
              </pre>
            </div>
          )}

          {/* Riwayat Transaksi Kasir Terbaru (Reprint / WA) */}
          {recentPosOrders.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <History className="w-4 h-4 text-slate-600" />
                  <h3 className="text-xs font-semibold text-slate-900">
                    Riwayat Transaksi POS Cabang ({recentPosOrders.length} terakhir)
                  </h3>
                </div>
              </div>
              <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                {recentPosOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-slate-900 truncate">
                        {ord.orderCode}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {ord.customerName} · {ord.items.reduce((a, b) => a + b.qty, 0)} item ·{' '}
                        {new Date(ord.createdAt).toLocaleTimeString('id-ID', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-semibold text-slate-800">
                        {formatIDR(ord.grandTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setReceiptModalOrder(ord)}
                        className="px-2 py-1 text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded whitespace-nowrap"
                      >
                        Struk
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sticky Bottom Summary Bar on Android Phone ONLY (< md; Tablet md+ already shows side-by-side POS cart) */}
      {cartLines.length > 0 && (
        <div
          className={`md:hidden fixed inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3.5 pt-2.5 shadow-[0_-6px_24px_rgba(15,23,42,0.1)] no-print ${
            hasBottomNav
              ? 'bottom-[calc(64px+env(safe-area-inset-bottom))] pb-2.5'
              : 'bottom-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
          }`}
        >
          <div className="flex items-center justify-between gap-2 max-w-2xl mx-auto">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-500">
                {cartLines.reduce((acc, l) => acc + l.qty, 0)} item di keranjang POS
              </div>
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 truncate">
                {formatIDR(grandTotal)}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setCameraScanOpen(true)}
                aria-label="Scan barcode kamera"
                className="inline-flex items-center justify-center gap-1 min-h-[40px] px-3 py-2 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg whitespace-nowrap"
              >
                <Camera className="w-4 h-4" />
                <span className="hidden sm:inline">Scan</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  receiptSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg whitespace-nowrap"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                Bayar
              </button>
            </div>
          </div>
        </div>
      )}

      <ProductLabelModal
        open={labelModalOpen}
        onClose={() => setLabelModalOpen(false)}
        branch={branch}
        storeName={storeSettings.storeName}
        variants={variants}
        initialVariantId={labelVariantId}
        onUpdateVariantBarcode={onUpdateVariantBarcode}
      />

      <CameraBarcodeScannerModal
        open={cameraScanOpen}
        onClose={() => setCameraScanOpen(false)}
        onDetected={processScannedCode}
        continuous={true}
        title="Scan Barcode Kasir (Kamera HP)"
        subtitle="Scan beruntun beberapa barang sekaligus, otomatis masuk keranjang."
      />

      <OrderReceiptModal
        order={receiptModalOrder}
        storeSettings={storeSettings}
        defaultFormat="THERMAL_58MM"
        onClose={() => setReceiptModalOrder(null)}
      />

      {/* POS Shift Cash In / Out / Bank Drop Modal */}
      {cashMoveModalOpen && activeShift && onRecordShiftCashMovement && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pos-cashmove-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCashMoveModalOpen(false);
          }}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setCashMoveBusy(true);
              setCashMoveError(null);
              setPosError(null);
              try {
                await onRecordShiftCashMovement(activeShift.id, {
                  type: cashMoveType,
                  amount: parseRupiahToDecimalStr(cashMoveAmount),
                  category: cashMoveCategory,
                  notes: cashMoveNotes,
                });
                setCashMoveModalOpen(false);
                setStatusMessage('Mutasi kas laci berhasil dicatat & langsung masuk pembukuan.');
              } catch (err) {
                setCashMoveError(err instanceof Error ? err.message : 'Gagal mencatat mutasi kas.');
              } finally {
                setCashMoveBusy(false);
              }
            }}
            className="bg-white border border-slate-200 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 id="pos-cashmove-title" className="text-base font-bold text-slate-900">
                  Catat Kas Masuk / Keluar Laci
                </h3>
                <p className="text-xs text-slate-500">
                  Agar uang di laci tetap cocok saat tutup shift tanpa selisih.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCashMoveModalOpen(false)}
                aria-label="Tutup mutasi kas"
                className="p-2 text-slate-400 hover:text-slate-800 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {cashMoveError && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
                {cashMoveError}
              </div>
            )}

            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'CASH_OUT', label: 'Kas Keluar', defaultCat: 'Beli Keperluan Toko' },
                  { id: 'BANK_DROP', label: 'Setor Owner', defaultCat: 'Setor ke Owner / Bank' },
                  { id: 'CASH_IN', label: 'Kas Masuk', defaultCat: 'Tambah Uang Kembalian' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setCashMoveType(opt.id);
                    setCashMoveCategory(opt.defaultCat);
                  }}
                  className={`py-2 px-2 text-xs font-semibold rounded-xl border ${
                    cashMoveType === opt.id
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div>
              <label htmlFor="pos-cm-amount" className="block text-xs font-semibold text-slate-700 mb-1">
                Nominal Uang (Rp)
              </label>
              <input
                id="pos-cm-amount"
                type="text"
                inputMode="numeric"
                required
                value={cashMoveAmount}
                onChange={(e) => setCashMoveAmount(e.target.value)}
                placeholder="Contoh: 25000"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="pos-cm-cat" className="block text-xs font-semibold text-slate-700 mb-1">
                Keperluan
              </label>
              <input
                id="pos-cm-cat"
                type="text"
                required
                value={cashMoveCategory}
                onChange={(e) => setCashMoveCategory(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="pos-cm-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                Keterangan Tambahan
              </label>
              <input
                id="pos-cm-notes"
                type="text"
                value={cashMoveNotes}
                onChange={(e) => setCashMoveNotes(e.target.value)}
                placeholder="Contoh: Beli plastik kresek 2 pak / setor siang"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            {(activeShift.cashMovements?.length ?? 0) > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  Riwayat Mutasi Shift Ini ({activeShift.cashMovements?.length})
                </div>
                {activeShift.cashMovements?.slice(0, 4).map((m) => (
                  <div key={m.id} className="flex justify-between text-xs">
                    <span className="text-slate-700 truncate pr-2">
                      {m.category}{m.notes && m.notes !== '-' ? ` (${m.notes})` : ''}
                    </span>
                    <span
                      className={`font-mono font-semibold shrink-0 ${
                        m.type === 'CASH_IN' ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {m.type === 'CASH_IN' ? '+' : '-'}
                      {formatIDR(m.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCashMoveModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={cashMoveBusy}
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-xl disabled:opacity-60"
              >
                {cashMoveBusy ? 'Menyimpan...' : 'Simpan Mutasi Kas'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Fullscreen-friendly Store QRIS Display Modal for Cashier Counter */}
      {qrisModalOpen && storeSettings.qrisImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pos-qris-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQrisModalOpen(false);
          }}
        >
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 text-center space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 id="pos-qris-title" className="text-sm font-bold text-slate-900">
                Scan QRIS — {storeSettings.storeName}
              </h3>
              <button
                type="button"
                onClick={() => setQrisModalOpen(false)}
                aria-label="Tutup QRIS"
                className="p-1 text-slate-400 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-teal-50 border border-teal-200 rounded-xl py-2.5 px-3">
              <div className="text-[11px] text-teal-800">Nominal Pembayaran QRIS</div>
              <div className="text-xl font-extrabold font-mono text-teal-950 tabular-nums">
                {formatIDR(nonCashRemainder)}
              </div>
            </div>
            <img
              src={storeSettings.qrisImageUrl}
              alt="QRIS Pembayaran Toko"
              className="w-64 h-64 object-contain mx-auto rounded-lg border border-slate-200 bg-white p-2"
            />
            <button
              type="button"
              onClick={() => setQrisModalOpen(false)}
              className="w-full py-2.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Selesai / Kembali ke Kasir
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
