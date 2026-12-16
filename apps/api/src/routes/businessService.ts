import {
  AccountType,
  JournalStatus,
  OrderStatus,
  OrderType,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  SalesChannel,
  UserRole,
  ValuationMethod,
} from '@tokoku/shared/enums';
import {
  decAdd,
  decCompare,
  decMulInt,
  decPercent,
  decSub,
  decSum,
  type DecimalStr,
} from '@tokoku/shared/decimal';
import {
  calculateFifoCogs,
  calculateGatewayFee,
  calculateOptionalTax,
  calculateUmkmShippingFee,
  calculateVoucherDiscount,
  calculateWeightedAverageCost,
  canTransitionOrderStatus,
  createReversalJournal,
  filterOrdersForCustomer,
  generateDoubleEntryJournalForOrder,
  generateInventoryAdjustmentJournal,
  generatePaymentSettlementJournal,
  generatePreorderFulfillmentJournal,
  generateShiftCashMovementJournal,
  isPaymentMethodEnabled,
  normalizeWhatsappDigits,
  resolveEffectivePoPolicy,
  resolveUnitPrice,
} from '@tokoku/shared/engine';
import { generateInternalStoreBarcode } from '@tokoku/shared/barcode';
import type {
  AuditLogItem,
  BranchItem,
  BranchStockItem,
  CustomerRecord,
  DeliveryMethod,
  JournalEntryItem,
  MessageTemplateItem,
  OrderItemRecord,
  OrderLineItem,
  PaymentSplit,
  PoPaymentPolicy,
  PosShiftCashMovement,
  PosShiftItem,
  ProductVariantItem,
  StockInquiryItem,
  StockMovementItem,
  StoreSettings,
  VoucherDiscountType,
  VoucherItem,
} from '@tokoku/shared/types';
import type { PersistedDatabaseState, PersistentStore } from '../persistentStore';
import type { StaffSessionInfo } from '../staffAuth';

let monotonicSeq = 0;
function uniqueSuffix(): string {
  monotonicSeq = (monotonicSeq + 1) % 10000;
  const rand = Math.floor(100 + Math.random() * 899);
  return `${Date.now().toString().slice(-6)}${String(monotonicSeq).padStart(2, '0')}${rand}`;
}

function isPreorderClosed(closesAt?: string, now: Date = new Date()): boolean {
  if (!closesAt?.trim()) return false;
  const trimmed = closesAt.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const endOfDay = new Date(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
      23,
      59,
      59,
      999
    );
    return !Number.isNaN(endOfDay.getTime()) && now.getTime() > endOfDay.getTime();
  }
  const parsed = Date.parse(trimmed);
  return !Number.isNaN(parsed) && now.getTime() > parsed;
}

function isValidIsoOrDateString(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return true;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const y = Number(dateOnly[1]);
    const m = Number(dateOnly[2]);
    const d = Number(dateOnly[3]);
    const check = new Date(y, m - 1, d);
    return check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d;
  }
  return !Number.isNaN(Date.parse(trimmed));
}

function recomputeShiftExpectedCash(shift: PosShiftItem): DecimalStr {
  let expected = decAdd(shift.openingCash, shift.totalCashSales);
  for (const mv of shift.cashMovements ?? []) {
    if (mv.type === 'CASH_IN') {
      expected = decAdd(expected, mv.amount);
    } else {
      expected = decSub(expected, mv.amount);
    }
  }
  return expected;
}

function consumeStockCost(
  branch: BranchItem,
  stock: BranchStockItem,
  qty: number
): { totalCogs: DecimalStr; unitCogsAverage: DecimalStr; updatedBatches: BranchStockItem['fifoBatches'] } {
  const fifo = calculateFifoCogs(stock.fifoBatches, qty, stock.weightedAvgCost);
  if (branch.valuationMethod === ValuationMethod.WEIGHTED_AVERAGE) {
    const unitCost = decCompare(stock.weightedAvgCost, '0.00') > 0 ? stock.weightedAvgCost : fifo.unitCogsAverage;
    return {
      totalCogs: decMulInt(unitCost, qty),
      unitCogsAverage: unitCost,
      updatedBatches: fifo.updatedBatches,
    };
  }
  return fifo;
}

function findMatchingCustomer(
  customers: CustomerRecord[],
  whatsapp?: string,
  email?: string
): CustomerRecord | undefined {
  const normWa = whatsapp ? normalizeWhatsappDigits(whatsapp) : '';
  const normEmail = email?.trim().toLowerCase() || '';
  return customers.find((c) => {
    const cWa = normalizeWhatsappDigits(c.whatsapp || '');
    if (normWa.length >= 6 && cWa === normWa) return true;
    if (normEmail && c.email?.trim().toLowerCase() === normEmail) return true;
    return false;
  });
}

function upsertCustomerFromOrderDraft(
  draft: PersistedDatabaseState,
  order: OrderItemRecord
): void {
  const normWa = normalizeWhatsappDigits(order.customerWhatsapp || '');
  const normEmail = order.customerEmail?.trim().toLowerCase() || '';
  const cleanName = order.customerName.trim();
  if (normWa.length < 6 && !normEmail) return;
  if (!cleanName || cleanName.toLowerCase() === 'pelanggan walk-in') return;

  const existing = findMatchingCustomer(draft.customers, order.customerWhatsapp, order.customerEmail);
  if (existing) {
    existing.name = cleanName;
    if (normWa.length >= 6 && !existing.whatsapp) existing.whatsapp = normWa;
    if (normEmail && !existing.email) existing.email = normEmail;
    existing.orderCount += 1;
    existing.totalSpent = decAdd(existing.totalSpent, order.grandTotal);
    existing.lastOrderAt = order.createdAt;
  } else {
    draft.customers.unshift({
      id: `cust-${uniqueSuffix()}`,
      name: cleanName,
      whatsapp: normWa || order.customerWhatsapp.trim(),
      email: normEmail || undefined,
      tier: PriceTierType.RETAIL,
      notes: '',
      orderCount: 1,
      totalSpent: order.grandTotal,
      lastOrderAt: order.createdAt,
      createdAt: order.createdAt,
    });
  }
}

export interface CheckoutInput {
  idempotencyKey?: string;
  branchId: string;
  channel?: SalesChannel;
  customerName: string;
  customerEmail?: string;
  customerWhatsapp: string;
  shippingAddress: string;
  buyerNote?: string;
  deliveryMethod: DeliveryMethod;
  distanceKm?: number;
  manualShippingCost?: DecimalStr;
  shippingNote?: string;
  discountTotal?: DecimalStr;
  voucherCode?: string;
  paymentMethod: PaymentMethod;
  preorderPaymentOption?: PreOrderPaymentOption;
  markPaidImmediately?: boolean;
  items: Array<{
    variantId: string;
    qty: number;
    tierType: PriceTierType;
  }>;
}

export interface PosTransactionInput {
  branchId: string;
  posShiftId?: string;
  offlineClientTxId?: string;
  customerName?: string;
  customerWhatsapp?: string;
  shippingAddress?: string;
  buyerNote?: string;
  deliveryMethod?: DeliveryMethod;
  distanceKm?: number;
  manualShippingCost?: DecimalStr;
  shippingNote?: string;
  discountTotal?: DecimalStr;
  voucherCode?: string;
  items: Array<{
    variantId: string;
    qty: number;
    tierType?: PriceTierType;
  }>;
  payments: Array<{
    method: PaymentMethod;
    amount: DecimalStr;
    idempotencyKey?: string;
  }>;
  createdAt?: string;
}

function appendAuditDraft(
  draft: PersistedDatabaseState,
  actor: { name: string; role: UserRole },
  branchId: string,
  action: string,
  entityType: string,
  entityId: string,
  summary: string
): AuditLogItem {
  const entry: AuditLogItem = {
    id: `aud-${Date.now()}-${Math.floor(Math.random() * 9999)}`,
    branchId,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    entityType,
    entityId,
    summary,
    createdAt: new Date().toISOString(),
  };
  draft.auditLogs.unshift(entry);
  return entry;
}

function actorFromSession(session?: StaffSessionInfo): { name: string; role: UserRole } {
  if (!session) return { name: 'Pembeli Storefront', role: UserRole.PEMBELI };
  const roleMap: Record<StaffSessionInfo['role'], UserRole> = {
    ADMIN: UserRole.ADMIN,
    KASIR: UserRole.KASIR,
    RESTOCKER: UserRole.RESTOCKER,
    RESELLER: UserRole.RESELLER,
  };
  return { name: session.fullName, role: roleMap[session.role] };
}

function assertBranchAccess(session: StaffSessionInfo, targetBranchId: string): void {
  if (session.role === 'ADMIN' || session.branchId === 'ALL') {
    return;
  }
  const assigned = (session.branchId || '').trim();
  if (!assigned || assigned !== targetBranchId) {
    throw new Error(
      'Akses ditolak: akun Anda hanya diizinkan mengelola transaksi dan data pada cabang penugasan sendiri.'
    );
  }
}

function sanitizeVariantForNonAdmin(v: ProductVariantItem): ProductVariantItem {
  return {
    ...v,
    defaultCostPrice: '0.00',
  };
}

function sanitizeStockForNonAdmin(s: BranchStockItem): BranchStockItem {
  return {
    ...s,
    weightedAvgCost: '0.00',
    fifoBatches: [],
  };
}

function sanitizeOrderForCustomer(o: OrderItemRecord): OrderItemRecord {
  return {
    ...o,
    totalCogs: '0.00',
    items: o.items.map((item) => ({
      ...item,
      unitCogs: '0.00',
      lineCogs: '0.00',
    })),
  };
}

function sanitizeMovementForNonAdmin(m: StockMovementItem): StockMovementItem {
  return {
    ...m,
    unitCost: '0.00',
  };
}

function isOwnedByReseller(
  session: StaffSessionInfo,
  ownerAccountId?: string,
  ownerUsername?: string
): boolean {
  if (ownerAccountId && ownerAccountId === session.accountId) return true;
  if (ownerUsername && ownerUsername.toLowerCase() === session.username.toLowerCase()) return true;
  return false;
}

export class BusinessService {
  constructor(private readonly store: PersistentStore) {}

  getBootstrapPayload(
    session?: StaffSessionInfo,
    customerFilter?: {
      email?: string;
      orderCode?: string;
      whatsapp?: string;
    }
  ) {
    const snap = this.store.getSnapshot();

    if (!session) {
      const ownOrders = filterOrdersForCustomer(snap.orders, {
        email: customerFilter?.email,
        orderCode: customerFilter?.orderCode,
        whatsapp: customerFilter?.whatsapp,
      }).map(sanitizeOrderForCustomer);
      return {
        role: 'CUSTOMER',
        storeSettings: snap.storeSettings,
        branches: snap.branches.filter((b) => b.isActive),
        variants: snap.variants
          .filter((v) => v.isActive !== false)
          .map(sanitizeVariantForNonAdmin),
        stocks: snap.stocks.map(sanitizeStockForNonAdmin),
        orders: ownOrders,
        shifts: [],
        movements: [],
        journals: [],
        templates: [],
        inquiries: [],
        auditLogs: [],
        vouchers: snap.vouchers.filter((v) => v.isActive),
        customers: [],
      };
    }

    if (session.role === 'KASIR') {
      const branchScope = session.branchId && session.branchId !== 'ALL' ? session.branchId : null;
      return {
        role: 'KASIR',
        storeSettings: snap.storeSettings,
        branches: snap.branches,
        variants: snap.variants
          .filter((v) => v.isActive !== false)
          .map(sanitizeVariantForNonAdmin),
        stocks: (branchScope
          ? snap.stocks.filter((s) => s.branchId === branchScope)
          : snap.stocks
        ).map(sanitizeStockForNonAdmin),
        orders: (branchScope
          ? snap.orders.filter((o) => o.branchId === branchScope)
          : snap.orders
        ).map(sanitizeOrderForCustomer),
        shifts: branchScope
          ? snap.shifts.filter((s) => s.branchId === branchScope)
          : snap.shifts,
        movements: [],
        journals: [],
        templates: [],
        inquiries: [],
        auditLogs: [],
        vouchers: snap.vouchers.filter((v) => v.isActive),
        customers: snap.customers,
        syncedOfflineTxIds: snap.syncedOfflineTxIds,
      };
    }

    if (session.role === 'RESTOCKER') {
      const branchScope = session.branchId && session.branchId !== 'ALL' ? session.branchId : null;
      return {
        role: 'RESTOCKER',
        storeSettings: snap.storeSettings,
        branches: snap.branches,
        variants: snap.variants
          .filter((v) => v.isActive !== false)
          .map(sanitizeVariantForNonAdmin),
        stocks: (branchScope
          ? snap.stocks.filter((s) => s.branchId === branchScope)
          : snap.stocks
        ).map(sanitizeStockForNonAdmin),
        orders: (branchScope
          ? snap.orders.filter((o) => o.branchId === branchScope)
          : snap.orders
        ).map(sanitizeOrderForCustomer),
        shifts: [],
        movements: (branchScope
          ? snap.movements.filter((m) => m.branchId === branchScope)
          : snap.movements
        ).map(sanitizeMovementForNonAdmin),
        journals: [],
        templates: snap.templates,
        inquiries: branchScope
          ? snap.inquiries.filter((inq) => inq.branchId === branchScope)
          : snap.inquiries,
        auditLogs: [],
        vouchers: [],
        customers: [],
      };
    }

    if (session.role === 'RESELLER') {
      const branchScope = session.branchId && session.branchId !== 'ALL' ? session.branchId : null;
      return {
        role: 'RESELLER',
        storeSettings: snap.storeSettings,
        branches: snap.branches.filter((b) => b.isActive),
        variants: snap.variants
          .filter((v) => v.isActive !== false)
          .map(sanitizeVariantForNonAdmin),
        stocks: (branchScope
          ? snap.stocks.filter((s) => s.branchId === branchScope)
          : snap.stocks
        ).map(sanitizeStockForNonAdmin),
        orders: snap.orders
          .filter((o) => isOwnedByReseller(session, o.resellerAccountId, o.resellerUsername))
          .map(sanitizeOrderForCustomer),
        shifts: [],
        movements: [],
        journals: [],
        templates: [],
        inquiries: snap.inquiries.filter((inq) =>
          isOwnedByReseller(session, inq.createdByAccountId, inq.createdByUsername)
        ),
        auditLogs: [],
        vouchers: snap.vouchers.filter((v) => v.isActive),
        customers: [],
      };
    }

    // ADMIN: Full consolidated visibility
    return {
      role: 'ADMIN',
      storeSettings: snap.storeSettings,
      branches: snap.branches,
      variants: snap.variants,
      stocks: snap.stocks,
      orders: snap.orders,
      shifts: snap.shifts,
      movements: snap.movements,
      journals: snap.journals,
      templates: snap.templates,
      inquiries: snap.inquiries,
      auditLogs: snap.auditLogs,
      vouchers: snap.vouchers,
      customers: snap.customers,
      syncedOfflineTxIds: snap.syncedOfflineTxIds,
      storageStatus: {
        driver: this.store.getStorageDriverName(),
        durable: this.store.isDurable(),
      },
    };
  }

  lookupCustomerOrders(criteria: {
    email?: string;
    orderCode?: string;
    whatsapp?: string;
  }): OrderItemRecord[] {
    const snap = this.store.getSnapshot();
    return filterOrdersForCustomer(snap.orders, criteria).map(sanitizeOrderForCustomer);
  }

