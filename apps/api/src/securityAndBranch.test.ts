import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrderStatus, PaymentMethod } from '@tokoku/shared/enums';
import { PersistentStore } from './persistentStore';
import { BusinessService } from './routes/businessService';
import { StaffAuthStore, type StaffSessionInfo } from './staffAuth';

function makeTempStorePath(prefix: string): string {
  return path.join(
    os.tmpdir(),
    `tokoku-sec-${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
  );
}

const KASIR_JKT: StaffSessionInfo = {
  token: 'tok-kasir-jkt',
  accountId: 'ksr-jkt',
  username: 'kasir_jkt',
  fullName: 'Kasir Jakarta',
  role: 'KASIR',
  branchId: 'br-jkt-01',
  whatsappNumber: '628111000001',
  expiresAt: Date.now() + 3_600_000,
};

const ADMIN_ALL: StaffSessionInfo = {
  token: 'tok-admin-all',
  accountId: 'adm-1',
  username: 'admin',
  fullName: 'Admin Pusat',
  role: 'ADMIN',
  branchId: 'ALL',
  whatsappNumber: '628111000000',
  expiresAt: Date.now() + 3_600_000,
};

test('Public CUSTOMER and KASIR bootstrap never expose HPP/COGS (defaultCostPrice, weightedAvgCost, fifoBatches)', () => {
  const filePath = makeTempStorePath('hpp-sanitize');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);

    const customerPayload = service.getBootstrapPayload(undefined);
    assert.ok(customerPayload.variants.length > 0);
    for (const v of customerPayload.variants) {
      assert.equal(v.defaultCostPrice, '0.00', 'Customer must never receive defaultCostPrice');
    }
    for (const s of customerPayload.stocks) {
      assert.equal(s.weightedAvgCost, '0.00', 'Customer must never receive weightedAvgCost');
      assert.deepEqual(s.fifoBatches, [], 'Customer must never receive fifoBatches');
    }

    const kasirPayload = service.getBootstrapPayload(KASIR_JKT);
    for (const v of kasirPayload.variants) {
      assert.equal(v.defaultCostPrice, '0.00', 'Kasir must never receive defaultCostPrice');
    }
    for (const s of kasirPayload.stocks) {
      assert.equal(s.branchId, 'br-jkt-01', 'Kasir stocks must be scoped to assigned branch');
      assert.equal(s.weightedAvgCost, '0.00', 'Kasir must never receive weightedAvgCost');
      assert.deepEqual(s.fifoBatches, [], 'Kasir must never receive fifoBatches');
    }

    const adminPayload = service.getBootstrapPayload(ADMIN_ALL);
    assert.ok(
      adminPayload.variants.some((v) => v.defaultCostPrice !== '0.00'),
      'Admin must still see real defaultCostPrice'
    );
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Multi-branch guard blocks KASIR from operating on another branch', () => {
  const filePath = makeTempStorePath('branch-guard');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;

    // Kasir JKT cannot open shift in Bandung
    assert.throws(() => {
      service.openPosShift(
        { branchId: 'br-bdg-02', cashierName: 'Kasir JKT', openingCash: '500000.00' },
        KASIR_JKT
      );
    }, /Akses ditolak/i);

    // Kasir JKT cannot record POS sale in Bandung
    assert.throws(() => {
      service.recordPosTransaction(
        {
          branchId: 'br-bdg-02',
          items: [{ variantId: readyVariant.id, qty: 1 }],
          payments: [{ method: PaymentMethod.CASH, amount: readyVariant.basePrice }],
        },
        KASIR_JKT
      );
    }, /Akses ditolak/i);

    // Admin creates a shift in Bandung; Kasir JKT cannot close it
    const bdgShift = service.openPosShift(
      { branchId: 'br-bdg-02', cashierName: 'Admin', openingCash: '300000.00' },
      ADMIN_ALL
    );
    assert.throws(() => {
      service.closePosShift(bdgShift.id, '300000.00', KASIR_JKT);
    }, /Akses ditolak/i);

    // Order in Bandung cannot be updated by Kasir JKT
    const bdgOrder = snap.orders.find((o) => o.branchId === 'br-bdg-02');
    if (bdgOrder) {
      assert.throws(() => {
        service.advanceOrderStatus(bdgOrder.id, OrderStatus.PACKED, KASIR_JKT);
      }, /Akses ditolak/i);
    }

    // Kasir JKT CAN open shift in own branch br-jkt-01
    const ownShift = service.openPosShift(
      { branchId: 'br-jkt-01', cashierName: 'Kasir JKT', openingCash: '500000.00' },
      KASIR_JKT
    );
    assert.equal(ownShift.branchId, 'br-jkt-01');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Revoked staff tokens persist across StaffAuthStore reloads (serverless logout safety)', () => {
  const filePath = makeTempStorePath('revoked-token');
  const env = { STAFF_SESSION_SECRET: 'super-secret-signing-key-for-vercel-tests-2026' };
  try {
    const db1 = new PersistentStore(filePath);
    const auth1 = new StaffAuthStore({
      env,
      initialAccounts: db1.getSnapshot().staffAccounts,
      initialClaimed: db1.getSnapshot().staffClaimed,
      initialRevokedTokens: db1.getSnapshot().revokedTokens,
      onPersist: ({ claimed, accounts, revokedTokens }) => {
        db1.transaction((draft) => {
          draft.staffClaimed = claimed;
          draft.staffAccounts = accounts;
          draft.revokedTokens = revokedTokens;
        });
      },
    });

    auth1.setupInitialStaff({
      adminUsername: 'owner1',
      adminPassword: 'Password123!',
    });
    const session = auth1.authenticate('owner1', 'Password123!');
    assert.ok(session);
    assert.ok(auth1.verifyBearerToken(session.token));

    // Logout revokes token & persists it
    auth1.revokeToken(session.token);
    assert.equal(auth1.verifyBearerToken(session.token), null);

    // Cold-start simulation on a second serverless instance with same signing secret
    const db2 = new PersistentStore(filePath);
    const snap2 = db2.getSnapshot();
    const auth2 = new StaffAuthStore({
      env,
      initialAccounts: snap2.staffAccounts,
      initialClaimed: snap2.staffClaimed,
      initialRevokedTokens: snap2.revokedTokens,
    });
    assert.equal(
      auth2.verifyBearerToken(session.token),
      null,
      'Revoked token must stay invalid across serverless cold-starts'
    );
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('MANUAL_PENDING verification holds online QRIS checkout as PENDING until admin confirms payment', () => {
  const filePath = makeTempStorePath('manual-pending');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);

    service.updateStoreSettings(
      {
        onlinePaymentVerification: 'MANUAL_PENDING',
        storeWhatsapp: '081234567890',
        bankAccountInfo: 'BCA 1234567890 a.n. Toko Maju',
      },
      ADMIN_ALL
    );

    const snap = store.getSnapshot();
    const readyVariant = snap.variants.find((v) => !v.isPreorder)!;

    const checkout = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Sari Pembeli',
      customerWhatsapp: '081299988877',
      shippingAddress: 'Jl. Kenanga No. 12',
      deliveryMethod: 'PICKUP',
      paymentMethod: PaymentMethod.QRIS,
      items: [{ variantId: readyVariant.id, qty: 1, tierType: 'RETAIL' as never }],
    });

    assert.equal(checkout.order.status, OrderStatus.PENDING);
    assert.equal(checkout.order.paidAmount, '0.00');
    assert.equal(checkout.order.remainingBalance, checkout.order.grandTotal);
    assert.equal(checkout.journal.totalDebit, checkout.journal.totalCredit);

    // Confirm payment transitions PENDING -> PAID cleanly with balanced settlement journal
    const confirmed = service.confirmOrderPayment(
      checkout.order.id,
      { paymentMethod: PaymentMethod.QRIS, note: 'Bukti transfer WA valid' },
      ADMIN_ALL
    );
    assert.equal(confirmed.order.status, OrderStatus.PAID);
    assert.equal(confirmed.order.remainingBalance, '0.00');
    assert.equal(confirmed.journal.totalDebit, confirmed.journal.totalCredit);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('resetDemoToCleanStore wipes demo coffee data, creates primary branch, and reassigns staff', () => {
  const filePath = makeTempStorePath('reset-demo');
  try {
    const store = new PersistentStore(filePath);
    const auth = new StaffAuthStore({
      env: {},
      initialAccounts: store.getSnapshot().staffAccounts,
      initialClaimed: store.getSnapshot().staffClaimed,
      onPersist: ({ claimed, accounts, revokedTokens }) => {
        store.transaction((d) => {
          d.staffClaimed = claimed;
          d.staffAccounts = accounts;
          d.revokedTokens = revokedTokens;
        });
      },
    });
    auth.setupInitialStaff({
      adminUsername: 'owner',
      adminPassword: 'Password123!',
      kasirUsername: 'kasir_lama',
      kasirPassword: 'Password123!',
      kasirBranchId: 'br-jkt-01',
    });

    const service = new BusinessService(store);
    const res = service.resetDemoToCleanStore(
      {
        storeName: 'Toko Berkah Semarang',
        branchName: 'Cabang Pusat Semarang',
        branchCity: 'Semarang',
        branchAddress: 'Jl. Pandanaran No. 50',
        storeWhatsapp: '081322334455',
        bankAccountInfo: 'BRI 0011223344 a.n. Toko Berkah',
      },
      ADMIN_ALL
    );

    const after = store.getSnapshot();
    assert.equal(res.storeSettings.storeName, 'Toko Berkah Semarang');
    assert.equal(res.storeSettings.storeWhatsapp, '6281322334455');
    assert.equal(res.storeSettings.onlinePaymentVerification, 'MANUAL_PENDING');
    assert.equal(res.storeSettings.simpleMode, true);
    assert.equal(after.branches.length, 1);
    assert.equal(after.branches[0].city, 'Semarang');
    assert.equal(after.variants.length, 0);
    assert.equal(after.orders.length, 0);
    assert.equal(after.journals.length, 0);

    // Kasir account must be reassigned to the new primary branch (never orphaned)
    const kasir = after.staffAccounts.find((a) => a.username === 'kasir_lama');
    assert.ok(kasir);
    assert.equal(kasir.branchId, after.branches[0].id);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Duplicate factoryBarcode and internal barcode registration are rejected on create and update', () => {
  const filePath = makeTempStorePath('dup-barcode');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const snap = store.getSnapshot();
    const first = snap.variants[0]!;
    const second = snap.variants[1]!;

    assert.ok(first.factoryBarcode, 'Seed variant 0 should have a factoryBarcode');

    // Creating a new product with an existing factoryBarcode must fail
    assert.throws(() => {
      service.createProductVariant(
        {
          sku: 'TEST-DUP-BC-01',
          factoryBarcode: first.factoryBarcode,
          productName: 'Produk Duplikat',
          category: 'Umum',
          variantName: 'Standar',
          accentHex: '#0F766E',
          basePrice: '15000.00',
          memberPrice: '14000.00',
          wholesalePrice: '13000.00',
          wholesaleMinQty: 5,
          defaultCostPrice: '10000.00',
          weightGrams: 200,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          isPreorder: false,
        },
        ADMIN_ALL
      );
    }, /sudah digunakan/i);

    // Updating second product to use first product's factoryBarcode must fail
    assert.throws(() => {
      service.updateProductVariant(
        second.id,
        { factoryBarcode: first.factoryBarcode, barcodeSource: 'FACTORY' },
        ADMIN_ALL
      );
    }, /sudah terdaftar/i);

    // Updating second product with a brand-new unique factoryBarcode must succeed
    const updated = service.updateProductVariant(
      second.id,
      { factoryBarcode: '8991234567890', barcodeSource: 'FACTORY' },
      ADMIN_ALL
    );
    assert.equal(updated.factoryBarcode, '8991234567890');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('recordOperatingExpense posts balanced GL (Dr 6101 / Cr 1101 or 1102) and rejects non-positive amounts', () => {
  const filePath = makeTempStorePath('operating-expense');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);

    const { journal } = service.recordOperatingExpense(
      {
        branchId: 'br-jkt-01',
        category: 'Listrik & Air',
        description: 'Token listrik toko bulan ini',
        amount: '250000.00',
        paymentSource: 'CASH',
      },
      ADMIN_ALL
    );

    assert.equal(journal.totalDebit, '250000.00');
    assert.equal(journal.totalCredit, '250000.00');
    assert.equal(journal.lines.some((l) => l.accountCode === '6101' && l.debit === '250000.00'), true);
    assert.equal(journal.lines.some((l) => l.accountCode === '1101' && l.credit === '250000.00'), true);

    assert.throws(() => {
      service.recordOperatingExpense(
        {
          branchId: 'br-jkt-01',
          category: 'Sewa',
          description: 'Invalid zero',
          amount: '0.00',
          paymentSource: 'BANK',
        },
        ADMIN_ALL
      );
    }, /lebih dari Rp 0/i);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});
