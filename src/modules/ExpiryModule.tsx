import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  BellRing,
  Check,
  CheckCircle2,
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
  Image as ImageIcon,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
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
  ExpiryImageLayout,
  renderExpiryImageDataUrl,
} from '../lib/expiryImageExport';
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
  buildWarehouseLookups,
  commitUpdateBatches,
  computeExpirySyncUpdates,
} from '../lib/warehouseSync';
import {
  clampNum,
  clampStr,
  daysUntilDate,
  formatVnDate,
  sanitizeDateStr,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import {
  CatalogProduct,
  ExpiryItem,
  SupplierReturnPolicy,
  TPCN_CATEGORIES,
} from '../types';

interface ExpiryModuleProps {
  data: WorkspaceData;
}

const ALERT_MONTH_DAYS = 45; // 1.5 tháng = 45 ngày
const RETURN_PRE_WARN_BUFFER_DAYS = 15; // Báo trước 15 ngày trước mốc hạn đổi trả NCC

const RETURN_STATUS_LABELS: Record<ExpiryItem['returnStatus'], string> = {
  none: 'Chưa xử lý',
  pending_return: 'Chờ gửi đổi trả',
  returning: 'Đang đổi trả NCC',
  returned: 'Đã hoàn tất đổi trả',
  disposed: 'Thanh lý / Huỷ',
};

function normalizeKey(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizeHeaderKey(raw: string): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseExcelDate(raw: unknown): string {
  if (typeof raw === 'number' && raw > 20000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const str = String(raw ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const dmY = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmY) {
    return `${dmY[3]}-${dmY[2].padStart(2, '0')}-${dmY[1].padStart(2, '0')}`;
  }
  return '';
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
    fullToShort.set(normalizeKey(full), shortName);
    fullToShort.set(normalizeKey(shortName), shortName);
  }

  options.sort((a, b) => a.shortName.localeCompare(b.shortName, 'vi'));
  return { options, fullToShort };
}

function fallbackShortName(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const parts = clean.split(' ');
  if (parts.length >= 3) return parts[parts.length - 1];
  return clean;
}

interface ReturnDeadlineAssessment {
  hasReturnPolicy: boolean;
  isReturnable: boolean;
  policyLeadDays: number | null;
  status: 'none' | 'not_returnable' | 'expired_action' | 'due' | 'upcoming' | 'ok';
  message: string;
}

function assessReturnPolicyAlert(
  policyText: string,
  daysRemaining: number
): ReturnDeadlineAssessment {
  const clean = policyText.trim();
  if (!clean) {
    return {
      hasReturnPolicy: false,
      isReturnable: false,
      policyLeadDays: null,
      status: 'none',
      message: '',
    };
  }

  const lower = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .toLowerCase();

  const nonReturnable =
    /\bkhong\s*(ho\s*tro\s*)?(doi|tra|thu\s*hoi)\b/.test(lower) ||
    /\bko\s*(doi|tra|thu\s*hoi)\b/.test(lower);

  if (nonReturnable && !/\btruoc\b/.test(lower)) {
    return {
      hasReturnPolicy: true,
      isReturnable: false,
      policyLeadDays: null,
      status: 'not_returnable',
      message: 'NCC không hỗ trợ đổi trả cận date',
    };
  }

  let policyLeadDays: number | null = null;
  const timeMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*(ngay|thang|tuan)\b/);
  if (timeMatch) {
    const qty = Number(timeMatch[1].replace(',', '.'));
    if (Number.isFinite(qty) && qty > 0) {
      if (timeMatch[2] === 'thang') policyLeadDays = Math.round(qty * 30);
      else if (timeMatch[2] === 'tuan') policyLeadDays = Math.round(qty * 7);
      else policyLeadDays = Math.round(qty);
    }
  }

  if (daysRemaining < 0) {
    return {
      hasReturnPolicy: true,
      isReturnable: true,
      policyLeadDays,
      status: 'expired_action',
      message: `Đã hết hạn — xử lý thu hồi/đổi trả NCC ngay${policyLeadDays ? ` (CS trước ${policyLeadDays} ngày)` : ''}`,
    };
  }

  if (policyLeadDays !== null) {
    if (daysRemaining <= policyLeadDays) {
      return {
        hasReturnPolicy: true,
        isReturnable: true,
        policyLeadDays,
        status: 'due',
        message: `Tới hạn đổi trả NCC (CS báo trước ${policyLeadDays} ngày · còn ${daysRemaining} ngày)`,
      };
    }
    if (daysRemaining <= policyLeadDays + RETURN_PRE_WARN_BUFFER_DAYS) {
      const daysToCutoff = daysRemaining - policyLeadDays;
      return {
        hasReturnPolicy: true,
        isReturnable: true,
        policyLeadDays,
        status: 'upcoming',
        message: `Báo trước tới hạn đổi trả: còn ${daysToCutoff} ngày nữa tới mốc ${policyLeadDays} ngày`,
      };
    }
    return {
      hasReturnPolicy: true,
      isReturnable: true,
      policyLeadDays,
      status: 'ok',
      message: `Có chính sách đổi trả (báo trước ${policyLeadDays} ngày)`,
    };
  }

  if (daysRemaining <= ALERT_MONTH_DAYS) {
    return {
      hasReturnPolicy: true,
      isReturnable: true,
      policyLeadDays: null,
      status: 'due',
      message: `Mã hàng có chính sách đổi trả — báo NCC trước hạn (còn ${daysRemaining} ngày)`,
    };
  }

  return {
    hasReturnPolicy: true,
    isReturnable: true,
    policyLeadDays: null,
    status: 'ok',
    message: 'Có chính sách đổi trả NCC',
  };
}

function getRemainingDaysLabel(days: number): string {
  if (days < 0) return `Đã hết hạn ${Math.abs(days)} ngày`;
  if (days === 0) return 'Hết hạn hôm nay (còn 0 ngày sử dụng)';
  return `Còn ${days} ngày sử dụng (tính từ hôm nay)`;
}

interface RowDraft {
  stt: number;
  systemSupplierName: string;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  supplierName: string;
  category: string;
  mfgDate: string;
  expiryDate: string;
  returnPolicy: string;
  notes: string;
  assigneeName: string;
  returnStatus: ExpiryItem['returnStatus'];
}

export function ExpiryModule({ data }: ExpiryModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('expiry', 'edit');
  const canManage = hasPerm('expiry', 'manage');
  const canCreateReturn = hasPerm('returns', 'edit');

  const [categoryFilter, setCategoryFilter] = useState('all');
  const [assigneeFilter, setAssigneeFilter] = useState('all');
  const [alertFilter, setAlertFilter] = useState<
    'all' | 'expired' | 'warn45' | 'return_due' | 'safe'
  >('all');
  const [sortOrder, setSortOrder] = useState<'expiry_asc' | 'expiry_desc' | 'manual_stt'>(
    'expiry_asc'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Image export modal state
  const [showImageModal, setShowImageModal] = useState(false);
  const [imageLayout, setImageLayout] = useState<ExpiryImageLayout>('landscape');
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

  // Staff short-name directory
  const staffMap = useMemo(() => {
    const entries = [...staffList];
    if (
      firebaseUser &&
      account?.displayName &&
      !entries.some((s) => s.uid === firebaseUser.uid)
    ) {
      entries.push({
        id: firebaseUser.uid,
        uid: firebaseUser.uid,
        displayName: account.displayName,
        department: account.department || '',
        position: account.position || '',
        role: account.role === 'pending' ? 'staff' : account.role,
        isActive: account.isActive,
        memberUids: [],
        createdBy: firebaseUser.uid,
      });
    }
    return buildShortNameMap(entries);
  }, [staffList, firebaseUser, account]);

  const toShortAssignee = (rawName: string | undefined | null): string => {
    const clean = String(rawName ?? '').trim();
    if (!clean) return '';
    return staffMap.fullToShort.get(normalizeKey(clean)) || fallbackShortName(clean);
  };

  // Warehouse lookup maps
  const catalogByCode = useMemo(() => {
    const map = new Map<string, CatalogProduct>();
    for (const prod of data.catalogProducts) {
      const k = normalizeKey(prod.productCode);
      if (k && !map.has(k)) map.set(k, prod);
    }
    return map;
  }, [data.catalogProducts]);

  const policyBySysSupplier = useMemo(() => {
    const map = new Map<string, SupplierReturnPolicy>();
    for (const pol of data.supplierPolicies) {
      const k = normalizeKey(pol.systemSupplierName);
      if (k && !map.has(k)) map.set(k, pol);
    }
    return map;
  }, [data.supplierPolicies]);

  const policyBySupplierName = useMemo(() => {
    const map = new Map<string, SupplierReturnPolicy>();
    for (const pol of data.supplierPolicies) {
      const k = normalizeKey(pol.supplierName);
      if (k && !map.has(k)) map.set(k, pol);
    }
    return map;
  }, [data.supplierPolicies]);

  // Helper: Resolve Tên NCC HT + Chính sách đổi trả directly from CatalogProduct's supplier
  const resolveSupplierAndPolicyFromCatalog = (catProd: CatalogProduct | undefined) => {
    if (!catProd || !catProd.supplierName.trim()) {
      return { sysSupplier: '', supplierName: '', policy: undefined as SupplierReturnPolicy | undefined };
    }
    const supKey = normalizeKey(catProd.supplierName);
    const matchedPol =
      policyBySysSupplier.get(supKey) || policyBySupplierName.get(supKey);
    return {
      sysSupplier: matchedPol?.systemSupplierName || catProd.supplierName.trim(),
      supplierName: catProd.supplierName.trim(),
      policy: matchedPol,
    };
  };

  const makeEmptyDraft = (nextStt: number): RowDraft => ({
    stt: nextStt,
    systemSupplierName: '',
    productCode: '',
    barcode: '',
    productName: '',
    unit: '',
    supplierName: '',
    category: TPCN_CATEGORIES[0],
    mfgDate: '',
    expiryDate: '',
    returnPolicy: '',
    notes: '',
    assigneeName: account?.displayName ? toShortAssignee(account.displayName) : '',
    returnStatus: 'none',
  });

  // Inline new entry row state (hidden by default, opened via icon button)
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newDraft, setNewDraft] = useState<RowDraft>(() =>
    makeEmptyDraft(data.expiryItems.length + 1)
  );

  // Inline editing existing row state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<RowDraft | null>(null);

  const applyProductCodeLookup = (draft: RowDraft, rawCode: string): RowDraft => {
    const next: RowDraft = { ...draft, productCode: rawCode };
    const matchedProd = catalogByCode.get(normalizeKey(rawCode));
    if (matchedProd) {
      next.barcode = matchedProd.barcode || '';
      next.productName = matchedProd.productName || '';
      next.unit = matchedProd.unit || '';
      next.supplierName = matchedProd.supplierName || '';

      // Tự động truy xuất Tên NCC HT từ Kho dữ liệu Danh mục hàng theo Mã hàng
      const { sysSupplier, policy } = resolveSupplierAndPolicyFromCatalog(matchedProd);
      if (sysSupplier) {
        next.systemSupplierName = sysSupplier;
        next.returnPolicy = policy?.returnPolicy || '';
        if (policy?.category) {
          next.category = policy.category;
        }
      }
    }
    return next;
  };

  const applySysSupplierLookup = (draft: RowDraft, rawSysSup: string): RowDraft => {
    const next: RowDraft = { ...draft, systemSupplierName: rawSysSup };
    const matchedPol = policyBySysSupplier.get(normalizeKey(rawSysSup));
    if (matchedPol) {
      next.returnPolicy = matchedPol.returnPolicy || '';
      if (!next.supplierName.trim() && matchedPol.supplierName) {
        next.supplierName = matchedPol.supplierName;
      }
      if (matchedPol.category) {
        next.category = matchedPol.category;
      }
    }
    return next;
  };

  // Enrich stored items dynamically with live Data Warehouse catalog & policy values
  // Default sorted by Hạn sử dụng nearest -> farthest so STT reflects expiry priority
  const enrichedItems = useMemo(() => {
    const mapped = data.expiryItems.map((item, idx) => {
      const catProd = catalogByCode.get(normalizeKey(item.productCode));
      const fromCat = resolveSupplierAndPolicyFromCatalog(catProd);

      // Tên NCC HT ưu tiên dữ liệu truy xuất từ Danh mục hàng theo Mã hàng nếu khớp, hoặc giá trị đã lưu
      const storedSysSup = item.systemSupplierName?.trim() || '';
      const resolvedSysSup = fromCat.sysSupplier || storedSysSup;

      const pol =
        (resolvedSysSup ? policyBySysSupplier.get(normalizeKey(resolvedSysSup)) : undefined) ||
        fromCat.policy ||
        policyBySupplierName.get(normalizeKey(catProd?.supplierName || item.supplierName));

      const resolvedBarcode = catProd?.barcode || item.barcode || '';
      const resolvedProductName = catProd?.productName || item.productName || '';
      const resolvedUnit = catProd?.unit || item.unit || '';
      const resolvedSupplierName = catProd?.supplierName || item.supplierName || '';
      const resolvedReturnPolicy = pol?.returnPolicy || item.returnPolicy || '';
      const days = daysUntilDate(item.expiryDate);
      const returnAssessment = assessReturnPolicyAlert(resolvedReturnPolicy, days);

      return {
        item,
        originalStt: item.stt ?? idx + 1,
        stt: item.stt ?? idx + 1,
        systemSupplierName: resolvedSysSup,
        supplierName: resolvedSupplierName,
        barcode: resolvedBarcode,
        productName: resolvedProductName,
        unit: resolvedUnit,
        mfgDate: item.mfgDate || '',
        returnPolicy: resolvedReturnPolicy,
        assigneeName: toShortAssignee(item.assigneeName),
        isCatalogLinked: Boolean(catProd),
        isPolicyLinked: Boolean(pol),
        daysRemaining: days,
        isExpired: days < 0,
        isWarn45: days >= 0 && days <= ALERT_MONTH_DAYS,
        returnAssessment,
      };
    });

    mapped.sort((a, b) => {
      if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
      const expCmp = a.item.expiryDate.localeCompare(b.item.expiryDate);
      if (expCmp !== 0) return expCmp;
      if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
      return a.productName.localeCompare(b.productName, 'vi');
    });

    return mapped.map((row, sortedIdx) => ({
      ...row,
      stt: sortedIdx + 1,
    }));
  }, [data.expiryItems, catalogByCode, policyBySysSupplier, policyBySupplierName, staffMap]);

  const alertCounts = useMemo(() => {
    let expired = 0;
    let warn45 = 0;
    let returnDue = 0;
    let safe = 0;
    for (const row of enrichedItems) {
      if (row.isExpired) expired += 1;
      else if (row.isWarn45) warn45 += 1;
      else safe += 1;

      if (
        row.returnAssessment.status === 'due' ||
        row.returnAssessment.status === 'upcoming' ||
        row.returnAssessment.status === 'expired_action'
      ) {
        returnDue += 1;
      }
    }
    return { expired, warn45, returnDue, safe };
  }, [enrichedItems]);

  const { assigneeFilterOptions, hasUnassignedAssignee } = useMemo(() => {
    const set = new Set<string>();
    let hasUnassigned = false;
    for (const s of staffMap.options) set.add(s.shortName);
    for (const r of enrichedItems) {
      if (r.assigneeName) set.add(r.assigneeName);
      else hasUnassigned = true;
    }
    return {
      assigneeFilterOptions: Array.from(set).sort((a, b) => a.localeCompare(b, 'vi')),
      hasUnassignedAssignee: hasUnassigned,
    };
  }, [staffMap.options, enrichedItems]);

  const hasActiveFilter = useMemo(
    () =>
      categoryFilter !== 'all' ||
      assigneeFilter !== 'all' ||
      alertFilter !== 'all' ||
      searchTerm.trim().length > 0,
    [categoryFilter, assigneeFilter, alertFilter, searchTerm]
  );

  const sortRows = (rows: typeof enrichedItems) => {
    const sorted = [...rows].sort((a, b) => {
      if (sortOrder === 'manual_stt') {
        if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
        return a.daysRemaining - b.daysRemaining;
      }
      if (sortOrder === 'expiry_desc') {
        if (a.daysRemaining !== b.daysRemaining) return b.daysRemaining - a.daysRemaining;
        return a.originalStt - b.originalStt;
      }
      // Default: expiry_asc (gần nhất -> xa nhất)
      if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
      const expCmp = a.item.expiryDate.localeCompare(b.item.expiryDate);
      if (expCmp !== 0) return expCmp;
      if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
      return a.productName.localeCompare(b.productName, 'vi');
    });

    if (sortOrder === 'manual_stt') {
      return sorted.map((row) => ({ ...row, stt: row.originalStt }));
    }
    return sorted.map((row, idx) => ({ ...row, stt: idx + 1 }));
  };

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const matched = enrichedItems.filter((row) => {
      if (categoryFilter !== 'all' && row.item.category !== categoryFilter) return false;
      if (assigneeFilter === '__unassigned__') {
        if (row.assigneeName.trim() !== '') return false;
      } else if (assigneeFilter !== 'all' && row.assigneeName !== assigneeFilter) {
        return false;
      }
      if (alertFilter === 'expired' && !row.isExpired) return false;
      if (alertFilter === 'warn45' && !row.isWarn45) return false;
      if (
        alertFilter === 'return_due' &&
        row.returnAssessment.status !== 'due' &&
        row.returnAssessment.status !== 'upcoming' &&
        row.returnAssessment.status !== 'expired_action'
      ) {
        return false;
      }
      if (alertFilter === 'safe' && (row.isExpired || row.isWarn45)) return false;

      if (!q) return true;
      return (
        row.productName.toLowerCase().includes(q) ||
        row.item.productCode.toLowerCase().includes(q) ||
        row.barcode.toLowerCase().includes(q) ||
        row.systemSupplierName.toLowerCase().includes(q) ||
        row.supplierName.toLowerCase().includes(q) ||
        row.returnPolicy.toLowerCase().includes(q) ||
        row.item.notes.toLowerCase().includes(q) ||
        row.assigneeName.toLowerCase().includes(q)
      );
    });

    return sortRows(matched);
  }, [
    enrichedItems,
    categoryFilter,
    assigneeFilter,
    alertFilter,
    searchTerm,
    sortOrder,
  ]);

  const distinctCategories = useMemo(() => {
    const set = new Set<string>(TPCN_CATEGORIES);
    for (const row of data.expiryItems) {
      if (row.category.trim()) set.add(row.category.trim());
    }
    return Array.from(set);
  }, [data.expiryItems]);

  // ===========================================================================
  // Save / Update / Delete / Sync with Data Warehouse
  // ===========================================================================
  const handleCreateInline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;

    const cleanCode = clampStr(newDraft.productCode, 64);
    const cleanName = clampStr(newDraft.productName, 200);
    const cleanExp = sanitizeDateStr(newDraft.expiryDate, '');
    if (!cleanCode || !cleanName || !cleanExp) {
      setNotice({
        type: 'error',
        text: 'Vui lòng nhập đầy đủ Mã hàng, Tên hàng và Hạn sử dụng hợp lệ.',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    const id = generateSafeId('exp');
    try {
      await setDoc(doc(db, 'expiryItems', id), {
        stt: clampNum(newDraft.stt, 0, 1_000_000),
        systemSupplierName: clampStr(newDraft.systemSupplierName, 160),
        productCode: cleanCode,
        barcode: clampStr(newDraft.barcode, 64),
        productName: cleanName,
        category: clampStr(newDraft.category || 'Khác', 80),
        batchCode: '',
        unit: clampStr(newDraft.unit, 40),
        quantity: 0,
        mfgDate: sanitizeDateStr(newDraft.mfgDate, ''),
        expiryDate: cleanExp,
        supplierName: clampStr(newDraft.supplierName, 160),
        returnPolicy: clampStr(newDraft.returnPolicy, 600),
        returnStatus: newDraft.returnStatus,
        notes: clampStr(newDraft.notes, 400),
        assigneeName: clampStr(toShortAssignee(newDraft.assigneeName), 100),
        memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setNewDraft(makeEmptyDraft(data.expiryItems.length + 2));
      setNotice({
        type: 'success',
        text: `Đã thêm mã hàng ${cleanCode} — ${cleanName} vào bảng theo dõi hạn sử dụng.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `expiryItems/${id}`);
    } finally {
      setSaving(false);
    }
  };

  const startInlineEdit = (row: (typeof enrichedItems)[number]) => {
    setEditingId(row.item.id);
    setEditDraft({
      stt: row.stt,
      systemSupplierName: row.systemSupplierName,
      productCode: row.item.productCode,
      barcode: row.barcode,
      productName: row.productName,
      unit: row.unit,
      supplierName: row.supplierName,
      category: row.item.category || 'Khác',
      mfgDate: row.mfgDate,
      expiryDate: row.item.expiryDate,
      returnPolicy: row.returnPolicy,
      notes: row.item.notes,
      assigneeName: row.assigneeName,
      returnStatus: row.item.returnStatus,
    });
  };

  const handleSaveInlineEdit = async (item: ExpiryItem) => {
    if (!editDraft) return;
    const cleanCode = clampStr(editDraft.productCode, 64);
    const cleanName = clampStr(editDraft.productName, 200);
    const cleanExp = sanitizeDateStr(editDraft.expiryDate, '');
    if (!cleanCode || !cleanName || !cleanExp) {
      setNotice({
        type: 'error',
        text: 'Vui lòng nhập đầy đủ Mã hàng, Tên hàng và Hạn sử dụng hợp lệ.',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'expiryItems', item.id), {
        stt: clampNum(editDraft.stt, 0, 1_000_000),
        systemSupplierName: clampStr(editDraft.systemSupplierName, 160),
        productCode: cleanCode,
        barcode: clampStr(editDraft.barcode, 64),
        productName: cleanName,
        category: clampStr(editDraft.category || 'Khác', 80),
        unit: clampStr(editDraft.unit, 40),
        mfgDate: sanitizeDateStr(editDraft.mfgDate, ''),
        expiryDate: cleanExp,
        supplierName: clampStr(editDraft.supplierName, 160),
        returnPolicy: clampStr(editDraft.returnPolicy, 600),
        returnStatus: editDraft.returnStatus,
        notes: clampStr(editDraft.notes, 400),
        assigneeName: clampStr(toShortAssignee(editDraft.assigneeName), 100),
        updatedAt: serverTimestamp(),
      });
      setEditingId(null);
      setEditDraft(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `expiryItems/${item.id}`);
    } finally {
      setSaving(false);
    }
  };

  const autoSyncSigRef = useRef<string>('');
  const pendingAutoSyncUpdates = useMemo(() => {
    if (!canEdit || data.expiryItems.length === 0) return [];
    if (data.catalogProducts.length === 0 && data.supplierPolicies.length === 0) {
      return [];
    }
    const lookups = buildWarehouseLookups(data.catalogProducts, data.supplierPolicies);
    return computeExpirySyncUpdates(data.expiryItems, lookups);
  }, [canEdit, data.expiryItems, data.catalogProducts, data.supplierPolicies]);

  useEffect(() => {
    if (!firebaseUser || !canEdit || pendingAutoSyncUpdates.length === 0) return;
    const sig = pendingAutoSyncUpdates.map((u) => u.signature).join('|');
    if (autoSyncSigRef.current === sig) return;
    autoSyncSigRef.current = sig;

    let cancelled = false;
    void (async () => {
      try {
        const count = await commitUpdateBatches('expiryItems', pendingAutoSyncUpdates);
        if (!cancelled && count > 0) {
          setNotice({
            type: 'success',
            text: `Đã tự động đồng bộ ${count} dòng sản phẩm từ Kho dữ liệu mới nhất.`,
          });
        }
      } catch (err) {
        if (!cancelled) {
          handleFirestoreError(err, OperationType.WRITE, 'expiryItems');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [firebaseUser, canEdit, pendingAutoSyncUpdates]);

  const handleSyncFromWarehouse = async () => {
    if (!firebaseUser) return;
    setSaving(true);
    setNotice(null);
    try {
      const lookups = buildWarehouseLookups(data.catalogProducts, data.supplierPolicies);
      const updates = computeExpirySyncUpdates(data.expiryItems, lookups);

      if (updates.length === 0) {
        setNotice({
          type: 'success',
          text: 'Toàn bộ dòng theo dõi hạn sử dụng đã khớp với Kho dữ liệu mới nhất.',
        });
        setSaving(false);
        return;
      }

      await commitUpdateBatches('expiryItems', updates);

      setNotice({
        type: 'success',
        text: `Đã đồng bộ truy xuất dữ liệu từ Kho dữ liệu cho ${updates.length} dòng sản phẩm.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'expiryItems');
    } finally {
      setSaving(false);
    }
  };

  const handleReturnStatusChange = async (
    item: ExpiryItem,
    nextStatus: ExpiryItem['returnStatus']
  ) => {
    try {
      await updateDoc(doc(db, 'expiryItems', item.id), {
        returnStatus: nextStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `expiryItems/${item.id}`);
    }
  };

  const handleEscalateToReturnCase = async (row: (typeof enrichedItems)[number]) => {
    if (!firebaseUser || !account) return;
    const rcId = generateSafeId('ret');
    try {
      await setDoc(doc(db, 'returnCases', rcId), {
        staffUid: firebaseUser.uid,
        staffName: clampStr(row.assigneeName || account.displayName, 100),
        supplierName: clampStr(
          row.supplierName || row.systemSupplierName || 'NCC chưa xác định',
          140
        ),
        productContent: clampStr(
          `${row.productName} (Mã: ${row.item.productCode}, Mã vạch: ${row.barcode || '—'}, ĐVT: ${row.unit || '—'}, NSX: ${row.mfgDate ? formatVnDate(row.mfgDate) : '—'}, HSD: ${formatVnDate(row.item.expiryDate)})`,
          400
        ),
        returnPolicyDetail: clampStr(
          row.returnPolicy || 'Thu hồi đổi trả hàng cận date / hết hạn theo chính sách NCC.',
          600
        ),
        status: 'supplier_processing',
        reportDate: todayIsoDate(),
        notes: clampStr(
          `${getRemainingDaysLabel(row.daysRemaining)}${row.item.notes ? ` · ${row.item.notes}` : ''}`,
          400
        ),
        memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'expiryItems', row.item.id), {
        returnStatus: 'pending_return',
        updatedAt: serverTimestamp(),
      });

      setNotice({
        type: 'success',
        text: `Đã tạo phiếu đổi trả NCC cho "${row.productName}" (Mã: ${row.item.productCode}).`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `returnCases/${rcId}`);
    }
  };

  const handleDelete = async (item: ExpiryItem) => {
    try {
      await deleteDoc(doc(db, 'expiryItems', item.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `expiryItems/${item.id}`);
    }
  };

  // ===========================================================================
  // Excel Template, Import & Export (with Data Warehouse Auto-Lookup)
  // ===========================================================================
  const handleDownloadTemplate = () => {
    const sample = [
      {
        STT: 1,
        'Tên NCC HT': 'NCC_KINHDO_HCM',
        'Mã hàng': 'TPCN-0001',
        'Mã vạch': '8936012340011',
        'Tên hàng': 'Bánh quy bơ hộp thiếc 450g',
        'Đơn vị tính': 'Hộp',
        'Ngày sản xuất': '2026-01-10',
        'Hạn sử dụng': '2026-12-25',
        'Đổi trả SP': 'Đổi trả trước hạn 45 ngày',
        'Ghi chú': 'Kiểm tra quầy kệ tầng 2',
        PT: staffMap.options[0]?.shortName || 'Minh',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'MauHanSuDung');
    XLSX.writeFile(wb, 'mau-nhap-han-su-dung-tpcn.xlsx');
  };

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !firebaseUser) return;

    setSaving(true);
    setNotice(null);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
        defval: '',
      });

      if (rawRows.length === 0) {
        setNotice({ type: 'error', text: 'File Excel không có dòng dữ liệu nào.' });
        setSaving(false);
        return;
      }

      const pickCol = (
        entries: Array<[string, unknown]>,
        exact: string[],
        partial: string[] = []
      ): unknown => {
        for (const cand of exact) {
          const hit = entries.find(([k]) => k === cand);
          if (hit && String(hit[1] ?? '').trim() !== '') return hit[1];
        }
        for (const cand of partial) {
          const hit = entries.find(([k]) => k.includes(cand));
          if (hit && String(hit[1] ?? '').trim() !== '') return hit[1];
        }
        return '';
      };

      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      let imported = 0;
      let autoLinkedCatalog = 0;
      let autoLinkedPolicy = 0;
      const chunkSize = 200;

      for (let i = 0; i < rawRows.length; i += chunkSize) {
        const slice = rawRows.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        let hasOps = false;

        slice.forEach((row, sliceIdx) => {
          const entries: Array<[string, unknown]> = Object.entries(row).map(([k, v]) => [
            normalizeHeaderKey(k),
            v,
          ]);

          const pCode = clampStr(
            String(pickCol(entries, ['ma hang', 'sku', 'product code'], ['ma hang'])),
            64
          );
          const sysSupRaw = clampStr(
            String(pickCol(entries, ['ten ncc ht', 'ncc ht'], ['ncc ht'])),
            160
          );
          const rawExp = pickCol(entries, ['han su dung', 'hsd', 'expiry', 'exp'], ['han su dung', 'hsd']);
          const expIso = parseExcelDate(rawExp);

          if (!expIso || (!pCode && !String(pickCol(entries, ['ten hang', 'ten san pham'])).trim())) {
            return;
          }

          // Lookup from Kho dữ liệu -> Danh mục hàng by Mã hàng
          const catProd = catalogByCode.get(normalizeKey(pCode));
          if (catProd) autoLinkedCatalog += 1;

          // Tự động truy xuất Tên NCC HT từ Danh mục hàng theo Mã hàng
          const fromCat = resolveSupplierAndPolicyFromCatalog(catProd);
          const resolvedSysSup = fromCat.sysSupplier || sysSupRaw;
          const pol =
            (resolvedSysSup ? policyBySysSupplier.get(normalizeKey(resolvedSysSup)) : undefined) ||
            fromCat.policy;
          if (pol) autoLinkedPolicy += 1;

          const pName = clampStr(
            catProd?.productName ||
              String(pickCol(entries, ['ten hang', 'ten san pham', 'product name'], ['ten hang'])),
            200
          );
          if (!pName) return;

          const pBarcode = clampStr(
            catProd?.barcode || String(pickCol(entries, ['ma vach', 'barcode'], ['ma vach'])),
            64
          );
          const pUnit = clampStr(
            catProd?.unit || String(pickCol(entries, ['don vi tinh', 'dvt', 'don vi', 'unit'])) || 'Hộp',
            40
          );
          const pSupplier = clampStr(
            catProd?.supplierName ||
              pol?.supplierName ||
              String(pickCol(entries, ['ten ncc', 'nha cung cap', 'supplier'], ['nha cung cap'])),
            160
          );
          const pPolicy = clampStr(
            pol?.returnPolicy ||
              String(pickCol(entries, ['doi tra sp', 'chinh sach doi tra', 'doi tra'], ['doi tra'])),
            600
          );
          const rawCat = clampStr(
            pol?.category || String(pickCol(entries, ['nganh hang', 'nhom hang', 'category'])),
            80
          );
          const matchedCat =
            TPCN_CATEGORIES.find((c) => c.toLowerCase() === rawCat.toLowerCase()) ||
            rawCat ||
            'Khác';

          const rawStt = Number(pickCol(entries, ['stt', 'so tt']));
          const stt =
            Number.isFinite(rawStt) && rawStt > 0
              ? clampNum(Math.round(rawStt), 0, 1_000_000)
              : data.expiryItems.length + i + sliceIdx + 1;

          const mfgIso = parseExcelDate(
            pickCol(entries, ['ngay san xuat', 'nsx', 'mfg date', 'ngay sx'], ['san xuat', 'nsx'])
          );
          const rawAssignee = clampStr(
            String(
              pickCol(
                entries,
                ['pt', 'nguoi phu trach', 'phu trach', 'nhan vien phu trach', 'assignee'],
                ['phu trach']
              )
            ),
            100
          );
          const assigneeName = clampStr(toShortAssignee(rawAssignee), 100);

          const id = generateSafeId('exp');
          batch.set(doc(db, 'expiryItems', id), {
            stt,
            systemSupplierName: clampStr(resolvedSysSup, 160),
            productCode: pCode || id.slice(0, 12),
            barcode: pBarcode,
            productName: pName,
            category: matchedCat,
            batchCode: clampStr(String(pickCol(entries, ['ma lo', 'lo', 'batch', 'lot'])), 64),
            unit: pUnit,
            quantity: clampNum(
              Number(pickCol(entries, ['so luong', 'sl', 'qty', 'quantity'])),
              0,
              10_000_000
            ),
            mfgDate: mfgIso,
            expiryDate: expIso,
            supplierName: pSupplier,
            returnPolicy: pPolicy,
            returnStatus: 'none',
            notes: clampStr(String(pickCol(entries, ['ghi chu', 'notes', 'note'])), 400),
            assigneeName,
            memberUids: members,
            createdBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          imported += 1;
          hasOps = true;
        });

        if (hasOps) {
          await batch.commit();
        }
      }

      setNotice({
        type: 'success',
        text: `Đã trích xuất ${imported} sản phẩm từ "${file.name}" (truy xuất ${autoLinkedCatalog} mã từ Danh mục hàng và ${autoLinkedPolicy} chính sách NCC).`,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? `Lỗi đọc file Excel: ${err.message}`
            : 'Không thể trích xuất file Excel.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleExportExcel = () => {
    const rows = filteredRows.map((row) => ({
      STT: row.stt,
      'Tên NCC HT': row.systemSupplierName,
      'Tên NCC': row.supplierName,
      'Mã hàng': row.item.productCode,
      'Mã vạch': row.barcode,
      'Tên hàng': row.productName,
      'Đơn vị tính': row.unit,
      'Ngày sản xuất': row.mfgDate ? formatVnDate(row.mfgDate) : '',
      'Hạn sử dụng': formatVnDate(row.item.expiryDate),
      'Số ngày còn lại': row.daysRemaining,
      'Đổi trả SP': row.returnPolicy,
      'Tình trạng xử lý': RETURN_STATUS_LABELS[row.item.returnStatus],
      'Cảnh báo': [
        row.isExpired
          ? `Quá hạn ${Math.abs(row.daysRemaining)} ngày`
          : row.isWarn45
            ? `Cảnh báo HSD ≤ 1.5 tháng (còn ${row.daysRemaining} ngày)`
            : `Còn ${row.daysRemaining} ngày`,
        row.returnAssessment.status === 'due' ||
        row.returnAssessment.status === 'upcoming' ||
        row.returnAssessment.status === 'expired_action'
          ? row.returnAssessment.message
          : '',
      ]
        .filter(Boolean)
        .join(' | '),
      'Ghi chú': row.item.notes,
      PT: row.assigneeName,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'HanSuDung');
    XLSX.writeFile(wb, `theo-doi-han-su-dung-${todayIsoDate()}.xlsx`);
  };

  // ===========================================================================
  // Image Export Preview & PNG Download
  // ===========================================================================
  const handleOpenImagePreview = async (
    layoutFlag: ExpiryImageLayout = imageLayout,
    scopeFlag: 'all' | 'filtered' = imageScope
  ) => {
    setShowImageModal(true);
    setGeneratingImage(true);
    try {
      const sourceRows =
        scopeFlag === 'filtered' ? filteredRows : sortRows(enrichedItems);
      const exportRows = sourceRows.map((row) => ({
        stt: row.stt,
        systemSupplierName: row.systemSupplierName,
        supplierName: row.supplierName,
        productCode: row.item.productCode,
        barcode: row.barcode,
        productName: row.productName,
        category: row.item.category,
        unit: row.unit,
        mfgDate: row.mfgDate,
        expiryDate: row.item.expiryDate,
        daysRemaining: row.daysRemaining,
        isExpired: row.isExpired,
        isWarn45: row.isWarn45,
        returnPolicy: row.returnPolicy,
        returnStatusLabel:
          row.item.returnStatus !== 'none'
            ? RETURN_STATUS_LABELS[row.item.returnStatus]
            : '',
        returnAlertStatus: row.returnAssessment.status,
        returnAlertMessage: row.returnAssessment.message,
        notes: row.item.notes,
        assigneeName: row.assigneeName,
      }));
      const sortSummary =
        sortOrder === 'expiry_desc'
          ? 'STT theo HSD xa nhất → gần nhất'
          : sortOrder === 'manual_stt'
            ? 'Theo STT gốc'
            : 'STT theo HSD gần nhất → xa nhất';

      const dataUrl = await renderExpiryImageDataUrl({
        rows: exportRows,
        layout: layoutFlag,
        isFilteredSubset: scopeFlag === 'filtered' && hasActiveFilter,
        sortSummary,
      });
      setImagePreviewUrl(dataUrl);
    } catch (err) {
      setShowImageModal(false);
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tạo hình ảnh Hạn sử dụng hàng hoá.',
      });
    } finally {
      setGeneratingImage(false);
    }
  };

  const canMobileShare = useMemo(() => canShareImageFiles(), []);

  const getExpiryImageFilename = () =>
    `theo-doi-han-su-dung-${todayIsoDate()}${
      imageLayout === 'mobile' ? '-dien-thoai' : ''
    }`;

  const handleDownloadExpiryImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await downloadImageFile(imagePreviewUrl, getExpiryImageFilename());
    if (!res.ok && res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleShareExpiryImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await shareImageFile(
      imagePreviewUrl,
      getExpiryImageFilename(),
      'Theo dõi Hạn sử dụng hàng hoá'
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
      const sourceRows =
        scopeFlag === 'filtered' ? filteredRows : sortRows(enrichedItems);
      const sortSummary =
        sortOrder === 'expiry_desc'
          ? 'STT theo HSD xa nhất → gần nhất'
          : sortOrder === 'manual_stt'
            ? 'Theo STT gốc'
            : 'STT theo HSD gần nhất → xa nhất';

      const expiredCount = sourceRows.filter((r) => r.isExpired).length;
      const warn45Count = sourceRows.filter((r) => !r.isExpired && r.isWarn45).length;

      const res = await renderTablePdfDocument({
        title: 'BẢNG THEO DÕI HẠN SỬ DỤNG HÀNG HOÁ',
        subtitle: `${
          scopeFlag === 'filtered' && hasActiveFilter
            ? 'Theo bộ lọc đang chọn'
            : 'Toàn bộ danh mục theo dõi HSD'
        } · ${sortSummary} · Tổng ${sourceRows.length} mã hàng`,
        orientation: orientFlag,
        summaryChips: [
          { label: 'Tổng mã hàng', value: `${sourceRows.length}` },
          { label: 'Đã hết hạn', value: `${expiredCount}` },
          { label: 'Cảnh báo ≤45d', value: `${warn45Count}` },
        ],
        columns: [
          { label: 'STT', weight: 4, align: 'center', mono: true },
          { label: 'Tên NCC HT', weight: 10, align: 'left' },
          { label: 'Mã hàng', weight: 7, align: 'left', mono: true },
          { label: 'Mã vạch', weight: 8, align: 'left', mono: true },
          { label: 'Tên hàng', weight: 16, align: 'left' },
          { label: 'ĐVT', weight: 4, align: 'center' },
          { label: 'Ngày SX', weight: 7, align: 'center', mono: true },
          { label: 'Hạn SD', weight: 7, align: 'center', mono: true },
          { label: 'Đổi trả SP', weight: 14, align: 'left' },
          { label: 'Cảnh báo & Ghi chú', weight: 18, align: 'left' },
          { label: 'PT', weight: 5, align: 'left' },
        ],
        rows: sourceRows.map((row) => {
          const daysText =
            row.daysRemaining < 0
              ? `Quá hạn ${Math.abs(row.daysRemaining)} ngày`
              : row.daysRemaining === 0
                ? 'Hết hạn hôm nay'
                : row.isWarn45
                  ? `Còn ${row.daysRemaining} ngày (≤ 1.5 tháng)`
                  : `Còn ${row.daysRemaining} ngày`;

          const alertTone =
            row.isExpired
              ? 'rose'
              : row.isWarn45
                ? 'amber'
                : row.returnAssessment.status === 'due' ||
                    row.returnAssessment.status === 'upcoming' ||
                    row.returnAssessment.status === 'expired_action'
                  ? 'amber'
                  : 'emerald';

          const subParts: string[] = [];
          if (
            row.returnAssessment.status === 'due' ||
            row.returnAssessment.status === 'upcoming' ||
            row.returnAssessment.status === 'expired_action' ||
            (row.returnAssessment.status === 'not_returnable' &&
              (row.isExpired || row.isWarn45))
          ) {
            subParts.push(row.returnAssessment.message);
          }
          if (row.item.notes.trim()) {
            subParts.push(`Ghi chú: ${row.item.notes.trim()}`);
          }

          return {
            rowTint: row.isExpired ? 'rose' : row.isWarn45 ? 'amber' : 'none',
            cells: [
              { text: String(row.stt), bold: true, tone: 'muted' },
              { text: row.systemSupplierName || '—', bold: true, tone: 'sky' },
              { text: row.item.productCode, bold: true },
              { text: row.barcode || '—', tone: 'muted' },
              { text: row.productName, bold: true },
              { text: row.unit || '—' },
              { text: row.mfgDate ? formatVnDate(row.mfgDate) : '—' },
              {
                text: formatVnDate(row.item.expiryDate),
                bold: true,
                tone: row.isExpired ? 'rose' : row.isWarn45 ? 'amber' : 'default',
              },
              {
                text: row.returnPolicy || '—',
                subText: RETURN_STATUS_LABELS[row.item.returnStatus],
                subTextTone:
                  row.item.returnStatus === 'returned'
                    ? 'emerald'
                    : row.item.returnStatus === 'pending_return' ||
                        row.item.returnStatus === 'returning'
                      ? 'amber'
                      : row.item.returnStatus === 'disposed'
                        ? 'rose'
                        : 'muted',
              },
              {
                badge: {
                  label: daysText,
                  tone: alertTone,
                },
                subText: subParts.join('\n'),
                subTextTone: row.isExpired ? 'rose' : 'default',
              },
              { text: row.assigneeName || '—', bold: true },
            ],
          };
        }),
        footerNote: 'Bảng theo dõi Hạn sử dụng hàng hoá & cảnh báo đổi trả nội bộ',
        emptyMessage: 'Không có sản phẩm nào phù hợp để in.',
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
            : 'Không thể tạo file PDF Hạn sử dụng hàng hoá.',
      });
    } finally {
      setGeneratingPdf(false);
    }
  };

  const newDraftDays = newDraft.expiryDate ? daysUntilDate(newDraft.expiryDate) : null;
  const newDraftReturnAlert =
    newDraftDays !== null ? assessReturnPolicyAlert(newDraft.returnPolicy, newDraftDays) : null;

  return (
    <div className="space-y-3.5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-sky-700" />
            <span>Tải file mẫu</span>
          </button>

          {canEdit && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-700/20 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100/80 whitespace-nowrap">
              <Upload className="h-3.5 w-3.5" />
              <span>Trích xuất Excel</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleImportExcel}
                className="hidden"
                disabled={saving}
              />
            </label>
          )}

          {canEdit && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSyncFromWarehouse}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
              title="Đồng bộ lại Tên NCC HT, Tên NCC, Mã vạch, Tên hàng, ĐVT và Đổi trả SP từ Kho dữ liệu"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Đồng bộ Kho dữ liệu</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 sm:inline-flex">
            <Database className="h-3.5 w-3.5 text-sky-600" />
            <span>
              Kho DL: <strong>{data.catalogProducts.length}</strong> mã ·{' '}
              <strong>{data.supplierPolicies.length}</strong> NCC HT
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              const nextScope = hasActiveFilter ? 'filtered' : 'all';
              setImageScope(nextScope);
              void handleOpenImagePreview(imageLayout, nextScope);
            }}
            disabled={enrichedItems.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200/80 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>Xuất ảnh HSD</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const nextScope = hasActiveFilter ? 'filtered' : 'all';
              setPdfScope(nextScope);
              void handleOpenPdfPreview(pdfOrientation, nextScope);
            }}
            disabled={enrichedItems.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-1.5 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>Xuất PDF</span>
          </button>

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={filteredRows.length === 0}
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

      {/* Notice Banner */}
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
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <button
          type="button"
          onClick={() => setAlertFilter(alertFilter === 'expired' ? 'all' : 'expired')}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            alertFilter === 'expired'
              ? 'border-red-500 bg-red-50 font-semibold text-red-800 ring-1 ring-red-500/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-red-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" />
            <span className="truncate">Đã hết hạn</span>
          </span>
          <span className="font-mono font-bold text-red-700">{alertCounts.expired}</span>
        </button>

        <button
          type="button"
          onClick={() => setAlertFilter(alertFilter === 'warn45' ? 'all' : 'warn45')}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            alertFilter === 'warn45'
              ? 'border-amber-500 bg-amber-50 font-semibold text-amber-900 ring-1 ring-amber-500/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-amber-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span className="truncate">Cảnh báo ≤ 1.5 tháng</span>
          </span>
          <span className="font-mono font-bold text-amber-700">{alertCounts.warn45}</span>
        </button>

        <button
          type="button"
          onClick={() => setAlertFilter(alertFilter === 'return_due' ? 'all' : 'return_due')}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            alertFilter === 'return_due'
              ? 'border-orange-500 bg-orange-50 font-semibold text-orange-900 ring-1 ring-orange-500/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-orange-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <BellRing className="h-3.5 w-3.5 shrink-0 text-orange-600" />
            <span className="truncate">Báo trước đổi trả</span>
          </span>
          <span className="font-mono font-bold text-orange-700">{alertCounts.returnDue}</span>
        </button>

        <button
          type="button"
          onClick={() => setAlertFilter(alertFilter === 'safe' ? 'all' : 'safe')}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs transition-all ${
            alertFilter === 'safe'
              ? 'border-sky-600 bg-sky-50 font-semibold text-sky-900 ring-1 ring-sky-600/25'
              : 'border-slate-200/90 bg-white text-slate-700 hover:border-sky-300'
          }`}
        >
          <span className="inline-flex items-center gap-1.5 truncate">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-sky-600" />
            <span className="truncate">An toàn (&gt;45d)</span>
          </span>
          <span className="font-mono font-bold text-sky-700">{alertCounts.safe}</span>
        </button>
      </div>

      {/* Main Container: Filters + Desktop Auto-Wrapping Table + Mobile Portrait Cards */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200/80 px-4 py-3">
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm Mã hàng, Tên hàng, NCC HT, PT..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50/50 py-1.5 pl-8 pr-3 text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              aria-label="Lọc theo PT"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="all">Tất cả PT</option>
              {assigneeFilterOptions.map((name) => (
                <option key={name} value={name}>
                  PT: {name}
                </option>
              ))}
              {hasUnassignedAssignee && (
                <option value="__unassigned__">Chưa gán PT</option>
              )}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="all">Tất cả ngành hàng</option>
              {distinctCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={alertFilter}
              onChange={(e) =>
                setAlertFilter(
                  e.target.value as 'all' | 'expired' | 'warn45' | 'return_due' | 'safe'
                )
              }
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="all">Tất cả ({enrichedItems.length})</option>
              <option value="expired">Đã hết hạn ({alertCounts.expired})</option>
              <option value="warn45">Cảnh báo ≤ 1.5 tháng ({alertCounts.warn45})</option>
              <option value="return_due">Báo trước đổi trả ({alertCounts.returnDue})</option>
              <option value="safe">An toàn &gt; 45 ngày ({alertCounts.safe})</option>
            </select>

            <select
              value={sortOrder}
              onChange={(e) =>
                setSortOrder(
                  e.target.value as 'expiry_asc' | 'expiry_desc' | 'manual_stt'
                )
              }
              aria-label="Sắp xếp theo hạn sử dụng"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="expiry_asc">STT: HSD gần → xa (Mặc định)</option>
              <option value="expiry_desc">STT: HSD xa → gần</option>
              <option value="manual_stt">Theo STT đã nhập</option>
            </select>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={() => {
                  setAssigneeFilter('all');
                  setCategoryFilter('all');
                  setAlertFilter('all');
                  setSearchTerm('');
                }}
                className="text-xs font-medium text-rose-600 hover:underline whitespace-nowrap"
              >
                Xoá lọc
              </button>
            )}
          </div>
        </div>

        {/* Autocomplete datalists */}
        <datalist id="warehouse-catalog-codes">
          {data.catalogProducts.map((p) => (
            <option key={p.id} value={p.productCode}>
              {p.productName} {p.supplierName ? `— ${p.supplierName}` : ''}
            </option>
          ))}
        </datalist>
        <datalist id="warehouse-sys-suppliers">
          {data.supplierPolicies.map((pol) => (
            <option key={pol.id} value={pol.systemSupplierName}>
              {pol.supplierName ? `${pol.supplierName} — ` : ''}
              {pol.returnPolicy.slice(0, 60)}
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
                  Nhập sản phẩm theo dõi HSD mới
                </span>
                <span className="font-mono text-xs text-slate-500">STT #{newDraft.stt}</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    STT
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000}
                    value={newDraft.stt}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, stt: Number(e.target.value) }))
                    }
                    className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Mã hàng <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    list="warehouse-catalog-codes"
                    maxLength={64}
                    value={newDraft.productCode}
                    onChange={(e) =>
                      setNewDraft((d) => applyProductCodeLookup(d, e.target.value))
                    }
                    placeholder="Nhập Mã hàng..."
                    className="w-full rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên NCC HT
                </label>
                <input
                  type="text"
                  list="warehouse-sys-suppliers"
                  maxLength={160}
                  value={newDraft.systemSupplierName}
                  onChange={(e) =>
                    setNewDraft((d) => applySysSupplierLookup(d, e.target.value))
                  }
                  placeholder="Tên NCC HT..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Mã vạch
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={newDraft.barcode}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, barcode: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Đơn vị tính
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={newDraft.unit}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, unit: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên hàng <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={newDraft.productName}
                  onChange={(e) =>
                    setNewDraft((d) => ({ ...d, productName: e.target.value }))
                  }
                  placeholder="Tự động truy xuất từ Mã hàng..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Ngày sản xuất
                  </label>
                  <input
                    type="date"
                    value={newDraft.mfgDate}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, mfgDate: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Hạn sử dụng <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={newDraft.expiryDate}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, expiryDate: e.target.value }))
                    }
                    className="w-full rounded-lg border border-sky-300 bg-white px-2 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Đổi trả SP
                </label>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={newDraft.returnPolicy}
                  onChange={(e) =>
                    setNewDraft((d) => ({ ...d, returnPolicy: e.target.value }))
                  }
                  placeholder="Tự động truy xuất theo Tên NCC HT..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Ghi chú
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={newDraft.notes}
                  onChange={(e) =>
                    setNewDraft((d) => ({ ...d, notes: e.target.value }))
                  }
                  placeholder="Ghi chú thêm..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                />
                {newDraftDays !== null && (
                  <div className="mt-1 space-y-0.5 text-xs">
                    <div
                      className={`font-semibold ${
                        newDraftDays < 0
                          ? 'text-red-700'
                          : newDraftDays <= ALERT_MONTH_DAYS
                            ? 'text-amber-700'
                            : 'text-sky-700'
                      }`}
                    >
                      {getRemainingDaysLabel(newDraftDays)}
                      {newDraftDays >= 0 && newDraftDays <= ALERT_MONTH_DAYS
                        ? ' · Cảnh báo ≤ 1.5 tháng!'
                        : ''}
                    </div>
                    {newDraftReturnAlert &&
                      (newDraftReturnAlert.status === 'due' ||
                        newDraftReturnAlert.status === 'upcoming' ||
                        newDraftReturnAlert.status === 'expired_action') && (
                        <div className="font-semibold text-orange-700">
                          {newDraftReturnAlert.message}
                        </div>
                      )}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  PT
                </label>
                <select
                  value={newDraft.assigneeName}
                  onChange={(e) =>
                    setNewDraft((d) => ({ ...d, assigneeName: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">-- Chọn PT --</option>
                  {staffMap.options.map((o) => (
                    <option key={o.uid} value={o.shortName} title={o.fullName}>
                      {o.shortName} ({o.fullName})
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-700 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Lưu dòng mới</span>
              </button>
            </form>
          )}

          {filteredRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Chưa có dòng sản phẩm nào phù hợp.
            </div>
          ) : (
            filteredRows.map((row) => {
              const isEditing = editingId === row.item.id && editDraft !== null;

              if (isEditing && editDraft) {
                return (
                  <div key={row.item.id} className="space-y-3 bg-amber-50/45 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-900">
                        Chỉnh sửa dòng #{editDraft.stt}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSaveInlineEdit(row.item)}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white"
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
                        <label className="mb-1 block text-xs font-semibold text-slate-700">STT</label>
                        <input
                          type="number"
                          value={editDraft.stt}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, stt: Number(e.target.value) } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Mã hàng</label>
                        <input
                          type="text"
                          list="warehouse-catalog-codes"
                          value={editDraft.productCode}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? applyProductCodeLookup(d, e.target.value) : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs font-semibold"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Tên NCC HT</label>
                      <input
                        type="text"
                        list="warehouse-sys-suppliers"
                        value={editDraft.systemSupplierName}
                        onChange={(e) =>
                          setEditDraft((d) =>
                            d ? applySysSupplierLookup(d, e.target.value) : d
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Mã vạch</label>
                        <input
                          type="text"
                          value={editDraft.barcode}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, barcode: e.target.value } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Đơn vị tính</label>
                        <input
                          type="text"
                          value={editDraft.unit}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, unit: e.target.value } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Tên hàng</label>
                      <input
                        type="text"
                        value={editDraft.productName}
                        onChange={(e) =>
                          setEditDraft((d) => (d ? { ...d, productName: e.target.value } : d))
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Ngày sản xuất</label>
                        <input
                          type="date"
                          value={editDraft.mfgDate}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, mfgDate: e.target.value } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Hạn sử dụng</label>
                        <input
                          type="date"
                          value={editDraft.expiryDate}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, expiryDate: e.target.value } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Đổi trả SP</label>
                      <textarea
                        rows={2}
                        value={editDraft.returnPolicy}
                        onChange={(e) =>
                          setEditDraft((d) => (d ? { ...d, returnPolicy: e.target.value } : d))
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">Ghi chú</label>
                      <input
                        type="text"
                        value={editDraft.notes}
                        onChange={(e) =>
                          setEditDraft((d) => (d ? { ...d, notes: e.target.value } : d))
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">PT</label>
                      <select
                        value={editDraft.assigneeName}
                        onChange={(e) =>
                          setEditDraft((d) => (d ? { ...d, assigneeName: e.target.value } : d))
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        <option value="">-- Chọn PT --</option>
                        {editDraft.assigneeName &&
                          !staffMap.options.some((o) => o.shortName === editDraft.assigneeName) && (
                            <option value={editDraft.assigneeName}>
                              {editDraft.assigneeName}
                            </option>
                          )}
                        {staffMap.options.map((o) => (
                          <option key={o.uid} value={o.shortName}>
                            {o.shortName} ({o.fullName})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              }

              const cardBg = row.isExpired
                ? 'bg-red-50/45'
                : row.isWarn45
                  ? 'bg-amber-50/35'
                  : 'bg-white';

              return (
                <div key={row.item.id} className={`space-y-2.5 p-3.5 ${cardBg}`}>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-600">
                          #{row.stt}
                        </span>
                        <span className="font-mono font-bold text-slate-900 break-all">
                          {row.item.productCode}
                        </span>
                        {row.unit && (
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                            {row.unit}
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-semibold text-slate-900 break-words">
                        {row.productName}
                      </div>
                    </div>

                    {(canEdit || canManage) && (
                      <div className="flex shrink-0 items-center gap-1">
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => startInlineEdit(row)}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                            title="Sửa"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                        )}
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => handleDelete(row.item)}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Xoá"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Card Details (Vertical grid, full wrapping) */}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-slate-200/70 bg-white/80 p-2.5 text-xs">
                    <div className="col-span-2">
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Tên NCC HT
                      </span>
                      <span className="font-mono font-semibold text-sky-800 break-words">
                        {row.systemSupplierName || '—'}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Mã vạch
                      </span>
                      <span className="font-mono text-slate-700 break-all">
                        {row.barcode || '—'}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Ngày sản xuất
                      </span>
                      <span className="font-mono text-slate-700">
                        {row.mfgDate ? formatVnDate(row.mfgDate) : '—'}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Hạn sử dụng
                      </span>
                      <span className="font-mono font-bold text-slate-900">
                        {formatVnDate(row.item.expiryDate)}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        PT
                      </span>
                      <span className="inline-flex items-center gap-1 font-medium text-slate-800 break-words">
                        <User className="h-3 w-3 shrink-0 text-slate-400" />
                        <span>{row.assigneeName || '—'}</span>
                      </span>
                    </div>

                    <div className="col-span-2">
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Đổi trả SP
                      </span>
                      <span className="block text-slate-800 break-words leading-relaxed">
                        {row.returnPolicy || '—'}
                      </span>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {canEdit ? (
                          <select
                            value={row.item.returnStatus}
                            onChange={(e) =>
                              handleReturnStatusChange(
                                row.item,
                                e.target.value as ExpiryItem['returnStatus']
                              )
                            }
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
                          >
                            {(
                              Object.keys(RETURN_STATUS_LABELS) as ExpiryItem['returnStatus'][]
                            ).map((st) => (
                              <option key={st} value={st}>
                                {RETURN_STATUS_LABELS[st]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs text-slate-500">
                            {RETURN_STATUS_LABELS[row.item.returnStatus]}
                          </span>
                        )}

                        {canCreateReturn &&
                          row.returnAssessment.isReturnable &&
                          (row.isWarn45 ||
                            row.isExpired ||
                            row.returnAssessment.status === 'due' ||
                            row.returnAssessment.status === 'upcoming') &&
                          row.item.returnStatus === 'none' && (
                            <button
                              type="button"
                              onClick={() => handleEscalateToReturnCase(row)}
                              className="inline-flex items-center gap-0.5 rounded border border-orange-300 bg-orange-50 px-2 py-1 text-xs font-semibold text-orange-800"
                            >
                              <span>Báo đổi trả</span>
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          )}
                      </div>
                    </div>

                    <div className="col-span-2 space-y-1.5">
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Ghi chú &amp; Cảnh báo
                      </span>
                      <div
                        className={`inline-flex items-start gap-1 rounded px-2 py-1 text-xs font-semibold break-words ${
                          row.isExpired
                            ? 'bg-red-100 text-red-800'
                            : row.isWarn45
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-sky-50 text-sky-800'
                        }`}
                      >
                        {row.isExpired || row.isWarn45 ? (
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                        ) : (
                          <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" />
                        )}
                        <span className="break-words">
                          {getRemainingDaysLabel(row.daysRemaining)}
                          {row.isWarn45 ? ' · Cảnh báo 1.5 tháng' : ''}
                        </span>
                      </div>

                      {(row.returnAssessment.status === 'due' ||
                        row.returnAssessment.status === 'upcoming' ||
                        row.returnAssessment.status === 'expired_action') && (
                        <div
                          className={`flex items-start gap-1 rounded px-2 py-1 text-xs font-semibold break-words ${
                            row.returnAssessment.status === 'upcoming'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-orange-100 text-orange-900'
                          }`}
                        >
                          <BellRing className="mt-0.5 h-3 w-3 shrink-0" />
                          <span className="break-words">{row.returnAssessment.message}</span>
                        </div>
                      )}

                      {row.item.notes && (
                        <p className="text-xs text-slate-700 break-words">{row.item.notes}</p>
                      )}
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
                <th className="px-2 py-2.5">Tên NCC HT</th>
                <th className="px-2 py-2.5">Mã hàng</th>
                <th className="px-2 py-2.5">Mã vạch</th>
                <th className="px-2 py-2.5">Tên hàng</th>
                <th className="px-2 py-2.5">ĐVT</th>
                <th className="px-2 py-2.5">Ngày SX</th>
                <th className="px-2 py-2.5">Hạn SD</th>
                <th className="px-2 py-2.5">Đổi trả SP</th>
                <th className="px-2 py-2.5">Ghi chú &amp; Cảnh báo</th>
                <th className="w-[84px] max-w-[88px] px-1.5 py-2.5">PT</th>
                {(canEdit || canManage || canCreateReturn) && (
                  <th className="w-16 px-2 py-2.5 text-right">Thao tác</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {/* Inline Quick-Entry Row */}
              {canEdit && showInlineAdd && (
                <tr className="bg-sky-50/45 align-top">
                  <td className="px-1.5 py-2">
                    <input
                      type="number"
                      min={0}
                      max={1000000}
                      value={newDraft.stt}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, stt: Number(e.target.value) }))
                      }
                      aria-label="STT"
                      className="w-10 rounded border border-sky-200 bg-white px-1 py-1 text-center font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[130px]">
                    <input
                      type="text"
                      list="warehouse-sys-suppliers"
                      maxLength={160}
                      value={newDraft.systemSupplierName}
                      onChange={(e) =>
                        setNewDraft((d) => applySysSupplierLookup(d, e.target.value))
                      }
                      placeholder="Tên NCC HT..."
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[105px]">
                    <input
                      type="text"
                      list="warehouse-catalog-codes"
                      maxLength={64}
                      value={newDraft.productCode}
                      onChange={(e) =>
                        setNewDraft((d) => applyProductCodeLookup(d, e.target.value))
                      }
                      placeholder="Mã hàng..."
                      className="w-full min-w-0 rounded border border-sky-300 bg-white px-1.5 py-1 font-mono text-xs font-semibold focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[105px]">
                    <input
                      type="text"
                      maxLength={64}
                      value={newDraft.barcode}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, barcode: e.target.value }))
                      }
                      placeholder="Mã vạch"
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[160px]">
                    <input
                      type="text"
                      maxLength={200}
                      value={newDraft.productName}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, productName: e.target.value }))
                      }
                      placeholder="Tên hàng..."
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-16">
                    <input
                      type="text"
                      maxLength={40}
                      value={newDraft.unit}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, unit: e.target.value }))
                      }
                      placeholder="ĐVT"
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-[126px]">
                    <input
                      type="date"
                      value={newDraft.mfgDate}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, mfgDate: e.target.value }))
                      }
                      className="w-full rounded border border-slate-200 bg-white px-1 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-[126px]">
                    <input
                      type="date"
                      value={newDraft.expiryDate}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, expiryDate: e.target.value }))
                      }
                      className="w-full rounded border border-sky-300 bg-white px-1 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[160px]">
                    <textarea
                      rows={2}
                      maxLength={600}
                      value={newDraft.returnPolicy}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, returnPolicy: e.target.value }))
                      }
                      placeholder="Đổi trả SP..."
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 max-w-[175px]">
                    <input
                      type="text"
                      maxLength={400}
                      value={newDraft.notes}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, notes: e.target.value }))
                      }
                      placeholder="Ghi chú..."
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    />
                    {newDraftDays !== null && (
                      <div className="mt-1 space-y-0.5 text-xs break-words whitespace-normal">
                        <div
                          className={`font-semibold ${
                            newDraftDays < 0
                              ? 'text-red-700'
                              : newDraftDays <= ALERT_MONTH_DAYS
                                ? 'text-amber-700'
                                : 'text-sky-700'
                          }`}
                        >
                          {getRemainingDaysLabel(newDraftDays)}
                          {newDraftDays >= 0 && newDraftDays <= ALERT_MONTH_DAYS
                            ? ' · Cảnh báo ≤ 1.5 tháng!'
                            : ''}
                        </div>
                        {newDraftReturnAlert &&
                          (newDraftReturnAlert.status === 'due' ||
                            newDraftReturnAlert.status === 'upcoming' ||
                            newDraftReturnAlert.status === 'expired_action') && (
                            <div className="font-semibold text-orange-700">
                              {newDraftReturnAlert.message}
                            </div>
                          )}
                      </div>
                    )}
                  </td>
                  <td className="w-[84px] max-w-[88px] px-1 py-2">
                    <select
                      value={newDraft.assigneeName}
                      aria-label="PT"
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, assigneeName: e.target.value }))
                      }
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    >
                      <option value="">--</option>
                      {staffMap.options.map((o) => (
                        <option key={o.uid} value={o.shortName} title={o.fullName}>
                          {o.shortName}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1.5 py-2 text-right">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleCreateInline}
                      className="inline-flex items-center gap-1 rounded-md bg-sky-700 px-2 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Lưu</span>
                    </button>
                  </td>
                </tr>
              )}

              {filteredRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={canEdit || canManage || canCreateReturn ? 12 : 11}
                    className="px-4 py-10 text-center text-sm text-slate-500"
                  >
                    Chưa có dòng sản phẩm nào phù hợp. Hãy nhập trực tiếp ở dòng trên hoặc trích xuất từ File Excel.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isEditing = editingId === row.item.id && editDraft !== null;

                  if (isEditing && editDraft) {
                    const editDays = editDraft.expiryDate
                      ? daysUntilDate(editDraft.expiryDate)
                      : row.daysRemaining;
                    return (
                      <tr key={row.item.id} className="bg-amber-50/40 align-top">
                        <td className="px-1.5 py-2">
                          <input
                            type="number"
                            min={0}
                            max={1000000}
                            value={editDraft.stt}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, stt: Number(e.target.value) } : d
                              )
                            }
                            className="w-10 rounded border border-slate-300 bg-white px-1 py-1 text-center font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[130px]">
                          <input
                            type="text"
                            list="warehouse-sys-suppliers"
                            maxLength={160}
                            value={editDraft.systemSupplierName}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? applySysSupplierLookup(d, e.target.value) : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[105px]">
                          <input
                            type="text"
                            list="warehouse-catalog-codes"
                            maxLength={64}
                            value={editDraft.productCode}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? applyProductCodeLookup(d, e.target.value) : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs font-semibold"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[105px]">
                          <input
                            type="text"
                            maxLength={64}
                            value={editDraft.barcode}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, barcode: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[160px]">
                          <input
                            type="text"
                            maxLength={200}
                            value={editDraft.productName}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, productName: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-16">
                          <input
                            type="text"
                            maxLength={40}
                            value={editDraft.unit}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, unit: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-[126px]">
                          <input
                            type="date"
                            value={editDraft.mfgDate}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, mfgDate: e.target.value } : d
                              )
                            }
                            className="w-full rounded border border-slate-300 bg-white px-1 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-[126px]">
                          <input
                            type="date"
                            value={editDraft.expiryDate}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, expiryDate: e.target.value } : d
                              )
                            }
                            className="w-full rounded border border-slate-300 bg-white px-1 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[160px]">
                          <textarea
                            rows={2}
                            maxLength={600}
                            value={editDraft.returnPolicy}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, returnPolicy: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[175px]">
                          <input
                            type="text"
                            maxLength={400}
                            value={editDraft.notes}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, notes: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                          <div className="mt-1 text-xs font-semibold text-slate-600 break-words whitespace-normal">
                            {getRemainingDaysLabel(editDays)}
                          </div>
                        </td>
                        <td className="w-[84px] max-w-[88px] px-1 py-2">
                          <select
                            value={editDraft.assigneeName}
                            aria-label="PT"
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, assigneeName: e.target.value } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1 py-1 text-xs"
                          >
                            <option value="">--</option>
                            {editDraft.assigneeName &&
                              !staffMap.options.some(
                                (o) => o.shortName === editDraft.assigneeName
                              ) && (
                                <option value={editDraft.assigneeName}>
                                  {editDraft.assigneeName}
                                </option>
                              )}
                            {staffMap.options.map((o) => (
                              <option key={o.uid} value={o.shortName} title={o.fullName}>
                                {o.shortName}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-1.5 py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleSaveInlineEdit(row.item)}
                              className="rounded bg-emerald-600 p-1 text-white hover:bg-emerald-700"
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

                  const rowBgClass = row.isExpired
                    ? 'bg-red-50/45 hover:bg-red-50/75'
                    : row.isWarn45
                      ? 'bg-amber-50/35 hover:bg-amber-50/65'
                      : 'hover:bg-slate-50/70';

                  return (
                    <tr key={row.item.id} className={`align-top transition-colors ${rowBgClass}`}>
                      <td className="px-2 py-2.5 text-center font-mono text-xs text-slate-500">
                        {row.stt}
                      </td>

                      <td className="px-2 py-2.5 max-w-[130px] break-words whitespace-normal font-mono text-xs font-semibold text-sky-800">
                        {row.systemSupplierName || '—'}
                      </td>

                      <td className="px-2 py-2.5 max-w-[105px] break-all whitespace-normal font-mono text-xs font-semibold text-slate-900">
                        {row.item.productCode}
                      </td>

                      <td className="px-2 py-2.5 max-w-[105px] font-mono text-xs text-slate-600 break-all whitespace-normal">
                        {row.barcode || '—'}
                      </td>

                      <td className="px-2 py-2.5 max-w-[175px] break-words whitespace-normal font-medium text-slate-900 leading-snug">
                        {row.productName}
                      </td>

                      <td className="px-2 py-2.5 text-xs text-slate-700 break-words whitespace-normal">
                        {row.unit || '—'}
                      </td>

                      <td className="px-2 py-2.5 font-mono text-xs tabular-nums text-slate-600">
                        {row.mfgDate ? formatVnDate(row.mfgDate) : '—'}
                      </td>

                      <td className="px-2 py-2.5 font-mono text-xs font-semibold tabular-nums text-slate-800">
                        {formatVnDate(row.item.expiryDate)}
                      </td>

                      <td className="px-2 py-2.5 max-w-[175px] break-words whitespace-normal">
                        <div className="text-xs leading-relaxed text-slate-800 break-words">
                          {row.returnPolicy || '—'}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {canEdit ? (
                            <select
                              value={row.item.returnStatus}
                              onChange={(e) =>
                                handleReturnStatusChange(
                                  row.item,
                                  e.target.value as ExpiryItem['returnStatus']
                                )
                              }
                              className="max-w-full rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-700"
                            >
                              {(
                                Object.keys(RETURN_STATUS_LABELS) as ExpiryItem['returnStatus'][]
                              ).map((st) => (
                                <option key={st} value={st}>
                                  {RETURN_STATUS_LABELS[st]}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-xs text-slate-500">
                              {RETURN_STATUS_LABELS[row.item.returnStatus]}
                            </span>
                          )}

                          {canCreateReturn &&
                            row.returnAssessment.isReturnable &&
                            (row.isWarn45 ||
                              row.isExpired ||
                              row.returnAssessment.status === 'due' ||
                              row.returnAssessment.status === 'upcoming') &&
                            row.item.returnStatus === 'none' && (
                              <button
                                type="button"
                                onClick={() => handleEscalateToReturnCase(row)}
                                className="inline-flex items-center gap-0.5 rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-xs font-semibold text-orange-800 hover:bg-orange-100"
                                title="Chuyển sang theo dõi Đổi trả hàng hoá"
                              >
                                <span>Báo đổi trả</span>
                                <ArrowUpRight className="h-3 w-3" />
                              </button>
                            )}
                        </div>
                      </td>

                      <td className="px-2 py-2.5 max-w-[190px] space-y-1 break-words whitespace-normal">
                        <div
                          className={`inline-flex items-start gap-1 rounded px-1.5 py-0.5 text-xs font-semibold ${
                            row.isExpired
                              ? 'bg-red-100 text-red-800'
                              : row.isWarn45
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-sky-50 text-sky-800'
                          }`}
                        >
                          {row.isExpired || row.isWarn45 ? (
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                          ) : (
                            <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" />
                          )}
                          <span className="break-words">
                            {getRemainingDaysLabel(row.daysRemaining)}
                            {row.isWarn45 ? ' · Cảnh báo 1.5 tháng' : ''}
                          </span>
                        </div>

                        {(row.returnAssessment.status === 'due' ||
                          row.returnAssessment.status === 'upcoming' ||
                          row.returnAssessment.status === 'expired_action') && (
                          <div
                            className={`flex items-start gap-1 rounded px-1.5 py-0.5 text-xs font-semibold ${
                              row.returnAssessment.status === 'upcoming'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-orange-100 text-orange-900'
                            }`}
                          >
                            <BellRing className="mt-0.5 h-3 w-3 shrink-0" />
                            <span className="break-words">{row.returnAssessment.message}</span>
                          </div>
                        )}

                        {row.returnAssessment.status === 'not_returnable' &&
                          (row.isWarn45 || row.isExpired) && (
                            <div className="text-xs font-medium text-slate-600 break-words">
                              {row.returnAssessment.message}
                            </div>
                          )}

                        {row.item.notes && (
                          <div className="text-xs text-slate-700 break-words">
                            {row.item.notes}
                          </div>
                        )}
                      </td>

                      <td
                        className="w-[84px] max-w-[88px] px-1.5 py-2.5 break-words whitespace-normal text-xs font-medium text-slate-800"
                        title={row.assigneeName || undefined}
                      >
                        {row.assigneeName || '—'}
                      </td>

                      {(canEdit || canManage || canCreateReturn) && (
                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-0.5">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => startInlineEdit(row)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                title="Sửa dòng"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {canManage && (
                              <button
                                type="button"
                                onClick={() => handleDelete(row.item)}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Xoá"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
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
      {/* MODAL: XUẤT HÌNH ẢNH THEO DÕI HẠN SỬ DỤNG HÀNG HOÁ                    */}
      {/* ===================================================================== */}
      {showImageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Xuất hình ảnh theo dõi Hạn sử dụng hàng hoá
                </h3>
                <p className="text-xs text-slate-500">
                  Chữ lớn rõ nét, đánh dấu màu cảnh báo hết hạn / 1.5 tháng &amp; thứ tự HSD gần nhất trước.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {hasActiveFilter && (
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
                      Toàn bộ ({enrichedItems.length})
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
                      Đang lọc ({filteredRows.length})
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
                    onClick={() => void handleShareExpiryImage()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Lưu / Chia sẻ</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={generatingImage || !imagePreviewUrl}
                  onClick={() => void handleDownloadExpiryImage()}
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
                  Đang tạo hình ảnh theo dõi Hạn sử dụng...
                </div>
              ) : imagePreviewUrl ? (
                <div className="space-y-2.5">
                  <img
                    src={imagePreviewUrl}
                    alt="Hình ảnh theo dõi Hạn sử dụng hàng hoá"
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
                  Không thể tạo hình ảnh theo dõi Hạn sử dụng.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: XUẤT FILE PDF ĐỂ IN ẤN — HẠN SỬ DỤNG HÀNG HOÁ                  */}
      {/* ===================================================================== */}
      <PdfPreviewModal
        open={showPdfModal}
        title="Xuất file PDF in ấn — Hạn sử dụng hàng hoá"
        subtitle="Dàn trang chuẩn khổ A4 theo thứ tự HSD đang chọn, rõ cảnh báo để in ấn."
        generating={generatingPdf}
        pageDataUrls={pdfPageUrls}
        pdfBlob={pdfBlob}
        orientation={pdfOrientation}
        onChangeOrientation={(next) => {
          setPdfOrientation(next);
          void handleOpenPdfPreview(next, pdfScope);
        }}
        hasActiveFilter={hasActiveFilter}
        scope={pdfScope}
        totalCount={enrichedItems.length}
        filteredCount={filteredRows.length}
        onChangeScope={(next) => {
          setPdfScope(next);
          void handleOpenPdfPreview(pdfOrientation, next);
        }}
        baseFilename={`theo-doi-han-su-dung-${todayIsoDate()}`}
        onError={(msg) => setNotice({ type: 'error', text: msg })}
        onClose={() => setShowPdfModal(false)}
      />
    </div>
  );
}
