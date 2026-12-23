import mysql from 'mysql2/promise';
import { ensureSchemaInitialized, getPool } from '../db/pool.ts';
import { type AuthUser } from '../utils/auth.ts';
import { cleanString, normalizeAeEmail, normalizeCode, normalizeEmail } from '../utils/normalize.ts';
import { type AeIdentityContext, type BatchCategory, loadAeIdentityContext } from './aeIdentityService.ts';

export interface AnalyticsFilters {
  startDate?: string | null;
  endDate?: string | null;
  month?: string | null; // 1..12 or YYYY-MM
  year?: string | null;
  state?: string | null;
  centreCode?: string | null;
  aeMember?: string | null; // email or name or id
  trainer?: string | null; // email or id
  batchCode?: string | null;
  programName?: string | null;
  observationType?: string | null;
  matchingStatus?: string | null;
}

export function parseFiltersFromQuery(q: Record<string, unknown>): AnalyticsFilters {
  return {
    startDate: cleanString(q.startDate),
    endDate: cleanString(q.endDate),
    month: cleanString(q.month),
    year: cleanString(q.year),
    state: cleanString(q.state),
    centreCode: cleanString(q.centreCode),
    aeMember: cleanString(q.aeMember),
    trainer: cleanString(q.trainer),
    batchCode: cleanString(q.batchCode),
    programName: cleanString(q.programName),
    observationType: cleanString(q.observationType),
    matchingStatus: cleanString(q.matchingStatus),
  };
}

function getAeKeysClause(
  columnSql: string,
  rawAe: string,
  aeCtx?: AeIdentityContext
): { sql: string; params: unknown[] } {
  const keys = aeCtx
    ? aeCtx.getAllKeysForAe(rawAe)
    : [normalizeAeEmail(rawAe) || rawAe.trim().toLowerCase()];
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));
  if (uniqueKeys.length === 0) {
    return { sql: '0 = 1', params: [] };
  }
  if (uniqueKeys.length === 1) {
    return { sql: `${columnSql} = ?`, params: [uniqueKeys[0]] };
  }
  return {
    sql: `${columnSql} IN (${uniqueKeys.map(() => '?').join(', ')})`,
    params: uniqueKeys,
  };
}

function buildObservationWhere(
  filters: AnalyticsFilters,
  user: AuthUser,
  aeCtx?: AeIdentityContext
): { whereSql: string; params: unknown[] } {
  const clauses: string[] = ['o.is_active = 1'];
  const params: unknown[] = [];

  if (user.role === 'AE_MEMBER') {
    const c = getAeKeysClause('o.normalized_observer_email', user.email, aeCtx);
    clauses.push(c.sql);
    params.push(...c.params);
  }

  if (filters.startDate) {
    clauses.push('o.observation_date >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    clauses.push('o.observation_date <= ?');
    params.push(filters.endDate);
  }
  if (filters.year) {
    clauses.push('YEAR(o.observation_date) = ?');
    params.push(Number(filters.year));
  }
  if (filters.month) {
    if (/^\d{4}-\d{2}$/.test(filters.month)) {
      clauses.push("DATE_FORMAT(o.observation_date, '%Y-%m') = ?");
      params.push(filters.month);
    } else {
      clauses.push('MONTH(o.observation_date) = ?');
      params.push(Number(filters.month));
    }
  }
  if (filters.state) {
    clauses.push('COALESCE(tr.state, ae.state) = ?');
    params.push(filters.state);
  }
  if (filters.centreCode) {
    clauses.push('COALESCE(o.normalized_centre_code, tr.normalized_centre_code, ae.normalized_centre_code) = ?');
    params.push(normalizeCode(filters.centreCode));
  }
  if (filters.aeMember) {
    if (/^\d+$/.test(filters.aeMember)) {
      clauses.push('o.observer_ae_member_id = ?');
      params.push(Number(filters.aeMember));
    } else {
      const c = getAeKeysClause('o.normalized_observer_email', filters.aeMember, aeCtx);
      clauses.push(c.sql);
      params.push(...c.params);
    }
  }
  if (filters.trainer) {
    if (/^\d+$/.test(filters.trainer)) {
      clauses.push('o.trainer_id = ?');
      params.push(Number(filters.trainer));
    } else {
      clauses.push('o.normalized_trainer_email = ?');
      params.push(normalizeEmail(filters.trainer));
    }
  }
  if (filters.batchCode) {
    clauses.push('o.normalized_batch_code LIKE ?');
    params.push(`%${normalizeCode(filters.batchCode)}%`);
  }
  if (filters.programName) {
    clauses.push('ss.program_name = ?');
    params.push(filters.programName);
  }
  if (filters.observationType) {
    clauses.push('o.observation_type = ?');
    params.push(filters.observationType);
  }
  if (filters.matchingStatus) {
    clauses.push("COALESCE(m.matching_status, 'Requires Manual Verification') = ?");
    params.push(filters.matchingStatus);
  }

  return { whereSql: clauses.join(' AND '), params };
}

function buildSessionWhere(
  filters: AnalyticsFilters,
  aeCtx?: AeIdentityContext
): { whereSql: string; params: unknown[] } {
  const clauses: string[] = ['s.is_active = 1'];
  const params: unknown[] = [];

  if (filters.startDate) {
    clauses.push('s.slot_date >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    clauses.push('s.slot_date <= ?');
    params.push(filters.endDate);
  }
  if (filters.year) {
    clauses.push('YEAR(s.slot_date) = ?');
    params.push(Number(filters.year));
  }
  if (filters.month) {
    if (/^\d{4}-\d{2}$/.test(filters.month)) {
      clauses.push("DATE_FORMAT(s.slot_date, '%Y-%m') = ?");
      params.push(filters.month);
    } else {
      clauses.push('MONTH(s.slot_date) = ?');
      params.push(Number(filters.month));
    }
  }
  if (filters.state) {
    clauses.push('tr.state = ?');
    params.push(filters.state);
  }
  if (filters.centreCode) {
    clauses.push('s.normalized_centre_code = ?');
    params.push(normalizeCode(filters.centreCode));
  }
  if (filters.aeMember && !/^\d+$/.test(filters.aeMember)) {
    const aeSummary = aeCtx?.getAeBatchSummary(filters.aeMember);
    const aeBatchCodes = Array.from(
      new Set([...(aeSummary?.pilotBatchCodes || []), ...(aeSummary?.controlBatchCodes || [])])
    );
    const aeClause = getAeKeysClause('tr.normalized_ae_email', filters.aeMember, aeCtx);
    if (aeBatchCodes.length > 0) {
      const batchPlaceholders = aeBatchCodes.map(() => '?').join(', ');
      clauses.push(`(${aeClause.sql} OR s.normalized_batch_code IN (${batchPlaceholders}))`);
      params.push(...aeClause.params, ...aeBatchCodes);
    } else {
      clauses.push(aeClause.sql);
      params.push(...aeClause.params);
    }
  }
  if (filters.trainer) {
    if (/^\d+$/.test(filters.trainer)) {
      clauses.push('s.trainer_id = ?');
      params.push(Number(filters.trainer));
    } else {
      clauses.push('s.normalized_trainer_email = ?');
      params.push(normalizeEmail(filters.trainer));
    }
  }
  if (filters.batchCode) {
    clauses.push('s.normalized_batch_code LIKE ?');
    params.push(`%${normalizeCode(filters.batchCode)}%`);
  }
  if (filters.programName) {
    clauses.push('s.program_name = ?');
    params.push(filters.programName);
  }

  return { whereSql: clauses.join(' AND '), params };
}

const OBS_JOINS = `
  LEFT JOIN observation_session_matches m ON m.observation_id = o.id
  LEFT JOIN ae_members ae ON ae.id = COALESCE(m.ae_member_id, o.observer_ae_member_id)
  LEFT JOIN trainers tr ON tr.id = COALESCE(m.trainer_id, o.trainer_id)
  LEFT JOIN scheduled_sessions ss ON ss.id = m.scheduled_session_id
`;

const ELIGIBLE_CONDUCTED_SQL = `(
  LOWER(COALESCE(s.actual_status, '')) NOT IN ('cancelled', 'canceled', 'not conducted', 'not held', 'holiday', 'postponed', 'rescheduled', 'no show', 'absent')
  AND (
    LOWER(COALESCE(s.actual_status, '')) IN ('conducted', 'completed', 'done', 'held', 'taken', 'present', 'active')
    OR s.actual_start_time IS NOT NULL
    OR COALESCE(s.actual_status, '') = ''
  )
)`;

export async function getFilterOptions() {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);

  const [states] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT state FROM (
       SELECT state FROM ae_members WHERE is_active = 1 AND state IS NOT NULL AND state <> ''
       UNION
       SELECT state FROM trainers WHERE is_active = 1 AND state IS NOT NULL AND state <> ''
     ) t ORDER BY state`
  );
  const [centres] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT centre_code FROM (
       SELECT normalized_centre_code AS centre_code FROM dbl_observations WHERE is_active = 1 AND normalized_centre_code IS NOT NULL
       UNION
       SELECT normalized_centre_code AS centre_code FROM scheduled_sessions WHERE is_active = 1 AND normalized_centre_code IS NOT NULL
       UNION
       SELECT normalized_centre_code AS centre_code FROM ae_members WHERE is_active = 1 AND normalized_centre_code IS NOT NULL
       UNION
       SELECT normalized_centre_code AS centre_code FROM pilot_batches WHERE is_active = 1 AND normalized_centre_code IS NOT NULL
       UNION
       SELECT normalized_centre_code AS centre_code FROM control_batches WHERE is_active = 1 AND normalized_centre_code IS NOT NULL
     ) c ORDER BY centre_code`
  );
  const [trainerList] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT normalized_email AS email, MAX(name) AS name
     FROM trainers WHERE is_active = 1 AND normalized_email IS NOT NULL
     GROUP BY normalized_email ORDER BY MAX(name), normalized_email`
  );
  const [programs] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT program_name FROM scheduled_sessions
     WHERE is_active = 1 AND program_name IS NOT NULL AND program_name <> ''
     ORDER BY program_name`
  );
  const [obsTypes] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT observation_type FROM dbl_observations
     WHERE is_active = 1 AND observation_type IS NOT NULL AND observation_type <> ''
     ORDER BY observation_type`
  );

  const aeMembers = aeCtx.listAllAeIdentities().map((ae) => ({
    email: ae.aeKey,
    name: ae.aeName,
    manager: null,
  }));

  return {
    states: states.map((r) => String(r.state)),
    centres: centres.map((r) => String(r.centre_code)),
    aeMembers,
    trainers: trainerList.map((r) => ({ email: String(r.email), name: r.name ? String(r.name) : String(r.email) })),
    programs: programs.map((r) => String(r.program_name)),
    observationTypes: obsTypes.map((r) => String(r.observation_type)),
  };
}

export async function getDashboardSummary(filters: AnalyticsFilters, user: AuthUser) {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const isAeMemberUser = user.role === 'AE_MEMBER';
  const effectiveFilters: AnalyticsFilters =
    isAeMemberUser && !filters.aeMember ? { ...filters, aeMember: user.email } : filters;
  const { whereSql, params } = buildObservationWhere(effectiveFilters, user, aeCtx);
  const { whereSql: sessWhere, params: sessParams } = buildSessionWhere(effectiveFilters, aeCtx);

  const [kpiRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COUNT(*) AS total_observations,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched_observations,
       SUM(CASE WHEN COALESCE(m.matching_status, 'Requires Manual Verification') NOT IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS unmatched_observations,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers_observed,
       COUNT(DISTINCT o.normalized_observer_email) AS active_ae_observers,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_dbl_percentage
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}`,
    params
  );

  const totalAeMembersCount = isAeMemberUser ? 1 : aeCtx.listAllAeIdentities().length;

  let totalTrainersCount = 0;
  if (isAeMemberUser) {
    const trAeClause = getAeKeysClause('normalized_ae_email', user.email, aeCtx);
    const [trainerTotalRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(DISTINCT normalized_email) AS total_trainers
       FROM (
         SELECT normalized_email FROM trainers
         WHERE is_active = 1 AND normalized_email IS NOT NULL AND ${trAeClause.sql}
         UNION
         SELECT normalized_email FROM ae_members
         WHERE is_active = 1 AND normalized_email IS NOT NULL AND ${trAeClause.sql}
         UNION
         SELECT o.normalized_trainer_email AS normalized_email
         FROM dbl_observations o
         ${OBS_JOINS}
         WHERE ${whereSql} AND o.normalized_trainer_email IS NOT NULL
       ) ae_tr`,
      [...trAeClause.params, ...trAeClause.params, ...params]
    );
    totalTrainersCount = Number(trainerTotalRows[0]?.total_trainers || 0);
  } else {
    const [trainerTotalRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(DISTINCT normalized_email) AS total_trainers
       FROM trainers WHERE is_active = 1 AND normalized_email IS NOT NULL`
    );
    totalTrainersCount = Number(trainerTotalRows[0]?.total_trainers || 0);
  }

  const [sessionStatsRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COUNT(*) AS total_scheduled_classes,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS eligible_conducted_classes,
       COUNT(DISTINCT CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} AND m.id IS NOT NULL THEN s.id END) AS unique_observed_sessions
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     LEFT JOIN observation_session_matches m
       ON m.scheduled_session_id = s.id AND m.matching_status IN ('Matched – Confirmed', 'Matched – Partial')
     WHERE ${sessWhere}`,
    sessParams
  );

  const [aeChartRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       o.normalized_observer_email AS ae_label,
       COUNT(*) AS observation_count,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched_count,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_observer_email
     ORDER BY observation_count DESC
     LIMIT 20`,
    params
  );

  const [trainerChartRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), o.normalized_trainer_email) AS trainer_name,
       COUNT(*) AS observation_count,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_score_pct
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_trainer_email
     ORDER BY observation_count DESC
     LIMIT 20`,
    params
  );

  const [monthlyRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       DATE_FORMAT(o.observation_date, '%Y-%m') AS month_key,
       DATE_FORMAT(o.observation_date, '%b %Y') AS month_label,
       COUNT(*) AS observations,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.observation_date IS NOT NULL
     GROUP BY DATE_FORMAT(o.observation_date, '%Y-%m'), DATE_FORMAT(o.observation_date, '%b %Y')
     ORDER BY month_key ASC`,
    params
  );

  const [centreRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(o.normalized_centre_code, tr.normalized_centre_code, 'UNASSIGNED') AS centre_code,
       COUNT(*) AS observations,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_score_pct
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY COALESCE(o.normalized_centre_code, tr.normalized_centre_code, 'UNASSIGNED')
     ORDER BY observations DESC
     LIMIT 15`,
    params
  );

  const [stateRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(tr.state, ae.state, 'Unmapped State') AS state,
       COUNT(*) AS observations,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY COALESCE(tr.state, ae.state, 'Unmapped State')
     ORDER BY observations DESC`,
    params
  );

  const [statusRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(m.matching_status, 'Requires Manual Verification') AS status,
       COUNT(*) AS count
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY COALESCE(m.matching_status, 'Requires Manual Verification')
     ORDER BY count DESC`,
    params
  );

  const kpi = kpiRows[0] || {};
  const sess = sessionStatsRows[0] || {};
  const eligible = Number(sess.eligible_conducted_classes || 0);
  const uniqueObserved = Number(sess.unique_observed_sessions || 0);
  const coveragePct = eligible > 0 ? Number(((uniqueObserved / eligible) * 100).toFixed(2)) : 0;

  const aeChartMerged = new Map<
    string,
    { aeEmail: string; label: string; observations: number; matched: number; trainerSet: number }
  >();
  for (const r of aeChartRows) {
    const rawEmail = String(r.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawEmail) || rawEmail;
    const label = aeCtx.getAeDisplayName(aeKey) || aeKey;
    const existing = aeChartMerged.get(aeKey);
    if (existing) {
      existing.observations += Number(r.observation_count || 0);
      existing.matched += Number(r.matched_count || 0);
      existing.trainerSet = Math.max(existing.trainerSet, Number(r.unique_trainers || 0));
    } else {
      aeChartMerged.set(aeKey, {
        aeEmail: aeKey,
        label,
        observations: Number(r.observation_count || 0),
        matched: Number(r.matched_count || 0),
        trainerSet: Number(r.unique_trainers || 0),
      });
    }
  }

  let aeMemberDashboard: {
    aeEmail: string;
    aeName: string;
    dblObservations: number;
    otherObservations: number;
    totalObservations: number;
    pilotObservations: number;
    controlObservations: number;
    pilotBatchesCount: number;
    controlBatchesCount: number;
    nonPilotBatchesCount: number;
  } | null = null;

  if (isAeMemberUser) {
    const aeKey = aeCtx.resolveAeKey(user.email) || normalizeAeEmail(user.email) || user.email.trim().toLowerCase();
    const aeSummary = aeCtx.getAeBatchSummary(aeKey);
    const totalObsForAe = Number(kpi.total_observations || 0);

    const [aeObsBatchRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         o.normalized_batch_code AS batch_code,
         o.normalized_centre_code AS centre_code,
         COUNT(*) AS obs_count
       FROM dbl_observations o
       ${OBS_JOINS}
       WHERE ${whereSql}
       GROUP BY o.normalized_batch_code, o.normalized_centre_code`,
      params
    );

    let pilotObservations = 0;
    let controlObservations = 0;
    for (const row of aeObsBatchRows) {
      const cnt = Number(row.obs_count || 0);
      const tag = aeCtx.getBatchTag(
        row.batch_code ? String(row.batch_code) : null,
        row.centre_code ? String(row.centre_code) : null
      );
      if (tag?.isPilot) pilotObservations += cnt;
      if (tag?.isControl) controlObservations += cnt;
    }

    const dblObservations = pilotObservations + controlObservations;
    const otherObservations = Math.max(0, totalObsForAe - dblObservations);

    const trAeClause = getAeKeysClause('tr.normalized_ae_email', user.email, aeCtx);
    const amAeClause = getAeKeysClause('normalized_ae_email', user.email, aeCtx);
    const sessDateClauses: string[] = [];
    const sessDateParams: unknown[] = [];
    if (effectiveFilters.startDate) {
      sessDateClauses.push('s.slot_date >= ?');
      sessDateParams.push(effectiveFilters.startDate);
    }
    if (effectiveFilters.endDate) {
      sessDateClauses.push('s.slot_date <= ?');
      sessDateParams.push(effectiveFilters.endDate);
    }
    const sessDateSql = sessDateClauses.length > 0 ? `AND ${sessDateClauses.join(' AND ')}` : '';
    const [aeSessBatchRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT
         s.normalized_batch_code AS batch_code,
         s.normalized_centre_code AS centre_code
       FROM scheduled_sessions s
       LEFT JOIN trainers tr ON tr.id = s.trainer_id
       WHERE s.is_active = 1
         AND s.normalized_batch_code IS NOT NULL
         ${sessDateSql}
         AND (
           ${trAeClause.sql}
           OR s.normalized_trainer_email IN (
             SELECT DISTINCT normalized_email
             FROM ae_members
             WHERE is_active = 1 AND normalized_email IS NOT NULL AND ${amAeClause.sql}
           )
         )`,
      [...sessDateParams, ...trAeClause.params, ...amAeClause.params]
    );

    const aePilotSet = new Set(aeSummary?.pilotBatchCodes || []);
    const aeControlSet = new Set(aeSummary?.controlBatchCodes || []);
    const nonPilotBatchSet = new Set<string>();

    for (const row of [...aeObsBatchRows, ...aeSessBatchRows]) {
      const normBatch = normalizeCode(row.batch_code);
      if (!normBatch) continue;
      if (aePilotSet.has(normBatch) || aeControlSet.has(normBatch)) continue;
      const tag = aeCtx.getBatchTag(normBatch, row.centre_code ? String(row.centre_code) : null);
      if (tag && (tag.isPilot || tag.isControl)) continue;
      const isGlobalPilot = aeCtx.pilotBatches.some((pb) => normalizeCode(pb.normalizedBatchCode) === normBatch);
      const isGlobalControl = aeCtx.controlBatches.some((cb) => normalizeCode(cb.normalizedBatchCode) === normBatch);
      if (isGlobalPilot || isGlobalControl) continue;
      nonPilotBatchSet.add(normBatch);
    }

    aeMemberDashboard = {
      aeEmail: aeKey,
      aeName: aeCtx.getAeDisplayName(aeKey) || user.name,
      dblObservations,
      otherObservations,
      totalObservations: totalObsForAe,
      pilotObservations,
      controlObservations,
      pilotBatchesCount: aeSummary?.pilotBatchesCount ?? 0,
      controlBatchesCount: aeSummary?.controlBatchesCount ?? 0,
      nonPilotBatchesCount: nonPilotBatchSet.size,
    };
  }

  // Compute portal-wide Pilot, Control, and Other Batch counts respecting current filters
  const [dashBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT
       o.normalized_batch_code AS batch_code,
       o.normalized_centre_code AS centre_code
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.normalized_batch_code IS NOT NULL
     UNION
     SELECT DISTINCT
       s.normalized_batch_code AS batch_code,
       s.normalized_centre_code AS centre_code
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     WHERE ${sessWhere} AND s.normalized_batch_code IS NOT NULL`,
    [...params, ...sessParams]
  );

  const dashPilotSet = new Set<string>();
  const dashControlSet = new Set<string>();
  const dashOtherSet = new Set<string>();

  if (!isAeMemberUser) {
    for (const pb of aeCtx.pilotBatches) {
      const norm = normalizeCode(pb.normalizedBatchCode);
      if (norm) dashPilotSet.add(norm);
    }
    for (const cb of aeCtx.controlBatches) {
      const norm = normalizeCode(cb.normalizedBatchCode);
      if (norm) dashControlSet.add(norm);
    }
  } else if (aeMemberDashboard) {
    const aeSummary = aeCtx.getAeBatchSummary(aeMemberDashboard.aeEmail);
    for (const b of aeSummary?.pilotBatchCodes || []) {
      const norm = normalizeCode(b);
      if (norm) dashPilotSet.add(norm);
    }
    for (const b of aeSummary?.controlBatchCodes || []) {
      const norm = normalizeCode(b);
      if (norm) dashControlSet.add(norm);
    }
  }

  for (const r of dashBatchRows) {
    const batchCode = r.batch_code ? String(r.batch_code) : null;
    const centreCode = r.centre_code ? String(r.centre_code) : null;
    const normBatch = normalizeCode(batchCode);
    if (!normBatch) continue;
    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    if (tag?.isPilot) {
      dashPilotSet.add(normBatch);
    } else if (tag?.isControl) {
      dashControlSet.add(normBatch);
    } else {
      const isGlobalPilot = aeCtx.pilotBatches.some((pb) => normalizeCode(pb.normalizedBatchCode) === normBatch);
      const isGlobalControl = aeCtx.controlBatches.some((cb) => normalizeCode(cb.normalizedBatchCode) === normBatch);
      if (isGlobalPilot) {
        dashPilotSet.add(normBatch);
      } else if (isGlobalControl) {
        dashControlSet.add(normBatch);
      } else {
        dashOtherSet.add(normBatch);
      }
    }
  }
  for (const b of dashPilotSet) dashOtherSet.delete(b);
  for (const b of dashControlSet) dashOtherSet.delete(b);

  return {
    kpis: {
      totalObservations: Number(kpi.total_observations || 0),
      totalAeMembers: totalAeMembersCount,
      totalTrainers: totalTrainersCount,
      totalScheduledClasses: Number(sess.total_scheduled_classes || 0),
      matchedObservations: Number(kpi.matched_observations || 0),
      unmatchedObservations: Number(kpi.unmatched_observations || 0),
      uniqueTrainersObserved: Number(kpi.unique_trainers_observed || 0),
      aeMembersConductedObservations: aeChartMerged.size || Number(kpi.active_ae_observers || 0),
      avgDblPercentage: kpi.avg_dbl_percentage !== null ? Number(kpi.avg_dbl_percentage) : null,
      eligibleConductedClasses: eligible,
      uniqueObservedSessions: uniqueObserved,
      observationCoveragePercentage: coveragePct,
      pilotBatchesCount: dashPilotSet.size,
      controlBatchesCount: dashControlSet.size,
      otherBatchesCount: dashOtherSet.size,
    },
    aeMemberDashboard,
    charts: {
      aeMemberObservations: Array.from(aeChartMerged.values())
        .sort((a, b) => b.observations - a.observations)
        .slice(0, 20)
        .map((item) => ({
          aeEmail: item.aeEmail,
          label: item.label,
          observations: item.observations,
          matched: item.matched,
          uniqueTrainers: item.trainerSet,
        })),
      trainerObservations: trainerChartRows.map((r) => ({
        trainerEmail: String(r.trainer_email),
        trainerName: String(r.trainer_name),
        observations: Number(r.observation_count),
        avgScorePct: r.avg_score_pct !== null ? Number(r.avg_score_pct) : null,
      })),
      monthlyTrend: monthlyRows.map((r) => ({
        monthKey: String(r.month_key),
        monthLabel: String(r.month_label),
        observations: Number(r.observations),
        matched: Number(r.matched),
        uniqueTrainers: Number(r.unique_trainers),
      })),
      centreAnalysis: centreRows.map((r) => ({
        centreCode: String(r.centre_code),
        observations: Number(r.observations),
        matched: Number(r.matched),
        avgScorePct: r.avg_score_pct !== null ? Number(r.avg_score_pct) : null,
      })),
      stateAnalysis: stateRows.map((r) => ({
        state: String(r.state),
        observations: Number(r.observations),
        matched: Number(r.matched),
        uniqueTrainers: Number(r.unique_trainers),
      })),
      matchingStatusDistribution: statusRows.map((r) => ({
        status: String(r.status),
        count: Number(r.count),
      })),
      scheduledCoverage: [
        { name: 'Observed Sessions (Unique)', count: uniqueObserved },
        { name: 'Unobserved Eligible Sessions', count: Math.max(0, eligible - uniqueObserved) },
        { name: 'Not Conducted / Other', count: Math.max(0, Number(sess.total_scheduled_classes || 0) - eligible) },
      ],
    },
  };
}

