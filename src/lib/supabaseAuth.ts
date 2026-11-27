import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import { getSupabaseClient, requireSupabase } from './supabase';

export interface SupabaseGoogleSignInOptions {
  redirectTo?: string;
  forceAccountSelect?: boolean;
}

export interface SupabaseGoogleProfileSnapshot {
  uid: string;
  email: string;
  displayName: string;
  avatarUrl: string;
  emailVerified: boolean;
}

function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function resolveSupabaseOAuthRedirectUrl(customPath?: string): string {
  if (typeof window === 'undefined') return '';
  if (customPath && customPath.startsWith('https://')) {
    return customPath;
  }
  const origin = window.location.origin;
  if (!customPath) return origin;
  return customPath.startsWith('/') ? `${origin}${customPath}` : `${origin}/${customPath}`;
}

/**
 * Initiates Google OAuth via Supabase Auth.
 * In top-level windows (e.g. Vercel deployment), Supabase performs standard PKCE redirect.
 * Inside embedded preview iframes where Google blocks frame rendering, returns OAuth URL
 * and navigates top/popup safely when possible.
 */
export async function signInWithSupabaseGoogle(
  options: SupabaseGoogleSignInOptions = {}
): Promise<{ url?: string; redirected: boolean }> {
  const client = requireSupabase();
  const redirectTo = resolveSupabaseOAuthRedirectUrl(options.redirectTo);
  const queryParams: Record<string, string> = {
    access_type: 'offline',
    prompt: options.forceAccountSelect === false ? 'consent' : 'select_account',
  };

  if (isRunningInIframe()) {
    const { data, error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        queryParams,
        skipBrowserRedirect: true,
      },
    });
    if (error) {
      throw new Error(formatSupabaseAuthError(error));
    }
    if (data?.url && typeof window !== 'undefined') {
      try {
        if (window.top) {
          window.top.location.href = data.url;
          return { url: data.url, redirected: true };
        }
      } catch {
        // Cross-origin frame restriction: caller can display/open OAuth URL as fallback
      }
    }
    return { url: data?.url, redirected: false };
  }

  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      queryParams,
    },
  });

  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }

  return { url: data?.url, redirected: true };
}

export async function signOutSupabase(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
}

export async function getSupabaseSession(): Promise<Session | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.auth.getSession();
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
  return data.session;
}

export async function getSupabaseUser(): Promise<User | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await client.auth.getUser();
  if (error) {
    return null;
  }
  return data.user;
}

export function onSupabaseAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void
): () => void {
  const client = getSupabaseClient();
  if (!client) {
    return () => {};
  }
  const {
    data: { subscription },
  } = client.auth.onAuthStateChange(callback);
  return () => {
    subscription.unsubscribe();
  };
}

export function extractGoogleProfileSnapshot(
  user: User
): SupabaseGoogleProfileSnapshot {
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const email = (user.email || '').trim().toLowerCase();
  const rawName =
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    email.split('@')[0] ||
    'Nhân sự';
  const rawAvatar =
    (typeof meta.avatar_url === 'string' && meta.avatar_url) ||
    (typeof meta.picture === 'string' && meta.picture) ||
    '';

  return {
    uid: user.id,
    email,
    displayName: rawName.trim().slice(0, 100),
    avatarUrl: rawAvatar.startsWith('https://') ? rawAvatar.slice(0, 500) : '',
    emailVerified: Boolean(user.email_confirmed_at || meta.email_verified),
  };
}

export async function syncSupabaseAccountOnLogin(): Promise<unknown> {
  const client = requireSupabase();
  const { data, error } = await client.rpc('sync_current_user_account');
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
  return data;
}

export function formatSupabaseAuthError(err: unknown): string {
  const raw =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : err instanceof Error
        ? err.message
        : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('provider is not enabled')) {
    return 'Đăng nhập Google chưa được bật trong Supabase Authentication → Providers.';
  }
  if (lower.includes('redirect_uri') || lower.includes('redirect url')) {
    return 'Redirect URL chưa được cấp phép trong Supabase Authentication → URL Configuration.';
  }
  if (lower.includes('network') || lower.includes('fetch')) {
    return 'Lỗi kết nối mạng tới Supabase Auth. Vui lòng kiểm tra Internet và thử lại.';
  }
  return raw || 'Xác thực Supabase thất bại. Vui lòng thử lại.';
}
