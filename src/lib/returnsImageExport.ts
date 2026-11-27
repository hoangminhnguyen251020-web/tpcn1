import { canvasToSafeImageDataUrl, createSafeCanvas } from './imageDownload';
import { formatVnDate, todayIsoDate } from './validation';

export interface ReturnImageExportRow {
  stt: number;
  staffShortName: string;
  staffFullName: string;
  supplierName: string;
  productContent: string;
  returnPolicyDetail: string;
  status: 'supplier_processing' | 'completed';
  statusLabel: string;
  statusHint: string;
  reportDate: string;
}

export type ReturnImageLayout = 'landscape' | 'mobile';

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
  maxLines = 12
): string[] {
  const rawParagraphs = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const lines: string[] = [];

  for (const para of rawParagraphs) {
    const clean = para.trim();
    if (!clean) {
      if (lines.length > 0 && lines.length < maxLines) {
        lines.push('');
      }
      continue;
    }

    const words = clean.split(/\s+/);
    let current = '';

    const pushToken = (token: string) => {
      let remaining = token;
      while (remaining.length > 0) {
        if (ctx.measureText(remaining).width <= maxWidth) {
          current = remaining;
          return;
        }
        let sliceLen = remaining.length;
        while (
          sliceLen > 1 &&
          ctx.measureText(remaining.slice(0, sliceLen)).width > maxWidth
        ) {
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

    if (lines.length >= maxLines) break;
  }

  return lines;
}

function renderLandscapeReturns(params: {
  rows: ReturnImageExportRow[];
  title: string;
  subtitle: string;
}): string {
  const { rows, title, subtitle } = params;

  const outerPad = 24;
  const boardWidth = 1560;
  const canvasWidth = boardWidth + outerPad * 2;

  // Columns sum to 1560:
  const cols = [
    { key: 'stt', label: 'STT', width: 52, align: 'center' as const },
    { key: 'staff', label: 'PT', width: 88, align: 'left' as const },
    { key: 'supplier', label: 'Tên NCC HT', width: 224, align: 'left' as const },
    { key: 'products', label: 'Hàng đổi trả', width: 500, align: 'left' as const },
    { key: 'policy', label: 'Hình thức ĐT', width: 256, align: 'left' as const },
    { key: 'status', label: 'Tiến độ', width: 296, align: 'left' as const },
    { key: 'reportDate', label: 'Báo đổi trả', width: 144, align: 'center' as const },
  ];

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Không thể đo kích thước bảng.');

  const headerBarHeight = 84;
  const tableHeaderHeight = 44;
  const lineH = 19;
  const padY = 12;

  interface MeasuredRow {
    row: ReturnImageExportRow;
    staffLines: string[];
    supplierLines: string[];
    productLines: string[];
    policyLines: string[];
    hintLines: string[];
    height: number;
  }

  const measuredRows: MeasuredRow[] = rows.map((row) => {
    mCtx.font = `600 13px ${SANS_FONT}`;
    const staffLines = wrapTextLines(mCtx, row.staffShortName || '—', cols[1].width - 16, 3);
    const supplierLines = wrapTextLines(mCtx, row.supplierName || '—', cols[2].width - 18, 5);

    mCtx.font = `500 13px ${SANS_FONT}`;
    const productLines = wrapTextLines(mCtx, row.productContent || '—', cols[3].width - 20, 12);
    const policyLines = wrapTextLines(
      mCtx,
      row.returnPolicyDetail || '—',
      cols[4].width - 20,
      10
    );

    mCtx.font = `500 12px ${SANS_FONT}`;
    const hintLines = row.statusHint
      ? wrapTextLines(mCtx, row.statusHint, cols[5].width - 20, 2)
      : [];

    const statusColHeight = 28 + hintLines.length * 16;
    const textColHeight =
      Math.max(
        1,
        staffLines.length,
        supplierLines.length,
        productLines.length,
        policyLines.length
      ) * lineH;

    const height = Math.max(54, Math.max(textColHeight, statusColHeight) + padY * 2);

    return {
      row,
      staffLines,
      supplierLines,
      productLines,
      policyLines,
      hintLines,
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
    'xuất ảnh Đổi trả hàng hoá'
  );

  // Outer canvas background
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const bx = outerPad;
  const by = outerPad;

  // Card shadow & frame
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 14);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Header Banner
  ctx.save();
  drawTopRoundRect(ctx, bx, by, boardWidth, headerBarHeight, 14);
  const grad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerBarHeight);
  grad.addColorStop(0, '#0F172A');
  grad.addColorStop(0.6, '#0C4A6E');
  grad.addColorStop(1, '#0369A1');
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 22px ${SANS_FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(title, bx + 24, by + 31);

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `500 13px ${SANS_FONT}`;
  ctx.fillText(subtitle, bx + 24, by + 58);

  // Summary chips on top-right
  const activeCount = rows.filter((r) => r.status === 'supplier_processing').length;
  const completedCount = rows.filter((r) => r.status === 'completed').length;
  const chips = [
    { label: 'Tổng hồ sơ', value: `${rows.length}` },
    { label: 'Đang xử lý', value: `${activeCount}` },
    { label: 'Đã xử lý', value: `${completedCount}` },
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
    } else {
      ctx.textAlign = 'left';
      ctx.fillText(col.label.toUpperCase(), colX + 10, thY + tableHeaderHeight / 2);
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
      'Chưa có hồ sơ đổi trả hàng hoá nào.',
      bx + boardWidth / 2,
      currY + 45
    );
    currY += 90;
  } else {
    measuredRows.forEach((mr, rIdx) => {
      const { row } = mr;
      const rowH = mr.height;
      const isCompleted = row.status === 'completed';

      ctx.fillStyle = isCompleted
        ? '#F0FDF4'
        : rIdx % 2 === 1
          ? '#F8FAFC'
          : '#FFFFFF';
      ctx.fillRect(bx + 1, currY, boardWidth - 2, rowH);

      ctx.strokeStyle = '#E2E8F0';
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
          ctx.strokeStyle = '#F1F5F9';
          ctx.beginPath();
          ctx.moveTo(cx, currY);
          ctx.lineTo(cx, currY + rowH);
          ctx.stroke();
        }

        if (cIdx === 0) {
          ctx.fillStyle = '#64748B';
          ctx.font = `600 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText(String(row.stt), cx + col.width / 2, textTopY);
        } else if (cIdx === 1) {
          ctx.fillStyle = '#1E293B';
          ctx.font = `600 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.staffLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + 8, textTopY + li * lineH)
          );
        } else if (cIdx === 2) {
          ctx.fillStyle = '#0C4A6E';
          ctx.font = `700 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.supplierLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + 9, textTopY + li * lineH)
          );
        } else if (cIdx === 3) {
          ctx.fillStyle = '#0F172A';
          ctx.font = `500 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.productLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + 10, textTopY + li * lineH)
          );
        } else if (cIdx === 4) {
          ctx.fillStyle = '#334155';
          ctx.font = `500 13px ${SANS_FONT}`;
          ctx.textAlign = 'left';
          mr.policyLines.forEach((ln, li) =>
            ctx.fillText(ln, cx + 10, textTopY + li * lineH)
          );
        } else if (cIdx === 5) {
          const badgeW = Math.min(col.width - 20, 128);
          const bxBadge = cx + 10;
          const byBadge = textTopY - 12;
          drawRoundRect(ctx, bxBadge, byBadge, badgeW, 24, 6);
          ctx.fillStyle = isCompleted ? '#D1FAE5' : '#FEF3C7';
          ctx.fill();
          ctx.strokeStyle = isCompleted ? '#6EE7B7' : '#FCD34D';
          ctx.stroke();

          ctx.fillStyle = isCompleted ? '#047857' : '#B45309';
          ctx.font = `700 11.5px ${SANS_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText(row.statusLabel, bxBadge + badgeW / 2, textTopY);

          if (mr.hintLines.length > 0) {
            ctx.fillStyle = isCompleted ? '#047857' : '#64748B';
            ctx.font = `500 11.5px ${SANS_FONT}`;
            ctx.textAlign = 'left';
            mr.hintLines.forEach((ln, li) =>
              ctx.fillText(ln, cx + 10, textTopY + 22 + li * 16)
            );
          }
        } else if (cIdx === 6) {
          ctx.fillStyle = '#0F172A';
          ctx.font = `600 12.5px ${MONO_FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText(formatVnDate(row.reportDate), cx + col.width / 2, textTopY);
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
    'Theo dõi đổi trả hàng hoá · Cập nhật trực tiếp theo Tên NCC HT & tiến độ xử lý',
    bx + 20,
    currY + footerHeight / 2
  );

  ctx.textAlign = 'right';
  ctx.fillText(
    `Xuất ngày ${formatVnDate(todayIsoDate())}`,
    bx + boardWidth - 20,
    currY + footerHeight / 2
  );

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Đổi trả hàng hoá');
}

function renderMobileReturns(params: {
  rows: ReturnImageExportRow[];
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
    row: ReturnImageExportRow;
    supplierLines: string[];
    productLines: string[];
    policyLines: string[];
    height: number;
  }

  const measuredCards: MeasuredCard[] = rows.map((row) => {
    mCtx.font = `700 15px ${SANS_FONT}`;
    const supplierLines = wrapTextLines(mCtx, row.supplierName || '—', innerCardW - 28, 3);

    mCtx.font = `500 13.5px ${SANS_FONT}`;
    const productLines = wrapTextLines(mCtx, row.productContent || '—', innerCardW - 28, 10);
    const policyLines = wrapTextLines(
      mCtx,
      row.returnPolicyDetail || '—',
      innerCardW - 28,
      6
    );

    const height =
      36 + // top meta bar (#STT · PT · Báo ĐT · Tiến độ)
      supplierLines.length * 20 +
      10 +
      22 +
      productLines.length * lineH +
      10 +
      22 +
      policyLines.length * lineH +
      (row.statusHint ? 24 : 0) +
      16;

    return {
      row,
      supplierLines,
      productLines,
      policyLines,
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

  const { canvas, ctx } = createSafeCanvas(
    canvasWidth,
    canvasHeight,
    'xuất ảnh Đổi trả hàng hoá'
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
      'Chưa có hồ sơ đổi trả hàng hoá nào.',
      bx + boardWidth / 2,
      currY + 34
    );
    currY += 70;
  } else {
    for (const mc of measuredCards) {
      const { row } = mc;
      const cx = bx + cardPadX;
      const isCompleted = row.status === 'completed';

      drawRoundRect(ctx, cx, currY, innerCardW, mc.height, 10);
      ctx.fillStyle = isCompleted ? '#F0FDF4' : '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = isCompleted ? '#BBF7D0' : '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.stroke();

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
      pillX += sttW + 10;

      // PT
      ctx.fillStyle = '#1E293B';
      ctx.font = `600 12.5px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      const ptText = `PT: ${row.staffShortName || '—'}`;
      ctx.fillText(ptText, pillX, topY);
      pillX += ctx.measureText(ptText).width + 12;

      // Report date
      const dateStr = `Báo ĐT: ${formatVnDate(row.reportDate)}`;
      ctx.fillStyle = '#475569';
      ctx.font = `500 12px ${MONO_FONT}`;
      ctx.fillText(dateStr, pillX, topY);

      // Status badge right
      ctx.font = `700 11.5px ${SANS_FONT}`;
      const stW = Math.max(96, ctx.measureText(row.statusLabel).width + 18);
      const stX = cx + innerCardW - 14 - stW;
      drawRoundRect(ctx, stX, topY - 11, stW, 22, 6);
      ctx.fillStyle = isCompleted ? '#D1FAE5' : '#FEF3C7';
      ctx.fill();
      ctx.strokeStyle = isCompleted ? '#6EE7B7' : '#FCD34D';
      ctx.stroke();
      ctx.fillStyle = isCompleted ? '#047857' : '#B45309';
      ctx.textAlign = 'center';
      ctx.fillText(row.statusLabel, stX + stW / 2, topY);

      // Tên NCC HT
      let yCursor = currY + 44;
      ctx.fillStyle = '#0C4A6E';
      ctx.font = `700 15px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      mc.supplierLines.forEach((ln, li) => {
        ctx.fillText(ln, cx + 14, yCursor + li * 20);
      });
      yCursor += mc.supplierLines.length * 20 + 8;

      // Hàng đổi trả
      ctx.fillStyle = '#64748B';
      ctx.font = `700 10.5px ${SANS_FONT}`;
      ctx.fillText('HÀNG ĐỔI TRẢ', cx + 14, yCursor);
      yCursor += 18;
      ctx.fillStyle = '#0F172A';
      ctx.font = `500 13.5px ${SANS_FONT}`;
      mc.productLines.forEach((ln, li) => {
        ctx.fillText(ln, cx + 14, yCursor + li * lineH);
      });
      yCursor += mc.productLines.length * lineH + 10;

      // Hình thức ĐT
      ctx.fillStyle = '#64748B';
      ctx.font = `700 10.5px ${SANS_FONT}`;
      ctx.fillText('HÌNH THỨC ĐT', cx + 14, yCursor);
      yCursor += 18;
      ctx.fillStyle = '#334155';
      ctx.font = `500 13.5px ${SANS_FONT}`;
      mc.policyLines.forEach((ln, li) => {
        ctx.fillText(ln, cx + 14, yCursor + li * lineH);
      });
      yCursor += mc.policyLines.length * lineH + 6;

      if (row.statusHint) {
        ctx.fillStyle = isCompleted ? '#047857' : '#64748B';
        ctx.font = `600 12px ${SANS_FONT}`;
        ctx.fillText(row.statusHint, cx + 14, yCursor + 6);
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
    `Theo dõi đổi trả hàng hoá · Tổng ${rows.length} hồ sơ · ${formatVnDate(todayIsoDate())}`,
    bx + boardWidth / 2,
    fy + footerHeight / 2
  );

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh Đổi trả hàng hoá');
}

export async function renderReturnsImageDataUrl(params: {
  rows: ReturnImageExportRow[];
  layout: ReturnImageLayout;
  isFilteredSubset?: boolean;
}): Promise<string> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font loading timeout
    }
  }

  const activeCount = params.rows.filter(
    (r) => r.status === 'supplier_processing'
  ).length;
  const completedCount = params.rows.filter((r) => r.status === 'completed').length;
  const title = 'THEO DÕI ĐỔI TRẢ HÀNG HOÁ';
  const subtitle = `${
    params.isFilteredSubset ? 'Theo bộ lọc đang chọn' : 'Toàn bộ hồ sơ đổi trả'
  } · Tổng ${params.rows.length} hồ sơ (${activeCount} đang xử lý, ${completedCount} đã xử lý) · ${formatVnDate(
    todayIsoDate()
  )}`;

  if (params.layout === 'mobile') {
    return renderMobileReturns({
      rows: params.rows,
      title,
      subtitle,
    });
  }

  return renderLandscapeReturns({
    rows: params.rows,
    title,
    subtitle,
  });
}
