/**
 * Pure Omnichannel Business Logic Engine (Unit-Testable, Zero DOM / UI coupling)
 * Covers:
 * - Nearest-Branch Haversine Routing + Stock Sufficiency
 * - UMKM Shipping Calculator (Pickup, COD, Store Courier per KM + Manual Override)
 * - Optional Tax Calculator (UMKM taxEnabled On/Off)
 * - Tiered Pricing Resolver (Retail / Member / Wholesale)
 * - FIFO & Weighted Average COGS (HPP) Calculator
 * - Order State Machine Validator
 * - Immutable Double-Entry General Ledger Generator (Ready-Stock, Pre-Order, Mixed Carts, COD, Shipping, Inventory Adjustments, Reversal)
 * - Customer Order Privacy Filter
 * - WhatsApp Dynamic Message Template Renderer
 */

import {
  AccountType,
  JournalStatus,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PriceTierType,
} from '../enums';
import {
  decAdd,
  decCompare,
  decDivInt,
  decEquals,
  decMulInt,
  decPercent,
  decSub,
  decSum,
  formatIDR,
  type DecimalStr,
} from '../decimal';
import type {
  BranchItem,
  BranchStockItem,
  DeliveryMethod,
  EnabledPriceTiersConfig,
  FifoBatch,
  JournalEntryItem,
  JournalLineItem,
  OrderItemRecord,
  PoPaymentPolicy,
  PosShiftCashMovement,
  ProductVariantItem,
  StoreSettings,
  VoucherItem,
} from '../types/omnichannel';

function sanitizeBranchTag(branchId: string): string {
  const cleaned = branchId.replace(/^br[-_]?/i, '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (cleaned || branchId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || 'MAIN').slice(0, 6);
}

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  storeName: 'Tokoku UMKM',
  storeWhatsapp: '628119001001',
  bankAccountInfo: '',
  qrisImageUrl: '',
  onlinePaymentVerification: 'AUTO_PAID',
  simpleMode: true,
  taxEnabled: false,
  taxName: 'PPN',
  taxRatePercent: '11.00',
  shippingRatePerKm: '2500.00',
  minShippingFee: '5000.00',
  freeShippingRadiusKm: 0,
  poPaymentPolicy: 'DP_OR_FULL',
  poDpPercent: '30.00',
  enabledPaymentMethods: {
    QRIS: true,
    VIRTUAL_ACCOUNT: true,
    COD: true,
    CARD_DEBIT_CREDIT: true,
    CASH: true,
    E_WALLET: true,
    BANK_TRANSFER: true,
  },
  enabledPriceTiers: {
    MEMBER: true,
    WHOLESALE: true,
  },
  updatedAt: '2026-12-08T00:00:00.000Z',
};

export function isPaymentMethodEnabled(
  method: PaymentMethod,
  settings: Pick<StoreSettings, 'enabledPaymentMethods'>
): boolean {
  const cfg = settings.enabledPaymentMethods ?? DEFAULT_STORE_SETTINGS.enabledPaymentMethods;
  switch (method) {
    case PaymentMethod.QRIS:
      return cfg.QRIS;
    case PaymentMethod.VIRTUAL_ACCOUNT:
      return cfg.VIRTUAL_ACCOUNT;
    case PaymentMethod.COD:
      return cfg.COD;
    case PaymentMethod.CREDIT_CARD:
    case PaymentMethod.DEBIT_CARD:
      return cfg.CARD_DEBIT_CREDIT;
    case PaymentMethod.CASH:
      return cfg.CASH;
    case PaymentMethod.E_WALLET:
      return cfg.E_WALLET;
    case PaymentMethod.BANK_TRANSFER:
      return cfg.BANK_TRANSFER;
    default:
      return true;
  }
}

export function resolveEffectivePoPolicy(
  variant: Pick<ProductVariantItem, 'poPaymentPolicy' | 'preorderMinDpPercent'> | undefined,
  settings: Pick<StoreSettings, 'poPaymentPolicy' | 'poDpPercent'>
): { policy: PoPaymentPolicy; dpPercent: DecimalStr } {
  const policy: PoPaymentPolicy =
    variant?.poPaymentPolicy ?? settings.poPaymentPolicy ?? 'DP_OR_FULL';
  const dpPercent: DecimalStr = variant?.poPaymentPolicy
    ? (variant.preorderMinDpPercent ?? settings.poDpPercent ?? '30.00')
    : (settings.poDpPercent ?? variant?.preorderMinDpPercent ?? '30.00');
  return { policy, dpPercent };
}

// ============================================================================
// 1. HAVERSINE DISTANCE & NEAREST BRANCH ROUTING
// ============================================================================

export function calculateHaversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.min(
    1,
    Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  );
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(R * c * 10) / 10;
}

export interface BranchRoutingCandidate {
  branch: BranchItem;
  distanceKm: number;
  hasSufficientStock: boolean;
}

export function selectNearestFulfillmentBranch(
  buyerLat: number,
  buyerLon: number,
  branches: BranchItem[],
  stocks: BranchStockItem[],
  requiredItems: Array<{ variantId: string; qty: number; isPreorder: boolean }>
): BranchRoutingCandidate | null {
  const activeBranches = branches.filter((b) => b.isActive);
  if (activeBranches.length === 0) return null;

  const candidates: BranchRoutingCandidate[] = activeBranches.map((branch) => {
    const distanceKm = calculateHaversineKm(
      buyerLat,
      buyerLon,
      branch.latitude,
      branch.longitude
    );
    const hasSufficientStock = requiredItems.every((req) => {
      if (req.isPreorder) return true; // PO allowed even when physical stock = 0
      const stock = stocks.find(
        (s) => s.branchId === branch.id && s.variantId === req.variantId
      );
      if (!stock) return false;
      const available = stock.physicalQty - stock.lockedQty;
      return available >= req.qty;
    });
    return { branch, distanceKm, hasSufficientStock };
  });

  candidates.sort((a, b) => {
    if (a.hasSufficientStock !== b.hasSufficientStock) {
      return a.hasSufficientStock ? -1 : 1;
    }
    return a.distanceKm - b.distanceKm;
  });

  return candidates[0] ?? null;
}

// ============================================================================
// 2. UMKM SHIPPING CALCULATOR (PICKUP, COD, STORE COURIER PER KM + MANUAL)
//    & OPTIONAL TAX CALCULATOR
// ============================================================================

export interface UmkmShippingResult {
  deliveryMethod: DeliveryMethod;
  cost: DecimalStr;
  courierLabel: string;
  shippingNote: string;
  distanceKm: number;
}

