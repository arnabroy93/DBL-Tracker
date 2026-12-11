import crypto from 'crypto';
import zlib from 'zlib';
import * as XLSX from 'xlsx';
import mysql, { type PoolConnection } from 'mysql2/promise';
import { ensureSchemaInitialized, getPool, withTransaction, withWriteLock } from '../db/pool.ts';
import {
  type DatasetType,
  type HeaderValidationResult,
  getCellByHeader,
  validateHeaders,
} from '../utils/excelHeaders.ts';
import {
  type DateOrderHint,
  cleanString,
  inferDateOrderFromValues,
  isValidEmail,
  normalizeAeEmail,
  normalizeCode,
  normalizeEmail,
  normalizeHeaderKey,
  parseFlexibleDate,
  parseFlexibleTime,
  parseNullableInt,
  parseNullableNumber,
  parseNullablePercentage,
  resolveDateWithContext,
  sha256Hex,
} from '../utils/normalize.ts';
import { type AuthUser, recordAuditLog } from '../utils/auth.ts';
import { linkOrphanSessionsToTrainers, runMatchingEngine } from './matchingService.ts';

export type ImportMode = 'INCREMENTAL' | 'FULL_REFRESH';

interface ParsedRowEvaluation {
  rowNumber: number;
  rawJson: Record<string, unknown>;
  fingerprint: string;
  status: 'VALID' | 'DUPLICATE' | 'INVALID';
  reason: string | null;
  normalized: Record<string, unknown>;
}

interface CachedPreview {
  previewId: string;
  userId: number;
  datasetType: DatasetType;
  filename: string;
  fileSizeBytes: number;
  fileHashSha256: string;
  headerValidation: HeaderValidationResult;
  rows: ParsedRowEvaluation[];
  createdAt: number;
}

const previewStore = new Map<string, CachedPreview>();
const inFlightPreviews = new Set<string>();
const PREVIEW_TTL_MS = 1000 * 60 * 30; // 30 minutes

function cleanupExpiredPreviews(): void {
  const now = Date.now();
  for (const [key, item] of previewStore.entries()) {
    if (now - item.createdAt > PREVIEW_TTL_MS) {
      previewStore.delete(key);
    }
  }
}

async function savePreviewToCache(preview: CachedPreview): Promise<void> {
  cleanupExpiredPreviews();
  previewStore.set(preview.previewId, preview);
  try {
    const pool = getPool();
    await pool.query('DELETE FROM upload_preview_cache WHERE expires_at < NOW()').catch(() => {});
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(preview), 'utf8'));
    await pool.query(
      `INSERT INTO upload_preview_cache (preview_id, user_id, dataset_type, preview_gzip, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 30 MINUTE))
       ON DUPLICATE KEY UPDATE
         preview_gzip = VALUES(preview_gzip),
         expires_at = VALUES(expires_at)`,
      [preview.previewId, preview.userId, preview.datasetType, compressed]
    );
  } catch (err) {
    console.warn('Preview DB cache write skipped:', err instanceof Error ? err.message : err);
  }
}

async function loadPreviewFromCache(previewId: string): Promise<CachedPreview | null> {
  cleanupExpiredPreviews();
  const mem = previewStore.get(previewId);
  if (mem) return mem;
  try {
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT preview_gzip FROM upload_preview_cache WHERE preview_id = ? AND expires_at >= NOW() LIMIT 1',
      [previewId]
    );
    const buf = rows[0]?.preview_gzip;
    if (!buf) return null;
    const jsonStr = zlib.gunzipSync(Buffer.isBuffer(buf) ? buf : Buffer.from(buf)).toString('utf8');
    const parsed = JSON.parse(jsonStr) as CachedPreview;
    previewStore.set(previewId, parsed);
    return parsed;
  } catch (err) {
    console.warn('Preview DB cache read failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function deletePreviewFromCache(previewId: string): Promise<void> {
  previewStore.delete(previewId);
  try {
    const pool = getPool();
    await pool.query('DELETE FROM upload_preview_cache WHERE preview_id = ?', [previewId]);
  } catch {
    // non-fatal cleanup
  }
}

function buildRowFingerprint(datasetType: DatasetType, parts: Array<string | null | undefined>): string {
  const normalized = parts.map((p) => (p ?? '').trim().toLowerCase()).join('|');
  return sha256Hex(`${datasetType}::${normalized}`);
}

function isCompletelyBlankRow(rawObj: Record<string, unknown>): boolean {
  return Object.values(rawObj).every((v) => v === null || v === undefined || String(v).trim() === '');
}

function truncateStr(val: unknown, maxLen: number): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val);
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function trimSheetRefToPopulatedBounds(sheet: XLSX.WorkSheet): void {
  let minR = Infinity;
  let minC = Infinity;
  let maxR = -1;
  let maxC = -1;

  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const cell = sheet[key] as XLSX.CellObject | undefined;
    if (!cell || cell.t === 'z' || cell.v === undefined || cell.v === null || String(cell.v).trim() === '') {
      continue;
    }
    const pos = XLSX.utils.decode_cell(key);
    if (pos.r < minR) minR = pos.r;
    if (pos.r > maxR) maxR = pos.r;
    if (pos.c < minC) minC = pos.c;
    if (pos.c > maxC) maxC = pos.c;
  }

  if (maxR >= 0 && maxC >= 0) {
    sheet['!ref'] = XLSX.utils.encode_range({
      s: { r: minR, c: minC },
      e: { r: maxR, c: maxC },
    });
  } else {
    delete sheet['!ref'];
  }
}

interface DateParseContext {
  date1904: boolean;
  observationDateOrder: DateOrderHint;
  submissionDateOrder: DateOrderHint;
  slotDateOrder: DateOrderHint;
  dojDateOrder: DateOrderHint;
  trackingDateOrders?: Record<string, DateOrderHint>;
  percentFormattedHeaders?: Set<string>;
}

const PLACEHOLDER_NA_REGEX = /^(na|n\/a|nil|null|-|--|tbd|not applicable|none)$/i;

function parseTrackingDate(
  val: unknown,
  preferredOrder: DateOrderHint,
  date1904: boolean
): { isoDate: string | null; original: string | null } {
  const cleaned = cleanString(val);
  if (!cleaned || PLACEHOLDER_NA_REGEX.test(cleaned)) {
    return { isoDate: null, original: null };
  }
  const parsed = parseFlexibleDate(val, { preferredOrder, date1904 });
  return {
    isoDate: parsed.valid ? parsed.isoDate : null,
    original: truncateStr(parsed.original || cleaned, 100),
  };
}

function parseTrackingPct(
  val: unknown,
  isExcelPercentFormat: boolean
): { pct: number | null; raw: string | null } {
  if (val === undefined || val === null) {
    return { pct: null, raw: null };
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { pct: null, raw: null };
    const scaled = isExcelPercentFormat && val >= -1 && val <= 1.5 ? val * 100 : val;
    const rounded = Number(scaled.toFixed(2));
    return {
      pct: rounded >= -999.99 && rounded <= 999.99 ? rounded : null,
      raw: truncateStr(isExcelPercentFormat ? `${rounded}%` : String(val), 100),
    };
  }
  const s = cleanString(val);
  if (!s || PLACEHOLDER_NA_REGEX.test(s)) {
    return { pct: null, raw: null };
  }
  const stripped = s.replace(/%/g, '').replace(/,/g, '').trim();
  const num = Number(stripped);
  if (Number.isFinite(num)) {
    const rounded = Number(num.toFixed(2));
    return {
      pct: rounded >= -999.99 && rounded <= 999.99 ? rounded : null,
      raw: truncateStr(s, 100),
    };
  }
  return { pct: null, raw: truncateStr(s, 100) };
}

