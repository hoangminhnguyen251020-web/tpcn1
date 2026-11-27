import { canvasToSafeImageDataUrl, createSafeCanvas } from './imageDownload';
import { SHIFT_META, ShiftType, WorkSchedule } from '../types';

export interface ScheduleMatrixStaffItem {
  uid: string;
  name: string;
  position: string;
  dept: string;
}

export interface ScheduleWeekDayItem {
  label: string;
  fullLabel: string;
  date: string;
  isWeekend: boolean;
}

export type ScheduleImageLayout = 'landscape' | 'mobile';

interface ShiftPalette {
  bg: string;
  border: string;
  title: string;
  time: string;
  dot: string;
}

const SHIFT_PALETTE: Record<ShiftType, ShiftPalette> = {
  ca_sang: {
    bg: '#E0F2FE',
    border: '#7DD3FC',
    title: '#0369A1',
    time: '#0C4A6E',
    dot: '#0284C7',
  },
  hanh_chinh: {
    bg: '#E0E7FF',
    border: '#A5B4FC',
    title: '#3730A3',
    time: '#312E81',
    dot: '#4F46E5',
  },
  ca_chieu: {
    bg: '#FEF3C7',
    border: '#FCD34D',
    title: '#B45309',
    time: '#78350F',
    dot: '#D97706',
  },
  parttime_1700: {
    bg: '#CCFBF1',
    border: '#5EEAD4',
    title: '#0F766E',
    time: '#115E59',
    dot: '#0D9488',
  },
  parttime_1730: {
    bg: '#CCFBF1',
    border: '#5EEAD4',
    title: '#0F766E',
    time: '#115E59',
    dot: '#0D9488',
  },
  parttime_1800: {
    bg: '#CCFBF1',
    border: '#5EEAD4',
    title: '#0F766E',
    time: '#115E59',
    dot: '#0D9488',
  },
  ca_toi: {
    bg: '#F3E8FF',
    border: '#D8B4FE',
    title: '#6B21A8',
    time: '#581C87',
    dot: '#9333EA',
  },
  ca_thuc_te: {
    bg: '#F1F5F9',
    border: '#CBD5E1',
    title: '#334155',
    time: '#475569',
    dot: '#64748B',
  },
  do: {
    bg: '#F1F5F9',
    border: '#CBD5E1',
    title: '#334155',
    time: '#64748B',
    dot: '#64748B',
  },
  al: {
    bg: '#FFE4E6',
    border: '#FDA4AF',
    title: '#BE123C',
    time: '#9F1239',
    dot: '#E11D48',
  },
  ph: {
    bg: '#F3E8FF',
    border: '#C4B5FD',
    title: '#6D28D9',
    time: '#5B21B6',
    dot: '#7C3AED',
  },
  nb: {
    bg: '#D1FAE5',
    border: '#6EE7B7',
    title: '#047857',
    time: '#065F46',
    dot: '#059669',
  },
};

