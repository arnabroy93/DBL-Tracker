import { Router, type Response } from 'express';
import ExcelJS from 'exceljs';
import mysql from 'mysql2/promise';
import { ensureSchemaInitialized, getPool } from '../db/pool.ts';
import { type AuthRequest, type AuthUser, recordAuditLog, requireAuth } from '../utils/auth.ts';
import { cleanString, normalizeAeEmail, normalizeCode } from '../utils/normalize.ts';
import {
  formatEntryTypeLabel,
  getLateByMinutes,
  isLateEntryTime,
  LATE_ENTRY_CUTOFF_LABEL,
  LATE_ENTRY_MESSAGE,
  LATE_ENTRY_WINDOW_LABEL,
  validateAndNormalizeDuration,
  validateAndNormalizeTiming,
} from '../utils/taskTiming.ts';
import { type AeIdentityContext, loadAeIdentityContext } from '../services/aeIdentityService.ts';

const router = Router();

export const TASK_TYPES = [
  'Observation',
  'Backup Observation',
  'Meeting',
  'Training',
  'Interview',
  'Mock Interview',
  'Other Activity',
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const TASK_BATCH_TYPES = ['Pilot', 'Control', 'Other'] as const;
export type TaskBatchType = (typeof TASK_BATCH_TYPES)[number];

export const TASK_STATUSES = [
  'Pending',
  'Completed',
  'Done the planned',
  'Rescheduled By Trainer',
  'Cancel by AE',
  'Cancel by HR',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const NO_BACKUP_SESSION_LABEL = 'No Session Found Against Scheduled Time';

function normalizeTaskStatus(raw: unknown): TaskStatus {
  const s = cleanString(raw);
  if (s === 'Rescheduled') return 'Rescheduled By Trainer';
  if (s && (TASK_STATUSES as readonly string[]).includes(s)) {
    return s as TaskStatus;
  }
  return 'Pending';
}

function isObservationTaskType(taskType: string): boolean {
  return taskType === 'Observation' || taskType === 'Backup Observation';
}

function getCurrentDateYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getStrictAeEmailKeys(user: AuthUser, aeCtx: AeIdentityContext): string[] {
  const rawEmail = user.email.trim().toLowerCase();
  const normEmail = normalizeAeEmail(rawEmail);
  const resolvedKey = aeCtx.resolveAeKey(rawEmail);
  const emailAliases = aeCtx
    .getAllKeysForAe(rawEmail)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.includes('@'));

  return Array.from(
    new Set([rawEmail, normEmail, resolvedKey, ...emailAliases].filter((v): v is string => Boolean(v)))
  );
}

function parseYmdParam(raw: unknown): string | null {
  const s = cleanString(raw);
  if (!s) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function truncateStr(val: string | null, maxLen: number): string | null {
  if (!val) return null;
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function buildTasksWhere(
  query: Record<string, unknown>,
  user: AuthUser,
  aeCtx: AeIdentityContext
): { whereSql: string; params: unknown[] } {
  const clauses: string[] = ['t.is_active = 1'];
  const params: unknown[] = [];

  if (user.role === 'AE_MEMBER') {
    const emailKeys = getStrictAeEmailKeys(user, aeCtx);
    if (emailKeys.length > 0) {
      const placeholders = emailKeys.map(() => '?').join(', ');
      clauses.push(
        `(t.ae_user_id = ? OR LOWER(t.ae_email) IN (${placeholders}) OR t.normalized_ae_email IN (${placeholders}))`
      );
      params.push(user.id, ...emailKeys, ...emailKeys);
    } else {
      clauses.push('t.ae_user_id = ?');
      params.push(user.id);
    }
  } else {
    const aeMemberFilter = cleanString(query.aeMember);
    if (aeMemberFilter) {
      const keys = Array.from(new Set(aeCtx.getAllKeysForAe(aeMemberFilter).filter(Boolean)));
      if (keys.length > 0) {
        clauses.push(`(t.normalized_ae_email IN (${keys.map(() => '?').join(', ')}) OR LOWER(t.ae_name) = LOWER(?))`);
        params.push(...keys, aeMemberFilter);
      } else {
        clauses.push('(t.normalized_ae_email = ? OR LOWER(t.ae_name) LIKE LOWER(?))');
        params.push(normalizeAeEmail(aeMemberFilter) || aeMemberFilter.toLowerCase(), `%${aeMemberFilter}%`);
      }
    }
  }

  const startDate = parseYmdParam(query.startDate);
  const endDate = parseYmdParam(query.endDate);
  const taskType = cleanString(query.taskType);
  const batchType = cleanString(query.batchType);
  const status = cleanString(query.status);
  const entryType = cleanString(query.entryType);
  const centreCode = normalizeCode(query.centreCode);
  const search = cleanString(query.search);

  if (startDate) {
    clauses.push('t.task_date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    clauses.push('t.task_date <= ?');
    params.push(endDate);
  }
  if (taskType && (TASK_TYPES as readonly string[]).includes(taskType)) {
    clauses.push('t.task_type = ?');
    params.push(taskType);
  }
  if (batchType && (TASK_BATCH_TYPES as readonly string[]).includes(batchType)) {
    clauses.push('t.batch_type = ?');
    params.push(batchType);
  }
  if (status && (TASK_STATUSES as readonly string[]).includes(status)) {
    clauses.push("COALESCE(t.status, 'Pending') = ?");
    params.push(status);
  }
  if (entryType) {
    const normEntryType = entryType.toLowerCase();
    if (normEntryType === 'late entry' || normEntryType === 'late') {
      clauses.push('COALESCE(t.is_late_entry, 0) = 1');
    } else if (normEntryType === 'on time' || normEntryType === 'ontime') {
      clauses.push('COALESCE(t.is_late_entry, 0) = 0');
    }
  }
  if (centreCode) {
    clauses.push('t.normalized_centre_code = ?');
    params.push(centreCode);
  }
  if (search) {
    const pat = `%${search}%`;
    clauses.push(
      '(t.ae_name LIKE ? OR t.ae_email LIKE ? OR t.centre_code LIKE ? OR t.batch_code LIKE ? OR t.trainer_name LIKE ? OR t.timing LIKE ? OR t.description LIKE ? OR t.remarks LIKE ? OR t.backup_status LIKE ?)'
    );
    params.push(pat, pat, pat, pat, pat, pat, pat, pat, pat);
  }

  return { whereSql: clauses.join(' AND '), params };
}

async function fetchTaskRows(
  query: Record<string, unknown>,
  user: AuthUser,
  limit = 2000
) {
  await ensureSchemaInitialized();
  const pool = getPool();
  const aeCtx = await loadAeIdentityContext(pool);
  const { whereSql, params } = buildTasksWhere(query, user, aeCtx);

  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT
       t.id,
       DATE_FORMAT(t.task_date, '%Y-%m-%d') AS task_date,
       t.ae_user_id,
       t.ae_name,
       t.ae_email,
       t.normalized_ae_email,
       t.task_type,
       t.linked_observation_id,
       t.backup_status,
       obs.centre_code AS linked_obs_centre_code,
       obs.batch_code AS linked_obs_batch_code,
       obs.trainer_name AS linked_obs_trainer_name,
       obs.timing AS linked_obs_timing,
       t.centre_code,
       t.batch_code,
       t.trainer_name,
       t.batch_type,
       t.timing,
       t.description,
       t.remarks,
       COALESCE(t.status, 'Pending') AS status,
       COALESCE(t.is_late_entry, 0) AS is_late_entry,
       t.late_by_minutes,
       DATE_FORMAT(t.late_acknowledged_at, '%Y-%m-%d %H:%i:%s') AS late_acknowledged_at,
       DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
       UNIX_TIMESTAMP(t.created_at) * 1000 AS created_at_ms
     FROM ae_daily_tasks t
     LEFT JOIN ae_daily_tasks obs
       ON t.linked_observation_id = obs.id AND obs.is_active = 1
     WHERE ${whereSql}
     ORDER BY t.task_date DESC, t.id DESC
     LIMIT ?`,
    [...params, limit]
  );

  const tasks = rows.map((r) => {
    const normEmail = r.normalized_ae_email ? String(r.normalized_ae_email) : '';
    const resolvedName = (normEmail ? aeCtx.getAeDisplayName(normEmail) : '') || String(r.ae_name || '');
    const status = normalizeTaskStatus(r.status);
    const taskType = String(r.task_type) as TaskType;
    const linkedObsId =
      taskType === 'Backup Observation' && r.linked_observation_id !== null && r.linked_observation_id !== undefined
        ? Number(r.linked_observation_id)
        : null;
    const linkedObsParts = [
      r.linked_obs_centre_code ? String(r.linked_obs_centre_code).trim() : '',
      r.linked_obs_batch_code ? String(r.linked_obs_batch_code).trim() : '',
      r.linked_obs_trainer_name ? String(r.linked_obs_trainer_name).trim() : '',
    ].filter(Boolean);
    const linkedObsLabel =
      linkedObsId && linkedObsParts.length > 0 ? linkedObsParts.join(' · ') : null;
    const effectiveTiming = r.timing
      ? String(r.timing)
      : taskType === 'Backup Observation' && r.linked_obs_timing
        ? String(r.linked_obs_timing)
        : null;
    return {
      id: Number(r.id),
      task_date: String(r.task_date),
      ae_user_id: r.ae_user_id !== null ? Number(r.ae_user_id) : null,
      ae_name: resolvedName,
      ae_email: String(r.ae_email),
      task_type: taskType,
      linked_observation_id: linkedObsId,
      linked_observation_label: linkedObsLabel,
      backup_status: r.backup_status ? String(r.backup_status) : null,
      centre_code: r.centre_code ? String(r.centre_code) : null,
      batch_code: r.batch_code ? String(r.batch_code) : null,
      trainer_name: r.trainer_name ? String(r.trainer_name) : null,
      batch_type: r.batch_type ? (String(r.batch_type) as TaskBatchType) : null,
      timing: effectiveTiming,
      description: r.description ? String(r.description) : null,
      remarks: r.remarks ? String(r.remarks) : null,
      status,
      is_late_entry: Boolean(Number(r.is_late_entry)),
      late_by_minutes:
        r.late_by_minutes !== null && r.late_by_minutes !== undefined
          ? Number(r.late_by_minutes)
          : null,
      late_acknowledged_at: r.late_acknowledged_at ? String(r.late_acknowledged_at) : null,
      created_at: String(r.created_at),
      created_at_ms:
        r.created_at_ms !== null && r.created_at_ms !== undefined ? Number(r.created_at_ms) : null,
    };
  });

  return { tasks, aeCtx };
}

async function hasOnTimeTaskForDate(
  pool: mysql.Pool,
  aeCtx: AeIdentityContext,
  user: AuthUser,
  taskDate: string
): Promise<boolean> {
  const emailKeys = getStrictAeEmailKeys(user, aeCtx);
  let sql = `SELECT COUNT(*) AS cnt
             FROM ae_daily_tasks
             WHERE task_date = ?
               AND is_active = 1
               AND COALESCE(is_late_entry, 0) = 0`;
  const queryParams: unknown[] = [taskDate];
  if (emailKeys.length > 0) {
    const placeholders = emailKeys.map(() => '?').join(', ');
    sql += ` AND (ae_user_id = ? OR LOWER(ae_email) IN (${placeholders}) OR normalized_ae_email IN (${placeholders}))`;
    queryParams.push(user.id, ...emailKeys, ...emailKeys);
  } else {
    sql += ' AND ae_user_id = ?';
    queryParams.push(user.id);
  }
  const [rows] = await pool.query<mysql.RowDataPacket[]>(sql, queryParams);
  return Number(rows[0]?.cnt || 0) > 0;
}

router.get('/tasks/late-status', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const currentDateYmd = getCurrentDateYmd();
    const inLateWindow = isLateEntryTime();
    const hasOnTimeEntryToday = await hasOnTimeTaskForDate(pool, aeCtx, req.user, currentDateYmd);
    const lateByMinutes = inLateWindow && !hasOnTimeEntryToday ? getLateByMinutes() : 0;
    res.json({
      isLateEntry: inLateWindow && !hasOnTimeEntryToday,
      inLateWindow,
      hasOnTimeEntryToday,
      lateByMinutes,
      cutoffLabel: LATE_ENTRY_CUTOFF_LABEL,
      windowLabel: LATE_ENTRY_WINDOW_LABEL,
      message: LATE_ENTRY_MESSAGE,
    });
  } catch (err) {
    console.error('Late status check error:', err);
    const inLateWindow = isLateEntryTime();
    res.json({
      isLateEntry: inLateWindow,
      inLateWindow,
      hasOnTimeEntryToday: false,
      lateByMinutes: inLateWindow ? getLateByMinutes() : 0,
      cutoffLabel: LATE_ENTRY_CUTOFF_LABEL,
      windowLabel: LATE_ENTRY_WINDOW_LABEL,
      message: LATE_ENTRY_MESSAGE,
    });
  }
});

router.get('/tasks/options', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const requestedCentre = normalizeCode(req.query.centreCode);

    const [centreRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT centre_code FROM (
         SELECT normalized_centre_code AS centre_code FROM pilot_batches WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM control_batches WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM scheduled_sessions WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM ae_tracking_sheet WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM ae_members WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM trainers WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
         UNION
         SELECT normalized_centre_code AS centre_code FROM dbl_observations WHERE is_active = 1 AND normalized_centre_code IS NOT NULL AND TRIM(normalized_centre_code) <> ''
       ) c ORDER BY centre_code`
    );

    const [trainerRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT trainer_name, centre_code FROM (
         SELECT TRIM(name) AS trainer_name, normalized_centre_code AS centre_code
         FROM trainers
         WHERE is_active = 1 AND name IS NOT NULL AND TRIM(name) <> ''
         UNION
         SELECT TRIM(name) AS trainer_name, normalized_centre_code AS centre_code
         FROM ae_members
         WHERE is_active = 1 AND name IS NOT NULL AND TRIM(name) <> ''
         UNION
         SELECT TRIM(assigned_trainers) AS trainer_name, normalized_centre_code AS centre_code
         FROM ae_tracking_sheet
         WHERE is_active = 1 AND assigned_trainers IS NOT NULL AND TRIM(assigned_trainers) <> ''
         UNION
         SELECT TRIM(tr.name) AS trainer_name, ss.normalized_centre_code AS centre_code
         FROM scheduled_sessions ss
         JOIN trainers tr
           ON (ss.trainer_id = tr.id OR (ss.normalized_trainer_email IS NOT NULL AND ss.normalized_trainer_email = tr.normalized_email))
         WHERE ss.is_active = 1 AND tr.is_active = 1
           AND ss.normalized_centre_code IS NOT NULL AND TRIM(ss.normalized_centre_code) <> ''
           AND tr.name IS NOT NULL AND TRIM(tr.name) <> ''
         UNION
         SELECT TRIM(tr.name) AS trainer_name, obs.normalized_centre_code AS centre_code
         FROM dbl_observations obs
         JOIN trainers tr
           ON (obs.trainer_id = tr.id OR (obs.normalized_trainer_email IS NOT NULL AND obs.normalized_trainer_email = tr.normalized_email))
         WHERE obs.is_active = 1 AND tr.is_active = 1
           AND obs.normalized_centre_code IS NOT NULL AND TRIM(obs.normalized_centre_code) <> ''
           AND tr.name IS NOT NULL AND TRIM(tr.name) <> ''
       ) t ORDER BY trainer_name LIMIT 2000`
    );

    const [batchRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT batch_code, normalized_batch_code, normalized_centre_code FROM (
         SELECT batch_code, normalized_batch_code, normalized_centre_code FROM pilot_batches WHERE is_active = 1
         UNION
         SELECT batch_code, normalized_batch_code, normalized_centre_code FROM control_batches WHERE is_active = 1
         UNION
         SELECT batch_code, normalized_batch_code, normalized_centre_code FROM scheduled_sessions WHERE is_active = 1
         UNION
         SELECT batch_code, normalized_batch_code, normalized_centre_code FROM ae_tracking_sheet WHERE is_active = 1
         UNION
         SELECT batch_code, normalized_batch_code, normalized_centre_code FROM dbl_observations WHERE is_active = 1
       ) b
       WHERE batch_code IS NOT NULL AND TRIM(batch_code) <> ''
       ORDER BY batch_code
       LIMIT 3000`
    );

    const allTrainersMap = new Map<string, string>();
    const trainersByCentreMap = new Map<string, Map<string, string>>();
    for (const r of trainerRows) {
      const rawTrainer = r.trainer_name ? String(r.trainer_name).trim() : '';
      if (!rawTrainer) continue;
      const normCc = normalizeCode(r.centre_code);
      const parts = rawTrainer
        .split(/[,;/\n]+/)
        .map((p) => p.trim())
        .filter(Boolean);
      for (const part of parts) {
        const key = part.toLowerCase();
        if (!allTrainersMap.has(key)) allTrainersMap.set(key, part);
        if (normCc) {
          if (!trainersByCentreMap.has(normCc)) {
            trainersByCentreMap.set(normCc, new Map<string, string>());
          }
          const cMap = trainersByCentreMap.get(normCc)!;
          if (!cMap.has(key)) cMap.set(key, part);
        }
      }
    }

    const trainersByCentre: Record<string, string[]> = {};
    for (const [cc, map] of trainersByCentreMap.entries()) {
      trainersByCentre[cc] = Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    }

    const batchWithCentreMap = new Map<
      string,
      { batchCode: string; centreCode: string | null; batchType: TaskBatchType }
    >();
    const batchesWithKnownCentre = new Set<string>();
    const unmappedBatchRows: Array<{ bc: string; normBc: string }> = [];

    for (const r of batchRows) {
      const bc = r.batch_code ? String(r.batch_code).trim() : '';
      const normBc = r.normalized_batch_code ? String(r.normalized_batch_code) : normalizeCode(bc);
      const normCc = normalizeCode(r.normalized_centre_code);
      if (!bc || !normBc) continue;
      if (normCc) {
        batchesWithKnownCentre.add(normBc);
        const pairKey = `${normBc}::${normCc}`;
        if (!batchWithCentreMap.has(pairKey)) {
          const tag = aeCtx.getBatchTag(normBc, normCc);
          const batchType: TaskBatchType = tag?.isPilot ? 'Pilot' : tag?.isControl ? 'Control' : 'Other';
          batchWithCentreMap.set(pairKey, {
            batchCode: bc,
            centreCode: normCc,
            batchType,
          });
        }
      } else {
        unmappedBatchRows.push({ bc, normBc });
      }
    }

    for (const item of unmappedBatchRows) {
      if (batchesWithKnownCentre.has(item.normBc)) continue;
      const pairKey = `${item.normBc}::`;
      if (!batchWithCentreMap.has(pairKey)) {
        const tag = aeCtx.getBatchTag(item.normBc, null);
        const batchType: TaskBatchType = tag?.isPilot ? 'Pilot' : tag?.isControl ? 'Control' : 'Other';
        batchWithCentreMap.set(pairKey, {
          batchCode: item.bc,
          centreCode: null,
          batchType,
        });
      }
    }

    const allBatches = Array.from(batchWithCentreMap.values()).sort((a, b) =>
      a.batchCode.localeCompare(b.batchCode)
    );
    const filteredBatches = requestedCentre
      ? allBatches.filter((b) => b.centreCode === requestedCentre)
      : allBatches;
    const allTrainers = Array.from(allTrainersMap.values()).sort((a, b) => a.localeCompare(b));
    const filteredTrainers = requestedCentre
      ? trainersByCentre[requestedCentre] || []
      : allTrainers;

    const centres = Array.from(
      new Set(
        centreRows
          .map((r) => normalizeCode(r.centre_code))
          .filter((c): c is string => Boolean(c))
      )
    ).sort((a, b) => a.localeCompare(b));

    res.json({
      centres,
      trainers: filteredTrainers,
      trainersByCentre,
      batches: filteredBatches,
    });
  } catch (err) {
    console.error('Task options error:', err);
    res.status(500).json({ error: 'Failed to load task form options.' });
  }
});

router.get('/tasks', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const limit = Math.min(5000, Math.max(1, Number(req.query.limit || 2000)));
    const { tasks, aeCtx } = await fetchTaskRows(
      req.query as Record<string, unknown>,
      req.user,
      limit
    );

    let observationTasks = 0;
    let backupObservationTasks = 0;
    let meetingTasks = 0;
    let trainingTasks = 0;
    let interviewTasks = 0;
    let mockInterviewTasks = 0;
    let otherActivityTasks = 0;
    let completedTasks = 0;
    let pendingTasks = 0;

    for (const t of tasks) {
      if (t.task_type === 'Observation') observationTasks++;
      else if (t.task_type === 'Backup Observation') backupObservationTasks++;
      else if (t.task_type === 'Meeting') meetingTasks++;
      else if (t.task_type === 'Training') trainingTasks++;
      else if (t.task_type === 'Interview') interviewTasks++;
      else if (t.task_type === 'Mock Interview') mockInterviewTasks++;
      else if (t.task_type === 'Other Activity') otherActivityTasks++;
      if (t.status === 'Completed') completedTasks++;
      else if (t.status === 'Pending') pendingTasks++;
    }

    let aeMembers: Array<{ email: string; name: string }> = [];
    if (req.user.role !== 'AE_MEMBER') {
      const pool = getPool();
      const [submitterRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT DISTINCT normalized_ae_email AS ae_email, MAX(ae_name) AS ae_name
         FROM ae_daily_tasks
         WHERE is_active = 1
         GROUP BY normalized_ae_email`
      );

      const aeMemberMap = new Map<string, { email: string; name: string }>();
      for (const ident of aeCtx.listAllAeIdentities()) {
        aeMemberMap.set(ident.aeKey, { email: ident.aeKey, name: ident.aeName });
      }
      for (const s of submitterRows) {
        const email = s.ae_email ? String(s.ae_email) : '';
        if (!email) continue;
        const key = aeCtx.resolveAeKey(email) || email;
        if (!aeMemberMap.has(key)) {
          aeMemberMap.set(key, {
            email: key,
            name: aeCtx.getAeDisplayName(key) || (s.ae_name ? String(s.ae_name) : key),
          });
        }
      }
      aeMembers = Array.from(aeMemberMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    }

    res.json({
      tasks,
      summary: {
        totalTasks: tasks.length,
        observationTasks,
        backupObservationTasks,
        meetingTasks,
        trainingTasks,
        interviewTasks,
        mockInterviewTasks,
        otherActivityTasks,
        completedTasks,
        pendingTasks,
      },
      aeMembers,
    });
  } catch (err) {
    console.error('List tasks error:', err);
    res.status(500).json({ error: 'Failed to load submitted tasks.' });
  }
});

router.get('/tasks/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const { tasks } = await fetchTaskRows(
      req.query as Record<string, unknown>,
      req.user,
      10000
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'DBL Lens – Anudip Foundation';
    workbook.created = new Date();
    const sheet = workbook.addWorksheet('Task Management');
    sheet.columns = [
      { header: 'Task Date', key: 'task_date', width: 14 },
      { header: 'AE Name', key: 'ae_name', width: 26 },
      { header: 'AE Email', key: 'ae_email', width: 30 },
      { header: 'Task Type', key: 'task_type', width: 22 },
      { header: 'Linked Observation', key: 'linked_observation_label', width: 42 },
      { header: 'Center Code', key: 'centre_code', width: 16 },
      { header: 'Batch Code', key: 'batch_code', width: 20 },
      { header: 'Trainer Name', key: 'trainer_name', width: 26 },
      { header: 'Batch Type', key: 'batch_type', width: 14 },
      { header: 'Timing / Duration', key: 'timing', width: 22 },
      { header: 'Description', key: 'description', width: 42 },
      { header: 'Remarks', key: 'remarks', width: 38 },
      { header: 'Status', key: 'status', width: 24 },
      { header: 'Entry Type', key: 'entry_type', width: 30 },
      { header: 'Submitted At', key: 'created_at', width: 20 },
    ];
    for (const t of tasks) {
      const linkedExportLabel =
        t.task_type === 'Backup Observation'
          ? t.linked_observation_label || ''
          : t.task_type === 'Observation' && t.backup_status
            ? t.backup_status
            : '';
      sheet.addRow({
        ...t,
        linked_observation_label: linkedExportLabel,
        centre_code: t.centre_code || '',
        batch_code: t.batch_code || '',
        trainer_name: t.trainer_name || '',
        batch_type: t.batch_type || '',
        timing: t.timing || '',
        description: t.description || '',
        remarks: t.remarks || '',
        status: t.status || 'Pending',
        entry_type: formatEntryTypeLabel(t.is_late_entry, t.late_by_minutes),
      });
    }

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F766E' },
    };

    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const dateStamp = getCurrentDateYmd();

    if (format === 'csv') {
      const buf = Buffer.from(await workbook.csv.writeBuffer());
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="ae_task_management_${dateStamp}.csv"`);
      res.send(buf);
      return;
    }

    const buf = Buffer.from(await workbook.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ae_task_management_${dateStamp}.xlsx"`);
    res.send(buf);
  } catch (err) {
    console.error('Export tasks error:', err);
    res.status(500).json({ error: 'Failed to export tasks.' });
  }
});