function evaluateRow(
  datasetType: DatasetType,
  rowNumber: number,
  rawObj: Record<string, unknown>,
  headerLookup: Record<string, string>,
  dateContext: DateParseContext
): ParsedRowEvaluation {
  const errors: string[] = [];

  if (datasetType === 'DBL_OBSERVATION') {
    const conc = cleanString(getCellByHeader(rawObj, headerLookup, 'Conc'));
    const subDate = parseFlexibleDate(getCellByHeader(rawObj, headerLookup, 'Submission Date'), {
      preferredOrder: dateContext.submissionDateOrder,
      date1904: dateContext.date1904,
    });
    const subTime = parseFlexibleTime(getCellByHeader(rawObj, headerLookup, 'Submission Time'));
    const rawObsEmail = cleanString(getCellByHeader(rawObj, headerLookup, 'Email Address'));
    const normObsEmail = normalizeAeEmail(rawObsEmail);
    const canonicalObsEmail = normObsEmail || rawObsEmail;
    const obsDate = resolveDateWithContext(
      getCellByHeader(rawObj, headerLookup, 'Observation Date'),
      dateContext.observationDateOrder,
      subDate.isoDate,
      dateContext.date1904
    );
    const rawTrEmail = cleanString(getCellByHeader(rawObj, headerLookup, 'Faculty members email id'));
    const normTrEmail = normalizeEmail(rawTrEmail);
    const moduleName = cleanString(getCellByHeader(rawObj, headerLookup, 'Module Name'));
    const batchCode = cleanString(getCellByHeader(rawObj, headerLookup, 'CMIS Batch Code'));
    const normBatch = normalizeCode(batchCode);
    const studentsAttending = parseNullableInt(
      getCellByHeader(rawObj, headerLookup, 'Number of students attending the class')
    );
    const centreCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Centre Code'));
    const normCentre = normalizeCode(centreCode);
    const topic = cleanString(getCellByHeader(rawObj, headerLookup, 'Please write the topic:'));

    const totalTarget = parseNullableNumber(getCellByHeader(rawObj, headerLookup, 'Total Target'));
    const totalNa = parseNullableNumber(getCellByHeader(rawObj, headerLookup, 'Total NA'));
    const finalTarget = parseNullableNumber(getCellByHeader(rawObj, headerLookup, 'Final Target'));
    const totalAchieved = parseNullableNumber(getCellByHeader(rawObj, headerLookup, 'Total Achieved'));
    const totalAchievedPct = parseNullablePercentage(getCellByHeader(rawObj, headerLookup, 'Total Achieved %'));
    const facilitationPct = parseNullablePercentage(getCellByHeader(rawObj, headerLookup, 'Facilitation Skills %'));
    const independentPct = parseNullablePercentage(
      getCellByHeader(rawObj, headerLookup, 'Independent Learning & Exploration %')
    );
    const discoveryPct = parseNullablePercentage(
      getCellByHeader(rawObj, headerLookup, 'Discovery-Based Learning Practice %')
    );
    const validationPct = parseNullablePercentage(
      getCellByHeader(rawObj, headerLookup, 'Validation, Application & Transfer %')
    );
    const smePct = parseNullablePercentage(getCellByHeader(rawObj, headerLookup, 'Subject Matter Expertise %'));
    const observationType = cleanString(getCellByHeader(rawObj, headerLookup, 'Observation type'));
    const didInteract = cleanString(getCellByHeader(rawObj, headerLookup, 'Did you interact with students'));
    const studentsPresentInter = parseNullableInt(
      getCellByHeader(rawObj, headerLookup, 'Total number of students present during the interaction')
    );
    const studentsActivelyResp = parseNullableInt(
      getCellByHeader(rawObj, headerLookup, 'Number of students who actively responded / interacted during the discussion')
    );
    const remarks = cleanString(getCellByHeader(rawObj, headerLookup, 'Remarks if any:'));
    const interactionPct = parseNullablePercentage(getCellByHeader(rawObj, headerLookup, 'Percentage of interacted student'));
    const overallExp = cleanString(getCellByHeader(rawObj, headerLookup, 'The overall experience of the interaction'));

    if (!normObsEmail || !isValidEmail(normObsEmail)) {
      errors.push(`Invalid or missing Observer Email Address ("${rawObsEmail || ''}")`);
    }
    if (!normTrEmail || !isValidEmail(normTrEmail)) {
      errors.push(`Invalid or missing Faculty members email id ("${rawTrEmail || ''}")`);
    }
    if (!obsDate.valid || !obsDate.isoDate) {
      errors.push(`Invalid or missing Observation Date ("${obsDate.original || ''}")`);
    }
    if (!subDate.valid) {
      errors.push(`Invalid Submission Date ("${subDate.original || ''}")`);
    }
    if (!normBatch) {
      errors.push('Missing CMIS Batch Code');
    }
    if (!totalAchievedPct.valid) errors.push('Invalid Total Achieved %');
    if (!facilitationPct.valid) errors.push('Invalid Facilitation Skills %');
    if (!independentPct.valid) errors.push('Invalid Independent Learning & Exploration %');
    if (!discoveryPct.valid) errors.push('Invalid Discovery-Based Learning Practice %');
    if (!validationPct.valid) errors.push('Invalid Validation, Application & Transfer %');
    if (!smePct.valid) errors.push('Invalid Subject Matter Expertise %');
    if (!interactionPct.valid) errors.push('Invalid Percentage of interacted student');

    // Fingerprint combines source reference (Conc / Submission Date+Time) + observer + trainer + obsDate + batch
    // Allows two distinct legitimate observations on the same trainer/batch if Conc or Submission Time differs!
    const fingerprint = buildRowFingerprint('DBL_OBSERVATION', [
      conc || `${subDate.isoDate || ''}_${subTime || ''}`,
      normObsEmail,
      normTrEmail,
      obsDate.isoDate,
      normBatch,
      topic || moduleName || '',
    ]);

    return {
      rowNumber,
      rawJson: rawObj,
      fingerprint,
      status: errors.length > 0 ? 'INVALID' : 'VALID',
      reason: errors.length > 0 ? errors.join('; ') : null,
      normalized: {
        observation_reference: truncateStr(conc || `${subDate.isoDate || obsDate.isoDate || 'OBS'}-${subTime || rowNumber}`, 191),
        conc_value: truncateStr(conc, 255),
        observer_email: truncateStr(canonicalObsEmail, 191),
        normalized_observer_email: truncateStr(normObsEmail, 191),
        trainer_email: truncateStr(rawTrEmail, 191),
        normalized_trainer_email: truncateStr(normTrEmail, 191),
        observation_date: obsDate.isoDate,
        original_observation_date: truncateStr(obsDate.original, 100),
        submission_date: subDate.isoDate,
        original_submission_date: truncateStr(subDate.original, 100),
        submission_time: truncateStr(subTime, 64),
        module_name: truncateStr(moduleName, 255),
        topic,
        batch_code: truncateStr(batchCode, 150),
        normalized_batch_code: truncateStr(normBatch, 150),
        centre_code: truncateStr(centreCode, 100),
        normalized_centre_code: truncateStr(normCentre, 100),
        students_attending: studentsAttending.value,
        observation_type: truncateStr(observationType, 150),
        did_interact_with_students: truncateStr(didInteract, 100),
        students_present_interaction: studentsPresentInter.value,
        students_actively_responded: studentsActivelyResp.value,
        remarks,
        overall_experience: overallExp,
        total_target: totalTarget.value,
        total_na: totalNa.value,
        final_target: finalTarget.value,
        total_achieved: totalAchieved.value,
        total_achieved_percentage: totalAchievedPct.value,
        facilitation_skills_percentage: facilitationPct.value,
        independent_learning_percentage: independentPct.value,
        discovery_learning_percentage: discoveryPct.value,
        validation_application_percentage: validationPct.value,
        subject_matter_expertise_percentage: smePct.value,
        interaction_percentage: interactionPct.value,
      },
    };
  }

  if (datasetType === 'SESSION_SCHEDULED') {
    const slotDate = parseFlexibleDate(getCellByHeader(rawObj, headerLookup, 'Slot Date'), {
      preferredOrder: dateContext.slotDateOrder,
      date1904: dateContext.date1904,
    });
    const rawTrEmail = cleanString(getCellByHeader(rawObj, headerLookup, 'FM email id'));
    const normTrEmail = normalizeEmail(rawTrEmail);
    const batchCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Code'));
    const normBatch = normalizeCode(batchCode);
    const centreCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Actual Center Code'));
    const normCentre = normalizeCode(centreCode);
    const programName = cleanString(getCellByHeader(rawObj, headerLookup, 'Program Name'));
    const gMeetId = cleanString(getCellByHeader(rawObj, headerLookup, 'G-meet ID'));
    const batchStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Status'));
    const actualStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Actual Status'));
    const schedStart = parseFlexibleTime(getCellByHeader(rawObj, headerLookup, 'Schedule Clsss start time'));
    const actualStart = parseFlexibleTime(getCellByHeader(rawObj, headerLookup, 'Actual Class Started'));
    const schedEnd = parseFlexibleTime(getCellByHeader(rawObj, headerLookup, 'Schedule Clsss end time'));
    const actualEnd = parseFlexibleTime(getCellByHeader(rawObj, headerLookup, 'Actual Class ended'));
    const classLink = cleanString(getCellByHeader(rawObj, headerLookup, 'class_link'));
    const formStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Form Status'));

    if (!slotDate.valid || !slotDate.isoDate) {
      errors.push(`Invalid or missing Slot Date ("${slotDate.original || ''}")`);
    }
    if (!normTrEmail || !isValidEmail(normTrEmail)) {
      errors.push(`Invalid or missing FM email id ("${rawTrEmail || ''}")`);
    }
    if (!normBatch) {
      errors.push('Missing Batch Code');
    }

    const fingerprint = buildRowFingerprint('SESSION_SCHEDULED', [
      slotDate.isoDate,
      normTrEmail,
      normBatch,
      schedStart,
      schedEnd,
      gMeetId,
    ]);

    return {
      rowNumber,
      rawJson: rawObj,
      fingerprint,
      status: errors.length > 0 ? 'INVALID' : 'VALID',
      reason: errors.length > 0 ? errors.join('; ') : null,
      normalized: {
        slot_date: slotDate.isoDate,
        original_slot_date: truncateStr(slotDate.original, 100),
        trainer_email: truncateStr(rawTrEmail, 191),
        normalized_trainer_email: truncateStr(normTrEmail, 191),
        batch_code: truncateStr(batchCode, 150),
        normalized_batch_code: truncateStr(normBatch, 150),
        centre_code: truncateStr(centreCode, 100),
        normalized_centre_code: truncateStr(normCentre, 100),
        program_name: truncateStr(programName, 255),
        g_meet_id: truncateStr(gMeetId, 255),
        batch_status: truncateStr(batchStatus, 100),
        actual_status: truncateStr(actualStatus, 100),
        scheduled_start_time: truncateStr(schedStart, 64),
        actual_start_time: truncateStr(actualStart, 64),
        scheduled_end_time: truncateStr(schedEnd, 64),
        actual_end_time: truncateStr(actualEnd, 64),
        class_link: classLink,
        form_status: truncateStr(formStatus, 100),
      },
    };
  }

  if (datasetType === 'PILOT_BATCHES' || datasetType === 'CONTROL_BATCHES') {
    const centreCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Centre Code'));
    const normCentre = normalizeCode(centreCode);
    const batchCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Code'));
    const normBatch = normalizeCode(batchCode);
    const rawObservingAe = cleanString(getCellByHeader(rawObj, headerLookup, 'Observing AE'));
    const normObservingAe = normalizeAeEmail(rawObservingAe);

    if (!normCentre) {
      errors.push('Missing Centre Code');
    }
    if (!normBatch) {
      errors.push('Missing Batch Code');
    }
    if (!normObservingAe) {
      errors.push('Missing Observing AE (AE Name)');
    }

    const fingerprint = buildRowFingerprint(datasetType, [
      normCentre,
      normBatch,
      normObservingAe,
    ]);

    return {
      rowNumber,
      rawJson: rawObj,
      fingerprint,
      status: errors.length > 0 ? 'INVALID' : 'VALID',
      reason: errors.length > 0 ? errors.join('; ') : null,
      normalized: {
        centre_code: truncateStr(centreCode, 100),
        normalized_centre_code: truncateStr(normCentre, 100),
        batch_code: truncateStr(batchCode, 150),
        normalized_batch_code: truncateStr(normBatch, 150),
        observing_ae: truncateStr(rawObservingAe, 191),
        normalized_observing_ae: truncateStr(normObservingAe, 191),
      },
    };
  }

  if (datasetType === 'AE_TRACKING') {
    const centreCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Center Code', ['Centre Code']));
    const normCentre = normalizeCode(centreCode);
    const funderName = cleanString(getCellByHeader(rawObj, headerLookup, 'Funder Name'));
    const programName = cleanString(getCellByHeader(rawObj, headerLookup, 'Programname', ['Program Name']));
    const assignedTrainers = cleanString(getCellByHeader(rawObj, headerLookup, 'Assigned Trainers', ['Assigned Trainer']));
    const assignedAe = cleanString(getCellByHeader(rawObj, headerLookup, 'Assigned AE'));
    const normAssignedAe = normalizeAeEmail(assignedAe);
    const rmShZh = cleanString(getCellByHeader(rawObj, headerLookup, 'RM / SH / ZH', ['RM/SH/ZH']));
    const batchCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Code'));
    const normBatch = normalizeCode(batchCode);
    const courseCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Course Code'));

    const dOrders = dateContext.trackingDateOrders || {};
    const batchStartDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Batch Start Date'),
      dOrders['Batch Start Date'] || 'DMY',
      dateContext.date1904
    );
    const batchInitialStartDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Batch Initial Start Date'),
      dOrders['Batch Initial Start Date'] || 'DMY',
      dateContext.date1904
    );
    const batchInitialEndDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Batch Initial End Date'),
      dOrders['Batch Initial End Date'] || 'DMY',
      dateContext.date1904
    );
    const batchEndDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Batch End Date'),
      dOrders['Batch End Date'] || 'DMY',
      dateContext.date1904
    );
    const batchActualEndDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Batch Actual End Date'),
      dOrders['Batch Actual End Date'] || 'DMY',
      dateContext.date1904
    );

    const batchStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Status'));
    const batchValidationStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Batch Validation Status'));
    const studentCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Student Code'));
    const enrollmentStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Enrollment Status'));
    const dropoutModified = cleanString(getCellByHeader(rawObj, headerLookup, 'Dropout(modified)', ['Dropout (modified)']));
    const emailVerificationStatus = cleanString(getCellByHeader(rawObj, headerLookup, 'Email verification status'));
    const finalExamMarks = cleanString(getCellByHeader(rawObj, headerLookup, 'Final Exam Marks'));
    const placementType = cleanString(getCellByHeader(rawObj, headerLookup, 'Placement Type'));

    const joiningDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Joining Date'),
      dOrders['Joining Date'] || 'DMY',
      dateContext.date1904
    );
    const examScheduleDate = parseTrackingDate(
      getCellByHeader(rawObj, headerLookup, 'Exam Schedule Date'),
      dOrders['Exam Schedule Date'] || 'DMY',
      dateContext.date1904
    );

    const pctHeaders = dateContext.percentFormattedHeaders || new Set<string>();
    const iltCompletion = parseTrackingPct(
      getCellByHeader(rawObj, headerLookup, 'ILT completion%', ['ILT completion %']),
      pctHeaders.has('ilt completion%') || pctHeaders.has('ilt completion %')
    );
    const iltAsOnJoiningDate = cleanString(
      getCellByHeader(rawObj, headerLookup, 'ILT_as_on_Joining_Date', ['ILT as on Joining Date'])
    );
    const fmClassCompletion = parseTrackingPct(
      getCellByHeader(rawObj, headerLookup, 'FM Class Completion % (Running)'),
      pctHeaders.has('fm class completion % (running)')
    );
    const runningAttendance = parseTrackingPct(
      getCellByHeader(rawObj, headerLookup, 'Running Attendance %'),
      pctHeaders.has('running attendance %')
    );
    const beneficiaryClassAttendance = parseTrackingPct(
      getCellByHeader(rawObj, headerLookup, 'Beneficiary Class Attendance %'),
      pctHeaders.has('beneficiary class attendance %')
    );

    const exceptionIncompleteAttendance = cleanString(
      getCellByHeader(rawObj, headerLookup, 'Exception taken Incomplete Attendance')
    );
    const exceptionIncompleteModule = cleanString(
      getCellByHeader(rawObj, headerLookup, 'Exception Taken Incomplete Module')
    );
    const validationStatusStudentWise = cleanString(
      getCellByHeader(rawObj, headerLookup, 'Validation Status Student wise')
    );
    const validationDoneBy = cleanString(getCellByHeader(rawObj, headerLookup, 'Validation done by'));
    const specialCase = cleanString(getCellByHeader(rawObj, headerLookup, 'Special Case'));

    if (!normBatch) {
      errors.push('Missing Batch Code');
    }

    const fingerprint = buildRowFingerprint('AE_TRACKING', [
      normCentre,
      normBatch,
      courseCode,
      studentCode,
      assignedTrainers,
      normAssignedAe,
      batchStartDate.isoDate || batchStartDate.original,
      batchStatus,
      enrollmentStatus,
      dropoutModified,
      validationStatusStudentWise,
      joiningDate.isoDate || joiningDate.original,
    ]);

    return {
      rowNumber,
      rawJson: rawObj,
      fingerprint,
      status: errors.length > 0 ? 'INVALID' : 'VALID',
      reason: errors.length > 0 ? errors.join('; ') : null,
      normalized: {
        centre_code: truncateStr(centreCode, 100),
        normalized_centre_code: truncateStr(normCentre, 100),
        funder_name: truncateStr(funderName, 191),
        program_name: truncateStr(programName, 255),
        assigned_trainers: truncateStr(assignedTrainers, 255),
        assigned_ae: truncateStr(assignedAe, 191),
        normalized_assigned_ae: truncateStr(normAssignedAe, 191),
        rm_sh_zh: truncateStr(rmShZh, 191),
        batch_code: truncateStr(batchCode, 150),
        normalized_batch_code: truncateStr(normBatch, 150),
        course_code: truncateStr(courseCode, 150),
        batch_start_date: batchStartDate.isoDate,
        original_batch_start_date: batchStartDate.original,
        batch_initial_start_date: batchInitialStartDate.isoDate,
        original_batch_initial_start_date: batchInitialStartDate.original,
        batch_initial_end_date: batchInitialEndDate.isoDate,
        original_batch_initial_end_date: batchInitialEndDate.original,
        batch_end_date: batchEndDate.isoDate,
        original_batch_end_date: batchEndDate.original,
        batch_actual_end_date: batchActualEndDate.isoDate,
        original_batch_actual_end_date: batchActualEndDate.original,
        batch_status: truncateStr(batchStatus, 150),
        batch_validation_status: truncateStr(batchValidationStatus, 150),
        student_code: truncateStr(studentCode, 150),
        enrollment_status: truncateStr(enrollmentStatus, 150),
        dropout_modified: truncateStr(dropoutModified, 150),
        email_verification_status: truncateStr(emailVerificationStatus, 150),
        final_exam_marks: truncateStr(finalExamMarks, 100),
        placement_type: truncateStr(placementType, 150),
        joining_date: joiningDate.isoDate,
        original_joining_date: joiningDate.original,
        exam_schedule_date: examScheduleDate.isoDate,
        original_exam_schedule_date: examScheduleDate.original,
        ilt_completion_pct: iltCompletion.pct,
        ilt_completion_raw: iltCompletion.raw,
        ilt_as_on_joining_date: truncateStr(iltAsOnJoiningDate, 100),
        fm_class_completion_pct: fmClassCompletion.pct,
        fm_class_completion_raw: fmClassCompletion.raw,
        running_attendance_pct: runningAttendance.pct,
        running_attendance_raw: runningAttendance.raw,
        beneficiary_class_attendance_pct: beneficiaryClassAttendance.pct,
        beneficiary_class_attendance_raw: beneficiaryClassAttendance.raw,
        exception_incomplete_attendance: truncateStr(exceptionIncompleteAttendance, 255),
        exception_incomplete_module: truncateStr(exceptionIncompleteModule, 255),
        validation_status_student_wise: truncateStr(validationStatusStudentWise, 150),
        validation_done_by: truncateStr(validationDoneBy, 191),
        special_case: specialCase,
      },
    };
  }

  // AE_ALIGNMENT
  const trainerName = cleanString(getCellByHeader(rawObj, headerLookup, "Trainer's Name"));
  const rawTrainerEmail = cleanString(getCellByHeader(rawObj, headerLookup, "Trainer's Email id"));
  const normTrainerEmail = normalizeEmail(rawTrainerEmail);
  const empCode = cleanString(getCellByHeader(rawObj, headerLookup, 'EMP Code'));
  const role = cleanString(getCellByHeader(rawObj, headerLookup, 'Role'));
  const state = cleanString(getCellByHeader(rawObj, headerLookup, 'State'));
  const centreCode = cleanString(getCellByHeader(rawObj, headerLookup, 'Center Code'));
  const normCentre = normalizeCode(centreCode);
  const rawReportingManager = cleanString(getCellByHeader(rawObj, headerLookup, 'Reporting Manager /AE SPOC'));
  const reportingManager =
    rawReportingManager && normalizeAeEmail(rawReportingManager) === 'brahma@anudip.org'
      ? 'brahma@anudip.org'
      : rawReportingManager;
  const managerEmpCode = cleanString(getCellByHeader(rawObj, headerLookup, 'EMP Code of Manager'));
  const dottedLine = cleanString(getCellByHeader(rawObj, headerLookup, 'Dotted Line Reporting'));
  const rawAeEmail = cleanString(getCellByHeader(rawObj, headerLookup, 'AE Email ID'));
  const normAeEmail = normalizeAeEmail(rawAeEmail);
  const canonicalAeEmail = normAeEmail || rawAeEmail;
  const latestGrade = cleanString(getCellByHeader(rawObj, headerLookup, 'Latest Grade (Q1 Extended)'));
  const funderName = cleanString(getCellByHeader(rawObj, headerLookup, 'Funder Name'));
  const doj = parseFlexibleDate(getCellByHeader(rawObj, headerLookup, 'DOJ'), {
    preferredOrder: dateContext.dojDateOrder,
    date1904: dateContext.date1904,
  });
  const empNameId = cleanString(getCellByHeader(rawObj, headerLookup, 'Emp_Name & ID'));
  const dottedLineEmail = cleanString(getCellByHeader(rawObj, headerLookup, 'Dotted Line Reporting Email ID'));
  const dblTraining = cleanString(getCellByHeader(rawObj, headerLookup, 'DBL Training Completed (Yes/No)'));
  const focusTrainer = cleanString(getCellByHeader(rawObj, headerLookup, 'Foucus Trainer (Yes/No)'));

  if (!trainerName && !normTrainerEmail) {
    errors.push("Missing Trainer's Name and Trainer's Email id");
  }
  if (rawTrainerEmail && !isValidEmail(normTrainerEmail)) {
    errors.push(`Invalid Trainer's Email id ("${rawTrainerEmail}")`);
  }
  if (!normAeEmail || !isValidEmail(normAeEmail)) {
    errors.push(`Invalid or missing AE Email ID ("${rawAeEmail || ''}")`);
  }
  if (!doj.valid) {
    errors.push(`Invalid DOJ ("${doj.original || ''}")`);
  }

  const fingerprint = buildRowFingerprint('AE_ALIGNMENT', [
    normTrainerEmail,
    empCode,
    normAeEmail,
    normCentre,
    state,
  ]);

  return {
    rowNumber,
    rawJson: rawObj,
    fingerprint,
    status: errors.length > 0 ? 'INVALID' : 'VALID',
    reason: errors.length > 0 ? errors.join('; ') : null,
    normalized: {
      name: truncateStr(trainerName, 191),
      email: truncateStr(rawTrainerEmail, 191),
      normalized_email: truncateStr(normTrainerEmail, 191),
      employee_code: truncateStr(empCode, 100),
      role: truncateStr(role, 150),
      state: truncateStr(state, 100),
      centre_code: truncateStr(centreCode, 100),
      normalized_centre_code: truncateStr(normCentre, 100),
      reporting_manager: truncateStr(reportingManager, 191),
      manager_employee_code: truncateStr(managerEmpCode, 100),
      dotted_line_reporting: truncateStr(dottedLine, 191),
      dotted_line_reporting_email: truncateStr(dottedLineEmail, 191),
      ae_email: truncateStr(canonicalAeEmail, 191),
      normalized_ae_email: truncateStr(normAeEmail, 191),
      latest_grade: truncateStr(latestGrade, 100),
      funder_name: truncateStr(funderName, 191),
      date_of_joining: doj.isoDate,
      original_doj: truncateStr(doj.original, 100),
      emp_name_id: truncateStr(empNameId, 191),
      dbl_training_completed: truncateStr(dblTraining, 50),
      focus_trainer: truncateStr(focusTrainer, 50),
    },
  };
}

