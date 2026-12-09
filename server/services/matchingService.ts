import mysql, { type PoolConnection } from 'mysql2/promise';
import { withTransaction, withWriteLock, getPool } from '../db/pool.ts';
import {
  type DateOrderHint,
  inferDateOrderFromValues,
  normalizeAeEmail,
  normalizeCode,
  normalizeEmail,
  parseFlexibleDate,
  parseTimeToMinutes,
  resolveDateWithContext,
} from '../utils/normalize.ts';
import { recordAuditLog } from '../utils/auth.ts';

export type MatchingStatus =
  | 'Matched – Confirmed'
  | 'Matched – Partial'
  | 'Trainer Not Found'
  | 'AE Member Not Found'
  | 'Batch Code Mismatch'
  | 'Date Mismatch'
  | 'Session Not Found'
  | 'Multiple Session Matches'
  | 'Requires Manual Verification';

export interface MatchingRunResult {
  processedObservations: number;
  confirmed: number;
  partial: number;
  unmatched: number;
  exceptionsGenerated: number;
}

interface AeLookupRow {
  id: number;
  name: string | null;
  normalized_ae_email: string | null;
  normalized_email: string | null;
  state: string | null;
  normalized_centre_code: string | null;
}

interface TrainerLookupRow {
  id: number;
  name: string | null;
  normalized_email: string;
  state: string | null;
  normalized_centre_code: string | null;
}

interface SessionLookupRow {
  id: number;
  slot_date: string | null;
  normalized_trainer_email: string | null;
  trainer_id: number | null;
  normalized_batch_code: string | null;
  normalized_centre_code: string | null;
  scheduled_start_time: string | null;
  actual_start_time: string | null;
  scheduled_end_time: string | null;
  actual_end_time: string | null;
  actual_status: string | null;
  batch_status: string | null;
}

interface ObservationRow {
  id: number;
  upload_id: number | null;
  raw_row_id: number | null;
  normalized_observer_email: string | null;
  normalized_trainer_email: string | null;
  observation_date: string | null;
  submission_time: string | null;
  normalized_batch_code: string | null;
  normalized_centre_code: string | null;
  total_achieved_percentage: number | null;
}

function scoreSessionTimeMatch(obsTime: string | null, session: SessionLookupRow): { diffMinutes: number; withinWindow: boolean } {
  const obsMin = parseTimeToMinutes(obsTime);
  const startMin = parseTimeToMinutes(session.actual_start_time) ?? parseTimeToMinutes(session.scheduled_start_time);
  const endMin = parseTimeToMinutes(session.actual_end_time) ?? parseTimeToMinutes(session.scheduled_end_time);

  if (obsMin === null || startMin === null) {
    return { diffMinutes: 9999, withinWindow: true };
  }

  if (endMin !== null) {
    // Allow 30 min buffer around class window for submission
    if (obsMin >= startMin - 15 && obsMin <= endMin + 90) {
      return { diffMinutes: Math.abs(obsMin - startMin), withinWindow: true };
    }
    const dist = obsMin < startMin ? startMin - obsMin : obsMin - endMin;
    return { diffMinutes: dist, withinWindow: false };
  }

  const dist = Math.abs(obsMin - startMin);
  return { diffMinutes: dist, withinWindow: dist <= 180 };
}

