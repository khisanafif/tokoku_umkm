import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRupiahToDecimalStr, parseRupiahToInt } from './formatInput';

test('parseRupiahToDecimalStr handles Indonesian thousands, Rp prefix, and standard decimals safely', () => {
  assert.equal(parseRupiahToDecimalStr('50.000'), '50000.00');
  assert.equal(parseRupiahToDecimalStr('Rp 150.000'), '150000.00');
  assert.equal(parseRupiahToDecimalStr('Rp 50.000,50'), '50000.50');
  // Critical regression guard: decimal string "10000.00" must NOT turn into 1000000
  assert.equal(parseRupiahToDecimalStr('10000.00'), '10000.00');
  assert.equal(parseRupiahToDecimalStr('12500.5'), '12500.50');
  assert.equal(parseRupiahToDecimalStr('50,000.00'), '50000.00');
  assert.equal(parseRupiahToDecimalStr(''), '0.00');
});

test('parseRupiahToInt returns clean integer values without decimal inflation', () => {
  assert.equal(parseRupiahToInt('10000.00'), 10000);
  assert.equal(parseRupiahToInt('75.000'), 75000);
  assert.equal(parseRupiahToInt('Rp 0'), 0);
});