async function evaluateAndCachePreview(params: {
  matrix: unknown[][];
  sheetName: string;
  date1904: boolean;
  columnNumberFormats?: Record<number, string[]>;
  filename: string;
  fileSizeBytes: number;
  fileHashSha256: string;
  datasetType: DatasetType;
  user: AuthUser;
  onProgress?: (stage: string, progressPct: number) => void;
}) {
  cleanupExpiredPreviews();
  params.onProgress?.('Validating headers & row format...', 55);

  const { matrix } = params;
  if (matrix.length === 0) {
    throw new Error('The uploaded worksheet is empty.');
  }

  // Determine the rightmost populated column across the sheet so stray trailing blanks are ignored
  const rawHeaderRow = matrix[0] as unknown[];
  let maxPopulatedCol = rawHeaderRow.length - 1;
  while (
    maxPopulatedCol > 0 &&
    (rawHeaderRow[maxPopulatedCol] === null ||
      rawHeaderRow[maxPopulatedCol] === undefined ||
      String(rawHeaderRow[maxPopulatedCol]).trim() === '')
  ) {
    let anyRowHasVal = false;
    for (let r = 1; r < matrix.length; r++) {
      const val = (matrix[r] as unknown[])?.[maxPopulatedCol];
      if (val !== null && val !== undefined && String(val).trim() !== '') {
        anyRowHasVal = true;
        break;
      }
    }
    if (anyRowHasVal) break;
    maxPopulatedCol--;
  }

  // Row 1 is preserved verbatim as uploaded headers (even with trailing spaces / punctuation)
  const originalHeaders = rawHeaderRow.slice(0, maxPopulatedCol + 1).map((cell, idx) =>
    cell === null || cell === undefined || String(cell) === '' ? `Column_${idx + 1}` : String(cell)
  );

  const headerValidation = validateHeaders(params.datasetType, originalHeaders);

  const inferHeaderColumnDateOrder = (expectedHeader: string): DateOrderHint => {
    const actualHeader = headerValidation.headerLookup[expectedHeader];
    if (!actualHeader) return 'DMY';
    const colIdx = originalHeaders.indexOf(actualHeader);
    if (colIdx < 0) return 'DMY';

    const colValues: unknown[] = [];
    for (let r = 1; r < matrix.length; r++) {
      const rowArr = matrix[r] as unknown[];
      if (colIdx < rowArr.length && rowArr[colIdx] !== null && rowArr[colIdx] !== undefined) {
        colValues.push(rowArr[colIdx]);
      }
    }
    const inferred = inferDateOrderFromValues(colValues);
    if (inferred === 'MDY') return 'MDY';

    // Check if there was explicit DMY evidence in strings; if none, check Excel cell number formats (e.g. m/d/yyyy)
    let hasDmyEvidence = false;
    for (const v of colValues) {
      const m = String(v).trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
      if (m && Number(m[1]) > 12 && Number(m[2]) <= 12) {
        hasDmyEvidence = true;
        break;
      }
    }
    if (!hasDmyEvidence && params.columnNumberFormats?.[colIdx]) {
      let mdyNfCount = 0;
      let dmyNfCount = 0;
      for (const zRaw of params.columnNumberFormats[colIdx]) {
        const z = zRaw.toLowerCase();
        if (!z || z === 'general') continue;
        const mPos = z.indexOf('m');
        const dPos = z.indexOf('d');
        if (mPos >= 0 && dPos >= 0) {
          if (mPos < dPos) mdyNfCount++;
          else dmyNfCount++;
        }
      }
      if (mdyNfCount > dmyNfCount) return 'MDY';
    }
    return inferred;
  };

  const percentFormattedHeaders = new Set<string>();
  if (params.columnNumberFormats) {
    for (let c = 0; c < originalHeaders.length; c++) {
      const nfs = params.columnNumberFormats[c];
      if (nfs && nfs.some((z) => z.includes('%'))) {
        percentFormattedHeaders.add(normalizeHeaderKey(originalHeaders[c]));
      }
    }
  }

  const dateContext: DateParseContext = {
    date1904: params.date1904,
    observationDateOrder:
      params.datasetType === 'DBL_OBSERVATION' ? inferHeaderColumnDateOrder('Observation Date') : 'DMY',
    submissionDateOrder:
      params.datasetType === 'DBL_OBSERVATION' ? inferHeaderColumnDateOrder('Submission Date') : 'DMY',
    slotDateOrder:
      params.datasetType === 'SESSION_SCHEDULED' ? inferHeaderColumnDateOrder('Slot Date') : 'DMY',
    dojDateOrder:
      params.datasetType === 'AE_ALIGNMENT' ? inferHeaderColumnDateOrder('DOJ') : 'DMY',
    trackingDateOrders:
      params.datasetType === 'AE_TRACKING'
        ? {
            'Batch Start Date': inferHeaderColumnDateOrder('Batch Start Date'),
            'Batch Initial Start Date': inferHeaderColumnDateOrder('Batch Initial Start Date'),
            'Batch Initial End Date': inferHeaderColumnDateOrder('Batch Initial End Date'),
            'Batch End Date': inferHeaderColumnDateOrder('Batch End Date'),
            'Batch Actual End Date': inferHeaderColumnDateOrder('Batch Actual End Date'),
            'Joining Date': inferHeaderColumnDateOrder('Joining Date'),
            'Exam Schedule Date': inferHeaderColumnDateOrder('Exam Schedule Date'),
          }
        : undefined,
    percentFormattedHeaders,
  };

  const evaluatedRows: ParsedRowEvaluation[] = [];
  const intraFileFingerprints = new Set<string>();

  for (let i = 1; i < matrix.length; i++) {
    const rowArr = matrix[i] as unknown[];
    const rawObj: Record<string, unknown> = {};
    for (let c = 0; c < originalHeaders.length; c++) {
      rawObj[originalHeaders[c]] = c < rowArr.length ? rowArr[c] : null;
    }

    if (isCompletelyBlankRow(rawObj)) {
      continue;
    }

    const evalResult = evaluateRow(params.datasetType, i + 1, rawObj, headerValidation.headerLookup, dateContext);

    if (evalResult.status === 'VALID') {
      if (intraFileFingerprints.has(evalResult.fingerprint)) {
        evalResult.status = 'DUPLICATE';
        evalResult.reason = 'Duplicate row within the uploaded file.';
      } else {
        intraFileFingerprints.add(evalResult.fingerprint);
      }
    }

    evaluatedRows.push(evalResult);
  }

  // Check existing active records in MySQL for duplicate detection
  params.onProgress?.('Checking existing records in MySQL...', 80);
  if (
    params.datasetType === 'PILOT_BATCHES' ||
    params.datasetType === 'CONTROL_BATCHES' ||
    params.datasetType === 'AE_TRACKING'
  ) {
    await ensureSchemaInitialized();
  }
  const pool = getPool();
  const tableMap: Record<DatasetType, string> = {
    DBL_OBSERVATION: 'dbl_observations',
    SESSION_SCHEDULED: 'scheduled_sessions',
    AE_ALIGNMENT: 'ae_members',
    PILOT_BATCHES: 'pilot_batches',
    CONTROL_BATCHES: 'control_batches',
    AE_TRACKING: 'ae_tracking_sheet',
  };
  const targetTable = tableMap[params.datasetType];
  const validFingerprints = evaluatedRows
    .filter((r) => r.status === 'VALID')
    .map((r) => r.fingerprint);

  if (validFingerprints.length > 0) {
    const existingSet = new Set<string>();
    if (validFingerprints.length <= 200) {
      const placeholders = validFingerprints.map(() => '?').join(',');
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT source_fingerprint FROM ${targetTable} WHERE is_active = 1 AND source_fingerprint IN (${placeholders})`,
        validFingerprints
      );
      for (const r of rows) {
        existingSet.add(String(r.source_fingerprint));
      }
    } else {
      // Fetch active fingerprints in a single query instead of dozens of IN(...) round-trips
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT source_fingerprint FROM ${targetTable} WHERE is_active = 1`
      );
      for (const r of rows) {
        existingSet.add(String(r.source_fingerprint));
      }
    }

    for (const row of evaluatedRows) {
      if (row.status === 'VALID' && existingSet.has(row.fingerprint)) {
        row.status = 'DUPLICATE';
        row.reason = 'Record already exists in active MySQL dataset (matching source fingerprint).';
      }
    }
  }

  params.onProgress?.('Building preview summary...', 95);
  const totalRows = evaluatedRows.length;
  const validRows = evaluatedRows.filter((r) => r.status === 'VALID').length;
  const duplicateRows = evaluatedRows.filter((r) => r.status === 'DUPLICATE').length;
  const invalidRows = evaluatedRows.filter((r) => r.status === 'INVALID').length;

  const previewId = crypto.randomUUID();
  const safeFilename = truncateStr(params.filename, 255) || 'upload.xlsx';

  await savePreviewToCache({
    previewId,
    userId: params.user.id,
    datasetType: params.datasetType,
    filename: safeFilename,
    fileSizeBytes: params.fileSizeBytes,
    fileHashSha256: params.fileHashSha256,
    headerValidation,
    rows: evaluatedRows,
    createdAt: Date.now(),
  });

  return {
    previewId,
    datasetType: params.datasetType,
    filename: safeFilename,
    sheetName: params.sheetName,
    fileSizeBytes: params.fileSizeBytes,
    headerValidation: {
      originalHeaders: headerValidation.originalHeaders,
      matchedExpectedHeaders: headerValidation.matchedExpectedHeaders,
      missingMandatoryHeaders: headerValidation.missingMandatoryHeaders,
      missingOptionalHeaders: headerValidation.missingOptionalHeaders,
      unexpectedHeaders: headerValidation.unexpectedHeaders,
      isValid: headerValidation.isValid,
    },
    summary: {
      totalRows,
      validRows,
      duplicateRows,
      invalidRows,
    },
    sampleRows: evaluatedRows.slice(0, 30).map((r) => ({
      rowNumber: r.rowNumber,
      status: r.status,
      reason: r.reason,
      raw: r.rawJson,
    })),
    rejectedPreview: evaluatedRows
      .filter((r) => r.status !== 'VALID')
      .slice(0, 30)
      .map((r) => ({
        rowNumber: r.rowNumber,
        status: r.status,
        reason: r.reason,
      })),
  };
}