async function computeStoredDateRepairs(executor: Pick<PoolConnection, 'query'>): Promise<{
  sessionUpdates: Array<{ id: number; isoDate: string }>;
  observationUpdates: Array<{ id: number; obsDate: string | null; subDate: string | null }>;
}> {
  const [sessRows] = await executor.query<mysql.RowDataPacket[]>(
    `SELECT id, upload_id, DATE_FORMAT(slot_date, '%Y-%m-%d') AS slot_date, original_slot_date
     FROM scheduled_sessions WHERE is_active = 1 AND original_slot_date IS NOT NULL`
  );
  const [obsRows] = await executor.query<mysql.RowDataPacket[]>(
    `SELECT id, upload_id,
            DATE_FORMAT(observation_date, '%Y-%m-%d') AS observation_date, original_observation_date,
            DATE_FORMAT(submission_date, '%Y-%m-%d') AS submission_date, original_submission_date
     FROM dbl_observations WHERE is_active = 1 AND (original_observation_date IS NOT NULL OR original_submission_date IS NOT NULL)`
  );

  const sessValuesByUpload = new Map<number, unknown[]>();
  for (const r of sessRows) {
    const uid = Number(r.upload_id || 0);
    if (!sessValuesByUpload.has(uid)) sessValuesByUpload.set(uid, []);
    sessValuesByUpload.get(uid)!.push(r.original_slot_date);
  }
  const sessOrderByUpload = new Map<number, DateOrderHint>();
  for (const [uid, vals] of sessValuesByUpload.entries()) {
    sessOrderByUpload.set(uid, inferDateOrderFromValues(vals));
  }

  const sessionUpdates: Array<{ id: number; isoDate: string }> = [];
  for (const r of sessRows) {
    const order = sessOrderByUpload.get(Number(r.upload_id || 0)) || 'DMY';
    const parsed = parseFlexibleDate(r.original_slot_date, { preferredOrder: order });
    if (parsed.valid && parsed.isoDate && parsed.isoDate !== (r.slot_date ? String(r.slot_date) : null)) {
      sessionUpdates.push({ id: Number(r.id), isoDate: parsed.isoDate });
    }
  }

  const obsValuesByUpload = new Map<number, unknown[]>();
  const subValuesByUpload = new Map<number, unknown[]>();
  for (const r of obsRows) {
    const uid = Number(r.upload_id || 0);
    if (r.original_observation_date) {
      if (!obsValuesByUpload.has(uid)) obsValuesByUpload.set(uid, []);
      obsValuesByUpload.get(uid)!.push(r.original_observation_date);
    }
    if (r.original_submission_date) {
      if (!subValuesByUpload.has(uid)) subValuesByUpload.set(uid, []);
      subValuesByUpload.get(uid)!.push(r.original_submission_date);
    }
  }
  const obsOrderByUpload = new Map<number, DateOrderHint>();
  for (const [uid, vals] of obsValuesByUpload.entries()) {
    obsOrderByUpload.set(uid, inferDateOrderFromValues(vals));
  }
  const subOrderByUpload = new Map<number, DateOrderHint>();
  for (const [uid, vals] of subValuesByUpload.entries()) {
    subOrderByUpload.set(uid, inferDateOrderFromValues(vals));
  }

  const observationUpdates: Array<{ id: number; obsDate: string | null; subDate: string | null }> = [];
  for (const r of obsRows) {
    const uid = Number(r.upload_id || 0);
    const subOrder = subOrderByUpload.get(uid) || 'DMY';
    const obsOrder = obsOrderByUpload.get(uid) || 'DMY';

    const currSub = r.submission_date ? String(r.submission_date) : null;
    const currObs = r.observation_date ? String(r.observation_date) : null;

    const parsedSub = r.original_submission_date
      ? parseFlexibleDate(r.original_submission_date, { preferredOrder: subOrder })
      : { isoDate: currSub, valid: true };
    const nextSub = parsedSub.valid && parsedSub.isoDate ? parsedSub.isoDate : currSub;

    const parsedObs = r.original_observation_date
      ? resolveDateWithContext(r.original_observation_date, obsOrder, nextSub)
      : { isoDate: currObs, valid: true };
    const nextObs = parsedObs.valid && parsedObs.isoDate ? parsedObs.isoDate : currObs;

    if (nextObs !== currObs || nextSub !== currSub) {
      observationUpdates.push({
        id: Number(r.id),
        obsDate: nextObs,
        subDate: nextSub,
      });
    }
  }

  return { sessionUpdates, observationUpdates };
}

