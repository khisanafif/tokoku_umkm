import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountType, JournalStatus } from '../enums';
import type { JournalEntryItem } from '../types/omnichannel';
import {
  buildBalanceSheetSummary,
  buildIncomeStatement,
  buildIncomeStatementCsv,
  buildJournalCsv,
  buildTrialBalance,
  buildTrialBalanceCsv,
  filterItemsByDateRange,
} from './financialReports';

const SAMPLE_JOURNALS: JournalEntryItem[] = [
  {
    id: 'j-1',
    journalNumber: 'JV-0001',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta Pusat',
    referenceType: 'ORDER',
    referenceId: 'ORD-001',
    status: JournalStatus.POSTED,
    description: 'Penjualan Ready-Stock + Ongkir',
    totalDebit: '1610000.00',
    totalCredit: '1610000.00',
    entryDate: '2026-12-09T01:00:00.000Z',
    lines: [
      {
        accountCode: '1102',
        accountName: 'Bank / Settlement Gateway',
        accountType: AccountType.ASSET,
        debit: '1003000.00',
        credit: '0.00',
        memo: 'Net QRIS',
      },
      {
        accountCode: '6102',
        accountName: 'Beban Admin Payment Gateway',
        accountType: AccountType.EXPENSE,
        debit: '7000.00',
        credit: '0.00',
        memo: 'Fee QRIS 0.7%',
      },
      {
        accountCode: '4101',
        accountName: 'Pendapatan Penjualan',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: '1000000.00',
        memo: 'Penjualan barang',
      },
      {
        accountCode: '4102',
        accountName: 'Pendapatan Ongkos Kirim',
        accountType: AccountType.REVENUE,
        debit: '0.00',
        credit: '10000.00',
        memo: 'Kurir toko',
      },
      {
        accountCode: '5101',
        accountName: 'Harga Pokok Penjualan (HPP)',
        accountType: AccountType.EXPENSE,
        debit: '600000.00',
        credit: '0.00',
        memo: 'HPP FIFO',
      },
      {
        accountCode: '1201',
        accountName: 'Persediaan Barang Dagang',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: '600000.00',
        memo: 'Keluar stok',
      },
    ],
  },
  {
    id: 'j-2',
    journalNumber: 'JV-0002',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta Pusat',
    referenceType: 'ORDER',
    referenceId: 'ORD-PO-002',
    status: JournalStatus.POSTED,
    description: 'DP Pre-Order 30%',
    totalDebit: '300000.00',
    totalCredit: '300000.00',
    entryDate: '2026-12-09T02:00:00.000Z',
    lines: [
      {
        accountCode: '1101',
        accountName: 'Kas Cabang',
        accountType: AccountType.ASSET,
        debit: '300000.00',
        credit: '0.00',
        memo: 'DP Tunai',
      },
      {
        accountCode: '2103',
        accountName: 'Pendapatan Diterima Dimuka (DP PO)',
        accountType: AccountType.LIABILITY,
        debit: '0.00',
        credit: '300000.00',
        memo: 'Liabilitas DP',
      },
    ],
  },
];

test('buildTrialBalance computes normal balances and verifies debit == credit', () => {
  const tb = buildTrialBalance(SAMPLE_JOURNALS);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.totalDebit, '1910000.00');
  assert.equal(tb.totalCredit, '1910000.00');
  const revRow = tb.rows.find((r) => r.accountCode === '4101')!;
  assert.equal(revRow.netBalance, '1000000.00');
  const liabRow = tb.rows.find((r) => r.accountCode === '2103')!;
  assert.equal(liabRow.netBalance, '300000.00');
});

test('buildIncomeStatement calculates revenue, gross profit, operating expenses, and net profit strictly in DecimalStr', () => {
  const pl = buildIncomeStatement(SAMPLE_JOURNALS);
  assert.equal(pl.salesRevenue, '1000000.00');
  assert.equal(pl.shippingRevenue, '10000.00');
  assert.equal(pl.totalRevenue, '1010000.00');
  assert.equal(pl.cogsExpense, '600000.00');
  assert.equal(pl.grossProfit, '410000.00');
  assert.equal(pl.gatewayFeeExpense, '7000.00');
  assert.equal(pl.netProfit, '403000.00');
});