export function calculateUmkmShippingFee(
  deliveryMethod: DeliveryMethod,
  distanceKm: number,
  settings: StoreSettings,
  manualOverride?: {
    cost?: DecimalStr;
    shippingNote?: string;
  }
): UmkmShippingResult {
  const safeDistance = Number.isFinite(distanceKm) && distanceKm >= 0 ? Math.round(distanceKm * 10) / 10 : 0;

  if (deliveryMethod === 'PICKUP') {
    const note = manualOverride?.shippingNote?.trim() || 'Ambil langsung di cabang (Gratis Ongkir)';
    return {
      deliveryMethod: 'PICKUP',
      cost: '0.00',
      courierLabel: 'Ambil di Toko (Pickup)',
      shippingNote: note,
      distanceKm: 0,
    };
  }

  if (deliveryMethod === 'COD') {
    const baseLabel = 'COD / Ketemuan (Bayar di Tempat)';
    if (manualOverride?.cost !== undefined && manualOverride.cost.trim() !== '') {
      const normalized = decAdd(manualOverride.cost, '0.00');
      if (decCompare(normalized, '0.00') < 0) {
        throw new Error('Nominal ongkos kirim manual tidak boleh negatif.');
      }
      return {
        deliveryMethod: 'COD',
        cost: normalized,
        courierLabel: baseLabel,
        shippingNote:
          manualOverride.shippingNote?.trim() ||
          (decCompare(normalized, '0.00') > 0
            ? `${baseLabel} (Biaya antar/ketemuan disepakati)`
            : 'COD / Ketemuan di lokasi kesepakatan (Gratis Ongkir)'),
        distanceKm: 0,
      };
    }
    return {
      deliveryMethod: 'COD',
      cost: '0.00',
      courierLabel: baseLabel,
      shippingNote:
        manualOverride?.shippingNote?.trim() ||
        'COD / Ketemuan di lokasi kesepakatan (Gratis Ongkir)',
      distanceKm: 0,
    };
  }

  const baseLabel = 'Antar / Kurir Toko';

  // Manual override takes precedence when valid >= 0.00
  if (manualOverride?.cost !== undefined && manualOverride.cost.trim() !== '') {
    const normalized = decAdd(manualOverride.cost, '0.00');
    if (decCompare(normalized, '0.00') < 0) {
      throw new Error('Nominal ongkos kirim manual tidak boleh negatif.');
    }
    const note =
      manualOverride.shippingNote?.trim() ||
      `${baseLabel} (Tarif manual${safeDistance > 0 ? ` · ${safeDistance} km` : ''})`;
    return {
      deliveryMethod,
      cost: normalized,
      courierLabel: baseLabel,
      shippingNote: note,
      distanceKm: safeDistance,
    };
  }

  // Free shipping radius check
  if (settings.freeShippingRadiusKm > 0 && safeDistance <= settings.freeShippingRadiusKm) {
    return {
      deliveryMethod,
      cost: '0.00',
      courierLabel: baseLabel,
      shippingNote:
        manualOverride?.shippingNote?.trim() ||
        `${baseLabel} (${safeDistance} km · Gratis ongkir radius ≤ ${settings.freeShippingRadiusKm} km)`,
      distanceKm: safeDistance,
    };
  }

  const billableKm = Math.max(1, Math.ceil(safeDistance));
  const byDistance = decMulInt(settings.shippingRatePerKm, billableKm);
  const effectiveCost =
    decCompare(byDistance, settings.minShippingFee) >= 0 ? byDistance : settings.minShippingFee;

  const defaultNote = `${baseLabel} (${safeDistance > 0 ? `${safeDistance} km` : '1 km'} × ${formatIDR(settings.shippingRatePerKm)}/km)`;
  return {
    deliveryMethod,
    cost: effectiveCost,
    courierLabel: baseLabel,
    shippingNote: manualOverride?.shippingNote?.trim() || defaultNote,
    distanceKm: safeDistance,
  };
}

export function calculateOptionalTax(
  taxableAmount: DecimalStr,
  settings: Pick<StoreSettings, 'taxEnabled' | 'taxRatePercent'>
): DecimalStr {
  if (!settings.taxEnabled) {
    return '0.00';
  }
  if (decCompare(taxableAmount, '0.00') <= 0) {
    return '0.00';
  }
  return decPercent(taxableAmount, settings.taxRatePercent);
}

// Legacy shipping quotes retained for backward compatibility with existing views/tests until Tahap 3
export interface ShippingQuote {
  courierCode: string;
  serviceName: string;
  billableWeightKg: number;
  estimatedDays: string;
  cost: DecimalStr;
}

export function calculateShippingQuotes(
  distanceKm: number,
  items: Array<{
    qty: number;
    weightGrams: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  }>
): ShippingQuote[] {
  let totalActualGrams = 0;
  let totalVolumetricGrams = 0;

  for (const item of items) {
    totalActualGrams += item.weightGrams * item.qty;
    const volKg = (item.lengthCm * item.widthCm * item.heightCm) / 6000;
    totalVolumetricGrams += Math.ceil(volKg * 1000) * item.qty;
  }

  const billableGrams = Math.max(totalActualGrams + 150, totalVolumetricGrams + 150);
  const billableKg = Math.max(1, Math.ceil(billableGrams / 1000));

  const distanceBand = distanceKm <= 25 ? 1 : distanceKm <= 200 ? 2 : distanceKm <= 800 ? 3 : 4;
  const regRatePerKg =
    distanceBand === 1 ? '10000.00' : distanceBand === 2 ? '16000.00' : distanceBand === 3 ? '24000.00' : '34000.00';
  const expressRatePerKg =
    distanceBand === 1 ? '18000.00' : distanceBand === 2 ? '28000.00' : distanceBand === 3 ? '42000.00' : '58000.00';

  const quotes: ShippingQuote[] = [
    {
      courierCode: 'JNE',
      serviceName: 'JNE Reguler',
      billableWeightKg: billableKg,
      estimatedDays: distanceBand <= 2 ? '1–2 hari' : '2–4 hari',
      cost: decMulInt(regRatePerKg, billableKg),
    },
    {
      courierCode: 'SICEPAT',
      serviceName: 'SiCepat BEST (Next Day)',
      billableWeightKg: billableKg,
      estimatedDays: '1 hari',
      cost: decMulInt(expressRatePerKg, billableKg),
    },
  ];

  if (distanceKm <= 40) {
    const instantBase = decAdd('22000.00', decMulInt('2500.00', Math.max(0, Math.ceil(distanceKm - 5))));
    quotes.unshift({
      courierCode: 'INSTANT',
      serviceName: 'Kurir Instan Cabang (3 Jam)',
      billableWeightKg: billableKg,
      estimatedDays: 'Hari ini (2–3 jam)',
      cost: instantBase,
    });
  }

  return quotes;
}

