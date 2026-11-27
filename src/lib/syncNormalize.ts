import { computeRecordHash } from './syncHash.ts';

export const SYNC_TABLE_KEYS = [
  'users',
  'emailInvites',
  'staffDirectory',
  'workspaceSettings',
  'shiftRegistrations',
  'workSchedules',
  'attendanceLogs',
  'operationalPlans',
  'barcodeBatches',
  'returnCases',
  'promotions',
  'expiryItems',
  'trainingSops',
  'customerFeedbackTrackers',
  'customerFeedbacks',
  'catalogProducts',
  'supplierPolicies',
] as const;

export type SyncTableKey = (typeof SYNC_TABLE_KEYS)[number];

export const MODULE_PERM_KEYS = [
  'schedule',
  'plans',
  'barcode',
  'rbac',
  'attendance',
  'returns',
  'promotions',
  'expiry',
  'training',
  'feedback',
  'staff',
  'warehouse',
] as const;

function asStr(val: unknown, fallback = '', maxLen = 500000): string {
  if (typeof val !== 'string') return fallback;
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function asBool(val: unknown, fallback = false): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function asNum(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function asInt(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function asStrArray(val: unknown, maxItems = 100): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function asPermissions(val: unknown): Record<string, string> {
  const raw = typeof val === 'object' && val !== null ? (val as Record<string, unknown>) : {};
  const validLevels = new Set(['none', 'view', 'edit', 'manage']);
  const out: Record<string, string> = {};
  for (const key of MODULE_PERM_KEYS) {
    const candidate = raw[key];
    out[key] = typeof candidate === 'string' && validLevels.has(candidate) ? candidate : 'none';
  }
  return out;
}

export function normalizeSyncRecord(
  table: SyncTableKey,
  raw: Record<string, unknown>
): Record<string, unknown> {
  const id = asStr(raw.id || raw.uid, '', 160);

  switch (table) {
    case 'users':
      return {
        id: asStr(raw.uid || raw.id, '', 128),
        uid: asStr(raw.uid || raw.id, '', 128),
        email: asStr(raw.email, '', 160).trim().toLowerCase(),
        displayName: asStr(raw.displayName, '', 100),
        department: asStr(raw.department, '', 80),
        position: asStr(raw.position, '', 80),
        role: asStr(raw.role, 'pending', 20),
        isActive: asBool(raw.isActive, false),
        permissions: asPermissions(raw.permissions),
        adminUids: asStrArray(raw.adminUids, 20),
        phoneNumber: asStr(raw.phoneNumber, '', 20),
        avatarUrl: asStr(raw.avatarUrl, '', 200000),
        syncEmail: asStr(raw.syncEmail, '', 160).trim().toLowerCase(),
        employeeCode: asStr(raw.employeeCode, '', 32),
        birthDate: asStr(raw.birthDate, '', 10),
        gender: asStr(raw.gender, '', 16),
        address: asStr(raw.address, '', 240),
        idNumber: asStr(raw.idNumber, '', 32),
        joinDate: asStr(raw.joinDate, '', 10),
        employmentType: asStr(raw.employmentType, '', 24),
        workStatus: asStr(raw.workStatus, '', 24),
        emergencyContactName: asStr(raw.emergencyContactName, '', 100),
        emergencyContactPhone: asStr(raw.emergencyContactPhone, '', 20),
        hrNotes: asStr(raw.hrNotes, '', 500),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'emailInvites':
      return {
        id,
        email: asStr(raw.email, '', 160).trim().toLowerCase(),
        displayName: asStr(raw.displayName, '', 100),
        department: asStr(raw.department, '', 80),
        position: asStr(raw.position, '', 80),
        role: asStr(raw.role, 'staff', 20),
        isActive: asBool(raw.isActive, true),
        permissions: asPermissions(raw.permissions),
        adminUids: asStrArray(raw.adminUids, 20),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'staffDirectory':
      return {
        id: asStr(raw.uid || raw.id, '', 128),
        uid: asStr(raw.uid || raw.id, '', 128),
        displayName: asStr(raw.displayName, '', 100),
        department: asStr(raw.department, '', 80),
        position: asStr(raw.position, '', 80),
        role: asStr(raw.role, 'staff', 20),
        isActive: asBool(raw.isActive, true),
        memberUids: asStrArray(raw.memberUids, 50),
        avatarUrl: asStr(raw.avatarUrl, '', 200000),
        employeeCode: asStr(raw.employeeCode, '', 32),
        employmentType: asStr(raw.employmentType, '', 24),
        joinDate: asStr(raw.joinDate, '', 10),
        workStatus: asStr(raw.workStatus, '', 24),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'workspaceSettings': {
      const payload =
        typeof raw.payload === 'object' && raw.payload !== null
          ? (raw.payload as Record<string, unknown>)
          : {};
      return {
        id,
        category: asStr(raw.category, '', 64),
        payload,
        updatedBy: asStr(raw.updatedBy, '', 128),
      };
    }

    case 'shiftRegistrations':
      return {
        id,
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        department: asStr(raw.department, '', 80),
        date: asStr(raw.date, '', 10),
        shiftType: asStr(raw.shiftType, 'ca_sang', 32),
        note: asStr(raw.note, '', 300),
        status: asStr(raw.status, 'pending', 20),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'workSchedules':
      return {
        id,
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        department: asStr(raw.department, '', 80),
        date: asStr(raw.date, '', 10),
        shiftType: asStr(raw.shiftType, 'ca_sang', 32),
        startTime: asStr(raw.startTime, '00:00', 5),
        endTime: asStr(raw.endTime, '00:00', 5),
        isPublished: asBool(raw.isPublished, true),
        sourceRegId: asStr(raw.sourceRegId, '', 128),
        note: asStr(raw.note, '', 300),
        isTrucDam: asBool(raw.isTrucDam, false),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'attendanceLogs':
      return {
        id,
        scheduleId: asStr(raw.scheduleId, '', 128),
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        department: asStr(raw.department, '', 80),
        date: asStr(raw.date, '', 10),
        shiftType: asStr(raw.shiftType, 'ca_sang', 32),
        scheduledStart: asStr(raw.scheduledStart, '00:00', 5),
        scheduledEnd: asStr(raw.scheduledEnd, '00:00', 5),
        checkInTime: asStr(raw.checkInTime, '', 40),
        checkOutTime: asStr(raw.checkOutTime, '', 40),
        workedMinutes: asNum(raw.workedMinutes, 0),
        status: asStr(raw.status, 'checked_in', 24),
        note: asStr(raw.note, '', 300),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'operationalPlans':
      return {
        id,
        title: asStr(raw.title, '', 160),
        category: asStr(raw.category, '', 80),
        department: asStr(raw.department, '', 80),
        assigneeUid: asStr(raw.assigneeUid, '', 128),
        assigneeName: asStr(raw.assigneeName, '', 100),
        startDate: asStr(raw.startDate, '', 10),
        dueDate: asStr(raw.dueDate, '', 10),
        priority: asStr(raw.priority, 'medium', 16),
        progress: asNum(raw.progress, 0),
        status: asStr(raw.status, 'draft', 24),
        kpiTarget: asStr(raw.kpiTarget, '', 160),
        kpiActual: asStr(raw.kpiActual, '', 160),
        milestones: asStrArray(raw.milestones, 50),
        notes: asStr(raw.notes, '', 500),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'barcodeBatches':
      return {
        id,
        batchCode: asStr(raw.batchCode, '', 64),
        productCode: asStr(raw.productCode, '', 64),
        barcode: asStr(raw.barcode, '', 64),
        barcodeFormat: asStr(raw.barcodeFormat, 'CODE128', 16),
        productName: asStr(raw.productName, '', 160),
        category: asStr(raw.category, '', 80),
        unit: asStr(raw.unit, '', 40),
        quantity: asNum(raw.quantity, 0),
        mfgDate: asStr(raw.mfgDate, '', 10),
        expDate: asStr(raw.expDate, '', 10),
        supplierName: asStr(raw.supplierName, '', 120),
        scanCount: asInt(raw.scanCount, 0),
        notes: asStr(raw.notes, '', 300),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'returnCases':
      return {
        id,
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        supplierName: asStr(raw.supplierName, '', 140),
        productContent: asStr(raw.productContent, '', 400),
        returnPolicyDetail: asStr(raw.returnPolicyDetail, '', 600),
        status: asStr(raw.status, 'pending', 32),
        reportDate: asStr(raw.reportDate, '', 10),
        processingTime: asStr(raw.processingTime, '', 64),
        notes: asStr(raw.notes, '', 400),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'promotions':
      return {
        id,
        stt: asInt(raw.stt, 0),
        assigneeUid: asStr(raw.assigneeUid, '', 128),
        assigneeName: asStr(raw.assigneeName, '', 100),
        campaignName: asStr(raw.campaignName, '', 140),
        startDate: asStr(raw.startDate, '', 10),
        endDate: asStr(raw.endDate, '', 10),
        productCode: asStr(raw.productCode, '', 64),
        barcode: asStr(raw.barcode, '', 64),
        productName: asStr(raw.productName, '', 200),
        unit: asStr(raw.unit, '', 40),
        expiryDate: asStr(raw.expiryDate, '', 10),
        proposedQty: asNum(raw.proposedQty, 0),
        actualQty: asNum(raw.actualQty, 0),
        discountPercent: asNum(raw.discountPercent, 0),
        sellingPrice: asNum(raw.sellingPrice, 0),
        promoPrice: asNum(raw.promoPrice, 0),
        notes: asStr(raw.notes, '', 400),
        isParallelPromo: asBool(raw.isParallelPromo, false),
        status: asStr(raw.status, 'active', 24),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'expiryItems':
      return {
        id,
        stt: asInt(raw.stt, 0),
        systemSupplierName: asStr(raw.systemSupplierName, '', 160),
        productCode: asStr(raw.productCode, '', 64),
        barcode: asStr(raw.barcode, '', 64),
        productName: asStr(raw.productName, '', 200),
        category: asStr(raw.category, '', 80),
        batchCode: asStr(raw.batchCode, '', 64),
        unit: asStr(raw.unit, '', 40),
        quantity: asNum(raw.quantity, 0),
        mfgDate: asStr(raw.mfgDate, '', 10),
        expiryDate: asStr(raw.expiryDate, '', 10),
        supplierName: asStr(raw.supplierName, '', 160),
        returnPolicy: asStr(raw.returnPolicy, '', 600),
        returnStatus: asStr(raw.returnStatus, 'none', 24),
        notes: asStr(raw.notes, '', 400),
        assigneeName: asStr(raw.assigneeName, '', 100),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'trainingSops':
      return {
        id,
        title: asStr(raw.title, '', 160),
        category: asStr(raw.category, '', 80),
        targetRole: asStr(raw.targetRole, '', 80),
        summary: asStr(raw.summary, '', 500),
        steps: asStrArray(raw.steps, 50),
        keyNotes: asStr(raw.keyNotes, '', 800),
        referenceUrl: asStr(raw.referenceUrl, '', 300),
        acknowledgedUids: asStrArray(raw.acknowledgedUids, 100),
        isPublished: asBool(raw.isPublished, true),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'customerFeedbackTrackers':
      return {
        id,
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        department: asStr(raw.department, '', 80),
        position: asStr(raw.position, '', 80),
        submittedDate: asStr(raw.submittedDate, '', 10),
        submittedCount: asInt(raw.submittedCount, 0),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'customerFeedbacks':
      return {
        id,
        trackerId: asStr(raw.trackerId, '', 128),
        staffUid: asStr(raw.staffUid, '', 128),
        staffName: asStr(raw.staffName, '', 100),
        department: asStr(raw.department, '', 80),
        position: asStr(raw.position, '', 80),
        submittedDate: asStr(raw.submittedDate, '', 10),
        slotIndex: asInt(raw.slotIndex, 0),
        category: asStr(raw.category, 'product', 20),
        productName: asStr(raw.productName, '', 140),
        content: asStr(raw.content, '', 1000),
        imageDataUrl: asStr(raw.imageDataUrl, '', 500000),
        status: asStr(raw.status, 'new', 20),
        managerNote: asStr(raw.managerNote, '', 400),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'catalogProducts':
      return {
        id,
        stt: asInt(raw.stt, 0),
        productCode: asStr(raw.productCode, '', 64),
        barcode: asStr(raw.barcode, '', 64),
        productName: asStr(raw.productName, '', 200),
        unit: asStr(raw.unit, '', 40),
        sellingPrice: asNum(raw.sellingPrice, 0),
        supplierName: asStr(raw.supplierName, '', 160),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };

    case 'supplierPolicies':
      return {
        id,
        stt: asInt(raw.stt, 0),
        category: asStr(raw.category, '', 120),
        supplierName: asStr(raw.supplierName, '', 160),
        systemSupplierName: asStr(raw.systemSupplierName, '', 160),
        productName: asStr(raw.productName, '', 240),
        returnPolicy: asStr(raw.returnPolicy, '', 600),
        memberUids: asStrArray(raw.memberUids, 50),
        createdBy: asStr(raw.createdBy, '', 128),
      };
  }
}

export function hashNormalizedRecord(
  table: SyncTableKey,
  raw: Record<string, unknown>
): { normalized: Record<string, unknown>; rowHash: string } {
  const normalized = normalizeSyncRecord(table, raw);
  const rowHash = computeRecordHash(normalized);
  return { normalized, rowHash };
}