export async function getAeMemberAnalytics(
  filters: AnalyticsFilters,
  user: AuthUser,
  providedAeCtx?: AeIdentityContext
) {
  const pool = getPool();
  const aeCtx = providedAeCtx || (await loadAeIdentityContext(pool));
  const { whereSql, params } = buildObservationWhere(filters, user, aeCtx);

  const [summaryRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       MAX(ae.manager_employee_code) AS employee_code,
       MAX(ae.role) AS role,
       MAX(ae.state) AS state,
       MAX(ae.centre_code) AS centre_code,
       MAX(ae.reporting_manager) AS reporting_manager,
       COUNT(*) AS total_observations,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers_observed,
       COUNT(DISTINCT o.normalized_batch_code) AS unique_batches_observed,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched_observations,
       SUM(CASE WHEN COALESCE(m.matching_status, 'Requires Manual Verification') NOT IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS unmatched_observations,
       DATE_FORMAT(MAX(o.observation_date), '%Y-%m-%d') AS latest_observation_date,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_achieved_pct
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_observer_email
     ORDER BY total_observations DESC`,
    params
  );

  const [obsBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       o.normalized_batch_code AS batch_code,
       o.normalized_centre_code AS centre_code,
       COUNT(*) AS obs_count
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_observer_email, o.normalized_batch_code, o.normalized_centre_code`,
    params
  );

  const [breakdownRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       o.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), o.normalized_trainer_email) AS trainer_name,
       COALESCE(MAX(tr.centre_code), MAX(o.centre_code), 'N/A') AS centre_code,
       COUNT(*) AS observations,
       SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched_sessions,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_score_pct
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_observer_email, o.normalized_trainer_email
     ORDER BY o.normalized_observer_email, observations DESC`,
    params
  );

  const [monthlyRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       DATE_FORMAT(o.observation_date, '%Y-%m') AS month_key,
       COUNT(*) AS observations
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.observation_date IS NOT NULL
     GROUP BY o.normalized_observer_email, DATE_FORMAT(o.observation_date, '%Y-%m')
     ORDER BY month_key ASC`,
    params
  );

  const pilotControlObsByAe = new Map<string, { pilot: number; control: number; batches: Set<string> }>();
  for (const row of obsBatchRows) {
    const rawAe = String(row.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawAe) || rawAe;
    const tag = aeCtx.getBatchTag(
      row.batch_code ? String(row.batch_code) : null,
      row.centre_code ? String(row.centre_code) : null
    );
    if (!pilotControlObsByAe.has(aeKey)) {
      pilotControlObsByAe.set(aeKey, { pilot: 0, control: 0, batches: new Set() });
    }
    const bucket = pilotControlObsByAe.get(aeKey)!;
    if (row.batch_code) bucket.batches.add(String(row.batch_code));
    const cnt = Number(row.obs_count || 0);
    if (tag?.isPilot) bucket.pilot += cnt;
    if (tag?.isControl) bucket.control += cnt;
  }

  const breakdownAggMap = new Map<
    string,
    Map<
      string,
      {
        trainerEmail: string;
        trainerName: string;
        centreCode: string;
        observations: number;
        matchedSessions: number;
        weightedScoreSum: number;
        weightedScoreCount: number;
      }
    >
  >();
  for (const b of breakdownRows) {
    const rawAe = String(b.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawAe) || rawAe;
    const trainerEmail = String(b.trainer_email);
    if (!breakdownAggMap.has(aeKey)) breakdownAggMap.set(aeKey, new Map());
    const perTrainer = breakdownAggMap.get(aeKey)!;
    const obsCount = Number(b.observations || 0);
    const matchedCount = Number(b.matched_sessions || 0);
    const avgScore = b.avg_score_pct !== null ? Number(b.avg_score_pct) : null;

    const existingTr = perTrainer.get(trainerEmail);
    if (existingTr) {
      existingTr.observations += obsCount;
      existingTr.matchedSessions += matchedCount;
      if (avgScore !== null && obsCount > 0) {
        existingTr.weightedScoreSum += avgScore * obsCount;
        existingTr.weightedScoreCount += obsCount;
      }
      if ((!existingTr.centreCode || existingTr.centreCode === 'N/A') && b.centre_code) {
        existingTr.centreCode = String(b.centre_code);
      }
    } else {
      perTrainer.set(trainerEmail, {
        trainerEmail,
        trainerName: String(b.trainer_name),
        centreCode: String(b.centre_code),
        observations: obsCount,
        matchedSessions: matchedCount,
        weightedScoreSum: avgScore !== null ? avgScore * obsCount : 0,
        weightedScoreCount: avgScore !== null ? obsCount : 0,
      });
    }
  }

  const breakdownMap = new Map<string, Array<Record<string, unknown>>>();
  for (const [aeKey, perTrainer] of breakdownAggMap.entries()) {
    const list = Array.from(perTrainer.values())
      .sort((a, b) => b.observations - a.observations)
      .map((item) => ({
        trainerEmail: item.trainerEmail,
        trainerName: item.trainerName,
        centreCode: item.centreCode,
        observations: item.observations,
        matchedSessions: item.matchedSessions,
        avgScorePct:
          item.weightedScoreCount > 0
            ? Number((item.weightedScoreSum / item.weightedScoreCount).toFixed(2))
            : null,
      }));
    breakdownMap.set(aeKey, list);
  }

  const trendMap = new Map<string, Map<string, number>>();
  for (const m of monthlyRows) {
    const rawAe = String(m.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawAe) || rawAe;
    const mk = String(m.month_key);
    if (!trendMap.has(aeKey)) trendMap.set(aeKey, new Map());
    const map = trendMap.get(aeKey)!;
    map.set(mk, (map.get(mk) || 0) + Number(m.observations));
  }

  // Merge summary rows that map to the same canonical aeKey
  const mergedSummary = new Map<
    string,
    {
      aeEmail: string;
      aeName: string;
      employeeCode: string | null;
      role: string | null;
      state: string | null;
      centreCode: string | null;
      reportingManager: string | null;
      totalObservations: number;
      uniqueTrainersObserved: number;
      uniqueBatchesObserved: number;
      matchedObservations: number;
      unmatchedObservations: number;
      latestObservationDate: string | null;
      weightedPctSum: number;
      weightedPctCount: number;
    }
  >();

  for (const r of summaryRows) {
    const rawEmail = String(r.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawEmail) || rawEmail;
    const aeName = aeCtx.getAeDisplayName(aeKey) || aeKey;
    const totalObs = Number(r.total_observations || 0);
    const avgPct = r.avg_achieved_pct !== null ? Number(r.avg_achieved_pct) : null;
    const latestDt = r.latest_observation_date ? String(r.latest_observation_date) : null;

    const existing = mergedSummary.get(aeKey);
    if (existing) {
      existing.totalObservations += totalObs;
      existing.uniqueTrainersObserved =
        breakdownMap.get(aeKey)?.length ??
        Math.max(existing.uniqueTrainersObserved, Number(r.unique_trainers_observed || 0));
      existing.uniqueBatchesObserved =
        pilotControlObsByAe.get(aeKey)?.batches.size || existing.uniqueBatchesObserved;
      existing.matchedObservations += Number(r.matched_observations || 0);
      existing.unmatchedObservations += Number(r.unmatched_observations || 0);
      if (latestDt && (!existing.latestObservationDate || latestDt > existing.latestObservationDate)) {
        existing.latestObservationDate = latestDt;
      }
      if (avgPct !== null && totalObs > 0) {
        existing.weightedPctSum += avgPct * totalObs;
        existing.weightedPctCount += totalObs;
      }
      if (!existing.employeeCode && r.employee_code) existing.employeeCode = String(r.employee_code);
      if (!existing.role && r.role) existing.role = String(r.role);
      if (!existing.state && r.state) existing.state = String(r.state);
      if (!existing.centreCode && r.centre_code) existing.centreCode = String(r.centre_code);
      if (!existing.reportingManager && r.reporting_manager) {
        existing.reportingManager = String(r.reporting_manager);
      }
    } else {
      mergedSummary.set(aeKey, {
        aeEmail: aeKey,
        aeName,
        employeeCode: r.employee_code ? String(r.employee_code) : null,
        role: r.role ? String(r.role) : null,
        state: r.state ? String(r.state) : null,
        centreCode: r.centre_code ? String(r.centre_code) : null,
        reportingManager: r.reporting_manager ? String(r.reporting_manager) : null,
        totalObservations: totalObs,
        uniqueTrainersObserved:
          breakdownMap.get(aeKey)?.length ?? Number(r.unique_trainers_observed || 0),
        uniqueBatchesObserved:
          pilotControlObsByAe.get(aeKey)?.batches.size || Number(r.unique_batches_observed || 0),
        matchedObservations: Number(r.matched_observations || 0),
        unmatchedObservations: Number(r.unmatched_observations || 0),
        latestObservationDate: latestDt,
        weightedPctSum: avgPct !== null ? avgPct * totalObs : 0,
        weightedPctCount: avgPct !== null ? totalObs : 0,
      });
    }
  }

  return Array.from(mergedSummary.values())
    .sort((a, b) => b.totalObservations - a.totalObservations)
    .map((m) => {
      const batchSummary = aeCtx.getAeBatchSummary(m.aeEmail);
      const obsPc = pilotControlObsByAe.get(m.aeEmail);
      const trend = Array.from((trendMap.get(m.aeEmail) || new Map<string, number>()).entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, observations]) => ({ month, observations }));

      const pilotObservations = obsPc?.pilot ?? 0;
      const controlObservations = obsPc?.control ?? 0;
      const dblObservations = pilotObservations + controlObservations;
      const otherObservations = Math.max(0, m.totalObservations - dblObservations);

      return {
        aeEmail: m.aeEmail,
        aeName: m.aeName,
        employeeCode: m.employeeCode,
        role: m.role,
        state: m.state,
        centreCode: m.centreCode || batchSummary?.centres[0] || null,
        reportingManager: m.reportingManager,
        totalObservations: m.totalObservations,
        uniqueTrainersObserved: m.uniqueTrainersObserved,
        uniqueBatchesObserved: m.uniqueBatchesObserved,
        matchedObservations: m.matchedObservations,
        unmatchedObservations: m.unmatchedObservations,
        latestObservationDate: m.latestObservationDate,
        avgAchievedPct:
          m.weightedPctCount > 0 ? Number((m.weightedPctSum / m.weightedPctCount).toFixed(2)) : null,
        pilotBatchesCount: batchSummary?.pilotBatchesCount ?? 0,
        controlBatchesCount: batchSummary?.controlBatchesCount ?? 0,
        pilotObservations,
        controlObservations,
        dblObservations,
        otherObservations,
        trainerBreakdown: breakdownMap.get(m.aeEmail) || [],
        monthlyTrend: trend,
      };
    });
}

