import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  JournalStatus,
  OrderStatus,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
} from '@tokoku/shared/enums';
import { decMulInt } from '@tokoku/shared/decimal';
import { PersistentStore } from './persistentStore';
import { BusinessService } from './routes/businessService';
import type { StaffSessionInfo } from './staffAuth';

function makeTempStorePath(prefix: string): string {
  return path.join(os.tmpdir(), `niagaomni-${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
}

const ADMIN_SESSION: StaffSessionInfo = {
  token: 'tok-admin',
  accountId: 'adm-1',
  username: 'admin',
  fullName: 'Admin Uji',
  role: 'ADMIN',
  branchId: 'ALL',
  whatsappNumber: '628111000001',
  expiresAt: Date.now() + 3_600_000,
};

const KASIR_SESSION: StaffSessionInfo = {
  token: 'tok-kasir',
  accountId: 'ksr-1',
  username: 'kasir',
  fullName: 'Kasir Uji',
  role: 'KASIR',
  branchId: 'br-jkt-01',
  whatsappNumber: '628111000002',
  expiresAt: Date.now() + 3_600_000,
};

test('Mixed Ready-Stock + Pre-Order checkout deducts stock, reserves PO quota, posts balanced GL, and persists to disk', () => {
  const filePath = makeTempStorePath('mixed-checkout');
  try {
    const store1 = new PersistentStore(filePath);
    const service1 = new BusinessService(store1);
    const snap1 = store1.getSnapshot();

    const readyVariant = snap1.variants.find((v) => !v.isPreorder)!;
    const poVariant = snap1.variants.find((v) => v.isPreorder)!;
    const initialStock = snap1.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!.physicalQty;
    const initialPoReserved = poVariant.preorderReservedQty ?? 0;

    // Default storeSettings has taxEnabled: false
    const result = service1.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Rina Pembeli',
      customerEmail: 'rina@example.com',
      customerWhatsapp: '0812-3456-7890',
      shippingAddress: 'Jl. Melati No. 5, Jakarta Selatan',
      deliveryMethod: 'STORE_COURIER',
      distanceKm: 4, // 4 km * 2500 = 10000.00 (> min 5000.00)
      paymentMethod: PaymentMethod.QRIS,
      preorderPaymentOption: PreOrderPaymentOption.FULL_PAYMENT,
      items: [
        { variantId: readyVariant.id, qty: 2, tierType: PriceTierType.RETAIL },
        { variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL },
      ],
    });

    assert.equal(result.order.taxTotal, '0.00');
    assert.equal(result.order.shippingCost, '10000.00');
    assert.equal(result.journal.totalDebit, result.journal.totalCredit);
    assert.equal(
      result.journal.lines.some((l) => l.accountCode === '2102'),
      false,
      'Tax payable line 2102 must not appear when taxEnabled is false'
    );
    assert.equal(
      result.journal.lines.some((l) => l.accountCode === '4102' && l.credit === '10000.00'),
      true,
      'Shipping revenue 4102 must be credited'
    );
    assert.equal(
      result.journal.lines.some((l) => l.accountCode === '5101'),
      true,
      'COGS 5101 must be posted for the Ready-Stock line item even in a mixed Ready+PO cart'
    );

    // Reload from disk to verify atomic persistence
    const store2 = new PersistentStore(filePath);
    const snap2 = store2.getSnapshot();
    const reloadedStock = snap2.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!;
    const reloadedPo = snap2.variants.find((v) => v.id === poVariant.id)!;
    assert.equal(reloadedStock.physicalQty, initialStock - 2);
    assert.equal(reloadedPo.preorderReservedQty, initialPoReserved + 1);
    assert.ok(snap2.orders.some((o) => o.orderCode === result.order.orderCode));
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Optional tax toggle and COD shipping calculate accurately and produce balanced GL', () => {
  const filePath = makeTempStorePath('tax-cod');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);

    // Enable 11% PPN
    service.updateStoreSettings(
      {
        taxEnabled: true,
        taxName: 'PPN',
        taxRatePercent: '11.00',
        shippingRatePerKm: '3000.00',
        minShippingFee: '6000.00',
      },
      ADMIN_SESSION
    );

    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;
    // COD (Ketemuan / Bayar di Tempat) is free meetup shipping (Rp 0)
    const res = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Bapak Hendra',
      customerWhatsapp: '6281199887766',
      shippingAddress: 'Depan Minimarket Kemang Raya',
      deliveryMethod: 'COD',
      paymentMethod: PaymentMethod.COD,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });

    assert.equal(res.order.shippingCost, '0.00');
    assert.notEqual(res.order.taxTotal, '0.00');
    assert.equal(res.order.paidAmount, '0.00');
    assert.equal(res.order.remainingBalance, res.order.grandTotal);
    assert.equal(res.journal.totalDebit, res.journal.totalCredit);
    assert.ok(res.journal.lines.some((l) => l.accountCode === '2102'));
    assert.ok(res.journal.lines.some((l) => l.accountCode === '1103'));

    // Store Courier applies distance rate & minShippingFee (1 * 3000 < min 6000 => 6000.00)
    const courierRes = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Ibu Santi',
      customerWhatsapp: '6281199887755',
      shippingAddress: 'Jl. Kemang Raya No. 12',
      deliveryMethod: 'STORE_COURIER',
      distanceKm: 1,
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(courierRes.order.shippingCost, '6000.00');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('adjustInventory records exact qtyAfter and posts balanced inventory adjustment GL journal', () => {
  const filePath = makeTempStorePath('inv-adjust');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const beforeQty = snap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!.physicalQty;

    const adj = service.adjustInventory(
      {
        branchId: 'br-jkt-01',
        variantId: readyVariant.id,
        qtyDelta: -3,
        unitCost: '100000.00',
        notes: 'Stock opname susut',
      },
      ADMIN_SESSION
    );

    assert.equal(adj.movement.qtyAfter, beforeQty - 3);
    assert.equal(adj.stock.physicalQty, beforeQty - 3);
    assert.ok(adj.journal);
    assert.equal(adj.journal!.totalDebit, '300000.00');
    assert.equal(adj.journal!.totalCredit, '300000.00');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('syncOfflinePosTransactions is strictly idempotent and prevents duplicate stock deductions', () => {
  const filePath = makeTempStorePath('pos-sync');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const beforeQty = snap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!.physicalQty;

    const tx = {
      branchId: 'br-jkt-01',
      offlineClientTxId: 'OFFLINE-TX-9901',
      items: [{ variantId: readyVariant.id, qty: 2 }],
      payments: [{ method: PaymentMethod.CASH, amount: decMulInt(readyVariant.basePrice, 2) }],
    };

    const first = service.syncOfflinePosTransactions([tx], KASIR_SESSION);
    assert.equal(first.syncedCount, 1);
    assert.equal(first.duplicateCount, 0);
    assert.equal(first.failed.length, 0);

    const qtyAfterFirst = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!
      .physicalQty;
    assert.equal(qtyAfterFirst, beforeQty - 2);

    // Re-submit the exact same offlineClientTxId
    const second = service.syncOfflinePosTransactions([tx], KASIR_SESSION);
    assert.equal(second.syncedCount, 0);
    assert.equal(second.duplicateCount, 1);
    const qtyAfterSecond = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!
      .physicalQty;
    assert.equal(qtyAfterSecond, qtyAfterFirst, 'Stock must NOT be deducted twice');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Unauthenticated bootstrap and order lookup never leak other customers orders', () => {
  const filePath = makeTempStorePath('privacy');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);

    // Guest bootstrap without email or lookup credentials gets ZERO orders
    const guestPayload = service.getBootstrapPayload(undefined);
    assert.equal(guestPayload.orders.length, 0);
    assert.equal(guestPayload.journals.length, 0);
    assert.equal(guestPayload.auditLogs.length, 0);

    // Create a new order for specific buyer
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;
    const created = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Dina Rahma',
      customerEmail: 'dina@example.com',
      customerWhatsapp: '0812-8888-9999',
      shippingAddress: 'Jl. Sudirman No. 1',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });

    // Wrong WA cannot see Dina's order
    assert.equal(
      service.lookupCustomerOrders({
        orderCode: created.order.orderCode,
        whatsapp: '0812-0000-0000',
      }).length,
      0
    );

    // Matching Order Code + normalized WA (+62 format) returns Dina's order
    const foundByCode = service.lookupCustomerOrders({
      orderCode: created.order.orderCode,
      whatsapp: '+62 812-8888-9999',
    });
    assert.equal(foundByCode.length, 1);
    assert.equal(foundByCode[0].orderCode, created.order.orderCode);

    // Matching Gmail email returns Dina's order only
    const foundByEmail = service.getBootstrapPayload(undefined, { email: 'dina@example.com' });
    assert.equal(foundByEmail.orders.length, 1);
    assert.equal(foundByEmail.orders[0].orderCode, created.order.orderCode);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('checkoutOrder enforces idempotencyKey without deducting stock twice', () => {
  const filePath = makeTempStorePath('idempotency');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;
    const beforeQty = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!
      .physicalQty;

    const payload = {
      idempotencyKey: 'chk-same-cart-001',
      branchId: 'br-jkt-01',
      customerName: 'Tono',
      customerWhatsapp: '081212345678',
      shippingAddress: 'Jl. Gatot Subroto',
      deliveryMethod: 'PICKUP' as const,
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 2, tierType: PriceTierType.RETAIL }],
    };

    const first = service.checkoutOrder(payload);
    assert.notEqual(first.duplicate, true);
    const qtyAfterFirst = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!
      .physicalQty;
    assert.equal(qtyAfterFirst, beforeQty - 2);

    const second = service.checkoutOrder(payload);
    assert.equal(second.duplicate, true);
    assert.equal(second.order.id, first.order.id);
    const qtyAfterSecond = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!
      .physicalQty;
    assert.equal(qtyAfterSecond, qtyAfterFirst);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('PO payment policy FULL_ONLY rejects DP, DP_ONLY enforces dynamic DP %, and disabled payment/tier toggles apply', () => {
  const filePath = makeTempStorePath('po-policy');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const poVariant = store.getSnapshot().variants.find((v) => v.isPreorder)!;
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;

    // 1. FULL_ONLY rejects DOWN_PAYMENT
    service.updateStoreSettings(
      {
        poPaymentPolicy: 'FULL_ONLY',
        enabledPaymentMethods: { COD: false },
        enabledPriceTiers: { MEMBER: false, WHOLESALE: false },
      },
      ADMIN_SESSION
    );

    assert.throws(
      () =>
        service.checkoutOrder({
          branchId: 'br-jkt-01',
          customerName: 'Ayu',
          customerWhatsapp: '081200001111',
          shippingAddress: 'Jl. Merdeka',
          deliveryMethod: 'PICKUP',
          distanceKm: 0,
          paymentMethod: PaymentMethod.QRIS,
          preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
          items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
        }),
      /Lunas 100%/i
    );

    // Disabled COD must be rejected
    assert.throws(
      () =>
        service.checkoutOrder({
          branchId: 'br-jkt-01',
          customerName: 'Ayu',
          customerWhatsapp: '081200001111',
          shippingAddress: 'Jl. Merdeka',
          deliveryMethod: 'COD',
          distanceKm: 3,
          paymentMethod: PaymentMethod.COD,
          items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
        }),
      /dinonaktifkan/i
    );

    // Disabled MEMBER tier falls back to basePrice
    const retailOrder = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Ayu',
      customerWhatsapp: '081200001111',
      shippingAddress: 'Jl. Merdeka',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.MEMBER }],
    });
    assert.equal(retailOrder.order.items[0].unitPrice, readyVariant.basePrice);

    // 2. DP_ONLY with 50% DP enforces 50% DP
    service.updateStoreSettings(
      { poPaymentPolicy: 'DP_ONLY', poDpPercent: '50.00' },
      ADMIN_SESSION
    );
    const dpOrder = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Budi PO',
      customerWhatsapp: '081255556666',
      shippingAddress: 'Jl. Asia Afrika',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
      items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(dpOrder.order.paidAmount, dpOrder.order.remainingBalance);
    assert.equal(dpOrder.journal.totalDebit, dpOrder.journal.totalCredit);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('confirmOrderPayment settles COD & PO balances, and PO SHIPPED recognizes revenue + COGS once', () => {
  const filePath = makeTempStorePath('settle-po-fulfill');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;
    const poVariant = store.getSnapshot().variants.find((v) => v.isPreorder)!;

    // COD order -> confirmPayment -> PAID + balanced 1101/1103 journal
    const cod = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Sari COD',
      customerWhatsapp: '081277770001',
      shippingAddress: 'Jl. Kemang 1',
      deliveryMethod: 'COD',
      distanceKm: 2,
      paymentMethod: PaymentMethod.COD,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(cod.order.status, OrderStatus.PENDING);

    const settledCod = service.confirmOrderPayment(
      cod.order.id,
      { paymentMethod: PaymentMethod.CASH, amount: cod.order.remainingBalance },
      ADMIN_SESSION
    );
    assert.equal(settledCod.order.status, OrderStatus.PAID);
    assert.equal(settledCod.order.remainingBalance, '0.00');
    assert.equal(settledCod.journal.totalDebit, settledCod.journal.totalCredit);
    assert.ok(settledCod.journal.lines.some((l) => l.accountCode === '1103' && l.credit === cod.order.grandTotal));

    // PO DP order -> settle remaining -> advance to SHIPPED -> recognizes PO revenue (2103 -> 4101 + 5101/1201)
    const po = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Sari PO',
      customerWhatsapp: '081277770002',
      shippingAddress: 'Jl. Kemang 2',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
      items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    service.confirmOrderPayment(
      po.order.id,
      { paymentMethod: PaymentMethod.BANK_TRANSFER, amount: po.order.remainingBalance },
      ADMIN_SESSION
    );
    service.advanceOrderStatus(po.order.id, OrderStatus.PACKED, ADMIN_SESSION);
    const shipped = service.advanceOrderStatus(po.order.id, OrderStatus.SHIPPED, ADMIN_SESSION);
    assert.equal(shipped.order.poRevenueRecognized, true);
    assert.ok(shipped.journal);
    const revJournal = shipped.journal!;
    assert.equal(revJournal.totalDebit, revJournal.totalCredit);
    assert.ok(revJournal.lines.some((l) => l.accountCode === '2103'));
    assert.ok(revJournal.lines.some((l) => l.accountCode === '4101'));
    assert.ok(revJournal.lines.some((l) => l.accountCode === '5101'));

    // Moving to COMPLETED does NOT double-recognize PO revenue
    const completed = service.advanceOrderStatus(po.order.id, OrderStatus.COMPLETED, ADMIN_SESSION);
    assert.equal(completed.journal, undefined);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('cancelOrRefundOrder restores Ready-Stock + FIFO batch, releases PO quota, and posts reversal journals', () => {
  const filePath = makeTempStorePath('cancel-retur');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const poVariant = snap.variants.find((v) => v.isPreorder)!;
    const initialQty = snap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!.physicalQty;
    const initialPo = poVariant.preorderReservedQty ?? 0;

    const checkout = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Andi Retur',
      customerWhatsapp: '081233334444',
      shippingAddress: 'Jl. Thamrin',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [
        { variantId: readyVariant.id, qty: 2, tierType: PriceTierType.RETAIL },
        { variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL },
      ],
    });

    const cancelled = service.cancelOrRefundOrder(
      checkout.order.id,
      { reason: 'Pembeli membatalkan pesanan' },
      ADMIN_SESSION
    );
    assert.equal(cancelled.order.status, OrderStatus.REFUNDED);
    assert.ok(cancelled.reversals.length >= 1);
    assert.equal(
      cancelled.reversals[0].totalDebit,
      cancelled.reversals[0].totalCredit
    );

    const afterSnap = store.getSnapshot();
    const afterStock = afterSnap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!;
    const afterPo = afterSnap.variants.find((v) => v.id === poVariant.id)!;
    assert.equal(afterStock.physicalQty, initialQty);
    assert.equal(afterPo.preorderReservedQty, initialPo);
    const origJournal = afterSnap.journals.find((j) => j.id === checkout.journal.id)!;
    assert.equal(origJournal.status, JournalStatus.REVERSED);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('transferInventory blocks over-transfer, records TRANSFER_OUT & TRANSFER_IN, and negative adjustInventory deducts FIFO batches', () => {
  const filePath = makeTempStorePath('transfer-fifo');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const srcBefore = snap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!;
    const dstBefore = snap.stocks.find(
      (s) => s.branchId === 'br-bdg-02' && s.variantId === readyVariant.id
    )!;
    const avail = srcBefore.physicalQty - srcBefore.lockedQty;

    // Over-transfer must be blocked
    assert.throws(
      () =>
        service.transferInventory(
          {
            fromBranchId: 'br-jkt-01',
            toBranchId: 'br-bdg-02',
            variantId: readyVariant.id,
            qty: avail + 5,
          },
          ADMIN_SESSION
        ),
      /tidak mencukupi/i
    );

    // Valid transfer records both TRANSFER_OUT and TRANSFER_IN and moves FIFO qty
    const xfer = service.transferInventory(
      {
        fromBranchId: 'br-jkt-01',
        toBranchId: 'br-bdg-02',
        variantId: readyVariant.id,
        qty: 2,
      },
      ADMIN_SESSION
    );
    assert.ok(xfer.movements.some((m) => m.movementType === 'TRANSFER_OUT'));
    assert.ok(xfer.movements.some((m) => m.movementType === 'TRANSFER_IN'));
    assert.equal(xfer.sourceStock.physicalQty, srcBefore.physicalQty - 2);
    assert.equal(xfer.targetStock.physicalQty, dstBefore.physicalQty + 2);

    // Negative adjustInventory reduces fifoBatches remainingQty accurately
    const fifoTotalBefore = xfer.sourceStock.fifoBatches.reduce((sum, b) => sum + b.remainingQty, 0);
    const adj = service.adjustInventory(
      {
        branchId: 'br-jkt-01',
        variantId: readyVariant.id,
        qtyDelta: -2,
        unitCost: '100000.00',
        notes: 'Barang rusak',
      },
      ADMIN_SESSION
    );
    const fifoTotalAfter = adj.stock.fifoBatches.reduce((sum, b) => sum + b.remainingQty, 0);
    assert.equal(fifoTotalAfter, Math.max(0, fifoTotalBefore - 2));
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('updateOrderShipping posts balanced 1103/4102 adjustment journal on shipping cost increase and decrease', () => {
  const filePath = makeTempStorePath('shipping-adj-journal');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;

    const checkout = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Dina Ongkir',
      customerWhatsapp: '081299990001',
      shippingAddress: 'Jl. Sudirman 10',
      deliveryMethod: 'COD',
      distanceKm: 2,
      paymentMethod: PaymentMethod.COD,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });

    const initialCost = checkout.order.shippingCost;
    const journalsBefore = store.getSnapshot().journals.length;

    // 1. Increase shipping by +25000.00 -> Debit 1103 / Credit 4102
    const increased = service.updateOrderShipping(
      checkout.order.id,
      {
        shippingCost: (Number(initialCost) + 25000).toFixed(2),
        shippingNote: 'Tambahan jarak 5 km',
      },
      ADMIN_SESSION
    );
    const snapAfterInc = store.getSnapshot();
    assert.equal(snapAfterInc.journals.length, journalsBefore + 1);
    const incJournal = snapAfterInc.journals[0];
    assert.equal(incJournal.referenceType, 'SHIPPING_ADJUSTMENT');
    assert.equal(incJournal.totalDebit, '25000.00');
    assert.equal(incJournal.totalCredit, '25000.00');
    assert.ok(incJournal.lines.some((l) => l.accountCode === '1103' && l.debit === '25000.00'));
    assert.ok(incJournal.lines.some((l) => l.accountCode === '4102' && l.credit === '25000.00'));

    // 2. Decrease shipping by -10000.00 -> Debit 4102 / Credit 1103
    service.updateOrderShipping(
      increased.id,
      {
        shippingCost: (Number(increased.shippingCost) - 10000).toFixed(2),
        shippingNote: 'Diskon ongkir kurir toko',
      },
      ADMIN_SESSION
    );
    const snapAfterDec = store.getSnapshot();
    assert.equal(snapAfterDec.journals.length, journalsBefore + 2);
    const decJournal = snapAfterDec.journals[0];
    assert.equal(decJournal.referenceType, 'SHIPPING_ADJUSTMENT');
    assert.equal(decJournal.totalDebit, '10000.00');
    assert.equal(decJournal.totalCredit, '10000.00');
    assert.ok(decJournal.lines.some((l) => l.accountCode === '4102' && l.debit === '10000.00'));
    assert.ok(decJournal.lines.some((l) => l.accountCode === '1103' && l.credit === '10000.00'));
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Restocker bootstrap masks HPP/FIFO/movement costs, hides inactive products, and returns branch movements only', () => {
  const filePath = makeTempStorePath('restocker-hpp-mask');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const firstVar = store.getSnapshot().variants[0];
    service.deactivateProductVariant(firstVar.id, ADMIN_SESSION);

    const restockerSession = {
      token: 'tok-restocker',
      accountId: 'stf-restocker-1',
      username: 'gudang1',
      fullName: 'Dika Restocker',
      role: 'RESTOCKER' as const,
      branchId: 'br-jkt-01',
      whatsappNumber: '628120000000',
      expiresAt: Date.now() + 60_000,
    };

    const boot = service.getBootstrapPayload(restockerSession);
    assert.ok(boot.movements.every((m) => m.branchId === 'br-jkt-01' && m.unitCost === '0.00'));
    assert.deepEqual(boot.journals, []);
    assert.ok(boot.variants.every((v) => v.isActive !== false));
    assert.ok(!boot.variants.some((v) => v.id === firstVar.id));
    assert.ok(boot.variants.every((v) => v.defaultCostPrice === '0.00'));
    assert.ok(boot.stocks.every((s) => s.weightedAvgCost === '0.00'));
    assert.ok(boot.stocks.every((s) => Array.isArray(s.fifoBatches) && s.fifoBatches.length === 0));

    // Inquiry messages preserve ADMIN_KASIR without mapping to BUYER
    const inq = service.createInquiry({
      branchId: 'br-jkt-01',
      sku: 'TEST-SKU',
      productName: 'Test Produk',
      buyerName: 'Admin Utama',
      initialMessage: 'Stok aman untuk restock?',
      senderType: 'ADMIN_KASIR',
    });
    assert.equal(inq.messages[0].senderType, 'ADMIN_KASIR');
    const updated = service.appendInquiryMessage(inq.id, {
      senderType: 'ADMIN_KASIR',
      body: 'Siap kirim hari ini.',
      senderLabel: 'Admin Utama (Admin / Kasir)',
    });
    assert.equal(updated.messages[1].senderType, 'ADMIN_KASIR');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('PersistentStore uses /tmp/niagaomni-store.json when VERCEL=1', () => {
  const prevVercel = process.env.VERCEL;
  const vercelTmpPath = '/tmp/niagaomni-store.json';
  const existedBefore = fs.existsSync(vercelTmpPath);
  try {
    process.env.VERCEL = '1';
    const store = new PersistentStore();
    assert.equal(store.getFilePath(), vercelTmpPath);
    assert.equal(fs.existsSync(vercelTmpPath), true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (!existedBefore && fs.existsSync(vercelTmpPath)) {
      fs.unlinkSync(vercelTmpPath);
    }
  }
});

test('createApp separates Restocker (stock manager) vs Reseller (sales partner) RBAC strictly', async () => {
  const { createApp } = await import('./createApp');
  const http = await import('node:http');
  const filePath = makeTempStorePath('http-rbac');
  let server: ReturnType<typeof http.createServer> | null = null;
  try {
    const bundle = createApp({ storePath: filePath });
    bundle.staffAuth.setupInitialStaff({
      adminUsername: 'rbac_admin',
      adminPassword: 'AdminPassword#1',
      restockerUsername: 'rbac_restocker',
      restockerPassword: 'RestockerPassword#1',
      restockerBranchId: 'br-jkt-01',
      resellerUsername: 'rbac_reseller',
      resellerPassword: 'ResellerPassword#1',
      resellerFullName: 'Rina Penjual',
      resellerBranchId: 'br-jkt-01',
    });
    const adminSess = bundle.staffAuth.authenticate('rbac_admin', 'AdminPassword#1')!;
    const restockerSess = bundle.staffAuth.authenticate('rbac_restocker', 'RestockerPassword#1')!;
    const resellerSess = bundle.staffAuth.authenticate('rbac_reseller', 'ResellerPassword#1')!;
    const readyVar = bundle.persistentStore.getSnapshot().variants.find((v) => !v.isPreorder)!;

    server = http.createServer(bundle.app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    // 1. Restocker CAN add stock & update rack/reorderPoint on assigned branch (and response masks HPP)
    const beforeQty =
      bundle.persistentStore
        .getSnapshot()
        .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVar.id)
        ?.physicalQty ?? 0;

    const restockOwnRes = await fetch(`${base}/api/inventory/adjust`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${restockerSess.token}`,
      },
      body: JSON.stringify({
        branchId: 'br-jkt-01',
        variantId: readyVar.id,
        qtyDelta: 7,
        unitCost: '999999.00', // must be ignored for RESTOCKER
        notes: 'Barang masuk gudang',
      }),
    });
    assert.equal(restockOwnRes.status, 201);
    const restockData = (await restockOwnRes.json()) as {
      stock: { physicalQty: number; weightedAvgCost: string };
      movement: { unitCost: string };
      journal?: unknown;
    };
    assert.equal(restockData.stock.physicalQty, beforeQty + 7);
    assert.equal(restockData.stock.weightedAvgCost, '0.00');
    assert.equal(restockData.movement.unitCost, '0.00');
    assert.equal(restockData.journal, undefined);

    // Restocker CANNOT adjust another branch's stock (400 branch guard)
    const restockOtherBranchRes = await fetch(`${base}/api/inventory/adjust`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${restockerSess.token}`,
      },
      body: JSON.stringify({
        branchId: 'br-bdg-02',
        variantId: readyVar.id,
        qtyDelta: 5,
      }),
    });
    assert.equal(restockOtherBranchRes.status, 400);

    // Restocker CAN update binLocation/reorderPoint on own branch
    const metaRes = await fetch(`${base}/api/inventory/stock-meta`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${restockerSess.token}`,
      },
      body: JSON.stringify({
        branchId: 'br-jkt-01',
        variantId: readyVar.id,
        reorderPoint: 8,
        binLocation: 'RAK-G02',
      }),
    });
    assert.equal(metaRes.status, 200);

    // Restocker is strictly blocked (403) from orders, reseller orders, barcode edits, and cross-branch transfer
    const restockerLockedChecks: Array<[string, string, Record<string, unknown>]> = [
      ['PATCH', `/api/products/${readyVar.id}/barcode`, { barcodeSource: 'INTERNAL', barcode: '2001234567890' }],
      ['PATCH', '/api/orders/ord-1/status', { status: 'PACKED' }],
      ['POST', '/api/orders/ord-1/confirm-payment', { paymentMethod: 'CASH' }],
      ['PATCH', '/api/orders/ord-1/shipping', { shippingCost: '15000.00' }],
      ['POST', '/api/orders/reseller', { branchId: 'br-jkt-01', customerName: 'X', customerWhatsapp: '0812345678', items: [{ variantId: readyVar.id, qty: 1 }] }],
      ['POST', '/api/inventory/transfer', { fromBranchId: 'br-jkt-01', toBranchId: 'br-bdg-02', variantId: readyVar.id, qty: 1 }],
    ];

    for (const [method, urlPath, body] of restockerLockedChecks) {
      const res = await fetch(`${base}${urlPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${restockerSess.token}`,
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403, `Expected 403 for RESTOCKER on ${method} ${urlPath}, got ${res.status}`);
    }

    // 2. Reseller CAN submit sales orders with automatic wholesale pricing & PENDING status, and sees ONLY own orders
    const resellerOrderRes = await fetch(`${base}/api/orders/reseller`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resellerSess.token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'rsl-test-order-1',
        branchId: 'br-jkt-01',
        customerName: 'Pembeli Dropship Ibu Ani',
        customerWhatsapp: '081299988877',
        shippingAddress: 'Jl. Sudirman No 10 Jakarta',
        deliveryMethod: 'STORE_COURIER',
        paymentMethod: 'BANK_TRANSFER',
        items: [{ variantId: readyVar.id, qty: 1, tierType: 'RETAIL' }],
      }),
    });
    assert.equal(resellerOrderRes.status, 201);
    const resellerOrderData = (await resellerOrderRes.json()) as {
      order: {
        orderCode: string;
        status: string;
        resellerUsername?: string;
        totalCogs: string;
        items: Array<{ unitPrice: string }>;
      };
    };
    assert.equal(resellerOrderData.order.status, 'PENDING');
    assert.equal(resellerOrderData.order.resellerUsername, 'rbac_reseller');
    assert.equal(resellerOrderData.order.totalCogs, '0.00');
    assert.equal(resellerOrderData.order.items[0].unitPrice, readyVar.wholesalePrice);

    // Reseller bootstrap ONLY contains their own order (never other customers' seed orders) and masks HPP
    const resellerBootRes = await fetch(`${base}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${resellerSess.token}` },
    });
    assert.equal(resellerBootRes.status, 200);
    const resellerBoot = (await resellerBootRes.json()) as {
      role: string;
      orders: Array<{ orderCode: string }>;
      movements: unknown[];
      journals: unknown[];
      variants: Array<{ defaultCostPrice: string }>;
    };
    assert.equal(resellerBoot.role, 'RESELLER');
    assert.equal(resellerBoot.orders.length, 1);
    assert.equal(resellerBoot.orders[0].orderCode, resellerOrderData.order.orderCode);
    assert.deepEqual(resellerBoot.movements, []);
    assert.deepEqual(resellerBoot.journals, []);
    assert.ok(resellerBoot.variants.every((v) => v.defaultCostPrice === '0.00'));

    // Reseller is strictly blocked (403) from stock adjustment, stock meta, POS, and admin order actions
    const resellerLockedChecks: Array<[string, string, Record<string, unknown>]> = [
      ['POST', '/api/inventory/adjust', { branchId: 'br-jkt-01', variantId: readyVar.id, qtyDelta: 5 }],
      ['PATCH', '/api/inventory/stock-meta', { branchId: 'br-jkt-01', variantId: readyVar.id, reorderPoint: 3 }],
      ['POST', '/api/inventory/transfer', { fromBranchId: 'br-jkt-01', toBranchId: 'br-bdg-02', variantId: readyVar.id, qty: 1 }],
      ['POST', '/api/orders/manual', { branchId: 'br-jkt-01', customerName: 'X', customerWhatsapp: '0812345678', items: [{ variantId: readyVar.id, qty: 1 }] }],
      ['PATCH', '/api/orders/ord-1/status', { status: 'PAID' }],
      ['POST', '/api/orders/ord-1/confirm-payment', { paymentMethod: 'CASH' }],
    ];
    for (const [method, urlPath, body] of resellerLockedChecks) {
      const res = await fetch(`${base}${urlPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${resellerSess.token}`,
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403, `Expected 403 for RESELLER on ${method} ${urlPath}, got ${res.status}`);
    }

    // 3. Admin creates inquiry and sends ADMIN_KASIR message -> stored as ADMIN_KASIR
    const createRes = await fetch(`${base}/api/inquiries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSess.token}`,
      },
      body: JSON.stringify({
        branchId: 'br-jkt-01',
        sku: 'KTL-V60',
        productName: 'Kettle V60',
        initialMessage: 'Cek stok terbaru',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdData = (await createRes.json()) as { inquiry: { id: string } };

    const msgRes = await fetch(`${base}/api/inquiries/${createdData.inquiry.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSess.token}`,
      },
      body: JSON.stringify({ senderType: 'ADMIN_KASIR', body: 'Siap kirim.' }),
    });
    assert.equal(msgRes.status, 200);
    const msgData = (await msgRes.json()) as {
      inquiry: { messages: Array<{ senderType: string; senderLabel: string }> };
    };
    const lastAdminMsg = msgData.inquiry.messages[msgData.inquiry.messages.length - 1];
    assert.equal(lastAdminMsg.senderType, 'ADMIN_KASIR');
    assert.match(lastAdminMsg.senderLabel, /Admin \/ Kasir/);

    // Restocker trying to spoof ADMIN_KASIR is forced to RESTOCKER server-side
    const spoofRes = await fetch(`${base}/api/inquiries/${createdData.inquiry.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${restockerSess.token}`,
      },
      body: JSON.stringify({ senderType: 'ADMIN_KASIR', body: 'Halo dari gudang.' }),
    });
    assert.equal(spoofRes.status, 200);
    const spoofData = (await spoofRes.json()) as {
      inquiry: { messages: Array<{ senderType: string }> };
    };
    assert.equal(spoofData.inquiry.messages[spoofData.inquiry.messages.length - 1].senderType, 'RESTOCKER');

    // Reseller CANNOT reply to Admin's internal ticket, only to their own ticket
    const resellerForeignInqRes = await fetch(`${base}/api/inquiries/${createdData.inquiry.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resellerSess.token}`,
      },
      body: JSON.stringify({ senderType: 'RESELLER', body: 'Coba intip tiket internal' }),
    });
    assert.equal(resellerForeignInqRes.status, 400);

    const resellerOwnInqRes = await fetch(`${base}/api/inquiries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resellerSess.token}`,
      },
      body: JSON.stringify({
        branchId: 'br-jkt-01',
        sku: readyVar.sku,
        productName: readyVar.productName,
        initialMessage: 'Apakah stok aman untuk 10 pcs?',
      }),
    });
    assert.equal(resellerOwnInqRes.status, 201);
    const resellerOwnInqData = (await resellerOwnInqRes.json()) as {
      inquiry: { id: string; messages: Array<{ senderType: string }> };
    };
    assert.equal(resellerOwnInqData.inquiry.messages[0].senderType, 'RESELLER');
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('createApp CORS middleware allows configured multi-origin requests, handles OPTIONS preflight, and blocks unknown origins', async () => {
  const http = await import('node:http');
  const { createApp } = await import('./createApp');
  const filePath = makeTempStorePath('cors-middleware');
  let server: import('node:http').Server | null = null;
  try {
    const bundle = createApp({
      storePath: filePath,
      corsOrigin: 'https://fe.niagaomni.vercel.app, https://admin.niagaomni.vercel.app/',
    });
    server = http.createServer(bundle.app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    // 1. Preflight OPTIONS from allowed origin (including trailing-slash normalization)
    const preflight = await fetch(`${base}/api/health`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://admin.niagaomni.vercel.app',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type,Authorization',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get('access-control-allow-origin'),
      'https://admin.niagaomni.vercel.app'
    );
    assert.equal(preflight.headers.get('vary'), 'Origin');
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /PATCH/);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Authorization/);

    // 2. Actual GET from first allowed origin
    const allowedGet = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://fe.niagaomni.vercel.app' },
    });
    assert.equal(allowedGet.status, 200);
    assert.equal(
      allowedGet.headers.get('access-control-allow-origin'),
      'https://fe.niagaomni.vercel.app'
    );

    // 3. Disallowed origin must NEVER be reflected in Access-Control-Allow-Origin
    const blockedGet = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedGet.status, 200);
    assert.equal(blockedGet.headers.get('access-control-allow-origin'), null);

    const blockedPreflight = await fetch(`${base}/api/health`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(blockedPreflight.status, 204);
    assert.equal(blockedPreflight.headers.get('access-control-allow-origin'), null);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Duplicate variantId aggregation prevents overselling, and Weighted Average valuation is honored', () => {
  const filePath = makeTempStorePath('dup-oversell-wavg');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const stock = snap.stocks.find(
      (s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id
    )!;
    const avail = stock.physicalQty - stock.lockedQty;

    // Duplicate lines summing > available MUST fail in checkoutOrder
    const halfPlusOne = Math.floor(avail / 2) + 1;
    assert.throws(
      () =>
        service.checkoutOrder({
          branchId: 'br-jkt-01',
          customerName: 'Oversell Test',
          customerWhatsapp: '081234500001',
          shippingAddress: 'Jl. Test',
          deliveryMethod: 'PICKUP',
          distanceKm: 0,
          paymentMethod: PaymentMethod.QRIS,
          items: [
            { variantId: readyVariant.id, qty: halfPlusOne, tierType: PriceTierType.RETAIL },
            { variantId: readyVariant.id, qty: halfPlusOne, tierType: PriceTierType.RETAIL },
          ],
        }),
      /tidak mencukupi/i
    );

    // Duplicate lines summing > available MUST also fail in recordPosTransaction
    assert.throws(
      () =>
        service.recordPosTransaction(
          {
            branchId: 'br-jkt-01',
            items: [
              { variantId: readyVariant.id, qty: halfPlusOne },
              { variantId: readyVariant.id, qty: halfPlusOne },
            ],
            payments: [{ method: PaymentMethod.CASH, amount: '99999999.00' }],
          },
          ADMIN_SESSION
        ),
      /tidak mencukupi/i
    );

    // Switch branch to WEIGHTED_AVERAGE and verify COGS uses weightedAvgCost
    service.updateBranch(
      'br-jkt-01',
      { valuationMethod: 'WEIGHTED_AVERAGE' as import('@tokoku/shared/enums').ValuationMethod },
      ADMIN_SESSION
    );
    const afterBranchUpdate = store
      .getSnapshot()
      .stocks.find((s) => s.branchId === 'br-jkt-01' && s.variantId === readyVariant.id)!;
    const res = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Weighted Avg Buyer',
      customerWhatsapp: '081234500002',
      shippingAddress: 'Jl. Test',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(res.order.items[0].unitCogs, afterBranchUpdate.weightedAvgCost);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Vouchers, Customer CRM Member verification, POS Shift Cash Movements, and Pure PO Shipping GL stay balanced', () => {
  const filePath = makeTempStorePath('vouchers-crm-shift-po');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const poVariant = snap.variants.find((v) => v.isPreorder)!;

    // 1. Create Voucher HEMAT10 (10% max 50,000)
    const voucher = service.createVoucher(
      {
        code: 'HEMAT10',
        name: 'Promo Hemat 10%',
        discountType: 'PERCENT',
        discountValue: '10.00',
        maxDiscountAmount: '50000.00',
        minOrderAmount: '50000.00',
        maxUsageCount: 5,
      },
      ADMIN_SESSION
    );
    assert.equal(voucher.code, 'HEMAT10');

    // 2. Unregistered buyer requesting MEMBER tier on storefront gets RETAIL basePrice
    const anonRes = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Pembeli Baru',
      customerWhatsapp: '081299990001',
      shippingAddress: 'Ambil di toko',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      voucherCode: 'HEMAT10',
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.MEMBER }],
    });
    assert.equal(anonRes.order.items[0].unitPrice, readyVariant.basePrice);
    assert.equal(anonRes.order.voucherCode, 'HEMAT10');
    assert.ok(Number(anonRes.order.discountTotal) > 0);
    assert.equal(store.getSnapshot().vouchers.find((v) => v.id === voucher.id)?.usedCount, 1);

    // Buyer was auto-upserted into CRM; Admin promotes them to MEMBER -> next checkout gets memberPrice automatically
    const savedCust = store
      .getSnapshot()
      .customers.find((c) => c.whatsapp === '6281299990001')!;
    assert.ok(savedCust);
    assert.equal(savedCust.orderCount, 1);
    service.updateCustomer(savedCust.id, { tier: PriceTierType.MEMBER }, ADMIN_SESSION);

    const memberRes = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Pembeli Baru',
      customerWhatsapp: '081299990001',
      shippingAddress: 'Ambil di toko',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(memberRes.order.items[0].unitPrice, readyVariant.memberPrice);

    // Cancel first order -> voucher usage decrements back to 0
    service.cancelOrRefundOrder(anonRes.order.id, { reason: 'Tes retur voucher' }, ADMIN_SESSION);
    assert.equal(store.getSnapshot().vouchers.find((v) => v.id === voucher.id)?.usedCount, 0);

    // 3. POS Shift Cash Movement (CASH_OUT + BANK_DROP + CASH_IN) updates expectedCash & posts balanced GL
    const shift = service.openPosShift(
      { branchId: 'br-jkt-01', cashierName: 'Rina', openingCash: '500000.00' },
      ADMIN_SESSION
    );
    const outMv = service.recordShiftCashMovement(
      shift.id,
      { type: 'CASH_OUT', amount: '50000.00', category: 'Kemasan', notes: 'Plastik' },
      ADMIN_SESSION
    );
    assert.equal(outMv.shift.expectedCash, '450000.00');
    assert.equal(outMv.journal.expenseCategory, 'Kemasan');
    assert.equal(outMv.journal.totalDebit, outMv.journal.totalCredit);

    const dropMv = service.recordShiftCashMovement(
      shift.id,
      { type: 'BANK_DROP', amount: '200000.00', category: 'Setor Owner', notes: 'Setor siang' },
      ADMIN_SESSION
    );
    assert.equal(dropMv.shift.expectedCash, '250000.00');

    // Cannot take more cash than expectedCash
    assert.throws(
      () =>
        service.recordShiftCashMovement(
          shift.id,
          { type: 'CASH_OUT', amount: '300000.00', category: 'Lain', notes: 'Berlebih' },
          ADMIN_SESSION
        ),
      /tidak mencukupi/i
    );

    // 4. Unfulfilled Pure Pre-Order shipping update adjusts 2103 (NOT 4102) so PO fulfillment doesn't double-count 4102
    const poOrder = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Dewi PO',
      customerWhatsapp: '081299990005',
      shippingAddress: 'Jl. Gatot Subroto',
      deliveryMethod: 'STORE_COURIER',
      distanceKm: 2,
      paymentMethod: PaymentMethod.QRIS,
      preorderPaymentOption: PreOrderPaymentOption.FULL_PAYMENT,
      items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    const oldShip = poOrder.order.shippingCost;
    const newShip = (Number(oldShip) + 15000).toFixed(2);
    service.updateOrderShipping(
      poOrder.order.id,
      { shippingCost: newShip, shippingNote: 'Tambahan packing kayu' },
      ADMIN_SESSION
    );
    const shipAdjJournal = store
      .getSnapshot()
      .journals.find((j) => j.referenceType === 'SHIPPING_ADJUSTMENT' && j.referenceId === poOrder.order.orderCode)!;
    assert.ok(
      shipAdjJournal.lines.some((l) => l.accountCode === '2103' && l.credit === '15000.00'),
      'Unfulfilled pure PO shipping increase must credit 2103, not 4102'
    );

    // Settle remaining 15k -> pack -> ship -> verify 2103 nets to 0 and 4102 equals newShip (no double counting)
    service.confirmOrderPayment(
      poOrder.order.id,
      { paymentMethod: PaymentMethod.BANK_TRANSFER, amount: '15000.00' },
      ADMIN_SESSION
    );
    service.advanceOrderStatus(poOrder.order.id, OrderStatus.PACKED, ADMIN_SESSION);
    service.advanceOrderStatus(poOrder.order.id, OrderStatus.SHIPPED, ADMIN_SESSION);

    const poJournals = store
      .getSnapshot()
      .journals.filter((j) => j.referenceId === poOrder.order.orderCode);
    const credit4102 = poJournals
      .flatMap((j) => j.lines)
      .filter((l) => l.accountCode === '4102')
      .reduce((acc, l) => acc + Number(l.credit) - Number(l.debit), 0);
    assert.equal(credit4102.toFixed(2), newShip);

    // 5. Operating expense stores expenseCategory cleanly
    const exp = service.recordOperatingExpense(
      {
        branchId: 'br-jkt-01',
        category: 'Listrik & Air',
        description: 'Token PLN',
        amount: '120000.00',
        paymentSource: 'CASH',
      },
      ADMIN_SESSION
    );
    assert.equal(exp.journal.expenseCategory, 'Listrik & Air');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Regression suite: free 100%-voucher order, POS mixed-cart PAID & non-cash cap, transfer GL, PO unpaid ship guard, voucher/customer/backup validation', () => {
  const filePath = makeTempStorePath('regression-sweep');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;
    const poVariant = snap.variants.find((v) => v.isPreorder)!;

    // 1. 100%-discounted free order settles immediately as PAID even in MANUAL_PENDING mode
    service.updateStoreSettings({ onlinePaymentVerification: 'MANUAL_PENDING' }, ADMIN_SESSION);
    service.createVoucher(
      {
        code: 'GRATIS100',
        name: 'Promo Gratis 100%',
        discountType: 'PERCENT',
        discountValue: '100.00',
      },
      ADMIN_SESSION
    );
    const freeOrder = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Rani Gratis',
      customerWhatsapp: '081288881111',
      shippingAddress: 'Ambil di Toko',
      deliveryMethod: 'PICKUP',
      distanceKm: 0,
      paymentMethod: PaymentMethod.QRIS,
      voucherCode: 'GRATIS100',
      items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    assert.equal(freeOrder.order.grandTotal, '0.00');
    assert.equal(freeOrder.order.status, OrderStatus.PAID);
    assert.equal(freeOrder.order.remainingBalance, '0.00');
    assert.equal(freeOrder.journal.totalDebit, freeOrder.journal.totalCredit);

    // 2. updateVoucher switching FIXED (50,000) -> PERCENT must reject > 100%
    const fixedVch = service.createVoucher(
      {
        code: 'FIX50K',
        name: 'Fixed 50k',
        discountType: 'FIXED',
        discountValue: '50000.00',
      },
      ADMIN_SESSION
    );
    assert.throws(
      () => service.updateVoucher(fixedVch.id, { discountType: 'PERCENT' }, ADMIN_SESSION),
      /100%/i
    );

    // 3. POS mixed Ready+PO cart stays PAID (not terminal COMPLETED), records posShiftId, and rejects non-cash overpayment
    const shift = service.openPosShift(
      { branchId: 'br-jkt-01', cashierName: 'Kasir Reg', openingCash: '200000.00' },
      ADMIN_SESSION
    );
    const totalMixedPrice = (
      Number(readyVariant.basePrice) + Number(poVariant.basePrice)
    ).toFixed(2);
    const posMixed = service.recordPosTransaction(
      {
        branchId: 'br-jkt-01',
        posShiftId: shift.id,
        items: [
          { variantId: readyVariant.id, qty: 1 },
          { variantId: poVariant.id, qty: 1 },
        ],
        payments: [{ method: PaymentMethod.QRIS, amount: totalMixedPrice }],
      },
      ADMIN_SESSION
    );
    assert.equal(posMixed.order.status, OrderStatus.PAID);
    assert.equal(posMixed.order.posShiftId, shift.id);

    assert.throws(
      () =>
        service.recordPosTransaction(
          {
            branchId: 'br-jkt-01',
            posShiftId: shift.id,
            items: [{ variantId: readyVariant.id, qty: 1 }],
            payments: [
              {
                method: PaymentMethod.QRIS,
                amount: (Number(readyVariant.basePrice) + 50000).toFixed(2),
              },
            ],
          },
          ADMIN_SESSION
        ),
      /non-tunai/i
    );

    // 4. transferInventory posts balanced inter-branch clearing GL (1199 nets to 0.00)
    const beforeJournalsLen = store.getSnapshot().journals.length;
    service.transferInventory(
      {
        fromBranchId: 'br-jkt-01',
        toBranchId: 'br-bdg-02',
        variantId: readyVariant.id,
        qty: 1,
      },
      ADMIN_SESSION
    );
    const newTransferJournals = store
      .getSnapshot()
      .journals.slice(0, store.getSnapshot().journals.length - beforeJournalsLen)
      .filter((j) => j.referenceType === 'STOCK_TRANSFER');
    assert.equal(newTransferJournals.length, 2);
    const net1199 = newTransferJournals
      .flatMap((j) => j.lines)
      .filter((l) => l.accountCode === '1199')
      .reduce((acc, l) => acc + Number(l.debit) - Number(l.credit), 0);
    assert.equal(net1199, 0);

    // 5. Unpaid DP Pre-Order cannot be shipped until remaining balance is settled,
    // and shipping increase + final payment splits 1103 vs 2103 without driving 1103 negative
    service.updateStoreSettings({ onlinePaymentVerification: 'AUTO_PAID' }, ADMIN_SESSION);
    const poDp = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Tono PO',
      customerWhatsapp: '081288882222',
      shippingAddress: 'Jl. Sudirman 10',
      deliveryMethod: 'STORE_COURIER',
      distanceKm: 2,
      paymentMethod: PaymentMethod.QRIS,
      preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
      items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });
    service.advanceOrderStatus(poDp.order.id, OrderStatus.PACKED, ADMIN_SESSION);
    assert.throws(
      () => service.advanceOrderStatus(poDp.order.id, OrderStatus.SHIPPED, ADMIN_SESSION),
      /belum lunas/i
    );

    // Add 10k shipping -> creates 10k in 1103; then settle entire remainingBalance -> 1103 nets to 0.00!
    const nextShip = (Number(poDp.order.shippingCost) + 10000).toFixed(2);
    const updatedPo = service.updateOrderShipping(
      poDp.order.id,
      { shippingCost: nextShip, shippingNote: 'Asuransi ekspedisi' },
      ADMIN_SESSION
    );
    service.confirmOrderPayment(
      poDp.order.id,
      { paymentMethod: PaymentMethod.BANK_TRANSFER, amount: updatedPo.remainingBalance },
      ADMIN_SESSION
    );
    const po1103Net = store
      .getSnapshot()
      .journals.filter((j) => j.referenceId === poDp.order.orderCode)
      .flatMap((j) => j.lines)
      .filter((l) => l.accountCode === '1103')
      .reduce((acc, l) => acc + Number(l.debit) - Number(l.credit), 0);
    assert.equal(po1103Net, 0, 'COA 1103 must net cleanly to 0 after split 1103/2103 PO settlement');

    // 6. Duplicate customer WA/email rejection & short WhatsApp rejection
    const c1 = service.createOrUpdateCustomer(
      { name: 'Pelanggan Satu', whatsapp: '081311112222', email: 'satu@toko.id' },
      ADMIN_SESSION
    );
    const c2 = service.createOrUpdateCustomer(
      { name: 'Pelanggan Dua', whatsapp: '081333334444', email: 'dua@toko.id' },
      ADMIN_SESSION
    );
    assert.throws(
      () => service.updateCustomer(c2.id, { whatsapp: c1.whatsapp }, ADMIN_SESSION),
      /sudah digunakan/i
    );
    assert.throws(
      () => service.updateCustomer(c2.id, { whatsapp: '123' }, ADMIN_SESSION),
      /minimal 6 digit/i
    );

    // 7. restoreStoreBackup rejects backup with zero active branches
    const exported = service.exportStoreBackup();
    assert.throws(
      () =>
        service.restoreStoreBackup(
          {
            ...exported,
            branches: exported.branches.map((b) => ({ ...b, isActive: false })),
          },
          ADMIN_SESSION
        ),
      /minimal harus ada 1 cabang yang berstatus aktif/i
    );
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});
