import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, ShieldAlert, Store, UserCheck, X } from 'lucide-react';
import { apiUrl } from '../lib/apiClient';

export type StaffPortalRole = 'ADMIN' | 'KASIR' | 'RESTOCKER' | 'RESELLER';

export interface ActiveStaffSession {
  token: string;
  username: string;
  fullName: string;
  role: StaffPortalRole;
  branchId: string;
  whatsappNumber?: string;
}

interface StaffLoginModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (session: ActiveStaffSession) => void;
  fullPage?: boolean;
  storeName?: string;
  onBackToStore?: () => void;
}

export function StaffLoginModal({
  open,
  onClose,
  onAuthenticated,
  fullPage = false,
  storeName = 'Tokoku UMKM',
  onBackToStore,
}: StaffLoginModalProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [needsServerConfig, setNeedsServerConfig] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setLoadingStatus(true);
    fetch(apiUrl('/api/staff/status'))
      .then((res) => res.json())
      .then((data) => {
        setNeedsServerConfig(Boolean(data.needsInitialSetup));
      })
      .catch(() => {
        setNeedsServerConfig(false);
      })
      .finally(() => {
        setLoadingStatus(false);
      });
  }, [open]);

  useEffect(() => {
    if (!open || fullPage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, fullPage, onClose]);

  if (!open) return null;

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/staff/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Username atau password salah.');
        return;
      }
      setPassword('');
      onAuthenticated(data.session as ActiveStaffSession);
    } catch {
      setErrorMsg('Gagal terhubung ke server autentikasi.');
    } finally {
      setSubmitting(false);
    }
  };

  const cardContent = (
    <div className="bg-white border border-slate-200/85 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
      {/* Header */}
      <div className="px-6 py-5 bg-gradient-to-br from-teal-700 via-teal-800 to-slate-900 text-white flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 text-white flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 id="staff-login-title" className="text-base font-bold tracking-tight text-white">
              Login Portal Staf
            </h2>
            <p className="text-xs text-teal-100/90 truncate">
              Admin, Kasir, Restocker &amp; Reseller · {storeName}
            </p>
          </div>
        </div>
        {!fullPage && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog login staf"
            className="w-9 h-9 flex items-center justify-center text-white/80 hover:text-white hover:bg-white/15 rounded-xl shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="p-5 sm:p-6">
        {loadingStatus ? (
          <div className="py-8 text-center text-sm text-slate-500">
            Memeriksa status portal staf...
          </div>
        ) : needsServerConfig ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3.5 leading-relaxed">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold mb-1">Portal Staf Belum Diaktifkan</p>
                <p>
                  Demi keamanan, pembuatan akun Admin tidak tersedia dari halaman publik. Pemilik toko
                  harus mengatur variabel <code className="font-mono font-semibold">ADMIN_USERNAME</code>{' '}
                  dan <code className="font-mono font-semibold">ADMIN_PASSWORD</code> di environment server
                  backend.
                </p>
              </div>
            </div>
            {onBackToStore && (
              <button
                type="button"
                onClick={onBackToStore}
                className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                Kembali ke Halaman Toko
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 pb-1">
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-teal-50 text-teal-800 border border-teal-200/70">
                Admin / Owner
              </span>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200/70">
                Kasir POS
              </span>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200/70">
                Restocker (Stok)
              </span>
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200/70">
                Reseller (Penjual)
              </span>
            </div>

            <div>
              <label
                htmlFor="staff-username"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Username
              </label>
              <input
                id="staff-username"
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Masukkan username staf"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl font-mono focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            <div>
              <label
                htmlFor="staff-password"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  id="staff-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password"
                  className="w-full min-h-[44px] pl-10 pr-11 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                  className="absolute right-2 top-2 w-8 h-8 flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-bold text-white bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-800 hover:to-emerald-800 disabled:opacity-60 rounded-xl shadow-sm transition-all"
            >
              <UserCheck className="w-4 h-4" />
              {submitting ? 'Memverifikasi...' : 'Masuk Portal Staf'}
            </button>

            <p className="text-[11px] text-slate-500 text-center">
              Akun staf baru hanya dapat dibuat oleh Admin dari dalam Dashboard.
            </p>
          </form>
        )}
      </div>
    </div>
  );

  if (fullPage) {
    return (
      <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col items-center justify-center p-4 safe-pt safe-pb">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center shadow-xs">
                <Store className="w-4 h-4" />
              </span>
              <span className="text-sm font-bold text-slate-900">{storeName}</span>
            </div>
            {onBackToStore && (
              <button
                type="button"
                onClick={onBackToStore}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-xl bg-white border border-slate-200/80 text-xs font-semibold text-slate-700 hover:text-teal-700 shadow-2xs"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Kembali ke Toko
              </button>
            )}
          </div>
          {cardContent}
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-login-title"
    >
      {cardContent}
    </div>
  );
}