test('buildBalanceSheetSummary summarizes Cash+Bank, Inventory, and PO Unearned Liability', () => {
  const bs = buildBalanceSheetSummary(SAMPLE_JOURNALS);
  assert.equal(bs.cashAndBank, '1303000.00');
  assert.equal(bs.inventoryAsset, '-600000.00');
  assert.equal(bs.preorderUnearnedLiability, '300000.00');
  assert.equal(bs.totalAssets, '703000.00');
  assert.equal(bs.totalLiabilities, '300000.00');
  assert.equal(bs.netPosition, '403000.00');
});

test('CSV export helpers produce properly formatted headers, COA 6102/5102 labels, and neutralize CSV formula injection', () => {
  const tbCsv = buildTrialBalanceCsv(buildTrialBalance(SAMPLE_JOURNALS));
  assert.ok(tbCsv.startsWith('Kode Akun,Nama Akun,Tipe,Total Debit,Total Kredit,Saldo Normal'));
  assert.ok(tbCsv.includes('4101,Pendapatan Penjualan,REVENUE,0.00,1000000.00,1000000.00'));

  const plCsv = buildIncomeStatementCsv(buildIncomeStatement(SAMPLE_JOURNALS), '=HYPERLINK("evil")');
  assert.ok(plCsv.includes('Beban Admin Payment Gateway (6102),7000.00'));
  assert.ok(plCsv.includes('Beban Selisih / Susut Stok (5102),0.00'));
  assert.ok(plCsv.includes('Laba Bersih,403000.00'));
  assert.ok(plCsv.includes('"\'=HYPERLINK(""evil"")"'));

  const lossJournal: JournalEntryItem = {
    id: 'j-loss',
    journalNumber: 'JV-0003',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta Pusat',
    referenceType: 'INVENTORY_ADJUSTMENT',
    referenceId: 'SKU-1',
    status: JournalStatus.POSTED,
    description: '+Opname Susut',
    totalDebit: '25000.00',
    totalCredit: '25000.00',
    entryDate: '2026-12-09T03:00:00.000Z',
    lines: [
      {
        accountCode: '5102',
        accountName: 'Beban Selisih / Penyusutan Persediaan',
        accountType: AccountType.EXPENSE,
        debit: '25000.00',
        credit: '0.00',
        memo: '@formula-memo',
      },
      {
        accountCode: '1201',
        accountName: 'Persediaan Barang Dagang',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: '25000.00',
        memo: 'Keluar susut',
      },
    ],
  };

  const plWithLoss = buildIncomeStatement([...SAMPLE_JOURNALS, lossJournal]);
  assert.equal(plWithLoss.gatewayFeeExpense, '7000.00');
  assert.equal(plWithLoss.inventoryLossExpense, '25000.00');
  assert.equal(plWithLoss.otherExpense, '0.00');
  assert.equal(plWithLoss.netProfit, '378000.00');

  const jvCsv = buildJournalCsv([...SAMPLE_JOURNALS, lossJournal]);
  assert.ok(jvCsv.includes("'+Opname Susut"));
  assert.ok(jvCsv.includes("'@formula-memo"));
});

