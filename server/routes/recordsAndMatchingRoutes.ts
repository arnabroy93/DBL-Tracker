import { Router, type Response } from 'express';
import mysql from 'mysql2/promise';
import { getPool, testMysqlConnection, ensureSchemaInitialized } from '../db/pool.ts';
import { env, isMysqlConfigured } from '../config/env.ts';
import { type AuthRequest, recordAuditLog, requireAuth, requireRole } from '../utils/auth.ts';
import { cleanString, normalizeAeEmail, normalizeCode, normalizeEmail } from '../utils/normalize.ts';
import { type MatchingStatus, applyManualMatchCorrection, runMatchingEngine } from '../services/matchingService.ts';
import { loadAeIdentityContext } from '../services/aeIdentityService.ts';
import { parseFiltersFromQuery } from '../services/analyticsService.ts';
import { type ReportType, generateReportBuffer } from '../services/reportService.ts';

const router = Router();

router.get('/observations', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 25)));
    const offset = (page - 1) * pageSize;

    const search = cleanString(req.query.search);
    const matchingStatus = cleanString(req.query.matchingStatus);
    const aeEmailParam = cleanString(req.query.aeEmail);
    const trainerEmail = normalizeEmail(req.query.trainerEmail);
    const centreCode = normalizeCode(req.query.centreCode);
    const state = cleanString(req.query.state);
    const startDate = cleanString(req.query.startDate);
    const endDate = cleanString(req.query.endDate);
    const batchCode = normalizeCode(req.query.batchCode);
    const observationType = cleanString(req.query.observationType);
    const month = cleanString(req.query.month);
    const year = cleanString(req.query.year);

    const clauses: string[] = ['o.is_active = 1'];
    const params: unknown[] = [];

    if (req.user.role === 'AE_MEMBER') {
      const keys = aeCtx.getAllKeysForAe(req.user.email);
      if (keys.length > 0) {
        clauses.push(`o.normalized_observer_email IN (${keys.map(() => '?').join(', ')})`);
        params.push(...keys);
      } else {
        clauses.push('o.normalized_observer_email = ?');
        params.push(normalizeAeEmail(req.user.email) || req.user.email.trim().toLowerCase());
      }
    }
    if (search) {
      clauses.push(
        '(o.observer_email LIKE ? OR o.trainer_email LIKE ? OR o.batch_code LIKE ? OR o.module_name LIKE ? OR tr.name LIKE ? OR ae.reporting_manager LIKE ? OR ae.normalized_ae_email LIKE ?)'
      );
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat, pat, pat, pat);
    }
    if (matchingStatus) {
      clauses.push("COALESCE(m.matching_status, 'Requires Manual Verification') = ?");
      params.push(matchingStatus);
    }
    if (aeEmailParam) {
      const keys = aeCtx.getAllKeysForAe(aeEmailParam);
      if (keys.length > 0) {
        clauses.push(`o.normalized_observer_email IN (${keys.map(() => '?').join(', ')})`);
        params.push(...keys);
      } else {
        clauses.push('o.normalized_observer_email = ?');
        params.push(normalizeAeEmail(aeEmailParam));
      }
    }
    if (trainerEmail) {
      clauses.push('o.normalized_trainer_email = ?');
      params.push(trainerEmail);
    }
    if (centreCode) {
      clauses.push('o.normalized_centre_code = ?');
      params.push(centreCode);
    }
    if (state) {
      clauses.push('COALESCE(tr.state, ae.state) = ?');
      params.push(state);
    }
    if (startDate) {
      clauses.push('o.observation_date >= ?');
      params.push(startDate);
    }
    if (endDate) {
      clauses.push('o.observation_date <= ?');
      params.push(endDate);
    }
    if (year) {
      clauses.push('YEAR(o.observation_date) = ?');
      params.push(Number(year));
    }
    if (month) {
      if (/^\d{4}-\d{2}$/.test(month)) {
        clauses.push("DATE_FORMAT(o.observation_date, '%Y-%m') = ?");
        params.push(month);
      } else {
        clauses.push('MONTH(o.observation_date) = ?');
        params.push(Number(month));
      }
    }
    if (batchCode) {
      clauses.push('o.normalized_batch_code LIKE ?');
      params.push(`%${batchCode}%`);
    }
    if (observationType) {
      clauses.push('o.observation_type = ?');
      params.push(observationType);
    }

    const whereSql = clauses.join(' AND ');
    const joins = `
      LEFT JOIN observation_session_matches m ON m.observation_id = o.id
      LEFT JOIN ae_members ae ON ae.id = COALESCE(m.ae_member_id, o.observer_ae_member_id)
      LEFT JOIN trainers tr ON tr.id = COALESCE(m.trainer_id, o.trainer_id)
    `;

    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM dbl_observations o ${joins} WHERE ${whereSql}`,
      params
    );
    const total = Number(countRows[0]?.total || 0);

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         o.id, o.observation_reference, DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date,
         DATE_FORMAT(o.submission_date, '%Y-%m-%d') AS submission_date, o.submission_time,
         COALESCE(o.normalized_observer_email, o.observer_email) AS observer_email,
         COALESCE(o.normalized_observer_email, o.observer_email) AS ae_member_name,
         o.trainer_email, COALESCE(tr.name, o.trainer_email) AS trainer_name,
         o.batch_code, o.normalized_batch_code, o.centre_code, o.normalized_centre_code,
         COALESCE(tr.state, ae.state) AS state,
         o.module_name, o.topic, o.observation_type, o.students_attending,
         o.total_achieved, o.total_achieved_percentage, o.facilitation_skills_percentage,
         o.independent_learning_percentage, o.discovery_learning_percentage,
         o.validation_application_percentage, o.subject_matter_expertise_percentage,
         o.interaction_percentage,
         COALESCE(m.matching_status, 'Requires Manual Verification') AS matching_status,
         m.match_method, m.confidence_score, m.scheduled_session_id
       FROM dbl_observations o
       ${joins}
       WHERE ${whereSql}
       ORDER BY o.observation_date DESC, o.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    const enrichedRows = rows.map((r) => {
      const obsEmail = r.observer_email ? String(r.observer_email) : null;
      const aeName = aeCtx.getAeDisplayName(obsEmail) || obsEmail || '';
      const batchTag = aeCtx.getBatchTag(
        r.normalized_batch_code ? String(r.normalized_batch_code) : r.batch_code ? String(r.batch_code) : null,
        r.normalized_centre_code ? String(r.normalized_centre_code) : r.centre_code ? String(r.centre_code) : null
      );
      return {
        ...r,
        ae_member_name: aeName,
        batch_category: batchTag ? batchTag.batchCategory : null,
        observing_ae_name: batchTag && batchTag.aeNames.length > 0 ? batchTag.aeNames.join(', ') : null,
      };
    });

    res.json({
      observations: enrichedRows,
      pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    });
  } catch (err) {
    console.error('List observations error:', err);
    res.status(500).json({ error: 'Failed to load observations.' });
  }
});

router.get('/observations/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid observation ID.' });
      return;
    }

    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         o.*,
         DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date_fmt,
         DATE_FORMAT(o.submission_date, '%Y-%m-%d') AS submission_date_fmt,
         m.matching_status, m.match_method, m.confidence_score, m.scheduled_session_id,
         m.match_details_json, m.candidate_session_ids_json, m.notes AS match_notes,
         COALESCE(o.normalized_observer_email, ae.normalized_ae_email, o.observer_email) AS ae_member_name, ae.manager_employee_code AS ae_emp_code,
         tr.name AS trainer_name, tr.employee_code AS trainer_emp_code, tr.state AS trainer_state,
         h.original_filename, r.excel_row_number AS excel_row_number
       FROM dbl_observations o
       LEFT JOIN observation_session_matches m ON m.observation_id = o.id
       LEFT JOIN ae_members ae ON ae.id = COALESCE(m.ae_member_id, o.observer_ae_member_id)
       LEFT JOIN trainers tr ON tr.id = COALESCE(m.trainer_id, o.trainer_id)
       LEFT JOIN file_upload_history h ON h.id = o.upload_id
       LEFT JOIN raw_imported_rows r ON r.id = o.raw_row_id
       WHERE o.id = ? LIMIT 1`,
      [id]
    );

    const obs = rows[0];
    if (!obs) {
      res.status(404).json({ error: 'Observation record not found.' });
      return;
    }

    if (req.user?.role === 'AE_MEMBER') {
      const allowedKeys = new Set(aeCtx.getAllKeysForAe(req.user.email));
      const obsKey = normalizeAeEmail(obs.normalized_observer_email || obs.observer_email) || '';
      if (!allowedKeys.has(obsKey)) {
        res.status(403).json({ error: 'Access denied to this observation record.' });
        return;
      }
    }

    const obsEmail = obs.normalized_observer_email || obs.observer_email;
    obs.ae_member_name = aeCtx.getAeDisplayName(obsEmail ? String(obsEmail) : null) || obs.ae_member_name;
    const batchTag = aeCtx.getBatchTag(
      obs.normalized_batch_code ? String(obs.normalized_batch_code) : obs.batch_code ? String(obs.batch_code) : null,
      obs.normalized_centre_code ? String(obs.normalized_centre_code) : obs.centre_code ? String(obs.centre_code) : null
    );
    obs.batch_category = batchTag ? batchTag.batchCategory : null;
    obs.observing_ae_name = batchTag && batchTag.aeNames.length > 0 ? batchTag.aeNames.join(', ') : null;

    // Fetch candidate scheduled sessions (same trainer or same batch) for manual verification
    const [candidateSessions] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, DATE_FORMAT(slot_date, '%Y-%m-%d') AS slot_date, trainer_email, batch_code,
              centre_code, program_name, scheduled_start_time, actual_start_time,
              scheduled_end_time, actual_end_time, actual_status
       FROM scheduled_sessions
       WHERE is_active = 1
         AND (normalized_trainer_email = ? OR normalized_batch_code = ?)
       ORDER BY ABS(DATEDIFF(slot_date, ?)) ASC
       LIMIT 20`,
      [obs.normalized_trainer_email || '', obs.normalized_batch_code || '', obs.observation_date_fmt || '2026-01-01']
    );

    res.json({
      observation: obs,
      candidateSessions,
    });
  } catch (err) {
    console.error('Observation detail error:', err);
    res.status(500).json({ error: 'Failed to load observation details.' });
  }
});

router.get('/sessions', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 25)));
    const offset = (page - 1) * pageSize;
    const search = cleanString(req.query.search);

    const clauses = ['s.is_active = 1'];
    const params: unknown[] = [];
    if (search) {
      clauses.push('(s.trainer_email LIKE ? OR s.batch_code LIKE ? OR s.centre_code LIKE ? OR s.program_name LIKE ?)');
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }

    const whereSql = clauses.join(' AND ');
    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM scheduled_sessions s WHERE ${whereSql}`,
      params
    );
    const total = Number(countRows[0]?.total || 0);

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT s.*, DATE_FORMAT(s.slot_date, '%Y-%m-%d') AS slot_date_fmt
       FROM scheduled_sessions s
       WHERE ${whereSql}
       ORDER BY s.slot_date DESC, s.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    res.json({ sessions: rows, pagination: { page, pageSize, total } });
  } catch (err) {
    console.error('List sessions error:', err);
    res.status(500).json({ error: 'Failed to load scheduled sessions.' });
  }
});

