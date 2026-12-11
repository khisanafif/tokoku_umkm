/**
 * Strict Fixed-Point Decimal Arithmetic (Scale = 2, BigInt backed)
 * Zero JS floating-point precision loss for money, prices, taxes, COGS, and GL journals.
 */

export type DecimalStr = string;

const SCALE = 100n;

export function toCents(value: DecimalStr | number): bigint {
  const raw = typeof value === 'number' ? value.toFixed(2) : value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal monetary string: "${value}"`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const cents = BigInt(intPart) * SCALE + BigInt(paddedFrac);
  return negative ? -cents : cents;
}

export function fromCents(cents: bigint): DecimalStr {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const intPart = abs / SCALE;
  const fracPart = (abs % SCALE).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

export function decAdd(a: DecimalStr, b: DecimalStr): DecimalStr {
  return fromCents(toCents(a) + toCents(b));
}

export function decSub(a: DecimalStr, b: DecimalStr): DecimalStr {
  return fromCents(toCents(a) - toCents(b));
}

export function decSum(values: DecimalStr[]): DecimalStr {
  let total = 0n;
  for (const v of values) {
    total += toCents(v);
  }
  return fromCents(total);
}

export function decMulInt(unitAmount: DecimalStr, qty: number): DecimalStr {
  if (!Number.isInteger(qty)) {
    throw new Error(`Quantity must be an integer, got: ${qty}`);
  }
  return fromCents(toCents(unitAmount) * BigInt(qty));
}

export function decPercent(amount: DecimalStr, percentStr: DecimalStr): DecimalStr {
  const baseCents = toCents(amount);
  const pctBps = toCents(percentStr);
  const numerator = baseCents * pctBps;
  const divisor = 10000n;
  const half = divisor / 2n;
  const rounded =
    numerator >= 0n
      ? (numerator + half) / divisor
      : (numerator - half) / divisor;
  return fromCents(rounded);
}

export function decDivInt(totalAmount: DecimalStr, divisorInt: number): DecimalStr {
  if (!Number.isInteger(divisorInt) || divisorInt <= 0) {
    throw new Error(`Divisor must be a positive integer, got: ${divisorInt}`);
  }
  const cents = toCents(totalAmount);
  const div = BigInt(divisorInt);
  const half = div / 2n;
  const rounded = cents >= 0n ? (cents + half) / div : (cents - half) / div;
  return fromCents(rounded);
}

export function decCompare(a: DecimalStr, b: DecimalStr): -1 | 0 | 1 {
  const ca = toCents(a);
  const cb = toCents(b);
  if (ca < cb) return -1;
  if (ca > cb) return 1;
  return 0;
}

export function decEquals(a: DecimalStr, b: DecimalStr): boolean {
  return toCents(a) === toCents(b);
}

export function formatIDR(amount: DecimalStr, showDecimals = false): string {
  const cents = toCents(amount);
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const intStr = (abs / SCALE).toString();
  const fracStr = (abs % SCALE).toString().padStart(2, '0');
  const grouped = intStr.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const prefix = negative ? '-Rp ' : 'Rp ';
  return showDecimals ? `${prefix}${grouped},${fracStr}` : `${prefix}${grouped}`;
}
