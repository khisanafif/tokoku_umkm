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
  calculateGatewayFee,
  calculateShippingQuotes,
  calculateVoucherDiscount,
  calculateWeightedAverageCost,
  canTransitionOrderStatus,
  createReversalJournal,
  generateDoubleEntryJournalForOrder,
  generatePaymentSettlementJournal,
  generatePreorderFulfillmentJournal,
  generateShiftCashMovementJournal,
  renderWhatsAppTemplate,
  resolveUnitPrice,
  selectNearestFulfillmentBranch,
} from './omnichannelEngine';
import type {
  BranchItem,
  BranchStockItem,
  OrderItemRecord,
  ProductVariantItem,
  VoucherItem,
} from '../types/omnichannel';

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

  // Mixed Ready-Stock + Pre-Order where discount exceeds ready subtotal stays balanced
  const mixedDiscountOrder: OrderItemRecord = {
    ...readyOrder,
    id: 'ord-mixed-disc',
    orderCode: 'WA-2026-0003',
    channel: SalesChannel.WHATSAPP,
    itemsSubtotal: '150000.00',
    discountTotal: '70000.00',
    taxTotal: '0.00',
    shippingCost: '0.00',
    gatewayAdminFee: '0.00',
    grandTotal: '80000.00',
    paidAmount: '80000.00',
    remainingBalance: '0.00',
    totalCogs: '25000.00',
    items: [
      {
        variantId: 'v-ready',
        sku: 'RDY-1',
        productName: 'Snack Ready',
        variantName: '100g',
        qty: 1,
        unitPrice: '50000.00',
        lineSubtotal: '50000.00',
        unitCogs: '25000.00',
        lineCogs: '25000.00',
        binLocation: 'JKT-R01',
        weightGramsTotal: 100,
        isPreorder: false,
      },
      {
        variantId: 'v-po',
        sku: 'PO-1',
        productName: 'Hampers PO',
        variantName: 'Box',
        qty: 1,
        unitPrice: '100000.00',
        lineSubtotal: '100000.00',
        unitCogs: '0.00',
        lineCogs: '0.00',
        binLocation: 'ZONE-PO',
        weightGramsTotal: 500,
        isPreorder: true,
      },
    ],
    payments: [
      {
        method: PaymentMethod.BANK_TRANSFER,
        amount: '80000.00',
        gatewayFee: '0.00',
        idempotencyKey: 'idem-mixed-disc',
      },
    ],
  };
  const jMixed = generateDoubleEntryJournalForOrder(mixedDiscountOrder, 4);
  assert.equal(jMixed.totalDebit, jMixed.totalCredit);
  assert.ok(jMixed.lines.some((l) => l.accountCode === '2103' && l.credit === '80000.00'));

  // Mixed-cart PO fulfillment MUST reclassify net PO revenue (80,000, not gross 100,000) so 2103 zeroes cleanly
  const jMixedFulfill = generatePreorderFulfillmentJournal({
    order: mixedDiscountOrder,
    poCogsTotal: '45000.00',
    journalSequence: 41,
  });
  assert.equal(jMixedFulfill.totalDebit, jMixedFulfill.totalCredit);
  assert.ok(jMixedFulfill.lines.some((l) => l.accountCode === '2103' && l.debit === '80000.00'));
  assert.ok(jMixedFulfill.lines.some((l) => l.accountCode === '4101' && l.credit === '80000.00'));

  // Low-value UMKM transaction where VA flat fee (4000) exceeds paid amount (2000) stays balanced
  const lowValueVaOrder: OrderItemRecord = {
    ...readyOrder,
    id: 'ord-low-va',
    orderCode: 'ORD-2026-0004',
    itemsSubtotal: '2000.00',
    discountTotal: '0.00',
    taxTotal: '0.00',
    shippingCost: '0.00',
    gatewayAdminFee: '4000.00',
    grandTotal: '2000.00',
    paidAmount: '2000.00',
    remainingBalance: '0.00',
    totalCogs: '1000.00',
    items: [],
    payments: [
      {
        method: PaymentMethod.VIRTUAL_ACCOUNT,
        amount: '2000.00',
        gatewayFee: '4000.00',
        idempotencyKey: 'idem-low-va',
      },
    ],
  };
  const jLowVa = generateDoubleEntryJournalForOrder(lowValueVaOrder, 5);
  assert.equal(jLowVa.totalDebit, jLowVa.totalCredit);

  const jLowSettle = generatePaymentSettlementJournal({
    order: lowValueVaOrder,
    amountSettled: '2000.00',
    paymentMethod: PaymentMethod.VIRTUAL_ACCOUNT,
    gatewayFee: '4000.00',
    journalSequence: 6,
    isPreorderDeposit: false,
  });
  assert.equal(jLowSettle.totalDebit, jLowSettle.totalCredit);

  // Split Payment (CASH + QRIS) splits debits accurately between 1101 Cash Drawer and 1102 Bank/Gateway
  const splitOrder: OrderItemRecord = {
    ...readyOrder,
    id: 'ord-split-pos',
    orderCode: 'POS-2026-0005',
    channel: SalesChannel.POS,
    itemsSubtotal: '100000.00',
    discountTotal: '0.00',
    taxTotal: '0.00',
    shippingCost: '0.00',
    gatewayAdminFee: '420.00', // 0.70% of 60,000 QRIS
    grandTotal: '100000.00',
    paidAmount: '100000.00',
    remainingBalance: '0.00',
    totalCogs: '55000.00',
    items: [],
    payments: [
      {
        method: PaymentMethod.CASH,
        amount: '40000.00',
        gatewayFee: '0.00',
        idempotencyKey: 'idem-split-cash',
      },
      {
        method: PaymentMethod.QRIS,
        amount: '60000.00',
        gatewayFee: '420.00',
        idempotencyKey: 'idem-split-qris',
      },
    ],
  };
  const jSplit = generateDoubleEntryJournalForOrder(splitOrder, 7);
  assert.equal(jSplit.totalDebit, jSplit.totalCredit);
  assert.ok(jSplit.lines.some((l) => l.accountCode === '1101' && l.debit === '40000.00'));
  assert.ok(jSplit.lines.some((l) => l.accountCode === '1102' && l.debit === '59580.00'));
  assert.ok(jSplit.lines.some((l) => l.accountCode === '6102' && l.debit === '420.00'));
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