// ============================================================================
// 3. TIERED PRICING RESOLVER
// ============================================================================

export function resolveUnitPrice(
  variant: ProductVariantItem,
  qty: number,
  tierType: PriceTierType,
  enabledTiers?: EnabledPriceTiersConfig
): DecimalStr {
  const wholesaleOn = enabledTiers?.WHOLESALE ?? true;
  const memberOn = enabledTiers?.MEMBER ?? true;
  if (wholesaleOn && (tierType === PriceTierType.WHOLESALE || qty >= variant.wholesaleMinQty)) {
    return variant.wholesalePrice;
  }
  if (memberOn && tierType === PriceTierType.MEMBER) {
    return variant.memberPrice;
  }
  return variant.basePrice;
}

// ============================================================================
// 4. HPP / COGS VALUATION (FIFO & WEIGHTED AVERAGE)
// ============================================================================

export interface FifoConsumeResult {
  totalCogs: DecimalStr;
  unitCogsAverage: DecimalStr;
  updatedBatches: FifoBatch[];
}

export function calculateFifoCogs(
  batches: FifoBatch[],
  qtyToConsume: number,
  fallbackUnitCost: DecimalStr
): FifoConsumeResult {
  if (qtyToConsume <= 0) {
    return {
      totalCogs: '0.00',
      unitCogsAverage: '0.00',
      updatedBatches: batches.map((b) => ({ ...b })),
    };
  }

  const sorted = [...batches]
    .map((b) => ({ ...b }))
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));

  let remainingNeed = qtyToConsume;
  let cogsAccum: DecimalStr = '0.00';

  for (const batch of sorted) {
    if (remainingNeed <= 0) break;
    if (batch.remainingQty <= 0) continue;
    const take = Math.min(batch.remainingQty, remainingNeed);
    cogsAccum = decAdd(cogsAccum, decMulInt(batch.unitCost, take));
    batch.remainingQty -= take;
    remainingNeed -= take;
  }

  if (remainingNeed > 0) {
    cogsAccum = decAdd(cogsAccum, decMulInt(fallbackUnitCost, remainingNeed));
  }

  return {
    totalCogs: cogsAccum,
    unitCogsAverage: decDivInt(cogsAccum, qtyToConsume),
    updatedBatches: sorted.filter((b) => b.remainingQty > 0),
  };
}

export function calculateWeightedAverageCost(
  currentQty: number,
  currentWeightedAvgCost: DecimalStr,
  incomingQty: number,
  incomingUnitCost: DecimalStr
): DecimalStr {
  if (currentQty <= 0) return incomingUnitCost;
  const newTotalQty = currentQty + incomingQty;
  if (newTotalQty <= 0) return incomingUnitCost;
  const currentVal = decMulInt(currentWeightedAvgCost, currentQty);
  const incomingVal = decMulInt(incomingUnitCost, incomingQty);
  return decDivInt(decAdd(currentVal, incomingVal), newTotalQty);
}

// ============================================================================
// 5. ORDER STATE MACHINE
// ============================================================================

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.PAID, OrderStatus.PACKED, OrderStatus.CANCELLED],
  [OrderStatus.PAID]: [OrderStatus.PACKED, OrderStatus.REFUNDED, OrderStatus.CANCELLED],
  [OrderStatus.PACKED]: [OrderStatus.SHIPPED, OrderStatus.COMPLETED, OrderStatus.REFUNDED],
  [OrderStatus.SHIPPED]: [OrderStatus.COMPLETED, OrderStatus.REFUNDED],
  [OrderStatus.COMPLETED]: [],
  [OrderStatus.CANCELLED]: [],
  [OrderStatus.REFUNDED]: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

// ============================================================================
// 6. GATEWAY FEE & DOUBLE-ENTRY GENERAL LEDGER GENERATOR
// ============================================================================

export function calculateGatewayFee(method: PaymentMethod, amount: DecimalStr): DecimalStr {
  if (decCompare(amount, '0.00') <= 0) {
    return '0.00';
  }
  switch (method) {
    case PaymentMethod.CASH:
    case PaymentMethod.COD:
    case PaymentMethod.BANK_TRANSFER:
      return '0.00';
    case PaymentMethod.QRIS:
      return decPercent(amount, '0.70');
    case PaymentMethod.VIRTUAL_ACCOUNT:
      return '4000.00';
    case PaymentMethod.E_WALLET:
      return decPercent(amount, '1.50');
    case PaymentMethod.CREDIT_CARD:
      return decAdd(decPercent(amount, '2.90'), '2000.00');
    case PaymentMethod.DEBIT_CARD:
      return decPercent(amount, '0.15');
    default:
      return '0.00';
  }
}

