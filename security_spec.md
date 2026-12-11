# Security Specification — NiagaOmni Firestore Rules (Phase 0 TDD)

## 1. Core Data Invariants
1. **Default Deny**: Any path not explicitly matched is denied (`match /{document=**} { allow read, write: if false; }`).
2. **Verified Identity**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation**: `/users/{userId}` documents (email, whatsappNumber) are strictly restricted to `request.auth.uid == userId` or verified `isAdmin()`. No blanket reads.
4. **No Self-Assigned Roles**: Users cannot inject `role` or `isAdmin` fields into `/users/{userId}`. Admin status is determined exclusively by `exists(/databases/$(database)/documents/admins/$(request.auth.uid))` or verified bootstrap admin email (`khisanafif6@gmail.com` with `email_verified == true`).
5. **Double-Entry Balance Invariant**: Every `/journalEntries/{journalId}` document MUST satisfy `data.totalDebit == data.totalCredit` and both must match `^\\d+\\.\\d{2}$`. Once `status == 'REVERSED'`, it is locked.
6. **Terminal Order Locking**: Orders with `status` in `['COMPLETED', 'CANCELLED', 'REFUNDED']` cannot be mutated by non-admin users.
7. **Append-Only Audit Trails**: `/stockMovements` and `/auditLogs` cannot be modified or deleted by non-admin users.
8. **Temporal Integrity**: `createdAt == request.time` on create; `updatedAt == request.time` on update; `createdAt` and `ownerId` are immutable.

## 2. The "Dirty Dozen" Attack Payloads (All MUST fail with PERMISSION_DENIED)
1. **Identity Spoofing**: Creating a branch with `ownerId: "victim_uid"` while authenticated as `"attacker_uid"`.
2. **Shadow Field Injection**: Creating an order with extra ghost field `isAdminApproved: true`.
3. **Privilege Escalation**: Writing `role: "ADMIN"` into `/users/{uid}`.
4. **Email Spoofing**: Authenticating with `email: "khisanafif6@gmail.com"` and `email_verified: false`.
5. **PII Leak**: Reading `/users/victim_uid` as another authenticated non-admin user.
6. **Query Scraping**: Running an unscoped `list` query on `/orders` without `where('ownerId', '==', uid)`.
7. **ID Poisoning**: Creating `/branches/<200-char-junk-id>` violating `isValidId()`.
8. **Unbalanced Double-Entry Journal**: Creating `/journalEntries/j1` with `totalDebit: "100000.00"` and `totalCredit: "50000.00"`.
9. **Float Monetary Injection**: Creating `/orders/o1` with `grandTotal: 150000.5` (number) or `"150000.5"` (invalid decimal format).
10. **Terminal State Tampering**: Updating `/orders/o_completed` (status `COMPLETED`) back to `PENDING` as non-admin.
11. **Audit Log Tampering**: Updating or deleting a document in `/auditLogs/{logId}` as non-admin.
12. **Timestamp Forgery**: Creating a document with client-supplied `createdAt` instead of `request.time`.
