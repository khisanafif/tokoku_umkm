import { AccountType } from '../enums';
import {
  decAdd,
  decCompare,
  decSub,
  type DecimalStr,
} from '../decimal';
import type { JournalEntryItem } from '../types/omnichannel';

export interface TrialBalanceRow {
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  totalDebit: DecimalStr;
  totalCredit: DecimalStr;
  netBalance: DecimalStr;
}

export interface TrialBalanceReport {
  rows: TrialBalanceRow[];
  totalDebit: DecimalStr;
  totalCredit: DecimalStr;
  isBalanced: boolean;
}

export type DateRangePreset = 'ALL' | 'TODAY' | '7D' | '30D' | 'THIS_MONTH' | 'LAST_MONTH' | 'CUSTOM';

export interface CustomDateRange {
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
}

/**
 * Filters records by a calendar date preset (or explicit YYYY-MM-DD custom range)
 * in the local runtime timezone (or reference `now`).
 */
export function filterItemsByDateRange<T>(
  items: T[],
  getIsoDate: (item: T) => string,
  preset: DateRangePreset,
  now: Date = new Date(),
  customRange?: CustomDateRange
): T[] {
  if (preset === 'ALL') return items;

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999
  ).getTime();
  let minTs = -Infinity;
  let maxTs = Infinity;

  const parseStrictLocalDate = (raw: string, endOfDay: boolean): number | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const dt = endOfDay
      ? new Date(y, m - 1, d, 23, 59, 59, 999)
      : new Date(y, m - 1, d, 0, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
      return null;
    }
    return dt.getTime();
  };

  if (preset === 'TODAY') {
    minTs = startOfToday;
    maxTs = endOfToday;
  } else if (preset === '7D') {
    minTs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
    maxTs = endOfToday;
  } else if (preset === '30D') {
    minTs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime();
    maxTs = endOfToday;
  } else if (preset === 'THIS_MONTH') {
    minTs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    maxTs = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
  } else if (preset === 'LAST_MONTH') {
    minTs = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
    maxTs = new Date(now.getFullYear(), now.getMonth(), 1).getTime() - 1;
  } else if (preset === 'CUSTOM') {
    if (customRange?.startDate?.trim()) {
      const ts = parseStrictLocalDate(customRange.startDate, false);
      if (ts === null) return [];
      minTs = ts;
    }
    if (customRange?.endDate?.trim()) {
      const ts = parseStrictLocalDate(customRange.endDate, true);
      if (ts === null) return [];
      maxTs = ts;
    }
  }

  return items.filter((item) => {
    const raw = getIsoDate(item);
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())
      ? (parseStrictLocalDate(raw, false) ?? Number.NaN)
      : Date.parse(raw);
    return Number.isFinite(parsed) && parsed >= minTs && parsed <= maxTs;
  });
}

export interface IncomeStatementReport {
  salesRevenue: DecimalStr;
  shippingRevenue: DecimalStr;
  otherRevenue: DecimalStr;
  totalRevenue: DecimalStr;
  cogsExpense: DecimalStr;
  grossProfit: DecimalStr;
  grossMarginPercent: number;
  operatingExpense: DecimalStr;
  gatewayFeeExpense: DecimalStr;
  inventoryLossExpense: DecimalStr;
  otherExpense: DecimalStr;
  totalOperatingExpense: DecimalStr;
  netProfit: DecimalStr;
  netMarginPercent: number;
}

export interface BalanceSheetSummary {
  cashDrawer: DecimalStr;
  bankAndGateway: DecimalStr;
  cashAndBank: DecimalStr;
  codReceivable: DecimalStr;
  inventoryAsset: DecimalStr;
  totalAssets: DecimalStr;
  taxPayable: DecimalStr;
  preorderUnearnedLiability: DecimalStr;
  otherLiability: DecimalStr;
  totalLiabilities: DecimalStr;
  netPosition: DecimalStr;
}

/**
 * Computes debit, credit, and normal-side net balance for every COA account across journals.
 * Note: Reversal entries are posted as standard opposing journals, so summing all journal
 * lines naturally nets out reversed transactions without losing audit trail.
 */
