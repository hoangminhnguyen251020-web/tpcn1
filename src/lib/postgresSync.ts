import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import type { WorkspaceData } from '../hooks/useWorkspaceData';
import { db } from './firebase';
import { computeCollectionFingerprint, timestampValueToMs } from './syncHash';
import {
  hashNormalizedRecord,
  SYNC_TABLE_KEYS,
  type SyncTableKey,
} from './syncNormalize';
import type {
  ModuleKey,
  PermissionLevel,
  StaffMember,
  UserAccount,
  WorkspaceMeta,
} from '../types';

export interface SyncManifestTable {
  count: number;
  fingerprint: string;
  latestMs: number;
}

export interface SyncManifestResponse {
  ok: boolean;
  role: string;
  isAdmin: boolean;
  permissions: Record<string, string>;
  tables: Record<SyncTableKey, SyncManifestTable>;
}

export interface SyncDiffResponse {
  ok: boolean;
  diff: Partial<
    Record<
      SyncTableKey,
      {
        missingOnServerIds: string[];
        pullRows: Record<string, unknown>[];
        mismatchedRows: Array<{
          id: string;
          serverRow: Record<string, unknown>;
          serverUpdatedMs: number;
        }>;
      }
    >
  >;
}

export interface SyncPushResponse {
  ok: boolean;
  synced: Partial<Record<SyncTableKey, Record<string, string>>>;
  deleted: Partial<Record<SyncTableKey, string[]>>;
  skipped: number;
}

export interface ClientNormalizedEntry {
  id: string;
  rowHash: string;
  updatedMs: number;
  normalized: Record<string, unknown>;
}

export interface ClientSyncSnapshot {
  enabledTables: Set<SyncTableKey>;
  tables: Record<SyncTableKey, Map<string, ClientNormalizedEntry>>;
  fingerprints: Record<SyncTableKey, string>;
}

interface StoredWatermark {
  hashes: Partial<Record<SyncTableKey, Record<string, string>>>;
  lastManifestAt?: number;
}

const STORAGE_KEY_PREFIX = 'tpcn_pg_sync_v1_';

export function loadSyncWatermark(uid: string): StoredWatermark {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${uid}`);
    if (!raw) return { hashes: {} };
    const parsed = JSON.parse(raw) as StoredWatermark;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.hashes !== 'object') {
      return { hashes: {} };
    }
    return parsed;
  } catch {
    return { hashes: {} };
  }
}

export function saveSyncWatermark(uid: string, watermark: StoredWatermark): void {
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${uid}`, JSON.stringify(watermark));
  } catch {
    // Ignore quota or storage restriction errors
  }
}

function emptyTableMap(): Record<SyncTableKey, Map<string, ClientNormalizedEntry>> {
  const out = {} as Record<SyncTableKey, Map<string, ClientNormalizedEntry>>;
  for (const key of SYNC_TABLE_KEYS) {
    out[key] = new Map();
  }
  return out;
}

function emptyFingerprintMap(): Record<SyncTableKey, string> {
  const out = {} as Record<SyncTableKey, string>;
  for (const key of SYNC_TABLE_KEYS) {
    out[key] = '0:0000000000000000';
  }
  return out;
}