router.get('/trainers', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const search = cleanString(req.query.search);
    const clauses = ['is_active = 1'];
    const params: unknown[] = [];
    if (search) {
      clauses.push('(name LIKE ? OR email LIKE ? OR centre_code LIKE ? OR state LIKE ?)');
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, name, email, employee_code, role, state, centre_code, reporting_manager, ae_email,
              latest_grade, funder_name, DATE_FORMAT(date_of_joining, '%Y-%m-%d') AS date_of_joining,
              dbl_training_completed, focus_trainer
       FROM trainers
       WHERE ${clauses.join(' AND ')}
       ORDER BY name ASC LIMIT 500`,
      params
    );
    res.json({ trainers: rows });
  } catch (err) {
    console.error('List trainers error:', err);
    res.status(500).json({ error: 'Failed to load trainers.' });
  }
});

router.get('/ae-members', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         normalized_ae_email AS ae_email,
         normalized_ae_email AS reporting_manager,
         MAX(manager_employee_code) AS manager_employee_code,
         GROUP_CONCAT(DISTINCT state ORDER BY state SEPARATOR ', ') AS states,
         GROUP_CONCAT(DISTINCT centre_code ORDER BY centre_code SEPARATOR ', ') AS centres,
         COUNT(DISTINCT normalized_email) AS aligned_trainers_count
       FROM ae_members
       WHERE is_active = 1 AND normalized_ae_email IS NOT NULL
       GROUP BY normalized_ae_email
       ORDER BY normalized_ae_email ASC`
    );

    const byKey = new Map<
      string,
      {
        ae_email: string;
        ae_name: string;
        reporting_manager: string;
        manager_employee_code: string | null;
        states: Set<string>;
        centres: Set<string>;
        aligned_trainers_count: number;
        pilot_batches_count: number;
        control_batches_count: number;
      }
    >();

    for (const r of rows) {
      const rawEmail = String(r.ae_email || '');
      const key = aeCtx.resolveAeKey(rawEmail) || rawEmail;
      const batchSummary = aeCtx.getAeBatchSummary(key);
      if (!byKey.has(key)) {
        byKey.set(key, {
          ae_email: key,
          ae_name: aeCtx.getAeDisplayName(key) || key,
          reporting_manager: String(r.reporting_manager || key),
          manager_employee_code: r.manager_employee_code ? String(r.manager_employee_code) : null,
          states: new Set(),
          centres: new Set(batchSummary?.centres || []),
          aligned_trainers_count: 0,
          pilot_batches_count: batchSummary?.pilotBatchesCount ?? 0,
          control_batches_count: batchSummary?.controlBatchesCount ?? 0,
        });
      }
      const entry = byKey.get(key)!;
      entry.aligned_trainers_count += Number(r.aligned_trainers_count || 0);
      if (r.states) {
        for (const s of String(r.states).split(',')) {
          if (s.trim()) entry.states.add(s.trim());
        }
      }
      if (r.centres) {
        for (const c of String(r.centres).split(',')) {
          if (c.trim()) entry.centres.add(c.trim());
        }
      }
    }

    for (const ident of aeCtx.listAllAeIdentities()) {
      if (ident.pilotBatchesCount === 0 && ident.controlBatchesCount === 0) continue;
      if (!byKey.has(ident.aeKey)) {
        byKey.set(ident.aeKey, {
          ae_email: ident.aeKey,
          ae_name: ident.aeName,
          reporting_manager: ident.aeName,
          manager_employee_code: null,
          states: new Set(),
          centres: new Set(ident.centres),
          aligned_trainers_count: 0,
          pilot_batches_count: ident.pilotBatchesCount,
          control_batches_count: ident.controlBatchesCount,
        });
      }
    }

    const aeMembers = Array.from(byKey.values())
      .map((item) => ({
        ae_email: item.ae_email,
        ae_name: item.ae_name,
        reporting_manager: item.reporting_manager,
        manager_employee_code: item.manager_employee_code,
        states: Array.from(item.states).sort().join(', '),
        centres: Array.from(item.centres).sort().join(', '),
        aligned_trainers_count: item.aligned_trainers_count,
        pilot_batches_count: item.pilot_batches_count,
        control_batches_count: item.control_batches_count,
      }))
      .sort((a, b) => a.ae_name.localeCompare(b.ae_name));

    res.json({ aeMembers });
  } catch (err) {
    console.error('List AE members error:', err);
    res.status(500).json({ error: 'Failed to load AE members.' });
  }
});

