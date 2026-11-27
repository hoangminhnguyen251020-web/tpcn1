import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  BookOpen,
  CalendarClock,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  Database,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Percent,
  RotateCcw,
  ShieldCheck,
  Target,
  Users,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { UserAvatar } from './components/UserAvatar';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { usePostgresSync } from './hooks/usePostgresSync';
import { useWorkspaceData } from './hooks/useWorkspaceData';
import { AttendanceModule } from './modules/AttendanceModule';
import { BarcodeModule } from './modules/BarcodeModule';
import { DataWarehouseModule } from './modules/DataWarehouseModule';
import { ExpiryModule } from './modules/ExpiryModule';
import { FeedbackModule } from './modules/FeedbackModule';
import { OverviewModule } from './modules/OverviewModule';
import { PlansModule } from './modules/PlansModule';
import { PromotionsModule } from './modules/PromotionsModule';
import { RbacModule } from './modules/RbacModule';
import { ReturnsModule } from './modules/ReturnsModule';
import { ScheduleModule } from './modules/ScheduleModule';
import { StaffManagementModule } from './modules/StaffManagementModule';
import { TrainingModule } from './modules/TrainingModule';
import { ModuleKey } from './types';

type NavTab = 'overview' | ModuleKey;
type NavSection = 'operations' | 'inventory' | 'people';

interface NavItem {
  key: NavTab;
  label: string;
  section: NavSection;
  icon: React.ComponentType<{ className?: string }>;
  moduleKey?: ModuleKey;
}

const SECTION_LABELS: Record<NavSection, string> = {
  operations: 'Điều hành & Nhân sự',
  inventory: 'Hàng hoá & Quầy hàng',
  people: 'Đào tạo & Hệ thống',
};

const NAV_ITEMS: NavItem[] = [
  { key: 'overview', label: 'Tổng quan vận hành', section: 'operations', icon: LayoutDashboard },
  { key: 'schedule', label: 'Lịch làm việc', section: 'operations', icon: CalendarDays, moduleKey: 'schedule' },
  { key: 'attendance', label: 'Theo dõi chấm công', section: 'operations', icon: ClipboardCheck, moduleKey: 'attendance' },
  { key: 'plans', label: 'Kế hoạch vận hành', section: 'operations', icon: Target, moduleKey: 'plans' },
  { key: 'staff', label: 'Quản lý nhân sự', section: 'operations', icon: Users, moduleKey: 'staff' },
  { key: 'barcode', label: 'Quét & Xuất mã vạch', section: 'inventory', icon: Barcode, moduleKey: 'barcode' },
  { key: 'expiry', label: 'Hạn sử dụng hàng hoá', section: 'inventory', icon: CalendarClock, moduleKey: 'expiry' },
  { key: 'returns', label: 'Đổi trả hàng hoá', section: 'inventory', icon: RotateCcw, moduleKey: 'returns' },
  { key: 'promotions', label: 'Chương trình khuyến mãi', section: 'inventory', icon: Percent, moduleKey: 'promotions' },
  { key: 'warehouse', label: 'Kho dữ liệu', section: 'inventory', icon: Database, moduleKey: 'warehouse' },
  { key: 'training', label: 'Đào tạo nhân sự', section: 'people', icon: BookOpen, moduleKey: 'training' },
  { key: 'feedback', label: 'Ý kiến khách hàng', section: 'people', icon: MessageSquare, moduleKey: 'feedback' },
  { key: 'rbac', label: 'Phân quyền & Email', section: 'people', icon: ShieldCheck, moduleKey: 'rbac' },
];

