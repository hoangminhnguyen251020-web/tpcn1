import { useState } from 'react';
import { Clock, LogOut, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

const LOGIN_HERO_IMAGE = '/assets/aistudio/Si_u_th__th_ng_minh_t__ng_lai_e8f32d05.png';

export function LoginScreen() {
  const { firebaseUser, account, authError, signInWithGoogle, recheckAccess, logout } = useAuth();
  const [signingIn, setSigningIn] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const handleLogin = async () => {
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } finally {
      setSigningIn(false);
    }
  };

  const handleRecheck = async () => {
    setRechecking(true);
    try {
      await recheckAccess();
    } finally {
      setRechecking(false);
    }
  };

  const renderHeroPanel = () => (
    <div className="relative h-56 overflow-hidden bg-gradient-to-br from-slate-900 via-sky-950 to-slate-900 sm:h-64 lg:col-span-6 lg:h-auto lg:min-h-screen">
      {!imgFailed && (
        <img
          src={LOGIN_HERO_IMAGE}
          alt="Không gian siêu thị thông minh và vận hành ngành hàng Thực phẩm công nghệ"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-cover object-center"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-slate-900/15" />
      <div className="absolute inset-x-0 bottom-0 p-6 text-white sm:p-8 lg:p-12">
        <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">
          Nền tảng vận hành ngành hàng Thực phẩm công nghệ
        </p>
        <h2 className="mt-2 max-w-lg text-lg font-semibold leading-snug text-white sm:text-xl lg:text-2xl">
          Kiểm soát toàn diện lịch ca, mã vạch theo lô, hạn sử dụng và quy trình đào tạo nhân sự.
        </h2>
        <div className="mt-4 hidden flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-200/90 sm:flex lg:mt-5 lg:gap-x-5">
          <span>Phân quyền theo Email</span>
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span>Chấm công theo lịch ca</span>
          <span aria-hidden="true" className="text-slate-400">
            ·
          </span>
          <span>Trích xuất Excel cận date</span>
        </div>
      </div>
    </div>
  );

  // Pending approval view when signed in but not yet authorized by Admin
  if (firebaseUser && account && (!account.isActive || account.role === 'pending')) {
    return (
      <div className="grid min-h-screen grid-cols-1 bg-white lg:grid-cols-12">
        {renderHeroPanel()}

        <div className="flex flex-col justify-between bg-slate-50/40 px-6 py-8 sm:px-12 lg:col-span-6 lg:px-16 lg:py-10">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-700 text-xs font-bold text-white">
                TP
              </div>
              <span className="text-base font-bold tracking-tight text-slate-900">
                Quản lý vận hành TPCN
              </span>
            </div>
            <span className="text-xs font-medium text-slate-500">
              Chờ kích hoạt tài khoản
            </span>
          </div>

          <div className="mx-auto w-full max-w-lg py-10 lg:py-12">
            <div className="rounded-xl border border-slate-200/90 bg-white p-6 sm:p-8">
              <div className="mb-5 flex items-center gap-3.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <h1 className="text-lg font-semibold tracking-tight text-slate-900">
                    Tài khoản đang chờ phân quyền
                  </h1>
                  <p className="text-sm text-slate-500">
                    Quản lý vận hành TPCN
                  </p>
                </div>
              </div>

              <div className="space-y-3 border-y border-slate-200/80 py-5 text-sm text-slate-700">
                <p>
                  Bạn đã đăng nhập thành công bằng email{' '}
                  <span className="font-mono font-medium text-slate-900">
                    {firebaseUser.email}
                  </span>
                  .
                </p>
                <p className="leading-relaxed text-slate-600">
                  Email này chưa được Quản trị viên kích hoạt hoặc chưa nằm trong danh sách phân quyền nhân sự. Vui lòng liên hệ Quản trị viên để được gán quyền truy cập các phân hệ vận hành.
                </p>
              </div>

              {authError && (
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleRecheck}
                  disabled={rechecking}
                  className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors duration-150 hover:bg-sky-800 disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${rechecking ? 'animate-spin' : ''}`} />
                  <span>{rechecking ? 'Đang kiểm tra...' : 'Kiểm tra lại quyền truy cập'}</span>
                </button>
                <button
                  type="button"
                  onClick={logout}
                  className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-50"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Đăng xuất &amp; Đổi tài khoản</span>
                </button>
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-400">
            Quản lý vận hành TPCN · Bảo mật truy cập theo tài khoản Email
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-screen grid-cols-1 bg-white lg:grid-cols-12">
      {/* Left: Visual Architectural Panel */}
      {renderHeroPanel()}

      {/* Right: Sign-In Workspace Entry */}
      <div className="flex flex-col justify-between px-6 py-8 sm:px-12 lg:col-span-6 lg:px-16 lg:py-10">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-700 text-xs font-bold text-white">
              TP
            </div>
            <span className="text-base font-bold tracking-tight text-slate-900">
              Quản lý vận hành TPCN
            </span>
          </div>
          <span className="text-xs font-medium text-slate-500">
            Cổng nhân sự nội bộ
          </span>
        </div>

        <div className="mx-auto w-full max-w-md py-10 lg:py-12">
          <div className="mb-8">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">
              Đăng nhập hệ thống
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600">
              Sử dụng tài khoản Email Google đã được phân quyền để truy cập bảng điều hành, lịch làm việc, chấm công và theo dõi hàng hoá.
            </p>
          </div>

          {authError && (
            <div className="mb-6 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleLogin}
            disabled={signingIn}
            className="flex w-full items-center justify-center gap-3 whitespace-nowrap shrink-0 rounded-lg bg-sky-700 px-5 py-3 text-sm font-semibold text-white transition-colors duration-150 hover:bg-sky-800 disabled:opacity-60"
          >
            <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            <span>{signingIn ? 'Đang xác thực...' : 'Đăng nhập bằng Email Google'}</span>
          </button>

          <div className="mt-8 border-t border-slate-200/80 pt-6">
            <div className="flex items-start gap-3 text-xs leading-relaxed text-slate-500">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" />
              <p>
                Mỗi tài khoản Email được kiểm soát truy cập theo ma trận 9 phân hệ nghiệp vụ. Dữ liệu được đồng bộ bảo mật theo thời gian thực.
              </p>
            </div>
          </div>
        </div>

        <div className="text-xs text-slate-400">
          Quản lý vận hành TPCN · Bảo mật truy cập theo tài khoản Email
        </div>
      </div>
    </div>
  );
}
