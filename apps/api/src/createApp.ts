import 'dotenv/config';
import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { PersistentStore } from './persistentStore';
import { StaffAuthStore } from './staffAuth';
import { SlidingWindowRateLimiter } from './rateLimiter';
import { requireStaff } from './routes/authMiddleware';
import { createStaffRouter } from './routes/staffRoutes';
import { BusinessService } from './routes/businessService';
import { createBusinessRouter } from './routes/businessRoutes';

export interface CreateAppOptions {
  storePath?: string;
  corsOrigin?: string;
  geminiModels?: {
    primary: string;
    lite: string;
  };
}

function parseAllowedCorsOrigins(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export interface NiagaOmniAppBundle {
  app: Express;
  persistentStore: PersistentStore;
  staffAuth: StaffAuthStore;
  businessService: BusinessService;
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY belum diset di server. Tambahkan GEMINI_API_KEY di Environment Variables backend Vercel untuk mengaktifkan fitur AI.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function createApp(options: CreateAppOptions = {}): NiagaOmniAppBundle {
  const primaryModel =
    options.geminiModels?.primary ??
    process.env.GEMINI_MODEL_PRIMARY?.trim() ??
    'gemini-2.5-flash';
  const liteModel =
    options.geminiModels?.lite ??
    process.env.GEMINI_MODEL_LITE?.trim() ??
    'gemini-2.5-flash-lite';
  const allowedCorsOrigins = parseAllowedCorsOrigins(
    options.corsOrigin !== undefined ? options.corsOrigin : process.env.CORS_ORIGIN
  );

  // Durable PostgreSQL (Prisma) when DATABASE_URL is set, or atomic local JSON file in dev/tests
  const persistentStore = new PersistentStore(options.storePath);
  const initialSnap = persistentStore.getSnapshot();

  const staffAuth = new StaffAuthStore({
    initialAccounts: initialSnap.staffAccounts,
    initialClaimed: initialSnap.staffClaimed,
    initialRevokedTokens: initialSnap.revokedTokens,
    getDefaultBranchId: () => {
      const snap = persistentStore.getSnapshot();
      return snap.branches.find((b) => b.isActive)?.id ?? snap.branches[0]?.id ?? 'br-jkt-01';
    },
    onPersist: ({ claimed, accounts, revokedTokens }) => {
      persistentStore.transaction((draft) => {
        draft.staffClaimed = claimed;
        draft.staffAccounts = accounts;
        draft.revokedTokens = revokedTokens;
      });
    },
  });

  const loginRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 8,
    windowMs: 15 * 60 * 1000,
  });

  const publicCheckoutRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 20,
    windowMs: 15 * 60 * 1000,
  });

  const publicLookupRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 30,
    windowMs: 15 * 60 * 1000,
  });

  const publicGeoRateLimiter = new SlidingWindowRateLimiter({
    maxAttempts: 45,
    windowMs: 15 * 60 * 1000,
  });

  const businessService = new BusinessService(persistentStore);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // CORS middleware runs BEFORE DB sync so OPTIONS preflight never hits Postgres
  // and 5xx/503 DB errors still include proper CORS headers.
  app.use('/api', (req, res, next) => {
    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const normalizedOrigin = rawOrigin.replace(/\/+$/, '');
    const allowsWildcard = allowedCorsOrigins.includes('*');
    const isAllowed =
      allowedCorsOrigins.length > 0 &&
      (allowsWildcard || (normalizedOrigin !== '' && allowedCorsOrigins.includes(normalizedOrigin)));

    if (isAllowed) {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Origin', allowsWildcard ? '*' : normalizedOrigin);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Setup-Token');
      res.setHeader('Access-Control-Max-Age', '86400');
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }

    return next();
  });

  // Ensure fresh PostgreSQL state before every /api request & flush durable writes before responding
  app.use('/api', async (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    try {
      await persistentStore.syncFromDriver();
      staffAuth.syncFromSnapshot(persistentStore.getSnapshot());
    } catch (err) {
      return res.status(503).json({
        error:
          err instanceof Error
            ? `Gagal menyinkronkan database: ${err.message}`
            : 'Database sedang tidak tersedia.',
      });
    }

    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      void persistentStore
        .flushPending()
        .then(() => {
          originalJson(body);
        })
        .catch((flushErr) => {
          if (!res.headersSent) {
            res.status(500);
            originalJson({
              error:
                flushErr instanceof Error
                  ? `Gagal menyimpan transaksi ke database: ${flushErr.message}`
                  : 'Gagal menyimpan transaksi ke database.',
            });
          }
        });
      return res;
    }) as typeof res.json;

    return next();
  });

  app.get('/api/health', (_req, res) => {
    const snap = persistentStore.getSnapshot();
    const warnings: string[] = [];
    if (!persistentStore.isDurable()) {
      warnings.push(
        'DATABASE_URL belum diset di Vercel — data tersimpan di /tmp sementara dan akan ter-reset saat cold-start.'
      );
    }
    if (process.env.VERCEL === '1' && !staffAuth.hasExplicitSessionSecret()) {
      warnings.push(
        'STAFF_SESSION_SECRET belum diset (min 16 karakter) — sesi staf akan terputus saat cold-start.'
      );
    }
    res.json({
      status: 'ok',
      service: 'tokoku-api',
      architecture: 'single-tenant-multi-branch',
      storageDriver: persistentStore.getStorageDriverName(),
      durablePersistence: persistentStore.isDurable(),
      hasExplicitSessionSecret: staffAuth.hasExplicitSessionSecret(),
      activeBranchCount: snap.branches.filter((b) => b.isActive).length,
      runtime: process.env.VERCEL === '1' ? 'vercel-serverless' : 'node',
      warnings,
    });
  });

  // Rate-limit public checkout to prevent bot inventory draining
  app.use('/api/orders/checkout', (req, res, next) => {
    if (req.method !== 'POST') return next();
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      typeof forwarded === 'string' && forwarded.trim()
        ? forwarded.split(',')[0].trim()
        : req.ip || req.socket.remoteAddress || 'unknown';
    const check = publicCheckoutRateLimiter.recordFailure(`checkout:${ip}`);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      return res.status(429).json({
        error: 'Terlalu banyak permintaan checkout dalam waktu singkat. Coba lagi beberapa saat.',
        retryAfterSeconds: check.retryAfterSeconds,
      });
    }
    return next();
  });

  // Rate-limit public order lookup to prevent enumeration/scraping
  app.use('/api/orders/lookup', (req, res, next) => {
    if (req.method !== 'GET') return next();
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      typeof forwarded === 'string' && forwarded.trim()
        ? forwarded.split(',')[0].trim()
        : req.ip || req.socket.remoteAddress || 'unknown';
    const check = publicLookupRateLimiter.recordFailure(`lookup:${ip}`);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      return res.status(429).json({
        error: 'Terlalu banyak pencarian pesanan. Coba lagi beberapa menit lagi.',
        retryAfterSeconds: check.retryAfterSeconds,
      });
    }
    return next();
  });

  // Rate-limit public geocoding & distance estimation
  app.use('/api/geo/estimate', (req, res, next) => {
    if (req.method !== 'POST') return next();
    const forwarded = req.headers['x-forwarded-for'];
    const ip =
      typeof forwarded === 'string' && forwarded.trim()
        ? forwarded.split(',')[0].trim()
        : req.ip || req.socket.remoteAddress || 'unknown';
    const check = publicGeoRateLimiter.recordFailure(`geo:${ip}`);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      return res.status(429).json({
        error: 'Terlalu banyak permintaan cek jarak alamat. Coba lagi beberapa saat atau gunakan jarak manual.',
        retryAfterSeconds: check.retryAfterSeconds,
      });
    }
    return next();
  });

  // Modular Staff Auth Routes (Admin, Kasir, Restocker + Rate Limiter + ACID Postgres Lock)
  app.use('/api/staff', createStaffRouter(staffAuth, loginRateLimiter, process.env, persistentStore));

  // Modular Business API Routes (Bootstrap, Settings, Products, Branches, Checkout, POS, Inventory, Accounting)
  app.use('/api', createBusinessRouter(staffAuth, businessService, persistentStore));

  // Serve actual apps/api/prisma/schema.prisma file from disk (Admin only)
  app.get('/api/prisma-schema', requireStaff(staffAuth, ['ADMIN']), (_req, res) => {
    try {
      const candidates = [
        path.resolve(process.cwd(), 'prisma/schema.prisma'),
        path.resolve(process.cwd(), 'apps/api/prisma/schema.prisma'),
      ];
      const schemaPath = candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
      const content = fs.readFileSync(schemaPath, 'utf8');
      const modelCount = (content.match(/^model\s+\w+/gm) || []).length;
      const enumCount = (content.match(/^enum\s+\w+/gm) || []).length;
      const decimalCount = (content.match(/@db\.Decimal\(/g) || []).length;
      res.json({
        path: 'apps/api/prisma/schema.prisma',
        schema: content,
        lineCount: content.split('\n').length,
        modelCount,
        enumCount,
        decimalCount,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Gagal membaca file schema.prisma',
      });
    }
  });

  // Google Search Grounding (Admin only) — DO NOT CHANGE GEMINI MODEL NAME
  app.post('/api/ai/market-research', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    try {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!query || query.length > 500) {
        return res.status(400).json({ error: 'Query riset pasar wajib diisi (maks 500 karakter).' });
      }
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: primaryModel,
        contents: `Kamu adalah analis ritel omnichannel Indonesia. Lakukan riset terkini menggunakan Google Search untuk pertanyaan berikut dan berikan ringkasan praktis dalam Bahasa Indonesia (maksimal 220 kata, gunakan poin singkat dan angka konkret): ${query}`,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });

      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const sources = chunks
        .filter((c) => c.web?.uri)
        .map((c) => ({
          title: c.web?.title || c.web?.uri || 'Sumber Web',
          uri: c.web?.uri || '',
        }));

      res.json({
        text: response.text ?? 'Tidak ada hasil analisis.',
        sources,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal menghubungi Gemini Search Grounding.';
      res.status(500).json({ error: message });
    }
  });

  // Executive Omnichannel Analysis (Admin only) — DO NOT CHANGE GEMINI MODEL NAME
  app.post('/api/ai/analyze-operations', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    try {
      const summaryPayload = req.body?.summary;
      if (!summaryPayload || typeof summaryPayload !== 'object') {
        return res.status(400).json({ error: 'Ringkasan data operasional wajib dikirim.' });
      }
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: primaryModel,
        contents: `Analisis performa E-Commerce Omnichannel Multi-Cabang berikut dalam Bahasa Indonesia secara ringkas (maksimal 200 kata). Soroti: (1) Cabang terbaik & margin HPP, (2) Risiko stok menipis & rekomendasi transfer antar-cabang, (3) Optimasi Pre-Order & POS.\n\nData:\n${JSON.stringify(summaryPayload)}`,
      });
      res.json({ text: response.text ?? 'Analisis tidak tersedia.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal menjalankan analisis Gemini.';
      res.status(500).json({ error: message });
    }
  });

  // Fast WhatsApp Template Drafting (Admin only) — DO NOT CHANGE GEMINI MODEL NAME
  app.post('/api/ai/draft-template', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    try {
      const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction.trim() : '';
      if (!instruction || instruction.length > 500) {
        return res.status(400).json({ error: 'Instruksi template wajib diisi.' });
      }
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: liteModel,
        contents: `Buatkan template pesan WhatsApp bisnis profesional dalam Bahasa Indonesia sesuai permintaan berikut. WAJIB pertahankan placeholder yang relevan seperti {{customer_name}}, {{branch_name}}, {{order_code}}, {{order_type}}, {{payment_status}}, {{items_list}}, {{shipping_cost}}, {{shipping_note}}, {{courier}}, {{grand_total}}, {{awb_number}}, {{buyer_note}}. Keluarkan hanya teks template tanpa penjelasan tambahan.\n\nPermintaan: ${instruction}`,
      });
      res.json({ text: (response.text ?? '').trim() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gagal membuat draf template.';
      res.status(500).json({ error: message });
    }
  });

  return { app, persistentStore, staffAuth, businessService };
}

let cachedDefaultApp: Express | null = null;

export function getDefaultApp(): Express {
  if (!cachedDefaultApp) {
    cachedDefaultApp = createApp().app;
  }
  return cachedDefaultApp;
}
