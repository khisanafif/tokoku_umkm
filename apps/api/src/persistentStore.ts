import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SEED_AUDIT_LOGS,
  SEED_BRANCHES,
  SEED_BRANCH_STOCKS,
  SEED_INQUIRIES,
  SEED_JOURNALS,
  SEED_ORDERS,
  SEED_POS_SHIFTS,
  SEED_STOCK_MOVEMENTS,
  SEED_TEMPLATES,
  SEED_VARIANTS,
} from '@tokoku/shared/seed';
import { DEFAULT_STORE_SETTINGS } from '@tokoku/shared/engine';
import type {
  AuditLogItem,
  BranchItem,
  BranchStockItem,
  CustomerRecord,
  JournalEntryItem,
  MessageTemplateItem,
  OrderItemRecord,
  PosShiftItem,
  ProductVariantItem,
  StockInquiryItem,
  StockMovementItem,
  StoreSettings,
  VoucherItem,
} from '@tokoku/shared/types';
import type { StaffAccountRecord } from './staffAuth';
import { hasDatabaseUrl } from './storage/prismaClient';
import { PostgresStoreDriver } from './storage/postgresDriver';

export type StorageDriverName = 'postgres-prisma' | 'file-json' | 'ephemeral-tmp-warning';

export interface PersistedDatabaseState {
  schemaVersion: number;
  storeSettings: StoreSettings;
  staffClaimed: boolean;
  staffAccounts: StaffAccountRecord[];
  revokedTokens: string[];
  branches: BranchItem[];
  variants: ProductVariantItem[];
  stocks: BranchStockItem[];
  movements: StockMovementItem[];
  orders: OrderItemRecord[];
  shifts: PosShiftItem[];
  journals: JournalEntryItem[];
  templates: MessageTemplateItem[];
  inquiries: StockInquiryItem[];
  auditLogs: AuditLogItem[];
  vouchers: VoucherItem[];
  customers: CustomerRecord[];
  syncedOfflineTxIds: string[];
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

export function createInitialDatabaseState(): PersistedDatabaseState {
  return {
    schemaVersion: 3,
    storeSettings: deepClone(DEFAULT_STORE_SETTINGS),
    staffClaimed: false,
    staffAccounts: [],
    revokedTokens: [],
    branches: deepClone(SEED_BRANCHES),
    variants: deepClone(SEED_VARIANTS).map((v) => ({
      ...v,
      isActive: v.isActive ?? true,
    })),
    stocks: deepClone(SEED_BRANCH_STOCKS),
    movements: deepClone(SEED_STOCK_MOVEMENTS),
    orders: deepClone(SEED_ORDERS),
    shifts: deepClone(SEED_POS_SHIFTS),
    journals: deepClone(SEED_JOURNALS),
    templates: deepClone(SEED_TEMPLATES),
    inquiries: deepClone(SEED_INQUIRIES),
    auditLogs: deepClone(SEED_AUDIT_LOGS),
    vouchers: [],
    customers: [],
    syncedOfflineTxIds: [],
  };
}

export function normalizePersistedState(
  parsed: Partial<PersistedDatabaseState>
): PersistedDatabaseState {
  const defaults = createInitialDatabaseState();
  return {
    schemaVersion: parsed.schemaVersion ?? defaults.schemaVersion,
    storeSettings: {
      ...defaults.storeSettings,
      ...(parsed.storeSettings ?? {}),
      enabledPaymentMethods: {
        ...defaults.storeSettings.enabledPaymentMethods,
        ...(parsed.storeSettings?.enabledPaymentMethods ?? {}),
      },
      enabledPriceTiers: {
        ...defaults.storeSettings.enabledPriceTiers,
        ...(parsed.storeSettings?.enabledPriceTiers ?? {}),
      },
    },
    staffClaimed: Boolean(parsed.staffClaimed),
    staffAccounts: Array.isArray(parsed.staffAccounts) ? parsed.staffAccounts : [],
    revokedTokens: Array.isArray(parsed.revokedTokens) ? parsed.revokedTokens.slice(-500) : [],
    branches: Array.isArray(parsed.branches) ? parsed.branches : defaults.branches,
    variants: Array.isArray(parsed.variants)
      ? parsed.variants.map((v) => ({ ...v, isActive: v.isActive ?? true }))
      : defaults.variants,
    stocks: Array.isArray(parsed.stocks) ? parsed.stocks : defaults.stocks,
    movements: Array.isArray(parsed.movements) ? parsed.movements : defaults.movements,
    orders: Array.isArray(parsed.orders) ? parsed.orders : defaults.orders,
    shifts: Array.isArray(parsed.shifts) ? parsed.shifts : defaults.shifts,
    journals: Array.isArray(parsed.journals) ? parsed.journals : defaults.journals,
    templates: Array.isArray(parsed.templates) ? parsed.templates : defaults.templates,
    inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : defaults.inquiries,
    auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : defaults.auditLogs,
    vouchers: Array.isArray(parsed.vouchers) ? parsed.vouchers : [],
    customers: Array.isArray(parsed.customers) ? parsed.customers : [],
    syncedOfflineTxIds: Array.isArray(parsed.syncedOfflineTxIds)
      ? parsed.syncedOfflineTxIds
      : [],
  };
}

export class PersistentStore {
  private readonly filePath: string;
  private readonly driverName: StorageDriverName;
  private readonly pgDriver: PostgresStoreDriver<PersistedDatabaseState> | null;
  private state: PersistedDatabaseState;
  private pendingPgFlush: Promise<void> | null = null;
  private activeLockedPgDraft: PersistedDatabaseState | null = null;

