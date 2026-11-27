import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
  Filter,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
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
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  generateSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  syncWarehouseToLinkedModules,
  WarehouseSyncSummary,
} from '../lib/warehouseSync';
import {
  clampNum,
  clampStr,
  formatCurrencyVnd,
  sanitizeUidList,
} from '../lib/validation';
import { CatalogProduct, SupplierReturnPolicy } from '../types';

interface DataWarehouseModuleProps {
  data: WorkspaceData;
}

type WarehouseTab = 'catalog' | 'policies';

interface CatalogDiffNewItem {
  stt: number;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  sellingPrice: number;
  supplierName: string;
}

interface CatalogDiffChangedItem extends CatalogDiffNewItem {
  existingId: string;
  oldPrice: number;
}

interface CatalogImportPreview {
  fileName: string;
  totalRows: number;
  invalidCount: number;
  duplicateInFileCount: number;
  newItems: CatalogDiffNewItem[];
  changedItems: CatalogDiffChangedItem[];
  unchangedCount: number;
}

interface PolicyDiffNewItem {
  stt: number;
  category: string;
  supplierName: string;
  systemSupplierName: string;
  productName: string;
  returnPolicy: string;
}

interface PolicyDiffChangedItem extends PolicyDiffNewItem {
  existingId: string;
  oldReturnPolicy: string;
}

interface PolicyImportPreview {
  fileName: string;
  totalRows: number;
  invalidCount: number;
  duplicateInFileCount: number;
  newItems: PolicyDiffNewItem[];
  changedItems: PolicyDiffChangedItem[];
  unchangedCount: number;
}

interface BulkDeleteConfirmState {
  target: 'catalog' | 'policies';
  mode: 'selected' | 'all';
  ids: string[];
  title: string;
  description: string;
}

const PAGE_SIZE = 50;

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

function normalizeLookupKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizePolicyText(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

function parseSellingPrice(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? clampNum(Math.round(raw), 0, 1_000_000_000) : 0;
  }
  const str = String(raw ?? '')
    .trim()
    .replace(/[₫đdvnđVND\s]/gi, '');
  if (!str) return 0;

  if (/^\d{1,3}(\.\d{3})+$/.test(str)) {
    return clampNum(Number(str.replace(/\./g, '')), 0, 1_000_000_000);
  }
  if (/^\d{1,3}(,\d{3})+$/.test(str)) {
    return clampNum(Number(str.replace(/,/g, '')), 0, 1_000_000_000);
  }
  if (/^\d+(\.\d+)?$/.test(str)) {
    return clampNum(Math.round(Number(str)), 0, 1_000_000_000);
  }
  const digitsOnly = str.replace(/[^\d]/g, '');
  if (!digitsOnly) return 0;
  return clampNum(Number(digitsOnly), 0, 1_000_000_000);
}

function parseStt(raw: unknown, fallback: number): number {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return clampNum(fallback, 0, 1_000_000);
  return clampNum(Math.round(n), 0, 1_000_000);
}

function pickRowCell(
  normalizedEntries: Array<[string, unknown]>,
  exactCandidates: string[],
  partialCandidates: string[] = []
): unknown {
  for (const cand of exactCandidates) {
    const hit = normalizedEntries.find(([k]) => k === cand);
    if (hit && String(hit[1] ?? '').trim() !== '') return hit[1];
  }
  for (const cand of partialCandidates) {
    const hit = normalizedEntries.find(([k]) => k.includes(cand));
    if (hit && String(hit[1] ?? '').trim() !== '') return hit[1];
  }
  return '';
}

