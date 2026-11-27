import { PermissionLevel, PermissionsMap } from '../types';

export function clampStr(val: string | undefined | null, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

export function clampNum(val: number | string | undefined | null, min: number, max: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function sanitizeDateStr(val: string | undefined | null, fallback = ''): string {
  const clean = String(val ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  return fallback;
}

export function sanitizeTimeStr(val: string | undefined | null, fallback = '08:00'): string {
  const clean = String(val ?? '').trim();
  if (/^\d{2}:\d{2}$/.test(clean)) return clean;
  return fallback;
}

export function sanitizeUidList(uids: string[], maxLen = 50): string[] {
  const set = new Set<string>();
  for (const uid of uids) {
    const clean = String(uid ?? '').trim();
    if (/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) {
      set.add(clean);
      if (set.size >= maxLen) break;
    }
  }
  return Array.from(set);
}

export function sanitizeStringList(items: string[], maxLen: number, maxItemLen: number): string[] {
  return items
    .map((item) => clampStr(item, maxItemLen))
    .filter((item) => item.length > 0)
    .slice(0, maxLen);
}

export function sanitizePermissions(perms: Partial<PermissionsMap> | undefined): PermissionsMap {
  const validLevels: PermissionLevel[] = ['none', 'view', 'edit', 'manage'];
  const pick = (v: unknown, fallback: PermissionLevel = 'none'): PermissionLevel =>
    validLevels.includes(v as PermissionLevel) ? (v as PermissionLevel) : fallback;

  const hasAnyActivePerm =
    perms != null &&
    [
      perms.schedule,
      perms.plans,
      perms.barcode,
      perms.rbac,
      perms.attendance,
      perms.returns,
      perms.promotions,
      perms.expiry,
      perms.training,
    ].some((v) => v && v !== 'none');

  return {
    schedule: pick(perms?.schedule),
    plans: pick(perms?.plans),
    barcode: pick(perms?.barcode),
    rbac: pick(perms?.rbac),
    attendance: pick(perms?.attendance),
    returns: pick(perms?.returns),
    promotions: pick(perms?.promotions),
    expiry: pick(perms?.expiry),
    training: pick(perms?.training),
    feedback: pick(perms?.feedback, hasAnyActivePerm ? 'view' : 'none'),
    staff: pick(
      perms?.staff,
      hasAnyActivePerm
        ? perms?.rbac === 'manage' || perms?.schedule === 'manage'
          ? 'manage'
          : 'view'
        : 'none'
    ),
    warehouse: pick(
      perms?.warehouse,
      hasAnyActivePerm
        ? perms?.rbac === 'manage' || perms?.returns === 'manage'
          ? 'manage'
          : 'edit'
        : 'none'
    ),
  };
}

export function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatVnDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '—';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

export function formatCurrencyVnd(amount: number): string {
  return new Intl.NumberFormat('vi-VN').format(Math.round(amount)) + ' ₫';
}

export function daysUntilDate(isoDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return 9999;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(`${isoDate}T00:00:00`);
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function sanitizePhoneNumber(val: string | undefined | null): string {
  return String(val ?? '')
    .trim()
    .replace(/[\s\u00A0]+/g, ' ')
    .slice(0, 20);
}

export function isValidPhoneNumber(val: string): boolean {
  const clean = sanitizePhoneNumber(val);
  if (clean.length === 0) return true;
  return clean.length <= 20 && /^[0-9+\- ().]{7,20}$/.test(clean);
}

export function isValidOptDateStr(val: string | undefined | null): boolean {
  const clean = String(val ?? '').trim();
  return clean.length === 0 || /^\d{4}-\d{2}-\d{2}$/.test(clean);
}

export function isValidEmailAddress(val: string): boolean {
  const clean = String(val ?? '').trim().toLowerCase();
  if (clean.length === 0) return true;
  return clean.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
}

export function isValidAvatarUrl(val: string | undefined | null): boolean {
  const clean = String(val ?? '').trim();
  if (clean.length === 0) return true;
  if (clean.length > 200_000) return false;
  return (
    clean.startsWith('https://') ||
    clean.startsWith('data:image/jpeg;base64,') ||
    clean.startsWith('data:image/png;base64,') ||
    clean.startsWith('data:image/webp;base64,')
  );
}

export function getInitials(name: string | undefined | null, fallback = 'NV'): string {
  const clean = String(name ?? '').trim();
  if (!clean) return fallback;
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase() || fallback;
}

