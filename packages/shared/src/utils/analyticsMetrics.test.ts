import test from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus, OrderType, PaymentMethod, SalesChannel } from '../enums';
import type { BranchItem, OrderItemRecord } from '../types/omnichannel';
import {
  buildOrdersExportCsv,
  computeBranchComparison,
  computeConsolidatedMetrics,
  computeDailySalesTrend,
  computePaymentMethodBreakdown,
  computeProductProfitability,
} from './analyticsMetrics';

function makeOrder(overrides: Partial<OrderItemRecord>): OrderItemRecord {
  return {
    id: 'ord-1',
    orderCode: 'ORD-001',
    branchId: 'br-1',
    branchName: 'Cabang JKT',
    channel: SalesChannel.ONLINE,
    orderType: OrderType.READY_STOCK,
    status: OrderStatus.PAID,
    customerName: 'Budi, "Kopi" Santoso',
    customerWhatsapp: '08123456789',
    shippingAddress: 'Jakarta',
    buyerNote: '',
    courierName: 'Kurir Toko',
    itemsSubtotal: '1000000.00',
    discountTotal: '0.00',
    taxTotal: '0.00',
    shippingCost: '15000.00',
    gatewayAdminFee: '7000.00',
    grandTotal: '1015000.00',
    paidAmount: '1015000.00',
    remainingBalance: '0.00',
    totalCogs: '600000.00',
    items: [],
    payments: [],
    createdAt: '2026-12-09T01:00:00.000Z',
    ...overrides,
  };
}

test('computeConsolidatedMetrics excludes CANCELLED/REFUNDED orders and separates PO liability vs COD receivable', () => {
  const orders: OrderItemRecord[] = [
    // Active Ready-Stock Online
    makeOrder({ id: 'o1', orderCode: 'ORD-1' }),
    // Cancelled Ready-Stock (must be excluded!)
    makeOrder({
      id: 'o2',
      orderCode: 'ORD-2',
      status: OrderStatus.CANCELLED,
      itemsSubtotal: '5000000.00',
      totalCogs: '3000000.00',
      paidAmount: '5000000.00',
    }),
    // Unshipped Pre-Order DP 30%
    makeOrder({
      id: 'o3',
      orderCode: 'ORD-PO-1',
      orderType: OrderType.PRE_ORDER,
      status: OrderStatus.PAID,
      itemsSubtotal: '2000000.00',
      grandTotal: '2000000.00',
      paidAmount: '600000.00',
      remainingBalance: '1400000.00',
      gatewayAdminFee: '0.00',
      totalCogs: '1200000.00',
    }),
    // Shipped Pre-Order (revenue recognized!)
    makeOrder({
      id: 'o4',
      orderCode: 'ORD-PO-2',
      orderType: OrderType.PRE_ORDER,
      status: OrderStatus.SHIPPED,
      poRevenueRecognized: true,
      itemsSubtotal: '3000000.00',
      grandTotal: '3000000.00',
      paidAmount: '3000000.00',
      remainingBalance: '0.00',
      gatewayAdminFee: '0.00',
      totalCogs: '1800000.00',
    }),
  ];

  const m = computeConsolidatedMetrics(orders);
  assert.equal(m.activeOrderCount, 3);
  assert.equal(m.cancelledOrderCount, 1);
  // Revenue = 1,000,000 (Ready) + 3,000,000 (Shipped PO) = 4,000,000
  assert.equal(m.recognizedRevenue, '4000000.00');
  // COGS = 600,000 + 1,800,000 = 2,400,000
  assert.equal(m.totalCogs, '2400000.00');
  // Gross Margin = 4,000,000 - 2,400,000 - 7,000 = 1,593,000
  assert.equal(m.grossMargin, '1593000.00');
  // Unshipped PO liability = 600,000 only
  assert.equal(m.poUnearnedLiability, '600000.00');
  // Remaining balance receivable = 1,400,000
  assert.equal(m.codReceivable, '1400000.00');
});

test('computeBranchComparison ignores cancelled orders and buildOrdersExportCsv escapes quotes/commas properly', () => {
  const branches: BranchItem[] = [
    {
      id: 'br-1',
      code: 'JKT-01',
      name: 'Cabang JKT',
      city: 'Jakarta',
      address: 'Jl. A',
      phone: '021',
      whatsappOfficialNo: '628',
      latitude: -6.2,
      longitude: 106.8,
      valuationMethod: 'FIFO' as BranchItem['valuationMethod'],
      googleSheetTabName: 'Stok_JKT',
      operatingHours: '08-21',
      isActive: true,
    },
  ];
  const orders = [
    makeOrder({ id: 'o1', paidAmount: '100000.00', totalCogs: '50000.00' }),
    makeOrder({ id: 'o2', status: OrderStatus.REFUNDED, paidAmount: '999999.00', totalCogs: '500000.00' }),
  ];

  const comp = computeBranchComparison(branches, orders);
  assert.equal(comp[0].Online, 100000);
  assert.equal(comp[0].HPP, 50000);

  const csv = buildOrdersExportCsv(orders);
  assert.ok(csv.includes('"Budi, ""Kopi"" Santoso"'));
  assert.ok(csv.includes('RemainingBalance'));
});

