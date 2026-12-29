import {
  AeDailyTaskRow,
  AeTaskStatus,
  AeTaskType,
  TaskBatchType,
} from '../types/index.ts';
import { formatEntryTypeLabel } from './taskTiming.ts';

export const TASK_MAIL_RECIPIENT = 'piem@anudip.org';
export const TASK_MAIL_CC = 'arnab.roy@anudip.org';

const MONTH_SHORT_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export function formatDisplayDate(ymd: string): string {
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return ymd;
  const year = m[1];
  const monthIdx = Number(m[2]) - 1;
  const day = String(Number(m[3]));
  const monthName = MONTH_SHORT_NAMES[monthIdx] || m[2];
  return `${day} ${monthName} ${year}`;
}

export function stripLeadingRe(subject: string): string {
  return subject.replace(/^(re:\s*)+/i, '').trim();
}

interface ParsedTimeToken {
  hours: number;
  minutes: number;
  hasMinutes: boolean;
  meridiem: 'AM' | 'PM' | null;
  index: number;
  endIndex: number;
}

function normalizeMeridiem(raw: string | undefined): 'AM' | 'PM' | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\s.]/g, '').toUpperCase();
  if (cleaned === 'AM') return 'AM';
  if (cleaned === 'PM') return 'PM';
  return null;
}

function to24HourMinutes(hours: number, minutes: number, meridiem: 'AM' | 'PM' | null): number {
  let h = hours;
  if (meridiem === 'PM' && h < 12) h += 12;
  else if (meridiem === 'AM' && h === 12) h = 0;
  return h * 60 + minutes;
}

export function parseTimingRange(timing: string | null | undefined): {
  startMinutes: number;
  endMinutes: number;
} {
  if (!timing) {
    return { startMinutes: Number.MAX_SAFE_INTEGER, endMinutes: Number.MAX_SAFE_INTEGER };
  }

  const trimmed = timing.trim();
  const tokenRegex =
    /(?<![a-zA-Z\d])(\d{1,2})(?:\s*[:.]\s*(\d{2}))?(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?(?![a-zA-Z\d])/gi;

  const rawTokens: ParsedTimeToken[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(trimmed)) !== null) {
    const hours = Number(m[1]);
    const hasMinutes = Boolean(m[2]);
    const minutes = m[2] ? Number(m[2]) : 0;
    const meridiem = normalizeMeridiem(m[3]);
    if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) {
      continue;
    }
    if (hours < 0 || hours > 23) continue;
    rawTokens.push({
      hours,
      minutes,
      hasMinutes,
      meridiem,
      index: m.index,
      endIndex: m.index + m[0].length,
    });
  }

  if (rawTokens.length === 0) {
    const fallbackMeridiem = normalizeMeridiem(
      trimmed.match(/\b(a\.?\s*m\.?|p\.?\s*m\.?)\b/i)?.[1]
    );
    if (fallbackMeridiem === 'AM') {
      return { startMinutes: 1440, endMinutes: 1440 };
    }
    if (fallbackMeridiem === 'PM') {
      return { startMinutes: 1441, endMinutes: 1441 };
    }
    return { startMinutes: Number.MAX_SAFE_INTEGER, endMinutes: Number.MAX_SAFE_INTEGER };
  }

  // Filter out bare non-time numbers (e.g., "Slot 1: 2:00 PM") unless it's the start of a time range like "10 - 11 AM"
  const tokens = rawTokens.filter((tok, idx) => {
    if (tok.hasMinutes || tok.meridiem !== null) return true;
    const prefix = trimmed.slice(0, tok.index);
    const hasLetterBefore = /[a-zA-Z]/.test(prefix);
    if (!hasLetterBefore && rawTokens[idx + 1]) {
      const between = trimmed.slice(tok.endIndex, rawTokens[idx + 1].index);
      if (/^\s*(?:-|–|—|to|till|until)\s*$/i.test(between)) {
        return true;
      }
    }
    return !rawTokens.some((other) => other.hasMinutes || other.meridiem !== null);
  });

  const activeTokens = tokens.length > 0 ? tokens : rawTokens;
  const startTok = activeTokens[0];
  const endTok = activeTokens.length > 1 ? activeTokens[1] : null;

  const endMinutes = endTok
    ? to24HourMinutes(endTok.hours, endTok.minutes, endTok.meridiem)
    : Number.MAX_SAFE_INTEGER;

  let startMeridiem = startTok.meridiem;
  if (!startMeridiem && startTok.hours <= 12) {
    if (endTok?.meridiem) {
      // Infer start AM/PM from end token (e.g. "2:00 - 3:00 PM" -> 2:00 PM, "11:00 - 1:00 PM" -> 11:00 AM)
      const candidateWithEndMeridiem = to24HourMinutes(
        startTok.hours,
        startTok.minutes,
        endTok.meridiem
      );
      startMeridiem = candidateWithEndMeridiem <= endMinutes ? endTok.meridiem : 'AM';
    } else {
      // Check if an AM/PM indicator appeared anywhere in the string (e.g. "PM 2:00")
      const globalMeridiem = normalizeMeridiem(
        trimmed.match(/(?<![a-zA-Z])(a\.?\s*m\.?|p\.?\s*m\.?)(?![a-zA-Z])/i)?.[1]
      );
      if (globalMeridiem) {
        startMeridiem = globalMeridiem;
      }
    }
  }

  const startMinutes = to24HourMinutes(startTok.hours, startTok.minutes, startMeridiem);
  return {
    startMinutes,
    endMinutes: endTok ? endMinutes : startMinutes,
  };
}

