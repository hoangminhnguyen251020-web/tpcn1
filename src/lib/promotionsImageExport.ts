import { canvasToSafeImageDataUrl, createSafeCanvas } from './imageDownload';
import { formatCurrencyVnd, formatVnDate, todayIsoDate } from './validation';

export interface PromoImageExportRow {
  stt: number;
  assigneeName: string;
  productCode: string;
  barcode: string;
  productName: string;
  unit: string;
  expiryDate: string;
  daysRemaining: number | null;
  quantity: number;
  discountPercent: number;
  sellingPrice: number;
  promoPrice: number;
  status: 'active' | 'completed';
  isParallelPromo?: boolean;
}

export type PromoImageLayout = 'landscape' | 'mobile';

const SANS_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function getStatusLabel(status: 'active' | 'completed'): string {
  return status === 'completed' ? 'Đã hoàn thành' : 'Đang chạy';
}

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

function drawParallelBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number
) {
  const badgeW = 20;
  const badgeH = 18;
  drawRoundRect(ctx, x, centerY - badgeH / 2, badgeW, badgeH, 4);
  ctx.fillStyle = '#4F46E5';
  ctx.fill();

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 11px ${SANS_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('B', x + badgeW / 2, centerY + 0.5);
  ctx.restore();
}

function renderLandscapePromotions(params: {
  rows: PromoImageExportRow[];
  title: string;
  subtitle: string;
}): string {
  const { rows, title, subtitle } = params;

  const outerPad = 24;
  const boardWidth = 1560;
  const canvasWidth = boardWidth + outerPad * 2;

  // Columns sum to exactly 1560:
  const cols = [
    { key: 'stt', label: 'STT', width: 52, align: 'center' as const },
    { key: 'assignee', label: 'PT', width: 80, align: 'left' as const },
    { key: 'code', label: 'Mã hàng', width: 122, align: 'left' as const },
    { key: 'barcode', label: 'Mã vạch', width: 136, align: 'left' as const },
    { key: 'name', label: 'Tên hàng', width: 400, align: 'left' as const },
    { key: 'unit', label: 'ĐVT', width: 70, align: 'center' as const },
    { key: 'hsd', label: 'HSD', width: 120, align: 'left' as const },
    { key: 'qty', label: 'SL', width: 68, align: 'right' as const },
    { key: 'pct', label: 'Tỷ lệ KM', width: 92, align: 'right' as const },
    { key: 'sell', label: 'Giá bán', width: 126, align: 'right' as const },
    { key: 'promo', label: 'Giá KM', width: 136, align: 'right' as const },
    { key: 'status', label: 'Trạng thái', width: 158, align: 'center' as const },
  ];

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Không thể đo kích thước bảng.');

  const headerBarHeight = 84;
  const tableHeaderHeight = 44;
  const lineH = 18;
  const padY = 12;

  interface MeasuredRow {
    row: PromoImageExportRow;
    assigneeLines: string[];
    codeLines: string[];
    barcodeLines: string[];
    nameLines: string[];
    badgeOnNewLine: boolean;
    unitLines: string[];
    height: number;
  }

  const measuredRows: MeasuredRow[] = rows.map((row) => {
    mCtx.font = `600 13px ${SANS_FONT}`;
    const assigneeLines = wrapTextLines(mCtx, row.assigneeName || '—', cols[1].width - 16, 3);
    const nameMaxW = cols[4].width - 18;
    const nameLines = wrapTextLines(mCtx, row.productName, nameMaxW, 4);

    let badgeOnNewLine = false;
    if (row.isParallelPromo && nameLines.length > 0) {
      const lastW = mCtx.measureText(nameLines[nameLines.length - 1]).width;
      if (lastW + 28 > nameMaxW) {
        badgeOnNewLine = true;
      }
    }

    mCtx.font = `600 12.5px ${MONO_FONT}`;
    const codeLines = wrapTextLines(mCtx, row.productCode, cols[2].width - 16, 2);

    mCtx.font = `400 12px ${MONO_FONT}`;
    const barcodeLines = wrapTextLines(mCtx, row.barcode || '—', cols[3].width - 16, 2);

    mCtx.font = `500 12.5px ${SANS_FONT}`;
    const unitLines = wrapTextLines(mCtx, row.unit || '—', cols[5].width - 12, 2);

    const hsdLinesCount = row.expiryDate ? (row.daysRemaining !== null ? 2 : 1) : 1;
    const totalNameLines = nameLines.length + (badgeOnNewLine ? 1 : 0);
    const maxLines = Math.max(
      1,
      assigneeLines.length,
      codeLines.length,
      barcodeLines.length,
      totalNameLines,
      unitLines.length,
      hsdLinesCount
    );

    const height = Math.max(48, maxLines * lineH + padY * 2);
    return {
      row,
      assigneeLines,
      codeLines,
      barcodeLines,
      nameLines,
      badgeOnNewLine,
      unitLines,
      height,
    };
  });

  const bodyHeight =
    measuredRows.length === 0
      ? 90
      : measuredRows.reduce((sum, r) => sum + r.height, 0);
  const footerHeight = 38;
  const boardHeight = headerBarHeight + tableHeaderHeight + bodyHeight + footerHeight;
  const canvasHeight = boardHeight + outerPad * 2;

  const { canvas, ctx } = createSafeCanvas(
    canvasWidth,
    canvasHeight,
    'xuất ảnh Chương trình khuyến mãi'
  );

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

  // Outer card border
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Header gradient banner
  ctx.save();
  drawTopRoundRect(ctx, bx, by, boardWidth, headerBarHeight, 14);
  const grad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerBarHeight);
  grad.addColorStop(0, '#0F172A');
  grad.addColorStop(0.6, '#0C4A6E');
  grad.addColorStop(1, '#0369A1');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Header Title & Subtitle
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 22px ${SANS_FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(title, bx + 24, by + 31);

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `500 13px ${SANS_FONT}`;
  ctx.fillText(subtitle, bx + 24, by + 58);

  // Summary chips on top-right
  const totalQty = rows.reduce((s, r) => s + (r.quantity || 0), 0);
  const maxPct = rows.reduce((m, r) => Math.max(m, r.discountPercent || 0), 0);
  const chips = [
    { label: 'Tổng mã hàng', value: `${rows.length}` },
    { label: 'Tổng SL', value: new Intl.NumberFormat('vi-VN').format(totalQty) },
    { label: 'Giảm tối đa', value: `${maxPct}%` },
  ];

  let chipRightX = bx + boardWidth - 22;
  for (let i = chips.length - 1; i >= 0; i -= 1) {
    const chip = chips[i];
    const chipW = 132;
    const chipH = 48;
    const chipX = chipRightX - chipW;
    const chipY = by + 18;

    drawRoundRect(ctx, chipX, chipY, chipW, chipH, 10);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#BAE6FD';
    ctx.font = `600 10.5px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(chip.label.toUpperCase(), chipX + chipW / 2, chipY + 15);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 16px ${MONO_FONT}`;
    ctx.fillText(chip.value, chipX + chipW / 2, chipY + 34);

    chipRightX = chipX - 10;
  }

  // Table header row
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
  ctx.font = `700 11.5px ${SANS_FONT}`;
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
    } else if (col.align === 'right') {
      ctx.textAlign = 'right';
      ctx.fillText(col.label.toUpperCase(), colX + col.width - 10, thY + tableHeaderHeight / 2);
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(col.label.toUpperCase(), colX + 9, thY + tableHeaderHeight / 2);
    }
    colX += col.width;
  });

  // Table Body
  let currY = thY + tableHeaderHeight;

  if (measuredRows.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `500 14px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      'Chưa có sản phẩm nào trong Chương trình khuyến mãi.',
      bx + boardWidth / 2,
      currY + 45
    );
    currY += 90;
  } else {
    measuredRows.forEach((mr, rIdx) => {
      const { row } = mr;
      const rowH = mr.height;

      // Subtle zebra row shading
      ctx.fillStyle = rIdx % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
      ctx.fillRect(bx + 1, currY, boardWidth - 2, rowH);

      // Subtle highlight on Promo Price column
      let promoColX = bx;
      for (let i = 0; i < 10; i += 1) promoColX += cols[i].width;
      ctx.fillStyle = rIdx % 2 === 1 ? '#F0F9FF' : '#F8FCFF';
      ctx.fillRect(promoColX, currY, cols[10].width, rowH);

      // Bottom divider
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx, currY + rowH);
      ctx.lineTo(bx + boardWidth, currY + rowH);
      ctx.stroke();

      // Column vertical dividers + cells
      let cx = bx;
      const textTopY = currY + padY + 9;
      ctx.textBaseline = 'middle';

      cols.forEach((col, cIdx) => {
        if (cIdx > 0) {
          ctx.strokeStyle = '#F1F5F9';
          ctx.beginPath();
          ctx.moveTo(cx, currY);
          ctx.lineTo(cx, currY + rowH);
          ctx.stroke();
        }

        if (cIdx === 0) {
          // STT
          ctx.fillStyle = '#64748B';
          ctx.font = `600 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText(String(row.stt), cx + col.width / 2, textTopY);
        } else if (cIdx === 1) {
          // PT
          ctx.fillStyle = '#1E293B';
          ctx.font = `600 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.assigneeLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + 8, textTopY + li * lineH)
          );
        } else if (cIdx === 2) {
          // Mã hàng
          ctx.fillStyle = '#0F172A';
          ctx.font = `700 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          mr.codeLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, textTopY + li * lineH));
        } else if (cIdx === 3) {
          // Mã vạch
          ctx.fillStyle = '#475569';
          ctx.font = `400 12px ${MONO_FONT}`;
          ctx.textAlign = 'left';
          mr.barcodeLines.forEach((ln, li) => ctx.fillText(ln, cx + 8, textTopY + li * lineH));
        } else if (cIdx === 4) {
          // Tên hàng + biểu tượng B nếu là CTKM song song
          ctx.fillStyle = '#0F172A';
          ctx.font = `600 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.nameLines.forEach((ln, li) => ctx.fillText(ln, cx + 9, textTopY + li * lineH));

          if (row.isParallelPromo) {
            if (mr.badgeOnNewLine) {
              drawParallelBadge(ctx, cx + 9, textTopY + mr.nameLines.length * lineH);
            } else if (mr.nameLines.length > 0) {
              const lastIdx = mr.nameLines.length - 1;
              const lastLineW = ctx.measureText(mr.nameLines[lastIdx]).width;
              drawParallelBadge(ctx, cx + 9 + lastLineW + 7, textTopY + lastIdx * lineH);
            } else {
              drawParallelBadge(ctx, cx + 9, textTopY);
            }
          }
        } else if (cIdx === 5) {
          // ĐVT
          ctx.fillStyle = '#334155';
          ctx.font = `500 12.5px ${SANS_FONT}`;
          ctx.textAlign = 'center';
          mr.unitLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + col.width / 2, textTopY + li * lineH)
          );
        } else if (cIdx === 6) {
          // HSD
          ctx.textAlign = 'left';
          if (row.expiryDate) {
            ctx.fillStyle = '#0F172A';
            ctx.font = `600 12.5px ${MONO_FONT}`;
            ctx.fillText(formatVnDate(row.expiryDate), cx + 8, textTopY);
            if (row.daysRemaining !== null) {
              ctx.fillStyle =
                row.daysRemaining < 0
                  ? '#E11D48'
                  : row.daysRemaining <= 45
                    ? '#B45309'
                    : '#64748B';
              ctx.font = `600 11px ${SANS_FONT}`;
              ctx.fillText(
                row.daysRemaining < 0
                  ? `Quá ${Math.abs(row.daysRemaining)} ngày`
                  : `Còn ${row.daysRemaining} ngày`,
                cx + 8,
                textTopY + lineH
              );
            }
          } else {
            ctx.fillStyle = '#94A3B8';
            ctx.font = `500 12.5px ${SANS_FONT}`;
            ctx.fillText('—', cx + 8, textTopY);
          }
        } else if (cIdx === 7) {
          // Số lượng
          ctx.fillStyle = '#0F172A';
          ctx.font = `700 13px ${MONO_FONT}`;
          ctx.textAlign = 'right';
          ctx.fillText(
            new Intl.NumberFormat('vi-VN').format(row.quantity),
            cx + col.width - 10,
            textTopY
          );
        } else if (cIdx === 8) {
          // Tỷ lệ KM badge
          const badgeText = `-${row.discountPercent}%`;
          ctx.font = `700 12.5px ${MONO_FONT}`;
          const tw = Math.max(46, ctx.measureText(badgeText).width + 16);
          const bxBadge = cx + col.width - 10 - tw;
          const byBadge = textTopY - 12;
          drawRoundRect(ctx, bxBadge, byBadge, tw, 24, 6);
          ctx.fillStyle = '#FEF3C7';
          ctx.fill();
          ctx.strokeStyle = '#FCD34D';
          ctx.stroke();

          ctx.fillStyle = '#B45309';
          ctx.textAlign = 'center';
          ctx.fillText(badgeText, bxBadge + tw / 2, textTopY);
        } else if (cIdx === 9) {
          // Giá bán
          const sellStr = formatCurrencyVnd(row.sellingPrice);
          ctx.fillStyle = '#64748B';
          ctx.font = `500 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'right';
          ctx.fillText(sellStr, cx + col.width - 10, textTopY);

          // Strikethrough
          const wSell = ctx.measureText(sellStr).width;
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx + col.width - 10 - wSell, textTopY);
          ctx.lineTo(cx + col.width - 10, textTopY);
          ctx.stroke();
        } else if (cIdx === 10) {
          // Giá KM
          ctx.fillStyle = '#0369A1';
          ctx.font = `700 13.5px ${MONO_FONT}`;
          ctx.textAlign = 'right';
          ctx.fillText(formatCurrencyVnd(row.promoPrice), cx + col.width - 10, textTopY);
        } else if (cIdx === 11) {
          // Trạng thái badge
          const isCompleted = row.status === 'completed';
          const statusLabel = getStatusLabel(row.status);
          ctx.font = `700 11.5px ${SANS_FONT}`;
          const sw = Math.min(col.width - 20, Math.max(96, ctx.measureText(statusLabel).width + 22));
          const sx = cx + (col.width - sw) / 2;
          const sy = textTopY - 12;
          drawRoundRect(ctx, sx, sy, sw, 24, 6);
          ctx.fillStyle = isCompleted ? '#D1FAE5' : '#E0F2FE';
          ctx.fill();
          ctx.strokeStyle = isCompleted ? '#6EE7B7' : '#7DD3FC';
          ctx.stroke();

          ctx.fillStyle = isCompleted ? '#047857' : '#0369A1';
          ctx.textAlign = 'center';
          ctx.fillText(statusLabel, sx + sw / 2, textTopY);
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
    'Giá KM = Giá bán × (1 − Tỷ lệ KM / 100) · Ký hiệu B = Chương trình khuyến mãi song song',
    bx + 20,
    currY + footerHeight / 2
  );

  ctx.textAlign = 'right';
  ctx.fillText(`Xuất ngày ${formatVnDate(todayIsoDate())}`, bx + boardWidth - 20, currY + footerHeight / 2);

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Chương trình khuyến mãi');
}

