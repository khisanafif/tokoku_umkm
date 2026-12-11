import React, { useEffect, useState } from 'react';
import { KeyRound, Lock, ShieldCheck, UserCheck, X } from 'lucide-react';
import type { BranchItem } from '@tokoku/shared/types';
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
  branches: BranchItem[];
  onAuthenticated: (session: ActiveStaffSession) => void;
}

export function StaffLoginModal({
  open,
  onClose,
  branches,
  onAuthenticated,
}: StaffLoginModalProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Standard Login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  // First-Run Setup state (only shown before first claim when .env secrets unset)
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminFullName, setAdminFullName] = useState('Admin NiagaOmni');

  const activeBranches = branches.filter((b) => b.isActive);
  const selectableBranches = activeBranches.length > 0 ? activeBranches : branches;

  const [includeKasir, setIncludeKasir] = useState(true);
  const [kasirUsername, setKasirUsername] = useState('kasir1');
  const [kasirPassword, setKasirPassword] = useState('');
  const [kasirFullName, setKasirFullName] = useState('Siti Rahmawati');
  const [kasirBranchId, setKasirBranchId] = useState(selectableBranches[0]?.id ?? 'br-jkt-01');
  const [kasirWhatsapp, setKasirWhatsapp] = useState('628129002011');

  const [includeRestocker, setIncludeRestocker] = useState(false);
  const [restockerUsername, setRestockerUsername] = useState('reseller1');
  const [restockerPassword, setRestockerPassword] = useState('');
  const [restockerFullName, setRestockerFullName] = useState('Budi Santoso');
  const [restockerBranchId, setRestockerBranchId] = useState(
    selectableBranches[0]?.id ?? 'br-jkt-01'
  );
  const [restockerWhatsapp, setRestockerWhatsapp] = useState('628129002022');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setLoadingStatus(true);
    fetch(apiUrl('/api/staff/status'))
      .then((res) => res.json())
      .then((data) => {
        setNeedsSetup(Boolean(data.needsInitialSetup));
      })
      .catch(() => {
        setNeedsSetup(false);
      })
      .finally(() => {
        setLoadingStatus(false);
      });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/staff/setup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adminUsername: adminUsername.trim(),
          adminPassword,
          adminFullName: adminFullName.trim(),
          kasirUsername: includeKasir ? kasirUsername.trim() : undefined,
          kasirPassword: includeKasir ? kasirPassword : undefined,
          kasirFullName: includeKasir ? kasirFullName.trim() : undefined,
          kasirBranchId: includeKasir ? kasirBranchId : undefined,
          kasirWhatsapp: includeKasir ? kasirWhatsapp.trim() : undefined,
          restockerUsername: includeRestocker ? restockerUsername.trim() : undefined,
          restockerPassword: includeRestocker ? restockerPassword : undefined,
          restockerFullName: includeRestocker ? restockerFullName.trim() : undefined,
          restockerBranchId: includeRestocker ? restockerBranchId : undefined,
          restockerWhatsapp: includeRestocker ? restockerWhatsapp.trim() : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Gagal menyimpan kredensial awal.');
        return;
      }
      setAdminPassword('');
      setKasirPassword('');
      setRestockerPassword('');
      onAuthenticated(data.session as ActiveStaffSession);
    } catch {
      setErrorMsg('Gagal terhubung ke server saat aktivasi awal.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-login-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-md max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white z-10">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center">
              {needsSetup ? <ShieldCheck className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
            </div>
            <div>
              <h2 id="staff-login-title" className="text-base font-semibold text-slate-900">
                {needsSetup ? 'Aktivasi Portal Staf' : 'Login Admin, Kasir & Restocker'}
              </h2>
              <p className="text-xs text-slate-500">
                {needsSetup
                  ? 'Buat username & password awal untuk operasional toko.'
                  : 'Masuk menggunakan username dan password staf.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog login staf"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          {loadingStatus ? (
            <div className="py-8 text-center text-sm text-slate-500">
              Memeriksa status portal staf...
            </div>
          ) : needsSetup ? (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 leading-relaxed">
                Pengaturan sekali jalan: tentukan akun Admin utama (opsional Kasir &amp; Restocker). Setelah aktif, data tersimpan permanen di server dan form ini terkunci otomatis.
              </div>

              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-teal-700" />
                  Akun Administrator
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="setup-admin-user" className="block text-xs text-slate-600 mb-1">
                      Username Admin
                    </label>
                    <input
                      id="setup-admin-user"
                      type="text"
                      required
                      minLength={3}
                      value={adminUsername}
                      onChange={(e) => setAdminUsername(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="setup-admin-pass" className="block text-xs text-slate-600 mb-1">
                      Password Admin (min 6)
                    </label>
                    <input
                      id="setup-admin-pass"
                      type="password"
                      required
                      minLength={6}
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Buat password aman"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="setup-admin-name" className="block text-xs text-slate-600 mb-1">
                    Nama Lengkap Admin
                  </label>
                  <input
                    id="setup-admin-name"
                    type="text"
                    required
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {/* Optional First Kasir */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeKasir}
                    onChange={(e) => setIncludeKasir(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Sekaligus buat akun Kasir pertama
                </label>

                {includeKasir && (
                  <div className="space-y-3 pl-1">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="setup-kasir-user" className="block text-xs text-slate-600 mb-1">
                          Username Kasir
                        </label>
                        <input
                          id="setup-kasir-user"
                          type="text"
                          required={includeKasir}
                          minLength={3}
                          value={kasirUsername}
                          onChange={(e) => setKasirUsername(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor="setup-kasir-pass" className="block text-xs text-slate-600 mb-1">
                          Password Kasir (min 6)
                        </label>
                        <input
                          id="setup-kasir-pass"
                          type="password"
                          required={includeKasir}
                          minLength={6}
                          value={kasirPassword}
                          onChange={(e) => setKasirPassword(e.target.value)}
                          placeholder="Password kasir"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="setup-kasir-name" className="block text-xs text-slate-600 mb-1">
                          Nama Kasir
                        </label>
                        <input
                          id="setup-kasir-name"
                          type="text"
                          value={kasirFullName}
                          onChange={(e) => setKasirFullName(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        />
                      </div>
                      <div>
                        <label htmlFor="setup-kasir-branch" className="block text-xs text-slate-600 mb-1">
                          Cabang Kasir
                        </label>
                        <select
                          id="setup-kasir-branch"
                          value={kasirBranchId}
                          onChange={(e) => setKasirBranchId(e.target.value)}
                          className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
                        >
                          {selectableBranches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.code} — {b.city}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="setup-kasir-wa" className="block text-xs text-slate-600 mb-1">
                        No. WhatsApp Kasir
                      </label>
                      <input
                        id="setup-kasir-wa"
                        type="text"
                        value={kasirWhatsapp}
                        onChange={(e) => setKasirWhatsapp(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Optional First Restocker */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeRestocker}
                    onChange={(e) => setIncludeRestocker(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Sekaligus buat akun Restocker / Reseller pertama
                </label>

                {includeRestocker && (
                  <div className="space-y-3 pl-1">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="setup-restocker-user" className="block text-xs text-slate-600 mb-1">
                          Username Restocker
                        </label>
                        <input
                          id="setup-restocker-user"
                          type="text"
                          required={includeRestocker}
                          minLength={3}
                          value={restockerUsername}
                          onChange={(e) => setRestockerUsername(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor="setup-restocker-pass" className="block text-xs text-slate-600 mb-1">
                          Password (min 6)
                        </label>
                        <input
                          id="setup-restocker-pass"
                          type="password"
                          required={includeRestocker}
                          minLength={6}
                          value={restockerPassword}
                          onChange={(e) => setRestockerPassword(e.target.value)}
                          placeholder="Password restocker / reseller"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="setup-restocker-name" className="block text-xs text-slate-600 mb-1">
                          Nama Restocker
                        </label>
                        <input
                          id="setup-restocker-name"
                          type="text"
                          value={restockerFullName}
                          onChange={(e) => setRestockerFullName(e.target.value)}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                        />
                      </div>
                      <div>
                        <label htmlFor="setup-restocker-branch" className="block text-xs text-slate-600 mb-1">
                          Cabang Tugas
                        </label>
                        <select
                          id="setup-restocker-branch"
                          value={restockerBranchId}
                          onChange={(e) => setRestockerBranchId(e.target.value)}
                          className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-md bg-white"
                        >
                          {selectableBranches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.code} — {b.city}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="setup-restocker-wa" className="block text-xs text-slate-600 mb-1">
                        No. WhatsApp Restocker
                      </label>
                      <input
                        id="setup-restocker-wa"
                        type="text"
                        value={restockerWhatsapp}
                        onChange={(e) => setRestockerWhatsapp(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>

              {errorMsg && (
                <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md transition-colors"
              >
                {submitting ? 'Menyimpan...' : 'Aktifkan & Masuk Portal Admin'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label htmlFor="staff-username" className="block text-xs font-medium text-slate-700 mb-1">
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
                <label htmlFor="staff-password" className="block text-xs font-medium text-slate-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    id="staff-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan password"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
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
                Pembeli cukup masuk dengan Gmail di halaman toko tanpa perlu login staf.
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
