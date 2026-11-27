import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  Mail,
  Phone,
  RotateCcw,
  Save,
  Search,
  Shield,
  User,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { UserAvatar } from '../components/UserAvatar';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import { db, emailToInviteId } from '../lib/firebase';
import {
  clampStr,
  formatVnDate,
  isValidOptDateStr,
  isValidPhoneNumber,
  sanitizeDateStr,
  sanitizePermissions,
  sanitizePhoneNumber,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import {
  DEPARTMENTS,
  GENDER_LABELS,
  StaffGender,
  UserAccount,
  getDefaultRolePermissions,
} from '../types';
import { ProfileModule } from './ProfileModule';

interface StaffManagementModuleProps {
  data: WorkspaceData;
  activeSubTab: 'personal' | 'directory';
  onSubTabChange: (tab: 'personal' | 'directory') => void;
}

interface CombinedStaffRecord {
  uid: string;
  displayName: string;
  avatarUrl: string;
  role: UserAccount['role'];
  isActive: boolean;
  hasPrivateAccess: boolean;
  email: string;
  phoneNumber: string;
  birthDate: string;
  gender: StaffGender;
}

const ROLE_LABELS: Record<UserAccount['role'], string> = {
  admin: 'Quản trị viên',
  manager: 'Quản lý vận hành',
  staff: 'Nhân viên',
  pending: 'Chờ duyệt',
};

export function StaffManagementModule({
  data,
  activeSubTab,
  onSubTabChange,
}: StaffManagementModuleProps) {
  const {
    firebaseUser,
    account,
    staffList,
    isAdmin,
    isBootstrappedAdmin,
    rootAdminEmail,
    workspaceAdminUids,
    workspaceMemberUids,
    hasPerm,
    updateUserProfile,
    syncMemberUidsAcrossCollections,
  } = useAuth();

  const canManageRbac = isAdmin || hasPerm('rbac', 'manage');

  // Directory filters
  const [searchQuery, setSearchQuery] = useState('');
  const [genderFilter, setGenderFilter] = useState<'all' | Exclude<StaffGender, ''>>('all');

  // Feedback banner
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Detail modal
  const [viewingStaff, setViewingStaff] = useState<CombinedStaffRecord | null>(null);

  // Edit Personal Info modal
  const [editingStaff, setEditingStaff] = useState<CombinedStaffRecord | null>(null);
  const [editForm, setEditForm] = useState({
    displayName: '',
    phoneNumber: '',
    birthDate: '',
    gender: '' as StaffGender,
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editModalError, setEditModalError] = useState<string | null>(null);

  // Add new staff (Email invite) modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'admin' | 'manager' | 'staff'>('staff');
  const [savingAdd, setSavingAdd] = useState(false);
  const [addModalError, setAddModalError] = useState<string | null>(null);

  const combinedStaff = useMemo<CombinedStaffRecord[]>(() => {
    const map = new Map<string, CombinedStaffRecord>();
    const currentUid = firebaseUser?.uid ?? '';

    const accountByUid = new Map<string, UserAccount>();
    for (const acc of data.userAccounts) {
      accountByUid.set(acc.uid, acc);
    }
    if (account && currentUid && !accountByUid.has(currentUid)) {
      accountByUid.set(currentUid, account);
    }

    // Seed from staffDirectory (visible to all active members)
    for (const s of staffList) {
      const acc = accountByUid.get(s.uid);
      const hasPrivate = isAdmin || (Boolean(currentUid) && s.uid === currentUid);
      map.set(s.uid, {
        uid: s.uid,
        displayName: acc?.displayName || s.displayName,
        avatarUrl: acc?.avatarUrl ?? s.avatarUrl ?? '',
        role: acc?.role || s.role,
        isActive: acc ? acc.isActive : s.isActive,
        hasPrivateAccess: hasPrivate,
        email: hasPrivate ? acc?.email ?? '' : '',
        phoneNumber: hasPrivate ? acc?.phoneNumber ?? '' : '',
        birthDate: hasPrivate ? acc?.birthDate ?? '' : '',
        gender: (hasPrivate ? acc?.gender ?? '' : '') as StaffGender,
      });
    }

    // Include any active accounts not yet in staffList (Admin view)
    for (const acc of accountByUid.values()) {
      if (acc.role === 'pending' && !acc.isActive) continue;
      if (map.has(acc.uid)) continue;
      const hasPrivate = isAdmin || (Boolean(currentUid) && acc.uid === currentUid);
      map.set(acc.uid, {
        uid: acc.uid,
        displayName: acc.displayName,
        avatarUrl: acc.avatarUrl ?? '',
        role: acc.role,
        isActive: acc.isActive,
        hasPrivateAccess: hasPrivate,
        email: hasPrivate ? acc.email ?? '' : '',
        phoneNumber: hasPrivate ? acc.phoneNumber ?? '' : '',
        birthDate: hasPrivate ? acc.birthDate ?? '' : '',
        gender: (hasPrivate ? acc.gender ?? '' : '') as StaffGender,
      });
    }

    return Array.from(map.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'vi')
    );
  }, [staffList, data.userAccounts, account, firebaseUser, isAdmin]);

  const unjoinedInvites = useMemo(() => {
    if (!canManageRbac) return [];
    const joinedEmails = new Set(
      data.userAccounts.map((u) => u.email.trim().toLowerCase())
    );
    return data.emailInvites.filter(
      (inv) => !joinedEmails.has(inv.email.trim().toLowerCase())
    );
  }, [canManageRbac, data.userAccounts, data.emailInvites]);

  const filteredStaff = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return combinedStaff.filter((s) => {
      if (genderFilter !== 'all' && s.gender !== genderFilter) return false;
      if (q) {
        const hay = [s.displayName, s.phoneNumber, s.email]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [combinedStaff, searchQuery, genderFilter]);

  const hasActiveFilters = searchQuery.trim() !== '' || genderFilter !== 'all';

  const openEditModal = (staff: CombinedStaffRecord) => {
    setNotice(null);
    setEditModalError(null);
    setEditingStaff(staff);
    setEditForm({
      displayName: staff.displayName,
      phoneNumber: staff.phoneNumber,
      birthDate: staff.birthDate,
      gender: staff.gender,
    });
  };

  const formatModalFirestoreError = (err: unknown, fallback: string): string => {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (
      code === 'permission-denied' ||
      rawMsg.includes('permission-denied') ||
      rawMsg.includes('Missing or insufficient permissions')
    ) {
      return 'Tài khoản hiện tại chưa được cấp quyền cập nhật trực tiếp hồ sơ này trên máy chủ.';
    }
    if (code === 'invalid-argument' || rawMsg.includes('invalid-argument')) {
      return 'Dữ liệu nhập vào chưa đúng định dạng hoặc vượt quá độ dài cho phép.';
    }
    if (code === 'unavailable' || rawMsg.includes('offline')) {
      return 'Mất kết nối máy chủ dữ liệu. Vui lòng kiểm tra mạng và thử lại.';
    }
    return rawMsg || fallback;
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !editingStaff) return;
    setEditModalError(null);

    const cleanName = clampStr(editForm.displayName, 100);
    if (!cleanName) {
      setEditModalError('Họ và tên nhân sự không được để trống.');
      return;
    }

    const cleanPhone = sanitizePhoneNumber(editForm.phoneNumber);
    if (!isValidPhoneNumber(cleanPhone)) {
      setEditModalError('Số điện thoại không hợp lệ (7–20 ký tự).');
      return;
    }

    if (!isValidOptDateStr(editForm.birthDate)) {
      setEditModalError('Ngày sinh chưa đúng định dạng ngày hợp lệ.');
      return;
    }

    const cleanBirthDate = sanitizeDateStr(editForm.birthDate, '');
    const isEditingSelf = editingStaff.uid === firebaseUser.uid;

    setSavingEdit(true);
    try {
      if (isEditingSelf && account) {
        await updateUserProfile({
          displayName: cleanName,
          avatarUrl: editingStaff.avatarUrl || account.avatarUrl || '',
          phoneNumber: cleanPhone,
          birthDate: cleanBirthDate,
          gender: editForm.gender,
        });
      } else if (isAdmin) {
        let canUpdateAccount = data.userAccounts.some((u) => u.uid === editingStaff.uid);
        if (!canUpdateAccount) {
          try {
            const accSnap = await getDoc(doc(db, 'userAccounts', editingStaff.uid));
            canUpdateAccount = accSnap.exists();
          } catch {
            canUpdateAccount = false;
          }
        }

        if (canUpdateAccount) {
          await updateDoc(doc(db, 'userAccounts', editingStaff.uid), {
            displayName: cleanName,
            phoneNumber: cleanPhone,
            birthDate: cleanBirthDate,
            gender: editForm.gender,
            updatedAt: serverTimestamp(),
          });
        }

        const staffRef = doc(db, 'staffDirectory', editingStaff.uid);
        const staffSnap = await getDoc(staffRef);
        if (staffSnap.exists()) {
          await updateDoc(staffRef, {
            displayName: cleanName,
            updatedAt: serverTimestamp(),
          });
        } else {
          const staffRole: 'admin' | 'manager' | 'staff' =
            editingStaff.role === 'admin'
              ? 'admin'
              : editingStaff.role === 'manager'
                ? 'manager'
                : 'staff';
          await setDoc(staffRef, {
            uid: editingStaff.uid,
            displayName: cleanName,
            department: DEPARTMENTS[0],
            position: 'Nhân viên vận hành',
            role: staffRole,
            isActive: editingStaff.isActive,
            memberUids: sanitizeUidList([editingStaff.uid, ...workspaceMemberUids], 50),
            avatarUrl: editingStaff.avatarUrl || '',
            createdBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      setEditingStaff(null);
      setNotice({
        type: 'success',
        text: `Đã cập nhật thông tin cá nhân cho ${cleanName}.`,
      });
    } catch (err) {
      console.error('Failed to save staff edit:', err);
      setEditModalError(formatModalFirestoreError(err, 'Không thể lưu thông tin nhân sự.'));
    } finally {
      setSavingEdit(false);
    }
  };

  const handleAddStaffInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !canManageRbac) return;
    setAddModalError(null);

    const cleanEmail = clampStr(newStaffEmail, 160).toLowerCase();
    const cleanName = clampStr(newStaffName, 100);
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAddModalError('Vui lòng nhập đúng định dạng Email Google.');
      return;
    }
    if (!cleanName) {
      setAddModalError('Vui lòng nhập họ và tên nhân sự.');
      return;
    }
    if (!isAdmin && newStaffRole === 'admin') {
      setAddModalError('Chỉ Quản trị viên mới có quyền cấp vai trò Quản trị viên.');
      return;
    }

    setSavingAdd(true);
    try {
      const inviteId = emailToInviteId(cleanEmail);
      const inviteRef = doc(db, 'emailInvites', inviteId);
      const existingInviteSnap = await getDoc(inviteRef);
      const adminUids = sanitizeUidList([firebaseUser.uid, ...workspaceAdminUids], 10);
      const cleanPerms = sanitizePermissions(getDefaultRolePermissions(newStaffRole));

      if (existingInviteSnap.exists()) {
        await updateDoc(inviteRef, {
          displayName: cleanName,
          role: newStaffRole,
          isActive: true,
          permissions: cleanPerms,
          adminUids,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(inviteRef, {
          email: cleanEmail,
          displayName: cleanName,
          department: DEPARTMENTS[0],
          position: 'Nhân viên vận hành',
          role: newStaffRole,
          isActive: true,
          permissions: cleanPerms,
          adminUids,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      let activatedExisting = false;
      const matchedAcc = data.userAccounts.find(
        (u) => u.email.trim().toLowerCase() === cleanEmail
      );
      if (
        matchedAcc &&
        (isAdmin || (canManageRbac && newStaffRole !== 'admin'))
      ) {
        try {
          const nextAccAdminUids = sanitizeUidList(
            [...adminUids, ...(newStaffRole === 'admin' ? [matchedAcc.uid] : [])],
            10
          );
          await updateDoc(doc(db, 'userAccounts', matchedAcc.id), {
            displayName: cleanName,
            department: matchedAcc.department || DEPARTMENTS[0],
            position: matchedAcc.position || 'Nhân viên vận hành',
            role: newStaffRole,
            isActive: true,
            permissions: cleanPerms,
            adminUids: nextAccAdminUids,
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
              displayName: cleanName,
              department: matchedAcc.department || DEPARTMENTS[0],
              position: matchedAcc.position || 'Nhân viên vận hành',
              role: newStaffRole,
              isActive: true,
              memberUids: memberUidsList,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(staffRef, {
              uid: matchedAcc.uid,
              displayName: cleanName,
              department: matchedAcc.department || DEPARTMENTS[0],
              position: matchedAcc.position || 'Nhân viên vận hành',
              role: newStaffRole,
              isActive: true,
              memberUids: memberUidsList,
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          if (newStaffRole === 'admin' && isBootstrappedAdmin) {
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
          activatedExisting = true;
        } catch {
          // Non-fatal: user will auto-activate via emailInvites on next login / recheck
        }
      }

      setShowAddModal(false);
      setNewStaffEmail('');
      setNewStaffName('');
      setNewStaffRole('staff');
      setNotice({
        type: 'success',
        text: activatedExisting
          ? `Đã cấp quyền và kích hoạt trực tiếp hồ sơ cho ${cleanName} (${cleanEmail}).`
          : `Đã thêm lời mời nhân sự ${cleanName} (${cleanEmail}). Khi đăng nhập Google lần đầu, hồ sơ sẽ tự động kích hoạt.`,
      });
    } catch (err) {
      console.error('Failed to add staff invite:', err);
      setAddModalError(formatModalFirestoreError(err, 'Không thể thêm lời mời nhân sự.'));
    } finally {
      setSavingAdd(false);
    }
  };

  const handleExportExcel = () => {
    const rows = filteredStaff.map((s, idx) => ({
      STT: idx + 1,
      'Họ và tên': s.displayName,
      'Số điện thoại': s.hasPrivateAccess ? s.phoneNumber || '—' : 'Bảo mật',
      'Ngày sinh': s.hasPrivateAccess ? (s.birthDate ? formatVnDate(s.birthDate) : '—') : 'Bảo mật',
      'Giới tính': s.hasPrivateAccess ? (s.gender ? GENDER_LABELS[s.gender] : '—') : 'Bảo mật',
      Gmail: s.hasPrivateAccess ? s.email || '—' : 'Bảo mật',
    }));

    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Nhan_su_TPCN');
    XLSX.writeFile(workbook, `Danh_sach_nhan_su_TPCN_${todayIsoDate()}.xlsx`);
  };

  return (
    <div className="space-y-5">
      {/* Top Sub-module Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200/80 bg-slate-100/90 p-1">
          <button
            type="button"
            onClick={() => onSubTabChange('personal')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all whitespace-nowrap shrink-0 ${
              activeSubTab === 'personal'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Thông tin cá nhân
          </button>
          <button
            type="button"
            onClick={() => onSubTabChange('directory')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all whitespace-nowrap shrink-0 ${
              activeSubTab === 'directory'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Thông tin toàn bộ nhân sự
          </button>
        </div>

        {activeSubTab === 'directory' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filteredStaff.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Xuất Excel nhân sự</span>
            </button>
            {canManageRbac && (
              <button
                type="button"
                onClick={() => {
                  setAddModalError(null);
                  setShowAddModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
              >
                <UserPlus className="h-3.5 w-3.5" />
                <span>Thêm nhân sự</span>
              </button>
            )}
          </div>
        )}
      </div>

      {activeSubTab === 'personal' ? (
        <ProfileModule data={data} />
      ) : (
        <div className="space-y-4">
          {notice && (
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
                notice.type === 'success'
                  ? 'border-sky-200 bg-sky-50/80 text-sky-900'
                  : 'border-red-200 bg-red-50/90 text-red-800'
              }`}
            >
              <span className="flex items-center gap-2">
                {notice.type === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sky-700" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
                )}
                <span>{notice.text}</span>
              </span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="rounded p-1 opacity-70 hover:opacity-100"
                aria-label="Đóng thông báo"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Directory Card */}
          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            {/* Header + Stats + Filters */}
            <div className="space-y-3 border-b border-slate-200/80 px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold tracking-tight text-slate-900">
                    Danh bạ &amp; Thông tin cá nhân nhân sự
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    Tổng nhân sự:{' '}
                    <span className="font-semibold text-slate-800">{combinedStaff.length}</span>
                  </p>
                </div>
                {!isAdmin && (
                  <span className="text-xs text-slate-500">
                    Thông tin cá nhân &amp; liên hệ (SĐT, ngày sinh, giới tính, Gmail) chỉ hiển thị với chủ hồ sơ và Quản trị viên
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Tìm họ tên, SĐT, Gmail..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>

                <select
                  value={genderFilter}
                  onChange={(e) =>
                    setGenderFilter(e.target.value as 'all' | Exclude<StaffGender, ''>)
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  aria-label="Lọc theo giới tính"
                >
                  <option value="all">Tất cả giới tính</option>
                  {(Object.keys(GENDER_LABELS) as Exclude<StaffGender, ''>[]).map((key) => (
                    <option key={key} value={key}>
                      {GENDER_LABELS[key]}
                    </option>
                  ))}
                </select>

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setGenderFilter('all');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Đặt lại</span>
                  </button>
                )}
              </div>
            </div>

            {/* Staff Table */}
            {filteredStaff.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500 space-y-2">
                <Users className="mx-auto h-8 w-8 text-slate-300" />
                <p>Không tìm thấy hồ sơ nhân sự nào khớp điều kiện lọc.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[700px] border-collapse text-left text-xs">
                  <thead className="border-b border-slate-200/80 bg-slate-50/80 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Họ và tên</th>
                      <th className="px-4 py-2.5 font-semibold">Số điện thoại</th>
                      <th className="px-4 py-2.5 font-semibold">Ngày sinh</th>
                      <th className="px-4 py-2.5 font-semibold">Giới tính</th>
                      <th className="px-4 py-2.5 font-semibold">Gmail</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStaff.map((staff) => {
                      const isSelf = staff.uid === firebaseUser?.uid;
                      const isSuper =
                        staff.email && staff.email.toLowerCase() === rootAdminEmail;
                      return (
                        <tr
                          key={staff.uid}
                          className="transition-colors hover:bg-slate-50/70"
                        >
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <UserAvatar
                                name={staff.displayName}
                                avatarUrl={staff.avatarUrl}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-slate-900">
                                  {staff.displayName}
                                  {isSelf && (
                                    <span className="ml-1.5 font-normal text-sky-700">
                                      (Bạn)
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-xs text-slate-500">
                                  {isSuper ? 'Quản trị gốc' : ROLE_LABELS[staff.role]}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-800 tabular-nums whitespace-nowrap">
                            {staff.hasPrivateAccess
                              ? staff.phoneNumber || '—'
                              : <span className="font-sans text-xs text-slate-400">Bảo mật</span>}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-800 tabular-nums whitespace-nowrap">
                            {staff.hasPrivateAccess
                              ? staff.birthDate
                                ? formatVnDate(staff.birthDate)
                                : '—'
                              : <span className="font-sans text-xs text-slate-400">Bảo mật</span>}
                          </td>
                          <td className="px-4 py-2.5 text-slate-800 whitespace-nowrap">
                            {staff.hasPrivateAccess
                              ? staff.gender
                                ? GENDER_LABELS[staff.gender]
                                : '—'
                              : <span className="text-xs text-slate-400">Bảo mật</span>}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-600">
                            {staff.hasPrivateAccess ? (
                              <span className="break-all">{staff.email || '—'}</span>
                            ) : (
                              <span className="font-sans text-xs text-slate-400">Bảo mật</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setViewingStaff(staff)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                              >
                                <Eye className="h-3 w-3" />
                                <span>Chi tiết</span>
                              </button>
                              {(isAdmin || isSelf) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isSelf && !isAdmin) {
                                      onSubTabChange('personal');
                                    } else {
                                      openEditModal(staff);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50/80 px-2.5 py-1 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                                >
                                  <Edit3 className="h-3 w-3" />
                                  <span>Cập nhật</span>
                                </button>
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

          {/* Pending / Invited Staff List for Admins */}
          {canManageRbac && unjoinedInvites.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
              <div className="border-b border-slate-200/80 bg-slate-50/70 px-5 py-3">
                <h3 className="text-xs font-semibold text-slate-900">
                  Nhân sự đã cấp quyền Email nhưng chưa đăng nhập lần đầu ({unjoinedInvites.length})
                </h3>
              </div>
              <div className="divide-y divide-slate-100">
                {unjoinedInvites.map((inv) => (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatar name={inv.displayName} size="sm" />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">
                          {inv.displayName}
                        </div>
                        <div className="truncate font-mono text-xs text-slate-500">
                          {inv.email}
                        </div>
                      </div>
                    </div>
                    <span className="text-xs text-amber-700">Chờ đăng nhập Google</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Staff Detail Modal */}
      {viewingStaff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar
                  name={viewingStaff.displayName}
                  avatarUrl={viewingStaff.avatarUrl}
                  size="md"
                />
                <div className="min-w-0">
                  <h3 className="truncate text-base font-semibold text-slate-900">
                    {viewingStaff.displayName}
                  </h3>
                  <p className="truncate text-xs text-slate-500">
                    {ROLE_LABELS[viewingStaff.role]}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingStaff(null)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 text-xs">
              {viewingStaff.hasPrivateAccess ? (
                <div>
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <Shield className="h-3.5 w-3.5 text-sky-700" />
                    <span>Thông tin cá nhân &amp; Liên hệ</span>
                  </h4>
                  <dl className="mt-3 grid grid-cols-1 gap-4 rounded-xl border border-slate-200/80 bg-slate-50/50 p-4 sm:grid-cols-2">
                    <div>
                      <dt className="text-slate-500">Họ và tên</dt>
                      <dd className="mt-1 flex items-center gap-1.5 font-semibold text-slate-900">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        <span>{viewingStaff.displayName}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Số điện thoại</dt>
                      <dd className="mt-1 flex items-center gap-1.5 font-mono font-medium text-slate-900">
                        <Phone className="h-3.5 w-3.5 text-slate-400" />
                        <span>{viewingStaff.phoneNumber || 'Chưa cập nhật'}</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Ngày sinh</dt>
                      <dd className="mt-1 flex items-center gap-1.5 font-mono text-slate-900 tabular-nums">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        <span>
                          {viewingStaff.birthDate
                            ? formatVnDate(viewingStaff.birthDate)
                            : 'Chưa cập nhật'}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Giới tính</dt>
                      <dd className="mt-1 font-medium text-slate-900">
                        {viewingStaff.gender
                          ? GENDER_LABELS[viewingStaff.gender]
                          : 'Chưa cập nhật'}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-slate-500">Gmail</dt>
                      <dd className="mt-1 flex items-center gap-1.5 font-mono text-slate-900 break-all">
                        <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>{viewingStaff.email || '—'}</span>
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-slate-600">
                  Thông tin cá nhân &amp; liên hệ (số điện thoại, ngày sinh, giới tính, Gmail) được bảo mật và chỉ hiển thị cho chủ tài khoản hoặc Quản trị viên.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 bg-slate-50/60 px-5 py-3">
              {(isAdmin || viewingStaff.uid === firebaseUser?.uid) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingStaff;
                    setViewingStaff(null);
                    if (target.uid === firebaseUser?.uid && !isAdmin) {
                      onSubTabChange('personal');
                    } else {
                      openEditModal(target);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  <span>Cập nhật thông tin</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewingStaff(null)}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Staff Personal Info Modal */}
      {editingStaff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <form
            noValidate
            onSubmit={handleSaveEdit}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Cập nhật thông tin cá nhân: {editingStaff.displayName}
                </h3>
                <p className="text-xs text-slate-500">
                  Chỉnh sửa thông tin cá nhân &amp; liên hệ của nhân sự
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {editModalError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/90 px-3.5 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{editModalError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Họ và tên <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={editForm.displayName}
                    onChange={(e) =>
                      setEditForm((prev) => ({ ...prev, displayName: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Số điện thoại
                  </label>
                  <input
                    type="tel"
                    maxLength={20}
                    value={editForm.phoneNumber}
                    onChange={(e) =>
                      setEditForm((prev) => ({ ...prev, phoneNumber: e.target.value }))
                    }
                    placeholder="0901 234 567"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngày sinh
                  </label>
                  <input
                    type="date"
                    value={editForm.birthDate}
                    onChange={(e) =>
                      setEditForm((prev) => ({ ...prev, birthDate: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Giới tính
                  </label>
                  <select
                    value={editForm.gender}
                    onChange={(e) =>
                      setEditForm((prev) => ({
                        ...prev,
                        gender: e.target.value as StaffGender,
                      }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="">— Chọn giới tính —</option>
                    {(Object.keys(GENDER_LABELS) as Exclude<StaffGender, ''>[]).map((key) => (
                      <option key={key} value={key}>
                        {GENDER_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Gmail
                  </label>
                  <input
                    type="email"
                    value={editingStaff.email || '—'}
                    disabled
                    readOnly
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-600"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 bg-slate-50/70 px-5 py-3">
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Huỷ
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-sky-800 disabled:opacity-60"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{savingEdit ? 'Đang lưu...' : 'Lưu thông tin'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Staff Invite Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <form
            noValidate
            onSubmit={handleAddStaffInvite}
            className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Thêm nhân sự mới qua Email Google
                </h3>
                <p className="text-xs text-slate-500">
                  Cấp quyền trước để nhân sự đăng nhập và hoàn thiện thông tin cá nhân ngay
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {addModalError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/90 px-3.5 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{addModalError}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Gmail <span className="text-red-500">*</span>
                </label>
                <input
                  type="email"
                  required
                  maxLength={160}
                  value={newStaffEmail}
                  onChange={(e) => setNewStaffEmail(e.target.value)}
                  placeholder="nhanvien@gmail.com"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Họ và tên <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={newStaffName}
                  onChange={(e) => setNewStaffName(e.target.value)}
                  placeholder="Nguyễn Văn A"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Vai trò mặc định
                </label>
                <select
                  value={newStaffRole}
                  onChange={(e) =>
                    setNewStaffRole(e.target.value as 'admin' | 'manager' | 'staff')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                >
                  <option value="staff">Nhân viên</option>
                  <option value="manager">Quản lý vận hành</option>
                  {isAdmin && <option value="admin">Quản trị viên</option>}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 bg-slate-50/70 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Huỷ
              </button>
              <button
                type="submit"
                disabled={savingAdd}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-sky-800 disabled:opacity-60"
              >
                <UserCheck className="h-3.5 w-3.5" />
                <span>{savingAdd ? 'Đang thêm...' : 'Thêm & Cấp quyền'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