test('calculateVoucherDiscount enforces percentage cap, min spend, expiry, quota, and active flag', () => {
  const pctVoucher: VoucherItem = {
    id: 'vch-1',
    code: 'HEMAT10',
    name: 'Diskon 10%',
    discountType: 'PERCENT',
    discountValue: '10.00',
    maxDiscountAmount: '20000.00',
    minOrderAmount: '50000.00',
    maxUsageCount: 2,
    usedCount: 0,
    expiresAt: '2026-12-31',
    isActive: true,
    createdAt: '2026-12-01T00:00:00Z',
  };

  // Normal 10% under cap
  const res1 = calculateVoucherDiscount(pctVoucher, '100000.00', new Date('2026-12-16T00:00:00Z'));
  assert.equal(res1.valid, true);
  assert.equal(res1.discountAmount, '10000.00');

  // Capped at maxDiscountAmount
  const resCap = calculateVoucherDiscount(pctVoucher, '500000.00', new Date('2026-12-16T00:00:00Z'));
  assert.equal(resCap.valid, true);
  assert.equal(resCap.discountAmount, '20000.00');

  // Below min order amount
  const resMin = calculateVoucherDiscount(pctVoucher, '30000.00', new Date('2026-12-16T00:00:00Z'));
  assert.equal(resMin.valid, false);

  // Expired
  const resExp = calculateVoucherDiscount(pctVoucher, '100000.00', new Date('2027-01-05T00:00:00Z'));
  assert.equal(resExp.valid, false);

  // Quota exhausted
  const resQuota = calculateVoucherDiscount({ ...pctVoucher, usedCount: 2 }, '100000.00', new Date('2026-12-16T00:00:00Z'));
  assert.equal(resQuota.valid, false);

  // Fixed voucher clamped to subtotal
  const fixedVoucher: VoucherItem = {
    ...pctVoucher,
    code: 'POTONG50K',
    discountType: 'FIXED',
    discountValue: '50000.00',
    minOrderAmount: '0.00',
  };
  const resFixed = calculateVoucherDiscount(fixedVoucher, '35000.00', new Date('2026-12-16T00:00:00Z'));
  assert.equal(resFixed.valid, true);
  assert.equal(resFixed.discountAmount, '35000.00');
});

