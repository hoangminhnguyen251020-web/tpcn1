export function createSafeCanvas(
  logicalWidth: number,
  logicalHeight: number,
  errorLabel = 'xuất hình ảnh'
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; scale: number } {
  const safeW = Math.max(1, Math.ceil(logicalWidth));
  const safeH = Math.max(1, Math.ceil(logicalHeight));

  // Keep total pixel area under iOS Safari's 16.7M px limit and axis under 8192px
  const maxAxis = 8192;
  const maxArea = 15_000_000;

  const axisScale = Math.min(maxAxis / safeW, maxAxis / safeH);
  const areaScale = Math.sqrt(maxArea / (safeW * safeH));
  let scale = Math.min(2, axisScale, areaScale);
  scale = Math.max(0.5, Math.floor(scale * 100) / 100);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(safeW * scale));
  canvas.height = Math.max(1, Math.floor(safeH * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(`Không thể khởi tạo Canvas để ${errorLabel}.`);
  }
  ctx.scale(scale, scale);
  return { canvas, ctx, scale };
}

export function canvasToSafeImageDataUrl(
  canvas: HTMLCanvasElement,
  errorLabel = 'xuất hình ảnh'
): string {
  try {
    const pngUrl = canvas.toDataURL('image/png');
    if (pngUrl && pngUrl.startsWith('data:image/') && pngUrl.length > 100) {
      return pngUrl;
    }
  } catch {
    // Fall through to JPEG attempt if PNG encoding exceeds memory
  }

  try {
    const jpgUrl = canvas.toDataURL('image/jpeg', 0.92);
    if (jpgUrl && jpgUrl.startsWith('data:image/') && jpgUrl.length > 100) {
      return jpgUrl;
    }
  } catch {
    // Fall through to error below
  }

  throw new Error(
    `Bảng dữ liệu quá lớn cho bộ nhớ trình duyệt khi ${errorLabel}. Vui lòng dùng Bộ lọc để chia nhỏ danh sách trước khi xuất ảnh.`
  );
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Dữ liệu hình ảnh không hợp lệ.');
  }
  const header = dataUrl.slice(0, commaIdx);
  const base64 = dataUrl.slice(commaIdx + 1);
  const mimeMatch = header.match(/:(.*?);/);
  const mime = mimeMatch?.[1] || 'image/png';
  const byteString = atob(base64);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i += 1) {
    bytes[i] = byteString.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

function resolveFileNameWithExt(dataUrl: string, baseFilename: string): {
  filename: string;
  mime: string;
} {
  const mimeMatch = dataUrl.match(/^data:(image\/([a-zA-Z0-9+.-]+));base64,/);
  const mime = mimeMatch?.[1] || 'image/png';
  const rawExt = (mimeMatch?.[2] || 'png').toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const cleanBase = baseFilename
    .replace(/\.(png|jpg|jpeg|webp)$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return {
    filename: `${cleanBase || 'hinh-anh'}.${ext}`,
    mime,
  };
}

export function canShareImageFiles(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const testFile = new File([new Uint8Array([137, 80, 78, 71])], 'test.png', {
      type: 'image/png',
    });
    return navigator.canShare({ files: [testFile] });
  } catch {
    return false;
  }
}

export async function downloadImageFile(
  dataUrl: string,
  baseFilename: string
): Promise<{ ok: boolean; filename: string; error?: string }> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return {
      ok: false,
      filename: '',
      error: 'Không có dữ liệu hình ảnh hợp lệ để tải xuống.',
    };
  }

  const { filename } = resolveFileNameWithExt(dataUrl, baseFilename);

  try {
    const blob = dataUrlToBlob(dataUrl);
    const objectUrl = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // Delay revoking so mobile browsers / DownloadManager finish reading the Blob URL
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    }, 60_000);

    return { ok: true, filename };
  } catch (err) {
    return {
      ok: false,
      filename,
      error:
        err instanceof Error
          ? err.message
          : 'Trình duyệt không cho phép tải tệp trực tiếp. Vui lòng nhấn giữ vào ảnh để lưu.',
    };
  }
}

export async function shareImageFile(
  dataUrl: string,
  baseFilename: string,
  title: string
): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    return { ok: false, error: 'Không có dữ liệu hình ảnh hợp lệ để chia sẻ.' };
  }
  if (!canShareImageFiles()) {
    return {
      ok: false,
      error: 'Thiết bị chưa hỗ trợ chia sẻ tệp trực tiếp.',
    };
  }

  try {
    const { filename, mime } = resolveFileNameWithExt(dataUrl, baseFilename);
    const blob = dataUrlToBlob(dataUrl);
    const file = new File([blob], filename, { type: mime });
    await navigator.share({
      files: [file],
      title,
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Không thể mở menu Lưu/Chia sẻ ảnh trên thiết bị này.',
    };
  }
}