export function buildTrialBalance(journals: JournalEntryItem[]): TrialBalanceReport {
  const map = new Map<string, TrialBalanceRow>();
  let totalDebit: DecimalStr = '0.00';
  let totalCredit: DecimalStr = '0.00';

  for (const j of journals) {
    for (const line of j.lines) {
      const existing = map.get(line.accountCode) ?? {
        accountCode: line.accountCode,
        accountName: line.accountName,
        accountType: line.accountType,
        totalDebit: '0.00',
        totalCredit: '0.00',
        netBalance: '0.00',
      };
      existing.totalDebit = decAdd(existing.totalDebit, line.debit);
      existing.totalCredit = decAdd(existing.totalCredit, line.credit);
      totalDebit = decAdd(totalDebit, line.debit);
      totalCredit = decAdd(totalCredit, line.credit);
      map.set(line.accountCode, existing);
    }
  }

  const rows = Array.from(map.values())
    .map((row) => {
      // Normal balance: ASSET, EXPENSE, and COGS are debit-normal; LIABILITY, EQUITY, REVENUE are credit-normal
      const isDebitNormal =
        row.accountType === AccountType.ASSET ||
        row.accountType === AccountType.EXPENSE ||
        row.accountType === AccountType.COGS;
      return {
        ...row,
        netBalance: isDebitNormal
          ? decSub(row.totalDebit, row.totalCredit)
          : decSub(row.totalCredit, row.totalDebit),
      };
    })
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode));

  return {
    rows,
    totalDebit,
    totalCredit,
    isBalanced: decCompare(totalDebit, totalCredit) === 0,
  };
}

/**
 * Builds an accrual-basis Profit & Loss (Laporan Laba Rugi) directly from the General Ledger.
 */
export function buildIncomeStatement(journals: JournalEntryItem[]): IncomeStatementReport {
  const tb = buildTrialBalance(journals);
  const byCode = new Map(tb.rows.map((r) => [r.accountCode, r]));

  const netOf = (code: string): DecimalStr => byCode.get(code)?.netBalance ?? '0.00';

  const salesRevenue = netOf('4101');
  const shippingRevenue = netOf('4102');

  let otherRevenue: DecimalStr = '0.00';
  let otherExpense: DecimalStr = '0.00';

  for (const row of tb.rows) {
    if (
      row.accountType === AccountType.REVENUE &&
      row.accountCode !== '4101' &&
      row.accountCode !== '4102'
    ) {
      otherRevenue = decAdd(otherRevenue, row.netBalance);
    }
    if (
      row.accountType === AccountType.EXPENSE &&
      row.accountCode !== '5101' &&
      row.accountCode !== '5102' &&
      row.accountCode !== '6101' &&
      row.accountCode !== '6102'
    ) {
      otherExpense = decAdd(otherExpense, row.netBalance);
    }
  }

  const totalRevenue = decAdd(decAdd(salesRevenue, shippingRevenue), otherRevenue);
  const cogsExpense = netOf('5101');
  const grossProfit = decSub(totalRevenue, cogsExpense);

  const operatingExpense = netOf('6101');
  const gatewayFeeExpense = netOf('6102');
  const inventoryLossExpense = netOf('5102');
  const totalOperatingExpense = decAdd(
    decAdd(decAdd(operatingExpense, gatewayFeeExpense), inventoryLossExpense),
    otherExpense
  );

  const netProfit = decSub(grossProfit, totalOperatingExpense);
  const revNum = Number(totalRevenue);
  const grossMarginPercent =
    revNum > 0 ? Math.round((Number(grossProfit) / revNum) * 1000) / 10 : 0;
  const netMarginPercent =
    revNum > 0 ? Math.round((Number(netProfit) / revNum) * 1000) / 10 : 0;

  return {
    salesRevenue,
    shippingRevenue,
    otherRevenue,
    totalRevenue,
    cogsExpense,
    grossProfit,
    grossMarginPercent,
    operatingExpense,
    gatewayFeeExpense,
    inventoryLossExpense,
    otherExpense,
    totalOperatingExpense,
    netProfit,
    netMarginPercent,
  };
}

/**
 * Summarizes Asset & Liability positions from the General Ledger.
 */