export function generateDoubleEntryJournalForOrder(
  order: OrderItemRecord,
  journalSequence: number,
  taxName = 'PPN',
  taxRatePercent?: DecimalStr
): JournalEntryItem {
  const journalNumber = `JRN-${sanitizeBranchTag(order.branchId)}-${String(journalSequence).padStart(4, '0')}`;
  const lines: JournalLineItem[] = [];
  const hasCashPayment = order.payments.some(
    (p) => p.method === PaymentMethod.CASH && decCompare(p.amount, '0.00') > 0
  );
  const rawNonCashPaid = decSum(
    order.payments.filter((p) => p.method !== PaymentMethod.CASH).map((p) => p.amount)
  );
  const isCashOnly = hasCashPayment && decCompare(rawNonCashPaid, '0.00') === 0;
  const isSplitCashAndNonCash = hasCashPayment && decCompare(rawNonCashPaid, '0.00') > 0;

  const pushReceiptLines = (cashMemo: string, bankMemo: string, shortfallMemo: string) => {
    if (decCompare(order.paidAmount, '0.00') <= 0) return;
    if (isSplitCashAndNonCash) {
      const effectiveNonCash =
        decCompare(rawNonCashPaid, order.paidAmount) > 0 ? order.paidAmount : rawNonCashPaid;
      const effectiveCash = decSub(order.paidAmount, effectiveNonCash);
      const netNonCash = decSub(effectiveNonCash, order.gatewayAdminFee);
      if (decCompare(effectiveCash, '0.00') > 0) {
        lines.push({
          accountCode: '1101',
          accountName: 'Kas Laci Cabang (POS)',
          accountType: AccountType.ASSET,
          debit: effectiveCash,
          credit: '0.00',
          memo: cashMemo,
        });
      }
      if (decCompare(netNonCash, '0.00') > 0) {
        lines.push({
          accountCode: '1102',
          accountName: 'Piutang Payment Gateway / Bank',
          accountType: AccountType.ASSET,
          debit: netNonCash,
          credit: '0.00',
          memo: bankMemo,
        });
      } else if (decCompare(netNonCash, '0.00') < 0) {
        lines.push({
          accountCode: '1102',
          accountName: 'Piutang Payment Gateway / Bank',
          accountType: AccountType.ASSET,
          debit: '0.00',
          credit: decSub('0.00', netNonCash),
          memo: shortfallMemo,
        });
      }
      return;
    }

    const code = isCashOnly ? '1101' : '1102';
    const name = isCashOnly ? 'Kas Laci Cabang (POS)' : 'Piutang Payment Gateway / Bank';
    const netReceived = decSub(order.paidAmount, order.gatewayAdminFee);
    if (decCompare(netReceived, '0.00') > 0) {
      lines.push({
        accountCode: code,
        accountName: name,
        accountType: AccountType.ASSET,
        debit: netReceived,
        credit: '0.00',
        memo: isCashOnly ? cashMemo : bankMemo,
      });
    } else if (decCompare(netReceived, '0.00') < 0) {
      lines.push({
        accountCode: code,
        accountName: name,
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: decSub('0.00', netReceived),
        memo: shortfallMemo,
      });
    }
  };

  const hasReadyLines = order.items.some((i) => !i.isPreorder);
  const hasPreorderLines = order.items.some((i) => Boolean(i.isPreorder));
  const isPurePreOrder = order.orderType === OrderType.PRE_ORDER && !hasReadyLines;

  if (isPurePreOrder) {
    // Pure Pre-Order: book received payment as Unearned Revenue (2103); if COD unpaid, book Piutang COD (1103)
    pushReceiptLines(
      `Penerimaan tunai PO ${order.orderCode}`,
      `Penerimaan pembayaran PO ${order.orderCode}`,
      `Selisih biaya gateway melebihi nominal PO ${order.orderCode}`
    );
    if (decCompare(order.gatewayAdminFee, '0.00') > 0) {
      lines.push({
        accountCode: '6102',
        accountName: 'Biaya Admin Payment Gateway',
        accountType: AccountType.EXPENSE,
        debit: order.gatewayAdminFee,
        credit: '0.00',
        memo: `Potongan biaya gateway PO ${order.orderCode}`,
      });
    }
    if (decCompare(order.paidAmount, '0.00') > 0) {
      lines.push({
        accountCode: '2103',
        accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
        accountType: AccountType.LIABILITY,
        debit: '0.00',
        credit: order.paidAmount,
        memo: `Kewajiban PO ${order.orderCode} (${order.preorderPaymentOption ?? 'FULL'})`,
      });
    } else if (decCompare(order.grandTotal, '0.00') > 0) {
      // Unpaid COD / Pending PO
      lines.push({
        accountCode: '1103',
        accountName: 'Piutang Pelanggan / COD',
        accountType: AccountType.ASSET,
        debit: order.grandTotal,
        credit: '0.00',
        memo: `Piutang PO ${order.orderCode}`,
      });
      lines.push({
        accountCode: '2103',
        accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
        accountType: AccountType.LIABILITY,
        debit: '0.00',
        credit: order.grandTotal,
        memo: `Komitmen PO ${order.orderCode}`,
      });
    }
  } else {
    // Ready-Stock or Mixed (Ready-Stock + Pre-Order) Order
    // Debit side: Net Cash/Gateway received + Gateway Fee + Piutang COD/Sisa (remainingBalance)
    pushReceiptLines(
      `Penerimaan tunai ${order.channel} ${order.orderCode}`,
      `Penerimaan bersih ${order.channel} ${order.orderCode}`,
      `Selisih biaya gateway melebihi pembayaran ${order.orderCode}`
    );

    if (decCompare(order.gatewayAdminFee, '0.00') > 0) {
      lines.push({
        accountCode: '6102',
        accountName: 'Biaya Admin Payment Gateway',
        accountType: AccountType.EXPENSE,
        debit: order.gatewayAdminFee,
        credit: '0.00',
        memo: `Potongan MDR/admin gateway ${order.orderCode}`,
      });
    }

    if (decCompare(order.remainingBalance, '0.00') > 0) {
      lines.push({
        accountCode: '1103',
        accountName:
          order.deliveryMethod === 'COD'
            ? 'Piutang COD (Bayar di Tempat)'
            : 'Piutang Pelanggan (Sisa Tagihan)',
        accountType: AccountType.ASSET,
        debit: order.remainingBalance,
        credit: '0.00',
        memo: `Tagihan belum lunas ${order.orderCode}`,
      });
    }

    // Credit side: Ready-Stock Revenue (4101) + Pre-Order Unearned Revenue (2103) + Optional Tax (2102) + Shipping (4102)
    if (hasReadyLines && hasPreorderLines) {
      const readySubtotal = decSum(
        order.items.filter((i) => !i.isPreorder).map((i) => i.lineSubtotal)
      );
      const preorderSubtotal = decSum(
        order.items.filter((i) => Boolean(i.isPreorder)).map((i) => i.lineSubtotal)
      );
      const discountOnReady =
        decCompare(order.discountTotal, readySubtotal) > 0 ? readySubtotal : order.discountTotal;
      const discountOnPreorder = decSub(order.discountTotal, discountOnReady);
      const netReadyRevenue = decSub(readySubtotal, discountOnReady);
      const netPreorderRevenue = decSub(preorderSubtotal, discountOnPreorder);

      if (decCompare(netReadyRevenue, '0.00') > 0) {
        lines.push({
          accountCode: '4101',
          accountName: 'Pendapatan Penjualan',
          accountType: AccountType.REVENUE,
          debit: '0.00',
          credit: netReadyRevenue,
          memo: `Penjualan item Ready-Stock ${order.orderCode}`,
        });
      }
      if (decCompare(netPreorderRevenue, '0.00') > 0) {
        lines.push({
          accountCode: '2103',
          accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
          accountType: AccountType.LIABILITY,
          debit: '0.00',
          credit: netPreorderRevenue,
          memo: `Porsi Pre-Order pada pesanan campuran ${order.orderCode}`,
        });
      }
    } else {
      const netSalesRevenue = decSub(order.itemsSubtotal, order.discountTotal);
      if (decCompare(netSalesRevenue, '0.00') > 0) {
        lines.push({
          accountCode: '4101',
          accountName: 'Pendapatan Penjualan',
          accountType: AccountType.REVENUE,
          debit: '0.00',
          credit: netSalesRevenue,
          memo: `Penjualan Ready-Stock ${order.orderCode}`,
        });
      }
    }

    // Only emit Tax Liability (2102) when taxTotal > 0 (i.e. taxEnabled === true)
    if (decCompare(order.taxTotal, '0.00') > 0) {
      const rateSuffix = taxRatePercent ? ` (${taxRatePercent}%)` : '';
      lines.push({
        accountCode: '2102',
        accountName: `Utang ${taxName} Keluaran${rateSuffix}`,
        accountType: AccountType.LIABILITY,
        debit: '0.00',
        credit: order.taxTotal,
        memo: `${taxName}${rateSuffix} keluaran ${order.orderCode}`,
      });
    }

    // Shipping revenue / pass-through shipping account
    if (decCompare(order.shippingCost, '0.00') > 0) {
      lines.push({
        accountCode: '4102',
        accountName: 'Pendapatan Jasa Kirim / Titipan Ongkir',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: order.shippingCost,
        memo: `${order.shippingNote || order.courierName} (${order.orderCode})`,
      });
    }

    // COGS & Inventory reduction strictly for Ready-Stock portion (order.totalCogs)
    if (decCompare(order.totalCogs, '0.00') > 0) {
      lines.push({
        accountCode: '5101',
        accountName: 'Harga Pokok Penjualan (HPP)',
        accountType: AccountType.COGS,
        debit: order.totalCogs,
        credit: '0.00',
        memo: `Pengakuan HPP item Ready-Stock ${order.orderCode}`,
      });
      lines.push({
        accountCode: '1201',
        accountName: 'Persediaan Barang Dagang',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: order.totalCogs,
        memo: `Pengurangan persediaan cabang ${order.branchName}`,
      });
    }
  }

  const totalDebit = decSum(lines.map((l) => l.debit));
  const totalCredit = decSum(lines.map((l) => l.credit));

  if (!decEquals(totalDebit, totalCredit)) {
    throw new Error(
      `Double-Entry GL imbalance on ${order.orderCode}: debit=${totalDebit} vs credit=${totalCredit}`
    );
  }

  return {
    id: `jrn-${Date.now()}-${journalSequence}`,
    journalNumber,
    branchId: order.branchId,
    branchName: order.branchName,
    entryDate: order.createdAt,
    description: isPurePreOrder
      ? `Penerimaan Pre-Order ${order.orderCode} (${order.customerName})`
      : hasReadyLines && hasPreorderLines
        ? `Penjualan Campuran Ready+PO ${order.orderCode} (${order.customerName})`
        : `Penjualan ${order.channel} ${order.orderCode} (${order.customerName})`,
    referenceType: isPurePreOrder ? 'PO_DP_RECEIPT' : 'SALE_READY',
    referenceId: order.orderCode,
    status: JournalStatus.POSTED,
    totalDebit,
    totalCredit,
    lines,
  };
}