export async function parseAndPreviewWorkbook(params: {
  buffer: Buffer;
  filename: string;
  fileSizeBytes: number;
  datasetType: DatasetType;
  user: AuthUser;
  onProgress?: (stage: string, progressPct: number) => void;
}) {
  params.onProgress?.('Decoding spreadsheet workbook...', 15);
  const workbook = XLSX.read(params.buffer, {
    type: 'buffer',
    raw: true,
    cellDates: false,
    cellNF: true,
    cellStyles: false,
    cellHTML: false,
    cellFormula: false,
    sheetStubs: false,
    WTF: false,
  });

  params.onProgress?.('Extracting worksheet matrix...', 35);
  const date1904 = Boolean(
    (workbook.Workbook as { WBProps?: { date1904?: boolean } } | undefined)?.WBProps?.date1904
  );

  // Pick first non-chart worksheet that contains cell data (fallback to first sheet)
  const firstSheetName =
    workbook.SheetNames.find((name) => {
      const s = workbook.Sheets[name];
      if (!s || (s as { '!type'?: string })['!type'] === 'chart') return false;
      trimSheetRefToPopulatedBounds(s);
      return Boolean(s['!ref']);
    }) || workbook.SheetNames[0];

  if (!firstSheetName) {
    throw new Error('The uploaded file contains no worksheets.');
  }

  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) {
    throw new Error('The uploaded worksheet is empty.');
  }
  trimSheetRefToPopulatedBounds(sheet);
  if (!sheet['!ref']) {
    throw new Error('The uploaded worksheet is empty.');
  }

  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: null,
    raw: true,
    blankrows: false,
  });

  const columnNumberFormats: Record<number, string[]> = {};
  const maxCols = Array.isArray(matrix[0]) ? matrix[0].length : 0;
  const maxNfRows = Math.min(matrix.length, 200);
  for (let c = 0; c < maxCols; c++) {
    const nfs: string[] = [];
    for (let r = 1; r < maxNfRows; r++) {
      const cellAddr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[cellAddr] as { z?: string } | undefined;
      if (typeof cell?.z === 'string' && cell.z && cell.z.toLowerCase() !== 'general') {
        nfs.push(cell.z);
      }
    }
    if (nfs.length > 0) {
      columnNumberFormats[c] = nfs;
    }
  }

  return evaluateAndCachePreview({
    matrix,
    sheetName: firstSheetName,
    date1904,
    columnNumberFormats,
    filename: params.filename,
    fileSizeBytes: params.fileSizeBytes,
    fileHashSha256: sha256Hex(params.buffer),
    datasetType: params.datasetType,
    user: params.user,
    onProgress: params.onProgress,
  });
}

