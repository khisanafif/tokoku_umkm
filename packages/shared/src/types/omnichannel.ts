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
  UserStatus,
  ValuationMethod,
} from '../enums';
import type { DecimalStr } from '../decimal';

export type NavSection =
  | 'analytics'
  | 'products'
  | 'storefront'
  | 'pos'
  | 'inventory'
  | 'whatsapp'
  | 'accounting'
  | 'staff'
  | 'integrations';

export type DeliveryMethod = 'PICKUP' | 'COD' | 'STORE_COURIER';

export type PoPaymentPolicy = 'FULL_ONLY' | 'DP_ONLY' | 'DP_OR_FULL';

export interface EnabledPaymentMethodsConfig {
  QRIS: boolean;
  VIRTUAL_ACCOUNT: boolean;
  COD: boolean;
  CARD_DEBIT_CREDIT: boolean;
  CASH: boolean;
  E_WALLET: boolean;
  BANK_TRANSFER: boolean;
}

export interface EnabledPriceTiersConfig {
  MEMBER: boolean;
  WHOLESALE: boolean;
}

export type OnlinePaymentVerificationMode = 'AUTO_PAID' | 'MANUAL_PENDING';

export interface StoreSettings {
  storeName: string;
  storeWhatsapp?: string;
  bankAccountInfo?: string;
  qrisImageUrl?: string;
  onlinePaymentVerification?: OnlinePaymentVerificationMode;
  simpleMode?: boolean;
  demoCleared?: boolean;
  taxEnabled: boolean;
  taxName: string;
  taxRatePercent: DecimalStr;
  shippingRatePerKm: DecimalStr;
  minShippingFee: DecimalStr;
  freeShippingRadiusKm: number;
  poPaymentPolicy: PoPaymentPolicy;
  poDpPercent: DecimalStr;
  enabledPaymentMethods: EnabledPaymentMethodsConfig;
  enabledPriceTiers: EnabledPriceTiersConfig;
  updatedAt: string;
}

export interface BranchItem {
  id: string;
  code: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  whatsappOfficialNo: string;
  latitude: number;
  longitude: number;
  valuationMethod: ValuationMethod;
  googleSheetTabName: string;
  isActive: boolean;
  operatingHours: string;
}

export interface FifoBatch {
  id: string;
  batchRef: string;
  remainingQty: number;
  unitCost: DecimalStr;
  receivedAt: string;
}

export interface BranchStockItem {
  branchId: string;
  variantId: string;
  physicalQty: number;
  lockedQty: number;
  soldQtyCumulative: number;
  reorderPoint: number;
  binLocation: string;
  weightedAvgCost: DecimalStr;
  fifoBatches: FifoBatch[];
  version: number;
  lastSyncedAt: string;
}

export interface ProductVariantItem {
  id: string;
  productId: string;
  sku: string;
  /** Internal store barcode (GS1 200-prefix EAN-13 or Code128) */
  barcode: string;
  /** Optional manufacturer/factory barcode printed on product packaging */
  factoryBarcode?: string;
  /** Preferred barcode source for sticker label printing */
  barcodeSource?: 'FACTORY' | 'INTERNAL';
  /** Optional product photo URL (https:// or local /assets/...) */
  imageUrl?: string;
  /** Soft active flag so deactivated items remain in historical orders/journals */
  isActive?: boolean;
  productName: string;
  category: string;
  variantName: string;
  accentHex: string;
  basePrice: DecimalStr;
  memberPrice: DecimalStr;
  wholesalePrice: DecimalStr;
  wholesaleMinQty: number;
  defaultCostPrice: DecimalStr;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  isPreorder: boolean;
  preorderBatchCode?: string;
  preorderMaxQuota?: number;
  preorderReservedQty?: number;
  preorderMinDpPercent?: DecimalStr;
  poPaymentPolicy?: PoPaymentPolicy;
  preorderClosesAt?: string;
  preorderEstShipDate?: string;
}

export interface OrderLineItem {
  variantId: string;
  sku: string;
  productName: string;
  variantName: string;
  binLocation: string;
  isPreorder?: boolean;
  qty: number;
  unitPrice: DecimalStr;
  lineSubtotal: DecimalStr;
  unitCogs: DecimalStr;
  lineCogs: DecimalStr;
  weightGramsTotal: number;
}

export interface PaymentSplit {
  method: PaymentMethod;
  amount: DecimalStr;
  gatewayFee: DecimalStr;
  idempotencyKey: string;
}

