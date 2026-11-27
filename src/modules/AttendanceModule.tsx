import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  generateSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import { clampStr, formatVnDate, sanitizeUidList, todayIsoDate } from '../lib/validation';
import { AttendanceLog, SHIFT_META, ShiftType, WorkSchedule } from '../types';

interface AttendanceModuleProps {
  data: WorkspaceData;
}

const ATT_STATUS_LABELS: Record<AttendanceLog['status'], string> = {
  checked_in: 'Đang làm việc',
  on_time: 'Đã xác nhận ca',
  late: 'Đi muộn',
  early_leave: 'Về sớm',
  completed: 'Đã duyệt công',
  absent: 'Vắng mặt',
};

function currentHHmm(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function currentHHmmss(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
}

function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') return rec.toMillis();
    if (typeof rec.seconds === 'number') return rec.seconds * 1000;
  }
  return 0;
}

function formatConfirmedTimeShort(val: unknown): string {
  const ms = timestampToMs(val);
  if (!ms) return 'Đang đồng bộ...';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatConfirmedTimestamp(val: unknown): string {
  const ms = timestampToMs(val);
  if (!ms) return 'Đang đồng bộ...';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${hh}:${mm}:${ss} · ${day}/${month}/${year}`;
}

function isValidHHmm(val: string): boolean {
  return /^\d{2}:\d{2}$/.test(val.trim());
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function calcWorkedMinutes(inTime: string, outTime: string): number {
  if (!isValidHHmm(inTime) || !isValidHHmm(outTime)) return 0;
  const inM = timeToMinutes(inTime);
  const outM = timeToMinutes(outTime);
  const diff = outM >= inM ? outM - inM : 1440 - inM + outM;
  return Math.max(0, Math.min(1440, diff));
}

function getWeekBounds(dateIso: string): { start: string; end: string } {
  const d = new Date(`${dateIso}T00:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const start = new Date(d);
  start.setDate(d.getDate() + diff);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const fmt = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  return { start: fmt(start), end: fmt(end) };
}

interface UnifiedAttendanceRow {
  rowKey: string;
  date: string;
  staffUid: string;
  staffName: string;
  department: string;
  shiftType: ShiftType;
  scheduledStart: string;
  scheduledEnd: string;
  isScheduled: boolean;
  isOffDay: boolean;
  schedule: WorkSchedule | null;
  log: AttendanceLog | null;
}

export function AttendanceModule({ data }: AttendanceModuleProps) {
  const {
    firebaseUser,
    account,
    workspaceMemberUids,
    workspaceAdminUids,
    staffList,
    hasPerm,
  } = useAuth();
  const canViewTable = hasPerm('attendance', 'view');
  const canEdit = hasPerm('attendance', 'edit');
  const canManage = hasPerm('attendance', 'manage');
  const canManageSchedule = hasPerm('schedule', 'manage');

  const [periodMode, setPeriodMode] = useState<'day' | 'week' | 'month'>('day');
  const [anchorDate, setAnchorDate] = useState(todayIsoDate());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [noteByRow, setNoteByRow] = useState<Record<string, string>>({});

  // Inline actual time editor (only for edit/manage adjustments in table)
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editCheckIn, setEditCheckIn] = useState('');
  const [editCheckOut, setEditCheckOut] = useState('');
  const [confirmDeleteRowKey, setConfirmDeleteRowKey] = useState<string | null>(null);

  // Shift confirmation state (accessible to ALL roles & permissions)
  const [selectedStaffUid, setSelectedStaffUid] = useState('');
  const [quickDate, setQuickDate] = useState(todayIsoDate());
  const [quickScheduleId, setQuickScheduleId] = useState('');
  const [quickOvertimeNote, setQuickOvertimeNote] = useState('');
  const [quickFeedback, setQuickFeedback] = useState<string | null>(null);
  const [liveClock, setLiveClock] = useState(currentHHmmss());
  const [appendNoteByLogId, setAppendNoteByLogId] = useState<Record<string, string>>({});
  const [editingNoteLogId, setEditingNoteLogId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');

  useEffect(() => {
    const timer = window.setInterval(() => {
      setLiveClock(currentHHmmss());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (firebaseUser?.uid && !selectedStaffUid) {
      setSelectedStaffUid(firebaseUser.uid);
    }
  }, [firebaseUser?.uid, selectedStaffUid]);

  const effectiveStaffUid = canEdit
    ? selectedStaffUid || firebaseUser?.uid || ''
    : firebaseUser?.uid || '';

  const effectiveQuickDate = canEdit ? quickDate : todayIsoDate();

  const targetStaffInfo = useMemo(() => {
    const fromDir = staffList.find((s) => s.uid === effectiveStaffUid);
    if (fromDir) {
      return {
        uid: fromDir.uid,
        name: fromDir.displayName,
        department: fromDir.department || 'Vận hành TPCN',
      };
    }
    return {
      uid: firebaseUser?.uid || '',
      name:
        account?.displayName ||
        firebaseUser?.displayName ||
        firebaseUser?.email ||
        'Nhân sự',
      department: account?.department || 'Vận hành TPCN',
    };
  }, [staffList, effectiveStaffUid, firebaseUser, account]);

  // Scheduled working shifts on effectiveQuickDate for target staff
  const allScheduledForDay = useMemo(() => {
    return data.workSchedules
      .filter((s) => s.staffUid === effectiveStaffUid && s.date === effectiveQuickDate)
      .filter((s) => !SHIFT_META[s.shiftType]?.isOffDay)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [data.workSchedules, effectiveStaffUid, effectiveQuickDate]);

  // Unconfirmed scheduled shifts on effectiveQuickDate
  const quickDaySchedules = useMemo(() => {
    return allScheduledForDay.filter(
      (s) => !data.attendanceLogs.some((l) => l.scheduleId === s.id)
    );
  }, [allScheduledForDay, data.attendanceLogs]);

  // Confirmed shift logs on effectiveQuickDate for target staff (so staff/managers can send additional notes)
  const confirmedLogsForQuickDay = useMemo(() => {
    return data.attendanceLogs
      .filter(
        (l) => l.staffUid === effectiveStaffUid && l.date === effectiveQuickDate
      )
      .sort((a, b) => timestampToMs(a.createdAt) - timestampToMs(b.createdAt));
  }, [data.attendanceLogs, effectiveStaffUid, effectiveQuickDate]);

  useEffect(() => {
    if (
      quickScheduleId &&
      quickScheduleId !== '__unscheduled__' &&
      quickDaySchedules.some((s) => s.id === quickScheduleId)
    ) {
      return;
    }
    if (quickDaySchedules.length > 0) {
      setQuickScheduleId(quickDaySchedules[0].id);
    } else if (allScheduledForDay.length === 0) {
      setQuickScheduleId('__unscheduled__');
    } else {
      setQuickScheduleId('');
    }
  }, [quickDaySchedules, allScheduledForDay.length, quickScheduleId]);

  const periodRange = useMemo(() => {
    if (periodMode === 'day') {
      return { start: anchorDate, end: anchorDate };
    }
    if (periodMode === 'week') {
      return getWeekBounds(anchorDate);
    }
    const ym = anchorDate.slice(0, 7);
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      start: `${ym}-01`,
      end: `${ym}-${String(lastDay).padStart(2, '0')}`,
    };
  }, [periodMode, anchorDate]);

  const schedulesInPeriod = useMemo(() => {
    return data.workSchedules
      .filter((s) => s.date >= periodRange.start && s.date <= periodRange.end)
      .filter((s) => canEdit || s.staffUid === firebaseUser?.uid)
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  }, [data.workSchedules, periodRange, canEdit, firebaseUser?.uid]);

  const logsInPeriod = useMemo(() => {
    return data.attendanceLogs
      .filter((l) => l.date >= periodRange.start && l.date <= periodRange.end)
      .filter((l) => canEdit || l.staffUid === firebaseUser?.uid);
  }, [data.attendanceLogs, periodRange, canEdit, firebaseUser?.uid]);

  const unifiedRows = useMemo<UnifiedAttendanceRow[]>(() => {
    const scheduleIdsInPeriod = new Set(schedulesInPeriod.map((s) => s.id));
    const rows: UnifiedAttendanceRow[] = schedulesInPeriod.map((sch) => {
      const log = data.attendanceLogs.find((l) => l.scheduleId === sch.id) || null;
      const meta = SHIFT_META[sch.shiftType];
      return {
        rowKey: sch.id,
        date: sch.date,
        staffUid: sch.staffUid,
        staffName: sch.staffName,
        department: sch.department,
        shiftType: sch.shiftType,
        scheduledStart: sch.startTime,
        scheduledEnd: sch.endTime,
        isScheduled: true,
        isOffDay: Boolean(meta?.isOffDay),
        schedule: sch,
        log,
      };
    });

    for (const log of logsInPeriod) {
      if (!scheduleIdsInPeriod.has(log.scheduleId)) {
        rows.push({
          rowKey: log.id,
          date: log.date,
          staffUid: log.staffUid,
          staffName: log.staffName,
          department: log.department,
          shiftType: log.shiftType,
          scheduledStart: log.scheduledStart,
          scheduledEnd: log.scheduledEnd,
          isScheduled: log.scheduleId !== 'unscheduled',
          isOffDay: false,
          schedule: null,
          log,
        });
      }
    }

    return rows.sort((a, b) => {
      const dateCmp = a.date.localeCompare(b.date);
      if (dateCmp !== 0) return dateCmp;
      const timeA = a.log?.checkInTime || a.scheduledStart || '00:00';
      const timeB = b.log?.checkInTime || b.scheduledStart || '00:00';
      return timeA.localeCompare(timeB);
    });
  }, [schedulesInPeriod, logsInPeriod, data.attendanceLogs]);

  // Count working shifts per staff per date to allow deleting when > 1 shift in a day
  const workingShiftCountByStaffDate = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of unifiedRows) {
      if (row.isOffDay) continue;
      const k = `${row.staffUid}__${row.date}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return counts;
  }, [unifiedRows]);

  const buildMemberUids = (staffUid: string) =>
    sanitizeUidList(
      [
        firebaseUser?.uid || '',
        staffUid,
        ...workspaceMemberUids,
        ...workspaceAdminUids,
        ...(account?.adminUids ?? []),
      ].filter(Boolean),
      50
    );

  const handleConfirmScheduledShift = async (
    sch: WorkSchedule,
    overtimeNote?: string
  ) => {
    if (!firebaseUser) return;
    setSavingId(sch.id);
    setQuickFeedback(null);
    const worked = calcWorkedMinutes(sch.startTime, sch.endTime);
    const cleanNote = clampStr(
      overtimeNote ?? noteByRow[sch.id] ?? '',
      300
    );
    const confirmedAt = currentHHmmss();
    const logId = generateSafeId('att');
    try {
      await setDoc(doc(db, 'attendanceLogs', logId), {
        scheduleId: sch.id,
        staffUid: sch.staffUid,
        staffName: clampStr(sch.staffName, 100),
        department: clampStr(sch.department, 80),
        date: sch.date,
        shiftType: sch.shiftType,
        scheduledStart: sch.startTime,
        scheduledEnd: sch.endTime,
        checkInTime: sch.startTime,
        checkOutTime: sch.endTime,
        workedMinutes: worked,
        status: 'on_time',
        note: cleanNote,
        memberUids: buildMemberUids(sch.staffUid),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (periodMode === 'day') {
        setAnchorDate(sch.date);
      }
      setQuickFeedback(
        `Đã xác nhận ca ${SHIFT_META[sch.shiftType]?.label || sch.shiftType} (${sch.startTime} – ${sch.endTime}) ngày ${formatVnDate(sch.date)} vào lúc thực tế ${confirmedAt} (${formatVnDate(todayIsoDate())})${cleanNote ? ` · Ghi chú tăng ca: ${cleanNote}` : ''}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `attendanceLogs/${logId}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleQuickConfirmShift = async () => {
    if (!firebaseUser || !targetStaffInfo.uid) return;
    const actualDate = effectiveQuickDate;

    if (quickScheduleId && quickScheduleId !== '__unscheduled__') {
      const sch = quickDaySchedules.find((s) => s.id === quickScheduleId);
      if (sch) {
        await handleConfirmScheduledShift(sch, quickOvertimeNote);
        setQuickOvertimeNote('');
        return;
      }
    }

    if (quickScheduleId !== '__unscheduled__') {
      setQuickFeedback('Vui lòng chọn ca làm việc theo lịch để xác nhận.');
      return;
    }

    const logId = generateSafeId('att');
    const cleanNote = clampStr(quickOvertimeNote, 300);
    const confirmedAt = currentHHmmss();
    setSavingId('quick-confirm');
    setQuickFeedback(null);
    try {
      await setDoc(doc(db, 'attendanceLogs', logId), {
        scheduleId: 'unscheduled',
        staffUid: targetStaffInfo.uid,
        staffName: clampStr(targetStaffInfo.name, 100),
        department: clampStr(targetStaffInfo.department, 80),
        date: actualDate,
        shiftType: 'ca_thuc_te',
        scheduledStart: '00:00',
        scheduledEnd: '00:00',
        checkInTime: 'Theo xác nhận',
        checkOutTime: 'Theo xác nhận',
        workedMinutes: 0,
        status: 'on_time',
        note: cleanNote,
        memberUids: buildMemberUids(targetStaffInfo.uid),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (periodMode === 'day') {
        setAnchorDate(actualDate);
      }
      setQuickOvertimeNote('');
      setQuickFeedback(
        `Đã xác nhận ca làm việc ngày ${formatVnDate(actualDate)} vào lúc thực tế ${confirmedAt} (${formatVnDate(todayIsoDate())})${cleanNote ? ` · Ghi chú tăng ca: ${cleanNote}` : ''}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `attendanceLogs/${logId}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleAppendShiftNote = async (log: AttendanceLog) => {
    if (!firebaseUser) return;
    if (!canEdit && log.staffUid !== firebaseUser.uid) return;
    const rawNew = (appendNoteByLogId[log.id] || '').trim();
    if (!rawNew) return;

    const existingNote = (log.note || '').trim();
    const combined = existingNote ? `${existingNote} · ${rawNew}` : rawNew;
    if (combined.length > 300) {
      setQuickFeedback(
        `Ghi chú ca làm việc tối đa 300 ký tự (hiện đã có ${existingNote.length} ký tự). Vui lòng rút gọn hoặc bấm "Sửa ghi chú".`
      );
      return;
    }

    setSavingId(`note-${log.id}`);
    setQuickFeedback(null);
    try {
      await updateDoc(doc(db, 'attendanceLogs', log.id), {
        note: combined,
        updatedAt: serverTimestamp(),
      });
      setAppendNoteByLogId((prev) => ({ ...prev, [log.id]: '' }));
      setQuickFeedback(
        `Đã gửi thêm ghi chú cho ${SHIFT_META[log.shiftType]?.label || 'ca làm việc'} ngày ${formatVnDate(log.date)} lúc ${currentHHmmss()}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${log.id}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveEditedShiftNote = async (log: AttendanceLog) => {
    if (!firebaseUser) return;
    if (!canEdit && log.staffUid !== firebaseUser.uid) return;
    const cleanNote = clampStr(editingNoteText, 300);

    setSavingId(`note-${log.id}`);
    setQuickFeedback(null);
    try {
      await updateDoc(doc(db, 'attendanceLogs', log.id), {
        note: cleanNote,
        updatedAt: serverTimestamp(),
      });
      setEditingNoteLogId(null);
      setQuickFeedback(
        `Đã cập nhật ghi chú ca ${SHIFT_META[log.shiftType]?.label || 'làm việc'} ngày ${formatVnDate(log.date)}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${log.id}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveTableRowNote = async (row: UnifiedAttendanceRow) => {
    if (!firebaseUser || !canEdit || !row.log) return;
    const cleanNote = clampStr(noteByRow[row.rowKey] ?? row.log.note ?? '', 300);
    setSavingId(`row-note-${row.rowKey}`);
    setQuickFeedback(null);
    try {
      await updateDoc(doc(db, 'attendanceLogs', row.log.id), {
        note: cleanNote,
        updatedAt: serverTimestamp(),
      });
      setNoteByRow((prev) => {
        const next = { ...prev };
        delete next[row.rowKey];
        return next;
      });
      setQuickFeedback(
        `Đã lưu ghi chú ca cho ${row.staffName} ngày ${formatVnDate(row.date)}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${row.log.id}`);
    } finally {
      setSavingId(null);
    }
  };

  const handleCheckOut = async (
    log: AttendanceLog,
    customOutTime?: string,
    rowKey?: string
  ) => {
    const key = rowKey || (log.scheduleId !== 'unscheduled' ? log.scheduleId : log.id);
    setSavingId(key);
    setQuickFeedback(null);
    const actualOut =
      customOutTime && isValidHHmm(customOutTime) ? customOutTime.trim() : currentHHmm();
    const worked = calcWorkedMinutes(log.checkInTime, actualOut);

    try {
      await updateDoc(doc(db, 'attendanceLogs', log.id), {
        checkOutTime: actualOut,
        workedMinutes: worked,
        status: 'on_time',
        note: clampStr(noteByRow[key] ?? log.note, 300),
        updatedAt: serverTimestamp(),
      });
      setQuickFeedback(
        `Đã ghi nhận ra ca lúc ${actualOut} (${(worked / 60).toFixed(2)} giờ làm việc).`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${log.id}`);
    } finally {
      setSavingId(null);
    }
  };

  const openEditActualTime = (row: UnifiedAttendanceRow) => {
    if (!canEdit) return;
    setConfirmDeleteRowKey(null);
    setEditingRowKey(row.rowKey);
    setEditCheckIn(row.log?.checkInTime || currentHHmm());
    setEditCheckOut(row.log?.checkOutTime || '');
  };

  const handleSaveActualTime = async (row: UnifiedAttendanceRow) => {
    if (!firebaseUser || !canEdit) return;
    const cleanIn = editCheckIn.trim();
    const cleanOut = editCheckOut.trim();
    if (!isValidHHmm(cleanIn)) return;
    if (cleanOut && !isValidHHmm(cleanOut)) return;

    const worked = cleanOut ? calcWorkedMinutes(cleanIn, cleanOut) : 0;

    if (row.log) {
      if (!canManage && row.log.status === 'completed' && !cleanOut) {
        setQuickFeedback('Ca đã hoàn thành cần có giờ ra thực tế.');
        return;
      }

      const nextStatus: AttendanceLog['status'] = !cleanOut
        ? 'checked_in'
        : row.log.status === 'completed'
          ? 'completed'
          : 'on_time';
      setSavingId(row.rowKey);
      try {
        await updateDoc(doc(db, 'attendanceLogs', row.log.id), {
          checkInTime: cleanIn,
          checkOutTime: cleanOut,
          workedMinutes: worked,
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });
        setEditingRowKey(null);
        setQuickFeedback(
          `Đã cập nhật giờ thực tế (${cleanIn}${cleanOut ? ` → ${cleanOut}` : ''}) ngày ${formatVnDate(row.date)}.`
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${row.log.id}`);
      } finally {
        setSavingId(null);
      }
      return;
    }

    if (row.schedule) {
      const logId = generateSafeId('att');
      const nextStatus: AttendanceLog['status'] = cleanOut ? 'on_time' : 'checked_in';
      setSavingId(row.rowKey);
      try {
        await setDoc(doc(db, 'attendanceLogs', logId), {
          scheduleId: row.schedule.id,
          staffUid: row.schedule.staffUid,
          staffName: clampStr(row.schedule.staffName, 100),
          department: clampStr(row.schedule.department, 80),
          date: row.schedule.date,
          shiftType: row.schedule.shiftType,
          scheduledStart: row.schedule.startTime,
          scheduledEnd: row.schedule.endTime,
          checkInTime: cleanIn,
          checkOutTime: cleanOut,
          workedMinutes: worked,
          status: nextStatus,
          note: clampStr(noteByRow[row.rowKey] || '', 300),
          memberUids: buildMemberUids(row.schedule.staffUid),
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setEditingRowKey(null);
        setQuickFeedback(
          `Đã ghi nhận giờ thực tế (${cleanIn}${cleanOut ? ` → ${cleanOut}` : ''}) ngày ${formatVnDate(row.date)}.`
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `attendanceLogs/${logId}`);
      } finally {
        setSavingId(null);
      }
    }
  };

  const handleDeleteShiftRow = async (row: UnifiedAttendanceRow) => {
    if (!canEdit) return;
    const dayCount = workingShiftCountByStaffDate.get(`${row.staffUid}__${row.date}`) || 0;
    setSavingId(row.rowKey);
    setQuickFeedback(null);
    try {
      if (row.log) {
        await deleteDoc(doc(db, 'attendanceLogs', row.log.id));
        setQuickFeedback(
          `Đã xóa ca chấm công (${SHIFT_META[row.shiftType]?.label || row.shiftType}) ngày ${formatVnDate(row.date)}.`
        );
      } else if (row.schedule && canManageSchedule && dayCount > 1) {
        await deleteDoc(doc(db, 'workSchedules', row.schedule.id));
        setQuickFeedback(
          `Đã xóa ca phân công (${SHIFT_META[row.shiftType]?.label || row.shiftType}) ngày ${formatVnDate(row.date)}.`
        );
      }
      setConfirmDeleteRowKey(null);
      if (editingRowKey === row.rowKey) setEditingRowKey(null);
    } catch (err) {
      const path = row.log
        ? `attendanceLogs/${row.log.id}`
        : `workSchedules/${row.schedule?.id || ''}`;
      handleFirestoreError(err, OperationType.DELETE, path);
    } finally {
      setSavingId(null);
    }
  };

  const handleMarkStatus = async (
    log: AttendanceLog,
    status: AttendanceLog['status']
  ) => {
    if (!canManage) return;
    try {
      await updateDoc(doc(db, 'attendanceLogs', log.id), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `attendanceLogs/${log.id}`);
    }
  };

  // Summary report by staff for selected period
  const staffSummary = useMemo(() => {
    const map = new Map<
      string,
      {
        uid: string;
        name: string;
        dept: string;
        scheduledShifts: number;
        attendedShifts: number;
        inProgressCount: number;
        completedCount: number;
        totalMinutes: number;
      }
    >();

    for (const sch of schedulesInPeriod) {
      const meta = SHIFT_META[sch.shiftType];
      const prev = map.get(sch.staffUid) || {
        uid: sch.staffUid,
        name: sch.staffName,
        dept: sch.department,
        scheduledShifts: 0,
        attendedShifts: 0,
        inProgressCount: 0,
        completedCount: 0,
        totalMinutes: 0,
      };
      if (!meta?.isOffDay) {
        prev.scheduledShifts += 1;
      }
      map.set(sch.staffUid, prev);
    }

    for (const log of logsInPeriod) {
      const prev = map.get(log.staffUid) || {
        uid: log.staffUid,
        name: log.staffName,
        dept: log.department,
        scheduledShifts: 0,
        attendedShifts: 0,
        inProgressCount: 0,
        completedCount: 0,
        totalMinutes: 0,
      };
      if (log.status !== 'absent') prev.attendedShifts += 1;
      if (!log.checkOutTime && log.status !== 'absent') {
        prev.inProgressCount += 1;
      } else if (log.checkOutTime) {
        prev.completedCount += 1;
      }
      prev.totalMinutes += log.workedMinutes || 0;
      map.set(log.staffUid, prev);
    }

    return Array.from(map.values());
  }, [schedulesInPeriod, logsInPeriod]);

  const handleExportExcel = () => {
    const rows = unifiedRows.map((row) => {
      const meta = SHIFT_META[row.shiftType];
      const log = row.log;
      return {
        'Ngày': formatVnDate(row.date),
        'Nhân sự': row.staffName,
        'Bộ phận': row.department,
        'Ca làm việc': row.isOffDay
          ? meta?.label || row.shiftType
          : row.isScheduled
            ? `${meta?.label || row.shiftType} (${row.scheduledStart}-${row.scheduledEnd})`
            : meta?.label || 'Ca thực tế (linh hoạt)',
        'Giờ vào thực tế': row.isOffDay ? 'Nghỉ theo lịch' : log?.checkInTime || 'Chưa vào',
        'Giờ ra thực tế': row.isOffDay ? 'Nghỉ theo lịch' : log?.checkOutTime || 'Chưa ra',
        'Thời gian xác nhận': row.isOffDay
          ? 'Nghỉ theo lịch'
          : log
            ? formatConfirmedTimestamp(log.createdAt)
            : 'Chưa xác nhận',
        'Số giờ làm thực tế': log ? (log.workedMinutes / 60).toFixed(2) : '0',
        'Trạng thái': row.isOffDay
          ? 'Nghỉ theo lịch'
          : log
            ? ATT_STATUS_LABELS[log.status]
            : 'Chưa chấm công',
        'Ghi chú': log?.note || row.schedule?.note || '',
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'BaoCaoChamCong');
    XLSX.writeFile(wb, `cham-cong-${periodMode}-${anchorDate}.xlsx`);
  };

  return (
    <div className="space-y-6">
      {/* Streamlined Shift Confirmation Card for ALL Roles & Permissions */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-slate-900">
              Thao tác ca thực tế (Xác nhận ca làm việc)
            </h2>
            <p className="text-xs text-slate-500">
              Mở cho tất cả vai trò và phân quyền: chỉ cần chọn và xác nhận đúng ca làm việc theo lịch làm việc, kèm ghi chú tăng ca (nếu có); hệ thống tự động ghi nhận thời điểm xác nhận theo thời gian thực tế.
            </p>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/80 px-3 py-1.5 text-right font-mono text-xs text-slate-600 tabular-nums">
            <div>
              Thời gian thực tế:{' '}
              <span className="font-semibold text-sky-800">
                {liveClock} · {formatVnDate(todayIsoDate())}
              </span>
            </div>
            {effectiveQuickDate !== todayIsoDate() && (
              <div className="mt-0.5 text-xs text-slate-500">
                Ngày áp dụng: <span className="font-semibold text-slate-700">{formatVnDate(effectiveQuickDate)}</span>
              </div>
            )}
          </div>
        </div>

        {/* Scheduled Shifts Overview Chips for Selected Day */}
        {allScheduledForDay.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {allScheduledForDay.map((sch) => {
              const meta = SHIFT_META[sch.shiftType];
              const confirmedLog = data.attendanceLogs.find(
                (l) => l.scheduleId === sch.id
              );
              const isSelected = quickScheduleId === sch.id;
              return (
                <button
                  key={sch.id}
                  type="button"
                  disabled={Boolean(confirmedLog)}
                  onClick={() => setQuickScheduleId(sch.id)}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors duration-150 ${
                    confirmedLog
                      ? 'border-sky-200/80 bg-sky-50/80 text-sky-800 cursor-default'
                      : isSelected
                        ? 'border-sky-700 bg-sky-700 text-white font-medium shadow-xs'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {meta?.label || sch.shiftType} ({sch.startTime} – {sch.endTime})
                  </span>
                  {sch.isTrucDam && !meta?.isOffDay && (
                    <span className="rounded bg-orange-600 px-1.5 py-0.5 text-xs font-bold text-white">
                      TĐ
                    </span>
                  )}
                  <span
                    className={`font-medium ${
                      confirmedLog
                        ? 'text-sky-700 font-mono tabular-nums'
                        : isSelected
                          ? 'text-sky-100'
                          : 'text-slate-400'
                    }`}
                  >
                    {confirmedLog
                      ? `· Đã xác nhận lúc ${formatConfirmedTimeShort(confirmedLog.createdAt)}`
                      : '· Chờ xác nhận'}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Quick Shift Confirmation Controls */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
          {canEdit ? (
            <div className="lg:col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Nhân sự
              </label>
              <select
                value={effectiveStaffUid}
                onChange={(e) => setSelectedStaffUid(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              >
                {staffList.filter((s) => s.isActive).length === 0 ? (
                  <option value={targetStaffInfo.uid}>{targetStaffInfo.name}</option>
                ) : (
                  staffList
                    .filter((s) => s.isActive)
                    .map((s) => (
                      <option key={s.uid} value={s.uid}>
                        {s.displayName} ({s.department || 'TPCN'})
                      </option>
                    ))
                )}
              </select>
            </div>
          ) : (
            <div className="lg:col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Nhân sự
              </label>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-900 truncate">
                {targetStaffInfo.name}
              </div>
            </div>
          )}

          <div className="lg:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Ngày làm việc
            </label>
            {canEdit ? (
              <input
                type="date"
                value={quickDate}
                onChange={(e) => setQuickDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            ) : (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-mono text-slate-900 tabular-nums">
                {formatVnDate(todayIsoDate())}
              </div>
            )}
          </div>

          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Ca làm việc theo lịch
            </label>
            <select
              value={quickScheduleId}
              onChange={(e) => setQuickScheduleId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            >
              {quickDaySchedules.length === 0 && (
                <option value="">
                  {allScheduledForDay.length > 0
                    ? 'Đã xác nhận hết ca theo lịch hôm nay'
                    : 'Chưa có ca phân công theo lịch'}
                </option>
              )}
              {quickDaySchedules.map((sch) => (
                <option key={sch.id} value={sch.id}>
                  {SHIFT_META[sch.shiftType]?.label || sch.shiftType} ({sch.startTime} –{' '}
                  {sch.endTime})
                </option>
              ))}
              <option value="__unscheduled__">
                Ca bổ sung (ngoài lịch làm việc)
              </option>
            </select>
          </div>

          <div className="lg:col-span-4">
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Ghi chú ca làm việc / tăng ca (nếu có)
            </label>
            <input
              type="text"
              maxLength={300}
              value={quickOvertimeNote}
              onChange={(e) => setQuickOvertimeNote(e.target.value)}
              placeholder="Ví dụ: Tăng ca 2 giờ kiểm kê hàng, bàn giao ca..."
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end sm:col-span-2 lg:col-span-12">
            <button
              type="button"
              disabled={savingId !== null || !quickScheduleId}
              onClick={handleQuickConfirmShift}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-700 px-5 py-2 text-xs font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span className="font-mono tabular-nums">Xác nhận ca làm việc ({liveClock})</span>
            </button>
          </div>
        </div>

        {/* Post-Confirmation Shift Note Panel */}
        {confirmedLogsForQuickDay.length > 0 && (
          <div className="mt-4 overflow-hidden rounded-xl border border-slate-200/80 bg-slate-50/50">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-4 py-2.5">
              <span className="text-xs font-semibold text-slate-800">
                Ca đã xác nhận ngày {formatVnDate(effectiveQuickDate)} — Gửi thêm ghi chú ca làm việc
              </span>
              <span className="font-mono text-xs text-slate-500 tabular-nums">
                {confirmedLogsForQuickDay.length} ca đã xác nhận
              </span>
            </div>
            <div className="divide-y divide-slate-200/70 bg-white">
              {confirmedLogsForQuickDay.map((log) => {
                const meta = SHIFT_META[log.shiftType];
                const canUpdateThisNote =
                  canEdit || log.staffUid === firebaseUser?.uid;
                const draftAppend = appendNoteByLogId[log.id] || '';
                const isEditingThisNote = editingNoteLogId === log.id;
                const isSavingNote = savingId === `note-${log.id}`;
                return (
                  <div
                    key={log.id}
                    className="p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <CheckCircle2 className="h-3.5 w-3.5 text-sky-700 shrink-0" />
                        <span className="font-semibold text-slate-900">
                          {meta?.label || 'Ca thực tế'}
                          {log.scheduleId !== 'unscheduled'
                            ? ` (${log.scheduledStart} – ${log.scheduledEnd})`
                            : ''}
                        </span>
                        <span className="font-mono text-xs text-slate-500 tabular-nums">
                          · Xác nhận lúc {formatConfirmedTimeShort(log.createdAt)}
                        </span>
                      </div>
                      {canUpdateThisNote && log.note && !isEditingThisNote && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteLogId(log.id);
                            setEditingNoteText(log.note);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50"
                        >
                          <Edit3 className="h-3 w-3" />
                          <span>Sửa ghi chú</span>
                        </button>
                      )}
                    </div>

                    {isEditingThisNote ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          maxLength={300}
                          value={editingNoteText}
                          onChange={(e) => setEditingNoteText(e.target.value)}
                          placeholder="Chỉnh sửa toàn bộ ghi chú ca..."
                          className="min-w-[220px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={isSavingNote}
                          onClick={() => void handleSaveEditedShiftNote(log)}
                          className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          {isSavingNote ? 'Đang lưu...' : 'Lưu ghi chú'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNoteLogId(null)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 transition-colors hover:bg-slate-50"
                        >
                          Huỷ
                        </button>
                      </div>
                    ) : (
                      <>
                        {log.note && (
                          <p className="mt-2 rounded-lg bg-slate-50/90 px-3 py-1.5 text-xs text-slate-700">
                            <span className="font-medium text-slate-900">
                              Ghi chú đã gửi:
                            </span>{' '}
                            {log.note}
                          </p>
                        )}
                        {canUpdateThisNote && (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              maxLength={300}
                              value={draftAppend}
                              onChange={(e) =>
                                setAppendNoteByLogId((prev) => ({
                                  ...prev,
                                  [log.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleAppendShiftNote(log);
                                }
                              }}
                              placeholder={
                                log.note
                                  ? 'Nhập thêm ghi chú ca làm việc (tăng ca, bàn giao, phát sinh)...'
                                  : 'Gửi ghi chú ca làm việc sau khi xác nhận (tăng ca, bàn giao)...'
                              }
                              className="min-w-[220px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={isSavingNote || !draftAppend.trim()}
                              onClick={() => void handleAppendShiftNote(log)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/20 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                            >
                              <Send className="h-3.5 w-3.5" />
                              <span>
                                {isSavingNote ? 'Đang gửi...' : 'Gửi thêm ghi chú'}
                              </span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {quickFeedback && (
          <p className="mt-2.5 text-xs font-medium text-sky-700">{quickFeedback}</p>
        )}
      </div>

      {!canViewTable ? (
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Ca làm việc bạn đã xác nhận hôm nay ({formatVnDate(todayIsoDate())})
              </h2>
              <p className="text-xs text-slate-500">
                Tài khoản hiện đang ở chế độ xác nhận ca cá nhân; Bảng theo dõi chấm công và Báo cáo tổng hợp yêu cầu phân quyền Từ chỉ xem trở lên.
              </p>
            </div>
          </div>
          {(() => {
            const myTodayLogs = data.attendanceLogs
              .filter(
                (l) => l.staffUid === firebaseUser?.uid && l.date === todayIsoDate()
              )
              .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart));
            if (myTodayLogs.length === 0) {
              return (
                <div className="p-8 text-center text-sm text-slate-500">
                  Hôm nay bạn chưa xác nhận ca làm việc nào.
                </div>
              );
            }
            return (
              <div className="divide-y divide-slate-100">
                {myTodayLogs.map((log) => {
                  const meta = SHIFT_META[log.shiftType];
                  return (
                    <div
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-sm"
                    >
                      <div>
                        <p className="font-medium text-slate-900">
                          {meta?.label || 'Ca làm việc'}
                          {log.scheduleId !== 'unscheduled'
                            ? ` (${log.scheduledStart} – ${log.scheduledEnd})`
                            : ''}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          Thời gian ghi nhận thực tế: {formatConfirmedTimestamp(log.createdAt)}
                        </p>
                        {log.note && (
                          <p className="mt-0.5 text-xs text-slate-600">
                            Ghi chú ca: {log.note}
                          </p>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-sky-700">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {ATT_STATUS_LABELS[log.status]}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      ) : (
        <>
      {/* Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl border border-slate-200/80 bg-slate-100/90 p-1">
            {(['day', 'week', 'month'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPeriodMode(m)}
                className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  periodMode === m
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m === 'day' ? 'Theo ngày' : m === 'week' ? 'Theo tuần' : 'Theo tháng'}
              </button>
            ))}
          </div>

          <input
            type={periodMode === 'month' ? 'month' : 'date'}
            value={periodMode === 'month' ? anchorDate.slice(0, 7) : anchorDate}
            onChange={(e) => {
              const val = e.target.value;
              setAnchorDate(periodMode === 'month' ? `${val}-01` : val);
            }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
          />

          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {formatVnDate(periodRange.start)} – {formatVnDate(periodRange.end)}
          </span>
        </div>

        <button
          type="button"
          onClick={handleExportExcel}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" />
          <span>Xuất báo cáo chấm công</span>
        </button>
      </div>

      {/* Interactive Shift Check-In / Check-Out Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Bảng theo dõi chấm công ({unifiedRows.length} lượt ca)
            </h2>
            <p className="text-xs text-slate-500">
              {canEdit
                ? 'Hiển thị ca theo lịch phân công và ca bổ sung; phân quyền Chỉnh sửa & Nhập liệu hoặc Quản lý & Phê duyệt có thể điều chỉnh trực tiếp tại bảng'
                : 'Chế độ chỉ xem bảng theo dõi chấm công cá nhân (vui lòng xác nhận ca làm việc ở khung phía trên)'}
            </p>
          </div>
        </div>

        {unifiedRows.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            Chưa có lịch phân công hoặc lượt xác nhận ca nào trong khoảng thời gian đã chọn. Bạn có thể bấm nút &ldquo;Xác nhận ca làm việc&rdquo; ở khung phía trên.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Ngày &amp; Ca</th>
                  <th className="px-4 py-3">Nhân sự</th>
                  <th className="px-4 py-3">Giờ ca theo lịch</th>
                  <th className="px-4 py-3">Ghi nhận thực tế</th>
                  <th className="px-4 py-3">Thời gian xác nhận</th>
                  <th className="px-4 py-3 text-right">Tổng giờ</th>
                  <th className="px-4 py-3">Trạng thái</th>
                  <th className="px-4 py-3">Ghi chú ca làm việc</th>
                  {canEdit && <th className="px-4 py-3 text-right">Thao tác ca</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {unifiedRows.map((row) => {
                  const { log, schedule } = row;
                  const meta = SHIFT_META[row.shiftType];
                  const canActInTable = canEdit && !row.isOffDay;
                  const isEditingThis = canEdit && editingRowKey === row.rowKey;
                  const canEditTimes = Boolean(
                    canEdit && !row.isOffDay && (log || schedule)
                  );
                  const dayWorkingCount =
                    workingShiftCountByStaffDate.get(`${row.staffUid}__${row.date}`) || 0;
                  const canDeleteRow = Boolean(
                    canEdit &&
                      !row.isOffDay &&
                      (log || Boolean(schedule && canManageSchedule && dayWorkingCount > 1))
                  );
                  const isConfirmingDelete = canEdit && confirmDeleteRowKey === row.rowKey;

                  return (
                    <tr key={row.rowKey} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-mono text-xs font-medium text-slate-900 tabular-nums">
                          {formatVnDate(row.date)}
                        </div>
                        <div className="text-xs text-slate-500">
                          {meta?.label || row.shiftType}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{row.staffName}</div>
                        <div className="text-xs text-slate-500">{row.department}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                        {row.isOffDay
                          ? 'Cả ngày'
                          : !row.isScheduled
                            ? 'Tự do (Ca thực tế)'
                            : `${row.scheduledStart} – ${row.scheduledEnd}`}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">
                        {row.isOffDay ? (
                          <span className="text-slate-500">Nghỉ theo lịch</span>
                        ) : isEditingThis ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="time"
                              value={editCheckIn}
                              onChange={(e) => setEditCheckIn(e.target.value)}
                              className="rounded-lg border border-slate-200 px-1.5 py-1 text-xs font-mono focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                              aria-label="Giờ vào thực tế"
                            />
                            <span>→</span>
                            <input
                              type="time"
                              value={editCheckOut}
                              onChange={(e) => setEditCheckOut(e.target.value)}
                              className="rounded-lg border border-slate-200 px-1.5 py-1 text-xs font-mono focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                              aria-label="Giờ ra thực tế"
                            />
                          </div>
                        ) : log ? (
                          <span className="font-medium text-slate-900">
                            {log.checkInTime || '—'} → {log.checkOutTime || 'Đang trực'}
                          </span>
                        ) : (
                          <span className="text-slate-400">Chưa thao tác</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                        {row.isOffDay ? (
                          <span className="text-slate-400">—</span>
                        ) : log ? (
                          formatConfirmedTimestamp(log.createdAt)
                        ) : (
                          <span className="text-slate-400">Chưa xác nhận</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-800">
                        {log && log.checkOutTime
                          ? `${(log.workedMinutes / 60).toFixed(2)}h`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs font-medium">
                        {row.isOffDay ? (
                          <span className="text-slate-600">
                            {row.shiftType === 'al' ? 'Nghỉ phép (AL)' : 'Nghỉ tuần (DO)'}
                          </span>
                        ) : !log ? (
                          <span className="text-slate-400">Chưa vào ca</span>
                        ) : log.status === 'completed' || log.status === 'on_time' ? (
                          <span className="inline-flex items-center gap-1 text-sky-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {ATT_STATUS_LABELS[log.status]}
                          </span>
                        ) : log.status === 'late' || log.status === 'early_leave' ? (
                          <span className="text-amber-700">
                            {ATT_STATUS_LABELS[log.status]}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-700">
                            <Clock className="h-3.5 w-3.5 text-sky-700" />
                            {ATT_STATUS_LABELS[log.status]}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {canActInTable ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              maxLength={300}
                              value={noteByRow[row.rowKey] ?? log?.note ?? ''}
                              onChange={(e) =>
                                setNoteByRow((prev) => ({
                                  ...prev,
                                  [row.rowKey]: e.target.value,
                                }))
                              }
                              placeholder="Ghi chú ca..."
                              className="w-40 rounded-lg border border-slate-200 px-2.5 py-1 text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                            />
                            {log &&
                              noteByRow[row.rowKey] !== undefined &&
                              noteByRow[row.rowKey] !== log.note && (
                                <button
                                  type="button"
                                  disabled={savingId === `row-note-${row.rowKey}`}
                                  onClick={() => void handleSaveTableRowNote(row)}
                                  className="rounded-lg border border-sky-700/20 bg-sky-50 px-2 py-1 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                                >
                                  Lưu
                                </button>
                              )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">
                            {log?.note || schedule?.note || '—'}
                          </span>
                        )}
                      </td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canActInTable && !log && schedule && !isEditingThis && !isConfirmingDelete && (
                              <button
                                type="button"
                                disabled={savingId === row.rowKey}
                                onClick={() => handleConfirmScheduledShift(schedule)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Xác nhận ca</span>
                              </button>
                            )}
                            {canActInTable && log && !log.checkOutTime && !isEditingThis && !isConfirmingDelete && (
                              <button
                                type="button"
                                disabled={savingId === row.rowKey}
                                onClick={() => handleCheckOut(log, undefined, row.rowKey)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-800 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-sky-900 whitespace-nowrap shrink-0"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Hoàn tất ca</span>
                              </button>
                            )}
                            {canEditTimes && isEditingThis && (
                              <>
                                <button
                                  type="button"
                                  disabled={savingId === row.rowKey}
                                  onClick={() => void handleSaveActualTime(row)}
                                  className="rounded-lg bg-sky-700 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                                >
                                  Lưu giờ
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingRowKey(null)}
                                  className="rounded-lg border border-slate-200 p-1 text-slate-500 transition-colors hover:bg-slate-100"
                                  title="Huỷ sửa"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {canEditTimes && !isEditingThis && !isConfirmingDelete && (
                              <button
                                type="button"
                                onClick={() => openEditActualTime(row)}
                                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                                title="Điều chỉnh giờ vào / ra thực tế"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {canDeleteRow && !isEditingThis && !isConfirmingDelete && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteRowKey(row.rowKey)}
                                className="rounded-lg border border-red-200 p-1.5 text-red-600 transition-colors hover:bg-red-50"
                                title="Xóa ca làm việc"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {canDeleteRow && isConfirmingDelete && (
                              <>
                                <button
                                  type="button"
                                  disabled={savingId === row.rowKey}
                                  onClick={() => void handleDeleteShiftRow(row)}
                                  className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-red-700 whitespace-nowrap shrink-0"
                                >
                                  Xóa ca
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRowKey(null)}
                                  className="rounded-lg border border-slate-200 p-1 text-slate-500 transition-colors hover:bg-slate-100"
                                  title="Huỷ xóa"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {canManage &&
                              !row.isOffDay &&
                              log &&
                              log.checkOutTime &&
                              log.status !== 'completed' &&
                              !isEditingThis &&
                              !isConfirmingDelete && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkStatus(log, 'completed')}
                                  className="rounded-lg border border-sky-700/20 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-700 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                                >
                                  Xác nhận công
                                </button>
                              )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Period Summary Report */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="border-b border-slate-200/80 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Báo cáo tổng hợp công ({periodMode === 'day' ? 'Ngày' : periodMode === 'week' ? 'Tuần' : 'Tháng'})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Nhân sự</th>
                <th className="px-4 py-3">Bộ phận</th>
                <th className="px-4 py-3 text-right">Ca phân công</th>
                <th className="px-4 py-3 text-right">Ca đã chấm</th>
                <th className="px-4 py-3 text-right">Đang trong ca</th>
                <th className="px-4 py-3 text-right">Đã hoàn tất</th>
                <th className="px-4 py-3 text-right">Tổng giờ thực tế</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {staffSummary.map((row) => (
                <tr key={row.uid} className="transition-colors hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-medium text-slate-900">{row.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{row.dept}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {row.scheduledShifts}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-sky-700">
                    {row.attendedShifts}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                    {row.inProgressCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-sky-700">
                    {row.completedCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                    {(row.totalMinutes / 60).toFixed(2)} giờ
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
