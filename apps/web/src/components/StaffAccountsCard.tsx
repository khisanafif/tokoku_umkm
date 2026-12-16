import React, { useEffect, useMemo, useState } from 'react';
import { KeyRound, UserPlus } from 'lucide-react';
import type { BranchItem } from '@tokoku/shared/types';
import type { StaffPortalRole } from './StaffLoginModal';
import { apiUrl } from '../lib/apiClient';

interface StaffAccountPublic {
  id: string;
  username: string;
  fullName: string;
  role: StaffPortalRole;
  branchId: string;
  whatsappNumber: string;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
}

interface StaffAccountsCardProps {
  staffToken: string;
  branches: BranchItem[];
}

export function StaffAccountsCard({ staffToken, branches }: StaffAccountsCardProps) {
  const selectableBranches = useMemo(() => {
    const activeBranches = branches.filter((b) => b.isActive);
    return activeBranches.length > 0 ? activeBranches : branches;
  }, [branches]);

  const [accounts, setAccounts] = useState<StaffAccountPublic[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [role, setRole] = useState<StaffPortalRole>('KASIR');
  const [branchId, setBranchId] = useState(selectableBranches[0]?.id ?? 'br-jkt-01');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Edit / Reset Password state
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editWhatsapp, setEditWhatsapp] = useState('');
  const [editBranchId, setEditBranchId] = useState(selectableBranches[0]?.id ?? 'br-jkt-01');
  const [editPassword, setEditPassword] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  useEffect(() => {
    if (selectableBranches.length > 0 && !selectableBranches.some((b) => b.id === branchId)) {
      setBranchId(selectableBranches[0].id);
    }
    if (
      selectableBranches.length > 0 &&
      editBranchId !== 'ALL' &&
      !selectableBranches.some((b) => b.id === editBranchId)
    ) {
      setEditBranchId(selectableBranches[0].id);
    }
  }, [selectableBranches, branchId, editBranchId]);

  const loadAccounts = async () => {
    try {
      const res = await fetch(apiUrl('/api/staff/accounts'), {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Gagal memuat daftar akun staf.');
        return;
      }
      setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
    } catch {
      setErrorMsg('Gagal terhubung ke server untuk memuat akun staf.');
    }
  };

  useEffect(() => {
    void loadAccounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffToken]);

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl('/api/staff/accounts'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          username: username.trim(),
          password,
          fullName: fullName.trim(),
          role,
          branchId: role === 'ADMIN' ? 'ALL' : branchId,
          whatsappNumber: whatsappNumber.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Gagal menambah akun login staf.');
        return;
      }
      setUsername('');
      setPassword('');
      setFullName('');
      setWhatsappNumber('');
      setFeedback(
        `Akun ${data.account.role} "${data.account.username}" berhasil dibuat dan tersimpan permanen.`
      );
      await loadAccounts();
    } catch {
      setErrorMsg('Gagal menghubungi server untuk membuat akun staf.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async (acc: StaffAccountPublic) => {
    if (acc.id.startsWith('env-')) return;
    setErrorMsg(null);
    setFeedback(null);
    const nextStatus = acc.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      const res = await fetch(apiUrl(`/api/staff/accounts/${encodeURIComponent(acc.id)}`), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Gagal mengubah status akun.');
        return;
      }
      setFeedback(
        nextStatus === 'SUSPENDED'
          ? `Akun "${acc.username}" dinonaktifkan dan seluruh sesi aktifnya telah dicabut.`
          : `Akun "${acc.username}" kembali diaktifkan.`
      );
      await loadAccounts();
    } catch {
      setErrorMsg('Gagal menghubungi server.');
    }
  };

  const openEditAccount = (acc: StaffAccountPublic) => {
    setErrorMsg(null);
    setFeedback(null);
    setEditingAccountId(acc.id);
    setEditFullName(acc.fullName);
    setEditWhatsapp(acc.whatsappNumber || '');
    setEditBranchId(
      acc.role === 'ADMIN'
        ? 'ALL'
        : selectableBranches.some((b) => b.id === acc.branchId)
          ? acc.branchId
          : selectableBranches[0]?.id ?? acc.branchId
    );
    setEditPassword('');
  };

  const handleSaveEditAccount = async (e: React.FormEvent, acc: StaffAccountPublic) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    if (editPassword && editPassword.length < 6) {
      setErrorMsg('Reset Password minimal 6 karakter.');
      return;
    }
    setEditBusy(true);
    try {
      const payload: Record<string, string> = {
        fullName: editFullName.trim(),
        whatsappNumber: editWhatsapp.trim(),
      };
      if (acc.role !== 'ADMIN' && editBranchId) {
        payload.branchId = editBranchId;
      }
      if (editPassword) {
        payload.password = editPassword;
      }
      const res = await fetch(apiUrl(`/api/staff/accounts/${encodeURIComponent(acc.id)}`), {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Gagal memperbarui akun staf.');
        return;
      }
      setEditingAccountId(null);
      setEditPassword('');
      setFeedback(
        editPassword
          ? `Akun "${acc.username}" diperbarui dan password berhasil direset (semua sesi lama dicabut).`
          : `Data akun "${acc.username}" berhasil diperbarui.`
      );
      await loadAccounts();
    } catch {
      setErrorMsg('Gagal menghubungi server untuk memperbarui akun.');
    } finally {
      setEditBusy(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
      <div className="flex items-center gap-2">
        <KeyRound className="w-4 h-4 text-teal-700" />
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Akun Login Staf &amp; Mitra (Admin, Kasir, Restocker &amp; Reseller)
          </h2>
          <p className="text-xs text-slate-500">
            Kelola username, password, WhatsApp, dan penugasan cabang: <strong>Restocker</strong> = petugas tambah stok gudang, <strong>Reseller</strong> = penjual / mitra dropship.
          </p>
        </div>
      </div>

      <form onSubmit={handleCreateAccount} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end">
        <div>
          <label htmlFor="new-stf-user" className="block text-xs font-medium text-slate-700 mb-1">
            Username
          </label>
          <input
            id="new-stf-user"
            type="text"
            required
            minLength={3}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="kasir_jkt / stok_01 / reseller_ani"
            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
          />
        </div>
        <div>
          <label htmlFor="new-stf-pass" className="block text-xs font-medium text-slate-700 mb-1">
            Password (min 6)
          </label>
          <input
            id="new-stf-pass"
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label htmlFor="new-stf-name" className="block text-xs font-medium text-slate-700 mb-1">
            Nama Lengkap
          </label>
          <input
            id="new-stf-name"
            type="text"
            required
            minLength={2}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Raka Wijaya"
            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md"
          />
        </div>
        <div>
          <label htmlFor="new-stf-wa" className="block text-xs font-medium text-slate-700 mb-1">
            No. WhatsApp
          </label>
          <input
            id="new-stf-wa"
            type="text"
            value={whatsappNumber}
            onChange={(e) => setWhatsappNumber(e.target.value)}
            placeholder="62812..."
            className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-md font-mono"
          />
        </div>
        <div>
          <label htmlFor="new-stf-role" className="block text-xs font-medium text-slate-700 mb-1">
            Peran
          </label>
          <select
            id="new-stf-role"
            value={role}
            onChange={(e) => setRole(e.target.value as StaffPortalRole)}
            className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white"
          >
            <option value="KASIR">Kasir (POS)</option>
            <option value="RESTOCKER">Restocker (Petugas Stok)</option>
            <option value="RESELLER">Reseller (Penjual / Dropship)</option>
            <option value="ADMIN">Admin (Pemilik)</option>
          </select>
        </div>
        <div>
          <label htmlFor="new-stf-branch" className="block text-xs font-medium text-slate-700 mb-1">
            Cabang Tugas
          </label>
          <select
            id="new-stf-branch"
            value={branchId}
            disabled={role === 'ADMIN'}
            onChange={(e) => setBranchId(e.target.value)}
            className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
          >
            {selectableBranches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} — {b.city}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md whitespace-nowrap"
        >
          <UserPlus className="w-3.5 h-3.5" />
          Buat Akun
        </button>
      </form>

      {feedback && (
        <div className="text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded-md px-3 py-2">
          {feedback}
        </div>
      )}
      {errorMsg && (
        <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3 py-2">
          {errorMsg}
        </div>
      )}

      {accounts.length > 0 && (
        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Username</th>
                <th className="text-left px-3 py-2 font-medium">Nama</th>
                <th className="text-left px-3 py-2 font-medium">Peran</th>
                <th className="text-left px-3 py-2 font-medium">WhatsApp</th>
                <th className="text-left px-3 py-2 font-medium">Cabang</th>
                <th className="text-left px-3 py-2 font-medium">Status</th>
                <th className="text-right px-3 py-2 font-medium">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((acc) => {
                const br = branches.find((b) => b.id === acc.branchId);
                const isEditing = editingAccountId === acc.id;
                return (
                  <React.Fragment key={acc.id}>
                    <tr>
                      <td className="px-3 py-2 font-mono font-medium text-slate-900">{acc.username}</td>
                      <td className="px-3 py-2 text-slate-700">{acc.fullName}</td>
                      <td className="px-3 py-2 font-mono">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            acc.role === 'ADMIN'
                              ? 'bg-teal-50 text-teal-800'
                              : acc.role === 'KASIR'
                                ? 'bg-sky-50 text-sky-800'
                                : acc.role === 'RESTOCKER'
                                  ? 'bg-amber-50 text-amber-900'
                                  : 'bg-indigo-50 text-indigo-800'
                          }`}
                        >
                          {acc.role === 'RESTOCKER'
                            ? 'RESTOCKER (STOK)'
                            : acc.role === 'RESELLER'
                              ? 'RESELLER (PENJUAL)'
                              : acc.role}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-600">{acc.whatsappNumber || '—'}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {acc.role === 'ADMIN' ? 'Semua Cabang' : br ? `${br.code} — ${br.city}` : acc.branchId}
                      </td>
                      <td className="px-3 py-2 font-medium text-slate-700">{acc.status}</td>
                      <td className="px-3 py-2 text-right">
                        {!acc.id.startsWith('env-') && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                isEditing ? setEditingAccountId(null) : openEditAccount(acc)
                              }
                              className="px-2.5 py-1 text-[11px] font-medium border border-teal-300 rounded hover:bg-teal-50 text-teal-800"
                            >
                              {isEditing ? 'Tutup' : 'Edit / Reset'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleStatus(acc)}
                              className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 rounded hover:bg-slate-100 text-slate-700"
                            >
                              {acc.status === 'ACTIVE' ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                    {isEditing && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={7} className="px-3 py-3">
                          <form
                            onSubmit={(e) => void handleSaveEditAccount(e, acc)}
                            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end"
                          >
                            <div>
                              <label
                                htmlFor={`edit-name-${acc.id}`}
                                className="block text-[11px] font-medium text-slate-700 mb-1"
                              >
                                Nama Lengkap
                              </label>
                              <input
                                id={`edit-name-${acc.id}`}
                                type="text"
                                required
                                minLength={2}
                                value={editFullName}
                                onChange={(e) => setEditFullName(e.target.value)}
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`edit-wa-${acc.id}`}
                                className="block text-[11px] font-medium text-slate-700 mb-1"
                              >
                                No. WhatsApp
                              </label>
                              <input
                                id={`edit-wa-${acc.id}`}
                                type="text"
                                value={editWhatsapp}
                                onChange={(e) => setEditWhatsapp(e.target.value)}
                                placeholder="62812..."
                                className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={`edit-branch-${acc.id}`}
                                className="block text-[11px] font-medium text-slate-700 mb-1"
                              >
                                Cabang Tugas
                              </label>
                              <select
                                id={`edit-branch-${acc.id}`}
                                value={editBranchId}
                                disabled={acc.role === 'ADMIN'}
                                onChange={(e) => setEditBranchId(e.target.value)}
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
                              >
                                {acc.role === 'ADMIN' ? (
                                  <option value="ALL">Semua Cabang</option>
                                ) : (
                                  selectableBranches.map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.code} — {b.city}
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                            <div>
                              <label
                                htmlFor={`edit-pass-${acc.id}`}
                                className="block text-[11px] font-medium text-slate-700 mb-1"
                              >
                                Reset Password (opsional, min 6)
                              </label>
                              <input
                                id={`edit-pass-${acc.id}`}
                                type="password"
                                minLength={6}
                                value={editPassword}
                                onChange={(e) => setEditPassword(e.target.value)}
                                placeholder="Kosongkan jika tetap"
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                              />
                            </div>
                            <div className="flex items-center gap-1.5 justify-end">
                              <button
                                type="button"
                                onClick={() => setEditingAccountId(null)}
                                className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-100"
                              >
                                Batal
                              </button>
                              <button
                                type="submit"
                                disabled={editBusy}
                                className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md"
                              >
                                {editBusy ? 'Menyimpan...' : 'Simpan'}
                              </button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
