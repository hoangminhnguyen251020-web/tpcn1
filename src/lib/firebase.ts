import { FirebaseOptions, initializeApp } from 'firebase/app';
import { AppCheck, ReCaptchaV3Provider, initializeAppCheck } from 'firebase/app-check';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  doc,
  type Firestore,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
} from 'firebase/firestore';
import appletFirebaseConfig from '../../firebase-applet-config.json';

/**
 * Đọc biến môi trường Vite và bỏ qua các giá trị rỗng hoặc placeholder `REPLACE_WITH_*`.
 *
 * LƯU Ý BẢO MẬT (Client vs Server):
 * - Các biến `VITE_FIREBASE_*` dưới đây là cấu hình định danh phía trình duyệt (public client config).
 *   Chúng được nhúng vào bundle JS khi build trên Vite/Vercel và AN TOÀN để hiển thị ở client,
 *   vì mọi quyền đọc/ghi dữ liệu đều được bảo vệ bởi Firebase Authentication + Firestore Security Rules.
 * - Tuyệt đối KHÔNG đặt khóa bí mật server-side (như `GEMINI_API_KEY`, Service Account Private Key,
 *   hoặc OAuth Client Secret) với tiền tố `VITE_`. Các khóa bí mật chỉ được lưu trên server (`process.env`).
 *
 * HƯỚNG DẪN CẤU HÌNH VERCEL:
 * 1. Vào Vercel Dashboard → Project Settings → Environment Variables.
 * 2. Thêm các biến `VITE_FIREBASE_*` của project Firebase `quanlyvanhanh1-c967a` cho cả
 *    Production và Preview (xem chi tiết trong `.env.example` và `VERCEL_FIREBASE_SETUP.md`).
 * 3. Vì Vite thay thế `import.meta.env.VITE_*` tại thời điểm build (`npm run build`),
 *    sau mỗi lần thêm hoặc sửa biến môi trường trên Vercel bạn BẮT BUỘC phải Redeploy.
 */
function readEnvValue(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('REPLACE_WITH_')) return undefined;
  return trimmed;
}

const envFirebaseConfig = {
  apiKey: readEnvValue(import.meta.env.VITE_FIREBASE_API_KEY),
  authDomain: readEnvValue(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
  projectId: readEnvValue(import.meta.env.VITE_FIREBASE_PROJECT_ID),
  storageBucket: readEnvValue(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
  messagingSenderId: readEnvValue(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
  appId: readEnvValue(import.meta.env.VITE_FIREBASE_APP_ID),
  measurementId: readEnvValue(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID),
};

const hasAnyEnvConfig = Boolean(
  envFirebaseConfig.apiKey ||
    envFirebaseConfig.authDomain ||
    envFirebaseConfig.projectId ||
    envFirebaseConfig.appId
);

const hasCompleteEnvConfig = Boolean(
  envFirebaseConfig.apiKey &&
    envFirebaseConfig.authDomain &&
    envFirebaseConfig.projectId &&
    envFirebaseConfig.appId
);

const currentHostname = typeof window !== 'undefined' ? window.location.hostname : '';
const isAiStudioManagedHost =
  currentHostname === 'localhost' ||
  currentHostname === '127.0.0.1' ||
  currentHostname.endsWith('.run.app');
const hasProvisionedAppletConfig = Boolean(
  appletFirebaseConfig.projectId &&
    appletFirebaseConfig.projectId !== 'remixed-project-id' &&
    appletFirebaseConfig.apiKey
);

// Trong môi trường AI Studio Preview (*.run.app / localhost), luôn ưu tiên cấu hình
// đã cấp phát trong `firebase-applet-config.json` để khớp với Firestore database & backend.
// Khi triển khai ra ngoài (ví dụ Vercel), dùng biến `VITE_FIREBASE_*` nếu được khai báo đầy đủ.
const useEnvOverride = Boolean(
  hasCompleteEnvConfig && !(isAiStudioManagedHost && hasProvisionedAppletConfig)
);

if (!isAiStudioManagedHost && hasAnyEnvConfig && !hasCompleteEnvConfig) {
  console.warn(
    'Phát hiện một số biến VITE_FIREBASE_* nhưng chưa đủ 4 biến bắt buộc (VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID). Hệ thống đang tạm dùng cấu hình dự phòng.'
  );
}

const firebaseConfig: FirebaseOptions = useEnvOverride
  ? {
      apiKey: envFirebaseConfig.apiKey,
      authDomain: envFirebaseConfig.authDomain,
      projectId: envFirebaseConfig.projectId,
      storageBucket: envFirebaseConfig.storageBucket,
      messagingSenderId: envFirebaseConfig.messagingSenderId,
      appId: envFirebaseConfig.appId,
      ...(envFirebaseConfig.measurementId
        ? { measurementId: envFirebaseConfig.measurementId }
        : {}),
    }
  : {
      apiKey: appletFirebaseConfig.apiKey,
      authDomain: appletFirebaseConfig.authDomain,
      projectId: appletFirebaseConfig.projectId,
      storageBucket: appletFirebaseConfig.storageBucket,
      messagingSenderId: appletFirebaseConfig.messagingSenderId,
      appId: appletFirebaseConfig.appId,
      ...(appletFirebaseConfig.measurementId
        ? { measurementId: appletFirebaseConfig.measurementId }
        : {}),
    };

// Trên project riêng (như quanlyvanhanh1-c967a), database mặc định là `(default)` (không cần truyền databaseId)
// trừ khi bạn tạo named database và khai báo `VITE_FIREBASE_DATABASE_ID`.
const resolvedDatabaseId = useEnvOverride
  ? readEnvValue(import.meta.env.VITE_FIREBASE_DATABASE_ID)
  : readEnvValue(appletFirebaseConfig.firestoreDatabaseId);

const app = initializeApp(firebaseConfig);

// Tuỳ chọn bật Firebase App Check (reCAPTCHA v3) khi khai báo `VITE_FIREBASE_RECAPTCHA_SITE_KEY`
const reCaptchaSiteKey = useEnvOverride
  ? readEnvValue(import.meta.env.VITE_FIREBASE_RECAPTCHA_SITE_KEY)
  : readEnvValue(appletFirebaseConfig.recaptchaSiteKey);

export let appCheck: AppCheck | null = null;

if (typeof window !== 'undefined' && reCaptchaSiteKey) {
  try {
    const debugToken = readEnvValue(import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN);
    if (debugToken) {
      (
        self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }
      ).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken === 'true' ? true : debugToken;
    }
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(reCaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (appCheckErr) {
    console.warn('Không thể khởi tạo Firebase App Check:', appCheckErr);
  }
}

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      resolvedDatabaseId || undefined
    );
  } catch {
    return resolvedDatabaseId ? getFirestore(app, resolvedDatabaseId) : getFirestore(app);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function emailToInviteId(email: string): string {
  return email
    .trim()
    .toLowerCase()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'doc';
  const rand = Math.random().toString(36).slice(2, 8);
  return `${cleanPrefix}_${Date.now()}_${rand}`;
}

async function testConnection() {
  const attempt = () => getDocFromServer(doc(db, 'test', 'connection'));
  try {
    await attempt();
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await attempt();
      } catch (retryError) {
        if (
          retryError instanceof Error &&
          retryError.message.includes('the client is offline')
        ) {
          console.error('Vui lòng kiểm tra lại cấu hình Firebase hoặc kết nối mạng.');
        }
      }
    }
  }
}

void testConnection();