router.post(
  '/matching/run',
  requireAuth,
  requireRole(['ADMIN', 'AE_MANAGER']),
  async (req: AuthRequest, res: Response) => {
    try {
      const forceRematchManual = Boolean(req.body?.forceRematchManual);
      const result = await runMatchingEngine({
        userId: req.user?.id,
        userEmail: req.user?.email,
        forceRematchManual,
      });
      res.json(result);
    } catch (err) {
      console.error('Run matching error:', err);
      res.status(500).json({ error: 'Failed to run matching engine.' });
    }
  }
);

router.get('/matching/results', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const status = cleanString(req.query.status);
    const clauses = ['o.is_active = 1'];
    const params: unknown[] = [];
    if (status) {
      clauses.push('m.matching_status = ?');
      params.push(status);
    }
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         m.*, o.observation_reference, DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date,
         o.observer_email, o.trainer_email, o.batch_code, o.centre_code,
         DATE_FORMAT(ss.slot_date, '%Y-%m-%d') AS matched_slot_date, ss.batch_code AS matched_batch_code
       FROM observation_session_matches m
       INNER JOIN dbl_observations o ON o.id = m.observation_id
       LEFT JOIN scheduled_sessions ss ON ss.id = m.scheduled_session_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY m.id DESC LIMIT 200`,
      params
    );
    res.json({ results: rows });
  } catch (err) {
    console.error('Matching results error:', err);
    res.status(500).json({ error: 'Failed to load matching results.' });
  }
});

router.post(
  '/matching/manual-correction',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!req.user) return;
      const observationId = Number(req.body?.observationId);
      const scheduledSessionId = req.body?.scheduledSessionId ? Number(req.body.scheduledSessionId) : null;
      const aeMemberId = req.body?.aeMemberId ? Number(req.body.aeMemberId) : null;
      const trainerId = req.body?.trainerId ? Number(req.body.trainerId) : null;
      const matchingStatus = (req.body?.matchingStatus || 'Matched – Confirmed') as MatchingStatus;
      const notes = cleanString(req.body?.notes);

      if (!Number.isInteger(observationId) || observationId <= 0) {
        res.status(400).json({ error: 'Valid observationId is required.' });
        return;
      }

      await applyManualMatchCorrection({
        observationId,
        scheduledSessionId,
        aeMemberId,
        trainerId,
        matchingStatus,
        notes,
        userId: req.user.id,
        userEmail: req.user.email,
        userRole: req.user.role,
      });

      res.json({ success: true });
    } catch (err) {
      console.error('Manual correction error:', err);
      res.status(500).json({ error: 'Failed to apply manual matching correction.' });
    }
  }
);

router.get('/exceptions', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const status = cleanString(req.query.status);
    const category = cleanString(req.query.category);
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 30)));
    const offset = (page - 1) * pageSize;

    const clauses = ['1=1'];
    const params: unknown[] = [];
    if (status) {
      clauses.push('e.resolution_status = ?');
      params.push(status);
    }
    if (category) {
      clauses.push('e.error_category = ?');
      params.push(category);
    }

    const whereSql = clauses.join(' AND ');
    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM data_quality_exceptions e WHERE ${whereSql}`,
      params
    );
    const total = Number(countRows[0]?.total || 0);

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         e.id, e.observation_id, e.scheduled_session_id, e.upload_id, e.raw_row_id,
         e.dataset_type, COALESCE(e.original_filename, h.original_filename) AS original_filename,
         COALESCE(e.excel_row_number, r.excel_row_number) AS excel_row_number,
         e.error_category, e.error_explanation, e.suggested_correction, e.resolution_status,
         e.resolution_notes, DATE_FORMAT(e.resolved_at, '%Y-%m-%d %H:%i:%s') AS resolved_at,
         DATE_FORMAT(e.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
         o.observer_email, o.trainer_email, o.batch_code, DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date
       FROM data_quality_exceptions e
       LEFT JOIN file_upload_history h ON h.id = e.upload_id
       LEFT JOIN raw_imported_rows r ON r.id = e.raw_row_id
       LEFT JOIN dbl_observations o ON o.id = e.observation_id
       WHERE ${whereSql}
       ORDER BY FIELD(e.resolution_status, 'OPEN', 'IN_REVIEW', 'RESOLVED', 'IGNORED'), e.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    res.json({ exceptions: rows, pagination: { page, pageSize, total } });
  } catch (err) {
    console.error('List exceptions error:', err);
    res.status(500).json({ error: 'Failed to load data quality exceptions.' });
  }
});