export function DataWarehouseModule({ data }: DataWarehouseModuleProps) {
  const { firebaseUser, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('warehouse', 'edit');
  const canManage = hasPerm('warehouse', 'manage');
  const canEditExpiry = hasPerm('expiry', 'edit');
  const canEditPromotions = hasPerm('promotions', 'edit');
  const canManagePromotions = hasPerm('promotions', 'manage');

  const formatAutoSyncNotice = (summary: WarehouseSyncSummary): string => {
    const parts: string[] = [];
    if (summary.expirySynced > 0) {
      parts.push(`Hạn sử dụng (${summary.expirySynced} dòng)`);
    }
    if (summary.promotionsSynced > 0) {
      parts.push(`Khuyến mãi (${summary.promotionsSynced} dòng)`);
    }
    if (parts.length > 0) {
      return ` Tự động đồng bộ liên kết sang ${parts.join(' và ')}.`;
    }
    if (summary.skippedNoExpiryPerm || summary.skippedNoPromoPerm) {
      return ' Dữ liệu hiển thị ở phân hệ liên kết đã được cập nhật theo thời gian thực.';
    }
    return '';
  };

  const [activeTab, setActiveTab] = useState<WarehouseTab>('catalog');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  // Catalog filters & pagination
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogSupplierFilter, setCatalogSupplierFilter] = useState('all');
  const [catalogPage, setCatalogPage] = useState(1);

  // Policy filters & pagination
  const [policySearch, setPolicySearch] = useState('');
  const [policyCategoryFilter, setPolicyCategoryFilter] = useState('all');
  const [policyPage, setPolicyPage] = useState(1);

  // Smart diff preview modals
  const [catalogPreview, setCatalogPreview] = useState<CatalogImportPreview | null>(null);
  const [policyPreview, setPolicyPreview] = useState<PolicyImportPreview | null>(null);

  // Multi-select & bulk delete states
  const [selectedCatalogIds, setSelectedCatalogIds] = useState<Set<string>>(() => new Set());
  const [selectedPolicyIds, setSelectedPolicyIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleteConfirm, setBulkDeleteConfirm] =
    useState<BulkDeleteConfirmState | null>(null);

  // Manual add/edit modals
  const [showCatalogModal, setShowCatalogModal] = useState(false);
  const [editingCatalog, setEditingCatalog] = useState<CatalogProduct | null>(null);
  const [cStt, setCStt] = useState(1);
  const [cProductCode, setCProductCode] = useState('');
  const [cBarcode, setCBarcode] = useState('');
  const [cProductName, setCProductName] = useState('');
  const [cUnit, setCUnit] = useState('');
  const [cSellingPrice, setCSellingPrice] = useState(0);
  const [cSupplierName, setCSupplierName] = useState('');

  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<SupplierReturnPolicy | null>(null);
  const [pStt, setPStt] = useState(1);
  const [pCategory, setPCategory] = useState('');
  const [pSupplierName, setPSupplierName] = useState('');
  const [pSystemSupplierName, setPSystemSupplierName] = useState('');
  const [pProductName, setPProductName] = useState('');
  const [pReturnPolicy, setPReturnPolicy] = useState('');

  // Sorted lists
  const sortedCatalog = useMemo(() => {
    return [...data.catalogProducts].sort((a, b) => {
      if (a.stt !== b.stt) return a.stt - b.stt;
      return a.productCode.localeCompare(b.productCode, 'vi');
    });
  }, [data.catalogProducts]);

  const sortedPolicies = useMemo(() => {
    return [...data.supplierPolicies].sort((a, b) => {
      if (a.stt !== b.stt) return a.stt - b.stt;
      return a.systemSupplierName.localeCompare(b.systemSupplierName, 'vi');
    });
  }, [data.supplierPolicies]);

  // Distinct dropdown filter options
  const catalogSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const item of sortedCatalog) {
      if (item.supplierName.trim()) set.add(item.supplierName.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [sortedCatalog]);

  const policyCategories = useMemo(() => {
    const set = new Set<string>();
    for (const item of sortedPolicies) {
      if (item.category.trim()) set.add(item.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
  }, [sortedPolicies]);

  // Filtered catalog
  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return sortedCatalog.filter((item) => {
      if (catalogSupplierFilter !== 'all' && item.supplierName.trim() !== catalogSupplierFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.productCode.toLowerCase().includes(q) ||
        item.barcode.toLowerCase().includes(q) ||
        item.productName.toLowerCase().includes(q) ||
        item.supplierName.toLowerCase().includes(q) ||
        item.unit.toLowerCase().includes(q)
      );
    });
  }, [sortedCatalog, catalogSupplierFilter, catalogSearch]);

  const catalogTotalPages = Math.max(1, Math.ceil(filteredCatalog.length / PAGE_SIZE));
  const safeCatalogPage = Math.min(catalogPage, catalogTotalPages);
  const pagedCatalog = useMemo(() => {
    const start = (safeCatalogPage - 1) * PAGE_SIZE;
    return filteredCatalog.slice(start, start + PAGE_SIZE);
  }, [filteredCatalog, safeCatalogPage]);

  // Filtered policies
  const filteredPolicies = useMemo(() => {
    const q = policySearch.trim().toLowerCase();
    return sortedPolicies.filter((item) => {
      if (policyCategoryFilter !== 'all' && item.category.trim() !== policyCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.category.toLowerCase().includes(q) ||
        item.supplierName.toLowerCase().includes(q) ||
        item.systemSupplierName.toLowerCase().includes(q) ||
        item.productName.toLowerCase().includes(q) ||
        item.returnPolicy.toLowerCase().includes(q)
      );
    });
  }, [sortedPolicies, policyCategoryFilter, policySearch]);

  const policyTotalPages = Math.max(1, Math.ceil(filteredPolicies.length / PAGE_SIZE));
  const safePolicyPage = Math.min(policyPage, policyTotalPages);
  const pagedPolicies = useMemo(() => {
    const start = (safePolicyPage - 1) * PAGE_SIZE;
    return filteredPolicies.slice(start, start + PAGE_SIZE);
  }, [filteredPolicies, safePolicyPage]);

  // Pruned selection sets against live data
  const validSelectedCatalogIds = useMemo(() => {
    if (selectedCatalogIds.size === 0) return new Set<string>();
    const existingIds = new Set(data.catalogProducts.map((c) => c.id));
    const next = new Set<string>();
    for (const id of selectedCatalogIds) {
      if (existingIds.has(id)) next.add(id);
    }
    return next;
  }, [selectedCatalogIds, data.catalogProducts]);

  const validSelectedPolicyIds = useMemo(() => {
    if (selectedPolicyIds.size === 0) return new Set<string>();
    const existingIds = new Set(data.supplierPolicies.map((p) => p.id));
    const next = new Set<string>();
    for (const id of selectedPolicyIds) {
      if (existingIds.has(id)) next.add(id);
    }
    return next;
  }, [selectedPolicyIds, data.supplierPolicies]);

  const isAllCatalogPageSelected =
    pagedCatalog.length > 0 &&
    pagedCatalog.every((item) => validSelectedCatalogIds.has(item.id));

  const isAllPoliciesPageSelected =
    pagedPolicies.length > 0 &&
    pagedPolicies.every((item) => validSelectedPolicyIds.has(item.id));

  // ===========================================================================
  // Excel Templates & Export
  // ===========================================================================
  const handleDownloadCatalogTemplate = () => {
    const rows = [
      {
        STT: 1,
        'Mã hàng': 'TPCN-0001',
        'Mã vạch': '8936012340011',
        'Tên Hàng': 'Bánh quy bơ hộp thiếc 450g',
        'Đơn vị tính': 'Hộp',
        'Giá bán': 125000,
        'Nhà cung cấp': 'Công ty Thực phẩm Việt Ý',
      },
      {
        STT: 2,
        'Mã hàng': 'TPCN-0002',
        'Mã vạch': '8934563138165',
        'Tên Hàng': 'Mì ăn liền Hảo Hảo Tôm Chua Cay 75g',
        'Đơn vị tính': 'Gói',
        'Giá bán': 4500,
        'Nhà cung cấp': 'Acecook Việt Nam',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'DanhMucHang');
    XLSX.writeFile(wb, 'mau-danh-muc-hang-kho-du-lieu.xlsx');
  };

  const handleExportCatalog = () => {
    const exportRows = filteredCatalog.map((item, idx) => ({
      STT: item.stt || idx + 1,
      'Mã hàng': item.productCode,
      'Mã vạch': item.barcode,
      'Tên Hàng': item.productName,
      'Đơn vị tính': item.unit,
      'Giá bán': item.sellingPrice,
      'Nhà cung cấp': item.supplierName,
    }));
    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'DanhMucHang');
    XLSX.writeFile(wb, `danh-muc-hang-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleDownloadPolicyTemplate = () => {
    const rows = [
      {
        STT: 1,
        'Ngành hàng': 'Bánh kẹo & Đồ ăn vặt',
        'Tên NCC': 'Công ty Cổ phần Bánh kẹo Kinh Đô',
        'Tên NCC HT': 'NCC_KINHDO_HCM',
        'Tên hàng hoá': 'Bánh quy, bánh trung thu, snack đóng gói',
        'Đổi trả SP': 'Đổi trả trước hạn 30 ngày, hỗ trợ thu hồi hàng lỗi bao bì nguyên đai kiện',
      },
      {
        STT: 2,
        'Ngành hàng': 'Đồ uống & Nước giải khát',
        'Tên NCC': 'Công ty TNHH Nước giải khát Coca-Cola VN',
        'Tên NCC HT': 'NCC_COCACOLA_VN',
        'Tên hàng hoá': 'Nước ngọt có gas, trà đóng chai, nước suối',
        'Đổi trả SP': 'Không hỗ trợ đổi hàng cận date, chỉ đổi hàng lỗi sản xuất trong 7 ngày',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'ChinhSachDoiTraNCC');
    XLSX.writeFile(wb, 'mau-chinh-sach-doi-tra-ncc.xlsx');
  };

  const handleExportPolicies = () => {
    const exportRows = filteredPolicies.map((item, idx) => ({
      STT: item.stt || idx + 1,
      'Ngành hàng': item.category,
      'Tên NCC': item.supplierName,
      'Tên NCC HT': item.systemSupplierName,
      'Tên hàng hoá': item.productName,
      'Đổi trả SP': item.returnPolicy,
    }));
    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'ChinhSachDoiTraNCC');
    XLSX.writeFile(wb, `chinh-sach-doi-tra-ncc-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // ===========================================================================
  // Smart Incremental Diff: Danh mục hàng
  // ===========================================================================
  const handleCatalogFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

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
        return;
      }

      const existingMap = new Map<string, CatalogProduct>();
      for (const item of data.catalogProducts) {
        const key = normalizeLookupKey(item.productCode);
        if (key && !existingMap.has(key)) {
          existingMap.set(key, item);
        }
      }

      const dedupedRows = new Map<string, CatalogDiffNewItem>();
      let invalidCount = 0;
      let duplicateInFileCount = 0;

      rawRows.forEach((row, index) => {
        const normalizedEntries: Array<[string, unknown]> = Object.entries(row).map(([k, v]) => [
          normalizeHeaderKey(k),
          v,
        ]);

        const rawCode = pickRowCell(
          normalizedEntries,
          ['ma hang', 'ma sp', 'product code', 'sku'],
          ['ma hang', 'sku']
        );
        const rawBarcode = pickRowCell(
          normalizedEntries,
          ['ma vach', 'barcode', 'ean'],
          ['ma vach', 'barcode']
        );
        const rawName = pickRowCell(
          normalizedEntries,
          ['ten hang', 'ten hang hoa', 'ten san pham', 'product name'],
          ['ten hang', 'ten san pham']
        );
        const rawUnit = pickRowCell(
          normalizedEntries,
          ['don vi tinh', 'dvt', 'don vi', 'unit'],
          ['don vi', 'dvt']
        );
        const rawPrice = pickRowCell(
          normalizedEntries,
          ['gia ban', 'don gia', 'selling price', 'gia'],
          ['gia ban', 'selling price']
        );
        const rawSupplier = pickRowCell(
          normalizedEntries,
          ['nha cung cap', 'ten ncc', 'ncc', 'supplier', 'supplier name'],
          ['nha cung cap', 'supplier']
        );
        const rawStt = pickRowCell(normalizedEntries, ['stt', 'so tt', 'no']);

        const productCode = clampStr(String(rawCode ?? ''), 64);
        const productName = clampStr(String(rawName ?? ''), 200);
        if (!productCode || !productName) {
          invalidCount += 1;
          return;
        }

        const parsed: CatalogDiffNewItem = {
          stt: parseStt(rawStt, index + 1),
          productCode,
          barcode: clampStr(String(rawBarcode ?? ''), 64),
          productName,
          unit: clampStr(String(rawUnit ?? ''), 40),
          sellingPrice: parseSellingPrice(rawPrice),
          supplierName: clampStr(String(rawSupplier ?? ''), 160),
        };

        const key = normalizeLookupKey(productCode);
        if (dedupedRows.has(key)) {
          duplicateInFileCount += 1;
        }
        dedupedRows.set(key, parsed);
      });

      const newItems: CatalogDiffNewItem[] = [];
      const changedItems: CatalogDiffChangedItem[] = [];
      let unchangedCount = 0;

      for (const [key, parsed] of dedupedRows.entries()) {
        const existing = existingMap.get(key);
        if (!existing) {
          newItems.push(parsed);
          continue;
        }
        if (Math.round(parsed.sellingPrice) !== Math.round(existing.sellingPrice)) {
          changedItems.push({
            ...parsed,
            existingId: existing.id,
            oldPrice: existing.sellingPrice,
          });
        } else {
          unchangedCount += 1;
        }
      }

      setCatalogPreview({
        fileName: file.name,
        totalRows: rawRows.length,
        invalidCount,
        duplicateInFileCount,
        newItems,
        changedItems,
        unchangedCount,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể đọc file Excel danh mục hàng.',
      });
    }
  };

  const handleConfirmCatalogImport = async () => {
    if (!catalogPreview || !firebaseUser) return;
    const totalChanges = catalogPreview.newItems.length + catalogPreview.changedItems.length;
    if (totalChanges === 0) {
      setCatalogPreview(null);
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      type PendingOp =
        | { kind: 'create'; id: string; item: CatalogDiffNewItem }
        | { kind: 'update'; item: CatalogDiffChangedItem };

      const ops: PendingOp[] = [
        ...catalogPreview.newItems.map((item) => ({
          kind: 'create' as const,
          id: generateSafeId('cat'),
          item,
        })),
        ...catalogPreview.changedItems.map((item) => ({ kind: 'update' as const, item })),
      ];

      const chunkSize = 250;
      for (let i = 0; i < ops.length; i += chunkSize) {
        const slice = ops.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const op of slice) {
          if (op.kind === 'create') {
            batch.set(doc(db, 'catalogProducts', op.id), {
              stt: op.item.stt,
              productCode: op.item.productCode,
              barcode: op.item.barcode,
              productName: op.item.productName,
              unit: op.item.unit,
              sellingPrice: op.item.sellingPrice,
              supplierName: op.item.supplierName,
              memberUids: members,
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.update(doc(db, 'catalogProducts', op.item.existingId), {
              stt: op.item.stt,
              productCode: op.item.productCode,
              barcode: op.item.barcode,
              productName: op.item.productName,
              unit: op.item.unit,
              sellingPrice: op.item.sellingPrice,
              supplierName: op.item.supplierName,
              memberUids: members,
              updatedAt: serverTimestamp(),
            });
          }
        }
        await batch.commit();
      }

      // Build merged catalog snapshot and auto-sync all linked modules
      const nextCatalogMap = new Map<string, CatalogProduct>();
      for (const existing of data.catalogProducts) {
        nextCatalogMap.set(existing.id, existing);
      }
      for (const op of ops) {
        if (op.kind === 'create') {
          nextCatalogMap.set(op.id, {
            id: op.id,
            stt: op.item.stt,
            productCode: op.item.productCode,
            barcode: op.item.barcode,
            productName: op.item.productName,
            unit: op.item.unit,
            sellingPrice: op.item.sellingPrice,
            supplierName: op.item.supplierName,
            memberUids: members,
            createdBy: firebaseUser.uid,
          });
        } else {
          const prev = nextCatalogMap.get(op.item.existingId);
          nextCatalogMap.set(op.item.existingId, {
            ...(prev || {
              id: op.item.existingId,
              memberUids: members,
              createdBy: firebaseUser.uid,
            }),
            stt: op.item.stt,
            productCode: op.item.productCode,
            barcode: op.item.barcode,
            productName: op.item.productName,
            unit: op.item.unit,
            sellingPrice: op.item.sellingPrice,
            supplierName: op.item.supplierName,
          });
        }
      }

      const syncSummary = await syncWarehouseToLinkedModules({
        catalogProducts: Array.from(nextCatalogMap.values()),
        supplierPolicies: data.supplierPolicies,
        expiryItems: data.expiryItems,
        promotions: data.promotions,
        canEditExpiry,
        canEditPromotions,
        canManagePromotions,
      });

      const added = catalogPreview.newItems.length;
      const updated = catalogPreview.changedItems.length;
      const skipped = catalogPreview.unchangedCount;
      setCatalogPreview(null);
      setNotice({
        type: 'success',
        text: `Đã cập nhật danh mục hàng: thêm mới ${added} mã, cập nhật giá bán ${updated} mã (tự động lọc bỏ ${skipped} mã không đổi giá).${formatAutoSyncNotice(syncSummary)}`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'catalogProducts');
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // Smart Incremental Diff: Chính sách đổi trả NCC (keyed by Tên NCC HT)
  // ===========================================================================
  const handlePolicyFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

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
        return;
      }

      const existingMap = new Map<string, SupplierReturnPolicy>();
      for (const item of data.supplierPolicies) {
        const key = normalizeLookupKey(item.systemSupplierName);
        if (key && !existingMap.has(key)) {
          existingMap.set(key, item);
        }
      }

      const dedupedRows = new Map<string, PolicyDiffNewItem>();
      let invalidCount = 0;
      let duplicateInFileCount = 0;

      rawRows.forEach((row, index) => {
        const normalizedEntries: Array<[string, unknown]> = Object.entries(row).map(([k, v]) => [
          normalizeHeaderKey(k),
          v,
        ]);

        const rawSysSupplier = pickRowCell(
          normalizedEntries,
          ['ten ncc ht', 'ncc ht', 'ten ncc he thong', 'system supplier', 'system supplier name'],
          ['ncc ht', 'he thong']
        );
        const rawSupplier = pickRowCell(
          normalizedEntries,
          ['ten ncc', 'nha cung cap', 'supplier name', 'supplier'],
          ['nha cung cap']
        );
        const rawCategory = pickRowCell(
          normalizedEntries,
          ['nganh hang', 'nhom hang', 'category'],
          ['nganh']
        );
        const rawProduct = pickRowCell(
          normalizedEntries,
          ['ten hang hoa', 'hang hoa', 'ten hang', 'ten san pham', 'product name'],
          ['hang hoa', 'ten hang']
        );
        const rawPolicy = pickRowCell(
          normalizedEntries,
          ['doi tra sp', 'chinh sach doi tra', 'doi tra san pham', 'return policy'],
          ['doi tra', 'chinh sach']
        );
        const rawStt = pickRowCell(normalizedEntries, ['stt', 'so tt', 'no']);

        const systemSupplierName = clampStr(String(rawSysSupplier ?? ''), 160);
        if (!systemSupplierName) {
          invalidCount += 1;
          return;
        }

        const parsed: PolicyDiffNewItem = {
          stt: parseStt(rawStt, index + 1),
          category: clampStr(String(rawCategory ?? ''), 120),
          supplierName: clampStr(String(rawSupplier ?? ''), 160),
          systemSupplierName,
          productName: clampStr(String(rawProduct ?? ''), 240),
          returnPolicy: clampStr(String(rawPolicy ?? ''), 600),
        };

        const key = normalizeLookupKey(systemSupplierName);
        if (dedupedRows.has(key)) {
          duplicateInFileCount += 1;
        }
        dedupedRows.set(key, parsed);
      });

      const newItems: PolicyDiffNewItem[] = [];
      const changedItems: PolicyDiffChangedItem[] = [];
      let unchangedCount = 0;

      for (const [key, parsed] of dedupedRows.entries()) {
        const existing = existingMap.get(key);
        if (!existing) {
          newItems.push(parsed);
          continue;
        }
        const prevPolicy = normalizePolicyText(existing.returnPolicy);
        const nextPolicy = normalizePolicyText(parsed.returnPolicy);
        if (nextPolicy !== prevPolicy) {
          changedItems.push({
            ...parsed,
            existingId: existing.id,
            oldReturnPolicy: existing.returnPolicy,
          });
        } else {
          unchangedCount += 1;
        }
      }

      setPolicyPreview({
        fileName: file.name,
        totalRows: rawRows.length,
        invalidCount,
        duplicateInFileCount,
        newItems,
        changedItems,
        unchangedCount,
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể đọc file Excel chính sách đổi trả NCC.',
      });
    }
  };

  const handleConfirmPolicyImport = async () => {
    if (!policyPreview || !firebaseUser) return;
    const totalChanges = policyPreview.newItems.length + policyPreview.changedItems.length;
    if (totalChanges === 0) {
      setPolicyPreview(null);
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      type PendingOp =
        | { kind: 'create'; id: string; item: PolicyDiffNewItem }
        | { kind: 'update'; item: PolicyDiffChangedItem };

      const ops: PendingOp[] = [
        ...policyPreview.newItems.map((item) => ({
          kind: 'create' as const,
          id: generateSafeId('pol'),
          item,
        })),
        ...policyPreview.changedItems.map((item) => ({ kind: 'update' as const, item })),
      ];

      const chunkSize = 250;
      for (let i = 0; i < ops.length; i += chunkSize) {
        const slice = ops.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const op of slice) {
          if (op.kind === 'create') {
            batch.set(doc(db, 'supplierPolicies', op.id), {
              stt: op.item.stt,
              category: op.item.category,
              supplierName: op.item.supplierName,
              systemSupplierName: op.item.systemSupplierName,
              productName: op.item.productName,
              returnPolicy: op.item.returnPolicy,
              memberUids: members,
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.update(doc(db, 'supplierPolicies', op.item.existingId), {
              stt: op.item.stt,
              category: op.item.category,
              supplierName: op.item.supplierName,
              systemSupplierName: op.item.systemSupplierName,
              productName: op.item.productName,
              returnPolicy: op.item.returnPolicy,
              memberUids: members,
              updatedAt: serverTimestamp(),
            });
          }
        }
        await batch.commit();
      }

      // Build merged policy snapshot and auto-sync all linked modules
      const nextPolicyMap = new Map<string, SupplierReturnPolicy>();
      for (const existing of data.supplierPolicies) {
        nextPolicyMap.set(existing.id, existing);
      }
      for (const op of ops) {
        if (op.kind === 'create') {
          nextPolicyMap.set(op.id, {
            id: op.id,
            stt: op.item.stt,
            category: op.item.category,
            supplierName: op.item.supplierName,
            systemSupplierName: op.item.systemSupplierName,
            productName: op.item.productName,
            returnPolicy: op.item.returnPolicy,
            memberUids: members,
            createdBy: firebaseUser.uid,
          });
        } else {
          const prev = nextPolicyMap.get(op.item.existingId);
          nextPolicyMap.set(op.item.existingId, {
            ...(prev || {
              id: op.item.existingId,
              memberUids: members,
              createdBy: firebaseUser.uid,
            }),
            stt: op.item.stt,
            category: op.item.category,
            supplierName: op.item.supplierName,
            systemSupplierName: op.item.systemSupplierName,
            productName: op.item.productName,
            returnPolicy: op.item.returnPolicy,
          });
        }
      }

      const syncSummary = await syncWarehouseToLinkedModules({
        catalogProducts: data.catalogProducts,
        supplierPolicies: Array.from(nextPolicyMap.values()),
        expiryItems: data.expiryItems,
        promotions: data.promotions,
        canEditExpiry,
        canEditPromotions,
        canManagePromotions,
      });

      const added = policyPreview.newItems.length;
      const updated = policyPreview.changedItems.length;
      const skipped = policyPreview.unchangedCount;
      setPolicyPreview(null);
      setNotice({
        type: 'success',
        text: `Đã cập nhật chính sách đổi trả NCC: thêm mới ${added} NCC HT, cập nhật Đổi trả SP ${updated} NCC HT (tự động lọc bỏ ${skipped} NCC không đổi).${formatAutoSyncNotice(syncSummary)}`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'supplierPolicies');
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // Manual CRUD: Danh mục hàng
  // ===========================================================================
  const openAddCatalogModal = () => {
    setEditingCatalog(null);
    setCStt(sortedCatalog.length + 1);
    setCProductCode('');
    setCBarcode('');
    setCProductName('');
    setCUnit('Hộp');
    setCSellingPrice(0);
    setCSupplierName('');
    setShowCatalogModal(true);
  };

  const openEditCatalogModal = (item: CatalogProduct) => {
    setEditingCatalog(item);
    setCStt(item.stt);
    setCProductCode(item.productCode);
    setCBarcode(item.barcode);
    setCProductName(item.productName);
    setCUnit(item.unit);
    setCSellingPrice(item.sellingPrice);
    setCSupplierName(item.supplierName);
    setShowCatalogModal(true);
  };

  const handleSaveCatalogItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    const productCode = clampStr(cProductCode, 64);
    const productName = clampStr(cProductName, 200);
    if (!productCode || !productName) {
      setNotice({ type: 'error', text: 'Vui lòng nhập đầy đủ Mã hàng và Tên Hàng.' });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      const payload = {
        stt: clampNum(cStt, 0, 1_000_000),
        productCode,
        barcode: clampStr(cBarcode, 64),
        productName,
        unit: clampStr(cUnit, 40),
        sellingPrice: clampNum(Math.round(cSellingPrice), 0, 1_000_000_000),
        supplierName: clampStr(cSupplierName, 160),
        memberUids: members,
        updatedAt: serverTimestamp(),
      };

      let savedItem: CatalogProduct;
      if (editingCatalog) {
        await updateDoc(doc(db, 'catalogProducts', editingCatalog.id), payload);
        savedItem = {
          ...editingCatalog,
          stt: payload.stt,
          productCode: payload.productCode,
          barcode: payload.barcode,
          productName: payload.productName,
          unit: payload.unit,
          sellingPrice: payload.sellingPrice,
          supplierName: payload.supplierName,
          memberUids: members,
        };
      } else {
        const id = generateSafeId('cat');
        await setDoc(doc(db, 'catalogProducts', id), {
          ...payload,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
        });
        savedItem = {
          id,
          stt: payload.stt,
          productCode: payload.productCode,
          barcode: payload.barcode,
          productName: payload.productName,
          unit: payload.unit,
          sellingPrice: payload.sellingPrice,
          supplierName: payload.supplierName,
          memberUids: members,
          createdBy: firebaseUser.uid,
        };
      }

      const nextCatalog = editingCatalog
        ? data.catalogProducts.map((c) => (c.id === editingCatalog.id ? savedItem : c))
        : [...data.catalogProducts, savedItem];

      const syncSummary = await syncWarehouseToLinkedModules({
        catalogProducts: nextCatalog,
        supplierPolicies: data.supplierPolicies,
        expiryItems: data.expiryItems,
        promotions: data.promotions,
        canEditExpiry,
        canEditPromotions,
        canManagePromotions,
      });

      setNotice({
        type: 'success',
        text: `${editingCatalog ? 'Đã cập nhật' : 'Đã thêm mới'} mã hàng ${productCode}.${formatAutoSyncNotice(syncSummary)}`,
      });
      setShowCatalogModal(false);
    } catch (err) {
      handleFirestoreError(
        err,
        editingCatalog ? OperationType.UPDATE : OperationType.CREATE,
        'catalogProducts'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCatalogItem = async (id: string) => {
    setSaving(true);
    setNotice(null);
    try {
      await deleteDoc(doc(db, 'catalogProducts', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `catalogProducts/${id}`);
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // Manual CRUD: Chính sách đổi trả NCC
  // ===========================================================================
  const openAddPolicyModal = () => {
    setEditingPolicy(null);
    setPStt(sortedPolicies.length + 1);
    setPCategory('');
    setPSupplierName('');
    setPSystemSupplierName('');
    setPProductName('');
    setPReturnPolicy('');
    setShowPolicyModal(true);
  };

  const openEditPolicyModal = (item: SupplierReturnPolicy) => {
    setEditingPolicy(item);
    setPStt(item.stt);
    setPCategory(item.category);
    setPSupplierName(item.supplierName);
    setPSystemSupplierName(item.systemSupplierName);
    setPProductName(item.productName);
    setPReturnPolicy(item.returnPolicy);
    setShowPolicyModal(true);
  };

  const handleSavePolicyItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    const systemSupplierName = clampStr(pSystemSupplierName, 160);
    if (!systemSupplierName) {
      setNotice({ type: 'error', text: 'Vui lòng nhập Tên NCC HT.' });
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
      const payload = {
        stt: clampNum(pStt, 0, 1_000_000),
        category: clampStr(pCategory, 120),
        supplierName: clampStr(pSupplierName, 160),
        systemSupplierName,
        productName: clampStr(pProductName, 240),
        returnPolicy: clampStr(pReturnPolicy, 600),
        memberUids: members,
        updatedAt: serverTimestamp(),
      };

      let savedPolicy: SupplierReturnPolicy;
      if (editingPolicy) {
        await updateDoc(doc(db, 'supplierPolicies', editingPolicy.id), payload);
        savedPolicy = {
          ...editingPolicy,
          stt: payload.stt,
          category: payload.category,
          supplierName: payload.supplierName,
          systemSupplierName: payload.systemSupplierName,
          productName: payload.productName,
          returnPolicy: payload.returnPolicy,
          memberUids: members,
        };
      } else {
        const id = generateSafeId('pol');
        await setDoc(doc(db, 'supplierPolicies', id), {
          ...payload,
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
        });
        savedPolicy = {
          id,
          stt: payload.stt,
          category: payload.category,
          supplierName: payload.supplierName,
          systemSupplierName: payload.systemSupplierName,
          productName: payload.productName,
          returnPolicy: payload.returnPolicy,
          memberUids: members,
          createdBy: firebaseUser.uid,
        };
      }

      const nextPolicies = editingPolicy
        ? data.supplierPolicies.map((p) => (p.id === editingPolicy.id ? savedPolicy : p))
        : [...data.supplierPolicies, savedPolicy];

      const syncSummary = await syncWarehouseToLinkedModules({
        catalogProducts: data.catalogProducts,
        supplierPolicies: nextPolicies,
        expiryItems: data.expiryItems,
        promotions: data.promotions,
        canEditExpiry,
        canEditPromotions,
        canManagePromotions,
      });

      setNotice({
        type: 'success',
        text: `${editingPolicy ? 'Đã cập nhật' : 'Đã thêm'} chính sách NCC HT "${systemSupplierName}".${formatAutoSyncNotice(syncSummary)}`,
      });
      setShowPolicyModal(false);
    } catch (err) {
      handleFirestoreError(
        err,
        editingPolicy ? OperationType.UPDATE : OperationType.CREATE,
        'supplierPolicies'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePolicyItem = async (id: string) => {
    setSaving(true);
    setNotice(null);
    try {
      await deleteDoc(doc(db, 'supplierPolicies', id));
      setSelectedPolicyIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `supplierPolicies/${id}`);
    } finally {
      setSaving(false);
    }
  };

  // ===========================================================================
  // Multi-Select & Bulk Delete (Batch 250 docs/commit)
  // ===========================================================================
  const toggleSelectCatalog = (id: string) => {
    setSelectedCatalogIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectCatalogPage = () => {
    setSelectedCatalogIds((prev) => {
      const next = new Set(prev);
      if (isAllCatalogPageSelected) {
        for (const item of pagedCatalog) next.delete(item.id);
      } else {
        for (const item of pagedCatalog) next.add(item.id);
      }
      return next;
    });
  };

  const selectAllFilteredCatalog = () => {
    setSelectedCatalogIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredCatalog) next.add(item.id);
      return next;
    });
  };

  const toggleSelectPolicy = (id: string) => {
    setSelectedPolicyIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectPolicyPage = () => {
    setSelectedPolicyIds((prev) => {
      const next = new Set(prev);
      if (isAllPoliciesPageSelected) {
        for (const item of pagedPolicies) next.delete(item.id);
      } else {
        for (const item of pagedPolicies) next.add(item.id);
      }
      return next;
    });
  };

  const selectAllFilteredPolicies = () => {
    setSelectedPolicyIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredPolicies) next.add(item.id);
      return next;
    });
  };

  const requestBulkDeleteCatalog = (mode: 'selected' | 'all') => {
    const ids =
      mode === 'all'
        ? data.catalogProducts.map((c) => c.id)
        : Array.from(validSelectedCatalogIds);
    if (ids.length === 0) return;

    setBulkDeleteConfirm({
      target: 'catalog',
      mode,
      ids,
      title:
        mode === 'all'
          ? `Xoá tất cả Danh mục hàng (${ids.length} mã)`
          : `Xoá ${ids.length} mã hàng đã chọn`,
      description:
        mode === 'all'
          ? 'Toàn bộ danh mục hàng trong Kho dữ liệu sẽ bị xoá vĩnh viễn để bạn cập nhật lại từ đầu.'
          : `${ids.length} mã hàng đã chọn sẽ bị xoá vĩnh viễn khỏi Kho dữ liệu.`,
    });
  };

  const requestBulkDeletePolicies = (mode: 'selected' | 'all') => {
    const ids =
      mode === 'all'
        ? data.supplierPolicies.map((p) => p.id)
        : Array.from(validSelectedPolicyIds);
    if (ids.length === 0) return;

    setBulkDeleteConfirm({
      target: 'policies',
      mode,
      ids,
      title:
        mode === 'all'
          ? `Xoá tất cả Chính sách đổi trả NCC (${ids.length} mục)`
          : `Xoá ${ids.length} chính sách đổi trả NCC đã chọn`,
      description:
        mode === 'all'
          ? 'Toàn bộ chính sách đổi trả theo Tên NCC HT trong Kho dữ liệu sẽ bị xoá vĩnh viễn.'
          : `${ids.length} chính sách đổi trả NCC đã chọn sẽ bị xoá vĩnh viễn khỏi Kho dữ liệu.`,
    });
  };

  const handleConfirmBulkDelete = async () => {
    if (!bulkDeleteConfirm || !canManage) return;
    const { target, mode, ids } = bulkDeleteConfirm;
    if (ids.length === 0) {
      setBulkDeleteConfirm(null);
      return;
    }

    const collectionName =
      target === 'catalog' ? 'catalogProducts' : 'supplierPolicies';
    setSaving(true);
    setNotice(null);

    try {
      const chunkSize = 250;
      for (let i = 0; i < ids.length; i += chunkSize) {
        const slice = ids.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const id of slice) {
          batch.delete(doc(db, collectionName, id));
        }
        await batch.commit();
      }

      if (target === 'catalog') {
        setSelectedCatalogIds(new Set());
        if (mode === 'all') setCatalogPage(1);
      } else {
        setSelectedPolicyIds(new Set());
        if (mode === 'all') setPolicyPage(1);
      }

      setBulkDeleteConfirm(null);
      setNotice({
        type: 'success',
        text:
          target === 'catalog'
            ? `Đã xoá ${ids.length} mã hàng khỏi Danh mục hàng.`
            : `Đã xoá ${ids.length} chính sách đổi trả NCC khỏi Kho dữ liệu.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, collectionName);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-sky-700">
            <Database className="h-3.5 w-3.5" />
            <span>Kho dữ liệu dùng chung</span>
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Kho dữ liệu hàng hoá & Chính sách NCC
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Lưu trữ chuẩn hoá danh mục hàng (giá bán, mã vạch) và chính sách đổi trả NCC với bộ lọc cập nhật thông minh chỉ ghi dữ liệu thay đổi.
          </p>
        </div>

        {/* Sub-module switcher */}
        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/80 p-1">
          <button
            type="button"
            onClick={() => {
              setActiveTab('catalog');
              setNotice(null);
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeTab === 'catalog'
                ? 'bg-white text-sky-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            <span>Danh mục hàng ({data.catalogProducts.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('policies');
              setNotice(null);
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeTab === 'policies'
                ? 'bg-white text-sky-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Chính sách đổi trả NCC ({data.supplierPolicies.length})</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            notice.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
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
            className="rounded p-0.5 text-slate-400 hover:text-slate-700"
            aria-label="Đóng thông báo"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 1: DANH MỤC HÀNG                                                 */}
      {/* ===================================================================== */}
      {activeTab === 'catalog' && (
        <div className="space-y-4">
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white p-4">
            <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => {
                    setCatalogSearch(e.target.value);
                    setCatalogPage(1);
                  }}
                  placeholder="Tìm mã hàng, mã vạch, tên hàng, nhà cung cấp..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50/50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="relative">
                <Filter className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <select
                  value={catalogSupplierFilter}
                  onChange={(e) => {
                    setCatalogSupplierFilter(e.target.value);
                    setCatalogPage(1);
                  }}
                  className="rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-7 text-xs font-medium text-slate-700 focus:border-sky-500 focus:outline-none"
                >
                  <option value="all">Tất cả nhà cung cấp ({catalogSuppliers.length})</option>
                  {catalogSuppliers.map((sup) => (
                    <option key={sup} value={sup}>
                      {sup}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadCatalogTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                <span>File mẫu</span>
              </button>

              <button
                type="button"
                onClick={handleExportCatalog}
                disabled={filteredCatalog.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-slate-500" />
                <span>Xuất Excel</span>
              </button>

              {canEdit && (
                <>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-800 whitespace-nowrap">
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Cập nhật danh mục hàng mới</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handleCatalogFileSelected}
                      className="hidden"
                      disabled={saving}
                    />
                  </label>

                  <button
                    type="button"
                    onClick={openAddCatalogModal}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Thêm mã</span>
                  </button>
                </>
              )}

              {canManage && data.catalogProducts.length > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => requestBulkDeleteCatalog('all')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Xoá tất cả ({data.catalogProducts.length})</span>
                </button>
              )}
            </div>
          </div>

          {/* Selection Action Bar (Danh mục hàng) */}
          {canManage && validSelectedCatalogIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-rose-900">
                <span className="font-semibold">
                  Đã chọn <strong>{validSelectedCatalogIds.size}</strong> mã hàng
                </span>
                {filteredCatalog.length > validSelectedCatalogIds.size && (
                  <button
                    type="button"
                    onClick={selectAllFilteredCatalog}
                    className="rounded-md border border-rose-200 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50"
                  >
                    Chọn toàn bộ đang lọc ({filteredCatalog.length})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCatalogIds(new Set())}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Bỏ chọn
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => requestBulkDeleteCatalog('selected')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Xoá đã chọn ({validSelectedCatalogIds.size})</span>
                </button>
              </div>
            </div>
          )}

          {/* Catalog Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50/90 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    {canManage && (
                      <th className="w-11 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isAllCatalogPageSelected}
                          onChange={toggleSelectCatalogPage}
                          disabled={pagedCatalog.length === 0}
                          aria-label="Chọn tất cả mã hàng trên trang này"
                          className="h-4 w-4 rounded border-slate-300 text-sky-700 focus:ring-sky-600"
                        />
                      </th>
                    )}
                    <th className="w-16 px-4 py-3 text-center">STT</th>
                    <th className="px-4 py-3 whitespace-nowrap">Mã hàng</th>
                    <th className="px-4 py-3 whitespace-nowrap">Mã vạch</th>
                    <th className="min-w-[240px] px-4 py-3">Tên Hàng</th>
                    <th className="px-4 py-3 whitespace-nowrap">Đơn vị tính</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">Giá bán</th>
                    <th className="min-w-[180px] px-4 py-3">Nhà cung cấp</th>
                    {(canEdit || canManage) && (
                      <th className="w-24 px-4 py-3 text-right whitespace-nowrap">Thao tác</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {pagedCatalog.length === 0 ? (
                    <tr>
                      <td
                        colSpan={(canEdit || canManage ? 8 : 7) + (canManage ? 1 : 0)}
                        className="px-4 py-12 text-center text-sm text-slate-500"
                      >
                        {data.catalogProducts.length === 0
                          ? 'Chưa có dữ liệu danh mục hàng. Nhấn "Cập nhật danh mục hàng mới" để tải lên file Excel hoặc thêm thủ công.'
                          : 'Không tìm thấy mã hàng phù hợp với bộ lọc hiện tại.'}
                      </td>
                    </tr>
                  ) : (
                    pagedCatalog.map((item, idx) => {
                      const isSelected = validSelectedCatalogIds.has(item.id);
                      return (
                        <tr
                          key={item.id}
                          className={
                            isSelected
                              ? 'bg-rose-50/40 hover:bg-rose-50/60'
                              : 'hover:bg-slate-50/70'
                          }
                        >
                          {canManage && (
                            <td className="px-3 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectCatalog(item.id)}
                                aria-label={`Chọn mã hàng ${item.productCode}`}
                                className="h-4 w-4 rounded border-slate-300 text-sky-700 focus:ring-sky-600"
                              />
                            </td>
                          )}
                          <td className="px-4 py-2.5 text-center font-mono text-xs text-slate-500">
                            {item.stt || (safeCatalogPage - 1) * PAGE_SIZE + idx + 1}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                            {item.productCode}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                            {item.barcode || '—'}
                          </td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">
                            {item.productName}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                            {item.unit || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-sky-700 whitespace-nowrap">
                            {formatCurrencyVnd(item.sellingPrice)}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-700">
                            {item.supplierName || '—'}
                          </td>
                          {(canEdit || canManage) && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => openEditCatalogModal(item)}
                                    className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                    title="Chỉnh sửa"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canManage && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteCatalogItem(item.id)}
                                    disabled={saving}
                                    className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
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

            {/* Pagination Footer */}
            {filteredCatalog.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-xs text-slate-600">
                <span>
                  Hiển thị {(safeCatalogPage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safeCatalogPage * PAGE_SIZE, filteredCatalog.length)} /{' '}
                  <strong>{filteredCatalog.length}</strong> mã hàng
                </span>
                {catalogTotalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safeCatalogPage <= 1}
                      onClick={() => setCatalogPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-2 font-medium">
                      Trang {safeCatalogPage} / {catalogTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeCatalogPage >= catalogTotalPages}
                      onClick={() => setCatalogPage((p) => Math.min(catalogTotalPages, p + 1))}
                      className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: CHÍNH SÁCH ĐỔI TRẢ NCC                                        */}
      {/* ===================================================================== */}
      {activeTab === 'policies' && (
        <div className="space-y-4">
          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white p-4">
            <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={policySearch}
                  onChange={(e) => {
                    setPolicySearch(e.target.value);
                    setPolicyPage(1);
                  }}
                  placeholder="Tìm ngành hàng, tên NCC, tên NCC HT, đổi trả SP..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50/50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:bg-white focus:outline-none"
                />
              </div>

              <div className="relative">
                <Filter className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <select
                  value={policyCategoryFilter}
                  onChange={(e) => {
                    setPolicyCategoryFilter(e.target.value);
                    setPolicyPage(1);
                  }}
                  className="rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-7 text-xs font-medium text-slate-700 focus:border-sky-500 focus:outline-none"
                >
                  <option value="all">Tất cả ngành hàng ({policyCategories.length})</option>
                  {policyCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadPolicyTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                <span>File mẫu</span>
              </button>

              <button
                type="button"
                onClick={handleExportPolicies}
                disabled={filteredPolicies.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-slate-500" />
                <span>Xuất Excel</span>
              </button>

              {canEdit && (
                <>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-800 whitespace-nowrap">
                    <Upload className="h-3.5 w-3.5" />
                    <span>Cập nhật chính sách đổi trả</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handlePolicyFileSelected}
                      className="hidden"
                      disabled={saving}
                    />
                  </label>

                  <button
                    type="button"
                    onClick={openAddPolicyModal}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Thêm NCC</span>
                  </button>
                </>
              )}

              {canManage && data.supplierPolicies.length > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => requestBulkDeletePolicies('all')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Xoá tất cả ({data.supplierPolicies.length})</span>
                </button>
              )}
            </div>
          </div>

          {/* Selection Action Bar (Chính sách đổi trả NCC) */}
          {canManage && validSelectedPolicyIds.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-rose-900">
                <span className="font-semibold">
                  Đã chọn <strong>{validSelectedPolicyIds.size}</strong> chính sách NCC
                </span>
                {filteredPolicies.length > validSelectedPolicyIds.size && (
                  <button
                    type="button"
                    onClick={selectAllFilteredPolicies}
                    className="rounded-md border border-rose-200 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50"
                  >
                    Chọn toàn bộ đang lọc ({filteredPolicies.length})
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedPolicyIds(new Set())}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                >
                  Bỏ chọn
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => requestBulkDeletePolicies('selected')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Xoá đã chọn ({validSelectedPolicyIds.size})</span>
                </button>
              </div>
            </div>
          )}

          {/* Policies Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50/90 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    {canManage && (
                      <th className="w-11 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isAllPoliciesPageSelected}
                          onChange={toggleSelectPolicyPage}
                          disabled={pagedPolicies.length === 0}
                          aria-label="Chọn tất cả chính sách NCC trên trang này"
                          className="h-4 w-4 rounded border-slate-300 text-sky-700 focus:ring-sky-600"
                        />
                      </th>
                    )}
                    <th className="w-16 px-4 py-3 text-center">STT</th>
                    <th className="min-w-[140px] px-4 py-3">Ngành hàng</th>
                    <th className="min-w-[180px] px-4 py-3">Tên NCC</th>
                    <th className="min-w-[170px] px-4 py-3">Tên NCC HT</th>
                    <th className="min-w-[190px] px-4 py-3">Tên hàng hoá</th>
                    <th className="min-w-[260px] px-4 py-3">Đổi trả SP</th>
                    {(canEdit || canManage) && (
                      <th className="w-24 px-4 py-3 text-right whitespace-nowrap">Thao tác</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {pagedPolicies.length === 0 ? (
                    <tr>
                      <td
                        colSpan={(canEdit || canManage ? 7 : 6) + (canManage ? 1 : 0)}
                        className="px-4 py-12 text-center text-sm text-slate-500"
                      >
                        {data.supplierPolicies.length === 0
                          ? 'Chưa có dữ liệu chính sách đổi trả NCC. Nhấn "Cập nhật chính sách đổi trả" để tải lên file Excel hoặc thêm thủ công.'
                          : 'Không tìm thấy nhà cung cấp phù hợp với bộ lọc hiện tại.'}
                      </td>
                    </tr>
                  ) : (
                    pagedPolicies.map((item, idx) => {
                      const isSelected = validSelectedPolicyIds.has(item.id);
                      return (
                        <tr
                          key={item.id}
                          className={
                            isSelected
                              ? 'bg-rose-50/40 hover:bg-rose-50/60'
                              : 'hover:bg-slate-50/70'
                          }
                        >
                          {canManage && (
                            <td className="px-3 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelectPolicy(item.id)}
                                aria-label={`Chọn chính sách ${item.systemSupplierName}`}
                                className="h-4 w-4 rounded border-slate-300 text-sky-700 focus:ring-sky-600"
                              />
                            </td>
                          )}
                          <td className="px-4 py-2.5 text-center font-mono text-xs text-slate-500">
                            {item.stt || (safePolicyPage - 1) * PAGE_SIZE + idx + 1}
                          </td>
                          <td className="px-4 py-2.5 text-xs font-medium text-slate-700">
                            {item.category || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-800">
                            {item.supplierName || '—'}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs font-semibold text-sky-800">
                            {item.systemSupplierName}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-700">
                            {item.productName || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-xs leading-relaxed text-slate-900">
                            {item.returnPolicy || '—'}
                          </td>
                          {(canEdit || canManage) && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => openEditPolicyModal(item)}
                                    className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-700"
                                    title="Chỉnh sửa"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {canManage && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeletePolicyItem(item.id)}
                                    disabled={saving}
                                    className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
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

            {filteredPolicies.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-xs text-slate-600">
                <span>
                  Hiển thị {(safePolicyPage - 1) * PAGE_SIZE + 1}–
                  {Math.min(safePolicyPage * PAGE_SIZE, filteredPolicies.length)} /{' '}
                  <strong>{filteredPolicies.length}</strong> chính sách NCC
                </span>
                {policyTotalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePolicyPage <= 1}
                      onClick={() => setPolicyPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-2 font-medium">
                      Trang {safePolicyPage} / {policyTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePolicyPage >= policyTotalPages}
                      onClick={() => setPolicyPage((p) => Math.min(policyTotalPages, p + 1))}
                      className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SMART DIFF PREVIEW MODAL: DANH MỤC HÀNG                               */}
      {/* ===================================================================== */}
      {catalogPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Kết quả lọc thông minh Danh mục hàng mới
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  File: <span className="font-medium text-slate-700">{catalogPreview.fileName}</span> · Tổng{' '}
                  {catalogPreview.totalRows} dòng đọc được
                  {catalogPreview.duplicateInFileCount > 0 &&
                    ` · ${catalogPreview.duplicateInFileCount} dòng trùng mã hàng trong file (lấy dòng sau)`}
                  {catalogPreview.invalidCount > 0 &&
                    ` · ${catalogPreview.invalidCount} dòng thiếu Mã hàng/Tên hàng đã bỏ qua`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCatalogPreview(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              {/* Summary Stats */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                  <p className="text-xs font-medium text-emerald-700">Mã hàng mới chưa có</p>
                  <p className="mt-1 text-2xl font-bold text-emerald-900">
                    {catalogPreview.newItems.length}
                  </p>
                  <p className="mt-0.5 text-xs text-emerald-700">Sẽ được thêm mới vào kho</p>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                  <p className="text-xs font-medium text-amber-800">Mã hàng thay đổi giá bán</p>
                  <p className="mt-1 text-2xl font-bold text-amber-950">
                    {catalogPreview.changedItems.length}
                  </p>
                  <p className="mt-0.5 text-xs text-amber-800">Sẽ cập nhật giá bán mới</p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-xs font-medium text-slate-600">Không đổi giá (đã lọc bỏ)</p>
                  <p className="mt-1 text-2xl font-bold text-slate-800">
                    {catalogPreview.unchangedCount}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">Không ghi lại để giảm tải thời gian</p>
                </div>
              </div>

              {catalogPreview.newItems.length === 0 && catalogPreview.changedItems.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-6 text-center text-sm text-slate-600">
                  Toàn bộ danh mục trong file đều trùng khớp giá bán hiện tại và không có mã hàng mới nào. Hệ thống không cần ghi cập nhật.
                </div>
              ) : (
                <>
                  {catalogPreview.changedItems.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-800">
                        Mã hàng thay đổi giá bán ({catalogPreview.changedItems.length})
                      </h3>
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-amber-200/80">
                        <table className="min-w-full divide-y divide-amber-100 text-left text-xs">
                          <thead className="sticky top-0 bg-amber-50 text-amber-900">
                            <tr>
                              <th className="px-3 py-2">Mã hàng</th>
                              <th className="px-3 py-2">Tên Hàng</th>
                              <th className="px-3 py-2 text-right">Giá cũ</th>
                              <th className="px-3 py-2 text-center" />
                              <th className="px-3 py-2 text-right">Giá mới</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-amber-100/70 bg-white">
                            {catalogPreview.changedItems.slice(0, 100).map((it) => (
                              <tr key={it.productCode}>
                                <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                                  {it.productCode}
                                </td>
                                <td className="px-3 py-2 text-slate-700">{it.productName}</td>
                                <td className="px-3 py-2 text-right font-mono text-slate-500 line-through">
                                  {formatCurrencyVnd(it.oldPrice)}
                                </td>
                                <td className="px-1 py-2 text-center text-amber-600">
                                  <ArrowRight className="inline h-3.5 w-3.5" />
                                </td>
                                <td className="px-3 py-2 text-right font-mono font-semibold text-amber-800">
                                  {formatCurrencyVnd(it.sellingPrice)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {catalogPreview.newItems.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
                        Mã hàng mới chưa có ({catalogPreview.newItems.length})
                      </h3>
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-emerald-200/80">
                        <table className="min-w-full divide-y divide-emerald-100 text-left text-xs">
                          <thead className="sticky top-0 bg-emerald-50 text-emerald-900">
                            <tr>
                              <th className="px-3 py-2">Mã hàng</th>
                              <th className="px-3 py-2">Mã vạch</th>
                              <th className="px-3 py-2">Tên Hàng</th>
                              <th className="px-3 py-2">ĐVT</th>
                              <th className="px-3 py-2 text-right">Giá bán</th>
                              <th className="px-3 py-2">Nhà cung cấp</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-100/70 bg-white">
                            {catalogPreview.newItems.slice(0, 100).map((it) => (
                              <tr key={it.productCode}>
                                <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                                  {it.productCode}
                                </td>
                                <td className="px-3 py-2 font-mono text-slate-600">
                                  {it.barcode || '—'}
                                </td>
                                <td className="px-3 py-2 text-slate-800">{it.productName}</td>
                                <td className="px-3 py-2 text-slate-600">{it.unit || '—'}</td>
                                <td className="px-3 py-2 text-right font-mono font-semibold text-emerald-700">
                                  {formatCurrencyVnd(it.sellingPrice)}
                                </td>
                                <td className="px-3 py-2 text-slate-600">
                                  {it.supplierName || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <span className="text-xs text-slate-500">
                Khi xác nhận, hệ thống tự động đồng bộ sang Hạn sử dụng hàng hoá và Chương trình khuyến mãi.
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setCatalogPreview(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Đóng
                </button>
                {catalogPreview.newItems.length + catalogPreview.changedItems.length > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleConfirmCatalogImport}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {saving
                        ? 'Đang cập nhật & đồng bộ...'
                        : `Xác nhận cập nhật (${catalogPreview.newItems.length + catalogPreview.changedItems.length} mã)`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SMART DIFF PREVIEW MODAL: CHÍNH SÁCH ĐỔI TRẢ NCC                      */}
      {/* ===================================================================== */}
      {policyPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Kết quả lọc thông minh Chính sách đổi trả NCC
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  File: <span className="font-medium text-slate-700">{policyPreview.fileName}</span> · Tổng{' '}
                  {policyPreview.totalRows} dòng đọc được (đối chiếu theo Tên NCC HT)
                  {policyPreview.duplicateInFileCount > 0 &&
                    ` · ${policyPreview.duplicateInFileCount} dòng trùng Tên NCC HT trong file (lấy dòng sau)`}
                  {policyPreview.invalidCount > 0 &&
                    ` · ${policyPreview.invalidCount} dòng thiếu Tên NCC HT đã bỏ qua`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPolicyPreview(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-6">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                  <p className="text-xs font-medium text-emerald-700">Tên NCC HT mới chưa có</p>
                  <p className="mt-1 text-2xl font-bold text-emerald-900">
                    {policyPreview.newItems.length}
                  </p>
                  <p className="mt-0.5 text-xs text-emerald-700">Sẽ được thêm mới vào kho</p>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                  <p className="text-xs font-medium text-amber-800">NCC thay đổi Đổi trả SP</p>
                  <p className="mt-1 text-2xl font-bold text-amber-950">
                    {policyPreview.changedItems.length}
                  </p>
                  <p className="mt-0.5 text-xs text-amber-800">Sẽ cập nhật nội dung đổi trả SP</p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <p className="text-xs font-medium text-slate-600">Không đổi (đã lọc bỏ)</p>
                  <p className="mt-1 text-2xl font-bold text-slate-800">
                    {policyPreview.unchangedCount}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">Không ghi lại để giảm tải thời gian</p>
                </div>
              </div>

              {policyPreview.newItems.length === 0 && policyPreview.changedItems.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-6 text-center text-sm text-slate-600">
                  Toàn bộ chính sách đổi trả theo Tên NCC HT đều khớp với dữ liệu hiện tại và không có Tên NCC HT mới. Hệ thống không cần ghi cập nhật.
                </div>
              ) : (
                <>
                  {policyPreview.changedItems.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-800">
                        NCC thay đổi Đổi trả SP ({policyPreview.changedItems.length})
                      </h3>
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-amber-200/80">
                        <table className="min-w-full divide-y divide-amber-100 text-left text-xs">
                          <thead className="sticky top-0 bg-amber-50 text-amber-900">
                            <tr>
                              <th className="px-3 py-2">Tên NCC HT</th>
                              <th className="px-3 py-2">Đổi trả SP cũ</th>
                              <th className="px-3 py-2">Đổi trả SP mới</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-amber-100/70 bg-white">
                            {policyPreview.changedItems.slice(0, 100).map((it) => (
                              <tr key={it.systemSupplierName}>
                                <td className="px-3 py-2 font-mono font-semibold text-sky-800">
                                  {it.systemSupplierName}
                                </td>
                                <td className="px-3 py-2 text-slate-500">
                                  {it.oldReturnPolicy || '—'}
                                </td>
                                <td className="px-3 py-2 font-medium text-amber-900">
                                  {it.returnPolicy || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {policyPreview.newItems.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
                        Tên NCC HT mới chưa có ({policyPreview.newItems.length})
                      </h3>
                      <div className="max-h-56 overflow-y-auto rounded-xl border border-emerald-200/80">
                        <table className="min-w-full divide-y divide-emerald-100 text-left text-xs">
                          <thead className="sticky top-0 bg-emerald-50 text-emerald-900">
                            <tr>
                              <th className="px-3 py-2">Ngành hàng</th>
                              <th className="px-3 py-2">Tên NCC</th>
                              <th className="px-3 py-2">Tên NCC HT</th>
                              <th className="px-3 py-2">Tên hàng hoá</th>
                              <th className="px-3 py-2">Đổi trả SP</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-100/70 bg-white">
                            {policyPreview.newItems.slice(0, 100).map((it) => (
                              <tr key={it.systemSupplierName}>
                                <td className="px-3 py-2 text-slate-700">{it.category || '—'}</td>
                                <td className="px-3 py-2 text-slate-800">{it.supplierName || '—'}</td>
                                <td className="px-3 py-2 font-mono font-semibold text-emerald-800">
                                  {it.systemSupplierName}
                                </td>
                                <td className="px-3 py-2 text-slate-700">{it.productName || '—'}</td>
                                <td className="px-3 py-2 text-slate-800">{it.returnPolicy || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <span className="text-xs text-slate-500">
                Khi xác nhận, hệ thống tự động đồng bộ chính sách đổi trả sang các phân hệ liên kết.
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setPolicyPreview(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Đóng
                </button>
                {policyPreview.newItems.length + policyPreview.changedItems.length > 0 && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleConfirmPolicyImport}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {saving
                        ? 'Đang cập nhật & đồng bộ...'
                        : `Xác nhận cập nhật (${policyPreview.newItems.length + policyPreview.changedItems.length} NCC)`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MANUAL MODAL: DANH MỤC HÀNG                                           */}
      {/* ===================================================================== */}
      {showCatalogModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={handleSaveCatalogItem}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h2 className="text-base font-bold text-slate-900">
                {editingCatalog ? 'Chỉnh sửa mã hàng' : 'Thêm mã hàng mới'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCatalogModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 p-6 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">STT</label>
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={cStt}
                  onChange={(e) => setCStt(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Mã hàng <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={cProductCode}
                  onChange={(e) => setCProductCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Mã vạch</label>
                <input
                  type="text"
                  maxLength={64}
                  value={cBarcode}
                  onChange={(e) => setCBarcode(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Đơn vị tính</label>
                <input
                  type="text"
                  maxLength={40}
                  value={cUnit}
                  onChange={(e) => setCUnit(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên Hàng <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={cProductName}
                  onChange={(e) => setCProductName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Giá bán (VNĐ)</label>
                <input
                  type="number"
                  min={0}
                  max={1000000000}
                  value={cSellingPrice}
                  onChange={(e) => setCSellingPrice(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Nhà cung cấp</label>
                <input
                  type="text"
                  maxLength={160}
                  value={cSupplierName}
                  onChange={(e) => setCSupplierName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setShowCatalogModal(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Huỷ
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                {saving ? 'Đang lưu...' : 'Lưu mã hàng'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* MANUAL MODAL: CHÍNH SÁCH ĐỔI TRẢ NCC                                  */}
      {/* ===================================================================== */}
      {showPolicyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={handleSavePolicyItem}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h2 className="text-base font-bold text-slate-900">
                {editingPolicy ? 'Chỉnh sửa chính sách đổi trả NCC' : 'Thêm chính sách đổi trả NCC'}
              </h2>
              <button
                type="button"
                onClick={() => setShowPolicyModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 p-6 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">STT</label>
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={pStt}
                  onChange={(e) => setPStt(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Ngành hàng</label>
                <input
                  type="text"
                  maxLength={120}
                  value={pCategory}
                  onChange={(e) => setPCategory(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Tên NCC</label>
                <input
                  type="text"
                  maxLength={160}
                  value={pSupplierName}
                  onChange={(e) => setPSupplierName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên NCC HT <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={160}
                  value={pSystemSupplierName}
                  onChange={(e) => setPSystemSupplierName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Tên hàng hoá</label>
                <input
                  type="text"
                  maxLength={240}
                  value={pProductName}
                  onChange={(e) => setPProductName(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">Đổi trả SP</label>
                <textarea
                  rows={3}
                  maxLength={600}
                  value={pReturnPolicy}
                  onChange={(e) => setPReturnPolicy(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                onClick={() => setShowPolicyModal(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Huỷ
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                {saving ? 'Đang lưu...' : 'Lưu chính sách'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================================================================== */}
      {/* CONFIRMATION MODAL: XOÁ NHIỀU MỤC / XOÁ TẤT CẢ                        */}
      {/* ===================================================================== */}
      {bulkDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start gap-3 border-b border-slate-200 px-6 py-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-bold text-slate-900">
                  {bulkDeleteConfirm.title}
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {bulkDeleteConfirm.description}
                </p>
              </div>
            </div>

            <div className="bg-amber-50/70 px-6 py-3 text-xs leading-relaxed text-amber-900">
              Thao tác này không thể hoàn tác. Các dữ liệu đã lưu ở Hạn sử dụng, Chương trình khuyến mãi và Đổi trả hàng hoá vẫn được giữ nguyên.
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => setBulkDeleteConfirm(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Huỷ
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmBulkDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {saving
                    ? 'Đang xoá...'
                    : `Xác nhận xoá (${bulkDeleteConfirm.ids.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
