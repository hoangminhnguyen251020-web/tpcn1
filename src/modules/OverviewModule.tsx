import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Barcode,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Percent,
  RotateCcw,
  Target,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import { daysUntilDate, formatVnDate, todayIsoDate } from '../lib/validation';
import { ModuleKey, SHIFT_META } from '../types';

interface OverviewModuleProps {
  data: WorkspaceData;
  onNavigate: (tab: ModuleKey) => void;
}

function getWeekdayShort(dateIso: string): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  if (!y || !m || !d) return '';
  const labels = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  return labels[new Date(y, m - 1, d).getDay()] || '';
}

function formatConfirmedTime(val: unknown): string {
  if (!val) return '';
  let ms = 0;
  if (val instanceof Date) ms = val.getTime();
  else if (typeof val === 'string') {
    const parsed = Date.parse(val);
    ms = Number.isFinite(parsed) ? parsed : 0;
  } else if (typeof val === 'object' && val !== null) {
    const rec = val as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === 'function') ms = rec.toMillis();
    else if (typeof rec.seconds === 'number') ms = rec.seconds * 1000;
  }
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function OverviewModule({ data, onNavigate }: OverviewModuleProps) {
  const { account, firebaseUser, hasPerm } = useAuth();
  const today = todayIsoDate();

  const [scheduleFilterMode, setScheduleFilterMode] = useState<'day' | 'month' | 'year' | 'all'>('day');
  const [filterDay, setFilterDay] = useState(today);
  const [filterMonth, setFilterMonth] = useState(today.slice(0, 7));
  const [filterYear, setFilterYear] = useState(today.slice(0, 4));

  const availableScheduleYears = useMemo(() => {
    const set = new Set<string>([
      String(new Date().getFullYear() - 1),
      String(new Date().getFullYear()),
      String(new Date().getFullYear() + 1),
    ]);
    data.workSchedules.forEach((s) => {
      if (s.date && s.date.length >= 4) set.add(s.date.slice(0, 4));
    });
    return Array.from(set).sort().reverse();
  }, [data.workSchedules]);

  const filteredOverviewSchedules = useMemo(() => {
    return data.workSchedules
      .filter((s) => {
        if (scheduleFilterMode === 'day' && filterDay) return s.date === filterDay;
        if (scheduleFilterMode === 'month' && filterMonth) return s.date.startsWith(filterMonth);
        if (scheduleFilterMode === 'year' && filterYear) return s.date.startsWith(filterYear);
        return true;
      })
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.startTime.localeCompare(b.startTime) ||
          a.staffName.localeCompare(b.staffName, 'vi')
      );
  }, [data.workSchedules, scheduleFilterMode, filterDay, filterMonth, filterYear]);

  const todaySchedules = data.workSchedules.filter((s) => s.date === today);
  const pendingRegs = data.shiftRegistrations.filter((r) => r.status === 'pending');
  const activePlans = data.operationalPlans.filter(
    (p) => p.status === 'in_progress' || p.status === 'overdue'
  );
  const avgPlanProgress =
    data.operationalPlans.length > 0
      ? Math.round(
          data.operationalPlans.reduce((acc, p) => acc + p.progress, 0) /
            data.operationalPlans.length
        )
      : 0;

  const expiringUrgent = data.expiryItems.filter((item) => {
    const days = daysUntilDate(item.expiryDate);
    return days <= 45 && item.returnStatus !== 'returned' && item.returnStatus !== 'disposed';
  });
  const expiringWarning = data.expiryItems.filter((item) => {
    const days = daysUntilDate(item.expiryDate);
    return days > 45 && days <= 90 && item.returnStatus !== 'returned' && item.returnStatus !== 'disposed';
  });

  const openReturns = data.returnCases.filter(
    (r) => r.status !== 'completed' && r.status !== 'rejected'
  );
  const activePromos = data.promotions.filter((p) => p.status === 'active');
  const unackSops = data.trainingSops.filter(
    (s) => s.isPublished && firebaseUser && !s.acknowledgedUids.includes(firebaseUser.uid)
  );

  const myTodaySchedules = todaySchedules.filter(
    (s) => s.staffUid === firebaseUser?.uid
  );

  return (
    <div className="space-y-6">
      {/* Welcome Summary Row */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Hôm nay · {formatVnDate(today)} · {account?.department || 'Vận hành TPCN'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Xin chào, {account?.displayName || firebaseUser?.email}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('attendance')}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 whitespace-nowrap shrink-0"
          >
            <Clock className="h-4 w-4" />
            <span>Xác nhận ca hôm nay</span>
          </button>
          {hasPerm('barcode', 'view') && (
            <button
              type="button"
              onClick={() => onNavigate('barcode')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Barcode className="h-4 w-4 text-slate-500" />
              <span>Quét mã vạch</span>
            </button>
          )}
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => hasPerm('schedule', 'view') && onNavigate('schedule')}
          className="group rounded-xl border border-slate-200/80 bg-white p-5 text-left transition-all duration-150 hover:border-slate-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Ca làm việc hôm nay</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
              <CalendarDays className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
              {todaySchedules.length}
            </span>
            <span className="text-xs text-slate-500">ca được phân công</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {pendingRegs.length} đăng ký mới chờ tổng hợp
          </p>
        </button>

        <button
          type="button"
          onClick={() => hasPerm('plans', 'view') && onNavigate('plans')}
          className="group rounded-xl border border-slate-200/80 bg-white p-5 text-left transition-all duration-150 hover:border-slate-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Tiến độ kế hoạch vận hành</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
              <Target className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
              {avgPlanProgress}%
            </span>
            <span className="text-xs text-slate-500">
              ({activePlans.length} đang triển khai)
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Tổng {data.operationalPlans.length} kế hoạch vận hành
          </p>
        </button>

        <button
          type="button"
          onClick={() => hasPerm('expiry', 'view') && onNavigate('expiry')}
          className="group rounded-xl border border-slate-200/80 bg-white p-5 text-left transition-all duration-150 hover:border-slate-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Cảnh báo hạn sử dụng</span>
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                expiringUrgent.length > 0
                  ? 'bg-red-50 text-red-600'
                  : 'bg-amber-50 text-amber-600'
              }`}
            >
              <AlertTriangle className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
              {expiringUrgent.length}
            </span>
            <span className="text-xs font-medium text-red-700">
              cận date &le; 1.5 tháng (45 ngày)
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {expiringWarning.length} lô hàng sắp hết hạn (46–90 ngày)
          </p>
        </button>

        <button
          type="button"
          onClick={() => hasPerm('returns', 'view') && onNavigate('returns')}
          className="group rounded-xl border border-slate-200/80 bg-white p-5 text-left transition-all duration-150 hover:border-slate-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Đổi trả &amp; Khuyến mãi</span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-50 text-sky-700">
              <RotateCcw className="h-4 w-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-900">
              {openReturns.length}
            </span>
            <span className="text-xs text-slate-500">phiếu đổi trả đang xử lý</span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {activePromos.length} mã hàng khuyến mãi đang chạy
          </p>
        </button>
      </div>

      {/* Work Schedule Overview Table (Filter by Day / Month / Year) */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Lịch làm việc ({filteredOverviewSchedules.length})
            </h2>
            <p className="text-xs text-slate-500">
              Theo dõi phân công ca làm việc toàn bộ phận theo ngày, tháng hoặc năm
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={scheduleFilterMode}
              onChange={(e) =>
                setScheduleFilterMode(
                  e.target.value as 'day' | 'month' | 'year' | 'all'
                )
              }
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
              aria-label="Kiểu lọc lịch làm việc"
            >
              <option value="day">Lọc theo ngày</option>
              <option value="month">Lọc theo tháng</option>
              <option value="year">Lọc theo năm</option>
              <option value="all">Tất cả lịch</option>
            </select>

            {scheduleFilterMode === 'day' && (
              <input
                type="date"
                value={filterDay}
                onChange={(e) => setFilterDay(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                aria-label="Chọn ngày xem lịch"
              />
            )}

            {scheduleFilterMode === 'month' && (
              <input
                type="month"
                value={filterMonth}
                onChange={(e) => setFilterMonth(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                aria-label="Chọn tháng xem lịch"
              />
            )}

            {scheduleFilterMode === 'year' && (
              <select
                value={filterYear}
                onChange={(e) => setFilterYear(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                aria-label="Chọn năm xem lịch"
              >
                {availableScheduleYears.map((yr) => (
                  <option key={yr} value={yr}>
                    Năm {yr}
                  </option>
                ))}
              </select>
            )}

            {(scheduleFilterMode !== 'day' || filterDay !== today) && (
              <button
                type="button"
                onClick={() => {
                  setScheduleFilterMode('day');
                  setFilterDay(today);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                Hôm nay
              </button>
            )}

            {hasPerm('schedule', 'view') && (
              <button
                type="button"
                onClick={() => onNavigate('schedule')}
                className="inline-flex items-center gap-1 pl-1 text-xs font-medium text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0"
              >
                <span>Quản lý lịch</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {filteredOverviewSchedules.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">
            <p>Không có lịch làm việc nào trong khoảng thời gian đã chọn.</p>
            {data.workSchedules.length > 0 && scheduleFilterMode !== 'all' && (
              <button
                type="button"
                onClick={() => setScheduleFilterMode('all')}
                className="mt-2 text-xs font-medium text-sky-700 hover:underline"
              >
                Xem tất cả lịch làm việc ({data.workSchedules.length})
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">Ngày</th>
                  <th className="px-4 py-3">Nhân sự</th>
                  <th className="px-4 py-3">Bộ phận</th>
                  <th className="px-4 py-3">Ca làm việc</th>
                  <th className="px-4 py-3">Giờ ca</th>
                  <th className="px-4 py-3">Chấm công thực tế</th>
                  <th className="px-4 py-3">Ghi chú</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOverviewSchedules.map((sch) => {
                  const meta = SHIFT_META[sch.shiftType];
                  const isOff = Boolean(meta?.isOffDay);
                  const att = data.attendanceLogs.find((l) => l.scheduleId === sch.id);
                  const weekday = getWeekdayShort(sch.date);

                  return (
                    <tr key={sch.id} className="transition-colors hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                        <span className="font-semibold">{weekday}</span> · {formatVnDate(sch.date)}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                        {sch.staffName}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{sch.department}</td>
                      <td className="px-4 py-3 text-xs font-medium text-slate-800 whitespace-nowrap">
                        <span>{meta?.label || sch.shiftType}</span>
                        {sch.isTrucDam && !isOff && (
                          <span className="ml-1.5 inline-block rounded bg-orange-600 px-1.5 py-0.5 text-xs font-bold text-white">
                            TĐ
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {isOff ? 'Cả ngày' : `${sch.startTime} – ${sch.endTime}`}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {isOff ? (
                          <span className="text-slate-500">Nghỉ theo lịch</span>
                        ) : att ? (
                          <div>
                            <span className="font-mono tabular-nums text-sky-700 font-medium">
                              {att.checkInTime || '—'} → {att.checkOutTime || 'Đang trực'}
                            </span>
                            {formatConfirmedTime(att.createdAt) && (
                              <div className="font-mono text-xs tabular-nums text-slate-500">
                                Xác nhận lúc {formatConfirmedTime(att.createdAt)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Chưa chấm công</span>
                        )}
                      </td>
                      <td className="max-w-[200px] truncate px-4 py-3 text-xs text-slate-500">
                        {sch.note || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Two-column operational detail */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: My Today Shifts & Urgent Expiry */}
        <div className="space-y-6 lg:col-span-7">
          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">
                Lịch ca của bạn hôm nay
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-800"
              >
                <span>Đi tới chấm công</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            {myTodaySchedules.length === 0 &&
            data.attendanceLogs.filter(
              (a) =>
                a.date === today &&
                a.staffUid === firebaseUser?.uid &&
                !myTodaySchedules.some((s) => s.id === a.scheduleId)
            ).length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">
                Hôm nay bạn chưa có ca làm việc chính thức được phân công. Bạn vẫn có thể xác nhận ca bổ sung ở mục Theo dõi chấm công.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {myTodaySchedules.map((sch) => {
                  const att = data.attendanceLogs.find((a) => a.scheduleId === sch.id);
                  const meta = SHIFT_META[sch.shiftType];
                  const isOff = Boolean(meta?.isOffDay);
                  return (
                    <div
                      key={sch.id}
                      className="flex items-center justify-between gap-4 px-5 py-3.5"
                    >
                      <div>
                        <p className="text-sm font-medium text-slate-900">
                          {meta?.label || sch.shiftType}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          {isOff ? 'Cả ngày' : `${sch.startTime} – ${sch.endTime}`} · {sch.department}
                        </p>
                      </div>
                      <div className="text-right text-xs">
                        {isOff ? (
                          <span className="font-medium text-slate-600">Nghỉ theo lịch</span>
                        ) : att ? (
                          <div className="inline-flex flex-col items-end gap-0.5">
                            <span className="inline-flex items-center gap-1.5 font-medium text-sky-700">
                              <CheckCircle2 className="h-4 w-4" />
                              <span>
                                {att.checkOutTime
                                  ? `Đã xác nhận (${att.checkInTime} - ${att.checkOutTime})`
                                  : `Đã ghi nhận lúc ${att.checkInTime}`}
                              </span>
                            </span>
                            {formatConfirmedTime(att.createdAt) && (
                              <span className="font-mono text-xs text-slate-500 tabular-nums">
                                Ghi nhận thực tế: {formatConfirmedTime(att.createdAt)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-amber-700 font-medium">
                            Chưa xác nhận ca
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                {data.attendanceLogs
                  .filter(
                    (a) =>
                      a.date === today &&
                      a.staffUid === firebaseUser?.uid &&
                      !myTodaySchedules.some((s) => s.id === a.scheduleId)
                  )
                  .map((att) => {
                    const meta = SHIFT_META[att.shiftType];
                    return (
                      <div
                        key={att.id}
                        className="flex items-center justify-between gap-4 px-5 py-3.5"
                      >
                        <div>
                          <p className="text-sm font-medium text-slate-900">
                            {meta?.label || 'Ca thực tế (linh hoạt)'}
                          </p>
                          <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                            Chấm công thực tế · {att.department}
                          </p>
                        </div>
                        <div className="text-right text-xs">
                          <div className="inline-flex flex-col items-end gap-0.5">
                            <span className="inline-flex items-center gap-1.5 font-medium text-sky-700">
                              <CheckCircle2 className="h-4 w-4" />
                              <span>
                                {att.checkOutTime
                                  ? `Đã xác nhận (${att.checkInTime} - ${att.checkOutTime})`
                                  : `Đã ghi nhận từ ${att.checkInTime}`}
                              </span>
                            </span>
                            {formatConfirmedTime(att.createdAt) && (
                              <span className="font-mono text-xs text-slate-500 tabular-nums">
                                Ghi nhận thực tế: {formatConfirmedTime(att.createdAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">
                Sản phẩm TPCN cần xử lý hạn sử dụng (&le; 30 ngày)
              </h2>
              {hasPerm('expiry', 'view') && (
                <button
                  type="button"
                  onClick={() => onNavigate('expiry')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-800"
                >
                  <span>Xem toàn bộ</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {expiringUrgent.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">
                Không có lô hàng nào sắp hết hạn trong vòng 30 ngày tới.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {expiringUrgent.slice(0, 5).map((item) => {
                  const days = daysUntilDate(item.expiryDate);
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-4 px-5 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">
                          {item.productName}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {item.category} · Mã {item.productCode} · Lô {item.batchCode || '—'} · SL:{' '}
                          <span className="font-mono tabular-nums">{item.quantity}</span>
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="font-mono text-xs font-semibold text-red-700 tabular-nums">
                          {days < 0 ? `Quá hạn ${Math.abs(days)} ngày` : `Còn ${days} ngày`}
                        </span>
                        <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          HSD: {formatVnDate(item.expiryDate)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Operational Modules Quick Summary */}
        <div className="space-y-6 lg:col-span-5">
          <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-slate-900">
                Quy trình đào tạo chưa xác nhận
              </h2>
              {hasPerm('training', 'view') && (
                <button
                  type="button"
                  onClick={() => onNavigate('training')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:text-sky-800 whitespace-nowrap shrink-0"
                >
                  <span>Mở đào tạo</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {unackSops.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-slate-500">
                Bạn đã hoàn thành xác nhận tất cả quy trình ngành hàng hiện hành.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {unackSops.slice(0, 4).map((sop) => (
                  <button
                    key={sop.id}
                    type="button"
                    onClick={() => onNavigate('training')}
                    className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-slate-50/70"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {sop.title}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {sop.category} · {sop.steps.length} bước thực hiện
                      </p>
                    </div>
                    <BookOpen className="h-4 w-4 shrink-0 text-amber-600" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-900">
              Tổng quan số liệu vận hành
            </h2>
            <div className="mt-4 divide-y divide-slate-100 text-sm">
              <div className="flex items-center justify-between py-2.5">
                <span className="flex items-center gap-2 text-slate-600">
                  <Barcode className="h-4 w-4 text-slate-400" />
                  <span>Lô mã vạch đã lưu</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {data.barcodeBatches.length}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="flex items-center gap-2 text-slate-600">
                  <Percent className="h-4 w-4 text-slate-400" />
                  <span>SKU khuyến mãi theo dõi</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {data.promotions.length}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="flex items-center gap-2 text-slate-600">
                  <ClipboardCheck className="h-4 w-4 text-slate-400" />
                  <span>Lượt chấm công đã ghi nhận</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {data.attendanceLogs.length}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="flex items-center gap-2 text-slate-600">
                  <BookOpen className="h-4 w-4 text-slate-400" />
                  <span>Quy trình ngành hàng (SOP)</span>
                </span>
                <span className="font-mono font-semibold tabular-nums text-slate-900">
                  {data.trainingSops.length}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
