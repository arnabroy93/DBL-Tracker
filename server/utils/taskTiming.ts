export const WORKING_HOURS_START_MINUTES = 9 * 60 + 30; // 9:30A.M
export const WORKING_HOURS_END_MINUTES = 18 * 60 + 30; // 6:30P.M
export const WORKING_HOURS_LABEL = '9:30A.M - 6:30P.M';

export interface TimingValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

export function normalizeMeridiemTokens(raw: string): string {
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
  const formatted = normalizeMeridiemTokens(raw);
  const trimmed = formatted.trim();

  if (!trimmed) {
    return {
      valid: false,
      normalized: '',
      error: `Timing is required within working hours (${WORKING_HOURS_LABEL}).`,
    };
  }

  if (/[^0-9:.\-AMPamp\s]/.test(trimmed)) {
    return {
      valid: false,
      normalized: formatted,
      error: `Timing must not contain special characters. Use format like ${WORKING_HOURS_LABEL}.`,
    };
  }

  if (/\d\s+[aApP]/.test(trimmed) || /\s+[:.]|[:.]\s+/.test(trimmed) || /[aApP]\s+\.|\.\s+[mM]/.test(trimmed)) {
    return {
      valid: false,
      normalized: formatted,
      error: `Do not include spaces inside time or before A.M/P.M (use format like 9:30A.M - 10:30A.M).`,
    };
  }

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
      error: `Timing must be within working hours (${WORKING_HOURS_LABEL}). Times before 9:30A.M or after 6:30P.M are not allowed.`,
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
