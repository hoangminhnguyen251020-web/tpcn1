import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  ImagePlus,
  Lock,
  MessageSquare,
  Package,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  collection,
  doc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  downloadDataUrlImage,
  exportCustomerFeedbackExcelWithImages,
  FeedbackExcelRowInput,
} from '../lib/feedbackExport';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { compressProductImageFile } from '../lib/imageCompression';
import {
  clampStr,
  formatVnDate,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import {
  CustomerFeedback,
  CustomerFeedbackCategory,
  CustomerFeedbackTracker,
} from '../types';

interface FeedbackModuleProps {
  data: WorkspaceData;
}

interface FeedbackDraftSlot {
  category: CustomerFeedbackCategory;
  content: string;
  imageDataUrl: string;
  imageName: string;
  compressing: boolean;
}

function createEmptySlot(defaultCategory: CustomerFeedbackCategory): FeedbackDraftSlot {
  return {
    category: defaultCategory,
    content: '',
    imageDataUrl: '',
    imageName: '',
    compressing: false,
  };
}

function timestampToMillis(val: unknown): number {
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

function formatServerDateTime(val: unknown, fallbackDate: string): { time: string; date: string } {
  const ms = timestampToMillis(val);
  if (!ms) {
    return {
      time: 'Đang đồng bộ...',
      date: formatVnDate(fallbackDate),
    };
  }
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return {
    time: `${hh}:${mm}:${ss}`,
    date: `${day}/${month}/${year}`,
  };
}

function formatClockTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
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

const MIN_FEEDBACK_SLOTS = 2;
const MAX_FEEDBACK_SLOTS = 20;

export function FeedbackModule({ data }: FeedbackModuleProps) {
  const { firebaseUser, account, workspaceMemberUids, hasPerm } = useAuth();
  const canManage = hasPerm('feedback', 'manage');
  const today = todayIsoDate();

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Submission form state (minimum 2 customer feedback slots, expandable)
  const [slots, setSlots] = useState<FeedbackDraftSlot[]>(() => [
    createEmptySlot('product'),
    createEmptySlot('service'),
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Tracking table filters
  const [searchText, setSearchText] = useState('');
  const [dateMode, setDateMode] = useState<'all' | 'day' | 'week' | 'month'>('all');
  const [filterDay, setFilterDay] = useState(today);
  const [filterWeekBase, setFilterWeekBase] = useState(today);
  const [filterMonth, setFilterMonth] = useState(today.slice(0, 7));
  const [categoryFilter, setCategoryFilter] = useState<'all' | CustomerFeedbackCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'new' | 'reviewed'>('all');

  const weekRange = useMemo(() => {
    const mon = getMondayOfWeek(filterWeekBase || today);
    return {
      start: addDaysIso(mon, 0),
      end: addDaysIso(mon, 6),
    };
  }, [filterWeekBase, today]);

  const shiftFilterWeek = (deltaWeeks: number) => {
    const base = getMondayOfWeek(filterWeekBase || today);
    setFilterWeekBase(addDaysIso(base, deltaWeeks * 7));
  };

  // Manager modals (image lightbox + review note)
  const [previewImage, setPreviewImage] = useState<{
    src: string;
    title: string;
    subtitle: string;
  } | null>(null);
  const [reviewingItem, setReviewingItem] = useState<CustomerFeedback | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'new' | 'reviewed'>('reviewed');
  const [reviewNote, setReviewNote] = useState('');
  const [savingReview, setSavingReview] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  const feedbacksByTracker = useMemo(() => {
    const map = new Map<string, CustomerFeedback[]>();
    if (!canManage) return map;
    for (const item of data.customerFeedbacks) {
      const list = map.get(item.trackerId) || [];
      list.push(item);
      map.set(item.trackerId, list);
    }
    for (const [, list] of map) {
      list.sort((a, b) => a.slotIndex - b.slotIndex);
    }
    return map;
  }, [canManage, data.customerFeedbacks]);

  const sortedTrackers = useMemo(() => {
    return [...data.customerFeedbackTrackers].sort((a, b) => {
      const diff = timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt);
      if (diff !== 0) return diff;
      return b.submittedDate.localeCompare(a.submittedDate);
    });
  }, [data.customerFeedbackTrackers]);

  const filteredTrackers = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return sortedTrackers.filter((tracker) => {
      if (dateMode === 'day' && filterDay && tracker.submittedDate !== filterDay) {
        return false;
      }
      if (
        dateMode === 'week' &&
        (tracker.submittedDate < weekRange.start || tracker.submittedDate > weekRange.end)
      ) {
        return false;
      }
      if (dateMode === 'month' && filterMonth && !tracker.submittedDate.startsWith(filterMonth)) {
        return false;
      }

      const items = canManage ? feedbacksByTracker.get(tracker.id) || [] : [];
      if (canManage && categoryFilter !== 'all') {
        if (!items.some((it) => it.category === categoryFilter)) return false;
      }
      if (canManage && statusFilter !== 'all') {
        if (!items.some((it) => it.status === statusFilter)) return false;
      }

      if (!q) return true;
      const baseMatch =
        tracker.staffName.toLowerCase().includes(q) ||
        tracker.department.toLowerCase().includes(q) ||
        tracker.position.toLowerCase().includes(q);
      if (baseMatch) return true;
      if (!canManage) return false;
      return items.some(
        (it) =>
          it.productName.toLowerCase().includes(q) ||
          it.content.toLowerCase().includes(q) ||
          it.managerNote.toLowerCase().includes(q)
      );
    });
  }, [
    sortedTrackers,
    searchText,
    dateMode,
    filterDay,
    weekRange.start,
    weekRange.end,
    filterMonth,
    canManage,
    feedbacksByTracker,
    categoryFilter,
    statusFilter,
  ]);

  const managedTableRows = useMemo(() => {
    if (!canManage) return [];
    const q = searchText.trim().toLowerCase();
    const rows: Array<{
      key: string;
      tracker: CustomerFeedbackTracker;
      item: CustomerFeedback | null;
    }> = [];

    for (const tracker of filteredTrackers) {
      const items = feedbacksByTracker.get(tracker.id) || [];
      if (items.length === 0) {
        rows.push({ key: `${tracker.id}-pending`, tracker, item: null });
        continue;
      }
      const staffMatch =
        !q ||
        tracker.staffName.toLowerCase().includes(q) ||
        tracker.department.toLowerCase().includes(q) ||
        tracker.position.toLowerCase().includes(q);

      const matchingItems = items.filter((it) => {
        if (categoryFilter !== 'all' && it.category !== categoryFilter) return false;
        if (statusFilter !== 'all' && it.status !== statusFilter) return false;
        if (!q || staffMatch) return true;
        return (
          it.productName.toLowerCase().includes(q) ||
          it.content.toLowerCase().includes(q) ||
          it.managerNote.toLowerCase().includes(q)
        );
      });

      for (const item of matchingItems) {
        rows.push({ key: item.id, tracker, item });
      }
    }

    return rows;
  }, [
    canManage,
    filteredTrackers,
    feedbacksByTracker,
    categoryFilter,
    statusFilter,
    searchText,
  ]);

  const uniqueStaffCount = useMemo(() => {
    const uniqueUsers = new Set<string>();
    if (canManage) {
      for (const row of managedTableRows) {
        uniqueUsers.add(row.tracker.staffUid || row.tracker.staffName);
      }
    } else {
      for (const t of filteredTrackers) {
        uniqueUsers.add(t.staffUid || t.staffName);
      }
    }
    return uniqueUsers.size;
  }, [canManage, managedTableRows, filteredTrackers]);

  const totalSubmittedFeedbacks = useMemo(() => {
    if (canManage) {
      return managedTableRows.reduce(
        (sum, row) => sum + (row.item ? 1 : row.tracker.submittedCount || 1),
        0
      );
    }
    return filteredTrackers.reduce((sum, t) => sum + (t.submittedCount || 1), 0);
  }, [canManage, managedTableRows, filteredTrackers]);

  const todayUniqueStaffCount = useMemo(() => {
    const uniqueUsers = new Set<string>();
    for (const t of data.customerFeedbackTrackers) {
      if (t.submittedDate === today) {
        uniqueUsers.add(t.staffUid || t.staffName);
      }
    }
    return uniqueUsers.size;
  }, [data.customerFeedbackTrackers, today]);

  const myTodaySubmittedCount = useMemo(() => {
    if (!firebaseUser) return 0;
    return data.customerFeedbackTrackers
      .filter((t) => t.staffUid === firebaseUser.uid && t.submittedDate === today)
      .reduce((sum, t) => sum + (t.submittedCount || 1), 0);
  }, [data.customerFeedbackTrackers, firebaseUser, today]);

  const pendingReviewCount = useMemo(() => {
    if (!canManage) return 0;
    return data.customerFeedbacks.filter((f) => f.status === 'new').length;
  }, [canManage, data.customerFeedbacks]);

  const updateSlot = (
    slotIndexZeroBased: number,
    updater: (prev: FeedbackDraftSlot) => FeedbackDraftSlot
  ) => {
    setSlots((prev) =>
      prev.map((item, idx) => (idx === slotIndexZeroBased ? updater(item) : item))
    );
  };

  const handleAddSlot = () => {
    setFormError(null);
    setSlots((prev) => {
      if (prev.length >= MAX_FEEDBACK_SLOTS) return prev;
      return [...prev, createEmptySlot('product')];
    });
  };

  const handleRemoveSlot = (slotIndexZeroBased: number) => {
    setFormError(null);
    setSlots((prev) => {
      if (prev.length <= MIN_FEEDBACK_SLOTS) return prev;
      return prev.filter((_, idx) => idx !== slotIndexZeroBased);
    });
  };

  const handleImageUpload = async (
    slotIndexZeroBased: number,
    file: File | undefined
  ) => {
    if (!file) return;
    setFormError(null);
    updateSlot(slotIndexZeroBased, (prev) => ({ ...prev, compressing: true }));
    try {
      const compressed = await compressProductImageFile(file);
      updateSlot(slotIndexZeroBased, (prev) => ({
        ...prev,
        imageDataUrl: compressed,
        imageName: file.name,
        compressing: false,
      }));
    } catch (err) {
      updateSlot(slotIndexZeroBased, (prev) => ({ ...prev, compressing: false }));
      setFormError(
        err instanceof Error ? err.message : 'Không thể xử lý tệp hình ảnh.'
      );
    }
  };

  const [submittingSlotIdx, setSubmittingSlotIdx] = useState<number | null>(null);
  const anySlotCompressing = slots.some((s) => s.compressing);
  const filledSlotsCount = slots.filter((s) => clampStr(s.content, 1000).length > 0).length;

  const commitFeedbackSlots = async (
    itemsToSave: Array<{ draft: FeedbackDraftSlot; cleanContent: string }>
  ) => {
    if (!firebaseUser) return '';
    const trackerRef = doc(collection(db, 'customerFeedbackTrackers'));

    const staffName = clampStr(
      account?.displayName || firebaseUser.displayName || 'Nhân sự',
      100
    );
    const department = clampStr(account?.department || '', 80);
    const position = clampStr(account?.position || '', 80);
    const submittedDate = todayIsoDate();
    const memberUids = sanitizeUidList(
      [firebaseUser.uid, ...workspaceMemberUids],
      50
    );

    const batch = writeBatch(db);
    batch.set(trackerRef, {
      staffUid: firebaseUser.uid,
      staffName,
      department,
      position,
      submittedDate,
      submittedCount: itemsToSave.length,
      memberUids,
      createdBy: firebaseUser.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    itemsToSave.forEach((item, idx) => {
      const fbRef = doc(collection(db, 'customerFeedbacks'));
      batch.set(fbRef, {
        trackerId: trackerRef.id,
        staffUid: firebaseUser.uid,
        staffName,
        department,
        position,
        submittedDate,
        slotIndex: idx + 1,
        category: item.draft.category,
        productName: '',
        content: item.cleanContent,
        imageDataUrl: item.draft.imageDataUrl || '',
        status: 'new',
        managerNote: '',
        memberUids,
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    await batch.commit();
    return submittedDate;
  };

  const handleSubmitSingleSlot = async (slotIndexZeroBased: number) => {
    if (!firebaseUser || submitting || submittingSlotIdx !== null) return;
    const target = slots[slotIndexZeroBased];
    if (!target) return;

    setFormError(null);
    setFormSuccess(null);

    if (target.compressing) {
      setFormError(
        `Vui lòng chờ nén hình ảnh tại Ý kiến khách hàng ${slotIndexZeroBased + 1} hoàn tất.`
      );
      return;
    }

    const cleanContent = clampStr(target.content, 1000);
    if (!cleanContent) {
      setFormError(
        `Vui lòng nhập nội dung Ý kiến khách hàng ${slotIndexZeroBased + 1} trước khi gửi.`
      );
      return;
    }

    setSubmittingSlotIdx(slotIndexZeroBased);
    try {
      const submittedDate = await commitFeedbackSlots([
        { draft: target, cleanContent },
      ]);

      setSlots((prev) => {
        if (prev.length > MIN_FEEDBACK_SLOTS) {
          return prev.filter((_, idx) => idx !== slotIndexZeroBased);
        }
        return prev.map((item, idx) =>
          idx === slotIndexZeroBased ? createEmptySlot(item.category) : item
        );
      });

      setFormSuccess(
        `Đã gửi độc lập Ý kiến khách hàng ${slotIndexZeroBased + 1} thành công lúc ${formatClockTime(new Date())} (${formatVnDate(submittedDate)}).`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'customerFeedbackTrackers');
      setFormError('Không thể gửi ý kiến khách hàng. Vui lòng thử lại.');
    } finally {
      setSubmittingSlotIdx(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || submitting || submittingSlotIdx !== null) return;
    setFormError(null);
    setFormSuccess(null);

    if (anySlotCompressing) {
      setFormError('Vui lòng chờ xử lý nén hình ảnh hoàn tất trước khi nộp.');
      return;
    }

    const filledSlots = slots
      .map((s) => ({
        draft: s,
        cleanContent: clampStr(s.content, 1000),
      }))
      .filter((item) => item.cleanContent.length > 0);

    if (filledSlots.length === 0) {
      setFormError('Vui lòng nhập nội dung ít nhất 1 ý kiến khách hàng để gửi.');
      return;
    }

    setSubmitting(true);
    try {
      const submittedDate = await commitFeedbackSlots(filledSlots);

      setSlots([createEmptySlot('product'), createEmptySlot('service')]);
      setFormSuccess(
        `Đã ghi nhận ${filledSlots.length} ý kiến khách hàng thành công lúc ${formatClockTime(new Date())} (${formatVnDate(submittedDate)}).`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'customerFeedbackTrackers');
      setFormError('Không thể gửi ý kiến khách hàng. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  const openReviewModal = (item: CustomerFeedback) => {
    setReviewingItem(item);
    setReviewStatus(item.status === 'reviewed' ? 'reviewed' : 'reviewed');
    setReviewNote(item.managerNote || '');
  };

  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewingItem || !canManage) return;
    setSavingReview(true);
    try {
      await updateDoc(doc(db, 'customerFeedbacks', reviewingItem.id), {
        status: reviewStatus,
        managerNote: clampStr(reviewNote, 400),
        updatedAt: serverTimestamp(),
      });
      setReviewingItem(null);
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `customerFeedbacks/${reviewingItem.id}`
      );
    } finally {
      setSavingReview(false);
    }
  };

  const handleDeleteSubmission = async (tracker: CustomerFeedbackTracker) => {
    if (!canManage) return;
    const related = feedbacksByTracker.get(tracker.id) || [];
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'customerFeedbackTrackers', tracker.id));
      related.forEach((fb) => {
        batch.delete(doc(db, 'customerFeedbacks', fb.id));
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.DELETE,
        `customerFeedbackTrackers/${tracker.id}`
      );
    }
  };

  const handleExportExcel = async () => {
    if (!canManage || exportingExcel) return;
    const entries: FeedbackExcelRowInput[] = [];

    for (const row of managedTableRows) {
      if (!row.item) continue;
      const dt = formatServerDateTime(
        row.tracker.createdAt,
        row.tracker.submittedDate
      );
      entries.push({
        tracker: row.tracker,
        item: row.item,
        timeStr: dt.time,
        dateStr: dt.date,
      });
    }

    if (entries.length === 0) return;

    setExportingExcel(true);
    try {
      await exportCustomerFeedbackExcelWithImages(
        entries,
        `y-kien-khach-hang-${todayIsoDate()}.xlsx`
      );
    } finally {
      setExportingExcel(false);
    }
  };

  const renderSlotCard = (slotIndexZeroBased: number, draft: FeedbackDraftSlot) => {
    const slotNumber = slotIndexZeroBased + 1;
    const inputId = `feedback-img-slot-${slotNumber}`;
    const canRemove = slots.length > MIN_FEEDBACK_SLOTS;
    return (
      <div
        key={slotNumber}
        className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/50 p-4"
      >
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 pb-2.5">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
              <MessageSquare className="h-4 w-4 text-sky-700" />
              Ý kiến khách hàng {slotNumber}
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-medium text-slate-500 tabular-nums">
                {draft.content.trim().length}/1000
              </span>
              {canRemove && (
                <button
                  type="button"
                  onClick={() => handleRemoveSlot(slotIndexZeroBased)}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2 py-0.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 whitespace-nowrap"
                  title={`Xoá ý kiến khách hàng ${slotNumber}`}
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Xoá</span>
                </button>
              )}
            </div>
          </div>

          {/* Category Toggle */}
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Phân loại ý kiến
            </label>
            <div className="mt-1.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  updateSlot(slotIndexZeroBased, (p) => ({ ...p, category: 'product' }))
                }
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors duration-150 whitespace-nowrap ${
                  draft.category === 'product'
                    ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Package className="h-3.5 w-3.5 shrink-0" />
                <span>Sản phẩm</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  updateSlot(slotIndexZeroBased, (p) => ({ ...p, category: 'service' }))
                }
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors duration-150 whitespace-nowrap ${
                  draft.category === 'service'
                    ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>Chất lượng dịch vụ</span>
              </button>
            </div>
          </div>

          {/* Feedback Content */}
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Nội dung ý kiến khách hàng
            </label>
            <textarea
              rows={3}
              maxLength={1000}
              value={draft.content}
              onChange={(e) =>
                updateSlot(slotIndexZeroBased, (p) => ({
                  ...p,
                  content: e.target.value,
                }))
              }
              placeholder="Ghi rõ phản hồi, góp ý hoặc nhu cầu thực tế của khách hàng..."
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            />
          </div>
        </div>

        {/* Optional Product Image Attachment & Independent Submit */}
        <div className="mt-3 space-y-2.5 border-t border-slate-200/80 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700">
              Hình ảnh sản phẩm (tuỳ chọn)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={inputId}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-700/20 bg-white px-2.5 py-1.5 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-50 whitespace-nowrap shrink-0"
              >
                <ImagePlus className="h-3.5 w-3.5" />
                <span>
                  {draft.compressing
                    ? 'Đang nén ảnh...'
                    : draft.imageDataUrl
                      ? 'Đổi ảnh'
                      : 'Đính kèm ảnh'}
                </span>
              </label>
              <button
                type="button"
                onClick={() => void handleSubmitSingleSlot(slotIndexZeroBased)}
                disabled={
                  submitting ||
                  submittingSlotIdx !== null ||
                  draft.compressing ||
                  !draft.content.trim()
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                <span>
                  {submittingSlotIdx === slotIndexZeroBased
                    ? 'Đang gửi...'
                    : 'Gửi ý kiến này'}
                </span>
              </button>
            </div>
            <input
              id={inputId}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handleImageUpload(slotIndexZeroBased, file);
              }}
            />
          </div>

          {draft.imageDataUrl && (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-white p-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <img
                  src={draft.imageDataUrl}
                  alt={`Ảnh sản phẩm ý kiến ${slotNumber}`}
                  className="h-12 w-12 shrink-0 rounded-lg object-cover"
                />
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-slate-800">
                    {draft.imageName || 'Hình ảnh sản phẩm'}
                  </p>
                  <p className="text-xs text-slate-500">
                    Đã tối ưu dung lượng sẵn sàng gửi
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  updateSlot(slotIndexZeroBased, (p) => ({
                    ...p,
                    imageDataUrl: '',
                    imageName: '',
                  }))
                }
                className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-red-600"
                title="Xoá hình ảnh"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Real-Time Clock */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-slate-900">
            Thu thập ý kiến khách hàng
          </h2>
          <p className="text-xs text-slate-500">
            Có thể gửi độc lập từng ý kiến ngay khi phát sinh hoặc gửi gộp nhiều ý kiến cùng lúc (chỉ tiêu tối thiểu 2 ý kiến/ngày)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-xs">
            <Clock className="h-3.5 w-3.5 text-sky-700 shrink-0" />
            <span className="font-mono font-semibold tabular-nums text-sky-900">
              {formatClockTime(now)}
            </span>
            <span className="text-slate-300">·</span>
            <span className="font-mono tabular-nums text-slate-600">
              {formatVnDate(todayIsoDate())}
            </span>
          </div>

          {canManage && (
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              disabled={exportingExcel || managedTableRows.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-colors duration-150 hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>
                {exportingExcel ? 'Đang xuất Excel...' : 'Xuất file Excel'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Submission Form for All Active Users */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-slate-200/80 bg-white p-5"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Nộp ý kiến khách hàng mới (gửi độc lập từng thẻ hoặc gửi gộp nhiều ý kiến)
            </h3>
            <p className="text-xs text-slate-500">
              Nhân sự nộp:{' '}
              <span className="font-medium text-slate-700">
                {account?.displayName || firebaseUser?.displayName}
              </span>
              {account?.position ? ` · ${account.position}` : ''}
              {account?.department ? ` (${account.department})` : ''}
              <span className="mx-1.5 text-slate-300">|</span>
              <span
                className={`font-medium ${
                  myTodaySubmittedCount >= 2 ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                Hôm nay bạn đã gửi: {myTodaySubmittedCount}/2 ý kiến tối thiểu
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!canManage && (
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>Nội dung chi tiết chỉ Quản lý/Phê duyệt được phép xem</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleAddSlot}
              disabled={slots.length >= MAX_FEEDBACK_SLOTS}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/20 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <span>+ Thêm ý kiến khách hàng</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {slots.map((draft, idx) => renderSlotCard(idx, draft))}
        </div>

        {formError && (
          <div className="mt-4 rounded-xl border border-red-200/80 bg-red-50/80 px-3.5 py-2.5 text-xs font-medium text-red-700">
            {formError}
          </div>
        )}

        {formSuccess && (
          <div className="mt-4 flex items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/80 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
              {formSuccess}
            </span>
            <button
              type="button"
              onClick={() => setFormSuccess(null)}
              className="rounded-lg p-1 text-emerald-700 transition-colors hover:bg-emerald-100 hover:text-emerald-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 pt-4">
          <p className="text-xs text-slate-500">
            Bấm &ldquo;Gửi ý kiến này&rdquo; trên từng thẻ để gửi độc lập ngay, hoặc bấm nút bên phải để gửi tất cả thẻ đã nhập nội dung.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleAddSlot}
              disabled={slots.length >= MAX_FEEDBACK_SLOTS}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <span>+ Thêm ý kiến khác</span>
            </button>
            <button
              type="submit"
              disabled={
                submitting ||
                submittingSlotIdx !== null ||
                anySlotCompressing ||
                filledSlotsCount === 0
              }
              className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Send className="h-4 w-4" />
              <span>
                {submitting
                  ? `Đang gửi ${filledSlotsCount} ý kiến...`
                  : filledSlotsCount > 0
                    ? `Gửi ${filledSlotsCount} ý kiến đã nhập`
                    : 'Gửi tất cả ý kiến đã nhập'}
              </span>
            </button>
          </div>
        </div>
      </form>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200/80 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Tổng nhân sự đã gửi</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
            {uniqueStaffCount} nhân sự
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/80 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Tổng số ý kiến khách hàng</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight tabular-nums text-sky-700">
            {totalSubmittedFeedbacks} ý kiến
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/80 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">
            {canManage ? 'Ý kiến mới chờ xem xét' : 'Nhân sự gửi trong hôm nay'}
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
            {canManage ? `${pendingReviewCount} ý kiến` : `${todayUniqueStaffCount} nhân sự`}
          </div>
        </div>
      </div>

      {/* Real-Time Tracking Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Bảng theo dõi nhân sự đã gửi ý kiến ({uniqueStaffCount} nhân sự ·{' '}
              {totalSubmittedFeedbacks} ý kiến)
            </h3>
            <p className="text-xs text-slate-500">
              {canManage
                ? 'Chế độ Quản lý/Phê duyệt: hiển thị tách biệt nội dung ý kiến, hình ảnh sản phẩm, trạng thái và xuất Excel'
                : 'Hiển thị thông tin nhân sự gửi, số lượng ý kiến gửi và thời gian thực tế gửi'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={
                  canManage
                    ? 'Tìm nhân sự, sản phẩm, nội dung...'
                    : 'Tìm tên nhân sự, chức vụ...'
                }
                className="w-56 rounded-lg border border-slate-200 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-800 placeholder:text-slate-400 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            </div>

            <select
              value={dateMode}
              onChange={(e) =>
                setDateMode(e.target.value as 'all' | 'day' | 'week' | 'month')
              }
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            >
              <option value="all">Tất cả thời gian</option>
              <option value="day">Theo ngày</option>
              <option value="week">Theo tuần</option>
              <option value="month">Theo tháng</option>
            </select>

            {dateMode === 'day' && (
              <input
                type="date"
                value={filterDay}
                onChange={(e) => setFilterDay(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            )}

            {dateMode === 'week' && (
              <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-50/80 px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => shiftFilterWeek(-1)}
                  className="rounded-md p-1 text-slate-600 transition-colors hover:bg-white hover:text-sky-800"
                  title="Tuần trước"
                  aria-label="Tuần trước"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 font-mono text-xs font-medium text-slate-800 tabular-nums whitespace-nowrap">
                  {formatVnDate(weekRange.start)} – {formatVnDate(weekRange.end)}
                </span>
                <button
                  type="button"
                  onClick={() => shiftFilterWeek(1)}
                  className="rounded-md p-1 text-slate-600 transition-colors hover:bg-white hover:text-sky-800"
                  title="Tuần sau"
                  aria-label="Tuần sau"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <input
                  type="date"
                  value={filterWeekBase}
                  onChange={(e) => setFilterWeekBase(e.target.value || today)}
                  className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-xs text-slate-700"
                  title="Chọn ngày thuộc tuần cần xem"
                />
                <button
                  type="button"
                  onClick={() => setFilterWeekBase(today)}
                  className="rounded-md border border-sky-700/20 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap"
                >
                  Tuần này
                </button>
              </div>
            )}

            {dateMode === 'month' && (
              <input
                type="month"
                value={filterMonth}
                onChange={(e) => setFilterMonth(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            )}

            {canManage && (
              <>
                <select
                  value={categoryFilter}
                  onChange={(e) =>
                    setCategoryFilter(
                      e.target.value as 'all' | CustomerFeedbackCategory
                    )
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  <option value="all">Tất cả phân loại</option>
                  <option value="product">Sản phẩm</option>
                  <option value="service">Chất lượng dịch vụ</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as 'all' | 'new' | 'reviewed')
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  <option value="all">Tất cả trạng thái</option>
                  <option value="new">Mới tiếp nhận</option>
                  <option value="reviewed">Đã xem xét</option>
                </select>
              </>
            )}
          </div>
        </div>

        {(canManage ? managedTableRows.length === 0 : filteredTrackers.length === 0) ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            Chưa có lượt gửi ý kiến khách hàng nào phù hợp bộ lọc hiện tại.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">
                    Thời gian thực tế gửi
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap">Nhân sự gửi</th>
                  <th className="px-4 py-3 whitespace-nowrap">
                    Số lượng ý kiến gửi
                  </th>
                  {canManage ? (
                    <>
                      <th className="min-w-[260px] px-4 py-3">
                        Nội dung ý kiến
                      </th>
                      <th className="px-4 py-3 whitespace-nowrap">Hình ảnh</th>
                      <th className="px-4 py-3 whitespace-nowrap">Trạng thái</th>
                      <th className="px-4 py-3 text-right whitespace-nowrap">
                        Thao tác
                      </th>
                    </>
                  ) : (
                    <th className="px-4 py-3">Trạng thái bảo mật nội dung</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 align-top">
                {canManage
                  ? managedTableRows.map(({ key, tracker, item }) => {
                      const dt = formatServerDateTime(
                        tracker.createdAt,
                        tracker.submittedDate
                      );

                      return (
                        <tr key={key} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="font-mono text-xs font-semibold tabular-nums text-sky-800">
                              {dt.time}
                            </div>
                            <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                              {dt.date}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="font-medium text-slate-900">
                              {tracker.staffName}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              {tracker.position || 'Nhân viên'}
                              {tracker.department ? ` · ${tracker.department}` : ''}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                              {tracker.submittedCount} ý kiến
                            </div>
                            {item && tracker.submittedCount > 1 && (
                              <div className="mt-0.5 font-mono text-xs text-slate-500">
                                Mục #{item.slotIndex}/{tracker.submittedCount}
                              </div>
                            )}
                          </td>

                          {/* Separated Column 1: Nội dung ý kiến */}
                          <td className="max-w-md px-4 py-3.5">
                            {!item ? (
                              <span className="text-xs text-slate-400">
                                Đang tải nội dung chi tiết...
                              </span>
                            ) : (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                  <span
                                    className={`font-semibold ${
                                      item.category === 'product'
                                        ? 'text-sky-700'
                                        : 'text-teal-700'
                                    }`}
                                  >
                                    {item.category === 'product'
                                      ? 'Sản phẩm'
                                      : 'Chất lượng dịch vụ'}
                                  </span>
                                  {item.productName && (
                                    <>
                                      <span className="text-slate-300">·</span>
                                      <span className="font-medium text-slate-900">
                                        {item.productName}
                                      </span>
                                    </>
                                  )}
                                </div>
                                <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">
                                  {item.content}
                                </p>
                                {item.managerNote && (
                                  <p className="mt-1.5 rounded-lg bg-emerald-50/80 px-2.5 py-1.5 text-xs text-emerald-800">
                                    Ghi chú QL: {item.managerNote}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Separated Column 2: Hình ảnh */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {!item ? (
                              <span className="text-xs text-slate-400">—</span>
                            ) : item.imageDataUrl ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewImage({
                                      src: item.imageDataUrl,
                                      title:
                                        item.productName ||
                                        `Ảnh sản phẩm - ${tracker.staffName}`,
                                      subtitle: `Ý kiến #${item.slotIndex} · ${dt.time} ${dt.date}`,
                                    })
                                  }
                                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-1 pr-2 text-xs font-medium text-sky-700 transition-colors hover:border-sky-300 hover:bg-sky-50"
                                  title="Bấm để phóng to hình ảnh"
                                >
                                  <img
                                    src={item.imageDataUrl}
                                    alt={`Hình ảnh sản phẩm ${item.slotIndex}`}
                                    className="h-11 w-11 rounded object-cover"
                                  />
                                  <span className="inline-flex items-center gap-1">
                                    <ZoomIn className="h-3.5 w-3.5" />
                                    Xem ảnh
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    downloadDataUrlImage(
                                      item.imageDataUrl,
                                      `y-kien-${tracker.submittedDate}-${tracker.staffName}-${item.slotIndex}`
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 whitespace-nowrap"
                                  title="Tải hình ảnh về máy"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  <span>Tải ảnh</span>
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">Không có ảnh</span>
                            )}
                          </td>

                          {/* Separated Column 3: Trạng thái */}
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {!item ? (
                              <span className="text-xs text-slate-400">—</span>
                            ) : (
                              <div className="space-y-1">
                                <div
                                  className={`text-xs font-semibold ${
                                    item.status === 'reviewed'
                                      ? 'text-emerald-700'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  {item.status === 'reviewed'
                                    ? 'Đã xem xét'
                                    : 'Mới tiếp nhận'}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openReviewModal(item)}
                                  className="text-xs font-medium text-sky-700 hover:underline whitespace-nowrap"
                                >
                                  {item.status === 'reviewed'
                                    ? 'Sửa ghi chú'
                                    : 'Phê duyệt / Ghi chú'}
                                </button>
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => void handleDeleteSubmission(tracker)}
                              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                              title={`Xoá lượt gửi (${tracker.submittedCount} ý kiến)`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  : filteredTrackers.map((tracker) => {
                      const dt = formatServerDateTime(
                        tracker.createdAt,
                        tracker.submittedDate
                      );

                      return (
                        <tr key={tracker.id} className="transition-colors hover:bg-slate-50/70">
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="font-mono text-xs font-semibold tabular-nums text-sky-800">
                              {dt.time}
                            </div>
                            <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                              {dt.date}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="font-medium text-slate-900">
                              {tracker.staffName}
                            </div>
                            <div className="mt-0.5 text-xs text-slate-500">
                              {tracker.position || 'Nhân viên'}
                              {tracker.department ? ` · ${tracker.department}` : ''}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <span className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                              {tracker.submittedCount} ý kiến
                            </span>
                          </td>

                          <td className="px-4 py-3.5">
                            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                              <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                              <span>
                                Đã ghi nhận đủ {tracker.submittedCount} ý kiến (Nội dung, hình ảnh &amp; trạng thái chỉ Quản lý/Phê duyệt xem)
                              </span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Manager Modal: Image Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-[2px]"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="w-full max-w-2xl overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
              <div className="min-w-0">
                <h4 className="truncate text-sm font-semibold text-slate-900">
                  {previewImage.title}
                </h4>
                <p className="font-mono text-xs text-slate-500">
                  {previewImage.subtitle}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    downloadDataUrlImage(previewImage.src, previewImage.title)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Tải ảnh về</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewImage(null)}
                  className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="flex max-h-[75vh] items-center justify-center bg-slate-100 p-4">
              <img
                src={previewImage.src}
                alt={previewImage.title}
                className="max-h-[68vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Manager Modal: Review / Approve Customer Feedback */}
      {reviewingItem && canManage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                Xem xét ý kiến khách hàng #{reviewingItem.slotIndex}
              </h3>
              <button
                type="button"
                onClick={() => setReviewingItem(null)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveReview} className="space-y-4 p-5">
              <div className="rounded-lg bg-slate-50/90 p-3 text-xs text-slate-700">
                <div className="font-semibold text-slate-900">
                  {reviewingItem.staffName} ·{' '}
                  {reviewingItem.category === 'product'
                    ? 'Sản phẩm'
                    : 'Chất lượng dịch vụ'}
                </div>
                {reviewingItem.productName && (
                  <div className="mt-0.5 font-medium text-sky-800">
                    {reviewingItem.productName}
                  </div>
                )}
                <p className="mt-1.5 whitespace-pre-wrap leading-relaxed">
                  {reviewingItem.content}
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Trạng thái xử lý
                </label>
                <select
                  value={reviewStatus}
                  onChange={(e) =>
                    setReviewStatus(e.target.value as 'new' | 'reviewed')
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  <option value="reviewed">Đã xem xét / Phê duyệt</option>
                  <option value="new">Mới tiếp nhận</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Ghi chú của quản lý (tuỳ chọn)
                </label>
                <textarea
                  rows={3}
                  maxLength={400}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Hướng xử lý hoặc phản hồi cho nhân sự..."
                  className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setReviewingItem(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={savingReview}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-60"
                >
                  {savingReview ? 'Đang lưu...' : 'Lưu phê duyệt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
