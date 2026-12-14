import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsvLine, parseCsvNumber, stripUtf8Bom } from './csvImport';

test('parseCsvNumber handles Indonesian thousand separators, Rp prefix, and decimals cleanly', () => {
  assert.equal(parseCsvNumber('18000'), 18000);
  assert.equal(parseCsvNumber('18.000'), 18000);
  assert.equal(parseCsvNumber('Rp 18.000'), 18000);
  assert.equal(parseCsvNumber('Rp 1.500.000'), 1500000);
  assert.equal(parseCsvNumber('18.000,50'), 18000.5);
  assert.equal(parseCsvNumber('18,000.50'), 18000.5);
  assert.equal(parseCsvNumber('18000.25'), 18000.25);
  assert.equal(parseCsvNumber('', 99), 99);
});

test('stripUtf8Bom and parseCsvLine support Excel semicolon and quoted comma cells', () => {
  assert.equal(stripUtf8Bom('\uFEFFSKU-01,Kopi'), 'SKU-01,Kopi');
  assert.deepEqual(
    parseCsvLine('SKU-01;"Kopi Susu, 250ml";Rp 18.000'),
    ['SKU-01', 'Kopi Susu, 250ml', 'Rp 18.000']
  );
});
