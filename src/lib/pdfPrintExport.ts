import { jsPDF } from 'jspdf';
import { canvasToSafeImageDataUrl, createSafeCanvas } from './imageDownload';
import { formatVnDate, todayIsoDate } from './validation';

export type PdfPageOrientation = 'landscape' | 'portrait';

export type PdfTone =
  | 'default'
  | 'muted'
  | 'sky'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'indigo';

export interface PdfTableColumn {
  label: string;
  weight: number;
  align: 'left' | 'center' | 'right';
  mono?: boolean;
}

export interface PdfTableCell {
  text?: string;
  subText?: string;
  subTextTone?: PdfTone;
  bold?: boolean;
  tone?: PdfTone;
  strikethrough?: boolean;
  badge?: {
    label: string;
    tone: Exclude<PdfTone, 'default'>;
  };
  inlineTag?: {
    label: string;
    tone: Exclude<PdfTone, 'default'>;
  };
}

export interface PdfTableRow {
  cells: PdfTableCell[];
  rowTint?: 'none' | 'rose' | 'amber' | 'emerald';
}

export interface PdfSummaryChip {
  label: string;
  value: string;
}

export interface RenderPdfDocumentParams {
  title: string;
  subtitle: string;
  orientation: PdfPageOrientation;
  columns: PdfTableColumn[];
  rows: PdfTableRow[];
  summaryChips?: PdfSummaryChip[];
  footerNote?: string;
  emptyMessage?: string;
}

export interface RenderedPdfResult {
  pageDataUrls: string[];
  pdfBlob: Blob;
  pageCount: number;
}

const SANS_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO_FONT =
  '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function getToneTextColor(tone: PdfTone | undefined): string {
  switch (tone) {
    case 'muted':
      return '#64748B';
    case 'sky':
      return '#0369A1';
    case 'emerald':
      return '#047857';
    case 'amber':
      return '#B45309';
    case 'rose':
      return '#BE123C';
    case 'indigo':
      return '#4338CA';
    default:
      return '#0F172A';
  }
}

function getBadgePalette(tone: Exclude<PdfTone, 'default'>): {
  bg: string;
  border: string;
  text: string;
} {
  switch (tone) {
    case 'emerald':
      return { bg: '#D1FAE5', border: '#6EE7B7', text: '#047857' };
    case 'amber':
      return { bg: '#FEF3C7', border: '#FCD34D', text: '#B45309' };
    case 'rose':
      return { bg: '#FFE4E6', border: '#FDA4AF', text: '#BE123C' };
    case 'indigo':
      return { bg: '#4F46E5', border: '#4338CA', text: '#FFFFFF' };
    case 'sky':
      return { bg: '#E0F2FE', border: '#7DD3FC', text: '#0369A1' };
    default:
      return { bg: '#F1F5F9', border: '#CBD5E1', text: '#334155' };
  }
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

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 16
): string[] {
  const safeMaxW = Math.max(24, maxWidth);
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
        if (ctx.measureText(remaining).width <= safeMaxW) {
          current = remaining;
          return;
        }
        let sliceLen = remaining.length;
        while (
          sliceLen > 1 &&
          ctx.measureText(remaining.slice(0, sliceLen)).width > safeMaxW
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
      if (ctx.measureText(candidate).width <= safeMaxW) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = '';
          if (lines.length >= maxLines) break;
        }
        if (ctx.measureText(word).width <= safeMaxW) {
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
      while (last.length > 1 && ctx.measureText(`${last}…`).width > safeMaxW) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = `${last}…`;
    }

    if (lines.length >= maxLines) break;
  }

  return lines;
}

interface MeasuredCell {
  cell: PdfTableCell;
  textLines: string[];
  subLines: string[];
  inlineTagNewLine: boolean;
}

interface MeasuredPdfRow {
  raw: PdfTableRow;
  cells: MeasuredCell[];
  height: number;
}

