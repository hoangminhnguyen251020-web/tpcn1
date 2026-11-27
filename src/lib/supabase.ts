import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseDatabase } from '../types/supabase';
import {
  getSupabaseConfigStatus,
  isSupabaseConfigured,
  supabaseConfig,
} from './supabaseConfig';

let cachedClient: SupabaseClient<SupabaseDatabase> | null = null;

function buildSupabaseClient(): SupabaseClient<SupabaseDatabase> | null {
  if (!isSupabaseConfigured) {
    return null;
  }

  return createClient<SupabaseDatabase>(
    supabaseConfig.url,
    supabaseConfig.publishableKey,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    }
  );
}

export const supabase: SupabaseClient<SupabaseDatabase> | null = (() => {
  cachedClient = buildSupabaseClient();
  return cachedClient;
})();

export function getSupabaseClient(): SupabaseClient<SupabaseDatabase> | null {
  if (!cachedClient && isSupabaseConfigured) {
    cachedClient = buildSupabaseClient();
  }
  return cachedClient;
}

export function requireSupabase(): SupabaseClient<SupabaseDatabase> {
  const client = getSupabaseClient();
  if (!client) {
    const status = getSupabaseConfigStatus();
    if (status.invalidUrl) {
      throw new Error(
        'Giá trị VITE_SUPABASE_URL không hợp lệ (cần URL HTTPS hợp lệ).'
      );
    }
    throw new Error(
      `Chưa cấu hình biến môi trường Supabase (${status.missingVars.join(', ')}).`
    );
  }
  return client;
}

export function emailToInviteKey(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
}

export function generateRecordId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'rec';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${cleanPrefix}_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${cleanPrefix}_${Date.now()}_${rand}`;
}

export async function testSupabaseConnection(): Promise<{
  ok: boolean;
  configured: boolean;
  error?: string;
}> {
  if (!isSupabaseConfigured) {
    return {
      ok: false,
      configured: false,
      error: 'Thiếu biến môi trường VITE_SUPABASE_URL hoặc VITE_SUPABASE_PUBLISHABLE_KEY.',
    };
  }

  try {
    const client = requireSupabase();
    const { error } = await client.auth.getSession();
    if (error) {
      return { ok: false, configured: true, error: error.message };
    }
    return { ok: true, configured: true };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      error: err instanceof Error ? err.message : 'Không thể kết nối tới Supabase.',
    };
  }
}
