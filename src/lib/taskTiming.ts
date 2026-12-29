export const WORKING_HOURS_START_MINUTES = 6 * 60; // 6:00A.M
export const WORKING_HOURS_END_MINUTES = 21 * 60; // 9:00P.M
export const WORKING_HOURS_LABEL = '6:00A.M - 9:00P.M';

export interface TimingValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

/**
 * Automatically converts typed `am`, `A.m`, `AM`, `a.m` -> `A.M`
 * and `pm`, `P.m`, `PM`, `p.m` -> `P.M` without stripping invalid spaces
 * so strict validation can still flag misplaced spaces.
 */
export function liveFormatTimingInput(raw: string): string {
  return raw
    .replace(/(\d|\s)(a\.m|am)(?![a-zA-Z.])/gi, '$1A.M')
    .replace(/(\d|\s)(p\.m|pm)(?![a-zA-Z.])/gi, '$1P.M');
}

function toMinutes24(hour12: number, minute: number, meridiem: 'A.M' | 'P.M'): number {
  let h = hour12;
  if (meridiem === 'P.M' && h < 12) h += 12;
  else if (meridiem === 'A.M' && h === 12) h = 0;
  return h * 60 + minute;
}

export function validateAndNormalizeTiming(raw: string): TimingValidationResult {
  const formatted = liveFormatTimingInput(raw);
  const trimmed = formatted.trim();

  if (!trimmed) {
    return {
      valid: false,
      normalized: '',
      error: `Timing is required within working hours (${WORKING_HOURS_LABEL}).`,
    };
  }

  // Reject any unexpected special characters outside digits, ':', '-', '.', spaces, and A/M/P
  if (/[^0-9:.\-AMPamp\s]/.test(trimmed)) {
    return {
      valid: false,
      normalized: formatted,
      error: `Timing must not contain special characters. Use format like ${WORKING_HOURS_LABEL}.`,
    };
  }

  // Reject spaces inside a time token (e.g. "9:30 A.M", "9 : 30", "A. M")
  if (/\d\s+[aApP]/.test(trimmed) || /\s+[:.]|[:.]\s+/.test(trimmed) || /[aApP]\s+\.|\.\s+[mM]/.test(trimmed)) {
    return {
      valid: false,
      normalized: formatted,
      error: `Do not include spaces inside time or before A.M/P.M (use format like 9:30A.M - 10:30A.M).`,
    };
  }

  // Reject trailing dot after A.M. / P.M. or multiple dots/hyphens/spaces
  if (/\.\s*$|\.-|\.\./.test(trimmed) || /\s{2,}/.test(trimmed)) {
    return {
      valid: false,
      normalized: formatted,
      error: `Invalid Timing format. Remove extra dots, spaces, or special characters (e.g. 9:30A.M - 10:30A.M).`,
    };
  }

  const match = trimmed.match(
    /^(\d{1,2}):(\d{2})(A\.M|P\.M)(?: - |-)(\d{1,2}):(\d{2})(A\.M|P\.M)$/
  );
  if (!match) {
    return {
      valid: false,
      normalized: formatted,
      error: `Invalid Timing format. Use H:MMA.M - H:MMP.M within working hours (${WORKING_HOURS_LABEL}), e.g. 9:30A.M - 11:00A.M.`,
    };
  }

  const startHour = Number(match[1]);
  const startMin = Number(match[2]);
  const startMeridiem = match[3] as 'A.M' | 'P.M';
  const endHour = Number(match[4]);
  const endMin = Number(match[5]);
  const endMeridiem = match[6] as 'A.M' | 'P.M';

  if (
    startHour < 1 ||
    startHour > 12 ||
    endHour < 1 ||
    endHour > 12 ||
    startMin < 0 ||
    startMin > 59 ||
    endMin < 0 ||
    endMin > 59
  ) {
    return {
      valid: false,
      normalized: formatted,
      error: `Invalid hour or minute. Use 12-hour format within ${WORKING_HOURS_LABEL}.`,
    };
  }

  const startTotal = toMinutes24(startHour, startMin, startMeridiem);
  const endTotal = toMinutes24(endHour, endMin, endMeridiem);

  if (
    startTotal < WORKING_HOURS_START_MINUTES ||
    startTotal > WORKING_HOURS_END_MINUTES ||
    endTotal < WORKING_HOURS_START_MINUTES ||
    endTotal > WORKING_HOURS_END_MINUTES
  ) {
    return {
      valid: false,
      normalized: formatted,
      error: `Timing must be within working hours (${WORKING_HOURS_LABEL}). Times before 6:00A.M or after 9:00P.M are not allowed.`,
    };
  }

  if (endTotal <= startTotal) {
    return {
      valid: false,
      normalized: formatted,
      error: 'End time must be after start time.',
    };
  }

  const normalized = `${startHour}:${match[2]}${startMeridiem} - ${endHour}:${match[5]}${endMeridiem}`;
  return {
    valid: true,
    normalized,
  };
}

