import { OrderStatus, OrderType, SalesChannel } from '../enums';
import {
  decCompare,
  decSub,
  decSum,
  toCents,
  type DecimalStr,
} from '../decimal';
import type { BranchItem, OrderItemRecord } from '../types/omnichannel';

export interface ConsolidatedAnalyticsMetrics {
  recognizedRevenue: DecimalStr;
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
  const recognizedCogsParts: DecimalStr[] = [];
  const poUnearnedParts: DecimalStr[] = [];

  for (const o of activeOrders) {
    if (o.orderType === OrderType.PRE_ORDER) {
      const isPoRecognized =
        o.poRevenueRecognized === true ||
        o.status === OrderStatus.SHIPPED ||
        o.status === OrderStatus.COMPLETED;
      if (isPoRecognized) {
        recognizedRevenueParts.push(o.itemsSubtotal);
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
      recognizedRevenueParts.push(readySubtotal);
      recognizedCogsParts.push(o.totalCogs);
      if (decCompare(poSubtotal, '0.00') > 0 && decCompare(o.paidAmount, '0.00') > 0) {
        const paidPoPortion =
          decCompare(o.paidAmount, poSubtotal) < 0 ? o.paidAmount : poSubtotal;
        poUnearnedParts.push(paidPoPortion);
      }
    } else {
      recognizedRevenueParts.push(o.itemsSubtotal);
      recognizedCogsParts.push(o.totalCogs);
    }
  }

  const recognizedRevenue = decSum(recognizedRevenueParts);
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
    activeOrders.filter((o) => o.channel === SalesChannel.ONLINE).map((o) => o.paidAmount)
  );
  const posCashflow = decSum(
    activeOrders.filter((o) => o.channel === SalesChannel.POS).map((o) => o.paidAmount)
  );

  return {
    recognizedRevenue,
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

export function computeBranchComparison(
  branches: BranchItem[],
  orders: OrderItemRecord[]
): BranchComparisonDatum[] {
  const activeOrders = orders.filter((o) => !isCancelledOrRefunded(o.status));
  return branches.map((b) => {
    const bOrders = activeOrders.filter((o) => o.branchId === b.id);
    const online = decSum(
      bOrders.filter((o) => o.channel === SalesChannel.ONLINE).map((o) => o.paidAmount)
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
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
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
