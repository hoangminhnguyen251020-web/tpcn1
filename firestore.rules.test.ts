/**
 * Firestore Security Rules Test Specification (Dirty Dozen Adversarial Suite)
 * Self-contained verification harness referencing security_spec.md invariants.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  rationale: string;
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Unverified Email Spoof',
    collection: 'userAccounts',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Rejects token with admin email when email_verified is false.',
  },
  {
    id: 2,
    name: 'Self-Assigned Admin Escalation',
    collection: 'userAccounts',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Uninvited user cannot create account with role=admin.',
  },
  {
    id: 3,
    name: 'Ghost Shadow Field Injection',
    collection: 'returnCases',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'keys().hasOnly(...) blocks undeclared fields like isVerified.',
  },
  {
    id: 4,
    name: 'Cross-User PII Read',
    collection: 'userAccounts',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    rationale: 'Non-admin cannot read another user PII document.',
  },
  {
    id: 5,
    name: 'Blanket Unscoped List Query',
    collection: 'barcodeBatches',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    rationale: 'Uninvited user fails resource.data.memberUids list guard.',
  },
  {
    id: 6,
    name: 'Client Timestamp Forgery',
    collection: 'operationalPlans',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'createdAt == request.time prevents backdated timestamps.',
  },
  {
    id: 7,
    name: 'Identity Spoofing on Create',
    collection: 'shiftRegistrations',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Staff cannot submit shift registration under another staffUid.',
  },
  {
    id: 8,
    name: 'ID Poisoning Attack',
    collection: 'promotions',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'isValidId enforces <=128 chars and ^[a-zA-Z0-9_-]+$.',
  },
  {
    id: 9,
    name: 'Terminal State Bypass',
    collection: 'returnCases',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'Non-admin cannot mutate completed or rejected returnCases.',
  },
  {
    id: 10,
    name: 'Immutable Field Tampering',
    collection: 'operationalPlans',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'incoming().createdBy == existing().createdBy blocks reassignment.',
  },
  {
    id: 11,
    name: 'Value Type & Size Poisoning',
    collection: 'promotions',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'isValidPromotionItem enforces numeric types and <=400 char notes.',
  },
  {
    id: 12,
    name: 'Unbounded Array Poisoning',
    collection: 'trainingSops',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'isValidStringList enforces <=30 steps and string element types.',
  },
];
