import crypto from 'node:crypto';

export type StaffPortalRole = 'ADMIN' | 'KASIR' | 'RESTOCKER' | 'RESELLER';
export type StaffAccountStatus = 'ACTIVE' | 'SUSPENDED';

export interface StaffAccountRecord {
  id: string;
  username: string;
  fullName: string;
  role: StaffPortalRole;
  branchId: string;
  whatsappNumber: string;
  status: StaffAccountStatus;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
}

export type PublicStaffAccount = Omit<StaffAccountRecord, 'passwordSalt' | 'passwordHash'>;

export interface StaffSessionInfo {
  token: string;
  accountId: string;
  username: string;
  fullName: string;
  role: StaffPortalRole;
  branchId: string;
  whatsappNumber: string;
  expiresAt: number;
}

export interface StaffAuthStoreOptions {
  env?: NodeJS.ProcessEnv;
  sessionTtlMs?: number;
  initialAccounts?: StaffAccountRecord[];
  initialClaimed?: boolean;
  initialRevokedTokens?: string[];
  getDefaultBranchId?: () => string;
  onPersist?: (snapshot: {
    claimed: boolean;
    accounts: StaffAccountRecord[];
    revokedTokens: string[];
  }) => void;
}

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const effectiveSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, effectiveSalt, SCRYPT_KEYLEN);
  return {
    salt: effectiveSalt,
    hash: derived.toString('hex'),
  };
}