export function parseTimingMinutes(timing: string | null | undefined): number {
  return parseTimingRange(timing).startMinutes;
}

export function sortTasksByDateAndTiming(rows: AeDailyTaskRow[]): AeDailyTaskRow[] {
  return [...rows].sort((a, b) => {
    const dateCmp = a.task_date.localeCompare(b.task_date);
    if (dateCmp !== 0) return dateCmp;
    const timingA = a.task_type === 'Other Activity' ? null : a.timing;
    const timingB = b.task_type === 'Other Activity' ? null : b.timing;
    const rangeA = parseTimingRange(timingA);
    const rangeB = parseTimingRange(timingB);
    if (rangeA.startMinutes !== rangeB.startMinutes) {
      return rangeA.startMinutes - rangeB.startMinutes;
    }
    if (rangeA.endMinutes !== rangeB.endMinutes) {
      return rangeA.endMinutes - rangeB.endMinutes;
    }
    const groupA =
      a.task_type === 'Backup Observation' && a.linked_observation_id
        ? a.linked_observation_id
        : a.id;
    const groupB =
      b.task_type === 'Backup Observation' && b.linked_observation_id
        ? b.linked_observation_id
        : b.id;
    if (groupA !== groupB) {
      return groupA - groupB;
    }
    const backupRankA = a.task_type === 'Backup Observation' ? 1 : 0;
    const backupRankB = b.task_type === 'Backup Observation' ? 1 : 0;
    if (backupRankA !== backupRankB) {
      return backupRankA - backupRankB;
    }
    const timingCmp = (timingA || '').localeCompare(timingB || '');
    if (timingCmp !== 0) return timingCmp;
    return a.id - b.id;
  });
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTaskTypeInlineBadgeStyle(taskType: AeTaskType): string {
  switch (taskType) {
    case 'Observation':
      return 'background-color:#f0fdfa;color:#115e59;border:1px solid #99f6e4;';
    case 'Backup Observation':
      return 'background-color:#eef2ff;color:#3730a3;border:1px solid #c7d2fe;';
    case 'Meeting':
      return 'background-color:#fffbeb;color:#92400e;border:1px solid #fde68a;';
    case 'Training':
      return 'background-color:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;';
    case 'Interview':
      return 'background-color:#fdf2f8;color:#9d174d;border:1px solid #fbcfe8;';
    case 'Mock Interview':
      return 'background-color:#ecfeff;color:#155e75;border:1px solid #a5f3fc;';
    case 'Other Activity':
      return 'background-color:#f1f5f9;color:#334155;border:1px solid #cbd5e1;';
    default:
      return 'background-color:#f1f5f9;color:#334155;border:1px solid #cbd5e1;';
  }
}

function getBatchTypeInlineBadgeStyle(batchType: TaskBatchType): string {
  if (batchType === 'Pilot') {
    return 'background-color:#f0fdfa;color:#115e59;border:1px solid #99f6e4;';
  }
  if (batchType === 'Control') {
    return 'background-color:#faf5ff;color:#6b21a8;border:1px solid #e9d5ff;';
  }
  return 'background-color:#f1f5f9;color:#334155;border:1px solid #cbd5e1;';
}

function getStatusInlineBadgeStyle(status: AeTaskStatus): string {
  if (status === 'Completed') {
    return 'background-color:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;';
  }
  if (status === 'Done the planned') {
    return 'background-color:#166534;color:#ffffff;border:1px solid #14532d;';
  }
  if (status === 'Rescheduled By Trainer') {
    return 'background-color:#faf5ff;color:#6b21a8;border:1px solid #e9d5ff;';
  }
  if (status === 'Cancel by AE') {
    return 'background-color:#fef2f2;color:#991b1b;border:1px solid #fecaca;';
  }
  if (status === 'Cancel by HR') {
    return 'background-color:#fff1f2;color:#9f1239;border:1px solid #fecdd3;';
  }
  return 'background-color:#fffbeb;color:#92400e;border:1px solid #fde68a;';
}

const EMAIL_TABLE_HEADERS = [
  'Task Date',
  'AE Name',
  'Task Type',
  'Linked Observation',
  'Center Code',
  'Batch Code',
  'Trainer Name',
  'Batch Type',
  'Timing / Duration',
  'Description',
  'Remarks',
  'Status',
  'Entry Type',
] as const;

export type TaskMailMode = 'INITIAL' | 'REPLY';

export interface PreparedTaskMail {
  mode: TaskMailMode;
  to: string;
  cc: string;
  subject: string;
  introText: string;
  bannerTitle: string;
  displayDate: string;
  completedCount: number;
  pendingCount: number;
  mainCompletedCount: number;
  mainPendingCount: number;
  additionalCompletedCount: number;
  additionalPendingCount: number;
  dayTasks: AeDailyTaskRow[];
  mainTasks: AeDailyTaskRow[];
  additionalTasks: AeDailyTaskRow[];
  plainText: string;
  htmlBody: string;
}

function buildPlainTextTable(rows: AeDailyTaskRow[]): string[] {
  const plainRows = rows.map((t) => [
    t.task_date,
    t.ae_name || '—',
    t.task_type,
    t.task_type === 'Backup Observation'
      ? t.linked_observation_label || '—'
      : t.task_type === 'Observation' && t.backup_status
        ? t.backup_status
        : '—',
    t.centre_code || '—',
    t.batch_code || '—',
    t.trainer_name || '—',
    t.batch_type || '—',
    t.timing || '—',
    (t.description || '—').replace(/\s+/g, ' ').trim(),
    (t.remarks || '—').replace(/\s+/g, ' ').trim(),
    t.status || 'Pending',
    formatEntryTypeLabel(t.is_late_entry, t.late_by_minutes),
  ]);

  const colWidths = EMAIL_TABLE_HEADERS.map((h, i) =>
    Math.max(h.length, ...plainRows.map((r) => r[i].length))
  );
  const fmtPlainRow = (cells: readonly string[]) =>
    cells.map((c, i) => c.padEnd(colWidths[i], ' ')).join(' | ');

  return [
    fmtPlainRow(EMAIL_TABLE_HEADERS),
    colWidths.map((w) => '-'.repeat(w)).join('-+-'),
    ...plainRows.map((r) => fmtPlainRow(r)),
  ];
}

function buildHtmlTaskTable(rows: AeDailyTaskRow[]): string {
  const thBaseStyle =
    'padding:7px 8px;background-color:#f1f5f9;color:#334155;font-size:11px;font-weight:700;border:1px solid #cbd5e1;vertical-align:middle;line-height:1.3;';
  const tdBaseStyle =
    'padding:7px 8px;border:1px solid #cbd5e1;font-size:11px;color:#334155;vertical-align:top;line-height:1.35;word-break:normal;overflow-wrap:break-word;';
  const badgeBase =
    'display:inline-block;padding:2px 6px;border-radius:4px;font-size:10.5px;font-weight:600;line-height:1.25;';

  const colSpecs: Array<{ label: string; width: string; align: 'left' | 'center' }> = [
    { label: 'Task Date', width: '8%', align: 'left' },
    { label: 'AE Name', width: '8%', align: 'left' },
    { label: 'Task Type', width: '9%', align: 'left' },
    { label: 'Linked Observation', width: '10%', align: 'left' },
    { label: 'Center Code', width: '6%', align: 'center' },
    { label: 'Batch Code', width: '9%', align: 'left' },
    { label: 'Trainer Name', width: '8%', align: 'left' },
    { label: 'Batch Type', width: '6%', align: 'center' },
    { label: 'Timing / Duration', width: '9%', align: 'left' },
    { label: 'Description', width: '8%', align: 'left' },
    { label: 'Remarks', width: '8%', align: 'left' },
    { label: 'Status', width: '6%', align: 'center' },
    { label: 'Entry Type', width: '11%', align: 'center' },
  ];

  return `<table cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;width:100%;table-layout:auto;background-color:#ffffff;border:1px solid #cbd5e1;">
    <thead>
      <tr>
        ${colSpecs
          .map(
            (col) =>
              `<th style="${thBaseStyle}width:${col.width};text-align:${col.align};">${escapeHtml(col.label)}</th>`
          )
          .join('')}
      </tr>
    </thead>
    <tbody>
      ${rows
        .map((t, idx) => {
          const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
          const taskBadge = `<span style="${badgeBase}${getTaskTypeInlineBadgeStyle(t.task_type)}">${escapeHtml(t.task_type)}</span>`;
          const batchBadge = t.batch_type
            ? `<span style="${badgeBase}${getBatchTypeInlineBadgeStyle(t.batch_type)}">${escapeHtml(t.batch_type)}</span>`
            : `<span style="color:#94a3b8;">&mdash;</span>`;
          const rawSt = String(t.status || 'Pending');
          const taskStatus: AeTaskStatus =
            rawSt === 'Completed' ||
            rawSt === 'Done the planned' ||
            rawSt === 'Rescheduled By Trainer' ||
            rawSt === 'Cancel by AE' ||
            rawSt === 'Cancel by HR'
              ? (rawSt as AeTaskStatus)
              : rawSt === 'Rescheduled'
                ? 'Rescheduled By Trainer'
                : 'Pending';
          const statusBadge = `<span style="${badgeBase}white-space:nowrap;${getStatusInlineBadgeStyle(taskStatus)}">${escapeHtml(taskStatus)}</span>`;
          const descText = t.description
            ? escapeHtml(t.description).replace(/\n/g, '<br/>')
            : '<span style="color:#94a3b8;">&mdash;</span>';
          const remarksText = t.remarks
            ? escapeHtml(t.remarks).replace(/\n/g, '<br/>')
            : '<span style="color:#94a3b8;">&mdash;</span>';

          const linkedObsCell =
            t.task_type === 'Backup Observation' && t.linked_observation_label
              ? `<span style="color:#3730a3;font-weight:600;">${escapeHtml(t.linked_observation_label)}</span>`
              : t.task_type === 'Observation' && t.backup_status
                ? `<span style="${badgeBase}background-color:#fffbeb;color:#92400e;border:1px solid #fde68a;">${escapeHtml(t.backup_status)}</span>`
                : `<span style="color:#94a3b8;">&mdash;</span>`;

          const entryTypeLabel = formatEntryTypeLabel(t.is_late_entry, t.late_by_minutes);
          const entryTypeStyle = t.is_late_entry
            ? 'background-color:#fef2f2;color:#991b1b;border:1px solid #fecaca;'
            : 'background-color:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;';
          const entryTypeBadge = `<span style="${badgeBase}white-space:nowrap;${entryTypeStyle}">${escapeHtml(entryTypeLabel)}</span>`;

          return `<tr style="background-color:${rowBg};">
            <td style="${tdBaseStyle}font-family:'Courier New',monospace;font-size:10.5px;color:#334155;white-space:nowrap;text-align:left;">${escapeHtml(t.task_date)}</td>
            <td style="${tdBaseStyle}text-align:left;"><strong style="color:#0f172a;">${escapeHtml(t.ae_name || '—')}</strong></td>
            <td style="${tdBaseStyle}text-align:left;">${taskBadge}</td>
            <td style="${tdBaseStyle}text-align:left;">${linkedObsCell}</td>
            <td style="${tdBaseStyle}font-family:'Courier New',monospace;color:#1e293b;white-space:nowrap;text-align:center;">${escapeHtml(t.centre_code || '—')}</td>
            <td style="${tdBaseStyle}font-family:'Courier New',monospace;font-weight:700;color:#0f172a;text-align:left;">${escapeHtml(t.batch_code || '—')}</td>
            <td style="${tdBaseStyle}color:#1e293b;text-align:left;">${escapeHtml(t.trainer_name || '—')}</td>
            <td style="${tdBaseStyle}white-space:nowrap;text-align:center;">${batchBadge}</td>
            <td style="${tdBaseStyle}font-size:10.5px;color:#334155;white-space:nowrap;text-align:left;">${escapeHtml(t.timing || '—')}</td>
            <td style="${tdBaseStyle}color:#334155;text-align:left;">${descText}</td>
            <td style="${tdBaseStyle}color:#334155;text-align:left;">${remarksText}</td>
            <td style="${tdBaseStyle}white-space:nowrap;text-align:center;">${statusBadge}</td>
            <td style="${tdBaseStyle}white-space:nowrap;text-align:center;">${entryTypeBadge}</td>
          </tr>`;
        })
        .join('')}
    </tbody>
  </table>`;
}

export function buildPreparedTaskMail(
  targetDate: string,
  allTasks: AeDailyTaskRow[],
  senderName: string,
  options?: {
    mode?: TaskMailMode;
    replyToSubject?: string | null;
    initialTaskIds?: number[] | null;
    initialSentAtMs?: number | null;
  }
): PreparedTaskMail {
  const mode: TaskMailMode = options?.mode === 'REPLY' ? 'REPLY' : 'INITIAL';
  const dayTasks = sortTasksByDateAndTiming(
    allTasks.filter((t) => t.task_date === targetDate)
  );
  const displayDate = formatDisplayDate(targetDate);

  let mainTasks = dayTasks;
  let additionalTasks: AeDailyTaskRow[] = [];

  if (mode === 'REPLY') {
    const hasInitialIds = Array.isArray(options?.initialTaskIds) && options.initialTaskIds.length > 0;
    const initialSentAtMs =
      typeof options?.initialSentAtMs === 'number' && Number.isFinite(options.initialSentAtMs) && options.initialSentAtMs > 0
        ? options.initialSentAtMs
        : null;

    if (hasInitialIds) {
      const idSet = new Set(options!.initialTaskIds!);
      mainTasks = dayTasks.filter((t) => idSet.has(t.id));
      additionalTasks = dayTasks.filter((t) => !idSet.has(t.id));
    } else if (initialSentAtMs !== null) {
      mainTasks = dayTasks.filter((t) => !t.created_at_ms || t.created_at_ms <= initialSentAtMs);
      additionalTasks = dayTasks.filter((t) => Boolean(t.created_at_ms && t.created_at_ms > initialSentAtMs));
    }
  }

  const completedCount = dayTasks.filter((t) => t.status === 'Completed').length;
  const pendingCount = dayTasks.filter((t) => t.status === 'Pending').length;

  const mainCompletedCount = mainTasks.filter((t) => t.status === 'Completed').length;
  const mainPendingCount = mainTasks.filter((t) => t.status === 'Pending').length;

  const additionalCompletedCount = additionalTasks.filter((t) => t.status === 'Completed').length;
  const additionalPendingCount = additionalTasks.filter((t) => t.status === 'Pending').length;

  const uniqueAeNames = Array.from(
    new Set(dayTasks.map((t) => (t.ae_name || '').trim()).filter(Boolean))
  );
  const effectiveAeName =
    uniqueAeNames.length === 1 ? uniqueAeNames[0] : senderName.trim() || 'AE Member';

  const baseSubject = `Daily Plan & Class Observation Update — ${displayDate} (${effectiveAeName})`;
  const candidateThreadSubject = options?.replyToSubject
    ? stripLeadingRe(options.replyToSubject)
    : '';
  const isValidDailyPlanSubject =
    candidateThreadSubject.toLowerCase().includes('daily plan') &&
    candidateThreadSubject.toLowerCase().includes('class observation');
  const subject = isValidDailyPlanSubject ? candidateThreadSubject : baseSubject;

  const introText =
    mode === 'REPLY'
      ? additionalTasks.length > 0
        ? `Please find below the updated task completion status for ${displayDate}. Planned tasks are updated in the Task Completion Update table, and extra tasks added later in the day are listed separately in the Additional Activity table.`
        : `Please find below the updated task completion status for ${displayDate}. All completed activities and status updates have been reflected in the table below.`
      : "Please find below my plan and end-of-day update for today's class observations. The batch-wise details are in the attached tracker.";

  const bannerTitle =
    mode === 'REPLY'
      ? 'Task Completion Update'
      : 'Daily Plan & Class Observation Update';

  const mainSummaryLabel = `${mainTasks.length} ${mainTasks.length === 1 ? 'Task' : 'Tasks'} (${mainCompletedCount} Completed, ${mainPendingCount} Pending)`;
  const additionalSummaryLabel = `${additionalTasks.length} ${additionalTasks.length === 1 ? 'Activity' : 'Activities'} (${additionalCompletedCount} Completed, ${additionalPendingCount} Pending)`;

  const plainLines: string[] = [
    'Respected Sir,',
    '',
    introText,
    '',
    `${bannerTitle} — ${displayDate} | ${mainSummaryLabel}`,
    '',
  ];

  if (mainTasks.length === 0) {
    plainLines.push(
      additionalTasks.length > 0
        ? 'No initial start-of-day tasks recorded.'
        : `No tasks recorded for ${displayDate}.`
    );
  } else {
    plainLines.push(...buildPlainTextTable(mainTasks));
  }

  if (mode === 'REPLY' && additionalTasks.length > 0) {
    plainLines.push(
      '',
      `Additional Activity — ${displayDate} | ${additionalSummaryLabel}`,
      '',
      ...buildPlainTextTable(additionalTasks)
    );
  }

  const plainText = plainLines.join('\n');

  const bannerBg = mode === 'REPLY' ? '#047857' : '#0f766e';

  const mainTableHtml =
    mainTasks.length === 0
      ? `<div style="padding:20px;text-align:center;color:#64748b;font-size:12px;background-color:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;">${
          additionalTasks.length > 0
            ? 'No initial start-of-day tasks recorded.'
            : `No tasks recorded for ${escapeHtml(displayDate)}.`
        }</div>`
      : buildHtmlTaskTable(mainTasks);

  const additionalSectionHtml =
    mode === 'REPLY' && additionalTasks.length > 0
      ? `<div style="margin-top:16px;border:1px solid #cbd5e1;border-radius:8px;background-color:#ffffff;">
          <div style="background-color:#4338ca;padding:10px 14px;color:#ffffff;border-top-left-radius:7px;border-top-right-radius:7px;">
            <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="width:100%;border-collapse:collapse;">
              <tr>
                <td style="font-size:13.5px;font-weight:700;color:#ffffff;letter-spacing:0.2px;text-align:left;">Additional Activity</td>
                <td style="text-align:right;font-size:11.5px;color:#e0e7ff;font-weight:600;">${escapeHtml(displayDate)} &bull; ${escapeHtml(additionalSummaryLabel)}</td>
              </tr>
            </table>
          </div>
          <div style="padding:10px;overflow-x:auto;">
            ${buildHtmlTaskTable(additionalTasks)}
          </div>
        </div>`
      : '';

  const htmlBody = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background-color:#ffffff;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#1e293b;font-size:13px;line-height:1.5;">
  <div style="width:100%;max-width:1120px;margin:0;padding:4px 0;">
    <p style="margin:0 0 10px 0;color:#0f172a;font-weight:600;">Respected Sir,</p>
    <p style="margin:0 0 14px 0;color:#334155;">${escapeHtml(introText)}</p>
    <div style="border:1px solid #cbd5e1;border-radius:8px;background-color:#ffffff;">
      <div style="background-color:${bannerBg};padding:10px 14px;color:#ffffff;border-top-left-radius:7px;border-top-right-radius:7px;">
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="width:100%;border-collapse:collapse;">
          <tr>
            <td style="font-size:13.5px;font-weight:700;color:#ffffff;letter-spacing:0.2px;text-align:left;">${escapeHtml(bannerTitle)}</td>
            <td style="text-align:right;font-size:11.5px;color:#ccfbf1;font-weight:600;">${escapeHtml(displayDate)} &bull; ${escapeHtml(mainSummaryLabel)}</td>
          </tr>
        </table>
      </div>
      <div style="padding:10px;overflow-x:auto;">
        ${mainTableHtml}
      </div>
    </div>
    ${additionalSectionHtml}
  </div>
</body>
</html>`;

  return {
    mode,
    to: TASK_MAIL_RECIPIENT,
    cc: TASK_MAIL_CC,
    subject,
    introText,
    bannerTitle,
    displayDate,
    completedCount,
    pendingCount,
    mainCompletedCount,
    mainPendingCount,
    additionalCompletedCount,
    additionalPendingCount,
    dayTasks,
    mainTasks,
    additionalTasks,
    plainText,
    htmlBody,
  };
}
