/**
 * Compresses a browser image File client-side into a JPEG data URL
 * guaranteed to fit comfortably within Firestore document size limits.
 */
export async function compressProductImageFile(
  file: File,
  options: { maxDimension?: number; maxDataUrlLength?: number } = {}
): Promise<string> {
  const maxDimension = options.maxDimension ?? 960;
  const maxDataUrlLength = options.maxDataUrlLength ?? 420_000;

  if (!file.type.startsWith('image/')) {
    throw new Error('Vui lòng chọn đúng định dạng tệp hình ảnh (JPG, PNG, WebP...).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Không thể đọc dữ liệu hình ảnh.'));
      image.src = objectUrl;
    });

    const scale = Math.min(
      1,
      maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    let width = Math.max(1, Math.round((img.naturalWidth || maxDimension) * scale));
    let height = Math.max(1, Math.round((img.naturalHeight || maxDimension) * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý hình ảnh.');
    }

    let quality = 0.78;
    let dataUrl = '';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      canvas.width = width;
      canvas.height = height;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= maxDataUrlLength) {
        return dataUrl;
      }

      quality = Math.max(0.45, quality - 0.1);
      width = Math.max(320, Math.round(width * 0.8));
      height = Math.max(320, Math.round(height * 0.8));
    }

    if (dataUrl.length > maxDataUrlLength) {
      throw new Error('Kích thước ảnh sau nén vẫn quá lớn. Vui lòng chọn ảnh nhẹ hơn.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