export function buildBalanceSheetSummary(journals: JournalEntryItem[]): BalanceSheetSummary {
  const tb = buildTrialBalance(journals);
  const byCode = new Map(tb.rows.map((r) => [r.accountCode, r]));
  const netOf = (code: string): DecimalStr => byCode.get(code)?.netBalance ?? '0.00';

  const cashDrawer = netOf('1101');
  const bankAndGateway = netOf('1102');
  const cashAndBank = decAdd(cashDrawer, bankAndGateway);
  const codReceivable = netOf('1103');
  const inventoryAsset = netOf('1201');

  let totalAssets: DecimalStr = '0.00';
  let totalLiabilities: DecimalStr = '0.00';
  let otherLiability: DecimalStr = '0.00';

  for (const row of tb.rows) {
    if (row.accountType === AccountType.ASSET) {
      totalAssets = decAdd(totalAssets, row.netBalance);
    } else if (row.accountType === AccountType.LIABILITY) {
      totalLiabilities = decAdd(totalLiabilities, row.netBalance);
      if (row.accountCode !== '2102' && row.accountCode !== '2103') {
        otherLiability = decAdd(otherLiability, row.netBalance);
      }
    }
  }

  const taxPayable = netOf('2102');
  const preorderUnearnedLiability = netOf('2103');
  const netPosition = decSub(totalAssets, totalLiabilities);

  return {
    cashDrawer,
    bankAndGateway,
    cashAndBank,
    codReceivable,
    inventoryAsset,
    totalAssets,
    taxPayable,
    preorderUnearnedLiability,
    otherLiability,
    totalLiabilities,
    netPosition,
  };
}

function escapeCsvCell(value: string | number): string {
  const raw = String(value);
  const isPureNumeric = /^-?\d+(\.\d+)?$/.test(raw);
  const safe = !isPureNumeric && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildTrialBalanceCsv(report: TrialBalanceReport): string {
  const header = ['Kode Akun', 'Nama Akun', 'Tipe', 'Total Debit', 'Total Kredit', 'Saldo Normal'];
  const lines = [
    header.map(escapeCsvCell).join(','),
    ...report.rows.map((r) =>
      [
        r.accountCode,
        r.accountName,
        r.accountType,
        r.totalDebit,
        r.totalCredit,
        r.netBalance,
      ]
        .map(escapeCsvCell)
        .join(',')
    ),
    ['TOTAL', '', '', report.totalDebit, report.totalCredit, ''].map(escapeCsvCell).join(','),
  ];
  return lines.join('\n');
}

export function buildIncomeStatementCsv(report: IncomeStatementReport, scopeLabel: string): string {
  const rows: Array<[string, string]> = [
    ['Laporan Laba Rugi', scopeLabel],
    ['Pos Keuangan', 'Nominal (IDR)'],
    ['Pendapatan Penjualan (4101)', report.salesRevenue],
    ['Pendapatan Ongkir Kurir Toko (4102)', report.shippingRevenue],
    ['Pendapatan Lainnya', report.otherRevenue],
    ['Total Pendapatan', report.totalRevenue],
    ['Harga Pokok Penjualan / HPP (5101)', report.cogsExpense],
    ['Laba Kotor', report.grossProfit],
    ['Beban Operasional Toko (6101)', report.operatingExpense],
    ['Beban Admin Payment Gateway (6102)', report.gatewayFeeExpense],
    ['Beban Selisih / Susut Stok (5102)', report.inventoryLossExpense],
    ['Beban Operasional Lainnya', report.otherExpense],
    ['Total Beban Operasional', report.totalOperatingExpense],
    ['Laba Bersih', report.netProfit],
  ];
  return rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}

export function buildJournalCsv(journals: JournalEntryItem[]): string {
  const header = [
    'Nomor Jurnal',
    'Tanggal',
    'Cabang',
    'Referensi',
    'Status',
    'Deskripsi',
    'Kode Akun',
    'Nama Akun',
    'Memo',
    'Debit',
    'Kredit',
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const j of journals) {
    for (const l of j.lines) {
      lines.push(
        [
          j.journalNumber,
          j.entryDate,
          j.branchName,
          `${j.referenceType}/${j.referenceId}`,
          j.status,
          j.description,
          l.accountCode,
          l.accountName,
          l.memo,
          l.debit,
          l.credit,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
  }
  return lines.join('\n');
}