export function buildClientSyncSnapshot(params: {
  data: WorkspaceData;
  account: UserAccount | null;
  staffList: StaffMember[];
  workspaceMeta: WorkspaceMeta | null;
  isAdmin: boolean;
  hasPerm: (mod: ModuleKey, minLevel?: PermissionLevel) => boolean;
}): ClientSyncSnapshot {
  const { data, account, staffList, workspaceMeta, isAdmin, hasPerm } = params;
  const canRbac = isAdmin || hasPerm('rbac', 'manage');
  const canSchedule = hasPerm('schedule', 'view');
  const canAttendance = hasPerm('attendance', 'view');
  const canPlans = hasPerm('plans', 'view');
  const canBarcode = hasPerm('barcode', 'view');
  const canReturns = hasPerm('returns', 'view');
  const canPromotions = hasPerm('promotions', 'view');
  const canExpiry = hasPerm('expiry', 'view');
  const canTraining = hasPerm('training', 'view');
  const canManageFeedback = hasPerm('feedback', 'manage');
  const canWarehouse = hasPerm('warehouse', 'view');

  const enabledTables = new Set<SyncTableKey>([
    'users',
    'staffDirectory',
    'workspaceSettings',
    'workSchedules',
    'attendanceLogs',
    'customerFeedbackTrackers',
  ]);

  if (canRbac) enabledTables.add('emailInvites');
  if (canSchedule) enabledTables.add('shiftRegistrations');
  if (canPlans) enabledTables.add('operationalPlans');
  if (canBarcode) enabledTables.add('barcodeBatches');
  if (canReturns) enabledTables.add('returnCases');
  if (canPromotions) enabledTables.add('promotions');
  if (canExpiry) enabledTables.add('expiryItems');
  if (canTraining) enabledTables.add('trainingSops');
  if (canManageFeedback) enabledTables.add('customerFeedbacks');
  if (canWarehouse) {
    enabledTables.add('catalogProducts');
    enabledTables.add('supplierPolicies');
  }

  const tables = emptyTableMap();

  const ingestRows = (key: SyncTableKey, rows: unknown[]) => {
    const map = tables[key];
    for (const item of rows) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, unknown>;
      const { normalized, rowHash } = hashNormalizedRecord(key, raw);
      const id = String(key === 'users' ? normalized.uid : normalized.id);
      if (!id) continue;
      const updatedMs = timestampValueToMs(raw.updatedAt) || timestampValueToMs(raw.createdAt);
      map.set(id, { id, rowHash, updatedMs, normalized });
    }
  };

  if (canRbac) {
    const mergedUsers = [...data.userAccounts];
    if (account && !mergedUsers.some((u) => u.uid === account.uid)) {
      mergedUsers.push(account);
    }
    ingestRows('users', mergedUsers);
    ingestRows('emailInvites', data.emailInvites);
  } else if (account) {
    ingestRows('users', [account]);
  }

  ingestRows('staffDirectory', staffList);

  const settingsDocs: Record<string, unknown>[] = [];
  if (workspaceMeta) {
    settingsDocs.push({
      id: 'workspace_meta:main',
      category: 'workspaceMeta',
      payload: {
        memberUids: workspaceMeta.memberUids || [],
        adminUids: workspaceMeta.adminUids || [],
        rootAdminEmail: workspaceMeta.rootAdminEmail || '',
      },
      updatedBy: workspaceMeta.updatedBy || '',
      updatedAt: (workspaceMeta as unknown as Record<string, unknown>).updatedAt,
    });
  }
  if ((canSchedule || canAttendance) && data.scheduleMatrixConfig) {
    const cfg = data.scheduleMatrixConfig;
    settingsDocs.push({
      id: 'schedule_configs:weekly_matrix',
      category: 'scheduleConfigs',
      payload: {
        sortMode: cfg.sortMode,
        customOrder: cfg.customOrder || [],
        hiddenUids: cfg.hiddenUids || [],
        memberUids: cfg.memberUids || [],
        createdBy: cfg.createdBy || '',
        updatedBy: cfg.updatedBy || '',
        updatedByName: cfg.updatedByName || '',
      },
      updatedBy: cfg.updatedBy || '',
      updatedAt: cfg.updatedAt || cfg.createdAt,
    });
  }
  if (canReturns && data.returnUpdateNotice) {
    const notice = data.returnUpdateNotice;
    settingsDocs.push({
      id: 'return_update_notices:latest',
      category: 'returnUpdateNotices',
      payload: {
        updatedByUid: notice.updatedByUid || '',
        updatedByName: notice.updatedByName || '',
        memberUids: notice.memberUids || [],
        createdBy: notice.createdBy || '',
      },
      updatedBy: notice.updatedByUid || '',
      updatedAt: notice.updatedAt || notice.createdAt,
    });
  }
  ingestRows('workspaceSettings', settingsDocs);

  if (canSchedule) ingestRows('shiftRegistrations', data.shiftRegistrations);
  ingestRows('workSchedules', data.workSchedules);
  ingestRows('attendanceLogs', data.attendanceLogs);
  if (canPlans) ingestRows('operationalPlans', data.operationalPlans);
  if (canBarcode) ingestRows('barcodeBatches', data.barcodeBatches);
  if (canReturns) ingestRows('returnCases', data.returnCases);
  if (canPromotions) ingestRows('promotions', data.promotions);
  if (canExpiry) ingestRows('expiryItems', data.expiryItems);
  if (canTraining) ingestRows('trainingSops', data.trainingSops);
  ingestRows('customerFeedbackTrackers', data.customerFeedbackTrackers);
  if (canManageFeedback) ingestRows('customerFeedbacks', data.customerFeedbacks);
  if (canWarehouse) {
    ingestRows('catalogProducts', data.catalogProducts);
    ingestRows('supplierPolicies', data.supplierPolicies);
  }

  const fingerprints = emptyFingerprintMap();
  for (const key of SYNC_TABLE_KEYS) {
    const sigs = Array.from(tables[key].values()).map((entry) => ({
      id: entry.id,
      rowHash: entry.rowHash,
    }));
    fingerprints[key] = computeCollectionFingerprint(sigs);
  }

  return { enabledTables, tables, fingerprints };
}

