import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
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
  clampNum,
  clampStr,
  formatVnDate,
  sanitizeDateStr,
  sanitizeStringList,
  sanitizeUidList,
  todayIsoDate,
} from '../lib/validation';
import { DEPARTMENTS, OperationalPlan, TPCN_CATEGORIES } from '../types';

interface PlansModuleProps {
  data: WorkspaceData;
}

const STATUS_LABELS: Record<OperationalPlan['status'], string> = {
  draft: 'Bản nháp',
  in_progress: 'Đang triển khai',
  completed: 'Hoàn thành',
  overdue: 'Quá hạn',
  cancelled: 'Đã huỷ',
};

const PRIORITY_LABELS: Record<OperationalPlan['priority'], string> = {
  low: 'Thấp',
  medium: 'Trung bình',
  high: 'Cao',
  urgent: 'Khẩn cấp',
};

export function PlansModule({ data }: PlansModuleProps) {
  const { firebaseUser, account, staffList, workspaceMemberUids, hasPerm } = useAuth();
  const canManage = hasPerm('plans', 'manage');
  const canEdit = hasPerm('plans', 'edit');

  const [viewMode, setViewMode] = useState<'list' | 'report'>('list');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingPlan, setEditingPlan] = useState<OperationalPlan | null>(null);
  const [saving, setSaving] = useState(false);

  // Form states
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>(TPCN_CATEGORIES[0]);
  const [department, setDepartment] = useState<string>(DEPARTMENTS[0]);
  const [assigneeUid, setAssigneeUid] = useState(firebaseUser?.uid ?? '');
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [dueDate, setDueDate] = useState(todayIsoDate());
  const [priority, setPriority] = useState<OperationalPlan['priority']>('medium');
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<OperationalPlan['status']>('in_progress');
  const [kpiTarget, setKpiTarget] = useState('');
  const [kpiActual, setKpiActual] = useState('');
  const [milestonesText, setMilestonesText] = useState('');
  const [notes, setNotes] = useState('');

  const openCreateModal = () => {
    setEditingPlan(null);
    setTitle('');
    setCategory(TPCN_CATEGORIES[0]);
    setDepartment(account?.department || DEPARTMENTS[0]);
    setAssigneeUid(firebaseUser?.uid ?? '');
    setStartDate(todayIsoDate());
    setDueDate(todayIsoDate());
    setPriority('medium');
    setProgress(0);
    setStatus('in_progress');
    setKpiTarget('');
    setKpiActual('');
    setMilestonesText('');
    setNotes('');
    setShowModal(true);
  };

  const openEditModal = (plan: OperationalPlan) => {
    setEditingPlan(plan);
    setTitle(plan.title);
    setCategory(plan.category);
    setDepartment(plan.department);
    setAssigneeUid(plan.assigneeUid);
    setStartDate(plan.startDate);
    setDueDate(plan.dueDate);
    setPriority(plan.priority);
    setProgress(plan.progress);
    setStatus(plan.status);
    setKpiTarget(plan.kpiTarget);
    setKpiActual(plan.kpiActual);
    setMilestonesText(plan.milestones.join('\n'));
    setNotes(plan.notes);
    setShowModal(true);
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSaving(true);

    const staff = staffList.find((s) => s.uid === assigneeUid);
    const assigneeName =
      staff?.displayName || account?.displayName || 'Nhân sự phụ trách';
    const cleanProgress = clampNum(progress, 0, 100);
    const cleanMilestones = sanitizeStringList(milestonesText.split('\n'), 20, 200);

    try {
      if (editingPlan) {
        if (canManage) {
          await updateDoc(doc(db, 'operationalPlans', editingPlan.id), {
            title: clampStr(title, 160),
            category: clampStr(category, 80),
            department: clampStr(department, 80),
            assigneeUid: clampStr(assigneeUid, 128),
            assigneeName: clampStr(assigneeName, 100),
            startDate: sanitizeDateStr(startDate, ''),
            dueDate: sanitizeDateStr(dueDate, ''),
            priority,
            progress: cleanProgress,
            status,
            kpiTarget: clampStr(kpiTarget, 160),
            kpiActual: clampStr(kpiActual, 160),
            milestones: cleanMilestones,
            notes: clampStr(notes, 500),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(doc(db, 'operationalPlans', editingPlan.id), {
            progress: cleanProgress,
            status,
            kpiActual: clampStr(kpiActual, 160),
            milestones: cleanMilestones,
            notes: clampStr(notes, 500),
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        const id = generateSafeId('plan');
        await setDoc(doc(db, 'operationalPlans', id), {
          title: clampStr(title, 160),
          category: clampStr(category, 80),
          department: clampStr(department, 80),
          assigneeUid: clampStr(assigneeUid, 128),
          assigneeName: clampStr(assigneeName, 100),
          startDate: sanitizeDateStr(startDate, ''),
          dueDate: sanitizeDateStr(dueDate, ''),
          priority,
          progress: cleanProgress,
          status,
          kpiTarget: clampStr(kpiTarget, 160),
          kpiActual: clampStr(kpiActual, 160),
          milestones: cleanMilestones,
          notes: clampStr(notes, 500),
          memberUids: sanitizeUidList([firebaseUser.uid, ...workspaceMemberUids], 50),
          createdBy: firebaseUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setShowModal(false);
    } catch (err) {
      handleFirestoreError(
        err,
        editingPlan ? OperationType.UPDATE : OperationType.CREATE,
        'operationalPlans'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePlan = async (plan: OperationalPlan) => {
    try {
      await deleteDoc(doc(db, 'operationalPlans', plan.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `operationalPlans/${plan.id}`);
    }
  };

  const filteredPlans = useMemo(() => {
    return data.operationalPlans.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        return (
          p.title.toLowerCase().includes(q) ||
          p.assigneeName.toLowerCase().includes(q) ||
          p.department.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data.operationalPlans, statusFilter, searchTerm]);

  // Effectiveness report aggregation
  const reportByDept = useMemo(() => {
    const map = new Map<
      string,
      { dept: string; total: number; completed: number; overdue: number; avgProgress: number }
    >();
    for (const p of data.operationalPlans) {
      const key = p.department || 'Chưa phân bộ phận';
      const prev = map.get(key) || {
        dept: key,
        total: 0,
        completed: 0,
        overdue: 0,
        avgProgress: 0,
      };
      prev.total += 1;
      if (p.status === 'completed') prev.completed += 1;
      if (p.status === 'overdue') prev.overdue += 1;
      prev.avgProgress += p.progress;
      map.set(key, prev);
    }
    return Array.from(map.values()).map((r) => ({
      ...r,
      avgProgress: r.total > 0 ? Math.round(r.avgProgress / r.total) : 0,
      rate: r.total > 0 ? Math.round((r.completed / r.total) * 100) : 0,
    }));
  }, [data.operationalPlans]);

  const handleExportReport = () => {
    const rows = data.operationalPlans.map((p) => ({
      'Tên kế hoạch': p.title,
      'Ngành hàng / Nhóm': p.category,
      'Bộ phận': p.department,
      'Người phụ trách': p.assigneeName,
      'Bắt đầu': formatVnDate(p.startDate),
      'Hạn hoàn thành': formatVnDate(p.dueDate),
      'Ưu tiên': PRIORITY_LABELS[p.priority],
      'Tiến độ (%)': p.progress,
      'Trạng thái': STATUS_LABELS[p.status],
      'Mục tiêu KPI': p.kpiTarget,
      'Kết quả thực tế': p.kpiActual,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'BaoCaoKeHoach');
    XLSX.writeFile(wb, `bao-cao-ke-hoach-van-hanh-${todayIsoDate()}.xlsx`);
  };

  const totalCount = data.operationalPlans.length;
  const completedCount = data.operationalPlans.filter((p) => p.status === 'completed').length;
  const overallProgress =
    totalCount > 0
      ? Math.round(
          data.operationalPlans.reduce((sum, p) => sum + p.progress, 0) / totalCount
        )
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex rounded-xl border border-slate-200/80 bg-slate-100/90 p-1">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all duration-150 whitespace-nowrap shrink-0 ${
              viewMode === 'list'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Kế hoạch &amp; Tiến độ
          </button>
          <button
            type="button"
            onClick={() => setViewMode('report')}
            className={`rounded-lg px-3.5 py-1.5 text-sm font-medium transition-all duration-150 whitespace-nowrap shrink-0 ${
              viewMode === 'report'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Báo cáo hiệu quả vận hành
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportReport}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4 text-slate-500" />
            <span>Xuất báo cáo Excel</span>
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>Thiết lập kế hoạch</span>
            </button>
          )}
        </div>
      </div>

      {viewMode === 'list' ? (
        <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-3.5">
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Tìm tên kế hoạch, bộ phận, người phụ trách..."
              className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
            >
              <option value="all">Tất cả trạng thái</option>
              {(Object.keys(STATUS_LABELS) as OperationalPlan['status'][]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>

          {filteredPlans.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Chưa có kế hoạch vận hành nào phù hợp bộ lọc.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Kế hoạch vận hành</th>
                    <th className="px-4 py-3">Phụ trách</th>
                    <th className="px-4 py-3">Thời hạn</th>
                    <th className="px-4 py-3">KPI Mục tiêu / Thực tế</th>
                    <th className="w-44 px-4 py-3">Tiến độ</th>
                    <th className="px-4 py-3">Trạng thái</th>
                    <th className="px-4 py-3 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPlans.map((plan) => {
                    const isTerminal =
                      plan.status === 'completed' || plan.status === 'cancelled';
                    return (
                      <tr key={plan.id} className="transition-colors hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{plan.title}</div>
                          <div className="mt-0.5 text-xs text-slate-500">
                            {plan.category} · Ưu tiên: {PRIORITY_LABELS[plan.priority]}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-900">{plan.assigneeName}</div>
                          <div className="text-xs text-slate-500">{plan.department}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600">
                          {formatVnDate(plan.startDate)} – {formatVnDate(plan.dueDate)}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div className="text-slate-700">
                            Mục tiêu: {plan.kpiTarget || '—'}
                          </div>
                          <div className="text-slate-500">
                            Thực tế: {plan.kpiActual || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full ${
                                  plan.progress >= 100
                                    ? 'bg-sky-600'
                                    : plan.status === 'overdue'
                                      ? 'bg-red-600'
                                      : 'bg-sky-700'
                                }`}
                                style={{ width: `${plan.progress}%` }}
                              />
                            </div>
                            <span className="font-mono text-xs font-semibold tabular-nums text-slate-700">
                              {plan.progress}%
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs font-medium">
                          {plan.status === 'completed' && (
                            <span className="inline-flex items-center gap-1 text-sky-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {STATUS_LABELS[plan.status]}
                            </span>
                          )}
                          {plan.status === 'overdue' && (
                            <span className="text-red-700">{STATUS_LABELS[plan.status]}</span>
                          )}
                          {plan.status !== 'completed' && plan.status !== 'overdue' && (
                            <span className="text-slate-700">{STATUS_LABELS[plan.status]}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {(canManage || (canEdit && !isTerminal)) && (
                              <button
                                type="button"
                                onClick={() => openEditModal(plan)}
                                className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                                title="Cập nhật tiến độ"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                            )}
                            {canManage && (
                              <button
                                type="button"
                                onClick={() => handleDeletePlan(plan)}
                                className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                                title="Xoá kế hoạch"
                              >
                                <Trash2 className="h-4 w-4" />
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
      ) : (
        /* Effectiveness Report */
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200/80 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Tổng số kế hoạch</div>
              <div className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
                {totalCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200/80 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Tỷ lệ hoàn thành</div>
              <div className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-sky-700">
                {totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0}%
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {completedCount}/{totalCount} kế hoạch đạt hoàn tất
              </div>
            </div>
            <div className="rounded-xl border border-slate-200/80 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Tiến độ trung bình toàn đơn vị</div>
              <div className="mt-2 font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
                {overallProgress}%
              </div>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="border-b border-slate-200/80 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Báo cáo hiệu quả theo bộ phận
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Bộ phận</th>
                    <th className="px-4 py-3 text-right">Tổng kế hoạch</th>
                    <th className="px-4 py-3 text-right">Hoàn thành</th>
                    <th className="px-4 py-3 text-right">Quá hạn</th>
                    <th className="px-4 py-3 text-right">Tiến độ TB</th>
                    <th className="px-4 py-3 text-right">Tỷ lệ đạt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reportByDept.map((r) => (
                    <tr key={r.dept} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">{r.dept}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{r.total}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-sky-700">
                        {r.completed}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-red-700">
                        {r.overdue}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {r.avgProgress}%
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {r.rate}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Plan Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200/90 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">
                {editingPlan ? 'Cập nhật kế hoạch vận hành' : 'Thiết lập kế hoạch vận hành mới'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSavePlan} className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Tên kế hoạch
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={160}
                    disabled={Boolean(editingPlan && !canManage)}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ví dụ: Kiểm kê tồn kho Bánh kẹo & Đồ uống Quý IV"
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngành hàng / Nhóm công việc
                  </label>
                  <select
                    disabled={Boolean(editingPlan && !canManage)}
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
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
                    Bộ phận thực hiện
                  </label>
                  <select
                    disabled={Boolean(editingPlan && !canManage)}
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Nhân sự phụ trách
                  </label>
                  <select
                    disabled={Boolean(editingPlan && !canManage)}
                    value={assigneeUid}
                    onChange={(e) => setAssigneeUid(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  >
                    {staffList.map((s) => (
                      <option key={s.uid} value={s.uid}>
                        {s.displayName} ({s.department})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Mức độ ưu tiên
                  </label>
                  <select
                    disabled={Boolean(editingPlan && !canManage)}
                    value={priority}
                    onChange={(e) =>
                      setPriority(e.target.value as OperationalPlan['priority'])
                    }
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  >
                    {(Object.keys(PRIORITY_LABELS) as OperationalPlan['priority'][]).map(
                      (k) => (
                        <option key={k} value={k}>
                          {PRIORITY_LABELS[k]}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Ngày bắt đầu
                  </label>
                  <input
                    type="date"
                    disabled={Boolean(editingPlan && !canManage)}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Hạn hoàn thành
                  </label>
                  <input
                    type="date"
                    disabled={Boolean(editingPlan && !canManage)}
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Mục tiêu KPI
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    disabled={Boolean(editingPlan && !canManage)}
                    value={kpiTarget}
                    onChange={(e) => setKpiTarget(e.target.value)}
                    placeholder="VD: 100% lô cận date được dán nhãn"
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Kết quả thực tế
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={kpiActual}
                    onChange={(e) => setKpiActual(e.target.value)}
                    placeholder="VD: Đã xử lý 85/100 SKU"
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Tiến độ hoàn thành ({progress}%)
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={progress}
                    onChange={(e) => setProgress(Number(e.target.value))}
                    className="mt-2.5 w-full accent-sky-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Trạng thái
                  </label>
                  <select
                    value={status}
                    onChange={(e) =>
                      setStatus(e.target.value as OperationalPlan['status'])
                    }
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  >
                    {(Object.keys(STATUS_LABELS) as OperationalPlan['status'][]).map((s) => (
                      <option key={s} value={s}>
                        {STATUS_LABELS[s]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Các mốc công việc (mỗi dòng 1 mốc)
                  </label>
                  <textarea
                    rows={3}
                    value={milestonesText}
                    onChange={(e) => setMilestonesText(e.target.value)}
                    placeholder="Mốc 1: Xuất danh sách tồn kho&#10;Mốc 2: Phân loại ngành hàng"
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700">
                    Ghi chú triển khai
                  </label>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="mt-1.5 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200/80 pt-4">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800"
                >
                  {saving ? 'Đang lưu...' : 'Lưu kế hoạch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
