/**
 * Shared Enums — Synchronized 1:1 with `apps/api/prisma/schema.prisma`
 */

export enum UserRole {
  ADMIN = 'ADMIN',
  KASIR = 'KASIR',
  RESTOCKER = 'RESTOCKER',
  RESELLER = 'RESELLER',
  PEMBELI = 'PEMBELI',
}

export enum UserStatus {
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
  INACTIVE = 'INACTIVE',
}

export enum SalesChannel {
  ONLINE = 'ONLINE',
  POS = 'POS',
  WHATSAPP = 'WHATSAPP',
}

export enum OrderType {
  READY_STOCK = 'READY_STOCK',
  PRE_ORDER = 'PRE_ORDER',
}

export enum OrderStatus {
  PENDING = 'PENDING',
  PAID = 'PAID',
  PACKED = 'PACKED',
  SHIPPED = 'SHIPPED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  REFUNDED = 'REFUNDED',
}

export enum PreOrderPaymentOption {
  FULL_PAYMENT = 'FULL_PAYMENT',
  DOWN_PAYMENT = 'DOWN_PAYMENT',
}

export enum PaymentMethod {
  CASH = 'CASH',
  QRIS = 'QRIS',
  VIRTUAL_ACCOUNT = 'VIRTUAL_ACCOUNT',
  E_WALLET = 'E_WALLET',
  CREDIT_CARD = 'CREDIT_CARD',
  DEBIT_CARD = 'DEBIT_CARD',
  BANK_TRANSFER = 'BANK_TRANSFER',
  COD = 'COD',
}

export enum ValuationMethod {
  FIFO = 'FIFO',
  WEIGHTED_AVERAGE = 'WEIGHTED_AVERAGE',
}

export enum AccountType {
  ASSET = 'ASSET',
  LIABILITY = 'LIABILITY',
  EQUITY = 'EQUITY',
  REVENUE = 'REVENUE',
  COGS = 'COGS',
  EXPENSE = 'EXPENSE',
}

export enum JournalStatus {
  POSTED = 'POSTED',
  REVERSED = 'REVERSED',
}

export enum PriceTierType {
  RETAIL = 'RETAIL',
  WHOLESALE = 'WHOLESALE',
  MEMBER = 'MEMBER',
}