function formatUtcYmd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseYmdUtc(ymd: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

/**
 * Daily observation target per AE Member:
 * - Monday:    2
 * - Tuesday:   1
 * - Wednesday: 1
 * - Thursday:  2
 * - Friday:    1
 * - Saturday & Sunday: 0
 */
const DAILY_TARGET_BY_DOW: Record<number, number> = {
  1: 2,
  2: 1,
  3: 1,
  4: 2,
  5: 1,
};

/**
 * Target working days rule:
 * - Daily schedule per AE Member (Mon/Thu = 2, Tue/Wed/Fri = 1, Sat/Sun = 0)
 * - Monday to Friday only (Saturdays and Sundays excluded)
 * - Maximum 20 working days considered per calendar month
 */
export function countTargetWorkingDays(startYmd: string, endYmd: string): {
  workingDays: number;
  monToFriDays: number;
  weekendDays: number;
  cappedExtraDays: number;
  totalCalendarDays: number;
  totalTarget: number;
} {
  const startDt = parseYmdUtc(startYmd);
  const endDt = parseYmdUtc(endYmd);
  if (!startDt || !endDt || startDt.getTime() > endDt.getTime()) {
    return {
      workingDays: 0,
      monToFriDays: 0,
      weekendDays: 0,
      cappedExtraDays: 0,
      totalCalendarDays: 0,
      totalTarget: 0,
    };
  }

  const perMonthMonFri = new Map<string, number>();
  let workingDays = 0;
  let monToFriDays = 0;
  let weekendDays = 0;
  let totalCalendarDays = 0;
  let totalTarget = 0;

  const cursor = new Date(startDt.getTime());
  while (cursor.getTime() <= endDt.getTime()) {
    totalCalendarDays += 1;
    const dow = cursor.getUTCDay(); // 0=Sun, 1=Mon..5=Fri, 6=Sat
    if (dow >= 1 && dow <= 5) {
      monToFriDays += 1;
      const monthKey = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
      const usedInMonth = perMonthMonFri.get(monthKey) || 0;
      if (usedInMonth < 20) {
        perMonthMonFri.set(monthKey, usedInMonth + 1);
        workingDays += 1;
        totalTarget += DAILY_TARGET_BY_DOW[dow] || 0;
      }
    } else {
      weekendDays += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    workingDays,
    monToFriDays,
    weekendDays,
    cappedExtraDays: Math.max(0, monToFriDays - workingDays),
    totalCalendarDays,
    totalTarget,
  };
}

const FIXED_HOLIDAYS_MMDD: Record<string, string> = {
  '01-01': 'New Year',
  '01-26': 'Republic Day',
  '05-01': 'May Day',
  '10-02': 'Gandhi Jayanti',
  '12-25': 'Christmas',
};

const DATED_HOLIDAYS_YMD: Record<string, string> = {
  '2026-03-03': 'Dol Yatra/Holi',
  '2026-04-03': 'Good Friday',
  '2026-05-28': 'Id-Ud-Juha(Bakrid)',
  '2026-10-19': 'Maha Ashtami',
  '2026-10-20': 'Durga Puja MahaNavami',
  '2026-10-21': 'Dusshera',
};

export function getHolidayNameForYmd(ymd: string): string | null {
  if (DATED_HOLIDAYS_YMD[ymd]) return DATED_HOLIDAYS_YMD[ymd];
  const mmdd = ymd.slice(5);
  return FIXED_HOLIDAYS_MMDD[mmdd] ?? null;
}

/**
 * Detailed Report working-day calculation:
 * - Calendar Days: total inclusive days in filter range
 * - Total Days Exemption: Sat + Sun + official Holidays (non-overlapping)
 * - Working Day Consider: Calendar Days - Total Days Exemption
 * - Expected Observation: sum of daily schedule (Mon/Thu=2, Tue/Wed/Fri=1) on non-exempt days
 */
export function calculateDetailedPeriodBreakdown(startYmd: string, endYmd: string): {
  calendarDays: number;
  totalDaysExemption: number;
  weekendDays: number;
  holidayDays: number;
  workingDayConsider: number;
  expectedObservations: number;
  holidaysMatched: Array<{ date: string; name: string }>;
} {
  const startDt = parseYmdUtc(startYmd);
  const endDt = parseYmdUtc(endYmd);
  if (!startDt || !endDt || startDt.getTime() > endDt.getTime()) {
    return {
      calendarDays: 0,
      totalDaysExemption: 0,
      weekendDays: 0,
      holidayDays: 0,
      workingDayConsider: 0,
      expectedObservations: 0,
      holidaysMatched: [],
    };
  }

  let calendarDays = 0;
  let totalDaysExemption = 0;
  let weekendDays = 0;
  let holidayDays = 0;
  let expectedObservations = 0;
  const holidaysMatched: Array<{ date: string; name: string }> = [];

  const cursor = new Date(startDt.getTime());
  while (cursor.getTime() <= endDt.getTime()) {
    calendarDays += 1;
    const ymd = formatUtcYmd(cursor);
    const dow = cursor.getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const holidayName = getHolidayNameForYmd(ymd);

    if (isWeekend) weekendDays += 1;
    if (holidayName) {
      holidaysMatched.push({ date: ymd, name: holidayName });
      if (!isWeekend) holidayDays += 1;
    }
    if (isWeekend || holidayName) {
      totalDaysExemption += 1;
    } else {
      expectedObservations += DAILY_TARGET_BY_DOW[dow] || 0;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    calendarDays,
    totalDaysExemption,
    weekendDays,
    holidayDays,
    workingDayConsider: Math.max(0, calendarDays - totalDaysExemption),
    expectedObservations,
    holidaysMatched,
  };
}

export async function getAeMemberPerformanceReport(filters: AnalyticsFilters, user: AuthUser) {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const observedAeMembers = await getAeMemberAnalytics(filters, user, aeCtx);
  const { whereSql, params } = buildObservationWhere(filters, user, aeCtx);

  // Resolve effective start/end dates for target computation
  let effectiveStart = filters.startDate ? filters.startDate.trim() : '';
  let effectiveEnd = filters.endDate ? filters.endDate.trim() : '';

  if (!effectiveStart || !effectiveEnd) {
    if (!effectiveStart && !effectiveEnd && filters.month && /^\d{4}-\d{2}$/.test(filters.month)) {
      const [y, m] = filters.month.split('-').map(Number);
      effectiveStart = `${filters.month}-01`;
      effectiveEnd = formatUtcYmd(new Date(Date.UTC(y, m, 0)));
    } else if (!effectiveStart && !effectiveEnd && filters.year && filters.month && /^\d+$/.test(filters.month)) {
      const y = Number(filters.year);
      const m = Number(filters.month);
      effectiveStart = `${y}-${String(m).padStart(2, '0')}-01`;
      effectiveEnd = formatUtcYmd(new Date(Date.UTC(y, m, 0)));
    } else {
      const [spanRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT
           DATE_FORMAT(MIN(o.observation_date), '%Y-%m-%d') AS min_date,
           DATE_FORMAT(MAX(o.observation_date), '%Y-%m-%d') AS max_date
         FROM dbl_observations o
         ${OBS_JOINS}
         WHERE ${whereSql} AND o.observation_date IS NOT NULL`,
        params
      );
      const minDb = spanRows[0]?.min_date ? String(spanRows[0].min_date) : null;
      const maxDb = spanRows[0]?.max_date ? String(spanRows[0].max_date) : null;
      const now = new Date();
      const todayYmd = formatUtcYmd(now);
      const curMonthStart = formatUtcYmd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
      const curMonthEnd = formatUtcYmd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)));

      if (effectiveStart && !effectiveEnd) {
        effectiveEnd = maxDb && maxDb >= effectiveStart ? maxDb : todayYmd >= effectiveStart ? todayYmd : effectiveStart;
      } else if (!effectiveStart && effectiveEnd) {
        effectiveStart = minDb && minDb <= effectiveEnd ? minDb : `${effectiveEnd.slice(0, 7)}-01`;
      } else if (minDb && maxDb) {
        effectiveStart = minDb;
        effectiveEnd = maxDb;
      } else {
        effectiveStart = curMonthStart;
        effectiveEnd = curMonthEnd;
      }
    }
  }

  const dayBreakdown = countTargetWorkingDays(effectiveStart, effectiveEnd);
  const perAeTarget = dayBreakdown.totalTarget;

  // Include aligned AE members and Pilot/Control Observing AEs with 0 observations when no observation-only sub-filter narrows rows
  const hasObsOnlySubFilter = Boolean(
    filters.trainer || filters.batchCode || filters.programName || filters.observationType || filters.matchingStatus
  );

  const rosterClauses: string[] = ['is_active = 1', 'normalized_ae_email IS NOT NULL'];
  const rosterParams: unknown[] = [];
  if (user.role === 'AE_MEMBER') {
    const c = getAeKeysClause('normalized_ae_email', user.email, aeCtx);
    rosterClauses.push(c.sql);
    rosterParams.push(...c.params);
  }
  if (filters.state) {
    rosterClauses.push('state = ?');
    rosterParams.push(filters.state);
  }
  if (filters.centreCode) {
    rosterClauses.push('normalized_centre_code = ?');
    rosterParams.push(normalizeCode(filters.centreCode));
  }
  if (filters.aeMember) {
    if (/^\d+$/.test(filters.aeMember)) {
      rosterClauses.push('id = ?');
      rosterParams.push(Number(filters.aeMember));
    } else {
      const c = getAeKeysClause('normalized_ae_email', filters.aeMember, aeCtx);
      rosterClauses.push(c.sql);
      rosterParams.push(...c.params);
    }
  }

  const [rosterRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       normalized_ae_email AS ae_email,
       MAX(manager_employee_code) AS employee_code,
       MAX(role) AS role,
       MAX(state) AS state,
       MAX(centre_code) AS centre_code,
       normalized_ae_email AS reporting_manager
     FROM ae_members
     WHERE ${rosterClauses.join(' AND ')}
     GROUP BY normalized_ae_email
     ORDER BY normalized_ae_email ASC`,
    rosterParams
  );

  const observedMap = new Map(observedAeMembers.map((item) => [item.aeEmail, item]));
  const mergedMap = new Map(observedAeMembers.map((item) => [item.aeEmail, item]));

  if (!hasObsOnlySubFilter) {
    for (const r of rosterRows) {
      const rawEmail = String(r.ae_email || '');
      const aeKey = aeCtx.resolveAeKey(rawEmail) || rawEmail;
      if (!mergedMap.has(aeKey)) {
        const batchSummary = aeCtx.getAeBatchSummary(aeKey);
        mergedMap.set(aeKey, {
          aeEmail: aeKey,
          aeName: aeCtx.getAeDisplayName(aeKey) || aeKey,
          employeeCode: r.employee_code ? String(r.employee_code) : null,
          role: r.role ? String(r.role) : null,
          state: r.state ? String(r.state) : null,
          centreCode: r.centre_code ? String(r.centre_code) : batchSummary?.centres[0] || null,
          reportingManager: r.reporting_manager ? String(r.reporting_manager) : null,
          totalObservations: 0,
          uniqueTrainersObserved: 0,
          uniqueBatchesObserved: 0,
          matchedObservations: 0,
          unmatchedObservations: 0,
          latestObservationDate: null,
          avgAchievedPct: null,
          pilotBatchesCount: batchSummary?.pilotBatchesCount ?? 0,
          controlBatchesCount: batchSummary?.controlBatchesCount ?? 0,
          pilotObservations: 0,
          controlObservations: 0,
          dblObservations: 0,
          otherObservations: 0,
          trainerBreakdown: [],
          monthlyTrend: [],
        });
      }
    }

    // Also include Observing AEs from Pilot Batches & Control Batches (if not narrowed out by state/centre/aeMember)
    const selectedFilterAeKey =
      user.role === 'AE_MEMBER'
        ? aeCtx.resolveAeKey(user.email)
        : filters.aeMember && !/^\d+$/.test(filters.aeMember)
          ? aeCtx.resolveAeKey(filters.aeMember)
          : null;
    const normFilterCentre = filters.centreCode ? normalizeCode(filters.centreCode) : null;

    if (!filters.state) {
      for (const aeSummary of aeCtx.listAllAeIdentities()) {
        if (aeSummary.pilotBatchesCount === 0 && aeSummary.controlBatchesCount === 0) continue;
        if (selectedFilterAeKey && aeSummary.aeKey !== selectedFilterAeKey) continue;
        if (normFilterCentre && !aeSummary.centres.includes(normFilterCentre)) continue;

        if (!mergedMap.has(aeSummary.aeKey) && !observedMap.has(aeSummary.aeKey)) {
          mergedMap.set(aeSummary.aeKey, {
            aeEmail: aeSummary.aeKey,
            aeName: aeSummary.aeName,
            employeeCode: null,
            role: 'AE Member',
            state: null,
            centreCode: aeSummary.centres[0] || null,
            reportingManager: null,
            totalObservations: 0,
            uniqueTrainersObserved: 0,
            uniqueBatchesObserved: 0,
            matchedObservations: 0,
            unmatchedObservations: 0,
            latestObservationDate: null,
            avgAchievedPct: null,
            pilotBatchesCount: aeSummary.pilotBatchesCount,
            controlBatchesCount: aeSummary.controlBatchesCount,
            pilotObservations: 0,
            controlObservations: 0,
            dblObservations: 0,
            otherObservations: 0,
            trainerBreakdown: [],
            monthlyTrend: [],
          });
        }
      }
    }
  }

  const aeMembers = Array.from(mergedMap.values())
    .map((item) => ({
      ...item,
      targetObservations: perAeTarget,
      achievedPct:
        perAeTarget > 0 ? Number(((item.totalObservations / perAeTarget) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.totalObservations - a.totalObservations || a.aeName.localeCompare(b.aeName));

  const totalObservationsDone = aeMembers.reduce((sum, item) => sum + item.totalObservations, 0);
  const aeMemberCount =
    user.role === 'AE_MEMBER' || Boolean(filters.aeMember)
      ? 1
      : aeMembers.length;
  const totalTarget = perAeTarget * aeMemberCount;
  const achievedPercentage =
    totalTarget > 0 ? Number(((totalObservationsDone / totalTarget) * 100).toFixed(1)) : 0;

  // Build trainer-level table rows for AE Member Performance (Trainer, Emp Code / Role, State / Center, Scheduled, Total Class Conduction, Observation Done, Observed By, Observation Date, Batch Tag / Observing AE)
  let selectedAeEmail: string | null = null;
  if (user.role === 'AE_MEMBER') {
    selectedAeEmail = aeCtx.resolveAeKey(user.email) || normalizeAeEmail(user.email) || user.email.trim().toLowerCase();
  } else if (filters.aeMember) {
    if (/^\d+$/.test(filters.aeMember)) {
      const [idRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT normalized_ae_email FROM ae_members WHERE id = ? LIMIT 1`,
        [Number(filters.aeMember)]
      );
      selectedAeEmail = idRows[0]?.normalized_ae_email
        ? aeCtx.resolveAeKey(String(idRows[0].normalized_ae_email)) || normalizeAeEmail(idRows[0].normalized_ae_email)
        : null;
    } else {
      selectedAeEmail = aeCtx.resolveAeKey(filters.aeMember) || normalizeAeEmail(filters.aeMember);
    }
  }

  const [trainerObsRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(o.normalized_trainer_email, 'unknown') AS trainer_email,
       COALESCE(MAX(tr.name), MAX(o.trainer_email), 'Unknown Trainer') AS trainer_name,
       MAX(tr.employee_code) AS employee_code,
       MAX(tr.role) AS role,
       COALESCE(MAX(tr.state), MAX(ae.state)) AS state,
       COALESCE(MAX(tr.centre_code), MAX(o.centre_code)) AS centre_code,
       COUNT(*) AS observations_done,
       DATE_FORMAT(MAX(o.observation_date), '%Y-%m-%d') AS latest_observation_date,
       GROUP_CONCAT(
         DISTINCT DATE_FORMAT(o.observation_date, '%Y-%m-%d')
         ORDER BY DATE_FORMAT(o.observation_date, '%Y-%m-%d') DESC
         SEPARATOR ', '
       ) AS observation_dates,
       GROUP_CONCAT(
         DISTINCT COALESCE(NULLIF(o.normalized_observer_email, ''), LOWER(TRIM(o.observer_email)))
         ORDER BY COALESCE(NULLIF(o.normalized_observer_email, ''), LOWER(TRIM(o.observer_email))) ASC
         SEPARATOR ', '
       ) AS observed_by
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY COALESCE(o.normalized_trainer_email, 'unknown')`,
    params
  );

  // Batch association per trainer from observations & scheduled sessions (for Pilot/Control tagging + Observing AE Name)
  const [trainerObsBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT
       COALESCE(o.normalized_trainer_email, 'unknown') AS trainer_email,
       o.normalized_batch_code AS batch_code,
       o.normalized_centre_code AS centre_code
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.normalized_batch_code IS NOT NULL`,
    params
  );

  const sessFilters: AnalyticsFilters =
    user.role === 'AE_MEMBER' && !filters.aeMember
      ? { ...filters, aeMember: user.email }
      : filters;
  const { whereSql: sessWhere, params: sessParams } = buildSessionWhere(sessFilters, aeCtx);
  const [trainerSessRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       s.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), MAX(s.trainer_email), s.normalized_trainer_email) AS trainer_name,
       MAX(tr.employee_code) AS employee_code,
       MAX(tr.role) AS role,
       MAX(tr.state) AS state,
       COALESCE(MAX(tr.centre_code), MAX(s.centre_code)) AS centre_code,
       COUNT(*) AS scheduled_classes,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS conducted_classes
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     WHERE ${sessWhere} AND s.normalized_trainer_email IS NOT NULL
     GROUP BY s.normalized_trainer_email`,
    sessParams
  );

  const [trainerSessBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT
       s.normalized_trainer_email AS trainer_email,
       s.normalized_batch_code AS batch_code,
       s.normalized_centre_code AS centre_code
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     WHERE ${sessWhere} AND s.normalized_trainer_email IS NOT NULL AND s.normalized_batch_code IS NOT NULL`,
    sessParams
  );

  const trainerBatchTagMap = new Map<
    string,
    {
      categories: Set<BatchCategory>;
      pilotBatches: Set<string>;
      controlBatches: Set<string>;
      observingAes: Set<string>;
    }
  >();

  const registerTrainerBatch = (trainerEmail: string, batchCode: string | null, centreCode: string | null) => {
    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    if (!tag) return;
    if (!trainerBatchTagMap.has(trainerEmail)) {
      trainerBatchTagMap.set(trainerEmail, {
        categories: new Set(),
        pilotBatches: new Set(),
        controlBatches: new Set(),
        observingAes: new Set(),
      });
    }
    const bucket = trainerBatchTagMap.get(trainerEmail)!;
    if (tag.isPilot) {
      bucket.categories.add('Pilot');
      bucket.pilotBatches.add(tag.batchCode);
    }
    if (tag.isControl) {
      bucket.categories.add('Control');
      bucket.controlBatches.add(tag.batchCode);
    }
    for (const name of tag.aeNames) {
      bucket.observingAes.add(name);
    }
  };

  for (const r of trainerObsBatchRows) {
    registerTrainerBatch(
      String(r.trainer_email),
      r.batch_code ? String(r.batch_code) : null,
      r.centre_code ? String(r.centre_code) : null
    );
  }
  for (const r of trainerSessBatchRows) {
    registerTrainerBatch(
      String(r.trainer_email),
      r.batch_code ? String(r.batch_code) : null,
      r.centre_code ? String(r.centre_code) : null
    );
  }

  const trClauses: string[] = ['is_active = 1', 'normalized_email IS NOT NULL'];
  const trParams: unknown[] = [];
  const aeAlignedClauses: string[] = ['is_active = 1', 'normalized_email IS NOT NULL'];
  const aeAlignedParams: unknown[] = [];

  if (selectedAeEmail) {
    const trAe = getAeKeysClause('normalized_ae_email', selectedAeEmail, aeCtx);
    trClauses.push(trAe.sql);
    trParams.push(...trAe.params);
    aeAlignedClauses.push(trAe.sql);
    aeAlignedParams.push(...trAe.params);
  }
  if (filters.state) {
    trClauses.push('state = ?');
    trParams.push(filters.state);
    aeAlignedClauses.push('state = ?');
    aeAlignedParams.push(filters.state);
  }
  if (filters.centreCode) {
    const normCentre = normalizeCode(filters.centreCode);
    trClauses.push('normalized_centre_code = ?');
    trParams.push(normCentre);
    aeAlignedClauses.push('normalized_centre_code = ?');
    aeAlignedParams.push(normCentre);
  }
  if (filters.trainer) {
    if (/^\d+$/.test(filters.trainer)) {
      trClauses.push('id = ?');
      trParams.push(Number(filters.trainer));
      aeAlignedClauses.push('0 = 1');
    } else {
      const normTrainer = normalizeEmail(filters.trainer);
      trClauses.push('normalized_email = ?');
      trParams.push(normTrainer);
      aeAlignedClauses.push('normalized_email = ?');
      aeAlignedParams.push(normTrainer);
    }
  }

  const [alignedTrainerRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       normalized_email AS trainer_email,
       COALESCE(MAX(name), MAX(email), normalized_email) AS trainer_name,
       MAX(employee_code) AS employee_code,
       MAX(role) AS role,
       MAX(state) AS state,
       MAX(centre_code) AS centre_code
     FROM (
       SELECT normalized_email, email, name, employee_code, role, state, centre_code
       FROM trainers
       WHERE ${trClauses.join(' AND ')}
       UNION ALL
       SELECT normalized_email, email, name, employee_code, role, state, centre_code
       FROM ae_members
       WHERE ${aeAlignedClauses.join(' AND ')}
     ) combined_tr
     GROUP BY normalized_email`,
    [...trParams, ...aeAlignedParams]
  );

  interface AeTrainerRow {
    trainerEmail: string;
    trainerName: string;
    employeeCode: string | null;
    role: string | null;
    state: string | null;
    centreCode: string | null;
    scheduledClasses: number;
    conductedClasses: number;
    observationsDone: number;
    observedBy: string[];
    latestObservationDate: string | null;
    observationDates: string[];
    batchCategories: string[];
    pilotBatches: string[];
    controlBatches: string[];
    taggedObservingAes: string[];
  }

  const alignedMetaMap = new Map<string, AeTrainerRow>();
  for (const r of alignedTrainerRows) {
    const email = String(r.trainer_email);
    const tagBucket = trainerBatchTagMap.get(email);
    alignedMetaMap.set(email, {
      trainerEmail: email,
      trainerName: String(r.trainer_name || email),
      employeeCode: r.employee_code ? String(r.employee_code) : null,
      role: r.role ? String(r.role) : null,
      state: r.state ? String(r.state) : null,
      centreCode: r.centre_code ? String(r.centre_code) : null,
      scheduledClasses: 0,
      conductedClasses: 0,
      observationsDone: 0,
      observedBy: [],
      latestObservationDate: null,
      observationDates: [],
      batchCategories: tagBucket ? Array.from(tagBucket.categories) : [],
      pilotBatches: tagBucket ? Array.from(tagBucket.pilotBatches) : [],
      controlBatches: tagBucket ? Array.from(tagBucket.controlBatches) : [],
      taggedObservingAes: tagBucket ? Array.from(tagBucket.observingAes) : [],
    });
  }

  const trainerMap = new Map<string, AeTrainerRow>();

  // If filtering by an AE Member, start with all trainers aligned to that AE Member (unless an observation-only filter narrows it)
  if (selectedAeEmail && !hasObsOnlySubFilter) {
    for (const [email, meta] of alignedMetaMap.entries()) {
      trainerMap.set(email, { ...meta });
    }
  }

  for (const r of trainerObsRows) {
    const email = String(r.trainer_email);
    const meta = alignedMetaMap.get(email);
    const tagBucket = trainerBatchTagMap.get(email);
    const dates = r.observation_dates
      ? String(r.observation_dates)
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean)
      : [];
    const observerNames = r.observed_by
      ? Array.from(
          new Set(
            String(r.observed_by)
              .split(',')
              .map((o) => aeCtx.getAeDisplayName(o.trim()) || o.trim())
              .filter(Boolean)
          )
        )
      : [];
    const existing = trainerMap.get(email);
    trainerMap.set(email, {
      trainerEmail: email,
      trainerName: String(r.trainer_name || meta?.trainerName || email),
      employeeCode: (r.employee_code ? String(r.employee_code) : null) ?? existing?.employeeCode ?? meta?.employeeCode ?? null,
      role: (r.role ? String(r.role) : null) ?? existing?.role ?? meta?.role ?? null,
      state: (r.state ? String(r.state) : null) ?? existing?.state ?? meta?.state ?? null,
      centreCode: (r.centre_code ? String(r.centre_code) : null) ?? existing?.centreCode ?? meta?.centreCode ?? null,
      scheduledClasses: existing?.scheduledClasses ?? 0,
      conductedClasses: existing?.conductedClasses ?? 0,
      observationsDone: Number(r.observations_done || 0),
      observedBy: observerNames,
      latestObservationDate: r.latest_observation_date ? String(r.latest_observation_date) : null,
      observationDates: dates,
      batchCategories: tagBucket ? Array.from(tagBucket.categories) : existing?.batchCategories ?? [],
      pilotBatches: tagBucket ? Array.from(tagBucket.pilotBatches) : existing?.pilotBatches ?? [],
      controlBatches: tagBucket ? Array.from(tagBucket.controlBatches) : existing?.controlBatches ?? [],
      taggedObservingAes: tagBucket ? Array.from(tagBucket.observingAes) : existing?.taggedObservingAes ?? [],
    });
  }

  for (const s of trainerSessRows) {
    const email = String(s.trainer_email);
    const existing = trainerMap.get(email);
    const tagBucket = trainerBatchTagMap.get(email);
    if (existing) {
      existing.scheduledClasses = Number(s.scheduled_classes || 0);
      existing.conductedClasses = Number(s.conducted_classes || 0);
      if (!existing.employeeCode && s.employee_code) existing.employeeCode = String(s.employee_code);
      if (!existing.role && s.role) existing.role = String(s.role);
      if (!existing.state && s.state) existing.state = String(s.state);
      if (!existing.centreCode && s.centre_code) existing.centreCode = String(s.centre_code);
      if (tagBucket) {
        existing.batchCategories = Array.from(tagBucket.categories);
        existing.pilotBatches = Array.from(tagBucket.pilotBatches);
        existing.controlBatches = Array.from(tagBucket.controlBatches);
        existing.taggedObservingAes = Array.from(tagBucket.observingAes);
      }
    } else if (!hasObsOnlySubFilter && (!selectedAeEmail || (tagBucket && tagBucket.observingAes.size > 0))) {
      const meta = alignedMetaMap.get(email);
      trainerMap.set(email, {
        trainerEmail: email,
        trainerName: String(s.trainer_name || meta?.trainerName || email),
        employeeCode: (s.employee_code ? String(s.employee_code) : null) ?? meta?.employeeCode ?? null,
        role: (s.role ? String(s.role) : null) ?? meta?.role ?? null,
        state: (s.state ? String(s.state) : null) ?? meta?.state ?? null,
        centreCode: (s.centre_code ? String(s.centre_code) : null) ?? meta?.centreCode ?? null,
        scheduledClasses: Number(s.scheduled_classes || 0),
        conductedClasses: Number(s.conducted_classes || 0),
        observationsDone: 0,
        observedBy: [],
        latestObservationDate: null,
        observationDates: [],
        batchCategories: tagBucket ? Array.from(tagBucket.categories) : [],
        pilotBatches: tagBucket ? Array.from(tagBucket.pilotBatches) : [],
        controlBatches: tagBucket ? Array.from(tagBucket.controlBatches) : [],
        taggedObservingAes: tagBucket ? Array.from(tagBucket.observingAes) : [],
      });
    }
  }

  if (trainerMap.size === 0 && !hasObsOnlySubFilter && !filters.startDate && !filters.endDate && !filters.month && !filters.year) {
    for (const [email, meta] of alignedMetaMap.entries()) {
      trainerMap.set(email, { ...meta });
    }
  }

  const trainerRows = Array.from(trainerMap.values()).sort(
    (a, b) =>
      b.observationsDone - a.observationsDone ||
      b.scheduledClasses - a.scheduledClasses ||
      a.trainerName.localeCompare(b.trainerName)
  );

  // Per-AE trainer classification counts:
  // - Pilot Trainers: total count of trainers in Pilot batches
  // - Control Trainers: total count of trainers in Control batches, excluding trainers already in Pilot or Other batches
  // - Other Trainers: total count of trainers in Other batches, excluding trainers already in Pilot or Control batches
  const { aeMember: _ignoredAeMemberFilter, ...nonAeTrainerSessFilters } = filters;
  const { whereSql: allAeSessWhere, params: allAeSessParams } = buildSessionWhere(nonAeTrainerSessFilters, aeCtx);

  const [aeTrainerAlignRows, aeTrainerObsRows, aeTrainerSessRows] = await Promise.all([
    pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT normalized_email AS trainer_email, normalized_ae_email AS ae_email
       FROM (
         SELECT normalized_email, normalized_ae_email FROM trainers
         WHERE is_active = 1 AND normalized_email IS NOT NULL AND normalized_ae_email IS NOT NULL
         UNION ALL
         SELECT normalized_email, normalized_ae_email FROM ae_members
         WHERE is_active = 1 AND normalized_email IS NOT NULL AND normalized_ae_email IS NOT NULL
       ) aligned_map`
    ).then((res) => res[0]),
    pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT
         COALESCE(NULLIF(o.normalized_observer_email, ''), LOWER(TRIM(o.observer_email))) AS observer_email,
         o.normalized_trainer_email AS trainer_email,
         o.normalized_batch_code AS batch_code,
         o.normalized_centre_code AS centre_code
       FROM dbl_observations o
       ${OBS_JOINS}
       WHERE ${whereSql} AND o.normalized_trainer_email IS NOT NULL AND o.normalized_trainer_email <> ''`,
      params
    ).then((res) => res[0]),
    pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT
         s.normalized_trainer_email AS trainer_email,
         tr.normalized_ae_email AS aligned_ae_email,
         s.normalized_batch_code AS batch_code,
         s.normalized_centre_code AS centre_code
       FROM scheduled_sessions s
       LEFT JOIN trainers tr ON tr.id = s.trainer_id
       WHERE ${allAeSessWhere} AND s.normalized_trainer_email IS NOT NULL AND s.normalized_trainer_email <> ''`,
      allAeSessParams
    ).then((res) => res[0]),
  ]);

  const trainerAlignedAesMap = new Map<string, Set<string>>();
  for (const r of aeTrainerAlignRows) {
    const trainerEmail = cleanString(r.trainer_email)?.toLowerCase();
    const aeKey = aeCtx.resolveAeKey(r.ae_email ? String(r.ae_email) : null);
    if (!trainerEmail || !aeKey) continue;
    if (!trainerAlignedAesMap.has(trainerEmail)) {
      trainerAlignedAesMap.set(trainerEmail, new Set());
    }
    trainerAlignedAesMap.get(trainerEmail)!.add(aeKey);
  }

  const aeTrainerCategories = new Map<
    string,
    Map<string, { pilot: boolean; control: boolean; other: boolean }>
  >();

  const markAeTrainerBatch = (
    aeKey: string | null | undefined,
    trainerEmail: string | null | undefined,
    batchCode: string | null,
    centreCode: string | null
  ) => {
    const cleanTrainer = cleanString(trainerEmail)?.toLowerCase();
    if (!aeKey || !cleanTrainer) return;
    if (!aeTrainerCategories.has(aeKey)) {
      aeTrainerCategories.set(aeKey, new Map());
    }
    const perTrainer = aeTrainerCategories.get(aeKey)!;
    if (!perTrainer.has(cleanTrainer)) {
      perTrainer.set(cleanTrainer, { pilot: false, control: false, other: false });
    }
    const flags = perTrainer.get(cleanTrainer)!;
    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    if (tag?.isPilot) {
      flags.pilot = true;
    }
    if (tag?.isControl) {
      flags.control = true;
    }
    if (!tag?.isPilot && !tag?.isControl) {
      flags.other = true;
    }
  };

  for (const r of aeTrainerObsRows) {
    const observerRaw = r.observer_email ? String(r.observer_email) : null;
    const observerAeKey = aeCtx.resolveAeKey(observerRaw) || observerRaw;
    const trainerEmail = r.trainer_email ? String(r.trainer_email) : null;
    const batchCode = r.batch_code ? String(r.batch_code) : null;
    const centreCode = r.centre_code ? String(r.centre_code) : null;
    markAeTrainerBatch(observerAeKey, trainerEmail, batchCode, centreCode);
  }

  for (const r of aeTrainerSessRows) {
    const trainerEmail = r.trainer_email ? String(r.trainer_email).toLowerCase() : null;
    if (!trainerEmail) continue;
    const batchCode = r.batch_code ? String(r.batch_code) : null;
    const centreCode = r.centre_code ? String(r.centre_code) : null;
    const tag = aeCtx.getBatchTag(batchCode, centreCode);

    const targetAes = new Set<string>();
    const rowAlignedAe = r.aligned_ae_email ? aeCtx.resolveAeKey(String(r.aligned_ae_email)) : null;
    if (rowAlignedAe) {
      targetAes.add(rowAlignedAe);
    } else {
      const fallbackAes = trainerAlignedAesMap.get(trainerEmail);
      if (fallbackAes) {
        for (const k of fallbackAes) targetAes.add(k);
      }
    }
    if (tag?.isPilot && tag.pilotAeKey) {
      targetAes.add(tag.pilotAeKey);
    }
    if (tag?.isControl && tag.controlAeKey) {
      targetAes.add(tag.controlAeKey);
    }

    for (const aeKey of targetAes) {
      markAeTrainerBatch(aeKey, trainerEmail, batchCode, centreCode);
    }
  }

  const detailedPeriod = calculateDetailedPeriodBreakdown(effectiveStart, effectiveEnd);
  const expectedPerAeDetailed = detailedPeriod.expectedObservations;
  const detailedRows = aeMembers.map((ae) => {
    const trainerCatMap = aeTrainerCategories.get(ae.aeEmail);
    let pilotTrainersCount = 0;
    let controlTrainersCount = 0;
    let otherTrainersCount = 0;
    if (trainerCatMap) {
      for (const flags of trainerCatMap.values()) {
        if (flags.pilot) {
          pilotTrainersCount += 1;
        }
        if (flags.control && !flags.pilot && !flags.other) {
          controlTrainersCount += 1;
        }
        if (flags.other && !flags.pilot && !flags.control) {
          otherTrainersCount += 1;
        }
      }
    }

    const observationDone = ae.totalObservations;
    const pilotObservations = ae.pilotObservations ?? 0;
    const controlObservations = ae.controlObservations ?? 0;
    const dblObservation = pilotObservations + controlObservations;
    const otherObservation = Math.max(0, observationDone - dblObservation);
    const expectedObservation = expectedPerAeDetailed;
    const laggingBehind = Math.max(0, expectedObservation - observationDone);
    const observationPctAchieved =
      expectedObservation > 0
        ? Number(((observationDone / expectedObservation) * 100).toFixed(1))
        : 0;
    return {
      aeEmail: ae.aeEmail,
      aeName: ae.aeName,
      pilotBatchesCount: ae.pilotBatchesCount ?? 0,
      controlBatchesCount: ae.controlBatchesCount ?? 0,
      pilotObservations,
      controlObservations,
      calendarDays: detailedPeriod.calendarDays,
      daysExemptionHolidays: detailedPeriod.holidayDays,
      daysExemptionSatSun: detailedPeriod.weekendDays,
      totalDaysExemption: detailedPeriod.totalDaysExemption,
      workingDayConsider: detailedPeriod.workingDayConsider,
      pilotTrainersCount,
      controlTrainersCount,
      otherTrainersCount,
      expectedObservation,
      dblObservation,
      otherObservation,
      observationDone,
      laggingBehind,
      observationPctAchieved,
    };
  });

  const batchCodeRows = await pool.query<mysql.RowDataPacket[]>(
    `SELECT DISTINCT
       o.normalized_batch_code AS batch_code,
       o.normalized_centre_code AS centre_code
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.normalized_batch_code IS NOT NULL
     UNION
     SELECT DISTINCT
       s.normalized_batch_code AS batch_code,
       s.normalized_centre_code AS centre_code
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     WHERE ${sessWhere} AND s.normalized_batch_code IS NOT NULL`,
    [...params, ...sessParams]
  ).then(res => res[0]).catch(() => [] as mysql.RowDataPacket[]);

  const pilotBatchSet = new Set<string>();
  const controlBatchSet = new Set<string>();
  const otherBatchSet = new Set<string>();

  for (const ae of aeMembers) {
    const batchSummary = aeCtx.getAeBatchSummary(ae.aeEmail);
    if (batchSummary) {
      for (const b of batchSummary.pilotBatchCodes) {
        const norm = normalizeCode(b);
        if (norm) pilotBatchSet.add(norm);
      }
      for (const b of batchSummary.controlBatchCodes) {
        const norm = normalizeCode(b);
        if (norm) controlBatchSet.add(norm);
      }
    }
  }

  for (const r of batchCodeRows) {
    const batchCode = r.batch_code ? String(r.batch_code) : null;
    const centreCode = r.centre_code ? String(r.centre_code) : null;
    const normBatch = normalizeCode(batchCode);
    if (!normBatch) continue;

    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    if (tag && tag.isPilot) {
      pilotBatchSet.add(normBatch);
    } else if (tag && tag.isControl) {
      controlBatchSet.add(normBatch);
    } else {
      const isGlobalPilot = aeCtx.pilotBatches.some(pb => normalizeCode(pb.normalizedBatchCode) === normBatch);
      const isGlobalControl = aeCtx.controlBatches.some(cb => normalizeCode(cb.normalizedBatchCode) === normBatch);
      if (isGlobalPilot) {
        pilotBatchSet.add(normBatch);
      } else if (isGlobalControl) {
        controlBatchSet.add(normBatch);
      } else {
        otherBatchSet.add(normBatch);
      }
    }
  }

  for (const b of pilotBatchSet) otherBatchSet.delete(b);
  for (const b of controlBatchSet) otherBatchSet.delete(b);

  const pilotBatchCount = pilotBatchSet.size;
  const controlBatchCount = controlBatchSet.size;
  const otherBatchCount = otherBatchSet.size;

  return {
    aeMembers,
    trainerRows,
    detailedRows,
    detailedPeriod: {
      ...detailedPeriod,
      expectedPerAe: expectedPerAeDetailed,
      effectiveStartDate: effectiveStart,
      effectiveEndDate: effectiveEnd,
    },
    summary: {
      totalObservationsDone,
      totalTarget,
      achievedPercentage,
      perAeTarget,
      aeMemberCount,
      effectiveStartDate: effectiveStart,
      effectiveEndDate: effectiveEnd,
      workingDays: dayBreakdown.workingDays,
      monToFriDays: dayBreakdown.monToFriDays,
      weekendDays: dayBreakdown.weekendDays,
      cappedExtraDays: dayBreakdown.cappedExtraDays,
      totalCalendarDays: dayBreakdown.totalCalendarDays,
      pilotBatchCount,
      controlBatchCount,
      otherBatchCount,
    },
  };
}

export async function getTrainerAnalytics(filters: AnalyticsFilters, user: AuthUser) {
  await ensureSchemaInitialized();
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const effectiveFilters: AnalyticsFilters =
    user.role === 'AE_MEMBER' ? { ...filters, aeMember: user.email } : filters;
  const { whereSql, params } = buildObservationWhere(effectiveFilters, user, aeCtx);
  const sessFilters = effectiveFilters;
  const { whereSql: sessWhere, params: sessParams } = buildSessionWhere(sessFilters, aeCtx);

  const [metaRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       normalized_email,
       COALESCE(MAX(name), MAX(email), normalized_email) AS trainer_name,
       MAX(employee_code) AS employee_code,
       MAX(role) AS role,
       MAX(state) AS state,
       MAX(centre_code) AS centre_code
     FROM (
       SELECT normalized_email, email, name, employee_code, role, state, centre_code
       FROM trainers
       WHERE is_active = 1 AND normalized_email IS NOT NULL
       UNION ALL
       SELECT normalized_email, email, name, employee_code, role, state, centre_code
       FROM ae_members
       WHERE is_active = 1 AND normalized_email IS NOT NULL
     ) tr_meta
     GROUP BY normalized_email`
  );

  const metaMap = new Map<
    string,
    {
      trainerName: string;
      employeeCode: string | null;
      role: string | null;
      state: string | null;
      centreCode: string | null;
    }
  >();
  for (const m of metaRows) {
    const email = m.normalized_email ? String(m.normalized_email) : '';
    if (!email) continue;
    metaMap.set(email, {
      trainerName: m.trainer_name ? String(m.trainer_name) : email,
      employeeCode: m.employee_code ? String(m.employee_code) : null,
      role: m.role ? String(m.role) : null,
      state: m.state ? String(m.state) : null,
      centreCode: m.centre_code ? String(m.centre_code) : null,
    });
  }

  const [sessBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       s.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), MAX(s.trainer_email), s.normalized_trainer_email) AS trainer_name,
       MAX(tr.employee_code) AS employee_code,
       MAX(tr.state) AS state,
       COALESCE(MAX(tr.centre_code), MAX(s.centre_code)) AS centre_code,
       s.normalized_batch_code AS batch_code,
       s.normalized_centre_code AS norm_centre_code,
       GROUP_CONCAT(DISTINCT NULLIF(TRIM(s.batch_status), '') ORDER BY s.slot_date DESC SEPARATOR '|||') AS batch_statuses,
       COUNT(*) AS scheduled_classes,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS conducted_classes
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     WHERE ${sessWhere} AND s.normalized_trainer_email IS NOT NULL
     GROUP BY s.normalized_trainer_email, s.normalized_batch_code, s.normalized_centre_code`,
    sessParams
  );

  const [obsBatchRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), MAX(o.trainer_email), o.normalized_trainer_email) AS trainer_name,
       MAX(tr.employee_code) AS employee_code,
       COALESCE(MAX(tr.state), MAX(ae.state)) AS state,
       COALESCE(MAX(tr.centre_code), MAX(o.centre_code)) AS centre_code,
       o.normalized_batch_code AS batch_code,
       o.normalized_centre_code AS norm_centre_code,
       COALESCE(NULLIF(o.normalized_observer_email, ''), LOWER(TRIM(o.observer_email))) AS observer_email,
       COUNT(*) AS obs_count
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql} AND o.normalized_trainer_email IS NOT NULL
     GROUP BY
       o.normalized_trainer_email,
       o.normalized_batch_code,
       o.normalized_centre_code,
       COALESCE(NULLIF(o.normalized_observer_email, ''), LOWER(TRIM(o.observer_email)))`,
    params
  );

  // If AE Name filter is active and that AE observed a trainer on a batch whose sessions weren't aligned to that AE,
  // include scheduled/conducted counts for those observed (trainer, batch) pairs under the same non-AE filters.
  let extraSessRows: mysql.RowDataPacket[] = [];
  if (sessFilters.aeMember) {
    const existingPairKeys = new Set<string>();
    for (const s of sessBatchRows) {
      const te = s.trainer_email ? String(s.trainer_email) : '';
      const bc = s.batch_code ? String(s.batch_code) : '';
      if (te && bc) existingPairKeys.add(`${te}::${bc}`);
    }
    const missingPairs: Array<{ trainerEmail: string; batchCode: string }> = [];
    const seenMissing = new Set<string>();
    for (const o of obsBatchRows) {
      const te = o.trainer_email ? String(o.trainer_email) : '';
      const bc = o.batch_code ? String(o.batch_code) : '';
      if (!te || !bc) continue;
      const pk = `${te}::${bc}`;
      if (!existingPairKeys.has(pk) && !seenMissing.has(pk)) {
        seenMissing.add(pk);
        missingPairs.push({ trainerEmail: te, batchCode: bc });
      }
    }
    if (missingPairs.length > 0) {
      const { aeMember: _ignoredAe, ...nonAeFilters } = sessFilters;
      const { whereSql: nonAeWhere, params: nonAeParams } = buildSessionWhere(nonAeFilters, aeCtx);
      const pairClauses = missingPairs.map(() => '(s.normalized_trainer_email = ? AND s.normalized_batch_code = ?)').join(' OR ');
      const pairParams = missingPairs.flatMap((p) => [p.trainerEmail, p.batchCode]);
      const [rowsExtra] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT
           s.normalized_trainer_email AS trainer_email,
           COALESCE(MAX(tr.name), MAX(s.trainer_email), s.normalized_trainer_email) AS trainer_name,
           MAX(tr.employee_code) AS employee_code,
           MAX(tr.state) AS state,
           COALESCE(MAX(tr.centre_code), MAX(s.centre_code)) AS centre_code,
           s.normalized_batch_code AS batch_code,
           s.normalized_centre_code AS norm_centre_code,
           GROUP_CONCAT(DISTINCT NULLIF(TRIM(s.batch_status), '') ORDER BY s.slot_date DESC SEPARATOR '|||') AS batch_statuses,
           COUNT(*) AS scheduled_classes,
           SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS conducted_classes
         FROM scheduled_sessions s
         LEFT JOIN trainers tr ON tr.id = s.trainer_id
         WHERE ${nonAeWhere} AND (${pairClauses})
         GROUP BY s.normalized_trainer_email, s.normalized_batch_code, s.normalized_centre_code`,
        [...nonAeParams, ...pairParams]
      );
      extraSessRows = rowsExtra;
    }
  }

  // Authoritative Batch Status from uploaded AE Tracking Sheet (fallback to scheduled_sessions if missing)
  const [trackingBatchStatusRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       normalized_batch_code AS batch_code,
       normalized_centre_code AS centre_code,
       GROUP_CONCAT(DISTINCT NULLIF(TRIM(batch_status), '') ORDER BY id DESC SEPARATOR '|||') AS batch_statuses
     FROM ae_tracking_sheet
     WHERE is_active = 1
       AND normalized_batch_code IS NOT NULL
       AND batch_status IS NOT NULL
       AND TRIM(batch_status) <> ''
     GROUP BY normalized_batch_code, normalized_centre_code`
  );
  const trackingExactStatusMap = new Map<string, string[]>();
  const trackingBatchStatusMap = new Map<string, Set<string>>();
  for (const row of trackingBatchStatusRows) {
    const bc = row.batch_code ? String(row.batch_code) : '';
    const cc = row.centre_code ? String(row.centre_code) : '';
    if (!bc || !row.batch_statuses) continue;
    const parts = String(row.batch_statuses)
      .split('|||')
      .map((v) => v.trim())
      .filter(Boolean);
    if (parts.length === 0) continue;
    if (cc) {
      trackingExactStatusMap.set(`${bc}::${cc}`, parts);
    }
    if (!trackingBatchStatusMap.has(bc)) {
      trackingBatchStatusMap.set(bc, new Set());
    }
    const bucket = trackingBatchStatusMap.get(bc)!;
    for (const p of parts) bucket.add(p);
  }

  const [allBatchStatusRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       normalized_batch_code AS batch_code,
       GROUP_CONCAT(DISTINCT NULLIF(TRIM(batch_status), '') ORDER BY slot_date DESC SEPARATOR '|||') AS batch_statuses
     FROM scheduled_sessions
     WHERE is_active = 1
       AND normalized_batch_code IS NOT NULL
       AND batch_status IS NOT NULL
       AND TRIM(batch_status) <> ''
     GROUP BY normalized_batch_code`
  );
  const fallbackBatchStatusMap = new Map<string, string[]>();
  for (const row of allBatchStatusRows) {
    const bc = row.batch_code ? String(row.batch_code) : '';
    if (!bc || !row.batch_statuses) continue;
    const parts = String(row.batch_statuses)
      .split('|||')
      .map((v) => v.trim())
      .filter(Boolean);
    if (parts.length > 0) fallbackBatchStatusMap.set(bc, parts);
  }

  const resolveBatchStatuses = (
    batchCode: string | null,
    normCentreCode: string | null,
    sessionRowStatuses: string[]
  ): string[] => {
    if (batchCode) {
      if (normCentreCode) {
        const exact = trackingExactStatusMap.get(`${batchCode}::${normCentreCode}`);
        if (exact && exact.length > 0) return exact;
      }
      const byBatch = trackingBatchStatusMap.get(batchCode);
      if (byBatch && byBatch.size > 0) return Array.from(byBatch);
    }
    if (sessionRowStatuses.length > 0) return sessionRowStatuses;
    if (batchCode) return fallbackBatchStatusMap.get(batchCode) || [];
    return [];
  };

  interface TrainerAccum {
    trainerEmail: string;
    trainerName: string;
    employeeCode: string | null;
    state: string | null;
    centreCode: string | null;
    rawPilotBatchStatuses: Set<string>;
    rawPilotScheduled: number;
    rawPilotConducted: number;
    rawPilotObsCount: number;
    rawPilotObservers: Set<string>;
    rawControlBatchStatuses: Set<string>;
    rawControlScheduled: number;
    rawControlConducted: number;
    rawControlObsCount: number;
    rawControlObservers: Set<string>;
    rawOtherBatchStatuses: Set<string>;
    rawOtherScheduled: number;
    rawOtherConducted: number;
    rawOtherObsCount: number;
    rawOtherObservers: Set<string>;
  }

  const trainerMap = new Map<string, TrainerAccum>();

  const ensureTrainer = (
    email: string,
    rowName?: unknown,
    rowEmpCode?: unknown,
    rowState?: unknown,
    rowCentre?: unknown
  ): TrainerAccum => {
    const meta = metaMap.get(email);
    let entry = trainerMap.get(email);
    if (!entry) {
      const candidateName = cleanString(rowName);
      entry = {
        trainerEmail: email,
        trainerName: meta?.trainerName || candidateName || email,
        employeeCode: meta?.employeeCode || cleanString(rowEmpCode),
        state: meta?.state || cleanString(rowState),
        centreCode: meta?.centreCode || cleanString(rowCentre),
        rawPilotBatchStatuses: new Set(),
        rawPilotScheduled: 0,
        rawPilotConducted: 0,
        rawPilotObsCount: 0,
        rawPilotObservers: new Set(),
        rawControlBatchStatuses: new Set(),
        rawControlScheduled: 0,
        rawControlConducted: 0,
        rawControlObsCount: 0,
        rawControlObservers: new Set(),
        rawOtherBatchStatuses: new Set(),
        rawOtherScheduled: 0,
        rawOtherConducted: 0,
        rawOtherObsCount: 0,
        rawOtherObservers: new Set(),
      };
      trainerMap.set(email, entry);
    } else {
      if (entry.trainerName === email && cleanString(rowName)) {
        entry.trainerName = cleanString(rowName)!;
      }
      if (!entry.employeeCode && cleanString(rowEmpCode)) {
        entry.employeeCode = cleanString(rowEmpCode);
      }
      if (!entry.state && cleanString(rowState)) {
        entry.state = cleanString(rowState);
      }
      if (!entry.centreCode && cleanString(rowCentre)) {
        entry.centreCode = cleanString(rowCentre);
      }
    }
    return entry;
  };

  for (const s of [...sessBatchRows, ...extraSessRows]) {
    const email = s.trainer_email ? String(s.trainer_email) : '';
    if (!email) continue;
    const entry = ensureTrainer(email, s.trainer_name, s.employee_code, s.state, s.centre_code);
    const batchCode = s.batch_code ? String(s.batch_code) : null;
    const centreCode = s.norm_centre_code ? String(s.norm_centre_code) : null;
    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    const scheduled = Number(s.scheduled_classes || 0);
    const conducted = Number(s.conducted_classes || 0);
    const rawSessStatuses = s.batch_statuses
      ? String(s.batch_statuses)
          .split('|||')
          .map((v) => v.trim())
          .filter(Boolean)
      : [];
    const rowStatuses = resolveBatchStatuses(batchCode, centreCode, rawSessStatuses);

    if (tag?.isPilot) {
      for (const st of rowStatuses) entry.rawPilotBatchStatuses.add(st);
      entry.rawPilotScheduled += scheduled;
      entry.rawPilotConducted += conducted;
    } else if (tag?.isControl) {
      for (const st of rowStatuses) entry.rawControlBatchStatuses.add(st);
      entry.rawControlScheduled += scheduled;
      entry.rawControlConducted += conducted;
    } else {
      for (const st of rowStatuses) entry.rawOtherBatchStatuses.add(st);
      entry.rawOtherScheduled += scheduled;
      entry.rawOtherConducted += conducted;
    }
  }

  for (const o of obsBatchRows) {
    const email = o.trainer_email ? String(o.trainer_email) : '';
    if (!email) continue;
    const entry = ensureTrainer(email, o.trainer_name, o.employee_code, o.state, o.centre_code);
    const batchCode = o.batch_code ? String(o.batch_code) : null;
    const centreCode = o.norm_centre_code ? String(o.norm_centre_code) : null;
    const tag = aeCtx.getBatchTag(batchCode, centreCode);
    const obsCount = Number(o.obs_count || 0);
    const rawObserver = cleanString(o.observer_email);
    const observerDisplay = rawObserver ? aeCtx.getAeDisplayName(rawObserver) || rawObserver : null;
    const resolvedStatuses = resolveBatchStatuses(batchCode, centreCode, []);

    if (tag?.isPilot) {
      for (const st of resolvedStatuses) entry.rawPilotBatchStatuses.add(st);
      entry.rawPilotObsCount += obsCount;
      if (observerDisplay) entry.rawPilotObservers.add(observerDisplay);
    } else if (tag?.isControl) {
      for (const st of resolvedStatuses) entry.rawControlBatchStatuses.add(st);
      entry.rawControlObsCount += obsCount;
      if (observerDisplay) entry.rawControlObservers.add(observerDisplay);
    } else {
      for (const st of resolvedStatuses) entry.rawOtherBatchStatuses.add(st);
      entry.rawOtherObsCount += obsCount;
      if (observerDisplay) entry.rawOtherObservers.add(observerDisplay);
    }
  }

  const rows = Array.from(trainerMap.values()).map((entry) => {
    const inPilot =
      entry.rawPilotScheduled > 0 || entry.rawPilotConducted > 0 || entry.rawPilotObsCount > 0;
    const inControl =
      !inPilot &&
      (entry.rawControlScheduled > 0 || entry.rawControlConducted > 0 || entry.rawControlObsCount > 0);

    const pilotBatchStatus = inPilot ? Array.from(entry.rawPilotBatchStatuses) : [];
    const pilotBatchScheduled = inPilot ? entry.rawPilotScheduled : 0;
    const pilotBatchConducted = inPilot ? entry.rawPilotConducted : 0;
    const pilotBatchObservations = inPilot
      ? entry.rawPilotObsCount + entry.rawControlObsCount + entry.rawOtherObsCount
      : 0;
    const pilotBatchObservedBy = inPilot
      ? Array.from(
          new Set([
            ...entry.rawPilotObservers,
            ...entry.rawControlObservers,
            ...entry.rawOtherObservers,
          ])
        ).sort()
      : [];

    // If trainer already is in Pilot Batch, don't consider under Control Batch
    const controlBatchStatus = inControl ? Array.from(entry.rawControlBatchStatuses) : [];
    const controlBatchScheduled = inControl ? entry.rawControlScheduled : 0;
    const controlBatchConducted = inControl ? entry.rawControlConducted : 0;
    const controlBatchObservations = inControl
      ? entry.rawControlObsCount + entry.rawOtherObsCount
      : 0;
    const controlBatchObservedBy = inControl
      ? Array.from(new Set([...entry.rawControlObservers, ...entry.rawOtherObservers])).sort()
      : [];

    // If trainer already is in Pilot Batch or Control Batch, don't consider under Other Batch
    const inOther = !inPilot && !inControl;
    const otherBatchStatus = inOther ? Array.from(entry.rawOtherBatchStatuses) : [];
    const otherBatchScheduled = inOther ? entry.rawOtherScheduled : 0;
    const otherBatchConducted = inOther ? entry.rawOtherConducted : 0;
    const otherBatchObservations = inOther ? entry.rawOtherObsCount : 0;
    const otherBatchObservedBy = inOther ? Array.from(entry.rawOtherObservers).sort() : [];

    return {
      trainerEmail: entry.trainerEmail,
      trainerName: entry.trainerName,
      employeeCode: entry.employeeCode,
      state: entry.state,
      centreCode: entry.centreCode,
      trainerCategory: inPilot ? ('Pilot' as const) : inControl ? ('Control' as const) : ('Other' as const),
      pilotBatchStatus,
      pilotBatchScheduled,
      pilotBatchConducted,
      pilotBatchObservations,
      pilotBatchObservedBy,
      controlBatchStatus,
      controlBatchScheduled,
      controlBatchConducted,
      controlBatchObservations,
      controlBatchObservedBy,
      otherBatchStatus,
      otherBatchScheduled,
      otherBatchConducted,
      otherBatchObservations,
      otherBatchObservedBy,
    };
  });

  rows.sort((a, b) => {
    const aTotal = a.pilotBatchScheduled + a.controlBatchScheduled + a.otherBatchScheduled;
    const bTotal = b.pilotBatchScheduled + b.controlBatchScheduled + b.otherBatchScheduled;
    return bTotal - aTotal || a.trainerName.localeCompare(b.trainerName);
  });

  return rows;
}

export async function getCentreAndStateAnalytics(filters: AnalyticsFilters, user: AuthUser) {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const { whereSql, params } = buildObservationWhere(filters, user, aeCtx);
  const { whereSql: sessWhere, params: sessParams } = buildSessionWhere(filters, aeCtx);

  const [obsByCentre] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(o.normalized_centre_code, tr.normalized_centre_code, 'UNASSIGNED') AS centre_code,
       COALESCE(MAX(tr.state), MAX(ae.state), 'Unmapped State') AS state,
       COUNT(*) AS total_observations,
       COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers_observed,
       COUNT(DISTINCT CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN m.scheduled_session_id END) AS unique_classes_observed,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_score_pct
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY COALESCE(o.normalized_centre_code, tr.normalized_centre_code, 'UNASSIGNED')`,
    params
  );

  const [sessByCentre] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(s.normalized_centre_code, 'UNASSIGNED') AS centre_code,
       COALESCE(MAX(tr.state), 'Unmapped State') AS state,
       COUNT(*) AS total_scheduled_classes,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS eligible_conducted_classes,
       COUNT(DISTINCT CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} AND m.id IS NOT NULL THEN s.id END) AS unique_observed_sessions
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     LEFT JOIN observation_session_matches m
       ON m.scheduled_session_id = s.id AND m.matching_status IN ('Matched – Confirmed', 'Matched – Partial')
     WHERE ${sessWhere}
     GROUP BY COALESCE(s.normalized_centre_code, 'UNASSIGNED')`,
    sessParams
  );

  const [alignByCentre] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COALESCE(normalized_centre_code, 'UNASSIGNED') AS centre_code,
       MAX(state) AS state,
       GROUP_CONCAT(DISTINCT normalized_ae_email) AS ae_emails,
       COUNT(DISTINCT normalized_email) AS total_trainers
     FROM ae_members
     WHERE is_active = 1
     GROUP BY COALESCE(normalized_centre_code, 'UNASSIGNED')`
  );

  interface CentreMetric {
    centreCode: string;
    state: string;
    totalAeMembers: number;
    totalTrainers: number;
    pilotBatchesCount: number;
    controlBatchesCount: number;
    totalScheduledClasses: number;
    eligibleConductedClasses: number;
    totalObservations: number;
    uniqueTrainersObserved: number;
    uniqueClassesObserved: number;
    observationCoveragePercentage: number;
    avgScorePct: number | null;
  }

  interface StateMetric {
    state: string;
    centresCount: number;
    totalAeMembers: number;
    totalTrainers: number;
    pilotBatchesCount: number;
    controlBatchesCount: number;
    totalScheduledClasses: number;
    eligibleConductedClasses: number;
    totalObservations: number;
    uniqueTrainersObserved: number;
    uniqueClassesObserved: number;
    observationCoveragePercentage: number;
  }

  const centreMap = new Map<string, CentreMetric>();
  const centreAeSets = new Map<string, Set<string>>();
  const ensureCentre = (code: string, state: string): CentreMetric => {
    if (!centreMap.has(code)) {
      centreMap.set(code, {
        centreCode: code,
        state: state || 'Unmapped State',
        totalAeMembers: 0,
        totalTrainers: 0,
        pilotBatchesCount: 0,
        controlBatchesCount: 0,
        totalScheduledClasses: 0,
        eligibleConductedClasses: 0,
        totalObservations: 0,
        uniqueTrainersObserved: 0,
        uniqueClassesObserved: 0,
        observationCoveragePercentage: 0,
        avgScorePct: null,
      });
      centreAeSets.set(code, new Set());
    }
    return centreMap.get(code)!;
  };

  for (const a of alignByCentre) {
    const code = String(a.centre_code);
    const entry = ensureCentre(code, String(a.state || 'Unmapped State'));
    const aeSet = centreAeSets.get(code)!;
    if (a.ae_emails) {
      for (const raw of String(a.ae_emails).split(',')) {
        const key = aeCtx.resolveAeKey(raw);
        if (key) aeSet.add(key);
      }
    }
    entry.totalAeMembers = aeSet.size;
    entry.totalTrainers = Number(a.total_trainers || 0);
  }
  for (const pb of aeCtx.pilotBatches) {
    const code = pb.normalizedCentreCode || 'UNASSIGNED';
    if (filters.centreCode && code !== normalizeCode(filters.centreCode)) continue;
    const entry = ensureCentre(code, 'Unmapped State');
    entry.pilotBatchesCount += 1;
    if (pb.aeKey) {
      centreAeSets.get(code)!.add(pb.aeKey);
      entry.totalAeMembers = centreAeSets.get(code)!.size;
    }
  }
  for (const cb of aeCtx.controlBatches) {
    const code = cb.normalizedCentreCode || 'UNASSIGNED';
    if (filters.centreCode && code !== normalizeCode(filters.centreCode)) continue;
    const entry = ensureCentre(code, 'Unmapped State');
    entry.controlBatchesCount += 1;
    if (cb.aeKey) {
      centreAeSets.get(code)!.add(cb.aeKey);
      entry.totalAeMembers = centreAeSets.get(code)!.size;
    }
  }
  for (const s of sessByCentre) {
    const entry = ensureCentre(String(s.centre_code), String(s.state || 'Unmapped State'));
    if (entry.state === 'Unmapped State' && s.state) entry.state = String(s.state);
    entry.totalScheduledClasses = Number(s.total_scheduled_classes || 0);
    entry.eligibleConductedClasses = Number(s.eligible_conducted_classes || 0);
    entry.uniqueClassesObserved = Number(s.unique_observed_sessions || 0);
  }
  for (const o of obsByCentre) {
    const entry = ensureCentre(String(o.centre_code), String(o.state || 'Unmapped State'));
    if (entry.state === 'Unmapped State' && o.state) entry.state = String(o.state);
    entry.totalObservations = Number(o.total_observations || 0);
    entry.uniqueTrainersObserved = Number(o.unique_trainers_observed || 0);
    if (Number(o.unique_classes_observed || 0) > entry.uniqueClassesObserved) {
      entry.uniqueClassesObserved = Number(o.unique_classes_observed || 0);
    }
    entry.avgScorePct = o.avg_score_pct !== null ? Number(o.avg_score_pct) : null;
  }

  const centres: CentreMetric[] = Array.from(centreMap.values())
    .filter((c) => (!filters.state ? true : c.state === filters.state))
    .map((c) => {
      const elig = c.eligibleConductedClasses;
      const uniq = c.uniqueClassesObserved;
      return {
        ...c,
        observationCoveragePercentage: elig > 0 ? Number(((uniq / elig) * 100).toFixed(2)) : 0,
      };
    });

  // Roll up by state
  const stateMap = new Map<string, StateMetric>();
  for (const c of centres) {
    const st = c.state || 'Unmapped State';
    if (!stateMap.has(st)) {
      stateMap.set(st, {
        state: st,
        centresCount: 0,
        totalAeMembers: 0,
        totalTrainers: 0,
        pilotBatchesCount: 0,
        controlBatchesCount: 0,
        totalScheduledClasses: 0,
        eligibleConductedClasses: 0,
        totalObservations: 0,
        uniqueTrainersObserved: 0,
        uniqueClassesObserved: 0,
        observationCoveragePercentage: 0,
      });
    }
    const agg = stateMap.get(st)!;
    agg.centresCount += 1;
    agg.totalAeMembers += c.totalAeMembers;
    agg.totalTrainers += c.totalTrainers;
    agg.pilotBatchesCount += c.pilotBatchesCount;
    agg.controlBatchesCount += c.controlBatchesCount;
    agg.totalScheduledClasses += c.totalScheduledClasses;
    agg.eligibleConductedClasses += c.eligibleConductedClasses;
    agg.totalObservations += c.totalObservations;
    agg.uniqueTrainersObserved += c.uniqueTrainersObserved;
    agg.uniqueClassesObserved += c.uniqueClassesObserved;
  }

  const states: StateMetric[] = Array.from(stateMap.values()).map((s) => {
    const elig = s.eligibleConductedClasses;
    const uniq = s.uniqueClassesObserved;
    return {
      ...s,
      observationCoveragePercentage: elig > 0 ? Number(((uniq / elig) * 100).toFixed(2)) : 0,
    };
  });

  return {
    centres: centres.sort((a, b) => b.totalObservations - a.totalObservations || (b.pilotBatchesCount + b.controlBatchesCount) - (a.pilotBatchesCount + a.controlBatchesCount)),
    states: states.sort((a, b) => b.totalObservations - a.totalObservations || (b.pilotBatchesCount + b.controlBatchesCount) - (a.pilotBatchesCount + a.controlBatchesCount)),
  };
}

export async function getObservationMatrix(filters: AnalyticsFilters, user: AuthUser) {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const { whereSql, params } = buildObservationWhere(filters, user, aeCtx);

  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_observer_email AS ae_email,
       o.normalized_trainer_email AS trainer_email,
       COALESCE(MAX(tr.name), o.normalized_trainer_email) AS trainer_name,
       COUNT(*) AS obs_count
     FROM dbl_observations o
     ${OBS_JOINS}
     WHERE ${whereSql}
     GROUP BY o.normalized_observer_email, o.normalized_trainer_email
     ORDER BY o.normalized_observer_email, COALESCE(MAX(tr.name), o.normalized_trainer_email)`,
    params
  );

  const aeMap = new Map<string, { email: string; name: string; total: number }>();
  const trainerMap = new Map<string, { email: string; name: string; total: number }>();
  const cells: Record<string, Record<string, number>> = {};
  let grandTotal = 0;

  for (const r of rows) {
    const rawAe = String(r.ae_email || '');
    const aeKey = aeCtx.resolveAeKey(rawAe) || rawAe;
    const aeName = aeCtx.getAeDisplayName(aeKey) || aeKey;
    const trEmail = String(r.trainer_email);
    const trName = String(r.trainer_name || trEmail);
    const count = Number(r.obs_count);

    if (!aeMap.has(aeKey)) aeMap.set(aeKey, { email: aeKey, name: aeName, total: 0 });
    if (!trainerMap.has(trEmail)) trainerMap.set(trEmail, { email: trEmail, name: trName, total: 0 });

    aeMap.get(aeKey)!.total += count;
    trainerMap.get(trEmail)!.total += count;
    grandTotal += count;

    if (!cells[aeKey]) cells[aeKey] = {};
    cells[aeKey][trEmail] = (cells[aeKey][trEmail] || 0) + count;
  }

  return {
    aeMembers: Array.from(aeMap.values()).sort((a, b) => b.total - a.total),
    trainers: Array.from(trainerMap.values()).sort((a, b) => b.total - a.total),
    cells,
    grandTotal,
  };
}

export async function getSessionMonitoringSummary(
  filters: AnalyticsFilters,
  page = 1,
  pageSize = 25
) {
  await ensureSchemaInitialized();
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const { whereSql, params } = buildSessionWhere(filters, aeCtx);
  const offset = (Math.max(1, page) - 1) * pageSize;

  const [summaryRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       COUNT(*) AS total_scheduled,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS classes_conducted,
       SUM(CASE WHEN NOT ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS classes_not_conducted,
       COUNT(DISTINCT CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN s.id END) AS classes_with_observations,
       COUNT(DISTINCT CASE WHEN m.matching_status IN ('Multiple Session Matches', 'Requires Manual Verification', 'Batch Code Mismatch', 'Date Mismatch') THEN s.id END) AS classes_uncertain_matching,
       COUNT(DISTINCT CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} AND m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN s.id END) AS eligible_observed_sessions,
       COUNT(m.id) AS total_linked_observations
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     LEFT JOIN observation_session_matches m ON m.scheduled_session_id = s.id
     WHERE ${whereSql}`,
    params
  );

  const summary = summaryRows[0] || {};
  const totalScheduled = Number(summary.total_scheduled || 0);
  const conducted = Number(summary.classes_conducted || 0);
  const withObs = Number(summary.classes_with_observations || 0);
  const eligibleObs = Number(summary.eligible_observed_sessions || 0);
  const coveragePct = conducted > 0 ? Number(((eligibleObs / conducted) * 100).toFixed(2)) : 0;

  const [sessionRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       s.id, DATE_FORMAT(s.slot_date, '%Y-%m-%d') AS slot_date, s.trainer_email,
       COALESCE(MAX(tr.name), s.trainer_email) AS trainer_name,
       s.batch_code, s.normalized_batch_code, s.centre_code, s.normalized_centre_code,
       s.program_name, s.batch_status, s.actual_status,
       s.scheduled_start_time, s.actual_start_time, s.scheduled_end_time, s.actual_end_time,
       s.form_status,
       COUNT(m.id) AS observation_count,
       GROUP_CONCAT(DISTINCT m.matching_status SEPARATOR ', ') AS matching_statuses
     FROM scheduled_sessions s
     LEFT JOIN trainers tr ON tr.id = s.trainer_id
     LEFT JOIN observation_session_matches m ON m.scheduled_session_id = s.id
     WHERE ${whereSql}
     GROUP BY s.id
     ORDER BY s.slot_date DESC, s.id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  const batchCodes = Array.from(
    new Set(
      sessionRows
        .map((r) => (r.normalized_batch_code ? String(r.normalized_batch_code) : normalizeCode(r.batch_code)))
        .filter((v): v is string => Boolean(v))
    )
  );
  const trackingExact = new Map<string, string>();
  const trackingByBatch = new Map<string, string>();
  if (batchCodes.length > 0) {
    const placeholders = batchCodes.map(() => '?').join(', ');
    const [trkRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         normalized_batch_code AS batch_code,
         normalized_centre_code AS centre_code,
         GROUP_CONCAT(DISTINCT NULLIF(TRIM(batch_status), '') ORDER BY id DESC SEPARATOR ', ') AS batch_statuses
       FROM ae_tracking_sheet
       WHERE is_active = 1
         AND normalized_batch_code IN (${placeholders})
         AND batch_status IS NOT NULL
         AND TRIM(batch_status) <> ''
       GROUP BY normalized_batch_code, normalized_centre_code`,
      batchCodes
    );
    const aggByBatch = new Map<string, Set<string>>();
    for (const tr of trkRows) {
      const bc = tr.batch_code ? String(tr.batch_code) : '';
      const cc = tr.centre_code ? String(tr.centre_code) : '';
      const bs = tr.batch_statuses ? String(tr.batch_statuses).trim() : '';
      if (!bc || !bs) continue;
      if (cc) trackingExact.set(`${bc}::${cc}`, bs);
      if (!aggByBatch.has(bc)) aggByBatch.set(bc, new Set());
      for (const part of bs.split(',')) {
        const trimmed = part.trim();
        if (trimmed) aggByBatch.get(bc)!.add(trimmed);
      }
    }
    for (const [bc, set] of aggByBatch.entries()) {
      trackingByBatch.set(bc, Array.from(set).join(', '));
    }
  }

  return {
    summary: {
      totalScheduledClasses: totalScheduled,
      classesConducted: conducted,
      classesNotConducted: Number(summary.classes_not_conducted || 0),
      classesWithObservations: withObs,
      classesWithoutObservations: Math.max(0, conducted - eligibleObs),
      classesWithUncertainMatching: Number(summary.classes_uncertain_matching || 0),
      totalLinkedObservations: Number(summary.total_linked_observations || 0),
      observationCoveragePercentage: coveragePct,
    },
    rows: sessionRows.map((r) => {
      const normBatch = r.normalized_batch_code
        ? String(r.normalized_batch_code)
        : normalizeCode(r.batch_code);
      const normCentre = r.normalized_centre_code
        ? String(r.normalized_centre_code)
        : normalizeCode(r.centre_code);
      const trackingStatus =
        normBatch && normCentre
          ? trackingExact.get(`${normBatch}::${normCentre}`) || trackingByBatch.get(normBatch)
          : normBatch
            ? trackingByBatch.get(normBatch)
            : undefined;
      const batchTag = aeCtx.getBatchTag(
        r.batch_code ? String(r.batch_code) : null,
        r.centre_code ? String(r.centre_code) : null
      );
      return {
        ...r,
        batch_status: trackingStatus || r.batch_status,
        observation_count: Number(r.observation_count || 0),
        batch_category: batchTag ? batchTag.batchCategory : null,
        observing_ae_name: batchTag && batchTag.aeNames.length > 0 ? batchTag.aeNames.join(', ') : null,
      };
    }),
    pagination: { page, pageSize, total: totalScheduled },
  };
}

export async function getPilotControlBatchReportRows(filters: AnalyticsFilters, user: AuthUser) {
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);

  const selectedAeKey =
    user.role === 'AE_MEMBER'
      ? aeCtx.resolveAeKey(user.email)
      : filters.aeMember && !/^\d+$/.test(filters.aeMember)
        ? aeCtx.resolveAeKey(filters.aeMember)
        : null;
  const normCentreFilter = filters.centreCode ? normalizeCode(filters.centreCode) : null;
  const batchSearchFilter = filters.batchCode ? normalizeCode(filters.batchCode) : null;

  const [obsStats] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       o.normalized_batch_code AS batch_code,
       COUNT(*) AS obs_count,
       ROUND(AVG(o.total_achieved_percentage), 2) AS avg_score_pct
     FROM dbl_observations o
     WHERE o.is_active = 1 AND o.normalized_batch_code IS NOT NULL
     GROUP BY o.normalized_batch_code`
  );
  const obsByBatch = new Map<string, { count: number; avgScorePct: number | null }>();
  for (const r of obsStats) {
    obsByBatch.set(String(r.batch_code), {
      count: Number(r.obs_count || 0),
      avgScorePct: r.avg_score_pct !== null ? Number(r.avg_score_pct) : null,
    });
  }

  const [sessStats] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       s.normalized_batch_code AS batch_code,
       COUNT(*) AS scheduled_classes,
       SUM(CASE WHEN ${ELIGIBLE_CONDUCTED_SQL} THEN 1 ELSE 0 END) AS conducted_classes
     FROM scheduled_sessions s
     WHERE s.is_active = 1 AND s.normalized_batch_code IS NOT NULL
     GROUP BY s.normalized_batch_code`
  );
  const sessByBatch = new Map<string, { scheduled: number; conducted: number }>();
  for (const s of sessStats) {
    sessByBatch.set(String(s.batch_code), {
      scheduled: Number(s.scheduled_classes || 0),
      conducted: Number(s.conducted_classes || 0),
    });
  }

  const combined = [
    ...aeCtx.pilotBatches.map((b) => ({ ...b, batchType: 'Pilot' as const })),
    ...aeCtx.controlBatches.map((b) => ({ ...b, batchType: 'Control' as const })),
  ];

  return combined
    .filter((b) => {
      if (selectedAeKey && b.aeKey !== selectedAeKey) return false;
      if (normCentreFilter && b.normalizedCentreCode !== normCentreFilter) return false;
      if (batchSearchFilter && !b.normalizedBatchCode.includes(batchSearchFilter)) return false;
      return true;
    })
    .map((b) => {
      const obs = obsByBatch.get(b.normalizedBatchCode);
      const sess = sessByBatch.get(b.normalizedBatchCode);
      const aeEmail = aeCtx.getAeEmail(b.aeKey);
      return {
        batchType: b.batchType,
        centreCode: b.centreCode || b.normalizedCentreCode || '',
        batchCode: b.batchCode,
        aeName: b.aeName,
        aeEmail: aeEmail || '',
        scheduledClasses: sess?.scheduled ?? 0,
        conductedClasses: sess?.conducted ?? 0,
        observationsDone: obs?.count ?? 0,
        avgScorePct: obs?.avgScorePct ?? null,
        createdAt: b.createdAt || '',
      };
    });
}

