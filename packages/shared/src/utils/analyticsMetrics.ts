import { OrderStatus, OrderType, PaymentMethod, SalesChannel } from '../enums';
import {
  decAdd,
  decCompare,
  decSub,
  decSum,
  toCents,
  type DecimalStr,
} from '../decimal';
import type { BranchItem, OrderItemRecord, ProductVariantItem } from '../types/omnichannel';

export interface ConsolidatedAnalyticsMetrics {
  recognizedRevenue: DecimalStr;
  totalDiscount: DecimalStr;
  totalCogs: DecimalStr;
  totalGatewayFee: DecimalStr;
  grossMargin: DecimalStr;
  poUnearnedLiability: DecimalStr;
  codReceivable: DecimalStr;
  onlineCashflow: DecimalStr;
  posCashflow: DecimalStr;
  activeOrderCount: number;
  cancelledOrderCount: number;
}

export interface DailySalesTrendDatum {
  dateKey: string; // YYYY-MM-DD
  label: string;   // e.g. 14 Des
  Omzet: number;
  HPP: number;
  UntungKotor: number;
  orderCount: number;
}

export interface PaymentMethodSummaryRow {
  method: PaymentMethod;
  label: string;
  count: number;
  amount: DecimalStr;
  gatewayFee: DecimalStr;
}

export interface ProductProfitabilityRow {
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  isPreorder: boolean;
  qtySold: number;
  revenue: DecimalStr;
  cogs: DecimalStr;
  grossProfit: DecimalStr;
  marginPercent: number;
  currentStock: number;
  basePrice: DecimalStr;
}

export interface BranchComparisonDatum {
  name: string;
  branchName: string;
  Online: number;
  POS: number;
  HPP: number;
}

function isCancelledOrRefunded(status: OrderStatus): boolean {
  return status === OrderStatus.CANCELLED || status === OrderStatus.REFUNDED;
}

/**
 * Computes accurate multi-branch omnichannel KPIs strictly in DecimalStr:
 * - Excludes CANCELLED / REFUNDED orders from revenue, COGS, cashflow, and liabilities
 * - Recognizes Ready-Stock revenue + shipped/completed Pre-Order revenue
 * - Books only unshipped Pre-Order paid amounts as Unearned Liability (2103)
 * - Tracks unpaid COD / remaining order balances as Receivable (1103)
 */
