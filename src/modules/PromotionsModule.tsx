import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
  Filter,
  Image as ImageIcon,
  Percent,
  Plus,
  Printer,
  RefreshCw,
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
  PromoImageLayout,
  renderPromotionsImageDataUrl,
} from '../lib/promotionsImageExport';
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
  computePromotionSyncUpdates,
} from '../lib/warehouseSync';
import {
  clampNum,
  clampStr,
  daysUntilDate,
  formatCurrencyVnd,
  formatVnDate,
  sanitizeDateStr,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import { CatalogProduct, PromotionItem } from '../types';

interface PromotionsModuleProps {
  data: WorkspaceData;
}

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

function parseNumCell(raw: unknown, fallback = 0): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  const str = String(raw ?? '')
    .trim()
    .replace(/[₫đ%,\s]/gi, '');
  if (!str) return fallback;
  if (/^\d{1,3}(\.\d{3})+$/.test(str)) {
    const n = Number(str.replace(/\./g, ''));
    return Number.isFinite(n) ? n : fallback;
  }
  const n = Number(str.replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : fallback;
}

function parsePercentCell(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0;
    // Handle Excel percentage decimal formatting (e.g. 0.15 -> 15%) when value is strictly between 0 and 1
    if (raw > 0 && raw < 1) return clampNum(Math.round(raw * 1000) / 10, 0, 100);
    return clampNum(Math.round(raw * 10) / 10, 0, 100);
  }
  const str = String(raw ?? '').trim().replace('%', '').replace(',', '.');
  const n = Number(str);
  if (!Number.isFinite(n)) return 0;
  return clampNum(Math.round(n * 10) / 10, 0, 100);
}

function calcPromoPrice(sellingPrice: number, discountPercent: number): number {
  const cleanSell = Math.max(0, sellingPrice);
  const cleanPct = clampNum(discountPercent, 0, 100);
  return Math.max(0, Math.round(cleanSell * (1 - cleanPct / 100)));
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
  const shortToUid = new Map<string, string>();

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
    if (!shortToUid.has(normalizeKey(shortName))) {
      shortToUid.set(normalizeKey(shortName), s.uid);
    }
    shortToUid.set(normalizeKey(full), s.uid);
  }

  options.sort((a, b) => a.shortName.localeCompare(b.shortName, 'vi'));
  return { options, fullToShort, shortToUid };
}

function fallbackShortName(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  const parts = clean.split(' ');
  if (parts.length >= 3) return parts[parts.length - 1];
  return clean;
}

type SimplePromoStatus = 'active' | 'completed';

const PROMO_STATUS_OPTIONS: Array<{ value: SimplePromoStatus; label: string }> = [
  { value: 'active', label: 'Đang chạy' },
  { value: 'completed', label: 'Đã hoàn thành' },
];

function normalizePromoStatus(raw: string | undefined | null): SimplePromoStatus {
  return raw === 'completed' ? 'completed' : 'active';
}

function parsePromoStatusCell(raw: unknown): SimplePromoStatus | null {
  const norm = normalizeHeaderKey(String(raw ?? ''));
  if (!norm) return null;
  if (norm.includes('hoan thanh') || norm === 'completed' || norm === 'done') {
    return 'completed';
  }
  if (norm.includes('dang chay') || norm === 'active' || norm === 'running') {
    return 'active';
  }
  return null;
}

function parseParallelPromoCell(raw: unknown): boolean {
  const norm = normalizeHeaderKey(String(raw ?? ''));
  if (!norm) return false;
  return (
    norm === 'b' ||
    norm === 'co' ||
    norm === 'x' ||
    norm === '1' ||
    norm === 'true' ||
    norm === 'yes' ||
    norm.includes('song song')
  );
}

interface PromoDraft {
  stt: number;
  assigneeUid: string;
  assigneeName: string;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  expiryDate: string;
  quantity: number;
  discountPercent: number;
  sellingPrice: number;
  promoPrice: number;
  status: SimplePromoStatus;
  isParallelPromo: boolean;
  notes: string;
}

interface ParsedPromoExcelRow {
  stt: number;
  assigneeUid: string;
  assigneeName: string;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  expiryDate: string;
  quantity: number;
  discountPercent: number;
  sellingPrice: number;
  promoPrice: number;
  status: SimplePromoStatus;
  isParallelPromo: boolean;
  notes: string;
  matchedCatalog: boolean;
  hasQtyCol: boolean;
  hasAssigneeCol: boolean;
  hasStatusCol: boolean;
  hasParallelCol: boolean;
}

interface PromoUpdateMatch {
  existing: PromotionItem;
  newDiscountPercent: number;
  oldDiscountPercent: number;
  sellingPrice: number;
  oldPromoPrice: number;
  newPromoPrice: number;
  nextExpiryDate: string;
  nextQuantity: number;
  nextAssigneeName: string;
  nextAssigneeUid: string;
  nextStatus: SimplePromoStatus;
  nextIsParallelPromo: boolean;
  parsedRow: ParsedPromoExcelRow;
}

interface PromoUpdatePreview {
  fileName: string;
  totalRows: number;
  invalidCount: number;
  changedMatches: PromoUpdateMatch[];
  unchangedCount: number;
  lockedCompletedCount: number;
  unmatchedRows: ParsedPromoExcelRow[];
}

