export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

function readEnvStr(key: keyof ImportMetaEnv): string {
  const raw = import.meta.env?.[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function isValidHttpUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

const resolvedUrl = readEnvStr('VITE_SUPABASE_URL');
const resolvedPublishableKey =
  readEnvStr('VITE_SUPABASE_PUBLISHABLE_KEY') || readEnvStr('VITE_SUPABASE_ANON_KEY');

export const supabaseConfig: SupabaseConfig = {
  url: resolvedUrl,
  publishableKey: resolvedPublishableKey,
};

export const isSupabaseConfigured: boolean =
  isValidHttpUrl(supabaseConfig.url) && supabaseConfig.publishableKey.length > 0;

export function getSupabaseConfigStatus(): {
  configured: boolean;
  missingVars: string[];
  invalidUrl: boolean;
} {
  const missingVars: string[] = [];
  if (!supabaseConfig.url) {
    missingVars.push('VITE_SUPABASE_URL');
  }
  if (!supabaseConfig.publishableKey) {
    missingVars.push('VITE_SUPABASE_PUBLISHABLE_KEY');
  }
  const invalidUrl = Boolean(supabaseConfig.url) && !isValidHttpUrl(supabaseConfig.url);

  return {
    configured: isSupabaseConfigured,
    missingVars,
    invalidUrl,
  };
}
