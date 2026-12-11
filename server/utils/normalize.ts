import crypto from 'crypto';

export function cleanString(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (s === '' || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') return null;
  return s;
}

export function normalizeEmail(val: unknown): string | null {
  const s = cleanString(val);
  if (!s) return null;
  return s.toLowerCase();
}

const AE_EMAIL_ALIASES: Record<string, string> = {
  'ashok kumar yadav': 'brahma@anudip.org',
  'ashok.yadav': 'brahma@anudip.org',
  'arnabredmi3sprime@gmail.com': 'arnab.roy@anudip.org',
  'arnab.roy': 'arnab.roy@anudip.org',
  'biswajit.chakroborty': 'biswajit.chakraborty@anudip.org',
  'biswajit chakroborty': 'biswajit.chakraborty@anudip.org',
  'biswajit.chakraborty': 'biswajit.chakraborty@anudip.org',
  'biswajit chakraborty': 'biswajit.chakraborty@anudip.org',
};

export function normalizeAeEmail(val: unknown): string | null {
  const s = cleanString(val);
  if (!s) return null;
  const lowered = s.toLowerCase().replace(/\s+/g, ' ');
  return AE_EMAIL_ALIASES[lowered] ?? lowered;
}

const ADMIN_PLACEHOLDER_NAMES = new Set([
  '',
  'admin',
  'administrator',
  'ae administrator',
  'system administrator',
]);

export function canonicalizeUserDisplayName(
  email: string | null | undefined,
  name: string | null | undefined,
  _role?: string | null
): string {
  const normEmail = cleanString(email)?.toLowerCase() || '';
  const cleanedName = cleanString(name) || '';
  const lowerName = cleanedName.toLowerCase();
  const isPlaceholder = ADMIN_PLACEHOLDER_NAMES.has(lowerName);

  if (
    normEmail === 'arnab.roy@anudip.org' ||
    normEmail === 'arnabredmi3sprime@gmail.com'
  ) {
    if (isPlaceholder || lowerName === 'arnab.roy') {
      return 'arnab.roy';
    }
    return cleanedName;
  }

  if (normEmail === 'piem@anudip.org') {
    if (isPlaceholder || lowerName === 'arnab.roy' || lowerName === 'piem') {
      return 'piem';
    }
    return cleanedName;
  }

  return cleanedName;
}

export function isValidEmail(email: string | null): boolean {
  if (!email) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function normalizeCode(val: unknown): string | null {
  const s = cleanString(val);
  if (!s) return null;
  return s.replace(/\s+/g, ' ').toUpperCase();
}

export function normalizeHeaderKey(header: string): string {
  return header.trim().replace(/\s+/g, ' ').toLowerCase();
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidYMD(year: number, month: number, day: number): boolean {
  if (year < 1950 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export type DateOrderHint = 'DMY' | 'MDY';

export interface ParseDateOptions {
  preferredOrder?: DateOrderHint;
  date1904?: boolean;
}

export interface ParsedDateResult {
  isoDate: string | null;
  original: string | null;
  valid: boolean;
}

function parseExcelSerialToIso(serialNum: number, date1904 = false): string | null {
  if (!Number.isFinite(serialNum) || serialNum < 15000 || serialNum > 80000) return null;
  // Use Math.floor so Excel General-format date+time decimals (e.g. 46067.95) never roll over to the next day
  const wholeDays = Math.floor(serialNum) + (date1904 ? 1462 : 0);
  const utcMs = (wholeDays - 25569) * 86400 * 1000;
  const dt = new Date(utcMs);
  if (Number.isNaN(dt.getTime())) return null;
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth() + 1;
  const d = dt.getUTCDate();
  return isValidYMD(y, m, d) ? `${y}-${pad2(m)}-${pad2(d)}` : null;
}

export function inferDateOrderFromValues(values: unknown[]): DateOrderHint {
  let dmyEvidence = 0;
  let mdyEvidence = 0;

  for (const val of values) {
    if (val === undefined || val === null) continue;
    const rawStr = String(val).trim();
    if (!rawStr) continue;

    const match = rawStr.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[,\sT]+.*)?$/);
    if (!match) continue;
    const p1 = Number(match[1]);
    const p2 = Number(match[2]);
    if (p1 > 12 && p2 >= 1 && p2 <= 12) dmyEvidence++;
    else if (p2 > 12 && p1 >= 1 && p1 <= 12) mdyEvidence++;
  }

  if (mdyEvidence > dmyEvidence) return 'MDY';
  return 'DMY';
}

export function parseFlexibleDate(val: unknown, options: ParseDateOptions = {}): ParsedDateResult {
  if (val === undefined || val === null || String(val).trim() === '') {
    return { isoDate: null, original: null, valid: true };
  }

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const isUtcMidnight = val.getUTCHours() === 0 && val.getUTCMinutes() === 0 && val.getUTCSeconds() === 0;
    const y = isUtcMidnight ? val.getUTCFullYear() : val.getFullYear();
    const m = (isUtcMidnight ? val.getUTCMonth() : val.getMonth()) + 1;
    const d = isUtcMidnight ? val.getUTCDate() : val.getDate();
    return {
      isoDate: `${y}-${pad2(m)}-${pad2(d)}`,
      original: `${y}-${pad2(m)}-${pad2(d)}`,
      valid: true,
    };
  }

  const rawStr = String(val).trim();
  const numericCandidate = rawStr.replace(/,/g, '');

  // Compact YYYYMMDD integer (e.g. 20260214 in General format)
  if (/^(19|20)\d{6}$/.test(numericCandidate)) {
    const y = Number(numericCandidate.slice(0, 4));
    const m = Number(numericCandidate.slice(4, 6));
    const d = Number(numericCandidate.slice(6, 8));
    if (isValidYMD(y, m, d)) {
      return { isoDate: `${y}-${pad2(m)}-${pad2(d)}`, original: rawStr, valid: true };
    }
  }

  // Excel General / serial date (e.g. 46067 or 46067.541667)
  if (/^\d+(\.\d+)?$/.test(numericCandidate)) {
    const num = Number(numericCandidate);
    const iso = parseExcelSerialToIso(num, options.date1904);
    if (iso) {
      return { isoDate: iso, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // ISO YYYY-MM-DD or YYYY/MM/DD (optionally with time)
  const isoMatch = rawStr.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[,\sT]+.*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (isValidYMD(y, m, d)) {
      return { isoDate: `${y}-${pad2(m)}-${pad2(d)}`, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // Slash / dash / dot numeric dates: DD/MM/YYYY or MM/DD/YYYY
  const dmyMatch = rawStr.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[,\sT]+.*)?$/);
  if (dmyMatch) {
    const p1 = Number(dmyMatch[1]);
    const p2 = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;

    let day = p1;
    let month = p2;
    if (p2 > 12 && p1 <= 12) {
      month = p1;
      day = p2;
    } else if (p1 > 12 && p2 <= 12) {
      day = p1;
      month = p2;
    } else if (options.preferredOrder === 'MDY') {
      month = p1;
      day = p2;
    }

    if (isValidYMD(y, month, day)) {
      return { isoDate: `${y}-${pad2(month)}-${pad2(day)}`, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // DD-MMM-YYYY or DD MMM YYYY (e.g., 14-Feb-2026)
  const textMonthMatch = rawStr.match(/^(\d{1,2})[-\s/]([A-Za-z]+)[-\s/,]+(\d{2,4})(?:[,\sT]+.*)?$/);
  if (textMonthMatch) {
    const day = Number(textMonthMatch[1]);
    const month = MONTHS[textMonthMatch[2].toLowerCase()];
    let y = Number(textMonthMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (month && isValidYMD(y, month, day)) {
      return { isoDate: `${y}-${pad2(month)}-${pad2(day)}`, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // MMM DD, YYYY or MMM-DD-YYYY (e.g., Feb 14, 2026)
  const monthFirstTextMatch = rawStr.match(/^([A-Za-z]+)[-\s/]+(\d{1,2})[,\s/-]+(\d{2,4})(?:[,\sT]+.*)?$/);
  if (monthFirstTextMatch) {
    const month = MONTHS[monthFirstTextMatch[1].toLowerCase()];
    const day = Number(monthFirstTextMatch[2]);
    let y = Number(monthFirstTextMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (month && isValidYMD(y, month, day)) {
      return { isoDate: `${y}-${pad2(month)}-${pad2(day)}`, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // YYYY-MMM-DD (e.g., 2026-Feb-14)
  const yearFirstTextMatch = rawStr.match(/^(\d{4})[-\s/]([A-Za-z]+)[-\s/]+(\d{1,2})(?:[,\sT]+.*)?$/);
  if (yearFirstTextMatch) {
    const y = Number(yearFirstTextMatch[1]);
    const month = MONTHS[yearFirstTextMatch[2].toLowerCase()];
    const day = Number(yearFirstTextMatch[3]);
    if (month && isValidYMD(y, month, day)) {
      return { isoDate: `${y}-${pad2(month)}-${pad2(day)}`, original: rawStr, valid: true };
    }
    return { isoDate: null, original: rawStr, valid: false };
  }

  // Fallback native JS Date parse
  const parsed = new Date(rawStr);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getUTCFullYear();
    const m = parsed.getUTCMonth() + 1;
    const d = parsed.getUTCDate();
    if (isValidYMD(y, m, d)) {
      return { isoDate: `${y}-${pad2(m)}-${pad2(d)}`, original: rawStr, valid: true };
    }
  }

  return { isoDate: null, original: rawStr, valid: false };
}

export function resolveDateWithContext(
  val: unknown,
  preferredOrder: DateOrderHint,
  referenceIsoDate?: string | null,
  date1904 = false
): ParsedDateResult {
  const primary = parseFlexibleDate(val, { preferredOrder, date1904 });
  if (!primary.valid || !primary.isoDate || !referenceIsoDate) return primary;

  const rawStr = String(val ?? '').trim();
  const numericSlash = rawStr.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[,\sT]+.*)?$/);
  if (!numericSlash) return primary;

  const p1 = Number(numericSlash[1]);
  const p2 = Number(numericSlash[2]);
  if (p1 > 12 || p2 > 12 || p1 === p2) return primary;

  const altOrder: DateOrderHint = preferredOrder === 'DMY' ? 'MDY' : 'DMY';
  const alt = parseFlexibleDate(val, { preferredOrder: altOrder, date1904 });
  if (!alt.valid || !alt.isoDate) return primary;

  const refMs = Date.parse(`${referenceIsoDate}T00:00:00Z`);
  const priMs = Date.parse(`${primary.isoDate}T00:00:00Z`);
  const altMs = Date.parse(`${alt.isoDate}T00:00:00Z`);
  if (Number.isNaN(refMs) || Number.isNaN(priMs) || Number.isNaN(altMs)) return primary;

  const priDays = Math.abs(priMs - refMs) / 86400000;
  const altDays = Math.abs(altMs - refMs) / 86400000;

  if (priDays > 30 && altDays <= 14) {
    return alt;
  }
  return primary;
}

export function parseFlexibleTime(val: unknown): string | null {
  if (val === undefined || val === null || String(val).trim() === '') return null;

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return `${pad2(val.getHours())}:${pad2(val.getMinutes())}:${pad2(val.getSeconds())}`;
  }

  const raw = String(val).trim();

  // Excel fractional day time (0 <= x < 1) or datetime serial
  if (/^\d*(\.\d+)$/.test(raw)) {
    const num = Number(raw);
    const frac = num >= 1 ? num - Math.floor(num) : num;
    const totalSeconds = Math.round(frac * 86400);
    const h = Math.floor(totalSeconds / 3600) % 24;
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }

  // 12-hour or 24-hour string: "09:30 AM", "14:45:00", "9:15 pm"
  const tm = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (tm) {
    let h = Number(tm[1]);
    const m = Number(tm[2]);
    const s = tm[3] ? Number(tm[3]) : 0;
    const meridiem = tm[4]?.toUpperCase();
    if (meridiem === 'PM' && h < 12) h += 12;
    if (meridiem === 'AM' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59 && s >= 0 && s <= 59) {
      return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
    }
  }

  return raw.slice(0, 64);
}

export function parseTimeToMinutes(timeStr: string | null): number | null {
  if (!timeStr) return null;
  const m = timeStr.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export interface ParsedNumberResult {
  value: number | null;
  valid: boolean;
}

export function parseNullableNumber(val: unknown): ParsedNumberResult {
  if (val === undefined || val === null) return { value: null, valid: true };
  if (typeof val === 'number') {
    return Number.isFinite(val) ? { value: val, valid: true } : { value: null, valid: false };
  }
  const s = String(val).trim();
  if (s === '' || /^(na|n\/a|nil|null|-|--)$/i.test(s)) {
    return { value: null, valid: true };
  }
  const cleaned = s.replace(/,/g, '');
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { value: null, valid: false };
  }
  return { value: num, valid: true };
}

export function parseNullablePercentage(val: unknown): ParsedNumberResult {
  if (val === undefined || val === null) return { value: null, valid: true };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { value: null, valid: false };
    // If Excel stored percentage as 0.85 (when formatted as 85%), wait: only scale if explicitly 0<val<=1?
    // Care: a rubric score could legitimately be 0% or 1%. Check string or leave raw value unless formatted.
    return { value: Number(val.toFixed(2)), valid: val >= 0 && val <= 100 };
  }
  const s = String(val).trim();
  if (s === '' || /^(na|n\/a|nil|null|-|--)$/i.test(s)) {
    return { value: null, valid: true };
  }
  const hasPct = s.endsWith('%');
  const cleaned = s.replace(/%/g, '').replace(/,/g, '').trim();
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return { value: null, valid: false };
  // If raw cell has '%' or is 0-100, keep 0-100 scale
  const rounded = Number(num.toFixed(2));
  if (rounded < 0 || rounded > 100) {
    return { value: rounded, valid: hasPct ? false : false };
  }
  return { value: rounded, valid: true };
}

export function parseNullableInt(val: unknown): ParsedNumberResult {
  const res = parseNullableNumber(val);
  if (!res.valid || res.value === null) return res;
  return { value: Math.round(res.value), valid: true };
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}