function parse24HourMinutes(hhmm: string): number | null {
  const m = hhmm.trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function format24HourToMeridiem(hhmm: string): string | null {
  const m = hhmm.trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  const minStr = m[2];
  if (h === 0) return `12:${minStr}A.M`;
  if (h < 12) return `${h}:${minStr}A.M`;
  if (h === 12) return `12:${minStr}P.M`;
  return `${h - 12}:${minStr}P.M`;
}

export function validateClockRange(from24: string, to24: string): TimingValidationResult {
  const fTrim = from24.trim();
  const tTrim = to24.trim();

  if (!fTrim && !tTrim) {
    return {
      valid: false,
      normalized: '',
      error: `Please select From and To times within working hours (${WORKING_HOURS_LABEL}).`,
    };
  }

  if (fTrim) {
    const fMins = parse24HourMinutes(fTrim);
    if (
      fMins === null ||
      fMins < WORKING_HOURS_START_MINUTES ||
      fMins > WORKING_HOURS_END_MINUTES
    ) {
      return {
        valid: false,
        normalized: '',
        error: `Start time must be within working hours (${WORKING_HOURS_LABEL}). Times before 6:00A.M or after 9:00P.M are not allowed.`,
      };
    }
  }

  if (tTrim) {
    const tMins = parse24HourMinutes(tTrim);
    if (
      tMins === null ||
      tMins < WORKING_HOURS_START_MINUTES ||
      tMins > WORKING_HOURS_END_MINUTES
    ) {
      return {
        valid: false,
        normalized: '',
        error: `End time must be within working hours (${WORKING_HOURS_LABEL}). Times before 6:00A.M or after 9:00P.M are not allowed.`,
      };
    }
  }

  if (!fTrim) {
    return {
      valid: false,
      normalized: '',
      error: 'Please select From time.',
    };
  }

  if (!tTrim) {
    return {
      valid: false,
      normalized: '',
      error: 'Please select To time.',
    };
  }

  const startStr = format24HourToMeridiem(fTrim);
  const endStr = format24HourToMeridiem(tTrim);
  if (!startStr || !endStr) {
    return {
      valid: false,
      normalized: '',
      error: `Invalid time selected. Working hours are ${WORKING_HOURS_LABEL}.`,
    };
  }

  return validateAndNormalizeTiming(`${startStr} - ${endStr}`);
}

export function validateAndNormalizeDuration(
  rawValue: string,
  rawUnit: 'Minutes' | 'Hour'
): TimingValidationResult {
  const valStr = rawValue.trim();
  if (!valStr) {
    return {
      valid: false,
      normalized: '',
      error: 'Total Duration is required for Other Activity.',
    };
  }

  if (!/^\d+(?:\.\d{1,2})?$/.test(valStr)) {
    return {
      valid: false,
      normalized: '',
      error: 'Enter a valid positive number (up to 2 decimal places).',
    };
  }

  const num = Number(valStr);
  if (!Number.isFinite(num) || num <= 0) {
    return {
      valid: false,
      normalized: '',
      error: 'Total Duration must be greater than 0.',
    };
  }

  if (rawUnit === 'Minutes' && num > 1440) {
    return {
      valid: false,
      normalized: '',
      error: 'Total Duration cannot exceed 1440 Minutes (24 Hours).',
    };
  }

  if (rawUnit === 'Hour' && num > 24) {
    return {
      valid: false,
      normalized: '',
      error: 'Total Duration cannot exceed 24 Hours.',
    };
  }

  const cleanNum = Number.isInteger(num) ? String(num) : String(num).replace(/\.?0+$/, '');
  const unitLabel =
    rawUnit === 'Minutes'
      ? num === 1
        ? 'Minute'
        : 'Minutes'
      : num === 1
        ? 'Hour'
        : 'Hours';

  return {
    valid: true,
    normalized: `${cleanNum} ${unitLabel}`,
  };
}

export const LATE_ENTRY_CUTOFF_MINUTES = 10 * 60 + 35; // 10:35 A.M. IST
export const LATE_ENTRY_START_MINUTES = 10 * 60 + 36; // 10:36 A.M. IST
export const LATE_ENTRY_END_MINUTES = 16 * 60 + 59; // 04:59 P.M. IST
export const LATE_ENTRY_CUTOFF_LABEL = '10:35 A.M.';
export const LATE_ENTRY_WINDOW_LABEL = '10:36 A.M. – 04:59 P.M.';
export const LATE_ENTRY_MESSAGE =
  "You are already late, and this entry will be recorded as a Late Entry. Kindly click the 'I Acknowledge' checkbox to proceed.";

function getIstTotalMinutes(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hour * 60 + minute;
}

export function isLateEntryTime(now: Date = new Date()): boolean {
  const totalMinutes = getIstTotalMinutes(now);
  return totalMinutes >= LATE_ENTRY_START_MINUTES && totalMinutes <= LATE_ENTRY_END_MINUTES;
}

export function getLateByMinutes(now: Date = new Date()): number {
  const totalMinutes = getIstTotalMinutes(now);
  if (totalMinutes < LATE_ENTRY_START_MINUTES || totalMinutes > LATE_ENTRY_END_MINUTES) {
    return 0;
  }
  return Math.max(1, totalMinutes - LATE_ENTRY_CUTOFF_MINUTES);
}

export function formatLateByDuration(minutes: number | null | undefined): string | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) {
    return null;
  }
  const rounded = Math.round(minutes);
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hrs > 0 && mins > 0) {
    return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ${mins} ${mins === 1 ? 'min' : 'mins'}`;
  }
  if (hrs > 0) {
    return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`;
  }
  return `${mins} ${mins === 1 ? 'min' : 'mins'}`;
}

export function formatEntryTypeLabel(
  isLateEntry?: boolean,
  lateByMinutes?: number | null
): string {
  if (!isLateEntry) return 'On Time';
  const duration = formatLateByDuration(lateByMinutes);
  return duration ? `Late Entry (Late by ${duration})` : 'Late Entry';
}



