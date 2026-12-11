import express from 'express';
import { z } from 'zod';
import {
  OrderStatus,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  ValuationMethod,
} from '@tokoku/shared/enums';
import type { StaffAuthStore } from '../staffAuth';
import type { BusinessService } from './businessService';
import {
  optionalStaff,
  requireStaff,
  type StaffAuthenticatedRequest,
} from './authMiddleware';

const decimalRegex = /^\d+(\.\d{1,2})?$/;
const decimalStrSchema = z.string().regex(decimalRegex, 'Nominal angka desimal tidak valid');
const safeImageUrlSchema = z
  .string()
  .max(400_000)
  .refine(
    (v) =>
      v === '' ||
      v.startsWith('https://') ||
      v.startsWith('http://') ||
      v.startsWith('/') ||
      /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v),
    'Foto harus berupa URL (https://) atau file gambar JPG/PNG/WebP terkompresi (maks 300 KB)'
  )
  .optional();

const poPaymentPolicySchema = z.enum(['FULL_ONLY', 'DP_ONLY', 'DP_OR_FULL']);

const settingsSchema = z.object({
  storeName: z.string().min(2).max(80).optional(),
  storeWhatsapp: z.string().max(24).optional(),
  bankAccountInfo: z.string().max(300).optional(),
  qrisImageUrl: safeImageUrlSchema,
  onlinePaymentVerification: z.enum(['AUTO_PAID', 'MANUAL_PENDING']).optional(),
  simpleMode: z.boolean().optional(),
  taxEnabled: z.boolean().optional(),
  taxName: z.string().min(1).max(32).optional(),
  taxRatePercent: decimalStrSchema.optional(),
  shippingRatePerKm: decimalStrSchema.optional(),
  minShippingFee: decimalStrSchema.optional(),
  freeShippingRadiusKm: z.number().min(0).max(500).optional(),
  poPaymentPolicy: poPaymentPolicySchema.optional(),
  poDpPercent: decimalStrSchema.optional(),
  enabledPaymentMethods: z
    .object({
      QRIS: z.boolean().optional(),
      VIRTUAL_ACCOUNT: z.boolean().optional(),
      COD: z.boolean().optional(),
      CARD_DEBIT_CREDIT: z.boolean().optional(),
      CASH: z.boolean().optional(),
      E_WALLET: z.boolean().optional(),
      BANK_TRANSFER: z.boolean().optional(),
    })
    .optional(),
  enabledPriceTiers: z
    .object({
      MEMBER: z.boolean().optional(),
      WHOLESALE: z.boolean().optional(),
    })
    .optional(),
});

const productCreateSchema = z.object({
  sku: z.string().min(2).max(64),
  barcode: z.string().max(64).optional(),
  factoryBarcode: z.string().max(64).optional(),
  barcodeSource: z.enum(['FACTORY', 'INTERNAL']).optional(),
  imageUrl: safeImageUrlSchema,
  isActive: z.boolean().optional(),
  productName: z.string().min(2).max(120),
  category: z.string().min(1).max(64),
  variantName: z.string().min(1).max(80),
  accentHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  basePrice: decimalStrSchema,
  memberPrice: decimalStrSchema.optional(),
  wholesalePrice: decimalStrSchema.optional(),
  wholesaleMinQty: z.number().int().min(1).max(10000).optional(),
  defaultCostPrice: decimalStrSchema,
  weightGrams: z.number().int().min(1).max(1000000).optional(),
  lengthCm: z.number().int().min(1).max(500).optional(),
  widthCm: z.number().int().min(1).max(500).optional(),
  heightCm: z.number().int().min(1).max(500).optional(),
  isPreorder: z.boolean().default(false),
  preorderBatchCode: z.string().max(48).optional(),
  preorderMaxQuota: z.number().int().min(1).max(100000).optional(),
  preorderReservedQty: z.number().int().min(0).max(100000).optional(),
  preorderMinDpPercent: decimalStrSchema.optional(),
  poPaymentPolicy: poPaymentPolicySchema.optional(),
  preorderClosesAt: z.string().max(32).optional(),
  preorderEstShipDate: z.string().max(32).optional(),
  initialStockByBranch: z.record(z.string(), z.number().int().min(0).max(100000)).optional(),
});