export async function previewParsedMatrix(params: {
  matrix: unknown[][];
  sheetName: string;
  date1904?: boolean;
  columnNumberFormats?: Record<number, string[]>;
  filename: string;
  fileSizeBytes: number;
  fileHashSha256?: string;
  datasetType: DatasetType;
  user: AuthUser;
}) {
  const hash =
    params.fileHashSha256 && /^[a-f0-9]{64}$/i.test(params.fileHashSha256)
      ? params.fileHashSha256.toLowerCase()
      : sha256Hex(JSON.stringify(params.matrix));

  return evaluateAndCachePreview({
    matrix: params.matrix,
    sheetName: params.sheetName || 'Sheet1',
    date1904: Boolean(params.date1904),
    columnNumberFormats: params.columnNumberFormats,
    filename: params.filename,
    fileSizeBytes: params.fileSizeBytes,
    fileHashSha256: hash,
    datasetType: params.datasetType,
    user: params.user,
  });
}

export async function validatePreviewReadyForConfirm(params: {
  previewId: string;
  importMode: ImportMode;
  confirmFullRefresh: boolean;
  user: AuthUser;
}): Promise<CachedPreview> {
  if (inFlightPreviews.has(params.previewId)) {
    throw new Error('This import is already being processed. Please wait for it to finish.');
  }

  const cached = await loadPreviewFromCache(params.previewId);
  if (!cached || cached.userId !== params.user.id) {
    throw new Error('Import preview expired or not found. Please upload the file again.');
  }

  if (!cached.headerValidation.isValid) {
    throw new Error(
      `Cannot import file: missing mandatory header(s): ${cached.headerValidation.missingMandatoryHeaders.join(', ')}`
    );
  }

  if (params.importMode === 'FULL_REFRESH' && !params.confirmFullRefresh) {
    throw new Error('Full dataset refresh requires explicit confirmation.');
  }

  return cached;
}