function WorkspaceShell() {
  const {
    firebaseUser,
    account,
    authReady,
    isActiveMember,
    isAdmin,
    hasPerm,
    logout,
  } = useAuth();
  const data = useWorkspaceData();
  usePostgresSync(data);

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [staffSubTab, setStaffSubTab] = useState<'personal' | 'directory'>('directory');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('tpcn_sidebar_collapsed');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [waitingImgFailed, setWaitingImgFailed] = useState(false);

  const desktopSidebarRef = useRef<HTMLElement | null>(null);
  const desktopToggleBtnRef = useRef<HTMLButtonElement | null>(null);

  const updateSidebarCollapsed = (next: boolean) => {
    setSidebarCollapsed(next);
    try {
      window.localStorage.setItem('tpcn_sidebar_collapsed', String(next));
    } catch {
      // ignore storage errors
    }
  };

  const toggleDesktopSidebar = () => {
    updateSidebarCollapsed(!sidebarCollapsed);
  };

  useEffect(() => {
    if (sidebarCollapsed) return;

    const handleOutsideInteract = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        desktopSidebarRef.current?.contains(target) ||
        desktopToggleBtnRef.current?.contains(target)
      ) {
        return;
      }
      updateSidebarCollapsed(true);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        updateSidebarCollapsed(true);
      }
    };

    document.addEventListener('pointerdown', handleOutsideInteract, true);
    document.addEventListener('focusin', handleOutsideInteract, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideInteract, true);
      document.removeEventListener('focusin', handleOutsideInteract, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [sidebarCollapsed]);

  const visibleNavItems = useMemo(() => {
    return NAV_ITEMS.filter((item) => {
      if (!item.moduleKey) return true;
      if (item.moduleKey === 'attendance') return true;
      if (item.moduleKey === 'feedback') return true;
      if (item.moduleKey === 'staff') return true;
      if (item.moduleKey === 'rbac') return isAdmin || hasPerm('rbac', 'manage');
      return hasPerm(item.moduleKey, 'view');
    });
  }, [isAdmin, hasPerm]);

  const groupedNavSections = useMemo(() => {
    const order: NavSection[] = ['operations', 'inventory', 'people'];
    return order
      .map((sec) => ({
        key: sec,
        label: SECTION_LABELS[sec],
        items: visibleNavItems.filter((item) => item.section === sec),
      }))
      .filter((group) => group.items.length > 0);
  }, [visibleNavItems]);

  if (!authReady) {
    return (
      <div className="grid min-h-screen grid-cols-1 bg-slate-50 lg:grid-cols-12">
        <div className="relative h-56 overflow-hidden bg-gradient-to-br from-slate-900 via-sky-950 to-slate-900 sm:h-64 lg:col-span-6 lg:h-auto lg:min-h-screen">
          {!waitingImgFailed && (
            <img
              src="/assets/aistudio/Si_u_th__th_ng_minh_t__ng_lai_e8f32d05.png"
              alt="Không gian siêu thị thông minh và vận hành ngành hàng Thực phẩm công nghệ"
              referrerPolicy="no-referrer"
              onError={() => setWaitingImgFailed(true)}
              className="h-full w-full object-cover object-center"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-slate-900/15" />
          <div className="absolute inset-x-0 bottom-0 p-6 text-white sm:p-8 lg:p-12">
            <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">
              Hệ thống vận hành ngành hàng Thực phẩm công nghệ
            </p>
            <h2 className="mt-2 max-w-lg text-lg font-semibold leading-snug text-white sm:text-xl lg:text-2xl">
              Kiểm soát toàn diện lịch ca, mã vạch theo lô, hạn sử dụng và quy trình đào tạo nhân sự.
            </h2>
          </div>
        </div>

        <div className="flex flex-col items-center justify-center bg-white px-6 py-12 lg:col-span-6">
          <div className="space-y-3 text-center">
            <div className="mx-auto h-9 w-9 animate-spin rounded-full border-2 border-slate-200 border-t-sky-600" />
            <p className="text-base font-semibold tracking-tight text-slate-900">
              Quản lý vận hành TPCN
            </p>
            <p className="text-sm text-slate-500">
              Đang kiểm tra phiên đăng nhập...
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!firebaseUser || !isActiveMember) {
    return <LoginScreen />;
  }

  const currentNav =
    visibleNavItems.find((item) => item.key === activeTab) || visibleNavItems[0];

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    updateSidebarCollapsed(true);
  };

  const openPersonalProfile = () => {
    setStaffSubTab('personal');
    handleSelectTab('staff');
  };

  const renderSidebarNav = () => (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4" aria-label="Điều hướng phân hệ">
      {groupedNavSections.map((group) => (
        <div key={group.key}>
          <p className="px-3 pb-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
            {group.label}
          </p>
          <div className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = currentNav.key === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => handleSelectTab(item.key)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors duration-150 whitespace-nowrap ${
                    active
                      ? 'bg-sky-50 font-semibold text-sky-700'
                      : 'font-medium text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors duration-150 ${
                      active ? 'text-sky-600' : 'text-slate-400'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  const renderContent = () => {
    if (data.loading) {
      return (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200/80 pb-5">
            <div className="space-y-2">
              <div className="h-3.5 w-48 animate-pulse rounded bg-slate-200/80" />
              <div className="h-7 w-72 animate-pulse rounded-md bg-slate-200/80" />
            </div>
            <div className="h-9 w-40 animate-pulse rounded-lg bg-slate-200/80" />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="h-28 animate-pulse rounded-xl border border-slate-200/80 bg-white"
              />
            ))}
          </div>
          <div className="h-80 animate-pulse rounded-xl border border-slate-200/80 bg-white" />
        </div>
      );
    }

    switch (currentNav.key) {
      case 'overview':
        return <OverviewModule data={data} onNavigate={(t) => handleSelectTab(t)} />;
      case 'schedule':
        return <ScheduleModule data={data} />;
      case 'attendance':
        return <AttendanceModule data={data} />;
      case 'plans':
        return <PlansModule data={data} />;
      case 'barcode':
        return <BarcodeModule data={data} />;
      case 'expiry':
        return <ExpiryModule data={data} />;
      case 'returns':
        return <ReturnsModule data={data} />;
      case 'promotions':
        return <PromotionsModule data={data} />;
      case 'warehouse':
        return <DataWarehouseModule data={data} />;
      case 'training':
        return <TrainingModule data={data} />;
      case 'feedback':
        return <FeedbackModule data={data} />;
      case 'staff':
        return (
          <StaffManagementModule
            data={data}
            activeSubTab={staffSubTab}
            onSubTabChange={setStaffSubTab}
          />
        );
      case 'rbac':
        return <RbacModule data={data} />;
      default:
        return <OverviewModule data={data} onNavigate={(t) => handleSelectTab(t)} />;
    }
  };

  const displayUserName = account?.displayName || firebaseUser.displayName || 'Nhân sự';
  const displayAvatarUrl =
    account?.avatarUrl !== undefined ? account.avatarUrl : firebaseUser.photoURL || '';

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Subtle non-blocking desktop scrim when slide-over sidebar is open */}
      <div
        aria-hidden="true"
        className={`no-print pointer-events-none fixed inset-0 z-20 hidden bg-slate-950/10 transition-opacity duration-200 lg:block ${
          sidebarCollapsed ? 'opacity-0' : 'opacity-100'
        }`}
      />

      {/* Desktop Slide-Over Sidebar (auto-collapses when interacting in workspace) */}
      <aside
        ref={desktopSidebarRef}
        aria-hidden={sidebarCollapsed}
        className={`no-print fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200/80 bg-white shadow-xl shadow-slate-900/5 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] lg:flex ${
          sidebarCollapsed ? '-translate-x-full pointer-events-none' : 'translate-x-0'
        }`}
      >
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-700 text-xs font-bold tracking-tight text-white">
              TP
            </div>
            <div className="min-w-0">
              <span className="block truncate text-sm font-bold tracking-tight text-slate-900">
                Vận hành TPCN
              </span>
              <span className="block truncate text-xs text-slate-500">
                Ngành hàng Thực phẩm CN
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => updateSidebarCollapsed(true)}
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            title="Thu gọn thanh chức năng"
            aria-label="Thu gọn thanh chức năng"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>

        {renderSidebarNav()}

        <div className="shrink-0 border-t border-slate-200/80 p-4">
          <button
            type="button"
            onClick={openPersonalProfile}
            className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors hover:bg-slate-100/80"
            title="Cài đặt thông tin cá nhân"
          >
            <UserAvatar name={displayUserName} avatarUrl={displayAvatarUrl} size="md" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-slate-900">
                {displayUserName}
              </p>
              <p className="truncate font-mono text-xs text-slate-500">
                {firebaseUser.email}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={logout}
            className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap"
          >
            <LogOut className="h-4 w-4 text-slate-500" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Slide Drawer */}
      <div
        aria-hidden={!mobileMenuOpen}
        className={`no-print fixed inset-0 z-40 flex lg:hidden transition-opacity duration-200 ${
          mobileMenuOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div
          className="fixed inset-0 bg-slate-950/45 backdrop-blur-[2px]"
          onClick={() => setMobileMenuOpen(false)}
        />
        <aside
          className={`relative z-50 flex w-72 flex-col border-r border-slate-200 bg-white transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <div className="flex h-16 items-center justify-between border-b border-slate-200/80 px-5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sky-700 text-xs font-bold tracking-tight text-white">
                TP
              </div>
              <span className="truncate text-sm font-bold tracking-tight text-slate-900">
                Vận hành TPCN
              </span>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              aria-label="Đóng menu"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {renderSidebarNav()}

          <div className="border-t border-slate-200/80 p-4">
            <button
              type="button"
              onClick={openPersonalProfile}
              className="flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors hover:bg-slate-100/80"
            >
              <UserAvatar name={displayUserName} avatarUrl={displayAvatarUrl} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {displayUserName}
                </p>
                <p className="truncate font-mono text-xs text-slate-500">
                  {firebaseUser.email}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={logout}
              className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-4 w-4 text-slate-500" />
              <span>Đăng xuất</span>
            </button>
          </div>
        </aside>
      </div>

      {/* Main Content Viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-3 backdrop-blur-md sm:gap-4 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-slate-200/80 bg-white p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
              title="Mở thanh chức năng"
              aria-label="Mở thanh chức năng"
            >
              <Menu className="h-4 w-4" />
            </button>
            <button
              ref={desktopToggleBtnRef}
              type="button"
              onClick={toggleDesktopSidebar}
              className="hidden rounded-lg border border-slate-200/80 bg-white p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 lg:inline-flex"
              title={sidebarCollapsed ? 'Mở thanh chức năng' : 'Thu gọn thanh chức năng'}
              aria-label={sidebarCollapsed ? 'Mở thanh chức năng' : 'Thu gọn thanh chức năng'}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="h-4 w-4 text-sky-700" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
            <div className="flex min-w-0 items-center gap-1.5 text-sm sm:text-base">
              <span className="hidden font-medium text-slate-500 sm:inline whitespace-nowrap">
                Quản lý vận hành TPCN
              </span>
              <ChevronRight className="hidden h-4 w-4 shrink-0 text-slate-400 sm:inline" />
              <span className="truncate font-semibold text-slate-900">
                {currentNav.label}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <button
              type="button"
              onClick={openPersonalProfile}
              className="inline-flex items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs text-slate-700 transition-colors hover:bg-slate-100/80 whitespace-nowrap sm:px-2 sm:text-sm"
              title="Mở cài đặt thông tin cá nhân"
            >
              <UserAvatar name={displayUserName} avatarUrl={displayAvatarUrl} size="xs" />
              <span className="max-w-[96px] min-[400px]:max-w-[130px] truncate font-medium text-slate-800 sm:max-w-[220px]">
                {displayUserName}
              </span>
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0 sm:px-3 sm:text-sm"
            >
              <LogOut className="h-3.5 w-3.5 text-slate-500 sm:h-4 sm:w-4" />
              <span>Đăng xuất</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-5 sm:px-6">
          <div className="mx-auto w-full max-w-[1680px]">
            {renderContent()}
          </div>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <WorkspaceShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