router.post(
  '/exceptions/:id/resolve',
  requireAuth,
  requireRole(['ADMIN', 'AE_MANAGER']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!req.user) return;
      const id = Number(req.params.id);
      const resolutionStatus = cleanString(req.body?.resolutionStatus) || 'RESOLVED';
      const resolutionNotes = cleanString(req.body?.resolutionNotes);

      if (!['OPEN', 'IN_REVIEW', 'RESOLVED', 'IGNORED'].includes(resolutionStatus)) {
        res.status(400).json({ error: 'Invalid resolutionStatus.' });
        return;
      }

      const pool = getPool();
      await pool.query(
        `UPDATE data_quality_exceptions
         SET resolution_status = ?, resolution_notes = ?, resolved_by_user_id = ?, resolved_at = NOW()
         WHERE id = ?`,
        [resolutionStatus, resolutionNotes, req.user.id, id]
      );

      await recordAuditLog({
        userId: req.user.id,
        userEmail: req.user.email,
        userRole: req.user.role,
        action: 'EXCEPTION_RESOLVED',
        entityType: 'data_quality_exceptions',
        entityId: id,
        details: { resolutionStatus, resolutionNotes },
        ipAddress: req.ip,
      });

      res.json({ success: true });
    } catch (err) {
      console.error('Resolve exception error:', err);
      res.status(500).json({ error: 'Failed to resolve exception.' });
    }
  }
);