export function computeConsolidatedMetrics(
  scopedOrders: OrderItemRecord[]
): ConsolidatedAnalyticsMetrics {
  const activeOrders = scopedOrders.filter((o) => !isCancelledOrRefunded(o.status));
  const cancelledOrderCount = scopedOrders.length - activeOrders.length;

  const recognizedRevenueParts: DecimalStr[] = [];
  const discountParts: DecimalStr[] = [];
  const recognizedCogsParts: DecimalStr[] = [];
  const poUnearnedParts: DecimalStr[] = [];

  for (const o of activeOrders) {
    const orderDiscount: DecimalStr = o.discountTotal ?? '0.00';
    if (decCompare(orderDiscount, '0.00') > 0) {
      discountParts.push(orderDiscount);
    }

    if (o.orderType === OrderType.PRE_ORDER) {
      const isPoRecognized =
        o.poRevenueRecognized === true ||
        o.status === OrderStatus.SHIPPED ||
        o.status === OrderStatus.COMPLETED;
      if (isPoRecognized) {
        const netRev = decSub(o.itemsSubtotal, orderDiscount);
        recognizedRevenueParts.push(decCompare(netRev, '0.00') > 0 ? netRev : '0.00');
        recognizedCogsParts.push(o.totalCogs);
      } else {
        poUnearnedParts.push(o.paidAmount);
      }
      continue;
    }

    // READY_STOCK order (may contain mixed isPreorder items)
    const hasMixedUnrecognizedPo =
      o.poRevenueRecognized !== true && o.items.some((i) => Boolean(i.isPreorder));

    if (hasMixedUnrecognizedPo) {
      const readySubtotal = decSum(
        o.items.filter((i) => !i.isPreorder).map((i) => i.lineSubtotal)
      );
      const poSubtotal = decSum(
        o.items.filter((i) => Boolean(i.isPreorder)).map((i) => i.lineSubtotal)
      );
      const discountOnReady =
        decCompare(orderDiscount, readySubtotal) > 0 ? readySubtotal : orderDiscount;
      const discountOnPo = decSub(orderDiscount, discountOnReady);
      const netReadyRev = decSub(readySubtotal, discountOnReady);
      const netPoSubtotal = decSub(poSubtotal, discountOnPo);
      recognizedRevenueParts.push(decCompare(netReadyRev, '0.00') > 0 ? netReadyRev : '0.00');
      recognizedCogsParts.push(o.totalCogs);
      if (decCompare(netPoSubtotal, '0.00') > 0 && decCompare(o.paidAmount, '0.00') > 0) {
        const paidPoPortion =
          decCompare(o.paidAmount, netPoSubtotal) < 0 ? o.paidAmount : netPoSubtotal;
        poUnearnedParts.push(paidPoPortion);
      }
    } else {
      const netRev = decSub(o.itemsSubtotal, orderDiscount);
      recognizedRevenueParts.push(decCompare(netRev, '0.00') > 0 ? netRev : '0.00');
      recognizedCogsParts.push(o.totalCogs);
    }
  }

  const recognizedRevenue = decSum(recognizedRevenueParts);
  const totalDiscount = decSum(discountParts);
  const totalCogs = decSum(recognizedCogsParts);
  const totalGatewayFee = decSum(activeOrders.map((o) => o.gatewayAdminFee));
  const grossMargin = decSub(decSub(recognizedRevenue, totalCogs), totalGatewayFee);
  const poUnearnedLiability = decSum(poUnearnedParts);
  const codReceivable = decSum(
    activeOrders
      .filter((o) => decCompare(o.remainingBalance, '0.00') > 0)
      .map((o) => o.remainingBalance)
  );

  const onlineCashflow = decSum(
    activeOrders
      .filter((o) => o.channel === SalesChannel.ONLINE || o.channel === SalesChannel.WHATSAPP)
      .map((o) => o.paidAmount)
  );
  const posCashflow = decSum(
    activeOrders.filter((o) => o.channel === SalesChannel.POS).map((o) => o.paidAmount)
  );

  return {
    recognizedRevenue,
    totalDiscount,
    totalCogs,
    totalGatewayFee,
    grossMargin,
    poUnearnedLiability,
    codReceivable,
    onlineCashflow,
    posCashflow,
    activeOrderCount: activeOrders.length,
    cancelledOrderCount,
  };
}

/**
 * Aggregates daily revenue (net of discount), COGS, and gross profit across active orders.
 */
export function computeDailySalesTrend(orders: OrderItemRecord[]): DailySalesTrendDatum[] {
  const activeOrders = orders.filter((o) => !isCancelledOrRefunded(o.status));
  const byDay = new Map<
    string,
    { rev: DecimalStr; cogs: DecimalStr; count: number; ts: number }
  >();

  for (const o of activeOrders) {
    const parsed = new Date(o.createdAt);
    if (Number.isNaN(parsed.getTime())) continue;
    const isPoFulfilled =
      o.poRevenueRecognized === true ||
      o.status === OrderStatus.SHIPPED ||
      o.status === OrderStatus.COMPLETED;
    const hasReadyItems = o.items.some((i) => !i.isPreorder);
    const hasPoItems = o.items.some((i) => Boolean(i.isPreorder));
    const isPurePo = o.orderType === OrderType.PRE_ORDER && !hasReadyItems;

    // Exclude unshipped pure Pre-Orders (unearned liability 2103, not yet recognized sales)
    if (isPurePo && !isPoFulfilled) continue;

    let orderNetRev: DecimalStr;
    if (hasReadyItems && hasPoItems && !isPoFulfilled) {
      const readySub = decSum(o.items.filter((i) => !i.isPreorder).map((i) => i.lineSubtotal));
      const disc = o.discountTotal ?? '0.00';
      const discOnReady = decCompare(disc, readySub) > 0 ? readySub : disc;
      orderNetRev = decSub(readySub, discOnReady);
    } else {
      orderNetRev = decSub(o.itemsSubtotal, o.discountTotal ?? '0.00');
    }
    const safeRev = decCompare(orderNetRev, '0.00') > 0 ? orderNetRev : '0.00';

    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    const key = `${y}-${m}-${d}`;

    const cur = byDay.get(key) ?? {
      rev: '0.00',
      cogs: '0.00',
      count: 0,
      ts: new Date(y, parsed.getMonth(), parsed.getDate()).getTime(),
    };
    cur.rev = decAdd(cur.rev, safeRev);
    cur.cogs = decAdd(cur.cogs, o.totalCogs);
    cur.count += 1;
    byDay.set(key, cur);
  }

  return Array.from(byDay.entries())
    .sort((a, b) => a[1].ts - b[1].ts)
    .slice(-30)
    .map(([dateKey, agg]) => {
      const dt = new Date(agg.ts);
      const label = dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
      const grossProfit = decSub(agg.rev, agg.cogs);
      return {
        dateKey,
        label,
        Omzet: Number(toCents(agg.rev)) / 100,
        HPP: Number(toCents(agg.cogs)) / 100,
        UntungKotor: Number(toCents(grossProfit)) / 100,
        orderCount: agg.count,
      };
    });
}

