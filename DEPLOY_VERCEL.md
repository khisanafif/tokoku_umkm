# Panduan Deploy Terpisah FE & BE di Vercel (Monorepo Single-Tenant Multi-Branch)

Repositori ini menggunakan **npm workspaces**:
- `packages/shared` (`@tokoku/shared`) — Domain engine, enums, decimal, tipe, barcode, laporan keuangan.
- `apps/api` (`@tokoku/api`) — Backend Express Serverless + Prisma PostgreSQL (`SELECT ... FOR UPDATE`).
- `apps/web` (`@tokoku/web`) — Frontend React + Vite PWA (Offline POS via Dexie).

---

## 1. Deploy Backend (`apps/api`) di Vercel

1. **Add New → Project** → pilih repo `khisanafif/tokoku_umkm`.
2. Ubah **Root Directory** menjadi: **`apps/api`**
3. Tambahkan Database permanen: buka tab **Storage** di project BE → **Create Database** → pilih **Neon Postgres** (atau **Supabase**) → hubungkan ke project BE (otomatis mengisi `DATABASE_URL` dan `DIRECT_URL`).
4. Tambahkan **Environment Variables** di **Settings → Environment Variables**:
   - `STAFF_SESSION_SECRET` = string acak minimal 32 karakter (generate: `openssl rand -hex 32`)
   - `ADMIN_USERNAME` = username admin utama (default: `admin`)
   - `ADMIN_PASSWORD` = password admin utama yang kuat (wajib di production agar pembuatan akun publik terkunci)
   - `CORS_ORIGIN` = `*` *(sementara sampai URL FE jadi)*
   - `GEMINI_API_KEY` = API key Gemini *(opsional, jika memakai fitur AI)*
   - `GEMINI_MODEL_PRIMARY` = `gemini-2.5-flash` *(opsional)*
   - `GEMINI_MODEL_LITE` = `gemini-2.5-flash-lite` *(opsional)*
5. Klik **Deploy**.
6. Verifikasi dengan membuka `https://<domain-be>.vercel.app/api/health` — pastikan `"durablePersistence": true` dan `"storageDriver": "postgres-prisma"`.

---

## 2. Deploy Frontend (`apps/web`) di Vercel

1. **Add New → Project** → pilih repo yang sama (`khisanafif/tokoku_umkm`).
2. Ubah **Root Directory** menjadi: **`apps/web`**
3. Tambahkan **Environment Variable**:
   - `VITE_API_BASE_URL` = `https://<domain-be>.vercel.app` *(tanpa `/api` dan tanpa `/` di belakang)*
4. Klik **Deploy** → kamu akan mendapat `https://<domain-fe>.vercel.app`.

---

## 3. Kunci `CORS_ORIGIN` di Backend

1. Kembali ke project **BE** (`apps/api`) → **Settings → Environment Variables**.
2. Ubah `CORS_ORIGIN` dari `*` menjadi `https://<domain-fe>.vercel.app` *(tanpa `/` di belakang)*.
3. Masuk ke **Deployments** → **Redeploy** project BE.

---

## Pengembangan Lokal

```bash
npm install
npm run dev:api   # http://localhost:3001
npm run dev:web   # http://localhost:5173 (otomatis proxy /api ke :3001)
npm run test      # 46 unit tests (shared + api + web)
npm run build     # prisma generate + tsc + vite build
```