function renderMobilePromotions(params: {
  rows: PromoImageExportRow[];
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
  const lineH = 20;

  interface MeasuredCard {
    row: PromoImageExportRow;
    nameLines: string[];
    badgeOnNewLine: boolean;
    height: number;
  }

  const measuredCards: MeasuredCard[] = rows.map((row) => {
    mCtx.font = `700 15px ${SANS_FONT}`;
    const nameMaxW = innerCardW - 28;
    const nameLines = wrapTextLines(mCtx, row.productName, nameMaxW, 3);
    let badgeOnNewLine = false;
    if (row.isParallelPromo && nameLines.length > 0) {
      const lastW = mCtx.measureText(nameLines[nameLines.length - 1]).width;
      if (lastW + 28 > nameMaxW) {
        badgeOnNewLine = true;
      }
    }

    const totalNameLines = nameLines.length + (badgeOnNewLine ? 1 : 0);
    const height =
      32 + // top meta badge row (STT, Mã hàng, ĐVT, PT, Trạng thái, -KM%)
      totalNameLines * lineH +
      10 +
      58 + // 4-col info box
      18;

    return { row, nameLines, badgeOnNewLine, height };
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

  const { canvas, ctx } = createSafeCanvas(
    canvasWidth,
    canvasHeight,
    'xuất ảnh Chương trình khuyến mãi'
  );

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
    ctx.fillText(
      'Chưa có sản phẩm nào trong Chương trình khuyến mãi.',
      bx + boardWidth / 2,
      currY + 34
    );
    currY += 70;
  } else {
    for (const mc of measuredCards) {
      const { row } = mc;
      const cx = bx + cardPadX;

      drawRoundRect(ctx, cx, currY, innerCardW, mc.height, 10);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Top badge line: #STT · Mã hàng · ĐVT · PT  |  Trạng thái  -X%
      let pillX = cx + 14;
      const topY = currY + 20;

      // STT pill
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

      // Assignee
      if (row.assigneeName) {
        ctx.fillStyle = '#475569';
        ctx.font = `600 12px ${SANS_FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(`PT: ${row.assigneeName}`, pillX, topY);
      }

      // Discount badge right
      const pctStr = `-${row.discountPercent}%`;
      ctx.font = `700 13px ${MONO_FONT}`;
      const pctW = Math.max(52, ctx.measureText(pctStr).width + 16);
      const pctX = cx + innerCardW - 14 - pctW;
      drawRoundRect(ctx, pctX, topY - 12, pctW, 24, 6);
      ctx.fillStyle = '#FEF3C7';
      ctx.fill();
      ctx.strokeStyle = '#FCD34D';
      ctx.stroke();
      ctx.fillStyle = '#B45309';
      ctx.textAlign = 'center';
      ctx.fillText(pctStr, pctX + pctW / 2, topY);

      // Status badge to the left of discount badge
      const isCompleted = row.status === 'completed';
      const statusLabel = getStatusLabel(row.status);
      ctx.font = `700 11px ${SANS_FONT}`;
      const stW = Math.max(82, ctx.measureText(statusLabel).width + 16);
      const stX = pctX - 8 - stW;
      drawRoundRect(ctx, stX, topY - 11, stW, 22, 5);
      ctx.fillStyle = isCompleted ? '#D1FAE5' : '#E0F2FE';
      ctx.fill();
      ctx.strokeStyle = isCompleted ? '#6EE7B7' : '#7DD3FC';
      ctx.stroke();
      ctx.fillStyle = isCompleted ? '#047857' : '#0369A1';
      ctx.textAlign = 'center';
      ctx.fillText(statusLabel, stX + stW / 2, topY);

      // Product Name + B badge
      let textY = currY + 44;
      ctx.fillStyle = '#0F172A';
      ctx.font = `700 15px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      mc.nameLines.forEach((ln, li) => {
        ctx.fillText(ln, cx + 14, textY + li * lineH);
      });
      if (row.isParallelPromo) {
        if (mc.badgeOnNewLine) {
          drawParallelBadge(ctx, cx + 14, textY + mc.nameLines.length * lineH);
        } else if (mc.nameLines.length > 0) {
          const lastIdx = mc.nameLines.length - 1;
          const lastLineW = ctx.measureText(mc.nameLines[lastIdx]).width;
          drawParallelBadge(ctx, cx + 14 + lastLineW + 8, textY + lastIdx * lineH);
        } else {
          drawParallelBadge(ctx, cx + 14, textY);
        }
      }
      textY += (mc.nameLines.length + (mc.badgeOnNewLine ? 1 : 0)) * lineH + 8;

      // Info Box: Mã vạch | HSD | SL · Giá bán | Giá KM
      const boxH = 54;
      drawRoundRect(ctx, cx + 14, textY, innerCardW - 28, boxH, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.stroke();

      const colW = (innerCardW - 28) / 4;
      const boxCols = [
        { label: 'MÃ VẠCH', val: row.barcode || '—', color: '#475569', mono: true },
        {
          label: 'HSD',
          val: row.expiryDate ? formatVnDate(row.expiryDate) : '—',
          color:
            row.daysRemaining !== null && row.daysRemaining < 0
              ? '#E11D48'
              : row.daysRemaining !== null && row.daysRemaining <= 45
                ? '#B45309'
                : '#0F172A',
          mono: true,
        },
        {
          label: 'SL / GIÁ BÁN',
          val: `${row.quantity} · ${formatCurrencyVnd(row.sellingPrice)}`,
          color: '#64748B',
          mono: true,
        },
        {
          label: 'GIÁ KM',
          val: formatCurrencyVnd(row.promoPrice),
          color: '#0369A1',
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
        ctx.font = `${bc.bold ? '700 13.5px' : '600 12px'} ${
          bc.mono ? MONO_FONT : SANS_FONT
        }`;
        const fitted = wrapTextLines(ctx, bc.val, colW - 16, 1)[0] || bc.val;
        ctx.fillText(fitted, bxCell + 10, textY + 37);
      });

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
    `Chương trình khuyến mãi · Ký hiệu B = KM song song · Tổng ${rows.length} mã · ${formatVnDate(todayIsoDate())}`,
    bx + boardWidth / 2,
    fy + footerHeight / 2
  );

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Chương trình khuyến mãi');
}

export async function renderPromotionsImageDataUrl(params: {
  rows: PromoImageExportRow[];
  layout: PromoImageLayout;
  isFilteredSubset?: boolean;
}): Promise<string> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font loading timeout
    }
  }

  const parallelCount = params.rows.filter((r) => r.isParallelPromo).length;
  const title = 'CHƯƠNG TRÌNH KHUYẾN MÃI';
  const subtitle = `${
    params.isFilteredSubset ? 'Theo bộ lọc đang chọn' : 'Toàn bộ danh sách khuyến mãi'
  } · Tổng ${params.rows.length} mã hàng${
    parallelCount > 0 ? ` · ${parallelCount} KM song song (B)` : ''
  } · Cập nhật ${formatVnDate(todayIsoDate())}`;

  if (params.layout === 'mobile') {
    return renderMobilePromotions({
      rows: params.rows,
      title,
      subtitle,
    });
  }

  return renderLandscapePromotions({
    rows: params.rows,
    title,
    subtitle,
  });
}