export function PromotionsModule({ data }: PromotionsModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('promotions', 'edit');
  const canManage = hasPerm('promotions', 'manage');

  // Collapsible filter states
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterAssignee, setFilterAssignee] = useState('all');
  const [filterCode, setFilterCode] = useState('');
  const [filterBarcode, setFilterBarcode] = useState('');
  const [filterName, setFilterName] = useState('');
  const [filterParallel, setFilterParallel] = useState<'all' | 'parallel' | 'normal'>('all');
  const [filterStatus, setFilterStatus] = useState<'all' | SimplePromoStatus>('all');
  const [sortOrder, setSortOrder] = useState<'expiry_asc' | 'expiry_desc' | 'manual_stt'>(
    'expiry_asc'
  );

  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Unified Excel update preview
  const [updateImportPreview, setUpdateImportPreview] =
    useState<PromoUpdatePreview | null>(null);
  const [includeUnmatchedInUpdate, setIncludeUnmatchedInUpdate] = useState(true);

  // Image export modal state
  const [showImageModal, setShowImageModal] = useState(false);
  const [imageLayout, setImageLayout] = useState<PromoImageLayout>('landscape');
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

  // Warehouse catalog lookup by Mã hàng
  const catalogByCode = useMemo(() => {
    const map = new Map<string, CatalogProduct>();
    for (const p of data.catalogProducts) {
      const k = normalizeKey(p.productCode);
      if (k && !map.has(k)) map.set(k, p);
    }
    return map;
  }, [data.catalogProducts]);

  const makeEmptyDraft = (nextStt: number): PromoDraft => {
    const myShort = account?.displayName ? toShortAssignee(account.displayName) : '';
    return {
      stt: nextStt,
      assigneeUid: firebaseUser?.uid || '',
      assigneeName: myShort,
      productCode: '',
      barcode: '',
      productName: '',
      unit: '',
      expiryDate: '',
      quantity: 1,
      discountPercent: 0,
      sellingPrice: 0,
      promoPrice: 0,
      status: 'active',
      isParallelPromo: false,
      notes: '',
    };
  };

  // Inline entry & edit state (hidden by default, opened via icon button)
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newDraft, setNewDraft] = useState<PromoDraft>(() =>
    makeEmptyDraft(data.promotions.length + 1)
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<PromoDraft | null>(null);

  const applyCatalogLookup = (draft: PromoDraft, rawCode: string): PromoDraft => {
    const next: PromoDraft = { ...draft, productCode: rawCode };
    const cat = catalogByCode.get(normalizeKey(rawCode));
    if (cat) {
      next.barcode = cat.barcode || '';
      next.productName = cat.productName || '';
      next.unit = cat.unit || '';
      next.sellingPrice = cat.sellingPrice;
      next.promoPrice = calcPromoPrice(cat.sellingPrice, next.discountPercent);
    }
    return next;
  };

  const applyDiscountChange = (
    draft: PromoDraft,
    nextSelling: number,
    nextDiscount: number
  ): PromoDraft => {
    const cleanSell = clampNum(Math.round(nextSelling), 0, 1_000_000_000);
    const cleanPct = clampNum(nextDiscount, 0, 100);
    return {
      ...draft,
      sellingPrice: cleanSell,
      discountPercent: cleanPct,
      promoPrice: calcPromoPrice(cleanSell, cleanPct),
    };
  };

  // Enrich promotions dynamically with live Data Warehouse catalog data
  // Default sorted by HSD (Hạn sử dụng) nearest -> farthest; items without HSD sit at the bottom
  const enrichedRows = useMemo(() => {
    const mapped = data.promotions.map((item, idx) => {
      const cat = catalogByCode.get(normalizeKey(item.productCode));
      const resolvedBarcode = cat?.barcode || item.barcode || '';
      const resolvedName = cat?.productName || item.productName || '';
      const resolvedUnit = cat?.unit || item.unit || '';
      const resolvedSellingPrice = cat ? cat.sellingPrice : item.sellingPrice;
      const resolvedPromoPrice = calcPromoPrice(
        resolvedSellingPrice,
        item.discountPercent
      );
      const resolvedAssignee = toShortAssignee(item.assigneeName);
      const qty = item.proposedQty || item.actualQty || 0;
      const cleanExp = sanitizeDateStr(item.expiryDate);
      const daysRemaining = cleanExp ? daysUntilDate(cleanExp) : null;
      const originalStt = item.stt ?? idx + 1;

      return {
        item,
        originalStt,
        stt: originalStt,
        assigneeName: resolvedAssignee,
        barcode: resolvedBarcode,
        productName: resolvedName,
        unit: resolvedUnit,
        expiryDate: cleanExp,
        daysRemaining,
        quantity: qty,
        sellingPrice: resolvedSellingPrice,
        promoPrice: resolvedPromoPrice,
        isCatalogLinked: Boolean(cat),
        normalizedStatus: normalizePromoStatus(item.status),
        isParallelPromo: Boolean(item.isParallelPromo),
      };
    });

    mapped.sort((a, b) => {
      if (a.daysRemaining !== null && b.daysRemaining !== null) {
        if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
        const expCmp = a.expiryDate.localeCompare(b.expiryDate);
        if (expCmp !== 0) return expCmp;
      } else if (a.daysRemaining !== null) {
        return -1;
      } else if (b.daysRemaining !== null) {
        return 1;
      }
      if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
      return a.item.productCode.localeCompare(b.item.productCode, 'vi');
    });

    return mapped.map((row, sortedIdx) => ({
      ...row,
      stt: sortedIdx + 1,
    }));
  }, [data.promotions, catalogByCode, staffMap]);

  const sortRows = (rows: typeof enrichedRows) => {
    const sorted = [...rows].sort((a, b) => {
      if (sortOrder === 'manual_stt') {
        if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
        return a.item.productCode.localeCompare(b.item.productCode, 'vi');
      }
      if (sortOrder === 'expiry_desc') {
        if (a.daysRemaining !== null && b.daysRemaining !== null) {
          if (a.daysRemaining !== b.daysRemaining) return b.daysRemaining - a.daysRemaining;
          const expCmp = b.expiryDate.localeCompare(a.expiryDate);
          if (expCmp !== 0) return expCmp;
        } else if (a.daysRemaining !== null) {
          return -1;
        } else if (b.daysRemaining !== null) {
          return 1;
        }
        if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
        return a.item.productCode.localeCompare(b.item.productCode, 'vi');
      }
      // Default: expiry_asc (HSD gần -> xa)
      if (a.daysRemaining !== null && b.daysRemaining !== null) {
        if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
        const expCmp = a.expiryDate.localeCompare(b.expiryDate);
        if (expCmp !== 0) return expCmp;
      } else if (a.daysRemaining !== null) {
        return -1;
      } else if (b.daysRemaining !== null) {
        return 1;
      }
      if (a.originalStt !== b.originalStt) return a.originalStt - b.originalStt;
      return a.item.productCode.localeCompare(b.item.productCode, 'vi');
    });

    if (sortOrder === 'manual_stt') {
      return sorted.map((row) => ({ ...row, stt: row.originalStt }));
    }
    return sorted.map((row, idx) => ({ ...row, stt: idx + 1 }));
  };

  const parallelPromoCount = useMemo(
    () => enrichedRows.filter((r) => r.isParallelPromo).length,
    [enrichedRows]
  );

  // Distinct assignees present in table + staff options for filter
  const assigneeFilterOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of staffMap.options) set.add(s.shortName);
    for (const r of enrichedRows) {
      if (r.assigneeName) set.add(r.assigneeName);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [staffMap.options, enrichedRows]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filterAssignee !== 'all') count += 1;
    if (filterCode.trim()) count += 1;
    if (filterBarcode.trim()) count += 1;
    if (filterName.trim()) count += 1;
    if (filterParallel !== 'all') count += 1;
    if (filterStatus !== 'all') count += 1;
    return count;
  }, [
    filterAssignee,
    filterCode,
    filterBarcode,
    filterName,
    filterParallel,
    filterStatus,
  ]);

  const filteredRows = useMemo(() => {
    const qCode = filterCode.trim().toLowerCase();
    const qBar = filterBarcode.trim().toLowerCase();
    const qName = filterName.trim().toLowerCase();

    const matched = enrichedRows.filter((row) => {
      if (filterAssignee !== 'all' && row.assigneeName !== filterAssignee) return false;
      if (filterParallel === 'parallel' && !row.isParallelPromo) return false;
      if (filterParallel === 'normal' && row.isParallelPromo) return false;
      if (filterStatus !== 'all' && row.normalizedStatus !== filterStatus) return false;
      if (qCode && !row.item.productCode.toLowerCase().includes(qCode)) return false;
      if (qBar && !row.barcode.toLowerCase().includes(qBar)) return false;
      if (qName && !row.productName.toLowerCase().includes(qName)) return false;
      return true;
    });

    return sortRows(matched);
  }, [
    enrichedRows,
    filterAssignee,
    filterParallel,
    filterStatus,
    filterCode,
    filterBarcode,
    filterName,
    sortOrder,
  ]);

  const clearAllFilters = () => {
    setFilterAssignee('all');
    setFilterCode('');
    setFilterBarcode('');
    setFilterName('');
    setFilterParallel('all');
    setFilterStatus('all');
  };

  // ===========================================================================
  // Inline Create / Edit / Delete / Sync Warehouse
  // ===========================================================================
  const handleCreateInline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;

    const cleanCode = clampStr(newDraft.productCode, 64);
    const cleanName = clampStr(newDraft.productName, 200);
    if (!cleanCode || !cleanName) {
      setNotice({
        type: 'error',
        text: 'Vui lòng nhập Mã hàng và Tên hàng (hoặc chọn Mã hàng từ Kho dữ liệu).',
      });
      return;
    }

    setSaving(true);
    setNotice(null);
    const id = generateSafeId('prm');
    const cleanSell = clampNum(Math.round(newDraft.sellingPrice), 0, 1_000_000_000);
    const cleanPct = clampNum(newDraft.discountPercent, 0, 100);
    const cleanQty = clampNum(newDraft.quantity, 0, 10_000_000);

    try {
      await setDoc(doc(db, 'promotions', id), {
        stt: clampNum(newDraft.stt, 0, 1_000_000),
        assigneeUid: clampStr(newDraft.assigneeUid, 128),
        assigneeName: clampStr(toShortAssignee(newDraft.assigneeName) || newDraft.assigneeName, 100),
        campaignName: `CTKM ${todayIsoDate().slice(0, 7)}`,
        startDate: todayIsoDate(),
        endDate: '',
        productCode: cleanCode,
        barcode: clampStr(newDraft.barcode, 64),
        productName: cleanName,
        unit: clampStr(newDraft.unit, 40),
        expiryDate: sanitizeDateStr(newDraft.expiryDate),
        proposedQty: cleanQty,
        actualQty: cleanQty,
        discountPercent: cleanPct,
        sellingPrice: cleanSell,
        promoPrice: calcPromoPrice(cleanSell, cleanPct),
        notes: clampStr(newDraft.notes, 400),
        isParallelPromo: Boolean(newDraft.isParallelPromo),
        status: newDraft.status,
        memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setNewDraft(makeEmptyDraft(data.promotions.length + 2));
      setNotice({
        type: 'success',
        text: `Đã thêm mã hàng khuyến mãi ${cleanCode} — ${cleanName}.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `promotions/${id}`);
    } finally {
      setSaving(false);
    }
  };

  const startInlineEdit = (row: (typeof enrichedRows)[number]) => {
    setEditingId(row.item.id);
    setEditDraft({
      stt: row.originalStt,
      assigneeUid: row.item.assigneeUid || '',
      assigneeName: row.assigneeName,
      productCode: row.item.productCode,
      barcode: row.barcode,
      productName: row.productName,
      unit: row.unit,
      expiryDate: row.expiryDate,
      quantity: row.quantity,
      discountPercent: row.item.discountPercent,
      sellingPrice: row.sellingPrice,
      promoPrice: row.promoPrice,
      status: row.normalizedStatus,
      isParallelPromo: row.isParallelPromo,
      notes: row.item.notes || '',
    });
  };

  const handleSaveInlineEdit = async (item: PromotionItem) => {
    if (!editDraft) return;
    const cleanCode = clampStr(editDraft.productCode, 64);
    const cleanName = clampStr(editDraft.productName, 200);
    if (!cleanCode || !cleanName) {
      setNotice({ type: 'error', text: 'Vui lòng nhập đầy đủ Mã hàng và Tên hàng.' });
      return;
    }

    setSaving(true);
    setNotice(null);
    const cleanSell = clampNum(Math.round(editDraft.sellingPrice), 0, 1_000_000_000);
    const cleanPct = clampNum(editDraft.discountPercent, 0, 100);
    const cleanQty = clampNum(editDraft.quantity, 0, 10_000_000);

    try {
      await updateDoc(doc(db, 'promotions', item.id), {
        stt: clampNum(editDraft.stt, 0, 1_000_000),
        assigneeUid: clampStr(editDraft.assigneeUid, 128),
        assigneeName: clampStr(
          toShortAssignee(editDraft.assigneeName) || editDraft.assigneeName,
          100
        ),
        productCode: cleanCode,
        barcode: clampStr(editDraft.barcode, 64),
        productName: cleanName,
        unit: clampStr(editDraft.unit, 40),
        expiryDate: sanitizeDateStr(editDraft.expiryDate),
        proposedQty: cleanQty,
        actualQty: cleanQty,
        discountPercent: cleanPct,
        sellingPrice: cleanSell,
        promoPrice: calcPromoPrice(cleanSell, cleanPct),
        isParallelPromo: Boolean(editDraft.isParallelPromo),
        status: editDraft.status,
        notes: clampStr(editDraft.notes, 400),
        updatedAt: serverTimestamp(),
      });
      setEditingId(null);
      setEditDraft(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promotions/${item.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatusChange = async (
    item: PromotionItem,
    nextStatus: SimplePromoStatus
  ) => {
    setSaving(true);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'promotions', item.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promotions/${item.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleParallelPromo = async (item: PromotionItem) => {
    setSaving(true);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'promotions', item.id), {
        isParallelPromo: !Boolean(item.isParallelPromo),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promotions/${item.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: PromotionItem) => {
    try {
      await deleteDoc(doc(db, 'promotions', item.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `promotions/${item.id}`);
    }
  };

  const autoSyncSigRef = useRef<string>('');
  const pendingAutoSyncUpdates = useMemo(() => {
    if (!canEdit || data.promotions.length === 0 || data.catalogProducts.length === 0) {
      return [];
    }
    const lookups = buildWarehouseLookups(data.catalogProducts, data.supplierPolicies);
    return computePromotionSyncUpdates(data.promotions, lookups, canManage);
  }, [canEdit, canManage, data.promotions, data.catalogProducts, data.supplierPolicies]);

  useEffect(() => {
    if (!firebaseUser || !canEdit || pendingAutoSyncUpdates.length === 0) return;
    const sig = pendingAutoSyncUpdates.map((u) => u.signature).join('|');
    if (autoSyncSigRef.current === sig) return;
    autoSyncSigRef.current = sig;

    let cancelled = false;
    void (async () => {
      try {
        const count = await commitUpdateBatches('promotions', pendingAutoSyncUpdates);
        if (!cancelled && count > 0) {
          setNotice({
            type: 'success',
            text: `Đã tự động đồng bộ Giá bán & thông tin hàng từ Kho dữ liệu cho ${count} mã khuyến mãi.`,
          });
        }
      } catch (err) {
        if (!cancelled) {
          handleFirestoreError(err, OperationType.WRITE, 'promotions');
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
      const updates = computePromotionSyncUpdates(data.promotions, lookups, canManage);

      if (updates.length === 0) {
        setNotice({
          type: 'success',
          text: 'Toàn bộ bảng khuyến mãi đã khớp với giá bán và thông tin trong Kho dữ liệu.',
        });
        setSaving(false);
        return;
      }

      await commitUpdateBatches('promotions', updates);

      setNotice({
        type: 'success',
        text: `Đã đồng bộ Giá bán, Mã vạch, Tên hàng, ĐVT và tính lại Giá KM cho ${updates.length} mã hàng.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'promotions');
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // System Excel Form Template & Export
  // ===========================================================================
  const handleDownloadTemplate = () => {
    const sample = [
      {
        STT: 1,
        PT: staffMap.options[0]?.shortName || 'Minh',
        'Mã hàng': 'TPCN-0001',
        'Mã vạch': '8936012340011',
        'Tên hàng': 'Bánh quy bơ hộp thiếc 450g',
        'KM song song': 'B',
        'Đơn vị tính': 'Hộp',
        HSD: '31/12/2026',
        'Số lượng': 50,
        'Tỷ lệ KM (%)': 15,
        'Giá bán': 125000,
        'Giá KM': 106250,
        'Trạng thái': 'Đang chạy',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'ChuongTrinhKhuyenMai');
    XLSX.writeFile(wb, 'form-mau-chuong-trinh-khuyen-mai.xlsx');
  };

  const handleExportExcel = () => {
    const rows = filteredRows.map((row) => ({
      STT: row.stt,
      PT: row.assigneeName,
      'Mã hàng': row.item.productCode,
      'Mã vạch': row.barcode,
      'Tên hàng': row.productName,
      'KM song song': row.isParallelPromo ? 'B' : '',
      'Đơn vị tính': row.unit,
      HSD: row.expiryDate ? formatVnDate(row.expiryDate) : '',
      'Số lượng': row.quantity,
      'Tỷ lệ KM (%)': row.item.discountPercent,
      'Giá bán': row.sellingPrice,
      'Giá KM': row.promoPrice,
      'Trạng thái':
        row.normalizedStatus === 'completed' ? 'Đã hoàn thành' : 'Đang chạy',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'ChuongTrinhKhuyenMai');
    XLSX.writeFile(wb, `chuong-trinh-khuyen-mai-${todayIsoDate()}.xlsx`);
  };

  // ===========================================================================
  // Shared Excel Parser for both "Cập nhật CTKM mới" and "Cập nhật tăng CTKM"
  // ===========================================================================
  const parsePromoExcelFile = async (
    file: File
  ): Promise<{ totalRows: number; invalidCount: number; rows: ParsedPromoExcelRow[] }> => {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
      defval: '',
    });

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

    const parsed: ParsedPromoExcelRow[] = [];
    let invalidCount = 0;

    rawRows.forEach((row, idx) => {
      const entries: Array<[string, unknown]> = Object.entries(row).map(([k, v]) => [
        normalizeHeaderKey(k),
        v,
      ]);

      const productCode = clampStr(
        String(pickCol(entries, ['ma hang', 'sku', 'product code'], ['ma hang'])),
        64
      );
      if (!productCode) {
        invalidCount += 1;
        return;
      }

      const cat = catalogByCode.get(normalizeKey(productCode));
      const rawName = String(
        pickCol(entries, ['ten hang', 'ten san pham', 'product name'], ['ten hang'])
      );
      const productName = clampStr(cat?.productName || rawName, 200);
      if (!productName) {
        invalidCount += 1;
        return;
      }

      const rawStt = parseNumCell(pickCol(entries, ['stt', 'so tt']), idx + 1);
      const stt = clampNum(Math.round(rawStt > 0 ? rawStt : idx + 1), 0, 1_000_000);

      const rawAssignee = clampStr(
        String(
          pickCol(
            entries,
            ['pt', 'nguoi phu trach', 'phu trach', 'nhan vien', 'assignee'],
            ['phu trach']
          )
        ),
        100
      );
      const assigneeName = toShortAssignee(rawAssignee);
      const assigneeUid = staffMap.shortToUid.get(normalizeKey(rawAssignee)) || '';

      const barcode = clampStr(
        cat?.barcode || String(pickCol(entries, ['ma vach', 'barcode'], ['ma vach'])),
        64
      );
      const unit = clampStr(
        cat?.unit ||
          String(pickCol(entries, ['don vi tinh', 'dvt', 'don vi', 'unit'])) ||
          'Hộp',
        40
      );
      const expiryDate = clampStr(
        parseExcelDate(
          pickCol(
            entries,
            ['hsd', 'han su dung', 'expiry date', 'exp date', 'expiry'],
            ['hsd', 'han su dung']
          )
        ),
        10
      );
      const rawQtyCell = pickCol(entries, ['so luong', 'sl', 'so luong de xuat', 'qty', 'quantity']);
      const hasQtyCol = String(rawQtyCell ?? '').trim() !== '';
      const quantity = clampNum(
        Math.round(parseNumCell(rawQtyCell, 0)),
        0,
        10_000_000
      );

      const discountPercent = parsePercentCell(
        pickCol(
          entries,
          ['ty le km', 'ty le km ', 'ty le giam gia', 'ty le', 'km', 'discount'],
          ['ty le km', 'ty le']
        )
      );

      const rawSell = parseNumCell(
        pickCol(entries, ['gia ban', 'selling price', 'don gia'], ['gia ban']),
        0
      );
      const sellingPrice = clampNum(
        Math.round(cat ? cat.sellingPrice : rawSell),
        0,
        1_000_000_000
      );

      const promoPrice = calcPromoPrice(sellingPrice, discountPercent);
      const rawStatusCell = pickCol(entries, ['trang thai', 'status'], ['trang thai']);
      const parsedStatus = parsePromoStatusCell(rawStatusCell);
      const hasStatusCol = parsedStatus !== null;

      const rawParallelCell = pickCol(
        entries,
        ['km song song', 'ctkm song song', 'song song', 'parallel', 'b'],
        ['song song']
      );
      const hasParallelCol = String(rawParallelCell ?? '').trim() !== '';
      const isParallelPromo = parseParallelPromoCell(rawParallelCell);
      const notes = clampStr(
        String(pickCol(entries, ['ghi chu', 'notes', 'note'], ['ghi chu'])),
        400
      );

      parsed.push({
        stt,
        assigneeUid,
        assigneeName,
        productCode,
        barcode,
        productName,
        unit,
        expiryDate,
        quantity,
        discountPercent,
        sellingPrice,
        promoPrice,
        status: parsedStatus ?? 'active',
        isParallelPromo,
        notes,
        matchedCatalog: Boolean(cat),
        hasQtyCol,
        hasAssigneeCol: rawAssignee !== '',
        hasStatusCol,
        hasParallelCol,
      });
    });

    return { totalRows: rawRows.length, invalidCount, rows: parsed };
  };

  // Cập nhật CTKM (đối chiếu theo Mã hàng để cập nhật Tỷ lệ KM, Giá KM & thông tin mới, đồng thời tự động thêm mã hàng mới chưa có)
  const handleUpdatePromoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setNotice(null);
    setIncludeUnmatchedInUpdate(true);
    try {
      const parsed = await parsePromoExcelFile(file);
      if (parsed.totalRows === 0 || parsed.rows.length === 0) {
        setNotice({
          type: 'error',
          text: 'File Excel không có dòng dữ liệu hợp lệ theo Form mẫu hệ thống.',
        });
        return;
      }

      // Deduplicate by Mã hàng within uploaded file (last row wins)
      const dedupedByCode = new Map<string, ParsedPromoExcelRow>();
      for (const r of parsed.rows) {
        dedupedByCode.set(normalizeKey(r.productCode), r);
      }

      // Group existing promotion docs by normalized productCode
      const existingByCode = new Map<string, PromotionItem[]>();
      for (const item of data.promotions) {
        const k = normalizeKey(item.productCode);
        if (!k) continue;
        const arr = existingByCode.get(k) || [];
        arr.push(item);
        existingByCode.set(k, arr);
      }

      const changedMatches: PromoUpdateMatch[] = [];
      const unmatchedRows: ParsedPromoExcelRow[] = [];
      let unchangedCount = 0;
      let lockedCompletedCount = 0;

      for (const [codeKey, r] of dedupedByCode.entries()) {
        const matches = existingByCode.get(codeKey);
        if (!matches || matches.length === 0) {
          unmatchedRows.push(r);
          continue;
        }

        for (const existing of matches) {
          if (!canManage && existing.status === 'completed') {
            lockedCompletedCount += 1;
            continue;
          }
          const cat = catalogByCode.get(codeKey);
          const sell = cat ? cat.sellingPrice : r.sellingPrice || existing.sellingPrice;
          const oldPct = existing.discountPercent;
          const newPct = r.discountPercent;
          const oldPromo = calcPromoPrice(sell, oldPct);
          const newPromo = calcPromoPrice(sell, newPct);

          const existingExp = sanitizeDateStr(existing.expiryDate);
          const nextExpiryDate = r.expiryDate || existingExp;
          const existingQty = existing.proposedQty || existing.actualQty || 0;
          const nextQuantity = r.hasQtyCol ? r.quantity : existingQty;
          const existingAssignee = toShortAssignee(existing.assigneeName);
          const nextAssigneeName = r.hasAssigneeCol ? r.assigneeName : existingAssignee;
          const nextAssigneeUid = r.hasAssigneeCol
            ? r.assigneeUid
            : existing.assigneeUid || '';
          const existingStatus = normalizePromoStatus(existing.status);
          const nextStatus = r.hasStatusCol ? r.status : existingStatus;
          const existingParallel = Boolean(existing.isParallelPromo);
          const nextIsParallelPromo = r.hasParallelCol
            ? r.isParallelPromo
            : existingParallel;

          const hasChanges =
            oldPct !== newPct ||
            existing.sellingPrice !== sell ||
            existing.promoPrice !== newPromo ||
            nextExpiryDate !== existingExp ||
            nextQuantity !== existingQty ||
            nextAssigneeName !== existingAssignee ||
            nextStatus !== existingStatus ||
            nextIsParallelPromo !== existingParallel;

          if (hasChanges) {
            changedMatches.push({
              existing,
              newDiscountPercent: newPct,
              oldDiscountPercent: oldPct,
              sellingPrice: sell,
              oldPromoPrice: oldPromo,
              newPromoPrice: newPromo,
              nextExpiryDate,
              nextQuantity,
              nextAssigneeName,
              nextAssigneeUid,
              nextStatus,
              nextIsParallelPromo,
              parsedRow: r,
            });
          } else {
            unchangedCount += 1;
          }
        }
      }

      setUpdateImportPreview({
        fileName: file.name,
        totalRows: parsed.totalRows,
        invalidCount: parsed.invalidCount,
        changedMatches,
        unchangedCount,
        lockedCompletedCount,
        unmatchedRows,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text:
          err instanceof Error
            ? `Lỗi đọc file Excel: ${err.message}`
            : 'Không thể đọc file Excel cập nhật CTKM.',
      });
    }
  };

  const handleConfirmUpdatePromoImport = async () => {
    if (!updateImportPreview || !firebaseUser) return;
    const toUpdate = updateImportPreview.changedMatches;
    const toAdd = includeUnmatchedInUpdate ? updateImportPreview.unmatchedRows : [];
    if (toUpdate.length === 0 && toAdd.length === 0) {
      setUpdateImportPreview(null);
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      type Op =
        | { kind: 'update'; match: PromoUpdateMatch }
        | { kind: 'create'; row: ParsedPromoExcelRow };
      const ops: Op[] = [
        ...toUpdate.map((match) => ({ kind: 'update' as const, match })),
        ...toAdd.map((row) => ({ kind: 'create' as const, row })),
      ];

      const chunkSize = 250;
      for (let i = 0; i < ops.length; i += chunkSize) {
        const batch = writeBatch(db);
        for (const op of ops.slice(i, i + chunkSize)) {
          if (op.kind === 'update') {
            const m = op.match;
            const cat = catalogByCode.get(normalizeKey(m.existing.productCode));
            batch.update(doc(db, 'promotions', m.existing.id), {
              assigneeUid: m.nextAssigneeUid,
              assigneeName: m.nextAssigneeName,
              barcode: clampStr(cat?.barcode || m.parsedRow.barcode || m.existing.barcode, 64),
              productName: clampStr(
                cat?.productName || m.parsedRow.productName || m.existing.productName,
                200
              ),
              unit: clampStr(cat?.unit || m.parsedRow.unit || m.existing.unit, 40),
              expiryDate: m.nextExpiryDate,
              proposedQty: m.nextQuantity,
              actualQty: m.nextQuantity,
              discountPercent: m.newDiscountPercent,
              sellingPrice: m.sellingPrice,
              promoPrice: m.newPromoPrice,
              isParallelPromo: m.nextIsParallelPromo,
              status: m.nextStatus,
              updatedAt: serverTimestamp(),
            });
          } else {
            const r = op.row;
            const id = generateSafeId('prm');
            batch.set(doc(db, 'promotions', id), {
              stt: r.stt,
              assigneeUid: r.assigneeUid,
              assigneeName: r.assigneeName,
              campaignName: `CTKM ${todayIsoDate().slice(0, 7)}`,
              startDate: todayIsoDate(),
              endDate: '',
              productCode: r.productCode,
              barcode: r.barcode,
              productName: r.productName,
              unit: r.unit,
              expiryDate: r.expiryDate,
              proposedQty: r.quantity,
              actualQty: r.quantity,
              discountPercent: r.discountPercent,
              sellingPrice: r.sellingPrice,
              promoPrice: r.promoPrice,
              notes: r.notes,
              isParallelPromo: r.isParallelPromo,
              status: r.status,
              memberUids: members,
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
        await batch.commit();
      }

      setUpdateImportPreview(null);
      setNotice({
        type: 'success',
        text: `Đã cập nhật ${toUpdate.length} mã hàng hiện tại${
          toAdd.length > 0 ? ` và thêm mới ${toAdd.length} mã hàng chưa có` : ''
        }.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'promotions');
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // Image Export Preview & PNG Download
  // ===========================================================================
  const handleOpenImagePreview = async (
    layoutFlag: PromoImageLayout = imageLayout,
    scopeFlag: 'all' | 'filtered' = imageScope
  ) => {
    setShowImageModal(true);
    setGeneratingImage(true);
    try {
      const sourceRows =
        scopeFlag === 'filtered' ? filteredRows : sortRows(enrichedRows);
      const exportRows = sourceRows.map((row) => ({
        stt: row.stt,
        assigneeName: row.assigneeName,
        productCode: row.item.productCode,
        barcode: row.barcode,
        productName: row.productName,
        unit: row.unit,
        expiryDate: row.expiryDate,
        daysRemaining: row.daysRemaining,
        quantity: row.quantity,
        discountPercent: row.item.discountPercent,
        sellingPrice: row.sellingPrice,
        promoPrice: row.promoPrice,
        status: row.normalizedStatus,
        isParallelPromo: row.isParallelPromo,
      }));
      const dataUrl = await renderPromotionsImageDataUrl({
        rows: exportRows,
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
            : 'Không thể tạo hình ảnh Chương trình khuyến mãi.',
      });
    } finally {
      setGeneratingImage(false);
    }
  };

  const canMobileShare = useMemo(() => canShareImageFiles(), []);

  const getPromotionsImageFilename = () =>
    `chuong-trinh-khuyen-mai-${todayIsoDate()}${
      imageLayout === 'mobile' ? '-dien-thoai' : ''
    }`;

  const handleDownloadPromotionsImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await downloadImageFile(
      imagePreviewUrl,
      getPromotionsImageFilename()
    );
    if (!res.ok && res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleSharePromotionsImage = async () => {
    if (!imagePreviewUrl) return;
    const res = await shareImageFile(
      imagePreviewUrl,
      getPromotionsImageFilename(),
      'Chương trình khuyến mãi'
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
        scopeFlag === 'filtered' ? filteredRows : sortRows(enrichedRows);
      const sortSummary =
        sortOrder === 'expiry_desc'
          ? 'HSD xa → gần'
          : sortOrder === 'manual_stt'
            ? 'Theo STT đã nhập'
            : 'HSD gần → xa';

      const totalQty = sourceRows.reduce((s, r) => s + (r.quantity || 0), 0);
      const parallelCount = sourceRows.filter((r) => r.isParallelPromo).length;

      const res = await renderTablePdfDocument({
        title: 'DANH SÁCH CHƯƠNG TRÌNH KHUYẾN MÃI',
        subtitle: `${
          scopeFlag === 'filtered' && activeFilterCount > 0
            ? 'Theo bộ lọc đang chọn'
            : 'Toàn bộ danh sách khuyến mãi'
        } · Thứ tự: ${sortSummary} · Tổng ${sourceRows.length} mã hàng`,
        orientation: orientFlag,
        summaryChips: [
          { label: 'Tổng mã hàng', value: `${sourceRows.length}` },
          {
            label: 'Tổng SL',
            value: new Intl.NumberFormat('vi-VN').format(totalQty),
          },
          { label: 'KM song song (B)', value: `${parallelCount}` },
        ],
        columns: [
          { label: 'STT', weight: 4, align: 'center', mono: true },
          { label: 'PT', weight: 6, align: 'left' },
          { label: 'Mã hàng', weight: 8, align: 'left', mono: true },
          { label: 'Mã vạch', weight: 9, align: 'left', mono: true },
          { label: 'Tên hàng', weight: 22, align: 'left' },
          { label: 'ĐVT', weight: 5, align: 'center' },
          { label: 'HSD', weight: 9, align: 'left', mono: true },
          { label: 'SL', weight: 5, align: 'right', mono: true },
          { label: 'Tỷ lệ KM', weight: 7, align: 'right', mono: true },
          { label: 'Giá bán', weight: 8, align: 'right', mono: true },
          { label: 'Giá KM', weight: 8, align: 'right', mono: true },
          { label: 'Trạng thái', weight: 9, align: 'center' },
        ],
        rows: sourceRows.map((row) => {
          const isCompleted = row.normalizedStatus === 'completed';
          const hsdHint =
            row.expiryDate && row.daysRemaining !== null
              ? row.daysRemaining < 0
                ? `Quá ${Math.abs(row.daysRemaining)} ngày`
                : `Còn ${row.daysRemaining} ngày`
              : '';
          const hsdTone =
            row.daysRemaining !== null && row.daysRemaining < 0
              ? 'rose'
              : row.daysRemaining !== null && row.daysRemaining <= 45
                ? 'amber'
                : 'muted';

          return {
            rowTint: 'none',
            cells: [
              { text: String(row.stt), bold: true, tone: 'muted' },
              { text: row.assigneeName || '—', bold: true },
              { text: row.item.productCode, bold: true },
              { text: row.barcode || '—', tone: 'muted' },
              {
                text: row.productName,
                bold: true,
                inlineTag: row.isParallelPromo
                  ? { label: 'B', tone: 'indigo' }
                  : undefined,
              },
              { text: row.unit || '—' },
              {
                text: row.expiryDate ? formatVnDate(row.expiryDate) : '—',
                bold: Boolean(row.expiryDate),
                subText: hsdHint,
                subTextTone: hsdTone,
              },
              {
                text: new Intl.NumberFormat('vi-VN').format(row.quantity),
                bold: true,
              },
              {
                badge: {
                  label: `-${row.item.discountPercent}%`,
                  tone: 'amber',
                },
              },
              {
                text: formatCurrencyVnd(row.sellingPrice),
                tone: 'muted',
                strikethrough: true,
              },
              {
                text: formatCurrencyVnd(row.promoPrice),
                bold: true,
                tone: 'sky',
              },
              {
                badge: {
                  label: isCompleted ? 'Đã hoàn thành' : 'Đang chạy',
                  tone: isCompleted ? 'emerald' : 'sky',
                },
              },
            ],
          };
        }),
        footerNote:
          'Giá KM = Giá bán × (1 − Tỷ lệ KM / 100) · Ký hiệu B = Chương trình khuyến mãi song song',
        emptyMessage: 'Không có sản phẩm khuyến mãi nào phù hợp để in.',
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
            : 'Không thể tạo file PDF Chương trình khuyến mãi.',
      });
    } finally {
      setGeneratingPdf(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Top Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
            <span>Form mẫu Excel</span>
          </button>

          {canEdit && (
            <>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap">
                <Upload className="h-3.5 w-3.5" />
                <span>Cập nhật CTKM</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleUpdatePromoFileSelected}
                  className="hidden"
                  disabled={saving}
                />
              </label>

              <button
                type="button"
                disabled={saving}
                onClick={handleSyncFromWarehouse}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                title="Đồng bộ Giá bán, Mã vạch, Tên hàng, ĐVT từ Kho dữ liệu Danh mục hàng"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Đồng bộ Giá bán</span>
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 sm:inline-flex">
            <Database className="h-3.5 w-3.5 text-sky-600" />
            <span>
              Kho DL: <strong>{data.catalogProducts.length}</strong> mã hàng
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              const nextScope = activeFilterCount > 0 ? 'filtered' : 'all';
              setImageScope(nextScope);
              void handleOpenImagePreview(imageLayout, nextScope);
            }}
            disabled={enrichedRows.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200/80 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            <span>Xuất ảnh CTKM</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const nextScope = activeFilterCount > 0 ? 'filtered' : 'all';
              setPdfScope(nextScope);
              void handleOpenPdfPreview(pdfOrientation, nextScope);
            }}
            disabled={enrichedRows.length === 0}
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

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs sm:text-sm ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <div className="flex items-start gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 text-slate-500 hover:bg-white/60"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main Card: Collapsible Filter Bar + Responsive Editable Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        {/* Compact Collapsible Filter Header */}
        <div className="border-b border-slate-200/80 bg-slate-50/50 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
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

              {parallelPromoCount > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setFilterParallel((prev) =>
                      prev === 'parallel' ? 'all' : 'parallel'
                    )
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    filterParallel === 'parallel'
                      ? 'border-indigo-400 bg-indigo-100 text-indigo-950 shadow-xs'
                      : 'border-indigo-200 bg-indigo-50/80 text-indigo-800 hover:bg-indigo-100/80'
                  }`}
                  title="Lọc nhanh các sản phẩm tham gia Chương trình khuyến mãi song song"
                >
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-indigo-600 px-1 text-xs font-bold leading-none text-white">
                    B
                  </span>
                  <span>KM song song: {parallelPromoCount}</span>
                </button>
              )}

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="text-xs font-medium text-rose-600 hover:underline"
                >
                  Xoá lọc
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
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
                <option value="expiry_asc">HSD: Gần → xa (Mặc định)</option>
                <option value="expiry_desc">HSD: Xa → gần</option>
                <option value="manual_stt">Theo STT đã nhập</option>
              </select>

              <div className="text-xs text-slate-500">
                Hiển thị <strong className="text-slate-800">{filteredRows.length}</strong> /{' '}
                {enrichedRows.length} mã khuyến mãi
              </div>
            </div>
          </div>

          {filtersOpen && (
            <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-slate-200/70 pt-3 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  PT
                </label>
                <select
                  value={filterAssignee}
                  onChange={(e) => setFilterAssignee(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                >
                  <option value="all">Tất cả PT</option>
                  {assigneeFilterOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  KM song song (B)
                </label>
                <select
                  value={filterParallel}
                  onChange={(e) =>
                    setFilterParallel(e.target.value as 'all' | 'parallel' | 'normal')
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                >
                  <option value="all">Tất cả</option>
                  <option value="parallel">
                    Có CTKM song song — B ({parallelPromoCount})
                  </option>
                  <option value="normal">
                    Không song song ({enrichedRows.length - parallelPromoCount})
                  </option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Trạng thái
                </label>
                <select
                  value={filterStatus}
                  onChange={(e) =>
                    setFilterStatus(e.target.value as 'all' | SimplePromoStatus)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
                >
                  <option value="all">Tất cả trạng thái</option>
                  <option value="active">Đang chạy</option>
                  <option value="completed">Đã hoàn thành</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Mã hàng
                </label>
                <input
                  type="search"
                  value={filterCode}
                  onChange={(e) => setFilterCode(e.target.value)}
                  placeholder="Lọc theo Mã hàng..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-sky-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Mã vạch
                </label>
                <input
                  type="search"
                  value={filterBarcode}
                  onChange={(e) => setFilterBarcode(e.target.value)}
                  placeholder="Lọc theo Mã vạch..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-sky-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  Tên hàng
                </label>
                <input
                  type="search"
                  value={filterName}
                  onChange={(e) => setFilterName(e.target.value)}
                  placeholder="Lọc theo Tên hàng..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-sky-600 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {/* Autocomplete Datalist for Catalog Mã hàng */}
        <datalist id="promo-catalog-codes">
          {data.catalogProducts.map((p) => (
            <option key={p.id} value={p.productCode}>
              {p.productName} · {formatCurrencyVnd(p.sellingPrice)}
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
                  Thêm mã khuyến mãi mới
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
                    PT
                  </label>
                  <select
                    value={newDraft.assigneeName}
                    onChange={(e) => {
                      const short = e.target.value;
                      const hit = staffMap.options.find((o) => o.shortName === short);
                      setNewDraft((d) => ({
                        ...d,
                        assigneeName: short,
                        assigneeUid: hit?.uid || '',
                      }));
                    }}
                    className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="">-- Chọn nhân sự --</option>
                    {staffMap.options.map((o) => (
                      <option key={o.uid} value={o.shortName} title={o.fullName}>
                        {o.shortName} ({o.fullName})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Mã hàng <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    list="promo-catalog-codes"
                    maxLength={64}
                    value={newDraft.productCode}
                    onChange={(e) =>
                      setNewDraft((d) => applyCatalogLookup(d, e.target.value))
                    }
                    placeholder="Nhập Mã hàng..."
                    className="w-full rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold"
                  />
                </div>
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
                  placeholder="Tự động từ Mã hàng..."
                  className="w-full rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    ĐVT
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
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    HSD (Hạn sử dụng)
                  </label>
                  <input
                    type="date"
                    value={newDraft.expiryDate}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, expiryDate: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Số lượng
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={newDraft.quantity}
                    onChange={(e) =>
                      setNewDraft((d) => ({ ...d, quantity: Number(e.target.value) }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Tỷ lệ KM (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    value={newDraft.discountPercent}
                    onChange={(e) =>
                      setNewDraft((d) =>
                        applyDiscountChange(d, d.sellingPrice, Number(e.target.value))
                      )
                    }
                    className="w-full rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Giá bán (Kho DL)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={newDraft.sellingPrice}
                    onChange={(e) =>
                      setNewDraft((d) =>
                        applyDiscountChange(d, Number(e.target.value), d.discountPercent)
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Giá KM (tự tính)
                  </label>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 font-mono text-xs font-bold text-emerald-800">
                    {formatCurrencyVnd(newDraft.promoPrice)}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Trạng thái
                  </label>
                  <select
                    value={newDraft.status}
                    onChange={(e) =>
                      setNewDraft((d) => ({
                        ...d,
                        status: e.target.value as SimplePromoStatus,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    {PROMO_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/60 px-2.5 py-2 text-xs font-medium text-indigo-950 select-none">
                  <input
                    type="checkbox"
                    checked={newDraft.isParallelPromo}
                    onChange={(e) =>
                      setNewDraft((d) => ({
                        ...d,
                        isParallelPromo: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-indigo-300 accent-indigo-600"
                  />
                  <span>Chương trình khuyến mãi song song</span>
                  <span className="ml-auto inline-flex h-5 min-w-[20px] items-center justify-center rounded bg-indigo-600 px-1.5 text-xs font-bold leading-none text-white">
                    B
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-700 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Lưu dòng khuyến mãi</span>
              </button>
            </form>
          )}

          {filteredRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Chưa có sản phẩm nào trong chương trình khuyến mãi.
            </div>
          ) : (
            filteredRows.map((row) => {
              const isEditing = editingId === row.item.id && editDraft !== null;

              if (isEditing && editDraft) {
                return (
                  <div key={row.item.id} className="space-y-3 bg-amber-50/45 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-900">
                        Sửa dòng #{editDraft.stt}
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
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          STT
                        </label>
                        <input
                          type="number"
                          value={editDraft.stt}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, stt: Number(e.target.value) } : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          PT
                        </label>
                        <select
                          value={editDraft.assigneeName}
                          onChange={(e) => {
                            const short = e.target.value;
                            const hit = staffMap.options.find((o) => o.shortName === short);
                            setEditDraft((d) =>
                              d
                                ? {
                                    ...d,
                                    assigneeName: short,
                                    assigneeUid: hit?.uid || '',
                                  }
                                : d
                            );
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                        >
                          <option value="">-- Chọn --</option>
                          {editDraft.assigneeName &&
                            !staffMap.options.some(
                              (o) => o.shortName === editDraft.assigneeName
                            ) && (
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

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Mã hàng
                        </label>
                        <input
                          type="text"
                          list="promo-catalog-codes"
                          value={editDraft.productCode}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? applyCatalogLookup(d, e.target.value) : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs font-semibold"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Mã vạch
                        </label>
                        <input
                          type="text"
                          value={editDraft.barcode}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, barcode: e.target.value } : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700">
                        Tên hàng
                      </label>
                      <input
                        type="text"
                        value={editDraft.productName}
                        onChange={(e) =>
                          setEditDraft((d) =>
                            d ? { ...d, productName: e.target.value } : d
                          )
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          ĐVT
                        </label>
                        <input
                          type="text"
                          value={editDraft.unit}
                          onChange={(e) =>
                            setEditDraft((d) => (d ? { ...d, unit: e.target.value } : d))
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          HSD (Hạn sử dụng)
                        </label>
                        <input
                          type="date"
                          value={editDraft.expiryDate}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, expiryDate: e.target.value } : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Số lượng
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={editDraft.quantity}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, quantity: Number(e.target.value) } : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Tỷ lệ KM (%)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.1"
                          value={editDraft.discountPercent}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d
                                ? applyDiscountChange(
                                    d,
                                    d.sellingPrice,
                                    Number(e.target.value)
                                  )
                                : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs font-semibold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Giá bán
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={editDraft.sellingPrice}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d
                                ? applyDiscountChange(
                                    d,
                                    Number(e.target.value),
                                    d.discountPercent
                                  )
                                : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Giá KM
                        </label>
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-1.5 font-mono text-xs font-bold text-emerald-800">
                          {formatCurrencyVnd(editDraft.promoPrice)}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          Trạng thái
                        </label>
                        <select
                          value={editDraft.status}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d
                                ? { ...d, status: e.target.value as SimplePromoStatus }
                                : d
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold text-slate-800"
                        >
                          {PROMO_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/60 px-2.5 py-2 text-xs font-medium text-indigo-950 select-none">
                        <input
                          type="checkbox"
                          checked={editDraft.isParallelPromo}
                          onChange={(e) =>
                            setEditDraft((d) =>
                              d ? { ...d, isParallelPromo: e.target.checked } : d
                            )
                          }
                          className="h-4 w-4 rounded border-indigo-300 accent-indigo-600"
                        />
                        <span>Chương trình khuyến mãi song song</span>
                        <span className="ml-auto inline-flex h-5 min-w-[20px] items-center justify-center rounded bg-indigo-600 px-1.5 text-xs font-bold leading-none text-white">
                          B
                        </span>
                      </label>
                    </div>
                  </div>
                );
              }

              const canEditRow =
                canManage || (canEdit && row.normalizedStatus !== 'completed');

              return (
                <div key={row.item.id} className="space-y-2.5 p-3.5 transition-colors">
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
                        {row.assigneeName && (
                          <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                            <User className="h-3 w-3 text-slate-500" />
                            <span>{row.assigneeName}</span>
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-semibold text-slate-900 break-words">
                        <span>{row.productName}</span>
                        {row.isParallelPromo && (
                          <span
                            className="ml-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded bg-indigo-600 px-1.5 align-middle text-xs font-bold leading-none text-white"
                            title="Chương trình khuyến mãi song song"
                          >
                            B
                          </span>
                        )}
                      </div>
                    </div>

                    {canEditRow && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startInlineEdit(row)}
                          className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                          title="Sửa"
                        >
                          <Edit3 className="h-4 w-4" />
                        </button>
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

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-slate-200/70 bg-slate-50/60 p-2.5 text-xs">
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
                        HSD (Hạn sử dụng)
                      </span>
                      {row.expiryDate ? (
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span className="font-mono font-semibold text-slate-800">
                            {formatVnDate(row.expiryDate)}
                          </span>
                          {row.daysRemaining !== null && (
                            <span
                              className={`text-xs font-semibold ${
                                row.daysRemaining < 0
                                  ? 'text-rose-600'
                                  : row.daysRemaining <= 45
                                    ? 'text-amber-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {row.daysRemaining < 0
                                ? `(Quá ${Math.abs(row.daysRemaining)}d)`
                                : `(Còn ${row.daysRemaining}d)`}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Số lượng
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {row.quantity}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Giá bán
                      </span>
                      <span className="font-mono text-slate-500 line-through">
                        {formatCurrencyVnd(row.sellingPrice)}
                      </span>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold uppercase text-slate-400">
                        Tỷ lệ KM (%)
                      </span>
                      <span className="inline-flex items-center gap-0.5 font-mono font-bold text-amber-700">
                        -{row.item.discountPercent}%
                      </span>
                    </div>

                    <div className="col-span-2 flex items-center justify-between rounded bg-emerald-50/80 px-2 py-1.5">
                      <span className="text-xs font-semibold text-emerald-800">
                        Giá KM
                      </span>
                      <span className="font-mono text-sm font-bold text-emerald-700">
                        {formatCurrencyVnd(row.promoPrice)}
                      </span>
                    </div>

                    <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
                      <span className="text-xs font-semibold uppercase text-slate-500">
                        Trạng thái
                      </span>
                      {canEditRow ? (
                        <select
                          value={row.normalizedStatus}
                          disabled={saving}
                          onChange={(e) =>
                            void handleQuickStatusChange(
                              row.item,
                              e.target.value as SimplePromoStatus
                            )
                          }
                          className={`rounded-md border px-2 py-1 text-xs font-semibold focus:outline-none ${
                            row.normalizedStatus === 'completed'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-sky-200 bg-sky-50 text-sky-800'
                          }`}
                        >
                          {PROMO_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${
                            row.normalizedStatus === 'completed'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-sky-200 bg-sky-50 text-sky-800'
                          }`}
                        >
                          {row.normalizedStatus === 'completed'
                            ? 'Đã hoàn thành'
                            : 'Đang chạy'}
                        </span>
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
                <th className="w-[84px] max-w-[88px] px-1.5 py-2.5">PT</th>
                <th className="px-2 py-2.5">Mã hàng</th>
                <th className="px-2 py-2.5">Mã vạch</th>
                <th className="px-2 py-2.5">Tên hàng</th>
                <th className="px-2 py-2.5">ĐVT</th>
                <th className="px-2 py-2.5">HSD</th>
                <th className="px-2 py-2.5 text-right">Số lượng</th>
                <th className="px-2 py-2.5 text-right">Tỷ lệ KM (%)</th>
                <th className="px-2 py-2.5 text-right">Giá bán</th>
                <th className="px-2 py-2.5 text-right">Giá KM</th>
                <th className="w-[144px] px-2 py-2.5">Trạng thái</th>
                {(canEdit || canManage) && (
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
                  <td className="w-[84px] max-w-[88px] px-1 py-2">
                    <select
                      value={newDraft.assigneeName}
                      aria-label="PT"
                      onChange={(e) => {
                        const short = e.target.value;
                        const hit = staffMap.options.find((o) => o.shortName === short);
                        setNewDraft((d) => ({
                          ...d,
                          assigneeName: short,
                          assigneeUid: hit?.uid || '',
                        }));
                      }}
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1 py-1 text-xs focus:border-sky-600 focus:outline-none"
                    >
                      <option value="">--</option>
                      {staffMap.options.map((o) => (
                        <option key={o.uid} value={o.shortName} title={o.fullName}>
                          {o.shortName}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-1.5 py-2 max-w-[105px]">
                    <input
                      type="text"
                      list="promo-catalog-codes"
                      maxLength={64}
                      value={newDraft.productCode}
                      onChange={(e) =>
                        setNewDraft((d) => applyCatalogLookup(d, e.target.value))
                      }
                      placeholder="Mã hàng..."
                      className="w-full min-w-0 rounded border border-sky-300 bg-white px-1.5 py-1 font-mono text-xs font-semibold focus:border-sky-600 focus:outline-none"
                    />
                    {catalogByCode.has(normalizeKey(newDraft.productCode)) && (
                      <span className="mt-1 inline-block text-xs font-medium text-emerald-700">
                        ✓ Kho DL
                      </span>
                    )}
                  </td>
                  <td className="px-1.5 py-2 max-w-[110px]">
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
                  <td className="px-1.5 py-2 max-w-[200px]">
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
                    <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700 select-none">
                      <input
                        type="checkbox"
                        checked={newDraft.isParallelPromo}
                        onChange={(e) =>
                          setNewDraft((d) => ({
                            ...d,
                            isParallelPromo: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 rounded border-indigo-300 accent-indigo-600"
                      />
                      <span>KM song song</span>
                      <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-indigo-600 px-1 text-xs font-bold leading-none text-white">
                        B
                      </span>
                    </label>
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
                      value={newDraft.expiryDate}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, expiryDate: e.target.value }))
                      }
                      aria-label="Hạn sử dụng"
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-20">
                    <input
                      type="number"
                      min={0}
                      value={newDraft.quantity}
                      onChange={(e) =>
                        setNewDraft((d) => ({ ...d, quantity: Number(e.target.value) }))
                      }
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 text-right font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-20">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.1"
                      value={newDraft.discountPercent}
                      onChange={(e) =>
                        setNewDraft((d) =>
                          applyDiscountChange(d, d.sellingPrice, Number(e.target.value))
                        )
                      }
                      className="w-full min-w-0 rounded border border-sky-300 bg-white px-1.5 py-1 text-right font-mono text-xs font-semibold focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-24">
                    <input
                      type="number"
                      min={0}
                      value={newDraft.sellingPrice}
                      onChange={(e) =>
                        setNewDraft((d) =>
                          applyDiscountChange(d, Number(e.target.value), d.discountPercent)
                        )
                      }
                      className="w-full min-w-0 rounded border border-slate-200 bg-white px-1.5 py-1 text-right font-mono text-xs focus:border-sky-600 focus:outline-none"
                    />
                  </td>
                  <td className="px-1.5 py-2 w-24 text-right font-mono text-xs font-bold text-emerald-700">
                    {formatCurrencyVnd(newDraft.promoPrice)}
                  </td>
                  <td className="w-[144px] px-1.5 py-2">
                    <select
                      value={newDraft.status}
                      aria-label="Trạng thái"
                      onChange={(e) =>
                        setNewDraft((d) => ({
                          ...d,
                          status: e.target.value as SimplePromoStatus,
                        }))
                      }
                      className="w-full min-w-0 rounded border border-sky-200 bg-white px-1.5 py-1 text-xs font-semibold text-slate-800 focus:border-sky-600 focus:outline-none"
                    >
                      {PROMO_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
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
                    colSpan={canEdit || canManage ? 13 : 12}
                    className="px-4 py-10 text-center text-sm text-slate-500"
                  >
                    Chưa có sản phẩm nào trong chương trình khuyến mãi. Hãy nhập trực tiếp ở dòng trên hoặc tải file Excel theo Form mẫu hệ thống.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => {
                  const isEditing = editingId === row.item.id && editDraft !== null;

                  if (isEditing && editDraft) {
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
                        <td className="w-[84px] max-w-[88px] px-1 py-2">
                          <select
                            value={editDraft.assigneeName}
                            aria-label="PT"
                            onChange={(e) => {
                              const short = e.target.value;
                              const hit = staffMap.options.find(
                                (o) => o.shortName === short
                              );
                              setEditDraft((d) =>
                                d
                                  ? {
                                      ...d,
                                      assigneeName: short,
                                      assigneeUid: hit?.uid || '',
                                    }
                                  : d
                              );
                            }}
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
                        <td className="px-1.5 py-2 max-w-[105px]">
                          <input
                            type="text"
                            list="promo-catalog-codes"
                            maxLength={64}
                            value={editDraft.productCode}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? applyCatalogLookup(d, e.target.value) : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-xs font-semibold"
                          />
                        </td>
                        <td className="px-1.5 py-2 max-w-[110px]">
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
                        <td className="px-1.5 py-2 max-w-[200px]">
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
                          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700 select-none">
                            <input
                              type="checkbox"
                              checked={editDraft.isParallelPromo}
                              onChange={(e) =>
                                setEditDraft((d) =>
                                  d ? { ...d, isParallelPromo: e.target.checked } : d
                                )
                              }
                              className="h-3.5 w-3.5 rounded border-indigo-300 accent-indigo-600"
                            />
                            <span>KM song song</span>
                            <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-indigo-600 px-1 text-xs font-bold leading-none text-white">
                              B
                            </span>
                          </label>
                        </td>
                        <td className="px-1.5 py-2 w-16">
                          <input
                            type="text"
                            maxLength={40}
                            value={editDraft.unit}
                            onChange={(e) =>
                              setEditDraft((d) => (d ? { ...d, unit: e.target.value } : d))
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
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
                            aria-label="Hạn sử dụng"
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1 py-1 font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-20">
                          <input
                            type="number"
                            min={0}
                            value={editDraft.quantity}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d ? { ...d, quantity: Number(e.target.value) } : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-20">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.1"
                            value={editDraft.discountPercent}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d
                                  ? applyDiscountChange(
                                      d,
                                      d.sellingPrice,
                                      Number(e.target.value)
                                    )
                                  : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-mono text-xs font-semibold"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-24">
                          <input
                            type="number"
                            min={0}
                            value={editDraft.sellingPrice}
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d
                                  ? applyDiscountChange(
                                      d,
                                      Number(e.target.value),
                                      d.discountPercent
                                    )
                                  : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-mono text-xs"
                          />
                        </td>
                        <td className="px-1.5 py-2 w-24 text-right font-mono text-xs font-bold text-emerald-700">
                          {formatCurrencyVnd(editDraft.promoPrice)}
                        </td>
                        <td className="w-[144px] px-1.5 py-2">
                          <select
                            value={editDraft.status}
                            aria-label="Trạng thái"
                            onChange={(e) =>
                              setEditDraft((d) =>
                                d
                                  ? { ...d, status: e.target.value as SimplePromoStatus }
                                  : d
                              )
                            }
                            className="w-full min-w-0 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold text-slate-800"
                          >
                            {PROMO_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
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
                              title="Lưu"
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

                  const canEditRow =
                    canManage || (canEdit && row.normalizedStatus !== 'completed');

                  return (
                    <tr
                      key={row.item.id}
                      className="group align-top transition-colors hover:bg-slate-50/70"
                    >
                      <td className="px-2 py-2.5 text-center font-mono text-xs text-slate-500">
                        {row.stt}
                      </td>
                      <td
                        className="w-[84px] max-w-[88px] px-1.5 py-2.5 text-xs font-medium text-slate-800 break-words whitespace-normal"
                        title={row.assigneeName || undefined}
                      >
                        {row.assigneeName || '—'}
                      </td>
                      <td className="px-2 py-2.5 max-w-[105px] break-all whitespace-normal">
                        <div className="font-mono text-xs font-semibold text-slate-900">
                          {row.item.productCode}
                        </div>
                        {row.isCatalogLinked && (
                          <span className="mt-0.5 inline-block text-xs font-medium text-emerald-700">
                            Kho DL
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2.5 max-w-[110px] font-mono text-xs text-slate-600 break-all whitespace-normal">
                        {row.barcode || '—'}
                      </td>
                      <td className="px-2 py-2.5 max-w-[220px] font-medium text-slate-900 break-words whitespace-normal leading-snug">
                        <span>{row.productName}</span>
                        {row.isParallelPromo ? (
                          canEditRow ? (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleToggleParallelPromo(row.item)}
                              title="Chương trình khuyến mãi song song (bấm để bỏ chọn)"
                              className="ml-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded bg-indigo-600 px-1.5 align-middle text-xs font-bold leading-none text-white transition-colors hover:bg-indigo-700"
                            >
                              B
                            </button>
                          ) : (
                            <span
                              className="ml-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded bg-indigo-600 px-1.5 align-middle text-xs font-bold leading-none text-white"
                              title="Chương trình khuyến mãi song song"
                            >
                              B
                            </span>
                          )
                        ) : (
                          canEditRow && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleToggleParallelPromo(row.item)}
                              title="Tích chọn Chương trình khuyến mãi song song (B)"
                              className="ml-1.5 inline-flex h-5 items-center justify-center rounded border border-dashed border-indigo-300 bg-indigo-50/70 px-1 align-middle text-xs font-semibold leading-none text-indigo-700 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-indigo-100"
                            >
                              +B
                            </button>
                          )
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-xs text-slate-700 break-words whitespace-normal">
                        {row.unit || '—'}
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap">
                        {row.expiryDate ? (
                          <div>
                            <div className="font-mono text-xs font-medium text-slate-800">
                              {formatVnDate(row.expiryDate)}
                            </div>
                            {row.daysRemaining !== null && (
                              <div
                                className={`text-xs font-medium ${
                                  row.daysRemaining < 0
                                    ? 'text-rose-600'
                                    : row.daysRemaining <= 45
                                      ? 'text-amber-700'
                                      : 'text-slate-400'
                                }`}
                              >
                                {row.daysRemaining < 0
                                  ? `Quá ${Math.abs(row.daysRemaining)} ngày`
                                  : `Còn ${row.daysRemaining} ngày`}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-slate-800">
                        {row.quantity}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-amber-700">
                        {row.item.discountPercent}%
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs tabular-nums text-slate-500 line-through whitespace-nowrap">
                        {formatCurrencyVnd(row.sellingPrice)}
                      </td>
                      <td className="px-2 py-2.5 text-right font-mono text-xs font-bold tabular-nums text-sky-700 whitespace-nowrap">
                        {formatCurrencyVnd(row.promoPrice)}
                      </td>
                      <td className="w-[144px] px-2 py-2">
                        {canEditRow ? (
                          <select
                            value={row.normalizedStatus}
                            disabled={saving}
                            aria-label={`Trạng thái dòng ${row.stt}`}
                            onChange={(e) =>
                              void handleQuickStatusChange(
                                row.item,
                                e.target.value as SimplePromoStatus
                              )
                            }
                            className={`w-full rounded border px-1.5 py-1 text-xs font-semibold focus:outline-none ${
                              row.normalizedStatus === 'completed'
                                ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800'
                                : 'border-sky-200 bg-sky-50/90 text-sky-800'
                            }`}
                          >
                            {PROMO_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span
                            className={`inline-flex w-full items-center justify-center rounded border px-2 py-1 text-xs font-semibold ${
                              row.normalizedStatus === 'completed'
                                ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800'
                                : 'border-sky-200 bg-sky-50/90 text-sky-800'
                            }`}
                          >
                            {row.normalizedStatus === 'completed'
                              ? 'Đã hoàn thành'
                              : 'Đang chạy'}
                          </span>
                        )}
                      </td>
                      {(canEdit || canManage) && (
                        <td className="px-2 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-0.5">
                            {canEditRow && (
                              <button
                                type="button"
                                onClick={() => startInlineEdit(row)}
                                className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                title="Sửa"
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
      {/* MODAL: XEM TRƯỚC CẬP NHẬT CTKM (ĐỐI CHIẾU + TỰ THÊM MÃ MỚI)          */}
      {/* ===================================================================== */}
      {updateImportPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Kết quả đối chiếu Cập nhật CTKM (theo Mã hàng)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  File: <span className="font-medium text-slate-700">{updateImportPreview.fileName}</span> ·{' '}
                  {updateImportPreview.totalRows} dòng đọc được
                  {updateImportPreview.invalidCount > 0 &&
                    ` (${updateImportPreview.invalidCount} dòng thiếu Mã hàng/Tên hàng đã bỏ qua)`}
                  {updateImportPreview.lockedCompletedCount > 0 &&
                    ` · ${updateImportPreview.lockedCompletedCount} dòng đã kết thúc không thay đổi`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUpdateImportPreview(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                  <p className="text-xs font-medium text-amber-800">Khớp Mã hàng · Cần cập nhật</p>
                  <p className="mt-1 text-2xl font-bold text-amber-950">
                    {updateImportPreview.changedMatches.length}
                  </p>
                  <p className="mt-0.5 text-xs text-amber-800">
                    Cập nhật Tỷ lệ KM, Giá KM &amp; thông tin mới
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-xs font-medium text-slate-600">Giữ nguyên (Không đổi)</p>
                  <p className="mt-1 text-2xl font-bold text-slate-800">
                    {updateImportPreview.unchangedCount}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">Đã khớp hoàn toàn với hệ thống</p>
                </div>

                <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
                  <p className="text-xs font-medium text-sky-800">Mã hàng mới chưa có trong bảng</p>
                  <p className="mt-1 text-2xl font-bold text-sky-950">
                    {updateImportPreview.unmatchedRows.length}
                  </p>
                  <p className="mt-0.5 text-xs text-sky-700">
                    Tự động thêm mới vào Chương trình khuyến mãi
                  </p>
                </div>
              </div>

              {updateImportPreview.unmatchedRows.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-sky-200 bg-sky-50/50 px-3.5 py-2.5 text-xs font-medium text-sky-900">
                  <input
                    type="checkbox"
                    checked={includeUnmatchedInUpdate}
                    onChange={(e) => setIncludeUnmatchedInUpdate(e.target.checked)}
                    className="h-4 w-4 rounded border-sky-300 text-sky-700"
                  />
                  <span>
                    Tự động thêm mới {updateImportPreview.unmatchedRows.length} mã hàng chưa có trong bảng Chương trình khuyến mãi hiện tại
                  </span>
                </label>
              )}

              {updateImportPreview.changedMatches.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-900">
                    1. Bảng đối chiếu cập nhật mã hiện có ({updateImportPreview.changedMatches.length})
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-xl border border-amber-200">
                    <table className="min-w-full divide-y divide-amber-100 text-left text-xs">
                      <thead className="sticky top-0 bg-amber-50 text-amber-900">
                        <tr>
                          <th className="px-3 py-2">Mã hàng</th>
                          <th className="px-3 py-2">Tên hàng</th>
                          <th className="px-3 py-2">HSD</th>
                          <th className="px-3 py-2 text-right">Giá bán</th>
                          <th className="px-3 py-2 text-right">Tỷ lệ KM cũ</th>
                          <th className="px-1 py-2" />
                          <th className="px-3 py-2 text-right">Tỷ lệ KM mới</th>
                          <th className="px-3 py-2 text-right">Giá KM mới</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-amber-100/70 bg-white">
                        {updateImportPreview.changedMatches.slice(0, 150).map((m) => (
                          <tr key={m.existing.id}>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {m.existing.productCode}
                            </td>
                            <td className="px-3 py-2 text-slate-700">
                              <span>{m.existing.productName}</span>
                              {m.nextIsParallelPromo && (
                                <span className="ml-1.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-indigo-600 px-1 text-xs font-bold leading-none text-white">
                                  B
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {m.nextExpiryDate ? formatVnDate(m.nextExpiryDate) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-slate-600">
                              {formatCurrencyVnd(m.sellingPrice)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-slate-500">
                              {m.oldDiscountPercent}%
                            </td>
                            <td className="px-1 py-2 text-center text-amber-600">
                              <ArrowRight className="inline h-3.5 w-3.5" />
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-amber-800">
                              {m.newDiscountPercent}%
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-sky-700">
                              {formatCurrencyVnd(m.newPromoPrice)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {updateImportPreview.unmatchedRows.length > 0 && includeUnmatchedInUpdate && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-sky-900">
                    2. Mã hàng mới sẽ thêm vào bảng ({updateImportPreview.unmatchedRows.length})
                  </h3>
                  <div className="max-h-64 overflow-y-auto rounded-xl border border-sky-200">
                    <table className="min-w-full divide-y divide-sky-100 text-left text-xs">
                      <thead className="sticky top-0 bg-sky-50 text-sky-900">
                        <tr>
                          <th className="px-3 py-2">STT</th>
                          <th className="px-3 py-2">PT</th>
                          <th className="px-3 py-2">Mã hàng</th>
                          <th className="px-3 py-2">Tên hàng</th>
                          <th className="px-3 py-2">HSD</th>
                          <th className="px-3 py-2 text-right">SL</th>
                          <th className="px-3 py-2 text-right">Tỷ lệ KM</th>
                          <th className="px-3 py-2 text-right">Giá bán</th>
                          <th className="px-3 py-2 text-right">Giá KM</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-sky-100/70 bg-white">
                        {updateImportPreview.unmatchedRows.slice(0, 150).map((r, idx) => (
                          <tr key={`${r.productCode}-${idx}`}>
                            <td className="px-3 py-2 font-mono text-slate-500">{r.stt}</td>
                            <td className="px-3 py-2">{r.assigneeName || '—'}</td>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {r.productCode}
                            </td>
                            <td className="px-3 py-2">
                              <span>{r.productName}</span>
                              {r.isParallelPromo && (
                                <span className="ml-1.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded bg-indigo-600 px-1 text-xs font-bold leading-none text-white">
                                  B
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {r.expiryDate ? formatVnDate(r.expiryDate) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono">{r.quantity}</td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-amber-700">
                              {r.discountPercent}%
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-slate-500">
                              {formatCurrencyVnd(r.sellingPrice)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-sky-700">
                              {formatCurrencyVnd(r.promoPrice)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {updateImportPreview.changedMatches.length === 0 &&
                (!includeUnmatchedInUpdate || updateImportPreview.unmatchedRows.length === 0) && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600">
                    Không có thay đổi hoặc mã hàng mới nào cần áp dụng.
                  </div>
                )}
            </div>

            <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setUpdateImportPreview(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Đóng
              </button>
              {(updateImportPreview.changedMatches.length > 0 ||
                (includeUnmatchedInUpdate && updateImportPreview.unmatchedRows.length > 0)) && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleConfirmUpdatePromoImport}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  <Percent className="h-3.5 w-3.5" />
                  <span>
                    {saving
                      ? 'Đang cập nhật...'
                      : `Xác nhận cập nhật (${updateImportPreview.changedMatches.length} cập nhật · ${
                          includeUnmatchedInUpdate ? updateImportPreview.unmatchedRows.length : 0
                        } thêm mới)`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: XUẤT HÌNH ẢNH TOÀN BỘ CHƯƠNG TRÌNH KHUYẾN MÃI                 */}
      {/* ===================================================================== */}
      {showImageModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
              <div>
                <h3 className="text-base font-semibold tracking-tight text-slate-900">
                  Xuất hình ảnh tổng quan Chương trình khuyến mãi
                </h3>
                <p className="text-xs text-slate-500">
                  Chữ lớn rõ nét, hiển thị đầy đủ các cột, Trạng thái và ký hiệu B cho KM song song.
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
                      Toàn bộ ({enrichedRows.length})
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
                    onClick={() => void handleSharePromotionsImage()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span>Lưu / Chia sẻ</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={generatingImage || !imagePreviewUrl}
                  onClick={() => void handleDownloadPromotionsImage()}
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
                  Đang tạo hình ảnh Chương trình khuyến mãi...
                </div>
              ) : imagePreviewUrl ? (
                <div className="space-y-2.5">
                  <img
                    src={imagePreviewUrl}
                    alt="Hình ảnh tổng quan Chương trình khuyến mãi"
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
                  Không thể tạo hình ảnh Chương trình khuyến mãi.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MODAL: XUẤT FILE PDF ĐỂ IN ẤN — CHƯƠNG TRÌNH KHUYẾN MÃI              */}
      {/* ===================================================================== */}
      <PdfPreviewModal
        open={showPdfModal}
        title="Xuất file PDF in ấn — Chương trình khuyến mãi"
        subtitle="Dàn trang chuẩn khổ A4 theo thứ tự HSD đang chọn, đầy đủ ký hiệu B & Trạng thái."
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
        totalCount={enrichedRows.length}
        filteredCount={filteredRows.length}
        onChangeScope={(next) => {
          setPdfScope(next);
          void handleOpenPdfPreview(pdfOrientation, next);
        }}
        baseFilename={`chuong-trinh-khuyen-mai-${todayIsoDate()}`}
        onError={(msg) => setNotice({ type: 'error', text: msg })}
        onClose={() => setShowPdfModal(false)}
      />
    </div>
  );
}
