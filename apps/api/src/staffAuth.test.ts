import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { StaffAuthStore } from './staffAuth';
import { PersistentStore } from './persistentStore';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { createStaffRouter } from './routes/staffRoutes';

test('StaffAuthStore requires initial setup when env passwords are not set, then locks atomically', () => {
  const store = new StaffAuthStore({ env: {} });
  assert.equal(store.needsInitialSetup(), true);

  const setup = store.setupInitialStaff({
    adminUsername: 'admin_toko',
    adminPassword: 'SecretAdmin#2026',
    adminFullName: 'Khisan Admin',
    kasirUsername: 'kasir_jkt',
    kasirPassword: 'SecretKasir#2026',
    kasirFullName: 'Siti Kasir',
    kasirBranchId: 'br-jkt-01',
    restockerUsername: 'restock_jkt',
    restockerPassword: 'SecretRestock#2026',
    restockerFullName: 'Budi Restocker',
    restockerBranchId: 'br-jkt-01',
    restockerWhatsapp: '628123456789',
  });

  assert.equal(setup.admin.role, 'ADMIN');
  assert.equal(setup.kasir?.role, 'KASIR');
  assert.equal(setup.restocker?.role, 'RESTOCKER');
  assert.equal(setup.restocker?.whatsappNumber, '628123456789');
  assert.equal(store.needsInitialSetup(), false);

  // Second setup call must be rejected
  assert.throws(() => {
    store.setupInitialStaff({
      adminUsername: 'hacker',
      adminPassword: 'Password123',
    });
  }, /terkunci/i);

  // Valid Admin, Kasir & Restocker logins
  const adminSession = store.authenticate('admin_toko', 'SecretAdmin#2026');
  assert.ok(adminSession);
  assert.equal(adminSession.role, 'ADMIN');
  assert.equal(store.verifyBearerToken(adminSession.token)?.username, 'admin_toko');

  const kasirSession = store.authenticate('kasir_jkt', 'SecretKasir#2026');
  assert.ok(kasirSession);
  assert.equal(kasirSession.role, 'KASIR');
  assert.equal(kasirSession.branchId, 'br-jkt-01');

  const restockerSession = store.authenticate('restock_jkt', 'SecretRestock#2026');
  assert.ok(restockerSession);
  assert.equal(restockerSession.role, 'RESTOCKER');
  assert.equal(restockerSession.branchId, 'br-jkt-01');
  assert.equal(restockerSession.whatsappNumber, '628123456789');

  // Suspending Restocker immediately revokes active sessions and blocks login
  store.updateStaffAccount(setup.restocker!.id, { status: 'SUSPENDED' });
  assert.equal(store.verifyBearerToken(restockerSession.token), null);
  assert.equal(store.authenticate('restock_jkt', 'SecretRestock#2026'), null);

  // Wrong password rejected
  assert.equal(store.authenticate('admin_toko', 'wrongpass'), null);
  assert.equal(store.authenticate('kasir_jkt', 'SecretAdmin#2026'), null);

  // Logout invalidates token
  store.revokeToken(kasirSession.token);
  assert.equal(store.verifyBearerToken(kasirSession.token), null);
});