const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  [PaymentMethod.CASH]: 'Tunai (Cash)',
  [PaymentMethod.QRIS]: 'QRIS',
  [PaymentMethod.BANK_TRANSFER]: 'Transfer Bank',
  [PaymentMethod.E_WALLET]: 'E-Wallet',
  [PaymentMethod.VIRTUAL_ACCOUNT]: 'Virtual Account',
  [PaymentMethod.DEBIT_CARD]: 'Kartu Debit',
  [PaymentMethod.CREDIT_CARD]: 'Kartu Kredit',
  [PaymentMethod.COD]: 'COD (Bayar di Tempat)',
};

/**
 * Summarizes actual collected cash-in grouped by PaymentMethod across active orders.
 * Caps cash change cleanly so reported cash-in matches physical drawer & bank receipts.
 */
export function computePaymentMethodBreakdown(
  orders: OrderItemRecord[]
): PaymentMethodSummaryRow[] {
  const activeOrders = orders.filter((o) => !isCancelledOrRefunded(o.status));
  const map = new Map<PaymentMethod, { count: number; amount: DecimalStr; fee: DecimalStr }>();

  for (const o of activeOrders) {
    if (decCompare(o.paidAmount, '0.00') <= 0 || !o.payments?.length) continue;

    // Normalize split payments so cash change never inflates reported cash receipts
    let remainingToAllocate: DecimalStr = o.paidAmount;
    const nonCashSplits = o.payments.filter((p) => p.method !== PaymentMethod.CASH);
    const cashSplits = o.payments.filter((p) => p.method === PaymentMethod.CASH);

    for (const p of [...nonCashSplits, ...cashSplits]) {
      if (decCompare(remainingToAllocate, '0.00') <= 0) break;
      const alloc =
        decCompare(p.amount, remainingToAllocate) > 0 ? remainingToAllocate : p.amount;
      remainingToAllocate = decSub(remainingToAllocate, alloc);
      if (decCompare(alloc, '0.00') <= 0) continue;

      const cur = map.get(p.method) ?? { count: 0, amount: '0.00', fee: '0.00' };
      cur.count += 1;
      cur.amount = decAdd(cur.amount, alloc);
      cur.fee = decAdd(cur.fee, p.gatewayFee ?? '0.00');
      map.set(p.method, cur);
    }
  }

  return Array.from(map.entries())
    .map(([method, agg]) => ({
      method,
      label: PAYMENT_METHOD_LABELS[method] ?? method,
      count: agg.count,
      amount: agg.amount,
      gatewayFee: agg.fee,
    }))
    .sort((a, b) => decCompare(b.amount, a.amount));
}

/**
 * Computes per-product sales volume, revenue, COGS, and gross profit for the scoped orders.
 */