test('buildIncomeStatement separates operatingExpense (6101) and filterItemsByDateRange scopes records accurately', () => {
  const opExpJournal: JournalEntryItem = {
    id: 'j-opex',
    journalNumber: 'JV-0004',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta Pusat',
    referenceType: 'OPERATING_EXPENSE',
    referenceId: 'EXP-1',
    status: JournalStatus.POSTED,
    description: 'Listrik toko',
    totalDebit: '150000.00',
    totalCredit: '150000.00',
    entryDate: '2026-12-14T08:00:00.000Z',
    lines: [
      {
        accountCode: '6101',
        accountName: 'Beban Operasional (Listrik & Air)',
        accountType: AccountType.EXPENSE,
        debit: '150000.00',
        credit: '0.00',
        memo: 'Token listrik',
      },
      {
        accountCode: '1101',
        accountName: 'Kas Cabang (Tunai)',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: '150000.00',
        memo: 'Bayar tunai',
      },
    ],
  };

  const pl = buildIncomeStatement([...SAMPLE_JOURNALS, opExpJournal]);
  assert.equal(pl.operatingExpense, '150000.00');
  assert.equal(pl.otherExpense, '0.00');
  assert.equal(pl.totalOperatingExpense, '157000.00');
  assert.equal(pl.netProfit, '253000.00');

  const plCsv = buildIncomeStatementCsv(pl, 'Semua Cabang');
  assert.ok(plCsv.includes('Beban Operasional Toko (6101),150000.00'));

  const now = new Date(2026, 11, 14, 15, 0, 0);
  const items = [
    { id: 'today', date: new Date(2026, 11, 14, 9, 0, 0).toISOString() },
    { id: '3days', date: new Date(2026, 11, 11, 9, 0, 0).toISOString() },
    { id: 'lastMonth', date: new Date(2026, 10, 25, 9, 0, 0).toISOString() },
  ];
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, 'TODAY', now).map((x) => x.id),
    ['today']
  );
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, '7D', now).map((x) => x.id),
    ['today', '3days']
  );
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, 'THIS_MONTH', now).map((x) => x.id),
    ['today', '3days']
  );
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, 'ALL', now).map((x) => x.id),
    ['today', '3days', 'lastMonth']
  );
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, 'LAST_MONTH', now).map((x) => x.id),
    ['lastMonth']
  );
  assert.deepEqual(
    filterItemsByDateRange(items, (x) => x.date, 'CUSTOM', now, {
      startDate: '2026-12-10',
      endDate: '2026-12-12',
    }).map((x) => x.id),
    ['3days']
  );

  // Verify margin percentages and cashDrawer vs bankAndGateway split
  assert.equal(pl.grossMarginPercent > 0, true);
  assert.equal(pl.netMarginPercent > 0, true);
  const bs = buildBalanceSheetSummary([...SAMPLE_JOURNALS, opExpJournal]);
  assert.equal(bs.cashDrawer, '150000.00');
  assert.ok(Number(bs.bankAndGateway) > 0);
});

test('CSV preserves pure negative numbers while escaping dangerous formulas, and date range rejects impossible calendar dates', () => {
  const lossOnlyJournal: JournalEntryItem = {
    id: 'j-neg-loss',
    journalNumber: 'JV-NEG-1',
    branchId: 'br-jkt-01',
    branchName: 'Cabang Jakarta',
    referenceType: 'OPERATING_EXPENSE',
    referenceId: 'EXP-NEG',
    status: JournalStatus.POSTED,
    description: '-FORMULA_TEST',
    totalDebit: '50000.00',
    totalCredit: '50000.00',
    entryDate: '2026-12-14T08:00:00.000Z',
    lines: [
      {
        accountCode: '6101',
        accountName: 'Beban Operasional',
        accountType: AccountType.EXPENSE,
        debit: '50000.00',
        credit: '0.00',
        memo: 'Sewa',
      },
      {
        accountCode: '1101',
        accountName: 'Kas',
        accountType: AccountType.ASSET,
        debit: '0.00',
        credit: '50000.00',
        memo: 'Bayar',
      },
    ],
  };
  const pl = buildIncomeStatement([lossOnlyJournal]);
  assert.equal(pl.netProfit, '-50000.00');
  const plCsv = buildIncomeStatementCsv(pl, 'Toko Tes');
  assert.ok(plCsv.includes('Laba Bersih,-50000.00'), 'Negative number must remain numeric in CSV');

  const jvCsv = buildJournalCsv([lossOnlyJournal]);
  assert.ok(jvCsv.includes("'-FORMULA_TEST"), 'Formula string starting with minus must still be escaped');

  const now = new Date(2026, 11, 14, 12, 0, 0);
  const items = [
    { id: 'today', date: new Date(2026, 11, 14, 9, 0, 0).toISOString() },
    { id: 'tomorrow', date: new Date(2026, 11, 15, 9, 0, 0).toISOString() },
    { id: 'feb28', date: new Date(2026, 1, 28, 10, 0, 0).toISOString() },
  ];
  assert.deepEqual(
    filterItemsByDateRange(items, (i) => i.date, 'TODAY', now).map((i) => i.id),
    ['today']
  );
  // Impossible date 2026-02-31 must NOT roll over to March 3
  assert.deepEqual(
    filterItemsByDateRange(items, (i) => i.date, 'CUSTOM', now, {
      startDate: '2026-02-31',
      endDate: '2026-02-31',
    }).map((i) => i.id),
    []
  );
});
