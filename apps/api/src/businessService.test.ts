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

test('Restocker bootstrap masks HPP/FIFO costs, hides inactive products, and returns empty movements/journals', () => {
  const filePath = makeTempStorePath('restocker-hpp-mask');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const firstVar = store.getSnapshot().variants[0];
    service.deactivateProductVariant(firstVar.id, ADMIN_SESSION);

    const restockerSession = {
      token: 'tok-restocker',
      accountId: 'stf-restocker-1',
      username: 'reseller1',
      fullName: 'Rina Reseller',
      role: 'RESTOCKER' as const,
      branchId: 'br-jkt-01',
      whatsappNumber: '628120000000',
      expiresAt: Date.now() + 60_000,
    };

    const boot = service.getBootstrapPayload(restockerSession);
    assert.deepEqual(boot.movements, []);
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
      initialMessage: 'Stok aman untuk reseller?',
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

test('createApp enforces Restocker RBAC 403 on barcode/order/inventory routes and keeps ADMIN_KASIR senderType', async () => {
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
    });
    const adminSess = bundle.staffAuth.authenticate('rbac_admin', 'AdminPassword#1')!;
    const restockerSess = bundle.staffAuth.authenticate('rbac_restocker', 'RestockerPassword#1')!;

    server = http.createServer(bundle.app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const lockedChecks: Array<[string, string, Record<string, unknown>]> = [
      ['PATCH', '/api/products/var-1/barcode', { barcodeSource: 'INTERNAL', barcode: '2001234567890' }],
      ['PATCH', '/api/orders/ord-1/status', { status: 'PACKED' }],
      ['POST', '/api/orders/ord-1/confirm-payment', { paymentMethod: 'CASH' }],
      ['PATCH', '/api/orders/ord-1/shipping', { shippingCost: '15000.00' }],
      ['POST', '/api/inventory/adjust', { branchId: 'br-jkt-01', variantId: 'var-1', qtyDelta: 5 }],
      ['POST', '/api/inventory/transfer', { fromBranchId: 'br-jkt-01', toBranchId: 'br-bdg-02', variantId: 'var-1', qty: 1 }],
    ];

    for (const [method, urlPath, body] of lockedChecks) {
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

    // Admin creates inquiry and sends ADMIN_KASIR message -> stored as ADMIN_KASIR (not BUYER)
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
      body: JSON.stringify({ senderType: 'ADMIN_KASIR', body: 'Halo dari reseller.' }),
    });
    assert.equal(spoofRes.status, 200);
    const spoofData = (await spoofRes.json()) as {
      inquiry: { messages: Array<{ senderType: string }> };
    };
    assert.equal(spoofData.inquiry.messages[spoofData.inquiry.messages.length - 1].senderType, 'RESTOCKER');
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