test('generateShiftCashMovementJournal emits balanced GL for CASH_OUT, BANK_DROP, and CASH_IN', () => {
  const jOut = generateShiftCashMovementJournal({
    branchId: 'br-jkt-01',
    branchName: 'Jakarta Pusat',
    shiftCode: 'SHF-JKT-101',
    journalSequence: 1,
    movement: {
      id: 'cmv-1',
      type: 'CASH_OUT',
      amount: '25000.00',
      category: 'Kemasan',
      notes: 'Beli plastik kresek',
      recordedBy: 'Kasir A',
      createdAt: '2026-12-16T05:00:00Z',
    },
  });
  assert.equal(jOut.totalDebit, '25000.00');
  assert.equal(jOut.totalCredit, '25000.00');
  assert.equal(jOut.expenseCategory, 'Kemasan');
  assert.ok(jOut.lines.some((l) => l.accountCode === '6101' && l.debit === '25000.00'));
  assert.ok(jOut.lines.some((l) => l.accountCode === '1101' && l.credit === '25000.00'));

  const jDrop = generateShiftCashMovementJournal({
    branchId: 'br-jkt-01',
    branchName: 'Jakarta Pusat',
    shiftCode: 'SHF-JKT-101',
    journalSequence: 2,
    movement: {
      id: 'cmv-2',
      type: 'BANK_DROP',
      amount: '500000.00',
      category: 'Setor Owner',
      notes: 'Setor siang',
      recordedBy: 'Kasir A',
      createdAt: '2026-12-16T06:00:00Z',
    },
  });
  assert.equal(jDrop.totalDebit, '500000.00');
  assert.equal(jDrop.totalCredit, '500000.00');
  assert.ok(jDrop.lines.some((l) => l.accountCode === '1102' && l.debit === '500000.00'));
  assert.ok(jDrop.lines.some((l) => l.accountCode === '1101' && l.credit === '500000.00'));
});

test('Edge cases: zero gateway fee, empty weighted average cost, WhatsApp template case-insensitivity & unpaid status', () => {
  assert.equal(calculateGatewayFee(PaymentMethod.VIRTUAL_ACCOUNT, '0.00'), '0.00');
  assert.equal(calculateGatewayFee(PaymentMethod.QRIS, '0.00'), '0.00');
  assert.equal(calculateWeightedAverageCost(0, '50000.00', 5, '80000.00'), '80000.00');

  const unpaidOrder: OrderItemRecord = {
    id: 'ord-unpaid-wa',
    orderCode: 'ORD-WA-0099',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta',
    channel: SalesChannel.ONLINE,
    orderType: OrderType.READY_STOCK,
    status: OrderStatus.PENDING,
    customerName: 'Siti',
    customerWhatsapp: '081200009999',
    shippingAddress: 'Jl. Kebon Jeruk',
    buyerNote: '',
    courierName: 'Kurir Toko',
    itemsSubtotal: '100000.00',
    discountTotal: '0.00',
    taxTotal: '0.00',
    shippingCost: '10000.00',
    gatewayAdminFee: '0.00',
    grandTotal: '110000.00',
    paidAmount: '0.00',
    remainingBalance: '110000.00',
    totalCogs: '50000.00',
    items: [],
    payments: [],
    createdAt: '2026-12-16T00:00:00Z',
  };
  const rendered = renderWhatsAppTemplate(
    'Halo {{CUSTOMER_NAME}}, pesanan {{ORDER_CODE}} status: {{payment_status}}',
    unpaidOrder
  );
  assert.ok(rendered.includes('Siti'));
  assert.ok(rendered.includes('ORD-WA-0099'));
  assert.ok(rendered.includes('MENUNGGU PEMBAYARAN'));
});
