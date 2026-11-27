import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  emailToInviteId,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  clampStr,
  isValidAvatarUrl,
  isValidOptDateStr,
  isValidPhoneNumber,
  sanitizeDateStr,
  sanitizePhoneNumber,
  sanitizeUidList,
} from '../lib/validation';
import {
  ModuleKey,
  PermissionLevel,
  SUPER_ADMIN_EMAIL,
  StaffGender,
  StaffMember,
  UserAccount,
  WorkspaceMeta,
  createFullPermissions,
  getDefaultRolePermissions,
} from '../types';

const PERM_RANK: Record<PermissionLevel, number> = {
  none: 0,
  view: 1,
  edit: 2,
  manage: 3,
};

export interface ProfileUpdateInput {
  displayName: string;
  avatarUrl: string;
  phoneNumber: string;
  birthDate?: string;
  gender?: StaffGender;
}

export interface GoogleSyncSnapshot {
  displayName: string;
  avatarUrl: string;
  email: string;
}

interface AuthContextValue {
  firebaseUser: User | null;
  account: UserAccount | null;
  authReady: boolean;
  rootAdminEmail: string;
  isBootstrappedAdmin: boolean;
  isAdmin: boolean;
  isActiveMember: boolean;
  workspaceMemberUids: string[];
  workspaceAdminUids: string[];
  workspaceMeta: WorkspaceMeta | null;
  staffList: StaffMember[];
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  recheckAccess: () => Promise<void>;
  logout: () => Promise<void>;
  hasPerm: (mod: ModuleKey, minLevel?: PermissionLevel) => boolean;
  getPerm: (mod: ModuleKey) => PermissionLevel;
  syncMemberUidsAcrossCollections: (newUids: string[]) => Promise<number>;
  transferRootAdmin: (
    targetEmail: string,
    nextSelfRole: 'admin' | 'manager' | 'staff'
  ) => Promise<void>;
  updateUserProfile: (input: ProfileUpdateInput) => Promise<void>;
  syncFromGoogleAccount: () => Promise<GoogleSyncSnapshot>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function findActiveEmailInvite(
  emailLower: string
): Promise<Record<string, unknown> | null> {
  const inviteId = emailToInviteId(emailLower);
  try {
    const inviteSnap = await getDoc(doc(db, 'emailInvites', inviteId));
    if (inviteSnap.exists() && inviteSnap.data().isActive === true) {
      return inviteSnap.data();
    }
  } catch {
    // Fall back to email equality query
  }

  try {
    const qSnap = await getDocs(
      query(collection(db, 'emailInvites'), where('email', '==', emailLower))
    );
    const activeDoc = qSnap.docs.find((d) => d.data().isActive === true);
    if (activeDoc) {
      return activeDoc.data();
    }
  } catch {
    // Ignore if no matching invite exists
  }

  return null;
}

async function syncOwnStaffDirectoryDoc(params: {
  uid: string;
  displayName: string;
  department: string;
  position: string;
  role: 'admin' | 'manager' | 'staff';
  adminUids: string[];
  extraMemberUids?: string[];
  avatarUrl: string;
}) {
  const {
    uid,
    displayName,
    department,
    position,
    role,
    adminUids,
    extraMemberUids = [],
    avatarUrl,
  } = params;
  try {
    const staffRef = doc(db, 'staffDirectory', uid);
    const staffSnap = await getDoc(staffRef);
    if (!staffSnap.exists()) {
      await setDoc(staffRef, {
        uid,
        displayName,
        department,
        position,
        role,
        isActive: true,
        memberUids: sanitizeUidList([uid, ...adminUids, ...extraMemberUids], 50),
        avatarUrl,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingAvatar =
        typeof staffSnap.data().avatarUrl === 'string' ? staffSnap.data().avatarUrl : '';
      await updateDoc(staffRef, {
        displayName,
        department,
        position,
        avatarUrl: existingAvatar || avatarUrl,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (staffErr) {
    console.warn('Non-fatal staffDirectory sync warning:', staffErr);
  }
}

async function fetchAndRegisterMemberWorkspaceMeta(
  uid: string,
  onMetaLoaded?: (meta: WorkspaceMeta) => void
): Promise<string[]> {
  try {
    const metaRef = doc(db, 'workspaceMeta', 'main');
    const metaSnap = await getDoc(metaRef);
    if (!metaSnap.exists()) return [];
    const metaData = metaSnap.data() as WorkspaceMeta;
    const currentMembers = Array.isArray(metaData.memberUids) ? metaData.memberUids : [];
    const nextMembers = sanitizeUidList([...currentMembers, uid], 50);

    if (!currentMembers.includes(uid) && nextMembers.includes(uid)) {
      try {
        await updateDoc(metaRef, {
          memberUids: nextMembers,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-fatal if workspaceMeta already at limit or admin sync will handle later
      }
    }

    onMetaLoaded?.({
      ...metaData,
      id: metaSnap.id,
      memberUids: nextMembers,
    });
    return nextMembers;
  } catch {
    return [];
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [workspaceMeta, setWorkspaceMeta] = useState<WorkspaceMeta | null>(null);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);
  const [relinquishingRoot, setRelinquishingRoot] = useState(false);

  const formatFirebaseAuthError = (err: unknown): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const host =
      typeof window !== 'undefined' && window.location?.hostname
        ? window.location.hostname
        : 'domain-hien-tai';

    switch (code) {
      case 'auth/unauthorized-domain':
        return `Tên miền "${host}" chưa được cấp phép đăng nhập Firebase Auth. Vui lòng vào Firebase Console → Authentication → Settings → Authorized domains và thêm "${host}".`;
      case 'auth/popup-blocked':
        return 'Trình duyệt đang chặn cửa sổ bật lên (Popup). Vui lòng cho phép Popup hoặc mở trang trực tiếp bằng Chrome / Safari.';
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request':
        return 'Cửa sổ đăng nhập Google đã đóng trước khi hoàn tất. Vui lòng bấm lại để đăng nhập.';
      case 'auth/network-request-failed':
        return 'Lỗi kết nối mạng khi xác thực Google. Vui lòng kiểm tra Internet và thử lại.';
      case 'auth/operation-not-allowed':
        return 'Phương thức đăng nhập Google chưa được bật trong Firebase Authentication Console.';
      default:
        return err instanceof Error
          ? err.message
          : 'Đăng nhập Google thất bại. Vui lòng thử lại.';
    }
  };

  const formatAuthFirestoreError = (err: unknown, contextPath: string): string => {
    const raw = err instanceof Error ? err.message : String(err);
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    if (
      code === 'permission-denied' ||
      raw.includes('permission-denied') ||
      raw.includes('Missing or insufficient permissions')
    ) {
      return `Lỗi phân quyền Firestore (${contextPath}): ${raw}. Vui lòng kiểm tra phiên bản web đã cập nhật mới nhất và liên hệ Quản trị gốc kiểm tra mục Phân quyền & Email.`;
    }
    return raw || 'Không thể khởi tạo phiên đăng nhập.';
  };

  useEffect(() => {
    let unsubAccount: (() => void) | null = null;
    let unsubMeta: (() => void) | null = null;
    let cancelled = false;

    void getRedirectResult(auth).catch((err) => {
      if (!cancelled) {
        setAuthError(formatFirebaseAuthError(err));
      }
    });

    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (unsubAccount) {
        unsubAccount();
        unsubAccount = null;
      }
      if (unsubMeta) {
        unsubMeta();
        unsubMeta = null;
      }

      setFirebaseUser(user);
      setAuthError(null);

      if (!user) {
        setAccount(null);
        setWorkspaceMeta(null);
        setStaffList([]);
        setAuthReady(true);
        return;
      }

      if (!user.emailVerified || !user.email) {
        setAuthError('Tài khoản email chưa được xác thực bởi Google.');
        setAccount(null);
        setAuthReady(true);
        return;
      }

      setAuthReady(false);

      const emailLower = user.email.trim().toLowerCase();
      const uid = user.uid;
      const displayName =
        clampStr(user.displayName || emailLower.split('@')[0] || 'Nhân sự', 100) || 'Nhân sự';
      const initialAvatarUrl =
        user.photoURL && user.photoURL.startsWith('https://')
          ? user.photoURL.slice(0, 500)
          : '';

      try {
        // Resolve current Root Admin email from workspaceMeta/main (fallback to default)
        const metaRef = doc(db, 'workspaceMeta', 'main');
        let metaSnap = null;
        try {
          metaSnap = await getDoc(metaRef);
          if (metaSnap.exists()) {
            setWorkspaceMeta({ id: metaSnap.id, ...metaSnap.data() } as WorkspaceMeta);
          }
        } catch {
          metaSnap = null;
        }

        const rawRoot = metaSnap?.exists() ? metaSnap.data().rootAdminEmail : undefined;
        const resolvedRootEmail =
          typeof rawRoot === 'string' && rawRoot.trim()
            ? rawRoot.trim().toLowerCase()
            : SUPER_ADMIN_EMAIL;
        const isSuperAdmin = emailLower === resolvedRootEmail;

        // Provision or verify user account
        const accountRef = doc(db, 'userAccounts', uid);
        let accountSnap;
        try {
          accountSnap = await getDoc(accountRef);
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `userAccounts/${uid}`);
        }

        if (isSuperAdmin) {
          const adminRef = doc(db, 'admins', uid);
          const adminSnap = await getDoc(adminRef);
          if (!adminSnap.exists()) {
            await setDoc(adminRef, {
              uid,
              grantedBy: uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          if (!accountSnap.exists()) {
            await setDoc(accountRef, {
              uid,
              email: emailLower,
              displayName,
              department: 'Vận hành & Giám sát',
              position: 'Quản trị viên hệ thống',
              role: 'admin',
              isActive: true,
              permissions: getDefaultRolePermissions('admin'),
              adminUids: [uid],
              phoneNumber: '',
              avatarUrl: initialAvatarUrl,
              syncEmail: emailLower,
              createdBy: uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            const accData = accountSnap.data();
            if (accData.role !== 'admin' || !accData.isActive) {
              await updateDoc(accountRef, {
                role: 'admin',
                isActive: true,
                permissions: getDefaultRolePermissions('admin'),
                adminUids: sanitizeUidList([...(accData.adminUids || []), uid], 10),
                updatedAt: serverTimestamp(),
              });
            }
          }

          let wasMissingFromWorkspaceAdmins = false;
          if (!metaSnap || !metaSnap.exists()) {
            await setDoc(metaRef, {
              memberUids: [uid],
              adminUids: [uid],
              rootAdminEmail: resolvedRootEmail,
              updatedBy: uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            const existingMeta = metaSnap.data() as WorkspaceMeta;
            const currentMembers = existingMeta.memberUids || [];
            const currentAdmins = existingMeta.adminUids || [];
            wasMissingFromWorkspaceAdmins = !currentAdmins.includes(uid);
            const nextMembers = sanitizeUidList([...currentMembers, uid], 50);
            const nextAdmins = sanitizeUidList([...currentAdmins, uid], 10);
            if (
              nextMembers.length !== currentMembers.length ||
              nextAdmins.length !== currentAdmins.length ||
              !existingMeta.rootAdminEmail
            ) {
              await updateDoc(metaRef, {
                memberUids: nextMembers,
                adminUids: nextAdmins,
                rootAdminEmail: existingMeta.rootAdminEmail || resolvedRootEmail,
                updatedBy: uid,
                updatedAt: serverTimestamp(),
              });
            }
          }

          const staffRef = doc(db, 'staffDirectory', uid);
          const staffSnap = await getDoc(staffRef);
          const latestMetaSnap = await getDoc(metaRef);
          const mUids = latestMetaSnap.exists()
            ? sanitizeUidList([...(latestMetaSnap.data().memberUids || []), uid], 50)
            : [uid];

          if (!staffSnap.exists()) {
            await setDoc(staffRef, {
              uid,
              displayName,
              department: 'Vận hành & Giám sát',
              position: 'Quản trị viên hệ thống',
              role: 'admin',
              isActive: true,
              memberUids: mUids,
              avatarUrl: initialAvatarUrl,
              createdBy: uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else if (staffSnap.data().role !== 'admin' || !staffSnap.data().isActive) {
            await updateDoc(staffRef, {
              role: 'admin',
              isActive: true,
              memberUids: mUids,
              updatedAt: serverTimestamp(),
            });
          }

          // If Root Admin was transferred to this email before first login, add their UID to existing records
          if (wasMissingFromWorkspaceAdmins) {
            const adminCols = ['userAccounts', 'emailInvites'];
            for (const cName of adminCols) {
              const snap = await getDocs(collection(db, cName));
              if (snap.empty) continue;
              const b = writeBatch(db);
              let count = 0;
              snap.docs.forEach((d) => {
                const cur = Array.isArray(d.data().adminUids) ? (d.data().adminUids as string[]) : [];
                const next = sanitizeUidList([...cur, uid], 10);
                if (next.length !== cur.length) {
                  b.update(d.ref, { adminUids: next, updatedAt: serverTimestamp() });
                  count += 1;
                }
              });
              if (count > 0) await b.commit();
            }

            const memberCols = [
              'staffDirectory',
              'shiftRegistrations',
              'workSchedules',
              'attendanceLogs',
              'operationalPlans',
              'barcodeBatches',
              'returnCases',
              'promotions',
              'expiryItems',
              'trainingSops',
              'scheduleConfigs',
              'customerFeedbackTrackers',
              'customerFeedbacks',
              'returnUpdateNotices',
              'catalogProducts',
              'supplierPolicies',
            ];
            for (const cName of memberCols) {
              const snap = await getDocs(collection(db, cName));
              if (snap.empty) continue;
              const b = writeBatch(db);
              let count = 0;
              snap.docs.forEach((d) => {
                const cur = Array.isArray(d.data().memberUids) ? (d.data().memberUids as string[]) : [];
                const next = sanitizeUidList([...cur, uid], 50);
                if (next.length !== cur.length) {
                  b.update(d.ref, { memberUids: next, updatedAt: serverTimestamp() });
                  count += 1;
                }
              });
              if (count > 0) await b.commit();
            }
          }
        } else if (!accountSnap.exists()) {
          // Check emailInvites for pre-authorized staff
          const inviteData = await findActiveEmailInvite(emailLower);

          if (inviteData) {
            const resolvedRole: 'admin' | 'manager' | 'staff' =
              inviteData.role === 'admin'
                ? 'admin'
                : inviteData.role === 'manager'
                  ? 'manager'
                  : 'staff';
            const adminUids = sanitizeUidList(
              [
                ...(Array.isArray(inviteData.adminUids)
                  ? (inviteData.adminUids as string[])
                  : []),
                ...(resolvedRole === 'admin' ? [uid] : []),
              ],
              10
            );
            const resolvedName =
              clampStr(String(inviteData.displayName || ''), 100) || displayName;
            const resolvedDept =
              clampStr(String(inviteData.department || ''), 80) || 'Bán hàng & Trưng bày TPCN';
            const resolvedPos =
              clampStr(String(inviteData.position || ''), 80) || 'Nhân viên vận hành';

            try {
              await setDoc(accountRef, {
                uid,
                email: emailLower,
                displayName: resolvedName,
                department: resolvedDept,
                position: resolvedPos,
                role: inviteData.role,
                isActive: true,
                permissions: inviteData.permissions,
                adminUids,
                phoneNumber: '',
                avatarUrl: initialAvatarUrl,
                syncEmail: emailLower,
                createdBy: uid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            } catch (writeErr) {
              throw new Error(
                formatAuthFirestoreError(writeErr, `create userAccounts/${uid}`)
              );
            }

            const metaMembers = await fetchAndRegisterMemberWorkspaceMeta(uid, (m) => {
              if (!cancelled) setWorkspaceMeta(m);
            });

            await syncOwnStaffDirectoryDoc({
              uid,
              displayName: resolvedName,
              department: resolvedDept,
              position: resolvedPos,
              role: resolvedRole,
              adminUids,
              extraMemberUids: metaMembers,
              avatarUrl: initialAvatarUrl,
            });
          } else {
            try {
              await setDoc(accountRef, {
                uid,
                email: emailLower,
                displayName,
                department: '',
                position: '',
                role: 'pending',
                isActive: false,
                permissions: createFullPermissions('none'),
                adminUids: [],
                phoneNumber: '',
                avatarUrl: initialAvatarUrl,
                syncEmail: emailLower,
                createdBy: uid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            } catch (pendingErr) {
              throw new Error(
                formatAuthFirestoreError(pendingErr, `create pending userAccounts/${uid}`)
              );
            }
          }
        } else if (accountSnap.data().role === 'pending') {
          // Auto-activate if emailInvites was added/enabled after user's initial pending sign-in
          const inviteData = await findActiveEmailInvite(emailLower);
          if (inviteData) {
            const existingData = accountSnap.data();
            const resolvedRole: 'admin' | 'manager' | 'staff' =
              inviteData.role === 'admin'
                ? 'admin'
                : inviteData.role === 'manager'
                  ? 'manager'
                  : 'staff';
            const adminUids = sanitizeUidList(
              [
                ...(Array.isArray(inviteData.adminUids)
                  ? (inviteData.adminUids as string[])
                  : []),
                ...(resolvedRole === 'admin' ? [uid] : []),
              ],
              10
            );
            const resolvedName =
              clampStr(String(inviteData.displayName || ''), 100) ||
              clampStr(String(existingData.displayName || ''), 100) ||
              displayName;
            const resolvedDept =
              clampStr(String(inviteData.department || ''), 80) || 'Bán hàng & Trưng bày TPCN';
            const resolvedPos =
              clampStr(String(inviteData.position || ''), 80) || 'Nhân viên vận hành';

            try {
              await updateDoc(accountRef, {
                displayName: resolvedName,
                department: resolvedDept,
                position: resolvedPos,
                role: inviteData.role,
                isActive: true,
                permissions: inviteData.permissions,
                adminUids,
                avatarUrl: existingData.avatarUrl || initialAvatarUrl,
                syncEmail: existingData.syncEmail || emailLower,
                updatedAt: serverTimestamp(),
              });
            } catch (activateErr) {
              throw new Error(
                formatAuthFirestoreError(activateErr, `activate userAccounts/${uid}`)
              );
            }

            const metaMembers = await fetchAndRegisterMemberWorkspaceMeta(uid, (m) => {
              if (!cancelled) setWorkspaceMeta(m);
            });

            await syncOwnStaffDirectoryDoc({
              uid,
              displayName: resolvedName,
              department: resolvedDept,
              position: resolvedPos,
              role: resolvedRole,
              adminUids,
              extraMemberUids: metaMembers,
              avatarUrl: String(existingData.avatarUrl || initialAvatarUrl),
            });
          }
        }

        if (cancelled) return;

        // Attach live listener on userAccounts/{uid}
        unsubAccount = onSnapshot(
          accountRef,
          (snap) => {
            if (snap.exists()) {
              const data = { id: snap.id, ...snap.data() } as UserAccount;
              setAccount(data);

              if (data.isActive && data.role !== 'pending') {
                if (!unsubMeta) {
                  let didAutoRegisterMeta = false;
                  unsubMeta = onSnapshot(
                    metaRef,
                    (mSnap) => {
                      if (mSnap.exists()) {
                        const metaObj = { id: mSnap.id, ...mSnap.data() } as WorkspaceMeta;
                        setWorkspaceMeta(metaObj);
                        if (
                          !didAutoRegisterMeta &&
                          Array.isArray(metaObj.memberUids) &&
                          !metaObj.memberUids.includes(uid)
                        ) {
                          didAutoRegisterMeta = true;
                          void fetchAndRegisterMemberWorkspaceMeta(uid, (updatedMeta) => {
                            if (!cancelled) setWorkspaceMeta(updatedMeta);
                          });
                        }
                      }
                    },
                    () => {
                      // Non-fatal if workspaceMeta not created yet
                    }
                  );
                }
              }
            } else {
              setAccount(null);
            }
            setAuthReady(true);
          },
          (err) => {
            console.error('userAccounts snapshot error:', err);
            setAuthError(
              err instanceof Error ? err.message : 'Không thể đồng bộ thông tin tài khoản.'
            );
            setAuthReady(true);
          }
        );
      } catch (err) {
        console.error('Auth initialization error:', err);
        setAuthError(
          err instanceof Error ? err.message : 'Không thể khởi tạo phiên đăng nhập.'
        );
        setAuthReady(true);
      }
    });

    return () => {
      cancelled = true;
      unsubAuth();
      if (unsubAccount) unsubAccount();
      if (unsubMeta) unsubMeta();
    };
  }, []);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const isTopWindow = typeof window !== 'undefined' && window.self === window.top;
      if (
        isTopWindow &&
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment')
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr) {
          setAuthError(formatFirebaseAuthError(redirectErr));
          return;
        }
      }
      setAuthError(formatFirebaseAuthError(err));
    }
  };

  const recheckAccess = async () => {
    const current = auth.currentUser || firebaseUser;
    if (!current || !current.email || !current.emailVerified) return;
    setAuthError(null);
    try {
      const emailLower = current.email.trim().toLowerCase();
      const uid = current.uid;
      const displayName =
        clampStr(current.displayName || emailLower.split('@')[0] || 'Nhân sự', 100) || 'Nhân sự';
      const initialAvatarUrl =
        current.photoURL && current.photoURL.startsWith('https://')
          ? current.photoURL.slice(0, 500)
          : '';
      const accountRef = doc(db, 'userAccounts', uid);
      const accountSnap = await getDoc(accountRef);
      const inviteData = await findActiveEmailInvite(emailLower);

      if (inviteData && (!accountSnap.exists() || accountSnap.data().role === 'pending')) {
        const existingData = accountSnap.exists() ? accountSnap.data() : null;
        const resolvedRole: 'admin' | 'manager' | 'staff' =
          inviteData.role === 'admin'
            ? 'admin'
            : inviteData.role === 'manager'
              ? 'manager'
              : 'staff';
        const adminUids = sanitizeUidList(
          [
            ...(Array.isArray(inviteData.adminUids)
              ? (inviteData.adminUids as string[])
              : []),
            ...(resolvedRole === 'admin' ? [uid] : []),
          ],
          10
        );
        const resolvedName =
          clampStr(String(inviteData.displayName || ''), 100) ||
          clampStr(String(existingData?.displayName || ''), 100) ||
          displayName;
        const resolvedDept =
          clampStr(String(inviteData.department || ''), 80) || 'Bán hàng & Trưng bày TPCN';
        const resolvedPos =
          clampStr(String(inviteData.position || ''), 80) || 'Nhân viên vận hành';

        if (!accountSnap.exists()) {
          try {
            await setDoc(accountRef, {
              uid,
              email: emailLower,
              displayName: resolvedName,
              department: resolvedDept,
              position: resolvedPos,
              role: inviteData.role,
              isActive: true,
              permissions: inviteData.permissions,
              adminUids,
              phoneNumber: '',
              avatarUrl: initialAvatarUrl,
              syncEmail: emailLower,
              createdBy: uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (writeErr) {
            throw new Error(
              formatAuthFirestoreError(writeErr, `create userAccounts/${uid}`)
            );
          }
        } else {
          try {
            await updateDoc(accountRef, {
              displayName: resolvedName,
              department: resolvedDept,
              position: resolvedPos,
              role: inviteData.role,
              isActive: true,
              permissions: inviteData.permissions,
              adminUids,
              avatarUrl: existingData?.avatarUrl || initialAvatarUrl,
              syncEmail: existingData?.syncEmail || emailLower,
              updatedAt: serverTimestamp(),
            });
          } catch (activateErr) {
            throw new Error(
              formatAuthFirestoreError(activateErr, `activate userAccounts/${uid}`)
            );
          }
        }

        const metaMembers = await fetchAndRegisterMemberWorkspaceMeta(uid, (m) => {
          setWorkspaceMeta(m);
        });

        await syncOwnStaffDirectoryDoc({
          uid,
          displayName: resolvedName,
          department: resolvedDept,
          position: resolvedPos,
          role: resolvedRole,
          adminUids,
          extraMemberUids: metaMembers,
          avatarUrl: String(existingData?.avatarUrl || initialAvatarUrl),
        });
      } else if (accountSnap.exists()) {
        setAccount({ id: accountSnap.id, ...accountSnap.data() } as UserAccount);
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Không thể kiểm tra lại quyền truy cập.'
      );
    }
  };

  const logout = async () => {
    await signOut(auth);
  };

  const rootAdminEmail = (
    workspaceMeta?.rootAdminEmail?.trim() || SUPER_ADMIN_EMAIL
  ).toLowerCase();

  const isBootstrappedAdmin = Boolean(
    !relinquishingRoot &&
      firebaseUser?.emailVerified &&
      firebaseUser.email?.toLowerCase() === rootAdminEmail
  );

  const isAdmin = Boolean(
    isBootstrappedAdmin || (account?.isActive && account?.role === 'admin')
  );

  const isActiveMember = Boolean(
    isAdmin || (account?.isActive && account?.role !== 'pending')
  );

  // Keep staffDirectory listener reactive to role/root-admin transitions
  useEffect(() => {
    if (!firebaseUser || !isActiveMember) {
      setStaffList([]);
      return;
    }
    const uid = firebaseUser.uid;
    const staffQ = isBootstrappedAdmin
      ? collection(db, 'staffDirectory')
      : query(
          collection(db, 'staffDirectory'),
          where('memberUids', 'array-contains', uid)
        );
    const unsub = onSnapshot(
      staffQ,
      (sSnap) => {
        setStaffList(
          sSnap.docs.map((d) => ({ id: d.id, ...d.data() }) as StaffMember)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'staffDirectory')
    );
    return () => unsub();
  }, [firebaseUser, isActiveMember, isBootstrappedAdmin]);

  const getPerm = (mod: ModuleKey): PermissionLevel => {
    if (isAdmin) return 'manage';
    if (!account || !account.isActive || account.role === 'pending') return 'none';
    const val = account.permissions?.[mod];
    if (!val && (mod === 'feedback' || mod === 'warehouse')) return 'view';
    return val ?? 'none';
  };

  const hasPerm = (mod: ModuleKey, minLevel: PermissionLevel = 'view'): boolean => {
    const actual = getPerm(mod);
    return PERM_RANK[actual] >= PERM_RANK[minLevel];
  };

  const workspaceMemberUids = sanitizeUidList(
    [
      ...(workspaceMeta?.memberUids ?? []),
      ...(firebaseUser?.uid ? [firebaseUser.uid] : []),
      ...staffList.map((s) => s.uid),
    ],
    50
  );

  const workspaceAdminUids = sanitizeUidList(
    [
      ...(workspaceMeta?.adminUids ?? []),
      ...(isAdmin && firebaseUser?.uid ? [firebaseUser.uid] : []),
    ],
    10
  );

  const syncUidsInternal = async (
    mergedMembers: string[],
    mergedAdmins: string[]
  ): Promise<number> => {
    if (!firebaseUser) return 0;

    const sharedCols = [
      'staffDirectory',
      'shiftRegistrations',
      'workSchedules',
      'attendanceLogs',
      'operationalPlans',
      'barcodeBatches',
      'returnCases',
      'promotions',
      'expiryItems',
      'trainingSops',
      'scheduleConfigs',
      'customerFeedbackTrackers',
      'customerFeedbacks',
      'returnUpdateNotices',
      'catalogProducts',
      'supplierPolicies',
    ];

    const chunkSize = 250;
    let updatedCount = 0;

    for (const colName of sharedCols) {
      try {
        const colRef = collection(db, colName);
        const colQuery = isBootstrappedAdmin
          ? colRef
          : query(colRef, where('memberUids', 'array-contains', firebaseUser.uid));
        const snap = await getDocs(colQuery);
        if (snap.empty) continue;

        const pendingRefs = snap.docs
          .map((docSnap) => {
            const currentUids = Array.isArray(docSnap.data().memberUids)
              ? (docSnap.data().memberUids as string[])
              : [];
            const combined = sanitizeUidList([...currentUids, ...mergedMembers], 50);
            if (combined.length === currentUids.length) return null;
            return { ref: docSnap.ref, combined };
          })
          .filter((item): item is { ref: ReturnType<typeof doc>; combined: string[] } => item !== null);

        for (let i = 0; i < pendingRefs.length; i += chunkSize) {
          const batch = writeBatch(db);
          const slice = pendingRefs.slice(i, i + chunkSize);
          slice.forEach((item) => {
            batch.update(item.ref, {
              memberUids: item.combined,
              updatedAt: serverTimestamp(),
            });
          });
          await batch.commit();
          updatedCount += slice.length;
        }
      } catch (colErr) {
        console.warn(`Non-fatal memberUids sync skip for ${colName}:`, colErr);
      }
    }

    if (mergedAdmins.length > 0) {
      for (const adminCol of ['userAccounts', 'emailInvites']) {
        try {
          const colRef = collection(db, adminCol);
          const colQuery = isBootstrappedAdmin
            ? colRef
            : query(colRef, where('adminUids', 'array-contains', firebaseUser.uid));
          const snap = await getDocs(colQuery);
          if (snap.empty) continue;

          const pendingRefs = snap.docs
            .map((docSnap) => {
              const currentUids = Array.isArray(docSnap.data().adminUids)
                ? (docSnap.data().adminUids as string[])
                : [];
              const combined = sanitizeUidList([...currentUids, ...mergedAdmins], 10);
              if (combined.length === currentUids.length) return null;
              return { ref: docSnap.ref, combined };
            })
            .filter((item): item is { ref: ReturnType<typeof doc>; combined: string[] } => item !== null);

          for (let i = 0; i < pendingRefs.length; i += chunkSize) {
            const batch = writeBatch(db);
            const slice = pendingRefs.slice(i, i + chunkSize);
            slice.forEach((item) => {
              batch.update(item.ref, {
                adminUids: item.combined,
                updatedAt: serverTimestamp(),
              });
            });
            await batch.commit();
            updatedCount += slice.length;
          }
        } catch (adminErr) {
          console.warn(`Non-fatal adminUids sync skip for ${adminCol}:`, adminErr);
        }
      }
    }

    return updatedCount;
  };

  const syncMemberUidsAcrossCollections = async (newUids: string[]): Promise<number> => {
    if (!firebaseUser || (!isAdmin && !hasPerm('rbac', 'manage'))) return 0;
    const merged = sanitizeUidList([...workspaceMemberUids, ...newUids], 50);
    const nextAdmins =
      workspaceAdminUids.length > 0 ? workspaceAdminUids : [firebaseUser.uid];

    if (isAdmin) {
      const metaRef = doc(db, 'workspaceMeta', 'main');
      const metaSnap = await getDoc(metaRef);
      if (metaSnap.exists()) {
        await updateDoc(metaRef, {
          memberUids: merged,
          adminUids: nextAdmins,
          updatedBy: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(metaRef, {
          memberUids: merged,
          adminUids: nextAdmins,
          rootAdminEmail,
          updatedBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    return syncUidsInternal(merged, nextAdmins);
  };

  const transferRootAdmin = async (
    targetEmailRaw: string,
    nextSelfRole: 'admin' | 'manager' | 'staff'
  ): Promise<void> => {
    if (!firebaseUser || !isBootstrappedAdmin) {
      throw new Error('Chỉ Quản trị gốc hiện tại mới có quyền chuyển vai trò này.');
    }
    const targetEmail = targetEmailRaw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail) || targetEmail.length > 160) {
      throw new Error('Địa chỉ Email nhận quyền Quản trị gốc không hợp lệ.');
    }
    if (targetEmail === rootAdminEmail) {
      throw new Error('Email này hiện đang là Quản trị gốc.');
    }

    const oldUid = firebaseUser.uid;
    const targetQuerySnap = await getDocs(
      query(collection(db, 'userAccounts'), where('email', '==', targetEmail))
    );
    const targetDoc = targetQuerySnap.docs[0] || null;
    const targetUid = targetDoc ? (targetDoc.data().uid as string) : null;

    const rawAdminUids = [
      ...(targetUid ? [targetUid] : []),
      ...(nextSelfRole === 'admin'
        ? [oldUid, ...workspaceAdminUids]
        : workspaceAdminUids.filter((id) => id !== oldUid)),
    ];
    const nextAdminUids = sanitizeUidList(
      rawAdminUids.length > 0 ? rawAdminUids : [oldUid],
      10
    );
    const nextMemberUids = sanitizeUidList(
      [...workspaceMemberUids, ...(targetUid ? [targetUid] : []), oldUid],
      50
    );

    if (targetDoc && targetUid) {
      const targetData = targetDoc.data() as UserAccount;
      const targetAdminRef = doc(db, 'admins', targetUid);
      const targetAdminSnap = await getDoc(targetAdminRef);
      if (!targetAdminSnap.exists()) {
        await setDoc(targetAdminRef, {
          uid: targetUid,
          grantedBy: oldUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await updateDoc(targetDoc.ref, {
        role: 'admin',
        isActive: true,
        permissions: getDefaultRolePermissions('admin'),
        adminUids: sanitizeUidList(
          [...(targetData.adminUids || []), ...nextAdminUids, targetUid],
          10
        ),
        updatedAt: serverTimestamp(),
      });

      const targetStaffRef = doc(db, 'staffDirectory', targetUid);
      const targetStaffSnap = await getDoc(targetStaffRef);
      if (targetStaffSnap.exists()) {
        await updateDoc(targetStaffRef, {
          role: 'admin',
          isActive: true,
          memberUids: nextMemberUids,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(targetStaffRef, {
          uid: targetUid,
          displayName: String(
            targetData.displayName || targetEmail.split('@')[0]
          ).slice(0, 100),
          department: String(
            targetData.department || 'Vận hành & Giám sát'
          ).slice(0, 80),
          position: String(
            targetData.position || 'Quản trị viên hệ thống'
          ).slice(0, 80),
          role: 'admin',
          isActive: true,
          memberUids: nextMemberUids,
          createdBy: oldUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const inviteId = emailToInviteId(targetEmail);
    const inviteRef = doc(db, 'emailInvites', inviteId);
    const inviteSnap = await getDoc(inviteRef);
    if (inviteSnap.exists()) {
      await updateDoc(inviteRef, {
        role: 'admin',
        isActive: true,
        permissions: getDefaultRolePermissions('admin'),
        adminUids: nextAdminUids,
        updatedAt: serverTimestamp(),
      });
    } else if (!targetDoc) {
      await setDoc(inviteRef, {
        email: targetEmail,
        displayName: targetEmail.split('@')[0].slice(0, 100),
        department: 'Vận hành & Giám sát',
        position: 'Quản trị viên hệ thống',
        role: 'admin',
        isActive: true,
        permissions: getDefaultRolePermissions('admin'),
        adminUids: nextAdminUids,
        createdBy: oldUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    // Sync memberUids and adminUids across all collections while still Root Admin
    await syncUidsInternal(nextMemberUids, nextAdminUids);

    // Update caller's own account & staffDirectory role
    await updateDoc(doc(db, 'userAccounts', oldUid), {
      role: nextSelfRole,
      isActive: true,
      permissions: getDefaultRolePermissions(nextSelfRole),
      adminUids: nextAdminUids,
      updatedAt: serverTimestamp(),
    });

    const oldStaffRef = doc(db, 'staffDirectory', oldUid);
    const oldStaffSnap = await getDoc(oldStaffRef);
    if (oldStaffSnap.exists()) {
      await updateDoc(oldStaffRef, {
        role: nextSelfRole,
        isActive: true,
        memberUids: nextMemberUids,
        updatedAt: serverTimestamp(),
      });
    }

    // Switch local listeners off full-collection mode BEFORE flipping server rootAdminEmail
    setRelinquishingRoot(true);
    await new Promise((resolve) => window.setTimeout(resolve, 150));

    try {
      const metaRef = doc(db, 'workspaceMeta', 'main');
      const metaSnap = await getDoc(metaRef);
      if (metaSnap.exists()) {
        await updateDoc(metaRef, {
          memberUids: nextMemberUids,
          adminUids: nextAdminUids,
          rootAdminEmail: targetEmail,
          updatedBy: oldUid,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(metaRef, {
          memberUids: nextMemberUids,
          adminUids: nextAdminUids,
          rootAdminEmail: targetEmail,
          updatedBy: oldUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (nextSelfRole !== 'admin') {
        const oldAdminRef = doc(db, 'admins', oldUid);
        const oldAdminSnap = await getDoc(oldAdminRef);
        if (oldAdminSnap.exists()) {
          await deleteDoc(oldAdminRef);
        }
      }
    } finally {
      setRelinquishingRoot(false);
    }
  };

  const updateUserProfile = async (input: ProfileUpdateInput): Promise<void> => {
    if (!firebaseUser || !account) {
      throw new Error('Phiên đăng nhập chưa sẵn sàng.');
    }

    const cleanName = clampStr(input.displayName, 100);
    if (!cleanName) {
      throw new Error('Vui lòng nhập tên hiển thị.');
    }

    const cleanPhone = sanitizePhoneNumber(input.phoneNumber);
    if (!isValidPhoneNumber(cleanPhone)) {
      throw new Error('Số điện thoại không hợp lệ (từ 7–20 ký tự số, dấu +, -, (), khoảng trắng).');
    }

    if (!isValidOptDateStr(input.birthDate)) {
      throw new Error('Ngày sinh chưa đúng định dạng ngày hợp lệ.');
    }
    const cleanBirthDate = sanitizeDateStr(input.birthDate, '');

    const validGenders: StaffGender[] = ['', 'male', 'female', 'other'];
    const cleanGender: StaffGender = validGenders.includes(input.gender ?? '')
      ? (input.gender ?? '')
      : '';

    const cleanAvatar = String(input.avatarUrl ?? '').trim();
    if (!isValidAvatarUrl(cleanAvatar)) {
      throw new Error('Ảnh đại diện phải là đường dẫn HTTPS hoặc ảnh JPG/PNG/WebP có dung lượng hợp lệ.');
    }

    const uid = firebaseUser.uid;
    const cleanDepartment = clampStr(account.department, 80);
    const cleanPosition = clampStr(account.position, 80);

    await updateDoc(doc(db, 'userAccounts', uid), {
      displayName: cleanName,
      phoneNumber: cleanPhone,
      birthDate: cleanBirthDate,
      gender: cleanGender,
      avatarUrl: cleanAvatar,
      updatedAt: serverTimestamp(),
    });

    if (isActiveMember) {
      const staffRef = doc(db, 'staffDirectory', uid);
      const staffSnap = await getDoc(staffRef);
      if (staffSnap.exists()) {
        await updateDoc(staffRef, {
          displayName: cleanName,
          avatarUrl: cleanAvatar,
          updatedAt: serverTimestamp(),
        });
      } else {
        const staffRole: Exclude<UserAccount['role'], 'pending'> =
          account.role === 'admin'
            ? 'admin'
            : account.role === 'manager'
              ? 'manager'
              : 'staff';
        await setDoc(staffRef, {
          uid,
          displayName: cleanName,
          department: cleanDepartment,
          position: cleanPosition,
          role: staffRole,
          isActive: true,
          memberUids: sanitizeUidList([uid, ...workspaceMemberUids], 50),
          avatarUrl: cleanAvatar,
          createdBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    // Keep Firebase Auth profile in sync for displayName and HTTPS photoURL (skip large data URLs)
    try {
      const authProfilePatch: { displayName: string; photoURL?: string } = {
        displayName: cleanName,
      };
      if (cleanAvatar === '' || (cleanAvatar.startsWith('https://') && cleanAvatar.length <= 500)) {
        authProfilePatch.photoURL = cleanAvatar;
      }
      await updateProfile(firebaseUser, authProfilePatch);
    } catch {
      // Non-fatal: Firestore remains the source of truth
    }
  };

  const syncFromGoogleAccount = async (): Promise<GoogleSyncSnapshot> => {
    if (!firebaseUser) {
      throw new Error('Vui lòng đăng nhập tài khoản Google trước khi đồng bộ.');
    }
    try {
      await firebaseUser.reload();
    } catch {
      // Fall back to cached user metadata if reload fails offline
    }
    const current = auth.currentUser || firebaseUser;
    const googleProfile = current.providerData.find((p) => p.providerId === 'google.com');
    const resolvedEmail = (current.email || googleProfile?.email || '').trim().toLowerCase();
    const resolvedName = clampStr(
      current.displayName || googleProfile?.displayName || resolvedEmail.split('@')[0] || '',
      100
    );
    const rawPhoto = (current.photoURL || googleProfile?.photoURL || '').trim();
    const resolvedAvatar = rawPhoto.startsWith('https://') ? rawPhoto.slice(0, 500) : '';

    return {
      displayName: resolvedName,
      avatarUrl: resolvedAvatar,
      email: resolvedEmail,
    };
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        account,
        authReady,
        rootAdminEmail,
        isBootstrappedAdmin,
        isAdmin,
        isActiveMember,
        workspaceMemberUids,
        workspaceAdminUids,
        workspaceMeta,
        staffList,
        authError,
        signInWithGoogle,
        recheckAccess,
        logout,
        hasPerm,
        getPerm,
        syncMemberUidsAcrossCollections,
        transferRootAdmin,
        updateUserProfile,
        syncFromGoogleAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
