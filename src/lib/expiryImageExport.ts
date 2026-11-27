import { canvasToSafeImageDataUrl, createSafeCanvas } from './imageDownload';
import { formatVnDate, todayIsoDate } from './validation';

export interface ExpiryImageExportRow {
  stt: number;
  systemSupplierName: string;
  supplierName: string;
  productCode: string;
  barcode: string;
  productName: string;
  category: string;
  unit: string;
  mfgDate: string;
  expiryDate: string;
  daysRemaining: number;
  isExpired: boolean;
  isWarn45: boolean;
  returnPolicy: string;
  returnStatusLabel: string;
  returnAlertStatus: 'none' | 'not_returnable' | 'expired_action' | 'due' | 'upcoming' | 'ok';
  returnAlertMessage: string;
  notes: string;
  assigneeName: string;
}

export type ExpiryImageLayout = 'landscape' | 'mobile';

const SANS_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawTopRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 4
): string[] {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushToken = (token: string) => {
    let remaining = token;
    while (remaining.length > 0) {
      if (ctx.measureText(remaining).width <= maxWidth) {
        current = remaining;
        return;
      }
      let sliceLen = remaining.length;
      while (sliceLen > 1 && ctx.measureText(remaining.slice(0, sliceLen)).width > maxWidth) {
        sliceLen -= 1;
      }
      lines.push(remaining.slice(0, sliceLen));
      remaining = remaining.slice(sliceLen);
      if (lines.length >= maxLines) {
        current = '';
        return;
      }
    }
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = '';
        if (lines.length >= maxLines) break;
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        pushToken(word);
        if (lines.length >= maxLines) break;
      }
    }
  }

  if (current && lines.length < maxLines) {
    lines.push(current);
  } else if (current && lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = `${last}…`;
  }

  return lines;
}

function createSafeScaledCanvas(logicalWidth: number, logicalHeight: number) {
  return createSafeCanvas(logicalWidth, logicalHeight, 'xuất ảnh Hạn sử dụng hàng hoá');
}

function getDaysStatusBadgeText(row: ExpiryImageExportRow): string {
  if (row.daysRemaining < 0) return `Quá hạn ${Math.abs(row.daysRemaining)} ngày`;
  if (row.daysRemaining === 0) return 'Hết hạn hôm nay (0 ngày)';
  if (row.isWarn45) return `Còn ${row.daysRemaining} ngày · Cảnh báo ≤ 1.5 tháng`;
  return `Còn ${row.daysRemaining} ngày sử dụng`;
}

