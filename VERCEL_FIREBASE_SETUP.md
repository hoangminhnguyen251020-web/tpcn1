# Hướng dẫn triển khai Quản lý vận hành TPCN lên Vercel với Firebase `quanlyvanhanh1-c967a`

Tài liệu này hướng dẫn cấu hình project Firebase **`quanlyvanhanh1-c967a`** và triển khai ứng dụng lên **Vercel** mà **không cần backend hay Cloud Functions cấp Custom Claims**.

---

## Phần 1: Thiết lập Firebase Console (`quanlyvanhanh1-c967a`)

### 1. Lấy cấu hình Web App
1. Mở [Firebase Console](https://console.firebase.google.com/) và chọn project **`quanlyvanhanh1-c967a`**.
2. Vào **Project Settings (biểu tượng bánh răng) → General → Your apps**.
3. Nếu chưa có Web App, bấm **Add app (`</>`)**, đặt tên app và sao chép object `firebaseConfig` gồm:
   - `apiKey`
   - `authDomain` (`quanlyvanhanh1-c967a.firebaseapp.com`)
   - `projectId` (`quanlyvanhanh1-c967a`)
   - `storageBucket` (`quanlyvanhanh1-c967a.firebasestorage.app`)
   - `messagingSenderId`
   - `appId`
   - `measurementId` (tuỳ chọn)

### 2. Bật Google Sign-In & Cấp phép tên miền Vercel
1. Vào **Authentication → Sign-in method → Google → Enable → Save**.
2. Vào **Authentication → Settings → Authorized domains → Add domain**:
   - Thêm tên miền Production trên Vercel (ví dụ: `ten-app-cua-ban.vercel.app` hoặc custom domain của bạn).
   - Nếu dùng Vercel Preview URL, thêm cả domain preview cụ thể khi test (hoặc domain chính của bạn).

### 3. Tạo Firestore Database & Dán Security Rules
1. Vào **Firestore Database → Create database**.
2. Chọn **Standard edition**, giữ tên database mặc định **`(default)`** và chọn region (ví dụ `asia-southeast1` gần Việt Nam).
3. Chuyển sang tab **Rules**, copy toàn bộ nội dung file **`firestore.rules`** trong thư mục gốc dự án và dán vào trình soạn thảo Rules, sau đó bấm **Publish**.

#### Giải thích cơ chế Rules & Quản trị gốc (không cần Custom Claims):
- `firestore.rules` kiểm tra đăng nhập Google đã xác thực email (`request.auth != null && request.auth.token.email_verified == true`) và đọc trực tiếp hồ sơ phân quyền từ collection `userAccounts/{uid}` + `workspaceMeta/main` + `admins/{uid}` trong Firestore.
- Email Quản trị gốc mặc định trong Rules là `hoangminhnguyen251020@gmail.com`. Khi đăng nhập lần đầu bằng email này, hệ thống tự động tạo `admins/{uid}`, `userAccounts/{uid}` (role `admin`), `workspaceMeta/main` và `staffDirectory/{uid}`.
- Các nhân sự khác chỉ cần được Admin thêm trong mục **Phân quyền & Email** (`emailInvites`), khi họ đăng nhập bằng Google sẽ tự động được kích hoạt quyền tương ứng.

### 4. (Tuỳ chọn) Bật Firebase App Check (reCAPTCHA v3)
1. Tạo cặp khóa **reCAPTCHA v3** tại [Google reCAPTCHA Admin](https://www.google.com/recaptcha/admin) (thêm domain Vercel và `localhost` nếu test local).
2. Vào **Firebase Console → App Check → Apps → chọn Web App → Register với reCAPTCHA v3**, dán Secret Key vào Firebase Console.
3. Giữ lại **Site Key** (khóa công khai) để điền vào biến `VITE_FIREBASE_RECAPTCHA_SITE_KEY` trên Vercel.
4. Lưu ý: Chỉ bấm **Enforce** cho Firestore/Auth trong App Check sau khi đã cấu hình `VITE_FIREBASE_RECAPTCHA_SITE_KEY`, redeploy Vercel và xác nhận đăng nhập thành công.

---

## Phần 2: Cấu hình biến môi trường trên Vercel

1. Mở **Vercel Dashboard → chọn Project → Settings → Environment Variables**.
2. Thêm các biến sau (chọn phạm vi **Production** và **Preview** nếu muốn test cả trên branch preview):

| Tên biến | Giá trị | Bắt buộc |
| --- | --- | --- |
| `VITE_FIREBASE_API_KEY` | Giá trị `apiKey` của `quanlyvanhanh1-c967a` | Có |
| `VITE_FIREBASE_AUTH_DOMAIN` | `quanlyvanhanh1-c967a.firebaseapp.com` | Có |
| `VITE_FIREBASE_PROJECT_ID` | `quanlyvanhanh1-c967a` | Có |
| `VITE_FIREBASE_STORAGE_BUCKET` | `quanlyvanhanh1-c967a.firebasestorage.app` | Có |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Giá trị `messagingSenderId` | Có |
| `VITE_FIREBASE_APP_ID` | Giá trị `appId` | Có |
| `VITE_FIREBASE_MEASUREMENT_ID` | Giá trị `measurementId` | Không |
| `VITE_FIREBASE_DATABASE_ID` | Để trống (dùng `(default)`) | Không |
| `VITE_FIREBASE_RECAPTCHA_SITE_KEY` | Site Key reCAPTCHA v3 cho App Check | Tuỳ chọn |

### Lưu ý bảo mật & Redeploy
- **An toàn biến `VITE_*`**: Mọi biến bắt đầu bằng `VITE_` sẽ được nhúng vào mã JavaScript phía trình duyệt. Các thông số `VITE_FIREBASE_*` và `VITE_FIREBASE_RECAPTCHA_SITE_KEY` đều là khóa định danh công khai phía client (an toàn để public). **Tuyệt đối không** đặt khóa bí mật server (như `GEMINI_API_KEY`, reCAPTCHA Secret Key hay Service Account JSON) dưới tiền tố `VITE_`.
- **Khi nào cần Redeploy**: Vite đọc `VITE_*` tại thời điểm build (`npm run build`). Do đó, **bắt buộc phải bấm Redeploy** trên Vercel sau mỗi lần thêm mới hoặc sửa giá trị bất kỳ biến `VITE_FIREBASE_*` nào.
- **Cài đặt Build trên Vercel**: File `vercel.json` đã cấu hình sẵn `npm install --legacy-peer-deps`, `npm run build`, output `dist`, header `Cross-Origin-Opener-Policy: same-origin-allow-popups` (hỗ trợ popup đăng nhập Google) và rewrite SPA về `/index.html`.
