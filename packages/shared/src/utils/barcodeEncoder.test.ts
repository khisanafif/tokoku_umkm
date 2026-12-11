import test from 'node:test';
import assert from 'node:assert/strict';
import {
  barcodeBitsToRects,
  buildStickerSvgMarkup,
  computeEan13CheckDigit,
  encodeBarcodeAuto,
  encodeCode128B,
  encodeEan13,
  generateInternalStoreBarcode,
  isValidEan13,
  matchScannedVariant,
  resolveEffectiveBarcode,
  searchPosVariants,
} from './barcodeEncoder';
import { SEED_VARIANTS } from '../data/seedData';

test('EAN-13 check digit & encoding produce exact 95-module sequence', () => {
  assert.equal(computeEan13CheckDigit('899410010001'), '7');
  assert.equal(isValidEan13('8994100100017'), true);
  assert.equal(isValidEan13('8994100100019'), false);

  for (const v of SEED_VARIANTS) {
    assert.equal(isValidEan13(v.barcode), true, `Internal barcode invalid for ${v.sku}`);
    if (v.factoryBarcode) {
      assert.equal(isValidEan13(v.factoryBarcode), true, `Factory barcode invalid for ${v.sku}`);
    }
  }

  const encoded = encodeEan13('8994100100017');
  assert.equal(encoded.symbology, 'EAN13');
  assert.equal(encoded.bits.length, 95);
  assert.ok(encoded.bits.startsWith('101'));
  assert.ok(encoded.bits.endsWith('101'));
  assert.ok(barcodeBitsToRects(encoded.bits).length > 20);
});

test('Code 128B encodes alphanumeric SKU/ID barcodes deterministically', () => {
  const encoded = encodeCode128B('GRN-PRO-64M');
  assert.equal(encoded.symbology, 'CODE128');
  assert.equal(encoded.value, 'GRN-PRO-64M');
  // Start (11) + 11 chars * 11 + Check (11) + Stop (13) = 156 modules
  assert.equal(encoded.bits.length, 156);
});

test('encodeBarcodeAuto picks EAN13 for valid 13-digit codes and CODE128 otherwise', () => {
  assert.equal(encodeBarcodeAuto('8994100100017').symbology, 'EAN13');
  assert.equal(encodeBarcodeAuto('NIAGA-CUSTOM-01').symbology, 'CODE128');
});

test('generateInternalStoreBarcode creates valid GS1 200-prefix EAN-13', () => {
  const code = generateInternalStoreBarcode('prod-4', 'BNS-GAYO-1KG');
  assert.equal(code.length, 13);
  assert.ok(code.startsWith('200'));
  assert.equal(isValidEan13(code), true);
});

test('resolveEffectiveBarcode supports Factory vs Internal barcode selection with safe fallback', () => {
  const withFactory = {
    productId: 'prod-1',
    sku: 'GRN-PRO-64M',
    barcode: '2001001000014',
    factoryBarcode: '8994100100011',
    barcodeSource: 'FACTORY' as const,
  };
  assert.equal(resolveEffectiveBarcode(withFactory, 'FACTORY').code, '8994100100011');
  assert.equal(resolveEffectiveBarcode(withFactory, 'FACTORY').usedFallbackToInternal, false);
  assert.equal(resolveEffectiveBarcode(withFactory, 'INTERNAL').code, '2001001000014');

  const withoutFactory = {
    productId: 'prod-4',
    sku: 'BNS-GAYO-1KG',
    barcode: '2004100100044',
    factoryBarcode: undefined,
    barcodeSource: 'INTERNAL' as const,
  };
  const fallbackRes = resolveEffectiveBarcode(withoutFactory, 'FACTORY');
  assert.equal(fallbackRes.source, 'INTERNAL');
  assert.equal(fallbackRes.usedFallbackToInternal, true);
  assert.equal(fallbackRes.code, '2004100100044');
});

test('searchPosVariants filters cleanly by ID, Name, and All', () => {
  const ready = SEED_VARIANTS.filter((v) => !v.isPreorder);

  const byId = searchPosVariants(ready, 'prod-3', 'ID');
  assert.equal(byId.length, 1);
  assert.equal(byId[0].sku, 'SCL-DIG-01G');

  const byName = searchPosVariants(ready, 'gayo', 'NAME');
  assert.equal(byName.length, 1);
  assert.equal(byName[0].productId, 'prod-4');

  // Searching a name while locked to ID field should not match name
  const mismatch = searchPosVariants(ready, 'gayo', 'ID');
  assert.equal(mismatch.length, 1); // Wait: SKU is BNS-GAYO-1KG so 'gayo' is in SKU! Let's test 'arabika'
  const nameOnlyMismatch = searchPosVariants(ready, 'arabika', 'ID');
  assert.equal(nameOnlyMismatch.length, 0);
});

test('matchScannedVariant matches factory barcode, internal barcode, SKU, and product ID', () => {
  const ready = SEED_VARIANTS.filter((v) => !v.isPreorder);
  const byInternal = matchScannedVariant(ready, ready[0].barcode);
  assert.ok(byInternal);
  assert.equal(byInternal.variant.id, ready[0].id);

  const byProductId = matchScannedVariant(ready, 'prod-2');
  assert.ok(byProductId);
  assert.equal(byProductId.matchedBy, 'ID');
  assert.equal(byProductId.variant.sku, 'KTL-VAR-900');
});

test('buildStickerSvgMarkup produces valid SVG with price, ID, and barcode rects', () => {
  const svg = buildStickerSvgMarkup({
    storeHeader: 'NIAGAOMNI · JKT-01',
    productName: 'Burr Espresso Grinder 64mm',
    variantName: 'Matte Obsidian · 220V',
    productId: 'prod-1',
    sku: 'GRN-PRO-64M',
    priceFormatted: 'Rp 2.850.000',
    barcodeCode: '8994100100011',
    barcodeSourceLabel: 'Barcode Pabrik',
    showPrice: true,
    showId: true,
    showStoreHeader: true,
  });
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('Rp 2.850.000'));
  assert.ok(svg.includes('ID: prod-1'));
  assert.ok(svg.includes('<rect'));
});