  updateStoreSettings(
    patch: Partial<
      Omit<StoreSettings, 'updatedAt' | 'enabledPaymentMethods' | 'enabledPriceTiers'>
    > & {
      enabledPaymentMethods?: Partial<StoreSettings['enabledPaymentMethods']>;
      enabledPriceTiers?: Partial<StoreSettings['enabledPriceTiers']>;
    },
    session: StaffSessionInfo
  ): StoreSettings {
    return this.store.transaction((draft) => {
      const next: StoreSettings = {
        ...draft.storeSettings,
        storeName: patch.storeName?.trim() || draft.storeSettings.storeName,
        storeWhatsapp:
          patch.storeWhatsapp !== undefined
            ? patch.storeWhatsapp.replace(/\D/g, '').replace(/^0/, '62').slice(0, 18)
            : draft.storeSettings.storeWhatsapp,
        bankAccountInfo:
          patch.bankAccountInfo !== undefined
            ? patch.bankAccountInfo.trim().slice(0, 300)
            : draft.storeSettings.bankAccountInfo,
        qrisImageUrl:
          patch.qrisImageUrl !== undefined
            ? patch.qrisImageUrl.trim()
            : draft.storeSettings.qrisImageUrl,
        onlinePaymentVerification:
          patch.onlinePaymentVerification ??
          draft.storeSettings.onlinePaymentVerification ??
          'AUTO_PAID',
        simpleMode:
          patch.simpleMode !== undefined
            ? Boolean(patch.simpleMode)
            : (draft.storeSettings.simpleMode ?? true),
        taxEnabled:
          patch.taxEnabled !== undefined ? Boolean(patch.taxEnabled) : draft.storeSettings.taxEnabled,
        taxName: patch.taxName?.trim() || draft.storeSettings.taxName,
        taxRatePercent:
          patch.taxRatePercent !== undefined
            ? decAdd(patch.taxRatePercent, '0.00')
            : draft.storeSettings.taxRatePercent,
        shippingRatePerKm:
          patch.shippingRatePerKm !== undefined
            ? decAdd(patch.shippingRatePerKm, '0.00')
            : draft.storeSettings.shippingRatePerKm,
        minShippingFee:
          patch.minShippingFee !== undefined
            ? decAdd(patch.minShippingFee, '0.00')
            : draft.storeSettings.minShippingFee,
        freeShippingRadiusKm:
          patch.freeShippingRadiusKm !== undefined
            ? Math.max(0, Number(patch.freeShippingRadiusKm) || 0)
            : draft.storeSettings.freeShippingRadiusKm,
        poPaymentPolicy: patch.poPaymentPolicy ?? draft.storeSettings.poPaymentPolicy ?? 'DP_OR_FULL',
        poDpPercent:
          patch.poDpPercent !== undefined
            ? decAdd(patch.poDpPercent, '0.00')
            : draft.storeSettings.poDpPercent ?? '30.00',
        enabledPaymentMethods: {
          ...draft.storeSettings.enabledPaymentMethods,
          ...(patch.enabledPaymentMethods ?? {}),
        },
        enabledPriceTiers: {
          ...draft.storeSettings.enabledPriceTiers,
          ...(patch.enabledPriceTiers ?? {}),
        },
        updatedAt: new Date().toISOString(),
      };
      if (decCompare(next.taxRatePercent, '0.00') < 0 || decCompare(next.taxRatePercent, '100.00') > 0) {
        throw new Error('Tarif pajak harus di antara 0.00% dan 100.00%.');
      }
      if (decCompare(next.poDpPercent, '1.00') < 0 || decCompare(next.poDpPercent, '99.00') > 0) {
        throw new Error('Persentase DP Pre-Order harus di antara 1% dan 99%.');
      }
      if (decCompare(next.shippingRatePerKm, '0.00') < 0 || decCompare(next.minShippingFee, '0.00') < 0) {
        throw new Error('Tarif ongkir tidak boleh negatif.');
      }
      draft.storeSettings = next;
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'STORE_SETTINGS_UPDATED',
        'StoreSettings',
        'settings',
        `Pengaturan diperbarui: Pajak ${next.taxEnabled ? `${next.taxName} ${next.taxRatePercent}%` : 'Nonaktif'}, Ongkir Rp ${next.shippingRatePerKm}/km, PO ${next.poPaymentPolicy} (${next.poDpPercent}%).`
      );
      return next;
    });
  }

  /**
   * Resets demo/seed catalog, orders, shifts, movements, and journals to a clean UMKM store
   * with 1 primary branch while preserving Admin & staff accounts (re-scoped to the new branch).
   */
  resetDemoToCleanStore(
    input: {
      storeName: string;
      branchName: string;
      branchCity: string;
      branchAddress: string;
      storeWhatsapp: string;
      bankAccountInfo?: string;
      operatingHours?: string;
      latitude?: number;
      longitude?: number;
    },
    session: StaffSessionInfo
  ): { storeSettings: StoreSettings; branch: BranchItem } {
    return this.store.transaction((draft) => {
      const normalizedWa = input.storeWhatsapp.replace(/\D/g, '').replace(/^0/, '62').slice(0, 18);
      const cityCode =
        input.branchCity
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 3) || 'UTM';
      const primaryBranchId = `br-${cityCode.toLowerCase()}-01`;
      const primaryBranch: BranchItem = {
        id: primaryBranchId,
        code: `${cityCode}-01`,
        name: input.branchName.trim(),
        city: input.branchCity.trim(),
        address: input.branchAddress.trim(),
        phone: normalizedWa,
        whatsappOfficialNo: normalizedWa,
        latitude: input.latitude ?? -6.2,
        longitude: input.longitude ?? 106.8,
        valuationMethod: ValuationMethod.FIFO,
        googleSheetTabName: `Stok_${cityCode}01`,
        isActive: true,
        operatingHours: input.operatingHours?.trim() || '08:00 - 21:00 WIB',
      };

      draft.storeSettings = {
        ...draft.storeSettings,
        storeName: input.storeName.trim(),
        storeWhatsapp: normalizedWa,
        bankAccountInfo: input.bankAccountInfo?.trim() ?? draft.storeSettings.bankAccountInfo ?? '',
        onlinePaymentVerification: 'MANUAL_PENDING',
        simpleMode: true,
        demoCleared: true,
        updatedAt: new Date().toISOString(),
      };
      draft.branches = [primaryBranch];
      draft.variants = [];
      draft.stocks = [];
      draft.movements = [];
      draft.orders = [];
      draft.shifts = [];
      draft.journals = [];
      draft.inquiries = [];
      draft.vouchers = [];
      draft.customers = [];
      draft.syncedOfflineTxIds = [];
      draft.auditLogs = [];

      // Reassign non-Admin staff accounts to the new primary branch so no staff is orphaned
      draft.staffAccounts = draft.staffAccounts.map((acc) => ({
        ...acc,
        branchId: acc.role === 'ADMIN' ? 'ALL' : primaryBranchId,
      }));

      appendAuditDraft(
        draft,
        actorFromSession(session),
        primaryBranchId,
        'STORE_RESET_CLEAN_UMKM',
        'StoreSettings',
        primaryBranch.code,
        `Data demo dibersihkan. Toko "${draft.storeSettings.storeName}" aktif dengan cabang utama ${primaryBranch.name}.`
      );

      return { storeSettings: draft.storeSettings, branch: primaryBranch };
    });
  }

  createProductVariant(
    input: Omit<ProductVariantItem, 'id' | 'productId' | 'barcode'> & {
      id?: string;
      productId?: string;
      barcode?: string;
      initialStockByBranch?: Record<string, number>;
    },
    session: StaffSessionInfo
  ): { variant: ProductVariantItem; createdStocks: BranchStockItem[] } {
    return this.store.transaction((draft) => {
      const normalizedSku = input.sku.trim().toUpperCase();
      if (!normalizedSku) throw new Error('SKU produk wajib diisi.');
      if (draft.variants.some((v) => v.sku.toUpperCase() === normalizedSku)) {
        throw new Error(`SKU "${normalizedSku}" sudah terdaftar.`);
      }

      const nextIndex = draft.variants.length + 1;
      const id = input.id?.trim() || `var-${uniqueSuffix()}`;
      const productId = input.productId?.trim() || `prod-${nextIndex}-${uniqueSuffix().slice(-4)}`;
      const normalizedBasePrice = decAdd(input.basePrice, '0.00');
      if (decCompare(normalizedBasePrice, '0.00') <= 0) {
        throw new Error('Harga jual eceran harus lebih dari Rp 0.');
      }
      const normalizedMemberPrice =
        input.memberPrice && decCompare(decAdd(input.memberPrice, '0.00'), '0.00') > 0
          ? decAdd(input.memberPrice, '0.00')
          : normalizedBasePrice;
      const normalizedWholesalePrice =
        input.wholesalePrice && decCompare(decAdd(input.wholesalePrice, '0.00'), '0.00') > 0
          ? decAdd(input.wholesalePrice, '0.00')
          : normalizedBasePrice;
      const internalBarcode =
        input.barcode?.trim() || generateInternalStoreBarcode(productId, normalizedSku);
      const factoryBarcode = input.factoryBarcode?.trim() || undefined;

      if (factoryBarcode) {
        const dupFactory = draft.variants.find(
          (v) =>
            v.factoryBarcode?.trim().toLowerCase() === factoryBarcode.toLowerCase() ||
            v.barcode?.trim().toLowerCase() === factoryBarcode.toLowerCase()
        );
        if (dupFactory) {
          throw new Error(
            `Barcode pabrik "${factoryBarcode}" sudah digunakan oleh produk "${dupFactory.productName}" (${dupFactory.sku}).`
          );
        }
      }
      if (internalBarcode) {
        const dupInternal = draft.variants.find(
          (v) =>
            v.barcode?.trim().toLowerCase() === internalBarcode.toLowerCase() ||
            v.factoryBarcode?.trim().toLowerCase() === internalBarcode.toLowerCase()
        );
        if (dupInternal) {
          throw new Error(
            `Barcode toko "${internalBarcode}" sudah digunakan oleh produk "${dupInternal.productName}" (${dupInternal.sku}).`
          );
        }
      }

      const variant: ProductVariantItem = {
        id,
        productId,
        sku: normalizedSku,
        barcode: internalBarcode,
        factoryBarcode: input.factoryBarcode?.trim() || undefined,
        barcodeSource:
          input.barcodeSource || (input.factoryBarcode?.trim() ? 'FACTORY' : 'INTERNAL'),
        imageUrl: input.imageUrl?.trim() || undefined,
        isActive: input.isActive ?? true,
        productName: input.productName.trim(),
        category: input.category.trim() || 'Umum',
        variantName: input.variantName.trim() || 'Standar',
        accentHex: input.accentHex?.trim() || '#0F766E',
        basePrice: normalizedBasePrice,
        memberPrice: normalizedMemberPrice,
        wholesalePrice: normalizedWholesalePrice,
        wholesaleMinQty: Math.max(1, Math.trunc(input.wholesaleMinQty || 5)),
        defaultCostPrice: decAdd(input.defaultCostPrice, '0.00'),
        weightGrams: Math.max(1, Math.trunc(input.weightGrams || 500)),
        lengthCm: Math.max(1, Math.trunc(input.lengthCm || 15)),
        widthCm: Math.max(1, Math.trunc(input.widthCm || 15)),
        heightCm: Math.max(1, Math.trunc(input.heightCm || 15)),
        isPreorder: Boolean(input.isPreorder),
        preorderBatchCode: input.isPreorder ? input.preorderBatchCode?.trim() || `PO-${Date.now().toString().slice(-4)}` : undefined,
        preorderMaxQuota: input.isPreorder ? Math.max(1, Math.trunc(input.preorderMaxQuota || 20)) : undefined,
        preorderReservedQty: input.isPreorder ? Math.max(0, Math.trunc(input.preorderReservedQty || 0)) : undefined,
        preorderMinDpPercent: input.isPreorder
          ? decAdd(input.preorderMinDpPercent || draft.storeSettings.poDpPercent || '30.00', '0.00')
          : undefined,
        poPaymentPolicy: input.isPreorder ? input.poPaymentPolicy : undefined,
        preorderClosesAt: input.isPreorder ? input.preorderClosesAt?.trim() : undefined,
        preorderEstShipDate: input.isPreorder ? input.preorderEstShipDate?.trim() : undefined,
      };

      draft.variants.push(variant);

      const nowIso = new Date().toISOString();
      const createdStocks: BranchStockItem[] = draft.branches.map((b, idx) => {
        const initQty = variant.isPreorder
          ? 0
          : Math.max(0, Math.trunc(input.initialStockByBranch?.[b.id] ?? 0));
        if (initQty > 0) {
          draft.movements.unshift({
            id: `sm-init-${Date.now()}-${variant.sku}-${idx}`,
            branchId: b.id,
            sku: variant.sku,
            productName: variant.productName,
            movementType: 'ADJUSTMENT_IN',
            qtyDelta: initQty,
            qtyAfter: initQty,
            unitCost: variant.defaultCostPrice,
            notes: 'Stok awal produk baru',
            createdAt: nowIso,
          });
          if (decCompare(variant.defaultCostPrice, '0.00') > 0) {
            draft.journals.unshift(
              generateInventoryAdjustmentJournal({
                branchId: b.id,
                branchName: b.name,
                sku: variant.sku,
                productName: variant.productName,
                qtyDelta: initQty,
                unitCost: variant.defaultCostPrice,
                notes: 'Stok awal produk baru',
                journalSequence: draft.journals.length + 1,
              })
            );
          }
        }
        return {
          branchId: b.id,
          variantId: variant.id,
          physicalQty: initQty,
          lockedQty: 0,
          soldQtyCumulative: 0,
          reorderPoint: variant.isPreorder ? 0 : 5,
          binLocation: variant.isPreorder ? 'ZONE-PO' : `${b.code.slice(0, 3)}-R${String(nextIndex + idx).padStart(2, '0')}`,
          weightedAvgCost: variant.defaultCostPrice,
          fifoBatches:
            initQty > 0
              ? [
                  {
                    id: `fb-${variant.id}-${b.id}`,
                    batchRef: `INIT-${variant.sku}`,
                    remainingQty: initQty,
                    unitCost: variant.defaultCostPrice,
                    receivedAt: nowIso.slice(0, 10),
                  },
                ]
              : [],
          version: 1,
          lastSyncedAt: nowIso,
        };
      });
      draft.stocks.push(...createdStocks);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'PRODUCT_CREATED',
        'ProductVariant',
        variant.sku,
        `Produk baru ${variant.productName} (${variant.sku}) ditambahkan.`
      );

      return { variant, createdStocks };
    });
  }

  updateProductVariant(
    variantId: string,
    patch: Partial<ProductVariantItem>,
    session: StaffSessionInfo
  ): ProductVariantItem {
    return this.store.transaction((draft) => {
      const idx = draft.variants.findIndex((v) => v.id === variantId);
      if (idx === -1) throw new Error('Produk / varian tidak ditemukan.');
      const existing = draft.variants[idx];

      if (patch.sku && patch.sku.trim().toUpperCase() !== existing.sku.toUpperCase()) {
        const nextSku = patch.sku.trim().toUpperCase();
        if (draft.variants.some((v, i) => i !== idx && v.sku.toUpperCase() === nextSku)) {
          throw new Error(`SKU "${nextSku}" sudah digunakan produk lain.`);
        }
      }

      const nextFactoryBarcode =
        patch.factoryBarcode !== undefined
          ? patch.factoryBarcode?.trim() || undefined
          : existing.factoryBarcode;
      const nextInternalBarcode =
        patch.barcode !== undefined ? patch.barcode?.trim() || existing.barcode : existing.barcode;

      if (nextFactoryBarcode) {
        const dupFactory = draft.variants.find(
          (v, i) =>
            i !== idx &&
            (v.factoryBarcode?.trim().toLowerCase() === nextFactoryBarcode.toLowerCase() ||
              v.barcode?.trim().toLowerCase() === nextFactoryBarcode.toLowerCase())
        );
        if (dupFactory) {
          throw new Error(
            `Barcode pabrik "${nextFactoryBarcode}" sudah terdaftar pada produk "${dupFactory.productName}" (${dupFactory.sku}).`
          );
        }
      }

      if (nextInternalBarcode) {
        const dupInternal = draft.variants.find(
          (v, i) =>
            i !== idx &&
            (v.barcode?.trim().toLowerCase() === nextInternalBarcode.toLowerCase() ||
              v.factoryBarcode?.trim().toLowerCase() === nextInternalBarcode.toLowerCase())
        );
        if (dupInternal) {
          throw new Error(
            `Barcode toko "${nextInternalBarcode}" sudah terdaftar pada produk "${dupInternal.productName}" (${dupInternal.sku}).`
          );
        }
      }

      const { initialStockByBranch: _ignoredInitStock, ...safePatch } = patch as Partial<ProductVariantItem> & {
        initialStockByBranch?: unknown;
      };
      void _ignoredInitStock;
      const nextBasePrice =
        safePatch.basePrice !== undefined ? decAdd(safePatch.basePrice, '0.00') : existing.basePrice;
      if (decCompare(nextBasePrice, '0.00') <= 0) {
        throw new Error('Harga jual eceran harus lebih dari Rp 0.');
      }
      const updated: ProductVariantItem = {
        ...existing,
        ...safePatch,
        barcode: nextInternalBarcode,
        factoryBarcode: nextFactoryBarcode,
        preorderBatchCode:
          safePatch.preorderBatchCode !== undefined
            ? safePatch.preorderBatchCode?.trim() || undefined
            : existing.preorderBatchCode,
        poPaymentPolicy:
          safePatch.poPaymentPolicy !== undefined
            ? (safePatch.poPaymentPolicy as string) === ''
              ? undefined
              : safePatch.poPaymentPolicy
            : existing.poPaymentPolicy,
        preorderClosesAt:
          safePatch.preorderClosesAt !== undefined
            ? safePatch.preorderClosesAt?.trim() || undefined
            : existing.preorderClosesAt,
        preorderEstShipDate:
          safePatch.preorderEstShipDate !== undefined
            ? safePatch.preorderEstShipDate?.trim() || undefined
            : existing.preorderEstShipDate,
        id: existing.id,
        sku: safePatch.sku?.trim() ? safePatch.sku.trim().toUpperCase() : existing.sku,
        productName: safePatch.productName?.trim() || existing.productName,
        variantName: safePatch.variantName?.trim() || existing.variantName,
        category: safePatch.category?.trim() || existing.category,
        basePrice: nextBasePrice,
        memberPrice:
          safePatch.memberPrice !== undefined
            ? decCompare(decAdd(safePatch.memberPrice, '0.00'), '0.00') > 0
              ? decAdd(safePatch.memberPrice, '0.00')
              : nextBasePrice
            : existing.memberPrice,
        wholesalePrice:
          safePatch.wholesalePrice !== undefined
            ? decCompare(decAdd(safePatch.wholesalePrice, '0.00'), '0.00') > 0
              ? decAdd(safePatch.wholesalePrice, '0.00')
              : nextBasePrice
            : existing.wholesalePrice,
        defaultCostPrice:
          safePatch.defaultCostPrice !== undefined
            ? decAdd(safePatch.defaultCostPrice, '0.00')
            : existing.defaultCostPrice,
      };
      draft.variants[idx] = updated;

      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'PRODUCT_UPDATED',
        'ProductVariant',
        updated.sku,
        `Produk ${updated.productName} (${updated.sku}) diperbarui.`
      );
      return updated;
    });
  }

  deactivateProductVariant(variantId: string, session: StaffSessionInfo): ProductVariantItem {
    return this.updateProductVariant(variantId, { isActive: false }, session);
  }

  createBranch(
    input: Omit<BranchItem, 'id' | 'isActive'>,
    session: StaffSessionInfo
  ): { branch: BranchItem; createdStocks: BranchStockItem[] } {
    return this.store.transaction((draft) => {
      const code = input.code.trim().toUpperCase();
      if (!code) throw new Error('Kode cabang wajib diisi.');
      if (draft.branches.some((b) => b.code.toUpperCase() === code)) {
        throw new Error(`Kode cabang "${code}" sudah terdaftar.`);
      }
      const newId = `br-${code.toLowerCase().replace(/[^a-z0-9]/g, '')}-${uniqueSuffix().slice(-6)}`;
      const branch: BranchItem = {
        ...input,
        id: newId,
        code,
        whatsappOfficialNo: input.whatsappOfficialNo
          ? normalizeWhatsappDigits(input.whatsappOfficialNo)
          : '',
        googleSheetTabName:
          input.googleSheetTabName?.trim() || `Stok_Cabang_${code.replace(/[^A-Z0-9]/g, '')}`,
        valuationMethod: input.valuationMethod || ValuationMethod.FIFO,
        isActive: true,
      };
      draft.branches.push(branch);

      const createdStocks: BranchStockItem[] = draft.variants.map((v, idx) => ({
        branchId: newId,
        variantId: v.id,
        physicalQty: 0,
        lockedQty: 0,
        soldQtyCumulative: 0,
        reorderPoint: v.isPreorder ? 0 : 5,
        binLocation: v.isPreorder ? 'ZONE-PO' : `${code.slice(0, 3)}-R${String(idx + 1).padStart(2, '0')}`,
        weightedAvgCost: v.defaultCostPrice,
        fifoBatches: [],
        version: 1,
        lastSyncedAt: new Date().toISOString(),
      }));
      draft.stocks.push(...createdStocks);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        newId,
        'BRANCH_CREATED',
        'Branch',
        branch.code,
        `Cabang ${branch.name} (${branch.code}) dibuat dengan pool stok ${draft.variants.length} SKU.`
      );
      return { branch, createdStocks };
    });
  }

  updateBranch(
    branchId: string,
    patch: Partial<Omit<BranchItem, 'id'>>,
    session: StaffSessionInfo
  ): BranchItem {
    return this.store.transaction((draft) => {
      const idx = draft.branches.findIndex((b) => b.id === branchId);
      if (idx === -1) throw new Error('Cabang tidak ditemukan.');
      const existing = draft.branches[idx];
      const nextCode = patch.code?.trim() ? patch.code.trim().toUpperCase() : existing.code;
      if (
        nextCode !== existing.code &&
        draft.branches.some((b, i) => i !== idx && b.code.toUpperCase() === nextCode)
      ) {
        throw new Error(`Kode cabang "${nextCode}" sudah digunakan cabang lain.`);
      }
      if (patch.isActive === false && existing.isActive) {
        const otherActiveCount = draft.branches.filter((b, i) => i !== idx && b.isActive).length;
        if (otherActiveCount === 0) {
          throw new Error('Minimal harus ada 1 cabang aktif agar toko tetap dapat beroperasi.');
        }
      }
      const updated: BranchItem = {
        ...existing,
        ...patch,
        id: existing.id,
        code: nextCode,
        whatsappOfficialNo:
          patch.whatsappOfficialNo !== undefined
            ? normalizeWhatsappDigits(patch.whatsappOfficialNo)
            : existing.whatsappOfficialNo,
      };
      draft.branches[idx] = updated;
      appendAuditDraft(
        draft,
        actorFromSession(session),
        updated.id,
        'BRANCH_UPDATED',
        'Branch',
        updated.code,
        `Cabang ${updated.name} (${updated.code}) diperbarui (status: ${updated.isActive ? 'Aktif' : 'Nonaktif'}).`
      );
      return updated;
    });
  }

  /**
   * Server-validated Storefront checkout:
   * - Validates Ready-Stock availability & Pre-Order quota atomically
   * - Handles pure Ready-Stock, pure Pre-Order, AND mixed Ready-Stock + Pre-Order carts accurately per line item
   * - Calculates optional tax from storeSettings & UMKM shipping (Pickup/COD/Store Courier + manual override)
   * - Generates immutable balanced Double-Entry GL journal
   */
  checkoutOrder(
    input: CheckoutInput,
    staffSession?: StaffSessionInfo
  ): {
    duplicate?: boolean;
    order: OrderItemRecord;
    journal: JournalEntryItem;
    updatedStocks: BranchStockItem[];
    updatedVariants: ProductVariantItem[];
  } {
    return this.store.transaction((draft) => {
      if (input.idempotencyKey) {
        const existing = draft.orders.find((o) => o.idempotencyKey === input.idempotencyKey);
        if (existing) {
          const existingJournal =
            draft.journals.find((j) => j.referenceId === existing.orderCode) ?? draft.journals[0];
          return {
            duplicate: true,
            order: existing,
            journal: existingJournal,
            updatedStocks: draft.stocks,
            updatedVariants: draft.variants,
          };
        }
      }

      if (!input.items || input.items.length === 0) {
        throw new Error('Keranjang belanja kosong.');
      }
      const branch = draft.branches.find((b) => b.id === input.branchId && b.isActive);
      if (!branch) {
        throw new Error('Cabang pengiriman tidak valid atau nonaktif.');
      }
      if (staffSession) {
        assertBranchAccess(staffSession, branch.id);
      }

      const effectiveMethodCheck =
        input.deliveryMethod === 'COD' ? PaymentMethod.COD : input.paymentMethod;
      if (!isPaymentMethodEnabled(effectiveMethodCheck, draft.storeSettings)) {
        throw new Error(`Metode pembayaran ${effectiveMethodCheck} sedang dinonaktifkan oleh toko.`);
      }

      const lineItems: OrderLineItem[] = [];
      let hasReady = false;
      let hasPreorder = false;

      // 1. Aggregate duplicate variantIds & validate every line item against persisted stock / PO quota first
      const aggregatedQtyByVariant = new Map<string, number>();
      for (const reqItem of input.items) {
        if (!Number.isInteger(reqItem.qty) || reqItem.qty <= 0) {
          throw new Error('Jumlah item harus berupa bilangan bulat positif.');
        }
        aggregatedQtyByVariant.set(
          reqItem.variantId,
          (aggregatedQtyByVariant.get(reqItem.variantId) ?? 0) + reqItem.qty
        );
      }

      for (const [variantId, totalQty] of aggregatedQtyByVariant.entries()) {
        const variant = draft.variants.find(
          (v) => v.id === variantId && v.isActive !== false
        );
        if (!variant) {
          throw new Error(`Produk ${variantId} tidak ditemukan atau tidak aktif.`);
        }

        if (variant.isPreorder) {
          if (isPreorderClosed(variant.preorderClosesAt)) {
            throw new Error(
              `Batch Pre-Order ${variant.productName} sudah ditutup (${variant.preorderClosesAt}).`
            );
          }
          hasPreorder = true;
          const maxQuota = variant.preorderMaxQuota ?? 0;
          const reserved = variant.preorderReservedQty ?? 0;
          if (maxQuota > 0 && reserved + totalQty > maxQuota) {
            throw new Error(
              `Kuota Pre-Order ${variant.productName} tersisa ${Math.max(0, maxQuota - reserved)} slot.`
            );
          }
        } else {
          hasReady = true;
          const stock = draft.stocks.find(
            (s) => s.branchId === branch.id && s.variantId === variant.id
          );
          const available = stock ? stock.physicalQty - stock.lockedQty : 0;
          if (!stock || available < totalQty) {
            throw new Error(
              `Stok ${variant.productName} di ${branch.name} tidak mencukupi (tersedia ${available} pcs).`
            );
          }
        }
      }

      // 2. Compute line subtotals, deduct Ready-Stock (FIFO or Weighted Average) & physicalQty per line, reserve PO quota per line
      const orderCode = `ORD-${branch.code.replace(/[^A-Z0-9]/g, '').slice(0, 4)}-${uniqueSuffix()}`;
      const nowIso = new Date().toISOString();
      const matchedCustomer = findMatchingCustomer(
        draft.customers,
        input.customerWhatsapp,
        input.customerEmail
      );

      const isResellerOrder = staffSession?.role === 'RESELLER';
      const isInternalStaffOrder = Boolean(staffSession && !isResellerOrder);

      for (const reqItem of input.items) {
        const variant = draft.variants.find((v) => v.id === reqItem.variantId)!;
        const aggQty = aggregatedQtyByVariant.get(variant.id) ?? reqItem.qty;
        let effectiveTier = reqItem.tierType;
        if (isResellerOrder) {
          // Reseller mitra resmi selalu mendapat Harga Reseller/Grosir (jika aktif), fallback ke Member/Eceran
          if (draft.storeSettings.enabledPriceTiers.WHOLESALE) {
            effectiveTier = PriceTierType.WHOLESALE;
          } else if (draft.storeSettings.enabledPriceTiers.MEMBER) {
            effectiveTier = PriceTierType.MEMBER;
          } else {
            effectiveTier = PriceTierType.RETAIL;
          }
        } else if (!staffSession) {
          if (matchedCustomer && matchedCustomer.tier !== PriceTierType.RETAIL) {
            effectiveTier = matchedCustomer.tier;
          } else if (effectiveTier === PriceTierType.MEMBER) {
            effectiveTier = PriceTierType.RETAIL;
          } else if (
            effectiveTier === PriceTierType.WHOLESALE &&
            aggQty < variant.wholesaleMinQty
          ) {
            effectiveTier = PriceTierType.RETAIL;
          }
        } else if (
          effectiveTier === PriceTierType.RETAIL &&
          matchedCustomer &&
          matchedCustomer.tier !== PriceTierType.RETAIL
        ) {
          effectiveTier = matchedCustomer.tier;
        }
        const unitPrice = resolveUnitPrice(
          variant,
          aggQty,
          effectiveTier,
          draft.storeSettings.enabledPriceTiers
        );
        const lineSubtotal = decMulInt(unitPrice, reqItem.qty);

        if (variant.isPreorder) {
          variant.preorderReservedQty = (variant.preorderReservedQty ?? 0) + reqItem.qty;
          lineItems.push({
            variantId: variant.id,
            sku: variant.sku,
            productName: variant.productName,
            variantName: variant.variantName,
            binLocation: 'ZONE-PO',
            isPreorder: true,
            qty: reqItem.qty,
            unitPrice,
            lineSubtotal,
            unitCogs: '0.00',
            lineCogs: '0.00',
            weightGramsTotal: variant.weightGrams * reqItem.qty,
          });
        } else {
          const stock = draft.stocks.find(
            (s) => s.branchId === branch.id && s.variantId === variant.id
          )!;
          const valuation = consumeStockCost(branch, stock, reqItem.qty);
          stock.physicalQty = Math.max(0, stock.physicalQty - reqItem.qty);
          stock.soldQtyCumulative += reqItem.qty;
          stock.fifoBatches = valuation.updatedBatches;
          stock.version += 1;
          stock.lastSyncedAt = nowIso;

          lineItems.push({
            variantId: variant.id,
            sku: variant.sku,
            productName: variant.productName,
            variantName: variant.variantName,
            binLocation: stock.binLocation,
            isPreorder: false,
            qty: reqItem.qty,
            unitPrice,
            lineSubtotal,
            unitCogs: valuation.unitCogsAverage,
            lineCogs: valuation.totalCogs,
            weightGramsTotal: variant.weightGrams * reqItem.qty,
          });

          const mv: StockMovementItem = {
            id: `sm-${uniqueSuffix()}-${variant.sku}`,
            branchId: branch.id,
            sku: variant.sku,
            productName: variant.productName,
            movementType: 'SALE_OUT_ONLINE',
            qtyDelta: -reqItem.qty,
            qtyAfter: stock.physicalQty,
            unitCost: valuation.unitCogsAverage,
            notes: `Transaksi ${orderCode}`,
            createdAt: nowIso,
          };
          draft.movements.unshift(mv);
        }
      }

      const itemsSubtotal = decSum(lineItems.map((l) => l.lineSubtotal));
      const totalCogs = decSum(lineItems.map((l) => l.lineCogs));

      const manualDiscount: DecimalStr =
        isInternalStaffOrder && input.discountTotal ? decAdd(input.discountTotal, '0.00') : '0.00';
      if (decCompare(manualDiscount, '0.00') < 0 || decCompare(manualDiscount, itemsSubtotal) > 0) {
        throw new Error('Nominal diskon tidak valid.');
      }

      // Apply optional Voucher Code (validated server-side) + optional staff manual discount
      let appliedVoucherCode: string | undefined;
      let voucherDiscount: DecimalStr = '0.00';
      if (input.voucherCode?.trim()) {
        const normCode = input.voucherCode.trim().toUpperCase();
        const voucher = draft.vouchers.find((v) => v.code.toUpperCase() === normCode);
        if (!voucher) {
          throw new Error(`Kode voucher "${normCode}" tidak ditemukan.`);
        }
        const vRes = calculateVoucherDiscount(voucher, itemsSubtotal);
        if (!vRes.valid) {
          throw new Error(vRes.error || 'Voucher tidak dapat digunakan.');
        }
        const remainingForVoucher = decSub(itemsSubtotal, manualDiscount);
        if (decCompare(remainingForVoucher, '0.00') > 0) {
          voucherDiscount =
            decCompare(vRes.discountAmount, remainingForVoucher) > 0
              ? remainingForVoucher
              : vRes.discountAmount;
          appliedVoucherCode = voucher.code;
          voucher.usedCount += 1;
        }
      }

      const discountTotal: DecimalStr = decAdd(manualDiscount, voucherDiscount);

      const shipping = calculateUmkmShippingFee(
        input.deliveryMethod,
        input.distanceKm ?? 0,
        draft.storeSettings,
        isInternalStaffOrder && (input.manualShippingCost !== undefined || input.shippingNote)
          ? { cost: input.manualShippingCost, shippingNote: input.shippingNote }
          : input.shippingNote
            ? { shippingNote: input.shippingNote }
            : undefined
      );

      const taxTotal = calculateOptionalTax(decSub(itemsSubtotal, discountTotal), draft.storeSettings);
      const grandTotal = decSum([decSub(itemsSubtotal, discountTotal), taxTotal, shipping.cost]);

      const isPurePreOrder = hasPreorder && !hasReady;
      const orderType = isPurePreOrder ? OrderType.PRE_ORDER : OrderType.READY_STOCK;

      const requireManualPaymentVerification = isResellerOrder
        ? true
        : isInternalStaffOrder && input.markPaidImmediately !== undefined
          ? !input.markPaidImmediately
          : draft.storeSettings.onlinePaymentVerification === 'MANUAL_PENDING';

      let paidAmount: DecimalStr = grandTotal;
      let remainingBalance: DecimalStr = '0.00';
      let status = OrderStatus.PAID;
      let effectiveMethod = input.paymentMethod;
      let effectivePoOption: PreOrderPaymentOption | undefined = isPurePreOrder
        ? input.preorderPaymentOption ?? PreOrderPaymentOption.FULL_PAYMENT
        : undefined;

      if (decCompare(grandTotal, '0.00') === 0) {
        // 100%-discounted free order is settled immediately (never trapped in PENDING)
        paidAmount = '0.00';
        remainingBalance = '0.00';
        status = OrderStatus.PAID;
      } else if (isPurePreOrder) {
        // Resolve strictest PO policy across all PO items in cart (FULL_ONLY > DP_ONLY > DP_OR_FULL)
        const poPolicies = lineItems.map((li) => {
          const v = draft.variants.find((item) => item.id === li.variantId);
          return resolveEffectivePoPolicy(v, draft.storeSettings);
        });
        const policy: PoPaymentPolicy = poPolicies.some((p) => p.policy === 'FULL_ONLY')
          ? 'FULL_ONLY'
          : poPolicies.some((p) => p.policy === 'DP_ONLY')
            ? 'DP_ONLY'
            : 'DP_OR_FULL';
        const dpPercent = poPolicies.reduce<DecimalStr>(
          (max, cur) => (decCompare(cur.dpPercent, max) > 0 ? cur.dpPercent : max),
          poPolicies[0]?.dpPercent ?? draft.storeSettings.poDpPercent
        );

        if (policy === 'FULL_ONLY' && effectivePoOption === PreOrderPaymentOption.DOWN_PAYMENT) {
          throw new Error('Produk Pre-Order ini hanya menerima pembayaran lunas 100% (opsi DP dinonaktifkan).');
        }
        if (policy === 'DP_ONLY') {
          effectivePoOption = PreOrderPaymentOption.DOWN_PAYMENT;
        } else if (policy === 'FULL_ONLY') {
          effectivePoOption = PreOrderPaymentOption.FULL_PAYMENT;
        }

        if (
          input.deliveryMethod === 'COD' ||
          input.paymentMethod === PaymentMethod.COD ||
          requireManualPaymentVerification
        ) {
          if (input.deliveryMethod === 'COD' || input.paymentMethod === PaymentMethod.COD) {
            effectiveMethod = PaymentMethod.COD;
          }
          paidAmount = '0.00';
          remainingBalance = grandTotal;
          status = OrderStatus.PENDING;
        } else if (effectivePoOption === PreOrderPaymentOption.DOWN_PAYMENT) {
          paidAmount = decPercent(grandTotal, dpPercent);
          remainingBalance = decSub(grandTotal, paidAmount);
          status = OrderStatus.PAID;
        }
      } else if (
        input.deliveryMethod === 'COD' ||
        input.paymentMethod === PaymentMethod.COD ||
        requireManualPaymentVerification
      ) {
        if (input.deliveryMethod === 'COD' || input.paymentMethod === PaymentMethod.COD) {
          effectiveMethod = PaymentMethod.COD;
        }
        paidAmount = '0.00';
        remainingBalance = grandTotal;
        status = OrderStatus.PENDING;
      }

      const gatewayFee =
        decCompare(paidAmount, '0.00') > 0
          ? calculateGatewayFee(effectiveMethod, paidAmount)
          : '0.00';

      const payments: PaymentSplit[] =
        decCompare(paidAmount, '0.00') > 0
          ? [
              {
                method: effectiveMethod,
                amount: paidAmount,
                gatewayFee,
                idempotencyKey: input.idempotencyKey || `pay-${orderCode}`,
              },
            ]
          : [];

      const resellerPrefix =
        isResellerOrder && staffSession
          ? `[Reseller: ${staffSession.fullName} (@${staffSession.username})]`
          : '';
      const rawBuyerNote = input.buyerNote?.trim() || '';
      const combinedBuyerNote = resellerPrefix
        ? rawBuyerNote
          ? `${resellerPrefix} ${rawBuyerNote}`
          : resellerPrefix
        : rawBuyerNote;

      const order: OrderItemRecord = {
        id: `ord-${uniqueSuffix()}`,
        orderCode,
        idempotencyKey: input.idempotencyKey,
        branchId: branch.id,
        branchName: branch.name,
        channel: isResellerOrder
          ? SalesChannel.WHATSAPP
          : staffSession && input.channel
            ? input.channel
            : SalesChannel.ONLINE,
        orderType,
        status,
        preorderPaymentOption: effectivePoOption,
        customerName: input.customerName.trim(),
        customerEmail: input.customerEmail?.trim().toLowerCase() || undefined,
        customerWhatsapp: input.customerWhatsapp.trim(),
        shippingAddress:
          input.deliveryMethod === 'PICKUP'
            ? `Ambil di ${branch.name}`
            : input.shippingAddress.trim(),
        buyerNote: combinedBuyerNote,
        deliveryMethod: shipping.deliveryMethod,
        distanceKm: shipping.distanceKm,
        shippingNote: shipping.shippingNote,
        courierName: shipping.courierLabel,
        itemsSubtotal,
        discountTotal,
        voucherCode: appliedVoucherCode,
        taxTotal,
        shippingCost: shipping.cost,
        gatewayAdminFee: gatewayFee,
        grandTotal,
        paidAmount,
        remainingBalance,
        totalCogs,
        items: lineItems,
        payments,
        resellerAccountId: isResellerOrder && staffSession ? staffSession.accountId : undefined,
        resellerUsername: isResellerOrder && staffSession ? staffSession.username : undefined,
        resellerName: isResellerOrder && staffSession ? staffSession.fullName : undefined,
        createdAt: nowIso,
      };

      draft.orders.unshift(order);
      upsertCustomerFromOrderDraft(draft, order);

      const journal = generateDoubleEntryJournalForOrder(
        order,
        draft.journals.length + 1,
        draft.storeSettings.taxName,
        draft.storeSettings.taxRatePercent
      );
      draft.journals.unshift(journal);

      if (staffSession) {
        appendAuditDraft(
          draft,
          actorFromSession(staffSession),
          branch.id,
          'MANUAL_ORDER_CREATED',
          'Order',
          order.orderCode,
          `Pesanan manual (${order.channel}) ${order.orderCode} atas nama ${order.customerName} senilai Rp ${order.grandTotal} dibuat.`
        );
      }

      return {
        order,
        journal,
        updatedStocks: draft.stocks,
        updatedVariants: draft.variants,
      };
    });
  }

  /**
   * Processes a POS transaction (supports split payment, pickup/courier/manual shipping,
   * optional tax, shift totals update, and idempotent offlineClientTxId deduplication).
   */
  recordPosTransaction(
    input: PosTransactionInput,
    session: StaffSessionInfo
  ): {
    duplicate: boolean;
    order: OrderItemRecord;
    journal?: JournalEntryItem;
    shifts: PosShiftItem[];
    stocks: BranchStockItem[];
  } {
    return this.store.transaction((draft) => {
      if (input.offlineClientTxId) {
        const existing = draft.orders.find(
          (o) => o.offlineClientTxId === input.offlineClientTxId
        );
        if (existing || draft.syncedOfflineTxIds.includes(input.offlineClientTxId)) {
          return {
            duplicate: true,
            order: existing!,
            shifts: draft.shifts,
            stocks: draft.stocks,
          };
        }
      }

      if (!input.items || input.items.length === 0) {
        throw new Error('Keranjang kasir kosong.');
      }

      const branch = draft.branches.find((b) => b.id === input.branchId && b.isActive);
      if (!branch) throw new Error('Cabang kasir tidak valid atau nonaktif.');
      assertBranchAccess(session, branch.id);

      // 1. Aggregate duplicate variantIds & validate branch stock / active status / PO quota
      const aggregatedPosQty = new Map<string, number>();
      for (const reqItem of input.items) {
        if (!Number.isInteger(reqItem.qty) || reqItem.qty <= 0) {
          throw new Error('Jumlah barang kasir harus bilangan bulat positif.');
        }
        aggregatedPosQty.set(
          reqItem.variantId,
          (aggregatedPosQty.get(reqItem.variantId) ?? 0) + reqItem.qty
        );
      }

      const nowIso = input.createdAt || new Date().toISOString();
      const posReferenceDate = !Number.isNaN(Date.parse(nowIso)) ? new Date(nowIso) : new Date();
      let hasPosReady = false;
      let hasPosPreorder = false;
      for (const [variantId, totalQty] of aggregatedPosQty.entries()) {
        const variant = draft.variants.find(
          (v) => v.id === variantId && v.isActive !== false
        );
        if (!variant) {
          throw new Error(`Produk ${variantId} tidak ditemukan atau tidak aktif.`);
        }
        if (variant.isPreorder) {
          if (isPreorderClosed(variant.preorderClosesAt, posReferenceDate)) {
            throw new Error(
              `Batch Pre-Order ${variant.productName} sudah ditutup (${variant.preorderClosesAt}).`
            );
          }
          hasPosPreorder = true;
          const maxQuota = variant.preorderMaxQuota ?? 0;
          const reserved = variant.preorderReservedQty ?? 0;
          if (maxQuota > 0 && reserved + totalQty > maxQuota) {
            throw new Error(
              `Kuota Pre-Order ${variant.productName} tersisa ${Math.max(0, maxQuota - reserved)} slot.`
            );
          }
        } else {
          hasPosReady = true;
          const stock = draft.stocks.find(
            (s) => s.branchId === branch.id && s.variantId === variant.id
          );
          const available = stock ? stock.physicalQty - stock.lockedQty : 0;
          if (!stock || available < totalQty) {
            throw new Error(
              `Stok ${variant.productName} di ${branch.name} tidak mencukupi (tersedia ${available}).`
            );
          }
        }
      }

      const orderCode = `POS-${branch.code.replace(/[^A-Z0-9]/g, '').slice(0, 4)}-${uniqueSuffix()}`;
      const lineItems: OrderLineItem[] = [];
      const matchedPosCustomer = findMatchingCustomer(draft.customers, input.customerWhatsapp);

      for (const reqItem of input.items) {
        const variant = draft.variants.find((v) => v.id === reqItem.variantId)!;
        const aggQty = aggregatedPosQty.get(variant.id) ?? reqItem.qty;
        const requestedTier = reqItem.tierType ?? PriceTierType.RETAIL;
        const effectivePosTier =
          requestedTier === PriceTierType.RETAIL &&
          matchedPosCustomer &&
          matchedPosCustomer.tier !== PriceTierType.RETAIL
            ? matchedPosCustomer.tier
            : requestedTier;
        const unitPrice = resolveUnitPrice(
          variant,
          aggQty,
          effectivePosTier,
          draft.storeSettings.enabledPriceTiers
        );
        const lineSubtotal = decMulInt(unitPrice, reqItem.qty);

        if (variant.isPreorder) {
          variant.preorderReservedQty = (variant.preorderReservedQty ?? 0) + reqItem.qty;
          lineItems.push({
            variantId: variant.id,
            sku: variant.sku,
            productName: variant.productName,
            variantName: variant.variantName,
            binLocation: 'ZONE-PO',
            isPreorder: true,
            qty: reqItem.qty,
            unitPrice,
            lineSubtotal,
            unitCogs: '0.00',
            lineCogs: '0.00',
            weightGramsTotal: variant.weightGrams * reqItem.qty,
          });
        } else {
          const stock = draft.stocks.find(
            (s) => s.branchId === branch.id && s.variantId === variant.id
          )!;
          const valuation = consumeStockCost(branch, stock, reqItem.qty);
          stock.physicalQty = Math.max(0, stock.physicalQty - reqItem.qty);
          stock.soldQtyCumulative += reqItem.qty;
          stock.fifoBatches = valuation.updatedBatches;
          stock.version += 1;
          stock.lastSyncedAt = nowIso;

          lineItems.push({
            variantId: variant.id,
            sku: variant.sku,
            productName: variant.productName,
            variantName: variant.variantName,
            binLocation: stock.binLocation,
            isPreorder: false,
            qty: reqItem.qty,
            unitPrice,
            lineSubtotal,
            unitCogs: valuation.unitCogsAverage,
            lineCogs: valuation.totalCogs,
            weightGramsTotal: variant.weightGrams * reqItem.qty,
          });

          draft.movements.unshift({
            id: `sm-pos-${uniqueSuffix()}-${variant.sku}`,
            branchId: branch.id,
            sku: variant.sku,
            productName: variant.productName,
            movementType: 'SALE_OUT_POS',
            qtyDelta: -reqItem.qty,
            qtyAfter: stock.physicalQty,
            unitCost: valuation.unitCogsAverage,
            notes: `POS ${orderCode}`,
            createdAt: nowIso,
          });
        }
      }

      const itemsSubtotal = decSum(lineItems.map((l) => l.lineSubtotal));
      const manualPosDiscount = input.discountTotal ? decAdd(input.discountTotal, '0.00') : '0.00';
      if (decCompare(manualPosDiscount, '0.00') < 0 || decCompare(manualPosDiscount, itemsSubtotal) > 0) {
        throw new Error('Diskon tidak valid.');
      }

      let appliedPosVoucherCode: string | undefined;
      let posVoucherDiscount: DecimalStr = '0.00';
      if (input.voucherCode?.trim()) {
        const normCode = input.voucherCode.trim().toUpperCase();
        const voucher = draft.vouchers.find((v) => v.code.toUpperCase() === normCode);
        if (!voucher) {
          throw new Error(`Kode voucher "${normCode}" tidak ditemukan.`);
        }
        const txDate = new Date(nowIso);
        const vRes = calculateVoucherDiscount(
          voucher,
          itemsSubtotal,
          Number.isNaN(txDate.getTime()) ? new Date() : txDate
        );
        if (!vRes.valid) {
          throw new Error(vRes.error || 'Voucher tidak dapat digunakan.');
        }
        const remainingForVoucher = decSub(itemsSubtotal, manualPosDiscount);
        if (decCompare(remainingForVoucher, '0.00') > 0) {
          posVoucherDiscount =
            decCompare(vRes.discountAmount, remainingForVoucher) > 0
              ? remainingForVoucher
              : vRes.discountAmount;
          appliedPosVoucherCode = voucher.code;
          voucher.usedCount += 1;
        }
      }
      const discountTotal = decAdd(manualPosDiscount, posVoucherDiscount);

      const deliveryMethod: DeliveryMethod = input.deliveryMethod ?? 'PICKUP';
      const shipping = calculateUmkmShippingFee(
        deliveryMethod,
        input.distanceKm ?? 0,
        draft.storeSettings,
        input.manualShippingCost !== undefined || input.shippingNote
          ? { cost: input.manualShippingCost, shippingNote: input.shippingNote }
          : undefined
      );

      const taxableBase = decSub(itemsSubtotal, discountTotal);
      const taxTotal = calculateOptionalTax(taxableBase, draft.storeSettings);
      const grandTotal = decSum([taxableBase, taxTotal, shipping.cost]);
      const totalCogs = decSum(lineItems.map((l) => l.lineCogs));

      const isZeroTotal = decCompare(grandTotal, '0.00') === 0;
      const splits: PaymentSplit[] = isZeroTotal
        ? []
        : (input.payments ?? [])
            .filter((p) => decCompare(p.amount, '0.00') > 0)
            .map((p, idx) => {
              if (!isPaymentMethodEnabled(p.method, draft.storeSettings)) {
                throw new Error(`Metode pembayaran ${p.method} sedang dinonaktifkan oleh toko.`);
              }
              const normalizedAmt = decAdd(p.amount, '0.00');
              return {
                method: p.method,
                amount: normalizedAmt,
                gatewayFee: calculateGatewayFee(p.method, normalizedAmt),
                idempotencyKey: p.idempotencyKey || `pos-${orderCode}-${idx}`,
              };
            });

      const nonCashTotalSubmitted = decSum(
        splits.filter((p) => p.method !== PaymentMethod.CASH).map((p) => p.amount)
      );
      if (!isZeroTotal && decCompare(nonCashTotalSubmitted, grandTotal) > 0) {
        throw new Error('Nominal pembayaran non-tunai tidak boleh melebihi total tagihan.');
      }

      const rawPaidSum = decSum(splits.map((p) => p.amount));
      const isCod = !isZeroTotal && deliveryMethod === 'COD' && decCompare(rawPaidSum, '0.00') === 0;
      if (isCod && !isPaymentMethodEnabled(PaymentMethod.COD, draft.storeSettings)) {
        throw new Error('Metode pembayaran COD sedang dinonaktifkan oleh toko.');
      }

      if (!isZeroTotal && !isCod && decCompare(rawPaidSum, grandTotal) < 0) {
        throw new Error(
          `Pembayaran kurang (${rawPaidSum}) dari total tagihan (${grandTotal}).`
        );
      }

      // If cash overpaid (kembalian), cap accounting paidAmount to grandTotal
      const paidAmount: DecimalStr = isCod || isZeroTotal ? '0.00' : grandTotal;
      const remainingBalance: DecimalStr = isCod ? grandTotal : '0.00';
      const gatewayAdminFee = isZeroTotal ? '0.00' : decSum(splits.map((p) => p.gatewayFee));

      const isPurePosPreorder = hasPosPreorder && !hasPosReady;
      const matchedShift = input.posShiftId
        ? draft.shifts.find(
            (s) => s.id === input.posShiftId && s.branchId === branch.id && s.status === 'OPEN'
          )
        : undefined;

      const order: OrderItemRecord = {
        id: `ord-pos-${uniqueSuffix()}`,
        orderCode,
        branchId: branch.id,
        branchName: branch.name,
        channel: SalesChannel.POS,
        orderType: isPurePosPreorder ? OrderType.PRE_ORDER : OrderType.READY_STOCK,
        status: isCod
          ? OrderStatus.PENDING
          : hasPosPreorder
            ? OrderStatus.PAID
            : OrderStatus.COMPLETED,
        preorderPaymentOption: isPurePosPreorder ? PreOrderPaymentOption.FULL_PAYMENT : undefined,
        customerName: input.customerName?.trim() || 'Pelanggan Walk-In',
        customerWhatsapp: input.customerWhatsapp?.trim() || '-',
        shippingAddress:
          deliveryMethod === 'PICKUP'
            ? `Ambil di ${branch.name}`
            : input.shippingAddress?.trim() || branch.city,
        buyerNote: input.buyerNote?.trim() || '',
        deliveryMethod: shipping.deliveryMethod,
        distanceKm: shipping.distanceKm,
        shippingNote: shipping.shippingNote,
        courierName: shipping.courierLabel,
        itemsSubtotal,
        discountTotal,
        voucherCode: appliedPosVoucherCode,
        taxTotal,
        shippingCost: shipping.cost,
        gatewayAdminFee,
        grandTotal,
        paidAmount,
        remainingBalance,
        totalCogs,
        items: lineItems,
        payments: splits,
        offlineClientTxId: input.offlineClientTxId,
        offlineQueued: Boolean(input.offlineClientTxId),
        posShiftId: matchedShift?.id,
        createdAt: nowIso,
      };

      draft.orders.unshift(order);
      upsertCustomerFromOrderDraft(draft, order);
      if (input.offlineClientTxId) {
        draft.syncedOfflineTxIds.push(input.offlineClientTxId);
      }

      const journal = generateDoubleEntryJournalForOrder(
        order,
        draft.journals.length + 1,
        draft.storeSettings.taxName,
        draft.storeSettings.taxRatePercent
      );
      draft.journals.unshift(journal);

      // Update active POS shift totals (strictly scoped to the same branchId!)
      if (matchedShift) {
        const cappedNonCash =
          decCompare(nonCashTotalSubmitted, paidAmount) > 0 ? paidAmount : nonCashTotalSubmitted;
        const cashPaid =
          isCod || isZeroTotal
            ? '0.00'
            : decCompare(decSub(paidAmount, cappedNonCash), '0.00') > 0
              ? decSub(paidAmount, cappedNonCash)
              : '0.00';
        matchedShift.totalCashSales = decAdd(matchedShift.totalCashSales, cashPaid);
        matchedShift.totalNonCashSales = decAdd(matchedShift.totalNonCashSales, cappedNonCash);
        matchedShift.expectedCash = recomputeShiftExpectedCash(matchedShift);
        matchedShift.transactionCount += 1;
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        branch.id,
        input.offlineClientTxId ? 'POS_OFFLINE_SYNC' : 'POS_SALE',
        'Order',
        order.orderCode,
        `Transaksi kasir ${order.orderCode} senilai Rp ${order.grandTotal} tercatat.`
      );

      return {
        duplicate: false,
        order,
        journal,
        shifts: draft.shifts,
        stocks: draft.stocks,
      };
    });
  }

  syncOfflinePosTransactions(
    transactions: PosTransactionInput[],
    session: StaffSessionInfo
  ): {
    syncedCount: number;
    duplicateCount: number;
    failed: Array<{ offlineClientTxId?: string; error: string }>;
    orders: OrderItemRecord[];
  } {
    let syncedCount = 0;
    let duplicateCount = 0;
    const failed: Array<{ offlineClientTxId?: string; error: string }> = [];
    const orders: OrderItemRecord[] = [];

    for (const tx of transactions) {
      try {
        const result = this.recordPosTransaction(tx, session);
        if (result.duplicate) {
          duplicateCount += 1;
        } else {
          syncedCount += 1;
        }
        if (result.order) orders.push(result.order);
      } catch (err) {
        failed.push({
          offlineClientTxId: tx.offlineClientTxId,
          error: err instanceof Error ? err.message : 'Gagal menyinkronkan transaksi offline.',
        });
      }
    }

    return { syncedCount, duplicateCount, failed, orders };
  }

  openPosShift(
    input: { branchId: string; cashierName: string; openingCash: DecimalStr },
    session: StaffSessionInfo
  ): PosShiftItem {
    return this.store.transaction((draft) => {
      const branch = draft.branches.find((b) => b.id === input.branchId && b.isActive);
      if (!branch) throw new Error('Cabang shift tidak ditemukan atau sedang nonaktif.');
      assertBranchAccess(session, branch.id);
      const normalizedCash = decAdd(input.openingCash, '0.00');
      if (decCompare(normalizedCash, '0.00') < 0) {
        throw new Error('Modal awal kas tidak boleh negatif.');
      }
      const shift: PosShiftItem = {
        id: `shf-${uniqueSuffix()}`,
        shiftCode: `SHF-${branch.code.slice(0, 3)}-${String(Math.floor(100 + Math.random() * 899))}`,
        branchId: branch.id,
        cashierName: input.cashierName.trim() || session.fullName,
        status: 'OPEN',
        openingCash: normalizedCash,
        totalCashSales: '0.00',
        totalNonCashSales: '0.00',
        expectedCash: normalizedCash,
        transactionCount: 0,
        cashMovements: [],
        openedAt: new Date().toISOString(),
      };
      draft.shifts.unshift(shift);
      appendAuditDraft(
        draft,
        actorFromSession(session),
        branch.id,
        'POS_SHIFT_OPEN',
        'PosShift',
        shift.shiftCode,
        `Shift ${shift.shiftCode} dibuka oleh ${shift.cashierName} dengan modal awal Rp ${shift.openingCash}.`
      );
      return shift;
    });
  }

  /**
   * Records petty cash in/out or mid-shift bank drop inside an OPEN POS shift,
   * recalculates expectedCash, and posts a balanced Double-Entry GL journal.
   */
  recordShiftCashMovement(
    shiftId: string,
    input: {
      type: 'CASH_IN' | 'CASH_OUT' | 'BANK_DROP';
      amount: DecimalStr;
      category: string;
      notes: string;
    },
    session: StaffSessionInfo
  ): { shift: PosShiftItem; movement: PosShiftCashMovement; journal: JournalEntryItem } {
    return this.store.transaction((draft) => {
      const shift = draft.shifts.find((s) => s.id === shiftId);
      if (!shift) throw new Error('Shift kasir tidak ditemukan.');
      assertBranchAccess(session, shift.branchId);
      if (shift.status !== 'OPEN') {
        throw new Error('Mutasi kas hanya bisa dicatat pada shift yang masih BUKA.');
      }
      const amount = decAdd(input.amount, '0.00');
      if (decCompare(amount, '0.00') <= 0) {
        throw new Error('Nominal mutasi kas harus lebih dari Rp 0.');
      }
      if (input.type !== 'CASH_IN' && decCompare(amount, shift.expectedCash) > 0) {
        throw new Error(
          `Kas laci tidak mencukupi (kas di sistem saat ini Rp ${shift.expectedCash}).`
        );
      }

      const branch = draft.branches.find((b) => b.id === shift.branchId);
      const movement: PosShiftCashMovement = {
        id: `cmv-${uniqueSuffix()}`,
        type: input.type,
        amount,
        category: input.category.trim().slice(0, 48) || (input.type === 'BANK_DROP' ? 'Setoran Kas' : 'Operasional Kasir'),
        notes: input.notes.trim().slice(0, 180) || '-',
        recordedBy: session.fullName,
        createdAt: new Date().toISOString(),
      };
      if (!Array.isArray(shift.cashMovements)) {
        shift.cashMovements = [];
      }
      shift.cashMovements.unshift(movement);
      shift.expectedCash = recomputeShiftExpectedCash(shift);

      const journal = generateShiftCashMovementJournal({
        branchId: shift.branchId,
        branchName: branch?.name ?? shift.branchId,
        shiftCode: shift.shiftCode,
        movement,
        journalSequence: draft.journals.length + 1,
      });
      draft.journals.unshift(journal);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        shift.branchId,
        `POS_SHIFT_${input.type}`,
        'PosShift',
        shift.shiftCode,
        `${input.type === 'CASH_IN' ? 'Kas masuk' : input.type === 'BANK_DROP' ? 'Setor kas' : 'Kas keluar'} shift ${shift.shiftCode} Rp ${amount} (${movement.category}): ${movement.notes}`
      );

      return { shift, movement, journal };
    });
  }

  closePosShift(
    shiftId: string,
    actualClosingCash: DecimalStr,
    session: StaffSessionInfo
  ): PosShiftItem {
    return this.store.transaction((draft) => {
      const shift = draft.shifts.find((s) => s.id === shiftId);
      if (!shift) throw new Error('Shift kasir tidak ditemukan.');
      assertBranchAccess(session, shift.branchId);
      if (shift.status === 'CLOSED') throw new Error('Shift kasir sudah ditutup sebelumnya.');
      const actual = decAdd(actualClosingCash, '0.00');
      const variance = decSub(actual, shift.expectedCash);
      shift.status = 'CLOSED';
      shift.actualClosingCash = actual;
      shift.cashVariance = variance;
      shift.closedAt = new Date().toISOString();

      // Post balanced Cash Variance GL entry when physical drawer differs from system cash
      if (decCompare(variance, '0.00') !== 0) {
        const branch = draft.branches.find((b) => b.id === shift.branchId);
        const isOverage = decCompare(variance, '0.00') > 0;
        const absVar = isOverage ? variance : decSub('0.00', variance);
        const seq = draft.journals.length + 1;
        draft.journals.unshift({
          id: `jrn-shf-${Date.now()}-${seq}`,
          journalNumber: `JV-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`,
          branchId: shift.branchId,
          branchName: branch?.name ?? shift.branchId,
          entryDate: shift.closedAt,
          description: `Selisih Kas Tutup Shift ${shift.shiftCode} (${isOverage ? '+' : '-'}Rp ${absVar})`,
          referenceType: 'POS_CASH_VARIANCE',
          referenceId: shift.shiftCode,
          status: JournalStatus.POSTED,
          totalDebit: absVar,
          totalCredit: absVar,
          lines: isOverage
            ? [
                {
                  accountCode: '1101',
                  accountName: 'Kas Laci Cabang (POS)',
                  accountType: AccountType.ASSET,
                  debit: absVar,
                  credit: '0.00',
                  memo: `Kelebihan kas fisik shift ${shift.shiftCode}`,
                },
                {
                  accountCode: '4103',
                  accountName: 'Pendapatan Selisih Kas (POS)',
                  accountType: AccountType.REVENUE,
                  debit: '0.00',
                  credit: absVar,
                  memo: `Selisih lebih kas laci ${shift.cashierName}`,
                },
              ]
            : [
                {
                  accountCode: '6103',
                  accountName: 'Beban Selisih Kas (POS)',
                  accountType: AccountType.EXPENSE,
                  debit: absVar,
                  credit: '0.00',
                  memo: `Kekurangan kas fisik shift ${shift.shiftCode}`,
                },
                {
                  accountCode: '1101',
                  accountName: 'Kas Laci Cabang (POS)',
                  accountType: AccountType.ASSET,
                  debit: '0.00',
                  credit: absVar,
                  memo: `Penyesuaian kas laci ${shift.cashierName}`,
                },
              ],
        });
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        shift.branchId,
        'POS_SHIFT_CLOSE',
        'PosShift',
        shift.shiftCode,
        `Shift ${shift.shiftCode} ditutup. Kas sistem ${shift.expectedCash}, fisik ${actual}, selisih ${variance}.`
      );
      return shift;
    });
  }

  adjustInventory(
    input: {
      branchId: string;
      variantId: string;
      qtyDelta: number;
      unitCost: DecimalStr;
      notes: string;
    },
    session: StaffSessionInfo
  ): {
    stock: BranchStockItem;
    movement: StockMovementItem;
    journal?: JournalEntryItem;
  } {
    return this.store.transaction((draft) => {
      if (!Number.isInteger(input.qtyDelta) || input.qtyDelta === 0) {
        throw new Error('Perubahan stok harus bilangan bulat bukan nol.');
      }
      const branch = draft.branches.find((b) => b.id === input.branchId);
      const variant = draft.variants.find((v) => v.id === input.variantId);
      if (!branch || !variant) throw new Error('Cabang atau varian produk tidak ditemukan.');
      assertBranchAccess(session, branch.id);

      let stock = draft.stocks.find(
        (s) => s.branchId === branch.id && s.variantId === variant.id
      );
      if (!stock) {
        stock = {
          branchId: branch.id,
          variantId: variant.id,
          physicalQty: 0,
          lockedQty: 0,
          soldQtyCumulative: 0,
          reorderPoint: 5,
          binLocation: `${branch.code.slice(0, 3)}-R01`,
          weightedAvgCost: variant.defaultCostPrice,
          fifoBatches: [],
          version: 1,
          lastSyncedAt: new Date().toISOString(),
        };
        draft.stocks.push(stock);
      }

      // Hanya Admin yang dapat memasukkan HPP kustom; Restocker otomatis mengikuti HPP sistem
      const hasExplicitUnitCost =
        session.role === 'ADMIN' &&
        Boolean(input.unitCost) &&
        decCompare(decAdd(input.unitCost!, '0.00'), '0.00') > 0;
      const fallbackCost =
        decCompare(decAdd(stock.weightedAvgCost || '0.00', '0.00'), '0.00') > 0
          ? decAdd(stock.weightedAvgCost, '0.00')
          : decAdd(variant.defaultCostPrice || '0.00', '0.00');
      const cost = hasExplicitUnitCost ? decAdd(input.unitCost!, '0.00') : fallbackCost;
      const nextQty = stock.physicalQty + input.qtyDelta;
      if (nextQty < stock.lockedQty) {
        const maxReducible = Math.max(0, stock.physicalQty - stock.lockedQty);
        throw new Error(
          `Stok tersedia tidak mencukupi untuk dikurangi ${Math.abs(input.qtyDelta)} pcs (tersedia ${maxReducible} pcs, terkunci ${stock.lockedQty} pcs).`
        );
      }

      let effectiveUnitCost = cost;
      if (input.qtyDelta > 0) {
        stock.weightedAvgCost = calculateWeightedAverageCost(
          stock.physicalQty,
          stock.weightedAvgCost,
          input.qtyDelta,
          cost
        );
        stock.fifoBatches.push({
          id: `fb-${uniqueSuffix()}`,
          batchRef: `ADJ-${uniqueSuffix().slice(-6)}`,
          remainingQty: input.qtyDelta,
          unitCost: cost,
          receivedAt: new Date().toISOString().slice(0, 10),
        });
      } else {
        const valuation = consumeStockCost(branch, stock, Math.abs(input.qtyDelta));
        stock.fifoBatches = valuation.updatedBatches;
        effectiveUnitCost = hasExplicitUnitCost
          ? cost
          : decCompare(valuation.unitCogsAverage, '0.00') > 0
            ? valuation.unitCogsAverage
            : cost;
      }

      // Exact qtyAfter from mutated stock (fixes stale-state bug)
      stock.physicalQty = nextQty;
      stock.version += 1;
      stock.lastSyncedAt = new Date().toISOString();

      const movement: StockMovementItem = {
        id: `sm-adj-${uniqueSuffix()}`,
        branchId: branch.id,
        sku: variant.sku,
        productName: variant.productName,
        movementType: input.qtyDelta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        qtyDelta: input.qtyDelta,
        qtyAfter: stock.physicalQty,
        unitCost: effectiveUnitCost,
        notes: input.notes.trim() || 'Penyesuaian stok cabang',
        createdAt: new Date().toISOString(),
      };
      draft.movements.unshift(movement);

      let journal: JournalEntryItem | undefined;
      if (decCompare(effectiveUnitCost, '0.00') > 0) {
        journal = generateInventoryAdjustmentJournal({
          branchId: branch.id,
          branchName: branch.name,
          sku: variant.sku,
          productName: variant.productName,
          qtyDelta: input.qtyDelta,
          unitCost: effectiveUnitCost,
          notes: movement.notes,
          journalSequence: draft.journals.length + 1,
        });
        draft.journals.unshift(journal);
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        branch.id,
        'MANUAL_STOCK_ADJUST',
        'BranchStock',
        variant.sku,
        `Penyesuaian stok ${variant.sku} (${input.qtyDelta > 0 ? `+${input.qtyDelta}` : input.qtyDelta} pcs -> sisa ${stock.physicalQty}): ${movement.notes}`
      );

      return { stock, movement, journal };
    });
  }

  transferInventory(
    input: {
      fromBranchId: string;
      toBranchId: string;
      variantId: string;
      qty: number;
    },
    session: StaffSessionInfo
  ): {
    sourceStock: BranchStockItem;
    targetStock: BranchStockItem;
    movements: StockMovementItem[];
  } {
    return this.store.transaction((draft) => {
      if (input.fromBranchId === input.toBranchId) {
        throw new Error('Cabang asal dan tujuan harus berbeda.');
      }
      if (!Number.isInteger(input.qty) || input.qty <= 0) {
        throw new Error('Jumlah mutasi harus bilangan bulat positif.');
      }
      const fromBranch = draft.branches.find((b) => b.id === input.fromBranchId);
      const toBranch = draft.branches.find((b) => b.id === input.toBranchId);
      const variant = draft.variants.find((v) => v.id === input.variantId);
      if (!fromBranch || !toBranch || !variant) {
        throw new Error('Cabang atau produk mutasi tidak ditemukan.');
      }
      if (!fromBranch.isActive || !toBranch.isActive) {
        throw new Error('Cabang asal dan tujuan harus dalam status aktif untuk mutasi stok.');
      }

      const sourceStock = draft.stocks.find(
        (s) => s.branchId === fromBranch.id && s.variantId === variant.id
      );
      if (!sourceStock || sourceStock.physicalQty - sourceStock.lockedQty < input.qty) {
        throw new Error(
          `Stok tersedia di ${fromBranch.name} tidak mencukupi untuk transfer ${input.qty} pcs.`
        );
      }

      let targetStock = draft.stocks.find(
        (s) => s.branchId === toBranch.id && s.variantId === variant.id
      );
      if (!targetStock) {
        targetStock = {
          branchId: toBranch.id,
          variantId: variant.id,
          physicalQty: 0,
          lockedQty: 0,
          soldQtyCumulative: 0,
          reorderPoint: 5,
          binLocation: `${toBranch.code.slice(0, 3)}-R01`,
          weightedAvgCost: sourceStock.weightedAvgCost,
          fifoBatches: [],
          version: 1,
          lastSyncedAt: new Date().toISOString(),
        };
        draft.stocks.push(targetStock);
      }

      const valuation = consumeStockCost(fromBranch, sourceStock, input.qty);
      const transferUnitCost = valuation.unitCogsAverage;
      const transferTotalCost = valuation.totalCogs;

      sourceStock.physicalQty -= input.qty;
      sourceStock.fifoBatches = valuation.updatedBatches;
      sourceStock.version += 1;
      sourceStock.lastSyncedAt = new Date().toISOString();

      targetStock.weightedAvgCost = calculateWeightedAverageCost(
        targetStock.physicalQty,
        targetStock.weightedAvgCost,
        input.qty,
        transferUnitCost
      );
      targetStock.physicalQty += input.qty;
      targetStock.fifoBatches.push({
        id: `fb-tr-${uniqueSuffix()}`,
        batchRef: `TR-${fromBranch.code}`,
        remainingQty: input.qty,
        unitCost: transferUnitCost,
        receivedAt: new Date().toISOString().slice(0, 10),
      });
      targetStock.version += 1;
      targetStock.lastSyncedAt = new Date().toISOString();

      const nowIso = new Date().toISOString();
      const mvOut: StockMovementItem = {
        id: `sm-trout-${uniqueSuffix()}`,
        branchId: fromBranch.id,
        sku: variant.sku,
        productName: variant.productName,
        movementType: 'TRANSFER_OUT',
        qtyDelta: -input.qty,
        qtyAfter: sourceStock.physicalQty,
        unitCost: transferUnitCost,
        notes: `Mutasi keluar ke ${toBranch.code}`,
        createdAt: nowIso,
      };
      const mvIn: StockMovementItem = {
        id: `sm-trin-${uniqueSuffix()}`,
        branchId: toBranch.id,
        sku: variant.sku,
        productName: variant.productName,
        movementType: 'TRANSFER_IN',
        qtyDelta: input.qty,
        qtyAfter: targetStock.physicalQty,
        unitCost: transferUnitCost,
        notes: `Mutasi masuk dari ${fromBranch.code}`,
        createdAt: nowIso,
      };
      draft.movements.unshift(mvIn, mvOut);

      // Post balanced inter-branch clearing GL entries (1199) so each branch Balance Sheet stays accurate
      // and consolidated 1199 nets cleanly to 0.00
      if (decCompare(transferTotalCost, '0.00') > 0) {
        const transferRef = `TRF-${uniqueSuffix().slice(-6)}`;
        const seqOut = draft.journals.length + 1;
        const jrnOut: JournalEntryItem = {
          id: `jrn-trout-${uniqueSuffix()}-${seqOut}`,
          journalNumber: `JV-${new Date().getFullYear()}-${String(seqOut).padStart(4, '0')}`,
          branchId: fromBranch.id,
          branchName: fromBranch.name,
          entryDate: nowIso,
          description: `Mutasi Stok Keluar ${variant.sku} (${input.qty} pcs) ke ${toBranch.code}`,
          referenceType: 'STOCK_TRANSFER',
          referenceId: transferRef,
          status: JournalStatus.POSTED,
          totalDebit: transferTotalCost,
          totalCredit: transferTotalCost,
          lines: [
            {
              accountCode: '1199',
              accountName: 'Rekening Perantara Mutasi Antar Cabang',
              accountType: AccountType.ASSET,
              debit: transferTotalCost,
              credit: '0.00',
              memo: `Kirim ${input.qty} pcs ${variant.sku} ke ${toBranch.name}`,
            },
            {
              accountCode: '1201',
              accountName: 'Persediaan Barang Dagang',
              accountType: AccountType.ASSET,
              debit: '0.00',
              credit: transferTotalCost,
              memo: `Pengurangan stok cabang asal ${fromBranch.code}`,
            },
          ],
        };
        const seqIn = draft.journals.length + 2;
        const jrnIn: JournalEntryItem = {
          id: `jrn-trin-${uniqueSuffix()}-${seqIn}`,
          journalNumber: `JV-${new Date().getFullYear()}-${String(seqIn).padStart(4, '0')}`,
          branchId: toBranch.id,
          branchName: toBranch.name,
          entryDate: nowIso,
          description: `Mutasi Stok Masuk ${variant.sku} (${input.qty} pcs) dari ${fromBranch.code}`,
          referenceType: 'STOCK_TRANSFER',
          referenceId: transferRef,
          status: JournalStatus.POSTED,
          totalDebit: transferTotalCost,
          totalCredit: transferTotalCost,
          lines: [
            {
              accountCode: '1201',
              accountName: 'Persediaan Barang Dagang',
              accountType: AccountType.ASSET,
              debit: transferTotalCost,
              credit: '0.00',
              memo: `Terima ${input.qty} pcs ${variant.sku} dari ${fromBranch.name}`,
            },
            {
              accountCode: '1199',
              accountName: 'Rekening Perantara Mutasi Antar Cabang',
              accountType: AccountType.ASSET,
              debit: '0.00',
              credit: transferTotalCost,
              memo: `Penyeimbang mutasi antar cabang ${fromBranch.code} -> ${toBranch.code}`,
            },
          ],
        };
        draft.journals.unshift(jrnIn, jrnOut);
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        fromBranch.id,
        'STOCK_TRANSFER',
        'StockTransfer',
        variant.sku,
        `Mutasi ${input.qty} pcs ${variant.sku} dari ${fromBranch.code} (sisa ${sourceStock.physicalQty}) ke ${toBranch.code} (jadi ${targetStock.physicalQty}).`
      );

      return { sourceStock, targetStock, movements: [mvOut, mvIn] };
    });
  }

  reverseJournal(
    journalId: string,
    session: StaffSessionInfo
  ): { reversal: JournalEntryItem; original: JournalEntryItem } {
    return this.store.transaction((draft) => {
      const original = draft.journals.find((j) => j.id === journalId);
      if (!original) throw new Error('Jurnal tidak ditemukan.');
      if (original.status === JournalStatus.REVERSED) {
        throw new Error('Jurnal sudah pernah dibalik sebelumnya.');
      }
      const reversal = createReversalJournal(original, draft.journals.length + 1);
      original.status = JournalStatus.REVERSED;
      draft.journals.unshift(reversal);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        original.branchId,
        'GL_JOURNAL_REVERSAL',
        'JournalEntry',
        reversal.journalNumber,
        `Jurnal balik ${reversal.journalNumber} dibuat untuk mengoreksi ${original.journalNumber}.`
      );
      return { reversal, original };
    });
  }

  /**
   * Records a daily UMKM operating expense (rent, electricity, packaging, wages, etc.)
   * as an immutable balanced Double-Entry journal (Dr 6101 Expense / Cr 1101 Cash or 1102 Bank).
   */
  recordOperatingExpense(
    input: {
      branchId: string;
      category: string;
      description: string;
      amount: DecimalStr;
      paymentSource: 'CASH' | 'BANK';
    },
    session: StaffSessionInfo
  ): { journal: JournalEntryItem } {
    return this.store.transaction((draft) => {
      const branch = draft.branches.find((b) => b.id === input.branchId);
      if (!branch) throw new Error('Cabang pengeluaran tidak ditemukan.');

      const normalizedAmount = decAdd(input.amount, '0.00');
      if (decCompare(normalizedAmount, '0.00') <= 0) {
        throw new Error('Nominal pengeluaran harus lebih dari Rp 0.');
      }

      const category = input.category.trim().slice(0, 48) || 'Operasional';
      const desc = input.description.trim().slice(0, 180) || `Pengeluaran ${category}`;
      const seq = draft.journals.length + 1;
      const journalNumber = `JV-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`;
      const creditCode = input.paymentSource === 'BANK' ? '1102' : '1101';
      const creditName =
        input.paymentSource === 'BANK' ? 'Bank / Rekening Toko' : 'Kas Cabang (Tunai)';

      const journal: JournalEntryItem = {
        id: `jrn-exp-${uniqueSuffix()}-${seq}`,
        journalNumber,
        branchId: branch.id,
        branchName: branch.name,
        entryDate: new Date().toISOString(),
        description: `Pengeluaran ${category}: ${desc}`,
        referenceType: 'OPERATING_EXPENSE',
        referenceId: `EXP-${uniqueSuffix().slice(-6)}`,
        expenseCategory: category,
        status: JournalStatus.POSTED,
        totalDebit: normalizedAmount,
        totalCredit: normalizedAmount,
        lines: [
          {
            accountCode: '6101',
            accountName: `Beban Operasional (${category})`,
            accountType: AccountType.EXPENSE,
            debit: normalizedAmount,
            credit: '0.00',
            memo: desc,
          },
          {
            accountCode: creditCode,
            accountName: creditName,
            accountType: AccountType.ASSET,
            debit: '0.00',
            credit: normalizedAmount,
            memo: `Pembayaran ${category} (${input.paymentSource})`,
          },
        ],
      };

      draft.journals.unshift(journal);
      appendAuditDraft(
        draft,
        actorFromSession(session),
        branch.id,
        'OPERATING_EXPENSE_RECORDED',
        'JournalEntry',
        journal.journalNumber,
        `Pengeluaran ${category} Rp ${normalizedAmount} (${input.paymentSource}): ${desc}`
      );
      return { journal };
    });
  }

  updateBranchStockMeta(
    input: {
      branchId: string;
      variantId: string;
      reorderPoint?: number;
      binLocation?: string;
    },
    session: StaffSessionInfo
  ): BranchStockItem {
    return this.store.transaction((draft) => {
      const branch = draft.branches.find((b) => b.id === input.branchId);
      const variant = draft.variants.find((v) => v.id === input.variantId);
      if (!branch || !variant) throw new Error('Cabang atau varian produk tidak ditemukan.');
      assertBranchAccess(session, branch.id);

      let stock = draft.stocks.find(
        (s) => s.branchId === branch.id && s.variantId === variant.id
      );
      if (!stock) {
        stock = {
          branchId: branch.id,
          variantId: variant.id,
          physicalQty: 0,
          lockedQty: 0,
          soldQtyCumulative: 0,
          reorderPoint: 5,
          binLocation: `${branch.code.slice(0, 3)}-R01`,
          weightedAvgCost: variant.defaultCostPrice,
          fifoBatches: [],
          version: 1,
          lastSyncedAt: new Date().toISOString(),
        };
        draft.stocks.push(stock);
      }

      if (input.reorderPoint !== undefined) {
        if (!Number.isInteger(input.reorderPoint) || input.reorderPoint < 0 || input.reorderPoint > 100000) {
          throw new Error('Batas stok minimum (reorder point) harus bilangan bulat 0 - 100.000.');
        }
        stock.reorderPoint = input.reorderPoint;
      }
      if (input.binLocation !== undefined) {
        stock.binLocation = input.binLocation.trim().slice(0, 32) || stock.binLocation;
      }
      stock.version += 1;
      stock.lastSyncedAt = new Date().toISOString();

      appendAuditDraft(
        draft,
        actorFromSession(session),
        branch.id,
        'STOCK_META_UPDATED',
        'BranchStock',
        variant.sku,
        `Aturan stok ${variant.sku} di ${branch.code} diperbarui (Min: ${stock.reorderPoint} pcs, Rak: ${stock.binLocation}).`
      );
      return stock;
    });
  }

  bulkImportProducts(
    rows: Array<{
      sku?: string;
      productName: string;
      variantName?: string;
      category?: string;
      basePrice: DecimalStr;
      memberPrice?: DecimalStr;
      wholesalePrice?: DecimalStr;
      wholesaleMinQty?: number;
      defaultCostPrice: DecimalStr;
      weightGrams?: number;
      factoryBarcode?: string;
      initialStock?: number;
    }>,
    session: StaffSessionInfo
  ): {
    createdCount: number;
    skipped: Array<{ row: number; productName: string; reason: string }>;
    createdVariants: ProductVariantItem[];
  } {
    return this.store.transaction((draft) => {
      const createdVariants: ProductVariantItem[] = [];
      const skipped: Array<{ row: number; productName: string; reason: string }> = [];
      const primaryBranch = draft.branches.find((b) => b.isActive) ?? draft.branches[0];

      rows.forEach((row, index) => {
        const rowNum = index + 1;
        const cleanName = row.productName?.trim() || '';
        if (cleanName.length < 2) {
          skipped.push({ row: rowNum, productName: cleanName || '(kosong)', reason: 'Nama produk minimal 2 karakter.' });
          return;
        }
        if (decCompare(row.basePrice, '0.00') <= 0) {
          skipped.push({ row: rowNum, productName: cleanName, reason: 'Harga eceran harus > 0.' });
          return;
        }

        let sku = row.sku?.trim().toUpperCase() || '';
        if (!sku) {
          const prefix = cleanName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PRD';
          let seqNum = draft.variants.length + 1;
          sku = `${prefix}-${String(seqNum).padStart(3, '0')}`;
          while (draft.variants.some((v) => v.sku.toUpperCase() === sku)) {
            seqNum += 1;
            sku = `${prefix}-${String(seqNum).padStart(3, '0')}`;
          }
        }

        if (draft.variants.some((v) => v.sku.toUpperCase() === sku)) {
          skipped.push({ row: rowNum, productName: cleanName, reason: `SKU "${sku}" sudah terdaftar.` });
          return;
        }

        const factoryBarcode = row.factoryBarcode?.trim() || undefined;
        if (
          factoryBarcode &&
          draft.variants.some(
            (v) =>
              v.factoryBarcode?.trim().toLowerCase() === factoryBarcode.toLowerCase() ||
              v.barcode?.trim().toLowerCase() === factoryBarcode.toLowerCase()
          )
        ) {
          skipped.push({
            row: rowNum,
            productName: cleanName,
            reason: `Barcode "${factoryBarcode}" sudah digunakan produk lain.`,
          });
          return;
        }

        const nextIdx = draft.variants.length + 1;
        const stamp = Date.now();
        const id = `var-${stamp}-${nextIdx}`;
        const productId = `prod-${stamp}-${nextIdx}`;
        let internalBarcode = generateInternalStoreBarcode(productId, sku);
        let barcodeSalt = 0;
        while (
          draft.variants.some(
            (v) =>
              v.barcode?.trim().toLowerCase() === internalBarcode.toLowerCase() ||
              v.factoryBarcode?.trim().toLowerCase() === internalBarcode.toLowerCase()
          )
        ) {
          barcodeSalt += 1;
          internalBarcode = generateInternalStoreBarcode(`${productId}-${barcodeSalt}`, sku);
        }
        const normalizedBase = decAdd(row.basePrice, '0.00');
        const normalizedCost = decAdd(row.defaultCostPrice || '0.00', '0.00');

        const variant: ProductVariantItem = {
          id,
          productId,
          sku,
          barcode: internalBarcode,
          factoryBarcode,
          barcodeSource: factoryBarcode ? 'FACTORY' : 'INTERNAL',
          isActive: true,
          productName: cleanName.slice(0, 120),
          category: (row.category?.trim() || 'Umum').slice(0, 64),
          variantName: (row.variantName?.trim() || 'Standar').slice(0, 80),
          accentHex: '#0F766E',
          basePrice: normalizedBase,
          memberPrice:
            row.memberPrice && decCompare(decAdd(row.memberPrice, '0.00'), '0.00') > 0
              ? decAdd(row.memberPrice, '0.00')
              : normalizedBase,
          wholesalePrice:
            row.wholesalePrice && decCompare(decAdd(row.wholesalePrice, '0.00'), '0.00') > 0
              ? decAdd(row.wholesalePrice, '0.00')
              : normalizedBase,
          wholesaleMinQty: Math.max(1, Math.trunc(row.wholesaleMinQty || 5)),
          defaultCostPrice: normalizedCost,
          weightGrams: Math.max(1, Math.trunc(row.weightGrams || 500)),
          lengthCm: 15,
          widthCm: 15,
          heightCm: 15,
          isPreorder: false,
        };

        draft.variants.push(variant);
        createdVariants.push(variant);

        const initialQty = Math.max(0, Math.trunc(row.initialStock || 0));
        const nowIso = new Date().toISOString();
        for (let bIdx = 0; bIdx < draft.branches.length; bIdx += 1) {
          const b = draft.branches[bIdx];
          const qtyForBranch = primaryBranch && b.id === primaryBranch.id ? initialQty : 0;
          draft.stocks.push({
            branchId: b.id,
            variantId: variant.id,
            physicalQty: qtyForBranch,
            lockedQty: 0,
            soldQtyCumulative: 0,
            reorderPoint: 5,
            binLocation: `${b.code.slice(0, 3)}-R${String(nextIdx + bIdx).padStart(2, '0')}`,
            weightedAvgCost: normalizedCost,
            fifoBatches:
              qtyForBranch > 0
                ? [
                    {
                      id: `fb-imp-${variant.id}-${b.id}`,
                      batchRef: `IMP-${sku}`,
                      remainingQty: qtyForBranch,
                      unitCost: normalizedCost,
                      receivedAt: nowIso.slice(0, 10),
                    },
                  ]
                : [],
            version: 1,
            lastSyncedAt: nowIso,
          });
          if (qtyForBranch > 0) {
            draft.movements.unshift({
              id: `sm-imp-${stamp}-${nextIdx}-${bIdx}`,
              branchId: b.id,
              sku: variant.sku,
              productName: variant.productName,
              movementType: 'ADJUSTMENT_IN',
              qtyDelta: qtyForBranch,
              qtyAfter: qtyForBranch,
              unitCost: normalizedCost,
              notes: 'Stok awal impor CSV',
              createdAt: nowIso,
            });
            if (decCompare(normalizedCost, '0.00') > 0) {
              draft.journals.unshift(
                generateInventoryAdjustmentJournal({
                  branchId: b.id,
                  branchName: b.name,
                  sku: variant.sku,
                  productName: variant.productName,
                  qtyDelta: qtyForBranch,
                  unitCost: normalizedCost,
                  notes: 'Stok awal impor CSV',
                  journalSequence: draft.journals.length + 1,
                })
              );
            }
          }
        }
      });

      if (createdVariants.length > 0) {
        appendAuditDraft(
          draft,
          actorFromSession(session),
          'ALL',
          'PRODUCT_BULK_IMPORT',
          'ProductVariant',
          `CSV-${createdVariants.length}`,
          `Impor massal CSV berhasil menambahkan ${createdVariants.length} produk baru (${skipped.length} dilewati).`
        );
      }

      return {
        createdCount: createdVariants.length,
        skipped,
        createdVariants,
      };
    });
  }

  exportStoreBackup() {
    const snap = this.store.getSnapshot();
    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: snap.schemaVersion,
      storeSettings: snap.storeSettings,
      branches: snap.branches,
      variants: snap.variants,
      stocks: snap.stocks,
      movements: snap.movements,
      orders: snap.orders,
      shifts: snap.shifts,
      journals: snap.journals,
      templates: snap.templates,
      inquiries: snap.inquiries,
      auditLogs: snap.auditLogs,
      vouchers: snap.vouchers,
      customers: snap.customers,
      staffAccounts: snap.staffAccounts.map((acc) => ({
        id: acc.id,
        username: acc.username,
        fullName: acc.fullName,
        role: acc.role,
        branchId: acc.branchId,
        whatsappNumber: acc.whatsappNumber,
        status: acc.status,
        createdAt: acc.createdAt,
      })),
    };
  }

  /**
   * Restores store operational data from an exported JSON backup while preserving
   * staff password hashes and revoked tokens so admins are never locked out.
   */
  restoreStoreBackup(
    backup: {
      storeSettings: StoreSettings;
      branches: BranchItem[];
      variants: ProductVariantItem[];
      stocks: BranchStockItem[];
      movements?: StockMovementItem[];
      orders?: OrderItemRecord[];
      shifts?: PosShiftItem[];
      journals?: JournalEntryItem[];
      templates?: MessageTemplateItem[];
      inquiries?: StockInquiryItem[];
      auditLogs?: AuditLogItem[];
      vouchers?: VoucherItem[];
      customers?: CustomerRecord[];
    },
    session: StaffSessionInfo
  ): {
    restoredBranches: number;
    restoredVariants: number;
    restoredOrders: number;
    restoredJournals: number;
  } {
    return this.store.transaction((draft) => {
      if (!Array.isArray(backup.branches) || backup.branches.length === 0) {
        throw new Error('File backup tidak valid: minimal harus berisi 1 cabang toko.');
      }
      if (
        backup.branches.some(
          (b) =>
            !b ||
            typeof b.id !== 'string' ||
            !b.id.trim() ||
            typeof b.code !== 'string' ||
            !b.code.trim() ||
            typeof b.name !== 'string' ||
            !b.name.trim()
        )
      ) {
        throw new Error('File backup tidak valid: data cabang tidak lengkap (id/kode/nama wajib ada).');
      }
      if (!backup.branches.some((b) => b.isActive)) {
        throw new Error('File backup tidak valid: minimal harus ada 1 cabang yang berstatus aktif.');
      }
      if (!backup.storeSettings || typeof backup.storeSettings.storeName !== 'string') {
        throw new Error('File backup tidak valid: pengaturan toko (storeSettings) tidak ditemukan.');
      }
      const decFieldPattern = /^\d+(\.\d{1,2})?$/;
      const numericSettingChecks: Array<[string, unknown]> = [
        ['taxRatePercent', backup.storeSettings.taxRatePercent],
        ['shippingRatePerKm', backup.storeSettings.shippingRatePerKm],
        ['minShippingFee', backup.storeSettings.minShippingFee],
        ['poDpPercent', backup.storeSettings.poDpPercent],
      ];
      for (const [label, val] of numericSettingChecks) {
        if (val !== undefined && (typeof val !== 'string' || !decFieldPattern.test(val.trim()))) {
          throw new Error(`File backup tidak valid: nilai pengaturan "${label}" bukan angka desimal valid.`);
        }
      }

      const validBranchIds = new Set(backup.branches.map((b) => b.id));
      const fallbackBranchId =
        backup.branches.find((b) => b.isActive)?.id ?? backup.branches[0].id;

      draft.storeSettings = {
        ...draft.storeSettings,
        ...backup.storeSettings,
        enabledPaymentMethods: {
          ...draft.storeSettings.enabledPaymentMethods,
          ...(backup.storeSettings.enabledPaymentMethods ?? {}),
        },
        enabledPriceTiers: {
          ...draft.storeSettings.enabledPriceTiers,
          ...(backup.storeSettings.enabledPriceTiers ?? {}),
        },
        updatedAt: new Date().toISOString(),
      };
      draft.branches = backup.branches;
      draft.variants = Array.isArray(backup.variants)
        ? backup.variants.map((v) => ({ ...v, isActive: v.isActive ?? true }))
        : [];
      draft.stocks = Array.isArray(backup.stocks) ? backup.stocks : [];
      draft.movements = Array.isArray(backup.movements) ? backup.movements : [];
      draft.orders = Array.isArray(backup.orders) ? backup.orders : [];
      draft.shifts = Array.isArray(backup.shifts) ? backup.shifts : [];
      draft.journals = Array.isArray(backup.journals) ? backup.journals : [];
      if (Array.isArray(backup.templates) && backup.templates.length > 0) {
        draft.templates = backup.templates;
      }
      draft.inquiries = Array.isArray(backup.inquiries) ? backup.inquiries : [];
      draft.auditLogs = Array.isArray(backup.auditLogs) ? backup.auditLogs : [];
      draft.vouchers = Array.isArray(backup.vouchers) ? backup.vouchers : [];
      draft.customers = Array.isArray(backup.customers) ? backup.customers : [];
      draft.syncedOfflineTxIds = draft.orders
        .map((o) => o.offlineClientTxId)
        .filter((id): id is string => Boolean(id));

      // Keep staff password hashes intact; re-scope non-Admin staff if their previous branch disappeared
      draft.staffAccounts = draft.staffAccounts.map((acc) => {
        if (acc.role === 'ADMIN' || acc.branchId === 'ALL' || validBranchIds.has(acc.branchId)) {
          return acc;
        }
        return { ...acc, branchId: fallbackBranchId };
      });

      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'STORE_BACKUP_RESTORED',
        'StoreBackup',
        draft.storeSettings.storeName,
        `Backup data dipulihkan (${draft.branches.length} cabang, ${draft.variants.length} produk, ${draft.orders.length} pesanan, ${draft.journals.length} jurnal).`
      );

      return {
        restoredBranches: draft.branches.length,
        restoredVariants: draft.variants.length,
        restoredOrders: draft.orders.length,
        restoredJournals: draft.journals.length,
      };
    });
  }

  advanceOrderStatus(
    orderId: string,
    nextStatus: OrderStatus,
    session: StaffSessionInfo,
    options?: { courierName?: string; awbNumber?: string }
  ): { order: OrderItemRecord; journal?: JournalEntryItem } {
    return this.store.transaction((draft) => {
      const order = draft.orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      assertBranchAccess(session, order.branchId);
      if (!canTransitionOrderStatus(order.status, nextStatus)) {
        throw new Error(`Status pesanan tidak dapat diubah dari ${order.status} ke ${nextStatus}.`);
      }
      if (nextStatus === OrderStatus.PAID && decCompare(order.remainingBalance, '0.00') > 0) {
        throw new Error(
          'Gunakan tombol "Konfirmasi Pembayaran" agar uang masuk tercatat resmi ke pembukuan kas/bank.'
        );
      }
      if (
        order.status === OrderStatus.PENDING &&
        nextStatus === OrderStatus.PACKED &&
        order.deliveryMethod !== 'COD' &&
        decCompare(order.paidAmount, '0.00') <= 0
      ) {
        throw new Error(
          'Pesanan belum dibayar. Konfirmasi pembayaran dulu sebelum menandai pesanan Dikemas.'
        );
      }
      if (
        (nextStatus === OrderStatus.SHIPPED || nextStatus === OrderStatus.COMPLETED) &&
        order.orderType === OrderType.PRE_ORDER &&
        order.deliveryMethod !== 'COD' &&
        decCompare(order.remainingBalance, '0.00') > 0
      ) {
        throw new Error(
          'Sisa pelunasan Pre-Order belum lunas. Konfirmasi pembayaran sisa tagihan dulu sebelum mengirim pesanan.'
        );
      }
      order.status = nextStatus;
      if (nextStatus === OrderStatus.SHIPPED) {
        if (options?.courierName?.trim()) {
          order.courierName = options.courierName.trim().slice(0, 80);
        }
        if (options?.awbNumber?.trim()) {
          order.awbNumber = options.awbNumber.trim().slice(0, 64);
        } else if (!order.awbNumber) {
          order.awbNumber = `KRM-${order.branchId.slice(3, 6).toUpperCase()}-${String(Math.floor(100000 + Math.random() * 899999))}`;
        }
      }

      let recognitionJournal: JournalEntryItem | undefined;
      const hasPoItems =
        order.orderType === OrderType.PRE_ORDER || order.items.some((i) => Boolean(i.isPreorder));

      // Auto-settle unpaid COD when marked COMPLETED if not settled earlier
      if (
        nextStatus === OrderStatus.COMPLETED &&
        order.deliveryMethod === 'COD' &&
        decCompare(order.remainingBalance, '0.00') > 0
      ) {
        const settledAmount = order.remainingBalance;
        order.paidAmount = order.grandTotal;
        order.remainingBalance = '0.00';
        order.payments.push({
          method: PaymentMethod.COD,
          amount: settledAmount,
          gatewayFee: '0.00',
          idempotencyKey: `cod-settle-${order.orderCode}-${Date.now()}`,
        });
        const settleJrn = generatePaymentSettlementJournal({
          order,
          amountSettled: settledAmount,
          paymentMethod: PaymentMethod.COD,
          gatewayFee: '0.00',
          journalSequence: draft.journals.length + 1,
          isPreorderDeposit: false,
        });
        draft.journals.unshift(settleJrn);
      }

      // Recognize Pre-Order revenue & COGS upon SHIPPED or COMPLETED (once only)
      if (
        (nextStatus === OrderStatus.SHIPPED || nextStatus === OrderStatus.COMPLETED) &&
        hasPoItems &&
        !order.poRevenueRecognized
      ) {
        let poCogsTotal: DecimalStr = '0.00';
        for (const item of order.items) {
          const isPoLine = order.orderType === OrderType.PRE_ORDER || Boolean(item.isPreorder);
          if (!isPoLine) continue;
          const variant = draft.variants.find((v) => v.id === item.variantId);
          const unitCost = variant?.defaultCostPrice ?? '0.00';
          const lineCogs = decMulInt(unitCost, item.qty);
          item.unitCogs = unitCost;
          item.lineCogs = lineCogs;
          poCogsTotal = decAdd(poCogsTotal, lineCogs);
        }
        order.totalCogs = decAdd(order.totalCogs, poCogsTotal);
        recognitionJournal = generatePreorderFulfillmentJournal({
          order,
          poCogsTotal,
          journalSequence: draft.journals.length + 1,
          taxName: draft.storeSettings.taxName,
          taxRatePercent: draft.storeSettings.taxRatePercent,
        });
        draft.journals.unshift(recognitionJournal);
        order.poRevenueRecognized = true;
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        order.branchId,
        'ORDER_STATUS_UPDATED',
        'Order',
        order.orderCode,
        `Status pesanan ${order.orderCode} diperbarui menjadi ${nextStatus}${recognitionJournal ? ` (Jurnal realisasi PO ${recognitionJournal.journalNumber})` : ''}.`
      );
      return { order, journal: recognitionJournal };
    });
  }

  /**
   * Confirms settlement of COD / manual bank transfer / Pre-Order remaining balance,
   * posting a balanced Cash/Bank vs Receivable/Unearned Revenue journal entry.
   */
  confirmOrderPayment(
    orderId: string,
    input: {
      paymentMethod: PaymentMethod;
      amount?: DecimalStr;
      note?: string;
    },
    session: StaffSessionInfo
  ): { order: OrderItemRecord; journal: JournalEntryItem } {
    return this.store.transaction((draft) => {
      const order = draft.orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      assertBranchAccess(session, order.branchId);
      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
        throw new Error('Pesanan yang dibatalkan/diretur tidak dapat dikonfirmasi pembayarannya.');
      }
      if (decCompare(order.remainingBalance, '0.00') <= 0) {
        throw new Error('Pesanan ini sudah lunas sepenuhnya.');
      }

      const amountToSettle = input.amount
        ? decAdd(input.amount, '0.00')
        : order.remainingBalance;

      if (
        decCompare(amountToSettle, '0.00') <= 0 ||
        decCompare(amountToSettle, order.remainingBalance) > 0
      ) {
        throw new Error(
          `Nominal pelunasan harus lebih dari 0 dan tidak melebihi sisa tagihan (${order.remainingBalance}).`
        );
      }

      const gatewayFee = calculateGatewayFee(input.paymentMethod, amountToSettle);
      order.paidAmount = decAdd(order.paidAmount, amountToSettle);
      order.remainingBalance = decSub(order.remainingBalance, amountToSettle);
      order.gatewayAdminFee = decAdd(order.gatewayAdminFee, gatewayFee);
      order.payments.push({
        method: input.paymentMethod,
        amount: amountToSettle,
        gatewayFee,
        idempotencyKey: `settle-${order.orderCode}-${Date.now()}`,
      });

      const wasPendingBeforeConfirm = order.status === OrderStatus.PENDING;
      if (wasPendingBeforeConfirm) {
        order.status = OrderStatus.PAID;
      }

      // Compute exact open receivable (COA 1103) booked for this order in POSTED journals.
      // Ensures multi-step payments on MANUAL_PENDING Pre-Orders always clear 1103 without double-crediting 2103.
      let openReceivable1103: DecimalStr = '0.00';
      for (const jrn of draft.journals) {
        if (jrn.referenceId !== order.orderCode || jrn.status !== JournalStatus.POSTED) continue;
        for (const line of jrn.lines) {
          if (line.accountCode === '1103') {
            openReceivable1103 = decAdd(openReceivable1103, decSub(line.debit, line.credit));
          }
        }
      }

      const isUnrecognizedNonCodPurePo =
        order.orderType === OrderType.PRE_ORDER &&
        !order.poRevenueRecognized &&
        order.deliveryMethod !== 'COD';

      const isPurePreOrderDeposit =
        isUnrecognizedNonCodPurePo && decCompare(openReceivable1103, amountToSettle) < 0;

      const journal = generatePaymentSettlementJournal({
        order,
        amountSettled: amountToSettle,
        paymentMethod: input.paymentMethod,
        gatewayFee,
        journalSequence: draft.journals.length + 1,
        isPreorderDeposit: isPurePreOrderDeposit,
        receivableCreditAmount:
          isPurePreOrderDeposit && decCompare(openReceivable1103, '0.00') > 0
            ? openReceivable1103
            : undefined,
      });
      draft.journals.unshift(journal);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        order.branchId,
        'ORDER_PAYMENT_CONFIRMED',
        'Order',
        order.orderCode,
        `Pelunasan ${input.paymentMethod} sebesar Rp ${amountToSettle} untuk ${order.orderCode} dikonfirmasi (${journal.journalNumber}).${input.note ? ` Catatan: ${input.note}` : ''}`
      );
      return { order, journal };
    });
  }

  /**
   * Cancels or refunds an order atomically:
   * - Restores Ready-Stock physical qty & FIFO batch back to origin branch (RETURN_IN)
   * - Releases Pre-Order reserved quota
   * - Creates immutable Reversal Journals for all POSTED GL entries of this order
   */
  cancelOrRefundOrder(
    orderId: string,
    input: { reason?: string; restockItems?: boolean },
    session: StaffSessionInfo
  ): {
    order: OrderItemRecord;
    reversals: JournalEntryItem[];
    restoredMovements: StockMovementItem[];
  } {
    return this.store.transaction((draft) => {
      const order = draft.orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      assertBranchAccess(session, order.branchId);
      if (order.status === OrderStatus.CANCELLED || order.status === OrderStatus.REFUNDED) {
        throw new Error('Pesanan sudah pernah dibatalkan atau diretur.');
      }

      const nextStatus =
        order.status === OrderStatus.PENDING ? OrderStatus.CANCELLED : OrderStatus.REFUNDED;
      order.status = nextStatus;
      order.remainingBalance = '0.00';
      order.cancelReason = input.reason?.trim() || 'Dibatalkan oleh Admin';

      // If refunding a POS transaction from an OPEN shift on the same branch, reconcile shift drawer totals
      if (order.channel === SalesChannel.POS && decCompare(order.paidAmount, '0.00') > 0) {
        const openShift = order.posShiftId
          ? draft.shifts.find((s) => s.id === order.posShiftId && s.status === 'OPEN')
          : draft.shifts.find(
              (s) =>
                s.branchId === order.branchId &&
                s.status === 'OPEN' &&
                Date.parse(order.createdAt) >= Date.parse(s.openedAt)
            );
        if (openShift) {
          const nonCashPaid = decSum(
            order.payments.filter((p) => p.method !== PaymentMethod.CASH).map((p) => p.amount)
          );
          const effectiveNonCash =
            decCompare(nonCashPaid, order.paidAmount) > 0 ? order.paidAmount : nonCashPaid;
          const effectiveCash = decSub(order.paidAmount, effectiveNonCash);
          const nextCashSales = decSub(openShift.totalCashSales, effectiveCash);
          const nextNonCashSales = decSub(openShift.totalNonCashSales, effectiveNonCash);
          openShift.totalCashSales =
            decCompare(nextCashSales, '0.00') > 0 ? nextCashSales : '0.00';
          openShift.totalNonCashSales =
            decCompare(nextNonCashSales, '0.00') > 0 ? nextNonCashSales : '0.00';
          const recomputedExpected = recomputeShiftExpectedCash(openShift);
          openShift.expectedCash =
            decCompare(recomputedExpected, '0.00') > 0 ? recomputedExpected : '0.00';
          openShift.transactionCount = Math.max(0, openShift.transactionCount - 1);
        }
      }

      // Restore voucher usage quota if order used a voucher
      if (order.voucherCode) {
        const usedVoucher = draft.vouchers.find(
          (v) => v.code.toUpperCase() === order.voucherCode?.toUpperCase()
        );
        if (usedVoucher) {
          usedVoucher.usedCount = Math.max(0, usedVoucher.usedCount - 1);
        }
      }

      // Adjust customer stats on cancel/refund (skip generic walk-in placeholder)
      if (order.customerName.trim().toLowerCase() !== 'pelanggan walk-in') {
        const cust = findMatchingCustomer(
          draft.customers,
          order.customerWhatsapp,
          order.customerEmail
        );
        if (cust) {
          cust.orderCount = Math.max(0, cust.orderCount - 1);
          const nextSpent = decSub(cust.totalSpent, order.grandTotal);
          cust.totalSpent = decCompare(nextSpent, '0.00') > 0 ? nextSpent : '0.00';
        }
      }

      const shouldRestock = input.restockItems !== false;
      const nowIso = new Date().toISOString();
      const restoredMovements: StockMovementItem[] = [];

      if (shouldRestock) {
        for (const item of order.items) {
          const isPoLine = order.orderType === OrderType.PRE_ORDER || Boolean(item.isPreorder);
          if (isPoLine) {
            const variant = draft.variants.find((v) => v.id === item.variantId);
            if (variant) {
              variant.preorderReservedQty = Math.max(
                0,
                (variant.preorderReservedQty ?? 0) - item.qty
              );
            }
          } else {
            const stock = draft.stocks.find(
              (s) => s.branchId === order.branchId && s.variantId === item.variantId
            );
            if (stock) {
              const unitCost =
                decCompare(item.unitCogs, '0.00') > 0 ? item.unitCogs : stock.weightedAvgCost;
              stock.weightedAvgCost = calculateWeightedAverageCost(
                stock.physicalQty,
                stock.weightedAvgCost,
                item.qty,
                unitCost
              );
              stock.physicalQty += item.qty;
              stock.soldQtyCumulative = Math.max(0, stock.soldQtyCumulative - item.qty);
              stock.fifoBatches.push({
                id: `fb-ret-${uniqueSuffix()}`,
                batchRef: `RET-${order.orderCode}`,
                remainingQty: item.qty,
                unitCost,
                receivedAt: nowIso.slice(0, 10),
              });
              stock.version += 1;
              stock.lastSyncedAt = nowIso;

              const mv: StockMovementItem = {
                id: `sm-ret-${uniqueSuffix()}-${item.sku}`,
                branchId: order.branchId,
                sku: item.sku,
                productName: item.productName,
                movementType: 'RETURN_IN',
                qtyDelta: item.qty,
                qtyAfter: stock.physicalQty,
                unitCost,
                notes: `Retur / Batal ${order.orderCode}: ${order.cancelReason}`,
                createdAt: nowIso,
              };
              draft.movements.unshift(mv);
              restoredMovements.push(mv);
            }
          }
        }
      }

      // Create Reversal Journals for all POSTED journals tied to this orderCode
      const postedJournals = draft.journals.filter(
        (j) => j.referenceId === order.orderCode && j.status === JournalStatus.POSTED
      );
      const reversals: JournalEntryItem[] = [];
      for (const orig of postedJournals) {
        const rev = createReversalJournal(orig, draft.journals.length + 1);
        orig.status = JournalStatus.REVERSED;
        draft.journals.unshift(rev);
        reversals.push(rev);
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        order.branchId,
        nextStatus === OrderStatus.CANCELLED ? 'ORDER_CANCELLED' : 'ORDER_REFUNDED',
        'Order',
        order.orderCode,
        `${order.orderCode} diubah ke ${nextStatus} (${order.cancelReason}). ${restoredMovements.length} item stok dikembalikan & ${reversals.length} jurnal dibalik.`
      );

      return { order, reversals, restoredMovements };
    });
  }

  updateOrderShipping(
    orderId: string,
    input: {
      shippingCost: DecimalStr;
      shippingNote: string;
      deliveryMethod?: DeliveryMethod;
    },
    session: StaffSessionInfo
  ): OrderItemRecord {
    return this.store.transaction((draft) => {
      const order = draft.orders.find((o) => o.id === orderId);
      if (!order) throw new Error('Pesanan tidak ditemukan.');
      assertBranchAccess(session, order.branchId);
      if (
        order.status === OrderStatus.CANCELLED ||
        order.status === OrderStatus.REFUNDED ||
        order.status === OrderStatus.SHIPPED ||
        order.status === OrderStatus.COMPLETED
      ) {
        throw new Error(
          'Ongkos kirim tidak dapat diubah setelah pesanan dikirim, selesai, dibatalkan, atau diretur.'
        );
      }
      const nextCost = decAdd(input.shippingCost, '0.00');
      if (decCompare(nextCost, '0.00') < 0) {
        throw new Error('Nominal ongkos kirim tidak boleh negatif.');
      }
      const oldShippingCost = order.shippingCost;
      const delta = decSub(nextCost, oldShippingCost);
      const nextDelivery = input.deliveryMethod ?? order.deliveryMethod ?? 'STORE_COURIER';
      order.deliveryMethod = nextDelivery;
      order.shippingCost = nextCost;
      order.shippingNote = input.shippingNote.trim() || order.shippingNote || 'Ongkos kirim disesuaikan';
      order.courierName =
        nextDelivery === 'PICKUP'
          ? 'Ambil di Toko (Pickup)'
          : nextDelivery === 'COD'
            ? 'COD / Ketemuan (Bayar di Tempat)'
            : 'Antar / Kurir Toko';

      const taxableBase = decSub(order.itemsSubtotal, order.discountTotal);
      order.grandTotal = decSum([taxableBase, order.taxTotal, order.shippingCost]);
      const nextRemaining = decSub(order.grandTotal, order.paidAmount);
      order.remainingBalance = decCompare(nextRemaining, '0.00') > 0 ? nextRemaining : '0.00';

      if (decCompare(delta, '0.00') !== 0) {
        if (order.customerName.trim().toLowerCase() !== 'pelanggan walk-in') {
          const cust = findMatchingCustomer(
            draft.customers,
            order.customerWhatsapp,
            order.customerEmail
          );
          if (cust) {
            const nextSpent = decAdd(cust.totalSpent, delta);
            cust.totalSpent = decCompare(nextSpent, '0.00') > 0 ? nextSpent : '0.00';
          }
        }

        const isIncrease = decCompare(delta, '0.00') > 0;
        const absDelta = isIncrease ? delta : decSub('0.00', delta);
        const isUnfulfilledPurePo =
          order.orderType === OrderType.PRE_ORDER &&
          !order.poRevenueRecognized &&
          order.items.every((i) => Boolean(i.isPreorder));

        // Compute actual open receivable (1103) currently booked in GL for this order
        let openReceivable1103: DecimalStr = '0.00';
        for (const jrn of draft.journals) {
          if (jrn.referenceId !== order.orderCode || jrn.status !== JournalStatus.POSTED) continue;
          for (const line of jrn.lines) {
            if (line.accountCode === '1103') {
              openReceivable1103 = decAdd(openReceivable1103, decSub(line.debit, line.credit));
            }
          }
        }
        const safeOpenAr: DecimalStr =
          decCompare(openReceivable1103, '0.00') > 0 ? openReceivable1103 : '0.00';

        // On shipping decrease for unfulfilled pure PO, only adjust GL for booked 1103 or actual overpayment above new grandTotal
        const overpaidAmount: DecimalStr =
          !isIncrease && decCompare(order.paidAmount, order.grandTotal) > 0
            ? decSub(order.paidAmount, order.grandTotal)
            : '0.00';
        const poBookedDecreaseCap = decAdd(safeOpenAr, overpaidAmount);
        const effectiveDecreaseAmount: DecimalStr = isUnfulfilledPurePo
          ? decCompare(absDelta, poBookedDecreaseCap) > 0
            ? poBookedDecreaseCap
            : absDelta
          : absDelta;
        const shouldPostJournal = isIncrease || decCompare(effectiveDecreaseAmount, '0.00') > 0;

        if (shouldPostJournal) {
          const seq = draft.journals.length + 1;
          const journalNumber = `JV-${new Date().getFullYear()}-${String(seq).padStart(4, '0')}`;
          const shippingCreditCode = isUnfulfilledPurePo ? '2103' : '4102';
          const shippingCreditName = isUnfulfilledPurePo
            ? 'Pendapatan Diterima Dimuka (Pre-Order)'
            : 'Pendapatan Jasa Kirim';
          const shippingCreditType = isUnfulfilledPurePo ? AccountType.LIABILITY : AccountType.REVENUE;

          // On shipping decrease, clear actual GL open receivable (1103) first; book any overpaid remainder to Refund Liability (2104)
          const decreaseLines = (() => {
            const arReduction =
              decCompare(safeOpenAr, effectiveDecreaseAmount) >= 0
                ? effectiveDecreaseAmount
                : safeOpenAr;
            const refundLiability = decSub(effectiveDecreaseAmount, arReduction);
            const arr: JournalEntryItem['lines'] = [
              {
                accountCode: shippingCreditCode,
                accountName: shippingCreditName,
                accountType: shippingCreditType,
                debit: effectiveDecreaseAmount,
                credit: '0.00',
                memo: `Pengurangan ongkir ${order.orderCode} (${order.shippingNote})`,
              },
            ];
            if (decCompare(arReduction, '0.00') > 0) {
              arr.push({
                accountCode: '1103',
                accountName: 'Piutang Pelanggan / COD',
                accountType: AccountType.ASSET,
                debit: '0.00',
                credit: arReduction,
                memo: `Koreksi piutang ongkir ${order.orderCode}`,
              });
            }
            if (decCompare(refundLiability, '0.00') > 0) {
              arr.push({
                accountCode: '2104',
                accountName: 'Utang Kelebihan Bayar / Refund Pelanggan',
                accountType: AccountType.LIABILITY,
                debit: '0.00',
                credit: refundLiability,
                memo: `Kelebihan bayar ongkir ${order.orderCode} (perlu refund/potongan)`,
              });
            }
            return arr;
          })();

          const journalTotal = isIncrease ? absDelta : effectiveDecreaseAmount;
          const shippingJournal: JournalEntryItem = {
            id: `jrn-ship-${uniqueSuffix()}-${seq}`,
            journalNumber,
            branchId: order.branchId,
            branchName: order.branchName,
            entryDate: new Date().toISOString(),
            description: `Penyesuaian Ongkir ${order.orderCode} (${isIncrease ? '+' : '-'}Rp ${journalTotal})`,
            referenceType: 'SHIPPING_ADJUSTMENT',
            referenceId: order.orderCode,
            status: JournalStatus.POSTED,
            totalDebit: journalTotal,
            totalCredit: journalTotal,
            lines: isIncrease
              ? [
                  {
                    accountCode: '1103',
                    accountName: 'Piutang Pelanggan / COD',
                    accountType: AccountType.ASSET,
                    debit: journalTotal,
                    credit: '0.00',
                    memo: `Penambahan ongkir ${order.orderCode} (${order.shippingNote})`,
                  },
                  {
                    accountCode: shippingCreditCode,
                    accountName: shippingCreditName,
                    accountType: shippingCreditType,
                    debit: '0.00',
                    credit: journalTotal,
                    memo: `Penyesuaian ongkir ${order.orderCode}`,
                  },
                ]
              : decreaseLines,
          };
          draft.journals.unshift(shippingJournal);
        }
      }

      appendAuditDraft(
        draft,
        actorFromSession(session),
        order.branchId,
        'ORDER_SHIPPING_UPDATED',
        'Order',
        order.orderCode,
        `Ongkir ${order.orderCode} diubah menjadi Rp ${order.shippingCost} (${order.shippingNote}).`
      );
      return order;
    });
  }

  updateTemplate(
    templateId: string,
    patch: Partial<Pick<MessageTemplateItem, 'name' | 'bodyTemplate' | 'isActive'>>,
    session: StaffSessionInfo
  ): MessageTemplateItem {
    return this.store.transaction((draft) => {
      const target = draft.templates.find((t) => t.id === templateId);
      if (!target) throw new Error('Template pesan tidak ditemukan.');
      if (patch.name !== undefined) target.name = patch.name.trim();
      if (patch.bodyTemplate !== undefined) target.bodyTemplate = patch.bodyTemplate;
      if (patch.isActive !== undefined) target.isActive = patch.isActive;
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'TEMPLATE_UPDATED',
        'MessageTemplate',
        target.code,
        `Template WhatsApp ${target.name} diperbarui.`
      );
      return target;
    });
  }

  createInquiry(
    input: {
      branchId: string;
      sku: string;
      productName: string;
      buyerName: string;
      initialMessage: string;
      senderType?: 'ADMIN_KASIR' | 'BUYER' | 'RESTOCKER' | 'RESELLER';
    },
    session?: StaffSessionInfo
  ): StockInquiryItem {
    return this.store.transaction((draft) => {
      const branch = draft.branches.find((b) => b.id === input.branchId);
      if (!branch) throw new Error('Cabang tidak ditemukan.');
      if (session) {
        assertBranchAccess(session, branch.id);
      }
      const nowTime =
        new Date().toLocaleTimeString('id-ID', {
          hour: '2-digit',
          minute: '2-digit',
        }) + ' WIB';
      const initialSenderType = input.senderType ?? 'ADMIN_KASIR';
      const created: StockInquiryItem = {
        id: `inq-${uniqueSuffix()}`,
        ticketCode: `INQ-${uniqueSuffix().slice(-5)}`,
        branchId: branch.id,
        branchName: branch.name,
        sku: input.sku,
        productName: input.productName,
        buyerName: input.buyerName.trim() || 'Admin / Kasir',
        restockerName: `Tim Restocker ${branch.code}`,
        createdByAccountId: session?.accountId,
        createdByUsername: session?.username,
        createdByRole: session?.role,
        status: 'OPEN',
        messages: [
          {
            id: `msg-${uniqueSuffix()}`,
            senderType: initialSenderType,
            senderLabel: input.buyerName.trim() || 'Admin / Kasir',
            body: input.initialMessage.trim(),
            timestamp: nowTime,
          },
        ],
      };
      draft.inquiries.unshift(created);
      return created;
    });
  }

  appendInquiryMessage(
    inquiryId: string,
    input: {
      senderType: 'ADMIN_KASIR' | 'BUYER' | 'RESTOCKER' | 'RESELLER';
      body: string;
      senderLabel?: string;
    },
    session?: StaffSessionInfo
  ): StockInquiryItem {
    return this.store.transaction((draft) => {
      const inq = draft.inquiries.find((i) => i.id === inquiryId);
      if (!inq) throw new Error('Tiket tanya stok tidak ditemukan.');
      if (session) {
        assertBranchAccess(session, inq.branchId);
        if (
          session.role === 'RESELLER' &&
          !isOwnedByReseller(session, inq.createdByAccountId, inq.createdByUsername)
        ) {
          throw new Error('Akses ditolak: Reseller hanya dapat membalas tiket miliknya sendiri.');
        }
      }
      inq.messages.push({
        id: `msg-${uniqueSuffix()}`,
        senderType: input.senderType,
        senderLabel:
          input.senderLabel ||
          (input.senderType === 'RESTOCKER'
            ? inq.restockerName
            : input.senderType === 'RESELLER'
              ? `${session?.fullName ?? inq.buyerName} (Reseller)`
              : input.senderType === 'ADMIN_KASIR'
                ? 'Admin / Kasir'
                : inq.buyerName),
        body: input.body.trim(),
        timestamp:
          new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          }) + ' WIB',
      });
      return inq;
    });
  }

  updateInquiryStatus(
    inquiryId: string,
    status: 'OPEN' | 'RESOLVED',
    session: StaffSessionInfo
  ): StockInquiryItem {
    return this.store.transaction((draft) => {
      const inq = draft.inquiries.find((i) => i.id === inquiryId);
      if (!inq) throw new Error('Tiket koordinasi stok tidak ditemukan.');
      assertBranchAccess(session, inq.branchId);
      if (
        session.role === 'RESELLER' &&
        !isOwnedByReseller(session, inq.createdByAccountId, inq.createdByUsername)
      ) {
        throw new Error('Akses ditolak: Reseller hanya dapat mengubah status tiket miliknya sendiri.');
      }
      inq.status = status;
      inq.messages.push({
        id: `msg-sys-${Date.now()}`,
        senderType: 'SYSTEM',
        senderLabel: 'Sistem',
        body:
          status === 'RESOLVED'
            ? `Tiket ditandai selesai oleh ${session.fullName}.`
            : `Tiket dibuka kembali oleh ${session.fullName}.`,
        timestamp:
          new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          }) + ' WIB',
      });
      appendAuditDraft(
        draft,
        actorFromSession(session),
        inq.branchId,
        'INQUIRY_STATUS_UPDATED',
        'StockInquiry',
        inq.ticketCode,
        `Status tiket ${inq.ticketCode} diubah menjadi ${status}.`
      );
      return inq;
    });
  }

  // =========================================================================
  // VOUCHER & PROMO ENGINE
  // =========================================================================

  validateVoucher(
    code: string,
    itemsSubtotal: DecimalStr
  ): { voucher: VoucherItem; discountAmount: DecimalStr } {
    const snap = this.store.getSnapshot();
    const normCode = code.trim().toUpperCase();
    const voucher = snap.vouchers.find((v) => v.code.toUpperCase() === normCode);
    if (!voucher) {
      throw new Error(`Kode voucher "${normCode}" tidak ditemukan.`);
    }
    const res = calculateVoucherDiscount(voucher, decAdd(itemsSubtotal, '0.00'));
    if (!res.valid) {
      throw new Error(res.error || 'Voucher tidak dapat digunakan.');
    }
    return { voucher, discountAmount: res.discountAmount };
  }

  createVoucher(
    input: {
      code: string;
      name: string;
      discountType: VoucherDiscountType;
      discountValue: DecimalStr;
      maxDiscountAmount?: DecimalStr;
      minOrderAmount?: DecimalStr;
      maxUsageCount?: number;
      expiresAt?: string;
      isActive?: boolean;
    },
    session: StaffSessionInfo
  ): VoucherItem {
    return this.store.transaction((draft) => {
      const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (code.length < 3 || code.length > 24) {
        throw new Error('Kode voucher harus 3–24 huruf/angka (contoh: HEMAT10).');
      }
      if (draft.vouchers.some((v) => v.code.toUpperCase() === code)) {
        throw new Error(`Kode voucher "${code}" sudah terdaftar.`);
      }
      const val = decAdd(input.discountValue, '0.00');
      if (decCompare(val, '0.00') <= 0) {
        throw new Error('Nilai diskon voucher harus lebih dari 0.');
      }
      if (input.discountType === 'PERCENT' && decCompare(val, '100.00') > 0) {
        throw new Error('Diskon persentase tidak boleh lebih dari 100%.');
      }
      if (input.expiresAt?.trim() && !isValidIsoOrDateString(input.expiresAt)) {
        throw new Error('Format tanggal kedaluwarsa voucher tidak valid.');
      }
      const voucher: VoucherItem = {
        id: `vch-${uniqueSuffix()}`,
        code,
        name: input.name.trim().slice(0, 80) || `Promo ${code}`,
        discountType: input.discountType,
        discountValue: val,
        maxDiscountAmount: input.maxDiscountAmount
          ? decAdd(input.maxDiscountAmount, '0.00')
          : undefined,
        minOrderAmount: input.minOrderAmount ? decAdd(input.minOrderAmount, '0.00') : '0.00',
        maxUsageCount:
          input.maxUsageCount !== undefined && input.maxUsageCount > 0
            ? input.maxUsageCount
            : undefined,
        usedCount: 0,
        expiresAt: input.expiresAt?.trim() || undefined,
        isActive: input.isActive !== false,
        createdAt: new Date().toISOString(),
      };
      draft.vouchers.unshift(voucher);
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'VOUCHER_CREATED',
        'Voucher',
        voucher.code,
        `Voucher promo ${voucher.code} (${voucher.discountType === 'PERCENT' ? `${voucher.discountValue}%` : `Rp ${voucher.discountValue}`}) dibuat.`
      );
      return voucher;
    });
  }

  updateVoucher(
    voucherId: string,
    patch: Partial<
      Pick<
        VoucherItem,
        | 'name'
        | 'discountType'
        | 'discountValue'
        | 'maxDiscountAmount'
        | 'minOrderAmount'
        | 'maxUsageCount'
        | 'expiresAt'
        | 'isActive'
      >
    >,
    session: StaffSessionInfo
  ): VoucherItem {
    return this.store.transaction((draft) => {
      const target = draft.vouchers.find((v) => v.id === voucherId);
      if (!target) throw new Error('Voucher tidak ditemukan.');
      if (patch.name !== undefined) target.name = patch.name.trim().slice(0, 80) || target.name;
      const nextDiscountType = patch.discountType ?? target.discountType;
      const nextDiscountValue =
        patch.discountValue !== undefined
          ? decAdd(patch.discountValue, '0.00')
          : target.discountValue;
      if (decCompare(nextDiscountValue, '0.00') <= 0) {
        throw new Error('Nilai diskon harus lebih dari 0.');
      }
      if (nextDiscountType === 'PERCENT' && decCompare(nextDiscountValue, '100.00') > 0) {
        throw new Error('Diskon persentase maksimal 100%.');
      }
      target.discountType = nextDiscountType;
      target.discountValue = nextDiscountValue;
      if (patch.maxDiscountAmount !== undefined) {
        target.maxDiscountAmount = patch.maxDiscountAmount
          ? decAdd(patch.maxDiscountAmount, '0.00')
          : undefined;
      }
      if (patch.minOrderAmount !== undefined) {
        target.minOrderAmount = decAdd(patch.minOrderAmount, '0.00');
      }
      if (patch.maxUsageCount !== undefined) {
        target.maxUsageCount = patch.maxUsageCount > 0 ? patch.maxUsageCount : undefined;
      }
      if (patch.expiresAt !== undefined) {
        const cleanExp = patch.expiresAt.trim();
        if (cleanExp && !isValidIsoOrDateString(cleanExp)) {
          throw new Error('Format tanggal kedaluwarsa voucher tidak valid.');
        }
        target.expiresAt = cleanExp || undefined;
      }
      if (patch.isActive !== undefined) target.isActive = Boolean(patch.isActive);

      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'VOUCHER_UPDATED',
        'Voucher',
        target.code,
        `Voucher ${target.code} diperbarui (Status: ${target.isActive ? 'Aktif' : 'Nonaktif'}).`
      );
      return target;
    });
  }

  deleteVoucher(voucherId: string, session: StaffSessionInfo): void {
    this.store.transaction((draft) => {
      const idx = draft.vouchers.findIndex((v) => v.id === voucherId);
      if (idx === -1) throw new Error('Voucher tidak ditemukan.');
      const [removed] = draft.vouchers.splice(idx, 1);
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'VOUCHER_DELETED',
        'Voucher',
        removed.code,
        `Voucher ${removed.code} dihapus.`
      );
    });
  }

  // =========================================================================
  // CUSTOMER CRM & MEMBER DIRECTORY
  // =========================================================================

  createOrUpdateCustomer(
    input: {
      name: string;
      whatsapp: string;
      email?: string;
      tier?: PriceTierType;
      notes?: string;
    },
    session: StaffSessionInfo
  ): CustomerRecord {
    return this.store.transaction((draft) => {
      const cleanName = input.name.trim().slice(0, 100);
      if (cleanName.length < 2) {
        throw new Error('Nama pelanggan minimal 2 karakter.');
      }
      const normWa = normalizeWhatsappDigits(input.whatsapp || '');
      const normEmail = input.email?.trim().toLowerCase() || undefined;
      if (normWa.length < 6 && !normEmail) {
        throw new Error('Masukkan nomor WhatsApp yang valid atau email pelanggan.');
      }

      const existing = findMatchingCustomer(draft.customers, normWa, normEmail);
      const allowedTier =
        session.role === 'ADMIN' && input.tier ? input.tier : existing?.tier ?? PriceTierType.RETAIL;

      if (existing) {
        if (
          normWa.length >= 6 &&
          draft.customers.some((c) => c.id !== existing.id && normalizeWhatsappDigits(c.whatsapp) === normWa)
        ) {
          throw new Error('Nomor WhatsApp tersebut sudah terdaftar pada pelanggan lain.');
        }
        if (
          normEmail &&
          draft.customers.some((c) => c.id !== existing.id && c.email?.toLowerCase() === normEmail)
        ) {
          throw new Error('Email tersebut sudah terdaftar pada pelanggan lain.');
        }
        existing.name = cleanName;
        if (normWa.length >= 6) existing.whatsapp = normWa;
        if (normEmail !== undefined) existing.email = normEmail || undefined;
        existing.tier = allowedTier;
        if (input.notes !== undefined) existing.notes = input.notes.trim().slice(0, 300);
        appendAuditDraft(
          draft,
          actorFromSession(session),
          'ALL',
          'CUSTOMER_UPDATED',
          'Customer',
          existing.whatsapp || existing.id,
          `Data pelanggan ${existing.name} (${existing.tier}) diperbarui.`
        );
        return existing;
      }

      const created: CustomerRecord = {
        id: `cust-${uniqueSuffix()}`,
        name: cleanName,
        whatsapp: normWa,
        email: normEmail,
        tier: allowedTier,
        notes: input.notes?.trim().slice(0, 300) || '',
        orderCount: 0,
        totalSpent: '0.00',
        createdAt: new Date().toISOString(),
      };
      draft.customers.unshift(created);
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'CUSTOMER_CREATED',
        'Customer',
        created.whatsapp || created.id,
        `Pelanggan baru ${created.name} (${created.tier}) ditambahkan ke Buku Pelanggan.`
      );
      return created;
    });
  }

  updateCustomer(
    customerId: string,
    patch: {
      name?: string;
      whatsapp?: string;
      email?: string;
      tier?: PriceTierType;
      notes?: string;
    },
    session: StaffSessionInfo
  ): CustomerRecord {
    return this.store.transaction((draft) => {
      const target = draft.customers.find((c) => c.id === customerId);
      if (!target) throw new Error('Data pelanggan tidak ditemukan.');
      if (patch.name !== undefined) {
        const cleanName = patch.name.trim().slice(0, 100);
        if (cleanName.length < 2) {
          throw new Error('Nama pelanggan minimal 2 karakter.');
        }
        target.name = cleanName;
      }
      if (patch.whatsapp !== undefined) {
        const normWa = normalizeWhatsappDigits(patch.whatsapp);
        if (normWa.length < 6) {
          throw new Error('Nomor WhatsApp pelanggan minimal 6 digit angka.');
        }
        if (
          draft.customers.some(
            (c) => c.id !== target.id && normalizeWhatsappDigits(c.whatsapp) === normWa
          )
        ) {
          throw new Error('Nomor WhatsApp tersebut sudah digunakan pelanggan lain.');
        }
        target.whatsapp = normWa;
      }
      if (patch.email !== undefined) {
        const normEmail = patch.email.trim().toLowerCase() || undefined;
        if (
          normEmail &&
          draft.customers.some((c) => c.id !== target.id && c.email?.toLowerCase() === normEmail)
        ) {
          throw new Error('Email tersebut sudah digunakan pelanggan lain.');
        }
        target.email = normEmail;
      }
      if (patch.tier !== undefined) {
        if (session.role !== 'ADMIN') {
          throw new Error('Hanya Admin/Owner yang dapat mengubah level Member/Grosir pelanggan.');
        }
        target.tier = patch.tier;
      }
      if (patch.notes !== undefined) {
        target.notes = patch.notes.trim().slice(0, 300);
      }
      appendAuditDraft(
        draft,
        actorFromSession(session),
        'ALL',
        'CUSTOMER_UPDATED',
        'Customer',
        target.whatsapp || target.id,
        `Pelanggan ${target.name} diperbarui (Level: ${target.tier}).`
      );
      return target;
    });
  }
}