interface ValidatedTaskInsertItem {
  originalIndex: number;
  taskType: TaskType;
  linkedObservationId: number | null;
  linkedDraftIndex: number | null;
  backupStatus: string | null;
  centreCode: string | null;
  normCentreCode: string | null;
  batchCode: string | null;
  normBatchCode: string | null;
  trainerName: string | null;
  batchType: TaskBatchType | null;
  timing: string | null;
  description: string | null;
  remarks: string | null;
  taskStatus: TaskStatus;
}

function validateBaseTaskFields(
  rawItem: Record<string, unknown>,
  originalIndex: number,
  options?: { skipTiming?: boolean }
): { ok: true; value: ValidatedTaskInsertItem } | { ok: false; error: string } {
  const taskType = cleanString(rawItem.taskType);
  if (!taskType || !(TASK_TYPES as readonly string[]).includes(taskType)) {
    return {
      ok: false,
      error: `Invalid taskType. Expected one of: ${TASK_TYPES.join(', ')}.`,
    };
  }

  let centreCode: string | null = null;
  let normCentreCode: string | null = null;
  let batchCode: string | null = null;
  let normBatchCode: string | null = null;
  let trainerName: string | null = null;
  let batchType: TaskBatchType | null = null;
  let timing: string | null = null;
  let description: string | null = null;

  if (!options?.skipTiming && taskType !== 'Other Activity') {
    const rawTiming =
      rawItem.timing !== undefined && rawItem.timing !== null ? String(rawItem.timing) : '';
    const timingValidation = validateAndNormalizeTiming(rawTiming);
    if (!timingValidation.valid) {
      return { ok: false, error: timingValidation.error || 'Invalid Timing.' };
    }
    timing = truncateStr(timingValidation.normalized, 120);
  } else if (taskType === 'Other Activity') {
    const rawDurationValue = rawItem.durationValue;
    const rawDurationUnit = rawItem.durationUnit;
    const hasStructuredDuration =
      rawDurationValue !== undefined &&
      rawDurationValue !== null &&
      String(rawDurationValue).trim() !== '';
    if (hasStructuredDuration) {
      const durationValidation = validateAndNormalizeDuration(rawDurationValue, rawDurationUnit);
      if (!durationValidation.valid) {
        return { ok: false, error: durationValidation.error || 'Invalid Total Duration.' };
      }
      timing = truncateStr(durationValidation.normalized, 120);
    } else if (rawItem.timing !== undefined && rawItem.timing !== null && String(rawItem.timing).trim() !== '') {
      const rawTimingStr = String(rawItem.timing).trim();
      const durMatch = rawTimingStr.match(/^(\d+(?:\.\d{1,2})?)\s+(Minutes?|Hours?|Mins?|Hrs?)$/i);
      if (!durMatch) {
        return {
          ok: false,
          error: 'Total Duration for Other Activity must be formatted like "45 Minutes" or "1.5 Hours".',
        };
      }
      const durationValidation = validateAndNormalizeDuration(durMatch[1], durMatch[2]);
      if (!durationValidation.valid) {
        return { ok: false, error: durationValidation.error || 'Invalid Total Duration.' };
      }
      timing = truncateStr(durationValidation.normalized, 120);
    } else {
      return {
        ok: false,
        error: 'Total Duration is required for Other Activity.',
      };
    }
  } else {
    timing = null;
  }

  if (isObservationTaskType(taskType)) {
    centreCode = truncateStr(cleanString(rawItem.centreCode), 100);
    normCentreCode = truncateStr(normalizeCode(centreCode), 100);
    batchCode = truncateStr(cleanString(rawItem.batchCode), 150);
    normBatchCode = truncateStr(normalizeCode(batchCode), 150);
    trainerName = truncateStr(cleanString(rawItem.trainerName), 191);
    const rawBatchType = cleanString(rawItem.batchType);

    if (!centreCode) {
      return { ok: false, error: 'Center Code is required for Observation / Backup Observation.' };
    }
    if (!batchCode) {
      return { ok: false, error: 'Batch Code is required for Observation / Backup Observation.' };
    }
    if (!trainerName) {
      return { ok: false, error: 'Trainer Name is required for Observation / Backup Observation.' };
    }
    if (!rawBatchType || !(TASK_BATCH_TYPES as readonly string[]).includes(rawBatchType)) {
      return { ok: false, error: 'Batch Type must be Pilot, Control, or Other.' };
    }
    batchType = rawBatchType as TaskBatchType;
  } else {
    description = cleanString(rawItem.description);
    if (!description) {
      return { ok: false, error: `Description is required for ${taskType}.` };
    }
  }

  const remarks = truncateStr(cleanString(rawItem.remarks), 2000);

  const rawStatus = cleanString(rawItem.status);
  if (rawStatus === 'Done the planned' && taskType !== 'Backup Observation') {
    return {
      ok: false,
      error: 'Status "Done the planned" is only allowed when Task Type is Backup Observation.',
    };
  }
  if (rawStatus === 'Cancel by HR' && taskType !== 'Interview') {
    return {
      ok: false,
      error: 'Status "Cancel by HR" is only allowed when Task Type is Interview.',
    };
  }
  if (
    (rawStatus === 'Rescheduled By Trainer' || rawStatus === 'Rescheduled') &&
    taskType === 'Interview'
  ) {
    return {
      ok: false,
      error: 'Status "Rescheduled By Trainer" is not allowed for Interview tasks.',
    };
  }
  const taskStatus: TaskStatus = rawStatus ? normalizeTaskStatus(rawStatus) : 'Pending';
  const rawBackupStatus = cleanString(rawItem.backupStatus);
  const backupStatus =
    taskType === 'Observation' && rawBackupStatus === NO_BACKUP_SESSION_LABEL
      ? NO_BACKUP_SESSION_LABEL
      : null;

  return {
    ok: true,
    value: {
      originalIndex,
      taskType: taskType as TaskType,
      linkedObservationId: null,
      linkedDraftIndex: null,
      backupStatus,
      centreCode,
      normCentreCode,
      batchCode,
      normBatchCode,
      trainerName,
      batchType,
      timing,
      description,
      remarks,
      taskStatus,
    },
  };
}

