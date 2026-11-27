import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  renderWeeklyScheduleImageDataUrl,
  ScheduleImageLayout,
  ScheduleMatrixStaffItem,
  ScheduleWeekDayItem,
} from '../lib/scheduleImageExport';
import {
  canShareImageFiles,
  downloadImageFile,
  shareImageFile,
} from '../lib/imageDownload';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  generateSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  clampStr,
  formatVnDate,
  sanitizeDateStr,
  sanitizeTimeStr,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import {
  ACTIVE_SHIFT_TYPES,
  DEPARTMENTS,
  SHIFT_META,
  ShiftRegistration,
  ShiftType,
  StaffSortMode,
  WorkSchedule,
} from '../types';

interface ScheduleModuleProps {
  data: WorkspaceData;
}

function getMondayOfWeek(baseIso: string): Date {
  const d = new Date(`${baseIso}T00:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDaysIso(start: Date, offset: number): string {
  const d = new Date(start);
  d.setDate(d.getDate() + offset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getWeekKey(dateIso: string): string {
  return addDaysIso(getMondayOfWeek(dateIso), 0);
}

function getDateWeekdayIndex(dateIso: string): number {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return 1;
  return new Date(y, m - 1, d).getDay();
}

function isWeekendIso(dateIso: string): boolean {
  const day = getDateWeekdayIndex(dateIso);
  return day === 0 || day === 6;
}

function getWeekdayLabel(dateIso: string): string {
  const labels = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
  return labels[getDateWeekdayIndex(dateIso)] || '';
}

function getShiftMeta(shiftType: ShiftType) {
  return SHIFT_META[shiftType] || SHIFT_META.ca_sang;
}

function formatShiftHours(shiftType: ShiftType, start?: string, end?: string): string {
  const meta = getShiftMeta(shiftType);
  if (meta.isOffDay) return 'Cả ngày';
  return `${start || meta.startTime} – ${end || meta.endTime}`;
}

function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') return rec.toMillis();
    if (typeof rec.seconds === 'number') return rec.seconds * 1000;
  }
  return 0;
}

function formatCreatedTimestamp(val: unknown): string {
  const ms = timestampToMs(val);
  if (!ms) return 'Đang đồng bộ...';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${hh}:${mm} · ${day}/${month}/${year}`;
}

const WEEKDAY_NAMES = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const FULL_WEEKDAY_NAMES = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật'];

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getOffDaySubLabel(shiftType: ShiftType): string {
  switch (shiftType) {
    case 'al':
      return 'Nghỉ phép';
    case 'ph':
      return 'Nghỉ lễ';
    case 'nb':
      return 'Nghỉ bù';
    default:
      return 'Nghỉ tuần';
  }
}

function getMatrixShiftStyle(shiftType: ShiftType): {
  card: string;
  title: string;
  sub: string;
} {
  switch (shiftType) {
    case 'ca_sang':
      return {
        card: 'border-sky-200/80 bg-sky-50/75 text-slate-800',
        title: 'text-sky-900',
        sub: 'text-sky-700',
      };
    case 'hanh_chinh':
      return {
        card: 'border-indigo-200/80 bg-indigo-50/75 text-slate-800',
        title: 'text-indigo-900',
        sub: 'text-indigo-700',
      };
    case 'ca_chieu':
      return {
        card: 'border-amber-200/80 bg-amber-50/75 text-slate-800',
        title: 'text-amber-900',
        sub: 'text-amber-800',
      };
    case 'parttime_1700':
    case 'parttime_1730':
    case 'parttime_1800':
      return {
        card: 'border-teal-200/80 bg-teal-50/75 text-slate-800',
        title: 'text-teal-900',
        sub: 'text-teal-700',
      };
    case 'ca_toi':
      return {
        card: 'border-purple-200/80 bg-purple-50/75 text-slate-800',
        title: 'text-purple-900',
        sub: 'text-purple-700',
      };
    case 'al':
      return {
        card: 'border-rose-200/80 bg-rose-50/75 text-slate-800',
        title: 'text-rose-900',
        sub: 'text-rose-700',
      };
    case 'ph':
      return {
        card: 'border-violet-200/80 bg-violet-50/75 text-slate-800',
        title: 'text-violet-900',
        sub: 'text-violet-700',
      };
    case 'nb':
      return {
        card: 'border-emerald-200/80 bg-emerald-50/75 text-slate-800',
        title: 'text-emerald-900',
        sub: 'text-emerald-700',
      };
    case 'do':
      return {
        card: 'border-slate-200 bg-slate-100/80 text-slate-700',
        title: 'text-slate-800',
        sub: 'text-slate-600',
      };
    default:
      return {
        card: 'border-slate-200/80 bg-slate-50 text-slate-800',
        title: 'text-slate-900',
        sub: 'text-slate-600',
      };
  }
}

export function ScheduleModule({ data }: ScheduleModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, isAdmin, hasPerm } = useAuth();
  const canManage = hasPerm('schedule', 'manage');
  const canEditSchedule = hasPerm('schedule', 'edit');
  const canAssignInMatrix = canManage || canEditSchedule;

  const [activeTab, setActiveTab] = useState<'register' | 'matrix'>('register');
  const [weekBase, setWeekBase] = useState<string>(todayIsoDate());
  const [saving, setSaving] = useState(false);

  // Staff registration form (up to 2 days/week per staff)
  const [regDate, setRegDate] = useState(todayIsoDate());
  const [regShift, setRegShift] = useState<ShiftType>('ca_sang');
  const [includeSecondDay, setIncludeSecondDay] = useState(true);
  const [regDate2, setRegDate2] = useState(() => addDaysIso(new Date(), 1));
  const [regShift2, setRegShift2] = useState<ShiftType>('do');
  const [regNote, setRegNote] = useState('');
  const [regError, setRegError] = useState<string | null>(null);
  const [regSuccess, setRegSuccess] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  // Registration list filters & time sorting
  const [dateFilterMode, setDateFilterMode] = useState<'all' | 'day' | 'month' | 'year'>('all');
  const [filterDay, setFilterDay] = useState(todayIsoDate());
  const [filterMonth, setFilterMonth] = useState(todayIsoDate().slice(0, 7));
  const [filterYear, setFilterYear] = useState(todayIsoDate().slice(0, 4));
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [sortOrder, setSortOrder] = useState<
    'date_asc' | 'date_desc' | 'created_desc' | 'created_asc'
  >('date_asc');

  // Manager manual assignment & inline matrix edit form
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<WorkSchedule | null>(null);
  const [assignStaffUid, setAssignStaffUid] = useState(firebaseUser?.uid ?? '');
  const [assignDate, setAssignDate] = useState(todayIsoDate());
  const [assignShift, setAssignShift] = useState<ShiftType>('ca_sang');
  const [assignStart, setAssignStart] = useState(SHIFT_META.ca_sang.startTime);
  const [assignEnd, setAssignEnd] = useState(SHIFT_META.ca_sang.endTime);
  const [assignNote, setAssignNote] = useState('');
  const [assignIsTrucDam, setAssignIsTrucDam] = useState(false);
  const [quickBrushShift, setQuickBrushShift] = useState<ShiftType | null>(null);
  const [quickBrushTrucDam, setQuickBrushTrucDam] = useState(false);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const [matrixNotice, setMatrixNotice] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  // Weekly Matrix Staff Ordering, Filtering, Show/Hide & System-Wide Sync State
  const prefsStorageKey = `tpcn_schedule_matrix_prefs_v1_${firebaseUser?.uid || 'default'}`;
  const sharedMatrixConfig = data.scheduleMatrixConfig;
  const lastAppliedSharedSigRef = useRef<string | null>(null);
  const [staffSortMode, setStaffSortMode] = useState<StaffSortMode>('custom');
  const [customStaffOrder, setCustomStaffOrder] = useState<string[]>([]);
  const [hiddenStaffUids, setHiddenStaffUids] = useState<string[]>([]);
  const [savingMatrixConfig, setSavingMatrixConfig] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const [positionFilter, setPositionFilter] = useState('all');
  const [onlyScheduledThisWeek, setOnlyScheduledThisWeek] = useState(false);
  const [showStaffManagerPanel, setShowStaffManagerPanel] = useState(false);
  const [showMatrixFilters, setShowMatrixFilters] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('tpcn_schedule_show_matrix_filters');
      return saved === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('tpcn_schedule_show_matrix_filters', String(showMatrixFilters));
    } catch {
      // Ignore storage errors
    }
  }, [showMatrixFilters]);

  const [showImageModal, setShowImageModal] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [generatingImage, setGeneratingImage] = useState(false);
  const [includeNotesInImage, setIncludeNotesInImage] = useState(true);
  const [imageLayout, setImageLayout] = useState<ScheduleImageLayout>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'mobile' : 'landscape'
  );

  // Load local fallback once when no shared system config exists yet
  useEffect(() => {
    if (sharedMatrixConfig) return;
    try {
      const raw = window.localStorage.getItem(prefsStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        sortMode?: StaffSortMode;
        customOrder?: string[];
        hiddenUids?: string[];
      };
      if (parsed.sortMode) setStaffSortMode(parsed.sortMode);
      if (Array.isArray(parsed.customOrder)) setCustomStaffOrder(parsed.customOrder);
      if (Array.isArray(parsed.hiddenUids)) setHiddenStaffUids(parsed.hiddenUids);
    } catch {
      // Ignore malformed local preferences
    }
  }, [prefsStorageKey, sharedMatrixConfig]);

  // Synchronize live changes from workspace-wide scheduleConfigs/weekly_matrix
  useEffect(() => {
    if (!sharedMatrixConfig) return;
    const sig = [
      timestampToMs(sharedMatrixConfig.updatedAt),
      sharedMatrixConfig.updatedBy,
      sharedMatrixConfig.sortMode,
      (sharedMatrixConfig.customOrder || []).join(','),
      (sharedMatrixConfig.hiddenUids || []).join(','),
    ].join('|');
    if (lastAppliedSharedSigRef.current === sig) return;
    lastAppliedSharedSigRef.current = sig;
    setStaffSortMode(sharedMatrixConfig.sortMode || 'custom');
    setCustomStaffOrder(
      Array.isArray(sharedMatrixConfig.customOrder) ? sharedMatrixConfig.customOrder : []
    );
    setHiddenStaffUids(
      Array.isArray(sharedMatrixConfig.hiddenUids) ? sharedMatrixConfig.hiddenUids : []
    );
  }, [sharedMatrixConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        prefsStorageKey,
        JSON.stringify({
          sortMode: staffSortMode,
          customOrder: customStaffOrder,
          hiddenUids: hiddenStaffUids,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [prefsStorageKey, staffSortMode, customStaffOrder, hiddenStaffUids]);

  const weekDays = useMemo<ScheduleWeekDayItem[]>(() => {
    const mon = getMondayOfWeek(weekBase);
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDaysIso(mon, i);
      return {
        label: WEEKDAY_NAMES[i],
        fullLabel: FULL_WEEKDAY_NAMES[i],
        date,
        isWeekend: i >= 5,
      };
    });
  }, [weekBase]);

  const shiftWeek = (deltaDays: number) => {
    const d = new Date(`${weekBase}T00:00:00`);
    d.setDate(d.getDate() + deltaDays);
    setWeekBase(addDaysIso(d, 0));
  };

  // Active (non-rejected) registrations for current user by weekKey
  const myActiveRegsByWeek = useMemo(() => {
    const map = new Map<string, ShiftRegistration[]>();
    if (!firebaseUser) return map;
    data.shiftRegistrations
      .filter((r) => r.staffUid === firebaseUser.uid && r.status !== 'rejected')
      .forEach((r) => {
        const wk = getWeekKey(r.date);
        const list = map.get(wk) || [];
        list.push(r);
        map.set(wk, list);
      });
    return map;
  }, [data.shiftRegistrations, firebaseUser]);

  const selectedWeekKey1 = regDate ? getWeekKey(regDate) : getWeekKey(todayIsoDate());
  const usedInSelectedWeek1 = (myActiveRegsByWeek.get(selectedWeekKey1) || []).length;
  const remainingInWeek1 = Math.max(0, 2 - usedInSelectedWeek1);

  // Count distinct staff already registered or scheduled for weekly day off (DO) per date
  const doRegistrantsByDate = useMemo(() => {
    const map = new Map<string, Set<string>>();
    data.shiftRegistrations
      .filter((r) => r.shiftType === 'do' && r.status !== 'rejected')
      .forEach((r) => {
        if (!map.has(r.date)) map.set(r.date, new Set());
        map.get(r.date)!.add(r.staffUid);
      });
    data.workSchedules
      .filter((w) => w.shiftType === 'do')
      .forEach((w) => {
        if (!map.has(w.date)) map.set(w.date, new Set());
        map.get(w.date)!.add(w.staffUid);
      });
    return map;
  }, [data.shiftRegistrations, data.workSchedules]);

  // Weekend (Sat & Sun combined) DO registrants per weekKey
  const weekendDoByWeek = useMemo(() => {
    const map = new Map<string, Set<string>>();
    data.shiftRegistrations
      .filter(
        (r) => r.shiftType === 'do' && r.status !== 'rejected' && isWeekendIso(r.date)
      )
      .forEach((r) => {
        const wk = getWeekKey(r.date);
        if (!map.has(wk)) map.set(wk, new Set());
        map.get(wk)!.add(r.staffUid);
      });
    data.workSchedules
      .filter((w) => w.shiftType === 'do' && isWeekendIso(w.date))
      .forEach((w) => {
        const wk = getWeekKey(w.date);
        if (!map.has(wk)) map.set(wk, new Set());
        map.get(wk)!.add(w.staffUid);
      });
    return map;
  }, [data.shiftRegistrations, data.workSchedules]);

  // Approved/scheduled weekend DO staff per weekKey
  const approvedWeekendDoByWeek = useMemo(() => {
    const map = new Map<string, Set<string>>();
    data.shiftRegistrations
      .filter(
        (r) => r.shiftType === 'do' && r.status === 'approved' && isWeekendIso(r.date)
      )
      .forEach((r) => {
        const wk = getWeekKey(r.date);
        if (!map.has(wk)) map.set(wk, new Set());
        map.get(wk)!.add(r.staffUid);
      });
    data.workSchedules
      .filter((w) => w.shiftType === 'do' && isWeekendIso(w.date))
      .forEach((w) => {
        const wk = getWeekKey(w.date);
        if (!map.has(wk)) map.set(wk, new Set());
        map.get(wk)!.add(w.staffUid);
      });
    return map;
  }, [data.shiftRegistrations, data.workSchedules]);

  // Earliest pending weekend DO registration ID per weekKey (gets the standard 1/week slot when none approved yet)
  const firstPendingWeekendDoRegIdByWeek = useMemo(() => {
    const grouped = new Map<string, ShiftRegistration[]>();
    data.shiftRegistrations
      .filter(
        (r) => r.shiftType === 'do' && r.status === 'pending' && isWeekendIso(r.date)
      )
      .forEach((r) => {
        const wk = getWeekKey(r.date);
        const list = grouped.get(wk) || [];
        list.push(r);
        grouped.set(wk, list);
      });
    const map = new Map<string, string>();
    grouped.forEach((list, wk) => {
      list.sort(
        (a, b) =>
          timestampToMs(a.createdAt) - timestampToMs(b.createdAt) ||
          a.id.localeCompare(b.id)
      );
      if (list[0]) map.set(wk, list[0].id);
    });
    return map;
  }, [data.shiftRegistrations]);

  const requiresAdminApproval = (reg: ShiftRegistration): boolean => {
    if (reg.shiftType !== 'do' || !isWeekendIso(reg.date)) return false;
    const wk = getWeekKey(reg.date);
    const approvedSet = approvedWeekendDoByWeek.get(wk);
    if (approvedSet && approvedSet.size >= 1) {
      if (!approvedSet.has(reg.staffUid)) return true;
      return approvedSet.size > 1;
    }
    if (reg.status === 'pending') {
      const firstId = firstPendingWeekendDoRegIdByWeek.get(wk);
      return Boolean(firstId && firstId !== reg.id);
    }
    return false;
  };

  const selectedWeekWeekdayQuota = useMemo(() => {
    const mon = new Date(`${selectedWeekKey1}T00:00:00`);
    return Array.from({ length: 5 }, (_, i) => {
      const date = addDaysIso(mon, i);
      const count = doRegistrantsByDate.get(date)?.size ?? 0;
      return {
        label: WEEKDAY_NAMES[i],
        date,
        count,
        limit: 2,
        isFull: count >= 2,
      };
    });
  }, [selectedWeekKey1, doRegistrantsByDate]);

  const selectedWeekWeekendCount = weekendDoByWeek.get(selectedWeekKey1)?.size ?? 0;

  const day1IsWeekend = Boolean(regDate && isWeekendIso(regDate));
  const day1WeekKey = regDate ? getWeekKey(regDate) : selectedWeekKey1;
  const day1DoCount = regDate
    ? day1IsWeekend
      ? (weekendDoByWeek.get(day1WeekKey)?.size ?? 0)
      : (doRegistrantsByDate.get(regDate)?.size ?? 0)
    : 0;
  const day1DoLimit = day1IsWeekend ? 1 : 2;
  const day1HasMyDo = Boolean(
    regDate &&
      firebaseUser &&
      (day1IsWeekend
        ? weekendDoByWeek.get(day1WeekKey)?.has(firebaseUser.uid)
        : doRegistrantsByDate.get(regDate)?.has(firebaseUser.uid))
  );
  const day1WeekdayDoFull =
    regShift === 'do' && Boolean(regDate) && !day1IsWeekend && !day1HasMyDo && day1DoCount >= 2;
  const day1WeekendNeedsAdmin =
    regShift === 'do' && Boolean(regDate) && day1IsWeekend && !day1HasMyDo && day1DoCount >= 1;

  const day2Active = includeSecondDay && remainingInWeek1 > 1;
  const day2IsWeekend = Boolean(regDate2 && isWeekendIso(regDate2));
  const day2WeekKey = regDate2 ? getWeekKey(regDate2) : selectedWeekKey1;
  const day2DoCount = regDate2
    ? day2IsWeekend
      ? (weekendDoByWeek.get(day2WeekKey)?.size ?? 0)
      : (doRegistrantsByDate.get(regDate2)?.size ?? 0)
    : 0;
  const day2DoLimit = day2IsWeekend ? 1 : 2;
  const day2HasMyDo = Boolean(
    regDate2 &&
      firebaseUser &&
      (day2IsWeekend
        ? weekendDoByWeek.get(day2WeekKey)?.has(firebaseUser.uid)
        : doRegistrantsByDate.get(regDate2)?.has(firebaseUser.uid))
  );
  const day2WeekdayDoFull =
    day2Active &&
    regShift2 === 'do' &&
    Boolean(regDate2) &&
    !day2IsWeekend &&
    !day2HasMyDo &&
    day2DoCount >= 2;
  const day2WeekendNeedsAdmin =
    day2Active &&
    regShift2 === 'do' &&
    Boolean(regDate2) &&
    day2IsWeekend &&
    !day2HasMyDo &&
    day2DoCount >= 1;

  const availableYears = useMemo(() => {
    const set = new Set<string>([
      String(new Date().getFullYear() - 1),
      String(new Date().getFullYear()),
      String(new Date().getFullYear() + 1),
    ]);
    data.shiftRegistrations.forEach((r) => {
      if (r.date && r.date.length >= 4) set.add(r.date.slice(0, 4));
    });
    return Array.from(set).sort().reverse();
  }, [data.shiftRegistrations]);

  const handleSubmitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !account) return;
    setRegError(null);
    setRegSuccess(null);

    const date1 = sanitizeDateStr(regDate, '');
    if (!date1) {
      setRegError('Vui lòng chọn ngày làm việc hợp lệ.');
      return;
    }

    const entries: { date: string; shift: ShiftType }[] = [
      { date: date1, shift: regShift },
    ];

    if (includeSecondDay && remainingInWeek1 > 1) {
      const date2 = sanitizeDateStr(regDate2, '');
      if (!date2) {
        setRegError('Vui lòng chọn ngày thứ 2 hợp lệ hoặc bỏ chọn mục ngày thứ 2.');
        return;
      }
      if (date2 === date1) {
        setRegError('Ngày đăng ký thứ 2 phải khác ngày đăng ký thứ 1.');
        return;
      }
      entries.push({ date: date2, shift: regShift2 });
    }

    // Enforce max 2 registered days per staff per week (Mon–Sun) and no duplicate date
    const existingActive = data.shiftRegistrations.filter(
      (r) => r.staffUid === firebaseUser.uid && r.status !== 'rejected'
    );

    for (const entry of entries) {
      if (existingActive.some((r) => r.date === entry.date)) {
        setRegError(
          `Ngày ${formatVnDate(entry.date)} bạn đã gửi đăng ký trước đó. Vui lòng chọn ngày khác hoặc xoá đăng ký đang chờ.`
        );
        return;
      }
    }

    const countsByWeek = new Map<string, number>();
    existingActive.forEach((r) => {
      const wk = getWeekKey(r.date);
      countsByWeek.set(wk, (countsByWeek.get(wk) || 0) + 1);
    });

    for (const entry of entries) {
      const wk = getWeekKey(entry.date);
      const nextCount = (countsByWeek.get(wk) || 0) + 1;
      if (nextCount > 2) {
        const monIso = wk;
        const sunIso = addDaysIso(new Date(`${wk}T00:00:00`), 6);
        setRegError(
          `Mỗi nhân sự chỉ được đăng ký tối đa 2 ngày trong tuần (${formatVnDate(monIso)} – ${formatVnDate(sunIso)}).`
        );
        return;
      }
      countsByWeek.set(wk, nextCount);
    }

    // Enforce weekly day-off (DO) headcount limit:
    // - Mon–Fri: strictly max 2/day
    // - Sat & Sun: standard max 1/week; >1 allowed to submit but requires Admin approval
    let hasWeekendOverflow = false;
    const simulatedWeekendStaffByWeek = new Map<string, Set<string>>();
    weekendDoByWeek.forEach((set, wk) => {
      simulatedWeekendStaffByWeek.set(wk, new Set(set));
    });

    for (const entry of entries) {
      if (entry.shift === 'do') {
        if (!isWeekendIso(entry.date)) {
          const existingSet = doRegistrantsByDate.get(entry.date);
          const currentCount = existingSet?.size ?? 0;
          const alreadyIncluded = existingSet?.has(firebaseUser.uid) ?? false;
          if (!alreadyIncluded && currentCount >= 2) {
            const dayLabel = getWeekdayLabel(entry.date);
            setRegError(
              `Ngày ${formatVnDate(entry.date)} (${dayLabel}) đã đủ tối đa 2/2 người đăng ký ngày nghỉ hàng tuần (DO). Vui lòng chọn ngày hoặc ca khác.`
            );
            return;
          }
        } else {
          const wk = getWeekKey(entry.date);
          const wkSet = simulatedWeekendStaffByWeek.get(wk) || new Set<string>();
          if (!wkSet.has(firebaseUser.uid) && wkSet.size >= 1) {
            hasWeekendOverflow = true;
          }
          wkSet.add(firebaseUser.uid);
          simulatedWeekendStaffByWeek.set(wk, wkSet);
        }
      }
    }

    setSaving(true);
    const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
    const batch = writeBatch(db);

    try {
      for (const entry of entries) {
        const id = generateSafeId('reg');
        batch.set(doc(db, 'shiftRegistrations', id), {
          staffUid: firebaseUser.uid,
          staffName: clampStr(account.displayName, 100),
          department: clampStr(account.department || DEPARTMENTS[0], 80),
          date: entry.date,
          shiftType: entry.shift,
          note: clampStr(regNote, 300),
          status: 'pending',
          memberUids: members,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      setRegNote('');
      setRegSuccess(
        hasWeekendOverflow
          ? `Đã gửi đăng ký ${entries.length} ngày làm việc. Lưu ý: đăng ký nghỉ hàng tuần vào Thứ 7 / Chủ nhật vượt quá 1 người/tuần phải được vai trò Quản trị (Admin) phê duyệt.`
          : `Đã gửi đăng ký ${entries.length} ngày làm việc thành công.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'shiftRegistrations');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteReg = async (reg: ShiftRegistration) => {
    try {
      await deleteDoc(doc(db, 'shiftRegistrations', reg.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `shiftRegistrations/${reg.id}`);
    }
  };

  const approveSingleRegistration = async (reg: ShiftRegistration) => {
    if (!firebaseUser) return;
    await updateDoc(doc(db, 'shiftRegistrations', reg.id), {
      status: 'approved',
      updatedAt: serverTimestamp(),
    });

    const schId = generateSafeId('sch');
    const meta = getShiftMeta(reg.shiftType);
    await setDoc(doc(db, 'workSchedules', schId), {
      staffUid: reg.staffUid,
      staffName: clampStr(reg.staffName, 100),
      department: clampStr(reg.department, 80),
      date: reg.date,
      shiftType: reg.shiftType,
      startTime: meta.startTime,
      endTime: meta.endTime,
      isPublished: true,
      sourceRegId: reg.id,
      note: clampStr(reg.note, 300),
      isTrucDam: false,
      memberUids: sanitizeUidList([firebaseUser.uid, reg.staffUid, ...workspaceMemberUids], 50),
      createdBy: firebaseUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  };

  const handleApproveReg = async (reg: ShiftRegistration) => {
    if (!firebaseUser) return;
    setApprovalNotice(null);
    if (requiresAdminApproval(reg) && !isAdmin) {
      setApprovalNotice(
        `Đăng ký nghỉ hàng tuần của ${reg.staffName} (${formatVnDate(reg.date)}) vượt mức 1 người/tuần vào Thứ 7 & Chủ nhật nên phải được vai trò Quản trị (Admin) duyệt.`
      );
      return;
    }
    setSaving(true);
    try {
      await approveSingleRegistration(reg);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `shiftRegistrations/${reg.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRejectReg = async (reg: ShiftRegistration) => {
    try {
      await updateDoc(doc(db, 'shiftRegistrations', reg.id), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `shiftRegistrations/${reg.id}`);
    }
  };

  const handleApproveAllPending = async () => {
    if (!firebaseUser) return;
    setApprovalNotice(null);
    const pending = filteredRegistrations.filter((r) => r.status === 'pending');
    const eligible = pending.filter((r) => !requiresAdminApproval(r) || isAdmin);
    const skipped = pending.length - eligible.length;
    if (eligible.length === 0 && skipped > 0) {
      setApprovalNotice(
        `${skipped} đăng ký nghỉ hàng tuần vào Thứ 7/Chủ nhật (>1 người/tuần) đang chờ vai trò Quản trị (Admin) phê duyệt.`
      );
      return;
    }
    setSaving(true);
    try {
      for (const reg of eligible) {
        await approveSingleRegistration(reg);
      }
      if (skipped > 0) {
        setApprovalNotice(
          `Đã duyệt ${eligible.length} đăng ký. Còn ${skipped} đăng ký nghỉ T7/CN vượt định mức cần vai trò Quản trị (Admin) duyệt.`
        );
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'shiftRegistrations');
    } finally {
      setSaving(false);
    }
  };

  const openCreateScheduleModal = (staffUid?: string, dateIso?: string) => {
    const defaultUid =
      staffUid ||
      sortedAllMatrixStaff[0]?.uid ||
      firebaseUser?.uid ||
      '';
    const defaultDate = dateIso || weekDays[0]?.date || todayIsoDate();
    const defaultShift: ShiftType = 'ca_sang';
    setEditingSchedule(null);
    setAssignStaffUid(defaultUid);
    setAssignDate(defaultDate);
    setAssignShift(defaultShift);
    setAssignStart(SHIFT_META[defaultShift].startTime);
    setAssignEnd(SHIFT_META[defaultShift].endTime);
    setAssignNote('');
    setAssignIsTrucDam(quickBrushTrucDam);
    setShowAssignModal(true);
  };

  const openEditScheduleModal = (sch: WorkSchedule) => {
    const meta = getShiftMeta(sch.shiftType);
    setEditingSchedule(sch);
    setAssignStaffUid(sch.staffUid);
    setAssignDate(sch.date);
    setAssignShift(sch.shiftType);
    setAssignStart(meta.isOffDay ? meta.startTime : sch.startTime || meta.startTime);
    setAssignEnd(meta.isOffDay ? meta.endTime : sch.endTime || meta.endTime);
    setAssignNote(sch.note || '');
    setAssignIsTrucDam(!meta.isOffDay && Boolean(sch.isTrucDam));
    setShowAssignModal(true);
  };

  const handleSaveManualSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !canAssignInMatrix) return;

    const matrixMatch = matrixStaff.find((m) => m.uid === assignStaffUid);
    const staffRecord = staffList.find((s) => s.uid === assignStaffUid);
    const staff = {
      uid: assignStaffUid || firebaseUser.uid,
      displayName:
        staffRecord?.displayName ||
        matrixMatch?.name ||
        account?.displayName ||
        'Nhân sự',
      department:
        staffRecord?.department ||
        matrixMatch?.dept ||
        account?.department ||
        DEPARTMENTS[0],
    };

    const meta = getShiftMeta(assignShift);
    const startVal = meta.isOffDay
      ? '00:00'
      : sanitizeTimeStr(assignStart, meta.startTime);
    const endVal = meta.isOffDay ? '00:00' : sanitizeTimeStr(assignEnd, meta.endTime);
    const safeDate = sanitizeDateStr(assignDate, todayIsoDate());
    const finalIsTrucDam = meta.isOffDay ? false : assignIsTrucDam;

    setSaving(true);
    try {
      if (editingSchedule) {
        await updateDoc(doc(db, 'workSchedules', editingSchedule.id), {
          staffUid: staff.uid,
          staffName: clampStr(staff.displayName || 'Nhân sự', 100),
          department: clampStr(staff.department || '', 80),
          date: safeDate,
          shiftType: assignShift,
          startTime: startVal,
          endTime: endVal,
          isPublished: editingSchedule.isPublished ?? true,
          note: clampStr(assignNote, 300),
          isTrucDam: finalIsTrucDam,
          memberUids: sanitizeUidList(
            [firebaseUser.uid, staff.uid, ...workspaceMemberUids],
            50
          ),
          updatedAt: serverTimestamp(),
        });
        setMatrixNotice({
          type: 'success',
          text: `Đã cập nhật ${meta.label}${finalIsTrucDam ? ' (Trực đàm - TĐ)' : ''} cho ${staff.displayName} (${formatVnDate(safeDate)}).`,
        });
      } else {
        const id = generateSafeId('sch');
        await setDoc(doc(db, 'workSchedules', id), {
          staffUid: staff.uid,
          staffName: clampStr(staff.displayName || 'Nhân sự', 100),
          department: clampStr(staff.department || '', 80),
          date: safeDate,
          shiftType: assignShift,
          startTime: startVal,
          endTime: endVal,
          isPublished: true,
          sourceRegId: '',
          note: clampStr(assignNote, 300),
          isTrucDam: finalIsTrucDam,
          memberUids: sanitizeUidList(
            [firebaseUser.uid, staff.uid, ...workspaceMemberUids],
            50
          ),
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setMatrixNotice({
          type: 'success',
          text: `Đã phân công ${meta.label}${finalIsTrucDam ? ' (Trực đàm - TĐ)' : ''} cho ${staff.displayName} (${formatVnDate(safeDate)}).`,
        });
      }
      setShowAssignModal(false);
      setEditingSchedule(null);
      setAssignNote('');
      setAssignIsTrucDam(false);
    } catch (err) {
      handleFirestoreError(
        err,
        editingSchedule ? OperationType.UPDATE : OperationType.CREATE,
        editingSchedule ? `workSchedules/${editingSchedule.id}` : 'workSchedules'
      );
      setMatrixNotice({
        type: 'error',
        text: 'Không thể lưu phân công ca. Vui lòng kiểm tra quyền hoặc thử lại.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleQuickAssignCell = async (
    person: ScheduleMatrixStaffItem,
    dateIso: string,
    shiftType: ShiftType
  ) => {
    if (!firebaseUser || !canAssignInMatrix) return;

    const existingSameShift = data.workSchedules.find(
      (s) =>
        s.staffUid === person.uid &&
        s.date === dateIso &&
        s.shiftType === shiftType
    );
    const meta = getShiftMeta(shiftType);
    if (existingSameShift) {
      setMatrixNotice({
        type: 'info',
        text: `${person.name} đã được phân công ${meta.label} ngày ${formatVnDate(dateIso)}. Bấm vào thẻ ca để chỉnh sửa.`,
      });
      return;
    }

    const staffRecord = staffList.find((s) => s.uid === person.uid);
    const cellKey = `${person.uid}_${dateIso}`;
    const id = generateSafeId('sch');
    const finalIsTrucDam = meta.isOffDay ? false : quickBrushTrucDam;

    setSavingCellKey(cellKey);
    try {
      await setDoc(doc(db, 'workSchedules', id), {
        staffUid: person.uid,
        staffName: clampStr(person.name || 'Nhân sự', 100),
        department: clampStr(staffRecord?.department || person.dept || '', 80),
        date: sanitizeDateStr(dateIso, todayIsoDate()),
        shiftType,
        startTime: meta.isOffDay ? '00:00' : meta.startTime,
        endTime: meta.isOffDay ? '00:00' : meta.endTime,
        isPublished: true,
        sourceRegId: '',
        note: '',
        isTrucDam: finalIsTrucDam,
        memberUids: sanitizeUidList(
          [firebaseUser.uid, person.uid, ...workspaceMemberUids],
          50
        ),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setMatrixNotice({
        type: 'success',
        text: `Đã gán nhanh ${meta.short}${finalIsTrucDam ? ' · TĐ' : ''} cho ${person.name} (${formatVnDate(dateIso)}).`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `workSchedules/${id}`);
      setMatrixNotice({
        type: 'error',
        text: 'Không thể gán nhanh ca làm việc. Vui lòng thử lại.',
      });
    } finally {
      setSavingCellKey((prev) => (prev === cellKey ? null : prev));
    }
  };

  const handleDeleteSchedule = async (sch: WorkSchedule) => {
    try {
      await deleteDoc(doc(db, 'workSchedules', sch.id));
      if (editingSchedule?.id === sch.id) {
        setShowAssignModal(false);
        setEditingSchedule(null);
      }
      setMatrixNotice({
        type: 'info',
        text: `Đã xoá ${getShiftMeta(sch.shiftType).label} của ${sch.staffName} (${formatVnDate(sch.date)}).`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `workSchedules/${sch.id}`);
    }
  };

  const handleExportWeekExcel = () => {
    const dateSet = new Set(weekDays.map((d) => d.date));
    const staffMap = new Map(matrixStaff.map((p) => [p.uid, p]));
    const visibleUidSet = new Set(visibleMatrixStaff.map((p) => p.uid));
    const orderIndex = new Map(visibleMatrixStaff.map((p, idx) => [p.uid, idx]));

    const rows = data.workSchedules
      .filter((s) => dateSet.has(s.date) && (visibleUidSet.size === 0 || visibleUidSet.has(s.staffUid)))
      .sort(
        (a, b) =>
          (orderIndex.get(a.staffUid) ?? 999) - (orderIndex.get(b.staffUid) ?? 999) ||
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime)
      )
      .map((s) => {
        const meta = getShiftMeta(s.shiftType);
        const person = staffMap.get(s.staffUid);
        return {
          'Ngày': formatVnDate(s.date),
          'Họ và tên': person?.name || s.staffName,
          'Chức vụ': person?.position || s.department,
          'Ca làm việc': meta.label,
          'Trực đàm (TĐ)': s.isTrucDam && !meta.isOffDay ? 'TĐ' : '',
          'Giờ bắt đầu': meta.isOffDay ? 'Cả ngày' : s.startTime,
          'Giờ kết thúc': meta.isOffDay ? 'Cả ngày' : s.endTime,
          'Trạng thái': s.isPublished ? 'Đã ban hành' : 'Bản nháp',
          'Ghi chú': s.note,
        };
      });

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'LichLamViec');
    XLSX.writeFile(wb, `lich-lam-viec-tuan-${weekDays[0].date}.xlsx`);
  };

  const filteredRegistrations = useMemo(() => {
    const visible = data.shiftRegistrations.filter(
      (r) => canManage || r.staffUid === firebaseUser?.uid
    );

    const filtered = visible.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (dateFilterMode === 'day' && filterDay) return r.date === filterDay;
      if (dateFilterMode === 'month' && filterMonth) return r.date.startsWith(filterMonth);
      if (dateFilterMode === 'year' && filterYear) return r.date.startsWith(filterYear);
      return true;
    });

    return filtered.sort((a, b) => {
      const startA = getShiftMeta(a.shiftType).startTime;
      const startB = getShiftMeta(b.shiftType).startTime;
      const createdA = timestampToMs(a.createdAt);
      const createdB = timestampToMs(b.createdAt);

      if (sortOrder === 'date_asc') {
        return (
          a.date.localeCompare(b.date) ||
          startA.localeCompare(startB) ||
          createdA - createdB
        );
      }
      if (sortOrder === 'date_desc') {
        return (
          b.date.localeCompare(a.date) ||
          startA.localeCompare(startB) ||
          createdB - createdA
        );
      }
      if (sortOrder === 'created_desc') {
        return createdB - createdA || b.date.localeCompare(a.date);
      }
      return createdA - createdB || a.date.localeCompare(b.date);
    });
  }, [
    data.shiftRegistrations,
    canManage,
    firebaseUser?.uid,
    statusFilter,
    dateFilterMode,
    filterDay,
    filterMonth,
    filterYear,
    sortOrder,
  ]);

  const pendingInFiltered = filteredRegistrations.filter((r) => r.status === 'pending');

  // Build list of unique staff in matrix with Họ và tên + Chức vụ
  const matrixStaff = useMemo<ScheduleMatrixStaffItem[]>(() => {
    const map = new Map<string, ScheduleMatrixStaffItem>();
    staffList.forEach((s) => {
      const resolvedPosition =
        s.position ||
        (s.uid === account?.uid ? account.position : '') ||
        s.department ||
        'Nhân viên';
      map.set(s.uid, {
        uid: s.uid,
        name: s.displayName,
        position: resolvedPosition,
        dept: s.department,
      });
    });
    data.workSchedules.forEach((w) => {
      if (!map.has(w.staffUid)) {
        map.set(w.staffUid, {
          uid: w.staffUid,
          name: w.staffName,
          position: w.department || 'Nhân sự',
          dept: w.department,
        });
      }
    });
    if (firebaseUser && account && !map.has(firebaseUser.uid)) {
      map.set(firebaseUser.uid, {
        uid: firebaseUser.uid,
        name: account.displayName,
        position: account.position || account.department || 'Nhân viên',
        dept: account.department,
      });
    }
    return Array.from(map.values());
  }, [staffList, data.workSchedules, firebaseUser, account]);

  const weeklyShiftCountsByStaff = useMemo(() => {
    const dateSet = new Set(weekDays.map((d) => d.date));
    const counts = new Map<string, number>();
    for (const s of data.workSchedules) {
      if (!dateSet.has(s.date)) continue;
      counts.set(s.staffUid, (counts.get(s.staffUid) || 0) + 1);
    }
    return counts;
  }, [data.workSchedules, weekDays]);

  const availablePositions = useMemo(() => {
    const set = new Set<string>();
    matrixStaff.forEach((p) => {
      if (p.position?.trim()) set.add(p.position.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [matrixStaff]);

  const sortedAllMatrixStaff = useMemo(() => {
    const customIndex = new Map(customStaffOrder.map((uid, idx) => [uid, idx]));
    const list = [...matrixStaff];
    list.sort((a, b) => {
      if (staffSortMode === 'name_asc') {
        return a.name.localeCompare(b.name, 'vi');
      }
      if (staffSortMode === 'name_desc') {
        return b.name.localeCompare(a.name, 'vi');
      }
      if (staffSortMode === 'position_asc') {
        return a.position.localeCompare(b.position, 'vi') || a.name.localeCompare(b.name, 'vi');
      }
      if (staffSortMode === 'shifts_desc') {
        const diff =
          (weeklyShiftCountsByStaff.get(b.uid) || 0) -
          (weeklyShiftCountsByStaff.get(a.uid) || 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name, 'vi');
      }
      const idxA = customIndex.get(a.uid);
      const idxB = customIndex.get(b.uid);
      if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
      if (idxA !== undefined) return -1;
      if (idxB !== undefined) return 1;
      return a.name.localeCompare(b.name, 'vi');
    });
    return list;
  }, [matrixStaff, staffSortMode, customStaffOrder, weeklyShiftCountsByStaff]);

  const hiddenStaffSet = useMemo(() => new Set(hiddenStaffUids), [hiddenStaffUids]);

  const visibleMatrixStaff = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    return sortedAllMatrixStaff.filter((p) => {
      if (hiddenStaffSet.has(p.uid)) return false;
      if (positionFilter !== 'all' && p.position !== positionFilter) return false;
      if (onlyScheduledThisWeek && (weeklyShiftCountsByStaff.get(p.uid) || 0) === 0) {
        return false;
      }
      if (q) {
        const hay = `${p.name} ${p.position}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    sortedAllMatrixStaff,
    hiddenStaffSet,
    positionFilter,
    onlyScheduledThisWeek,
    weeklyShiftCountsByStaff,
    staffSearch,
  ]);

  const toggleStaffVisibility = (uid: string) => {
    setHiddenStaffUids((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const moveStaffInOrder = (
    uid: string,
    direction: -1 | 1,
    onlyAmongVisible = false
  ) => {
    const fullOrderedUids = sortedAllMatrixStaff.map((p) => p.uid);
    const currentIdx = fullOrderedUids.indexOf(uid);
    if (currentIdx === -1) return;

    let targetIdx = currentIdx + direction;
    if (onlyAmongVisible) {
      const visibleUidSet = new Set(visibleMatrixStaff.map((p) => p.uid));
      while (
        targetIdx >= 0 &&
        targetIdx < fullOrderedUids.length &&
        !visibleUidSet.has(fullOrderedUids[targetIdx])
      ) {
        targetIdx += direction;
      }
    }

    if (targetIdx < 0 || targetIdx >= fullOrderedUids.length) return;
    const next = [...fullOrderedUids];
    [next[currentIdx], next[targetIdx]] = [next[targetIdx], next[currentIdx]];
    setStaffSortMode('custom');
    setCustomStaffOrder(next);
  };

  const hasUnsavedMatrixConfig = useMemo(() => {
    if (!sharedMatrixConfig) {
      return (
        staffSortMode !== 'custom' ||
        customStaffOrder.length > 0 ||
        hiddenStaffUids.length > 0
      );
    }
    return (
      staffSortMode !== sharedMatrixConfig.sortMode ||
      !arraysEqual(
        sanitizeUidList(customStaffOrder, 100),
        sanitizeUidList(sharedMatrixConfig.customOrder || [], 100)
      ) ||
      !arraysEqual(
        sanitizeUidList(hiddenStaffUids, 100),
        sanitizeUidList(sharedMatrixConfig.hiddenUids || [], 100)
      )
    );
  }, [sharedMatrixConfig, staffSortMode, customStaffOrder, hiddenStaffUids]);

  const handleResetToSharedMatrixConfig = () => {
    if (!sharedMatrixConfig) {
      setStaffSortMode('name_asc');
      setCustomStaffOrder([]);
      setHiddenStaffUids([]);
      return;
    }
    setStaffSortMode(sharedMatrixConfig.sortMode || 'custom');
    setCustomStaffOrder(
      Array.isArray(sharedMatrixConfig.customOrder) ? sharedMatrixConfig.customOrder : []
    );
    setHiddenStaffUids(
      Array.isArray(sharedMatrixConfig.hiddenUids) ? sharedMatrixConfig.hiddenUids : []
    );
  };

  const handleSaveSharedMatrixConfig = async () => {
    if (!firebaseUser || !canAssignInMatrix) return;

    const effectiveOrder =
      staffSortMode === 'custom' && customStaffOrder.length === 0
        ? sortedAllMatrixStaff.map((p) => p.uid)
        : customStaffOrder;
    const cleanOrder = sanitizeUidList(effectiveOrder, 100);
    const cleanHidden = sanitizeUidList(hiddenStaffUids, 100);
    const allMemberUids = sanitizeUidList(
      [firebaseUser.uid, ...workspaceMemberUids, ...staffList.map((s) => s.uid)],
      50
    );
    const updaterName = clampStr(
      account?.displayName || firebaseUser.email?.split('@')[0] || 'Quản lý',
      100
    );

    setSavingMatrixConfig(true);
    const configRef = doc(db, 'scheduleConfigs', 'weekly_matrix');
    try {
      const existingSnap = await getDoc(configRef);
      if (existingSnap.exists()) {
        await updateDoc(configRef, {
          sortMode: staffSortMode,
          customOrder: cleanOrder,
          hiddenUids: cleanHidden,
          memberUids: allMemberUids,
          updatedBy: firebaseUser.uid,
          updatedByName: updaterName,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(configRef, {
          sortMode: staffSortMode,
          customOrder: cleanOrder,
          hiddenUids: cleanHidden,
          memberUids: allMemberUids,
          createdBy: firebaseUser.uid,
          updatedBy: firebaseUser.uid,
          updatedByName: updaterName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setCustomStaffOrder(cleanOrder);
      setHiddenStaffUids(cleanHidden);
      setMatrixNotice({
        type: 'success',
        text: `Đã lưu & đồng bộ hiển thị (${visibleMatrixStaff.length}/${sortedAllMatrixStaff.length} nhân sự) trên toàn bộ hệ thống.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'scheduleConfigs/weekly_matrix');
      setMatrixNotice({
        type: 'error',
        text: 'Không thể lưu cấu hình đồng bộ hệ thống. Vui lòng thử lại.',
      });
    } finally {
      setSavingMatrixConfig(false);
    }
  };

  const handleOpenImagePreview = async (
    notesFlag = includeNotesInImage,
    layoutFlag = imageLayout
  ) => {
    setShowImageModal(true);
    setGeneratingImage(true);
    try {
      const dataUrl = await renderWeeklyScheduleImageDataUrl({
        staff: visibleMatrixStaff,
        weekDays,
        schedules: data.workSchedules,
        showNotes: notesFlag,
        layout: layoutFlag,
      });
      setImagePreviewUrl(dataUrl);
    } catch (err) {
      setShowImageModal(false);
      setMatrixNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tạo hình ảnh lịch làm việc.',
      });
    } finally {
      setGeneratingImage(false);
    }
  };

  const canMobileShare = useMemo(() => canShareImageFiles(), []);

  const getScheduleImageFilename = () =>
    `lich-lam-viec-tuan-${weekDays[0]?.date || todayIsoDate()}${
      imageLayout === 'mobile' ? '-dien-thoai' : ''
    }`;

  const handleDownloadScheduleImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await downloadImageFile(imagePreviewUrl, getScheduleImageFilename());
    if (!res.ok && res.error) {
      setMatrixNotice({ type: 'error', text: res.error });
    }
  };

  const handleShareScheduleImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await shareImageFile(
      imagePreviewUrl,
      getScheduleImageFilename(),
      `Lịch làm việc tuần ${formatVnDate(weekDays[0]?.date || todayIsoDate())}`
    );
    if (!res.ok && !res.cancelled && res.error) {
      setMatrixNotice({ type: 'error', text: res.error });
    }
  };

  const selectedWeekSunIso = addDaysIso(new Date(`${selectedWeekKey1}T00:00:00`), 6);

  const activeMatrixFilterCount =
    (staffSearch.trim() ? 1 : 0) +
    (positionFilter !== 'all' ? 1 : 0) +
    (onlyScheduledThisWeek ? 1 : 0) +
    (staffSortMode !== 'custom' ? 1 : 0) +
    (hiddenStaffUids.length > 0 ? 1 : 0);

  return (
    <div className="space-y-4">
      {/* Header & Segmented Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200/80 bg-slate-100/90 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('register')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'register'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Đăng ký lịch làm việc
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('matrix')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'matrix'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Tổng hợp &amp; Lịch tuần chính thức
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
          {activeTab === 'register' && (
            <>
              <button
                type="button"
                onClick={() => void handleOpenImagePreview()}
                className="inline-flex items-center gap-2 rounded-lg border border-sky-200/80 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
              >
                <ImageIcon className="h-3.5 w-3.5" />
                <span>Xuất ảnh lịch làm việc</span>
              </button>
              <button
                type="button"
                onClick={handleExportWeekExcel}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Xuất lịch tuần Excel</span>
              </button>
            </>
          )}
          {canAssignInMatrix && (
            <button
              type="button"
              onClick={() => openCreateScheduleModal()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Phân công ca</span>
            </button>
          )}
        </div>
      </div>

      {activeTab === 'register' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Registration Form (Max 2 days per staff per week) */}
          <div className="lg:col-span-4">
            <form
              onSubmit={handleSubmitRegistration}
              className="rounded-xl border border-slate-200/80 bg-white p-5 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold tracking-tight text-slate-900">
                  Gửi đăng ký lịch làm việc
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  Đăng ký tối đa{' '}
                  <span className="font-semibold text-slate-800">2 ngày / tuần</span>. Nghỉ hàng
                  tuần (DO): tối đa{' '}
                  <span className="font-semibold text-slate-800">2 người</span> (Thứ 2 – Thứ 6),{' '}
                  <span className="font-semibold text-slate-800">Thứ 7 &amp; Chủ nhật tối đa 1 người/tuần</span>{' '}
                  (nhiều hơn 1 người phải được vai trò Quản trị duyệt).
                </p>
                <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-xs text-slate-700">
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      Tuần{' '}
                      <span className="font-mono tabular-nums">
                        {formatVnDate(selectedWeekKey1).slice(0, 5)} –{' '}
                        {formatVnDate(selectedWeekSunIso).slice(0, 5)}
                      </span>
                    </span>
                    <span>
                      Cá nhân:{' '}
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          remainingInWeek1 === 0 ? 'text-amber-700' : 'text-sky-700'
                        }`}
                      >
                        {usedInSelectedWeek1}/2 ngày
                      </span>
                    </span>
                  </div>
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-slate-500">
                      Suất nghỉ hàng tuần (DO) trong tuần:
                    </div>
                    <div className="grid grid-cols-7 divide-x divide-slate-200/80 overflow-hidden rounded-lg border border-slate-200/80 bg-white text-center">
                      {selectedWeekWeekdayQuota.map((q) => (
                        <div
                          key={q.date}
                          title={`${q.label} (${formatVnDate(q.date)}): ${q.count}/2 người nghỉ DO`}
                          className={`px-1 py-1.5 ${
                            q.isFull
                              ? 'bg-red-50 text-red-700'
                              : 'bg-white text-slate-700'
                          }`}
                        >
                          <div className="text-xs font-semibold">{q.label}</div>
                          <div className="font-mono text-xs tabular-nums">
                            {q.count}/2
                          </div>
                        </div>
                      ))}
                      <div
                        title={`Thứ 7 & Chủ nhật: ${selectedWeekWeekendCount}/1 người/tuần (>1 cần Quản trị duyệt)`}
                        className={`col-span-2 px-1 py-1.5 ${
                          selectedWeekWeekendCount > 1
                            ? 'bg-amber-50 text-amber-800'
                            : selectedWeekWeekendCount === 1
                              ? 'bg-amber-50/50 text-amber-700'
                              : 'bg-white text-slate-700'
                        }`}
                      >
                        <div className="text-xs font-semibold">T7 &amp; CN</div>
                        <div className="font-mono text-xs tabular-nums">
                          {selectedWeekWeekendCount}/1 tuần
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {regError && (
                <div className="rounded-lg border border-red-200/80 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {regError}
                </div>
              )}

              {regSuccess && (
                <div className="rounded-lg border border-sky-200/80 bg-sky-50 px-3 py-2 text-xs text-sky-800">
                  {regSuccess}
                </div>
              )}

              {/* Day 1 */}
              <div className="space-y-3 border-t border-slate-100 pt-4">
                <div className="text-xs font-semibold text-slate-800">Ngày đăng ký 1</div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngày làm việc / nghỉ
                  </label>
                  <input
                    type="date"
                    required
                    value={regDate}
                    onChange={(e) => {
                      setRegDate(e.target.value);
                      setRegError(null);
                    }}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ca đăng ký
                  </label>
                  <select
                    value={regShift}
                    onChange={(e) => setRegShift(e.target.value as ShiftType)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    {ACTIVE_SHIFT_TYPES.map((k) => {
                      const meta = SHIFT_META[k];
                      return (
                        <option key={k} value={k}>
                          {meta.isOffDay
                            ? meta.label
                            : `${meta.label} (${meta.startTime} – ${meta.endTime})`}
                        </option>
                      );
                    })}
                  </select>
                </div>
                {regShift === 'do' && regDate && (
                  <p
                    className={`text-xs leading-snug ${
                      day1WeekdayDoFull
                        ? 'font-medium text-red-700'
                        : day1WeekendNeedsAdmin
                          ? 'font-medium text-amber-700'
                          : 'font-mono tabular-nums text-slate-600'
                    }`}
                  >
                    {day1WeekdayDoFull
                      ? `Đã đủ 2/2 người nghỉ DO vào ${getWeekdayLabel(regDate)} (${formatVnDate(regDate)}).`
                      : day1WeekendNeedsAdmin
                        ? `T7 & CN tuần này đã có ${day1DoCount}/1 người nghỉ DO. Vẫn có thể gửi nhưng cần vai trò Quản trị duyệt.`
                        : day1IsWeekend
                          ? `Suất nghỉ DO (T7 & CN tuần): ${day1DoCount}/${day1DoLimit} người.`
                          : `Suất nghỉ DO (${getWeekdayLabel(regDate)}): ${day1DoCount}/${day1DoLimit} người.`}
                  </p>
                )}
              </div>

              {/* Day 2 (Optional when remaining capacity allows 2 days) */}
              {remainingInWeek1 > 1 && (
                <div className="space-y-3 border-t border-slate-100 pt-4">
                  <label className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                    <span>Ngày đăng ký 2 (cùng lượt)</span>
                    <input
                      type="checkbox"
                      checked={includeSecondDay}
                      onChange={(e) => {
                        setIncludeSecondDay(e.target.checked);
                        setRegError(null);
                      }}
                      className="h-4 w-4 rounded border-slate-300 accent-sky-700"
                    />
                  </label>

                  {includeSecondDay && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Ngày làm việc / nghỉ
                        </label>
                        <input
                          type="date"
                          required
                          value={regDate2}
                          onChange={(e) => {
                            setRegDate2(e.target.value);
                            setRegError(null);
                          }}
                          className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Ca đăng ký
                        </label>
                        <select
                          value={regShift2}
                          onChange={(e) => setRegShift2(e.target.value as ShiftType)}
                          className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                        >
                          {ACTIVE_SHIFT_TYPES.map((k) => {
                            const meta = SHIFT_META[k];
                            return (
                              <option key={k} value={k}>
                                {meta.isOffDay
                                  ? meta.label
                                  : `${meta.label} (${meta.startTime} – ${meta.endTime})`}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      {regShift2 === 'do' && regDate2 && (
                        <p
                          className={`text-xs leading-snug ${
                            day2WeekdayDoFull
                              ? 'font-medium text-red-700'
                              : day2WeekendNeedsAdmin
                                ? 'font-medium text-amber-700'
                                : 'font-mono tabular-nums text-slate-600'
                          }`}
                        >
                          {day2WeekdayDoFull
                            ? `Đã đủ 2/2 người nghỉ DO vào ${getWeekdayLabel(regDate2)} (${formatVnDate(regDate2)}).`
                            : day2WeekendNeedsAdmin
                              ? `T7 & CN tuần này đã có ${day2DoCount}/1 người nghỉ DO. Vẫn có thể gửi nhưng cần vai trò Quản trị duyệt.`
                              : day2IsWeekend
                                ? `Suất nghỉ DO (T7 & CN tuần): ${day2DoCount}/${day2DoLimit} người.`
                                : `Suất nghỉ DO (${getWeekdayLabel(regDate2)}): ${day2DoCount}/${day2DoLimit} người.`}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="border-t border-slate-100 pt-4">
                <label className="block text-xs font-medium text-slate-700">
                  Ghi chú / Nguyện vọng
                </label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={regNote}
                  onChange={(e) => setRegNote(e.target.value)}
                  placeholder="Ví dụ: Đăng ký nghỉ tuần DO vào Thứ 4..."
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={
                  saving ||
                  remainingInWeek1 === 0 ||
                  day1WeekdayDoFull ||
                  day2WeekdayDoFull
                }
                className="w-full rounded-lg bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-50"
              >
                {saving
                  ? 'Đang gửi...'
                  : remainingInWeek1 === 0
                    ? 'Đã đủ 2/2 ngày trong tuần này'
                    : day1WeekdayDoFull || day2WeekdayDoFull
                      ? 'Ngày T2–T6 chọn đã đủ 2/2 người nghỉ DO'
                      : includeSecondDay && remainingInWeek1 > 1
                        ? 'Đăng ký lịch (2 ngày)'
                        : 'Đăng ký lịch làm việc'}
              </button>
            </form>
          </div>

          {/* Registrations List & Approval + Date/Month/Year Filter + Time Sort */}
          <div className="lg:col-span-8">
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
              <div className="space-y-3 border-b border-slate-200/80 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold tracking-tight text-slate-900">
                      Danh sách đăng ký lịch làm việc ({filteredRegistrations.length})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Theo dõi ca, khung giờ, thời điểm gửi đăng ký và tổng hợp lịch làm việc
                    </p>
                  </div>
                  {canManage && pendingInFiltered.length > 0 && (
                    <button
                      type="button"
                      onClick={handleApproveAllPending}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-800 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-900 whitespace-nowrap shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Duyệt tất cả ({pendingInFiltered.length})</span>
                    </button>
                  )}
                </div>

                {/* Filter by Day / Month / Year + Sort by Time */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <select
                    value={dateFilterMode}
                    onChange={(e) =>
                      setDateFilterMode(e.target.value as 'all' | 'day' | 'month' | 'year')
                    }
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                    aria-label="Kiểu lọc thời gian"
                  >
                    <option value="all">Tất cả thời gian</option>
                    <option value="day">Lọc theo ngày</option>
                    <option value="month">Lọc theo tháng</option>
                    <option value="year">Lọc theo năm</option>
                  </select>

                  {dateFilterMode === 'day' && (
                    <input
                      type="date"
                      value={filterDay}
                      onChange={(e) => setFilterDay(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      aria-label="Chọn ngày lọc"
                    />
                  )}

                  {dateFilterMode === 'month' && (
                    <input
                      type="month"
                      value={filterMonth}
                      onChange={(e) => setFilterMonth(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      aria-label="Chọn tháng lọc"
                    />
                  )}

                  {dateFilterMode === 'year' && (
                    <select
                      value={filterYear}
                      onChange={(e) => setFilterYear(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      aria-label="Chọn năm lọc"
                    >
                      {availableYears.map((yr) => (
                        <option key={yr} value={yr}>
                          Năm {yr}
                        </option>
                      ))}
                    </select>
                  )}

                  <select
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(
                        e.target.value as 'all' | 'pending' | 'approved' | 'rejected'
                      )
                    }
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                    aria-label="Lọc trạng thái"
                  >
                    <option value="all">Tất cả trạng thái</option>
                    <option value="pending">Chờ tổng hợp</option>
                    <option value="approved">Đã duyệt vào lịch</option>
                    <option value="rejected">Từ chối</option>
                  </select>

                  <select
                    value={sortOrder}
                    onChange={(e) =>
                      setSortOrder(
                        e.target.value as
                          | 'date_asc'
                          | 'date_desc'
                          | 'created_desc'
                          | 'created_asc'
                      )
                    }
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                    aria-label="Sắp xếp theo thời gian"
                  >
                    <option value="date_asc">Sắp xếp: Ngày &amp; Giờ ca (Sớm → Muộn)</option>
                    <option value="date_desc">Sắp xếp: Ngày &amp; Giờ ca (Mới → Cũ)</option>
                    <option value="created_desc">Sắp xếp: Giờ gửi đăng ký (Mới nhất)</option>
                    <option value="created_asc">Sắp xếp: Giờ gửi đăng ký (Cũ nhất)</option>
                  </select>

                  {(dateFilterMode !== 'all' || statusFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setDateFilterMode('all');
                        setStatusFilter('all');
                      }}
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50"
                    >
                      Đặt lại
                    </button>
                  )}
                </div>
                {approvalNotice && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <span>{approvalNotice}</span>
                    <button
                      type="button"
                      onClick={() => setApprovalNotice(null)}
                      className="shrink-0 text-amber-700 hover:text-amber-900"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              {filteredRegistrations.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  Không có đăng ký lịch làm việc nào khớp với bộ lọc hiện tại.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Nhân sự</th>
                        <th className="px-4 py-3">Ca &amp; Giờ ca</th>
                        <th className="px-4 py-3">Giờ đăng ký</th>
                        <th className="px-4 py-3">Ghi chú</th>
                        <th className="px-4 py-3">Trạng thái</th>
                        <th className="px-4 py-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredRegistrations.map((reg) => {
                        const meta = getShiftMeta(reg.shiftType);
                        const needsAdmin = requiresAdminApproval(reg);
                        const canApproveThis =
                          canManage &&
                          reg.status === 'pending' &&
                          (!needsAdmin || isAdmin);
                        return (
                          <tr key={reg.id} className="transition-colors hover:bg-slate-50/70">
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-900">{reg.staffName}</div>
                              <div className="text-xs text-slate-500">{reg.department}</div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-sm font-medium text-slate-800">
                                {meta.label}
                              </div>
                              <div className="font-mono text-xs tabular-nums text-slate-500">
                                {formatVnDate(reg.date)} · {formatShiftHours(reg.shiftType)}
                              </div>
                            </td>
                            <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                              {formatCreatedTimestamp(reg.createdAt)}
                            </td>
                            <td className="max-w-[180px] truncate px-4 py-3 text-xs text-slate-600">
                              {reg.note || '—'}
                            </td>
                            <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                              {reg.status === 'approved' && (
                                <span className="text-sky-700">Đã duyệt vào lịch</span>
                              )}
                              {reg.status === 'rejected' && (
                                <span className="text-red-700">Từ chối</span>
                              )}
                              {reg.status === 'pending' && (
                                <div>
                                  <span className="text-amber-700">
                                    {needsAdmin ? 'Chờ Quản trị duyệt' : 'Chờ tổng hợp'}
                                  </span>
                                  {needsAdmin && (
                                    <div className="text-xs font-normal text-amber-700/90">
                                      Vượt 1 người DO T7/CN
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                {canManage && reg.status === 'pending' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleApproveReg(reg)}
                                      title={
                                        !canApproveThis
                                          ? 'Chỉ vai trò Quản trị (Admin) mới được duyệt khi >1 người nghỉ DO T7/CN'
                                          : 'Duyệt & Tạo lịch làm việc'
                                      }
                                      className={`rounded-lg border p-1.5 transition-colors ${
                                        canApproveThis
                                          ? 'border-sky-200/80 bg-sky-50 text-sky-700 hover:bg-sky-100'
                                          : 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                                      }`}
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRejectReg(reg)}
                                      title="Từ chối"
                                      className="rounded-lg border border-red-200/80 bg-red-50 p-1.5 text-red-700 transition-colors hover:bg-red-100"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                )}
                                {(canManage ||
                                  (reg.staffUid === firebaseUser?.uid &&
                                    reg.status === 'pending')) && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteReg(reg)}
                                    title="Xoá đăng ký"
                                    className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-red-600"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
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
          </div>
        </div>
      ) : (
        /* Weekly Matrix View */
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
          <div className="space-y-2.5 border-b border-slate-200/80 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div>
                  <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                    Bảng tổng hợp lịch làm việc tuần
                  </h2>
                  <p className="font-mono text-xs text-slate-500 tabular-nums">
                    {formatVnDate(weekDays[0].date)} – {formatVnDate(weekDays[6].date)} · Hiển thị{' '}
                    {visibleMatrixStaff.length}/{sortedAllMatrixStaff.length} nhân sự
                    {!showMatrixFilters && activeMatrixFilterCount > 0 && (
                      <span className="font-sans text-sky-700">
                        {' '}· Đang bật {activeMatrixFilterCount} bộ lọc
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowMatrixFilters((prev) => !prev)}
                    aria-expanded={showMatrixFilters}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      showMatrixFilters || activeMatrixFilterCount > 0
                        ? 'border-sky-300 bg-sky-50/80 text-sky-800 hover:bg-sky-100/80'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>{showMatrixFilters ? 'Thu gọn bộ lọc' : 'Bộ lọc'}</span>
                    {activeMatrixFilterCount > 0 && (
                      <span className="font-mono text-xs font-semibold tabular-nums">
                        ({activeMatrixFilterCount})
                      </span>
                    )}
                    {showMatrixFilters ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {!showMatrixFilters && activeMatrixFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setStaffSearch('');
                        setPositionFilter('all');
                        setOnlyScheduledThisWeek(false);
                        setStaffSortMode('custom');
                        setHiddenStaffUids([]);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Đặt lại</span>
                    </button>
                  )}

                  {!showMatrixFilters && canAssignInMatrix && (hasUnsavedMatrixConfig || !sharedMatrixConfig) && (
                    <button
                      type="button"
                      disabled={savingMatrixConfig}
                      onClick={() => void handleSaveSharedMatrixConfig()}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      <Save className="h-3 w-3" />
                      <span>{savingMatrixConfig ? 'Đang lưu...' : 'Lưu cấu hình'}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => shiftWeek(-7)}
                    className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-50"
                    aria-label="Tuần trước"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekBase(todayIsoDate())}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    Tuần này
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftWeek(7)}
                    className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-50"
                    aria-label="Tuần sau"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenImagePreview()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>Xuất ảnh lịch làm việc</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportWeekExcel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Xuất lịch tuần Excel</span>
                </button>
              </div>
            </div>

            {/* Collapsible Filter, Sort & Show/Hide Staff Toolbar */}
            {showMatrixFilters && (
              <div className="space-y-2.5 border-t border-slate-100 pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={staffSearch}
                        onChange={(e) => setStaffSearch(e.target.value)}
                        placeholder="Tìm họ tên, chức vụ..."
                        className="w-44 rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      />
                    </div>

                    <select
                      value={positionFilter}
                      onChange={(e) => setPositionFilter(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      aria-label="Lọc theo chức vụ"
                    >
                      <option value="all">Tất cả chức vụ</option>
                      {availablePositions.map((pos) => (
                        <option key={pos} value={pos}>
                          {pos}
                        </option>
                      ))}
                    </select>

                    <select
                      value={staffSortMode}
                      onChange={(e) => setStaffSortMode(e.target.value as StaffSortMode)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      aria-label="Sắp xếp thứ tự nhân sự"
                    >
                      <option value="custom">Thứ tự: Tùy chỉnh (↑ / ↓)</option>
                      <option value="name_asc">Thứ tự: Họ và tên (A → Z)</option>
                      <option value="name_desc">Thứ tự: Họ và tên (Z → A)</option>
                      <option value="position_asc">Thứ tự: Chức vụ (A → Z)</option>
                      <option value="shifts_desc">Thứ tự: Nhiều ca tuần này</option>
                    </select>

                    <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={onlyScheduledThisWeek}
                        onChange={(e) => setOnlyScheduledThisWeek(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-700"
                      />
                      <span>Chỉ hiện có ca tuần này</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {hiddenStaffUids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setHiddenStaffUids([])}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100 whitespace-nowrap shrink-0"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Hiện lại {hiddenStaffUids.length} nhân sự đã ẩn</span>
                      </button>
                    )}

                    {canAssignInMatrix && (hasUnsavedMatrixConfig || !sharedMatrixConfig) && (
                      <button
                        type="button"
                        disabled={savingMatrixConfig}
                        onClick={() => void handleSaveSharedMatrixConfig()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>
                          {savingMatrixConfig ? 'Đang đồng bộ...' : 'Lưu & Đồng bộ hệ thống'}
                        </span>
                      </button>
                    )}

                    {!canAssignInMatrix && hasUnsavedMatrixConfig && sharedMatrixConfig && (
                      <button
                        type="button"
                        onClick={handleResetToSharedMatrixConfig}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Theo cấu hình hệ thống</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowStaffManagerPanel((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        showStaffManagerPanel
                          ? 'border-sky-600 bg-sky-50 text-sky-800'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      <span>
                        Ẩn/hiện &amp; Sắp xếp nhân sự ({visibleMatrixStaff.length}/{sortedAllMatrixStaff.length})
                      </span>
                    </button>
                  </div>
                </div>

                {/* Expandable Staff Visibility & Order Manager Panel */}
                {showStaffManagerPanel && (
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-slate-900">
                          Quản lý hiển thị &amp; thứ tự nhân sự trên lịch tuần
                        </p>
                        <p className="text-xs text-slate-500">
                          {sharedMatrixConfig
                            ? `Đang đồng bộ toàn hệ thống · Cập nhật bởi ${sharedMatrixConfig.updatedByName} (${formatCreatedTimestamp(sharedMatrixConfig.updatedAt)})`
                            : 'Chưa lưu cấu hình đồng bộ hệ thống (hiện chỉ áp dụng tạm trên thiết bị này).'}
                        </p>
                        {canAssignInMatrix && hasUnsavedMatrixConfig && (
                          <p className="mt-0.5 text-xs font-medium text-amber-700">
                            Có thay đổi chưa đồng bộ — bấm &ldquo;Lưu &amp; Đồng bộ toàn hệ thống&rdquo; để áp dụng cho tất cả nhân sự.
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setHiddenStaffUids([])}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Hiện tất cả
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setHiddenStaffUids(
                              sortedAllMatrixStaff
                                .filter((p) => (weeklyShiftCountsByStaff.get(p.uid) || 0) === 0)
                                .map((p) => p.uid)
                            )
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Ẩn người chưa có ca
                        </button>
                        <button
                          type="button"
                          onClick={() => setHiddenStaffUids(sortedAllMatrixStaff.map((p) => p.uid))}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Ẩn tất cả
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCustomStaffOrder([]);
                            setStaffSortMode('name_asc');
                          }}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Đặt lại thứ tự A–Z
                        </button>
                        {hasUnsavedMatrixConfig && sharedMatrixConfig && (
                          <button
                            type="button"
                            onClick={handleResetToSharedMatrixConfig}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Hoàn tác</span>
                          </button>
                        )}
                        {canAssignInMatrix && (
                          <button
                            type="button"
                            disabled={savingMatrixConfig}
                            onClick={() => void handleSaveSharedMatrixConfig()}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold text-white shadow-xs transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 ${
                              hasUnsavedMatrixConfig || !sharedMatrixConfig
                                ? 'bg-emerald-700 hover:bg-emerald-800'
                                : 'bg-sky-700 hover:bg-sky-800'
                            }`}
                          >
                            <Save className="h-3 w-3" />
                            <span>
                              {savingMatrixConfig
                                ? 'Đang đồng bộ...'
                                : 'Lưu & Đồng bộ toàn hệ thống'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {sortedAllMatrixStaff.map((person, idx) => {
                        const isHidden = hiddenStaffSet.has(person.uid);
                        const shiftCount = weeklyShiftCountsByStaff.get(person.uid) || 0;
                        return (
                          <div
                            key={person.uid}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              isHidden
                                ? 'border-slate-200/70 bg-slate-100/70 text-slate-400'
                                : 'border-slate-200/80 bg-white text-slate-800'
                            }`}
                          >
                            <label className="flex min-w-0 flex-1 items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={!isHidden}
                                onChange={() => toggleStaffVisibility(person.uid)}
                                className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 accent-sky-700"
                              />
                              <div className="min-w-0">
                                <div className={`truncate font-medium ${isHidden ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                                  {person.name}
                                </div>
                                <div className="truncate text-xs text-slate-500">
                                  {person.position} ·{' '}
                                  <span className="font-mono tabular-nums">{shiftCount} ca</span>
                                </div>
                              </div>
                            </label>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveStaffInOrder(person.uid, -1, false)}
                                title="Đưa lên trên"
                                className="rounded-md border border-slate-200 p-1 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === sortedAllMatrixStaff.length - 1}
                                onClick={() => moveStaffInOrder(person.uid, 1, false)}
                                title="Đưa xuống dưới"
                                className="rounded-md border border-slate-200 p-1 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Inline Matrix Quick Assignment Bar */}
            {canAssignInMatrix && (
              <div className="rounded-lg border border-sky-200/70 bg-sky-50/50 px-3 py-1.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-sky-900 mr-1">
                      <Zap className="h-3 w-3 text-sky-700" />
                      Gán nhanh:
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuickBrushShift(null)}
                      className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        quickBrushShift === null
                          ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      Mở khung nhập
                    </button>
                    {ACTIVE_SHIFT_TYPES.map((shiftKey) => {
                      const meta = SHIFT_META[shiftKey];
                      const active = quickBrushShift === shiftKey;
                      return (
                        <button
                          key={shiftKey}
                          type="button"
                          onClick={() =>
                            setQuickBrushShift((prev) => (prev === shiftKey ? null : shiftKey))
                          }
                          title={`Gán nhanh ${meta.label} (${meta.isOffDay ? 'Cả ngày' : `${meta.startTime}–${meta.endTime}`})`}
                          className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            active
                              ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-sky-400 hover:bg-sky-50'
                          }`}
                        >
                          {meta.short}
                        </button>
                      );
                    })}
                    {(!quickBrushShift || !getShiftMeta(quickBrushShift).isOffDay) && (
                      <button
                        type="button"
                        onClick={() => setQuickBrushTrucDam((prev) => !prev)}
                        title="Kèm phân công Trực đàm (TĐ) khi gán ca"
                        className={`rounded-md border px-2 py-0.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                          quickBrushTrucDam
                            ? 'border-orange-600 bg-orange-600 text-white shadow-xs'
                            : 'border-orange-200 bg-white text-orange-700 hover:bg-orange-50'
                        }`}
                      >
                        + Trực đàm (TĐ)
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-slate-600">
                    {quickBrushShift
                      ? `Đang bật "${SHIFT_META[quickBrushShift].label}"${quickBrushTrucDam && !getShiftMeta(quickBrushShift).isOffDay ? ' + TĐ' : ''}: bấm ô ngày để gán.`
                      : 'Bấm ô trống để thêm ca, hoặc bấm thẻ ca để sửa.'}
                  </p>
                </div>
                {matrixNotice && (
                  <div
                    className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1 text-xs ${
                      matrixNotice.type === 'success'
                        ? 'border-emerald-200/80 bg-emerald-50 text-emerald-800'
                        : matrixNotice.type === 'error'
                        ? 'border-red-200/80 bg-red-50 text-red-800'
                        : 'border-sky-200/80 bg-white text-sky-900'
                    }`}
                  >
                    <span>{matrixNotice.text}</span>
                    <button
                      type="button"
                      onClick={() => setMatrixNotice(null)}
                      className="rounded p-0.5 opacity-70 hover:opacity-100"
                      aria-label="Đóng thông báo"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {visibleMatrixStaff.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 space-y-3">
              <p>Không có nhân sự nào khớp bộ lọc hoặc tất cả nhân sự đang bị ẩn.</p>
              <button
                type="button"
                onClick={() => {
                  setHiddenStaffUids([]);
                  setStaffSearch('');
                  setPositionFilter('all');
                  setOnlyScheduledThisWeek(false);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                Hiện lại toàn bộ nhân sự
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead className="border-b border-slate-200/80 bg-slate-50/80 text-slate-600">
                  <tr>
                    <th className="w-44 px-2.5 py-2 font-semibold">Họ và tên / Chức vụ</th>
                    {weekDays.map((wd) => (
                      <th
                        key={wd.date}
                        className={`px-1.5 py-2 text-center font-semibold ${
                          wd.isWeekend ? 'bg-slate-100/70 text-slate-800' : ''
                        }`}
                      >
                        <div>{wd.label}</div>
                        <div className="font-mono text-xs font-normal text-slate-500 tabular-nums">
                          {formatVnDate(wd.date).slice(0, 5)}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80">
                  {visibleMatrixStaff.map((person, rowIdx) => (
                    <tr key={person.uid} className="group/row align-top transition-colors hover:bg-slate-50/60">
                      <td className="px-2.5 py-1.5">
                        <div className="flex items-start justify-between gap-1">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold leading-tight text-slate-900">
                              {person.name}
                            </div>
                            <div className="mt-0.5 truncate text-xs leading-tight text-slate-500">
                              {person.position}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center opacity-55 transition-opacity group-hover/row:opacity-100">
                            <button
                              type="button"
                              disabled={rowIdx === 0}
                              onClick={() => moveStaffInOrder(person.uid, -1, true)}
                              title="Đưa lên trên"
                              className="rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-25"
                            >
                              <ArrowUp className="h-2.5 w-2.5" />
                            </button>
                            <button
                              type="button"
                              disabled={rowIdx === visibleMatrixStaff.length - 1}
                              onClick={() => moveStaffInOrder(person.uid, 1, true)}
                              title="Đưa xuống dưới"
                              className="rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-25"
                            >
                              <ArrowDown className="h-2.5 w-2.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleStaffVisibility(person.uid)}
                              title="Ẩn nhân sự khỏi lịch"
                              className="rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-red-600"
                            >
                              <EyeOff className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        </div>
                      </td>
                      {weekDays.map((wd) => {
                        const shifts = data.workSchedules
                          .filter((s) => s.staffUid === person.uid && s.date === wd.date)
                          .sort((a, b) => a.startTime.localeCompare(b.startTime));
                        const cellKey = `${person.uid}_${wd.date}`;
                        const isCellSaving = savingCellKey === cellKey;
                        return (
                          <td
                            key={wd.date}
                            className={`group/cell border-l border-slate-100 p-1 align-top ${
                              wd.isWeekend ? 'bg-slate-50/40' : ''
                            }`}
                          >
                            {shifts.length === 0 ? (
                              canAssignInMatrix ? (
                                <button
                                  type="button"
                                  disabled={isCellSaving}
                                  onClick={() => {
                                    if (quickBrushShift) {
                                      void handleQuickAssignCell(person, wd.date, quickBrushShift);
                                    } else {
                                      openCreateScheduleModal(person.uid, wd.date);
                                    }
                                  }}
                                  title={
                                    quickBrushShift
                                      ? `Gán nhanh ${SHIFT_META[quickBrushShift].label} cho ${person.name} (${formatVnDate(wd.date)})`
                                      : `Phân công ca cho ${person.name} (${formatVnDate(wd.date)})`
                                  }
                                  className={`flex min-h-[34px] w-full flex-col items-center justify-center gap-0.5 rounded-md border border-dashed px-1 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                                    quickBrushShift
                                      ? 'border-sky-300 bg-sky-50/40 text-sky-800 hover:border-sky-500 hover:bg-sky-100/70'
                                      : 'border-slate-200 text-slate-400 hover:border-sky-400 hover:bg-sky-50/60 hover:text-sky-700'
                                  }`}
                                >
                                  <Plus className="h-3 w-3" />
                                  <span className="truncate max-w-full leading-none">
                                    {isCellSaving
                                      ? 'Đang gán...'
                                      : quickBrushShift
                                      ? SHIFT_META[quickBrushShift].short
                                      : 'Phân công'}
                                  </span>
                                </button>
                              ) : (
                                <div className="py-1.5 text-center text-slate-300">—</div>
                              )
                            ) : (
                              <div className="space-y-1">
                                {shifts.map((s) => {
                                  const meta = getShiftMeta(s.shiftType);
                                  const isOff = Boolean(meta.isOffDay);
                                  const style = getMatrixShiftStyle(s.shiftType);
                                  return (
                                    <div
                                      key={s.id}
                                      onClick={
                                        canAssignInMatrix
                                          ? () => openEditScheduleModal(s)
                                          : undefined
                                      }
                                      role={canAssignInMatrix ? 'button' : undefined}
                                      tabIndex={canAssignInMatrix ? 0 : undefined}
                                      onKeyDown={
                                        canAssignInMatrix
                                          ? (e) => {
                                              if (e.key === 'Enter' || e.key === ' ') {
                                                e.preventDefault();
                                                openEditScheduleModal(s);
                                              }
                                            }
                                          : undefined
                                      }
                                      title={
                                        canAssignInMatrix
                                          ? 'Bấm để chỉnh sửa ca làm việc này'
                                          : undefined
                                      }
                                      className={`group relative rounded-md border px-1.5 py-1 ${style.card} ${
                                        canAssignInMatrix
                                          ? 'cursor-pointer transition hover:ring-1 hover:ring-sky-500/70'
                                          : ''
                                      }`}
                                    >
                                      <div className={`flex items-center justify-between gap-0.5 text-xs font-semibold leading-tight ${style.title}`}>
                                        <span className="truncate">{meta.short}</span>
                                        <div className="flex shrink-0 items-center gap-0.5">
                                          {s.isTrucDam && !isOff && (
                                            <span className="rounded bg-orange-600 px-1 py-0.5 text-[8.5px] font-bold leading-none text-white">
                                              TĐ
                                            </span>
                                          )}
                                          {canAssignInMatrix && (
                                            <Pencil className="h-2.5 w-2.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
                                          )}
                                        </div>
                                      </div>
                                      <div className={`font-mono text-xs leading-tight tabular-nums ${style.sub}`}>
                                        {isOff
                                          ? getOffDaySubLabel(s.shiftType)
                                          : `${s.startTime}–${s.endTime}`}
                                      </div>
                                      {s.note && (
                                        <div className="mt-0.5 truncate text-[9.5px] leading-tight text-slate-500" title={s.note}>
                                          {s.note}
                                        </div>
                                      )}
                                      {canManage && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handleDeleteSchedule(s);
                                          }}
                                          className="absolute right-0.5 top-0.5 hidden rounded bg-white/90 p-0.5 text-slate-400 hover:text-red-600 group-hover:block"
                                          title="Xoá ca"
                                        >
                                          <X className="h-2.5 w-2.5" />
                                        </button>
                                      )}
                                    </div>
                                  );
                                })}
                                {canAssignInMatrix && (
                                  <button
                                    type="button"
                                    disabled={isCellSaving}
                                    onClick={() => {
                                      if (quickBrushShift) {
                                        void handleQuickAssignCell(
                                          person,
                                          wd.date,
                                          quickBrushShift
                                        );
                                      } else {
                                        openCreateScheduleModal(person.uid, wd.date);
                                      }
                                    }}
                                    title={
                                      quickBrushShift
                                        ? `Gán thêm ${SHIFT_META[quickBrushShift].label}`
                                        : 'Thêm ca khác trong ngày'
                                    }
                                    className={`flex w-full items-center justify-center gap-0.5 rounded-md border border-dashed py-0.5 text-xs font-medium transition-opacity disabled:opacity-50 ${
                                      quickBrushShift
                                        ? 'border-sky-300 bg-sky-50/50 text-sky-800 hover:bg-sky-100/70'
                                        : 'border-slate-200 text-slate-400 opacity-0 group-hover/cell:opacity-100 hover:border-sky-400 hover:bg-sky-50/60 hover:text-sky-700'
                                    }`}
                                  >
                                    <Plus className="h-2.5 w-2.5" />
                                    <span>
                                      {isCellSaving
                                        ? 'Đang gán...'
                                        : quickBrushShift
                                        ? SHIFT_META[quickBrushShift].short
                                        : 'Thêm ca'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-slate-200/80 bg-slate-50/80 text-xs font-medium text-slate-700">
                  <tr>
                    <td className="px-2.5 py-1.5 font-semibold text-slate-800">
                      Tổng nhân sự trực / ngày
                    </td>
                    {weekDays.map((wd) => {
                      const visibleUidSet = new Set(visibleMatrixStaff.map((p) => p.uid));
                      const workingSet = new Set<string>();
                      const offSet = new Set<string>();
                      const trucDamSet = new Set<string>();
                      for (const s of data.workSchedules) {
                        if (s.date !== wd.date || !visibleUidSet.has(s.staffUid)) continue;
                        if (getShiftMeta(s.shiftType).isOffDay) {
                          offSet.add(s.staffUid);
                        } else {
                          workingSet.add(s.staffUid);
                          if (s.isTrucDam) trucDamSet.add(s.staffUid);
                        }
                      }
                      return (
                        <td
                          key={wd.date}
                          className="border-l border-slate-200/80 px-1.5 py-1.5 text-center font-mono text-[10.5px] tabular-nums"
                        >
                          <span className="font-semibold text-sky-800">{workingSet.size} trực</span>
                          {trucDamSet.size > 0 && (
                            <span className="font-semibold text-orange-700"> · {trucDamSet.size} TĐ</span>
                          )}
                          {offSet.size > 0 && (
                            <span className="text-slate-500"> · {offSet.size} nghỉ</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Weekly Schedule Image Export Preview Modal */}
      {showImageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Xuất hình ảnh lịch làm việc tuần ({formatVnDate(weekDays[0].date)} –{' '}
                  {formatVnDate(weekDays[6].date)})
                </h3>
                <p className="text-xs text-slate-500">
                  Chữ lớn rõ nét, áp dụng đúng thứ tự và danh sách {visibleMatrixStaff.length} nhân sự đang hiển thị.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/90 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setImageLayout('landscape');
                      void handleOpenImagePreview(includeNotesInImage, 'landscape');
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                      imageLayout === 'landscape'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Bảng ngang (Máy tính)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImageLayout('mobile');
                      void handleOpenImagePreview(includeNotesInImage, 'mobile');
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                      imageLayout === 'mobile'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Thẻ dọc (Điện thoại)
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeNotesInImage}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIncludeNotesInImage(next);
                      void handleOpenImagePreview(next, imageLayout);
                    }}
                    className="h-3.5 w-3.5 rounded border-slate-300 accent-sky-700"
                  />
                  <span>Hiện ghi chú ca</span>
                </label>

                {canMobileShare && (
                  <button
                    type="button"
                    disabled={generatingImage || !imagePreviewUrl}
                    onClick={() => void handleShareScheduleImage()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Lưu / Chia sẻ</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={generatingImage || !imagePreviewUrl}
                  onClick={() => void handleDownloadScheduleImage()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Tải ảnh về máy</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowImageModal(false)}
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                  aria-label="Đóng xem trước"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-100 p-4">
              {generatingImage ? (
                <div className="flex h-72 items-center justify-center text-sm text-slate-500">
                  Đang tạo hình ảnh lịch làm việc...
                </div>
              ) : imagePreviewUrl ? (
                <div className="space-y-2.5">
                  <img
                    src={imagePreviewUrl}
                    alt={`Lịch làm việc tuần ${formatVnDate(weekDays[0].date)} - ${formatVnDate(weekDays[6].date)}`}
                    className={`mx-auto rounded-lg border border-slate-200/80 bg-white shadow-xs ${
                      imageLayout === 'mobile' ? 'w-full max-w-2xl' : 'w-full'
                    }`}
                  />
                  <p className="text-center text-xs text-slate-500 sm:hidden">
                    Mẹo trên điện thoại: bấm <strong>Tải ảnh về máy</strong>, <strong>Lưu / Chia sẻ</strong>, hoặc nhấn giữ trực tiếp vào ảnh để lưu vào Thư viện.
                  </p>
                </div>
              ) : (
                <div className="flex h-72 items-center justify-center text-sm text-slate-500">
                  Không thể tạo hình ảnh lịch làm việc.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Manual Shift Assignment & Edit Modal */}
      {showAssignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <h3 className="text-base font-semibold tracking-tight text-slate-900">
                {editingSchedule
                  ? 'Chỉnh sửa ca làm việc'
                  : 'Tạo & Phân công lịch làm việc'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowAssignModal(false);
                  setEditingSchedule(null);
                }}
                className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveManualSchedule} className="space-y-4 p-5">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Nhân sự
                </label>
                <select
                  value={assignStaffUid}
                  onChange={(e) => setAssignStaffUid(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  {sortedAllMatrixStaff.map((s) => (
                    <option key={s.uid} value={s.uid}>
                      {s.name} — {s.position}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Ngày</label>
                  <input
                    type="date"
                    required
                    value={assignDate}
                    onChange={(e) => setAssignDate(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Ca</label>
                  <select
                    value={assignShift}
                    onChange={(e) => {
                      const next = e.target.value as ShiftType;
                      setAssignShift(next);
                      setAssignStart(SHIFT_META[next].startTime);
                      setAssignEnd(SHIFT_META[next].endTime);
                    }}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    {ACTIVE_SHIFT_TYPES.map((k) => (
                      <option key={k} value={k}>
                        {SHIFT_META[k].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <span className="block text-xs font-medium text-slate-500 mb-1.5">
                  Chọn nhanh ca
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ACTIVE_SHIFT_TYPES.map((k) => {
                    const selected = assignShift === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setAssignShift(k);
                          setAssignStart(SHIFT_META[k].startTime);
                          setAssignEnd(SHIFT_META[k].endTime);
                        }}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          selected
                            ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {SHIFT_META[k].short}
                      </button>
                    );
                  })}
                </div>
              </div>
              {!getShiftMeta(assignShift).isOffDay && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Giờ bắt đầu
                      </label>
                      <input
                        type="time"
                        value={assignStart}
                        onChange={(e) => setAssignStart(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Giờ kết thúc
                      </label>
                      <input
                        type="time"
                        value={assignEnd}
                        onChange={(e) => setAssignEnd(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                      />
                    </div>
                  </div>
                  <label className="flex items-start gap-2.5 rounded-lg border border-orange-200/80 bg-orange-50/70 px-3 py-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={assignIsTrucDam}
                      onChange={(e) => setAssignIsTrucDam(e.target.checked)}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-orange-300 accent-orange-600"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-orange-950">
                        <span>Phân công Trực đàm (TĐ)</span>
                        <span className="rounded bg-orange-600 px-1.5 py-0.5 text-xs font-bold leading-none text-white">
                          TĐ
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-orange-800/80">
                        Đánh dấu nhân sự đảm nhận trực bộ đàm trong ca làm việc này.
                      </p>
                    </div>
                  </label>
                </>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700">Ghi chú</label>
                <input
                  type="text"
                  maxLength={300}
                  value={assignNote}
                  onChange={(e) => setAssignNote(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  placeholder="Nhiệm vụ trọng tâm trong ca..."
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-2">
                {editingSchedule && canManage ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDeleteSchedule(editingSchedule)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200/80 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Xoá ca này</span>
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAssignModal(false);
                      setEditingSchedule(null);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                  >
                    Huỷ
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-sky-800"
                  >
                    {saving
                      ? 'Đang lưu...'
                      : editingSchedule
                      ? 'Cập nhật ca'
                      : 'Lưu lịch làm việc'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
