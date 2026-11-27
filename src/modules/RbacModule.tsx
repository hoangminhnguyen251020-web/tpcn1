import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Edit3,
  Phone,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { UserAvatar } from '../components/UserAvatar';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  emailToInviteId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  clampStr,
  sanitizePermissions,
  sanitizeUidList,
} from '../lib/validation';
import {
  DEPARTMENTS,
  EmailInvite,
  MODULE_DEFINITIONS,
  PERMISSION_LEVEL_LABELS,
  PermissionLevel,
  PermissionsMap,
  UserAccount,
  getDefaultRolePermissions,
} from '../types';

interface RbacModuleProps {
  data: WorkspaceData;
}

const ROLE_LABELS: Record<UserAccount['role'], string> = {
  admin: 'Quản trị viên',
  manager: 'Quản lý vận hành',
  staff: 'Nhân viên',
  pending: 'Chờ duyệt',
};

export function RbacModule({ data }: RbacModuleProps) {
  const {
    firebaseUser,
    isAdmin,
    isBootstrappedAdmin,
    hasPerm,
    rootAdminEmail,
    workspaceAdminUids,
    workspaceMemberUids,
    syncMemberUidsAcrossCollections,
    transferRootAdmin,
  } = useAuth();

  const [showInviteModal, setShowInviteModal] = useState(false);
  const [editingAccount, setEditingAccount] = useState<UserAccount | null>(null);
  const [editingInvite, setEditingInvite] = useState<EmailInvite | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Transfer Root Admin modal state
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferTargetEmail, setTransferTargetEmail] = useState('');
  const [transferNextSelfRole, setTransferNextSelfRole] = useState<'admin' | 'manager' | 'staff'>('admin');
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);

  // Modal fields
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [department, setDepartment] = useState<string>(DEPARTMENTS[0]);
  const [position, setPosition] = useState('Nhân viên vận hành');
  const [role, setRole] = useState<'admin' | 'manager' | 'staff'>('staff');
  const [isActive, setIsActive] = useState(true);
  const [permissions, setPermissions] = useState<PermissionsMap>(
    getDefaultRolePermissions('staff')
  );

  const openNewInviteModal = () => {
    setModalError(null);
    setEditingAccount(null);
    setEditingInvite(null);
    setEmail('');
    setDisplayName('');
    setDepartment(DEPARTMENTS[0]);
    setPosition('Nhân viên vận hành');
    setRole('staff');
    setIsActive(true);
    setPermissions(getDefaultRolePermissions('staff'));
    setShowInviteModal(true);
  };

  const openEditInviteModal = (inv: EmailInvite) => {
    setModalError(null);
    setEditingAccount(null);
    setEditingInvite(inv);
    setEmail(inv.email);
    setDisplayName(inv.displayName);
    setDepartment(inv.department);
    setPosition(inv.position);
    setRole(inv.role);
    setIsActive(inv.isActive);
    setPermissions(sanitizePermissions(inv.permissions));
    setShowInviteModal(true);
  };

  const openEditAccountModal = (acc: UserAccount) => {
    setModalError(null);
    setEditingInvite(null);
    setEditingAccount(acc);
    setEmail(acc.email);
    setDisplayName(acc.displayName);
    setDepartment(acc.department || DEPARTMENTS[0]);
    setPosition(acc.position || 'Nhân viên vận hành');
    setRole(acc.role === 'pending' ? 'staff' : acc.role);
    setIsActive(acc.role === 'pending' ? true : acc.isActive);
    setPermissions(
      acc.role === 'pending'
        ? getDefaultRolePermissions('staff')
        : sanitizePermissions(acc.permissions)
    );
    setShowInviteModal(true);
  };

  const handleRolePresetChange = (nextRole: 'admin' | 'manager' | 'staff') => {
    setRole(nextRole);
    setPermissions(getDefaultRolePermissions(nextRole));
  };

  const activateMatchingAccountIfAny = async (
    targetEmailLower: string,
    targetName: string,
    targetDept: string,
    targetPos: string,
    targetRole: 'admin' | 'manager' | 'staff',
    targetActive: boolean,
    cleanPerms: PermissionsMap,
    adminUids: string[]
  ): Promise<boolean> => {
    const canActivate =
      isAdmin || (hasPerm('rbac', 'manage') && targetRole !== 'admin');
    if (!firebaseUser || !canActivate || !targetActive) return false;
    const matchedAcc = data.userAccounts.find(
      (u) => u.email.trim().toLowerCase() === targetEmailLower
    );
    if (!matchedAcc) return false;

    try {
      await updateDoc(doc(db, 'userAccounts', matchedAcc.id), {
        displayName: targetName,
        department: targetDept,
        position: targetPos,
        role: targetRole,
        isActive: true,
        permissions: cleanPerms,
        adminUids,
        updatedAt: serverTimestamp(),
      });

      const staffRef = doc(db, 'staffDirectory', matchedAcc.uid);
      const staffSnap = await getDoc(staffRef);
      const memberUidsList = sanitizeUidList(
        [matchedAcc.uid, ...workspaceMemberUids],
        50
      );
      if (staffSnap.exists()) {
        await updateDoc(staffRef, {
          displayName: targetName,
          department: targetDept,
          position: targetPos,
          role: targetRole,
          isActive: true,
          memberUids: memberUidsList,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(staffRef, {
          uid: matchedAcc.uid,
          displayName: targetName,
          department: targetDept,
          position: targetPos,
          role: targetRole,
          isActive: true,
          memberUids: memberUidsList,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (targetRole === 'admin' && isBootstrappedAdmin) {
        try {
          const adminRef = doc(db, 'admins', matchedAcc.uid);
          const adminSnap = await getDoc(adminRef);
          if (!adminSnap.exists()) {
            await setDoc(adminRef, {
              uid: matchedAcc.uid,
              grantedBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } catch {
          // Non-fatal
        }
      }

      await syncMemberUidsAcrossCollections([matchedAcc.uid]);
      return true;
    } catch {
      // Non-fatal: pending user will auto-activate via emailInvites on next login / recheck
      return false;
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setModalError(null);
    setSaving(true);

    const cleanPerms = sanitizePermissions(permissions);
    const adminUids = sanitizeUidList(
      [firebaseUser.uid, ...workspaceAdminUids],
      10
    );
    const cleanDisplayName = clampStr(displayName, 100);
    const cleanDepartment = clampStr(department, 80);
    const cleanPosition = clampStr(position, 80);

    try {
      if (!isAdmin && role === 'admin') {
        setModalError('Chỉ Quản trị viên mới có quyền cấp vai trò Quản trị viên.');
        setSaving(false);
        return;
      }

      if (editingAccount) {
        await updateDoc(doc(db, 'userAccounts', editingAccount.id), {
          displayName: cleanDisplayName,
          department: cleanDepartment,
          position: cleanPosition,
          role,
          isActive,
          permissions: cleanPerms,
          adminUids,
          updatedAt: serverTimestamp(),
        });

        const staffRef = doc(db, 'staffDirectory', editingAccount.uid);
        const staffSnap = await getDoc(staffRef);
        const memberUidsList = sanitizeUidList(
          [editingAccount.uid, ...workspaceMemberUids],
          50
        );
        if (staffSnap.exists()) {
          await updateDoc(staffRef, {
            displayName: cleanDisplayName,
            department: cleanDepartment,
            position: cleanPosition,
            role,
            isActive,
            memberUids: memberUidsList,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(staffRef, {
            uid: editingAccount.uid,
            displayName: cleanDisplayName,
            department: cleanDepartment,
            position: cleanPosition,
            role,
            isActive,
            memberUids: memberUidsList,
            createdBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        // If promoted to admin and caller is bootstrapped admin, set admin marker
        if (role === 'admin' && isActive) {
          try {
            const adminRef = doc(db, 'admins', editingAccount.uid);
            const adminSnap = await getDoc(adminRef);
            if (!adminSnap.exists()) {
              await setDoc(adminRef, {
                uid: editingAccount.uid,
                grantedBy: firebaseUser.uid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          } catch {
            // Only bootstrapped super-admin can grant admin marker
          }
        }

        if (isActive) {
          const synced = await syncMemberUidsAcrossCollections([editingAccount.uid]);
          setSyncMessage(
            `Đã cập nhật quyền cho ${cleanDisplayName} và đồng bộ ${synced} bản ghi dữ liệu.`
          );
        }
      } else if (editingInvite) {
        await updateDoc(doc(db, 'emailInvites', editingInvite.id), {
          displayName: cleanDisplayName,
          department: cleanDepartment,
          position: cleanPosition,
          role,
          isActive,
          permissions: cleanPerms,
          adminUids,
          updatedAt: serverTimestamp(),
        });
        const activated = await activateMatchingAccountIfAny(
          editingInvite.email.trim().toLowerCase(),
          cleanDisplayName,
          cleanDepartment,
          cleanPosition,
          role,
          isActive,
          cleanPerms,
          adminUids
        );
        setSyncMessage(
          activated
            ? `Đã cập nhật phân quyền và kích hoạt tài khoản ${editingInvite.email}.`
            : `Đã cập nhật phân quyền trước cho email ${editingInvite.email}.`
        );
      } else {
        const cleanEmail = clampStr(email.trim().toLowerCase(), 160);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          setModalError('Vui lòng nhập đúng định dạng địa chỉ Email Google.');
          setSaving(false);
          return;
        }
        const inviteId = emailToInviteId(cleanEmail);
        const inviteRef = doc(db, 'emailInvites', inviteId);
        const existingInviteSnap = await getDoc(inviteRef);

        if (existingInviteSnap.exists()) {
          await updateDoc(inviteRef, {
            displayName: cleanDisplayName,
            department: cleanDepartment,
            position: cleanPosition,
            role,
            isActive,
            permissions: cleanPerms,
            adminUids,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(inviteRef, {
            email: cleanEmail,
            displayName: cleanDisplayName,
            department: cleanDepartment,
            position: cleanPosition,
            role,
            isActive,
            permissions: cleanPerms,
            adminUids,
            createdBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        const activated = await activateMatchingAccountIfAny(
          cleanEmail,
          cleanDisplayName,
          cleanDepartment,
          cleanPosition,
          role,
          isActive,
          cleanPerms,
          adminUids
        );
        setSyncMessage(
          activated
            ? `Đã cấp quyền cho email ${cleanEmail} và kích hoạt tài khoản đang chờ duyệt.`
            : `Đã lưu phân quyền trước cho email ${cleanEmail}. Nhân sự có thể đăng nhập ngay bằng Email Google này.`
        );
      }

      setShowInviteModal(false);
    } catch (err) {
      console.error('RBAC save error:', err);
      setModalError(
        err instanceof Error
          ? err.message
          : 'Không thể lưu phân quyền. Vui lòng kiểm tra lại thông tin và thử lại.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteInvite = async (inv: EmailInvite) => {
    try {
      await deleteDoc(doc(db, 'emailInvites', inv.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `emailInvites/${inv.id}`);
    }
  };

  const handleSyncAll = async () => {
    setSaving(true);
    setSyncMessage(null);
    try {
      const activeUids = data.userAccounts
        .filter((u) => u.isActive && u.role !== 'pending')
        .map((u) => u.uid);
      const count = await syncMemberUidsAcrossCollections(activeUids);
      setSyncMessage(`Đã đồng bộ quyền xem dữ liệu cho ${count} bản ghi hiện có.`);
    } catch (err) {
      console.error('RBAC sync error:', err);
      setSyncMessage(
        err instanceof Error
          ? `Không thể đồng bộ quyền dữ liệu: ${err.message}`
          : 'Không thể đồng bộ quyền dữ liệu. Vui lòng thử lại.'
      );
    } finally {
      setSaving(false);
    }
  };

  const openTransferModal = (presetEmail = '') => {
    setTransferTargetEmail(presetEmail);
    setTransferNextSelfRole('admin');
    setTransferConfirmed(false);
    setTransferError(null);
    setShowTransferModal(true);
  };

  const handleTransferRootSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    const cleanEmail = transferTargetEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setTransferError('Vui lòng nhập đúng định dạng địa chỉ Email Google.');
      return;
    }
    if (cleanEmail === rootAdminEmail) {
      setTransferError('Email này hiện đã là Quản trị gốc.');
      return;
    }
    if (!transferConfirmed) {
      setTransferError('Vui lòng xác nhận đồng ý chuyển quyền Quản trị gốc.');
      return;
    }
    setTransferring(true);
    try {
      await transferRootAdmin(cleanEmail, transferNextSelfRole);
      setShowTransferModal(false);
      setSyncMessage(
        `Đã chuyển vai trò Quản trị gốc sang email ${cleanEmail}.`
      );
    } catch (err) {
      setTransferError(
        err instanceof Error
          ? err.message
          : 'Không thể chuyển vai trò Quản trị gốc. Vui lòng thử lại.'
      );
    } finally {
      setTransferring(false);
    }
  };

  const pendingUsers = data.userAccounts.filter(
    (u) => u.role === 'pending' || !u.isActive
  );
  const activeUsers = data.userAccounts.filter(
    (u) => u.role !== 'pending' && u.isActive
  );
  const candidateTransferEmails = Array.from(
    new Set(
      [
        ...data.userAccounts.map((u) => u.email.toLowerCase()),
        ...data.emailInvites.map((inv) => inv.email.toLowerCase()),
      ].filter((em) => em && em !== rootAdminEmail)
    )
  ).sort();

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-slate-900">
            Phân quyền truy cập theo tài khoản Email
          </h2>
          <p className="text-xs text-slate-500">
            Cấp quyền trước qua email Google hoặc phê duyệt nhân sự mới đăng nhập vào hệ thống
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isBootstrappedAdmin && (
            <button
              type="button"
              onClick={() => openTransferModal('')}
              disabled={saving || transferring}
              className="inline-flex items-center gap-2 rounded-lg border border-sky-700/20 bg-sky-50 px-3.5 py-2 text-sm font-medium text-sky-800 transition-colors duration-150 hover:bg-sky-100 whitespace-nowrap shrink-0"
            >
              <ArrowRightLeft className="h-4 w-4" />
              <span>Chuyển quản trị gốc</span>
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={handleSyncAll}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Đồng bộ quyền dữ liệu</span>
            </button>
          )}
          <button
            type="button"
            onClick={openNewInviteModal}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Thêm Email phân quyền</span>
          </button>
        </div>
      </div>

      {/* Current Root Admin Info Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-xs">
        <div className="flex items-center gap-2 text-slate-700">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
            <Shield className="h-4 w-4" />
          </div>
          <span>
            Email Quản trị gốc (Super Admin) hiện tại:{' '}
            <span className="font-mono font-semibold text-sky-800">{rootAdminEmail}</span>
          </span>
        </div>
        {isBootstrappedAdmin ? (
          <button
            type="button"
            onClick={() => openTransferModal('')}
            className="font-medium text-sky-700 hover:underline whitespace-nowrap"
          >
            Chuyển vai trò quản trị gốc sang mail khác →
          </button>
        ) : (
          <span className="text-slate-500">
            Chỉ Quản trị gốc hiện tại mới có thể chuyển giao vai trò này
          </span>
        )}
      </div>

      {syncMessage && (
        <div className="flex items-center justify-between rounded-xl border border-sky-200/80 bg-sky-50/80 px-4 py-2.5 text-sm text-sky-900">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-sky-700" />
            {syncMessage}
          </span>
          <button
            type="button"
            onClick={() => setSyncMessage(null)}
            className="rounded-lg p-1 text-sky-700 transition-colors hover:bg-sky-100 hover:text-sky-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Pending Users Alert Table */}
      {pendingUsers.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-amber-200/80 bg-white">
          <div className="border-b border-amber-200/70 bg-amber-50/60 px-5 py-3">
            <h3 className="text-sm font-semibold text-amber-900">
              Tài khoản đã đăng nhập đang chờ duyệt quyền ({pendingUsers.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {pendingUsers.map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatar name={u.displayName} avatarUrl={u.avatarUrl} size="sm" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-900">
                      {u.displayName}
                    </div>
                    <div className="truncate font-mono text-xs text-slate-500">{u.email}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openEditAccountModal(u)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  <span>Cấp quyền &amp; Kích hoạt</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active User Accounts */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="border-b border-slate-200/80 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Tài khoản đang hoạt động ({activeUsers.length})
          </h3>
        </div>
        {activeUsers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Chưa có tài khoản nào được kích hoạt ngoài quản trị viên.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Nhân sự &amp; Email</th>
                  <th className="px-4 py-3">Bộ phận / Chức vụ</th>
                  <th className="px-4 py-3">Vai trò</th>
                  <th className="px-4 py-3">Quyền phân hệ chính</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeUsers.map((acc) => {
                  const isSuper = acc.email.toLowerCase() === rootAdminEmail;
                  const enabledModules = MODULE_DEFINITIONS.filter(
                    (m) => acc.permissions?.[m.key] && acc.permissions[m.key] !== 'none'
                  ).length;
                  return (
                    <tr key={acc.id} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-3">
                          <UserAvatar
                            name={acc.displayName}
                            avatarUrl={acc.avatarUrl}
                            size="md"
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900">{acc.displayName}</div>
                            <div className="font-mono text-xs text-slate-500">{acc.email}</div>
                            {acc.phoneNumber && (
                              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                                <span className="inline-flex items-center gap-1 font-mono">
                                  <Phone className="h-3 w-3 text-slate-400" />
                                  {acc.phoneNumber}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{acc.department || '—'}</div>
                        <div className="text-slate-400">{acc.position || '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-800">
                        <span className="inline-flex items-center gap-1">
                          <Shield className="h-3.5 w-3.5 text-sky-700" />
                          {isSuper ? 'Quản trị gốc (Super Admin)' : ROLE_LABELS[acc.role]}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                        {enabledModules}/{MODULE_DEFINITIONS.length} phân hệ
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          {!isSuper ? (
                            <>
                              {isBootstrappedAdmin && (
                                <button
                                  type="button"
                                  onClick={() => openTransferModal(acc.email)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-700/20 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                                  title="Chuyển vai trò Quản trị gốc sang email này"
                                >
                                  <ArrowRightLeft className="h-3 w-3" />
                                  <span>Chuyển gốc</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditAccountModal(acc)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>Sửa quyền</span>
                              </button>
                            </>
                          ) : (
                            isBootstrappedAdmin && (
                              <button
                                type="button"
                                onClick={() => openTransferModal('')}
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-700/20 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                              >
                                <ArrowRightLeft className="h-3 w-3" />
                                <span>Chuyển quản trị gốc</span>
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pre-Authorized Email Invites */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="border-b border-slate-200/80 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Danh sách Email được cấp quyền trước ({data.emailInvites.length})
          </h3>
          <p className="text-xs text-slate-500">
            Khi nhân sự đăng nhập lần đầu bằng đúng Email Google này, hệ thống sẽ tự động gán đúng phân quyền đã thiết lập
          </p>
        </div>
        {data.emailInvites.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Chưa có Email nào trong danh sách cấp quyền trước.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Email Google</th>
                  <th className="px-4 py-3">Họ tên &amp; Bộ phận</th>
                  <th className="px-4 py-3">Vai trò</th>
                  <th className="px-4 py-3">Trạng thái</th>
                  <th className="px-4 py-3 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.emailInvites.map((inv) => (
                  <tr key={inv.id} className="transition-colors hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs text-slate-900">
                      {inv.email}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{inv.displayName}</div>
                      <div className="text-xs text-slate-500">
                        {inv.department} · {inv.position}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700">
                      {ROLE_LABELS[inv.role]}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {inv.isActive ? (
                        <span className="text-sky-700 font-medium">Đang hiệu lực</span>
                      ) : (
                        <span className="text-slate-400">Tạm khoá</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditInviteModal(inv)}
                          className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                          title="Chỉnh sửa phân quyền"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteInvite(inv)}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                          title="Xoá"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Invite / Edit User Permissions */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingAccount
                  ? `Phân quyền tài khoản: ${editingAccount.email}`
                  : editingInvite
                    ? `Sửa phân quyền Email: ${editingInvite.email}`
                    : 'Thêm Email nhân sự & Thiết lập phân quyền'}
              </h3>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-5 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Địa chỉ Email Google
                  </label>
                  <input
                    type="email"
                    required
                    disabled={Boolean(editingAccount || editingInvite)}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="nhanvien.tpcn@gmail.com"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Họ và tên nhân sự
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Nguyễn Văn A"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Bộ phận</label>
                  <select
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Chức vụ</label>
                  <input
                    type="text"
                    maxLength={80}
                    value={position}
                    onChange={(e) => setPosition(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Vai trò mẫu (áp dụng nhanh quyền chuẩn)
                  </label>
                  <select
                    value={role}
                    onChange={(e) =>
                      handleRolePresetChange(
                        e.target.value as 'admin' | 'manager' | 'staff'
                      )
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    <option value="staff">Nhân viên</option>
                    <option value="manager">Quản lý vận hành</option>
                    <option value="admin">Quản trị viên</option>
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={isActive}
                      onChange={(e) => setIsActive(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 accent-sky-700"
                    />
                    <span>Kích hoạt quyền truy cập hệ thống</span>
                  </label>
                </div>
              </div>

              {/* 9-Module Granular Permissions Matrix */}
              <div>
                <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Ma trận phân quyền từng chức năng
                </h4>
                <div className="divide-y divide-slate-200/80 overflow-hidden rounded-xl border border-slate-200/80">
                  {MODULE_DEFINITIONS.map((mod) => (
                    <div
                      key={mod.key}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <div>
                        <div className="text-sm font-medium text-slate-900">
                          {mod.label}
                        </div>
                        <div className="text-xs text-slate-500">{mod.description}</div>
                      </div>
                      <select
                        value={permissions[mod.key]}
                        onChange={(e) =>
                          setPermissions((prev) => ({
                            ...prev,
                            [mod.key]: e.target.value as PermissionLevel,
                          }))
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      >
                        {(Object.keys(PERMISSION_LEVEL_LABELS) as PermissionLevel[]).map(
                          (lvl) => (
                            <option key={lvl} value={lvl}>
                              {PERMISSION_LEVEL_LABELS[lvl]}
                            </option>
                          )
                        )}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {modalError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800"
                >
                  {saving ? 'Đang lưu...' : 'Lưu phân quyền'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal: Transfer Root Admin Role */}
      {showTransferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-sky-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Chuyển vai trò Quản trị gốc
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTransferModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleTransferRootSubmit} className="space-y-4 p-5">
              <div className="rounded-xl border border-amber-200/80 bg-amber-50/80 p-3 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <p>
                    Sau khi chuyển, địa chỉ Email mới sẽ giữ toàn quyền{' '}
                    <strong>Quản trị gốc (Super Admin)</strong>, có quyền bổ sung/thu hồi
                    Quản trị viên khác và chuyển quyền Quản trị gốc tiếp theo. Tài khoản hiện
                    tại (<span className="font-mono">{rootAdminEmail}</span>) sẽ không còn
                    vai trò Quản trị gốc.
                  </p>
                </div>
              </div>

              {candidateTransferEmails.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Chọn nhanh từ danh sách Email hiện có
                  </label>
                  <select
                    value={
                      candidateTransferEmails.includes(transferTargetEmail.trim().toLowerCase())
                        ? transferTargetEmail.trim().toLowerCase()
                        : ''
                    }
                    onChange={(e) => {
                      if (e.target.value) setTransferTargetEmail(e.target.value);
                    }}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-slate-800 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    <option value="">-- Chọn email trong hệ thống hoặc nhập bên dưới --</option>
                    {candidateTransferEmails.map((em) => (
                      <option key={em} value={em}>
                        {em}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Email Google nhận vai trò Quản trị gốc mới
                </label>
                <input
                  type="email"
                  required
                  maxLength={160}
                  value={transferTargetEmail}
                  onChange={(e) => setTransferTargetEmail(e.target.value)}
                  placeholder="quantrimoi@gmail.com"
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                />
                <p className="mt-1 text-xs text-slate-500">
                  Có thể nhập email đã có tài khoản hoặc một email Google mới (tài khoản mới sẽ tự động nhận vai trò Quản trị gốc ngay khi đăng nhập).
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Vai trò của tài khoản hiện tại sau khi bàn giao
                </label>
                <select
                  value={transferNextSelfRole}
                  onChange={(e) =>
                    setTransferNextSelfRole(
                      e.target.value as 'admin' | 'manager' | 'staff'
                    )
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  <option value="admin">Quản trị viên (giữ quyền quản lý hệ thống)</option>
                  <option value="manager">Quản lý vận hành</option>
                  <option value="staff">Nhân viên</option>
                </select>
              </div>

              <label className="flex items-start gap-2 rounded-xl bg-slate-50/90 p-3 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={transferConfirmed}
                  onChange={(e) => setTransferConfirmed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-sky-700"
                />
                <span>
                  Tôi xác nhận chuyển vai trò Quản trị gốc từ{' '}
                  <span className="font-mono font-semibold">{rootAdminEmail}</span> sang email
                  đã chọn.
                </span>
              </label>

              {transferError && (
                <p className="text-xs font-medium text-red-600">{transferError}</p>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowTransferModal(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={transferring}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-60"
                >
                  {transferring ? 'Đang chuyển quyền...' : 'Xác nhận chuyển Quản trị gốc'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
