import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Filter,
  Image as ImageIcon,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { PdfPreviewModal } from '../components/PdfPreviewModal';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  generateSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  canShareImageFiles,
  downloadImageFile,
  shareImageFile,
} from '../lib/imageDownload';
import {
  PdfPageOrientation,
  renderTablePdfDocument,
} from '../lib/pdfPrintExport';
import {
  ReturnImageLayout,
  renderReturnsImageDataUrl,
} from '../lib/returnsImageExport';
import {
  clampStr,
  formatVnDate,
  sanitizeDateStr,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import { ReturnCase, SupplierReturnPolicy } from '../types';

interface ReturnsModuleProps {
  data: WorkspaceData;
}

type SimpleReturnStatus = 'supplier_processing' | 'completed';
type TimeFilterMode = 'all' | 'day' | 'week' | 'month' | 'range';

interface ReturnRowDraft {
  staffUid: string;
  staffName: string;
  supplierName: string;
  productContent: string;
  returnPolicyDetail: string;
  status: SimpleReturnStatus;
  reportDate: string;
  processingTime: string;
}

const SIMPLE_STATUS_OPTIONS: Array<{
  value: SimpleReturnStatus;
  label: string;
}> = [
  { value: 'supplier_processing', label: 'Đang xử lý' },
  { value: 'completed', label: 'Đã xử lý' },
];

const RETURN_STATUS_LABELS: Record<SimpleReturnStatus, string> = {
  supplier_processing: 'Đang xử lý',
  completed: 'Đã xử lý',
};

function normalizeReturnStatus(status: ReturnCase['status']): SimpleReturnStatus {
  return status === 'completed' || status === 'rejected'
    ? 'completed'
    : 'supplier_processing';
}

function normalizeKey(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function buildShortNameMap(
  staffEntries: Array<{ uid: string; displayName: string; isActive: boolean }>
) {
  const active = staffEntries.filter((s) => s.isActive && s.displayName.trim());
  const givenCounts = new Map<string, number>();

  for (const s of active) {
    const parts = s.displayName.trim().split(/\s+/);
    const given = (parts[parts.length - 1] || '').toLowerCase();
    givenCounts.set(given, (givenCounts.get(given) || 0) + 1);
  }

  const options: Array<{ uid: string; fullName: string; shortName: string }> = [];
  const uidToShort = new Map<string, string>();
  const fullToShort = new Map<string, string>();

  for (const s of active) {
    const full = s.displayName.trim();
    const parts = full.split(/\s+/);
    let shortName = full;
    if (parts.length >= 3) {
      const given = parts[parts.length - 1];
      const count = givenCounts.get(given.toLowerCase()) || 0;
      shortName = count > 1 ? `${parts[0][0].toUpperCase()}.${given}` : given;
    } else if (parts.length === 2) {
      shortName = `${parts[0][0].toUpperCase()}.${parts[1]}`;
    }

    options.push({ uid: s.uid, fullName: full, shortName });
    uidToShort.set(s.uid, shortName);
    fullToShort.set(normalizeKey(full), shortName);
    fullToShort.set(normalizeKey(shortName), shortName);
  }

  options.sort((a, b) => a.shortName.localeCompare(b.shortName, 'vi'));
  return { options, uidToShort, fullToShort };
}

function fallbackShortName(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const parts = clean.split(' ');
  if (parts.length >= 3) return parts[parts.length - 1];
  if (parts.length === 2) return `${parts[0][0].toUpperCase()}.${parts[1]}`;
  return clean;
}

function timestampToMs(val: unknown): number {
  if (!val) return Number.MAX_SAFE_INTEGER;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  }
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') return rec.toMillis();
    if (typeof rec.seconds === 'number') return rec.seconds * 1000;
  }
  return Number.MAX_SAFE_INTEGER;
}

function timestampToDate(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? new Date(parsed) : null;
  }
  if (typeof val === 'object' && val !== null) {
    const rec = val as { toDate?: () => Date; toMillis?: () => number; seconds?: number };
    if (typeof rec.toDate === 'function') {
      const d = rec.toDate();
      return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof rec.toMillis === 'function') return new Date(rec.toMillis());
    if (typeof rec.seconds === 'number') return new Date(rec.seconds * 1000);
  }
  return null;
}

function formatDateObjVn(d: Date): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mo}/${yyyy}`;
}

function formatRealTimeTimestamp(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${hh}:${mm}:${ss} - ${dd}/${mo}/${yyyy}`;
}

function formatProcessingDisplay(val: string | undefined): string {
  const trimmed = (val || '').trim();
  if (!trimmed) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return formatVnDate(trimmed);
  return trimmed;
}

function getReturnStatusHint(
  status: SimpleReturnStatus,
  reportDate: string,
  processingTime: string | undefined,
  todayIso: string,
  isLockedForEditor: boolean,
  updatedAt?: unknown
): string {
  const cleanProcessing = (processingTime || '').trim();
  if (status === 'completed') {
    let dateDisplay = '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanProcessing)) {
      dateDisplay = formatVnDate(cleanProcessing);
    } else if (cleanProcessing) {
      dateDisplay = cleanProcessing;
    } else {
      const updatedDate = timestampToDate(updatedAt);
      dateDisplay = updatedDate ? formatDateObjVn(updatedDate) : formatVnDate(todayIso);
    }
    return `Xử lý: ${dateDisplay}${isLockedForEditor ? ' · Đã khoá' : ''}`;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(reportDate) && /^\d{4}-\d{2}-\d{2}$/.test(todayIso)) {
    const startMs = Date.parse(`${reportDate}T00:00:00`);
    const endMs = Date.parse(`${todayIso}T00:00:00`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const diffDays = Math.round((endMs - startMs) / 86400000);
      if (diffDays === 0) return 'Báo hôm nay';
      if (diffDays > 0) return `Đang mở ${diffDays} ngày`;
    }
  }
  return 'Chờ NCC xử lý';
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

interface CollapsibleWarehousePolicyProps {
  supplierInput: string;
  policies: SupplierReturnPolicy[];
  onApplyPolicyText?: (policyText: string) => void;
  compact?: boolean;
}