export function verifyPassword(password: string, salt: string, expectedHashHex: string): boolean {
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function safeComparePlain(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const maxLen = Math.max(bufA.length, bufB.length, 1);
  const padA = Buffer.alloc(maxLen);
  const padB = Buffer.alloc(maxLen);
  bufA.copy(padA);
  bufB.copy(padB);
  return crypto.timingSafeEqual(padA, padB) && bufA.length === bufB.length;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
}

export function normalizeWhatsapp(raw: string | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits.slice(0, 18);
}

export class StaffAuthStore {
  private accounts = new Map<string, StaffAccountRecord>();
  private sessions = new Map<string, StaffSessionInfo & { passwordFingerprint: string }>();
  private revokedTokens = new Set<string>();
  private claimed = false;
  private readonly env: NodeJS.ProcessEnv;
  private readonly sessionTtlMs: number;
  private readonly signingSecret: Buffer;
  private readonly hasExplicitSecret: boolean;
  private readonly getDefaultBranchId: () => string;
  private readonly onPersist?: (snapshot: {
    claimed: boolean;
    accounts: StaffAccountRecord[];
    revokedTokens: string[];
  }) => void;

  constructor(options: StaffAuthStoreOptions = {}) {
    this.env = options.env ?? process.env;
    this.sessionTtlMs = options.sessionTtlMs ?? 12 * 60 * 60 * 1000; // 12 hours
    this.onPersist = options.onPersist;
    this.getDefaultBranchId = options.getDefaultBranchId ?? (() => 'br-jkt-01');
    const envSecret = this.env.STAFF_SESSION_SECRET?.trim();
    this.hasExplicitSecret = Boolean(envSecret && envSecret.length >= 16);
    if (!envSecret && this.env.VERCEL === '1') {
      console.warn(
        '[Tokoku][WARNING] STAFF_SESSION_SECRET belum diset di Vercel! Sesi login staf akan terputus saat cold-start.'
      );
    }
    this.signingSecret = envSecret
      ? Buffer.from(envSecret, 'utf8')
      : crypto.randomBytes(32);

    this.syncFromSnapshot({
      staffAccounts: options.initialAccounts ?? [],
      staffClaimed: Boolean(options.initialClaimed),
      revokedTokens: options.initialRevokedTokens ?? [],
    });
  }

  hasExplicitSessionSecret(): boolean {
    return this.hasExplicitSecret;
  }

  /**
   * Refreshes in-memory accounts & revoked tokens from the durable store snapshot
   * (essential for multi-instance consistency on Vercel Serverless).
   */
  syncFromSnapshot(snapshot: {
    staffAccounts?: StaffAccountRecord[];
    staffClaimed?: boolean;
    revokedTokens?: string[];
  }): void {
    this.accounts.clear();
    if (Array.isArray(snapshot.staffAccounts)) {
      for (const acc of snapshot.staffAccounts) {
        const normalized: StaffAccountRecord = {
          ...acc,
          whatsappNumber: acc.whatsappNumber ?? '',
          status: acc.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE',
        };
        this.accounts.set(normalizeUsername(normalized.username), normalized);
      }
    }
    this.claimed = Boolean(snapshot.staffClaimed) || this.accounts.size > 0;
    this.revokedTokens.clear();
    if (Array.isArray(snapshot.revokedTokens)) {
      for (const tok of snapshot.revokedTokens) {
        if (typeof tok === 'string' && tok.length > 0) {
          this.revokedTokens.add(tok);
          this.sessions.delete(tok);
        }
      }
    }
  }

  private flush(): void {
    if (this.onPersist) {
      this.onPersist({
        claimed: this.claimed,
        accounts: Array.from(this.accounts.values()),
        revokedTokens: Array.from(this.revokedTokens).slice(-500),
      });
    }
  }

  hasEnvAdminConfigured(): boolean {
    return Boolean(this.env.ADMIN_PASSWORD && this.env.ADMIN_PASSWORD.trim().length > 0);
  }

  hasEnvKasirConfigured(): boolean {
    return Boolean(this.env.KASIR_PASSWORD && this.env.KASIR_PASSWORD.trim().length > 0);
  }

  hasEnvRestockerConfigured(): boolean {
    return Boolean(this.env.RESTOCKER_PASSWORD && this.env.RESTOCKER_PASSWORD.trim().length > 0);
  }

  hasEnvResellerConfigured(): boolean {
    return Boolean(this.env.RESELLER_PASSWORD && this.env.RESELLER_PASSWORD.trim().length > 0);
  }

  needsInitialSetup(): boolean {
    if (this.hasEnvAdminConfigured()) return false;
    return !this.claimed && this.accounts.size === 0;
  }

  getPublicStatus(): {
    needsInitialSetup: boolean;
    envAdminConfigured: boolean;
    envKasirConfigured: boolean;
    envRestockerConfigured: boolean;
    envResellerConfigured: boolean;
    registeredAccountCount: number;
  } {
    return {
      needsInitialSetup: this.needsInitialSetup(),
      envAdminConfigured: this.hasEnvAdminConfigured(),
      envKasirConfigured: this.hasEnvKasirConfigured(),
      envRestockerConfigured: this.hasEnvRestockerConfigured(),
      envResellerConfigured: this.hasEnvResellerConfigured(),
      registeredAccountCount: this.accounts.size,
    };
  }

  /**
   * One-time atomic first-run bootstrap when ADMIN_PASSWORD env var is not configured.
   * Persists scrypt-hashed credentials and locks permanently once claimed.
   */
  setupInitialStaff(input: {
    adminUsername: string;
    adminPassword: string;
    adminFullName?: string;
    adminWhatsapp?: string;
    kasirUsername?: string;
    kasirPassword?: string;
    kasirFullName?: string;
    kasirBranchId?: string;
    kasirWhatsapp?: string;
    restockerUsername?: string;
    restockerPassword?: string;
    restockerFullName?: string;
    restockerBranchId?: string;
    restockerWhatsapp?: string;
    resellerUsername?: string;
    resellerPassword?: string;
    resellerFullName?: string;
    resellerBranchId?: string;
    resellerWhatsapp?: string;
  }): {
    admin: PublicStaffAccount;
    kasir?: PublicStaffAccount;
    restocker?: PublicStaffAccount;
    reseller?: PublicStaffAccount;
  } {
    if (!this.needsInitialSetup()) {
      throw new Error('Aktivasi awal staf sudah terkunci. Gunakan form login Username & Password.');
    }

    const staged = new Map<string, StaffAccountRecord>();

    const adminUser = normalizeUsername(input.adminUsername);
    if (adminUser.length < 3 || adminUser.length > 32) {
      throw new Error('Username Admin minimal 3 karakter (huruf, angka, titik, atau strip).');
    }
    if (!input.adminPassword || input.adminPassword.length < 6) {
      throw new Error('Password Admin minimal 6 karakter.');
    }

    const adminCred = hashPassword(input.adminPassword);
    const adminRec: StaffAccountRecord = {
      id: `stf-admin-${Date.now()}`,
      username: adminUser,
      fullName: (input.adminFullName?.trim() || 'Admin Tokoku').slice(0, 80),
      role: 'ADMIN',
      branchId: 'ALL',
      whatsappNumber: normalizeWhatsapp(input.adminWhatsapp) || '628119001000',
      status: 'ACTIVE',
      passwordSalt: adminCred.salt,
      passwordHash: adminCred.hash,
      createdAt: new Date().toISOString(),
    };
    staged.set(adminUser, adminRec);

    let kasirPublic: PublicStaffAccount | undefined;
    if (input.kasirUsername?.trim() && input.kasirPassword) {
      const kasirUser = normalizeUsername(input.kasirUsername);
      if (kasirUser.length < 3 || staged.has(kasirUser)) {
        throw new Error('Username Kasir minimal 3 karakter dan harus berbeda dari akun lain.');
      }
      if (input.kasirPassword.length < 6) {
        throw new Error('Password Kasir minimal 6 karakter.');
      }
      const kasirCred = hashPassword(input.kasirPassword);
      const kasirRec: StaffAccountRecord = {
        id: `stf-kasir-${Date.now() + 1}`,
        username: kasirUser,
        fullName: (input.kasirFullName?.trim() || 'Kasir Cabang Utama').slice(0, 80),
        role: 'KASIR',
        branchId: input.kasirBranchId?.trim() || this.getDefaultBranchId(),
        whatsappNumber: normalizeWhatsapp(input.kasirWhatsapp) || '628129002011',
        status: 'ACTIVE',
        passwordSalt: kasirCred.salt,
        passwordHash: kasirCred.hash,
        createdAt: new Date().toISOString(),
      };
      staged.set(kasirUser, kasirRec);
      kasirPublic = this.toPublicAccount(kasirRec);
    }

    let restockerPublic: PublicStaffAccount | undefined;
    if (input.restockerUsername?.trim() && input.restockerPassword) {
      const restockerUser = normalizeUsername(input.restockerUsername);
      if (restockerUser.length < 3 || staged.has(restockerUser)) {
        throw new Error('Username Restocker minimal 3 karakter dan harus berbeda dari akun lain.');
      }
      if (input.restockerPassword.length < 6) {
        throw new Error('Password Restocker minimal 6 karakter.');
      }
      const restockerCred = hashPassword(input.restockerPassword);
      const restockerRec: StaffAccountRecord = {
        id: `stf-restocker-${Date.now() + 2}`,
        username: restockerUser,
        fullName: (input.restockerFullName?.trim() || 'Restocker Gudang Utama').slice(0, 80),
        role: 'RESTOCKER',
        branchId: input.restockerBranchId?.trim() || this.getDefaultBranchId(),
        whatsappNumber: normalizeWhatsapp(input.restockerWhatsapp) || '628129002022',
        status: 'ACTIVE',
        passwordSalt: restockerCred.salt,
        passwordHash: restockerCred.hash,
        createdAt: new Date().toISOString(),
      };
      staged.set(restockerUser, restockerRec);
      restockerPublic = this.toPublicAccount(restockerRec);
    }

    let resellerPublic: PublicStaffAccount | undefined;
    if (input.resellerUsername?.trim() && input.resellerPassword) {
      const resellerUser = normalizeUsername(input.resellerUsername);
      if (resellerUser.length < 3 || staged.has(resellerUser)) {
        throw new Error('Username Reseller minimal 3 karakter dan harus berbeda dari akun lain.');
      }
      if (input.resellerPassword.length < 6) {
        throw new Error('Password Reseller minimal 6 karakter.');
      }
      const resellerCred = hashPassword(input.resellerPassword);
      const resellerRec: StaffAccountRecord = {
        id: `stf-reseller-${Date.now() + 3}`,
        username: resellerUser,
        fullName: (input.resellerFullName?.trim() || 'Reseller Mitra Utama').slice(0, 80),
        role: 'RESELLER',
        branchId: input.resellerBranchId?.trim() || this.getDefaultBranchId(),
        whatsappNumber: normalizeWhatsapp(input.resellerWhatsapp) || '628129002033',
        status: 'ACTIVE',
        passwordSalt: resellerCred.salt,
        passwordHash: resellerCred.hash,
        createdAt: new Date().toISOString(),
      };
      staged.set(resellerUser, resellerRec);
      resellerPublic = this.toPublicAccount(resellerRec);
    }

    for (const [k, v] of staged.entries()) {
      this.accounts.set(k, v);
    }
    this.claimed = true;
    this.flush();

    return {
      admin: this.toPublicAccount(adminRec),
      kasir: kasirPublic,
      restocker: restockerPublic,
      reseller: resellerPublic,
    };
  }

  /**
   * Allows an authenticated ADMIN to provision new ADMIN, KASIR, RESTOCKER, or RESELLER accounts.
   */
  private getEnvAdminUsername(): string {
    return normalizeUsername(this.env.ADMIN_USERNAME || '') || 'admin';
  }

  private getEnvKasirUsername(): string {
    return normalizeUsername(this.env.KASIR_USERNAME || '') || 'kasir';
  }

  private getEnvRestockerUsername(): string {
    return normalizeUsername(this.env.RESTOCKER_USERNAME || '') || 'restocker';
  }

  private getEnvResellerUsername(): string {
    return normalizeUsername(this.env.RESELLER_USERNAME || '') || 'reseller';
  }

  private isReservedEnvUsername(username: string): boolean {
    if (this.hasEnvAdminConfigured() && username === this.getEnvAdminUsername()) return true;
    if (this.hasEnvKasirConfigured() && username === this.getEnvKasirUsername()) return true;
    if (this.hasEnvRestockerConfigured() && username === this.getEnvRestockerUsername()) return true;
    if (this.hasEnvResellerConfigured() && username === this.getEnvResellerUsername()) return true;
    return false;
  }

  createStaffAccount(input: {
    username: string;
    password: string;
    fullName: string;
    role: StaffPortalRole;
    branchId: string;
    whatsappNumber?: string;
  }): PublicStaffAccount {
    const username = normalizeUsername(input.username);
    if (username.length < 3 || username.length > 32) {
      throw new Error('Username minimal 3 karakter dan maksimal 32 karakter.');
    }
    if (!input.password || input.password.length < 6 || input.password.length > 128) {
      throw new Error('Password minimal 6 karakter dan maksimal 128 karakter.');
    }
    if (this.accounts.has(username) || this.isReservedEnvUsername(username)) {
      throw new Error(`Username "${username}" sudah digunakan.`);
    }

    const cred = hashPassword(input.password);
    const trimmedBranch = input.branchId.trim();
    const rec: StaffAccountRecord = {
      id: `stf-${input.role.toLowerCase()}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      username,
      fullName: (input.fullName.trim() || username).slice(0, 80),
      role: input.role,
      branchId: input.role === 'ADMIN' ? 'ALL' : trimmedBranch || this.getDefaultBranchId(),
      whatsappNumber: normalizeWhatsapp(input.whatsappNumber),
      status: 'ACTIVE',
      passwordSalt: cred.salt,
      passwordHash: cred.hash,
      createdAt: new Date().toISOString(),
    };
    this.accounts.set(username, rec);
    this.flush();
    return this.toPublicAccount(rec);
  }

  updateStaffAccount(
    accountId: string,
    patch: {
      status?: StaffAccountStatus;
      fullName?: string;
      branchId?: string;
      whatsappNumber?: string;
      password?: string;
    }
  ): PublicStaffAccount {
    const found = Array.from(this.accounts.values()).find((a) => a.id === accountId);
    if (!found) {
      throw new Error('Akun staf tidak ditemukan.');
    }
    if (patch.status && found.role === 'ADMIN' && patch.status === 'SUSPENDED') {
      const activeAdmins = Array.from(this.accounts.values()).filter(
        (a) => a.role === 'ADMIN' && a.status === 'ACTIVE'
      );
      if (activeAdmins.length <= 1 && !this.hasEnvAdminConfigured()) {
        throw new Error('Tidak dapat menonaktifkan satu-satunya akun Admin aktif.');
      }
    }

    let nextPasswordSalt = found.passwordSalt;
    let nextPasswordHash = found.passwordHash;
    let passwordChanged = false;
    if (patch.password !== undefined) {
      if (patch.password.length < 6 || patch.password.length > 128) {
        throw new Error('Password baru minimal 6 karakter dan maksimal 128 karakter.');
      }
      const cred = hashPassword(patch.password);
      nextPasswordSalt = cred.salt;
      nextPasswordHash = cred.hash;
      passwordChanged = true;
    }

    const trimmedFullName = patch.fullName?.trim();
    const trimmedBranchId = patch.branchId?.trim();
    const updated: StaffAccountRecord = {
      ...found,
      status: patch.status ?? found.status,
      fullName: trimmedFullName ? trimmedFullName.slice(0, 80) : found.fullName,
      branchId:
        found.role === 'ADMIN'
          ? 'ALL'
          : trimmedBranchId
            ? trimmedBranchId
            : found.branchId,
      whatsappNumber:
        patch.whatsappNumber !== undefined
          ? normalizeWhatsapp(patch.whatsappNumber)
          : found.whatsappNumber,
      passwordSalt: nextPasswordSalt,
      passwordHash: nextPasswordHash,
    };

    this.accounts.set(found.username, updated);

    if (updated.status === 'SUSPENDED' || passwordChanged || updated.branchId !== found.branchId) {
      for (const [token, sess] of this.sessions.entries()) {
        if (sess.accountId === updated.id) {
          this.sessions.delete(token);
        }
      }
    }

    this.flush();
    return this.toPublicAccount(updated);
  }

  listPublicAccounts(): PublicStaffAccount[] {
    const list = Array.from(this.accounts.values()).map((r) => this.toPublicAccount(r));
    if (this.hasEnvAdminConfigured()) {
      const envAdminUser = this.getEnvAdminUsername();
      if (!list.some((a) => a.username === envAdminUser)) {
        list.unshift({
          id: 'env-admin',
          username: envAdminUser,
          fullName: 'Admin Utama (Env)',
          role: 'ADMIN',
          branchId: 'ALL',
          whatsappNumber: '',
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
        });
      }
    }
    if (this.hasEnvKasirConfigured()) {
      const envKasirUser = this.getEnvKasirUsername();
      if (!list.some((a) => a.username === envKasirUser)) {
        list.push({
          id: 'env-kasir',
          username: envKasirUser,
          fullName: 'Kasir Cabang (Env)',
          role: 'KASIR',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
        });
      }
    }
    if (this.hasEnvRestockerConfigured()) {
      const envRestockerUser = this.getEnvRestockerUsername();
      if (!list.some((a) => a.username === envRestockerUser)) {
        list.push({
          id: 'env-restocker',
          username: envRestockerUser,
          fullName: 'Restocker Gudang (Env)',
          role: 'RESTOCKER',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
        });
      }
    }
    if (this.hasEnvResellerConfigured()) {
      const envResellerUser = this.getEnvResellerUsername();
      if (!list.some((a) => a.username === envResellerUser)) {
        list.push({
          id: 'env-reseller',
          username: envResellerUser,
          fullName: 'Reseller Mitra (Env)',
          role: 'RESELLER',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
        });
      }
    }
    return list;
  }

  authenticate(usernameRaw: string, password: string): StaffSessionInfo | null {
    const username = normalizeUsername(usernameRaw);
    if (!username || !password) return null;

    // 1. Environment-configured Admin always takes priority
    if (this.hasEnvAdminConfigured()) {
      const envAdminUser = this.getEnvAdminUsername();
      if (
        safeComparePlain(username, envAdminUser) &&
        safeComparePlain(password, this.env.ADMIN_PASSWORD!.trim())
      ) {
        return this.issueSession({
          accountId: 'env-admin',
          username: envAdminUser,
          fullName: 'Administrator Utama',
          role: 'ADMIN',
          branchId: 'ALL',
          whatsappNumber: '',
        });
      }
    }

    // 2. Environment-configured Kasir takes priority over fallback hash
    if (this.hasEnvKasirConfigured()) {
      const envKasirUser = this.getEnvKasirUsername();
      if (
        safeComparePlain(username, envKasirUser) &&
        safeComparePlain(password, this.env.KASIR_PASSWORD!.trim())
      ) {
        return this.issueSession({
          accountId: 'env-kasir',
          username: envKasirUser,
          fullName: 'Kasir Cabang Utama',
          role: 'KASIR',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
        });
      }
    }

    // 3. Environment-configured Restocker (Petugas Stok Gudang)
    if (this.hasEnvRestockerConfigured()) {
      const envRestockerUser = this.getEnvRestockerUsername();
      if (
        safeComparePlain(username, envRestockerUser) &&
        safeComparePlain(password, this.env.RESTOCKER_PASSWORD!.trim())
      ) {
        return this.issueSession({
          accountId: 'env-restocker',
          username: envRestockerUser,
          fullName: 'Restocker Gudang Utama',
          role: 'RESTOCKER',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
        });
      }
    }

    // 4. Environment-configured Reseller (Penjual / Mitra Reseller)
    if (this.hasEnvResellerConfigured()) {
      const envResellerUser = this.getEnvResellerUsername();
      if (
        safeComparePlain(username, envResellerUser) &&
        safeComparePlain(password, this.env.RESELLER_PASSWORD!.trim())
      ) {
        return this.issueSession({
          accountId: 'env-reseller',
          username: envResellerUser,
          fullName: 'Reseller Mitra Utama',
          role: 'RESELLER',
          branchId: this.getDefaultBranchId(),
          whatsappNumber: '',
        });
      }
    }

    // 4. Persisted scrypt-hashed accounts
    const record = this.accounts.get(username);
    if (!record || record.status !== 'ACTIVE') return null;
    if (!verifyPassword(password, record.passwordSalt, record.passwordHash)) {
      return null;
    }

    return this.issueSession(
      {
        accountId: record.id,
        username: record.username,
        fullName: record.fullName,
        role: record.role,
        branchId: record.branchId,
        whatsappNumber: record.whatsappNumber,
      },
      record.passwordHash.slice(0, 12)
    );
  }

  verifyBearerToken(token: string | null | undefined): StaffSessionInfo | null {
    if (!token || this.revokedTokens.has(token)) return null;

    const cached = this.sessions.get(token);
    if (cached) {
      if (Date.now() > cached.expiresAt) {
        this.sessions.delete(token);
        return null;
      }
      if (!cached.accountId.startsWith('env-')) {
        const record = this.accounts.get(cached.username);
        if (
          !record ||
          record.status !== 'ACTIVE' ||
          record.passwordHash.slice(0, 12) !== cached.passwordFingerprint
        ) {
          this.sessions.delete(token);
          return null;
        }
        return {
          token: cached.token,
          accountId: record.id,
          username: record.username,
          fullName: record.fullName,
          role: record.role,
          branchId: record.branchId,
          whatsappNumber: record.whatsappNumber,
          expiresAt: cached.expiresAt,
        };
      }
      return {
        token: cached.token,
        accountId: cached.accountId,
        username: cached.username,
        fullName: cached.fullName,
        role: cached.role,
        branchId: cached.role === 'ADMIN' ? 'ALL' : this.getDefaultBranchId(),
        whatsappNumber: cached.whatsappNumber,
        expiresAt: cached.expiresAt,
      };
    }

    // Stateless HMAC-SHA256 verification for serverless cold starts (e.g., Vercel)
    if (!token.startsWith('stf_')) return null;
    const dotIdx = token.lastIndexOf('.');
    if (dotIdx <= 4) return null;
    const payloadB64 = token.slice(4, dotIdx);
    const sigHex = token.slice(dotIdx + 1);
    if (sigHex.length !== 64 || !/^[0-9a-f]+$/i.test(sigHex)) return null;

    const expectedSigHex = crypto
      .createHmac('sha256', this.signingSecret)
      .update(payloadB64)
      .digest('hex');

    const providedBuf = Buffer.from(sigHex, 'hex');
    const expectedBuf = Buffer.from(expectedSigHex, 'hex');
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8')
      ) as {
        aid?: unknown;
        u?: unknown;
        n?: unknown;
        r?: unknown;
        b?: unknown;
        w?: unknown;
        exp?: unknown;
        ph?: unknown;
      };

      if (
        typeof parsed.aid !== 'string' ||
        typeof parsed.u !== 'string' ||
        typeof parsed.n !== 'string' ||
        (parsed.r !== 'ADMIN' &&
          parsed.r !== 'KASIR' &&
          parsed.r !== 'RESTOCKER' &&
          parsed.r !== 'RESELLER') ||
        typeof parsed.b !== 'string' ||
        typeof parsed.w !== 'string' ||
        typeof parsed.exp !== 'number'
      ) {
        return null;
      }

      if (Date.now() > parsed.exp) return null;

      let resolvedFullName = parsed.n;
      let resolvedBranchId = parsed.b;
      let resolvedWhatsapp = parsed.w;
      const passwordFingerprint = typeof parsed.ph === 'string' ? parsed.ph : 'env';

      // Always verify persisted account existence, active status & password fingerprint
      if (!parsed.aid.startsWith('env-')) {
        const record = this.accounts.get(parsed.u);
        if (!record || record.status !== 'ACTIVE') return null;
        if (
          typeof parsed.ph === 'string' &&
          record.passwordHash.slice(0, 12) !== parsed.ph
        ) {
          return null;
        }
        resolvedFullName = record.fullName;
        resolvedBranchId = record.branchId;
        resolvedWhatsapp = record.whatsappNumber;
      } else if (parsed.r !== 'ADMIN') {
        resolvedBranchId = this.getDefaultBranchId();
      }

      const session: StaffSessionInfo = {
        token,
        accountId: parsed.aid,
        username: parsed.u,
        fullName: resolvedFullName,
        role: parsed.r,
        branchId: resolvedBranchId,
        whatsappNumber: resolvedWhatsapp,
        expiresAt: parsed.exp,
      };
      this.sessions.set(token, { ...session, passwordFingerprint });
      return session;
    } catch {
      return null;
    }
  }

  revokeToken(token: string | null | undefined): void {
    if (!token) return;
    // Prevent unauthenticated logout-flooding with arbitrary bogus strings
    if (!this.verifyBearerToken(token)) {
      this.sessions.delete(token);
      return;
    }
    this.sessions.delete(token);
    this.revokedTokens.add(token);
    this.flush();
  }

  private issueSession(
    info: Omit<StaffSessionInfo, 'token' | 'expiresAt'>,
    passwordFingerprint = 'env'
  ): StaffSessionInfo {
    const expiresAt = Date.now() + this.sessionTtlMs;
    const payload = {
      aid: info.accountId,
      u: info.username,
      n: info.fullName,
      r: info.role,
      b: info.branchId,
      w: info.whatsappNumber,
      exp: expiresAt,
      ph: passwordFingerprint,
      jti: crypto.randomBytes(8).toString('hex'),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(payloadB64)
      .digest('hex');
    const token = `stf_${payloadB64}.${sig}`;
    const session: StaffSessionInfo = {
      ...info,
      token,
      expiresAt,
    };
    this.sessions.set(token, { ...session, passwordFingerprint });
    return session;
  }

  private toPublicAccount(rec: StaffAccountRecord): PublicStaffAccount {
    return {
      id: rec.id,
      username: rec.username,
      fullName: rec.fullName,
      role: rec.role,
      branchId: rec.branchId,
      whatsappNumber: rec.whatsappNumber,
      status: rec.status,
      createdAt: rec.createdAt,
    };
  }
}
