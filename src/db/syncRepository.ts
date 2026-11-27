import { eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  attendanceLogs,
  barcodeBatches,
  catalogProducts,
  customerFeedbackTrackers,
  customerFeedbacks,
  emailInvites,
  expiryItems,
  operationalPlans,
  promotions,
  returnCases,
  shiftRegistrations,
  staffDirectory,
  supplierPolicies,
  trainingSops,
  users,
  workSchedules,
  workspaceSettings,
} from './schema.ts';
import type { ServerCallerContext } from './users.ts';
import { computeCollectionFingerprint } from '../lib/syncHash.ts';
import {
  hashNormalizedRecord,
  SYNC_TABLE_KEYS,
  type SyncTableKey,
} from '../lib/syncNormalize.ts';

export interface TableManifestItem {
  count: number;
  fingerprint: string;
  latestMs: number;
}

export interface ClientRowSignature {
  id: string;
  rowHash: string;
}

export interface TableDiffResult {
  missingOnServerIds: string[];
  pullRows: Record<string, unknown>[];
  mismatchedRows: Array<{
    id: string;
    serverRow: Record<string, unknown>;
    serverUpdatedMs: number;
  }>;
}

export interface SyncPushPayload {
  upserts?: Partial<Record<SyncTableKey, Record<string, unknown>[]>>;
  deletes?: Partial<Record<SyncTableKey, string[]>>;
}

function getDrizzleTable(key: SyncTableKey) {
  switch (key) {
    case 'users':
      return users;
    case 'emailInvites':
      return emailInvites;
    case 'staffDirectory':
      return staffDirectory;
    case 'workspaceSettings':
      return workspaceSettings;
    case 'shiftRegistrations':
      return shiftRegistrations;
    case 'workSchedules':
      return workSchedules;
    case 'attendanceLogs':
      return attendanceLogs;
    case 'operationalPlans':
      return operationalPlans;
    case 'barcodeBatches':
      return barcodeBatches;
    case 'returnCases':
      return returnCases;
    case 'promotions':
      return promotions;
    case 'expiryItems':
      return expiryItems;
    case 'trainingSops':
      return trainingSops;
    case 'customerFeedbackTrackers':
      return customerFeedbackTrackers;
    case 'customerFeedbacks':
      return customerFeedbacks;
    case 'catalogProducts':
      return catalogProducts;
    case 'supplierPolicies':
      return supplierPolicies;
  }
}

function rowToClientJson(
  table: SyncTableKey,
  row: Record<string, unknown>
): Record<string, unknown> {
  const updatedMs =
    row.updatedAt instanceof Date
      ? row.updatedAt.getTime()
      : typeof row.updatedAt === 'string'
        ? Date.parse(row.updatedAt) || 0
        : 0;
  const createdMs =
    row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : typeof row.createdAt === 'string'
        ? Date.parse(row.createdAt) || 0
        : 0;

  const { normalized } = hashNormalizedRecord(table, row);
  return {
    ...normalized,
    createdAt: createdMs || undefined,
    updatedAt: updatedMs || undefined,
  };
}

function canReadTable(ctx: ServerCallerContext, table: SyncTableKey): boolean {
  if (!ctx.isActiveMember) return false;
  switch (table) {
    case 'users':
      return true;
    case 'emailInvites':
      return ctx.isAdmin || ctx.hasPerm('rbac', 'manage');
    case 'staffDirectory':
    case 'workspaceSettings':
    case 'customerFeedbackTrackers':
      return true;
    case 'shiftRegistrations':
      return ctx.hasPerm('schedule', 'view');
    case 'workSchedules':
      return true;
    case 'attendanceLogs':
      return true;
    case 'operationalPlans':
      return ctx.hasPerm('plans', 'view');
    case 'barcodeBatches':
      return ctx.hasPerm('barcode', 'view');
    case 'returnCases':
      return ctx.hasPerm('returns', 'view');
    case 'promotions':
      return ctx.hasPerm('promotions', 'view');
    case 'expiryItems':
      return ctx.hasPerm('expiry', 'view');
    case 'trainingSops':
      return ctx.hasPerm('training', 'view');
    case 'customerFeedbacks':
      return true;
    case 'catalogProducts':
    case 'supplierPolicies':
      return ctx.hasPerm('warehouse', 'view');
  }
}