const productPatchSchema = productCreateSchema.partial();

const barcodePatchSchema = z.object({
  factoryBarcode: z.string().max(64).optional(),
  barcode: z.string().max(64).optional(),
  barcodeSource: z.enum(['FACTORY', 'INTERNAL']),
});

const branchCreateSchema = z.object({
  code: z.string().min(2).max(24),
  name: z.string().min(2).max(100),
  city: z.string().min(2).max(64),
  address: z.string().min(4).max(240),
  phone: z.string().max(32).default(''),
  whatsappOfficialNo: z.string().max(24).default(''),
  latitude: z.number().min(-90).max(90).default(-6.2),
  longitude: z.number().min(-180).max(180).default(106.8),
  valuationMethod: z.nativeEnum(ValuationMethod).default(ValuationMethod.FIFO),
  googleSheetTabName: z.string().max(64).default(''),
  operatingHours: z.string().max(64).default('08:00 - 21:00 WIB'),
});

const branchPatchSchema = branchCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const checkoutSchema = z.object({
  idempotencyKey: z.string().max(100).optional(),
  branchId: z.string().min(1).max(64),
  customerName: z.string().min(2).max(100),
  customerEmail: z.string().email().max(120).optional().or(z.literal('')),
  customerWhatsapp: z.string().min(6).max(24),
  shippingAddress: z.string().max(300).default(''),
  buyerNote: z.string().max(300).optional(),
  deliveryMethod: z.enum(['PICKUP', 'COD', 'STORE_COURIER']).default('STORE_COURIER'),
  distanceKm: z.number().min(0).max(5000).optional(),
  manualShippingCost: decimalStrSchema.optional(),
  shippingNote: z.string().max(160).optional(),
  paymentMethod: z.nativeEnum(PaymentMethod).default(PaymentMethod.QRIS),
  preorderPaymentOption: z.nativeEnum(PreOrderPaymentOption).optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().min(1).max(64),
        qty: z.number().int().min(1).max(10000),
        tierType: z.nativeEnum(PriceTierType).default(PriceTierType.RETAIL),
      })
    )
    .min(1),
});

const posTransactionSchema = z.object({
  branchId: z.string().min(1).max(64),
  posShiftId: z.string().max(64).optional(),
  offlineClientTxId: z.string().max(80).optional(),
  customerName: z.string().max(100).optional(),
  customerWhatsapp: z.string().max(24).optional(),
  shippingAddress: z.string().max(300).optional(),
  buyerNote: z.string().max(300).optional(),
  deliveryMethod: z.enum(['PICKUP', 'COD', 'STORE_COURIER']).optional(),
  distanceKm: z.number().min(0).max(5000).optional(),
  manualShippingCost: decimalStrSchema.optional(),
  shippingNote: z.string().max(160).optional(),
  discountTotal: decimalStrSchema.optional(),
  items: z
    .array(
      z.object({
        variantId: z.string().min(1).max(64),
        qty: z.number().int().min(1).max(10000),
        tierType: z.nativeEnum(PriceTierType).optional(),
      })
    )
    .min(1),
  payments: z
    .array(
      z.object({
        method: z.nativeEnum(PaymentMethod),
        amount: decimalStrSchema,
        idempotencyKey: z.string().max(100).optional(),
      })
    )
    .default([]),
  createdAt: z.string().max(40).optional(),
});

const inventoryAdjustSchema = z.object({
  branchId: z.string().min(1).max(64),
  variantId: z.string().min(1).max(64),
  qtyDelta: z.number().int().refine((n) => n !== 0, 'qtyDelta tidak boleh 0'),
  unitCost: decimalStrSchema.optional(),
  notes: z.string().max(240).default('Penyesuaian stok'),
});

const inventoryTransferSchema = z.object({
  fromBranchId: z.string().min(1).max(64),
  toBranchId: z.string().min(1).max(64),
  variantId: z.string().min(1).max(64),
  qty: z.number().int().min(1).max(100000),
});