/**
 * Generates a balanced Double-Entry GL journal for manual inventory adjustments / stock opname.
 */
export function generateInventoryAdjustmentJournal(params: {
  branchId: string;
  branchName: string;
  sku: string;
  productName: string;
  qtyDelta: number;
  unitCost: DecimalStr;
  notes: string;
  journalSequence: number;
}): JournalEntryItem {
  const absQty = Math.abs(params.qtyDelta);
  const amount = decMulInt(params.unitCost, absQty);
  const journalNumber = `JRN-${sanitizeBranchTag(params.branchId)}-ADJ-${String(params.journalSequence).padStart(4, '0')}`;

  const lines: JournalLineItem[] =
    params.qtyDelta >= 0
      ? [
          {
            accountCode: '1201',
            accountName: 'Persediaan Barang Dagang',
            accountType: AccountType.ASSET,
            debit: amount,
            credit: '0.00',
            memo: `Stok masuk ${params.sku} (+${absQty} pcs): ${params.notes}`,
          },
          {
            accountCode: '2101',
            accountName: 'Utang Usaha / Penyesuaian Persediaan',
            accountType: AccountType.LIABILITY,
            debit: '0.00',
            credit: amount,
            memo: `Penambahan persediaan ${params.productName}`,
          },
        ]
      : [
          {
            accountCode: '5102',
            accountName: 'Beban Selisih / Penyusutan Persediaan',
            accountType: AccountType.EXPENSE,
            debit: amount,
            credit: '0.00',
            memo: `Opname keluar ${params.sku} (-${absQty} pcs): ${params.notes}`,
          },
          {
            accountCode: '1201',
            accountName: 'Persediaan Barang Dagang',
            accountType: AccountType.ASSET,
            debit: '0.00',
            credit: amount,
            memo: `Pengurangan persediaan ${params.productName}`,
          },
        ];

  return {
    id: `jrn-adj-${Date.now()}-${params.journalSequence}`,
    journalNumber,
    branchId: params.branchId,
    branchName: params.branchName,
    entryDate: new Date().toISOString(),
    description: `Penyesuaian Stok ${params.sku} (${params.qtyDelta > 0 ? `+${params.qtyDelta}` : params.qtyDelta} pcs)`,
    referenceType: 'INVENTORY_ADJUSTMENT',
    referenceId: params.sku,
    status: JournalStatus.POSTED,
    totalDebit: amount,
    totalCredit: amount,
    lines,
  };
}

/**
 * Generates a balanced Double-Entry GL journal when an unpaid COD / manual transfer /
 * Pre-Order remaining balance is settled (confirmed PAID).
 */
