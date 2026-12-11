import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decAdd,
  decMulInt,
  decPercent,
  decSub,
  formatIDR,
} from '../decimal';
import {
  OrderStatus,
  OrderType,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  SalesChannel,
  ValuationMethod,
} from '../enums';
import {
  calculateFifoCogs,
  calculateShippingQuotes,
  calculateWeightedAverageCost,
  canTransitionOrderStatus,
  createReversalJournal,
  generateDoubleEntryJournalForOrder,
  renderWhatsAppTemplate,
  resolveUnitPrice,
  selectNearestFulfillmentBranch,
} from './omnichannelEngine';
import type { BranchItem, BranchStockItem, OrderItemRecord, ProductVariantItem } from '../types/omnichannel';

test('Decimal arithmetic has zero floating point drift', () => {
  assert.equal(decAdd('0.10', '0.20'), '0.30');
  assert.equal(decPercent('150000.00', '11.00'), '16500.00');
  assert.equal(decPercent('250000.00', '0.70'), '1750.00');
  assert.equal(decSub('500000.00', '1750.00'), '498250.00');
  assert.equal(decMulInt('125000.00', 3), '375000.00');
  assert.equal(formatIDR('1250000.00'), 'Rp 1.250.000');
});

test('Nearest branch routing picks closest branch with sufficient Ready-Stock and permits Pre-Order at 0 stock', () => {
  const branches: BranchItem[] = [
    {
      id: 'br-jkt',
      code: 'JKT-01',
      name: 'Cabang Jakarta Pusat',
      city: 'Jakarta',
      address: 'Jl. Thamrin',
      phone: '021',
      whatsappOfficialNo: '62811',
      latitude: -6.1944,
      longitude: 106.8229,
      valuationMethod: ValuationMethod.FIFO,
      googleSheetTabName: 'Stok_Cabang_JKT',
      isActive: true,
      operatingHours: '09:00-21:00',
    },
    {
      id: 'br-bdg',
      code: 'BDG-02',
      name: 'Cabang Bandung',
      city: 'Bandung',
      address: 'Jl. Dago',
      phone: '022',
      whatsappOfficialNo: '62812',
      latitude: -6.9175,
      longitude: 107.6191,
      valuationMethod: ValuationMethod.WEIGHTED_AVERAGE,
      googleSheetTabName: 'Stok_Cabang_BDG',
      isActive: true,
      operatingHours: '09:00-21:00',
    },
  ];

  const stocks: BranchStockItem[] = [
    {
      branchId: 'br-jkt',
      variantId: 'var-1',
      physicalQty: 2,
      lockedQty: 1, // only 1 available!
      soldQtyCumulative: 10,
      reorderPoint: 5,
      binLocation: 'A-01',
      weightedAvgCost: '100000.00',
      fifoBatches: [],
      version: 1,
      lastSyncedAt: '2026-12-07T00:00:00Z',
    },
    {
      branchId: 'br-bdg',
      variantId: 'var-1',
      physicalQty: 15,
      lockedQty: 0,
      soldQtyCumulative: 5,
      reorderPoint: 5,
      binLocation: 'B-02',
      weightedAvgCost: '100000.00',
      fifoBatches: [],
      version: 1,
      lastSyncedAt: '2026-12-07T00:00:00Z',
    },
  ];

  // Buyer in Jakarta needs 3 pcs Ready-Stock -> JKT only has 1 available -> routes to BDG!
  const routedReady = selectNearestFulfillmentBranch(-6.2, 106.82, branches, stocks, [
    { variantId: 'var-1', qty: 3, isPreorder: false },
  ]);
  assert.equal(routedReady?.branch.id, 'br-bdg');
  assert.equal(routedReady?.hasSufficientStock, true);

  // Buyer in Jakarta orders Pre-Order -> even with 0 physical stock, nearest branch (JKT) is chosen
  const routedPo = selectNearestFulfillmentBranch(-6.2, 106.82, branches, stocks, [
    { variantId: 'var-po', qty: 5, isPreorder: true },
  ]);
  assert.equal(routedPo?.branch.id, 'br-jkt');
  assert.equal(routedPo?.hasSufficientStock, true);
});

test('FIFO and Weighted Average HPP calculations are exact', () => {
  const fifo = calculateFifoCogs(
    [
      { id: 'b1', batchRef: 'B1', remainingQty: 2, unitCost: '100000.00', receivedAt: '2026-11-01' },
      { id: 'b2', batchRef: 'B2', remainingQty: 5, unitCost: '120000.00', receivedAt: '2026-11-15' },
    ],
    4,
    '120000.00'
  );
  // 2 * 100k + 2 * 120k = 440k, average = 110k
  assert.equal(fifo.totalCogs, '440000.00');
  assert.equal(fifo.unitCogsAverage, '110000.00');
  assert.equal(fifo.updatedBatches.length, 1);
  assert.equal(fifo.updatedBatches[0].remainingQty, 3);

  const wavg = calculateWeightedAverageCost(10, '100000.00', 10, '120000.00');
  assert.equal(wavg, '110000.00');
});