function isRowReadableByCaller(
  ctx: ServerCallerContext,
  table: SyncTableKey,
  row: Record<string, unknown>
): boolean {
  if (!canReadTable(ctx, table)) return false;

  if (table === 'users') {
    if (ctx.isAdmin || ctx.hasPerm('rbac', 'manage')) return true;
    return row.uid === ctx.uid;
  }

  if (table === 'emailInvites') {
    return ctx.isAdmin || ctx.hasPerm('rbac', 'manage');
  }

  if (table === 'workspaceSettings') {
    const id = String(row.id || '');
    if (id.startsWith('schedule_configs:')) {
      return ctx.hasPerm('schedule', 'view') || ctx.hasPerm('attendance', 'view');
    }
    if (id.startsWith('return_update_notices:')) {
      return ctx.hasPerm('returns', 'view');
    }
    return true;
  }

  if (table === 'shiftRegistrations') {
    if (ctx.hasPerm('schedule', 'manage')) return true;
    if (row.staffUid === ctx.uid) return true;
    if (ctx.isBootstrappedAdmin) return true;
    const members = Array.isArray(row.memberUids) ? row.memberUids : [];
    return members.includes(ctx.uid);
  }

  if (table === 'workSchedules') {
    if (row.staffUid === ctx.uid) return true;
    if (!(ctx.hasPerm('schedule', 'view') || ctx.hasPerm('attendance', 'view'))) return false;
    if (ctx.isBootstrappedAdmin) return true;
    const members = Array.isArray(row.memberUids) ? row.memberUids : [];
    return members.includes(ctx.uid);
  }

  if (table === 'attendanceLogs') {
    if (row.staffUid === ctx.uid) return true;
    if (!ctx.hasPerm('attendance', 'view')) return false;
    if (ctx.isBootstrappedAdmin) return true;
    const members = Array.isArray(row.memberUids) ? row.memberUids : [];
    return members.includes(ctx.uid);
  }

  if (table === 'customerFeedbacks') {
    if (ctx.hasPerm('feedback', 'manage')) {
      if (ctx.isBootstrappedAdmin) return true;
      const members = Array.isArray(row.memberUids) ? row.memberUids : [];
      return members.includes(ctx.uid) || row.staffUid === ctx.uid;
    }
    return row.staffUid === ctx.uid;
  }

  if (ctx.isBootstrappedAdmin) return true;
  const members = Array.isArray(row.memberUids) ? row.memberUids : [];
  return members.length === 0 || members.includes(ctx.uid);
}

function canWriteRow(
  ctx: ServerCallerContext,
  table: SyncTableKey,
  row: Record<string, unknown>
): boolean {
  if (!ctx.isActiveMember) return false;
  switch (table) {
    case 'users':
      if (ctx.isAdmin) return true;
      if (ctx.hasPerm('rbac', 'manage')) {
        return row.role !== 'admin';
      }
      return row.uid === ctx.uid;
    case 'emailInvites':
      if (ctx.isAdmin) return true;
      return ctx.hasPerm('rbac', 'manage') && row.role !== 'admin';
    case 'staffDirectory':
      return (
        ctx.isAdmin ||
        ctx.hasPerm('rbac', 'manage') ||
        ctx.hasPerm('staff', 'edit') ||
        row.uid === ctx.uid
      );
    case 'workspaceSettings': {
      const id = String(row.id || '');
      if (id === 'workspace_meta:main') {
        return ctx.isAdmin || ctx.hasPerm('rbac', 'manage');
      }
      if (id.startsWith('schedule_configs:')) {
        return ctx.hasPerm('schedule', 'edit');
      }
      if (id.startsWith('return_update_notices:')) {
        return ctx.hasPerm('returns', 'edit') || ctx.hasPerm('returns', 'view');
      }
      return ctx.isAdmin;
    }
    case 'shiftRegistrations':
      return ctx.hasPerm('schedule', 'manage') || (ctx.hasPerm('schedule', 'view') && row.staffUid === ctx.uid);
    case 'workSchedules':
      return ctx.hasPerm('schedule', 'edit');
    case 'attendanceLogs':
      return ctx.hasPerm('attendance', 'edit') || row.staffUid === ctx.uid;
    case 'operationalPlans':
      return ctx.hasPerm('plans', 'edit');
    case 'barcodeBatches':
      return ctx.hasPerm('barcode', 'edit');
    case 'returnCases':
      return ctx.hasPerm('returns', 'edit') || ctx.hasPerm('returns', 'view');
    case 'promotions':
      return ctx.hasPerm('promotions', 'edit');
    case 'expiryItems':
      return ctx.hasPerm('expiry', 'edit');
    case 'trainingSops':
      return ctx.hasPerm('training', 'edit') || ctx.hasPerm('training', 'view');
    case 'customerFeedbackTrackers':
      return ctx.hasPerm('feedback', 'manage') || row.staffUid === ctx.uid;
    case 'customerFeedbacks':
      return ctx.hasPerm('feedback', 'manage') || row.staffUid === ctx.uid;
    case 'catalogProducts':
    case 'supplierPolicies':
      return ctx.hasPerm('warehouse', 'edit');
  }
}

