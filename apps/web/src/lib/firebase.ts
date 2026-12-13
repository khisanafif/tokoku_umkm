import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import firebaseConfigJson from '../../firebase-applet-config.json';
import type {
  AuditLogItem,
  BranchItem,
  JournalEntryItem,
  MessageTemplateItem,
  OrderItemRecord,
  StockMovementItem,
} from '@tokoku/shared/types';

function resolveEnv(key: string): string {
  const val = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

const customApiKey = resolveEnv('VITE_FIREBASE_API_KEY');
const customAuthDomain = resolveEnv('VITE_FIREBASE_AUTH_DOMAIN');

/**
 * True only when the store owner explicitly configures their own Firebase project
 * via VITE_FIREBASE_API_KEY & VITE_FIREBASE_AUTH_DOMAIN (prevents auth/unauthorized-domain
 * errors from the bundled sandbox applet config on custom Vercel domains).
 */
export function isCustomFirebaseGoogleEnabled(): boolean {
  return customApiKey.length > 0 && customAuthDomain.length > 0;
}

const effectiveFirebaseConfig = isCustomFirebaseGoogleEnabled()
  ? {
      apiKey: customApiKey,
      authDomain: customAuthDomain,
      projectId: resolveEnv('VITE_FIREBASE_PROJECT_ID') || firebaseConfigJson.projectId,
      appId: resolveEnv('VITE_FIREBASE_APP_ID') || firebaseConfigJson.appId,
      storageBucket: resolveEnv('VITE_FIREBASE_STORAGE_BUCKET') || firebaseConfigJson.storageBucket,
      messagingSenderId:
        resolveEnv('VITE_FIREBASE_MESSAGING_SENDER_ID') || firebaseConfigJson.messagingSenderId,
      firestoreDatabaseId: resolveEnv('VITE_FIREBASE_DATABASE_ID') || '(default)',
    }
  : firebaseConfigJson;

// Single shared Firebase App instance
const app = initializeApp(effectiveFirebaseConfig);
export const db = getFirestore(app, effectiveFirebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/forms.body',
  'https://www.googleapis.com/auth/forms.responses.readonly',
];

// Customer Gmail Login provider (identity only — never asks shoppers for Sheets/Drive/Forms scopes)
const customerProvider = new GoogleAuthProvider();
customerProvider.setCustomParameters({ prompt: 'select_account' });

// Admin Google Workspace provider (Sheets, Drive, Forms scopes strictly for Admin portal)
const workspaceProvider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  workspaceProvider.addScope(scope);
}
workspaceProvider.setCustomParameters({ prompt: 'select_account' });

// Strict in-memory caching for OAuth access token (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Only run Firestore startup connectivity check when custom Firebase project is configured
async function testConnection() {
  if (!isCustomFirebaseGoogleEnabled()) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

function formatFirebaseAuthError(err: unknown): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  if (code === 'auth/unauthorized-domain') {
    return new Error(
      'Domain ini belum terdaftar di Firebase Authorized Domains. Gunakan login Email/Nama pelanggan atau daftarkan domain ini di Firebase Console.'
    );
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new Error('Login Google dibatalkan.');
  }
  if (code === 'auth/popup-blocked') {
    return new Error('Popup login diblokir oleh browser. Izinkan popup atau gunakan login Email/Nama.');
  }
  return err instanceof Error ? err : new Error('Gagal masuk dengan akun Google.');
}

export function initAuthListener(
  onUpdate: (state: { user: User | null; accessToken: string | null; ready: boolean }) => void
) {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedAccessToken = null;
      onUpdate({ user: null, accessToken: null, ready: true });
      return;
    }
    if (!isSigningIn) {
      onUpdate({ user, accessToken: cachedAccessToken, ready: true });
    }
  });
}

/**
 * Customer Gmail Sign-In via Firebase Auth (no Workspace permissions requested).
 */
export async function googleSignInCustomer(): Promise<{ user: User }> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, customerProvider);
    // Best-effort Firestore profile sync; never block storefront login (Neon Postgres is primary)
    try {
      await upsertUserProfile(result.user);
    } catch {
      // ignore Firestore permission/offline errors
    }
    return { user: result.user };
  } catch (err) {
    throw formatFirebaseAuthError(err);
  } finally {
    isSigningIn = false;
  }
}

/**
 * Admin Google Workspace Sign-In (requests Sheets, Drive, and Forms OAuth scopes).
 */
export async function googleSignInWithWorkspace(): Promise<{
  user: User;
  accessToken: string | null;
}> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, workspaceProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken ?? null;
    try {
      await upsertUserProfile(result.user);
    } catch {
      // ignore Firestore permission/offline errors
    }
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err) {
    throw formatFirebaseAuthError(err);
  } finally {
    isSigningIn = false;
  }
}

export function getAccessToken(): string | null {
  return cachedAccessToken;
}

export async function signOutUser(): Promise<void> {
  await auth.signOut();
  cachedAccessToken = null;
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
  return cleaned || `id-${Date.now()}`;
}