function CollapsibleWarehousePolicy({
  supplierInput,
  policies,
  onApplyPolicyText,
  compact = false,
}: CollapsibleWarehousePolicyProps) {
  const [open, setOpen] = useState(false);
  const cleanName = supplierInput.trim();
  const hasMatches = policies.length > 0;

  return (
    <div className={compact ? 'mt-1' : 'mt-1.5'}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={
          open
            ? 'Ẩn chính sách đổi trả'
            : 'Xem chính sách đổi trả từ Kho dữ liệu'
        }
        className={
          compact
            ? `inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-left text-xs font-medium transition-colors ${
                hasMatches
                  ? open
                    ? 'border-sky-300 bg-sky-100/80 text-sky-900'
                    : 'border-sky-200/80 bg-sky-50/70 text-sky-800 hover:bg-sky-100/80'
                  : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
              }`
            : `flex w-full items-center justify-between gap-1.5 rounded border px-2 py-1 text-left text-xs font-medium transition-colors ${
                hasMatches
                  ? 'border-sky-200 bg-sky-50/80 text-sky-800 hover:bg-sky-100/80'
                  : 'border-slate-200 bg-slate-50/80 text-slate-600 hover:bg-slate-100/80'
              }`
        }
      >
        <span className="inline-flex min-w-0 items-center gap-1">
          {open ? (
            <EyeOff
              className={`h-3 w-3 shrink-0 ${
                hasMatches ? 'text-sky-700' : 'text-slate-400'
              }`}
            />
          ) : (
            <Eye
              className={`h-3 w-3 shrink-0 ${
                hasMatches ? 'text-sky-700' : 'text-slate-400'
              }`}
            />
          )}
          <span className="truncate">
            {hasMatches
              ? `Xem CS đổi trả${policies.length > 1 ? ` (${policies.length})` : ''}`
              : cleanName
                ? 'Chưa có CS ĐT'
                : 'Xem CS đổi trả'}
          </span>
        </span>
        {!compact &&
          (open ? (
            <ChevronUp className="h-3 w-3 shrink-0 opacity-75" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0 opacity-75" />
          ))}
      </button>

      {open && (
        <div className="mt-1 space-y-2 rounded-md border border-sky-200 bg-white p-2 text-xs shadow-xs">
          {hasMatches ? (
            policies.map((pol) => (
              <div
                key={pol.id}
                className="space-y-1 border-b border-slate-100 pb-2 last:border-b-0 last:pb-0"
              >
                {(pol.supplierName || pol.category || pol.productName) && (
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold text-slate-500">
                    {pol.supplierName && <span>{pol.supplierName}</span>}
                    {pol.category && <span>· {pol.category}</span>}
                    {pol.productName && <span>· {pol.productName}</span>}
                  </div>
                )}
                <p className="whitespace-pre-wrap break-words leading-relaxed text-slate-800">
                  {pol.returnPolicy || 'Chưa cập nhật nội dung chính sách.'}
                </p>
                {onApplyPolicyText && pol.returnPolicy.trim() && (
                  <button
                    type="button"
                    onClick={() => onApplyPolicyText(pol.returnPolicy.trim())}
                    className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100"
                  >
                    <Check className="h-2.5 w-2.5" />
                    <span>Điền vào Hình thức ĐT</span>
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="whitespace-normal break-words leading-relaxed text-slate-500">
              {cleanName
                ? `Chưa tìm thấy chính sách đổi trả cho "${cleanName}" trong Kho dữ liệu.`
                : 'Nhập hoặc chọn Tên NCC HT để truy xuất chính sách đổi trả từ Kho dữ liệu.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function ReturnsModule({ data }: ReturnsModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('returns', 'edit');
  const canManage = hasPerm('returns', 'manage');
  const today = todayIsoDate();

  // Hidden-by-default inline-add & collapsible filter bar (consistent with Expiry & Promotions)
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Filter states
  const [searchTerm, setSearchTerm] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [staffFilter, setStaffFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | SimpleReturnStatus>('all');
  const [timeMode, setTimeMode] = useState<TimeFilterMode>('all');
  const [filterDay, setFilterDay] = useState(today);
  const [filterWeekBase, setFilterWeekBase] = useState(today);
  const [filterMonth, setFilterMonth] = useState(today.slice(0, 7));
  const [filterFromDate, setFilterFromDate] = useState(today);
  const [filterToDate, setFilterToDate] = useState(today);

  // Real-time update notice state
  const [sendingNotice, setSendingNotice] = useState(false);
  const [localLatestNotice, setLocalLatestNotice] = useState<{
    date: Date;
    byName: string;
    prevRemoteMs: number | null;
  } | null>(null);

  // Inline create & edit state
  const [newRow, setNewRow] = useState<ReturnRowDraft>(() => ({
    staffUid: firebaseUser?.uid ?? '',
    staffName: account?.displayName ?? '',
    supplierName: '',
    productContent: '',
    returnPolicyDetail: '',
    status: 'supplier_processing',
    reportDate: today,
    processingTime: '',
  }));
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ReturnRowDraft | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Image export modal state
  const [showImageModal, setShowImageModal] = useState(false);
  const [imageLayout, setImageLayout] = useState<ReturnImageLayout>('landscape');
  const [imageScope, setImageScope] = useState<'all' | 'filtered'>('all');
  const [generatingImage, setGeneratingImage] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);

  // PDF print export modal state
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [pdfOrientation, setPdfOrientation] = useState<PdfPageOrientation>('landscape');
  const [pdfScope, setPdfScope] = useState<'all' | 'filtered'>('all');
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [pdfPageUrls, setPdfPageUrls] = useState<string[]>([]);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);

  const staffMap = useMemo(() => buildShortNameMap(staffList), [staffList]);

  const activeStaffOptions = useMemo(() => {
    if (staffMap.options.length > 0) return staffMap.options;
    if (firebaseUser) {
      const full = account?.displayName || firebaseUser.displayName || 'Nhân viên';
      return [
        {
          uid: firebaseUser.uid,
          fullName: full,
          shortName: fallbackShortName(full) || full,
        },
      ];
    }
    return [];
  }, [staffMap.options, firebaseUser, account]);

  const toShortStaffName = (uid: string, rawName: string): string => {
    if (uid && staffMap.uidToShort.has(uid)) {
      return staffMap.uidToShort.get(uid) || rawName;
    }
    const clean = (rawName || '').trim();
    if (!clean) return '—';
    return staffMap.fullToShort.get(normalizeKey(clean)) || fallbackShortName(clean);
  };

  const toFullStaffName = (uid: string, fallbackName: string): string => {
    const matched = staffList.find((s) => s.uid === uid);
    return (
      matched?.displayName ||
      fallbackName ||
      account?.displayName ||
      firebaseUser?.displayName ||
      'Nhân viên'
    );
  };

  const warehousePoliciesLookup = useMemo(() => {
    const bySys = new Map<string, SupplierReturnPolicy[]>();
    const bySup = new Map<string, SupplierReturnPolicy[]>();
    const datalistMap = new Map<string, string>();

    for (const pol of data.supplierPolicies) {
      const sysName = (pol.systemSupplierName || '').trim();
      const supName = (pol.supplierName || '').trim();
      if (sysName) {
        const k = normalizeKey(sysName);
        const list = bySys.get(k) || [];
        list.push(pol);
        bySys.set(k, list);

        if (!datalistMap.has(sysName)) {
          const preview = [supName, pol.returnPolicy.slice(0, 60)]
            .filter(Boolean)
            .join(' — ');
          datalistMap.set(sysName, preview);
        }
      }
      if (supName) {
        const k = normalizeKey(supName);
        const list = bySup.get(k) || [];
        list.push(pol);
        bySup.set(k, list);
      }
    }

    for (const r of data.returnCases) {
      const name = r.supplierName.trim();
      if (name && !datalistMap.has(name)) {
        datalistMap.set(name, '');
      }
    }

    const datalistOptions = Array.from(datalistMap.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.value.localeCompare(b.value, 'vi'));

    return { bySys, bySup, datalistOptions };
  }, [data.supplierPolicies, data.returnCases]);

  const findPoliciesBySysSupplier = (rawName: string): SupplierReturnPolicy[] => {
    const k = normalizeKey(rawName);
    if (!k) return [];
    return (
      warehousePoliciesLookup.bySys.get(k) ||
      warehousePoliciesLookup.bySup.get(k) ||
      []
    );
  };

  const distinctSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const r of data.returnCases) {
      const name = r.supplierName.trim();
      if (name) set.add(name);
    }
    for (const p of data.supplierPolicies) {
      const sysName = (p.systemSupplierName || p.supplierName || '').trim();
      if (sysName) set.add(sysName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [data.returnCases, data.supplierPolicies]);

  const distinctStaffFilterOptions = useMemo(() => {
    const map = new Map<string, { uid: string; shortName: string; fullName: string }>();
    for (const opt of activeStaffOptions) {
      map.set(opt.uid, opt);
    }
    for (const r of data.returnCases) {
      const key = r.staffUid || r.staffName;
      if (key && !map.has(key)) {
        const full = r.staffName || 'Nhân viên';
        map.set(key, {
          uid: key,
          shortName: toShortStaffName(r.staffUid, full),
          fullName: full,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.shortName.localeCompare(b.shortName, 'vi')
    );
  }, [activeStaffOptions, data.returnCases]);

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

  const baseFiltered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return data.returnCases
      .filter((r) =>
        supplierFilter === 'all' ? true : r.supplierName.trim() === supplierFilter
      )
      .filter((r) => {
        if (staffFilter === 'all') return true;
        return (r.staffUid || r.staffName) === staffFilter;
      })
      .filter((r) => {
        if (timeMode === 'day' && filterDay) {
          return r.reportDate === filterDay;
        }
        if (timeMode === 'week') {
          return r.reportDate >= weekRange.start && r.reportDate <= weekRange.end;
        }
        if (timeMode === 'month' && filterMonth) {
          return r.reportDate.startsWith(filterMonth);
        }
        if (timeMode === 'range') {
          if (filterFromDate && r.reportDate < filterFromDate) return false;
          if (filterToDate && r.reportDate > filterToDate) return false;
          return true;
        }
        return true;
      })
      .filter((r) => {
        if (!q) return true;
        const shortStaff = toShortStaffName(r.staffUid, r.staffName).toLowerCase();
        return (
          r.staffName.toLowerCase().includes(q) ||
          shortStaff.includes(q) ||
          r.supplierName.toLowerCase().includes(q) ||
          r.productContent.toLowerCase().includes(q) ||
          r.returnPolicyDetail.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const tsDiff = timestampToMs(a.createdAt) - timestampToMs(b.createdAt);
        if (tsDiff !== 0) return tsDiff;
        const dateCmp = a.reportDate.localeCompare(b.reportDate);
        if (dateCmp !== 0) return dateCmp;
        return a.id.localeCompare(b.id);
      });
  }, [
    data.returnCases,
    supplierFilter,
    staffFilter,
    timeMode,
    filterDay,
    weekRange.start,
    weekRange.end,
    filterMonth,
    filterFromDate,
    filterToDate,
    searchTerm,
  ]);

  const statusCounts = useMemo(() => {
    let activeCount = 0;
    let completedCount = 0;
    for (const r of baseFiltered) {
      if (normalizeReturnStatus(r.status) === 'completed') completedCount += 1;
      else activeCount += 1;
    }
    return {
      total: baseFiltered.length,
      activeCount,
      completedCount,
    };
  }, [baseFiltered]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return baseFiltered;
    return baseFiltered.filter((r) => normalizeReturnStatus(r.status) === statusFilter);
  }, [baseFiltered, statusFilter]);

  const activeFilterCount =
    (searchTerm.trim() !== '' ? 1 : 0) +
    (supplierFilter !== 'all' ? 1 : 0) +
    (staffFilter !== 'all' ? 1 : 0) +
    (statusFilter !== 'all' ? 1 : 0) +
    (timeMode !== 'all' ? 1 : 0);

  const resetFilters = () => {
    setSearchTerm('');
    setSupplierFilter('all');
    setStaffFilter('all');
    setStatusFilter('all');
    setTimeMode('all');
  };

  // Real-time update notice
  const remoteNoticeDate = timestampToDate(data.returnUpdateNotice?.updatedAt);
  const remoteNoticeMs = remoteNoticeDate ? remoteNoticeDate.getTime() : null;

  useEffect(() => {
    if (
      localLatestNotice &&
      remoteNoticeMs !== null &&
      remoteNoticeMs !== localLatestNotice.prevRemoteMs
    ) {
      setLocalLatestNotice(null);
    }
  }, [localLatestNotice, remoteNoticeMs]);

  const effectiveNotice = useMemo(() => {
    if (localLatestNotice) {
      return { date: localLatestNotice.date, byName: localLatestNotice.byName };
    }
    if (remoteNoticeDate) {
      return {
        date: remoteNoticeDate,
        byName: data.returnUpdateNotice?.updatedByName || '',
      };
    }
    return null;
  }, [localLatestNotice, remoteNoticeDate, data.returnUpdateNotice?.updatedByName]);

  const handleSendUpdateNotice = async () => {
    if (!firebaseUser || !canEdit || sendingNotice) return;
    const clickedAt = new Date();
    const actorName = clampStr(
      account?.displayName || firebaseUser.displayName || firebaseUser.email || 'Nhân viên',
      100
    );
    const formatted = formatRealTimeTimestamp(clickedAt);

    setLocalLatestNotice({
      date: clickedAt,
      byName: actorName,
      prevRemoteMs: remoteNoticeMs,
    });
    setNotice({
      type: 'success',
      text: `Đã cập nhật và gửi thông báo mới nhất lúc ${formatted}.`,
    });

    setSendingNotice(true);
    const noticeRef = doc(db, 'returnUpdateNotices', 'latest');
    const cleanMembers = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
    try {
      if (data.returnUpdateNotice) {
        await updateDoc(noticeRef, {
          updatedByUid: clampStr(firebaseUser.uid, 128),
          updatedByName: actorName,
          memberUids: cleanMembers,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(noticeRef, {
          updatedByUid: clampStr(firebaseUser.uid, 128),
          updatedByName: actorName,
          memberUids: cleanMembers,
          createdBy: clampStr(firebaseUser.uid, 128),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(
        err,
        data.returnUpdateNotice ? OperationType.UPDATE : OperationType.CREATE,
        'returnUpdateNotices/latest'
      );
      setNotice({
        type: 'error',
        text: 'Không thể đồng bộ thông báo cập nhật lên máy chủ. Vui lòng thử lại.',
      });
    } finally {
      setSendingNotice(false);
    }
  };

  // Create new return case
  const handleCreateInline = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!firebaseUser || !canEdit || saving) return;
    setNotice(null);

    const effectiveStaffUid = newRow.staffUid || firebaseUser.uid;
    const resolvedStaffName = toFullStaffName(effectiveStaffUid, newRow.staffName);
    const cleanSupplier = clampStr(newRow.supplierName, 140);
    const cleanProduct = clampStr(newRow.productContent, 400);
    const cleanPolicy = clampStr(newRow.returnPolicyDetail, 600);
    const cleanReportDate = sanitizeDateStr(newRow.reportDate, today);
    const cleanProcessingTime =
      newRow.status === 'completed'
        ? sanitizeDateStr(newRow.processingTime, today)
        : '';

    if (!cleanSupplier || !cleanProduct || !cleanPolicy) {
      setNotice({
        type: 'error',
        text: 'Vui lòng nhập đầy đủ Tên NCC HT, Hàng đổi trả và Hình thức ĐT.',
      });
      return;
    }

    setSaving(true);
    const id = generateSafeId('ret');
    try {
      await setDoc(doc(db, 'returnCases', id), {
        staffUid: clampStr(effectiveStaffUid, 128),
        staffName: clampStr(resolvedStaffName, 100),
        supplierName: cleanSupplier,
        productContent: cleanProduct,
        returnPolicyDetail: cleanPolicy,
        status: newRow.status,
        reportDate: cleanReportDate,
        processingTime: cleanProcessingTime,
        notes: '',
        memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNewRow({
        staffUid: effectiveStaffUid,
        staffName: resolvedStaffName,
        supplierName: '',
        productContent: '',
        returnPolicyDetail: '',
        status: 'supplier_processing',
        reportDate: today,
        processingTime: '',
      });
      setNotice({
        type: 'success',
        text: `Đã thêm hồ sơ đổi trả Tên NCC HT "${cleanSupplier}".`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `returnCases/${id}`);
      setNotice({
        type: 'error',
        text: 'Không thể lưu hồ sơ mới. Vui lòng kiểm tra lại dữ liệu.',
      });
    } finally {
      setSaving(false);
    }
  };

  const startInlineEdit = (rc: ReturnCase) => {
    const normalized = normalizeReturnStatus(rc.status);
    setConfirmDeleteId(null);
    setEditingId(rc.id);
    setEditDraft({
      staffUid: rc.staffUid,
      staffName: rc.staffName,
      supplierName: rc.supplierName,
      productContent: rc.productContent,
      returnPolicyDetail: rc.returnPolicyDetail,
      status: normalized,
      reportDate: rc.reportDate || today,
      processingTime: rc.processingTime || '',
    });
  };

  const handleSaveInlineEdit = async (rc: ReturnCase) => {
    if (!firebaseUser || !canEdit || !editDraft || saving) return;
    const isTerminal = normalizeReturnStatus(rc.status) === 'completed';
    if (!canManage && isTerminal) return;

    const cleanSupplier = clampStr(editDraft.supplierName, 140);
    const cleanProduct = clampStr(editDraft.productContent, 400);
    const cleanPolicy = clampStr(editDraft.returnPolicyDetail, 600);
    const cleanReportDate = sanitizeDateStr(editDraft.reportDate, rc.reportDate || today);
    const cleanProcessingTime =
      editDraft.status === 'completed'
        ? clampStr(editDraft.processingTime.trim() || today, 64)
        : '';
    const resolvedStaffName = toFullStaffName(editDraft.staffUid, editDraft.staffName);

    if (!cleanSupplier || !cleanProduct || !cleanPolicy) {
      setNotice({
        type: 'error',
        text: 'Tên NCC HT, Hàng đổi trả và Hình thức ĐT không được để trống.',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'returnCases', rc.id), {
        staffUid: clampStr(editDraft.staffUid, 128),
        staffName: clampStr(resolvedStaffName, 100),
        supplierName: cleanSupplier,
        productContent: cleanProduct,
        returnPolicyDetail: cleanPolicy,
        status: editDraft.status,
        reportDate: cleanReportDate,
        processingTime: cleanProcessingTime,
        updatedAt: serverTimestamp(),
      });
      setEditingId(null);
      setEditDraft(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `returnCases/${rc.id}`);
      setNotice({
        type: 'error',
        text: 'Không thể cập nhật hồ sơ. Vui lòng thử lại.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatusChange = async (
    rc: ReturnCase,
    nextStatus: SimpleReturnStatus
  ) => {
    if (!firebaseUser || !canEdit || saving) return;
    const currentStatus = normalizeReturnStatus(rc.status);
    if (currentStatus === nextStatus) return;
    if (!canManage && currentStatus === 'completed') return;

    const nextProcessingTime =
      nextStatus === 'completed'
        ? (rc.processingTime || '').trim() || today
        : '';

    setSaving(true);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'returnCases', rc.id), {
        staffUid: clampStr(rc.staffUid, 128),
        staffName: clampStr(rc.staffName, 100),
        supplierName: clampStr(rc.supplierName, 140),
        productContent: clampStr(rc.productContent, 400),
        returnPolicyDetail: clampStr(rc.returnPolicyDetail, 600),
        status: nextStatus,
        reportDate: sanitizeDateStr(rc.reportDate, today),
        processingTime: clampStr(nextProcessingTime, 64),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `returnCases/${rc.id}`);
      setNotice({
        type: 'error',
        text: 'Không thể cập nhật tiến độ hồ sơ. Vui lòng thử lại.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (rc: ReturnCase) => {
    if (!canManage || saving) return;
    setSaving(true);
    try {
      await deleteDoc(doc(db, 'returnCases', rc.id));
      setConfirmDeleteId(null);
      if (editingId === rc.id) {
        setEditingId(null);
        setEditDraft(null);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `returnCases/${rc.id}`);
      setNotice({
        type: 'error',
        text: 'Không thể xoá hồ sơ đổi trả. Vui lòng thử lại.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleExportExcel = () => {
    const rows = filtered.map((r, idx) => {
      const normalized = normalizeReturnStatus(r.status);
      const completedDate =
        normalized === 'completed'
          ? r.processingTime
            ? formatProcessingDisplay(r.processingTime)
            : (() => {
                const updatedDate = timestampToDate(r.updatedAt);
                return updatedDate ? formatDateObjVn(updatedDate) : '';
              })()
          : '';
      return {
        'STT': idx + 1,
        'PT': toShortStaffName(r.staffUid, r.staffName),
        'Phụ trách': r.staffName,
        'Tên NCC HT': r.supplierName,
        'Hàng đổi trả': r.productContent,
        'Hình thức ĐT': r.returnPolicyDetail,
        'Tiến độ': RETURN_STATUS_LABELS[normalized],
        'Thời gian báo đổi trả': formatVnDate(r.reportDate),
        'Ngày xử lý': completedDate,
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'DoiTraHangHoa');
    XLSX.writeFile(wb, `theo-doi-doi-tra-${todayIsoDate()}.xlsx`);
  };

  const allSortedForExport = useMemo(() => {
    return [...data.returnCases].sort((a, b) => {
      const tsDiff = timestampToMs(a.createdAt) - timestampToMs(b.createdAt);
      if (tsDiff !== 0) return tsDiff;
      const dateCmp = a.reportDate.localeCompare(b.reportDate);
      if (dateCmp !== 0) return dateCmp;
      return a.id.localeCompare(b.id);
    });
  }, [data.returnCases]);

  const mapReturnRowsForExport = (source: ReturnCase[]) =>
    source.map((rc, idx) => {
      const normalizedStatus = normalizeReturnStatus(rc.status);
      const isTerminal = normalizedStatus === 'completed';
      const hint = getReturnStatusHint(
        normalizedStatus,
        rc.reportDate,
        rc.processingTime,
        today,
        isTerminal,
        rc.updatedAt
      );
      return {
        stt: idx + 1,
        staffShortName: toShortStaffName(rc.staffUid, rc.staffName),
        staffFullName: rc.staffName,
        supplierName: rc.supplierName,
        productContent: rc.productContent,
        returnPolicyDetail: rc.returnPolicyDetail,
        status: normalizedStatus,
        statusLabel: RETURN_STATUS_LABELS[normalizedStatus],
        statusHint: hint,
        reportDate: rc.reportDate,
      };
    });

  const handleOpenImagePreview = async (
    layoutFlag: ReturnImageLayout = imageLayout,
    scopeFlag: 'all' | 'filtered' = imageScope
  ) => {
    setShowImageModal(true);
    setGeneratingImage(true);
    try {
      const source = scopeFlag === 'filtered' ? filtered : allSortedForExport;
      const dataUrl = await renderReturnsImageDataUrl({
        rows: mapReturnRowsForExport(source),
        layout: layoutFlag,
        isFilteredSubset: scopeFlag === 'filtered' && activeFilterCount > 0,
      });
      setImagePreviewUrl(dataUrl);
    } catch (err) {
      setShowImageModal(false);
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tạo hình ảnh Đổi trả hàng hoá.',
      });
    } finally {
      setGeneratingImage(false);
    }
  };

  const canMobileShare = useMemo(() => canShareImageFiles(), []);

  const getReturnsImageFilename = () =>
    `theo-doi-doi-tra-${todayIsoDate()}${
      imageLayout === 'mobile' ? '-dien-thoai' : ''
    }`;

  const handleDownloadReturnsImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await downloadImageFile(imagePreviewUrl, getReturnsImageFilename());
    if (!res.ok && res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleShareReturnsImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await shareImageFile(
      imagePreviewUrl,
      getReturnsImageFilename(),
      'Theo dõi Đổi trả hàng hoá'
    );
    if (!res.ok && !res.cancelled && res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleOpenPdfPreview = async (
    orientFlag: PdfPageOrientation = pdfOrientation,
    scopeFlag: 'all' | 'filtered' = pdfScope
  ) => {
    setShowPdfModal(true);
    setGeneratingPdf(true);
    try {
      const source = scopeFlag === 'filtered' ? filtered : allSortedForExport;
      const exportRows = mapReturnRowsForExport(source);
      const activeCount = exportRows.filter(
        (r) => r.status === 'supplier_processing'
      ).length;
      const completedCount = exportRows.filter((r) => r.status === 'completed').length;

      const res = await renderTablePdfDocument({
        title: 'BÁO CÁO THEO DÕI ĐỔI TRẢ HÀNG HOÁ',
        subtitle: `${
          scopeFlag === 'filtered' && activeFilterCount > 0
            ? 'Theo bộ lọc đang chọn'
            : 'Toàn bộ hồ sơ đổi trả'
        } · Tổng ${exportRows.length} hồ sơ (${activeCount} đang xử lý, ${completedCount} đã xử lý)`,
        orientation: orientFlag,
        summaryChips: [
          { label: 'Tổng hồ sơ', value: `${exportRows.length}` },
          { label: 'Đang xử lý', value: `${activeCount}` },
          { label: 'Đã xử lý', value: `${completedCount}` },
        ],
        columns: [
          { label: 'STT', weight: 4, align: 'center', mono: true },
          { label: 'PT', weight: 7, align: 'left' },
          { label: 'Tên NCC HT', weight: 16, align: 'left' },
          { label: 'Hàng đổi trả', weight: 32, align: 'left' },
          { label: 'Hình thức ĐT', weight: 16, align: 'left' },
          { label: 'Tiến độ', weight: 16, align: 'left' },
          { label: 'Báo ĐT', weight: 9, align: 'center', mono: true },
        ],
        rows: exportRows.map((r) => ({
          rowTint: r.status === 'completed' ? 'emerald' : 'none',
          cells: [
            { text: String(r.stt), bold: true, tone: 'muted' },
            { text: r.staffShortName || '—', bold: true },
            { text: r.supplierName, bold: true, tone: 'sky' },
            { text: r.productContent },
            { text: r.returnPolicyDetail },
            {
              badge: {
                label: r.statusLabel,
                tone: r.status === 'completed' ? 'emerald' : 'amber',
              },
              subText: r.statusHint,
              subTextTone: r.status === 'completed' ? 'emerald' : 'muted',
            },
            { text: formatVnDate(r.reportDate), bold: true },
          ],
        })),
        footerNote: 'Hồ sơ theo dõi đổi trả hàng hoá nội bộ',
        emptyMessage: 'Chưa có hồ sơ đổi trả hàng hoá nào để in.',
      });
      setPdfPageUrls(res.pageDataUrls);
      setPdfBlob(res.pdfBlob);
    } catch (err) {
      setShowPdfModal(false);
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tạo file PDF Đổi trả hàng hoá.',
      });
    } finally {
      setGeneratingPdf(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Top Action Toolbar (Consistent with Expiry & Promotions) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs text-slate-600">
            <Bell className="h-3.5 w-3.5 shrink-0 text-sky-700" />
            {effectiveNotice ? (
              <span className="break-words">
                Cập nhật:{' '}
                <strong className="font-mono font-semibold tabular-nums text-slate-900">
                  {formatRealTimeTimestamp(effectiveNotice.date)}
                </strong>
                {effectiveNotice.byName && (
                  <span className="text-slate-500">
                    {' '}
                    · {fallbackShortName(effectiveNotice.byName)}
                  </span>
                )}
              </span>
            ) : (
              <span className="text-slate-500">Chưa có thông báo cập nhật</span>
            )}
          </div>

          {canEdit && (
            <button
              type="button"
              disabled={sendingNotice}
              onClick={() => void handleSendUpdateNotice()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 shrink-0 ${sendingNotice ? 'animate-spin' : ''}`}
              />
              <span>{sendingNotice ? 'Đang gửi...' : 'Cập nhật'}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const nextScope = activeFilterCount > 0 ? 'filtered' : 'all';
              setImageScope(nextScope);
              void handleOpenImagePreview(imageLayout, nextScope);
            }}
            disabled={data.returnCases.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200/80 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>Xuất ảnh ĐT</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const nextScope = activeFilterCount > 0 ? 'filtered' : 'all';
              setPdfScope(nextScope);
              void handleOpenPdfPreview(pdfOrientation, nextScope);
            }}
            disabled={data.returnCases.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-1.5 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Xuất PDF</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Xuất Excel</span>
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={() => setShowInlineAdd((v) => !v)}
              title={showInlineAdd ? 'Đóng dòng nhập mới' : 'Mở dòng nhập mới'}
              aria-label={showInlineAdd ? 'Đóng dòng nhập mới' : 'Mở dòng nhập mới'}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                showInlineAdd
                  ? 'border-sky-700 bg-sky-700 text-white hover:bg-sky-800'
                  : 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100'
              }`}
            >
              {showInlineAdd ? <X className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs sm:text-sm ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 text-slate-500 hover:bg-white/60"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Compact Summary Strip (Thu gọn mục Thống kê tiết kiệm diện tích) */}
      <div className="grid grid-cols-3 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            statusFilter === 'all'
              ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900 ring-1 ring-sky-600/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-sky-300'
          }`}
        >
          <span className="truncate">Tất cả</span>
          <span className="font-mono font-bold tabular-nums text-sky-800">
            {statusCounts.total}
          </span>
        </button>

        <button
          type="button"
          onClick={() =>
            setStatusFilter(
              statusFilter === 'supplier_processing' ? 'all' : 'supplier_processing'
            )
          }
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            statusFilter === 'supplier_processing'
              ? 'border-amber-500 bg-amber-50 font-semibold text-amber-900 ring-1 ring-amber-500/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-amber-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span className="truncate">Đang xử lý</span>
          </span>
          <span className="font-mono font-bold tabular-nums text-amber-700">
            {statusCounts.activeCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() =>
            setStatusFilter(statusFilter === 'completed' ? 'all' : 'completed')
          }
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            statusFilter === 'completed'
              ? 'border-emerald-500 bg-emerald-50 font-semibold text-emerald-900 ring-1 ring-emerald-500/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-emerald-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
            <span className="truncate">Đã xử lý</span>
          </span>
          <span className="font-mono font-bold tabular-nums text-emerald-700">
            {statusCounts.completedCount}
          </span>
        </button>
      </div>

      {/* Main Card: Collapsible Filter Bar + Mobile Portrait Cards + Desktop Auto-Wrapping Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        {/* Compact Collapsible Filter Header */}
        <div className="border-b border-slate-200/80 bg-slate-50/50 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[220px]">
              <div className="relative flex-1 min-w-[180px] max-w-sm">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Tìm Tên NCC HT, hàng đổi trả, hình thức ĐT, PT..."
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none"
                />
              </div>

              <button
                type="button"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  filtersOpen || activeFilterCount > 0
                    ? 'border-sky-300 bg-sky-50 text-sky-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>Bộ lọc</span>
                {activeFilterCount > 0 && (
                  <span className="rounded bg-sky-700 px-1.5 py-0.5 font-mono text-xs text-white">
                    {activeFilterCount}
                  </span>
                )}
                {filtersOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs font-medium text-rose-600 hover:underline whitespace-nowrap"
                >
                  Xoá lọc
                </button>
              )}
            </div>

            <div className="text-xs text-slate-500 whitespace-nowrap">
              Hiển thị{' '}
              <strong className="font-mono tabular-nums text-slate-800">
                {filtered.length}
              </strong>{' '}
              / {data.returnCases.length} hồ sơ
            </div>
          </div>

          {filtersOpen && (
            <div className="mt-3 space-y-2.5 border-t border-slate-200/70 pt-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Tên NCC HT
                  </label>
                  <select
                    value={supplierFilter}
                    onChange={(e) => setSupplierFilter(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="all">Tất cả Tên NCC HT</option>
                    {distinctSuppliers.map((sup) => (
                      <option key={sup} value={sup}>
                        {sup}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    PT
                  </label>
                  <select
                    value={staffFilter}
                    onChange={(e) => setStaffFilter(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="all">Tất cả PT</option>
                    {distinctStaffFilterOptions.map((st) => (
                      <option key={st.uid} value={st.uid}>
                        {st.shortName} ({st.fullName})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Tiến độ
                  </label>
                  <select
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(e.target.value as 'all' | SimpleReturnStatus)
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="all">Tất cả tiến độ</option>
                    {SIMPLE_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-600">
                    Lọc theo thời gian
                  </label>
                  <select
                    value={timeMode}
                    onChange={(e) => setTimeMode(e.target.value as TimeFilterMode)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                  >
                    <option value="all">Tất cả thời gian</option>
                    <option value="day">Theo ngày</option>
                    <option value="week">Theo tuần</option>
                    <option value="month">Theo tháng</option>
                    <option value="range">Khoảng ngày</option>
                  </select>
                </div>
              </div>

              {timeMode !== 'all' && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {timeMode === 'day' && (
                    <div className="inline-flex items-center gap-2">
                      <span className="text-xs text-slate-600">Ngày báo đổi trả:</span>
                      <input
                        type="date"
                        value={filterDay}
                        onChange={(e) => setFilterDay(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                      />
                    </div>
                  )}

                  {timeMode === 'week' && (
                    <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-1.5 py-1">
                      <button
                        type="button"
                        onClick={() => shiftFilterWeek(-1)}
                        className="rounded-md p-1 text-slate-600 hover:bg-slate-100 hover:text-sky-800"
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
                        className="rounded-md p-1 text-slate-600 hover:bg-slate-100 hover:text-sky-800"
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
                        className="rounded-md border border-sky-700/20 bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 hover:bg-sky-100 whitespace-nowrap"
                      >
                        Tuần này
                      </button>
                    </div>
                  )}

                  {timeMode === 'month' && (
                    <div className="inline-flex items-center gap-2">
                      <span className="text-xs text-slate-600">Tháng báo đổi trả:</span>
                      <input
                        type="month"
                        value={filterMonth}
                        onChange={(e) => setFilterMonth(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                      />
                    </div>
                  )}

                  {timeMode === 'range' && (
                    <div className="inline-flex flex-wrap items-center gap-2">
                      <span className="text-xs text-slate-600">Từ ngày:</span>
                      <input
                        type="date"
                        value={filterFromDate}
                        onChange={(e) => setFilterFromDate(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                      />
                      <span className="text-xs text-slate-500">đến</span>
                      <input
                        type="date"
                        value={filterToDate}
                        onChange={(e) => setFilterToDate(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Autocomplete datalist for Tên NCC HT from Kho dữ liệu Chính sách đổi trả */}
        <datalist id="returns-supplier-options">
          {warehousePoliciesLookup.datalistOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label || undefined}
            </option>
          ))}
        </datalist>

        {/* ================================================================= */}
        {/* MOBILE PORTRAIT VERTICAL VIEW (< lg)                               */}
        {/* ================================================================= */}
        <div className="divide-y divide-slate-100 lg:hidden">
          {canEdit && showInlineAdd && (
            <form onSubmit={handleCreateInline} className="space-y-3 bg-sky-50/50 p-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-sky-800">
                  Thêm hồ sơ đổi trả mới
                </span>
                <span className="font-mono text-xs text-slate-500">
                  #{filtered.length + 1}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    PT
                  </label>
                  <select
                    value={newRow.staffUid}
                    onChange={(e) => {
                      const uid = e.target.value;
                      const hit = activeStaffOptions.find((o) => o.uid === uid);
                      setNewRow((prev) => ({
                        ...prev,
                        staffUid: uid,
                        staffName: hit?.fullName || prev.staffName,
                      }));
                    }}
                    className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {activeStaffOptions.map((o) => (
                      <option key={o.uid} value={o.uid}>
                        {o.shortName} ({o.fullName})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Báo đổi trả
                  </label>
                  <input
                    type="date"
                    value={newRow.reportDate}
                    onChange={(e) =>
                      setNewRow((prev) => ({
                        ...prev,
                        reportDate: e.target.value || today,
                      }))
                    }
                    className="w-full rounded-lg border border-sky-200 bg-white px-2 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên NCC HT <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  list="returns-supplier-options"
                  maxLength={140}
                  value={newRow.supplierName}
                  onChange={(e) =>
                    setNewRow((prev) => ({ ...prev, supplierName: e.target.value }))
                  }
                  placeholder="Nhập hoặc chọn Tên NCC HT..."
                  className="w-full rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                />
                <CollapsibleWarehousePolicy
                  supplierInput={newRow.supplierName}
                  policies={findPoliciesBySysSupplier(newRow.supplierName)}
                  onApplyPolicyText={(text) =>
                    setNewRow((prev) => ({ ...prev, returnPolicyDetail: text }))
                  }
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Hàng đổi trả <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={newRow.productContent}
                  onChange={(e) =>
                    setNewRow((prev) => ({ ...prev, productContent: e.target.value }))
                  }
                  placeholder="Tên hàng, mã lô, số lượng..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Hình thức ĐT <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={newRow.returnPolicyDetail}
                  onChange={(e) =>
                    setNewRow((prev) => ({
                      ...prev,
                      returnPolicyDetail: e.target.value,
                    }))
                  }
                  placeholder="Đổi 1-1, cấn trừ công nợ..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Tiến độ
                  </label>
                  <select
                    value={newRow.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value as SimpleReturnStatus;
                      setNewRow((prev) => ({
                        ...prev,
                        status: nextStatus,
                        processingTime: nextStatus === 'completed' ? today : '',
                      }));
                    }}
                    className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    {SIMPLE_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {newRow.status === 'completed' && (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Ngày xử lý
                    </label>
                    <input
                      type="date"
                      value={newRow.processingTime || today}
                      onChange={(e) =>
                        setNewRow((prev) => ({
                          ...prev,
                          processingTime: e.target.value,
                        }))
                      }
                      className="w-full rounded-lg border border-emerald-200 bg-white px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={saving}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-700 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Lưu hồ sơ mới</span>
              </button>
            </form>
          )}

          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              {data.returnCases.length === 0
                ? 'Chưa có hồ sơ đổi trả hàng hoá nào. Nhấn nút + ở góc trên để thêm.'
                : 'Không tìm thấy hồ sơ đổi trả nào phù hợp với bộ lọc hiện tại.'}
            </div>
          ) : (
            filtered.map((rc, idx) => {
              const normalizedStatus = normalizeReturnStatus(rc.status);
              const isTerminal = normalizedStatus === 'completed';
              const canEditRow = canManage || (canEdit && !isTerminal);
              const isEditing = editingId === rc.id && editDraft !== null;
              const isConfirmingDel = confirmDeleteId === rc.id;
              const shortStaff = toShortStaffName(rc.staffUid, rc.staffName);

              if (isEditing && editDraft) {
                return (
                  <div key={rc.id} className="space-y-3 bg-amber-50/45 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-900">
                        Chỉnh sửa hồ sơ #{idx + 1}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveInlineEdit(rc)}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Lưu</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setEditDraft(null);
                          }}
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600"
                        >
                          Huỷ
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          PT
                        </label>
                        <select
                          value={editDraft.staffUid}
                          onChange={(e) => {
                            const uid = e.target.value;
                            const hit = activeStaffOptions.find((o) => o.uid === uid);
                            setEditDraft((d) =>
                              d
                                ? {
                                    ...d,
                                    staffUid: uid,
                                    staffName: hit?.fullName || d.staffName,
                                  }
                                : d
                            );
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                        >
                          {editDraft.staffUid &&
                            !activeStaffOptions.some(
                              (o) => o.uid === editDraft.staffUid
                            ) && (
                              <option value={editDraft.staffUid}>
                                {toShortStaffName(editDraft.staffUid, editDraft.staffName)}
                              </option>
                            )}
                          {activeStaffOptions.map((o) => (
                            <option key={o.uid} value={o.uid}>
                              {o.shortName} ({o.fullName})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Báo đổi trả
                        </label>
                        <input
                          type="date"
                          value={editDraft.reportDate}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, reportDate: e.target.value || today } : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Tên NCC HT
                      </label>
                      <input
                        type="text"
                        list="returns-supplier-options"
                        maxLength={140}
                        value={editDraft.supplierName}
                        onChange={(e) =>
                          setEditDraft((d) =>
                            d ? { ...d, supplierName: e.target.value } : d
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                      />
                      <CollapsibleWarehousePolicy
                        supplierInput={editDraft.supplierName}
                        policies={findPoliciesBySysSupplier(editDraft.supplierName)}
                        onApplyPolicyText={(text) =>
                          setEditDraft((d) =>
                            d ? { ...d, returnPolicyDetail: text } : d
                          )
                        }
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Hàng đổi trả
                      </label>
                      <textarea
                        rows={2}
                        maxLength={400}
                        value={editDraft.productContent}
                        onChange={(e) =>
                          setEditDraft((d) =>
                            d ? { ...d, productContent: e.target.value } : d
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Hình thức ĐT
                      </label>
                      <textarea
                        rows={2}
                        maxLength={600}
                        value={editDraft.returnPolicyDetail}
                        onChange={(e) =>
                          setEditDraft((d) =>
                            d ? { ...d, returnPolicyDetail: e.target.value } : d
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Tiến độ
                        </label>
                        <select
                          value={editDraft.status}
                          onChange={(e) => {
                            const nextStatus = e.target.value as SimpleReturnStatus;
                            setEditDraft((d) =>
                              d
                                ? {
                                    ...d,
                                    status: nextStatus,
                                    processingTime:
                                      nextStatus === 'completed'
                                        ? d.processingTime.trim() || today
                                        : '',
                                  }
                                : d
                            );
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold"
                        >
                          {SIMPLE_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {editDraft.status === 'completed' && (
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-slate-700">
                            Ngày xử lý
                          </label>
                          <input
                            type="date"
                            value={
                              /^\d{4}-\d{2}-\d{2}$/.test(editDraft.processingTime)
                                ? editDraft.processingTime
                                : today
                            }
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, processingTime: e.target.value } : d
                              )
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              const cardBg =
                normalizedStatus === 'completed' ? 'bg-emerald-50/20' : 'bg-white';

              return (
                <div key={rc.id} className={`space-y-2.5 p-3.5 ${cardBg}`}>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold tabular-nums text-slate-600">
                          #{idx + 1}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                            normalizedStatus === 'completed'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {normalizedStatus === 'completed' ? (
                            <CheckCircle2 className="h-3 w-3 shrink-0" />
                          ) : (
                            <Clock className="h-3 w-3 shrink-0" />
                          )}
                          <span>{RETURN_STATUS_LABELS[normalizedStatus]}</span>
                        </span>
                        <span
                          className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700"
                          title={rc.staffName}
                        >
                          <User className="h-3 w-3 shrink-0 text-slate-400" />
                          <span>{shortStaff}</span>
                        </span>
                      </div>

                      <div>
                        <span className="block text-xs font-semibold uppercase text-slate-400">
                          Tên NCC HT
                        </span>
                        <div className="text-sm font-semibold text-sky-900 break-words">
                          {rc.supplierName}
                        </div>
                        <CollapsibleWarehousePolicy
                          supplierInput={rc.supplierName}
                          policies={findPoliciesBySysSupplier(rc.supplierName)}
                          compact
                        />
                      </div>
                    </div>

                    {(canEdit || canManage) && (
                      <div className="flex shrink-0 items-center gap-1">
                        {canEditRow ? (
                          <button
                            type="button"
                            onClick={() => startInlineEdit(rc)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                            title="Sửa hồ sơ"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                        ) : (
                          <span
                            className="rounded-md p-1.5 text-slate-400"
                            title="Hồ sơ đã xử lý, chỉ Quản lý được chỉnh sửa"
                          >
                            <Lock className="h-3.5 w-3.5" />
                          </span>
                        )}

                        {canManage && !isConfirmingDel && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => setConfirmDeleteId(rc.id)}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Xoá hồ sơ"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}

                        {canManage && isConfirmingDel && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleDelete(rc)}
                              className="rounded bg-red-600 px-2 py-1 text-xs font-semibold text-white hover:bg-red-700"
                            >
                              Xoá
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded border border-slate-200 bg-white p-1 text-slate-600"
                              title="Huỷ"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Card Details (Portrait friendly, full auto-wrap) */}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-slate-200/70 bg-white/80 p-2.5 text-xs">
                    <div className="col-span-2">
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Hàng đổi trả
                      </span>
                      <p className="whitespace-pre-wrap break-words text-slate-900 leading-relaxed">
                        {rc.productContent}
                      </p>
                    </div>

                    <div className="col-span-2">
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Hình thức ĐT
                      </span>
                      <p className="whitespace-pre-wrap break-words text-slate-700 leading-relaxed">
                        {rc.returnPolicyDetail}
                      </p>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Báo đổi trả
                      </span>
                      <span className="font-mono font-semibold tabular-nums text-slate-800">
                        {formatVnDate(rc.reportDate)}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Tiến độ
                      </span>
                      {canEditRow ? (
                        <select
                          value={normalizedStatus}
                          disabled={saving}
                          aria-label={`Tiến độ hồ sơ ${idx + 1}`}
                          onChange={(e) =>
                            void handleQuickStatusChange(
                              rc,
                              e.target.value as SimpleReturnStatus
                            )
                          }
                          className={`mt-0.5 w-full rounded border px-1.5 py-1 text-xs font-semibold focus:outline-none ${
                            normalizedStatus === 'completed'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          }`}
                        >
                          {SIMPLE_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-semibold text-emerald-700">
                          {RETURN_STATUS_LABELS[normalizedStatus]}
                        </span>
                      )}
                      <span
                        className={`mt-1 block text-xs tabular-nums ${
                          normalizedStatus === 'completed'
                            ? 'font-semibold text-emerald-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {getReturnStatusHint(
                          normalizedStatus,
                          rc.reportDate,
                          rc.processingTime,
                          today,
                          !canEditRow,
                          rc.updatedAt
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* ================================================================= */}
        {/* DESKTOP AUTO-WRAPPING TABLE (>= lg)                               */}
        {/* ================================================================= */}
        <div className="hidden overflow-x-auto lg:block">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200/80 bg-slate-50/90 text-xs font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="w-11 px-2 py-2.5 text-center">STT</th>
                <th className="w-[84px] max-w-[88px] px-1.5 py-2.5">PT</th>
                <th className="w-[16%] min-w-[150px] max-w-[200px] px-2 py-2.5">Tên NCC HT</th>
                <th className="w-[35%] min-w-[290px] px-2 py-2.5">Hàng đổi trả</th>
                <th className="w-[13%] min-w-[125px] max-w-[165px] px-2 py-2.5">Hình thức ĐT</th>
                <th className="w-[164px] px-2 py-2.5">Tiến độ</th>
                <th className="w-[124px] px-2 py-2.5">Báo đổi trả</th>
                {(canEdit || canManage) && (
                  <th className="w-20 px-2 py-2.5 text-right">Thao tác</th>
                )}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100">
              {/* Hidden-by-default Inline Quick-Entry Row */}
              {canEdit && showInlineAdd && (
                <tr className="bg-sky-50/45 align-top">
                  <td className="px-2 py-2.5 text-center font-mono text-xs font-bold tabular-nums text-sky-900">
                    {filtered.length + 1}
                  </td>
                  <td className="w-[84px] max-w-[88px] px-1 py-2">
                    <select
                      value={newRow.staffUid}
                      aria-label="PT"
                      onChange={(e) => {
                        const uid = e.target.value;
                        const hit = activeStaffOptions.find((o) => o.uid === uid);
                        setNewRow((prev) => ({
                          ...prev,
                          staffUid: uid,
                          staffName: hit?.fullName || prev.staffName,
                        }));
                      }}
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    >
                      {activeStaffOptions.map((o) => (
                        <option key={o.uid} value={o.uid} title={o.fullName}>
                          {o.shortName}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1.5 py-2">
                    <input
                      type="text"
                      list="returns-supplier-options"
                      maxLength={140}
                      value={newRow.supplierName}
                      onChange={(e) =>
                        setNewRow((prev) => ({ ...prev, supplierName: e.target.value }))
                      }
                      placeholder="Nhập Tên NCC HT..."
                      className="w-full min-w-0 rounded border border-sky-300 bg-white px-1.5 py-1 text-xs font-semibold focus:border-sky-600 focus:outline-none"
                    />
                    <CollapsibleWarehousePolicy
                      supplierInput={newRow.supplierName}
                      policies={findPoliciesBySysSupplier(newRow.supplierName)}
                      onApplyPolicyText={(text) =>
                        setNewRow((prev) => ({ ...prev, returnPolicyDetail: text }))
                      }
                    />
                  </td>
                  <td className="px-1.5 py-2">
                    <textarea
                      rows={2}
                      maxLength={400}
                      value={newRow.productContent}
                      onChange={(e) =>
                        setNewRow((prev) => ({
                          ...prev,
                          productContent: e.target.value,
                        }))
                      }
                      placeholder="Tên hàng, mã lô, số lượng..."
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2">
                    <textarea
                      rows={2}
                      maxLength={600}
                      value={newRow.returnPolicyDetail}
                      onChange={(e) =>
                        setNewRow((prev) => ({
                          ...prev,
                          returnPolicyDetail: e.target.value,
                        }))
                      }
                      placeholder="Đổi 1-1, cấn trừ công nợ..."
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2">
                    <select
                      value={newRow.status}
                      onChange={(e) => {
                        const nextStatus = e.target.value as SimpleReturnStatus;
                        setNewRow((prev) => ({
                          ...prev,
                          status: nextStatus,
                          processingTime: nextStatus === 'completed' ? today : '',
                        }));
                      }}
                      className="w-full rounded border border-sky-200 bg-white px-1.5 py-1 text-xs font-semibold focus:border-sky-600 focus:outline-none"
                    >
                      {SIMPLE_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {newRow.status === 'completed' && (
                      <input
                        type="date"
                        value={newRow.processingTime || today}
                        onChange={(e) =>
                          setNewRow((prev) => ({
                            ...prev,
                            processingTime: e.target.value,
                          }))
                        }
                        className="mt-1 w-full rounded border border-emerald-200 bg-white px-1 py-0.5 font-mono text-xs"
                      />
                    )}
                  </td>
                  <td className="px-1.5 py-2">
                    <input
                      type="date"
                      value={newRow.reportDate}
                      onChange={(e) =>
                        setNewRow((prev) => ({
                          ...prev,
                          reportDate: e.target.value || today,
                        }))
                      }
                      aria-label="Báo đổi trả"
                      className="w-full rounded border border-sky-200 bg-white px-1 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 text-right whitespace-nowrap">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleCreateInline()}
                      className="inline-flex items-center gap-1 rounded-md bg-sky-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Lưu</span>
                    </button>
                  </td>
                </tr>
              )}

              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={canEdit || canManage ? 8 : 7}
                    className="px-4 py-10 text-center text-sm text-slate-500"
                  >
                    {data.returnCases.length === 0
                      ? 'Chưa có hồ sơ đổi trả hàng hoá nào. Nhấn nút + ở góc trên để thêm.'
                      : 'Không tìm thấy hồ sơ đổi trả nào phù hợp với bộ lọc hiện tại.'}
                  </td>
                </tr>
              ) : (
                filtered.map((rc, idx) => {
                  const normalizedStatus = normalizeReturnStatus(rc.status);
                  const isTerminal = normalizedStatus === 'completed';
                  const canEditRow = canManage || (canEdit && !isTerminal);
                  const isEditing = editingId === rc.id && editDraft !== null;
                  const isConfirmingDel = confirmDeleteId === rc.id;
                  const shortStaff = toShortStaffName(rc.staffUid, rc.staffName);

                  if (isEditing && editDraft) {
                    return (
                      <tr key={rc.id} className="bg-amber-50/40 align-top">
                        <td className="px-2 py-2.5 text-center font-mono text-xs text-slate-600">
                          {idx + 1}
                        </td>
                        <td className="w-[84px] max-w-[88px] px-1 py-2">
                          <select
                            value={editDraft.staffUid}
                            aria-label="PT"
                            onChange={(e) => {
                              const uid = e.target.value;
                              const hit = activeStaffOptions.find((o) => o.uid === uid);
                              setEditDraft((d) =>
                                d
                                  ? {
                                      ...d,
                                      staffUid: uid,
                                      staffName: hit?.fullName || d.staffName,
                                    }
                                  : d
                              );
                            }}
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1 py-1 text-xs"
                          >
                            {editDraft.staffUid &&
                              !activeStaffOptions.some(
                                (o) => o.uid === editDraft.staffUid
                              ) && (
                                <option value={editDraft.staffUid}>
                                  {toShortStaffName(
                                    editDraft.staffUid,
                                    editDraft.staffName
                                  )}
                                </option>
                              )}
                            {activeStaffOptions.map((o) => (
                              <option key={o.uid} value={o.uid} title={o.fullName}>
                                {o.shortName}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-1.5 py-2">
                          <input
                            type="text"
                            list="returns-supplier-options"
                            maxLength={140}
                            value={editDraft.supplierName}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, supplierName: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold"
                          />
                          <CollapsibleWarehousePolicy
                            supplierInput={editDraft.supplierName}
                            policies={findPoliciesBySysSupplier(editDraft.supplierName)}
                            onApplyPolicyText={(text) =>
                              setEditDraft((d) =>
                                d ? { ...d, returnPolicyDetail: text } : d
                              )
                            }
                          />
                        </td>
                        <td className="px-1.5 py-2">
                          <textarea
                            rows={2}
                            maxLength={400}
                            value={editDraft.productContent}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, productContent: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2">
                          <textarea
                            rows={2}
                            maxLength={600}
                            value={editDraft.returnPolicyDetail}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, returnPolicyDetail: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2">
                          <select
                            value={editDraft.status}
                            onChange={(e) => {
                              const nextStatus = e.target.value as SimpleReturnStatus;
                              setEditDraft((d) =>
                                d
                                  ? {
                                      ...d,
                                      status: nextStatus,
                                      processingTime:
                                        nextStatus === 'completed'
                                          ? d.processingTime.trim() || today
                                          : '',
                                    }
                                  : d
                              );
                            }}
                            className="w-full rounded border border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold"
                          >
                            {SIMPLE_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          {editDraft.status === 'completed' && (
                            <input
                              type="date"
                              value={
                                /^\d{4}-\d{2}-\d{2}$/.test(editDraft.processingTime)
                                  ? editDraft.processingTime
                                  : today
                              }
                              onChange={(e) =>
                                setEditDraft((d) =>
                                  d ? { ...d, processingTime: e.target.value } : d
                                )
                              }
                              aria-label="Ngày xử lý"
                              className="mt-1 w-full rounded border border-slate-300 bg-white px-1 py-0.5 font-mono text-xs"
                            />
                          )}
                        </td>
                        <td className="px-1.5 py-2">
                          <input
                            type="date"
                            value={editDraft.reportDate}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, reportDate: e.target.value || today } : d
                              )
                            }
                            className="w-full rounded border border-slate-300 bg-white px-1 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleSaveInlineEdit(rc)}
                              className="rounded bg-emerald-600 p-1 text-white hover:bg-emerald-700 disabled:opacity-50"
                              title="Lưu thay đổi"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setEditDraft(null);
                              }}
                              className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100"
                              title="Huỷ"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  const rowBgClass =
                    normalizedStatus === 'completed'
                      ? 'bg-emerald-50/20 hover:bg-emerald-50/40'
                      : 'hover:bg-slate-50/70';

                  return (
                    <tr
                      key={rc.id}
                      className={`align-top transition-colors ${rowBgClass}`}
                    >
                      <td className="px-2 py-2.5 text-center font-mono text-xs tabular-nums text-slate-500">
                        {idx + 1}
                      </td>

                      <td
                        className="w-[84px] max-w-[88px] px-1.5 py-2.5 break-words whitespace-normal text-xs font-medium text-slate-800"
                        title={rc.staffName}
                      >
                        {shortStaff}
                      </td>

                      <td className="px-2 py-2.5 max-w-[200px] whitespace-pre-wrap break-words leading-snug">
                        <div className="font-semibold text-sky-900">
                          {rc.supplierName}
                        </div>
                        <CollapsibleWarehousePolicy
                          supplierInput={rc.supplierName}
                          policies={findPoliciesBySysSupplier(rc.supplierName)}
                          compact
                        />
                      </td>

                      <td className="px-2 py-2.5 whitespace-pre-wrap break-words text-slate-900 leading-relaxed">
                        {rc.productContent}
                      </td>

                      <td className="max-w-[165px] px-2 py-2.5 whitespace-pre-wrap break-words text-slate-700 leading-relaxed">
                        {rc.returnPolicyDetail}
                      </td>

                      <td className="px-2 py-2.5">
                        {canEditRow ? (
                          <select
                            value={normalizedStatus}
                            disabled={saving}
                            aria-label={`Tiến độ hồ sơ ${idx + 1}`}
                            onChange={(e) =>
                              void handleQuickStatusChange(
                                rc,
                                e.target.value as SimpleReturnStatus
                              )
                            }
                            className={`w-full rounded border px-1.5 py-1 text-xs font-semibold focus:outline-none ${
                              normalizedStatus === 'completed'
                                ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800'
                                : 'border-amber-200 bg-amber-50/80 text-amber-900'
                            }`}
                          >
                            {SIMPLE_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold ${
                              normalizedStatus === 'completed'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {normalizedStatus === 'completed' ? (
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                            ) : (
                              <Clock className="h-3 w-3 shrink-0" />
                            )}
                            <span>{RETURN_STATUS_LABELS[normalizedStatus]}</span>
                          </span>
                        )}
                        <div
                          className={`mt-1 text-xs leading-tight tabular-nums break-words ${
                            normalizedStatus === 'completed'
                              ? 'font-semibold text-emerald-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {getReturnStatusHint(
                            normalizedStatus,
                            rc.reportDate,
                            rc.processingTime,
                            today,
                            !canEditRow,
                            rc.updatedAt
                          )}
                        </div>
                      </td>

                      <td className="px-2 py-2.5 font-mono text-xs tabular-nums text-slate-700 whitespace-nowrap">
                        {formatVnDate(rc.reportDate)}
                      </td>

                      {(canEdit || canManage) && (
                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-0.5">
                            {canEditRow ? (
                              <button
                                type="button"
                                onClick={() => startInlineEdit(rc)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                title="Sửa hồ sơ"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <span
                                className="inline-flex items-center p-1 text-slate-400"
                                title="Hồ sơ đã xử lý, chỉ Quản lý được chỉnh sửa"
                              >
                                <Lock className="h-3.5 w-3.5" />
                              </span>
                            )}

                            {canManage && !isConfirmingDel && (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => setConfirmDeleteId(rc.id)}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Xoá hồ sơ"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}

                            {canManage && isConfirmingDel && (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleDelete(rc)}
                                  className="rounded bg-red-600 px-1.5 py-0.5 text-xs font-semibold text-white hover:bg-red-700"
                                >
                                  Xoá
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="rounded border border-slate-200 bg-white p-0.5 text-slate-600 hover:bg-slate-100"
                                  title="Huỷ"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* MODAL: XUẤT HÌNH ẢNH THEO DÕI ĐỔI TRẢ HÀNG HOÁ                        */}
      {/* ===================================================================== */}
      {showImageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Xuất hình ảnh theo dõi Đổi trả hàng hoá
                </h3>
                <p className="text-xs text-slate-500">
                  Hiển thị rõ Tên NCC HT, Hàng đổi trả, Hình thức ĐT, Tiến độ &amp; Ngày báo.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeFilterCount > 0 && (
                  <div className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/90 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setImageScope('all');
                        void handleOpenImagePreview(imageLayout, 'all');
                      }}
                      className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                        imageScope === 'all'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Toàn bộ ({data.returnCases.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImageScope('filtered');
                        void handleOpenImagePreview(imageLayout, 'filtered');
                      }}
                      className={`rounded-md px-2.5 py-1 font-medium transition-all whitespace-nowrap shrink-0 ${
                        imageScope === 'filtered'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Đang lọc ({filtered.length})
                    </button>
                  </div>
                )}

                <div className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/90 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setImageLayout('landscape');
                      void handleOpenImagePreview('landscape', imageScope);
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
                      void handleOpenImagePreview('mobile', imageScope);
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

                {canMobileShare && (
                  <button
                    type="button"
                    disabled={generatingImage || !imagePreviewUrl}
                    onClick={() => void handleShareReturnsImage()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Lưu / Chia sẻ</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={generatingImage || !imagePreviewUrl}
                  onClick={() => void handleDownloadReturnsImage()}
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
                  Đang tạo hình ảnh Đổi trả hàng hoá...
                </div>
              ) : imagePreviewUrl ? (
                <div className="space-y-2.5">
                  <img
                    src={imagePreviewUrl}
                    alt="Hình ảnh theo dõi Đổi trả hàng hoá"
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
                  Không thể tạo hình ảnh Đổi trả hàng hoá.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: XUẤT FILE PDF ĐỂ IN ẤN — ĐỔI TRẢ HÀNG HOÁ                      */}
      {/* ===================================================================== */}
      <PdfPreviewModal
        open={showPdfModal}
        title="Xuất file PDF in ấn — Đổi trả hàng hoá"
        subtitle="Dàn trang chuẩn khổ A4, không cắt ngang dòng, sẵn sàng tải về để in ấn."
        generating={generatingPdf}
        pageDataUrls={pdfPageUrls}
        pdfBlob={pdfBlob}
        orientation={pdfOrientation}
        onChangeOrientation={(next) => {
          setPdfOrientation(next);
          void handleOpenPdfPreview(next, pdfScope);
        }}
        hasActiveFilter={activeFilterCount > 0}
        scope={pdfScope}
        totalCount={data.returnCases.length}
        filteredCount={filtered.length}
        onChangeScope={(next) => {
          setPdfScope(next);
          void handleOpenPdfPreview(pdfOrientation, next);
        }}
        baseFilename={`bao-cao-doi-tra-${todayIsoDate()}`}
        onError={(msg) => setNotice({ type: 'error', text: msg })}
        onClose={() => setShowPdfModal(false)}
      />
    </div>
  );
}