  constructor(customFilePath?: string, env: NodeJS.ProcessEnv = process.env) {
    const usePostgres = !customFilePath && hasDatabaseUrl(env);

    if (usePostgres) {
      this.driverName = 'postgres-prisma';
      this.filePath = 'postgresql://store_state#1';
      this.pgDriver = new PostgresStoreDriver(createInitialDatabaseState, normalizePersistedState);
      this.state = createInitialDatabaseState();
    } else if (customFilePath) {
      this.driverName = 'file-json';
      this.filePath = path.resolve(customFilePath);
      this.pgDriver = null;
      this.state = this.loadOrSeedFromFile();
    } else if (env.VERCEL === '1') {
      this.driverName = 'ephemeral-tmp-warning';
      this.filePath = '/tmp/niagaomni-store.json';
      this.pgDriver = null;
      this.state = this.loadOrSeedFromFile();
      console.warn(
        '[Tokoku][WARNING] Running on Vercel without DATABASE_URL! Falling back to ephemeral /tmp JSON. Connect Neon Postgres / Supabase in Vercel Storage to persist data.'
      );
    } else {
      this.driverName = 'file-json';
      const defaultDir = path.resolve(process.cwd(), 'data');
      this.filePath = path.join(defaultDir, 'store.json');
      this.pgDriver = null;
      this.state = this.loadOrSeedFromFile();
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  getStorageDriverName(): StorageDriverName {
    return this.driverName;
  }

  isDurable(): boolean {
    return this.driverName !== 'ephemeral-tmp-warning';
  }

  /**
   * Synchronizes in-memory snapshot from PostgreSQL before serving a serverless request.
   * No-op for local file-json driver.
   */
  async syncFromDriver(): Promise<void> {
    if (this.pendingPgFlush) {
      await this.pendingPgFlush;
    }
    if (this.pgDriver) {
      this.state = await this.pgDriver.load();
    }
  }

  /**
   * Waits for any queued async PostgreSQL flush to complete before ending a serverless HTTP response.
   */
  async flushPending(): Promise<void> {
    if (this.pendingPgFlush) {
      await this.pendingPgFlush;
    }
  }

  private loadOrSeedFromFile(): PersistedDatabaseState {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedDatabaseState>;
        return normalizePersistedState(parsed);
      }
    } catch (err) {
      console.error('Failed to read store.json; re-seeding clean store:', err);
    }

    const seeded = createInitialDatabaseState();
    this.persistAtomicallyToFile(seeded);
    return seeded;
  }

  private persistAtomicallyToFile(nextState: PersistedDatabaseState): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpName = `${path.basename(this.filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    const payload = JSON.stringify(nextState, null, 2);
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  /**
   * Returns a read-only snapshot of the current persisted database state.
   */
  getSnapshot(): PersistedDatabaseState {
    return deepClone(this.state);
  }

  /**
   * Executes a synchronous transactional mutation (local file / tests) and schedules
   * PostgreSQL row-locked commit when Postgres driver is active.
   * When already running inside `runAtomic()`, mutates the locked Postgres draft directly
   * with zero lost writes or duplicate IDs across concurrent Vercel instances.
   */
  transaction<T>(mutator: (draft: PersistedDatabaseState) => T): T {
    if (this.activeLockedPgDraft) {
      const draftCopy = deepClone(this.activeLockedPgDraft);
      const result = mutator(draftCopy);
      Object.assign(this.activeLockedPgDraft, draftCopy);
      this.state = deepClone(this.activeLockedPgDraft);
      return result;
    }

    const draft = deepClone(this.state);
    const result = mutator(draft);
    if (this.pgDriver) {
      const committedSnapshot = deepClone(draft);
      this.state = committedSnapshot;
      const driver = this.pgDriver;
      const previousFlush = this.pendingPgFlush ?? Promise.resolve();
      const nextFlush = previousFlush
        .catch(() => undefined)
        .then(() =>
          driver.runAtomicTransaction((pgDraft) => {
            Object.assign(pgDraft, deepClone(committedSnapshot));
            return true;
          })
        )
        .then(({ state }) => {
          this.state = state;
        })
        .finally(() => {
          if (this.pendingPgFlush === nextFlush) {
            this.pendingPgFlush = null;
          }
        });
      this.pendingPgFlush = nextFlush;
    } else {
      this.persistAtomicallyToFile(draft);
      this.state = draft;
    }
    return result;
  }

  /**
   * Runs a callback inside a true PostgreSQL `SELECT ... FOR UPDATE` row lock so all
   * nested `this.transaction(...)` calls operate atomically against the latest DB state.
   * Falls back seamlessly to synchronous execution on local file-json driver.
   */
  async runAtomic<T>(fn: () => T): Promise<T> {
    if (!this.pgDriver) {
      return fn();
    }
    if (this.pendingPgFlush) {
      await this.pendingPgFlush;
    }
    const { state, result } = await this.pgDriver.runAtomicTransaction((pgDraft) => {
      this.activeLockedPgDraft = pgDraft;
      this.state = deepClone(pgDraft);
      try {
        return fn();
      } finally {
        this.activeLockedPgDraft = null;
      }
    });
    this.state = state;
    return result;
  }

  /**
   * Executes a true ACID PostgreSQL row-locked transaction (`SELECT ... FOR UPDATE`)
   * when DATABASE_URL is configured, or atomic file write locally.
   */
  async runTransaction<T>(mutator: (draft: PersistedDatabaseState) => T): Promise<T> {
    if (this.pgDriver) {
      if (this.pendingPgFlush) {
        await this.pendingPgFlush;
      }
      const { state, result } = await this.pgDriver.runAtomicTransaction(mutator);
      this.state = state;
      return result;
    }
    return this.transaction(mutator);
  }
}