router.get('/reports/:reportType', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) return;
    const reportType = req.params.reportType as ReportType;
    const validTypes: ReportType[] = [
      'ae-member',
      'ae-performance',
      'ae-detailed-performance',
      'trainer',
      'observation-matrix',
      'centre',
      'state',
      'monthly',
      'session-vs-observation',
      'unmatched',
      'duplicates',
      'raw-detailed',
      'pilot-control-batches',
    ];
    if (!validTypes.includes(reportType)) {
      res.status(400).json({ error: `Unsupported report type: ${reportType}` });
      return;
    }

    if (
      req.user.role === 'AE_MEMBER' &&
      reportType !== 'ae-performance' &&
      reportType !== 'ae-detailed-performance' &&
      reportType !== 'trainer'
    ) {
      res.status(403).json({ error: 'Insufficient permissions to export this report.' });
      return;
    }

    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const filters = parseFiltersFromQuery(req.query as Record<string, unknown>);
    const { buffer, filename, contentType } = await generateReportBuffer({
      reportType,
      format,
      filters,
      user: req.user,
    });

    await recordAuditLog({
      userId: req.user.id,
      userEmail: req.user.email,
      userRole: req.user.role,
      action: 'REPORT_EXPORTED',
      entityType: 'reports',
      entityId: reportType,
      details: { format, filters },
      ipAddress: req.ip,
    });

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    console.error('Report export error:', err);
    res.status(500).json({ error: 'Failed to generate report.' });
  }
});

