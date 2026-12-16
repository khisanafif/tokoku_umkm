import type { ProductVariantItem } from '../types/omnichannel';

export type BarcodeSymbology = 'EAN13' | 'CODE128';
export type BarcodeSourceType = 'FACTORY' | 'INTERNAL';
export type PosSearchField = 'ALL' | 'ID' | 'NAME';

export interface EncodedBarcode {
  value: string;
  symbology: BarcodeSymbology;
  /** String of '1' (black bar) and '0' (white space) modules */
  bits: string;
  displayText: string;
}

export interface EffectiveBarcodeResolution {
  code: string;
  source: BarcodeSourceType;
  label: string;
  usedFallbackToInternal: boolean;
}

// ============================================================================
// EAN-13 ENCODING TABLES (ISO/IEC 15420)
// ============================================================================
const EAN_L_CODES = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
];

const EAN_G_CODES = [
  '0100111', '0110011', '0011011', '0100001', '0011101',
  '0111001', '0000101', '0010001', '0001001', '0010111',
];

const EAN_R_CODES = [
  '1110010', '1100110', '1101100', '1000010', '1011100',
  '1001110', '1010000', '1000100', '1001000', '1110100',
];

const EAN_PARITY_PATTERNS = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
];

/**
 * Computes standard EAN-13 check digit from the first 12 numeric digits.
 */
export function computeEan13CheckDigit(twelveDigits: string): string {
  if (!/^\d{12}$/.test(twelveDigits)) {
    throw new Error('EAN-13 membutuhkan tepat 12 digit angka untuk menghitung check digit.');
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return String(check);
}

/**
 * Validates whether a 13-digit string has a valid EAN-13 check digit.
 */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  return computeEan13CheckDigit(code.slice(0, 12)) === code[12];
}

export function encodeEan13(rawDigits: string): EncodedBarcode {
  const digits = rawDigits.replace(/\s+/g, '');
  let full13 = digits;
  if (/^\d{12}$/.test(digits)) {
    full13 = digits + computeEan13CheckDigit(digits);
  }
  if (!/^\d{13}$/.test(full13)) {
    throw new Error(`Kode "${rawDigits}" bukan EAN-13 valid.`);
  }

  const firstDigit = Number(full13[0]);
  const parity = EAN_PARITY_PATTERNS[firstDigit];
  let bits = '101'; // Left guard

  for (let i = 1; i <= 6; i++) {
    const d = Number(full13[i]);
    bits += parity[i - 1] === 'L' ? EAN_L_CODES[d] : EAN_G_CODES[d];
  }

  bits += '01010'; // Center guard

  for (let i = 7; i <= 12; i++) {
    const d = Number(full13[i]);
    bits += EAN_R_CODES[d];
  }

  bits += '101'; // Right guard

  return {
    value: full13,
    symbology: 'EAN13',
    bits,
    displayText: `${full13[0]} ${full13.slice(1, 7)} ${full13.slice(7)}`,
  };
}

// ============================================================================
// CODE 128B ENCODING TABLE (ISO/IEC 15417) — supports ASCII 32..126
// ============================================================================
const CODE128_PATTERNS: string[] = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100',
  '10001001100', '10011001000', '10011000100', '10001100100', '11001001000',
  '11001000100', '11000100100', '10110011100', '10011011100', '10011001110',
  '10111001100', '10011101100', '10011100110', '11001110010', '11001011100',
  '11001001110', '11011100100', '11001110100', '11101101110', '11101001100',
  '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000',
  '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
  '11000101000', '11000100010', '10110111000', '10110001110', '10001101110',
  '10111011000', '10111000110', '10001110110', '11101110110', '11010001110',
  '11000101110', '11011101000', '11011100010', '11011101110', '11101011000',
  '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100',
  '10010110000', '10010000110', '10000101100', '10000100110', '10110010000',
  '10110000100', '10011010000', '10011000010', '10000110100', '10000110010',
  '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
  '10100111100', '10010111100', '10010011110', '10111100100', '10011110100',
  '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110',
  '10111101000', '10111100010', '11110101000', '11110100010', '10111011110',
  '10111101110', '11101011110', '11110101110', '11010000100', '11010010000',
  '11010011100', '1100011101011',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

