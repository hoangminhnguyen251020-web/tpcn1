import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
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
  sanitizeStringList,
  sanitizeUidList,
} from '../lib/validation';
import { DEPARTMENTS, TPCN_CATEGORIES, TrainingSop } from '../types';

interface TrainingModuleProps {
  data: WorkspaceData;
}

export function TrainingModule({ data }: TrainingModuleProps) {
  const { firebaseUser, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canEdit = hasPerm('training', 'edit');
  const canManage = hasPerm('training', 'manage');

  const [categoryFilter, setCategoryFilter] = useState('all');
  const [selectedSop, setSelectedSop] = useState<TrainingSop | null>(null);
  const [showBuilder, setShowBuilder] = useState(false);
  const [editingSop, setEditingSop] = useState<TrainingSop | null>(null);
  const [saving, setSaving] = useState(false);

  // Builder form states
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>(TPCN_CATEGORIES[0]);
  const [targetRole, setTargetRole] = useState<string>(DEPARTMENTS[2]);
  const [summary, setSummary] = useState('');
  const [steps, setSteps] = useState<string[]>([
    'Bước 1: Kiểm tra bao bì, tem nhãn, ngày sản xuất (NSX) và hạn sử dụng (HSD) trước khi lên kệ.',
    'Bước 2: Sắp xếp hàng hoá theo nguyên tắc FEFO (hết hạn trước xuất trước) và kiểm tra điều kiện bảo quản.',
  ]);
  const [keyNotes, setKeyNotes] = useState('');
  const [referenceUrl, setReferenceUrl] = useState('');
  const [isPublished, setIsPublished] = useState(true);

  const visibleSops = useMemo(() => {
    return data.trainingSops
      .filter((s) => canEdit || s.isPublished)
      .filter((s) => (categoryFilter === 'all' ? true : s.category === categoryFilter));
  }, [data.trainingSops, canEdit, categoryFilter]);

  const activeSop = useMemo(() => {
    if (selectedSop) {
      return data.trainingSops.find((s) => s.id === selectedSop.id) || visibleSops[0] || null;
    }
    return visibleSops[0] || null;
  }, [selectedSop, data.trainingSops, visibleSops]);

  const openNewBuilder = () => {
    setEditingSop(null);
    setTitle('');
    setCategory(TPCN_CATEGORIES[0]);
    setTargetRole(DEPARTMENTS[2]);
    setSummary('');
    setSteps([
      'Kiểm tra bao bì nguyên vẹn, không móp méo/phồng hộp, đầy đủ tem nhãn và hạn sử dụng trước khi trưng bày.',
      'Thực hiện đảo hàng FEFO, ghi nhận nhiệt độ/độ ẩm khu vực bảo quản theo quy chuẩn ngành hàng.',
    ]);
    setKeyNotes('');
    setReferenceUrl('');
    setIsPublished(true);
    setShowBuilder(true);
  };

  const openEditBuilder = (sop: TrainingSop) => {
    setEditingSop(sop);
    setTitle(sop.title);
    setCategory(sop.category);
    setTargetRole(sop.targetRole);
    setSummary(sop.summary);
    setSteps(sop.steps.length > 0 ? [...sop.steps] : ['']);
    setKeyNotes(sop.keyNotes);
    setReferenceUrl(sop.referenceUrl);
    setIsPublished(sop.isPublished);
    setShowBuilder(true);
  };

  const insertStepAfter = (idx: number) => {
    if (steps.length >= 30) return;
    const next = [...steps];
    next.splice(idx + 1, 0, '');
    setSteps(next);
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[idx], next[target]] = [next[target], next[idx]];
    setSteps(next);
  };

  const removeStep = (idx: number) => {
    if (steps.length <= 1) return;
    setSteps(steps.filter((_, i) => i !== idx));
  };

  const handleSaveSop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSaving(true);
    const cleanSteps = sanitizeStringList(steps, 30, 400);

    try {
      if (editingSop) {
        await updateDoc(doc(db, 'trainingSops', editingSop.id), {
          title: clampStr(title, 160),
          category: clampStr(category, 80),
          targetRole: clampStr(targetRole, 80),
          summary: clampStr(summary, 500),
          steps: cleanSteps,
          keyNotes: clampStr(keyNotes, 800),
          referenceUrl: clampStr(referenceUrl, 300),
          isPublished,
          updatedAt: serverTimestamp(),
        });
      } else {
        const id = generateSafeId('sop');
        await setDoc(doc(db, 'trainingSops', id), {
          title: clampStr(title, 160),
          category: clampStr(category, 80),
          targetRole: clampStr(targetRole, 80),
          summary: clampStr(summary, 500),
          steps: cleanSteps,
          keyNotes: clampStr(keyNotes, 800),
          referenceUrl: clampStr(referenceUrl, 300),
          acknowledgedUids: [],
          isPublished,
          memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setShowBuilder(false);
    } catch (err) {
      handleFirestoreError(
        err,
        editingSop ? OperationType.UPDATE : OperationType.CREATE,
        'trainingSops'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAcknowledge = async (sop: TrainingSop) => {
    if (!firebaseUser) return;
    if (sop.acknowledgedUids.includes(firebaseUser.uid)) return;
    const nextUids = sanitizeUidList([...sop.acknowledgedUids, firebaseUser.uid], 50);
    try {
      await updateDoc(doc(db, 'trainingSops', sop.id), {
        acknowledgedUids: nextUids,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `trainingSops/${sop.id}`);
    }
  };

  const handleDeleteSop = async (sop: TrainingSop) => {
    try {
      await deleteDoc(doc(db, 'trainingSops', sop.id));
      if (selectedSop?.id === sop.id) setSelectedSop(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `trainingSops/${sop.id}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
          >
            <option value="all">Tất cả ngành hàng ({data.trainingSops.length})</option>
            {TPCN_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={openNewBuilder}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Lập quy trình ngành hàng</span>
          </button>
        )}
      </div>

      {visibleSops.length === 0 ? (
        <div className="rounded-xl border border-slate-200/80 bg-white p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
            <BookOpen className="h-6 w-6" />
          </div>
          <p className="mt-3 text-sm text-slate-600">
            Chưa có quy trình đào tạo nào cho ngành hàng đang chọn.
          </p>
          {canEdit && (
            <button
              type="button"
              onClick={openNewBuilder}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Tạo quy trình đầu tiên</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: SOP Directory */}
          <div className="space-y-2.5 lg:col-span-4">
            {visibleSops.map((sop) => {
              const isSelected = activeSop?.id === sop.id;
              const isAck =
                firebaseUser && sop.acknowledgedUids.includes(firebaseUser.uid);
              return (
                <button
                  key={sop.id}
                  type="button"
                  onClick={() => setSelectedSop(sop)}
                  className={`w-full rounded-xl border p-4 text-left transition-all duration-150 ${
                    isSelected
                      ? 'border-sky-600 bg-sky-50/40 ring-1 ring-sky-600/20'
                      : 'border-slate-200/80 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium text-sky-700">
                      {sop.category}
                    </span>
                    {isAck && (
                      <CheckCircle2
                        className="h-4 w-4 shrink-0 text-sky-700"
                        aria-label="Đã hoàn thành"
                      />
                    )}
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-900">
                    {sop.title}
                  </h3>
                  <p className="mt-1.5 text-xs text-slate-500">
                    {sop.steps.length} bước · Đã xác nhận:{' '}
                    <span className="font-mono tabular-nums">
                      {sop.acknowledgedUids.length}/{Math.max(1, staffList.length)}
                    </span>
                  </p>
                </button>
              );
            })}
          </div>

          {/* Right: SOP Reader & Step Tracker */}
          {activeSop && (
            <div className="rounded-xl border border-slate-200/80 bg-white p-6 lg:col-span-8">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200/80 pb-5">
                <div>
                  <p className="text-xs font-medium text-sky-700">
                    {activeSop.category} · Đối tượng: {activeSop.targetRole || 'Toàn bộ nhân sự'}
                    {!activeSop.isPublished ? ' · Bản nháp' : ''}
                  </p>
                  <h2 className="mt-1 text-xl font-bold tracking-tight text-slate-900">
                    {activeSop.title}
                  </h2>
                  {activeSop.summary && (
                    <p className="mt-2 text-sm leading-relaxed text-slate-600">
                      {activeSop.summary}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditBuilder(activeSop)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Chỉnh sửa / Chèn bước</span>
                    </button>
                  )}
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleDeleteSop(activeSop)}
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 transition-colors hover:border-red-300 hover:text-red-600"
                      title="Xoá quy trình"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Ordered Steps */}
              <div className="mt-6 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Quy trình thực hiện chi tiết
                </h3>
                <ol className="divide-y divide-slate-100 rounded-xl bg-slate-50/70">
                  {activeSop.steps.map((step, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-3.5 px-4 py-3.5"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-sky-200/80 bg-sky-50 font-mono text-xs font-semibold text-sky-700 tabular-nums">
                        {idx + 1}
                      </span>
                      <span className="pt-0.5 text-sm leading-relaxed text-slate-800">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              {activeSop.keyNotes && (
                <div className="mt-6 rounded-xl border border-amber-200/80 bg-amber-50/60 p-4">
                  <h4 className="text-xs font-semibold text-amber-900">
                    Lưu ý bảo quản &amp; Quy chuẩn ngành hàng
                  </h4>
                  <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-amber-950">
                    {activeSop.keyNotes}
                  </p>
                </div>
              )}

              {activeSop.referenceUrl && (
                <div className="mt-4">
                  <a
                    href={activeSop.referenceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 hover:underline"
                  >
                    <span>Tài liệu tham khảo đính kèm</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}

              {/* Staff Acknowledgement Footer */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200/80 pt-5">
                <div className="text-xs text-slate-600">
                  Nhân sự đã xác nhận nắm vững quy trình:{' '}
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {activeSop.acknowledgedUids.length}
                  </span>{' '}
                  người
                </div>

                {firebaseUser && activeSop.acknowledgedUids.includes(firebaseUser.uid) ? (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Bạn đã xác nhận hoàn thành quy trình này</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleAcknowledge(activeSop)}
                    className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Xác nhận đã nắm quy trình</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SOP Builder Modal (Chèn & Lập quy trình) */}
      {showBuilder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingSop ? 'Chỉnh sửa & Chèn bước quy trình' : 'Lập quy trình đào tạo ngành hàng mới'}
              </h3>
              <button
                type="button"
                onClick={() => setShowBuilder(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveSop} className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Tên quy trình (SOP)
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="VD: Quy trình kiểm soát hạn dùng & bảo quản nhóm Bánh kẹo"
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngành hàng TPCN
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  >
                    {TPCN_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Bộ phận áp dụng
                  </label>
                  <select
                    value={targetRole}
                    onChange={(e) => setTargetRole(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Mục tiêu &amp; Tóm tắt quy trình
                  </label>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Dynamic Steps with Insert/Reorder/Delete */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700">
                    Các bước trong quy trình ({steps.length}/30)
                  </label>
                  <button
                    type="button"
                    onClick={() => insertStepAfter(steps.length - 1)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Thêm bước mới</span>
                  </button>
                </div>
                <div className="space-y-2">
                  {steps.map((stepVal, idx) => (
                    <div key={idx} className="flex items-start gap-2">
                      <span className="mt-2 w-6 shrink-0 font-mono text-xs font-semibold text-slate-500">
                        {idx + 1}.
                      </span>
                      <input
                        type="text"
                        required
                        maxLength={400}
                        value={stepVal}
                        onChange={(e) => {
                          const next = [...steps];
                          next[idx] = e.target.value;
                          setSteps(next);
                        }}
                        placeholder={`Nội dung bước ${idx + 1}...`}
                        className="flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                      />
                      <div className="flex items-center gap-1 pt-1">
                        <button
                          type="button"
                          onClick={() => insertStepAfter(idx)}
                          title="Chèn bước ngay bên dưới"
                          className="rounded p-1 text-sky-700 hover:bg-sky-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStep(idx, -1)}
                          disabled={idx === 0}
                          title="Đưa lên"
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStep(idx, 1)}
                          disabled={idx === steps.length - 1}
                          title="Đưa xuống"
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeStep(idx)}
                          disabled={steps.length <= 1}
                          title="Xoá bước"
                          className="rounded p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Lưu ý bảo quản / Quy chuẩn trưng bày cần nhớ
                </label>
                <textarea
                  rows={3}
                  maxLength={800}
                  value={keyNotes}
                  onChange={(e) => setKeyNotes(e.target.value)}
                  className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Liên kết tài liệu (nếu có)
                  </label>
                  <input
                    type="url"
                    maxLength={300}
                    value={referenceUrl}
                    onChange={(e) => setReferenceUrl(e.target.value)}
                    placeholder="https://..."
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={isPublished}
                      onChange={(e) => setIsPublished(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 accent-sky-700"
                    />
                    <span>Ban hành ngay cho nhân sự theo dõi</span>
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowBuilder(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800"
                >
                  {saving ? 'Đang lưu...' : 'Lưu quy trình'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