export function computeProductProfitability(
  orders: OrderItemRecord[],
  variants: ProductVariantItem[],
  stockByVariantId?: Map<string, number>
): ProductProfitabilityRow[] {
  const activeOrders = orders.filter((o) => !isCancelledOrRefunded(o.status));
  const byVariant = new Map<
    string,
    {
      sku: string;
      productName: string;
      variantName: string;
      isPreorder: boolean;
      qty: number;
      rev: DecimalStr;
      cogs: DecimalStr;
      basePrice: DecimalStr;
    }
  >();

  for (const o of activeOrders) {
    const isPoFulfilled =
      o.poRevenueRecognized === true ||
      o.status === OrderStatus.SHIPPED ||
      o.status === OrderStatus.COMPLETED;
    for (const item of o.items) {
      const isPoLine = o.orderType === OrderType.PRE_ORDER || Boolean(item.isPreorder);
      if (isPoLine && !isPoFulfilled) continue;
      const existing = byVariant.get(item.variantId);
      const variant = variants.find((v) => v.id === item.variantId);
      const entry = existing ?? {
        sku: variant?.sku ?? item.sku,
        productName: variant?.productName ?? item.productName,
        variantName: variant?.variantName ?? item.variantName,
        isPreorder: Boolean(variant?.isPreorder ?? item.isPreorder),
        qty: 0,
        rev: '0.00',
        cogs: '0.00',
        basePrice: variant?.basePrice ?? item.unitPrice,
      };
      entry.qty += item.qty;
      entry.rev = decAdd(entry.rev, item.lineSubtotal);
      entry.cogs = decAdd(entry.cogs, item.lineCogs);
      byVariant.set(item.variantId, entry);
    }
  }

  return Array.from(byVariant.entries())
    .map(([variantId, agg]) => {
      const grossProfit = decSub(agg.rev, agg.cogs);
      const revNum = Number(agg.rev);
      const marginPercent =
        revNum > 0 ? Math.round((Number(grossProfit) / revNum) * 1000) / 10 : 0;
      return {
        variantId,
        sku: agg.sku,
        productName: agg.productName,
        variantName: agg.variantName,
        isPreorder: agg.isPreorder,
        qtySold: agg.qty,
        revenue: agg.rev,
        cogs: agg.cogs,
        grossProfit,
        marginPercent,
        currentStock: stockByVariantId?.get(variantId) ?? 0,
        basePrice: agg.basePrice,
      };
    })
    .sort((a, b) => decCompare(b.grossProfit, a.grossProfit));
}

export function computeBranchComparison(
  branches: BranchItem[],
  orders: OrderItemRecord[]
): BranchComparisonDatum[] {
  const activeOrders = orders.filter((o) => !isCancelledOrRefunded(o.status));
  return branches.map((b) => {
    const bOrders = activeOrders.filter((o) => o.branchId === b.id);
    const online = decSum(
      bOrders
        .filter((o) => o.channel === SalesChannel.ONLINE || o.channel === SalesChannel.WHATSAPP)
        .map((o) => o.paidAmount)
    );
    const pos = decSum(
      bOrders.filter((o) => o.channel === SalesChannel.POS).map((o) => o.paidAmount)
    );
    const cogs = decSum(bOrders.map((o) => o.totalCogs));
    return {
      name: b.code,
      branchName: b.name,
      Online: Number(toCents(online)) / 100,
      POS: Number(toCents(pos)) / 100,
      HPP: Number(toCents(cogs)) / 100,
    };
  });
}

function escapeCsvCell(value: string | number): string {
  const raw = String(value);
  const isPureNumeric = /^-?\d+(\.\d+)?$/.test(raw);
  const safe = !isPureNumeric && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildOrdersExportCsv(orders: OrderItemRecord[]): string {
  const header = [
    'OrderCode',
    'Branch',
    'Channel',
    'Type',
    'Status',
    'Customer',
    'Subtotal',
    'Discount',
    'Tax',
    'Shipping',
    'GrandTotal',
    'PaidAmount',
    'RemainingBalance',
    'COGS',
    'Date',
  ];
  const rows = orders.map((o) =>
    [
      o.orderCode,
      o.branchName,
      o.channel,
      o.orderType,
      o.status,
      o.customerName,
      o.itemsSubtotal,
      o.discountTotal ?? '0.00',
      o.taxTotal,
      o.shippingCost,
      o.grandTotal,
      o.paidAmount,
      o.remainingBalance,
      o.totalCogs,
      o.createdAt,
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [header.map(escapeCsvCell).join(','), ...rows].join('\n');
}