export function generatePaymentSettlementJournal(params: {
  order: OrderItemRecord;
  amountSettled: DecimalStr;
  paymentMethod: PaymentMethod;
  gatewayFee: DecimalStr;
  journalSequence: number;
  isPreorderDeposit: boolean;
  receivableCreditAmount?: DecimalStr;
}): JournalEntryItem {
  const {
    order,
    amountSettled,
    paymentMethod,
    gatewayFee,
    journalSequence,
    isPreorderDeposit,
    receivableCreditAmount,
  } = params;
  const journalNumber = `JRN-${sanitizeBranchTag(order.branchId)}-PAY-${String(journalSequence).padStart(4, '0')}`;
  const isCash = paymentMethod === PaymentMethod.CASH || paymentMethod === PaymentMethod.COD;
  const cashCode = isCash ? '1101' : '1102';
  const cashName = isCash ? 'Kas Laci Cabang / Kurir COD' : 'Bank / Payment Gateway';
  const netCash = decSub(amountSettled, gatewayFee);

  const lines: JournalLineItem[] = [];
  if (decCompare(netCash, '0.00') > 0) {
    lines.push({
      accountCode: cashCode,
      accountName: cashName,
      accountType: AccountType.ASSET,
      debit: netCash,
      credit: '0.00',
      memo: `Pelunasan ${paymentMethod} pesanan ${order.orderCode}`,
    });
  } else if (decCompare(netCash, '0.00') < 0) {
    lines.push({
      accountCode: cashCode,
      accountName: cashName,
      accountType: AccountType.ASSET,
      debit: '0.00',
      credit: decSub('0.00', netCash),
      memo: `Selisih biaya gateway pelunasan ${order.orderCode}`,
    });
  }
  if (decCompare(gatewayFee, '0.00') > 0) {
    lines.push({
      accountCode: '6102',
      accountName: 'Biaya Admin Payment Gateway',
      accountType: AccountType.EXPENSE,
      debit: gatewayFee,
      credit: '0.00',
      memo: `Biaya gateway pelunasan ${order.orderCode}`,
    });
  }

  const splitReceivable =
    isPreorderDeposit &&
    receivableCreditAmount &&
    decCompare(receivableCreditAmount, '0.00') > 0 &&
    decCompare(receivableCreditAmount, amountSettled) < 0
      ? receivableCreditAmount
      : undefined;

  if (splitReceivable) {
    const depositRemainder = decSub(amountSettled, splitReceivable);
    lines.push({
      accountCode: '1103',
      accountName: 'Piutang Pelanggan / COD',
      accountType: AccountType.ASSET,
      debit: '0.00',
      credit: splitReceivable,
      memo: `Pelunasan piutang terkait Pre-Order ${order.orderCode}`,
    });
    lines.push({
      accountCode: '2103',
      accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
      accountType: AccountType.LIABILITY,
      debit: '0.00',
      credit: depositRemainder,
      memo: `Pelunasan sisa Pre-Order ${order.orderCode}`,
    });
  } else {
    lines.push({
      accountCode: isPreorderDeposit ? '2103' : '1103',
      accountName: isPreorderDeposit
        ? 'Pendapatan Diterima Dimuka (Pre-Order)'
        : 'Piutang Pelanggan / COD',
      accountType: isPreorderDeposit ? AccountType.LIABILITY : AccountType.ASSET,
      debit: '0.00',
      credit: amountSettled,
      memo: isPreorderDeposit
        ? `Pelunasan sisa Pre-Order ${order.orderCode}`
        : `Pelunasan piutang COD/transfer ${order.orderCode}`,
    });
  }

  const totalDebit = decSum(lines.map((l) => l.debit));
  const totalCredit = decSum(lines.map((l) => l.credit));
  if (!decEquals(totalDebit, totalCredit)) {
    throw new Error(
      `Payment settlement GL imbalance on ${order.orderCode}: debit=${totalDebit} vs credit=${totalCredit}`
    );
  }

  return {
    id: `jrn-pay-${Date.now()}-${journalSequence}`,
    journalNumber,
    branchId: order.branchId,
    branchName: order.branchName,
    entryDate: new Date().toISOString(),
    description: `Pelunasan Pembayaran ${order.orderCode} (${paymentMethod})`,
    referenceType: 'PAYMENT_SETTLEMENT',
    referenceId: order.orderCode,
    status: JournalStatus.POSTED,
    totalDebit,
    totalCredit,
    lines,
  };
}

/**
 * Recognizes Revenue & COGS when a Pre-Order is fulfilled (SHIPPED / COMPLETED):
 * moves Unearned Revenue (2103) -> Sales Revenue (4101), optional Tax (2102),
 * Shipping (4102), and books COGS (5101) / Inventory (1201).
 */
export function generatePreorderFulfillmentJournal(params: {
  order: OrderItemRecord;
  poCogsTotal: DecimalStr;
  journalSequence: number;
  taxName?: string;
  taxRatePercent?: DecimalStr;
}): JournalEntryItem {
  const { order, poCogsTotal, journalSequence, taxName = 'PPN', taxRatePercent } = params;
  const journalNumber = `JRN-${sanitizeBranchTag(order.branchId)}-PO-${String(journalSequence).padStart(4, '0')}`;
  const lines: JournalLineItem[] = [];

  const isPurePreOrder = order.orderType === OrderType.PRE_ORDER && order.items.every((i) => i.isPreorder);

  if (isPurePreOrder) {
    // Reclassify full order grandTotal from Unearned Revenue (2103) to Revenue/Tax/Shipping
    if (decCompare(order.grandTotal, '0.00') > 0) {
      lines.push({
        accountCode: '2103',
        accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
        accountType: AccountType.LIABILITY,
        debit: order.grandTotal,
        credit: '0.00',
        memo: `Pengakuan realisasi Pre-Order ${order.orderCode}`,
      });
    }
    const netSales = decSub(order.itemsSubtotal, order.discountTotal);
    if (decCompare(netSales, '0.00') > 0) {
      lines.push({
        accountCode: '4101',
        accountName: 'Pendapatan Penjualan',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: netSales,
        memo: `Pendapatan realisasi PO ${order.orderCode}`,
      });
    }
    if (decCompare(order.taxTotal, '0.00') > 0) {
      const rateSuffix = taxRatePercent ? ` (${taxRatePercent}%)` : '';
      lines.push({
        accountCode: '2102',
        accountName: `Utang ${taxName} Keluaran${rateSuffix}`,
        accountType: AccountType.LIABILITY,
        debit: '0.00',
        credit: order.taxTotal,
        memo: `${taxName}${rateSuffix} realisasi PO ${order.orderCode}`,
      });
    }
    if (decCompare(order.shippingCost, '0.00') > 0) {
      lines.push({
        accountCode: '4102',
        accountName: 'Pendapatan Jasa Kirim / Titipan Ongkir',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: order.shippingCost,
        memo: `Jasa kirim realisasi PO ${order.orderCode}`,
      });
    }
  } else {
    // Mixed cart: reclassify net PO items subtotal (after proportional PO discount) from 2103 -> 4101
    const readySubtotal = decSum(
      order.items.filter((i) => !i.isPreorder).map((i) => i.lineSubtotal)
    );
    const poSubtotal = decSum(
      order.items.filter((i) => Boolean(i.isPreorder)).map((i) => i.lineSubtotal)
    );
    const discountOnReady =
      decCompare(order.discountTotal, readySubtotal) > 0 ? readySubtotal : order.discountTotal;
    const discountOnPreorder = decSub(order.discountTotal, discountOnReady);
    const netPoRevenue = decSub(poSubtotal, discountOnPreorder);
    if (decCompare(netPoRevenue, '0.00') > 0) {
      lines.push({
        accountCode: '2103',
        accountName: 'Pendapatan Diterima Dimuka (Pre-Order)',
        accountType: AccountType.LIABILITY,
        debit: netPoRevenue,
        credit: '0.00',
        memo: `Realisasi item PO pada pesanan ${order.orderCode}`,
      });
      lines.push({
        accountCode: '4101',
        accountName: 'Pendapatan Penjualan',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: netPoRevenue,
        memo: `Pengakuan pendapatan item PO ${order.orderCode}`,
      });
    }
  }

  if (decCompare(poCogsTotal, '0.00') > 0) {
    lines.push({
      accountCode: '5101',
      accountName: 'Harga Pokok Penjualan (HPP)',
      accountType: AccountType.COGS,
      debit: poCogsTotal,
      credit: '0.00',
      memo: `Pengakuan HPP realisasi PO ${order.orderCode}`,
    });
    lines.push({
      accountCode: '1201',
      accountName: 'Persediaan Barang Dagang',
      accountType: AccountType.ASSET,
      debit: '0.00',
      credit: poCogsTotal,
      memo: `Pengurangan persediaan realisasi PO ${order.orderCode}`,
    });
  }

  const totalDebit = decSum(lines.map((l) => l.debit));
  const totalCredit = decSum(lines.map((l) => l.credit));
  if (!decEquals(totalDebit, totalCredit)) {
    throw new Error(
      `Pre-Order fulfillment GL imbalance on ${order.orderCode}: debit=${totalDebit} vs credit=${totalCredit}`
    );
  }

  return {
    id: `jrn-po-${Date.now()}-${journalSequence}`,
    journalNumber,
    branchId: order.branchId,
    branchName: order.branchName,
    entryDate: new Date().toISOString(),
    description: `Pengakuan Pendapatan & HPP Pre-Order ${order.orderCode}`,
    referenceType: 'PO_RECOGNITION',
    referenceId: order.orderCode,
    status: JournalStatus.POSTED,
    totalDebit,
    totalCredit,
    lines,
  };
}