async function applyStoredDateRepairs(conn: PoolConnection): Promise<number> {
  const { sessionUpdates, observationUpdates } = await computeStoredDateRepairs(conn);
  const chunk = <T,>(arr: T[], size: number): T[][] => {
    const res: T[][] = [];
    for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size));
    return res;
  };

  for (const batch of chunk(sessionUpdates, 200)) {
    const cases = batch.map(() => 'WHEN ? THEN ?').join(' ');
    const inList = batch.map(() => '?').join(', ');
    const params: unknown[] = [];
    for (const u of batch) params.push(u.id, u.isoDate);
    for (const u of batch) params.push(u.id);
    await conn.query(
      `UPDATE scheduled_sessions SET slot_date = CASE id ${cases} END WHERE id IN (${inList})`,
      params
    );
  }

  for (const batch of chunk(observationUpdates, 200)) {
    const obsCases = batch.map(() => 'WHEN ? THEN ?').join(' ');
    const subCases = batch.map(() => 'WHEN ? THEN ?').join(' ');
    const inList = batch.map(() => '?').join(', ');
    const params: unknown[] = [];
    for (const u of batch) params.push(u.id, u.obsDate);
    for (const u of batch) params.push(u.id, u.subDate);
    for (const u of batch) params.push(u.id);
    await conn.query(
      `UPDATE dbl_observations
       SET observation_date = CASE id ${obsCases} END,
           submission_date = CASE id ${subCases} END
       WHERE id IN (${inList})`,
      params
    );
  }

  return sessionUpdates.length + observationUpdates.length;
}

async function countPendingAeAliasRepairs(executor: Pick<PoolConnection, 'query'>): Promise<number> {
  const [rows] = await executor.query<mysql.RowDataPacket[]>(
    `SELECT
       (SELECT COUNT(*) FROM ae_members WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')
          OR LOWER(TRIM(COALESCE(ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')
          OR LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('ashok kumar yadav', 'ashok.yadav')) +
       (SELECT COUNT(*) FROM trainers WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')
          OR LOWER(TRIM(COALESCE(ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')
          OR LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('ashok kumar yadav', 'ashok.yadav')) +
       (SELECT COUNT(*) FROM dbl_observations WHERE LOWER(TRIM(COALESCE(normalized_observer_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')
          OR LOWER(TRIM(COALESCE(observer_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav', 'arnabredmi3sprime@gmail.com')) +
       (SELECT COUNT(*) FROM users WHERE LOWER(TRIM(COALESCE(name, ''))) IN ('ashok kumar yadav', 'ashok.yadav')) AS pending_count`
  );
  return Number(rows[0]?.pending_count || 0);
}

