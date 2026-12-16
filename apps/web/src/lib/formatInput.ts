import { useEffect } from 'react';

/**
 * Parses Indonesian / international currency input cleanly without turning
 * decimal strings like "10000.00" into "1000000".
 * Examples:
 * - "50.000" -> "50000.00"
 * - "Rp 50.000,50" -> "50000.50"
 * - "10000.00" -> "10000.00"
 * - "25000" -> "25000.00"
 */
export function parseRupiahToDecimalStr(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^rp\.?\s*/i, '')
    .replace(/\s+/g, '');
  if (!cleaned) return '0.00';

  // Case 1: Decimal string with trailing .dd (e.g. "10000.00" or "12500.5")
  if (/^\d+\.\d{1,2}$/.test(cleaned)) {
    const num = Number(cleaned);
    return Number.isFinite(num) && num >= 0 ? num.toFixed(2) : '0.00';
  }

  // Case 2: Indonesian format with comma decimal (e.g. "50.000,50")
  if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num) && num >= 0 ? num.toFixed(2) : '0.00';
  }

  // Case 3: US format with comma thousands (e.g. "50,000.00")
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(cleaned)) {
    const normalized = cleaned.replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num) && num >= 0 ? num.toFixed(2) : '0.00';
  }

  // Fallback: strip everything except digits
  const digits = cleaned.replace(/[^0-9]/g, '');
  if (!digits) return '0.00';
  return `${digits}.00`;
}

export function parseRupiahToInt(raw: string): number {
  const dec = parseRupiahToDecimalStr(raw);
  return Math.max(0, Math.round(Number(dec) || 0));
}

/**
 * Closes a modal when the user presses Escape.
 */
export function useModalEscape(open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);
}