/**
 * Immutable Reversal Journal (Jurnal Balik) — swaps every debit and credit line.
 */
export function createReversalJournal(
  original: JournalEntryItem,
  journalSequence: number
): JournalEntryItem {
  const reversedLines: JournalLineItem[] = original.lines.map((line) => ({
    ...line,
    debit: line.credit,
    credit: line.debit,
    memo: `[JURNAL BALIK ${original.journalNumber}] ${line.memo}`,
  }));

  return {
    id: `jrn-rev-${Date.now()}-${journalSequence}`,
    journalNumber: `${original.journalNumber}-REV`,
    branchId: original.branchId,
    branchName: original.branchName,
    entryDate: new Date().toISOString(),
    description: `Jurnal Balik Koreksi untuk ${original.journalNumber}`,
    referenceType: 'REVERSAL',
    referenceId: original.journalNumber,
    status: JournalStatus.POSTED,
    reversalOfId: original.id,
    totalDebit: original.totalCredit,
    totalCredit: original.totalDebit,
    lines: reversedLines,
  };
}

// ============================================================================
// 7. CUSTOMER ORDER PRIVACY FILTER
// ============================================================================

export function normalizeWhatsappDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('0')) {
    return `62${digits.slice(1)}`;
  }
  return digits;
}

export function filterOrdersForCustomer(
  orders: OrderItemRecord[],
  criteria: {
    email?: string | null;
    orderCode?: string | null;
    whatsapp?: string | null;
    sessionOrderIds?: string[];
  }
): OrderItemRecord[] {
  const normEmail = criteria.email?.trim().toLowerCase() || '';
  const normCode = criteria.orderCode?.trim().toUpperCase() || '';
  const normWa = criteria.whatsapp ? normalizeWhatsappDigits(criteria.whatsapp) : '';
  const sessionIds = new Set(criteria.sessionOrderIds ?? []);

  if (!normEmail && !(normCode && normWa) && sessionIds.size === 0) {
    return [];
  }

  return orders.filter((order) => {
    if (sessionIds.has(order.id)) return true;
    if (normEmail && order.customerEmail?.trim().toLowerCase() === normEmail) {
      return true;
    }
    if (normCode && normWa) {
      const orderWa = normalizeWhatsappDigits(order.customerWhatsapp || '');
      if (order.orderCode.toUpperCase() === normCode && orderWa === normWa) {
        return true;
      }
    }
    return false;
  });
}

// ============================================================================
// 8. WHATSAPP TEMPLATE RENDERER
// ============================================================================

export function renderWhatsAppTemplate(
  templateBody: string,
  order: OrderItemRecord,
  taxName = 'PPN'
): string {
  const itemsFormatted = order.items
    .map(
      (item, idx) =>
        `${idx + 1}. [${item.sku}] ${item.productName} (${item.variantName}) x ${item.qty} pcs = ${formatIDR(item.lineSubtotal)} (Rak: ${item.binLocation})`
    )
    .join('\n');

  const shippingSummary =
    decCompare(order.shippingCost, '0.00') > 0
      ? `${formatIDR(order.shippingCost)}${order.shippingNote ? ` (${order.shippingNote})` : ''}`
      : `Rp 0 (${order.shippingNote || order.courierName || 'Ambil di Toko'})`;

  const taxLine =
    decCompare(order.taxTotal, '0.00') > 0 ? `${taxName}: ${formatIDR(order.taxTotal)}` : '';

  const vars: Record<string, string> = {
    customer_name: order.customerName,
    branch_name: order.branchName,
    order_code: order.orderCode,
    order_type: order.orderType === OrderType.PRE_ORDER ? 'PRE-ORDER' : 'READY-STOCK',
    channel: order.channel,
    payment_status:
      order.deliveryMethod === 'COD' && decCompare(order.remainingBalance, '0.00') > 0
        ? `COD / Ketemuan — Bayar di tempat (${formatIDR(order.remainingBalance)})`
        : decCompare(order.remainingBalance, '0.00') > 0
          ? decCompare(order.paidAmount, '0.00') <= 0
            ? `MENUNGGU PEMBAYARAN (${formatIDR(order.remainingBalance)})`
            : `DP LUNAS (${formatIDR(order.paidAmount)} / Sisa ${formatIDR(order.remainingBalance)})`
          : 'LUNAS',
    items_list: itemsFormatted,
    items_total: formatIDR(order.itemsSubtotal),
    tax_line: taxLine,
    shipping_cost: shippingSummary,
    shipping_note: order.shippingNote || order.courierName || 'Ambil di Toko',
    courier: order.courierName || 'Ambil di Toko (Pickup)',
    grand_total: formatIDR(order.grandTotal),
    paid_amount: formatIDR(order.paidAmount),
    buyer_note: order.buyerNote || '-',
    awb_number: order.awbNumber || 'Menunggu Konfirmasi Restocker',
  };

  return templateBody.replace(/\{\{([a-z0-9_]+)\}\}/gi, (_, key: string) => {
    return vars[key.toLowerCase()] ?? `{{${key}}}`;
  });
}

