import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Download,
  FileSpreadsheet,
  Minus,
  Plus,
  Printer,
  Save,
  ScanLine,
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
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  BarcodeScannerModal,
  ContinuousScanEntry,
} from '../components/BarcodeScannerModal';
import { BarcodeSvg } from '../components/BarcodeSvg';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import {
  db,
  generateSafeId,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  clampNum,
  clampStr,
  formatVnDate,
  sanitizeDateStr,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import { BarcodeBatch, TPCN_CATEGORIES } from '../types';

interface BarcodeModuleProps {
  data: WorkspaceData;
}

export function BarcodeModule({ data }: BarcodeModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('barcode', 'edit');
  const canManage = hasPerm('barcode', 'manage');

  const [scanMode, setScanMode] = useState<'batch' | 'continuous'>('batch');
  const [scanInput, setScanInput] = useState('');
  const [selectedBatchFilter, setSelectedBatchFilter] = useState<string>('all');
  const [selectedUserFilter, setSelectedUserFilter] = useState<string>('all');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerInitialMode, setScannerInitialMode] = useState<'single' | 'continuous'>(
    'single'
  );
  const [showAddModal, setShowAddModal] = useState(false);
  const [showDeleteBatchModal, setShowDeleteBatchModal] = useState(false);
  const [deleteTargetBatch, setDeleteTargetBatch] = useState<string>('');
  const [deleteOnlySelectedUser, setDeleteOnlySelectedUser] = useState(false);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [printMode, setPrintMode] = useState(false);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Continuous scan queue (only stores barcode & quantity)
  const [continuousQueue, setContinuousQueue] = useState<ContinuousScanEntry[]>([]);
  const [manualBarcode, setManualBarcode] = useState('');
  const [manualQty, setManualQty] = useState(1);
  const [savingContinuous, setSavingContinuous] = useState(false);
  const scanInputRef = useRef<HTMLInputElement | null>(null);

  // Full batch form states
  const [batchCode, setBatchCode] = useState(`LOT-${todayIsoDate().replace(/-/g, '')}`);
  const [productCode, setProductCode] = useState('');
  const [barcode, setBarcode] = useState('');
  const [barcodeFormat, setBarcodeFormat] = useState<'CODE128' | 'EAN13'>('CODE128');
  const [productName, setProductName] = useState('');
  const [category, setCategory] = useState<string>(TPCN_CATEGORIES[0]);
  const [unit, setUnit] = useState('Hộp');
  const [quantity, setQuantity] = useState(1);
  const [mfgDate, setMfgDate] = useState('');
  const [expDate, setExpDate] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [notes, setNotes] = useState('');

  const batchGroups = useMemo(() => {
    const set = new Set<string>();
    data.barcodeBatches.forEach((b) => {
      if (b.batchCode.trim()) set.add(b.batchCode.trim());
    });
    return Array.from(set).sort();
  }, [data.barcodeBatches]);

  const batchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    data.barcodeBatches.forEach((b) => {
      const key = b.batchCode.trim() || '__quick__';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [data.barcodeBatches]);

  const quickScanCount = batchCounts.get('__quick__') ?? 0;

  const staffNameByUid = useMemo(() => {
    const map = new Map<string, string>();
    staffList.forEach((s) => {
      if (s.uid && s.displayName) {
        map.set(s.uid, s.displayName);
      }
    });
    if (firebaseUser?.uid && (account?.displayName || firebaseUser.displayName)) {
      if (!map.has(firebaseUser.uid)) {
        map.set(
          firebaseUser.uid,
          account?.displayName || firebaseUser.displayName || 'Tôi'
        );
      }
    }
    return map;
  }, [staffList, firebaseUser, account]);

  const userFilterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    data.barcodeBatches.forEach((b) => {
      if (b.createdBy) {
        counts.set(b.createdBy, (counts.get(b.createdBy) ?? 0) + 1);
      }
    });
    return Array.from(counts.entries())
      .map(([uid, count]) => {
        const baseName = staffNameByUid.get(uid) || `Nhân sự (${uid.slice(0, 6)})`;
        const label =
          firebaseUser?.uid === uid ? `${baseName} (Tôi)` : baseName;
        return { uid, label, count };
      })
      .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  }, [data.barcodeBatches, staffNameByUid, firebaseUser]);

  const filteredItems = useMemo(() => {
    return data.barcodeBatches.filter((item) => {
      if (selectedBatchFilter === '__quick__') {
        if (item.batchCode.trim()) return false;
      } else if (
        selectedBatchFilter !== 'all' &&
        item.batchCode.trim() !== selectedBatchFilter
      ) {
        return false;
      }
      if (
        selectedUserFilter !== 'all' &&
        item.createdBy !== selectedUserFilter
      ) {
        return false;
      }
      if (scanMode === 'batch' && scanInput.trim()) {
        const q = scanInput.trim().toLowerCase();
        return (
          item.barcode.toLowerCase().includes(q) ||
          item.productCode.toLowerCase().includes(q) ||
          item.productName.toLowerCase().includes(q) ||
          item.batchCode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [
    data.barcodeBatches,
    selectedBatchFilter,
    selectedUserFilter,
    scanInput,
    scanMode,
  ]);

  const addToContinuousQueue = (rawCode: string, qtyDelta = 1) => {
    const cleanCode = clampStr(rawCode, 64);
    if (!cleanCode) return;
    const safeDelta = clampNum(qtyDelta, 1, 1000000);
    setContinuousQueue((prev) => {
      const existingIdx = prev.findIndex((item) => item.barcode === cleanCode);
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = {
          barcode: cleanCode,
          quantity: clampNum(next[existingIdx].quantity + safeDelta, 1, 1000000),
        };
        return next;
      }
      return [{ barcode: cleanCode, quantity: safeDelta }, ...prev];
    });
    setScanNotice(`Đã ghi nhận vào phiên quét liên tục: ${cleanCode} (+${safeDelta})`);
  };

  const updateContinuousQty = (targetBarcode: string, nextQty: number) => {
    const safeQty = clampNum(nextQty, 1, 1000000);
    setContinuousQueue((prev) =>
      prev.map((item) =>
        item.barcode === targetBarcode ? { ...item, quantity: safeQty } : item
      )
    );
  };

  const removeContinuousItem = (targetBarcode: string) => {
    setContinuousQueue((prev) =>
      prev.filter((item) => item.barcode !== targetBarcode)
    );
  };

  const handleSaveContinuous = async () => {
    if (!firebaseUser || !canEdit || continuousQueue.length === 0) return;
    setSavingContinuous(true);
    const members = sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50);
    const totalCount = continuousQueue.length;
    const totalUnits = continuousQueue.reduce((sum, i) => sum + i.quantity, 0);

    try {
      const chunkSize = 200;
      for (let i = 0; i < continuousQueue.length; i += chunkSize) {
        const slice = continuousQueue.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const item of slice) {
          const cleanCode = clampStr(item.barcode, 64);
          if (!cleanCode) continue;
          const id = generateSafeId('bc');
          const format = /^\d{13}$/.test(cleanCode) ? 'EAN13' : 'CODE128';
          batch.set(doc(db, 'barcodeBatches', id), {
            batchCode: '',
            productCode: '',
            barcode: cleanCode,
            barcodeFormat: format,
            productName: '',
            category: '',
            unit: '',
            quantity: clampNum(item.quantity, 1, 1000000),
            mfgDate: '',
            expDate: '',
            supplierName: '',
            scanCount: 1,
            notes: '',
            memberUids: members,
            createdBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }
      setContinuousQueue([]);
      setScannerOpen(false);
      setScanNotice(
        `Đã lưu ${totalCount} mã vạch (tổng SL: ${totalUnits}) vào hệ thống.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'barcodeBatches');
    } finally {
      setSavingContinuous(false);
    }
  };

  const handleBarcodeDetected = async (code: string) => {
    if (scanMode === 'continuous') {
      addToContinuousQueue(code, 1);
      return;
    }

    setScanInput(code);
    const matched = data.barcodeBatches.find(
      (b) => b.barcode.toLowerCase() === code.toLowerCase()
    );
    if (matched) {
      const detailLabel = matched.productName
        ? `${matched.productName}${matched.batchCode ? ` (Lô ${matched.batchCode})` : ''}`
        : `SL: ${matched.quantity}`;
      setScanNotice(`Đã quét mã ${matched.barcode} · ${detailLabel}`);
      if (canEdit) {
        try {
          await updateDoc(doc(db, 'barcodeBatches', matched.id), {
            scanCount: matched.scanCount + 1,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking increment
        }
      }
    } else if (canEdit) {
      setScanNotice(
        `Mã vạch "${code}" chưa có trong danh sách. Đã điền sẵn để tạo mới.`
      );
      setBarcode(code);
      setProductCode('');
      setShowAddModal(true);
    } else {
      setScanNotice(`Không tìm thấy mã vạch "${code}" trong hệ thống.`);
    }
  };

  const handleScanEnter = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = scanInput.trim();
    if (!clean) return;
    if (scanMode === 'continuous') {
      addToContinuousQueue(clean, 1);
      setScanInput('');
      scanInputRef.current?.focus();
      return;
    }
    void handleBarcodeDetected(clean);
  };

  const handleAddManualContinuous = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualBarcode.trim()) return;
    addToContinuousQueue(manualBarcode, manualQty);
    setManualBarcode('');
    setManualQty(1);
  };

  const openScanner = (targetMode: 'single' | 'continuous') => {
    setScannerInitialMode(targetMode);
    if (targetMode === 'continuous') {
      setScanMode('continuous');
    }
    setScannerOpen(true);
  };

  const handleSaveBarcode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    const cleanBarcode = clampStr(barcode, 64);
    if (!cleanBarcode) return;
    setSaving(true);
    const id = generateSafeId('bc');
    try {
      await setDoc(doc(db, 'barcodeBatches', id), {
        batchCode: clampStr(batchCode, 64),
        productCode: clampStr(productCode, 64),
        barcode: cleanBarcode,
        barcodeFormat,
        productName: clampStr(productName, 160),
        category: productName.trim() ? clampStr(category, 80) : '',
        unit: productName.trim() || unit.trim() ? clampStr(unit, 40) : '',
        quantity: clampNum(quantity, 0, 1000000),
        mfgDate: sanitizeDateStr(mfgDate, ''),
        expDate: sanitizeDateStr(expDate, ''),
        supplierName: clampStr(supplierName, 120),
        scanCount: 1,
        notes: clampStr(notes, 300),
        memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
        createdBy: firebaseUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setShowAddModal(false);
      setProductCode('');
      setBarcode('');
      setProductName('');
      setNotes('');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `barcodeBatches/${id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteItem = async (item: BarcodeBatch) => {
    if (!canManage) return;
    try {
      await deleteDoc(doc(db, 'barcodeBatches', item.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `barcodeBatches/${item.id}`);
    }
  };

  const openDeleteBatchModal = () => {
    if (!canManage) return;
    const defaultTarget =
      selectedBatchFilter !== 'all'
        ? selectedBatchFilter
        : batchGroups[0] || (quickScanCount > 0 ? '__quick__' : '');
    if (!defaultTarget) return;
    setDeleteTargetBatch(defaultTarget);
    setDeleteOnlySelectedUser(false);
    setShowDeleteBatchModal(true);
  };

  const itemsPendingBatchDelete = useMemo(() => {
    if (!deleteTargetBatch) return [];
    return data.barcodeBatches.filter((item) => {
      const matchesLot =
        deleteTargetBatch === '__quick__'
          ? !item.batchCode.trim()
          : item.batchCode.trim() === deleteTargetBatch;
      if (!matchesLot) return false;
      if (deleteOnlySelectedUser && selectedUserFilter !== 'all') {
        return item.createdBy === selectedUserFilter;
      }
      return true;
    });
  }, [
    data.barcodeBatches,
    deleteTargetBatch,
    deleteOnlySelectedUser,
    selectedUserFilter,
  ]);

  const handleConfirmDeleteBatch = async () => {
    if (!canManage || itemsPendingBatchDelete.length === 0) return;
    setDeletingBatch(true);
    const targets = [...itemsPendingBatchDelete];
    const targetLabel =
      deleteTargetBatch === '__quick__'
        ? 'Quét nhanh / Liên tục'
        : `Lô ${deleteTargetBatch}`;
    try {
      const chunkSize = 200;
      for (let i = 0; i < targets.length; i += chunkSize) {
        const slice = targets.slice(i, i + chunkSize);
        const batch = writeBatch(db);
        for (const item of slice) {
          batch.delete(doc(db, 'barcodeBatches', item.id));
        }
        await batch.commit();
      }
      setShowDeleteBatchModal(false);
      if (
        selectedBatchFilter === deleteTargetBatch &&
        (!deleteOnlySelectedUser || selectedUserFilter === 'all')
      ) {
        setSelectedBatchFilter('all');
      }
      setScanNotice(`Đã xoá ${targets.length} bản ghi thuộc ${targetLabel}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'barcodeBatches');
    } finally {
      setDeletingBatch(false);
    }
  };

  const handleExportBatchExcel = (format: 'xlsx' | 'csv') => {
    const labelBatch =
      selectedBatchFilter === 'all'
        ? 'tat-ca-lo'
        : selectedBatchFilter === '__quick__'
          ? 'quet-nhanh'
          : selectedBatchFilter;
    const rows = filteredItems.map((b) => ({
      'Mã lô': b.batchCode,
      'Mã hàng': b.productCode,
      'Mã vạch': b.barcode,
      'Chuẩn mã': b.barcodeFormat,
      'Tên sản phẩm': b.productName,
      'Ngành hàng': b.category,
      'ĐVT': b.unit,
      'Số lượng': b.quantity,
      'NSX': b.mfgDate ? formatVnDate(b.mfgDate) : '',
      'HSD': b.expDate ? formatVnDate(b.expDate) : '',
      'Nhà cung cấp': b.supplierName,
      'Số lượt quét': b.scanCount,
      'Người quét / tạo': b.createdBy
        ? staffNameByUid.get(b.createdBy) || b.createdBy
        : '',
      'Ghi chú': b.notes,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'MaVachTheoLo');
    if (format === 'csv') {
      XLSX.writeFile(wb, `ma-vach-lo-${labelBatch}.csv`, { bookType: 'csv' });
    } else {
      XLSX.writeFile(wb, `ma-vach-lo-${labelBatch}.xlsx`);
    }
  };

  const totalContinuousUnits = continuousQueue.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="space-y-6">
      {/* Scanner & Export Bar */}
      <div className="no-print rounded-xl border border-slate-200/80 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-slate-100/90 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setScanMode('batch')}
              className={`rounded-lg px-3 py-1.5 transition-colors duration-150 whitespace-nowrap shrink-0 ${
                scanMode === 'batch'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Chế độ thường (Theo lô)
            </button>
            <button
              type="button"
              onClick={() => setScanMode('continuous')}
              className={`rounded-lg px-3 py-1.5 transition-colors duration-150 whitespace-nowrap shrink-0 ${
                scanMode === 'continuous'
                  ? 'bg-white text-sky-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Quét liên tục (Chỉ Mã vạch &amp; Số lượng)
            </button>
          </div>

          <button
            type="button"
            onClick={() => openScanner('continuous')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/20 bg-sky-50 px-3.5 py-1.5 text-xs font-semibold text-sky-800 transition-colors duration-150 hover:bg-sky-100 whitespace-nowrap shrink-0"
          >
            <Camera className="h-4 w-4" />
            <span>Mở Camera quét liên tục</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <form onSubmit={handleScanEnter} className="flex flex-1 min-w-[260px] gap-2">
            <div className="relative flex-1">
              <ScanLine className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                ref={scanInputRef}
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={
                  scanMode === 'continuous'
                    ? 'Quét liên tục bằng máy quét USB hoặc gõ mã vạch rồi nhấn Enter (+1)...'
                    : 'Quét mã vạch bằng máy quét USB hoặc nhập mã hàng / tên sản phẩm...'
                }
                className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
            >
              {scanMode === 'continuous' ? 'Quét (+1)' : 'Tra cứu'}
            </button>
            <button
              type="button"
              onClick={() =>
                openScanner(scanMode === 'continuous' ? 'continuous' : 'single')
              }
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Camera className="h-4 w-4 text-sky-700" />
              <span>Quét Camera</span>
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedBatchFilter}
              onChange={(e) => setSelectedBatchFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              aria-label="Lọc theo lô"
            >
              <option value="all">Tất cả lô ({data.barcodeBatches.length})</option>
              {quickScanCount > 0 && (
                <option value="__quick__">
                  Quét nhanh / Liên tục ({quickScanCount})
                </option>
              )}
              {batchGroups.map((b) => (
                <option key={b} value={b}>
                  Lô: {b} ({batchCounts.get(b) ?? 0})
                </option>
              ))}
            </select>

            <div className="relative flex items-center">
              <User className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
              <select
                value={selectedUserFilter}
                onChange={(e) => setSelectedUserFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-3 text-sm text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                aria-label="Lọc theo nhân sự"
              >
                <option value="all">Tất cả nhân sự</option>
                {userFilterOptions.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.label} ({u.count})
                  </option>
                ))}
              </select>
            </div>

            {canManage && (batchGroups.length > 0 || quickScanCount > 0) && (
              <button
                type="button"
                onClick={openDeleteBatchModal}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 transition-colors duration-150 hover:bg-red-100 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-4 w-4" />
                <span>Xoá lô</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleExportBatchExcel('xlsx')}
              disabled={filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-4 w-4 text-sky-700" />
              <span>Xuất lô Excel</span>
            </button>

            <button
              type="button"
              onClick={() => handleExportBatchExcel('csv')}
              disabled={filteredItems.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>Xuất CSV</span>
            </button>

            <button
              type="button"
              onClick={() => setPrintMode(!printMode)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                printMode
                  ? 'border-sky-700/20 bg-sky-50 text-sky-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Printer className="h-4 w-4" />
              <span>{printMode ? 'Xem dạng bảng' : 'Phiếu tem mã vạch'}</span>
            </button>

            {canEdit && (
              <button
                type="button"
                onClick={() => setShowAddModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Thêm vào lô</span>
              </button>
            )}
          </div>
        </div>

        {scanNotice && (
          <div className="flex items-center justify-between rounded-xl border border-sky-200/80 bg-sky-50/80 px-3.5 py-2 text-xs text-sky-900">
            <span>{scanNotice}</span>
            <button
              type="button"
              onClick={() => setScanNotice(null)}
              className="rounded-lg p-1 text-sky-700 transition-colors hover:bg-sky-100 hover:text-sky-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Continuous Scan Queue Panel (Only Barcode & Quantity) */}
      {(scanMode === 'continuous' || continuousQueue.length > 0) && (
        <div className="no-print overflow-hidden rounded-xl border border-slate-200/80 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Phiên quét liên tục (Mã vạch &amp; Số lượng)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Chỉ cần lưu mã vạch và số lượng, không cần nhập thông tin lô hay sản phẩm khác ·{' '}
                <span className="font-mono font-semibold text-slate-800 tabular-nums">
                  {continuousQueue.length} mã
                </span>{' '}
                / Tổng SL:{' '}
                <span className="font-mono font-semibold text-sky-700 tabular-nums">
                  {totalContinuousUnits}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {continuousQueue.length > 0 && (
                <button
                  type="button"
                  onClick={() => setContinuousQueue([])}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  Xoá phiên quét
                </button>
              )}
              {canEdit && (
                <button
                  type="button"
                  onClick={() => void handleSaveContinuous()}
                  disabled={savingContinuous || continuousQueue.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>
                    {savingContinuous
                      ? 'Đang lưu...'
                      : `Lưu vào hệ thống (${continuousQueue.length} mã)`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Quick Manual Entry (Barcode + Qty only) */}
          <form
            onSubmit={handleAddManualContinuous}
            className="flex flex-wrap items-end gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3"
          >
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-slate-600">
                Mã vạch
              </label>
              <input
                type="text"
                maxLength={64}
                value={manualBarcode}
                onChange={(e) => setManualBarcode(e.target.value)}
                placeholder="Nhập hoặc quét mã vạch..."
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            </div>
            <div className="w-28">
              <label className="block text-xs font-medium text-slate-600">
                Số lượng
              </label>
              <input
                type="number"
                min={1}
                max={1000000}
                value={manualQty}
                onChange={(e) => setManualQty(Math.max(1, Number(e.target.value) || 1))}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-mono tabular-nums transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4 text-sky-700" />
              <span>Thêm nhanh</span>
            </button>
          </form>

          {continuousQueue.length === 0 ? (
            <div className="px-5 py-6 text-center text-xs text-slate-500">
              Chưa có mã vạch nào trong phiên quét. Dùng Camera (căn vào vạch scan đỏ) hoặc máy quét USB để quét liên tục.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-5 py-2.5">Mã vạch</th>
                    <th className="px-5 py-2.5 text-right">Số lượng</th>
                    <th className="px-5 py-2.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {continuousQueue.map((item) => (
                    <tr key={item.barcode} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-5 py-2.5 font-mono text-sm font-semibold text-slate-900">
                        {item.barcode}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateContinuousQty(
                                item.barcode,
                                Math.max(1, item.quantity - 1)
                              )
                            }
                            className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 transition-colors hover:bg-slate-100"
                            aria-label="Giảm số lượng"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={1000000}
                            value={item.quantity}
                            onChange={(e) =>
                              updateContinuousQty(
                                item.barcode,
                                Math.max(1, Number(e.target.value) || 1)
                              )
                            }
                            className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-center font-mono text-sm tabular-nums transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateContinuousQty(item.barcode, item.quantity + 1)
                            }
                            className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 transition-colors hover:bg-slate-100"
                            aria-label="Tăng số lượng"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => removeContinuousItem(item.barcode)}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                          title="Xoá khỏi phiên"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Content View: Table OR Printable Barcode Batch Sheet */}
      {printMode ? (
        <div className="rounded-xl border border-slate-200/80 bg-white p-6">
          <div className="no-print mb-5 flex items-center justify-between border-b border-slate-200/80 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Mẫu xuất tem mã vạch theo lô ({filteredItems.length} mẫu)
              </h2>
              <p className="text-xs text-slate-500">
                Sử dụng nút In để xuất file PDF hoặc in trực tiếp ra giấy tem nhãn
              </p>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
            >
              <Printer className="h-4 w-4" />
              <span>In / Lưu file PDF mã vạch</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const metaParts = [
                item.batchCode ? `Lô: ${item.batchCode}` : null,
                item.productCode ? `Mã: ${item.productCode}` : null,
                `SL: ${item.quantity}${item.unit ? ` ${item.unit}` : ''}`,
              ].filter(Boolean);
              const dateParts = [
                item.mfgDate ? `NSX: ${formatVnDate(item.mfgDate)}` : null,
                item.expDate ? `HSD: ${formatVnDate(item.expDate)}` : null,
              ].filter(Boolean);

              return (
                <div
                  key={item.id}
                  className="flex flex-col items-center justify-between rounded-lg border border-slate-200 bg-white p-4 text-center"
                >
                  <div className="w-full text-left">
                    <p className="truncate text-xs font-semibold text-slate-900">
                      {item.productName || `Mã vạch ${item.barcode}`}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-slate-500">
                      {metaParts.join(' · ')}
                    </p>
                  </div>
                  <div className="my-2">
                    <BarcodeSvg
                      value={item.barcode}
                      format={item.barcodeFormat}
                      height={46}
                      width={1.5}
                    />
                  </div>
                  {dateParts.length > 0 && (
                    <div className="w-full border-t border-slate-100 pt-1.5 font-mono text-xs text-slate-500">
                      {dateParts.join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
          {filteredItems.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Chưa có dữ liệu mã vạch nào trong danh sách được chọn.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Lô hàng</th>
                    <th className="px-4 py-3">Sản phẩm &amp; Ngành hàng</th>
                    <th className="px-4 py-3">Mã vạch hiển thị</th>
                    <th className="px-4 py-3 text-right">Số lượng</th>
                    <th className="px-4 py-3">Hạn dùng (HSD)</th>
                    <th className="px-4 py-3 text-right">Lượt quét</th>
                    <th className="px-4 py-3 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => {
                    const creatorName = item.createdBy
                      ? staffNameByUid.get(item.createdBy) ||
                        `Nhân sự (${item.createdBy.slice(0, 6)})`
                      : null;
                    const detailParts = [
                      item.productCode ? `Mã ${item.productCode}` : null,
                      item.category || null,
                      item.supplierName ? `NCC ${item.supplierName}` : null,
                      creatorName ? `Quét bởi: ${creatorName}` : null,
                    ].filter(Boolean);

                    return (
                      <tr key={item.id} className="transition-colors hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-800">
                          {item.batchCode || '—'}
                        </td>
                        <td className="px-4 py-3">
                          {item.productName ? (
                            <>
                              <div className="font-medium text-slate-900">
                                {item.productName}
                              </div>
                              {detailParts.length > 0 && (
                                <div className="text-xs text-slate-500">
                                  {detailParts.join(' · ')}
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <div className="font-mono text-xs font-semibold text-slate-900">
                                {item.barcode}
                              </div>
                              <div className="text-xs text-slate-500">
                                Quét nhanh (chỉ lưu mã vạch &amp; SL)
                                {creatorName ? ` · Quét bởi: ${creatorName}` : ''}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="px-4 py-2">
                          <BarcodeSvg
                            value={item.barcode}
                            format={item.barcodeFormat}
                            height={30}
                            width={1.2}
                          />
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                          {item.quantity}
                          {item.unit ? ` ${item.unit}` : ''}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                          {item.expDate ? formatVnDate(item.expDate) : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                          {item.scanCount}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => handleDeleteItem(item)}
                              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                              title="Xoá bản ghi"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <BarcodeScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={handleBarcodeDetected}
        initialMode={scannerInitialMode}
        continuousItems={continuousQueue}
        onContinuousDetected={(code) => addToContinuousQueue(code, 1)}
        onUpdateContinuousQty={updateContinuousQty}
        onRemoveContinuousItem={removeContinuousItem}
        onClearContinuous={() => setContinuousQueue([])}
        onSaveContinuous={handleSaveContinuous}
        savingContinuous={savingContinuous}
        canSave={canEdit}
      />

      {/* Add Barcode Batch Item Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Thêm mã vạch sản phẩm
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Chỉ bắt buộc Mã vạch và Số lượng; các thông tin lô/sản phẩm khác có thể bỏ trống.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveBarcode} className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Mã vạch (Barcode) *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={64}
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Số lượng *
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      value={quantity}
                      onChange={(e) => setQuantity(Number(e.target.value))}
                      className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">ĐVT</label>
                    <input
                      type="text"
                      maxLength={40}
                      value={unit}
                      onChange={(e) => setUnit(e.target.value)}
                      placeholder="Không bắt buộc"
                      className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Mã lô hàng
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={batchCode}
                    onChange={(e) => setBatchCode(e.target.value)}
                    placeholder="Có thể bỏ trống"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Mã hàng (SKU)
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={productCode}
                    onChange={(e) => setProductCode(e.target.value)}
                    placeholder="Có thể bỏ trống"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Chuẩn mã vạch
                  </label>
                  <select
                    value={barcodeFormat}
                    onChange={(e) =>
                      setBarcodeFormat(e.target.value as 'CODE128' | 'EAN13')
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    <option value="CODE128">CODE128 (Linh hoạt SKU/Lô)</option>
                    <option value="EAN13">EAN13 (13 chữ số)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngành hàng
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  >
                    {TPCN_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Tên sản phẩm TPCN
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={productName}
                    onChange={(e) => setProductName(e.target.value)}
                    placeholder="Có thể bỏ trống nếu chỉ lưu mã vạch & số lượng"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngày sản xuất (NSX)
                  </label>
                  <input
                    type="date"
                    value={mfgDate}
                    onChange={(e) => setMfgDate(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Hạn sử dụng (HSD)
                  </label>
                  <input
                    type="date"
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Nhà cung cấp
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Ghi chú
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
              </div>

              {barcode.trim() && (
                <div className="flex flex-col items-center rounded-xl bg-slate-50/90 p-3">
                  <span className="mb-1 text-xs text-slate-500">Xem trước mã vạch</span>
                  <BarcodeSvg value={barcode} format={barcodeFormat} height={40} />
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800"
                >
                  {saving ? 'Đang lưu...' : 'Lưu mã vạch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Delete Batch Confirmation Modal */}
      {showDeleteBatchModal && canManage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-red-600" />
                <h3 className="text-base font-semibold text-slate-900">
                  Xoá lô mã vạch
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !deletingBatch && setShowDeleteBatchModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Chọn lô cần xoá *
                </label>
                <select
                  value={deleteTargetBatch}
                  onChange={(e) => setDeleteTargetBatch(e.target.value)}
                  disabled={deletingBatch}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  {quickScanCount > 0 && (
                    <option value="__quick__">
                      Quét nhanh / Liên tục ({quickScanCount} bản ghi)
                    </option>
                  )}
                  {batchGroups.map((b) => (
                    <option key={b} value={b}>
                      Lô: {b} ({batchCounts.get(b) ?? 0} bản ghi)
                    </option>
                  ))}
                </select>
              </div>

              {selectedUserFilter !== 'all' && (
                <label className="flex items-start gap-2.5 rounded-xl bg-slate-50/90 p-3 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={deleteOnlySelectedUser}
                    onChange={(e) => setDeleteOnlySelectedUser(e.target.checked)}
                    disabled={deletingBatch}
                    className="mt-0.5 rounded border-slate-300 text-red-600 focus:ring-red-600"
                  />
                  <span>
                    Chỉ xoá các bản ghi do{' '}
                    <span className="font-semibold text-slate-900">
                      {staffNameByUid.get(selectedUserFilter) ||
                        `Nhân sự (${selectedUserFilter.slice(0, 6)})`}
                    </span>{' '}
                    quét trong lô này (bỏ chọn để xoá toàn bộ lô).
                  </span>
                </label>
              )}

              <div className="rounded-xl border border-red-200/80 bg-red-50/80 px-3.5 py-2.5 text-xs text-red-800">
                Thao tác này sẽ xoá vĩnh viễn{' '}
                <span className="font-mono font-bold tabular-nums">
                  {itemsPendingBatchDelete.length}
                </span>{' '}
                bản ghi mã vạch và không thể khôi phục.
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowDeleteBatchModal(false)}
                  disabled={deletingBatch}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  Huỷ
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmDeleteBatch()}
                  disabled={deletingBatch || itemsPendingBatchDelete.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-red-700 disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>
                    {deletingBatch
                      ? 'Đang xoá...'
                      : `Xác nhận xoá (${itemsPendingBatchDelete.length})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