test('computeConsolidatedMetrics splits mixed Ready-Stock + Pre-Order items accurately and sanitizes CSV formula cells', () => {
  const mixedOrder = makeOrder({
    id: 'o-mixed',
    orderCode: 'ORD-MIX-1',
    orderType: OrderType.READY_STOCK,
    status: OrderStatus.PAID,
    poRevenueRecognized: false,
    customerName: '=CMD|"/C calc"!A0',
    itemsSubtotal: '3000000.00',
    grandTotal: '3000000.00',
    paidAmount: '3000000.00',
    remainingBalance: '0.00',
    gatewayAdminFee: '0.00',
    totalCogs: '600000.00',
    items: [
      {
        variantId: 'v-ready',
        sku: 'SKU-READY',
        productName: 'Grinder',
        variantName: 'Black',
        binLocation: 'A-01',
        isPreorder: false,
        qty: 1,
        unitPrice: '1000000.00',
        lineSubtotal: '1000000.00',
        unitCogs: '600000.00',
        lineCogs: '600000.00',
        weightGramsTotal: 1000,
      },
      {
        variantId: 'v-po',
        sku: 'SKU-PO',
        productName: 'Roaster PO',
        variantName: 'Batch 1',
        binLocation: 'ZONE-PO',
        isPreorder: true,
        qty: 1,
        unitPrice: '2000000.00',
        lineSubtotal: '2000000.00',
        unitCogs: '0.00',
        lineCogs: '0.00',
        weightGramsTotal: 2000,
      },
    ],
  });

  const m = computeConsolidatedMetrics([mixedOrder]);
  assert.equal(m.recognizedRevenue, '1000000.00');
  assert.equal(m.poUnearnedLiability, '2000000.00');
  assert.equal(m.totalCogs, '600000.00');

  const csv = buildOrdersExportCsv([mixedOrder]);
  assert.ok(csv.includes('"\'=CMD|""/C calc""!A0"'));
  assert.ok(csv.includes('Discount'));
});

test('computeConsolidatedMetrics subtracts discounts and daily trend, payment breakdown, and product profitability work accurately', () => {
  const discountedOrder = makeOrder({
    id: 'ord-disc',
    orderCode: 'POS-DISC-1',
    channel: SalesChannel.POS,
    itemsSubtotal: '200000.00',
    discountTotal: '50000.00',
    grandTotal: '150000.00',
    paidAmount: '150000.00',
    remainingBalance: '0.00',
    gatewayAdminFee: '350.00',
    totalCogs: '90000.00',
    createdAt: '2026-12-14T10:00:00.000Z',
    items: [
      {
        variantId: 'v-snack',
        sku: 'SNK-1',
        productName: 'Keripik Balado',
        variantName: '250g',
        binLocation: 'R01',
        isPreorder: false,
        qty: 4,
        unitPrice: '50000.00',
        lineSubtotal: '200000.00',
        unitCogs: '22500.00',
        lineCogs: '90000.00',
        weightGramsTotal: 1000,
      },
    ],
    payments: [
      {
        method: PaymentMethod.CASH,
        amount: '120000.00', // Customer gave 120k cash for 100k cash portion + 20k change
        gatewayFee: '0.00',
        idempotencyKey: 'p-cash',
      },
      {
        method: PaymentMethod.QRIS,
        amount: '50000.00',
        gatewayFee: '350.00',
        idempotencyKey: 'p-qris',
      },
    ],
  });

  const m = computeConsolidatedMetrics([discountedOrder]);
  assert.equal(m.recognizedRevenue, '150000.00');
  assert.equal(m.totalDiscount, '50000.00');
  assert.equal(m.grossMargin, '59650.00'); // 150,000 - 90,000 - 350

  const trend = computeDailySalesTrend([discountedOrder]);
  assert.equal(trend.length, 1);
  assert.equal(trend[0].Omzet, 150000);
  assert.equal(trend[0].UntungKotor, 60000);

  const payments = computePaymentMethodBreakdown([discountedOrder]);
  const cashRow = payments.find((p) => p.method === PaymentMethod.CASH);
  const qrisRow = payments.find((p) => p.method === PaymentMethod.QRIS);
  assert.equal(qrisRow?.amount, '50000.00');
  assert.equal(cashRow?.amount, '100000.00'); // Change excluded!

  const prof = computeProductProfitability([discountedOrder], [], new Map([['v-snack', 12]]));
  assert.equal(prof.length, 1);
  assert.equal(prof[0].qtySold, 4);
  assert.equal(prof[0].grossProfit, '110000.00');
  assert.equal(prof[0].marginPercent, 55);
  assert.equal(prof[0].currentStock, 12);
});

test('computeDailySalesTrend and computeProductProfitability exclude unshipped Pre-Order lines', () => {
  const unshippedPoOrder = makeOrder({
    id: 'ord-po-unshipped',
    orderCode: 'ORD-PO-UNSHIP',
    orderType: OrderType.PRE_ORDER,
    status: OrderStatus.PAID,
    poRevenueRecognized: false,
    itemsSubtotal: '500000.00',
    grandTotal: '500000.00',
    paidAmount: '500000.00',
    remainingBalance: '0.00',
    totalCogs: '0.00',
    createdAt: '2026-12-15T08:00:00.000Z',
    items: [
      {
        variantId: 'v-po-only',
        sku: 'PO-ONLY',
        productName: 'Mesin PO',
        variantName: 'Batch 1',
        binLocation: 'ZONE-PO',
        isPreorder: true,
        qty: 1,
        unitPrice: '500000.00',
        lineSubtotal: '500000.00',
        unitCogs: '0.00',
        lineCogs: '0.00',
        weightGramsTotal: 3000,
      },
    ],
  });

  const trend = computeDailySalesTrend([unshippedPoOrder]);
  assert.equal(trend.length, 0);
  const prof = computeProductProfitability([unshippedPoOrder], [], new Map());
  assert.equal(prof.length, 0);
});

