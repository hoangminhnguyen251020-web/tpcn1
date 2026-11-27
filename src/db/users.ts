import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { emailInvites, users, workspaceSettings } from './schema.ts';
import { computeRecordHash } from '../lib/syncHash.ts';
import { MODULE_PERM_KEYS, normalizeSyncRecord } from '../lib/syncNormalize.ts';

export type PermLevel = 'none' | 'view' | 'edit' | 'manage';
export type ModKey = (typeof MODULE_PERM_KEYS)[number];

const DEFAULT_ROOT_ADMIN_EMAIL = 'hoangminhnguyen251020@gmail.com';

const PERM_RANK: Record<PermLevel, number> = {
  none: 0,
  view: 1,
  edit: 2,
  manage: 3,
};

function makeFullPermissions(level: PermLevel): Record<string, string> {
  const map: Record<string, string> = {};
  for (const key of MODULE_PERM_KEYS) {
    map[key] = level;
  }
  return map;
}

export interface ServerCallerContext {
  uid: string;
  email: string;
  rootAdminEmail: string;
  isBootstrappedAdmin: boolean;
  isAdmin: boolean;
  isActiveMember: boolean;
  permissions: Record<string, string>;
  getPerm: (mod: ModKey) => PermLevel;
  hasPerm: (mod: ModKey, minLevel?: PermLevel) => boolean;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string
) {
  const cleanEmail = email.trim().toLowerCase();
  const fallbackName =
    (displayName || cleanEmail.split('@')[0] || 'Nhân sự').trim().slice(0, 100) || 'Nhân sự';

  try {
    const existingRows = await db
      .select()
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);

    const existing = existingRows[0];
    if (existing) {
      if (existing.email !== cleanEmail) {
        const updated = await db
          .update(users)
          .set({ email: cleanEmail, updatedAt: new Date() })
          .where(eq(users.uid, uid))
          .returning();
        return updated[0] || existing;
      }
      return existing;
    }

    const adminPerms = makeFullPermissions('none');
    const normalized = normalizeSyncRecord('users', {
      uid,
      email: cleanEmail,
      displayName: fallbackName,
      role: 'pending',
      isActive: false,
      permissions: adminPerms,
      adminUids: [],
      syncEmail: cleanEmail,
      createdBy: uid,
    });
    const rowHash = computeRecordHash(normalized);

    const result = await db
      .insert(users)
      .values({
        uid,
        email: cleanEmail,
        displayName: fallbackName,
        role: 'pending',
        isActive: false,
        permissions: adminPerms,
        adminUids: [],
        syncEmail: cleanEmail,
        createdBy: uid,
        rowHash,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: cleanEmail,
          updatedAt: new Date(),
        },
      })
      .returning();

    return result[0];
  } catch (error) {
    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Không thể đồng bộ thông tin tài khoản người dùng.', { cause: error });
  }
}

export async function resolveCallerContext(
  uid: string,
  email: string,
  displayName?: string
): Promise<ServerCallerContext> {
  const cleanEmail = email.trim().toLowerCase();

  try {
    const [metaRows, userRow] = await Promise.all([
      db
        .select()
        .from(workspaceSettings)
        .where(eq(workspaceSettings.id, 'workspace_meta:main'))
        .limit(1),
      getOrCreateUser(uid, cleanEmail, displayName),
    ]);

    const metaPayload = metaRows[0]?.payload as Record<string, unknown> | undefined;
    const rawRoot = typeof metaPayload?.rootAdminEmail === 'string'
      ? metaPayload.rootAdminEmail.trim().toLowerCase()
      : '';
    const rootAdminEmail = rawRoot || DEFAULT_ROOT_ADMIN_EMAIL;
    const isBootstrappedAdmin = cleanEmail === rootAdminEmail;

    let effectiveRole = userRow.role;
    let effectiveActive = userRow.isActive;
    let effectivePermissions = (userRow.permissions || {}) as Record<string, string>;

    if (isBootstrappedAdmin && (effectiveRole !== 'admin' || !effectiveActive)) {
      effectiveRole = 'admin';
      effectiveActive = true;
      effectivePermissions = makeFullPermissions('manage');
      const normalized = normalizeSyncRecord('users', {
        ...userRow,
        id: uid,
        uid,
        role: 'admin',
        isActive: true,
        permissions: effectivePermissions,
      });
      await db
        .update(users)
        .set({
          role: 'admin',
          isActive: true,
          permissions: effectivePermissions,
          rowHash: computeRecordHash(normalized),
          updatedAt: new Date(),
        })
        .where(eq(users.uid, uid));
    } else if (!effectiveActive || effectiveRole === 'pending') {
      const inviteRows = await db
        .select()
        .from(emailInvites)
        .where(eq(emailInvites.email, cleanEmail))
        .limit(1);
      const invite = inviteRows[0];
      if (invite && invite.isActive) {
        effectiveRole = invite.role;
        effectiveActive = true;
        effectivePermissions = (invite.permissions || {}) as Record<string, string>;
      }
    }

    const isAdmin = isBootstrappedAdmin || (effectiveActive && effectiveRole === 'admin');
    const isActiveMember = isAdmin || (effectiveActive && effectiveRole !== 'pending');

    const getPerm = (mod: ModKey): PermLevel => {
      if (isAdmin) return 'manage';
      if (!isActiveMember) return 'none';
      const val = effectivePermissions?.[mod] as PermLevel | undefined;
      if (!val && (mod === 'feedback' || mod === 'warehouse')) return 'view';
      return val && val in PERM_RANK ? val : 'none';
    };

    const hasPerm = (mod: ModKey, minLevel: PermLevel = 'view'): boolean => {
      return PERM_RANK[getPerm(mod)] >= PERM_RANK[minLevel];
    };

    return {
      uid,
      email: cleanEmail,
      rootAdminEmail,
      isBootstrappedAdmin,
      isAdmin,
      isActiveMember,
      permissions: effectivePermissions,
      getPerm,
      hasPerm,
    };
  } catch (error) {
    console.error('Database query failed in resolveCallerContext:', error);
    throw new Error('Không thể xác thực quyền truy cập cơ sở dữ liệu.', { cause: error });
  }
}
