import express from 'express';
import { z } from 'zod';
import {
  normalizeUsername,
  safeComparePlain,
  type StaffAuthStore,
  type StaffPortalRole,
} from '../staffAuth';
import type { PersistentStore } from '../persistentStore';
import type { SlidingWindowRateLimiter } from '../rateLimiter';
import {
  extractBearerToken,
  requireStaff,
  type StaffAuthenticatedRequest,
} from './authMiddleware';

const roleSchema = z.enum(['ADMIN', 'KASIR', 'RESTOCKER', 'RESELLER']);

const createAccountSchema = z.object({
  username: z.string().min(3).max(32),
  password: z.string().min(6).max(128),
  fullName: z.string().min(2).max(80),
  role: roleSchema,
  branchId: z.string().min(1).max(64).optional(),
  whatsappNumber: z.string().max(24).optional(),
});

const updateAccountSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  fullName: z.string().min(2).max(80).optional(),
  branchId: z.string().min(1).max(64).optional(),
  whatsappNumber: z.string().max(24).optional(),
  password: z.string().min(6).max(128).optional(),
});

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createStaffRouter(
  staffAuth: StaffAuthStore,
  loginRateLimiter: SlidingWindowRateLimiter,
  env: NodeJS.ProcessEnv = process.env,
  store?: PersistentStore
): express.Router {
  const router = express.Router();
  const runWrite = <T>(fn: () => T): Promise<T> =>
    store
      ? store.runAtomic(() => {
          staffAuth.syncFromSnapshot(store.getSnapshot());
          return fn();
        })
      : Promise.resolve().then(fn);

  router.get('/status', (_req, res) => {
    res.json(staffAuth.getPublicStatus());
  });

  router.post('/setup', async (req, res) => {
    const isProduction = env.VERCEL === '1' || env.NODE_ENV === 'production';
    const configuredSetupToken = env.STAFF_SETUP_TOKEN?.trim() || '';
    const providedSetupToken = String(req.headers['x-setup-token'] ?? '').trim();

    if (isProduction || configuredSetupToken.length > 0) {
      if (
        configuredSetupToken.length === 0 ||
        !providedSetupToken ||
        !safeComparePlain(providedSetupToken, configuredSetupToken)
      ) {
        return res.status(403).json({
          error:
            'Pembuatan akun admin publik dinonaktifkan. Atur ADMIN_USERNAME & ADMIN_PASSWORD di environment server.',
        });
      }
    }

    try {
      const body = req.body ?? {};
      const result = await runWrite(() =>
        staffAuth.setupInitialStaff({
          adminUsername: String(body.adminUsername ?? ''),
          adminPassword: String(body.adminPassword ?? ''),
          adminFullName: typeof body.adminFullName === 'string' ? body.adminFullName : undefined,
          adminWhatsapp: typeof body.adminWhatsapp === 'string' ? body.adminWhatsapp : undefined,
          kasirUsername: typeof body.kasirUsername === 'string' ? body.kasirUsername : undefined,
          kasirPassword: typeof body.kasirPassword === 'string' ? body.kasirPassword : undefined,
          kasirFullName: typeof body.kasirFullName === 'string' ? body.kasirFullName : undefined,
          kasirBranchId: typeof body.kasirBranchId === 'string' ? body.kasirBranchId : undefined,
          kasirWhatsapp: typeof body.kasirWhatsapp === 'string' ? body.kasirWhatsapp : undefined,
          restockerUsername:
            typeof body.restockerUsername === 'string' ? body.restockerUsername : undefined,
          restockerPassword:
            typeof body.restockerPassword === 'string' ? body.restockerPassword : undefined,
          restockerFullName:
            typeof body.restockerFullName === 'string' ? body.restockerFullName : undefined,
          restockerBranchId:
            typeof body.restockerBranchId === 'string' ? body.restockerBranchId : undefined,
          restockerWhatsapp:
            typeof body.restockerWhatsapp === 'string' ? body.restockerWhatsapp : undefined,
          resellerUsername:
            typeof body.resellerUsername === 'string' ? body.resellerUsername : undefined,
          resellerPassword:
            typeof body.resellerPassword === 'string' ? body.resellerPassword : undefined,
          resellerFullName:
            typeof body.resellerFullName === 'string' ? body.resellerFullName : undefined,
          resellerBranchId:
            typeof body.resellerBranchId === 'string' ? body.resellerBranchId : undefined,
          resellerWhatsapp:
            typeof body.resellerWhatsapp === 'string' ? body.resellerWhatsapp : undefined,
        })
      );

      const session = staffAuth.authenticate(
        String(body.adminUsername ?? ''),
        String(body.adminPassword ?? '')
      );
      if (!session) {
        return res.status(500).json({ error: 'Gagal membuat sesi setelah aktivasi akun.' });
      }
      res.status(201).json({
        ...result,
        session: {
          token: session.token,
          username: session.username,
          fullName: session.fullName,
          role: session.role,
          branchId: session.branchId,
          whatsappNumber: session.whatsappNumber,
        },
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mengaktifkan akun staf.',
      });
    }
  });

  router.post('/login', (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const ip = getClientIp(req);
    const rateKey = `${ip}:${normalizeUsername(username) || 'anon'}`;

    const preCheck = loginRateLimiter.check(rateKey);
    if (!preCheck.allowed) {
      res.setHeader('Retry-After', String(preCheck.retryAfterSeconds));
      return res.status(429).json({
        error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${Math.ceil(preCheck.retryAfterSeconds / 60)} menit.`,
        retryAfterSeconds: preCheck.retryAfterSeconds,
      });
    }

    const session = staffAuth.authenticate(username, password);
    if (!session) {
      const afterFail = loginRateLimiter.recordFailure(rateKey);
      if (!afterFail.allowed) {
        res.setHeader('Retry-After', String(afterFail.retryAfterSeconds));
        return res.status(429).json({
          error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${Math.ceil(afterFail.retryAfterSeconds / 60)} menit.`,
          retryAfterSeconds: afterFail.retryAfterSeconds,
        });
      }
      return res.status(401).json({
        error: 'Username atau password staf salah (atau akun dinonaktifkan).',
        remainingAttempts: afterFail.remaining,
      });
    }

    loginRateLimiter.reset(rateKey);
    res.json({
      session: {
        token: session.token,
        username: session.username,
        fullName: session.fullName,
        role: session.role,
        branchId: session.branchId,
        whatsappNumber: session.whatsappNumber,
      },
    });
  });

  router.get('/me', requireStaff(staffAuth), (req, res) => {
    const session = (req as StaffAuthenticatedRequest).staffSession!;
    res.json({
      session: {
        username: session.username,
        fullName: session.fullName,
        role: session.role,
        branchId: session.branchId,
        whatsappNumber: session.whatsappNumber,
      },
    });
  });

  router.post('/logout', async (req, res) => {
    const token = extractBearerToken(req);
    await runWrite(() => staffAuth.revokeToken(token));
    res.json({ ok: true });
  });

  router.get('/accounts', requireStaff(staffAuth, ['ADMIN']), (_req, res) => {
    res.json({ accounts: staffAuth.listPublicAccounts() });
  });

  router.post('/accounts', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Data akun staf tidak valid. Pastikan username min 3 karakter, password min 6 karakter, dan role valid.',
      });
    }
    try {
      const role: StaffPortalRole = parsed.data.role;
      const trimmedBranchId = parsed.data.branchId?.trim() || '';
      const created = await runWrite(() => {
        if (role !== 'ADMIN' && trimmedBranchId && store) {
          const validBranch = store.getSnapshot().branches.some((b) => b.id === trimmedBranchId);
          if (!validBranch) {
            throw new Error(`Cabang "${trimmedBranchId}" tidak ditemukan.`);
          }
        }
        return staffAuth.createStaffAccount({
          username: parsed.data.username,
          password: parsed.data.password,
          fullName: parsed.data.fullName,
          role,
          branchId: trimmedBranchId,
          whatsappNumber: parsed.data.whatsappNumber,
        });
      });
      res.status(201).json({ account: created });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal membuat akun staf.',
      });
    }
  });

  router.patch('/accounts/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Data pembaruan akun staf tidak valid.' });
    }
    try {
      const trimmedBranchId = parsed.data.branchId?.trim();
      const updated = await runWrite(() => {
        if (trimmedBranchId && trimmedBranchId !== 'ALL' && store) {
          const validBranch = store.getSnapshot().branches.some((b) => b.id === trimmedBranchId);
          if (!validBranch) {
            throw new Error(`Cabang "${trimmedBranchId}" tidak ditemukan.`);
          }
        }
        return staffAuth.updateStaffAccount(String(req.params.id), {
          ...parsed.data,
          branchId: trimmedBranchId || undefined,
        });
      });
      res.json({ account: updated });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal memperbarui akun staf.',
      });
    }
  });

  return router;
}