export function encodeCode128B(input: string): EncodedBarcode {
  const sanitized = input
    .trim()
    .replace(/[^\x20-\x7E]/g, '')
    .slice(0, 32);
  const value = sanitized.length > 0 ? sanitized : 'NIAGA-0001';

  let checksum = START_CODE_B;
  let bits = CODE128_PATTERNS[START_CODE_B];

  for (let i = 0; i < value.length; i++) {
    const codeVal = value.charCodeAt(i) - 32;
    checksum += codeVal * (i + 1);
    bits += CODE128_PATTERNS[codeVal];
  }

  const checkSymbol = checksum % 103;
  bits += CODE128_PATTERNS[checkSymbol];
  bits += CODE128_PATTERNS[STOP_CODE];

  return {
    value,
    symbology: 'CODE128',
    bits,
    displayText: value,
  };
}

/**
 * Automatically chooses EAN-13 if input is a valid 13-digit numeric EAN-13 code,
 * otherwise encodes as universally scannable Code 128B.
 */
export function encodeBarcodeAuto(rawCode: string): EncodedBarcode {
  const trimmed = rawCode.trim();
  if (isValidEan13(trimmed)) {
    return encodeEan13(trimmed);
  }
  return encodeCode128B(trimmed);
}

/**
 * Generates a deterministic internal EAN-13 barcode (prefix '200' for in-store use per GS1)
 * from a product ID or SKU so staff can print scannable store stickers for items without factory barcodes.
 */
export function generateInternalStoreBarcode(productId: string, sku: string): string {
  const seed = `${productId}:${sku}`.toUpperCase();
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 1_000_000_000;
  }
  const nineDigits = String(hash).padStart(9, '0');
  const twelve = `200${nineDigits}`;
  return twelve + computeEan13CheckDigit(twelve);
}

/**
 * Resolves which barcode code should be printed on a sticker for a variant.
 */
export function resolveEffectiveBarcode(
  variant: Pick<ProductVariantItem, 'productId' | 'sku' | 'barcode' | 'factoryBarcode' | 'barcodeSource'>,
  preferredSource?: BarcodeSourceType
): EffectiveBarcodeResolution {
  const source: BarcodeSourceType =
    preferredSource ??
    variant.barcodeSource ??
    (variant.factoryBarcode ? 'FACTORY' : 'INTERNAL');

  if (source === 'FACTORY' && variant.factoryBarcode && variant.factoryBarcode.trim().length > 0) {
    return {
      code: variant.factoryBarcode.trim(),
      source: 'FACTORY',
      label: 'Barcode Pabrik',
      usedFallbackToInternal: false,
    };
  }

  const internalCode =
    variant.barcode && variant.barcode.trim().length > 0
      ? variant.barcode.trim()
      : generateInternalStoreBarcode(variant.productId, variant.sku);

  return {
    code: internalCode,
    source: 'INTERNAL',
    label: 'Barcode Toko (Internal)',
    usedFallbackToInternal: source === 'FACTORY',
  };
}

/**
 * Converts an EncodedBarcode bit string into contiguous SVG bar rectangles (x, width)
 * for razor-sharp rendering and compact SVG downloads.
 */
export function barcodeBitsToRects(bits: string): Array<{ x: number; width: number }> {
  const rects: Array<{ x: number; width: number }> = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === '1') {
      const start = i;
      while (i < bits.length && bits[i] === '1') {
        i++;
      }
      rects.push({ x: start, width: i - start });
    } else {
      i++;
    }
  }
  return rects;
}

/**
 * Matches a barcode scanner submission against factory barcode, internal store barcode,
 * SKU, variant ID, or product ID (exact match prioritized).
 */
