import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Camera,
  CheckCircle2,
  Mail,
  Phone,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  User,
} from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar';
import { useAuth } from '../contexts/AuthContext';
import { WorkspaceData } from '../hooks/useWorkspaceData';
import { compressProductImageFile } from '../lib/imageCompression';
import {
  clampStr,
  isValidAvatarUrl,
  isValidOptDateStr,
  isValidPhoneNumber,
  sanitizePhoneNumber,
} from '../lib/validation';
import { GENDER_LABELS, StaffGender } from '../types';

interface ProfileModuleProps {
  data: WorkspaceData;
}

export function ProfileModule(_props: ProfileModuleProps) {
  const {
    firebaseUser,
    account,
    updateUserProfile,
    syncFromGoogleAccount,
  } = useAuth();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const initialValues = useMemo(() => {
    return {
      displayName: account?.displayName || firebaseUser?.displayName || '',
      avatarUrl:
        account?.avatarUrl !== undefined
          ? account.avatarUrl
          : firebaseUser?.photoURL?.startsWith('https://')
            ? firebaseUser.photoURL
            : '',
      phoneNumber: account?.phoneNumber ?? '',
      birthDate: account?.birthDate ?? '',
      gender: (account?.gender ?? '') as StaffGender,
    };
  }, [account, firebaseUser]);

  const [displayName, setDisplayName] = useState(initialValues.displayName);
  const [avatarUrl, setAvatarUrl] = useState(initialValues.avatarUrl);
  const [phoneNumber, setPhoneNumber] = useState(initialValues.phoneNumber);
  const [birthDate, setBirthDate] = useState(initialValues.birthDate);
  const [gender, setGender] = useState<StaffGender>(initialValues.gender);

  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [syncingGoogle, setSyncingGoogle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const initialValuesKey = useMemo(() => JSON.stringify(initialValues), [initialValues]);
  const lastSyncedKeyRef = useRef<string>(initialValuesKey);

  useEffect(() => {
    if (lastSyncedKeyRef.current === initialValuesKey) return;
    lastSyncedKeyRef.current = initialValuesKey;
    setDisplayName(initialValues.displayName);
    setAvatarUrl(initialValues.avatarUrl);
    setPhoneNumber(initialValues.phoneNumber);
    setBirthDate(initialValues.birthDate);
    setGender(initialValues.gender);
  }, [initialValues, initialValuesKey]);

  const loginEmail = (account?.email || firebaseUser?.email || '').trim().toLowerCase();
  const googlePhotoUrl =
    firebaseUser?.photoURL && firebaseUser.photoURL.startsWith('https://')
      ? firebaseUser.photoURL.slice(0, 500)
      : '';

  if (!firebaseUser || !account) {
    return null;
  }

  const isDirty =
    displayName.trim() !== initialValues.displayName.trim() ||
    avatarUrl.trim() !== initialValues.avatarUrl.trim() ||
    sanitizePhoneNumber(phoneNumber) !== sanitizePhoneNumber(initialValues.phoneNumber) ||
    birthDate !== initialValues.birthDate ||
    gender !== initialValues.gender;

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setUploadingAvatar(true);
    try {
      const compressedDataUrl = await compressProductImageFile(file, {
        maxDimension: 320,
        maxDataUrlLength: 140_000,
      });
      setAvatarUrl(compressedDataUrl);
      setSuccessMsg('Đã xử lý ảnh đại diện mới. Nhấn "Lưu thông tin cá nhân" để hoàn tất.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể tải ảnh đại diện lên.'
      );
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleUseGoogleAvatar = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!googlePhotoUrl) {
      setErrorMsg('Tài khoản Google hiện tại chưa có ảnh đại diện công khai.');
      return;
    }
    setAvatarUrl(googlePhotoUrl);
  };

  const handleClearAvatar = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setAvatarUrl('');
  };

  const handleSyncFromGoogle = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSyncingGoogle(true);
    try {
      const snapshot = await syncFromGoogleAccount();
      if (snapshot.displayName) {
        setDisplayName(snapshot.displayName);
      }
      if (snapshot.avatarUrl) {
        setAvatarUrl(snapshot.avatarUrl);
      }
      setSuccessMsg(
        'Đã lấy tên hiển thị và ảnh đại diện từ tài khoản Google. Nhấn "Lưu thông tin cá nhân" để cập nhật.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể đồng bộ dữ liệu từ Google.'
      );
    } finally {
      setSyncingGoogle(false);
    }
  };

  const handleReset = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setDisplayName(initialValues.displayName);
    setAvatarUrl(initialValues.avatarUrl);
    setPhoneNumber(initialValues.phoneNumber);
    setBirthDate(initialValues.birthDate);
    setGender(initialValues.gender);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanName = clampStr(displayName, 100);
    if (!cleanName) {
      setErrorMsg('Họ và tên không được để trống.');
      return;
    }

    const cleanPhone = sanitizePhoneNumber(phoneNumber);
    if (!isValidPhoneNumber(cleanPhone)) {
      setErrorMsg(
        'Số điện thoại không hợp lệ (chỉ dùng chữ số, khoảng trắng, +, -, (), dấu chấm; độ dài 7–20 ký tự).'
      );
      return;
    }

    if (!isValidOptDateStr(birthDate)) {
      setErrorMsg('Ngày sinh chưa đúng định dạng ngày hợp lệ.');
      return;
    }

    if (!isValidAvatarUrl(avatarUrl)) {
      setErrorMsg('Ảnh đại diện không hợp lệ hoặc vượt quá dung lượng cho phép.');
      return;
    }

    setSaving(true);
    try {
      await updateUserProfile({
        displayName: cleanName,
        avatarUrl,
        phoneNumber: cleanPhone,
        birthDate,
        gender,
      });
      setSuccessMsg('Đã lưu thông tin cá nhân và liên hệ.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể lưu thông tin cá nhân.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-slate-900">
            Hồ sơ &amp; Thông tin cá nhân
          </h2>
          <p className="text-xs text-slate-500">
            Cập nhật ảnh đại diện và thông tin cá nhân &amp; liên hệ của bạn
          </p>
        </div>
        <button
          type="button"
          onClick={handleSyncFromGoogle}
          disabled={syncingGoogle || saving}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-sky-700 ${syncingGoogle ? 'animate-spin' : ''}`} />
          <span>{syncingGoogle ? 'Đang đồng bộ Google...' : 'Đồng bộ từ tài khoản Google'}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/90 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 bg-sky-50/80 px-4 py-3 text-sm text-sky-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" />
          <span>{successMsg}</span>
        </div>
      )}

      <form noValidate onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Avatar */}
        <div className="space-y-4 lg:col-span-4">
          <div className="rounded-xl border border-slate-200/80 bg-white p-6">
            <h3 className="text-sm font-semibold text-slate-900">Ảnh đại diện</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Hiển thị trên thanh điều hướng, lịch làm việc và danh bạ nhân sự
            </p>

            <div className="mt-5 flex flex-col items-center text-center">
              <div className="relative">
                <UserAvatar
                  name={displayName || account.displayName}
                  avatarUrl={avatarUrl}
                  size="xl"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  className="absolute right-0 bottom-0 flex h-8 w-8 items-center justify-center rounded-full border border-white bg-sky-700 text-white shadow-sm transition-colors hover:bg-sky-800 disabled:opacity-60"
                  title="Tải ảnh đại diện từ thiết bị"
                >
                  <Camera className="h-4 w-4" />
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarFileChange}
                className="hidden"
              />

              <p className="mt-3 text-sm font-semibold text-slate-900">
                {displayName.trim() || account.displayName}
              </p>
              <p className="mt-0.5 font-mono text-xs text-slate-500">{loginEmail}</p>

              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingAvatar}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Camera className="h-3.5 w-3.5 text-slate-500" />
                  <span>{uploadingAvatar ? 'Đang xử lý...' : 'Chọn ảnh mới'}</span>
                </button>

                {googlePhotoUrl && (
                  <button
                    type="button"
                    onClick={handleUseGoogleAvatar}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Ảnh Google</span>
                  </button>
                )}

                {avatarUrl && (
                  <button
                    type="button"
                    onClick={handleClearAvatar}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:border-red-200 hover:bg-red-50 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Xoá ảnh</span>
                  </button>
                )}
              </div>
              <p className="mt-3 text-xs text-slate-400">
                Hỗ trợ JPG, PNG, WebP. Ảnh được tự động nén gọn khi tải lên.
              </p>
            </div>
          </div>
        </div>

        {/* Right Column: Personal Identity & Contact */}
        <div className="space-y-5 lg:col-span-8">
          <div className="rounded-xl border border-slate-200/80 bg-white p-6">
            <div className="border-b border-slate-200/80 pb-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Thông tin cá nhân &amp; Liên hệ
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Thông tin cá nhân được bảo mật — chỉ bạn và Quản trị viên hệ thống có quyền xem
              </p>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Họ và tên <span className="text-red-500">*</span>
                </label>
                <div className="relative mt-1.5">
                  <User className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Nguyễn Văn A"
                    className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 text-sm text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Số điện thoại
                </label>
                <div className="relative mt-1.5">
                  <Phone className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="tel"
                    maxLength={20}
                    value={phoneNumber}
                    onChange={(e) => setPhoneNumber(e.target.value)}
                    placeholder="0901 234 567"
                    className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 font-mono text-sm text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Ngày sinh
                </label>
                <div className="relative mt-1.5">
                  <Calendar className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="date"
                    value={birthDate}
                    onChange={(e) => setBirthDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 font-mono text-sm text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Giới tính
                </label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value as StaffGender)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 transition-colors focus:border-sky-600 focus:ring-2 focus:ring-sky-500/15 focus:outline-none"
                >
                  <option value="">— Chọn giới tính —</option>
                  {(Object.keys(GENDER_LABELS) as Exclude<StaffGender, ''>[]).map((key) => (
                    <option key={key} value={key}>
                      {GENDER_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">
                  Gmail
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="email"
                    value={loginEmail}
                    disabled
                    readOnly
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 font-mono text-sm text-slate-600"
                  />
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Địa chỉ Gmail đang sử dụng để đăng nhập hệ thống
                </p>
              </div>
            </div>
          </div>

          {/* Save Bar */}
          <div className="space-y-3 rounded-xl border border-slate-200/80 bg-white px-6 py-4">
            {errorMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/90 px-3 py-2 text-xs text-red-800">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                <span>{errorMsg}</span>
              </div>
            )}
            {successMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/80 px-3 py-2 text-xs text-sky-900">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
                <span>{successMsg}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {isDirty ? 'Có thay đổi chưa được lưu' : 'Thông tin cá nhân đã được lưu'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={!isDirty || saving}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Hoàn tác</span>
                </button>
                <button
                  type="submit"
                  disabled={saving || uploadingAvatar}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-sky-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  <Save className="h-4 w-4" />
                  <span>{saving ? 'Đang lưu...' : 'Lưu thông tin cá nhân'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