export async function renderTablePdfDocument(
  params: RenderPdfDocumentParams
): Promise<RenderedPdfResult> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore font loading timeout
    }
  }

  const {
    title,
    subtitle,
    orientation,
    columns,
    rows,
    summaryChips = [],
    footerNote = '',
    emptyMessage = 'Không có dữ liệu phù hợp để in.',
  } = params;

  // Exact A4 ratio (297:210 or 210:297)
  const pageWidth = orientation === 'landscape' ? 1588 : 1123;
  const pageHeight = orientation === 'landscape' ? 1123 : 1588;
  const marginX = 36;
  const marginY = 34;
  const contentWidth = pageWidth - marginX * 2;

  const totalWeight = columns.reduce((s, c) => s + c.weight, 0) || 1;
  const colWidths = columns.map((c) => (c.weight / totalWeight) * contentWidth);
  // Adjust rounding drift on last column
  const sumW = colWidths.reduce((s, w) => s + w, 0);
  if (colWidths.length > 0) {
    colWidths[colWidths.length - 1] += contentWidth - sumW;
  }

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Không thể khởi tạo bộ đo kích thước trang in.');

  const isPortrait = orientation === 'portrait';
  const baseFontSize = isPortrait ? 11 : 12;
  const subFontSize = isPortrait ? 10 : 10.5;
  const lineH = isPortrait ? 15.5 : 17;
  const subLineH = isPortrait ? 14 : 15;
  const padY = 9;
  const padX = isPortrait ? 6 : 8;

  const firstPageHeaderH = 74;
  const nextPageHeaderH = 40;
  const tableHeaderH = 38;
  const footerH = 32;

  const measuredRows: MeasuredPdfRow[] = rows.map((row) => {
    let maxCellH = 26;
    const measuredCells: MeasuredCell[] = columns.map((col, idx) => {
      const cell = row.cells[idx] ?? {};
      const cellW = colWidths[idx];
      const availW = Math.max(20, cellW - padX * 2);
      const fontFamily = col.mono ? MONO_FONT : SANS_FONT;
      mCtx.font = `${cell.bold ? '700' : '500'} ${baseFontSize}px ${fontFamily}`;

      const textVal = String(cell.text ?? '').trim();
      const textLines = textVal ? wrapTextLines(mCtx, textVal, availW, 14) : [];

      let inlineTagNewLine = false;
      if (cell.inlineTag && textLines.length > 0) {
        const lastW = mCtx.measureText(textLines[textLines.length - 1]).width;
        if (lastW + 24 > availW) {
          inlineTagNewLine = true;
        }
      }

      mCtx.font = `500 ${subFontSize}px ${SANS_FONT}`;
      const subVal = String(cell.subText ?? '').trim();
      const subLines = subVal ? wrapTextLines(mCtx, subVal, availW, 4) : [];

      let cellH = 0;
      if (cell.badge) {
        cellH += 22;
      }
      if (textLines.length > 0 || cell.inlineTag) {
        const linesCount =
          textLines.length + (cell.inlineTag && inlineTagNewLine ? 1 : 0);
        cellH += Math.max(1, linesCount) * lineH;
      }
      if (subLines.length > 0) {
        cellH += (cellH > 0 ? 4 : 0) + subLines.length * subLineH;
      }

      maxCellH = Math.max(maxCellH, cellH);
      return {
        cell,
        textLines,
        subLines,
        inlineTagNewLine,
      };
    });

    return {
      raw: row,
      cells: measuredCells,
      height: Math.max(38, maxCellH + padY * 2),
    };
  });

  // Paginate rows cleanly across A4 pages
  const pages: MeasuredPdfRow[][] = [];
  if (measuredRows.length === 0) {
    pages.push([]);
  } else {
    let currentPage: MeasuredPdfRow[] = [];
    let currentUsedH = 0;

    const getAvailableBodyH = (isFirst: boolean) =>
      pageHeight -
      marginY * 2 -
      (isFirst ? firstPageHeaderH : nextPageHeaderH) -
      tableHeaderH -
      footerH -
      8;

    for (const mr of measuredRows) {
      const isFirst = pages.length === 0;
      const maxBodyH = getAvailableBodyH(isFirst);
      if (currentPage.length > 0 && currentUsedH + mr.height > maxBodyH) {
        pages.push(currentPage);
        currentPage = [mr];
        currentUsedH = mr.height;
      } else {
        currentPage.push(mr);
        currentUsedH += mr.height;
      }
    }
    if (currentPage.length > 0) {
      pages.push(currentPage);
    }
  }

  const totalPages = pages.length;
  const pageDataUrls: string[] = [];
  const pdfDoc = new jsPDF({
    orientation: orientation === 'landscape' ? 'l' : 'p',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });
  const pdfPageW = pdfDoc.internal.pageSize.getWidth();
  const pdfPageH = pdfDoc.internal.pageSize.getHeight();
  const printDateStr = formatVnDate(todayIsoDate());

  for (let pIdx = 0; pIdx < totalPages; pIdx += 1) {
    const pageRows = pages[pIdx];
    const isFirstPage = pIdx === 0;
    const headerH = isFirstPage ? firstPageHeaderH : nextPageHeaderH;

    const { canvas, ctx } = createSafeCanvas(
      pageWidth,
      pageHeight,
      'xuất file PDF để in ấn'
    );

    // Pure white print sheet
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageWidth, pageHeight);

    const x0 = marginX;
    let y0 = marginY;

    // Document Header
    if (isFirstPage) {
      drawRoundRect(ctx, x0, y0, contentWidth, headerH, 8);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Left accent bar
      ctx.fillStyle = '#0369A1';
      ctx.fillRect(x0, y0 + 6, 5, headerH - 12);

      ctx.fillStyle = '#0F172A';
      ctx.font = `700 ${isPortrait ? 18 : 20}px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(title, x0 + 18, y0 + 25);

      ctx.fillStyle = '#475569';
      ctx.font = `500 ${isPortrait ? 11.5 : 12.5}px ${SANS_FONT}`;
      const maxSubW =
        contentWidth - 36 - summaryChips.length * (isPortrait ? 110 : 126);
      const subText = wrapTextLines(ctx, subtitle, Math.max(240, maxSubW), 1)[0] || subtitle;
      ctx.fillText(subText, x0 + 18, y0 + 51);

      // Summary chips on right
      let chipRightX = x0 + contentWidth - 14;
      const chipW = isPortrait ? 102 : 118;
      const chipH = 48;
      for (let i = summaryChips.length - 1; i >= 0; i -= 1) {
        const chip = summaryChips[i];
        const chipX = chipRightX - chipW;
        const chipY = y0 + 13;

        drawRoundRect(ctx, chipX, chipY, chipW, chipH, 6);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.font = `700 9.5px ${SANS_FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(chip.label.toUpperCase(), chipX + chipW / 2, chipY + 15);

        ctx.fillStyle = '#0F172A';
        ctx.font = `700 14.5px ${MONO_FONT}`;
        ctx.fillText(chip.value, chipX + chipW / 2, chipY + 34);

        chipRightX = chipX - 8;
      }
    } else {
      ctx.fillStyle = '#0F172A';
      ctx.font = `700 13.5px ${SANS_FONT}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${title} (Tiếp theo)`, x0, y0 + 18);

      ctx.fillStyle = '#64748B';
      ctx.font = `500 11.5px ${SANS_FONT}`;
      ctx.textAlign = 'right';
      ctx.fillText(`Trang ${pIdx + 1} / ${totalPages}`, x0 + contentWidth, y0 + 18);

      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + 32);
      ctx.lineTo(x0 + contentWidth, y0 + 32);
      ctx.stroke();
    }

    y0 += headerH + 8;

    // Table Header
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(x0, y0, contentWidth, tableHeaderH);
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x0, y0, contentWidth, tableHeaderH);

    let thX = x0;
    ctx.fillStyle = '#0F172A';
    ctx.font = `700 ${isPortrait ? 10 : 10.5}px ${SANS_FONT}`;
    ctx.textBaseline = 'middle';

    columns.forEach((col, cIdx) => {
      const cw = colWidths[cIdx];
      if (cIdx > 0) {
        ctx.strokeStyle = '#94A3B8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(thX, y0);
        ctx.lineTo(thX, y0 + tableHeaderH);
        ctx.stroke();
      }
      if (col.align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(col.label.toUpperCase(), thX + cw / 2, y0 + tableHeaderH / 2);
      } else if (col.align === 'right') {
        ctx.textAlign = 'right';
        ctx.fillText(col.label.toUpperCase(), thX + cw - padX, y0 + tableHeaderH / 2);
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(col.label.toUpperCase(), thX + padX, y0 + tableHeaderH / 2);
      }
      thX += cw;
    });

    y0 += tableHeaderH;

    // Table Rows
    if (pageRows.length === 0) {
      ctx.strokeStyle = '#94A3B8';
      ctx.strokeRect(x0, y0, contentWidth, 80);
      ctx.fillStyle = '#64748B';
      ctx.font = `500 13px ${SANS_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(emptyMessage, x0 + contentWidth / 2, y0 + 40);
    } else {
      pageRows.forEach((mr, rIdx) => {
        const rowH = mr.height;
        const tint = mr.raw.rowTint;
        ctx.fillStyle =
          tint === 'rose'
            ? '#FFF1F2'
            : tint === 'amber'
              ? '#FFFBEB'
              : tint === 'emerald'
                ? '#F0FDF4'
                : rIdx % 2 === 1
                  ? '#F8FAFC'
                  : '#FFFFFF';
        ctx.fillRect(x0, y0, contentWidth, rowH);

        // Row outer borders for sharp printing
        ctx.strokeStyle = '#94A3B8';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(x0, y0, contentWidth, rowH);

        let cx = x0;
        mr.cells.forEach((mc, cIdx) => {
          const col = columns[cIdx];
          const cw = colWidths[cIdx];
          const { cell } = mc;

          if (cIdx > 0) {
            ctx.strokeStyle = '#CBD5E1';
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(cx, y0);
            ctx.lineTo(cx, y0 + rowH);
            ctx.stroke();
          }

          let cursorY = y0 + padY;

          // Badge (optional)
          if (cell.badge) {
            const pal = getBadgePalette(cell.badge.tone);
            ctx.font = `700 ${isPortrait ? 9.5 : 10}px ${SANS_FONT}`;
            const bw = Math.min(cw - padX * 2, Math.max(54, ctx.measureText(cell.badge.label).width + 14));
            const bx =
              col.align === 'center'
                ? cx + (cw - bw) / 2
                : col.align === 'right'
                  ? cx + cw - padX - bw
                  : cx + padX;
            drawRoundRect(ctx, bx, cursorY, bw, 19, 4);
            ctx.fillStyle = pal.bg;
            ctx.fill();
            ctx.strokeStyle = pal.border;
            ctx.lineWidth = 0.9;
            ctx.stroke();

            ctx.fillStyle = pal.text;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(cell.badge.label, bx + bw / 2, cursorY + 9.5);
            cursorY += 23;
          }

          // Main text
          if (mc.textLines.length > 0 || cell.inlineTag) {
            const fontFamily = col.mono ? MONO_FONT : SANS_FONT;
            ctx.fillStyle = getToneTextColor(cell.tone);
            ctx.font = `${cell.bold ? '700' : '500'} ${baseFontSize}px ${fontFamily}`;
            ctx.textBaseline = 'middle';

            mc.textLines.forEach((ln, li) => {
              const ly = cursorY + li * lineH + lineH / 2;
              if (col.align === 'center') {
                ctx.textAlign = 'center';
                ctx.fillText(ln, cx + cw / 2, ly);
              } else if (col.align === 'right') {
                ctx.textAlign = 'right';
                ctx.fillText(ln, cx + cw - padX, ly);
                if (cell.strikethrough && ln) {
                  const tw = ctx.measureText(ln).width;
                  ctx.strokeStyle = '#94A3B8';
                  ctx.lineWidth = 1;
                  ctx.beginPath();
                  ctx.moveTo(cx + cw - padX - tw, ly);
                  ctx.lineTo(cx + cw - padX, ly);
                  ctx.stroke();
                }
              } else {
                ctx.textAlign = 'left';
                ctx.fillText(ln, cx + padX, ly);
              }
            });

            if (cell.inlineTag) {
              const pal = getBadgePalette(cell.inlineTag.tone);
              const tagY = mc.inlineTagNewLine
                ? cursorY + mc.textLines.length * lineH + lineH / 2
                : cursorY + Math.max(0, mc.textLines.length - 1) * lineH + lineH / 2;
              let tagX = cx + padX;
              if (!mc.inlineTagNewLine && mc.textLines.length > 0) {
                const lastLine = mc.textLines[mc.textLines.length - 1];
                tagX = cx + padX + ctx.measureText(lastLine).width + 6;
              }
              const tagW = 18;
              const tagH = 16;
              drawRoundRect(ctx, tagX, tagY - tagH / 2, tagW, tagH, 3.5);
              ctx.fillStyle = pal.bg;
              ctx.fill();
              ctx.fillStyle = pal.text;
              ctx.font = `700 10px ${SANS_FONT}`;
              ctx.textAlign = 'center';
              ctx.fillText(cell.inlineTag.label, tagX + tagW / 2, tagY + 0.5);
            }

            cursorY +=
              (mc.textLines.length + (cell.inlineTag && mc.inlineTagNewLine ? 1 : 0)) *
              lineH;
          }

          // Sub-text
          if (mc.subLines.length > 0) {
            if (mc.textLines.length > 0 || cell.badge) cursorY += 3;
            ctx.fillStyle = getToneTextColor(cell.subTextTone ?? 'muted');
            ctx.font = `500 ${subFontSize}px ${SANS_FONT}`;
            ctx.textBaseline = 'middle';
            mc.subLines.forEach((ln, li) => {
              const ly = cursorY + li * subLineH + subLineH / 2;
              if (col.align === 'center') {
                ctx.textAlign = 'center';
                ctx.fillText(ln, cx + cw / 2, ly);
              } else if (col.align === 'right') {
                ctx.textAlign = 'right';
                ctx.fillText(ln, cx + cw - padX, ly);
              } else {
                ctx.textAlign = 'left';
                ctx.fillText(ln, cx + padX, ly);
              }
            });
          }

          cx += cw;
        });

        y0 += rowH;
      });
    }

    // Bottom Print Footer
    const footerY = pageHeight - marginY - 14;
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, footerY - 12);
    ctx.lineTo(x0 + contentWidth, footerY - 12);
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = `500 10.5px ${SANS_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const leftFooter = [footerNote, `Ngày xuất: ${printDateStr}`]
      .filter(Boolean)
      .join(' · ');
    ctx.fillText(leftFooter, x0, footerY);

    ctx.textAlign = 'right';
    ctx.font = `700 11px ${MONO_FONT}`;
    ctx.fillText(`Trang ${pIdx + 1} / ${totalPages}`, x0 + contentWidth, footerY);

    const pageDataUrl = canvasToSafeImageDataUrl(canvas, 'xuất file PDF để in ấn');
    pageDataUrls.push(pageDataUrl);

    if (pIdx > 0) {
      pdfDoc.addPage('a4', orientation === 'landscape' ? 'l' : 'p');
    }
    const imgFormat = pageDataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
    pdfDoc.addImage(pageDataUrl, imgFormat, 0, 0, pdfPageW, pdfPageH, undefined, 'FAST');
  }

  const pdfBlob = pdfDoc.output('blob');
  return {
    pageDataUrls,
    pdfBlob,
    pageCount: totalPages,
  };
}

function sanitizePdfFilename(baseFilename: string): string {
  const cleanBase = baseFilename
    .replace(/\.pdf$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${cleanBase || 'bao-cao-in-an'}.pdf`;
}

export function canSharePdfFiles(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const testFile = new File([new Uint8Array([37, 80, 68, 70])], 'test.pdf', {
      type: 'application/pdf',
    });
    return navigator.canShare({ files: [testFile] });
  } catch {
    return false;
  }
}

export async function downloadPdfBlob(
  blob: Blob,
  baseFilename: string
): Promise<{ ok: boolean; filename: string; error?: string }> {
  const filename = sanitizePdfFilename(baseFilename);
  try {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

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
          : 'Không thể tải file PDF trên thiết bị này.',
    };
  }
}

export async function sharePdfBlob(
  blob: Blob,
  baseFilename: string,
  title: string
): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
  if (!canSharePdfFiles()) {
    return { ok: false, error: 'Thiết bị chưa hỗ trợ chia sẻ file PDF trực tiếp.' };
  }
  try {
    const filename = sanitizePdfFilename(baseFilename);
    const file = new File([blob], filename, { type: 'application/pdf' });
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
          : 'Không thể mở menu Lưu/In PDF trên thiết bị này.',
    };
  }
}