// ============================================================================
// 9. VOUCHER / PROMO CALCULATOR
// ============================================================================

export interface VoucherDiscountResult {
  valid: boolean;
  discountAmount: DecimalStr;
  error?: string;
}

export function calculateVoucherDiscount(
  voucher: VoucherItem,
  itemsSubtotal: DecimalStr,
  now: Date = new Date()
): VoucherDiscountResult {
  if (!voucher.isActive) {
    return { valid: false, discountAmount: '0.00', error: `Voucher ${voucher.code} sudah tidak aktif.` };
  }
  if (voucher.expiresAt) {
    const expiryDate = new Date(
      voucher.expiresAt.length <= 10 ? `${voucher.expiresAt}T23:59:59.999Z` : voucher.expiresAt
    );
    if (!Number.isNaN(expiryDate.getTime()) && now.getTime() > expiryDate.getTime()) {
      return {
        valid: false,
        discountAmount: '0.00',
        error: `Voucher ${voucher.code} sudah kedaluwarsa.`,
      };
    }
  }
  if (
    voucher.maxUsageCount !== undefined &&
    voucher.maxUsageCount > 0 &&
    voucher.usedCount >= voucher.maxUsageCount
  ) {
    return {
      valid: false,
      discountAmount: '0.00',
      error: `Kuota pemakaian voucher ${voucher.code} sudah habis.`,
    };
  }
  if (decCompare(itemsSubtotal, voucher.minOrderAmount) < 0) {
    return {
      valid: false,
      discountAmount: '0.00',
      error: `Minimal belanja ${formatIDR(voucher.minOrderAmount)} untuk memakai voucher ${voucher.code}.`,
    };
  }

  let discount: DecimalStr = '0.00';
  if (voucher.discountType === 'PERCENT') {
    discount = decPercent(itemsSubtotal, voucher.discountValue);
    if (
      voucher.maxDiscountAmount &&
      decCompare(voucher.maxDiscountAmount, '0.00') > 0 &&
      decCompare(discount, voucher.maxDiscountAmount) > 0
    ) {
      discount = voucher.maxDiscountAmount;
    }
  } else {
    discount = voucher.discountValue;
  }

  if (decCompare(discount, itemsSubtotal) > 0) {
    discount = itemsSubtotal;
  }
  if (decCompare(discount, '0.00') <= 0) {
    return { valid: false, discountAmount: '0.00', error: 'Nominal potongan voucher adalah Rp 0.' };
  }
  return { valid: true, discountAmount: discount };
}

// ============================================================================
// 10. POS SHIFT CASH MOVEMENT GL GENERATOR
// ============================================================================

export function generateShiftCashMovementJournal(params: {
  branchId: string;
  branchName: string;
  shiftCode: string;
  movement: PosShiftCashMovement;
  journalSequence: number;
}): JournalEntryItem {
  const { branchId, branchName, shiftCode, movement, journalSequence } = params;
  const journalNumber = `JRN-${sanitizeBranchTag(branchId)}-KAS-${String(journalSequence).padStart(4, '0')}`;
  const amount = movement.amount;

  let lines: JournalLineItem[];
  let referenceType: string;
  let description: string;

  if (movement.type === 'CASH_IN') {
    referenceType = 'SHIFT_CASH_IN';
    description = `Kas Masuk Shift ${shiftCode} [${movement.category}]: ${movement.notes}`;
    lines = [
      {
        accountCode: '1101',
        accountName: 'Kas Laci Cabang (POS)',
        accountType: AccountType.ASSET,
        debit: amount,
        credit: '0.00',
        memo: `Tambahan kas laci (${movement.category}): ${movement.notes}`,
      },
      {
        accountCode: '3101',
        accountName: 'Modal / Kas Masuk Operasional',
        accountType: AccountType.EQUITY,
        debit: '0.00',
        credit: amount,
        memo: `Sumber kas masuk shift ${shiftCode}`,
      },
    ];
  } else if (movement.type === 'BANK_DROP') {
    referenceType = 'SHIFT_BANK_DROP';
    description = `Setoran Kas Shift ${shiftCode} [${movement.category}]: ${movement.notes}`;
    lines = [
      {
        accountCode: '1102',
        accountName: 'Piutang Payment Gateway / Bank',
        accountType: AccountType.ASSET,
        debit: amount,
        credit: '0.00',
        memo: `Setoran kas dari laci (${movement.category}): ${movement.notes}`,
      },
      {
        accountCode: '1101',
        accountName: 'Kas Laci Cabang (POS)',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: amount,
        memo: `Pengambilan kas laci shift ${shiftCode} untuk setor`,
      },
    ];
  } else {
    referenceType = 'OPERATING_EXPENSE';
    description = `Pengeluaran Operasional [${movement.category}]: ${movement.notes}`;
    lines = [
      {
        accountCode: '6101',
        accountName: `Beban Operasional (${movement.category})`,
        accountType: AccountType.EXPENSE,
        debit: amount,
        credit: '0.00',
        memo: `Kas keluar shift ${shiftCode}: ${movement.notes}`,
      },
      {
        accountCode: '1101',
        accountName: 'Kas Laci Cabang (POS)',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: amount,
        memo: `Pengeluaran tunai laci kasir (${movement.category})`,
      },
    ];
  }

  return {
    id: `jrn-kas-${Date.now()}-${journalSequence}`,
    journalNumber,
    branchId,
    branchName,
    entryDate: movement.createdAt,
    description,
    referenceType,
    referenceId: shiftCode,
    expenseCategory: movement.type === 'CASH_OUT' ? movement.category : undefined,
    status: JournalStatus.POSTED,
    totalDebit: amount,
    totalCredit: amount,
    lines,
  };
}
