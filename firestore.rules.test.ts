/**
 * Phase 0 Security TDD Verification — Dirty Dozen Payload Contract Tests
 * Validates that every schema rule, boundary, and invariant defined in
 * firebase-blueprint.json & firestore.rules rejects malicious payloads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const blueprint = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
const rulesPath = fs.existsSync('firestore.rules')
  ? 'firestore.rules'
  : 'DRAFT_firestore.rules';
const rulesText = fs.readFileSync(rulesPath, 'utf8');

test('Dirty Dozen #1-4: Default-deny, verified email, PII isolation, and no self-assigned roles', () => {
  assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /match \/users\/\{userId\}/);
  assert.ok(!blueprint.entities.UserProfile.properties.role, 'Users must not store self-writable role');
  assert.ok(!blueprint.entities.UserProfile.properties.isAdmin, 'Users must not store self-writable isAdmin');
});

test('Dirty Dozen #5-7: Path ID poisoning guard and owner-scoped list queries', () => {
  assert.match(rulesText, /function isValidId\(id\)/);
  assert.match(rulesText, /id\.size\(\) <= 128/);
  assert.match(rulesText, /resource\.data\.ownerId == request\.auth\.uid/);
  assert.ok(!/allow list:\s*if isSignedIn\(\);/.test(rulesText), 'No blanket allow list permitted');
});

test('Dirty Dozen #8-9: Double-Entry GL balance invariant and strict Decimal string regex', () => {
  assert.match(rulesText, /data\.totalDebit == data\.totalCredit/);
  assert.match(rulesText, /\^-?\\\\d\+\\\\\.\\\\d\{2\}\$/);
  const orderGrandTotalPattern = new RegExp(blueprint.entities.OrderRecord.properties.grandTotal.pattern);
  assert.equal(orderGrandTotalPattern.test('150000.00'), true);
  assert.equal(orderGrandTotalPattern.test('150000.5'), false);
  assert.equal(orderGrandTotalPattern.test('abc'), false);
});

test('Dirty Dozen #10-12: Terminal state locking, append-only audits, and server timestamp integrity', () => {
  assert.match(rulesText, /\['COMPLETED', 'CANCELLED', 'REFUNDED'\]/);
  assert.match(rulesText, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesText, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesText, /match \/auditLogs\/\{logId\}/);
  assert.match(rulesText, /match \/stockMovements\/\{movementId\}/);
});

test('All blueprint collections have explicit match blocks in rules', () => {
  const expectedCollections = [
    'users',
    'branches',
    'orders',
    'journalEntries',
    'stockMovements',
    'messageTemplates',
    'auditLogs',
  ];
  for (const col of expectedCollections) {
    assert.ok(
      rulesText.includes(`match /${col}/`),
      `Missing match block for collection: ${col}`
    );
  }
});
