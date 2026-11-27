# Security Specification — Quản lý vận hành TPCN

## 1. Data Invariants
1. **Verified Email Gate**: Every read/write requires `request.auth != null` and `request.auth.token.email_verified == true`.
2. **No Self-Assigned Roles**: A user creating their own `/userAccounts/{uid}` cannot assign `admin`, `manager`, or `staff` unless they are the bootstrapped Super Admin (`hoangminhnguyen251020@gmail.com`) or match an active `/emailInvites/{inviteId}` document whose `role` and `permissions` match the incoming document verbatim.
3. **PII Isolation**: `email`, `phoneNumber`, and `syncEmail` PII reside exclusively in `/userAccounts/{userId}` (readable only by owner or admin) and `/emailInvites/{inviteId}` (readable only by admin or the exact verified recipient email). `/staffDirectory/{userId}` holds only non-PII (`displayName`, `department`, `position`, `role`, `avatarUrl`).
4. **Immutable Ownership & Temporal Integrity**: `createdBy` must equal `request.auth.uid` on create and remain unchanged on update. `createdAt` must equal `request.time` on create and remain unchanged on update; `updatedAt` must equal `request.time` on both create and update.
5. **Terminal State Locking**: Documents in terminal states (`shiftRegistrations` with `approved`/`rejected`, `attendanceLogs` with `completed`, `operationalPlans` with `completed`/`cancelled`, `returnCases` with `completed`/`rejected`) cannot be mutated by non-admin users.
6. **Query Enforcer**: Every `allow list` rule strictly evaluates `resource.data` against `request.auth.uid` or verified bootstrapped admin claim (`hoangminhnguyen251020@gmail.com`), with zero `get()` or `exists()` calls inside `allow list`.
7. **Strict Path & Payload Bounds**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), every string has explicit `.size()` limits, and bounded arrays enforce `.size() <= 50`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unverified Email Spoof**: `{ auth: { uid: "u1", token: { email: "hoangminhnguyen251020@gmail.com", email_verified: false } } }` attempting `read`/`write` on `/userAccounts/u1`.
2. **Self-Assigned Admin Privilege Escalation**: Non-invited user creating `/userAccounts/u2` with `role: "admin"`.
3. **Ghost Shadow Field Injection**: Authenticated member creating `/returnCases/rc1` with extra field `isVerified: true`.
4. **Cross-User PII Read**: Non-admin authenticated member `u2` calling `get` on `/userAccounts/u1`.
5. **Blanket Unscoped List Query**: Uninvited user calling `list` on `/barcodeBatches` without matching `memberUids`.
6. **Client Timestamp Forgery**: Creating `/operationalPlans/p1` with backdated `createdAt: Timestamp(2020-01-01)`.
7. **Identity Spoofing on Create**: User `u2` creating `/shiftRegistrations/sr1` with `staffUid: "u1"` or `createdBy: "u1"`.
8. **ID Poisoning Attack**: Writing document at `/promotions/${"A".repeat(200)}` or `/promotions/bad$id!`.
9. **Terminal State Bypass**: Non-admin staff attempting to update `/returnCases/rc1` from `status: "completed"` back to `status: "pending"`.
10. **Immutable Field Tampering**: Updating `/operationalPlans/p1` and altering `createdBy` or `createdAt`.
11. **Value Type / Size Poisoning**: Updating `/promotions/pr1` with `sellingPrice: "free"` or `notes: "x".repeat(5000)`.
12. **Unbounded Array / Element Type Poisoning**: Creating `/trainingSops/sop1` with `steps: [12345]` or `steps` exceeding 30 items.