function canDeleteRow(ctx: ServerCallerContext, table: SyncTableKey): boolean {
  if (!ctx.isActiveMember) return false;
  switch (table) {
    case 'users':
    case 'emailInvites':
    case 'workspaceSettings':
      return ctx.isAdmin || ctx.hasPerm('rbac', 'manage');
    case 'staffDirectory':
      return ctx.isAdmin || ctx.hasPerm('rbac', 'manage') || ctx.hasPerm('staff', 'manage');
    case 'shiftRegistrations':
      return ctx.hasPerm('schedule', 'view');
    case 'workSchedules':
      return ctx.hasPerm('schedule', 'manage');
    case 'attendanceLogs':
      return ctx.hasPerm('attendance', 'manage');
    case 'operationalPlans':
      return ctx.hasPerm('plans', 'manage');
    case 'barcodeBatches':
      return ctx.hasPerm('barcode', 'manage');
    case 'returnCases':
      return ctx.hasPerm('returns', 'manage');
    case 'promotions':
      return ctx.hasPerm('promotions', 'manage');
    case 'expiryItems':
      return ctx.hasPerm('expiry', 'manage');
    case 'trainingSops':
      return ctx.hasPerm('training', 'manage');
    case 'customerFeedbackTrackers':
    case 'customerFeedbacks':
      return ctx.hasPerm('feedback', 'manage');
    case 'catalogProducts':
    case 'supplierPolicies':
      return ctx.hasPerm('warehouse', 'manage');
  }
}

async function fetchVisibleTableRows(
  ctx: ServerCallerContext,
  table: SyncTableKey
): Promise<Record<string, unknown>[]> {
  if (!canReadTable(ctx, table)) return [];
  const tbl = getDrizzleTable(table);
  const rows = (await db.select().from(tbl)) as Record<string, unknown>[];
  return rows.filter((r) => isRowReadableByCaller(ctx, table, r));
}

export async function getSyncManifest(
  ctx: ServerCallerContext
): Promise<Record<SyncTableKey, TableManifestItem>> {
  try {
    const entries = await Promise.all(
      SYNC_TABLE_KEYS.map(async (key) => {
        const visibleRows = await fetchVisibleTableRows(ctx, key);
        let latestMs = 0;
        const sigs: ClientRowSignature[] = visibleRows.map((row) => {
          const id = String(key === 'users' ? row.uid : row.id);
          const updatedAt = row.updatedAt;
          const ms =
            updatedAt instanceof Date
              ? updatedAt.getTime()
              : typeof updatedAt === 'string'
                ? Date.parse(updatedAt) || 0
                : 0;
          if (ms > latestMs) latestMs = ms;
          const rowHash =
            typeof row.rowHash === 'string' && row.rowHash
              ? row.rowHash
              : hashNormalizedRecord(key, row).rowHash;
          return { id, rowHash };
        });

        return [
          key,
          {
            count: sigs.length,
            fingerprint: computeCollectionFingerprint(sigs),
            latestMs,
          },
        ] as const;
      })
    );

    return Object.fromEntries(entries) as Record<SyncTableKey, TableManifestItem>;
  } catch (error) {
    console.error('Database query failed in getSyncManifest:', error);
    throw new Error('Không thể tải bảng tóm tắt đồng bộ dữ liệu.', { cause: error });
  }
}

export async function computeSyncDiff(
  ctx: ServerCallerContext,
  clientTables: Partial<Record<SyncTableKey, ClientRowSignature[]>>
): Promise<Partial<Record<SyncTableKey, TableDiffResult>>> {
  try {
    const out: Partial<Record<SyncTableKey, TableDiffResult>> = {};
    const requestedKeys = Object.keys(clientTables).filter((k): k is SyncTableKey =>
      (SYNC_TABLE_KEYS as readonly string[]).includes(k)
    );

    await Promise.all(
      requestedKeys.map(async (key) => {
        if (!canReadTable(ctx, key)) return;
        const clientList = Array.isArray(clientTables[key]) ? clientTables[key]! : [];
        const clientMap = new Map<string, string>();
        for (const item of clientList) {
          if (item && typeof item.id === 'string' && typeof item.rowHash === 'string') {
            clientMap.set(item.id, item.rowHash);
          }
        }

        const serverRows = await fetchVisibleTableRows(ctx, key);
        const serverMap = new Map<string, { row: Record<string, unknown>; rowHash: string; updatedMs: number }>();

        for (const row of serverRows) {
          const id = String(key === 'users' ? row.uid : row.id);
          const rowHash =
            typeof row.rowHash === 'string' && row.rowHash
              ? row.rowHash
              : hashNormalizedRecord(key, row).rowHash;
          const updatedMs =
            row.updatedAt instanceof Date
              ? row.updatedAt.getTime()
              : typeof row.updatedAt === 'string'
                ? Date.parse(row.updatedAt) || 0
                : 0;
          serverMap.set(id, { row, rowHash, updatedMs });
        }

        const missingOnServerIds: string[] = [];
        const mismatchedRows: TableDiffResult['mismatchedRows'] = [];
        const pullRows: Record<string, unknown>[] = [];

        for (const [id, clientHash] of clientMap.entries()) {
          const serverItem = serverMap.get(id);
          if (!serverItem) {
            missingOnServerIds.push(id);
          } else if (serverItem.rowHash !== clientHash) {
            mismatchedRows.push({
              id,
              serverRow: rowToClientJson(key, serverItem.row),
              serverUpdatedMs: serverItem.updatedMs,
            });
          }
        }

        for (const [id, serverItem] of serverMap.entries()) {
          if (!clientMap.has(id)) {
            pullRows.push(rowToClientJson(key, serverItem.row));
          }
        }

        out[key] = {
          missingOnServerIds,
          pullRows,
          mismatchedRows,
        };
      })
    );

    return out;
  } catch (error) {
    console.error('Database query failed in computeSyncDiff:', error);
    throw new Error('Không thể so sánh sai khác dữ liệu đồng bộ.', { cause: error });
  }
}