function renderLandscapeExpiry(params: {
  rows: ExpiryImageExportRow[];
  title: string;
  subtitle: string;
}): string {
  const { rows, title, subtitle } = params;

  const outerPad = 24;
  const boardWidth = 1620;
  const canvasWidth = boardWidth + outerPad * 2;

  // Columns sum to 1620:
  const cols = [
    { key: 'stt', label: 'STT', width: 48, align: 'center' as const },
    { key: 'supplier', label: 'Tên NCC HT', width: 155, align: 'left' as const },
    { key: 'code', label: 'Mã hàng', width: 112, align: 'left' as const },
    { key: 'barcode', label: 'Mã vạch', width: 120, align: 'left' as const },
    { key: 'name', label: 'Tên hàng', width: 245, align: 'left' as const },
    { key: 'unit', label: 'ĐVT', width: 64, align: 'center' as const },
    { key: 'mfg', label: 'Ngày SX', width: 98, align: 'left' as const },
    { key: 'exp', label: 'Hạn SD', width: 100, align: 'left' as const },
    { key: 'policy', label: 'Đổi trả SP', width: 222, align: 'left' as const },
    { key: 'alertNotes', label: 'Cảnh báo & Ghi chú', width: 380, align: 'left' as const },
    { key: 'assignee', label: 'PT', width: 76, align: 'left' as const },
  ];

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Không thể đo kích thước bảng.');

  const headerBarHeight = 86;
  const tableHeaderHeight = 44;
  const lineH = 17.5;
  const padY = 11;

  interface MeasuredRow {
    row: ExpiryImageExportRow;
    sysSupLines: string[];
    codeLines: string[];
    barcodeLines: string[];
    nameLines: string[];
    unitLines: string[];
    policyLines: string[];
    statusText: string;
    returnMsgLines: string[];
    noteLines: string[];
    assigneeLines: string[];
    height: number;
  }

  const measuredRows: MeasuredRow[] = rows.map((row) => {
    mCtx.font = `600 12px ${MONO_FONT}`;
    const sysSupLines = wrapTextLines(
      mCtx,
      row.systemSupplierName || '—',
      cols[1].width - 16,
      2
    );
    const codeLines = wrapTextLines(mCtx, row.productCode, cols[2].width - 14, 2);

    mCtx.font = `400 11.5px ${MONO_FONT}`;
    const barcodeLines = wrapTextLines(mCtx, row.barcode || '—', cols[3].width - 14, 2);

    mCtx.font = `600 12.5px ${SANS_FONT}`;
    const nameLines = wrapTextLines(mCtx, row.productName, cols[4].width - 16, 3);
    const assigneeLines = wrapTextLines(mCtx, row.assigneeName || '—', cols[10].width - 14, 3);

    mCtx.font = `500 12px ${SANS_FONT}`;
    const unitLines = wrapTextLines(mCtx, row.unit || '—', cols[5].width - 10, 2);
    const policyLines = wrapTextLines(mCtx, row.returnPolicy || '—', cols[8].width - 16, 4);

    const statusText = getDaysStatusBadgeText(row);
    const hasReturnAlert =
      row.returnAlertStatus === 'due' ||
      row.returnAlertStatus === 'upcoming' ||
      row.returnAlertStatus === 'expired_action';

    mCtx.font = `600 11.5px ${SANS_FONT}`;
    const returnMsgLines = hasReturnAlert
      ? wrapTextLines(mCtx, row.returnAlertMessage, cols[9].width - 24, 3)
      : row.returnAlertStatus === 'not_returnable' && (row.isWarn45 || row.isExpired)
        ? wrapTextLines(mCtx, row.returnAlertMessage, cols[9].width - 18, 2)
        : [];

    mCtx.font = `400 12px ${SANS_FONT}`;
    const noteLines = row.notes
      ? wrapTextLines(mCtx, `Ghi chú: ${row.notes}`, cols[9].width - 18, 3)
      : [];

    const supHeight = sysSupLines.length * lineH;
    const nameHeight = nameLines.length * lineH;
    const policyHeight = policyLines.length * lineH + (row.returnStatusLabel ? 18 : 0);
    const alertHeight =
      26 +
      (returnMsgLines.length > 0 ? returnMsgLines.length * 16 + 10 : 0) +
      (noteLines.length > 0 ? noteLines.length * 16 + 4 : 0);
    const textColHeight = Math.max(
      codeLines.length * lineH,
      barcodeLines.length * lineH,
      unitLines.length * lineH,
      assigneeLines.length * lineH,
      supHeight,
      nameHeight,
      policyHeight,
      alertHeight,
      lineH
    );

    const height = Math.max(52, Math.ceil(textColHeight + padY * 2));
    return {
      row,
      sysSupLines,
      codeLines,
      barcodeLines,
      nameLines,
      unitLines,
      policyLines,
      statusText,
      returnMsgLines,
      noteLines,
      assigneeLines,
      height,
    };
  });

  const bodyHeight =
    measuredRows.length === 0 ? 96 : measuredRows.reduce((sum, r) => sum + r.height, 0);
  const footerHeight = 38;
  const boardHeight = headerBarHeight + tableHeaderHeight + bodyHeight + footerHeight;
  const canvasHeight = boardHeight + outerPad * 2;

  const { canvas, ctx } = createSafeScaledCanvas(canvasWidth, canvasHeight);

  // Outer canvas background
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const bx = outerPad;
  const by = outerPad;

  // Card shadow
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  // Outer border
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Header banner
  ctx.save();
  drawTopRoundRect(ctx, bx, by, boardWidth, headerBarHeight, 14);
  const grad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerBarHeight);
  grad.addColorStop(0, '#0F172A');
  grad.addColorStop(0.6, '#0C4A6E');
  grad.addColorStop(1, '#0369A1');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Header title & subtitle
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 22px ${SANS_FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(title, bx + 24, by + 31);

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `500 13px ${SANS_FONT}`;
  ctx.fillText(subtitle, bx + 24, by + 59);

  // Summary chips
  const expiredCount = rows.filter((r) => r.isExpired).length;
  const warn45Count = rows.filter((r) => !r.isExpired && r.isWarn45).length;
  const returnDueCount = rows.filter(
    (r) =>
      r.returnAlertStatus === 'due' ||
      r.returnAlertStatus === 'upcoming' ||
      r.returnAlertStatus === 'expired_action'
  ).length;
  const safeCount = rows.filter((r) => !r.isExpired && !r.isWarn45).length;

  const chips = [
    { label: 'Đã hết hạn', value: `${expiredCount}`, accent: '#FCA5A5' },
    { label: 'Cảnh báo ≤ 45d', value: `${warn45Count}`, accent: '#FCD34D' },
    { label: 'Báo đổi trả', value: `${returnDueCount}`, accent: '#FDBA74' },
    { label: 'An toàn (>45d)', value: `${safeCount}`, accent: '#BAE6FD' },
  ];

  let chipRightX = bx + boardWidth - 22;
  for (let i = chips.length - 1; i >= 0; i -= 1) {
    const chip = chips[i];
    const chipW = 126;
    const chipH = 48;
    const chipX = chipRightX - chipW;
    const chipY = by + 19;

    drawRoundRect(ctx, chipX, chipY, chipW, chipH, 10);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = chip.accent;
    ctx.font = `600 10px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(chip.label.toUpperCase(), chipX + chipW / 2, chipY + 15);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 16px ${MONO_FONT}`;
    ctx.fillText(chip.value, chipX + chipW / 2, chipY + 34);

    chipRightX = chipX - 10;
  }

  // Table header
  const thY = by + headerBarHeight;
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(bx + 1, thY, boardWidth - 2, tableHeaderHeight);

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bx, thY + tableHeaderHeight);
  ctx.lineTo(bx + boardWidth, thY + tableHeaderHeight);
  ctx.stroke();

  let colX = bx;
  ctx.fillStyle = '#334155';
  ctx.font = `700 11px ${SANS_FONT}`;
  ctx.textBaseline = 'middle';

  cols.forEach((col, cIdx) => {
    if (cIdx > 0) {
      ctx.strokeStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(colX, thY);
      ctx.lineTo(colX, thY + tableHeaderHeight);
      ctx.stroke();
    }
    if (col.align === 'center') {
      ctx.textAlign = 'center';
      ctx.fillText(col.label.toUpperCase(), colX + col.width / 2, thY + tableHeaderHeight / 2);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(col.label.toUpperCase(), colX + 8, thY + tableHeaderHeight / 2);
    }
    colX += col.width;
  });

  // Table body
  let currY = thY + tableHeaderHeight;

  if (measuredRows.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `500 14px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText('Chưa có sản phẩm nào trong danh sách theo dõi Hạn sử dụng.', bx + boardWidth / 2, currY + 48);
    currY += 96;
  } else {
    measuredRows.forEach((mr, rIdx) => {
      const { row } = mr;
      const rowH = mr.height;

      // Semantic background shading
      ctx.fillStyle = row.isExpired
        ? '#FEF2F2'
        : row.isWarn45
          ? '#FFFBEB'
          : rIdx % 2 === 1
            ? '#F8FAFC'
            : '#FFFFFF';
      ctx.fillRect(bx + 1, currY, boardWidth - 2, rowH);

      // Divider
      ctx.strokeStyle = row.isExpired ? '#FECACA' : row.isWarn45 ? '#FDE68A' : '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx, currY + rowH);
      ctx.lineTo(bx + boardWidth, currY + rowH);
      ctx.stroke();

      let cx = bx;
      const textTopY = currY + padY + 9;
      ctx.textBaseline = 'middle';

      cols.forEach((col, cIdx) => {
        if (cIdx > 0) {
          ctx.strokeStyle = row.isExpired
            ? '#FEE2E2'
            : row.isWarn45
              ? '#FEF3C7'
              : '#F1F5F9';
          ctx.beginPath();
          ctx.moveTo(cx, currY);
          ctx.lineTo(cx, currY + rowH);
          ctx.stroke();
        }

        if (cIdx === 0) {
          // STT
          ctx.fillStyle = '#475569';
          ctx.font = `700 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText(String(row.stt), cx + col.width / 2, textTopY);
        } else if (cIdx === 1) {
          // Tên NCC HT
          ctx.fillStyle = '#075985';
          ctx.font = `600 12px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          mr.sysSupLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, textTopY + li * lineH));
        } else if (cIdx === 2) {
          // Mã hàng
          ctx.fillStyle = '#0F172A';
          ctx.font = `700 12px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          mr.codeLines.forEach((ln, li) => ctx.fillText(ln, cx + 7, textTopY + li * lineH));
        } else if (cIdx === 3) {
          // Mã vạch
          ctx.fillStyle = '#475569';
          ctx.font = `400 11.5px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          mr.barcodeLines.forEach((ln, li) => ctx.fillText(ln, cx + 7, textTopY + li * lineH));
        } else if (cIdx === 4) {
          // Tên hàng
          ctx.fillStyle = '#0F172A';
          ctx.font = `600 12.5px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.nameLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, textTopY + li * lineH));
        } else if (cIdx === 5) {
          // ĐVT
          ctx.fillStyle = '#334155';
          ctx.font = `500 12px ${SANS_FONT}`;
          ctx.textAlign = 'center';
          mr.unitLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + col.width / 2, textTopY + li * lineH)
          );
        } else if (cIdx === 6) {
          // Ngày SX
          ctx.fillStyle = row.mfgDate ? '#475569' : '#94A3B8';
          ctx.font = `500 11.5px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          ctx.fillText(row.mfgDate ? formatVnDate(row.mfgDate) : '—', cx + 8, textTopY);
        } else if (cIdx === 7) {
          // Hạn SD
          ctx.fillStyle = row.isExpired ? '#B91C1C' : row.isWarn45 ? '#B45309' : '#0F172A';
          ctx.font = `700 12px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          ctx.fillText(formatVnDate(row.expiryDate), cx + 8, textTopY);
        } else if (cIdx === 8) {
          // Đổi trả SP + Tình trạng
          ctx.fillStyle = row.returnPolicy ? '#1E293B' : '#94A3B8';
          ctx.font = `400 11.5px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.policyLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, textTopY + li * lineH));
          if (row.returnStatusLabel) {
            ctx.fillStyle = '#475569';
            ctx.font = `600 10.5px ${SANS_FONT}`;
            ctx.fillText(
              `Xử lý: ${row.returnStatusLabel}`,
              cx + 8,
              textTopY + mr.policyLines.length * lineH + 2
            );
          }
        } else if (cIdx === 9) {
          // Cảnh báo & Ghi chú
          let alertY = currY + padY;

          // Days remaining badge
          ctx.font = `700 11px ${SANS_FONT}`;
          const badgeW = Math.min(col.width - 16, ctx.measureText(mr.statusText).width + 16);
          drawRoundRect(ctx, cx + 8, alertY, badgeW, 22, 5);
          ctx.fillStyle = row.isExpired ? '#FEE2E2' : row.isWarn45 ? '#FEF3C7' : '#E0F2FE';
          ctx.fill();
          ctx.fillStyle = row.isExpired ? '#991B1B' : row.isWarn45 ? '#92400E' : '#075985';
          ctx.textAlign = 'left';
          ctx.fillText(mr.statusText, cx + 16, alertY + 11);
          alertY += 27;

          if (mr.returnMsgLines.length > 0) {
            const isUpcoming = row.returnAlertStatus === 'upcoming';
            const isNotRet = row.returnAlertStatus === 'not_returnable';
            if (!isNotRet) {
              const boxH = mr.returnMsgLines.length * 16 + 8;
              drawRoundRect(ctx, cx + 8, alertY, col.width - 16, boxH, 5);
              ctx.fillStyle = isUpcoming ? '#FEF3C7' : '#FFEDD5';
              ctx.fill();
              ctx.fillStyle = isUpcoming ? '#92400E' : '#9A3412';
              ctx.font = `600 11px ${SANS_FONT}`;
              mr.returnMsgLines.forEach((ln, li) =>
                ctx.fillText(ln, cx + 14, alertY + 11 + li * 16)
              );
              alertY += boxH + 5;
            } else {
              ctx.fillStyle = '#475569';
              ctx.font = `500 11px ${SANS_FONT}`;
              mr.returnMsgLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, alertY + 8 + li * 16));
              alertY += mr.returnMsgLines.length * 16 + 4;
            }
          }

          if (mr.noteLines.length > 0) {
            ctx.fillStyle = '#334155';
            ctx.font = `400 11.5px ${SANS_FONT}`;
            mr.noteLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, alertY + 8 + li * 16));
          }
        } else if (cIdx === 10) {
          // Người phụ trách
          ctx.fillStyle = '#1E293B';
          ctx.font = `600 12px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.assigneeLines.forEach((ln, li) => ctx.fillText(ln, cx + 7, textTopY + li * lineH));
        }

        cx += col.width;
      });

      currY += rowH;
    });
  }

  // Footer
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(bx + 1, currY, boardWidth - 2, footerHeight - 1);
  ctx.fillStyle = '#64748B';
  ctx.font = `500 11.5px ${SANS_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    'Sắp xếp STT theo Hạn sử dụng từ gần nhất đến xa nhất · Cảnh báo trước 1.5 tháng (45 ngày) & chính sách đổi trả NCC',
    bx + 20,
    currY + footerHeight / 2
  );
  ctx.textAlign = 'right';
  ctx.fillText(`Xuất ngày ${formatVnDate(todayIsoDate())}`, bx + boardWidth - 20, currY + footerHeight / 2);

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Hạn sử dụng hàng hoá');
}

function renderMobileExpiry(params: {
  rows: ExpiryImageExportRow[];
  title: string;
  subtitle: string;
}): string {
  const { rows, title, subtitle } = params;

  const outerPad = 16;
  const boardWidth = 720;
  const canvasWidth = boardWidth + outerPad * 2;
  const cardPadX = 18;
  const innerCardW = boardWidth - cardPadX * 2;

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Không thể đo kích thước thẻ.');

  const headerBarHeight = 82;
  const lineH = 19;

  interface MeasuredCard {
    row: ExpiryImageExportRow;
    nameLines: string[];
    policyLines: string[];
    statusText: string;
    returnMsgLines: string[];
    noteLines: string[];
    height: number;
  }

  const measuredCards: MeasuredCard[] = rows.map((row) => {
    mCtx.font = `700 15px ${SANS_FONT}`;
    const nameLines = wrapTextLines(mCtx, row.productName, innerCardW - 28, 3);

    mCtx.font = `400 12.5px ${SANS_FONT}`;
    const policyText = row.returnPolicy
      ? `Đổi trả SP: ${row.returnPolicy} (${row.returnStatusLabel})`
      : `Đổi trả SP: — (${row.returnStatusLabel})`;
    const policyLines = wrapTextLines(mCtx, policyText, innerCardW - 28, 3);

    const hasReturnAlert =
      row.returnAlertStatus === 'due' ||
      row.returnAlertStatus === 'upcoming' ||
      row.returnAlertStatus === 'expired_action';
    mCtx.font = `600 12px ${SANS_FONT}`;
    const returnMsgLines = hasReturnAlert
      ? wrapTextLines(mCtx, row.returnAlertMessage, innerCardW - 44, 3)
      : [];

    mCtx.font = `400 12.5px ${SANS_FONT}`;
    const noteLines = row.notes
      ? wrapTextLines(mCtx, `Ghi chú: ${row.notes}`, innerCardW - 28, 3)
      : [];

    const height =
      32 + // top meta bar
      nameLines.length * lineH +
      10 +
      56 + // 4-col info box (NCC HT, Mã vạch, NSX, HSD)
      10 +
      26 + // days status pill
      8 +
      policyLines.length * 17 +
      (returnMsgLines.length > 0 ? returnMsgLines.length * 17 + 16 : 0) +
      (noteLines.length > 0 ? noteLines.length * 17 + 8 : 0) +
      16;

    return {
      row,
      nameLines,
      policyLines,
      statusText: getDaysStatusBadgeText(row),
      returnMsgLines,
      noteLines,
      height,
    };
  });

  const gapY = 12;
  const bodyPadY = 16;
  const bodyHeight =
    measuredCards.length === 0
      ? 100
      : bodyPadY * 2 +
        measuredCards.reduce((s, c) => s + c.height, 0) +
        Math.max(0, measuredCards.length - 1) * gapY;

  const footerHeight = 36;
  const boardHeight = headerBarHeight + bodyHeight + footerHeight;
  const canvasHeight = boardHeight + outerPad * 2;

  const { canvas, ctx } = createSafeScaledCanvas(canvasWidth, canvasHeight);

  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const bx = outerPad;
  const by = outerPad;

  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Header
  ctx.save();
  drawTopRoundRect(ctx, bx, by, boardWidth, headerBarHeight, 14);
  const grad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerBarHeight);
  grad.addColorStop(0, '#0F172A');
  grad.addColorStop(1, '#0369A1');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 18px ${SANS_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, bx + 20, by + 29);

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `500 12.5px ${SANS_FONT}`;
  ctx.fillText(subtitle, bx + 20, by + 55);

  let currY = by + headerBarHeight + bodyPadY;

  if (measuredCards.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `500 14px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText('Chưa có sản phẩm nào trong danh sách theo dõi Hạn sử dụng.', bx + boardWidth / 2, currY + 34);
    currY += 70;
  } else {
    for (const mc of measuredCards) {
      const { row } = mc;
      const cx = bx + cardPadX;

      drawRoundRect(ctx, cx, currY, innerCardW, mc.height, 10);
      ctx.fillStyle = row.isExpired ? '#FEF2F2' : row.isWarn45 ? '#FFFBEB' : '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = row.isExpired ? '#FECACA' : row.isWarn45 ? '#FDE68A' : '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.stroke();

      let pillX = cx + 14;
      const topY = currY + 20;

      // STT
      const sttStr = `#${row.stt}`;
      ctx.font = `700 11.5px ${MONO_FONT}`;
      const sttW = ctx.measureText(sttStr).width + 12;
      drawRoundRect(ctx, pillX, topY - 10, sttW, 20, 5);
      ctx.fillStyle = '#E2E8F0';
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'center';
      ctx.fillText(sttStr, pillX + sttW / 2, topY);
      pillX += sttW + 8;

      // Product code
      ctx.fillStyle = '#0F172A';
      ctx.font = `700 13px ${MONO_FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(row.productCode, pillX, topY);
      pillX += ctx.measureText(row.productCode).width + 10;

      // Unit
      if (row.unit) {
        ctx.font = `600 11.5px ${SANS_FONT}`;
        const uW = ctx.measureText(row.unit).width + 12;
        drawRoundRect(ctx, pillX, topY - 10, uW, 20, 5);
        ctx.fillStyle = '#E0F2FE';
        ctx.fill();
        ctx.fillStyle = '#0369A1';
        ctx.textAlign = 'center';
        ctx.fillText(row.unit, pillX + uW / 2, topY);
        pillX += uW + 10;
      }

      // Assignee right
      if (row.assigneeName) {
        ctx.fillStyle = '#475569';
        ctx.font = `600 12px ${SANS_FONT}`;
        ctx.textAlign = 'right';
        ctx.fillText(`PT: ${row.assigneeName}`, cx + innerCardW - 14, topY);
      }

      // Product Name
      let textY = currY + 42;
      ctx.fillStyle = '#0F172A';
      ctx.font = `700 15px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      mc.nameLines.forEach((ln, li) => ctx.fillText(ln, cx + 14, textY + li * lineH));
      textY += mc.nameLines.length * lineH + 8;

      // Info Box: Tên NCC HT | Mã vạch | NSX | HSD
      const boxH = 54;
      drawRoundRect(ctx, cx + 14, textY, innerCardW - 28, boxH, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = row.isExpired ? '#FECACA' : row.isWarn45 ? '#FDE68A' : '#E2E8F0';
      ctx.stroke();

      const colW = (innerCardW - 28) / 4;
      const boxCols = [
        { label: 'TÊN NCC HT', val: row.systemSupplierName || '—', color: '#075985', mono: true },
        { label: 'MÃ VẠCH', val: row.barcode || '—', color: '#475569', mono: true },
        {
          label: 'NGÀY SX',
          val: row.mfgDate ? formatVnDate(row.mfgDate) : '—',
          color: '#475569',
          mono: true,
        },
        {
          label: 'HẠN SỬ DỤNG',
          val: formatVnDate(row.expiryDate),
          color: row.isExpired ? '#B91C1C' : row.isWarn45 ? '#B45309' : '#0F172A',
          mono: true,
          bold: true,
        },
      ];

      boxCols.forEach((bc, i) => {
        const bxCell = cx + 14 + i * colW;
        if (i > 0) {
          ctx.strokeStyle = '#F1F5F9';
          ctx.beginPath();
          ctx.moveTo(bxCell, textY + 6);
          ctx.lineTo(bxCell, textY + boxH - 6);
          ctx.stroke();
        }
        ctx.fillStyle = '#94A3B8';
        ctx.font = `700 10px ${SANS_FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(bc.label, bxCell + 10, textY + 17);

        ctx.fillStyle = bc.color;
        ctx.font = `${bc.bold ? '700 13px' : '600 12px'} ${bc.mono ? MONO_FONT : SANS_FONT}`;
        const fitted = wrapTextLines(ctx, bc.val, colW - 16, 1)[0] || bc.val;
        ctx.fillText(fitted, bxCell + 10, textY + 37);
      });

      textY += boxH + 10;

      // Remaining days status bar
      ctx.font = `700 11.5px ${SANS_FONT}`;
      const badgeW = Math.min(innerCardW - 28, ctx.measureText(mc.statusText).width + 18);
      drawRoundRect(ctx, cx + 14, textY, badgeW, 24, 6);
      ctx.fillStyle = row.isExpired ? '#FEE2E2' : row.isWarn45 ? '#FEF3C7' : '#E0F2FE';
      ctx.fill();
      ctx.fillStyle = row.isExpired ? '#991B1B' : row.isWarn45 ? '#92400E' : '#075985';
      ctx.textAlign = 'left';
      ctx.fillText(mc.statusText, cx + 23, textY + 12);
      textY += 32;

      // Policy line
      ctx.fillStyle = '#334155';
      ctx.font = `400 12.5px ${SANS_FONT}`;
      mc.policyLines.forEach((ln, li) => ctx.fillText(ln, cx + 14, textY + li * 17));
      textY += mc.policyLines.length * 17 + 4;

      // Return alert box if applicable
      if (mc.returnMsgLines.length > 0) {
        const isUpcoming = row.returnAlertStatus === 'upcoming';
        const rBoxH = mc.returnMsgLines.length * 17 + 8;
        drawRoundRect(ctx, cx + 14, textY, innerCardW - 28, rBoxH, 6);
        ctx.fillStyle = isUpcoming ? '#FEF3C7' : '#FFEDD5';
        ctx.fill();
        ctx.fillStyle = isUpcoming ? '#92400E' : '#9A3412';
        ctx.font = `600 12px ${SANS_FONT}`;
        mc.returnMsgLines.forEach((ln, li) =>
          ctx.fillText(ln, cx + 22, textY + 12 + li * 17)
        );
        textY += rBoxH + 6;
      }

      if (mc.noteLines.length > 0) {
        ctx.fillStyle = '#475569';
        ctx.font = `400 12.5px ${SANS_FONT}`;
        mc.noteLines.forEach((ln, li) => ctx.fillText(ln, cx + 14, textY + 6 + li * 17));
      }

      currY += mc.height + gapY;
    }
  }

  // Footer
  const fy = by + boardHeight - footerHeight;
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(bx + 1, fy, boardWidth - 2, footerHeight - 1);
  ctx.fillStyle = '#64748B';
  ctx.font = `500 11.5px ${SANS_FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText(
    `Hạn sử dụng hàng hoá · Tổng ${rows.length} mã hàng · Xuất ngày ${formatVnDate(todayIsoDate())}`,
    bx + boardWidth / 2,
    fy + footerHeight / 2
  );

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Hạn sử dụng hàng hoá');
}

export async function renderExpiryImageDataUrl(params: {
  rows: ExpiryImageExportRow[];
  layout: ExpiryImageLayout;
  isFilteredSubset?: boolean;
  sortSummary?: string;
}): Promise<string> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font loading timeout
    }
  }

  const title = 'THEO DÕI HẠN SỬ DỤNG HÀNG HOÁ';
  const subtitle = `${
    params.isFilteredSubset ? 'Theo bộ lọc đang chọn' : 'Toàn bộ danh sách'
  } · ${params.sortSummary || 'STT theo HSD gần nhất → xa nhất'} · Tổng ${
    params.rows.length
  } mã hàng · Cập nhật ${formatVnDate(todayIsoDate())}`;

  if (params.layout === 'mobile') {
    return renderMobileExpiry({
      rows: params.rows,
      title,
      subtitle,
    });
  }

  return renderLandscapeExpiry({
    rows: params.rows,
    title,
    subtitle,
  });
}
