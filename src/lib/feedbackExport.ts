import ExcelJS from 'exceljs';
import { CustomerFeedback, CustomerFeedbackTracker } from '../types';
import { downloadImageFile } from './imageDownload';

export interface FeedbackExcelRowInput {
  tracker: CustomerFeedbackTracker;
  item: CustomerFeedback;
  timeStr: string;
  dateStr: string;
}

export function downloadDataUrlImage(dataUrl: string, baseFilename: string): void {
  if (!dataUrl) return;
  void downloadImageFile(dataUrl, baseFilename || 'anh-san-pham');
}

async function normalizeImageForExcel(
  dataUrl: string
): Promise<{
  base64: string;
  extension: 'jpeg' | 'png' | 'gif';
  width: number;
  height: number;
} | null> {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;

  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = dataUrl;
  });

  if (!img) return null;

  const naturalW = img.naturalWidth || 120;
  const naturalH = img.naturalHeight || 90;
  const maxW = 112;
  const maxH = 84;
  const scale = Math.min(maxW / naturalW, maxH / naturalH, 1);
  const width = Math.max(24, Math.round(naturalW * scale));
  const height = Math.max(24, Math.round(naturalH * scale));

  const mimeMatch = dataUrl.match(/^data:image\/(jpeg|jpg|png|gif);base64,(.*)$/i);
  if (mimeMatch) {
    const rawExt = mimeMatch[1].toLowerCase();
    const extension: 'jpeg' | 'png' | 'gif' =
      rawExt === 'png' ? 'png' : rawExt === 'gif' ? 'gif' : 'jpeg';
    return {
      base64: mimeMatch[2],
      extension,
      width,
      height,
    };
  }

  // Fallback: re-encode WebP or other formats to JPEG via canvas
  const canvas = document.createElement('canvas');
  canvas.width = naturalW;
  canvas.height = naturalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, naturalW, naturalH);
  ctx.drawImage(img, 0, 0);
  const jpegUrl = canvas.toDataURL('image/jpeg', 0.85);
  const commaIdx = jpegUrl.indexOf(',');
  return {
    base64: commaIdx >= 0 ? jpegUrl.slice(commaIdx + 1) : jpegUrl,
    extension: 'jpeg',
    width,
    height,
  };
}

export async function exportCustomerFeedbackExcelWithImages(
  entries: FeedbackExcelRowInput[],
  filename: string
): Promise<void> {
  if (entries.length === 0) return;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Quản lý vận hành TPCN';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Y kien khach hang', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'STT', key: 'stt', width: 6 },
    { header: 'Thời gian thực tế gửi', key: 'actualTime', width: 22 },
    { header: 'Ngày gửi', key: 'date', width: 13 },
    { header: 'Họ và tên nhân sự', key: 'staffName', width: 24 },
    { header: 'Chức vụ', key: 'position', width: 18 },
    { header: 'Bộ phận', key: 'department', width: 24 },
    { header: 'Ý kiến số', key: 'slotLabel', width: 12 },
    { header: 'Phân loại', key: 'category', width: 20 },
    { header: 'Nội dung ý kiến khách hàng', key: 'content', width: 48 },
    { header: 'Hình ảnh đính kèm', key: 'imageCol', width: 19 },
    { header: 'Trạng thái', key: 'status', width: 16 },
    { header: 'Ghi chú quản lý', key: 'managerNote', width: 28 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0369A1' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  const IMAGE_COL_ZERO_BASED = 9; // 10th column ('Hình ảnh đính kèm')

  for (let i = 0; i < entries.length; i += 1) {
    const { tracker, item, timeStr, dateStr } = entries[i];
    const displayContent = item.productName
      ? `[${item.productName}] ${item.content}`
      : item.content;

    const excelRow = sheet.addRow({
      stt: i + 1,
      actualTime: `${timeStr} ${dateStr}`,
      date: dateStr,
      staffName: tracker.staffName,
      position: tracker.position || '—',
      department: tracker.department || '—',
      slotLabel: `Ý kiến ${item.slotIndex}`,
      category: item.category === 'product' ? 'Sản phẩm' : 'Chất lượng dịch vụ',
      content: displayContent,
      imageCol: item.imageDataUrl ? '' : 'Không có ảnh',
      status: item.status === 'reviewed' ? 'Đã xem xét' : 'Mới tiếp nhận',
      managerNote: item.managerNote || '',
    });

    excelRow.eachCell((cell) => {
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.font = { size: 10, color: { argb: 'FF0F172A' } };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
    excelRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };
    excelRow.getCell(7).alignment = { vertical: 'middle', horizontal: 'center' };
    excelRow.getCell(10).alignment = { vertical: 'middle', horizontal: 'center' };
    excelRow.getCell(11).alignment = { vertical: 'middle', horizontal: 'center' };

    const normalizedImg = item.imageDataUrl
      ? await normalizeImageForExcel(item.imageDataUrl)
      : null;

    if (normalizedImg) {
      excelRow.height = Math.max(72, Math.round(normalizedImg.height * 0.78) + 10);
      const imageId = workbook.addImage({
        base64: normalizedImg.base64,
        extension: normalizedImg.extension,
      });
      sheet.addImage(imageId, {
        tl: {
          col: IMAGE_COL_ZERO_BASED + 0.08,
          row: excelRow.number - 1 + 0.08,
        },
        ext: {
          width: normalizedImg.width,
          height: normalizedImg.height,
        },
        editAs: 'oneCell',
      });
    } else {
      const approxLines = Math.max(1, Math.ceil(displayContent.length / 45));
      excelRow.height = Math.max(24, approxLines * 15 + 8);
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