router.post('/tasks', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);

    const currentDateYmd = getCurrentDateYmd();
    const rawTaskDate = parseYmdParam(req.body?.taskDate);
    if (rawTaskDate && rawTaskDate !== currentDateYmd) {
      res.status(400).json({
        error: `Task Date must be today's current date (${currentDateYmd}) only. Previous or future dates are not allowed.`,
      });
      return;
    }
    const taskDate = currentDateYmd;

    const rawItems: unknown[] = Array.isArray(req.body?.tasks)
      ? req.body.tasks
      : [req.body || {}];

    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Please add at least one task before submitting.' });
      return;
    }
    if (rawItems.length > 50) {
      res.status(400).json({ error: 'You can submit up to 50 tasks at once.' });
      return;
    }

    const inLateWindow = isLateEntryTime();
    const hasOnTimeEntryToday = await hasOnTimeTaskForDate(pool, aeCtx, req.user, taskDate);
    const serverIsLate = inLateWindow && !hasOnTimeEntryToday;
    const lateByMinutes = serverIsLate ? getLateByMinutes() : null;
    const lateAcknowledged = Boolean(req.body?.lateAcknowledged);
    if (serverIsLate && !lateAcknowledged) {
      res.status(400).json({
        error: LATE_ENTRY_MESSAGE,
        requiresLateAcknowledgement: true,
        isLateEntry: true,
        lateByMinutes,
      });
      return;
    }

    const validatedByIndex = new Map<number, ValidatedTaskInsertItem>();

    // Pass 1: Validate all non-Backup Observation tasks first so Observation timings are ready
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      if (!item || typeof item !== 'object') {
        res.status(400).json({ error: `Task #${i + 1}: Invalid task payload.` });
        return;
      }
      const rawObj = item as Record<string, unknown>;
      const rawType = cleanString(rawObj.taskType);
      if (rawType === 'Backup Observation') continue;

      const check = validateBaseTaskFields(rawObj, i);
      if (check.ok === false) {
        res.status(400).json({
          error: rawItems.length > 1 ? `Task #${i + 1}: ${check.error}` : check.error,
        });
        return;
      }
      validatedByIndex.set(i, check.value);
    }

    const allowedAeKeys = new Set(getStrictAeEmailKeys(req.user, aeCtx));
    const verifiedDbObservationIds = new Set<number>();

    // Pass 2: Validate Backup Observation items and enforce linking to an Observation only
    for (let i = 0; i < rawItems.length; i++) {
      const rawObj = rawItems[i] as Record<string, unknown>;
      const rawType = cleanString(rawObj.taskType);
      if (rawType !== 'Backup Observation') continue;

      const prefix = rawItems.length > 1 ? `Task #${i + 1}: ` : '';
      const baseCheck = validateBaseTaskFields(rawObj, i);
      if (baseCheck.ok === false) {
        res.status(400).json({ error: `${prefix}${baseCheck.error}` });
        return;
      }

      const rawLinkedObsId =
        rawObj.linkedObservationId !== undefined &&
        rawObj.linkedObservationId !== null &&
        rawObj.linkedObservationId !== ''
          ? Number(rawObj.linkedObservationId)
          : null;
      const rawLinkedDraftIdx =
        rawObj.linkedDraftIndex !== undefined &&
        rawObj.linkedDraftIndex !== null &&
        rawObj.linkedDraftIndex !== ''
          ? Number(rawObj.linkedDraftIndex)
          : null;

      if (rawLinkedObsId !== null && rawLinkedDraftIdx !== null) {
        res.status(400).json({
          error: `${prefix}Specify either a submitted Observation or a current-form Observation, not both.`,
        });
        return;
      }

      if (rawLinkedDraftIdx !== null) {
        if (
          !Number.isInteger(rawLinkedDraftIdx) ||
          rawLinkedDraftIdx < 0 ||
          rawLinkedDraftIdx >= rawItems.length ||
          rawLinkedDraftIdx === i
        ) {
          res.status(400).json({
            error: `${prefix}Selected linked Observation in this form is invalid.`,
          });
          return;
        }
        const targetObs = validatedByIndex.get(rawLinkedDraftIdx);
        if (!targetObs || targetObs.taskType !== 'Observation') {
          res.status(400).json({
            error: `${prefix}Backup Observation can only be linked to an Observation.`,
          });
          return;
        }
        if (targetObs.backupStatus === NO_BACKUP_SESSION_LABEL) {
          res.status(400).json({
            error: `${prefix}Cannot link a Backup Observation to an Observation marked "${NO_BACKUP_SESSION_LABEL}".`,
          });
          return;
        }
        baseCheck.value.linkedDraftIndex = rawLinkedDraftIdx;
      } else if (rawLinkedObsId !== null) {
        if (!Number.isInteger(rawLinkedObsId) || rawLinkedObsId <= 0) {
          res.status(400).json({
            error: `${prefix}Invalid linked Observation selection.`,
          });
          return;
        }
        if (!verifiedDbObservationIds.has(rawLinkedObsId)) {
          const [obsRows] = await pool.query<mysql.RowDataPacket[]>(
            `SELECT
               id,
               DATE_FORMAT(task_date, '%Y-%m-%d') AS task_date,
               ae_user_id,
               ae_email,
               normalized_ae_email,
               task_type
             FROM ae_daily_tasks
             WHERE id = ? AND is_active = 1
             LIMIT 1`,
            [rawLinkedObsId]
          );
          const obsRow = obsRows[0];
          if (!obsRow) {
            res.status(400).json({
              error: `${prefix}Selected linked Observation was not found.`,
            });
            return;
          }
          if (String(obsRow.task_type) !== 'Observation') {
            res.status(400).json({
              error: `${prefix}Backup Observation can only be linked to an Observation.`,
            });
            return;
          }
          if (String(obsRow.task_date) !== taskDate) {
            res.status(400).json({
              error: `${prefix}Backup Observation must be linked to today's Observation (${taskDate}).`,
            });
            return;
          }
          const obsEmail = obsRow.ae_email ? String(obsRow.ae_email).trim().toLowerCase() : '';
          const obsNormEmail = obsRow.normalized_ae_email
            ? String(obsRow.normalized_ae_email).trim().toLowerCase()
            : '';
          const isOwnObs =
            Number(obsRow.ae_user_id) === req.user.id ||
            (obsEmail && allowedAeKeys.has(obsEmail)) ||
            (obsNormEmail && allowedAeKeys.has(obsNormEmail));
          if (!isOwnObs) {
            res.status(403).json({
              error: `${prefix}You can only link Backup Observation to your own Observation.`,
            });
            return;
          }
          verifiedDbObservationIds.add(rawLinkedObsId);
        }
        baseCheck.value.linkedObservationId = rawLinkedObsId;
      } else {
        res.status(400).json({
          error: `${prefix}Backup Observation must be linked to an Observation. Please select an Observation first.`,
        });
        return;
      }

      validatedByIndex.set(i, baseCheck.value);
    }

    const validatedItems: ValidatedTaskInsertItem[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const v = validatedByIndex.get(i);
      if (v) validatedItems.push(v);
    }

    const aeEmail = req.user.email.trim().toLowerCase();
    const normalizedAeEmail =
      aeCtx.resolveAeKey(aeEmail) || normalizeAeEmail(aeEmail) || aeEmail;
    const aeName =
      truncateStr(aeCtx.getAeDisplayName(aeEmail) || req.user.name || aeEmail, 191) || aeEmail;

    const insertedIdByIndex = new Map<number, number>();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      // Insert non-backup tasks first so linkedDraftIndex resolves to real DB IDs
      for (const item of validatedItems) {
        if (item.taskType === 'Backup Observation') continue;
        const [insertRes] = await conn.query<mysql.ResultSetHeader>(
          `INSERT INTO ae_daily_tasks
           (task_date, ae_user_id, ae_name, ae_email, normalized_ae_email, task_type, linked_observation_id, backup_status,
            centre_code, normalized_centre_code, batch_code, normalized_batch_code,
            trainer_name, batch_type, timing, description, remarks, status, is_late_entry, late_by_minutes, late_acknowledged_at, is_active)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${serverIsLate ? 'NOW()' : 'NULL'}, 1)`,
          [
            taskDate,
            req.user.id,
            aeName,
            truncateStr(aeEmail, 191),
            truncateStr(normalizedAeEmail, 191),
            item.taskType,
            item.backupStatus,
            item.centreCode,
            item.normCentreCode,
            item.batchCode,
            item.normBatchCode,
            item.trainerName,
            item.batchType,
            item.timing,
            item.description,
            item.remarks,
            item.taskStatus,
            serverIsLate ? 1 : 0,
            lateByMinutes,
          ]
        );
        insertedIdByIndex.set(item.originalIndex, Number(insertRes.insertId));
      }

      // Insert Backup Observation items with resolved linked_observation_id
      for (const item of validatedItems) {
        if (item.taskType !== 'Backup Observation') continue;
        const resolvedObsId =
          item.linkedObservationId !== null
            ? item.linkedObservationId
            : item.linkedDraftIndex !== null
              ? insertedIdByIndex.get(item.linkedDraftIndex) ?? null
              : null;
        if (!resolvedObsId) {
          throw new Error('Failed to resolve linked Observation ID for Backup Observation.');
        }
        const [insertRes] = await conn.query<mysql.ResultSetHeader>(
          `INSERT INTO ae_daily_tasks
           (task_date, ae_user_id, ae_name, ae_email, normalized_ae_email, task_type, linked_observation_id,
            centre_code, normalized_centre_code, batch_code, normalized_batch_code,
            trainer_name, batch_type, timing, description, remarks, status, is_late_entry, late_by_minutes, late_acknowledged_at, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${serverIsLate ? 'NOW()' : 'NULL'}, 1)`,
          [
            taskDate,
            req.user.id,
            aeName,
            truncateStr(aeEmail, 191),
            truncateStr(normalizedAeEmail, 191),
            item.taskType,
            resolvedObsId,
            item.centreCode,
            item.normCentreCode,
            item.batchCode,
            item.normBatchCode,
            item.trainerName,
            item.batchType,
            item.timing,
            item.description,
            item.remarks,
            item.taskStatus,
            serverIsLate ? 1 : 0,
            lateByMinutes,
          ]
        );
        insertedIdByIndex.set(item.originalIndex, Number(insertRes.insertId));
      }

      await conn.commit();
    } catch (txErr) {
      await conn.rollback();
      throw txErr;
    } finally {
      conn.release();
    }

    const insertedIds = validatedItems
      .map((v) => insertedIdByIndex.get(v.originalIndex))
      .filter((id): id is number => Boolean(id));

    const idPlaceholders = insertedIds.map(() => '?').join(', ');
    const [createdRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         t.id,
         DATE_FORMAT(t.task_date, '%Y-%m-%d') AS task_date,
         t.ae_user_id,
         t.ae_name,
         t.ae_email,
         t.task_type,
         t.linked_observation_id,
         t.backup_status,
         obs.centre_code AS linked_obs_centre_code,
         obs.batch_code AS linked_obs_batch_code,
         obs.trainer_name AS linked_obs_trainer_name,
         t.centre_code,
         t.batch_code,
         t.trainer_name,
         t.batch_type,
         t.timing,
         t.description,
         t.remarks,
         COALESCE(t.status, 'Pending') AS status,
         COALESCE(t.is_late_entry, 0) AS is_late_entry,
         t.late_by_minutes,
         DATE_FORMAT(t.late_acknowledged_at, '%Y-%m-%d %H:%i:%s') AS late_acknowledged_at,
         DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
         UNIX_TIMESTAMP(t.created_at) * 1000 AS created_at_ms
       FROM ae_daily_tasks t
       LEFT JOIN ae_daily_tasks obs
         ON t.linked_observation_id = obs.id AND obs.is_active = 1
       WHERE t.id IN (${idPlaceholders})
       ORDER BY t.id ASC`,
      insertedIds
    );

    const formattedCreatedRows = createdRows.map((r) => {
      const linkedObsParts = [
        r.linked_obs_centre_code ? String(r.linked_obs_centre_code).trim() : '',
        r.linked_obs_batch_code ? String(r.linked_obs_batch_code).trim() : '',
        r.linked_obs_trainer_name ? String(r.linked_obs_trainer_name).trim() : '',
      ].filter(Boolean);
      return {
        id: Number(r.id),
        task_date: String(r.task_date),
        ae_user_id: r.ae_user_id !== null ? Number(r.ae_user_id) : null,
        ae_name: String(r.ae_name),
        ae_email: String(r.ae_email),
        task_type: String(r.task_type) as TaskType,
        linked_observation_id:
          r.linked_observation_id !== null && r.linked_observation_id !== undefined
            ? Number(r.linked_observation_id)
            : null,
        linked_observation_label:
          r.linked_observation_id && linkedObsParts.length > 0
            ? linkedObsParts.join(' · ')
            : null,
        backup_status: r.backup_status ? String(r.backup_status) : null,
        centre_code: r.centre_code ? String(r.centre_code) : null,
        batch_code: r.batch_code ? String(r.batch_code) : null,
        trainer_name: r.trainer_name ? String(r.trainer_name) : null,
        batch_type: r.batch_type ? (String(r.batch_type) as TaskBatchType) : null,
        timing: r.timing ? String(r.timing) : null,
        description: r.description ? String(r.description) : null,
        remarks: r.remarks ? String(r.remarks) : null,
        status: normalizeTaskStatus(r.status),
        is_late_entry: Boolean(Number(r.is_late_entry)),
        late_by_minutes:
          r.late_by_minutes !== null && r.late_by_minutes !== undefined
            ? Number(r.late_by_minutes)
            : null,
        late_acknowledged_at: r.late_acknowledged_at ? String(r.late_acknowledged_at) : null,
        created_at: String(r.created_at),
        created_at_ms:
          r.created_at_ms !== null && r.created_at_ms !== undefined ? Number(r.created_at_ms) : null,
      };
    });

    await recordAuditLog({
      userId: req.user.id,
      userEmail: req.user.email,
      userRole: req.user.role,
      action: validatedItems.length > 1 ? 'AE_TASKS_BATCH_SUBMITTED' : 'AE_TASK_SUBMITTED',
      entityType: 'ae_daily_tasks',
      entityId: insertedIds[0],
      details: {
        taskDate,
        count: validatedItems.length,
        taskIds: insertedIds,
        taskTypes: validatedItems.map((v) => v.taskType),
        isLateEntry: serverIsLate,
        lateByMinutes,
      },
      ipAddress: req.ip,
    });

    res.status(201).json({
      task: formattedCreatedRows[0] || null,
      tasks: formattedCreatedRows,
      count: formattedCreatedRows.length,
    });
  } catch (err) {
    console.error('Create task error:', err);
    res.status(500).json({ error: 'Failed to submit task.' });
  }
});

router.patch('/tasks/:id/status', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }

    const nextStatus = cleanString(req.body?.status);
    if (!nextStatus || !(TASK_STATUSES as readonly string[]).includes(nextStatus)) {
      res.status(400).json({
        error:
          'Status must be Pending, Completed, Done the planned, Rescheduled By Trainer, Cancel by AE, or Cancel by HR.',
      });
      return;
    }

    await ensureSchemaInitialized();
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT id, ae_user_id, ae_email, normalized_ae_email, task_type, status FROM ae_daily_tasks WHERE id = ? AND is_active = 1 LIMIT 1',
      [id]
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    if (nextStatus === 'Done the planned' && String(row.task_type) !== 'Backup Observation') {
      res.status(400).json({
        error: 'Status "Done the planned" is only allowed when Task Type is Backup Observation.',
      });
      return;
    }

    if (nextStatus === 'Cancel by HR' && String(row.task_type) !== 'Interview') {
      res.status(400).json({
        error: 'Status "Cancel by HR" is only allowed when Task Type is Interview.',
      });
      return;
    }

    if (nextStatus === 'Rescheduled By Trainer' && String(row.task_type) === 'Interview') {
      res.status(400).json({
        error: 'Status "Rescheduled By Trainer" is not allowed for Interview tasks.',
      });
      return;
    }

    if (req.user.role === 'AE_MEMBER') {
      const aeCtx = await loadAeIdentityContext(pool);
      const allowedKeys = new Set(getStrictAeEmailKeys(req.user, aeCtx));
      const rowEmail = row.ae_email ? String(row.ae_email).trim().toLowerCase() : '';
      const rowNormEmail = row.normalized_ae_email
        ? String(row.normalized_ae_email).trim().toLowerCase()
        : '';
      const isOwner =
        Number(row.ae_user_id) === req.user.id ||
        (rowEmail && allowedKeys.has(rowEmail)) ||
        (rowNormEmail && allowedKeys.has(rowNormEmail));
      if (!isOwner) {
        res.status(403).json({ error: 'You can only update status for your own submitted tasks.' });
        return;
      }
    }

    await pool.query('UPDATE ae_daily_tasks SET status = ? WHERE id = ?', [nextStatus, id]);

    await recordAuditLog({
      userId: req.user.id,
      userEmail: req.user.email,
      userRole: req.user.role,
      action: 'AE_TASK_STATUS_UPDATED',
      entityType: 'ae_daily_tasks',
      entityId: id,
      details: { previousStatus: row.status || 'Pending', nextStatus },
      ipAddress: req.ip,
    });

    res.json({ success: true, id, status: nextStatus as TaskStatus });
  } catch (err) {
    console.error('Update task status error:', err);
    res.status(500).json({ error: 'Failed to update task status.' });
  }
});

router.patch('/tasks/:id/remarks', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }

    const remarks = truncateStr(cleanString(req.body?.remarks), 2000);

    await ensureSchemaInitialized();
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT id, ae_user_id, ae_email, normalized_ae_email, remarks FROM ae_daily_tasks WHERE id = ? AND is_active = 1 LIMIT 1',
      [id]
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    if (req.user.role === 'AE_MEMBER') {
      const aeCtx = await loadAeIdentityContext(pool);
      const allowedKeys = new Set(getStrictAeEmailKeys(req.user, aeCtx));
      const rowEmail = row.ae_email ? String(row.ae_email).trim().toLowerCase() : '';
      const rowNormEmail = row.normalized_ae_email
        ? String(row.normalized_ae_email).trim().toLowerCase()
        : '';
      const isOwner =
        Number(row.ae_user_id) === req.user.id ||
        (rowEmail && allowedKeys.has(rowEmail)) ||
        (rowNormEmail && allowedKeys.has(rowNormEmail));
      if (!isOwner) {
        res.status(403).json({ error: 'You can only update remarks for your own submitted tasks.' });
        return;
      }
    }

    await pool.query('UPDATE ae_daily_tasks SET remarks = ? WHERE id = ?', [remarks, id]);

    await recordAuditLog({
      userId: req.user.id,
      userEmail: req.user.email,
      userRole: req.user.role,
      action: 'AE_TASK_REMARKS_UPDATED',
      entityType: 'ae_daily_tasks',
      entityId: id,
      details: { previousRemarks: row.remarks || null, nextRemarks: remarks },
      ipAddress: req.ip,
    });

    res.json({ success: true, id, remarks });
  } catch (err) {
    console.error('Update task remarks error:', err);
    res.status(500).json({ error: 'Failed to update task remarks.' });
  }
});

router.get('/tasks/mail-thread', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const currentDateYmd = getCurrentDateYmd();
    const requestedDate = parseYmdParam(req.query.taskDate);
    if (requestedDate && requestedDate !== currentDateYmd) {
      res.status(400).json({
        error: `Mail Date must be today's current date (${currentDateYmd}) only.`,
      });
      return;
    }
    const taskDate = currentDateYmd;
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const aeEmail = req.user.email.trim().toLowerCase();
    const normalizedAeEmail =
      aeCtx.resolveAeKey(aeEmail) || normalizeAeEmail(aeEmail) || aeEmail;

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         id,
         DATE_FORMAT(task_date, '%Y-%m-%d') AS task_date,
         normalized_ae_email,
         sender_google_email,
         gmail_thread_id,
         root_gmail_message_id,
         last_gmail_message_id,
         last_rfc_message_id,
         references_header,
         subject,
         mail_count,
         last_mail_kind,
         initial_sent_at_ms,
         initial_task_ids_json,
         DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
       FROM ae_task_mail_threads
       WHERE task_date = ? AND normalized_ae_email = ?
       LIMIT 1`,
      [taskDate, normalizedAeEmail]
    );

    const row = rows[0];
    const cleanThreadSubject = row?.subject
      ? String(row.subject).replace(/^(re:\s*)+/i, '').trim()
      : '';
    const isDailyPlanThread =
      cleanThreadSubject.toLowerCase().includes('daily plan') &&
      cleanThreadSubject.toLowerCase().includes('class observation');

    const parseTaskIdList = (raw: unknown): number[] | null => {
      if (!raw) return null;
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!Array.isArray(parsed)) return null;
        const ids = parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
        return ids;
      } catch {
        return null;
      }
    };

    res.json({
      thread:
        row && isDailyPlanThread
          ? {
              id: Number(row.id),
              task_date: String(row.task_date),
              normalized_ae_email: String(row.normalized_ae_email),
              sender_google_email: row.sender_google_email ? String(row.sender_google_email) : null,
              gmail_thread_id: String(row.gmail_thread_id),
              root_gmail_message_id: row.root_gmail_message_id
                ? String(row.root_gmail_message_id)
                : null,
              last_gmail_message_id: row.last_gmail_message_id
                ? String(row.last_gmail_message_id)
                : null,
              last_rfc_message_id: row.last_rfc_message_id
                ? String(row.last_rfc_message_id)
                : null,
              references_header: row.references_header ? String(row.references_header) : null,
              subject: cleanThreadSubject,
              mail_count: Number(row.mail_count || 1),
              last_mail_kind: row.last_mail_kind === 'REPLY' ? 'REPLY' : 'INITIAL',
              initial_sent_at_ms:
                row.initial_sent_at_ms !== null && row.initial_sent_at_ms !== undefined
                  ? Number(row.initial_sent_at_ms)
                  : null,
              initial_task_ids: parseTaskIdList(row.initial_task_ids_json),
              updated_at: String(row.updated_at),
            }
          : null,
    });
  } catch (err) {
    console.error('Get mail thread error:', err);
    res.status(500).json({ error: 'Failed to load daily email thread state.' });
  }
});

router.post('/tasks/mail-thread', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const currentDateYmd = getCurrentDateYmd();
    const requestedDate = parseYmdParam(req.body?.taskDate);
    if (requestedDate && requestedDate !== currentDateYmd) {
      res.status(400).json({
        error: `Mail Date must be today's current date (${currentDateYmd}) only. Previous or future dates are not allowed.`,
      });
      return;
    }
    const taskDate = currentDateYmd;
    const gmailThreadId = truncateStr(cleanString(req.body?.gmailThreadId), 191);
    const messageId = truncateStr(cleanString(req.body?.messageId), 191);
    const rfcMessageId = truncateStr(cleanString(req.body?.rfcMessageId), 500);
    const referencesHeader = cleanString(req.body?.referencesHeader);
    const subject = truncateStr(cleanString(req.body?.subject), 500);
    const senderGoogleEmail = truncateStr(cleanString(req.body?.senderGoogleEmail), 191);
    const mailKind = req.body?.mailKind === 'REPLY' ? 'REPLY' : 'INITIAL';

    const rawInitialSentAtMs =
      req.body?.initialSentAtMs !== undefined && req.body?.initialSentAtMs !== null
        ? Number(req.body.initialSentAtMs)
        : null;
    const initialSentAtMs =
      rawInitialSentAtMs !== null && Number.isFinite(rawInitialSentAtMs) && rawInitialSentAtMs > 0
        ? Math.floor(rawInitialSentAtMs)
        : null;

    const rawInitialTaskIds = Array.isArray(req.body?.initialTaskIds)
      ? Array.from(
          new Set(
            (req.body.initialTaskIds as unknown[])
              .map((v) => Number(v))
              .filter((v) => Number.isInteger(v) && v > 0)
          )
        )
      : null;
    const initialTaskIdsJson =
      rawInitialTaskIds !== null ? JSON.stringify(rawInitialTaskIds) : null;

    if (!gmailThreadId || !subject) {
      res.status(400).json({ error: 'gmailThreadId and subject are required.' });
      return;
    }

    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const aeEmail = req.user.email.trim().toLowerCase();
    const normalizedAeEmail =
      aeCtx.resolveAeKey(aeEmail) || normalizeAeEmail(aeEmail) || aeEmail;

    await pool.query(
      `INSERT INTO ae_task_mail_threads
       (task_date, normalized_ae_email, sender_google_email, gmail_thread_id,
        root_gmail_message_id, last_gmail_message_id, last_rfc_message_id,
        references_header, subject, mail_count, last_mail_kind,
        initial_sent_at_ms, initial_task_ids_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         sender_google_email = COALESCE(VALUES(sender_google_email), sender_google_email),
         gmail_thread_id = VALUES(gmail_thread_id),
         root_gmail_message_id = COALESCE(root_gmail_message_id, VALUES(root_gmail_message_id)),
         last_gmail_message_id = VALUES(last_gmail_message_id),
         last_rfc_message_id = COALESCE(VALUES(last_rfc_message_id), last_rfc_message_id),
         references_header = COALESCE(VALUES(references_header), references_header),
         subject = VALUES(subject),
         mail_count = IF(gmail_thread_id = VALUES(gmail_thread_id), mail_count + 1, 1),
         last_mail_kind = VALUES(last_mail_kind),
         initial_sent_at_ms = IF(
           gmail_thread_id <> VALUES(gmail_thread_id),
           VALUES(initial_sent_at_ms),
           COALESCE(initial_sent_at_ms, VALUES(initial_sent_at_ms))
         ),
         initial_task_ids_json = IF(
           gmail_thread_id <> VALUES(gmail_thread_id),
           VALUES(initial_task_ids_json),
           COALESCE(initial_task_ids_json, VALUES(initial_task_ids_json))
         )`,
      [
        taskDate,
        truncateStr(normalizedAeEmail, 191),
        senderGoogleEmail,
        gmailThreadId,
        messageId,
        messageId,
        rfcMessageId,
        referencesHeader,
        subject,
        mailKind,
        initialSentAtMs,
        initialTaskIdsJson,
      ]
    );

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         id,
         DATE_FORMAT(task_date, '%Y-%m-%d') AS task_date,
         normalized_ae_email,
         sender_google_email,
         gmail_thread_id,
         root_gmail_message_id,
         last_gmail_message_id,
         last_rfc_message_id,
         references_header,
         subject,
         mail_count,
         last_mail_kind,
         initial_sent_at_ms,
         initial_task_ids_json,
         DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
       FROM ae_task_mail_threads
       WHERE task_date = ? AND normalized_ae_email = ?
       LIMIT 1`,
      [taskDate, normalizedAeEmail]
    );

    const savedRow = rows[0];
    let parsedSavedIds: number[] | null = null;
    if (savedRow?.initial_task_ids_json) {
      try {
        const parsed =
          typeof savedRow.initial_task_ids_json === 'string'
            ? JSON.parse(savedRow.initial_task_ids_json)
            : savedRow.initial_task_ids_json;
        if (Array.isArray(parsed)) {
          parsedSavedIds = parsed
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n > 0);
        }
      } catch {
        parsedSavedIds = null;
      }
    }

    res.json({
      thread: savedRow
        ? {
            id: Number(savedRow.id),
            task_date: String(savedRow.task_date),
            normalized_ae_email: String(savedRow.normalized_ae_email),
            sender_google_email: savedRow.sender_google_email
              ? String(savedRow.sender_google_email)
              : null,
            gmail_thread_id: String(savedRow.gmail_thread_id),
            root_gmail_message_id: savedRow.root_gmail_message_id
              ? String(savedRow.root_gmail_message_id)
              : null,
            last_gmail_message_id: savedRow.last_gmail_message_id
              ? String(savedRow.last_gmail_message_id)
              : null,
            last_rfc_message_id: savedRow.last_rfc_message_id
              ? String(savedRow.last_rfc_message_id)
              : null,
            references_header: savedRow.references_header
              ? String(savedRow.references_header)
              : null,
            subject: String(savedRow.subject),
            mail_count: Number(savedRow.mail_count || 1),
            last_mail_kind: savedRow.last_mail_kind === 'REPLY' ? 'REPLY' : 'INITIAL',
            initial_sent_at_ms:
              savedRow.initial_sent_at_ms !== null && savedRow.initial_sent_at_ms !== undefined
                ? Number(savedRow.initial_sent_at_ms)
                : null,
            initial_task_ids: parsedSavedIds,
            updated_at: String(savedRow.updated_at),
          }
        : null,
    });
  } catch (err) {
    console.error('Save mail thread error:', err);
    res.status(500).json({ error: 'Failed to record daily email thread.' });
  }
});

router.delete('/tasks/mail-thread', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const currentDateYmd = getCurrentDateYmd();
    const requestedDate = parseYmdParam(req.query.taskDate);
    if (requestedDate && requestedDate !== currentDateYmd) {
      res.status(400).json({
        error: `Mail Date must be today's current date (${currentDateYmd}) only.`,
      });
      return;
    }
    const taskDate = currentDateYmd;
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const aeEmail = req.user.email.trim().toLowerCase();
    const normalizedAeEmail =
      aeCtx.resolveAeKey(aeEmail) || normalizeAeEmail(aeEmail) || aeEmail;

    await pool.query(
      'DELETE FROM ae_task_mail_threads WHERE task_date = ? AND normalized_ae_email = ?',
      [taskDate, normalizedAeEmail]
    );

    res.json({ success: true });
  } catch (err) {
    console.error('Delete mail thread error:', err);
    res.status(500).json({ error: 'Failed to clear stale email thread.' });
  }
});

