import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, Lock, ShieldAlert, Store, UserCheck, X } from 'lucide-react';
import { apiUrl } from '../lib/apiClient';

export type StaffPortalRole = 'ADMIN' | 'KASIR' | 'RESTOCKER';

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
    <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center">
            <KeyRound className="w-4 h-4" />
          </div>
          <div>
            <h2 id="staff-login-title" className="text-base font-semibold text-slate-900">
              Login Portal Staf
            </h2>
            <p className="text-xs text-slate-500">
              Khusus Admin, Kasir &amp; Restocker {storeName}
            </p>
          </div>
        </div>
        {!fullPage && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog login staf"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="p-6">
        {loadingStatus ? (
          <div className="py-8 text-center text-sm text-slate-500">
            Memeriksa status portal staf...
          </div>
        ) : needsServerConfig ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3.5 leading-relaxed">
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
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                Kembali ke Halaman Toko
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="staff-username"
                className="block text-xs font-medium text-slate-700 mb-1"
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
                placeholder="Username Admin, Kasir, atau Restocker"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>

            <div>
              <label
                htmlFor="staff-password"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  id="staff-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password"
                  className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                  className="absolute right-2.5 top-2.5 p-1 text-slate-400 hover:text-slate-700"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md transition-colors"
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
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-8 h-8 rounded-lg bg-gradient-to-br from-teal-600 to-emerald-600 text-white flex items-center justify-center shadow-xs">
                <Store className="w-4 h-4" />
              </span>
              <span className="text-sm font-bold text-slate-900">{storeName}</span>
            </div>
            {onBackToStore && (
              <button
                type="button"
                onClick={onBackToStore}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-teal-700"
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-login-title"
    >
      {cardContent}
    </div>
  );
}