export interface OrderItemRecord {
  id: string;
  orderCode: string;
  idempotencyKey?: string;
  branchId: string;
  branchName: string;
  channel: SalesChannel;
  orderType: OrderType;
  status: OrderStatus;
  preorderPaymentOption?: PreOrderPaymentOption;
  poRevenueRecognized?: boolean;
  cancelReason?: string;
  customerName: string;
  customerEmail?: string;
  customerWhatsapp: string;
  shippingAddress: string;
  buyerNote: string;
  deliveryMethod?: DeliveryMethod;
  distanceKm?: number;
  shippingNote?: string;
  courierName: string;
  awbNumber?: string;
  itemsSubtotal: DecimalStr;
  discountTotal: DecimalStr;
  voucherCode?: string;
  taxTotal: DecimalStr;
  shippingCost: DecimalStr;
  gatewayAdminFee: DecimalStr;
  grandTotal: DecimalStr;
  paidAmount: DecimalStr;
  remainingBalance: DecimalStr;
  totalCogs: DecimalStr;
  items: OrderLineItem[];
  payments: PaymentSplit[];
  offlineQueued?: boolean;
  offlineClientTxId?: string;
  posShiftId?: string;
  resellerAccountId?: string;
  resellerUsername?: string;
  resellerName?: string;
  createdAt: string;
}

export interface PosShiftCashMovement {
  id: string;
  type: 'CASH_IN' | 'CASH_OUT' | 'BANK_DROP';
  amount: DecimalStr;
  category: string;
  notes: string;
  recordedBy: string;
  createdAt: string;
}

export interface PosShiftItem {
  id: string;
  shiftCode: string;
  branchId: string;
  cashierName: string;
  status: 'OPEN' | 'CLOSED';
  openingCash: DecimalStr;
  totalCashSales: DecimalStr;
  totalNonCashSales: DecimalStr;
  expectedCash: DecimalStr;
  actualClosingCash?: DecimalStr;
  cashVariance?: DecimalStr;
  transactionCount: number;
  cashMovements?: PosShiftCashMovement[];
  openedAt: string;
  closedAt?: string;
}

export interface StockMovementItem {
  id: string;
  branchId: string;
  sku: string;
  productName: string;
  movementType: string;
  qtyDelta: number;
  qtyAfter: number;
  unitCost: DecimalStr;
  notes: string;
  createdAt: string;
}

export interface JournalLineItem {
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  debit: DecimalStr;
  credit: DecimalStr;
  memo: string;
}

export interface JournalEntryItem {
  id: string;
  journalNumber: string;
  branchId: string;
  branchName: string;
  entryDate: string;
  description: string;
  referenceType: string;
  referenceId: string;
  expenseCategory?: string;
  status: JournalStatus;
  reversalOfId?: string;
  totalDebit: DecimalStr;
  totalCredit: DecimalStr;
  lines: JournalLineItem[];
}

export interface MessageTemplateItem {
  id: string;
  code: string;
  name: string;
  eventType: string;
  bodyTemplate: string;
  isActive: boolean;
}

export interface InquiryMessageItem {
  id: string;
  senderType: 'ADMIN_KASIR' | 'BUYER' | 'RESTOCKER' | 'RESELLER' | 'SYSTEM';
  senderLabel: string;
  body: string;
  timestamp: string;
}

export interface StockInquiryItem {
  id: string;
  ticketCode: string;
  branchId: string;
  branchName: string;
  sku: string;
  productName: string;
  buyerName: string;
  restockerName: string;
  createdByAccountId?: string;
  createdByUsername?: string;
  createdByRole?: 'ADMIN' | 'KASIR' | 'RESTOCKER' | 'RESELLER';
  status: 'OPEN' | 'RESOLVED';
  messages: InquiryMessageItem[];
}

export interface StaffMemberItem {
  id: string;
  fullName: string;
  email: string;
  whatsappNumber: string;
  role: UserRole;
  status: UserStatus;
  branchIds: string[];
  posPinMasked?: string;
  avgFulfillmentMinutes?: number;
}

export interface AuditLogItem {
  id: string;
  branchId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface CartItem {
  variantId: string;
  qty: number;
  tierType: PriceTierType;
}

export type VoucherDiscountType = 'PERCENT' | 'FIXED';

export interface VoucherItem {
  id: string;
  code: string;
  name: string;
  discountType: VoucherDiscountType;
  discountValue: DecimalStr;
  maxDiscountAmount?: DecimalStr;
  minOrderAmount: DecimalStr;
  maxUsageCount?: number;
  usedCount: number;
  expiresAt?: string;
  isActive: boolean;
  createdAt: string;
}

export interface CustomerRecord {
  id: string;
  name: string;
  whatsapp: string;
  email?: string;
  tier: PriceTierType;
  notes: string;
  orderCount: number;
  totalSpent: DecimalStr;
  lastOrderAt?: string;
  createdAt: string;
}