async function applyStoredAeEmailRepairs(conn: PoolConnection): Promise<number> {
  let changed = 0;

  const [ae1] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE ae_members
     SET ae_email = 'brahma@anudip.org',
         normalized_ae_email = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')
        OR LOWER(TRIM(COALESCE(ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += ae1.affectedRows;

  const [ae2] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE ae_members
     SET ae_email = 'arnab.roy@anudip.org',
         normalized_ae_email = 'arnab.roy@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) = 'arnabredmi3sprime@gmail.com'
        OR LOWER(TRIM(COALESCE(ae_email, ''))) = 'arnabredmi3sprime@gmail.com'`
  );
  changed += ae2.affectedRows;

  const [ae3] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE ae_members
     SET reporting_manager = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += ae3.affectedRows;

  const [tr1] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE trainers
     SET ae_email = 'brahma@anudip.org',
         normalized_ae_email = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')
        OR LOWER(TRIM(COALESCE(ae_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += tr1.affectedRows;

  const [tr2] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE trainers
     SET ae_email = 'arnab.roy@anudip.org',
         normalized_ae_email = 'arnab.roy@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) = 'arnabredmi3sprime@gmail.com'
        OR LOWER(TRIM(COALESCE(ae_email, ''))) = 'arnabredmi3sprime@gmail.com'`
  );
  changed += tr2.affectedRows;

  const [tr3] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE trainers
     SET reporting_manager = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += tr3.affectedRows;

  const [obs1] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE dbl_observations
     SET observer_email = 'brahma@anudip.org',
         normalized_observer_email = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_observer_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')
        OR LOWER(TRIM(COALESCE(observer_email, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += obs1.affectedRows;

  const [obs2] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE dbl_observations
     SET observer_email = 'arnab.roy@anudip.org',
         normalized_observer_email = 'arnab.roy@anudip.org'
     WHERE LOWER(TRIM(COALESCE(normalized_observer_email, ''))) = 'arnabredmi3sprime@gmail.com'
        OR LOWER(TRIM(COALESCE(observer_email, ''))) = 'arnabredmi3sprime@gmail.com'`
  );
  changed += obs2.affectedRows;

  const [usr1] = await conn.query<mysql.ResultSetHeader>(
    `UPDATE users
     SET name = 'brahma@anudip.org'
     WHERE LOWER(TRIM(COALESCE(name, ''))) IN ('ashok kumar yadav', 'ashok.yadav')`
  );
  changed += usr1.affectedRows;

  return changed;
}

export async function runMatchingEngine(
  options: { userId?: number | null; userEmail?: string | null; forceRematchManual?: boolean } = {},
  externalConn?: PoolConnection
): Promise<MatchingRunResult> {
  const execute = async (conn: PoolConnection): Promise<MatchingRunResult> => {
    await applyStoredDateRepairs(conn);
    const pendingAliases = await countPendingAeAliasRepairs(conn);
    if (pendingAliases > 0) {
      await applyStoredAeEmailRepairs(conn);
    }

    const [aeRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT id, name, normalized_ae_email, normalized_email, state, normalized_centre_code
       FROM ae_members WHERE is_active = 1`
    );
    const [trainerRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT id, name, normalized_email, state, normalized_centre_code
       FROM trainers WHERE is_active = 1`
    );
    const [sessionRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT id, DATE_FORMAT(slot_date, '%Y-%m-%d') AS slot_date, normalized_trainer_email, trainer_id,
              normalized_batch_code, normalized_centre_code, scheduled_start_time, actual_start_time,
              scheduled_end_time, actual_end_time, actual_status, batch_status
       FROM scheduled_sessions WHERE is_active = 1`
    );
    const [obsRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT o.id, o.upload_id, o.raw_row_id, o.normalized_observer_email, o.normalized_trainer_email,
              DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date, o.submission_time,
              o.normalized_batch_code, o.normalized_centre_code, o.total_achieved_percentage,
              m.match_method
       FROM dbl_observations o
       LEFT JOIN observation_session_matches m ON m.observation_id = o.id
       WHERE o.is_active = 1
       ORDER BY o.id ASC`
    );

    const aeByAeEmail = new Map<string, AeLookupRow>();
    const aeByTrainerEmail = new Map<string, AeLookupRow>();
    for (const r of aeRows as AeLookupRow[]) {
      if (r.normalized_ae_email && !aeByAeEmail.has(r.normalized_ae_email)) {
        aeByAeEmail.set(r.normalized_ae_email, r);
      }
      if (r.normalized_email && !aeByTrainerEmail.has(r.normalized_email)) {
        aeByTrainerEmail.set(r.normalized_email, r);
      }
    }

    const trainerByEmail = new Map<string, TrainerLookupRow>();
    for (const t of trainerRows as TrainerLookupRow[]) {
      if (t.normalized_email && !trainerByEmail.has(t.normalized_email)) {
        trainerByEmail.set(t.normalized_email, t);
      }
    }

    const sessionsByExactKey = new Map<string, SessionLookupRow[]>();
    const sessionsByTrainerDate = new Map<string, SessionLookupRow[]>();
    const sessionsByTrainerBatch = new Map<string, SessionLookupRow[]>();
    const sessionsByTrainer = new Map<string, SessionLookupRow[]>();

    for (const s of sessionRows as SessionLookupRow[]) {
      const te = s.normalized_trainer_email || '';
      const bc = s.normalized_batch_code || '';
      const dt = s.slot_date || '';
      if (te && bc && dt) {
        const k = `${te}|${bc}|${dt}`;
        if (!sessionsByExactKey.has(k)) sessionsByExactKey.set(k, []);
        sessionsByExactKey.get(k)!.push(s);
      }
      if (te && dt) {
        const k = `${te}|${dt}`;
        if (!sessionsByTrainerDate.has(k)) sessionsByTrainerDate.set(k, []);
        sessionsByTrainerDate.get(k)!.push(s);
      }
      if (te && bc) {
        const k = `${te}|${bc}`;
        if (!sessionsByTrainerBatch.has(k)) sessionsByTrainerBatch.set(k, []);
        sessionsByTrainerBatch.get(k)!.push(s);
      }
      if (te) {
        if (!sessionsByTrainer.has(te)) sessionsByTrainer.set(te, []);
        sessionsByTrainer.get(te)!.push(s);
      }
    }

    let processedObservations = 0;
    let confirmed = 0;
    let partial = 0;
    let unmatched = 0;
    let exceptionsGenerated = 0;

    // Clear auto-generated open exceptions for matching errors before regenerating cleanly
    await conn.query(
      `DELETE FROM data_quality_exceptions
       WHERE resolution_status = 'OPEN'
         AND error_category IN (
           'AE Member Not Found', 'Trainer Not Found', 'Batch Code Mismatch',
           'Date Mismatch', 'Session Not Found', 'Multiple Session Matches',
           'Centre Code Mismatch', 'Requires Manual Verification'
         )`
    );

    const obsUpdates: Array<{ id: number; aeMemberId: number | null; trainerId: number | null }> = [];
    const matchUpsertRows: unknown[][] = [];
    const exceptionInsertRows: unknown[][] = [];

    for (const row of obsRows as Array<ObservationRow & { match_method?: string | null }>) {
      if (row.match_method === 'MANUAL' && !options.forceRematchManual) {
        processedObservations++;
        continue;
      }

      processedObservations++;

      // Step 1: Identify AE Member
      const obsEmail = normalizeAeEmail(row.normalized_observer_email);
      const aeMatch = obsEmail ? aeByAeEmail.get(obsEmail) || null : null;

      // Step 2: Identify Trainer
      const trEmail = normalizeEmail(row.normalized_trainer_email);
      const trainerMatch = trEmail ? trainerByEmail.get(trEmail) || null : null;

      // Step 3: Match Scheduled Class
      const obsDate = row.observation_date || '';
      const batchCode = normalizeCode(row.normalized_batch_code) || '';
      const obsCentre = normalizeCode(row.normalized_centre_code);

      let matchedSession: SessionLookupRow | null = null;
      let matchingStatus: MatchingStatus = 'Requires Manual Verification';
      let confidence = 0;
      let candidateSessionIds: number[] = [];
      const matchNotes: string[] = [];
      let exceptionCategory: string | null = null;
      let exceptionExplanation: string | null = null;
      let suggestedCorrection: string | null = null;

      const exactKey = trEmail && batchCode && obsDate ? `${trEmail}|${batchCode}|${obsDate}` : '';
      const exactMatches = exactKey ? sessionsByExactKey.get(exactKey) || [] : [];

      if (exactMatches.length === 1) {
        matchedSession = exactMatches[0];
        const timeScore = scoreSessionTimeMatch(row.submission_time, matchedSession);
        const centreAligned =
          !obsCentre ||
          !matchedSession.normalized_centre_code ||
          obsCentre === matchedSession.normalized_centre_code;

        if (!aeMatch) {
          matchingStatus = 'AE Member Not Found';
          confidence = 65;
          exceptionCategory = 'AE Member Not Found';
          exceptionExplanation = `Observer email "${row.normalized_observer_email || 'blank'}" was not found in AE Alignment – PAN India.`;
          suggestedCorrection = 'Upload updated AE Alignment file containing this AE Email ID or assign AE Member manually.';
        } else if (!trainerMatch) {
          matchingStatus = 'Trainer Not Found';
          confidence = 70;
          exceptionCategory = 'Trainer Not Found';
          exceptionExplanation = `Trainer email "${row.normalized_trainer_email || 'blank'}" matched a scheduled session but is missing from AE Alignment trainers.`;
          suggestedCorrection = 'Add trainer alignment record or verify trainer email spelling.';
        } else if (!centreAligned || !timeScore.withinWindow) {
          matchingStatus = 'Matched – Partial';
          confidence = 82;
          if (!centreAligned) {
            matchNotes.push(`Centre mismatch: Obs=${obsCentre}, Session=${matchedSession.normalized_centre_code}`);
          }
          if (!timeScore.withinWindow) {
            matchNotes.push(`Submission time (${row.submission_time}) outside expected class window (${matchedSession.scheduled_start_time || matchedSession.actual_start_time}).`);
          }
        } else {
          matchingStatus = 'Matched – Confirmed';
          confidence = 100;
        }
      } else if (exactMatches.length > 1) {
        // Pick closest valid time match and flag ambiguous
        const scored = exactMatches
          .map((s) => ({ session: s, ...scoreSessionTimeMatch(row.submission_time, s) }))
          .sort((a, b) => a.diffMinutes - b.diffMinutes);
        matchedSession = scored[0].session;
        candidateSessionIds = exactMatches.map((s) => s.id);
        matchingStatus = 'Multiple Session Matches';
        confidence = 75;
        exceptionCategory = 'Multiple Session Matches';
        exceptionExplanation = `Found ${exactMatches.length} scheduled sessions matching trainer, batch "${batchCode}", and date ${obsDate}.`;
        suggestedCorrection = 'Review candidate sessions in Matching Verification and confirm the intended slot.';
      } else {
        // No exact match on (trainer, batch, date). Diagnose root cause deterministically!
        if (!aeMatch) {
          matchingStatus = 'AE Member Not Found';
          confidence = 20;
          exceptionCategory = 'AE Member Not Found';
          exceptionExplanation = `Observer email "${row.normalized_observer_email || 'blank'}" is not aligned in AE Alignment – PAN India.`;
          suggestedCorrection = 'Ensure AE Email ID is mapped in AE Alignment – PAN India.';
        } else if (!trainerMatch && !(trEmail && sessionsByTrainer.has(trEmail))) {
          matchingStatus = 'Trainer Not Found';
          confidence = 15;
          exceptionCategory = 'Trainer Not Found';
          exceptionExplanation = `Faculty email "${row.normalized_trainer_email || 'blank'}" was not found in Session Scheduled or AE Alignment.`;
          suggestedCorrection = 'Verify Faculty members email id against Session Scheduled and AE Alignment.';
        } else {
          const sameTrainerDate = trEmail && obsDate ? sessionsByTrainerDate.get(`${trEmail}|${obsDate}`) || [] : [];
          const sameTrainerBatch = trEmail && batchCode ? sessionsByTrainerBatch.get(`${trEmail}|${batchCode}`) || [] : [];

          if (sameTrainerDate.length > 0) {
            candidateSessionIds = sameTrainerDate.map((s) => s.id);
            matchedSession = sameTrainerDate[0];
            matchingStatus = 'Batch Code Mismatch';
            confidence = 60;
            const sessionBatches = sameTrainerDate.map((s) => s.normalized_batch_code).filter(Boolean).join(', ');
            exceptionCategory = 'Batch Code Mismatch';
            exceptionExplanation = `Trainer had scheduled session(s) on ${obsDate}, but batch code "${batchCode}" did not match scheduled batch(es): ${sessionBatches}.`;
            suggestedCorrection = `Verify CMIS Batch Code "${batchCode}" vs scheduled batch "${sessionBatches}".`;
          } else if (sameTrainerBatch.length > 0) {
            candidateSessionIds = sameTrainerBatch.map((s) => s.id);
            matchedSession = sameTrainerBatch[0];
            matchingStatus = 'Date Mismatch';
            confidence = 55;
            const slotDates = sameTrainerBatch.map((s) => s.slot_date).filter(Boolean).slice(0, 5).join(', ');
            exceptionCategory = 'Date Mismatch';
            exceptionExplanation = `Batch "${batchCode}" for trainer exists in Session Scheduled on other date(s) (${slotDates}), not on ${obsDate}.`;
            suggestedCorrection = `Confirm Observation Date (${obsDate}) against scheduled slot dates (${slotDates}).`;
          } else {
            matchingStatus = 'Session Not Found';
            confidence = 30;
            exceptionCategory = 'Session Not Found';
            exceptionExplanation = `No scheduled session found for trainer "${trEmail}", batch "${batchCode}", on date "${obsDate}".`;
            suggestedCorrection = 'Upload missing Session Scheduled data or verify batch/date/trainer values.';
          }
        }
      }

      if (matchingStatus === 'Matched – Confirmed') confirmed++;
      else if (matchingStatus === 'Matched – Partial') partial++;
      else unmatched++;

      obsUpdates.push({
        id: row.id,
        aeMemberId: aeMatch?.id ?? null,
        trainerId: trainerMatch?.id ?? null,
      });

      matchUpsertRows.push([
        row.id,
        aeMatch?.id ?? null,
        trainerMatch?.id ?? null,
        matchedSession?.id ?? null,
        matchingStatus,
        confidence,
        JSON.stringify({
          aeResolved: Boolean(aeMatch),
          trainerResolved: Boolean(trainerMatch),
          exactSessionCount: exactMatches.length,
          notes: matchNotes,
        }),
        candidateSessionIds.length > 0 ? JSON.stringify(candidateSessionIds) : null,
        matchNotes.length > 0 ? matchNotes.join(' | ') : null,
      ]);

      if (exceptionCategory && exceptionExplanation) {
        exceptionsGenerated++;
        exceptionInsertRows.push([
          row.id,
          matchedSession?.id ?? null,
          row.upload_id ?? null,
          row.raw_row_id ?? null,
          exceptionCategory,
          exceptionExplanation,
          suggestedCorrection,
        ]);
      }
    }

    const chunk = <T,>(arr: T[], size: number): T[][] => {
      const res: T[][] = [];
      for (let i = 0; i < arr.length; i += size) res.push(arr.slice(i, i + size));
      return res;
    };

    for (const batch of chunk(obsUpdates, 400)) {
      const aeCases = batch.map(() => 'WHEN ? THEN ?').join(' ');
      const trCases = batch.map(() => 'WHEN ? THEN ?').join(' ');
      const inList = batch.map(() => '?').join(', ');
      const params: unknown[] = [];
      for (const u of batch) params.push(u.id, u.aeMemberId);
      for (const u of batch) params.push(u.id, u.trainerId);
      for (const u of batch) params.push(u.id);

      await conn.query(
        `UPDATE dbl_observations
         SET observer_ae_member_id = CASE id ${aeCases} END,
             trainer_id = CASE id ${trCases} END
         WHERE id IN (${inList})`,
        params
      );
    }

    for (const batch of chunk(matchUpsertRows, 400)) {
      const placeholders = batch.map(() => "(?, ?, ?, ?, ?, ?, 'AUTO', ?, ?, ?)").join(', ');
      const values: unknown[] = [];
      for (const r of batch) values.push(...r);

      await conn.query(
        `INSERT INTO observation_session_matches
         (observation_id, ae_member_id, trainer_id, scheduled_session_id, matching_status,
          confidence_score, match_method, match_details_json, candidate_session_ids_json, notes)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
          ae_member_id = VALUES(ae_member_id),
          trainer_id = VALUES(trainer_id),
          scheduled_session_id = VALUES(scheduled_session_id),
          matching_status = VALUES(matching_status),
          confidence_score = VALUES(confidence_score),
          match_method = 'AUTO',
          match_details_json = VALUES(match_details_json),
          candidate_session_ids_json = VALUES(candidate_session_ids_json),
          notes = VALUES(notes)`,
        values
      );
    }

    for (const batch of chunk(exceptionInsertRows, 400)) {
      const placeholders = batch.map(() => "(?, ?, ?, ?, 'DBL_OBSERVATION', ?, ?, ?, 'OPEN')").join(', ');
      const values: unknown[] = [];
      for (const r of batch) values.push(...r);

      await conn.query(
        `INSERT INTO data_quality_exceptions
         (observation_id, scheduled_session_id, upload_id, raw_row_id, dataset_type,
          error_category, error_explanation, suggested_correction, resolution_status)
         VALUES ${placeholders}`,
        values
      );
    }

    await recordAuditLog(
      {
        userId: options.userId ?? null,
        userEmail: options.userEmail ?? null,
        action: 'MATCHING_ENGINE_RUN',
        entityType: 'observation_session_matches',
        details: {
          processedObservations,
          confirmed,
          partial,
          unmatched,
          exceptionsGenerated,
        },
      },
      conn
    );

    return {
      processedObservations,
      confirmed,
      partial,
      unmatched,
      exceptionsGenerated,
    };
  };

  if (externalConn) {
    return execute(externalConn);
  }
  return withWriteLock('dbl_tracker_import_lock', () => withTransaction(execute));
}

export async function applyManualMatchCorrection(params: {
  observationId: number;
  scheduledSessionId?: number | null;
  aeMemberId?: number | null;
  trainerId?: number | null;
  matchingStatus: MatchingStatus;
  notes?: string | null;
  userId: number;
  userEmail: string;
  userRole: string;
}): Promise<void> {
  await withWriteLock('dbl_tracker_import_lock', () =>
    withTransaction(async (conn) => {
    await conn.query(
      `UPDATE dbl_observations
       SET observer_ae_member_id = COALESCE(?, observer_ae_member_id),
           trainer_id = COALESCE(?, trainer_id)
       WHERE id = ?`,
      [params.aeMemberId ?? null, params.trainerId ?? null, params.observationId]
    );

    await conn.query(
      `INSERT INTO observation_session_matches
       (observation_id, ae_member_id, trainer_id, scheduled_session_id, matching_status,
        confidence_score, match_method, verified_by_user_id, verified_at, notes)
       VALUES (?, ?, ?, ?, ?, 100.00, 'MANUAL', ?, NOW(), ?)
       ON DUPLICATE KEY UPDATE
        ae_member_id = COALESCE(VALUES(ae_member_id), ae_member_id),
        trainer_id = COALESCE(VALUES(trainer_id), trainer_id),
        scheduled_session_id = VALUES(scheduled_session_id),
        matching_status = VALUES(matching_status),
        confidence_score = 100.00,
        match_method = 'MANUAL',
        verified_by_user_id = VALUES(verified_by_user_id),
        verified_at = NOW(),
        notes = VALUES(notes)`,
      [
        params.observationId,
        params.aeMemberId ?? null,
        params.trainerId ?? null,
        params.scheduledSessionId ?? null,
        params.matchingStatus,
        params.userId,
        params.notes ?? null,
      ]
    );

    if (params.matchingStatus === 'Matched – Confirmed' || params.matchingStatus === 'Matched – Partial') {
      await conn.query(
        `UPDATE data_quality_exceptions
         SET resolution_status = 'RESOLVED',
             resolved_by_user_id = ?,
             resolved_at = NOW(),
             resolution_notes = ?
         WHERE observation_id = ? AND resolution_status IN ('OPEN', 'IN_REVIEW')`,
        [params.userId, params.notes || 'Resolved via manual match correction.', params.observationId]
      );
    }

    await recordAuditLog(
      {
        userId: params.userId,
        userEmail: params.userEmail,
        userRole: params.userRole,
        action: 'MANUAL_MATCH_CORRECTION',
        entityType: 'dbl_observations',
        entityId: params.observationId,
        details: {
          scheduledSessionId: params.scheduledSessionId ?? null,
          aeMemberId: params.aeMemberId ?? null,
          trainerId: params.trainerId ?? null,
          matchingStatus: params.matchingStatus,
          notes: params.notes ?? null,
        },
      },
      conn
    );
    })
  );
}

export async function linkOrphanSessionsToTrainers(conn: PoolConnection): Promise<void> {
  await conn.query(
    `UPDATE scheduled_sessions s
     INNER JOIN trainers t ON t.normalized_email = s.normalized_trainer_email AND t.is_active = 1
     SET s.trainer_id = t.id
     WHERE s.is_active = 1 AND s.trainer_id IS NULL`
  );
}

export async function repairStoredDatesAndRematchIfNeeded(): Promise<void> {
  const pool = getPool();
  const [{ sessionUpdates, observationUpdates }, pendingAeAliases] = await Promise.all([
    computeStoredDateRepairs(pool),
    countPendingAeAliasRepairs(pool),
  ]);
  if (sessionUpdates.length === 0 && observationUpdates.length === 0 && pendingAeAliases === 0) {
    return;
  }
  console.log(
    `Normalizing ${sessionUpdates.length} scheduled session date(s), ${observationUpdates.length} observation date(s), and ${pendingAeAliases} AE email alias record(s), then re-running matching...`
  );
  await runMatchingEngine({ userEmail: 'system-data-normalizer' });
}