export function createBusinessRouter(
  staffAuth: StaffAuthStore,
  service: BusinessService
): express.Router {
  const router = express.Router();

  // Bootstrap initial data scoped to role / branch / customer identity
  router.get('/bootstrap', optionalStaff(staffAuth), (req, res) => {
    const session = (req as StaffAuthenticatedRequest).staffSession;
    const email = typeof req.query.customerEmail === 'string' ? req.query.customerEmail : undefined;
    const orderCode = typeof req.query.orderCode === 'string' ? req.query.orderCode : undefined;
    const whatsapp = typeof req.query.whatsapp === 'string' ? req.query.whatsapp : undefined;
    const payload = service.getBootstrapPayload(session, { email, orderCode, whatsapp });
    res.json(payload);
  });

  // Customer self-lookup for "Pesanan Saya" (strictly filters by email OR orderCode+whatsapp)
  router.get('/orders/lookup', (req, res) => {
    const email = typeof req.query.email === 'string' ? req.query.email : undefined;
    const orderCode = typeof req.query.orderCode === 'string' ? req.query.orderCode : undefined;
    const whatsapp = typeof req.query.whatsapp === 'string' ? req.query.whatsapp : undefined;
    const orders = service.lookupCustomerOrders({ email, orderCode, whatsapp });
    res.json({ orders });
  });

  // Store Settings (Tax On/Off + Shipping Rate per KM + Payment Info + Simple Mode)
  router.put('/settings', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Pengaturan toko tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const storeSettings = service.updateStoreSettings(parsed.data, session);
      res.json({ storeSettings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.' });
    }
  });

  // One-Click Clean Start for UMKM: wipes demo coffee seed data and initializes the owner's store + first branch
  router.post('/store/reset-demo', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const resetSchema = z.object({
      storeName: z.string().min(2).max(80),
      branchName: z.string().min(2).max(100),
      branchCity: z.string().min(2).max(64),
      branchAddress: z.string().min(4).max(240),
      storeWhatsapp: z.string().min(6).max(24),
      bankAccountInfo: z.string().max(300).optional(),
      operatingHours: z.string().max(64).optional(),
    });
    const parsed = resetSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Data profil toko awal belum lengkap.',
      });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = service.resetDemoToCleanStore(parsed.data, session);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mereset data demo.',
      });
    }
  });

  // Product / Variant CRUD
  router.post('/products', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const parsed = productCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data produk tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const d = parsed.data;
      const result = service.createProductVariant(
        {
          sku: d.sku,
          barcode: d.barcode,
          factoryBarcode: d.factoryBarcode,
          barcodeSource: d.barcodeSource,
          imageUrl: d.imageUrl,
          isActive: d.isActive ?? true,
          productName: d.productName,
          category: d.category,
          variantName: d.variantName,
          accentHex: d.accentHex ?? '#0F766E',
          basePrice: d.basePrice,
          memberPrice: d.memberPrice ?? d.basePrice,
          wholesalePrice: d.wholesalePrice ?? d.basePrice,
          wholesaleMinQty: d.wholesaleMinQty ?? 5,
          defaultCostPrice: d.defaultCostPrice,
          weightGrams: d.weightGrams ?? 500,
          lengthCm: d.lengthCm ?? 15,
          widthCm: d.widthCm ?? 15,
          heightCm: d.heightCm ?? 15,
          isPreorder: d.isPreorder,
          preorderBatchCode: d.preorderBatchCode,
          preorderMaxQuota: d.preorderMaxQuota,
          preorderReservedQty: d.preorderReservedQty,
          preorderMinDpPercent: d.preorderMinDpPercent,
          poPaymentPolicy: d.poPaymentPolicy,
          preorderClosesAt: d.preorderClosesAt,
          preorderEstShipDate: d.preorderEstShipDate,
          initialStockByBranch: d.initialStockByBranch,
        },
        session
      );
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menambah produk.' });
    }
  });

  router.patch('/products/:id', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const parsed = productPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Pembaruan produk tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const variant = service.updateProductVariant(String(req.params.id), parsed.data, session);
      res.json({ variant });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui produk.' });
    }
  });

  router.delete('/products/:id', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const variant = service.deactivateProductVariant(String(req.params.id), session);
      res.json({ variant });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menonaktifkan produk.' });
    }
  });

  // Barcode update allowed for Admin, Kasir, and Restocker
  router.patch(
    '/products/:id/barcode',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const parsed = barcodePatchSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Data barcode tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const variant = service.updateProductVariant(String(req.params.id), parsed.data, session);
        res.json({ variant });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan barcode.' });
      }
    }
  );

  // Branch CRUD
  router.post('/branches', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const parsed = branchCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data cabang tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = service.createBranch(parsed.data, session);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat cabang.' });
    }
  });

  router.patch('/branches/:id', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const parsed = branchPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Pembaruan cabang tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const branch = service.updateBranch(String(req.params.id), parsed.data, session);
      res.json({ branch });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui cabang.' });
    }
  });

  // Storefront Checkout (Server-Validated)
  router.post('/orders/checkout', (req, res) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Data checkout tidak valid.',
      });
    }
      try {
        const result = service.checkoutOrder({
          ...parsed.data,
          customerEmail: parsed.data.customerEmail || undefined,
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout gagal diproses.' });
      }
    });

  router.patch(
    '/orders/:id/status',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const nextStatus = req.body?.status as OrderStatus;
      if (!Object.values(OrderStatus).includes(nextStatus)) {
        return res.status(400).json({ error: 'Status pesanan tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.advanceOrderStatus(String(req.params.id), nextStatus, session);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui status.' });
      }
    }
  );

  router.post(
    '/orders/:id/confirm-payment',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const schema = z.object({
        paymentMethod: z.nativeEnum(PaymentMethod).default(PaymentMethod.CASH),
        amount: decimalStrSchema.optional(),
        note: z.string().max(240).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Data konfirmasi pembayaran tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.confirmOrderPayment(String(req.params.id), parsed.data, session);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengonfirmasi pembayaran.' });
      }
    }
  );

  router.post(
    '/orders/:id/cancel',
    requireStaff(staffAuth, ['ADMIN']),
    (req, res) => {
      const schema = z.object({
        reason: z.string().max(240).optional(),
        restockItems: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Alasan pembatalan/retur tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.cancelOrRefundOrder(String(req.params.id), parsed.data, session);
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membatalkan/meretur pesanan.' });
      }
    }
  );

  router.patch(
    '/orders/:id/shipping',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const schema = z.object({
        shippingCost: decimalStrSchema,
        shippingNote: z.string().max(160).default(''),
        deliveryMethod: z.enum(['PICKUP', 'COD', 'STORE_COURIER']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Nominal atau keterangan ongkir tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const order = service.updateOrderShipping(String(req.params.id), parsed.data, session);
        res.json({ order });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui ongkir.' });
      }
    }
  );

  // POS Transactions & Idempotent Offline Sync
  router.post(
    '/pos/transactions',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const parsed = posTransactionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data transaksi kasir tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.recordPosTransaction(parsed.data, session);
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Transaksi kasir gagal.' });
      }
    }
  );

  router.post(
    '/pos/transactions/sync',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const batchSchema = z.object({
        transactions: z.array(posTransactionSchema).min(1).max(200),
      });
      const parsed = batchSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Payload antrean sinkronisasi offline tidak valid.' });
      }
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = service.syncOfflinePosTransactions(parsed.data.transactions, session);
      res.json(result);
    }
  );

  router.post(
    '/pos/shifts/open',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const schema = z.object({
        branchId: z.string().min(1).max(64),
        cashierName: z.string().min(1).max(80),
        openingCash: decimalStrSchema,
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Data buka shift tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const shift = service.openPosShift(parsed.data, session);
        res.status(201).json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuka shift.' });
      }
    }
  );

  router.post(
    '/pos/shifts/:id/close',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    (req, res) => {
      const schema = z.object({ actualClosingCash: decimalStrSchema });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Nominal kas fisik tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const shift = service.closePosShift(
          String(req.params.id),
          parsed.data.actualClosingCash,
          session
        );
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menutup shift.' });
      }
    }
  );

  // Inventory Adjustment & Transfer
  router.post(
    '/inventory/adjust',
    requireStaff(staffAuth, ['ADMIN']),
    (req, res) => {
      const parsed = inventoryAdjustSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data penyesuaian stok tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.adjustInventory(
          {
            branchId: parsed.data.branchId,
            variantId: parsed.data.variantId,
            qtyDelta: parsed.data.qtyDelta,
            unitCost: parsed.data.unitCost ?? '0.00',
            notes: parsed.data.notes,
          },
          session
        );
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyesuaikan stok.' });
      }
    }
  );

  router.post(
    '/inventory/transfer',
    requireStaff(staffAuth, ['ADMIN']),
    (req, res) => {
      const parsed = inventoryTransferSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data transfer stok tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.transferInventory(parsed.data, session);
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mentransfer stok.' });
      }
    }
  );

  // Accounting Journal Reversal & Operating Expenses
  router.post(
    '/accounting/expenses',
    requireStaff(staffAuth, ['ADMIN']),
    (req, res) => {
      const schema = z.object({
        branchId: z.string().min(1).max(64),
        category: z.string().min(2).max(48),
        description: z.string().min(2).max(180),
        amount: decimalStrSchema,
        paymentSource: z.enum(['CASH', 'BANK']).default('CASH'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data pengeluaran operasional tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.recordOperatingExpense(parsed.data, session);
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal mencatat pengeluaran operasional.',
        });
      }
    }
  );

  router.post(
    '/accounting/journals/:id/reverse',
    requireStaff(staffAuth, ['ADMIN']),
    (req, res) => {
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = service.reverseJournal(String(req.params.id), session);
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat jurnal balik.' });
      }
    }
  );

  // WhatsApp Templates & Stock Inquiries
  router.put('/templates/:id', requireStaff(staffAuth, ['ADMIN']), (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(100).optional(),
      bodyTemplate: z.string().min(1).max(2000).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Template WhatsApp tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const template = service.updateTemplate(String(req.params.id), parsed.data, session);
      res.json({ template });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan template.' });
    }
  });

  router.post(
    '/inquiries',
    requireStaff(staffAuth, ['ADMIN', 'KASIR', 'RESTOCKER']),
    (req, res) => {
      const schema = z.object({
        branchId: z.string().min(1).max(64),
        sku: z.string().min(1).max(64),
        productName: z.string().min(1).max(120),
        buyerName: z.string().min(1).max(100).optional(),
        initialMessage: z.string().min(1).max(600),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Data tiket koordinasi stok tidak valid.' });
      }
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const initialSenderType: 'ADMIN_KASIR' | 'RESTOCKER' =
        session.role === 'RESTOCKER' ? 'RESTOCKER' : 'ADMIN_KASIR';
      const inquiry = service.createInquiry({
        branchId: parsed.data.branchId,
        sku: parsed.data.sku,
        productName: parsed.data.productName,
        buyerName:
          parsed.data.buyerName?.trim() ||
          `${session.fullName} (${session.role === 'RESTOCKER' ? 'Restocker' : 'Admin / Kasir'})`,
        initialMessage: parsed.data.initialMessage,
        senderType: initialSenderType,
      });
      res.status(201).json({ inquiry });
    }
  );

  router.post(
    '/inquiries/:id/messages',
    requireStaff(staffAuth, ['ADMIN', 'KASIR', 'RESTOCKER']),
    (req, res) => {
      const schema = z.object({
        senderType: z.enum(['ADMIN_KASIR', 'RESTOCKER']),
        body: z.string().min(1).max(600),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Pesan tidak valid.' });
      }
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      try {
        const effectiveSenderType: 'ADMIN_KASIR' | 'RESTOCKER' =
          session.role === 'RESTOCKER' ? 'RESTOCKER' : parsed.data.senderType;
        const senderLabel =
          effectiveSenderType === 'RESTOCKER'
            ? `${session.fullName} (Restocker)`
            : `${session.fullName} (Admin / Kasir)`;
        const inquiry = service.appendInquiryMessage(String(req.params.id), {
          senderType: effectiveSenderType,
          body: parsed.data.body,
          senderLabel,
        });
        res.json({ inquiry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengirim pesan.' });
      }
    }
  );

  return router;
}