const SANS_FONT = '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const MONO_FONT = '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function getOffDaySubLabel(shiftType: ShiftType): string {
  switch (shiftType) {
    case 'al':
      return 'Nghỉ phép';
    case 'ph':
      return 'Nghỉ lễ';
    case 'nb':
      return 'Nghỉ bù';
    default:
      return 'Nghỉ tuần';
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

function drawTopRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        let truncated = word;
        while (truncated.length > 1 && ctx.measureText(`${truncated}…`).width > maxWidth) {
          truncated = truncated.slice(0, -1);
        }
        lines.push(`${truncated}…`);
        current = '';
      }
      if (lines.length >= maxLines) break;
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

function formatVnShort(dateIso: string): string {
  const [y, m, d] = dateIso.split('-');
  if (!y || !m || !d) return dateIso;
  return `${d}/${m}/${y}`;
}

function buildShiftMap(
  staff: ScheduleMatrixStaffItem[],
  weekDays: ScheduleWeekDayItem[],
  schedules: WorkSchedule[]
) {
  const shiftMap = new Map<string, WorkSchedule[]>();
  const dateSet = new Set(weekDays.map((d) => d.date));
  const visibleUidSet = new Set(staff.map((p) => p.uid));

  for (const s of schedules) {
    if (!dateSet.has(s.date) || !visibleUidSet.has(s.staffUid)) continue;
    const key = `${s.staffUid}__${s.date}`;
    const arr = shiftMap.get(key) || [];
    arr.push(s);
    shiftMap.set(key, arr);
  }

  shiftMap.forEach((arr) => {
    arr.sort((a, b) => a.startTime.localeCompare(b.startTime));
  });

  return { shiftMap };
}

function renderLandscapeSchedule(params: {
  staff: ScheduleMatrixStaffItem[];
  weekDays: ScheduleWeekDayItem[];
  shiftMap: Map<string, WorkSchedule[]>;
  showNotes: boolean;
}): string {
  const { staff, weekDays, shiftMap, showNotes } = params;

  const outerPad = 20;
  const boardWidth = 1540;
  const canvasWidth = boardWidth + outerPad * 2;
  const staffColWidth = 330;
  const dayColWidth = (boardWidth - staffColWidth) / 7;

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');

  const headerHeight = 132;
  const tableHeaderHeight = 84;

  // Measure row heights dynamically with large typography
  const rowHeights = staff.map((person) => {
    let maxShiftsInDay = 0;
    let maxCellContentHeight = 0;

    for (const wd of weekDays) {
      const list = shiftMap.get(`${person.uid}__${wd.date}`) || [];
      if (list.length > maxShiftsInDay) maxShiftsInDay = list.length;
      let cellH = 20;
      list.forEach((s, idx) => {
        const hasNote = showNotes && Boolean(s.note?.trim());
        cellH += hasNote ? 92 : 68;
        if (idx > 0) cellH += 8;
      });
      if (cellH > maxCellContentHeight) maxCellContentHeight = cellH;
    }

    let nameLines = 1;
    let posLines = 1;
    if (mCtx) {
      mCtx.font = `700 22px ${SANS_FONT}`;
      nameLines = wrapTextLines(mCtx, person.name, staffColWidth - 62, 2).length;
      mCtx.font = `600 17.5px ${SANS_FONT}`;
      posLines = wrapTextLines(mCtx, person.position || 'Nhân sự', staffColWidth - 62, 2).length;
    }

    const leftCellHeight = 18 + nameLines * 28 + 6 + posLines * 23 + 18;
    const baseHeight = maxShiftsInDay === 0 ? 102 : maxCellContentHeight;
    return Math.max(102, leftCellHeight, baseHeight);
  });

  const rowsTotalHeight =
    staff.length === 0 ? 150 : rowHeights.reduce((acc, h) => acc + h, 0);

  const boardHeight = headerHeight + tableHeaderHeight + rowsTotalHeight;

  const canvasHeight = boardHeight + outerPad * 2;
  const { canvas, ctx } = createSafeCanvas(
    canvasWidth,
    canvasHeight,
    'xuất ảnh lịch làm việc'
  );

  // Outer canvas background
  ctx.fillStyle = '#EFF6FF';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const bx = outerPad;
  const by = outerPad;

  // Board container shadow & card
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#FFFFFF';
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.fill();
  ctx.restore();

  // Clip interior contents cleanly to rounded board corners
  ctx.save();
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.clip();

  // Header Banner
  const headerGrad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerHeight);
  headerGrad.addColorStop(0, '#0C4A6E');
  headerGrad.addColorStop(1, '#0369A1');
  ctx.fillStyle = headerGrad;
  drawTopRoundRect(ctx, bx, by, boardWidth, headerHeight, 16);
  ctx.fill();

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `700 15px ${SANS_FONT}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('QUẢN LÝ VẬN HÀNH TPCN · LỊCH LÀM VIỆC CHÍNH THỨC', bx + 26, by + 24);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 35px ${SANS_FONT}`;
  const weekRangeLabel = `${formatVnShort(weekDays[0]?.date || '')} – ${formatVnShort(weekDays[6]?.date || '')}`;
  ctx.fillText(`LỊCH LÀM VIỆC TUẦN (${weekRangeLabel})`, bx + 26, by + 56);

  // Header Right Summary Box
  const now = new Date();
  const exportStamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')} · ${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  const statsBoxW = 320;
  const statsBoxH = 82;
  const statsBoxX = bx + boardWidth - statsBoxW - 26;
  const statsBoxY = by + 25;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  drawRoundRect(ctx, statsBoxX, statsBoxY, statsBoxW, statsBoxH, 10);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  drawRoundRect(ctx, statsBoxX, statsBoxY, statsBoxW, statsBoxH, 10);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 19px ${SANS_FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${staff.length} nhân sự`, statsBoxX + statsBoxW - 18, statsBoxY + 16);
  ctx.fillStyle = '#E0F2FE';
  ctx.font = `600 15.5px ${MONO_FONT}`;
  ctx.fillText(`Xuất lúc: ${exportStamp}`, statsBoxX + statsBoxW - 18, statsBoxY + 47);
  ctx.textAlign = 'left';

  // Table Header
  const thY = by + headerHeight;
  ctx.fillStyle = '#F0F9FF';
  ctx.fillRect(bx, thY, boardWidth, tableHeaderHeight);

  ctx.fillStyle = '#0C4A6E';
  ctx.font = `700 18.5px ${SANS_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Họ và tên / Chức vụ', bx + 24, thY + tableHeaderHeight / 2);

  weekDays.forEach((wd, i) => {
    const colX = bx + staffColWidth + i * dayColWidth;
    if (wd.isWeekend) {
      ctx.fillStyle = '#E0F2FE';
      ctx.fillRect(colX, thY, dayColWidth, tableHeaderHeight);
    }

    ctx.strokeStyle = '#E2E8F0';
    ctx.beginPath();
    ctx.moveTo(colX, thY);
    ctx.lineTo(colX, thY + tableHeaderHeight);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = wd.isWeekend ? '#0369A1' : '#0F172A';
    ctx.font = `700 19.5px ${SANS_FONT}`;
    ctx.fillText(wd.fullLabel, colX + dayColWidth / 2, thY + 28);

    ctx.fillStyle = wd.isWeekend ? '#0284C7' : '#475569';
    ctx.font = `700 17px ${MONO_FONT}`;
    ctx.fillText(formatVnShort(wd.date).slice(0, 5), colX + dayColWidth / 2, thY + 58);
  });

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(bx, thY + tableHeaderHeight);
  ctx.lineTo(bx + boardWidth, thY + tableHeaderHeight);
  ctx.stroke();

  // Table Rows
  let curY = thY + tableHeaderHeight;

  if (staff.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `600 18px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      'Chưa có nhân sự nào được chọn hiển thị trên lịch tuần.',
      bx + boardWidth / 2,
      curY + 75
    );
    curY += 150;
  } else {
    staff.forEach((person, rowIdx) => {
      const rowH = rowHeights[rowIdx];
      const rowBg = rowIdx % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
      ctx.fillStyle = rowBg;
      ctx.fillRect(bx, curY, boardWidth, rowH);

      const indexStr = String(rowIdx + 1).padStart(2, '0');
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#94A3B8';
      ctx.font = `700 15px ${MONO_FONT}`;
      ctx.fillText(indexStr, bx + 16, curY + 21);

      const textStartX = bx + 48;
      const maxTextW = staffColWidth - 62;

      ctx.fillStyle = '#0F172A';
      ctx.font = `700 22px ${SANS_FONT}`;
      const nameLines = wrapTextLines(ctx, person.name, maxTextW, 2);
      nameLines.forEach((line, lIdx) => {
        ctx.fillText(line, textStartX, curY + 18 + lIdx * 28);
      });

      const posStartY = curY + 18 + nameLines.length * 28 + 6;
      ctx.fillStyle = '#475569';
      ctx.font = `600 17.5px ${SANS_FONT}`;
      const posLines = wrapTextLines(ctx, person.position || 'Nhân sự', maxTextW, 2);
      posLines.forEach((line, lIdx) => {
        ctx.fillText(line, textStartX, posStartY + lIdx * 23);
      });

      weekDays.forEach((wd, dIdx) => {
        const colX = bx + staffColWidth + dIdx * dayColWidth;
        if (wd.isWeekend && rowIdx % 2 === 0) {
          ctx.fillStyle = '#FAFDFE';
          ctx.fillRect(colX, curY, dayColWidth, rowH);
        }

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(colX, curY);
        ctx.lineTo(colX, curY + rowH);
        ctx.stroke();

        const shifts = shiftMap.get(`${person.uid}__${wd.date}`) || [];
        if (shifts.length === 0) {
          ctx.fillStyle = '#CBD5E1';
          ctx.font = `600 22px ${SANS_FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('—', colX + dayColWidth / 2, curY + rowH / 2);
        } else {
          let cardY = curY + 10;
          const cardX = colX + 7;
          const cardW = dayColWidth - 14;

          for (const s of shifts) {
            const meta = SHIFT_META[s.shiftType] || SHIFT_META.ca_sang;
            const pal = SHIFT_PALETTE[s.shiftType] || SHIFT_PALETTE.ca_sang;
            const isOff = Boolean(meta.isOffDay);
            const cleanNote = showNotes ? (s.note || '').trim() : '';
            const cardH = cleanNote ? 92 : 68;

            ctx.fillStyle = pal.bg;
            drawRoundRect(ctx, cardX, cardY, cardW, cardH, 9);
            ctx.fill();

            ctx.strokeStyle = pal.border;
            ctx.lineWidth = 1.5;
            drawRoundRect(ctx, cardX, cardY, cardW, cardH, 9);
            ctx.stroke();

            ctx.fillStyle = pal.dot;
            drawRoundRect(ctx, cardX + 7, cardY + 10, 4.5, cardH - 20, 2);
            ctx.fill();

            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillStyle = pal.title;
            ctx.font = `700 19.5px ${SANS_FONT}`;
            const hasTd = Boolean(s.isTrucDam) && !isOff;
            const titleLines = wrapTextLines(
              ctx,
              meta.short,
              hasTd ? cardW - 64 : cardW - 24,
              1
            );
            ctx.fillText(titleLines[0] || meta.short, cardX + 18, cardY + 9);

            if (hasTd) {
              const tdW = 36;
              const tdH = 22;
              const tdX = cardX + cardW - tdW - 8;
              const tdY = cardY + 8;
              ctx.fillStyle = '#EA580C';
              drawRoundRect(ctx, tdX, tdY, tdW, tdH, 5);
              ctx.fill();
              ctx.fillStyle = '#FFFFFF';
              ctx.font = `700 13px ${SANS_FONT}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText('TĐ', tdX + tdW / 2, tdY + tdH / 2 + 0.5);
              ctx.textAlign = 'left';
              ctx.textBaseline = 'top';
            }

            ctx.fillStyle = pal.time;
            ctx.font = `700 17px ${MONO_FONT}`;
            const timeLabel = isOff
              ? getOffDaySubLabel(s.shiftType)
              : `${s.startTime}–${s.endTime}`;
            ctx.fillText(timeLabel, cardX + 18, cardY + 36, cardW - 24);

            if (cleanNote) {
              ctx.fillStyle = '#475569';
              ctx.font = `500 14.5px ${SANS_FONT}`;
              const noteLine = wrapTextLines(ctx, cleanNote, cardW - 24, 1)[0] || '';
              ctx.fillText(noteLine, cardX + 18, cardY + 62);
            }

            cardY += cardH + 8;
          }
        }
      });

      if (rowIdx < staff.length - 1) {
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx, curY + rowH);
        ctx.lineTo(bx + boardWidth, curY + rowH);
        ctx.stroke();
      }

      curY += rowH;
    });
  }

  ctx.restore();

  // Outer crisp rounded border
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.25;
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.stroke();

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh lịch làm việc');
}

function renderMobileSchedule(params: {
  staff: ScheduleMatrixStaffItem[];
  weekDays: ScheduleWeekDayItem[];
  shiftMap: Map<string, WorkSchedule[]>;
  showNotes: boolean;
}): string {
  const { staff, weekDays, shiftMap, showNotes } = params;

  const outerPad = 18;
  const boardWidth = 980;
  const canvasWidth = boardWidth + outerPad * 2;
  const innerPadX = 20;
  const cardWidth = boardWidth - innerPadX * 2;
  const gridCols = 4;
  const cellGap = 10;
  const gridInnerPad = 16;
  const dayCellWidth = (cardWidth - gridInnerPad * 2 - cellGap * (gridCols - 1)) / gridCols;

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');

  const headerHeight = 148;
  const cardGap = 16;

  // Measure each staff card height
  const staffCardLayouts = staff.map((person) => {
    let nameLines = 1;
    let posLines = 1;
    if (mCtx) {
      mCtx.font = `700 24px ${SANS_FONT}`;
      nameLines = wrapTextLines(mCtx, person.name, cardWidth - 80, 2).length;
      mCtx.font = `600 18px ${SANS_FONT}`;
      posLines = wrapTextLines(mCtx, person.position || 'Nhân sự', cardWidth - 80, 1).length;
    }
    const cardHeaderH = Math.max(82, 18 + nameLines * 30 + 4 + posLines * 24 + 16);

    const dayHeights = weekDays.map((wd) => {
      const list = shiftMap.get(`${person.uid}__${wd.date}`) || [];
      if (list.length === 0) return 110;
      let h = 44; // Day title header inside box + padding
      list.forEach((s, idx) => {
        const hasNote = showNotes && Boolean(s.note?.trim());
        h += hasNote ? 92 : 68;
        if (idx > 0) h += 8;
      });
      return Math.max(110, h + 12);
    });

    const row1H = Math.max(dayHeights[0] || 110, dayHeights[1] || 110, dayHeights[2] || 110, dayHeights[3] || 110);
    const row2H = Math.max(dayHeights[4] || 110, dayHeights[5] || 110, dayHeights[6] || 110, 110);
    const totalCardH = cardHeaderH + gridInnerPad + row1H + cellGap + row2H + gridInnerPad;

    return { cardHeaderH, row1H, row2H, totalCardH };
  });

  const cardsTotalHeight =
    staff.length === 0
      ? 160
      : 20 +
        staffCardLayouts.reduce((acc, c) => acc + c.totalCardH, 0) +
        Math.max(0, staff.length - 1) * cardGap +
        20;

  const boardHeight = headerHeight + cardsTotalHeight;
  const canvasHeight = boardHeight + outerPad * 2;
  const { canvas, ctx } = createSafeCanvas(
    canvasWidth,
    canvasHeight,
    'xuất ảnh lịch làm việc'
  );

  // Outer background
  ctx.fillStyle = '#EFF6FF';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const bx = outerPad;
  const by = outerPad;

  // Main Board Container
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = '#F8FAFC';
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.clip();

  // Header Banner
  const headerGrad = ctx.createLinearGradient(bx, by, bx + boardWidth, by + headerHeight);
  headerGrad.addColorStop(0, '#0C4A6E');
  headerGrad.addColorStop(1, '#0369A1');
  ctx.fillStyle = headerGrad;
  drawTopRoundRect(ctx, bx, by, boardWidth, headerHeight, 16);
  ctx.fill();

  ctx.fillStyle = '#BAE6FD';
  ctx.font = `700 15.5px ${SANS_FONT}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('QUẢN LÝ VẬN HÀNH TPCN · LỊCH LÀM VIỆC CHÍNH THỨC', bx + 24, by + 22);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 34px ${SANS_FONT}`;
  const weekRangeLabel = `${formatVnShort(weekDays[0]?.date || '')} – ${formatVnShort(weekDays[6]?.date || '')}`;
  ctx.fillText(`LỊCH TUẦN (${weekRangeLabel})`, bx + 24, by + 50);

  const now = new Date();
  const exportStamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')} · ${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  ctx.fillStyle = '#E0F2FE';
  ctx.font = `600 17px ${SANS_FONT}`;
  ctx.fillText(`${staff.length} nhân sự · Xuất lúc ${exportStamp}`, bx + 24, by + 102);

  // Staff Cards
  let curY = by + headerHeight;

  if (staff.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `600 20px ${SANS_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      'Chưa có nhân sự nào được chọn hiển thị trên lịch tuần.',
      bx + boardWidth / 2,
      curY + 80
    );
  } else {
    curY += 20;
    staff.forEach((person, idx) => {
      const layout = staffCardLayouts[idx];
      const cx = bx + innerPadX;
      const cy = curY;

      // Staff Card container
      ctx.fillStyle = '#FFFFFF';
      drawRoundRect(ctx, cx, cy, cardWidth, layout.totalCardH, 14);
      ctx.fill();
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.25;
      drawRoundRect(ctx, cx, cy, cardWidth, layout.totalCardH, 14);
      ctx.stroke();

      // Staff Card Header Strip
      ctx.fillStyle = '#F0F9FF';
      drawTopRoundRect(ctx, cx, cy, cardWidth, layout.cardHeaderH, 14);
      ctx.fill();
      ctx.strokeStyle = '#BAE6FD';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy + layout.cardHeaderH);
      ctx.lineTo(cx + cardWidth, cy + layout.cardHeaderH);
      ctx.stroke();

      // Index label, Name & Position
      const indexStr = String(idx + 1).padStart(2, '0');
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#0284C7';
      ctx.font = `700 18px ${MONO_FONT}`;
      ctx.fillText(indexStr, cx + 20, cy + 22);

      const textX = cx + 56;
      const maxNameW = cardWidth - 80;
      ctx.fillStyle = '#0F172A';
      ctx.font = `700 24px ${SANS_FONT}`;
      const nameLines = wrapTextLines(ctx, person.name, maxNameW, 2);
      nameLines.forEach((line, lIdx) => {
        ctx.fillText(line, textX, cy + 18 + lIdx * 30);
      });

      const posY = cy + 18 + nameLines.length * 30 + 4;
      ctx.fillStyle = '#475569';
      ctx.font = `600 18px ${SANS_FONT}`;
      const posLine = wrapTextLines(ctx, person.position || 'Nhân sự', maxNameW, 1)[0] || '';
      ctx.fillText(posLine, textX, posY);

      // 4x2 Grid of Days (7 days)
      const gridTopY = cy + layout.cardHeaderH + gridInnerPad;

      weekDays.forEach((wd, dIdx) => {
        const row = dIdx < 4 ? 0 : 1;
        const col = dIdx % 4;
        const cellX = cx + gridInnerPad + col * (dayCellWidth + cellGap);
        const cellY = gridTopY + (row === 0 ? 0 : layout.row1H + cellGap);
        const cellH = row === 0 ? layout.row1H : layout.row2H;

        ctx.fillStyle = wd.isWeekend ? '#F0F9FF' : '#F8FAFC';
        drawRoundRect(ctx, cellX, cellY, dayCellWidth, cellH, 10);
        ctx.fill();
        ctx.strokeStyle = wd.isWeekend ? '#BAE6FD' : '#E2E8F0';
        ctx.lineWidth = 1;
        drawRoundRect(ctx, cellX, cellY, dayCellWidth, cellH, 10);
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = wd.isWeekend ? '#0369A1' : '#0F172A';
        ctx.font = `700 17px ${SANS_FONT}`;
        ctx.fillText(wd.fullLabel, cellX + 12, cellY + 11);

        ctx.textAlign = 'right';
        ctx.fillStyle = wd.isWeekend ? '#0284C7' : '#64748B';
        ctx.font = `700 16px ${MONO_FONT}`;
        ctx.fillText(formatVnShort(wd.date).slice(0, 5), cellX + dayCellWidth - 12, cellY + 12);

        const shifts = shiftMap.get(`${person.uid}__${wd.date}`) || [];
        if (shifts.length === 0) {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#CBD5E1';
          ctx.font = `600 22px ${SANS_FONT}`;
          ctx.fillText('—', cellX + dayCellWidth / 2, cellY + 38 + (cellH - 38) / 2);
        } else {
          let sy = cellY + 42;
          const sx = cellX + 10;
          const sw = dayCellWidth - 20;

          for (const s of shifts) {
            const meta = SHIFT_META[s.shiftType] || SHIFT_META.ca_sang;
            const pal = SHIFT_PALETTE[s.shiftType] || SHIFT_PALETTE.ca_sang;
            const isOff = Boolean(meta.isOffDay);
            const cleanNote = showNotes ? (s.note || '').trim() : '';
            const sh = cleanNote ? 92 : 68;

            ctx.fillStyle = pal.bg;
            drawRoundRect(ctx, sx, sy, sw, sh, 8);
            ctx.fill();
            ctx.strokeStyle = pal.border;
            ctx.lineWidth = 1.5;
            drawRoundRect(ctx, sx, sy, sw, sh, 8);
            ctx.stroke();

            ctx.fillStyle = pal.dot;
            drawRoundRect(ctx, sx + 7, sy + 10, 4.5, sh - 20, 2);
            ctx.fill();

            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillStyle = pal.title;
            ctx.font = `700 19.5px ${SANS_FONT}`;
            const hasTd = Boolean(s.isTrucDam) && !isOff;
            const titleLine =
              wrapTextLines(ctx, meta.short, hasTd ? sw - 64 : sw - 24, 1)[0] || meta.short;
            ctx.fillText(titleLine, sx + 18, sy + 9);

            if (hasTd) {
              const tdW = 36;
              const tdH = 22;
              const tdX = sx + sw - tdW - 8;
              const tdY = sy + 8;
              ctx.fillStyle = '#EA580C';
              drawRoundRect(ctx, tdX, tdY, tdW, tdH, 5);
              ctx.fill();
              ctx.fillStyle = '#FFFFFF';
              ctx.font = `700 13px ${SANS_FONT}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText('TĐ', tdX + tdW / 2, tdY + tdH / 2 + 0.5);
              ctx.textAlign = 'left';
              ctx.textBaseline = 'top';
            }

            ctx.fillStyle = pal.time;
            ctx.font = `700 17.5px ${MONO_FONT}`;
            const timeLabel = isOff
              ? getOffDaySubLabel(s.shiftType)
              : `${s.startTime}–${s.endTime}`;
            ctx.fillText(timeLabel, sx + 18, sy + 36, sw - 24);

            if (cleanNote) {
              ctx.fillStyle = '#475569';
              ctx.font = `500 14.5px ${SANS_FONT}`;
              const noteLine = wrapTextLines(ctx, cleanNote, sw - 24, 1)[0] || '';
              ctx.fillText(noteLine, sx + 18, sy + 63);
            }

            sy += sh + 8;
          }
        }
      });

      curY += layout.totalCardH + cardGap;
    });
  }

  ctx.restore();

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.25;
  drawRoundRect(ctx, bx, by, boardWidth, boardHeight, 16);
  ctx.stroke();

  return canvasToSafeImageDataUrl(canvas, 'xuất ảnh lịch làm việc');
}

export async function renderWeeklyScheduleImageDataUrl(params: {
  staff: ScheduleMatrixStaffItem[];
  weekDays: ScheduleWeekDayItem[];
  schedules: WorkSchedule[];
  showNotes?: boolean;
  layout?: ScheduleImageLayout;
}): Promise<string> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Ignore font readiness errors and continue with fallback fonts
    }
  }

  const { staff, weekDays, schedules, showNotes = true, layout = 'landscape' } = params;
  const { shiftMap } = buildShiftMap(staff, weekDays, schedules);

  if (layout === 'mobile') {
    return renderMobileSchedule({
      staff,
      weekDays,
      shiftMap,
      showNotes,
    });
  }

  return renderLandscapeSchedule({
    staff,
    weekDays,
    shiftMap,
    showNotes,
  });
}