router.get(
  '/audit-logs',
  requireAuth,
  requireRole(['ADMIN', 'AE_MANAGER']),
  async (_req: AuthRequest, res: Response) => {
    try {
      const pool = getPool();
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT id, user_email, user_role, action, entity_type, entity_id, details_json, ip_address,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
         FROM audit_logs ORDER BY id DESC LIMIT 200`
      );
      res.json({ logs: rows });
    } catch (err) {
      console.error('Audit logs error:', err);
      res.status(500).json({ error: 'Failed to load audit logs.' });
    }
  }
);

router.get('/system/status', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (_req: AuthRequest, res: Response) => {
  try {
    const configured = isMysqlConfigured();
    const conn = await testMysqlConnection();
    let reconciliation: Record<string, unknown> | null = null;

    if (conn.connected) {
      try {
        const pool = getPool();
        const [counts] = await pool.query<mysql.RowDataPacket[]>(
          `SELECT
             (SELECT COUNT(*) FROM raw_imported_rows WHERE dataset_type = 'DBL_OBSERVATION') AS raw_dbl_rows,
             (SELECT COUNT(*) FROM raw_imported_rows WHERE dataset_type = 'DBL_OBSERVATION' AND ingestion_status = 'IMPORTED') AS imported_dbl_rows,
             (SELECT COUNT(*) FROM raw_imported_rows WHERE dataset_type = 'DBL_OBSERVATION' AND ingestion_status = 'DUPLICATE') AS duplicate_dbl_rows,
             (SELECT COUNT(*) FROM raw_imported_rows WHERE dataset_type = 'DBL_OBSERVATION' AND ingestion_status = 'REJECTED') AS rejected_dbl_rows,
             (SELECT COUNT(*) FROM dbl_observations WHERE is_active = 1) AS active_dbl_observations,
             (SELECT COUNT(*) FROM scheduled_sessions WHERE is_active = 1) AS active_scheduled_sessions,
             (SELECT COUNT(*) FROM ae_members WHERE is_active = 1) AS active_ae_alignment_rows,
             (SELECT COUNT(*) FROM trainers WHERE is_active = 1) AS active_trainers,
             (SELECT COUNT(*) FROM ae_tracking_sheet WHERE is_active = 1) AS active_ae_tracking_rows,
             (SELECT COUNT(*) FROM data_quality_exceptions WHERE resolution_status = 'OPEN') AS open_exceptions`
        );
        reconciliation = counts[0] || null;
      } catch {
        reconciliation = null;
      }
    }

    res.json({
      mysqlConfigured: configured,
      mysqlConnected: conn.connected,
      mysqlVersion: conn.version || null,
      mysqlError: conn.error || null,
      mysqlHost: env.mysql.host ? `${env.mysql.host}:${env.mysql.port}` : null,
      mysqlDatabase: env.mysql.database,
      reconciliation,
    });
  } catch (err) {
    console.error('System status error:', err);
    res.status(500).json({ error: 'Failed to inspect system status.' });
  }
});

router.post(
  '/system/init-schema',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: AuthRequest, res: Response) => {
    try {
      const result = await ensureSchemaInitialized();
      await recordAuditLog({
        userId: req.user?.id,
        userEmail: req.user?.email,
        userRole: req.user?.role,
        action: 'SCHEMA_INITIALIZED',
        details: result,
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err) {
      console.error('Init schema error:', err);
      res.status(500).json({ error: 'Failed to initialize database schema.' });
    }
  }
);

export default router;