test('StaffAuthStore persists accounts atomically across PersistentStore restarts', () => {
  const tmpFile = path.join(os.tmpdir(), `niagaomni-auth-${Date.now()}.json`);
  try {
    const db1 = new PersistentStore(tmpFile);
    const snap1 = db1.getSnapshot();
    const auth1 = new StaffAuthStore({
      env: {},
      initialAccounts: snap1.staffAccounts,
      initialClaimed: snap1.staffClaimed,
      onPersist: (snapshot) => {
        db1.transaction((state) => {
          state.staffAccounts = snapshot.accounts;
          state.staffClaimed = snapshot.claimed;
        });
      },
    });

    auth1.setupInitialStaff({
      adminUsername: 'owner_persist',
      adminPassword: 'PersistPass#2026',
      restockerUsername: 'gudang_persist',
      restockerPassword: 'GudangPass#2026',
      restockerBranchId: 'br-bdg-02',
    });

    // Reload from disk in a brand-new PersistentStore + StaffAuthStore instance
    const db2 = new PersistentStore(tmpFile);
    const snap2 = db2.getSnapshot();
    const auth2 = new StaffAuthStore({
      env: {},
      initialAccounts: snap2.staffAccounts,
      initialClaimed: snap2.staffClaimed,
    });

    assert.equal(auth2.needsInitialSetup(), false);
    const reloadedAdmin = auth2.authenticate('owner_persist', 'PersistPass#2026');
    assert.ok(reloadedAdmin);
    assert.equal(reloadedAdmin.role, 'ADMIN');

    const reloadedRestocker = auth2.authenticate('gudang_persist', 'GudangPass#2026');
    assert.ok(reloadedRestocker);
    assert.equal(reloadedRestocker.role, 'RESTOCKER');
    assert.equal(reloadedRestocker.branchId, 'br-bdg-02');
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('Environment passwords unlock Admin, Kasir, Restocker, and Reseller immediately', () => {
  const store = new StaffAuthStore({
    env: {
      ADMIN_USERNAME: 'boss',
      ADMIN_PASSWORD: 'EnvStrongPassword!',
      KASIR_USERNAME: 'pos1',
      KASIR_PASSWORD: 'KasirEnvPassword!',
      RESTOCKER_USERNAME: 'gudang1',
      RESTOCKER_PASSWORD: 'RestockEnvPassword!',
      RESELLER_USERNAME: 'penjual1',
      RESELLER_PASSWORD: 'ResellerEnvPassword!',
    },
  });

  assert.equal(store.needsInitialSetup(), false);
  assert.equal(store.authenticate('boss', 'EnvStrongPassword!')?.role, 'ADMIN');
  assert.equal(store.authenticate('pos1', 'KasirEnvPassword!')?.role, 'KASIR');
  assert.equal(store.authenticate('gudang1', 'RestockEnvPassword!')?.role, 'RESTOCKER');
  assert.equal(store.authenticate('penjual1', 'ResellerEnvPassword!')?.role, 'RESELLER');
  assert.equal(store.authenticate('boss', 'wrong'), null);
});

test('SlidingWindowRateLimiter blocks after max failed attempts and resets on success', () => {
  const limiter = new SlidingWindowRateLimiter({ maxAttempts: 3, windowMs: 60_000 });
  const key = '127.0.0.1:admin';

  assert.equal(limiter.check(key).allowed, true);
  limiter.recordFailure(key);
  limiter.recordFailure(key);
  assert.equal(limiter.check(key).allowed, true);
  limiter.recordFailure(key);

  const blocked = limiter.check(key);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);

  limiter.reset(key);
  assert.equal(limiter.check(key).allowed, true);
});

test('Admin password reset updates hash, rejects short passwords, and revokes all active sessions', () => {
  const store = new StaffAuthStore({ env: {} });
  const setup = store.setupInitialStaff({
    adminUsername: 'admin_reset',
    adminPassword: 'AdminInit#2026',
    kasirUsername: 'kasir_reset',
    kasirPassword: 'OldKasir#2026',
    kasirBranchId: 'br-jkt-01',
  });

  const kasirSess1 = store.authenticate('kasir_reset', 'OldKasir#2026');
  const kasirSess2 = store.authenticate('kasir_reset', 'OldKasir#2026');
  const adminSess = store.authenticate('admin_reset', 'AdminInit#2026');
  assert.ok(kasirSess1 && kasirSess2 && adminSess);

  // Password shorter than 6 characters must be rejected without revoking sessions
  assert.throws(() => {
    store.updateStaffAccount(setup.kasir!.id, { password: '12345' });
  }, /minimal 6 karakter/i);
  assert.ok(store.verifyBearerToken(kasirSess1.token));

  // Valid password reset revokes all active sessions for that account, leaving other accounts intact
  store.updateStaffAccount(setup.kasir!.id, { password: 'NewKasir#2027' });
  assert.equal(store.verifyBearerToken(kasirSess1.token), null);
  assert.equal(store.verifyBearerToken(kasirSess2.token), null);
  assert.ok(store.verifyBearerToken(adminSess.token));

  // Old password no longer works; new password authenticates cleanly
  assert.equal(store.authenticate('kasir_reset', 'OldKasir#2026'), null);
  const kasirSessNew = store.authenticate('kasir_reset', 'NewKasir#2027');
  assert.ok(kasirSessNew);
  assert.equal(kasirSessNew.role, 'KASIR');
});

test('StaffAuthStore verifies HMAC-SHA256 stateless session tokens across serverless cold starts and rejects tampered/reset tokens', () => {
  const sharedEnv = {
    STAFF_SESSION_SECRET: 'super-secret-vercel-hmac-key-2026',
    ADMIN_USERNAME: 'admin_env',
    ADMIN_PASSWORD: 'EnvAdminPassword#1',
  };

  let persistedSnapshot: { claimed: boolean; accounts: any[] } = { claimed: false, accounts: [] };

  // Instance 1 issues tokens for both env Admin and persisted Restocker
  const instance1 = new StaffAuthStore({
    env: sharedEnv,
    onPersist: (snap) => {
      persistedSnapshot = snap;
    },
  });
  const restockerAcc = instance1.createStaffAccount({
    username: 'reseller_jkt',
    password: 'ResellerPass#1',
    fullName: 'Raka Reseller',
    role: 'RESTOCKER',
    branchId: 'br-jkt-01',
  });

  const envAdminSess = instance1.authenticate('admin_env', 'EnvAdminPassword#1');
  const resellerSess = instance1.authenticate('reseller_jkt', 'ResellerPass#1');
  assert.ok(envAdminSess && resellerSess);

  // Instance 2 simulates a cold-start Vercel serverless invocation (empty in-memory sessions Map)
  const instance2 = new StaffAuthStore({
    env: sharedEnv,
    initialAccounts: persistedSnapshot.accounts,
    initialClaimed: persistedSnapshot.claimed,
  });

  const verifiedAdmin = instance2.verifyBearerToken(envAdminSess.token);
  assert.ok(verifiedAdmin);
  assert.equal(verifiedAdmin.role, 'ADMIN');
  assert.equal(verifiedAdmin.username, 'admin_env');

  const verifiedReseller = instance2.verifyBearerToken(resellerSess.token);
  assert.ok(verifiedReseller);
  assert.equal(verifiedReseller.role, 'RESTOCKER');
  assert.equal(verifiedReseller.branchId, 'br-jkt-01');

  // Tampered token signature must be rejected
  const tampered = `${resellerSess.token.slice(0, -2)}00`;
  assert.equal(instance2.verifyBearerToken(tampered), null);

  // Different signing secret must reject token
  const wrongSecretInstance = new StaffAuthStore({
    env: { STAFF_SESSION_SECRET: 'different-secret' },
  });
  assert.equal(wrongSecretInstance.verifyBearerToken(envAdminSess.token), null);

  // Password reset on instance 1 invalidates the old stateless token on a fresh instance 3
  instance1.updateStaffAccount(restockerAcc.id, { password: 'NewResellerPass#2' });
  const instance3 = new StaffAuthStore({
    env: sharedEnv,
    initialAccounts: persistedSnapshot.accounts,
    initialClaimed: persistedSnapshot.claimed,
  });
  assert.equal(instance3.verifyBearerToken(resellerSess.token), null);
});

test('POST /api/staff/setup is blocked in production unless a valid STAFF_SETUP_TOKEN header is supplied', async () => {
  const store = new StaffAuthStore({ env: { VERCEL: '1' } });
  const limiter = new SlidingWindowRateLimiter({ maxAttempts: 8, windowMs: 60_000 });
  const app = express();
  app.use(express.json());
  app.use('/api/staff', createStaffRouter(store, limiter, { VERCEL: '1' }));

  const server = app.listen(0);
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/staff/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminUsername: 'intruder',
        adminPassword: 'Password123!',
      }),
    });
    assert.equal(res.status, 403);
    assert.equal(store.needsInitialSetup(), true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('StaffAuthStore enforces live suspension, branch updates, env username collision guard, and ignores bogus revocations', () => {
  const sharedEnv = {
    STAFF_SESSION_SECRET: 'live-check-hmac-secret-2026',
    ADMIN_USERNAME: 'owner_env',
    ADMIN_PASSWORD: 'OwnerEnvPassword#1',
  };
  let persisted: { claimed: boolean; accounts: any[]; revokedTokens: string[] } = {
    claimed: false,
    accounts: [],
    revokedTokens: [],
  };

  const store = new StaffAuthStore({
    env: sharedEnv,
    onPersist: (snap) => {
      persisted = {
        claimed: snap.claimed,
        accounts: snap.accounts,
        revokedTokens: snap.revokedTokens ?? [],
      };
    },
  });

  // Creating a DB account colliding with env username must be rejected
  assert.throws(
    () =>
      store.createStaffAccount({
        username: 'owner_env',
        password: 'AnotherPassword#1',
        fullName: 'Duplicate Owner',
        role: 'KASIR',
        branchId: 'br-jkt-01',
      }),
    /sudah digunakan/i
  );

  const kasir = store.createStaffAccount({
    username: 'kasir_live',
    password: 'KasirLive#123',
    fullName: 'Kasir Live',
    role: 'KASIR',
    branchId: 'br-jkt-01',
  });
  const sess = store.authenticate('kasir_live', 'KasirLive#123');
  assert.ok(sess);

  // Branch reassignment immediately reflects on existing cached token
  store.updateStaffAccount(kasir.id, { branchId: 'br-bdg-01' });
  const afterMove = store.verifyBearerToken(sess.token);
  assert.ok(afterMove);
  assert.equal(afterMove.branchId, 'br-bdg-01');

  // Suspending account invalidates both warm cache and cold-start HMAC verification
  store.updateStaffAccount(kasir.id, { status: 'SUSPENDED' });
  assert.equal(store.verifyBearerToken(sess.token), null);

  const coldStore = new StaffAuthStore({
    env: sharedEnv,
    initialAccounts: persisted.accounts,
    initialClaimed: persisted.claimed,
    initialRevokedTokens: persisted.revokedTokens,
  });
  assert.equal(coldStore.verifyBearerToken(sess.token), null);

  // Revoking random unauthenticated garbage tokens must not grow revokedTokens
  const beforeRevokedCount = persisted.revokedTokens.length;
  store.revokeToken('not-a-valid-token-at-all');
  assert.equal(persisted.revokedTokens.length, beforeRevokedCount);
});