async function upsertBatchForTable(
  ctx: ServerCallerContext,
  table: SyncTableKey,
  rows: Record<string, unknown>[]
): Promise<{ synced: Record<string, string>; skipped: number }> {
  const synced: Record<string, string> = {};
  let skipped = 0;

  const prepared: Array<{ id: string; norm: Record<string, unknown>; rowHash: string }> = [];

  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') {
      skipped += 1;
      continue;
    }
    const { normalized, rowHash } = hashNormalizedRecord(table, raw);
    const id = String(table === 'users' ? normalized.uid : normalized.id);
    if (!id) {
      skipped += 1;
      continue;
    }

    if (!canWriteRow(ctx, table, normalized)) {
      skipped += 1;
      continue;
    }

    // Protect privileged fields on self-update for non-admin/non-rbac-manage callers
    if (table === 'users' && !ctx.isAdmin && !ctx.hasPerm('rbac', 'manage')) {
      const existing = await db
        .select()
        .from(users)
        .where(eq(users.uid, id))
        .limit(1);
      if (existing[0]) {
        normalized.role = existing[0].role;
        normalized.isActive = existing[0].isActive;
        normalized.permissions = existing[0].permissions;
        normalized.adminUids = existing[0].adminUids;
      }
    }

    if (
      table === 'workspaceSettings' &&
      id === 'workspace_meta:main' &&
      !ctx.isBootstrappedAdmin
    ) {
      const existing = await db
        .select()
        .from(workspaceSettings)
        .where(eq(workspaceSettings.id, 'workspace_meta:main'))
        .limit(1);
      const prevPayload = (existing[0]?.payload || {}) as Record<string, unknown>;
      const nextPayload = (normalized.payload || {}) as Record<string, unknown>;
      if (prevPayload.rootAdminEmail) {
        nextPayload.rootAdminEmail = prevPayload.rootAdminEmail;
      }
      normalized.payload = nextPayload;
    }

    const finalHash = hashNormalizedRecord(table, normalized).rowHash;
    prepared.push({ id, norm: normalized, rowHash: finalHash || rowHash });
  }

  if (prepared.length === 0) {
    return { synced, skipped };
  }

  const now = new Date();
  const chunkSize = 150;

  await db.transaction(async (tx) => {
    for (let i = 0; i < prepared.length; i += chunkSize) {
      const chunk = prepared.slice(i, i + chunkSize);

      switch (table) {
        case 'users': {
          for (const item of chunk) {
            const n = item.norm;
            await tx
              .insert(users)
              .values({
                uid: String(n.uid),
                email: String(n.email),
                displayName: String(n.displayName),
                department: String(n.department),
                position: String(n.position),
                role: String(n.role),
                isActive: Boolean(n.isActive),
                permissions: n.permissions as Record<string, string>,
                adminUids: n.adminUids as string[],
                phoneNumber: String(n.phoneNumber),
                avatarUrl: String(n.avatarUrl),
                syncEmail: String(n.syncEmail),
                employeeCode: String(n.employeeCode),
                birthDate: String(n.birthDate),
                gender: String(n.gender),
                address: String(n.address),
                idNumber: String(n.idNumber),
                joinDate: String(n.joinDate),
                employmentType: String(n.employmentType),
                workStatus: String(n.workStatus),
                emergencyContactName: String(n.emergencyContactName),
                emergencyContactPhone: String(n.emergencyContactPhone),
                hrNotes: String(n.hrNotes),
                createdBy: String(n.createdBy),
                rowHash: item.rowHash,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: users.uid,
                set: {
                  email: sql`excluded.email`,
                  displayName: sql`excluded.display_name`,
                  department: sql`excluded.department`,
                  position: sql`excluded.position`,
                  role: sql`excluded.role`,
                  isActive: sql`excluded.is_active`,
                  permissions: sql`excluded.permissions`,
                  adminUids: sql`excluded.admin_uids`,
                  phoneNumber: sql`excluded.phone_number`,
                  avatarUrl: sql`excluded.avatar_url`,
                  syncEmail: sql`excluded.sync_email`,
                  employeeCode: sql`excluded.employee_code`,
                  birthDate: sql`excluded.birth_date`,
                  gender: sql`excluded.gender`,
                  address: sql`excluded.address`,
                  idNumber: sql`excluded.id_number`,
                  joinDate: sql`excluded.join_date`,
                  employmentType: sql`excluded.employment_type`,
                  workStatus: sql`excluded.work_status`,
                  emergencyContactName: sql`excluded.emergency_contact_name`,
                  emergencyContactPhone: sql`excluded.emergency_contact_phone`,
                  hrNotes: sql`excluded.hr_notes`,
                  rowHash: sql`excluded.row_hash`,
                  updatedAt: now,
                },
              });
            synced[item.id] = item.rowHash;
          }
          break;
        }

        case 'emailInvites': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            email: String(n.email),
            displayName: String(n.displayName),
            department: String(n.department),
            position: String(n.position),
            role: String(n.role),
            isActive: Boolean(n.isActive),
            permissions: n.permissions as Record<string, string>,
            adminUids: n.adminUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(emailInvites)
            .values(vals)
            .onConflictDoUpdate({
              target: emailInvites.id,
              set: {
                email: sql`excluded.email`,
                displayName: sql`excluded.display_name`,
                department: sql`excluded.department`,
                position: sql`excluded.position`,
                role: sql`excluded.role`,
                isActive: sql`excluded.is_active`,
                permissions: sql`excluded.permissions`,
                adminUids: sql`excluded.admin_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'staffDirectory': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            uid: String(n.uid),
            displayName: String(n.displayName),
            department: String(n.department),
            position: String(n.position),
            role: String(n.role),
            isActive: Boolean(n.isActive),
            memberUids: n.memberUids as string[],
            avatarUrl: String(n.avatarUrl),
            employeeCode: String(n.employeeCode),
            employmentType: String(n.employmentType),
            joinDate: String(n.joinDate),
            workStatus: String(n.workStatus),
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(staffDirectory)
            .values(vals)
            .onConflictDoUpdate({
              target: staffDirectory.id,
              set: {
                displayName: sql`excluded.display_name`,
                department: sql`excluded.department`,
                position: sql`excluded.position`,
                role: sql`excluded.role`,
                isActive: sql`excluded.is_active`,
                memberUids: sql`excluded.member_uids`,
                avatarUrl: sql`excluded.avatar_url`,
                employeeCode: sql`excluded.employee_code`,
                employmentType: sql`excluded.employment_type`,
                joinDate: sql`excluded.join_date`,
                workStatus: sql`excluded.work_status`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'workspaceSettings': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            category: String(n.category),
            payload: n.payload as Record<string, unknown>,
            updatedBy: String(n.updatedBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(workspaceSettings)
            .values(vals)
            .onConflictDoUpdate({
              target: workspaceSettings.id,
              set: {
                category: sql`excluded.category`,
                payload: sql`excluded.payload`,
                updatedBy: sql`excluded.updated_by`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'shiftRegistrations': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            department: String(n.department),
            date: String(n.date),
            shiftType: String(n.shiftType),
            note: String(n.note),
            status: String(n.status),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(shiftRegistrations)
            .values(vals)
            .onConflictDoUpdate({
              target: shiftRegistrations.id,
              set: {
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                department: sql`excluded.department`,
                date: sql`excluded.date`,
                shiftType: sql`excluded.shift_type`,
                note: sql`excluded.note`,
                status: sql`excluded.status`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'workSchedules': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            department: String(n.department),
            date: String(n.date),
            shiftType: String(n.shiftType),
            startTime: String(n.startTime),
            endTime: String(n.endTime),
            isPublished: Boolean(n.isPublished),
            sourceRegId: String(n.sourceRegId),
            note: String(n.note),
            isTrucDam: Boolean(n.isTrucDam),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(workSchedules)
            .values(vals)
            .onConflictDoUpdate({
              target: workSchedules.id,
              set: {
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                department: sql`excluded.department`,
                date: sql`excluded.date`,
                shiftType: sql`excluded.shift_type`,
                startTime: sql`excluded.start_time`,
                endTime: sql`excluded.end_time`,
                isPublished: sql`excluded.is_published`,
                sourceRegId: sql`excluded.source_reg_id`,
                note: sql`excluded.note`,
                isTrucDam: sql`excluded.is_truc_dam`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'attendanceLogs': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            scheduleId: String(n.scheduleId),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            department: String(n.department),
            date: String(n.date),
            shiftType: String(n.shiftType),
            scheduledStart: String(n.scheduledStart),
            scheduledEnd: String(n.scheduledEnd),
            checkInTime: String(n.checkInTime),
            checkOutTime: String(n.checkOutTime),
            workedMinutes: Number(n.workedMinutes),
            status: String(n.status),
            note: String(n.note),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(attendanceLogs)
            .values(vals)
            .onConflictDoUpdate({
              target: attendanceLogs.id,
              set: {
                scheduleId: sql`excluded.schedule_id`,
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                department: sql`excluded.department`,
                date: sql`excluded.date`,
                shiftType: sql`excluded.shift_type`,
                scheduledStart: sql`excluded.scheduled_start`,
                scheduledEnd: sql`excluded.scheduled_end`,
                checkInTime: sql`excluded.check_in_time`,
                checkOutTime: sql`excluded.check_out_time`,
                workedMinutes: sql`excluded.worked_minutes`,
                status: sql`excluded.status`,
                note: sql`excluded.note`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'operationalPlans': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            title: String(n.title),
            category: String(n.category),
            department: String(n.department),
            assigneeUid: String(n.assigneeUid),
            assigneeName: String(n.assigneeName),
            startDate: String(n.startDate),
            dueDate: String(n.dueDate),
            priority: String(n.priority),
            progress: Number(n.progress),
            status: String(n.status),
            kpiTarget: String(n.kpiTarget),
            kpiActual: String(n.kpiActual),
            milestones: n.milestones as string[],
            notes: String(n.notes),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(operationalPlans)
            .values(vals)
            .onConflictDoUpdate({
              target: operationalPlans.id,
              set: {
                title: sql`excluded.title`,
                category: sql`excluded.category`,
                department: sql`excluded.department`,
                assigneeUid: sql`excluded.assignee_uid`,
                assigneeName: sql`excluded.assignee_name`,
                startDate: sql`excluded.start_date`,
                dueDate: sql`excluded.due_date`,
                priority: sql`excluded.priority`,
                progress: sql`excluded.progress`,
                status: sql`excluded.status`,
                kpiTarget: sql`excluded.kpi_target`,
                kpiActual: sql`excluded.kpi_actual`,
                milestones: sql`excluded.milestones`,
                notes: sql`excluded.notes`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'barcodeBatches': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            batchCode: String(n.batchCode),
            productCode: String(n.productCode),
            barcode: String(n.barcode),
            barcodeFormat: String(n.barcodeFormat),
            productName: String(n.productName),
            category: String(n.category),
            unit: String(n.unit),
            quantity: Number(n.quantity),
            mfgDate: String(n.mfgDate),
            expDate: String(n.expDate),
            supplierName: String(n.supplierName),
            scanCount: Number(n.scanCount),
            notes: String(n.notes),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(barcodeBatches)
            .values(vals)
            .onConflictDoUpdate({
              target: barcodeBatches.id,
              set: {
                batchCode: sql`excluded.batch_code`,
                productCode: sql`excluded.product_code`,
                barcode: sql`excluded.barcode`,
                barcodeFormat: sql`excluded.barcode_format`,
                productName: sql`excluded.product_name`,
                category: sql`excluded.category`,
                unit: sql`excluded.unit`,
                quantity: sql`excluded.quantity`,
                mfgDate: sql`excluded.mfg_date`,
                expDate: sql`excluded.exp_date`,
                supplierName: sql`excluded.supplier_name`,
                scanCount: sql`excluded.scan_count`,
                notes: sql`excluded.notes`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'returnCases': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            supplierName: String(n.supplierName),
            productContent: String(n.productContent),
            returnPolicyDetail: String(n.returnPolicyDetail),
            status: String(n.status),
            reportDate: String(n.reportDate),
            processingTime: String(n.processingTime),
            notes: String(n.notes),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(returnCases)
            .values(vals)
            .onConflictDoUpdate({
              target: returnCases.id,
              set: {
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                supplierName: sql`excluded.supplier_name`,
                productContent: sql`excluded.product_content`,
                returnPolicyDetail: sql`excluded.return_policy_detail`,
                status: sql`excluded.status`,
                reportDate: sql`excluded.report_date`,
                processingTime: sql`excluded.processing_time`,
                notes: sql`excluded.notes`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'promotions': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            stt: Number(n.stt),
            assigneeUid: String(n.assigneeUid),
            assigneeName: String(n.assigneeName),
            campaignName: String(n.campaignName),
            startDate: String(n.startDate),
            endDate: String(n.endDate),
            productCode: String(n.productCode),
            barcode: String(n.barcode),
            productName: String(n.productName),
            unit: String(n.unit),
            expiryDate: String(n.expiryDate),
            proposedQty: Number(n.proposedQty),
            actualQty: Number(n.actualQty),
            discountPercent: Number(n.discountPercent),
            sellingPrice: Number(n.sellingPrice),
            promoPrice: Number(n.promoPrice),
            notes: String(n.notes),
            isParallelPromo: Boolean(n.isParallelPromo),
            status: String(n.status),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(promotions)
            .values(vals)
            .onConflictDoUpdate({
              target: promotions.id,
              set: {
                stt: sql`excluded.stt`,
                assigneeUid: sql`excluded.assignee_uid`,
                assigneeName: sql`excluded.assignee_name`,
                campaignName: sql`excluded.campaign_name`,
                startDate: sql`excluded.start_date`,
                endDate: sql`excluded.end_date`,
                productCode: sql`excluded.product_code`,
                barcode: sql`excluded.barcode`,
                productName: sql`excluded.product_name`,
                unit: sql`excluded.unit`,
                expiryDate: sql`excluded.expiry_date`,
                proposedQty: sql`excluded.proposed_qty`,
                actualQty: sql`excluded.actual_qty`,
                discountPercent: sql`excluded.discount_percent`,
                sellingPrice: sql`excluded.selling_price`,
                promoPrice: sql`excluded.promo_price`,
                notes: sql`excluded.notes`,
                isParallelPromo: sql`excluded.is_parallel_promo`,
                status: sql`excluded.status`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'expiryItems': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            stt: Number(n.stt),
            systemSupplierName: String(n.systemSupplierName),
            productCode: String(n.productCode),
            barcode: String(n.barcode),
            productName: String(n.productName),
            category: String(n.category),
            batchCode: String(n.batchCode),
            unit: String(n.unit),
            quantity: Number(n.quantity),
            mfgDate: String(n.mfgDate),
            expiryDate: String(n.expiryDate),
            supplierName: String(n.supplierName),
            returnPolicy: String(n.returnPolicy),
            returnStatus: String(n.returnStatus),
            notes: String(n.notes),
            assigneeName: String(n.assigneeName),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(expiryItems)
            .values(vals)
            .onConflictDoUpdate({
              target: expiryItems.id,
              set: {
                stt: sql`excluded.stt`,
                systemSupplierName: sql`excluded.system_supplier_name`,
                productCode: sql`excluded.product_code`,
                barcode: sql`excluded.barcode`,
                productName: sql`excluded.product_name`,
                category: sql`excluded.category`,
                batchCode: sql`excluded.batch_code`,
                unit: sql`excluded.unit`,
                quantity: sql`excluded.quantity`,
                mfgDate: sql`excluded.mfg_date`,
                expiryDate: sql`excluded.expiry_date`,
                supplierName: sql`excluded.supplier_name`,
                returnPolicy: sql`excluded.return_policy`,
                returnStatus: sql`excluded.return_status`,
                notes: sql`excluded.notes`,
                assigneeName: sql`excluded.assignee_name`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'trainingSops': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            title: String(n.title),
            category: String(n.category),
            targetRole: String(n.targetRole),
            summary: String(n.summary),
            steps: n.steps as string[],
            keyNotes: String(n.keyNotes),
            referenceUrl: String(n.referenceUrl),
            acknowledgedUids: n.acknowledgedUids as string[],
            isPublished: Boolean(n.isPublished),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(trainingSops)
            .values(vals)
            .onConflictDoUpdate({
              target: trainingSops.id,
              set: {
                title: sql`excluded.title`,
                category: sql`excluded.category`,
                targetRole: sql`excluded.target_role`,
                summary: sql`excluded.summary`,
                steps: sql`excluded.steps`,
                keyNotes: sql`excluded.key_notes`,
                referenceUrl: sql`excluded.reference_url`,
                acknowledgedUids: sql`excluded.acknowledged_uids`,
                isPublished: sql`excluded.is_published`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'customerFeedbackTrackers': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            department: String(n.department),
            position: String(n.position),
            submittedDate: String(n.submittedDate),
            submittedCount: Number(n.submittedCount),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(customerFeedbackTrackers)
            .values(vals)
            .onConflictDoUpdate({
              target: customerFeedbackTrackers.id,
              set: {
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                department: sql`excluded.department`,
                position: sql`excluded.position`,
                submittedDate: sql`excluded.submitted_date`,
                submittedCount: sql`excluded.submitted_count`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'customerFeedbacks': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            trackerId: String(n.trackerId),
            staffUid: String(n.staffUid),
            staffName: String(n.staffName),
            department: String(n.department),
            position: String(n.position),
            submittedDate: String(n.submittedDate),
            slotIndex: Number(n.slotIndex),
            category: String(n.category),
            productName: String(n.productName),
            content: String(n.content),
            imageDataUrl: String(n.imageDataUrl),
            status: String(n.status),
            managerNote: String(n.managerNote),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(customerFeedbacks)
            .values(vals)
            .onConflictDoUpdate({
              target: customerFeedbacks.id,
              set: {
                trackerId: sql`excluded.tracker_id`,
                staffUid: sql`excluded.staff_uid`,
                staffName: sql`excluded.staff_name`,
                department: sql`excluded.department`,
                position: sql`excluded.position`,
                submittedDate: sql`excluded.submitted_date`,
                slotIndex: sql`excluded.slot_index`,
                category: sql`excluded.category`,
                productName: sql`excluded.product_name`,
                content: sql`excluded.content`,
                imageDataUrl: sql`excluded.image_data_url`,
                status: sql`excluded.status`,
                managerNote: sql`excluded.manager_note`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'catalogProducts': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            stt: Number(n.stt),
            productCode: String(n.productCode),
            barcode: String(n.barcode),
            productName: String(n.productName),
            unit: String(n.unit),
            sellingPrice: Number(n.sellingPrice),
            supplierName: String(n.supplierName),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(catalogProducts)
            .values(vals)
            .onConflictDoUpdate({
              target: catalogProducts.id,
              set: {
                stt: sql`excluded.stt`,
                productCode: sql`excluded.product_code`,
                barcode: sql`excluded.barcode`,
                productName: sql`excluded.product_name`,
                unit: sql`excluded.unit`,
                sellingPrice: sql`excluded.selling_price`,
                supplierName: sql`excluded.supplier_name`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }

        case 'supplierPolicies': {
          const vals = chunk.map(({ norm: n, rowHash }) => ({
            id: String(n.id),
            stt: Number(n.stt),
            category: String(n.category),
            supplierName: String(n.supplierName),
            systemSupplierName: String(n.systemSupplierName),
            productName: String(n.productName),
            returnPolicy: String(n.returnPolicy),
            memberUids: n.memberUids as string[],
            createdBy: String(n.createdBy),
            rowHash,
            updatedAt: now,
          }));
          await tx
            .insert(supplierPolicies)
            .values(vals)
            .onConflictDoUpdate({
              target: supplierPolicies.id,
              set: {
                stt: sql`excluded.stt`,
                category: sql`excluded.category`,
                supplierName: sql`excluded.supplier_name`,
                systemSupplierName: sql`excluded.system_supplier_name`,
                productName: sql`excluded.product_name`,
                returnPolicy: sql`excluded.return_policy`,
                memberUids: sql`excluded.member_uids`,
                rowHash: sql`excluded.row_hash`,
                updatedAt: now,
              },
            });
          chunk.forEach((c) => {
            synced[c.id] = c.rowHash;
          });
          break;
        }
      }
    }
  });

  return { synced, skipped };
}

export async function applySyncPush(
  ctx: ServerCallerContext,
  payload: SyncPushPayload
): Promise<{
  synced: Partial<Record<SyncTableKey, Record<string, string>>>;
  deleted: Partial<Record<SyncTableKey, string[]>>;
  skipped: number;
}> {
  try {
    const synced: Partial<Record<SyncTableKey, Record<string, string>>> = {};
    const deleted: Partial<Record<SyncTableKey, string[]>> = {};
    let skipped = 0;

    if (payload.upserts && typeof payload.upserts === 'object') {
      for (const key of SYNC_TABLE_KEYS) {
        const list = payload.upserts[key];
        if (!Array.isArray(list) || list.length === 0) continue;
        const res = await upsertBatchForTable(ctx, key, list);
        if (Object.keys(res.synced).length > 0) {
          synced[key] = res.synced;
        }
        skipped += res.skipped;
      }
    }

    if (payload.deletes && typeof payload.deletes === 'object') {
      for (const key of SYNC_TABLE_KEYS) {
        const ids = payload.deletes[key];
        if (!Array.isArray(ids) || ids.length === 0) continue;
        const cleanIds = ids
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .slice(0, 1000);
        if (cleanIds.length === 0) continue;

        if (!canDeleteRow(ctx, key)) {
          skipped += cleanIds.length;
          continue;
        }

        // For shiftRegistrations, non-managers may only delete their own pending registrations
        let allowedIds = cleanIds;
        if (key === 'shiftRegistrations' && !ctx.hasPerm('schedule', 'manage')) {
          const ownedRows = await db
            .select({ id: shiftRegistrations.id, staffUid: shiftRegistrations.staffUid, status: shiftRegistrations.status })
            .from(shiftRegistrations)
            .where(inArray(shiftRegistrations.id, cleanIds));
          allowedIds = ownedRows
            .filter((r) => r.staffUid === ctx.uid && r.status === 'pending')
            .map((r) => r.id);
        }

        if (allowedIds.length === 0) {
          skipped += cleanIds.length;
          continue;
        }

        const tbl = getDrizzleTable(key);
        const idCol = key === 'users' ? users.uid : (tbl as typeof catalogProducts).id;
        for (let i = 0; i < allowedIds.length; i += 250) {
          const slice = allowedIds.slice(i, i + 250);
          await db.delete(tbl).where(inArray(idCol, slice));
        }
        deleted[key] = allowedIds;
      }
    }

    return { synced, deleted, skipped };
  } catch (error) {
    console.error('Database query failed in applySyncPush:', error);
    throw new Error('Không thể ghi đồng bộ dữ liệu lên cơ sở dữ liệu.', { cause: error });
  }
}