async function fetchJsonWithAuth<T>(
  user: User,
  url: string,
  init?: RequestInit
): Promise<T | null> {
  const token = await user.getIdToken();
  const headers = new Headers(init?.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (!res.ok) {
    return null;
  }

  return (await res.json()) as T;
}

export async function fetchSyncManifest(user: User): Promise<SyncManifestResponse | null> {
  return fetchJsonWithAuth<SyncManifestResponse>(user, '/api/sync/manifest', {
    method: 'GET',
  });
}

export async function fetchSyncDiff(
  user: User,
  tables: Partial<Record<SyncTableKey, Array<{ id: string; rowHash: string }>>>
): Promise<SyncDiffResponse | null> {
  return fetchJsonWithAuth<SyncDiffResponse>(user, '/api/sync/diff', {
    method: 'POST',
    body: JSON.stringify({ tables }),
  });
}

export async function pushSyncBatches(
  user: User,
  upserts: Partial<Record<SyncTableKey, Record<string, unknown>[]>>,
  deletes: Partial<Record<SyncTableKey, string[]>>
): Promise<{
  synced: Partial<Record<SyncTableKey, Record<string, string>>>;
  deleted: Partial<Record<SyncTableKey, string[]>>;
}> {
  const synced: Partial<Record<SyncTableKey, Record<string, string>>> = {};
  const deleted: Partial<Record<SyncTableKey, string[]>> = {};

  const chunkLimit = 180;
  const tasks: Array<{
    upserts?: Partial<Record<SyncTableKey, Record<string, unknown>[]>>;
    deletes?: Partial<Record<SyncTableKey, string[]>>;
  }> = [];

  for (const key of SYNC_TABLE_KEYS) {
    const rows = upserts[key];
    if (rows && rows.length > 0) {
      for (let i = 0; i < rows.length; i += chunkLimit) {
        tasks.push({
          upserts: { [key]: rows.slice(i, i + chunkLimit) },
        });
      }
    }
  }

  for (const key of SYNC_TABLE_KEYS) {
    const ids = deletes[key];
    if (ids && ids.length > 0) {
      for (let i = 0; i < ids.length; i += chunkLimit) {
        tasks.push({
          deletes: { [key]: ids.slice(i, i + chunkLimit) },
        });
      }
    }
  }

  // Coalesce small single-table updates into fewer HTTP requests
  const coalesced: typeof tasks = [];
  let bucketUpserts: Partial<Record<SyncTableKey, Record<string, unknown>[]>> = {};
  let bucketDeletes: Partial<Record<SyncTableKey, string[]>> = {};
  let bucketCount = 0;

  const flushBucket = () => {
    if (bucketCount === 0) return;
    coalesced.push({
      upserts: Object.keys(bucketUpserts).length ? bucketUpserts : undefined,
      deletes: Object.keys(bucketDeletes).length ? bucketDeletes : undefined,
    });
    bucketUpserts = {};
    bucketDeletes = {};
    bucketCount = 0;
  };

  for (const t of tasks) {
    const uEntries = t.upserts ? Object.entries(t.upserts) : [];
    const dEntries = t.deletes ? Object.entries(t.deletes) : [];
    const itemCount =
      uEntries.reduce((acc, [, arr]) => acc + (arr?.length || 0), 0) +
      dEntries.reduce((acc, [, arr]) => acc + (arr?.length || 0), 0);

    if (bucketCount + itemCount > chunkLimit) {
      flushBucket();
    }
    for (const [k, arr] of uEntries) {
      if (!arr) continue;
      const key = k as SyncTableKey;
      bucketUpserts[key] = [...(bucketUpserts[key] || []), ...arr];
      bucketCount += arr.length;
    }
    for (const [k, arr] of dEntries) {
      if (!arr) continue;
      const key = k as SyncTableKey;
      bucketDeletes[key] = [...(bucketDeletes[key] || []), ...arr];
      bucketCount += arr.length;
    }
  }
  flushBucket();

  for (const batchPayload of coalesced) {
    const res = await fetchJsonWithAuth<SyncPushResponse>(user, '/api/sync/push', {
      method: 'POST',
      body: JSON.stringify(batchPayload),
    });
    if (!res?.ok) continue;

    for (const [k, map] of Object.entries(res.synced || {})) {
      if (!map) continue;
      const key = k as SyncTableKey;
      synced[key] = { ...(synced[key] || {}), ...map };
    }
    for (const [k, arr] of Object.entries(res.deleted || {})) {
      if (!arr) continue;
      const key = k as SyncTableKey;
      deleted[key] = [...(deleted[key] || []), ...arr];
    }
  }

  return { synced, deleted };
}

function canHydrateTable(
  table: SyncTableKey,
  row: Record<string, unknown>,
  uid: string,
  isAdmin: boolean,
  hasPerm: (mod: ModuleKey, minLevel?: PermissionLevel) => boolean
): boolean {
  switch (table) {
    case 'users':
      return isAdmin || hasPerm('rbac', 'manage') || row.uid === uid;
    case 'emailInvites':
      return isAdmin || hasPerm('rbac', 'manage');
    case 'staffDirectory':
      return isAdmin || hasPerm('rbac', 'manage') || row.uid === uid;
    case 'workspaceSettings': {
      const id = String(row.id || '');
      if (id === 'workspace_meta:main') return isAdmin;
      if (id === 'schedule_configs:weekly_matrix') return hasPerm('schedule', 'edit');
      if (id === 'return_update_notices:latest') return hasPerm('returns', 'edit');
      return false;
    }
    case 'shiftRegistrations':
      return hasPerm('schedule', 'manage') || row.staffUid === uid;
    case 'workSchedules':
      return hasPerm('schedule', 'edit');
    case 'attendanceLogs':
      return hasPerm('attendance', 'edit') || row.staffUid === uid;
    case 'operationalPlans':
      return hasPerm('plans', 'edit');
    case 'barcodeBatches':
      return hasPerm('barcode', 'edit');
    case 'returnCases':
      return hasPerm('returns', 'edit');
    case 'promotions':
      return hasPerm('promotions', 'edit');
    case 'expiryItems':
      return hasPerm('expiry', 'edit');
    case 'trainingSops':
      return hasPerm('training', 'edit');
    case 'customerFeedbackTrackers':
      return row.staffUid === uid;
    case 'customerFeedbacks':
      return hasPerm('feedback', 'manage') || row.staffUid === uid;
    case 'catalogProducts':
    case 'supplierPolicies':
      return hasPerm('warehouse', 'edit');
  }
}

function resolveFirestoreLocation(
  table: SyncTableKey,
  row: Record<string, unknown>
): { col: string; docId: string } | null {
  const id = String(table === 'users' ? row.uid : row.id || '');
  if (!id) return null;

  switch (table) {
    case 'users':
      return { col: 'userAccounts', docId: id };
    case 'workspaceSettings': {
      if (id === 'workspace_meta:main') return { col: 'workspaceMeta', docId: 'main' };
      if (id === 'schedule_configs:weekly_matrix') {
        return { col: 'scheduleConfigs', docId: 'weekly_matrix' };
      }
      if (id === 'return_update_notices:latest') {
        return { col: 'returnUpdateNotices', docId: 'latest' };
      }
      return null;
    }
    default:
      return { col: table, docId: id };
  }
}

function buildFirestoreCreateDoc(
  table: SyncTableKey,
  row: Record<string, unknown>,
  callerUid: string
): Record<string, unknown> | null {
  const createdBy = typeof row.createdBy === 'string' && row.createdBy ? row.createdBy : callerUid;

  switch (table) {
    case 'users':
      return {
        uid: String(row.uid || ''),
        email: String(row.email || ''),
        displayName: String(row.displayName || 'Nhân sự'),
        department: String(row.department || ''),
        position: String(row.position || ''),
        role: String(row.role || 'pending'),
        isActive: Boolean(row.isActive),
        permissions: row.permissions || {},
        adminUids: Array.isArray(row.adminUids) ? row.adminUids : [],
        phoneNumber: String(row.phoneNumber || ''),
        avatarUrl: String(row.avatarUrl || ''),
        syncEmail: String(row.syncEmail || ''),
        birthDate: String(row.birthDate || ''),
        gender: String(row.gender || ''),
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'emailInvites':
      return {
        email: String(row.email || ''),
        displayName: String(row.displayName || 'Nhân sự'),
        department: String(row.department || ''),
        position: String(row.position || ''),
        role: String(row.role || 'staff'),
        isActive: Boolean(row.isActive),
        permissions: row.permissions || {},
        adminUids: Array.isArray(row.adminUids) && row.adminUids.length ? row.adminUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'staffDirectory':
      return {
        uid: String(row.uid || ''),
        displayName: String(row.displayName || 'Nhân sự'),
        department: String(row.department || ''),
        position: String(row.position || ''),
        role: String(row.role || 'staff'),
        isActive: Boolean(row.isActive),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        avatarUrl: String(row.avatarUrl || ''),
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'workspaceSettings': {
      const id = String(row.id || '');
      const payload = (row.payload || {}) as Record<string, unknown>;
      if (id === 'workspace_meta:main') {
        return {
          memberUids:
            Array.isArray(payload.memberUids) && payload.memberUids.length
              ? payload.memberUids
              : [callerUid],
          adminUids:
            Array.isArray(payload.adminUids) && payload.adminUids.length
              ? payload.adminUids
              : [callerUid],
          rootAdminEmail: String(payload.rootAdminEmail || ''),
          updatedBy: callerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
      }
      if (id === 'schedule_configs:weekly_matrix') {
        return {
          sortMode: String(payload.sortMode || 'custom'),
          customOrder: Array.isArray(payload.customOrder) ? payload.customOrder : [],
          hiddenUids: Array.isArray(payload.hiddenUids) ? payload.hiddenUids : [],
          memberUids:
            Array.isArray(payload.memberUids) && payload.memberUids.length
              ? payload.memberUids
              : [callerUid],
          createdBy: callerUid,
          updatedBy: callerUid,
          updatedByName: String(payload.updatedByName || 'Hệ thống'),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
      }
      if (id === 'return_update_notices:latest') {
        return {
          updatedByUid: callerUid,
          updatedByName: String(payload.updatedByName || 'Hệ thống'),
          memberUids:
            Array.isArray(payload.memberUids) && payload.memberUids.length
              ? payload.memberUids
              : [callerUid],
          createdBy: callerUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
      }
      return null;
    }
    case 'shiftRegistrations':
      return {
        staffUid: String(row.staffUid || callerUid),
        staffName: String(row.staffName || 'Nhân sự'),
        department: String(row.department || ''),
        date: String(row.date || ''),
        shiftType: String(row.shiftType || 'ca_sang'),
        note: String(row.note || ''),
        status: String(row.status || 'pending'),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'workSchedules':
      return {
        staffUid: String(row.staffUid || callerUid),
        staffName: String(row.staffName || 'Nhân sự'),
        department: String(row.department || ''),
        date: String(row.date || ''),
        shiftType: String(row.shiftType || 'ca_sang'),
        startTime: String(row.startTime || '00:00'),
        endTime: String(row.endTime || '00:00'),
        isPublished: Boolean(row.isPublished),
        sourceRegId: String(row.sourceRegId || ''),
        note: String(row.note || ''),
        isTrucDam: Boolean(row.isTrucDam),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'attendanceLogs':
      return {
        scheduleId: String(row.scheduleId || ''),
        staffUid: String(row.staffUid || callerUid),
        staffName: String(row.staffName || 'Nhân sự'),
        department: String(row.department || ''),
        date: String(row.date || ''),
        shiftType: String(row.shiftType || 'ca_sang'),
        scheduledStart: String(row.scheduledStart || '00:00'),
        scheduledEnd: String(row.scheduledEnd || '00:00'),
        checkInTime: String(row.checkInTime || ''),
        checkOutTime: String(row.checkOutTime || ''),
        workedMinutes: Number(row.workedMinutes || 0),
        status: String(row.status || 'checked_in'),
        note: String(row.note || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'operationalPlans':
      return {
        title: String(row.title || 'Kế hoạch'),
        category: String(row.category || 'Vận hành'),
        department: String(row.department || ''),
        assigneeUid: String(row.assigneeUid || ''),
        assigneeName: String(row.assigneeName || 'Nhân sự'),
        startDate: String(row.startDate || ''),
        dueDate: String(row.dueDate || ''),
        priority: String(row.priority || 'medium'),
        progress: Number(row.progress || 0),
        status: String(row.status || 'draft'),
        kpiTarget: String(row.kpiTarget || ''),
        kpiActual: String(row.kpiActual || ''),
        milestones: Array.isArray(row.milestones) ? row.milestones : [],
        notes: String(row.notes || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'barcodeBatches':
      return {
        batchCode: String(row.batchCode || ''),
        productCode: String(row.productCode || ''),
        barcode: String(row.barcode || '0'),
        barcodeFormat: String(row.barcodeFormat || 'CODE128'),
        productName: String(row.productName || ''),
        category: String(row.category || ''),
        unit: String(row.unit || ''),
        quantity: Number(row.quantity || 0),
        mfgDate: String(row.mfgDate || ''),
        expDate: String(row.expDate || ''),
        supplierName: String(row.supplierName || ''),
        scanCount: Number(row.scanCount || 0),
        notes: String(row.notes || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'returnCases':
      return {
        staffUid: String(row.staffUid || ''),
        staffName: String(row.staffName || 'Nhân sự'),
        supplierName: String(row.supplierName || 'NCC'),
        productContent: String(row.productContent || 'Hàng đổi trả'),
        returnPolicyDetail: String(row.returnPolicyDetail || '-'),
        status: String(row.status || 'pending'),
        reportDate: String(row.reportDate || ''),
        processingTime: String(row.processingTime || ''),
        notes: String(row.notes || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'promotions':
      return {
        stt: Number(row.stt || 0),
        assigneeUid: String(row.assigneeUid || ''),
        assigneeName: String(row.assigneeName || ''),
        campaignName: String(row.campaignName || 'KM'),
        startDate: String(row.startDate || ''),
        endDate: String(row.endDate || ''),
        productCode: String(row.productCode || 'SP'),
        barcode: String(row.barcode || ''),
        productName: String(row.productName || 'Sản phẩm'),
        unit: String(row.unit || ''),
        expiryDate: String(row.expiryDate || ''),
        proposedQty: Number(row.proposedQty || 0),
        actualQty: Number(row.actualQty || 0),
        discountPercent: Number(row.discountPercent || 0),
        sellingPrice: Number(row.sellingPrice || 0),
        promoPrice: Number(row.promoPrice || 0),
        notes: String(row.notes || ''),
        isParallelPromo: Boolean(row.isParallelPromo),
        status: String(row.status || 'active'),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'expiryItems':
      return {
        stt: Number(row.stt || 0),
        systemSupplierName: String(row.systemSupplierName || ''),
        productCode: String(row.productCode || 'SP'),
        barcode: String(row.barcode || ''),
        productName: String(row.productName || 'Sản phẩm'),
        category: String(row.category || 'Khác'),
        batchCode: String(row.batchCode || ''),
        unit: String(row.unit || ''),
        quantity: Number(row.quantity || 0),
        mfgDate: String(row.mfgDate || ''),
        expiryDate: String(row.expiryDate || ''),
        supplierName: String(row.supplierName || ''),
        returnPolicy: String(row.returnPolicy || ''),
        returnStatus: String(row.returnStatus || 'none'),
        notes: String(row.notes || ''),
        assigneeName: String(row.assigneeName || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'trainingSops':
      return {
        title: String(row.title || 'Quy trình'),
        category: String(row.category || 'SOP'),
        targetRole: String(row.targetRole || ''),
        summary: String(row.summary || ''),
        steps: Array.isArray(row.steps) ? row.steps : [],
        keyNotes: String(row.keyNotes || ''),
        referenceUrl: String(row.referenceUrl || ''),
        acknowledgedUids: Array.isArray(row.acknowledgedUids) ? row.acknowledgedUids : [],
        isPublished: Boolean(row.isPublished),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'customerFeedbackTrackers':
      return {
        staffUid: String(row.staffUid || callerUid),
        staffName: String(row.staffName || 'Nhân sự'),
        department: String(row.department || ''),
        position: String(row.position || ''),
        submittedDate: String(row.submittedDate || ''),
        submittedCount: Math.max(1, Number(row.submittedCount || 1)),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'customerFeedbacks':
      return {
        trackerId: String(row.trackerId || ''),
        staffUid: String(row.staffUid || callerUid),
        staffName: String(row.staffName || 'Nhân sự'),
        department: String(row.department || ''),
        position: String(row.position || ''),
        submittedDate: String(row.submittedDate || ''),
        slotIndex: Math.max(1, Number(row.slotIndex || 1)),
        category: String(row.category || 'product'),
        productName: String(row.productName || ''),
        content: String(row.content || '-'),
        imageDataUrl: String(row.imageDataUrl || ''),
        status: String(row.status || 'new'),
        managerNote: String(row.managerNote || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: createdBy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'catalogProducts':
      return {
        stt: Number(row.stt || 0),
        productCode: String(row.productCode || 'SP'),
        barcode: String(row.barcode || ''),
        productName: String(row.productName || 'Sản phẩm'),
        unit: String(row.unit || ''),
        sellingPrice: Number(row.sellingPrice || 0),
        supplierName: String(row.supplierName || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
    case 'supplierPolicies':
      return {
        stt: Number(row.stt || 0),
        category: String(row.category || ''),
        supplierName: String(row.supplierName || ''),
        systemSupplierName: String(row.systemSupplierName || 'NCC'),
        productName: String(row.productName || ''),
        returnPolicy: String(row.returnPolicy || ''),
        memberUids:
          Array.isArray(row.memberUids) && row.memberUids.length ? row.memberUids : [callerUid],
        createdBy: callerUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
  }
}

export async function hydrateServerRowsToFirestore(params: {
  callerUid: string;
  isAdmin: boolean;
  hasPerm: (mod: ModuleKey, minLevel?: PermissionLevel) => boolean;
  pulledByTable: Partial<Record<SyncTableKey, Record<string, unknown>[]>>;
}): Promise<Partial<Record<SyncTableKey, Record<string, string>>>> {
  const { callerUid, isAdmin, hasPerm, pulledByTable } = params;
  const hydratedHashes: Partial<Record<SyncTableKey, Record<string, string>>> = {};

  for (const table of SYNC_TABLE_KEYS) {
    const rows = pulledByTable[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;

    const batchItems: Array<{
      col: string;
      docId: string;
      payload: Record<string, unknown>;
      id: string;
      rowHash: string;
    }> = [];

    for (const row of rows) {
      if (!canHydrateTable(table, row, callerUid, isAdmin, hasPerm)) continue;
      const loc = resolveFirestoreLocation(table, row);
      if (!loc) continue;
      const payload = buildFirestoreCreateDoc(table, row, callerUid);
      if (!payload) continue;

      const { rowHash } = hashNormalizedRecord(table, row);
      const id = String(table === 'users' ? row.uid : row.id);
      batchItems.push({ col: loc.col, docId: loc.docId, payload, id, rowHash });
    }

    if (batchItems.length === 0) continue;

    const chunkSize = 100;
    for (let i = 0; i < batchItems.length; i += chunkSize) {
      const slice = batchItems.slice(i, i + chunkSize);
      try {
        const batch = writeBatch(db);
        for (const item of slice) {
          const ref = doc(db, item.col, item.docId);
          batch.set(ref, item.payload, { merge: false });
        }
        await batch.commit();
        hydratedHashes[table] = hydratedHashes[table] || {};
        for (const item of slice) {
          hydratedHashes[table]![item.id] = item.rowHash;
        }
      } catch {
        // Fallback per-doc for mixed create/update rule differences
        for (const item of slice) {
          try {
            const ref = doc(db, item.col, item.docId);
            const snap = await getDoc(ref);
            if (!snap.exists()) {
              await setDoc(ref, item.payload);
            } else {
              const updatePayload = { ...item.payload };
              delete updatePayload.createdAt;
              delete updatePayload.createdBy;
              delete updatePayload.uid;
              delete updatePayload.email;
              await updateDoc(ref, updatePayload);
            }
            hydratedHashes[table] = hydratedHashes[table] || {};
            hydratedHashes[table]![item.id] = item.rowHash;
          } catch {
            // Non-fatal: skip doc if Firestore security rule restricts this caller
          }
        }
      }
    }
  }

  return hydratedHashes;
}