router.delete('/tasks/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid task ID.' });
      return;
    }

    await ensureSchemaInitialized();
    const pool = getPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT id, ae_user_id, ae_email, normalized_ae_email, task_type FROM ae_daily_tasks WHERE id = ? AND is_active = 1 LIMIT 1',
      [id]
    );
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    if (req.user.role === 'AE_MEMBER') {
      const aeCtx = await loadAeIdentityContext(pool);
      const allowedKeys = new Set(getStrictAeEmailKeys(req.user, aeCtx));
      const rowEmail = row.ae_email ? String(row.ae_email).trim().toLowerCase() : '';
      const rowNormEmail = row.normalized_ae_email
        ? String(row.normalized_ae_email).trim().toLowerCase()
        : '';
      const isOwner =
        Number(row.ae_user_id) === req.user.id ||
        (rowEmail && allowedKeys.has(rowEmail)) ||
        (rowNormEmail && allowedKeys.has(rowNormEmail));
      if (!isOwner) {
        res.status(403).json({ error: 'You can only remove your own submitted tasks.' });
        return;
      }
    }

    if (String(row.task_type) === 'Observation') {
      const [linkedBackupRows] = await pool.query<mysql.RowDataPacket[]>(
        'SELECT id FROM ae_daily_tasks WHERE linked_observation_id = ? AND is_active = 1 LIMIT 1',
        [id]
      );
      if (linkedBackupRows.length > 0) {
        res.status(400).json({
          error:
            'Cannot delete this Observation because a Backup Observation is linked to it. Please delete the linked Backup Observation first.',
        });
        return;
      }
    }

    await pool.query('UPDATE ae_daily_tasks SET is_active = 0 WHERE id = ?', [id]);

    await recordAuditLog({
      userId: req.user.id,
      userEmail: req.user.email,
      userRole: req.user.role,
      action: 'AE_TASK_DELETED',
      entityType: 'ae_daily_tasks',
      entityId: id,
      ipAddress: req.ip,
    });

    res.json({ success: true });
  } catch (err) {
    console.error('Delete task error:', err);
    res.status(500).json({ error: 'Failed to delete task.' });
  }
});

export default router;
