import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { OrderStatus, PaymentMethod, PriceTierType, SalesChannel } from '@tokoku/shared/enums';
import { buildTrialBalance } from '@tokoku/shared/financial';
import { createApp } from './createApp';

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

test('End-to-End UMKM Launch Readiness HTTP Smoke Suite (All Roles, All Core Flows, Zero GL Drift)', async () => {
  const storePath = path.join(
    os.tmpdir(),
    `tokoku-launch-e2e-${Date.now()}-${Math.floor(Math.random() * 10000)}.json`
  );
  const { app } = createApp({ storePath, corsOrigin: '*' });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Health check
    const health = await apiJson<{ status: string }>(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // 2. Setup initial Admin, Kasir, Restocker accounts
    const setup = await apiJson<{ session: { token: string } }>(baseUrl, '/api/staff/setup', {
      method: 'POST',
      body: {
        adminUsername: 'owner_umkm',
        adminPassword: 'PasswordOwner123',
        adminFullName: 'Pemilik Toko',
        kasirUsername: 'kasir_1',
        kasirPassword: 'PasswordKasir123',
        kasirFullName: 'Siti Kasir',
        restockerUsername: 'gudang_1',
        restockerPassword: 'PasswordGudang123',
        restockerFullName: 'Dika Gudang',
      },
    });
    assert.equal(setup.status, 201);
    const adminToken = setup.data.session.token;

    // 3. Reset demo data to a clean real UMKM store
    const reset = await apiJson<{ branch: { id: string } }>(baseUrl, '/api/store/reset-demo', {
      method: 'POST',
      token: adminToken,
      body: {
        storeName: 'Dapur Nusantara UMKM',
        branchName: 'Cabang Pusat Bandung',
        branchCity: 'Bandung',
        branchAddress: 'Jl. Braga No. 10, Bandung',
        storeWhatsapp: '081234567890',
        bankAccountInfo: 'BCA 1234567890 a.n. Dapur Nusantara',
      },
    });
    assert.equal(reset.status, 200);
    const branchId = reset.data.branch.id;

    // 3b. Verify GET /api/bootstrap sends Cache-Control: no-store and demo data stays wiped after cold reload
    const postResetRes = await fetch(`${baseUrl}/api/bootstrap`);
    assert.equal(postResetRes.status, 200);
    assert.match(postResetRes.headers.get('cache-control') || '', /no-store/i);
    const postResetData = (await postResetRes.json()) as {
      storeSettings: { storeName: string };
      branches: Array<{ id: string }>;
      variants: unknown[];
      orders: unknown[];
    };
    assert.equal(postResetData.storeSettings.storeName, 'Dapur Nusantara UMKM');
    assert.equal(postResetData.branches.length, 1);
    assert.equal(postResetData.variants.length, 0);
    assert.equal(postResetData.orders.length, 0);

    // Cold-start simulation: fresh app reading the same storePath must NOT re-seed demo data
    const reloadedBundle = createApp({ storePath });
    const reloadedSnap = reloadedBundle.persistentStore.getSnapshot();
    assert.equal(reloadedSnap.storeSettings.storeName, 'Dapur Nusantara UMKM');
    assert.equal(reloadedSnap.branches.length, 1);
    assert.equal(reloadedSnap.variants.length, 0);
    assert.equal(reloadedSnap.journals.length, 0);

    // 4. Last active branch cannot be deactivated
    const deactivateOnly = await apiJson<{ error: string }>(
      baseUrl,
      `/api/branches/${encodeURIComponent(branchId)}`,
      {
        method: 'PATCH',
        token: adminToken,
        body: { isActive: false },
      }
    );
    assert.equal(deactivateOnly.status, 400);
    assert.match(deactivateOnly.data.error, /Minimal harus ada 1 cabang aktif/i);

    // 5. Update store settings (rate per km = 3000, min = 8000, MANUAL_PENDING)
    const updSettings = await apiJson(baseUrl, '/api/settings', {
      method: 'PUT',
      token: adminToken,
      body: {
        shippingRatePerKm: '3000.00',
        minShippingFee: '8000.00',
        onlinePaymentVerification: 'MANUAL_PENDING',
      },
    });
    assert.equal(updSettings.status, 200);

    // 6. Create product + bulk CSV import + stock meta update
    const createdProd = await apiJson<{ variant: { id: string; sku: string } }>(
      baseUrl,
      '/api/products',
      {
        method: 'POST',
        token: adminToken,
        body: {
          sku: 'SNK-KRP-01',
          productName: 'Keripik Tempe Gurih',
          category: 'Snack',
          variantName: '200g',
          basePrice: '25000.00',
          memberPrice: '23000.00',
          wholesalePrice: '20000.00',
          wholesaleMinQty: 10,
          defaultCostPrice: '14000.00',
          initialStockByBranch: { [branchId]: 40 },
        },
      }
    );
    assert.equal(createdProd.status, 201);
    const variantId = createdProd.data.variant.id;

    const bulk = await apiJson<{ createdCount: number }>(baseUrl, '/api/products/bulk-import', {
      method: 'POST',
      token: adminToken,
      body: {
        products: [
          {
            sku: 'SMB-BWG-01',
            productName: 'Sambal Bawang Rumahan',
            basePrice: '30000.00',
            defaultCostPrice: '17000.00',
            initialStock: 20,
          },
        ],
      },
    });
    assert.equal(bulk.status, 201);
    assert.equal(bulk.data.createdCount, 1);

    // 7. Geo distance estimation via coordinates
    const geo = await apiJson<{ distanceKm: number }>(baseUrl, '/api/geo/estimate', {
      method: 'POST',
      body: {
        latitude: -6.24,
        longitude: 106.84,
        branchId,
      },
    });
    assert.equal(geo.status, 200);
    assert.ok(geo.data.distanceKm > 0);

    // 8. Public Storefront checkout: manualShippingCost spoofing MUST BE IGNORED!
    const checkout = await apiJson<{
      order: { id: string; orderCode: string; shippingCost: string; status: string };
    }>(baseUrl, '/api/orders/checkout', {
      method: 'POST',
      body: {
        idempotencyKey: 'e2e-chk-001',
        branchId,
        customerName: 'Ibu Dewi',
        customerEmail: 'dewi@example.com',
        customerWhatsapp: '081299900011',
        shippingAddress: 'Jl. Asia Afrika No. 99',
        deliveryMethod: 'STORE_COURIER',
        distanceKm: 5,
        manualShippingCost: '0.00', // Malicious spoof attempt
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        items: [{ variantId, qty: 2, tierType: PriceTierType.RETAIL }],
      },
    });
    assert.equal(checkout.status, 201);
    assert.equal(checkout.data.order.shippingCost, '15000.00', 'Public checkout must ignore spoofed manualShippingCost');
    assert.equal(checkout.data.order.status, OrderStatus.PENDING);

    // 9. Public order lookup hides HPP/COGS
    const lookup = await apiJson<{
      orders: Array<{ orderCode: string; totalCogs: string; items: Array<{ unitCogs: string }> }>;
    }>(
      baseUrl,
      `/api/orders/lookup?orderCode=${encodeURIComponent(checkout.data.order.orderCode)}&whatsapp=081299900011`
    );
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.orders.length, 1);
    assert.equal(lookup.data.orders[0].totalCogs, '0.00');
    assert.equal(lookup.data.orders[0].items[0].unitCogs, '0.00');

    // 10. Admin confirms payment -> PACKED -> SHIPPED -> COMPLETED
    const confirmPay = await apiJson(
      baseUrl,
      `/api/orders/${encodeURIComponent(checkout.data.order.id)}/confirm-payment`,
      {
        method: 'POST',
        token: adminToken,
        body: { paymentMethod: PaymentMethod.BANK_TRANSFER },
      }
    );
    assert.equal(confirmPay.status, 200);

    for (const st of [OrderStatus.PACKED, OrderStatus.SHIPPED, OrderStatus.COMPLETED]) {
      const adv = await apiJson(
        baseUrl,
        `/api/orders/${encodeURIComponent(checkout.data.order.id)}/status`,
        {
          method: 'PATCH',
          token: adminToken,
          body: { status: st, courierName: 'Kurir Toko', awbNumber: 'KRM-E2E-01' },
        }
      );
      assert.equal(adv.status, 200);
    }

    // 11. Kasir login -> bootstrap MUST NOT leak HPP in orders/variants/stocks -> POS split payment + shift close
    const kasirLogin = await apiJson<{ session: { token: string } }>(baseUrl, '/api/staff/login', {
      method: 'POST',
      body: { username: 'kasir_1', password: 'PasswordKasir123' },
    });
    assert.equal(kasirLogin.status, 200);
    const kasirToken = kasirLogin.data.session.token;

    const kasirBoot = await apiJson<{
      variants: Array<{ defaultCostPrice: string }>;
      orders: Array<{ totalCogs: string; items: Array<{ unitCogs: string }> }>;
    }>(baseUrl, '/api/bootstrap', { token: kasirToken });
    assert.equal(kasirBoot.status, 200);
    assert.ok(kasirBoot.data.variants.every((v) => v.defaultCostPrice === '0.00'));
    assert.ok(kasirBoot.data.orders.every((o) => o.totalCogs === '0.00'));

    const openShift = await apiJson<{ shift: { id: string } }>(baseUrl, '/api/pos/shifts/open', {
      method: 'POST',
      token: kasirToken,
      body: { branchId, cashierName: 'Siti Kasir', openingCash: '300000.00' },
    });
    assert.equal(openShift.status, 201);

    const posTx = await apiJson(baseUrl, '/api/pos/transactions', {
      method: 'POST',
      token: kasirToken,
      body: {
        branchId,
        posShiftId: openShift.data.shift.id,
        offlineClientTxId: 'POS-E2E-001',
        discountTotal: '5000.00',
        items: [{ variantId, qty: 2, tierType: PriceTierType.RETAIL }],
        payments: [
          { method: PaymentMethod.CASH, amount: '20000.00' },
          { method: PaymentMethod.QRIS, amount: '25000.00' },
        ],
      },
    });
    assert.equal(posTx.status, 201);

    const closeShift = await apiJson(
      baseUrl,
      `/api/pos/shifts/${encodeURIComponent(openShift.data.shift.id)}/close`,
      {
        method: 'POST',
        token: kasirToken,
        body: { actualClosingCash: '315000.00' }, // -5,000 shortage -> GL 6103/1101
      }
    );
    assert.equal(closeShift.status, 200);

    // 12. Restocker login -> zero HPP leak -> inquiry create + reply + resolve
    const restockerLogin = await apiJson<{ session: { token: string } }>(
      baseUrl,
      '/api/staff/login',
      {
        method: 'POST',
        body: { username: 'gudang_1', password: 'PasswordGudang123' },
      }
    );
    assert.equal(restockerLogin.status, 200);
    const restockerToken = restockerLogin.data.session.token;

    const restockerBoot = await apiJson<{
      orders: Array<{ totalCogs: string }>;
    }>(baseUrl, '/api/bootstrap', { token: restockerToken });
    assert.equal(restockerBoot.status, 200);
    assert.ok(restockerBoot.data.orders.every((o) => o.totalCogs === '0.00'));

    const inqCreate = await apiJson<{ inquiry: { id: string } }>(baseUrl, '/api/inquiries', {
      method: 'POST',
      token: restockerToken,
      body: {
        branchId,
        sku: 'SNK-KRP-01',
        productName: 'Keripik Tempe Gurih',
        initialMessage: 'Stok rak depan tinggal 5 pcs',
      },
    });
    assert.equal(inqCreate.status, 201);

    const inqResolve = await apiJson<{ inquiry: { status: string } }>(
      baseUrl,
      `/api/inquiries/${encodeURIComponent(inqCreate.data.inquiry.id)}/status`,
      {
        method: 'PATCH',
        token: restockerToken,
        body: { status: 'RESOLVED' },
      }
    );
    assert.equal(inqResolve.status, 200);
    assert.equal(inqResolve.data.inquiry.status, 'RESOLVED');

    // 13. Operating expense + Backup + Restore + Full Trial Balance check (ZERO DRIFT)
    const expense = await apiJson(baseUrl, '/api/accounting/expenses', {
      method: 'POST',
      token: adminToken,
      body: {
        branchId,
        category: 'Listrik & Air',
        description: 'Token listrik toko',
        amount: '50000.00',
        paymentSource: 'CASH',
      },
    });
    assert.equal(expense.status, 201);

    const backup = await apiJson<Record<string, unknown>>(baseUrl, '/api/store/backup', {
      token: adminToken,
    });
    assert.equal(backup.status, 200);

    const restore = await apiJson<{ restoredVariants: number }>(baseUrl, '/api/store/restore', {
      method: 'POST',
      token: adminToken,
      body: backup.data,
    });
    assert.equal(restore.status, 200);
    assert.equal(restore.data.restoredVariants, 2);

    // 14. Verify full Double-Entry General Ledger Trial Balance is 100% balanced!
    const adminBoot = await apiJson<{ journals: Parameters<typeof buildTrialBalance>[0] }>(
      baseUrl,
      '/api/bootstrap',
      { token: adminToken }
    );
    assert.equal(adminBoot.status, 200);
    assert.ok(adminBoot.data.journals.length >= 6);
    const tb = buildTrialBalance(adminBoot.data.journals);
    assert.equal(tb.isBalanced, true, `GL imbalance: Dr=${tb.totalDebit} Cr=${tb.totalCredit}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (fs.existsSync(storePath)) fs.unlinkSync(storePath);
  }
});
