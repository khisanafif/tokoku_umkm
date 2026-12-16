/**
 * Dexie.js IndexedDB Database for Offline-First POS Queue
 * Stores POS transactions locally when branch internet drops and syncs on reconnect.
 */
import Dexie, { type Table } from 'dexie';
import type { OrderItemRecord } from '@tokoku/shared/types';
import type { PriceTierType } from '@tokoku/shared/enums';

export interface OfflinePosQueueRecord {
  localId?: number;
  offlineClientTxId: string;
  branchId: string;
  priceTier?: PriceTierType;
  voucherCode?: string;
  manualDiscountTotal?: string;
  payload: OrderItemRecord;
  synced: number; // 0 = pending, 1 = synced
  queuedAt: string;
  syncedAt?: string;
}

class NiagaOmniPosDB extends Dexie {
  offlineQueue!: Table<OfflinePosQueueRecord, number>;

  constructor() {
    super('NiagaOmniOfflinePOS');
    this.version(1).stores({
      offlineQueue: '++localId, offlineClientTxId, branchId, synced, queuedAt',
    });
  }
}

export const posDb = new NiagaOmniPosDB();