export async function upsertUserProfile(user: User, activeBranchId?: string): Promise<void> {
  const path = `users/${user.uid}`;
  try {
    const payload: Record<string, unknown> = {
      uid: user.uid,
      displayName: (user.displayName || 'Pengguna NiagaOmni').slice(0, 120),
      email: (user.email || 'user@example.com').slice(0, 160),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (activeBranchId) {
      payload.activeBranchId = sanitizeId(activeBranchId);
    }
    await setDoc(doc(db, 'users', user.uid), payload, { merge: false });
  } catch (err) {
    // If document already exists, fall back to safe field-restricted update
    try {
      const updatePayload: Record<string, unknown> = {
        displayName: (user.displayName || 'Pengguna NiagaOmni').slice(0, 120),
        updatedAt: serverTimestamp(),
      };
      if (activeBranchId) {
        updatePayload.activeBranchId = sanitizeId(activeBranchId);
      }
      await setDoc(doc(db, 'users', user.uid), updatePayload, { merge: true });
    } catch (innerErr) {
      handleFirestoreError(innerErr ?? err, OperationType.WRITE, path);
    }
  }
}

export async function persistBranchToFirestore(branch: BranchItem): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(branch.id);
  const path = `branches/${docId}`;
  try {
    await setDoc(doc(db, 'branches', docId), {
      ownerId: user.uid,
      code: branch.code.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32) || 'BR01',
      name: branch.name.slice(0, 120),
      city: branch.city.slice(0, 80),
      address: branch.address.slice(0, 300),
      phone: branch.phone.slice(0, 32),
      latitude: Number(branch.latitude) || -6.2,
      longitude: Number(branch.longitude) || 106.8,
      valuationMethod: branch.valuationMethod,
      googleSheetTabName: branch.googleSheetTabName.slice(0, 80),
      isActive: Boolean(branch.isActive),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function persistOrderToFirestore(order: OrderItemRecord): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(order.id);
  const path = `orders/${docId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: user.uid,
      orderCode: order.orderCode.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 48),
      branchId: sanitizeId(order.branchId),
      channel: order.channel,
      orderType: order.orderType,
      status: order.status,
      customerName: order.customerName.slice(0, 120),
      grandTotal: order.grandTotal,
      paidAmount: order.paidAmount,
      remainingBalance: order.remainingBalance,
      totalCogs: order.totalCogs,
      itemCount: Math.max(1, order.items.reduce((acc, i) => acc + i.qty, 0)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (order.awbNumber) {
      payload.awbNumber = order.awbNumber.slice(0, 64);
    }
    await setDoc(doc(db, 'orders', docId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function persistJournalToFirestore(journal: JournalEntryItem): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(journal.id);
  const path = `journalEntries/${docId}`;
  try {
    await setDoc(doc(db, 'journalEntries', docId), {
      ownerId: user.uid,
      journalNumber: journal.journalNumber.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 48),
      branchId: sanitizeId(journal.branchId),
      description: journal.description.slice(0, 255),
      referenceType: journal.referenceType.slice(0, 48),
      referenceId: journal.referenceId.slice(0, 64),
      status: journal.status,
      totalDebit: journal.totalDebit,
      totalCredit: journal.totalCredit,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function persistStockMovementToFirestore(mv: StockMovementItem): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(mv.id);
  const path = `stockMovements/${docId}`;
  try {
    await setDoc(doc(db, 'stockMovements', docId), {
      ownerId: user.uid,
      branchId: sanitizeId(mv.branchId),
      sku: mv.sku.slice(0, 64),
      movementType: mv.movementType.slice(0, 48),
      qtyDelta: Math.trunc(mv.qtyDelta),
      qtyAfter: Math.max(0, Math.trunc(mv.qtyAfter)),
      unitCost: mv.unitCost,
      notes: mv.notes.slice(0, 300),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function persistTemplateToFirestore(tpl: MessageTemplateItem): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(tpl.id);
  const path = `messageTemplates/${docId}`;
  try {
    await setDoc(doc(db, 'messageTemplates', docId), {
      ownerId: user.uid,
      code: tpl.code.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 64),
      name: tpl.name.slice(0, 120),
      bodyTemplate: tpl.bodyTemplate.slice(0, 4000),
      isActive: Boolean(tpl.isActive),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function persistAuditLogToFirestore(log: AuditLogItem): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const docId = sanitizeId(log.id);
  const path = `auditLogs/${docId}`;
  try {
    await setDoc(doc(db, 'auditLogs', docId), {
      ownerId: user.uid,
      branchId: sanitizeId(log.branchId),
      actorEmail: (user.email || 'admin@niagaomni.id').slice(0, 160),
      action: log.action.slice(0, 100),
      entityType: log.entityType.slice(0, 64),
      entityId: log.entityId.slice(0, 64),
      summary: log.summary.slice(0, 500),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function loadPersistedCounts(uid: string): Promise<{
  branches: number;
  orders: number;
  journals: number;
  auditLogs: number;
}> {
  const safeCount = async (colName: string) => {
    try {
      const q = query(collection(db, colName), where('ownerId', '==', uid), limit(50));
      const snap = await getDocs(q);
      return snap.size;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    }
  };
  const [branches, orders, journals, auditLogs] = await Promise.all([
    safeCount('branches'),
    safeCount('orders'),
    safeCount('journalEntries'),
    safeCount('auditLogs'),
  ]);
  return { branches, orders, journals, auditLogs };
}
