import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  AttendanceLog,
  BarcodeBatch,
  CatalogProduct,
  CustomerFeedback,
  CustomerFeedbackTracker,
  EmailInvite,
  ExpiryItem,
  ModuleKey,
  OperationalPlan,
  PromotionItem,
  ReturnCase,
  ReturnUpdateNotice,
  ScheduleMatrixConfig,
  ShiftRegistration,
  SupplierReturnPolicy,
  TrainingSop,
  UserAccount,
  WorkSchedule,
} from '../types';

export interface WorkspaceData {
  shiftRegistrations: ShiftRegistration[];
  workSchedules: WorkSchedule[];
  attendanceLogs: AttendanceLog[];
  operationalPlans: OperationalPlan[];
  barcodeBatches: BarcodeBatch[];
  returnCases: ReturnCase[];
  promotions: PromotionItem[];
  expiryItems: ExpiryItem[];
  trainingSops: TrainingSop[];
  userAccounts: UserAccount[];
  emailInvites: EmailInvite[];
  scheduleMatrixConfig: ScheduleMatrixConfig | null;
  customerFeedbackTrackers: CustomerFeedbackTracker[];
  customerFeedbacks: CustomerFeedback[];
  returnUpdateNotice: ReturnUpdateNotice | null;
  catalogProducts: CatalogProduct[];
  supplierPolicies: SupplierReturnPolicy[];
  loading: boolean;
}