test('Double-Entry GL balances Ready-Stock and books Pre-Order DP as Unearned Revenue (2103)', () => {
  const readyOrder: OrderItemRecord = {
    id: 'ord-1',
    orderCode: 'ORD-2026-0001',
    branchId: 'br-jkt',
    branchName: 'Cabang Jakarta Pusat',
    channel: SalesChannel.ONLINE,
    orderType: OrderType.READY_STOCK,
    status: OrderStatus.PAID,
    customerName: 'Budi Santoso',
    customerWhatsapp: '628123456789',
    shippingAddress: 'Jakarta Selatan',
    buyerNote: 'Packing kayu',
    courierName: 'JNE Reguler',
    itemsSubtotal: '500000.00',
    discountTotal: '0.00',
    taxTotal: '55000.00',
    shippingCost: '10000.00',
    gatewayAdminFee: '3955.00',
    grandTotal: '565000.00',
    paidAmount: '565000.00',
    remainingBalance: '0.00',
    totalCogs: '320000.00',
    items: [],
    payments: [
      {
        method: PaymentMethod.QRIS,
        amount: '565000.00',
        gatewayFee: '3955.00',
        idempotencyKey: 'idem-1',
      },
    ],
    createdAt: '2026-12-07T08:00:00Z',
  };

  const jReady = generateDoubleEntryJournalForOrder(readyOrder, 1);
  assert.equal(jReady.totalDebit, jReady.totalCredit);
  assert.equal(jReady.totalDebit, '885000.00'); // 565,000 + 320,000 COGS

  // Pre-Order DP 30%
  const poOrder: OrderItemRecord = {
    ...readyOrder,
    id: 'ord-2',
    orderCode: 'PO-2026-0002',
    orderType: OrderType.PRE_ORDER,
    preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
    paidAmount: '169500.00',
    remainingBalance: '395500.00',
    gatewayAdminFee: '1186.50',
    totalCogs: '0.00',
  };

  const jPo = generateDoubleEntryJournalForOrder(poOrder, 2);
  assert.equal(jPo.totalDebit, jPo.totalCredit);
  assert.equal(jPo.totalDebit, '169500.00');
  assert.ok(jPo.lines.some((l) => l.accountCode === '2103' && l.credit === '169500.00'));

  // Reversal journal swaps debit & credit cleanly
  const rev = createReversalJournal(jPo, 3);
  assert.equal(rev.totalDebit, rev.totalCredit);
  assert.equal(rev.reversalOfId, jPo.id);
  assert.ok(rev.lines.some((l) => l.accountCode === '2103' && l.debit === '169500.00'));
});

test('Order State Machine, Tiered Pricing, Shipping Quotes & WhatsApp Template Renderer', () => {
  assert.equal(canTransitionOrderStatus(OrderStatus.PENDING, OrderStatus.PAID), true);
  assert.equal(canTransitionOrderStatus(OrderStatus.PENDING, OrderStatus.SHIPPED), false);
  assert.equal(canTransitionOrderStatus(OrderStatus.COMPLETED, OrderStatus.CANCELLED), false);

  const variant: ProductVariantItem = {
    id: 'v1',
    productId: 'p1',
    sku: 'KOP-ARAB-500',
    barcode: '899123456001',
    productName: 'Kopi Arabika Gayo',
    category: 'Beverage',
    variantName: '500g Medium Roast',
    accentHex: '#0F766E',
    basePrice: '150000.00',
    memberPrice: '135000.00',
    wholesalePrice: '115000.00',
    wholesaleMinQty: 10,
    defaultCostPrice: '85000.00',
    weightGrams: 500,
    lengthCm: 20,
    widthCm: 12,
    heightCm: 8,
    isPreorder: false,
  };
  assert.equal(resolveUnitPrice(variant, 1, PriceTierType.RETAIL), '150000.00');
  assert.equal(resolveUnitPrice(variant, 1, PriceTierType.MEMBER), '135000.00');
  assert.equal(resolveUnitPrice(variant, 10, PriceTierType.RETAIL), '115000.00');

  const quotes = calculateShippingQuotes(12, [
    { qty: 2, weightGrams: 500, lengthCm: 20, widthCm: 12, heightCm: 8 },
  ]);
  assert.ok(quotes.length >= 3); // Includes Instant for <= 40km

  const rendered = renderWhatsAppTemplate(
    'Halo {{customer_name}}, order {{order_code}} ({{order_type}}) di {{branch_name}} total {{grand_total}}.',
    {
      id: 'o1',
      orderCode: 'ORD-99',
      branchId: 'br-jkt',
      branchName: 'Jakarta Pusat',
      channel: SalesChannel.ONLINE,
      orderType: OrderType.READY_STOCK,
      status: OrderStatus.PAID,
      customerName: 'Rina',
      customerWhatsapp: '62811',
      shippingAddress: 'Jakarta',
      buyerNote: '-',
      courierName: 'JNE',
      itemsSubtotal: '150000.00',
      discountTotal: '0.00',
      taxTotal: '16500.00',
      shippingCost: '10000.00',
      gatewayAdminFee: '0.00',
      grandTotal: '176500.00',
      paidAmount: '176500.00',
      remainingBalance: '0.00',
      totalCogs: '85000.00',
      items: [],
      payments: [],
      createdAt: '2026-12-07T08:00:00Z',
    }
  );
  assert.equal(
    rendered,
    'Halo Rina, order ORD-99 (READY-STOCK) di Jakarta Pusat total Rp 176.500.'
  );
});