export async function confirmWorkbookImport(params: {
  previewId: string;
  importMode: ImportMode;
  confirmFullRefresh: boolean;
  user: AuthUser;
  ipAddress?: string | null;
  onProgress?: (stage: string, progressPct: number) => void;
}) {
  const cached = await validatePreviewReadyForConfirm(params);
  if (
    cached.datasetType === 'PILOT_BATCHES' ||
    cached.datasetType === 'CONTROL_BATCHES' ||
    cached.datasetType === 'AE_TRACKING'
  ) {
    await ensureSchemaInitialized();
  }

  const uploadUuid = crypto.randomUUID();
  const tableMap: Record<DatasetType, string> = {
    DBL_OBSERVATION: 'dbl_observations',
    SESSION_SCHEDULED: 'scheduled_sessions',
    AE_ALIGNMENT: 'ae_members',
    PILOT_BATCHES: 'pilot_batches',
    CONTROL_BATCHES: 'control_batches',
    AE_TRACKING: 'ae_tracking_sheet',
  };

  inFlightPreviews.add(params.previewId);
  try {
    params.onProgress?.('Acquiring MySQL import lock...', 10);
    const result = await withWriteLock('dbl_tracker_import_lock', () =>
      withTransaction(async (conn: PoolConnection) => {
    params.onProgress?.('Preparing upload history & headers...', 18);
    // Handle Full Refresh explicitly if confirmed
    if (params.importMode === 'FULL_REFRESH') {
      if (cached.datasetType === 'DBL_OBSERVATION') {
        await conn.query(`UPDATE dbl_observations SET is_active = 0 WHERE is_active = 1`);
        await conn.query(`DELETE FROM observation_session_matches`);
      } else if (cached.datasetType === 'SESSION_SCHEDULED') {
        await conn.query(`UPDATE scheduled_sessions SET is_active = 0 WHERE is_active = 1`);
      } else if (cached.datasetType === 'AE_ALIGNMENT') {
        await conn.query(`UPDATE ae_members SET is_active = 0 WHERE is_active = 1`);
        await conn.query(`UPDATE trainers SET is_active = 0 WHERE is_active = 1 AND alignment_source = 'AE_ALIGNMENT'`);
      } else if (cached.datasetType === 'PILOT_BATCHES') {
        await conn.query(`UPDATE pilot_batches SET is_active = 0 WHERE is_active = 1`);
      } else if (cached.datasetType === 'CONTROL_BATCHES') {
        await conn.query(`UPDATE control_batches SET is_active = 0 WHERE is_active = 1`);
      } else if (cached.datasetType === 'AE_TRACKING') {
        await conn.query(`UPDATE ae_tracking_sheet SET is_active = 0 WHERE is_active = 1`);
      }
    }

    const [uploadRes] = await conn.query<mysql.ResultSetHeader>(
      `INSERT INTO file_upload_history
       (upload_uuid, dataset_type, import_mode, original_filename, file_size_bytes, file_hash_sha256,
        uploaded_by_user_id, uploaded_by_email, total_rows, valid_rows, imported_rows, duplicate_rows,
        rejected_rows, status, header_validation_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 'PROCESSING', ?)`,
      [
        uploadUuid,
        cached.datasetType,
        params.importMode,
        cached.filename,
        cached.fileSizeBytes,
        cached.fileHashSha256,
        params.user.id,
        params.user.email,
        cached.rows.length,
        JSON.stringify({
          missingMandatoryHeaders: cached.headerValidation.missingMandatoryHeaders,
          missingOptionalHeaders: cached.headerValidation.missingOptionalHeaders,
          unexpectedHeaders: cached.headerValidation.unexpectedHeaders,
        }),
      ]
    );
    const uploadId = uploadRes.insertId;

    const chunkArray = <T,>(items: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
      }
      return out;
    };

    // 1. Store all original headers verbatim in chunked batch inserts
    const unexpectedSet = new Set(cached.headerValidation.unexpectedHeaders);
    const headerRowsAll = cached.headerValidation.originalHeaders.map((orig, idx) => ({
      idx,
      orig: truncateStr(orig, 255) || `Column_${idx + 1}`,
      norm: truncateStr(normalizeHeaderKey(orig), 255) || `column_${idx + 1}`,
      isUnexpected: unexpectedSet.has(orig) ? 1 : 0,
    }));
    for (const batch of chunkArray(headerRowsAll, 500)) {
      const headerPlaceholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
      const headerParams: unknown[] = [];
      for (const h of batch) {
        headerParams.push(
          uploadId,
          cached.datasetType,
          h.idx + 1,
          h.orig,
          h.norm,
          h.isUnexpected ? 0 : 1,
          h.isUnexpected
        );
      }
      await conn.query(
        `INSERT INTO upload_source_headers
         (upload_id, dataset_type, column_index, original_header, normalized_header, is_expected, is_unexpected)
         VALUES ${headerPlaceholders}`,
        headerParams
      );
    }

    await conn.query(
      `INSERT INTO import_logs (upload_id, log_level, stage, message, details_json)
       VALUES (?, 'INFO', 'HEADER_VALIDATION', ?, ?)`,
      [
        uploadId,
        `Preserved ${cached.headerValidation.originalHeaders.length} original source headers.`,
        JSON.stringify({
          unexpectedHeaders: cached.headerValidation.unexpectedHeaders,
          missingOptionalHeaders: cached.headerValidation.missingOptionalHeaders,
        }),
      ]
    );

    // Build set of active fingerprints if INCREMENTAL (in FULL_REFRESH mode we already deactivated previous active rows)
    const activeFingerprints = new Set<string>();
    if (params.importMode === 'INCREMENTAL') {
      const [fpRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT source_fingerprint FROM ${tableMap[cached.datasetType]} WHERE is_active = 1`
      );
      for (const r of fpRows) {
        activeFingerprints.add(String(r.source_fingerprint));
      }
    }

    let importedCount = 0;
    let duplicateCount = 0;
    let rejectedCount = 0;
    const seenInImport = new Set<string>();

    const evaluatedForDb = cached.rows.map((row) => {
      let ingestionStatus: 'IMPORTED' | 'DUPLICATE' | 'REJECTED' = 'IMPORTED';
      let rejectionReason = row.reason;

      if (row.status === 'INVALID') {
        ingestionStatus = 'REJECTED';
        rejectedCount++;
      } else if (seenInImport.has(row.fingerprint) || activeFingerprints.has(row.fingerprint)) {
        ingestionStatus = 'DUPLICATE';
        rejectionReason = seenInImport.has(row.fingerprint)
          ? 'Duplicate row within uploaded file.'
          : 'Duplicate of existing active record in MySQL.';
        duplicateCount++;
      } else {
        seenInImport.add(row.fingerprint);
        importedCount++;
      }

      return {
        row,
        ingestionStatus,
        rejectionReason,
        rawJsonStr: JSON.stringify(row.rawJson),
      };
    });

    // Batch insert raw_imported_rows in chunks of 250 (capped at ~2MB SQL payload per batch)
    params.onProgress?.(`Preserving ${evaluatedForDb.length} raw source rows in MySQL...`, 30);
    let rawBatch: typeof evaluatedForDb = [];
    let rawBatchBytes = 0;
    let processedRaw = 0;
    const flushRawBatch = async () => {
      if (rawBatch.length === 0) return;
      const placeholders = rawBatch.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ');
      const values: unknown[] = [];
      for (const item of rawBatch) {
        values.push(
          uploadId,
          cached.datasetType,
          item.row.rowNumber,
          item.row.fingerprint,
          item.rawJsonStr,
          item.ingestionStatus,
          item.rejectionReason
        );
      }
      await conn.query(
        `INSERT INTO raw_imported_rows
         (upload_id, dataset_type, excel_row_number, row_fingerprint, raw_json, ingestion_status, rejection_reason)
         VALUES ${placeholders}`,
        values
      );
      processedRaw += rawBatch.length;
      const rawPct = evaluatedForDb.length > 0 ? 30 + Math.round((processedRaw / evaluatedForDb.length) * 25) : 55;
      params.onProgress?.(`Preserving raw rows (${processedRaw}/${evaluatedForDb.length})...`, rawPct);
      rawBatch = [];
      rawBatchBytes = 0;
    };

    for (const item of evaluatedForDb) {
      rawBatch.push(item);
      rawBatchBytes += item.rawJsonStr.length + 128;
      if (rawBatch.length >= 250 || rawBatchBytes >= 2 * 1024 * 1024) {
        await flushRawBatch();
      }
    }
    await flushRawBatch();

    // Retrieve exact raw_row_id mapping for this upload in a single query
    const [rawIdRows] = await conn.query<mysql.RowDataPacket[]>(
      'SELECT id, excel_row_number FROM raw_imported_rows WHERE upload_id = ?',
      [uploadId]
    );
    const rawRowIdByExcelRow = new Map<number, number>();
    for (const r of rawIdRows) {
      rawRowIdByExcelRow.set(Number(r.excel_row_number), Number(r.id));
    }

    // Batch insert data quality exceptions for rejected rows
    const rejectedItems = evaluatedForDb.filter((item) => item.ingestionStatus === 'REJECTED');
    for (const batch of chunkArray(rejectedItems, 200)) {
      const placeholders = batch
        .map(() => "(?, ?, ?, ?, ?, 'Import Validation Error', ?, 'Fix source Excel cell and re-upload.', 'OPEN')")
        .join(', ');
      const values: unknown[] = [];
      for (const item of batch) {
        values.push(
          uploadId,
          rawRowIdByExcelRow.get(item.row.rowNumber) ?? null,
          cached.datasetType,
          cached.filename,
          item.row.rowNumber,
          item.rejectionReason
        );
      }
      await conn.query(
        `INSERT INTO data_quality_exceptions
         (upload_id, raw_row_id, dataset_type, original_filename, excel_row_number,
          error_category, error_explanation, suggested_correction, resolution_status)
         VALUES ${placeholders}`,
        values
      );
    }

    // Batch upsert normalized records
    const importedItems = evaluatedForDb.filter((item) => item.ingestionStatus === 'IMPORTED');
    params.onProgress?.(`Upserting ${importedItems.length} normalized records...`, 60);

    if (cached.datasetType === 'AE_ALIGNMENT') {
      const trainerUpserts = new Map<string, unknown[]>();

      for (const batch of chunkArray(importedItems, 300)) {
        const placeholders = batch
          .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .join(', ');
        const values: unknown[] = [];

        for (const item of batch) {
          const n = item.row.normalized;
          const rawRowId = rawRowIdByExcelRow.get(item.row.rowNumber) ?? null;

          values.push(
            n.name, n.email, n.normalized_email, n.employee_code, n.role, n.state, n.centre_code,
            n.normalized_centre_code, n.reporting_manager, n.manager_employee_code, n.dotted_line_reporting,
            n.dotted_line_reporting_email, n.ae_email, n.normalized_ae_email, n.latest_grade, n.funder_name,
            n.date_of_joining, n.original_doj, n.emp_name_id, n.dbl_training_completed, n.focus_trainer,
            item.row.fingerprint, rawRowId, item.rawJsonStr, uploadId
          );

          if (n.normalized_email) {
            const trainerFp = buildRowFingerprint('AE_ALIGNMENT', [
              'TRAINER',
              String(n.normalized_email),
              String(n.normalized_centre_code || ''),
            ]);
            trainerUpserts.set(trainerFp, [
              n.name, n.email, n.normalized_email, n.employee_code, n.role, n.state, n.centre_code,
              n.normalized_centre_code, n.reporting_manager, n.manager_employee_code, n.dotted_line_reporting,
              n.dotted_line_reporting_email, n.ae_email, n.normalized_ae_email, n.latest_grade, n.funder_name,
              n.date_of_joining, n.original_doj, n.dbl_training_completed, n.focus_trainer,
              trainerFp, rawRowId, item.rawJsonStr, uploadId,
            ]);
          }
        }

        await conn.query(
          `INSERT INTO ae_members
           (name, email, normalized_email, employee_code, role, state, centre_code, normalized_centre_code,
            reporting_manager, manager_employee_code, dotted_line_reporting, dotted_line_reporting_email,
            ae_email, normalized_ae_email, latest_grade, funder_name, date_of_joining, original_doj,
            emp_name_id, dbl_training_completed, focus_trainer, source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
            name = VALUES(name), email = VALUES(email), normalized_email = VALUES(normalized_email),
            employee_code = VALUES(employee_code), role = VALUES(role), state = VALUES(state),
            centre_code = VALUES(centre_code), normalized_centre_code = VALUES(normalized_centre_code),
            reporting_manager = VALUES(reporting_manager), ae_email = VALUES(ae_email),
            normalized_ae_email = VALUES(normalized_ae_email), latest_grade = VALUES(latest_grade),
            funder_name = VALUES(funder_name), date_of_joining = VALUES(date_of_joining),
            dbl_training_completed = VALUES(dbl_training_completed), focus_trainer = VALUES(focus_trainer),
            raw_row_id = VALUES(raw_row_id), original_row_json = VALUES(original_row_json),
            upload_id = VALUES(upload_id), is_active = 1`,
          values
        );
      }

      if (trainerUpserts.size > 0) {
        const sortedTrainerRows = Array.from(trainerUpserts.keys())
          .sort()
          .map((fp) => trainerUpserts.get(fp)!);

        for (const batch of chunkArray(sortedTrainerRows, 300)) {
          const placeholders = batch
            .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AE_ALIGNMENT', ?, ?, ?, ?, 1)")
            .join(', ');
          const values: unknown[] = [];
          for (const rowParams of batch) {
            values.push(...rowParams);
          }

          await conn.query(
            `INSERT INTO trainers
             (name, email, normalized_email, employee_code, role, state, centre_code, normalized_centre_code,
              reporting_manager, manager_employee_code, dotted_line_reporting, dotted_line_reporting_email,
              ae_email, normalized_ae_email, latest_grade, funder_name, date_of_joining, original_doj,
              dbl_training_completed, focus_trainer, alignment_source, source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
             VALUES ${placeholders}
             ON DUPLICATE KEY UPDATE
              name = VALUES(name), employee_code = VALUES(employee_code), role = VALUES(role),
              state = VALUES(state), centre_code = VALUES(centre_code),
              normalized_centre_code = VALUES(normalized_centre_code),
              reporting_manager = VALUES(reporting_manager), ae_email = VALUES(ae_email),
              normalized_ae_email = VALUES(normalized_ae_email), latest_grade = VALUES(latest_grade),
              funder_name = VALUES(funder_name), date_of_joining = VALUES(date_of_joining),
              dbl_training_completed = VALUES(dbl_training_completed), focus_trainer = VALUES(focus_trainer),
              upload_id = VALUES(upload_id), is_active = 1`,
            values
          );
        }
      }
    } else if (cached.datasetType === 'SESSION_SCHEDULED') {
      for (const batch of chunkArray(importedItems, 150)) {
        const placeholders = batch
          .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .join(', ');
        const values: unknown[] = [];
        for (const item of batch) {
          const n = item.row.normalized;
          const rawRowId = rawRowIdByExcelRow.get(item.row.rowNumber) ?? null;
          values.push(
            n.slot_date, n.original_slot_date, n.trainer_email, n.normalized_trainer_email, n.batch_code,
            n.normalized_batch_code, n.centre_code, n.normalized_centre_code, n.program_name, n.g_meet_id,
            n.batch_status, n.actual_status, n.scheduled_start_time, n.actual_start_time, n.scheduled_end_time,
            n.actual_end_time, n.class_link, n.form_status, item.row.fingerprint, rawRowId, item.rawJsonStr, uploadId
          );
        }

        await conn.query(
          `INSERT INTO scheduled_sessions
           (slot_date, original_slot_date, trainer_email, normalized_trainer_email, batch_code,
            normalized_batch_code, centre_code, normalized_centre_code, program_name, g_meet_id,
            batch_status, actual_status, scheduled_start_time, actual_start_time, scheduled_end_time,
            actual_end_time, class_link, form_status, source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
            batch_status = VALUES(batch_status), actual_status = VALUES(actual_status),
            actual_start_time = VALUES(actual_start_time), actual_end_time = VALUES(actual_end_time),
            form_status = VALUES(form_status), class_link = VALUES(class_link),
            raw_row_id = VALUES(raw_row_id), original_row_json = VALUES(original_row_json),
            upload_id = VALUES(upload_id), is_active = 1`,
          values
        );
      }
    } else if (cached.datasetType === 'DBL_OBSERVATION') {
      for (const batch of chunkArray(importedItems, 100)) {
        const placeholders = batch
          .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .join(', ');
        const values: unknown[] = [];
        for (const item of batch) {
          const n = item.row.normalized;
          const rawRowId = rawRowIdByExcelRow.get(item.row.rowNumber) ?? null;
          values.push(
            n.observation_reference, n.conc_value, n.observer_email, n.normalized_observer_email,
            n.trainer_email, n.normalized_trainer_email, n.observation_date, n.original_observation_date,
            n.submission_date, n.original_submission_date, n.submission_time, n.module_name, n.topic,
            n.batch_code, n.normalized_batch_code, n.centre_code, n.normalized_centre_code,
            n.students_attending, n.observation_type, n.did_interact_with_students,
            n.students_present_interaction, n.students_actively_responded, n.remarks, n.overall_experience,
            n.total_target, n.total_na, n.final_target, n.total_achieved, n.total_achieved_percentage,
            n.facilitation_skills_percentage, n.independent_learning_percentage, n.discovery_learning_percentage,
            n.validation_application_percentage, n.subject_matter_expertise_percentage, n.interaction_percentage,
            item.row.fingerprint, rawRowId, item.rawJsonStr, uploadId
          );
        }

        await conn.query(
          `INSERT INTO dbl_observations
           (observation_reference, conc_value, observer_email, normalized_observer_email, trainer_email,
            normalized_trainer_email, observation_date, original_observation_date, submission_date,
            original_submission_date, submission_time, module_name, topic, batch_code, normalized_batch_code,
            centre_code, normalized_centre_code, students_attending, observation_type, did_interact_with_students,
            students_present_interaction, students_actively_responded, remarks, overall_experience,
            total_target, total_na, final_target, total_achieved, total_achieved_percentage,
            facilitation_skills_percentage, independent_learning_percentage, discovery_learning_percentage,
            validation_application_percentage, subject_matter_expertise_percentage, interaction_percentage,
            source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
            total_achieved = VALUES(total_achieved),
            total_achieved_percentage = VALUES(total_achieved_percentage),
            facilitation_skills_percentage = VALUES(facilitation_skills_percentage),
            independent_learning_percentage = VALUES(independent_learning_percentage),
            discovery_learning_percentage = VALUES(discovery_learning_percentage),
            validation_application_percentage = VALUES(validation_application_percentage),
            subject_matter_expertise_percentage = VALUES(subject_matter_expertise_percentage),
            interaction_percentage = VALUES(interaction_percentage),
            raw_row_id = VALUES(raw_row_id), original_row_json = VALUES(original_row_json),
            upload_id = VALUES(upload_id), is_active = 1`,
          values
        );
      }
    } else if (cached.datasetType === 'PILOT_BATCHES' || cached.datasetType === 'CONTROL_BATCHES') {
      const targetBatchTable = cached.datasetType === 'CONTROL_BATCHES' ? 'control_batches' : 'pilot_batches';
      for (const batch of chunkArray(importedItems, 300)) {
        const placeholders = batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)').join(', ');
        const values: unknown[] = [];
        for (const item of batch) {
          const n = item.row.normalized;
          const rawRowId = rawRowIdByExcelRow.get(item.row.rowNumber) ?? null;
          values.push(
            n.centre_code,
            n.normalized_centre_code,
            n.batch_code,
            n.normalized_batch_code,
            n.observing_ae,
            n.normalized_observing_ae,
            item.row.fingerprint,
            rawRowId,
            item.rawJsonStr,
            uploadId
          );
        }

        await conn.query(
          `INSERT INTO ${targetBatchTable}
           (centre_code, normalized_centre_code, batch_code, normalized_batch_code,
            observing_ae, normalized_observing_ae,
            source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
            centre_code = VALUES(centre_code),
            normalized_centre_code = VALUES(normalized_centre_code),
            batch_code = VALUES(batch_code),
            normalized_batch_code = VALUES(normalized_batch_code),
            observing_ae = VALUES(observing_ae),
            normalized_observing_ae = VALUES(normalized_observing_ae),
            raw_row_id = VALUES(raw_row_id),
            original_row_json = VALUES(original_row_json),
            upload_id = VALUES(upload_id),
            is_active = 1`,
          values
        );
      }
    } else if (cached.datasetType === 'AE_TRACKING') {
      for (const batch of chunkArray(importedItems, 100)) {
        const rowPlaceholders = `(${new Array(51).fill('?').join(', ')}, 1)`;
        const placeholders = batch.map(() => rowPlaceholders).join(', ');
        const values: unknown[] = [];

        for (const item of batch) {
          const n = item.row.normalized;
          const rawRowId = rawRowIdByExcelRow.get(item.row.rowNumber) ?? null;
          values.push(
            n.centre_code,
            n.normalized_centre_code,
            n.funder_name,
            n.program_name,
            n.assigned_trainers,
            n.assigned_ae,
            n.normalized_assigned_ae,
            n.rm_sh_zh,
            n.batch_code,
            n.normalized_batch_code,
            n.course_code,
            n.batch_start_date,
            n.original_batch_start_date,
            n.batch_initial_start_date,
            n.original_batch_initial_start_date,
            n.batch_initial_end_date,
            n.original_batch_initial_end_date,
            n.batch_end_date,
            n.original_batch_end_date,
            n.batch_actual_end_date,
            n.original_batch_actual_end_date,
            n.batch_status,
            n.batch_validation_status,
            n.student_code,
            n.enrollment_status,
            n.dropout_modified,
            n.email_verification_status,
            n.final_exam_marks,
            n.placement_type,
            n.joining_date,
            n.original_joining_date,
            n.exam_schedule_date,
            n.original_exam_schedule_date,
            n.ilt_completion_pct,
            n.ilt_completion_raw,
            n.ilt_as_on_joining_date,
            n.fm_class_completion_pct,
            n.fm_class_completion_raw,
            n.running_attendance_pct,
            n.running_attendance_raw,
            n.beneficiary_class_attendance_pct,
            n.beneficiary_class_attendance_raw,
            n.exception_incomplete_attendance,
            n.exception_incomplete_module,
            n.validation_status_student_wise,
            n.validation_done_by,
            n.special_case,
            item.row.fingerprint,
            rawRowId,
            item.rawJsonStr,
            uploadId
          );
        }

        await conn.query(
          `INSERT INTO ae_tracking_sheet
           (centre_code, normalized_centre_code, funder_name, program_name, assigned_trainers,
            assigned_ae, normalized_assigned_ae, rm_sh_zh, batch_code, normalized_batch_code, course_code,
            batch_start_date, original_batch_start_date, batch_initial_start_date, original_batch_initial_start_date,
            batch_initial_end_date, original_batch_initial_end_date, batch_end_date, original_batch_end_date,
            batch_actual_end_date, original_batch_actual_end_date, batch_status, batch_validation_status,
            student_code, enrollment_status, dropout_modified, email_verification_status, final_exam_marks,
            placement_type, joining_date, original_joining_date, exam_schedule_date, original_exam_schedule_date,
            ilt_completion_pct, ilt_completion_raw, ilt_as_on_joining_date,
            fm_class_completion_pct, fm_class_completion_raw, running_attendance_pct, running_attendance_raw,
            beneficiary_class_attendance_pct, beneficiary_class_attendance_raw,
            exception_incomplete_attendance, exception_incomplete_module, validation_status_student_wise,
            validation_done_by, special_case, source_fingerprint, raw_row_id, original_row_json, upload_id, is_active)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
            centre_code = VALUES(centre_code),
            normalized_centre_code = VALUES(normalized_centre_code),
            funder_name = VALUES(funder_name),
            program_name = VALUES(program_name),
            assigned_trainers = VALUES(assigned_trainers),
            assigned_ae = VALUES(assigned_ae),
            normalized_assigned_ae = VALUES(normalized_assigned_ae),
            rm_sh_zh = VALUES(rm_sh_zh),
            batch_code = VALUES(batch_code),
            normalized_batch_code = VALUES(normalized_batch_code),
            course_code = VALUES(course_code),
            batch_start_date = VALUES(batch_start_date),
            original_batch_start_date = VALUES(original_batch_start_date),
            batch_initial_start_date = VALUES(batch_initial_start_date),
            original_batch_initial_start_date = VALUES(original_batch_initial_start_date),
            batch_initial_end_date = VALUES(batch_initial_end_date),
            original_batch_initial_end_date = VALUES(original_batch_initial_end_date),
            batch_end_date = VALUES(batch_end_date),
            original_batch_end_date = VALUES(original_batch_end_date),
            batch_actual_end_date = VALUES(batch_actual_end_date),
            original_batch_actual_end_date = VALUES(original_batch_actual_end_date),
            batch_status = VALUES(batch_status),
            batch_validation_status = VALUES(batch_validation_status),
            student_code = VALUES(student_code),
            enrollment_status = VALUES(enrollment_status),
            dropout_modified = VALUES(dropout_modified),
            email_verification_status = VALUES(email_verification_status),
            final_exam_marks = VALUES(final_exam_marks),
            placement_type = VALUES(placement_type),
            joining_date = VALUES(joining_date),
            original_joining_date = VALUES(original_joining_date),
            exam_schedule_date = VALUES(exam_schedule_date),
            original_exam_schedule_date = VALUES(original_exam_schedule_date),
            ilt_completion_pct = VALUES(ilt_completion_pct),
            ilt_completion_raw = VALUES(ilt_completion_raw),
            ilt_as_on_joining_date = VALUES(ilt_as_on_joining_date),
            fm_class_completion_pct = VALUES(fm_class_completion_pct),
            fm_class_completion_raw = VALUES(fm_class_completion_raw),
            running_attendance_pct = VALUES(running_attendance_pct),
            running_attendance_raw = VALUES(running_attendance_raw),
            beneficiary_class_attendance_pct = VALUES(beneficiary_class_attendance_pct),
            beneficiary_class_attendance_raw = VALUES(beneficiary_class_attendance_raw),
            exception_incomplete_attendance = VALUES(exception_incomplete_attendance),
            exception_incomplete_module = VALUES(exception_incomplete_module),
            validation_status_student_wise = VALUES(validation_status_student_wise),
            validation_done_by = VALUES(validation_done_by),
            special_case = VALUES(special_case),
            raw_row_id = VALUES(raw_row_id),
            original_row_json = VALUES(original_row_json),
            upload_id = VALUES(upload_id),
            is_active = 1`,
          values
        );
      }
    }

    await conn.query(
      `UPDATE file_upload_history
       SET valid_rows = ?, imported_rows = ?, duplicate_rows = ?, rejected_rows = ?, status = 'COMPLETED'
       WHERE id = ?`,
      [importedCount, importedCount, duplicateCount, rejectedCount, uploadId]
    );

    await conn.query(
      `INSERT INTO import_logs (upload_id, log_level, stage, message, details_json)
       VALUES (?, 'INFO', 'DB_INSERT', ?, ?)`,
      [
        uploadId,
        `Import completed (${params.importMode}). Imported: ${importedCount}, Duplicates: ${duplicateCount}, Rejected: ${rejectedCount}.`,
        JSON.stringify({ importedCount, duplicateCount, rejectedCount }),
      ]
    );

    params.onProgress?.('Running matching engine across active records...', 82);
    await linkOrphanSessionsToTrainers(conn);
    const matchingSummary = await runMatchingEngine(
      { userId: params.user.id, userEmail: params.user.email },
      conn
    );
    params.onProgress?.('Committing MySQL transaction...', 96);

    await recordAuditLog(
      {
        userId: params.user.id,
        userEmail: params.user.email,
        userRole: params.user.role,
        action: 'EXCEL_IMPORT_CONFIRMED',
        entityType: 'file_upload_history',
        entityId: uploadId,
        details: {
          datasetType: cached.datasetType,
          importMode: params.importMode,
          filename: cached.filename,
          totalRows: cached.rows.length,
          importedCount,
          duplicateCount,
          rejectedCount,
          matchingSummary,
        },
        ipAddress: params.ipAddress ?? null,
      },
      conn
    );

    return {
      uploadId,
      uploadUuid,
      datasetType: cached.datasetType,
      importMode: params.importMode,
      filename: cached.filename,
      totalRows: cached.rows.length,
      importedRows: importedCount,
      duplicateRows: duplicateCount,
      rejectedRows: rejectedCount,
      status: 'COMPLETED',
      matchingSummary,
    };
      })
    );

    await deletePreviewFromCache(params.previewId);
    return result;
  } finally {
    inFlightPreviews.delete(params.previewId);
  }
}

export async function rollbackUploadById(params: {
  uploadId: number;
  user: AuthUser;
  ipAddress?: string | null;
}) {
  return withWriteLock('dbl_tracker_import_lock', () =>
    withTransaction(async (conn) => {
    const [rows] = await conn.query<mysql.RowDataPacket[]>(
      'SELECT id, dataset_type, original_filename, status FROM file_upload_history WHERE id = ? LIMIT 1',
      [params.uploadId]
    );
    const upload = rows[0];
    if (!upload) {
      throw new Error('Upload record not found.');
    }
    if (upload.status === 'ROLLED_BACK') {
      throw new Error('This upload has already been rolled back.');
    }

    const datasetType = upload.dataset_type as DatasetType;
    if (datasetType === 'DBL_OBSERVATION') {
      await conn.query('DELETE FROM dbl_observations WHERE upload_id = ?', [params.uploadId]);
    } else if (datasetType === 'SESSION_SCHEDULED') {
      await conn.query('DELETE FROM scheduled_sessions WHERE upload_id = ?', [params.uploadId]);
    } else if (datasetType === 'AE_ALIGNMENT') {
      await conn.query('DELETE FROM ae_members WHERE upload_id = ?', [params.uploadId]);
      await conn.query('DELETE FROM trainers WHERE upload_id = ?', [params.uploadId]);
    } else if (datasetType === 'PILOT_BATCHES') {
      await conn.query('DELETE FROM pilot_batches WHERE upload_id = ?', [params.uploadId]);
    } else if (datasetType === 'CONTROL_BATCHES') {
      await conn.query('DELETE FROM control_batches WHERE upload_id = ?', [params.uploadId]);
    } else if (datasetType === 'AE_TRACKING') {
      await conn.query('DELETE FROM ae_tracking_sheet WHERE upload_id = ?', [params.uploadId]);
    }

    await conn.query(
      `UPDATE file_upload_history
       SET status = 'ROLLED_BACK', rolled_back_at = NOW(), rolled_back_by_user_id = ?
       WHERE id = ?`,
      [params.user.id, params.uploadId]
    );

    await conn.query(
      `INSERT INTO import_logs (upload_id, log_level, stage, message)
       VALUES (?, 'WARN', 'ROLLBACK', ?)`,
      [params.uploadId, `Upload rolled back by ${params.user.email}.`]
    );

    const matchingSummary = await runMatchingEngine(
      { userId: params.user.id, userEmail: params.user.email },
      conn
    );

    await recordAuditLog(
      {
        userId: params.user.id,
        userEmail: params.user.email,
        userRole: params.user.role,
        action: 'EXCEL_IMPORT_ROLLED_BACK',
        entityType: 'file_upload_history',
        entityId: params.uploadId,
        details: {
          datasetType,
          filename: upload.original_filename,
          matchingSummary,
        },
        ipAddress: params.ipAddress ?? null,
      },
      conn
    );

      return { uploadId: params.uploadId, status: 'ROLLED_BACK', matchingSummary };
    })
  );
}