export function useWorkspaceData(): WorkspaceData {
  const {
    firebaseUser,
    authReady,
    isActiveMember,
    isBootstrappedAdmin,
    isAdmin,
    hasPerm,
  } = useAuth();

  const [shiftRegistrations, setShiftRegistrations] = useState<ShiftRegistration[]>([]);
  const [workSchedules, setWorkSchedules] = useState<WorkSchedule[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [operationalPlans, setOperationalPlans] = useState<OperationalPlan[]>([]);
  const [barcodeBatches, setBarcodeBatches] = useState<BarcodeBatch[]>([]);
  const [returnCases, setReturnCases] = useState<ReturnCase[]>([]);
  const [promotions, setPromotions] = useState<PromotionItem[]>([]);
  const [expiryItems, setExpiryItems] = useState<ExpiryItem[]>([]);
  const [trainingSops, setTrainingSops] = useState<TrainingSop[]>([]);
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>([]);
  const [emailInvites, setEmailInvites] = useState<EmailInvite[]>([]);
  const [scheduleMatrixConfig, setScheduleMatrixConfig] =
    useState<ScheduleMatrixConfig | null>(null);
  const [customerFeedbackTrackers, setCustomerFeedbackTrackers] = useState<
    CustomerFeedbackTracker[]
  >([]);
  const [customerFeedbacks, setCustomerFeedbacks] = useState<CustomerFeedback[]>([]);
  const [returnUpdateNotice, setReturnUpdateNotice] =
    useState<ReturnUpdateNotice | null>(null);
  const [catalogProducts, setCatalogProducts] = useState<CatalogProduct[]>([]);
  const [supplierPolicies, setSupplierPolicies] = useState<SupplierReturnPolicy[]>([]);
  const [loading, setLoading] = useState(true);

  const canSchedule = hasPerm('schedule', 'view');
  const canPlans = hasPerm('plans', 'view');
  const canBarcode = hasPerm('barcode', 'view');
  const canAttendance = hasPerm('attendance', 'view');
  const canReturns = hasPerm('returns', 'view');
  const canPromotions = hasPerm('promotions', 'view');
  const canExpiry = hasPerm('expiry', 'view');
  const canTraining = hasPerm('training', 'view');
  const canManageFeedback = hasPerm('feedback', 'manage');
  const canWarehouse = hasPerm('warehouse', 'view');
  const canRbac = hasPerm('rbac', 'manage') || isAdmin;

  useEffect(() => {
    if (!authReady || !firebaseUser || !isActiveMember) {
      setLoading(false);
      return;
    }

    const uid = firebaseUser.uid;
    const unsubs: (() => void)[] = [];

    function subscribeCol<T>(
      colName: string,
      enabled: boolean,
      setter: (rows: T[]) => void,
      modKey?: ModuleKey
    ) {
      if (!enabled) {
        setter([]);
        return;
      }
      const ref = collection(db, colName);
      const q = isBootstrappedAdmin
        ? ref
        : modKey === 'rbac'
          ? query(ref, where('adminUids', 'array-contains', uid))
          : query(ref, where('memberUids', 'array-contains', uid));

      const unsub = onSnapshot(
        q,
        (snap) => {
          const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as T);
          setter(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, colName)
      );
      unsubs.push(unsub);
    }

    function subscribeColWithOwnFallback<T extends { id: string }>(
      colName: string,
      includeWorkspaceRows: boolean,
      setter: (rows: T[]) => void
    ) {
      const ref = collection(db, colName);
      if (isBootstrappedAdmin && includeWorkspaceRows) {
        const unsub = onSnapshot(
          ref,
          (snap) => {
            setter(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as T));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, colName)
        );
        unsubs.push(unsub);
        return;
      }

      let memberRows: T[] = [];
      let ownRows: T[] = [];
      const emitMerged = () => {
        const merged = new Map<string, T>();
        for (const r of memberRows) merged.set(r.id, r);
        for (const r of ownRows) merged.set(r.id, r);
        setter(Array.from(merged.values()));
      };

      if (includeWorkspaceRows) {
        const unsubMember = onSnapshot(
          query(ref, where('memberUids', 'array-contains', uid)),
          (snap) => {
            memberRows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as T);
            emitMerged();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, colName)
        );
        unsubs.push(unsubMember);
      }

      const unsubOwn = onSnapshot(
        query(ref, where('staffUid', '==', uid)),
        (snap) => {
          ownRows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as T);
          emitMerged();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, colName)
      );
      unsubs.push(unsubOwn);
    }

    subscribeCol<ShiftRegistration>('shiftRegistrations', canSchedule, setShiftRegistrations);
    subscribeColWithOwnFallback<WorkSchedule>(
      'workSchedules',
      canSchedule || canAttendance,
      setWorkSchedules
    );
    subscribeColWithOwnFallback<AttendanceLog>('attendanceLogs', canAttendance, setAttendanceLogs);
    subscribeCol<OperationalPlan>('operationalPlans', canPlans, setOperationalPlans);
    subscribeCol<BarcodeBatch>('barcodeBatches', canBarcode, setBarcodeBatches);
    subscribeCol<ReturnCase>('returnCases', canReturns, setReturnCases);
    subscribeCol<PromotionItem>('promotions', canPromotions, setPromotions);
    subscribeCol<ExpiryItem>('expiryItems', canExpiry, setExpiryItems);
    subscribeCol<TrainingSop>('trainingSops', canTraining, setTrainingSops);
    subscribeCol<UserAccount>('userAccounts', canRbac, setUserAccounts, 'rbac');
    subscribeCol<EmailInvite>('emailInvites', canRbac, setEmailInvites, 'rbac');
    subscribeColWithOwnFallback<CustomerFeedbackTracker>(
      'customerFeedbackTrackers',
      true,
      setCustomerFeedbackTrackers
    );
    subscribeCol<CustomerFeedback>(
      'customerFeedbacks',
      canManageFeedback,
      setCustomerFeedbacks
    );
    subscribeCol<CatalogProduct>(
      'catalogProducts',
      canWarehouse,
      setCatalogProducts
    );
    subscribeCol<SupplierReturnPolicy>(
      'supplierPolicies',
      canWarehouse,
      setSupplierPolicies
    );

    if (canSchedule || canAttendance) {
      const configRef = doc(db, 'scheduleConfigs', 'weekly_matrix');
      const unsubConfig = onSnapshot(
        configRef,
        (snap) => {
          if (snap.exists()) {
            setScheduleMatrixConfig({
              id: snap.id,
              ...snap.data(),
            } as ScheduleMatrixConfig);
          } else {
            setScheduleMatrixConfig(null);
          }
        },
        (err) =>
          handleFirestoreError(err, OperationType.GET, 'scheduleConfigs/weekly_matrix')
      );
      unsubs.push(unsubConfig);
    } else {
      setScheduleMatrixConfig(null);
    }

    if (canReturns) {
      const returnNoticeRef = doc(db, 'returnUpdateNotices', 'latest');
      const unsubReturnNotice = onSnapshot(
        returnNoticeRef,
        (snap) => {
          if (snap.exists()) {
            setReturnUpdateNotice({
              id: snap.id,
              ...snap.data(),
            } as ReturnUpdateNotice);
          } else {
            setReturnUpdateNotice(null);
          }
        },
        (err) =>
          handleFirestoreError(err, OperationType.GET, 'returnUpdateNotices/latest')
      );
      unsubs.push(unsubReturnNotice);
    } else {
      setReturnUpdateNotice(null);
    }

    setLoading(false);

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [
    authReady,
    firebaseUser,
    isActiveMember,
    isBootstrappedAdmin,
    canSchedule,
    canPlans,
    canBarcode,
    canAttendance,
    canReturns,
    canPromotions,
    canExpiry,
    canTraining,
    canManageFeedback,
    canWarehouse,
    canRbac,
  ]);

  return {
    shiftRegistrations,
    workSchedules,
    attendanceLogs,
    operationalPlans,
    barcodeBatches,
    returnCases,
    promotions,
    expiryItems,
    trainingSops,
    userAccounts,
    emailInvites,
    scheduleMatrixConfig,
    customerFeedbackTrackers,
    customerFeedbacks,
    returnUpdateNotice,
    catalogProducts,
    supplierPolicies,
    loading,
  };
}
