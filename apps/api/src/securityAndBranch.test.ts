import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OrderStatus,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  SalesChannel,
} from '@tokoku/shared/enums';
import { buildTrialBalance } from '@tokoku/shared/financial';
import { computeRoadDistanceKm } from './routes/geoHelper';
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
    assert.equal(after.storeSettings.demoCleared, true);

    // Subsequent settings save + cold restart must preserve demoCleared=true and zero demo variants
    service.updateStoreSettings({ storeName: 'Toko Berkah Baru' }, ADMIN_ALL);
    const reloadedStore = new PersistentStore(filePath);
    const reloadedService = new BusinessService(reloadedStore);
    const adminBoot = reloadedService.getBootstrapPayload(ADMIN_ALL);
    assert.equal(adminBoot.storeSettings.demoCleared, true);
    assert.equal(adminBoot.storeSettings.storeName, 'Toko Berkah Baru');
    assert.equal(adminBoot.variants.length, 0);
    assert.equal(adminBoot.orders.length, 0);
    assert.equal(adminBoot.branches.length, 1);
    assert.equal(
      (adminBoot as { storageStatus?: { durable: boolean } }).storageStatus?.durable,
      true
    );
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

test('MANUAL_PENDING Pre-Order multi-step settlement clears 1103 cleanly without double-crediting 2103', () => {
  const filePath = makeTempStorePath('manual-po-multistep');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    service.updateStoreSettings({ onlinePaymentVerification: 'MANUAL_PENDING' }, ADMIN_ALL);

    const poVariant = store.getSnapshot().variants.find((v) => v.isPreorder)!;
    assert.ok(poVariant);

    const { order } = service.checkoutOrder({
      branchId: 'br-jkt-01',
      customerName: 'Ibu Rina',
      customerWhatsapp: '081234567800',
      shippingAddress: 'Ambil di Toko',
      deliveryMethod: 'PICKUP',
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      preorderPaymentOption: PreOrderPaymentOption.DOWN_PAYMENT,
      items: [{ variantId: poVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
    });

    assert.equal(order.status, OrderStatus.PENDING);
    assert.equal(order.paidAmount, '0.00');

    // Step 1: Confirm DP 500,000
    service.confirmOrderPayment(
      order.id,
      { paymentMethod: PaymentMethod.BANK_TRANSFER, amount: '500000.00' },
      ADMIN_ALL
    );

    // Step 2: Confirm remaining balance
    const afterStep1 = store.getSnapshot().orders.find((o) => o.id === order.id)!;
    service.confirmOrderPayment(
      order.id,
      { paymentMethod: PaymentMethod.BANK_TRANSFER, amount: afterStep1.remainingBalance },
      ADMIN_ALL
    );

    // Step 3: Pack & Ship with custom courier + resi -> recognizes revenue & clears 2103
    service.advanceOrderStatus(order.id, OrderStatus.PACKED, ADMIN_ALL);
    const shipped = service.advanceOrderStatus(order.id, OrderStatus.SHIPPED, ADMIN_ALL, {
      courierName: 'JNE Cargo',
      awbNumber: 'JNE-REAL-998877',
    });
    assert.equal(shipped.order.courierName, 'JNE Cargo');
    assert.equal(shipped.order.awbNumber, 'JNE-REAL-998877');

    const orderJournals = store
      .getSnapshot()
      .journals.filter((j) => j.referenceId === order.orderCode);
    const tb = buildTrialBalance(orderJournals);
    assert.equal(tb.isBalanced, true);

    const ar1103 = tb.rows.find((r) => r.accountCode === '1103');
    const po2103 = tb.rows.find((r) => r.accountCode === '2103');
    assert.equal(ar1103?.netBalance ?? '0.00', '0.00', 'Piutang 1103 harus nol setelah pelunasan penuh');
    assert.equal(po2103?.netBalance ?? '0.00', '0.00', 'Liabilitas PO 2103 harus nol setelah barang dikirim');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('Manual WhatsApp order creation, stock meta update, CSV bulk import, and sanitized JSON backup work end-to-end', () => {
  const filePath = makeTempStorePath('umkm-suite');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;

    // 1. Update stock reorderPoint & binLocation
    const updatedStock = service.updateBranchStockMeta(
      {
        branchId: 'br-jkt-01',
        variantId: readyVariant.id,
        reorderPoint: 12,
        binLocation: 'ETALASE-A1',
      },
      ADMIN_ALL
    );
    assert.equal(updatedStock.reorderPoint, 12);
    assert.equal(updatedStock.binLocation, 'ETALASE-A1');

    // 2. Staff manual WA order creation (with discount + markPaidImmediately)
    const manual = service.checkoutOrder(
      {
        branchId: 'br-jkt-01',
        channel: SalesChannel.WHATSAPP,
        customerName: 'Pelanggan WA',
        customerWhatsapp: '081200011122',
        shippingAddress: 'Jl. Melati No. 8',
        deliveryMethod: 'STORE_COURIER',
        manualShippingCost: '12000.00',
        shippingNote: 'GoSend Instan',
        discountTotal: '5000.00',
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        markPaidImmediately: true,
        items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
      },
      ADMIN_ALL
    );
    assert.equal(manual.order.channel, SalesChannel.WHATSAPP);
    assert.equal(manual.order.status, OrderStatus.PAID);
    assert.equal(manual.order.discountTotal, '5000.00');
    assert.equal(manual.order.shippingCost, '12000.00');

    // 3. Bulk CSV product import (creates valid rows, logs movement + opening GL, & skips duplicate SKU)
    const imp = service.bulkImportProducts(
      [
        {
          sku: 'UMKM-CSV-01',
          productName: 'Keripik Pisang Coklat',
          variantName: '200g',
          category: 'Snack',
          basePrice: '20000.00',
          defaultCostPrice: '12000.00',
          initialStock: 25,
        },
        {
          sku: 'UMKM-CSV-01',
          productName: 'Keripik Duplikat',
          basePrice: '20000.00',
          defaultCostPrice: '12000.00',
        },
      ],
      ADMIN_ALL
    );
    assert.equal(imp.createdCount, 1);
    assert.equal(imp.skipped.length, 1);
    assert.match(imp.skipped[0].reason, /sudah terdaftar/i);

    const afterImport = store.getSnapshot();
    const impMovement = afterImport.movements.find((m) => m.sku === 'UMKM-CSV-01');
    assert.ok(impMovement, 'Bulk import dengan stok awal harus mencatat Kartu Stok (movement)');
    assert.equal(impMovement.qtyDelta, 25);
    const impJournal = afterImport.journals.find(
      (j) => j.referenceType === 'INVENTORY_ADJUSTMENT' && j.referenceId === 'UMKM-CSV-01'
    );
    assert.ok(impJournal, 'Bulk import dengan HPP > 0 harus mencatat jurnal persediaan awal');
    assert.equal(impJournal.totalDebit, '300000.00');
    assert.equal(impJournal.totalCredit, '300000.00');

    // 3b. Manual WA order with markPaidImmediately: false stays PENDING even under AUTO_PAID
    service.updateStoreSettings({ onlinePaymentVerification: 'AUTO_PAID' }, ADMIN_ALL);
    const unpaidManual = service.checkoutOrder(
      {
        branchId: 'br-jkt-01',
        channel: SalesChannel.WHATSAPP,
        customerName: 'Pelanggan Belum Transfer',
        customerWhatsapp: '081299988877',
        shippingAddress: 'Jl. Kenanga 10',
        deliveryMethod: 'STORE_COURIER',
        manualShippingCost: '10000.00',
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        markPaidImmediately: false,
        items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
      },
      ADMIN_ALL
    );
    assert.equal(unpaidManual.order.status, OrderStatus.PENDING);
    assert.equal(unpaidManual.order.paidAmount, '0.00');
    assert.equal(unpaidManual.order.remainingBalance, unpaidManual.order.grandTotal);

    // 4. Backup export never leaks password hashes or revoked tokens
    const backup = service.exportStoreBackup();
    assert.ok(backup.exportedAt);
    assert.ok(backup.variants.some((v) => v.sku === 'UMKM-CSV-01'));
    const serialized = JSON.stringify(backup);
    assert.equal(serialized.includes('passwordHash'), false);
    assert.equal(serialized.includes('passwordSalt'), false);
    assert.equal(serialized.includes('revokedTokens'), false);

    // 5. Creating a single product with initial stock logs movement + opening GL journal
    const createdSingle = service.createProductVariant(
      {
        sku: 'UMKM-SINGLE-01',
        productName: 'Sambal Bawang',
        category: 'Sambal',
        variantName: '150g',
        accentHex: '#0F766E',
        basePrice: '25000.00',
        memberPrice: '23000.00',
        wholesalePrice: '20000.00',
        wholesaleMinQty: 6,
        defaultCostPrice: '14000.00',
        weightGrams: 180,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        isPreorder: false,
        initialStockByBranch: { 'br-jkt-01': 10 },
      },
      ADMIN_ALL
    );
    assert.equal(createdSingle.variant.sku, 'UMKM-SINGLE-01');
    const afterSingle = store.getSnapshot();
    assert.ok(
      afterSingle.movements.some((m) => m.sku === 'UMKM-SINGLE-01' && m.qtyDelta === 10),
      'Produk baru dengan stok awal harus mencatat Kartu Stok'
    );
    assert.ok(
      afterSingle.journals.some(
        (j) =>
          j.referenceType === 'INVENTORY_ADJUSTMENT' &&
          j.referenceId === 'UMKM-SINGLE-01' &&
          j.totalDebit === '140000.00'
      ),
      'Produk baru dengan stok awal & HPP > 0 harus mencatat jurnal persediaan awal'
    );

    // 6. Backup restore round-trip restores full data while preserving staff accounts
    const backupBeforeWipe = service.exportStoreBackup();
    const staffCountBefore = store.getSnapshot().staffAccounts.length;
    service.resetDemoToCleanStore(
      {
        storeName: 'Toko Sementara',
        branchName: 'Cabang Baru',
        branchCity: 'Solo',
        branchAddress: 'Jl. Slamet Riyadi 1',
        storeWhatsapp: '081200000001',
      },
      ADMIN_ALL
    );
    assert.equal(store.getSnapshot().variants.length, 0);

    const restored = service.restoreStoreBackup(backupBeforeWipe, ADMIN_ALL);
    assert.ok(restored.restoredVariants >= 2);
    assert.ok(store.getSnapshot().variants.some((v) => v.sku === 'UMKM-SINGLE-01'));
    assert.equal(store.getSnapshot().staffAccounts.length, staffCountBefore);
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});

test('computeRoadDistanceKm computes realistic road-adjusted km between Jakarta coordinates', async () => {
  // Monas (-6.1754, 106.8272) to Senayan (-6.2275, 106.8018) ~ 6.4 km straight, ~ 8.0 km road
  const res = await computeRoadDistanceKm(-6.1754, 106.8272, -6.2275, 106.8018);
  assert.ok(res.distanceKm >= 5 && res.distanceKm <= 12, `Expected 5-12 km, got ${res.distanceKm}`);
  assert.ok(res.source === 'OSRM_ROAD' || res.source === 'HAVERSINE_ESTIMATE');

  const samePoint = await computeRoadDistanceKm(-6.2, 106.8, -6.2, 106.8);
  assert.equal(samePoint.distanceKm, 0.1);
});

test('POS shift cash variance posts GL journal, POS refund updates open shift, shipping guard & inquiry resolve work', () => {
  const filePath = makeTempStorePath('non-gimmick-logic');
  try {
    const store = new PersistentStore(filePath);
    const service = new BusinessService(store);
    const readyVariant = store.getSnapshot().variants.find((v) => !v.isPreorder)!;

    // 1. Open shift, make a POS cash sale, then refund it -> open shift totals reconcile back to 0!
    const shift = service.openPosShift(
      { branchId: 'br-jkt-01', cashierName: 'Kasir A', openingCash: '200000.00' },
      ADMIN_ALL
    );
    const posSale = service.recordPosTransaction(
      {
        branchId: 'br-jkt-01',
        posShiftId: shift.id,
        items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
        payments: [{ method: PaymentMethod.CASH, amount: readyVariant.basePrice }],
      },
      ADMIN_ALL
    );
    const shiftAfterSale = store.getSnapshot().shifts.find((s) => s.id === shift.id)!;
    assert.equal(shiftAfterSale.transactionCount, 1);

    const refunded = service.cancelOrRefundOrder(
      posSale.order.id,
      { reason: 'Batal transaksi salah input' },
      ADMIN_ALL
    );
    assert.equal(refunded.order.remainingBalance, '0.00');
    const shiftAfterRefund = store.getSnapshot().shifts.find((s) => s.id === shift.id)!;
    assert.equal(shiftAfterRefund.totalCashSales, '0.00');
    assert.equal(shiftAfterRefund.expectedCash, '200000.00');
    assert.equal(shiftAfterRefund.transactionCount, 0);

    // 2. Editing shipping on a CANCELLED/REFUNDED order is blocked
    assert.throws(
      () =>
        service.updateOrderShipping(
          posSale.order.id,
          { shippingCost: '15000.00', shippingNote: 'Test' },
          ADMIN_ALL
        ),
      /tidak dapat diubah/i
    );

    // 3. Closing shift with physical cash shortage posts balanced 6103/1101 GL journal
    const closed = service.closePosShift(shift.id, '175000.00', ADMIN_ALL);
    assert.equal(closed.cashVariance, '-25000.00');
    const varJournal = store
      .getSnapshot()
      .journals.find((j) => j.referenceType === 'POS_CASH_VARIANCE' && j.referenceId === shift.shiftCode);
    assert.ok(varJournal, 'Selisih kas tutup shift harus mencatat jurnal GL');
    assert.equal(varJournal.totalDebit, '25000.00');
    assert.equal(varJournal.totalCredit, '25000.00');
    assert.ok(varJournal.lines.some((l) => l.accountCode === '6103' && l.debit === '25000.00'));
    assert.ok(varJournal.lines.some((l) => l.accountCode === '1101' && l.credit === '25000.00'));

    // 4. Reducing shipping on an ALREADY PAID order books overpaid remainder to Refund Liability (2104)
    service.updateStoreSettings({ onlinePaymentVerification: 'AUTO_PAID' }, ADMIN_ALL);
    const paidOrder = service.checkoutOrder(
      {
        branchId: 'br-jkt-01',
        customerName: 'Pelanggan Lunas',
        customerWhatsapp: '081233344455',
        shippingAddress: 'Jl. Gatot Subroto',
        deliveryMethod: 'STORE_COURIER',
        manualShippingCost: '20000.00',
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        items: [{ variantId: readyVariant.id, qty: 1, tierType: PriceTierType.RETAIL }],
      },
      ADMIN_ALL
    );
    service.updateOrderShipping(
      paidOrder.order.id,
      { shippingCost: '5000.00', shippingNote: 'Diskon ongkir' },
      ADMIN_ALL
    );
    const shipAdj = store
      .getSnapshot()
      .journals.find(
        (j) => j.referenceType === 'SHIPPING_ADJUSTMENT' && j.referenceId === paidOrder.order.orderCode
      );
    assert.ok(shipAdj);
    assert.ok(shipAdj.lines.some((l) => l.accountCode === '2104' && l.credit === '15000.00'));

    // 5. Stock inquiry ticket can be resolved and reopened cleanly
    const ticket = service.createInquiry({
      branchId: 'br-jkt-01',
      sku: readyVariant.sku,
      productName: readyVariant.productName,
      buyerName: 'Admin',
      initialMessage: 'Cek stok fisik rak A1',
    });
    assert.equal(ticket.status, 'OPEN');
    const resolved = service.updateInquiryStatus(ticket.id, 'RESOLVED', ADMIN_ALL);
    assert.equal(resolved.status, 'RESOLVED');
    const reopened = service.updateInquiryStatus(ticket.id, 'OPEN', ADMIN_ALL);
    assert.equal(reopened.status, 'OPEN');
  } finally {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
});
