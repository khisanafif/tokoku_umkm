import React, { useEffect, useState } from 'react';
import { Mail, Phone, User as UserIcon, X } from 'lucide-react';

export interface CustomerProfile {
  displayName: string;
  email: string;
  whatsapp?: string;
}

const CUSTOMER_PROFILE_STORAGE_KEY = 'tokoku_customer_profile_v1';

export function loadSavedCustomerProfile(): CustomerProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CUSTOMER_PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomerProfile>;
    if (typeof parsed.email !== 'string' || !parsed.email.includes('@')) return null;
    return {
      displayName:
        typeof parsed.displayName === 'string' && parsed.displayName.trim()
          ? parsed.displayName.trim()
          : parsed.email.split('@')[0],
      email: parsed.email.trim().toLowerCase(),
      whatsapp: typeof parsed.whatsapp === 'string' ? parsed.whatsapp.trim() : undefined,
    };
  } catch {
    return null;
  }
}

export function saveCustomerProfile(profile: CustomerProfile): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOMER_PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
}

export function clearCustomerProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CUSTOMER_PROFILE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

interface CustomerLoginModalProps {
  open: boolean;
  onClose: () => void;
  onSaveProfile: (profile: CustomerProfile) => void;
  googleEnabled: boolean;
  googleBusy: boolean;
  googleError: string | null;
  onGoogleSignIn: () => void;
  storeName: string;
}

export function CustomerLoginModal({
  open,
  onClose,
  onSaveProfile,
  googleEnabled,
  googleBusy,
  googleError,
  onGoogleSignIn,
  storeName,
}: CustomerLoginModalProps) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanName = displayName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanWa = whatsapp.trim();

    if (cleanName.length < 2) {
      setFormError('Masukkan nama lengkap minimal 2 karakter.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Masukkan alamat email yang valid (contoh: nama@gmail.com).');
      return;
    }

    const profile: CustomerProfile = {
      displayName: cleanName.slice(0, 100),
      email: cleanEmail.slice(0, 160),
      whatsapp: cleanWa ? cleanWa.slice(0, 24) : undefined,
    };
    saveCustomerProfile(profile);
    onSaveProfile(profile);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-login-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 id="customer-login-title" className="text-base font-semibold text-slate-900">
              Masuk Pelanggan
            </h2>
            <p className="text-xs text-slate-500">
              Simpan riwayat pesanan &amp; isi otomatis checkout di {storeName}.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog masuk pelanggan"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label
                htmlFor="customer-login-name"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Nama Lengkap
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  id="customer-login-name"
                  type="text"
                  required
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Contoh: Siti Rahmawati"
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="customer-login-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Alamat Email (Gmail / lainnya)
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  id="customer-login-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nama@gmail.com"
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="customer-login-wa"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                No. WhatsApp <span className="text-slate-400 font-normal">(opsional)</span>
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  id="customer-login-wa"
                  type="tel"
                  autoComplete="tel"
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(e.target.value)}
                  placeholder="0812xxxxxxxx"
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            {(formError || googleError) && (
              <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {formError || googleError}
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
            >
              Masuk &amp; Lanjutkan Belanja
            </button>
          </form>

          {googleEnabled && (
            <>
              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-slate-200" />
                <span className="mx-3 text-[11px] text-slate-400 uppercase tracking-wider">
                  atau
                </span>
                <div className="flex-grow border-t border-slate-200" />
              </div>

              <button
                type="button"
                onClick={onGoogleSignIn}
                disabled={googleBusy}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg disabled:opacity-60 transition-colors"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.8-5.5 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C17.3 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z"
                  />
                </svg>
                {googleBusy ? 'Menghubungkan Google...' : 'Lanjutkan dengan Google'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
