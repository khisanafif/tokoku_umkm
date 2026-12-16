import express from 'express';
import { z } from 'zod';
import {
  OrderStatus,
  PaymentMethod,
  PreOrderPaymentOption,
  PriceTierType,
  SalesChannel,
  ValuationMethod,
} from '@tokoku/shared/enums';
import { calculateHaversineKm } from '@tokoku/shared/engine';
import type { PersistentStore } from '../persistentStore';
import type { StaffAuthStore } from '../staffAuth';
import type { BusinessService } from './businessService';
import {
  computeRoadDistanceKm,
  geocodeIndonesianAddress,
  reverseGeocodeIndonesianCoords,
} from './geoHelper';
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

const productPatchSchema = productCreateSchema.partial().extend({
  poPaymentPolicy: z.enum(['FULL_ONLY', 'DP_ONLY', 'DP_OR_FULL', '']).optional(),
});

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
  voucherCode: z.string().max(32).optional(),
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
  voucherCode: z.string().max(32).optional(),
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
  service: BusinessService,
  store?: PersistentStore
): express.Router {
  const router = express.Router();
  const runWrite = <T>(fn: () => T): Promise<T> =>
    store ? store.runAtomic(fn) : Promise.resolve().then(fn);

  // Real-Time Address Geocoding & Road Distance Estimator (OpenStreetMap Nominatim + OSRM)
  router.post('/geo/estimate', async (req, res) => {
    const schema = z.object({
      address: z.string().max(300).optional(),
      cityHint: z.string().max(80).optional(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
      branchId: z.string().max(64).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Format alamat atau koordinat tidak valid.' });
    }

    const { address, cityHint, branchId } = parsed.data;
    let latitude = parsed.data.latitude;
    let longitude = parsed.data.longitude;
    let matchedAddress: string | null = null;

    const snap = store ? store.getSnapshot() : null;
    const activeBranches = (snap?.branches ?? []).filter((b) => b.isActive);
    const requestedBranch =
      activeBranches.find((b) => b.id === branchId) ??
      snap?.branches.find((b) => b.id === branchId) ??
      activeBranches[0] ??
      snap?.branches[0];

    if (latitude !== undefined && longitude !== undefined) {
      matchedAddress = await reverseGeocodeIndonesianCoords(latitude, longitude);
    } else if (address && address.trim().length >= 3) {
      const geo = await geocodeIndonesianAddress(
        address.trim(),
        cityHint?.trim() || requestedBranch?.city
      );
      if (!geo) {
        return res.status(404).json({
          error:
            'Alamat belum ditemukan di peta. Coba sertakan nama jalan, kelurahan/kecamatan, dan kota (atau gunakan tombol GPS).',
        });
      }
      latitude = geo.latitude;
      longitude = geo.longitude;
      matchedAddress = geo.displayName;
    } else {
      return res.status(400).json({
        error: 'Masukkan alamat minimal 3 karakter atau aktifkan GPS terlebih dahulu.',
      });
    }

    // Find nearest active branch by coordinates
    let nearestBranch = requestedBranch;
    if (activeBranches.length > 0) {
      nearestBranch = [...activeBranches].sort(
        (a, b) =>
          calculateHaversineKm(latitude!, longitude!, a.latitude, a.longitude) -
          calculateHaversineKm(latitude!, longitude!, b.latitude, b.longitude)
      )[0];
    }

    const targetBranch = requestedBranch ?? nearestBranch;
    let distanceKm = 0;
    let distanceSource: 'OSRM_ROAD' | 'HAVERSINE_ESTIMATE' = 'HAVERSINE_ESTIMATE';
    let durationMinutes: number | undefined;

    if (targetBranch) {
      const road = await computeRoadDistanceKm(
        targetBranch.latitude,
        targetBranch.longitude,
        latitude,
        longitude
      );
      distanceKm = road.distanceKm;
      distanceSource = road.source;
      durationMinutes = road.durationMinutes;
    }

    return res.json({
      latitude,
      longitude,
      matchedAddress: matchedAddress ?? address?.trim() ?? '',
      branchId: targetBranch?.id ?? null,
      branchName: targetBranch?.name ?? null,
      branchCity: targetBranch?.city ?? null,
      nearestBranchId: nearestBranch?.id ?? null,
      nearestBranchName: nearestBranch?.name ?? null,
      distanceKm,
      distanceSource,
      durationMinutes,
    });
  });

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
  router.put('/settings', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Pengaturan toko tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const storeSettings = await runWrite(() => service.updateStoreSettings(parsed.data, session));
      res.json({ storeSettings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.' });
    }
  });

  // Sanitized JSON Backup Export for UMKM Owners (Admin only, excludes password hashes)
  router.get('/store/backup', requireStaff(staffAuth, ['ADMIN']), (_req, res) => {
    const backup = service.exportStoreBackup();
    res.json(backup);
  });

  // Restore JSON Backup for UMKM Owners (Admin only, preserves staff accounts & password hashes)
  router.post('/store/restore', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const restoreSchema = z.object({
      storeSettings: z.record(z.string(), z.unknown()),
      branches: z.array(z.record(z.string(), z.unknown())).min(1),
      variants: z.array(z.record(z.string(), z.unknown())).default([]),
      stocks: z.array(z.record(z.string(), z.unknown())).default([]),
      movements: z.array(z.record(z.string(), z.unknown())).optional(),
      orders: z.array(z.record(z.string(), z.unknown())).optional(),
      shifts: z.array(z.record(z.string(), z.unknown())).optional(),
      journals: z.array(z.record(z.string(), z.unknown())).optional(),
      templates: z.array(z.record(z.string(), z.unknown())).optional(),
      inquiries: z.array(z.record(z.string(), z.unknown())).optional(),
      auditLogs: z.array(z.record(z.string(), z.unknown())).optional(),
      vouchers: z.array(z.record(z.string(), z.unknown())).optional(),
      customers: z.array(z.record(z.string(), z.unknown())).optional(),
    });
    const parsed = restoreSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Format file backup JSON tidak valid. Pastikan file berasal dari fitur Unduh Backup JSON.',
      });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = await runWrite(() =>
        service.restoreStoreBackup(
          parsed.data as unknown as Parameters<BusinessService['restoreStoreBackup']>[0],
          session
        )
      );
      if (store) {
        staffAuth.syncFromSnapshot(store.getSnapshot());
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal memulihkan backup data toko.',
      });
    }
  });

  // One-Click Clean Start for UMKM: wipes demo coffee seed data and initializes the owner's store + first branch
  router.post('/store/reset-demo', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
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
      // Best-effort geocode with strict 2s cap so Vercel serverless never times out before committing reset
      const geo = await Promise.race([
        geocodeIndonesianAddress(parsed.data.branchAddress, parsed.data.branchCity),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ]);
      const result = await runWrite(() =>
        service.resetDemoToCleanStore(
          {
            ...parsed.data,
            latitude: geo?.latitude,
            longitude: geo?.longitude,
          },
          session
        )
      );
      if (store) {
        staffAuth.syncFromSnapshot(store.getSnapshot());
      }
      res.json({
        ...result,
        durablePersistence: store ? store.isDurable() : true,
        storageDriver: store ? store.getStorageDriverName() : 'file-json',
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mereset data demo.',
      });
    }
  });

  // Bulk CSV Product Import (Admin only)
  router.post('/products/bulk-import', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const rowSchema = z.object({
      sku: z.string().max(64).optional(),
      productName: z.string().min(2).max(120),
      variantName: z.string().max(80).optional(),
      category: z.string().max(64).optional(),
      basePrice: decimalStrSchema,
      memberPrice: decimalStrSchema.optional(),
      wholesalePrice: decimalStrSchema.optional(),
      wholesaleMinQty: z.number().int().min(1).max(10000).optional(),
      defaultCostPrice: decimalStrSchema.default('0.00'),
      weightGrams: z.number().int().min(1).max(1000000).optional(),
      factoryBarcode: z.string().max(64).optional(),
      initialStock: z.number().int().min(0).max(100000).optional(),
    });
    const bulkSchema = z.object({
      products: z.array(rowSchema).min(1).max(300),
    });
    const parsed = bulkSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Format data impor CSV tidak valid.',
      });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = await runWrite(() => service.bulkImportProducts(parsed.data.products, session));
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal mengimpor produk massal.',
      });
    }
  });

  // Product / Variant CRUD
  router.post('/products', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = productCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data produk tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const d = parsed.data;
      const result = await runWrite(() =>
        service.createProductVariant(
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
        )
      );
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menambah produk.' });
    }
  });

  router.patch('/products/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = productPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Pembaruan produk tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const variant = await runWrite(() =>
        service.updateProductVariant(
          String(req.params.id),
          parsed.data as Partial<import('@tokoku/shared/types').ProductVariantItem>,
          session
        )
      );
      res.json({ variant });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui produk.' });
    }
  });

  router.delete('/products/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const variant = await runWrite(() =>
        service.deactivateProductVariant(String(req.params.id), session)
      );
      res.json({ variant });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menonaktifkan produk.' });
    }
  });

  // Barcode update allowed for Admin and Kasir
  router.patch(
    '/products/:id/barcode',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const parsed = barcodePatchSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Data barcode tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const variant = await runWrite(() =>
          service.updateProductVariant(String(req.params.id), parsed.data, session)
        );
        res.json({ variant });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan barcode.' });
      }
    }
  );

  // Branch CRUD
  router.post('/branches', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = branchCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data cabang tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const result = await runWrite(() => service.createBranch(parsed.data, session));
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat cabang.' });
    }
  });

  router.patch('/branches/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const parsed = branchPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Pembaruan cabang tidak valid.' });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const branch = await runWrite(() =>
        service.updateBranch(String(req.params.id), parsed.data, session)
      );
      res.json({ branch });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui cabang.' });
    }
  });

  // Storefront Checkout (Server-Validated + ACID Row-Locked)
  router.post('/orders/checkout', async (req, res) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Data checkout tidak valid.',
      });
    }
    try {
      const result = await runWrite(() =>
        service.checkoutOrder({
          ...parsed.data,
          customerEmail: parsed.data.customerEmail || undefined,
        })
      );
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout gagal diproses.' });
    }
  });

  // Reseller Sales Order Entry (Mitra Penjual — otomatis harga Reseller/Grosir & status PENDING)
  router.post(
    '/orders/reseller',
    requireStaff(staffAuth, ['RESELLER']),
    async (req, res) => {
      const parsed = checkoutSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data pesanan reseller tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.checkoutOrder(
            {
              ...parsed.data,
              channel: SalesChannel.WHATSAPP,
              customerEmail: parsed.data.customerEmail || undefined,
              markPaidImmediately: false,
            },
            session
          )
        );
        const sanitizedOrder = {
          ...result.order,
          totalCogs: '0.00',
          items: result.order.items.map((it) => ({ ...it, unitCogs: '0.00', lineCogs: '0.00' })),
        };
        const sanitizedStocks = result.updatedStocks.map((s) => ({
          ...s,
          weightedAvgCost: '0.00',
          fifoBatches: [],
        }));
        const sanitizedVariants = result.updatedVariants
          .filter((v) => v.isActive !== false)
          .map((v) => ({ ...v, defaultCostPrice: '0.00' }));
        res.status(result.duplicate ? 200 : 201).json({
          duplicate: result.duplicate,
          order: sanitizedOrder,
          updatedStocks: sanitizedStocks,
          updatedVariants: sanitizedVariants,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal membuat pesanan reseller.',
        });
      }
    }
  );

  // Staff Manual Order Entry (WhatsApp / DM Instagram / Telepon)
  router.post(
    '/orders/manual',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const manualSchema = checkoutSchema.extend({
        channel: z.nativeEnum(SalesChannel).default(SalesChannel.WHATSAPP),
        discountTotal: decimalStrSchema.optional(),
        markPaidImmediately: z.boolean().optional(),
      });
      const parsed = manualSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data pesanan manual tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.checkoutOrder(
            {
              ...parsed.data,
              customerEmail: parsed.data.customerEmail || undefined,
            },
            session
          )
        );
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal membuat pesanan manual.',
        });
      }
    }
  );

  router.patch(
    '/orders/:id/status',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const nextStatus = req.body?.status as OrderStatus;
      if (!Object.values(OrderStatus).includes(nextStatus)) {
        return res.status(400).json({ error: 'Status pesanan tidak valid.' });
      }
      const courierName =
        typeof req.body?.courierName === 'string' ? req.body.courierName.slice(0, 80) : undefined;
      const awbNumber =
        typeof req.body?.awbNumber === 'string' ? req.body.awbNumber.slice(0, 64) : undefined;
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.advanceOrderStatus(String(req.params.id), nextStatus, session, {
            courierName,
            awbNumber,
          })
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui status.' });
      }
    }
  );

  router.post(
    '/orders/:id/confirm-payment',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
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
        const result = await runWrite(() =>
          service.confirmOrderPayment(String(req.params.id), parsed.data, session)
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengonfirmasi pembayaran.' });
      }
    }
  );

  router.post(
    '/orders/:id/cancel',
    requireStaff(staffAuth, ['ADMIN']),
    async (req, res) => {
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
        const result = await runWrite(() =>
          service.cancelOrRefundOrder(String(req.params.id), parsed.data, session)
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membatalkan/meretur pesanan.' });
      }
    }
  );

  router.patch(
    '/orders/:id/shipping',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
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
        const order = await runWrite(() =>
          service.updateOrderShipping(String(req.params.id), parsed.data, session)
        );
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
    async (req, res) => {
      const parsed = posTransactionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data transaksi kasir tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() => service.recordPosTransaction(parsed.data, session));
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Transaksi kasir gagal.' });
      }
    }
  );

  router.post(
    '/pos/transactions/sync',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const batchSchema = z.object({
        transactions: z.array(posTransactionSchema).min(1).max(200),
      });
      const parsed = batchSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Payload antrean sinkronisasi offline tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.syncOfflinePosTransactions(parsed.data.transactions, session)
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Gagal menyinkronkan antrean transaksi offline.',
        });
      }
    }
  );

  router.post(
    '/pos/shifts/open',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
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
        const shift = await runWrite(() => service.openPosShift(parsed.data, session));
        res.status(201).json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuka shift.' });
      }
    }
  );

  router.post(
    '/pos/shifts/:id/close',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const schema = z.object({ actualClosingCash: decimalStrSchema });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Nominal kas fisik tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const shift = await runWrite(() =>
          service.closePosShift(
            String(req.params.id),
            parsed.data.actualClosingCash,
            session
          )
        );
        res.json({ shift });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menutup shift.' });
      }
    }
  );

  router.post(
    '/pos/shifts/:id/cash-movement',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const schema = z.object({
        type: z.enum(['CASH_IN', 'CASH_OUT', 'BANK_DROP']),
        amount: decimalStrSchema,
        category: z.string().min(2).max(48),
        notes: z.string().max(180).default(''),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data mutasi kas shift tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.recordShiftCashMovement(String(req.params.id), parsed.data, session)
        );
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal mencatat mutasi kas shift.',
        });
      }
    }
  );

  // Vouchers & Promo Codes
  router.post('/vouchers/validate', (req, res) => {
    const schema = z.object({
      code: z.string().min(2).max(32),
      itemsSubtotal: decimalStrSchema,
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Kode voucher atau subtotal belanja tidak valid.' });
    }
    try {
      const result = service.validateVoucher(parsed.data.code, parsed.data.itemsSubtotal);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Voucher tidak dapat digunakan.',
      });
    }
  });

  router.post('/vouchers', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const schema = z.object({
      code: z.string().min(3).max(24),
      name: z.string().min(2).max(80),
      discountType: z.enum(['PERCENT', 'FIXED']),
      discountValue: decimalStrSchema,
      maxDiscountAmount: decimalStrSchema.optional(),
      minOrderAmount: decimalStrSchema.optional(),
      maxUsageCount: z.number().int().min(1).max(100000).optional(),
      expiresAt: z.string().max(32).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Data voucher promo tidak valid.',
      });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const voucher = await runWrite(() => service.createVoucher(parsed.data, session));
      res.status(201).json({ voucher });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal membuat voucher promo.',
      });
    }
  });

  router.patch('/vouchers/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    const schema = z.object({
      name: z.string().min(2).max(80).optional(),
      discountType: z.enum(['PERCENT', 'FIXED']).optional(),
      discountValue: decimalStrSchema.optional(),
      maxDiscountAmount: decimalStrSchema.optional(),
      minOrderAmount: decimalStrSchema.optional(),
      maxUsageCount: z.number().int().min(0).max(100000).optional(),
      expiresAt: z.string().max(32).optional(),
      isActive: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Pembaruan voucher tidak valid.',
      });
    }
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      const voucher = await runWrite(() =>
        service.updateVoucher(String(req.params.id), parsed.data, session)
      );
      res.json({ voucher });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal memperbarui voucher.',
      });
    }
  });

  router.delete('/vouchers/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
    try {
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      await runWrite(() => service.deleteVoucher(String(req.params.id), session));
      res.json({ deleted: true });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Gagal menghapus voucher.',
      });
    }
  });

  // Customer Directory & Member Tiers (Admin + Kasir)
  router.post(
    '/customers',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const schema = z.object({
        name: z.string().min(2).max(100),
        whatsapp: z.string().max(24).default(''),
        email: z.string().email().max(120).optional().or(z.literal('')),
        tier: z.nativeEnum(PriceTierType).optional(),
        notes: z.string().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data pelanggan tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const customer = await runWrite(() =>
          service.createOrUpdateCustomer(
            { ...parsed.data, email: parsed.data.email || undefined },
            session
          )
        );
        res.status(201).json({ customer });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal menyimpan data pelanggan.',
        });
      }
    }
  );

  router.patch(
    '/customers/:id',
    requireStaff(staffAuth, ['ADMIN', 'KASIR']),
    async (req, res) => {
      const schema = z.object({
        name: z.string().min(2).max(100).optional(),
        whatsapp: z.string().max(24).optional(),
        email: z.string().email().max(120).optional().or(z.literal('')),
        tier: z.nativeEnum(PriceTierType).optional(),
        notes: z.string().max(300).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Pembaruan pelanggan tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const customer = await runWrite(() =>
          service.updateCustomer(String(req.params.id), parsed.data, session)
        );
        res.json({ customer });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal memperbarui data pelanggan.',
        });
      }
    }
  );

  // Inventory Adjustment, Metadata & Transfer (Restocker dapat menambah/kelola stok cabang sendiri; Transfer hanya Admin)
  router.patch(
    '/inventory/stock-meta',
    requireStaff(staffAuth, ['ADMIN', 'RESTOCKER']),
    async (req, res) => {
      const schema = z.object({
        branchId: z.string().min(1).max(64),
        variantId: z.string().min(1).max(64),
        reorderPoint: z.number().int().min(0).max(100000).optional(),
        binLocation: z.string().min(1).max(32).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Data batas stok/rak tidak valid.',
        });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const stock = await runWrite(() => service.updateBranchStockMeta(parsed.data, session));
        res.json({
          stock:
            session.role === 'RESTOCKER'
              ? { ...stock, weightedAvgCost: '0.00', fifoBatches: [] }
              : stock,
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal memperbarui aturan stok.',
        });
      }
    }
  );

  router.post(
    '/inventory/adjust',
    requireStaff(staffAuth, ['ADMIN', 'RESTOCKER']),
    async (req, res) => {
      const parsed = inventoryAdjustSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data penyesuaian stok tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.adjustInventory(
            {
              branchId: parsed.data.branchId,
              variantId: parsed.data.variantId,
              qtyDelta: parsed.data.qtyDelta,
              unitCost: session.role === 'ADMIN' ? parsed.data.unitCost ?? '0.00' : '0.00',
              notes: parsed.data.notes,
            },
            session
          )
        );
        if (session.role === 'RESTOCKER') {
          return res.status(201).json({
            stock: { ...result.stock, weightedAvgCost: '0.00', fifoBatches: [] },
            movement: { ...result.movement, unitCost: '0.00' },
          });
        }
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyesuaikan stok.' });
      }
    }
  );

  router.post(
    '/inventory/transfer',
    requireStaff(staffAuth, ['ADMIN']),
    async (req, res) => {
      const parsed = inventoryTransferSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Data transfer stok tidak valid.' });
      }
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() => service.transferInventory(parsed.data, session));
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
    async (req, res) => {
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
        const result = await runWrite(() => service.recordOperatingExpense(parsed.data, session));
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
    async (req, res) => {
      try {
        const session = (req as StaffAuthenticatedRequest).staffSession!;
        const result = await runWrite(() =>
          service.reverseJournal(String(req.params.id), session)
        );
        res.status(201).json(result);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat jurnal balik.' });
      }
    }
  );

  // WhatsApp Templates & Stock Inquiries
  router.put('/templates/:id', requireStaff(staffAuth, ['ADMIN']), async (req, res) => {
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
      const template = await runWrite(() =>
        service.updateTemplate(String(req.params.id), parsed.data, session)
      );
      res.json({ template });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan template.' });
    }
  });

  router.post(
    '/inquiries',
    requireStaff(staffAuth, ['ADMIN', 'KASIR', 'RESTOCKER', 'RESELLER']),
    async (req, res) => {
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
      const initialSenderType: 'ADMIN_KASIR' | 'RESTOCKER' | 'RESELLER' =
        session.role === 'RESTOCKER'
          ? 'RESTOCKER'
          : session.role === 'RESELLER'
            ? 'RESELLER'
            : 'ADMIN_KASIR';
      const roleLabel =
        session.role === 'RESTOCKER'
          ? 'Restocker Gudang'
          : session.role === 'RESELLER'
            ? 'Reseller'
            : 'Admin / Kasir';
      try {
        const inquiry = await runWrite(() =>
          service.createInquiry(
            {
              branchId: parsed.data.branchId,
              sku: parsed.data.sku,
              productName: parsed.data.productName,
              buyerName:
                session.role === 'RESELLER'
                  ? `${session.fullName} (Reseller)`
                  : parsed.data.buyerName?.trim() || `${session.fullName} (${roleLabel})`,
              initialMessage: parsed.data.initialMessage,
              senderType: initialSenderType,
            },
            session
          )
        );
        res.status(201).json({ inquiry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal membuat tiket.' });
      }
    }
  );

  router.post(
    '/inquiries/:id/messages',
    requireStaff(staffAuth, ['ADMIN', 'KASIR', 'RESTOCKER', 'RESELLER']),
    async (req, res) => {
      const schema = z.object({
        senderType: z.enum(['ADMIN_KASIR', 'RESTOCKER', 'RESELLER']),
        body: z.string().min(1).max(600),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Pesan tidak valid.' });
      }
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      try {
        const effectiveSenderType: 'ADMIN_KASIR' | 'RESTOCKER' | 'RESELLER' =
          session.role === 'RESTOCKER'
            ? 'RESTOCKER'
            : session.role === 'RESELLER'
              ? 'RESELLER'
              : parsed.data.senderType;
        const senderLabel =
          effectiveSenderType === 'RESTOCKER'
            ? `${session.fullName} (Restocker)`
            : effectiveSenderType === 'RESELLER'
              ? `${session.fullName} (Reseller)`
              : `${session.fullName} (Admin / Kasir)`;
        const inquiry = await runWrite(() =>
          service.appendInquiryMessage(
            String(req.params.id),
            {
              senderType: effectiveSenderType,
              body: parsed.data.body,
              senderLabel,
            },
            session
          )
        );
        res.json({ inquiry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal mengirim pesan.' });
      }
    }
  );

  router.patch(
    '/inquiries/:id/status',
    requireStaff(staffAuth, ['ADMIN', 'KASIR', 'RESTOCKER', 'RESELLER']),
    async (req, res) => {
      const schema = z.object({
        status: z.enum(['OPEN', 'RESOLVED']),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Status tiket tidak valid.' });
      }
      const session = (req as StaffAuthenticatedRequest).staffSession!;
      try {
        const inquiry = await runWrite(() =>
          service.updateInquiryStatus(String(req.params.id), parsed.data.status, session)
        );
        res.json({ inquiry });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Gagal memperbarui status tiket.',
        });
      }
    }
  );

  return router;
}