export function matchScannedVariant(
  variants: ProductVariantItem[],
  rawScan: string
): { variant: ProductVariantItem; matchedBy: 'FACTORY_BARCODE' | 'INTERNAL_BARCODE' | 'SKU' | 'ID' } | null {
  const q = rawScan.trim().toLowerCase();
  if (!q) return null;
  const activeVariants = variants.filter((v) => v.isActive !== false);

  const byFactory = activeVariants.find(
    (v) => v.factoryBarcode && v.factoryBarcode.trim().toLowerCase() === q
  );
  if (byFactory) return { variant: byFactory, matchedBy: 'FACTORY_BARCODE' };

  const byInternal = activeVariants.find((v) => v.barcode.trim().toLowerCase() === q);
  if (byInternal) return { variant: byInternal, matchedBy: 'INTERNAL_BARCODE' };

  const bySku = activeVariants.find((v) => v.sku.trim().toLowerCase() === q);
  if (bySku) return { variant: bySku, matchedBy: 'SKU' };

  const byId = activeVariants.find(
    (v) =>
      v.productId.trim().toLowerCase() === q ||
      v.id.trim().toLowerCase() === q
  );
  if (byId) return { variant: byId, matchedBy: 'ID' };

  return null;
}

/**
 * Filters POS variants by ID (productId / variantId / SKU), Name (productName / variantName / category),
 * or All fields (including factory & internal barcodes).
 */
export function searchPosVariants(
  variants: ProductVariantItem[],
  query: string,
  field: PosSearchField = 'ALL'
): ProductVariantItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return variants;

  return variants.filter((v) => {
    const idFields = [v.productId, v.id, v.sku].map((s) => s.toLowerCase());
    const nameFields = [v.productName, v.variantName, v.category].map((s) => s.toLowerCase());
    const barcodeFields = [v.barcode, v.factoryBarcode ?? ''].map((s) => s.toLowerCase());

    if (field === 'ID') {
      return idFields.some((f) => f.includes(q));
    }
    if (field === 'NAME') {
      return nameFields.some((f) => f.includes(q));
    }
    return [...idFields, ...nameFields, ...barcodeFields].some((f) => f.includes(q));
  });
}

/**
 * Generates standalone downloadable SVG markup for a single product sticker label.
 */
export function buildStickerSvgMarkup(params: {
  storeHeader: string;
  productName: string;
  variantName: string;
  productId: string;
  sku: string;
  priceFormatted: string;
  barcodeCode: string;
  barcodeSourceLabel: string;
  showPrice: boolean;
  showId: boolean;
  showStoreHeader: boolean;
}): string {
  const encoded = encodeBarcodeAuto(params.barcodeCode);
  const rects = barcodeBitsToRects(encoded.bits);
  const quietZone = 8;
  const totalModules = encoded.bits.length + quietZone * 2;
  const width = 320;
  const height = 190;
  const barAreaX = 20;
  const barAreaW = width - 40;
  const scaleX = barAreaW / totalModules;

  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const barsSvg = rects
    .map(
      (r) =>
        `<rect x="${(barAreaX + (r.x + quietZone) * scaleX).toFixed(2)}" y="98" width="${(r.width * scaleX).toFixed(2)}" height="56" fill="#000000" />`
    )
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="8" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.5" />
  ${params.showStoreHeader ? `<text x="16" y="22" font-family="sans-serif" font-size="10" font-weight="600" fill="#475569">${esc(params.storeHeader)}</text>` : ''}
  <text x="${width - 16}" y="22" text-anchor="end" font-family="monospace" font-size="9" fill="#64748B">${esc(params.barcodeSourceLabel)}</text>
  <text x="16" y="42" font-family="sans-serif" font-size="13" font-weight="700" fill="#0F172A">${esc(params.productName.slice(0, 34))}</text>
  ${params.showId ? `<text x="16" y="58" font-family="monospace" font-size="10" fill="#475569">ID: ${esc(params.productId)} · SKU: ${esc(params.sku)}</text>` : ''}
  ${params.showPrice ? `<text x="16" y="84" font-family="monospace" font-size="20" font-weight="700" fill="#0F172A">${esc(params.priceFormatted)}</text>` : ''}
  ${barsSvg}
  <text x="${width / 2}" y="172" text-anchor="middle" font-family="monospace" font-size="11" font-weight="600" fill="#0F172A">${esc(encoded.displayText)}</text>
</svg>`;
}
