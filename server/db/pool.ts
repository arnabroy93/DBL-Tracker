import mysql, { type Pool, type PoolConnection } from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { env, isMysqlConfigured } from '../config/env.ts';

declare global {
  var _mysqlPool: Pool | undefined;
  var _schemaInitialized: boolean | undefined;
  var _schemaInitPromise: Promise<{ initialized: boolean; tablesCreated: number; error?: string }> | undefined;
  var _inProcessLocks: Map<string, Promise<void>> | undefined;
}

function resolveSchemaSqlPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'sql', 'schema.sql'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'sql', 'schema.sql'),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'sql', 'schema.sql'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getLockMap(): Map<string, Promise<void>> {
  if (!global._inProcessLocks) {
    global._inProcessLocks = new Map<string, Promise<void>>();
  }
  return global._inProcessLocks;
}

export function isDeadlockError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; errno?: number; sqlState?: string; message?: string };
  return (
    e.code === 'ER_LOCK_DEADLOCK' ||
    e.errno === 1213 ||
    e.sqlState === '40001' ||
    (typeof e.message === 'string' && e.message.toLowerCase().includes('deadlock found'))
  );
}

export function getPool(): Pool {
  if (!isMysqlConfigured()) {
    throw new Error(
      'MySQL database is not configured. Set MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, and MYSQL_DATABASE in environment variables.'
    );
  }

  if (!global._mysqlPool) {
    const pool = mysql.createPool({
      host: env.mysql.host,
      port: env.mysql.port,
      user: env.mysql.user,
      password: env.mysql.password,
      database: env.mysql.database,
      waitForConnections: true,
      connectionLimit: env.isVercel ? 5 : 15,
      maxIdle: env.isVercel ? 2 : 10,
      idleTimeout: env.isVercel ? 20000 : 60000,
      connectTimeout: 10000,
      enableKeepAlive: true,
      queueLimit: 0,
      charset: 'utf8mb4',
      dateStrings: ['DATE'],
      ...(env.mysql.ssl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    const poolEmitter = pool as unknown as { on?: (event: string, listener: (err: unknown) => void) => void };
    if (typeof poolEmitter.on === 'function') {
      poolEmitter.on('error', (err) => {
        console.error('MySQL pool background error:', err);
        if (isTransientMysqlConnectionError(err)) {
          resetPoolCache();
        }
      });
    }
    global._mysqlPool = pool;
  }

  return global._mysqlPool;
}

export function isTransientMysqlConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const code = String(e.code || '').toUpperCase();
  const msg = String(e.message || '').toLowerCase();
  return (
    code === 'PROTOCOL_CONNECTION_LOST' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    msg.includes('connection lost') ||
    msg.includes('closed state') ||
    msg.includes('socket') ||
    msg.includes('read econnreset')
  );
}

export async function testMysqlConnection(): Promise<{ connected: boolean; error?: string; version?: string }> {
  if (!isMysqlConfigured()) {
    return {
      connected: false,
      error: 'MYSQL_HOST, MYSQL_USER, or MYSQL_DATABASE environment variables are not set.',
    };
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const pool = getPool();
      const [rows] = await pool.query<mysql.RowDataPacket[]>('SELECT VERSION() AS version');
      const version = rows[0]?.version ? String(rows[0].version) : 'MySQL 8+';
      return { connected: true, version };
    } catch (err: unknown) {
      if (attempt === 1 && isTransientMysqlConnectionError(err)) {
        resetPoolCache();
        continue;
      }
      const message = err instanceof Error ? err.message : 'Unable to connect to MySQL server.';
      return { connected: false, error: message };
    }
  }

  return { connected: false, error: 'Unable to connect to MySQL server.' };
}

const REQUIRED_SCHEMA_TABLES = [
  'users',
  'ae_members',
  'trainers',
  'pilot_batches',
  'control_batches',
  'ae_tracking_sheet',
  'dbl_observations',
  'scheduled_sessions',
  'observation_session_matches',
  'file_upload_history',
  'upload_source_headers',
  'raw_imported_rows',
  'import_logs',
  'data_quality_exceptions',
  'audit_logs',
  'upload_chunk_sessions',
  'upload_chunk_parts',
  'upload_preview_cache',
  'ae_daily_tasks',
  'ae_task_mail_threads',
];

async function applyAdminNameMigration(pool: Pool): Promise<void> {
  try {
    let totalAffected = 0;

    const [updArnab] = await pool.query<mysql.ResultSetHeader>(
      `UPDATE users
       SET name = 'arnab.roy'
       WHERE LOWER(TRIM(email)) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
         AND LOWER(TRIM(COALESCE(name, ''))) IN ('', 'admin', 'ae administrator', 'system administrator', 'administrator', 'arnab.roy')
         AND CAST(COALESCE(name, '') AS BINARY) <> 'arnab.roy'`
    );
    totalAffected += updArnab.affectedRows;

    const [updPiem] = await pool.query<mysql.ResultSetHeader>(
      `UPDATE users
       SET name = 'piem'
       WHERE LOWER(TRIM(email)) = 'piem@anudip.org'
         AND LOWER(TRIM(COALESCE(name, ''))) IN ('', 'admin', 'ae administrator', 'system administrator', 'administrator', 'arnab.roy', 'piem')
         AND CAST(COALESCE(name, '') AS BINARY) <> 'piem'`
    );
    totalAffected += updPiem.affectedRows;

    const [updPilot] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE pilot_batches
         SET observing_ae = 'arnab.roy'
         WHERE LOWER(TRIM(COALESCE(normalized_observing_ae, ''))) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
           AND LOWER(TRIM(COALESCE(observing_ae, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy')
           AND CAST(COALESCE(observing_ae, '') AS BINARY) <> 'arnab.roy'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updPilot.affectedRows;

    const [updPilotPiem] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE pilot_batches
         SET observing_ae = 'piem'
         WHERE LOWER(TRIM(COALESCE(normalized_observing_ae, ''))) = 'piem@anudip.org'
           AND LOWER(TRIM(COALESCE(observing_ae, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy', 'piem')
           AND CAST(COALESCE(observing_ae, '') AS BINARY) <> 'piem'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updPilotPiem.affectedRows;

    const [updControl] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE control_batches
         SET observing_ae = 'arnab.roy'
         WHERE LOWER(TRIM(COALESCE(normalized_observing_ae, ''))) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
           AND LOWER(TRIM(COALESCE(observing_ae, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy')
           AND CAST(COALESCE(observing_ae, '') AS BINARY) <> 'arnab.roy'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updControl.affectedRows;

    const [updControlPiem] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE control_batches
         SET observing_ae = 'piem'
         WHERE LOWER(TRIM(COALESCE(normalized_observing_ae, ''))) = 'piem@anudip.org'
           AND LOWER(TRIM(COALESCE(observing_ae, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy', 'piem')
           AND CAST(COALESCE(observing_ae, '') AS BINARY) <> 'piem'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updControlPiem.affectedRows;

    const [updAe] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE ae_members
         SET reporting_manager = 'arnab.roy'
         WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
           AND LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy')
           AND CAST(COALESCE(reporting_manager, '') AS BINARY) <> 'arnab.roy'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updAe.affectedRows;

    const [updTr] = await pool
      .query<mysql.ResultSetHeader>(
        `UPDATE trainers
         SET reporting_manager = 'arnab.roy'
         WHERE LOWER(TRIM(COALESCE(normalized_ae_email, ''))) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
           AND LOWER(TRIM(COALESCE(reporting_manager, ''))) IN ('admin', 'administrator', 'ae administrator', 'system administrator', 'arnab.roy')
           AND CAST(COALESCE(reporting_manager, '') AS BINARY) <> 'arnab.roy'`
      )
      .catch(() => [{ affectedRows: 0 } as mysql.ResultSetHeader]);
    totalAffected += updTr.affectedRows;

    if (totalAffected > 0) {
      await pool
        .query(
          `INSERT INTO audit_logs (user_email, user_role, action, entity_type, details_json)
           VALUES ('system', 'ADMIN', 'ADMIN_NAME_MIGRATED_ARNAB_ROY', 'users', ?)`,
          [JSON.stringify({ updatedRows: totalAffected })]
        )
        .catch(() => {});
    }
  } catch (err) {
    console.warn('Admin name migration check skipped:', err instanceof Error ? err.message : err);
  }
}

export async function ensureSchemaInitialized(): Promise<{ initialized: boolean; tablesCreated: number; error?: string }> {
  if (!isMysqlConfigured()) {
    return { initialized: false, tablesCreated: 0, error: 'MySQL is not configured.' };
  }

  if (global._schemaInitialized) {
    return { initialized: true, tablesCreated: 0 };
  }

  if (global._schemaInitPromise) {
    return global._schemaInitPromise;
  }

  global._schemaInitPromise = (async () => {
    const pool = getPool();

    // Fast-path check: verify all tables, latest ENUM values, and live pending admin name updates in a single roundtrip
    try {
      const placeholders = REQUIRED_SCHEMA_TABLES.map(() => '?').join(', ');
      const [checkRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN (${placeholders})) AS table_count,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'file_upload_history'
              AND COLUMN_NAME = 'dataset_type'
              AND COLUMN_TYPE LIKE '%PILOT_BATCHES%'
              AND COLUMN_TYPE LIKE '%CONTROL_BATCHES%'
              AND COLUMN_TYPE LIKE '%AE_TRACKING%') AS has_batch_enum,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'status'
              AND COLUMN_TYPE LIKE '%Rescheduled By Trainer%'
              AND COLUMN_TYPE LIKE '%Done the planned%'
              AND COLUMN_TYPE LIKE '%Cancel by AE%'
              AND COLUMN_TYPE LIKE '%Cancel by HR%'
              AND COLUMN_TYPE NOT LIKE '%''Rescheduled''%') AS has_task_status_col,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'linked_observation_id') AS has_linked_obs_col,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_task_mail_threads'
              AND COLUMN_NAME = 'initial_task_ids_json') AS has_thread_initial_cols,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'task_type'
              AND COLUMN_TYPE LIKE '%Interview%'
              AND COLUMN_TYPE LIKE '%Mock Interview%') AS has_interview_task_type,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'remarks') AS has_task_remarks_col,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'is_late_entry') AS has_task_late_entry_col,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'late_by_minutes') AS has_task_late_by_minutes_col,
           (SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'ae_daily_tasks'
              AND COLUMN_NAME = 'backup_status') AS has_task_backup_status_col,
           (SELECT COUNT(*)
            FROM ae_daily_tasks
            WHERE backup_status = 'No Session Found Against Scheduled Time') AS pending_backup_status_fixes,
           (SELECT COUNT(*)
            FROM users
            WHERE (
              LOWER(TRIM(email)) IN ('arnab.roy@anudip.org', 'arnabredmi3sprime@gmail.com')
              AND LOWER(TRIM(COALESCE(name, ''))) IN ('', 'admin', 'ae administrator', 'system administrator', 'administrator', 'arnab.roy')
              AND CAST(COALESCE(name, '') AS BINARY) <> 'arnab.roy'
            ) OR (
              LOWER(TRIM(email)) = 'piem@anudip.org'
              AND LOWER(TRIM(COALESCE(name, ''))) IN ('', 'admin', 'ae administrator', 'system administrator', 'administrator', 'arnab.roy', 'piem')
              AND CAST(COALESCE(name, '') AS BINARY) <> 'piem'
            )) AS pending_admin_name_fixes`,
        REQUIRED_SCHEMA_TABLES
      );
      const tableCount = Number(checkRows[0]?.table_count || 0);
      const hasBatchEnum = Number(checkRows[0]?.has_batch_enum || 0);
      const hasTaskStatusCol = Number(checkRows[0]?.has_task_status_col || 0);
      const hasLinkedObsCol = Number(checkRows[0]?.has_linked_obs_col || 0);
      const hasThreadInitialCols = Number(checkRows[0]?.has_thread_initial_cols || 0);
      const hasInterviewTaskType = Number(checkRows[0]?.has_interview_task_type || 0);
      const hasTaskRemarksCol = Number(checkRows[0]?.has_task_remarks_col || 0);
      const hasTaskLateEntryCol = Number(checkRows[0]?.has_task_late_entry_col || 0);
      const hasTaskLateByMinutesCol = Number(checkRows[0]?.has_task_late_by_minutes_col || 0);
      const hasTaskBackupStatusCol = Number(checkRows[0]?.has_task_backup_status_col || 0);
      const pendingBackupStatusFixes = Number(checkRows[0]?.pending_backup_status_fixes || 0);
      const pendingAdminNameFixes = Number(checkRows[0]?.pending_admin_name_fixes || 0);
      if (
        tableCount >= REQUIRED_SCHEMA_TABLES.length &&
        hasBatchEnum >= 1 &&
        hasTaskStatusCol >= 1 &&
        hasLinkedObsCol >= 1 &&
        hasThreadInitialCols >= 1 &&
        hasInterviewTaskType >= 1 &&
        hasTaskRemarksCol >= 1 &&
        hasTaskLateEntryCol >= 1 &&
        hasTaskLateByMinutesCol >= 1 &&
        hasTaskBackupStatusCol >= 1
      ) {
        if (pendingBackupStatusFixes > 0) {
          await pool.query(
            `UPDATE ae_daily_tasks
             SET backup_status = 'No Scheduled Session Found'
             WHERE backup_status = 'No Session Found Against Scheduled Time'`
          );
        }
        if (pendingAdminNameFixes > 0) {
          await applyAdminNameMigration(pool);
        }
        global._schemaInitialized = true;
        return { initialized: true, tablesCreated: 0 };
      }
    } catch {
      // Fall through to full schema initialization if fast check fails
    }

    const schemaPath = resolveSchemaSqlPath();
    if (!schemaPath) {
      return { initialized: false, tablesCreated: 0, error: 'Schema file sql/schema.sql not found.' };
    }

    const sqlText = fs.readFileSync(schemaPath, 'utf8');
    const cleanedSql = sqlText
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');

    const statements = cleanedSql
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    let conn: PoolConnection | null = null;
    let tablesCreated = 0;

    try {
      conn = await pool.getConnection();
      for (const stmt of statements) {
        await conn.query(stmt);
        if (/^CREATE TABLE/i.test(stmt)) {
          tablesCreated++;
        }
      }

      // Ensure existing tables include PILOT_BATCHES, CONTROL_BATCHES, and AE_TRACKING in dataset_type ENUMs
      const enumTables = [
        'file_upload_history',
        'upload_source_headers',
        'raw_imported_rows',
        'data_quality_exceptions',
      ];
      const [colRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT TABLE_NAME, COLUMN_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND COLUMN_NAME = 'dataset_type'
           AND TABLE_NAME IN (?, ?, ?, ?)`,
        enumTables
      );
      for (const row of colRows) {
        const colType = String(row.COLUMN_TYPE || '');
        const tableName = String(row.TABLE_NAME || '');
        if (
          (!colType.includes('PILOT_BATCHES') || !colType.includes('CONTROL_BATCHES') || !colType.includes('AE_TRACKING')) &&
          enumTables.includes(tableName)
        ) {
          await conn.query(
            `ALTER TABLE ${tableName}
             MODIFY COLUMN dataset_type ENUM('DBL_OBSERVATION', 'SESSION_SCHEDULED', 'AE_ALIGNMENT', 'PILOT_BATCHES', 'CONTROL_BATCHES', 'AE_TRACKING') NOT NULL`
          );
        }
      }

      // Ensure existing ae_daily_tasks table has updated status ENUM values
      const [taskStatusRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COLUMN_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'status'
         LIMIT 1`
      );
      if (taskStatusRows.length === 0) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           ADD COLUMN status ENUM('Pending', 'Completed', 'Done the planned', 'Rescheduled By Trainer', 'Cancel by AE', 'Cancel by HR') NOT NULL DEFAULT 'Pending' AFTER description,
           ADD KEY idx_ae_tasks_status (status)`
        );
      } else {
        const currentStatusCol = String(taskStatusRows[0]?.COLUMN_TYPE || '');
        const hasLegacyRescheduled = /'Rescheduled'/.test(currentStatusCol);
        const hasAllNewStatuses =
          currentStatusCol.includes('Done the planned') &&
          currentStatusCol.includes('Rescheduled By Trainer') &&
          currentStatusCol.includes('Cancel by AE') &&
          currentStatusCol.includes('Cancel by HR');
        if (hasLegacyRescheduled || !hasAllNewStatuses) {
          if (hasLegacyRescheduled) {
            await conn.query(
              `ALTER TABLE ae_daily_tasks
               MODIFY COLUMN status ENUM('Pending', 'Completed', 'Done the planned', 'Rescheduled', 'Rescheduled By Trainer', 'Cancel by AE', 'Cancel by HR') NOT NULL DEFAULT 'Pending'`
            );
            await conn.query(
              `UPDATE ae_daily_tasks
               SET status = 'Rescheduled By Trainer'
               WHERE status = 'Rescheduled'`
            );
          }
          await conn.query(
            `ALTER TABLE ae_daily_tasks
             MODIFY COLUMN status ENUM('Pending', 'Completed', 'Done the planned', 'Rescheduled By Trainer', 'Cancel by AE', 'Cancel by HR') NOT NULL DEFAULT 'Pending'`
          );
        }
      }

      // Ensure existing ae_daily_tasks table has linked_observation_id column
      const [linkedObsRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'linked_observation_id'`
      );
      if (Number(linkedObsRows[0]?.cnt || 0) === 0) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           ADD COLUMN linked_observation_id BIGINT UNSIGNED NULL AFTER task_type,
           ADD KEY idx_ae_tasks_linked_obs (linked_observation_id)`
        );
      }

      // Ensure existing ae_daily_tasks table has backup_status column
      const [backupStatusRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'backup_status'`
      );
      if (Number(backupStatusRows[0]?.cnt || 0) === 0) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           ADD COLUMN backup_status VARCHAR(100) NULL DEFAULT NULL AFTER linked_observation_id`
        );
      } else {
        await conn.query(
          `UPDATE ae_daily_tasks
           SET backup_status = 'No Scheduled Session Found'
           WHERE backup_status = 'No Session Found Against Scheduled Time'`
        );
      }

      // Ensure ae_daily_tasks.task_type ENUM includes Interview and Mock Interview
      const [taskTypeRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COLUMN_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'task_type'
         LIMIT 1`
      );
      const currentTaskTypeCol = String(taskTypeRows[0]?.COLUMN_TYPE || '');
      if (
        currentTaskTypeCol &&
        (!currentTaskTypeCol.includes('Interview') || !currentTaskTypeCol.includes('Mock Interview'))
      ) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           MODIFY COLUMN task_type ENUM('Observation', 'Backup Observation', 'Meeting', 'Training', 'Interview', 'Mock Interview', 'Other Activity') NOT NULL`
        );
      }

      // Ensure existing ae_daily_tasks table has remarks column
      const [remarksColRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'remarks'`
      );
      if (Number(remarksColRows[0]?.cnt || 0) === 0) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           ADD COLUMN remarks TEXT NULL AFTER description`
        );
      }

      // Ensure existing ae_daily_tasks table has late entry columns
      const [lateEntryColRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_daily_tasks'
           AND COLUMN_NAME = 'is_late_entry'`
      );
      if (Number(lateEntryColRows[0]?.cnt || 0) === 0) {
        await conn.query(
          `ALTER TABLE ae_daily_tasks
           ADD COLUMN is_late_entry TINYINT(1) NOT NULL DEFAULT 0 AFTER status,
           ADD COLUMN late_acknowledged_at TIMESTAMP NULL DEFAULT NULL AFTER is_late_entry,
           ADD COLUMN late_by_minutes INT UNSIGNED NULL DEFAULT NULL AFTER late_acknowledged_at`
        );
      } else {
        const [lateByMinRows] = await conn.query<mysql.RowDataPacket[]>(
          `SELECT COUNT(*) AS cnt
           FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'ae_daily_tasks'
             AND COLUMN_NAME = 'late_by_minutes'`
        );
        if (Number(lateByMinRows[0]?.cnt || 0) === 0) {
          await conn.query(
            `ALTER TABLE ae_daily_tasks
             ADD COLUMN late_by_minutes INT UNSIGNED NULL DEFAULT NULL AFTER late_acknowledged_at`
          );
        }
      }

      // Ensure ae_task_mail_threads tracks start-of-day tasks for separating Additional Activity in reply emails
      const [threadInitialRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'ae_task_mail_threads'
           AND COLUMN_NAME = 'initial_task_ids_json'`
      );
      if (Number(threadInitialRows[0]?.cnt || 0) === 0) {
        await conn.query(
          `ALTER TABLE ae_task_mail_threads
           ADD COLUMN initial_sent_at_ms BIGINT UNSIGNED NULL AFTER last_mail_kind,
           ADD COLUMN initial_task_ids_json JSON NULL AFTER initial_sent_at_ms`
        );
      }

      await applyAdminNameMigration(pool);

      global._schemaInitialized = true;
      return { initialized: true, tablesCreated };
    } catch (err: unknown) {
      global._schemaInitialized = false;
      const message = err instanceof Error ? err.message : 'Schema initialization failed.';
      return { initialized: false, tablesCreated, error: message };
    } finally {
      if (conn) {
        conn.release();
      }
      global._schemaInitPromise = undefined;
    }
  })();

  return global._schemaInitPromise;
}

export async function withTransaction<T>(
  fn: (conn: PoolConnection) => Promise<T>,
  maxRetries = 4
): Promise<T> {
  const pool = getPool();

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const conn = await pool.getConnection();
    try {
      await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch {
        // ignore rollback failure on broken connection
      }
      if (isDeadlockError(err) && attempt < maxRetries) {
        const delayMs = 75 * attempt + Math.floor(Math.random() * 80);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  throw new Error('Transaction failed after maximum deadlock retry attempts.');
}

export async function withWriteLock<T>(lockName: string, fn: () => Promise<T>): Promise<T> {
  const locks = getLockMap();
  const prev = locks.get(lockName) || Promise.resolve();

  let releaseInProcess!: () => void;
  const next = new Promise<void>((resolve) => {
    releaseInProcess = resolve;
  });
  const chained = prev.then(() => next, () => next);
  locks.set(lockName, chained);

  await prev.catch(() => {});

  const pool = getPool();
  const lockConn = await pool.getConnection();
  let acquiredDbLock = false;

  try {
    const [rows] = await lockConn.query<mysql.RowDataPacket[]>(
      'SELECT GET_LOCK(?, 30) AS acquired',
      [lockName]
    );
    acquiredDbLock = Number(rows[0]?.acquired) === 1;
    if (!acquiredDbLock) {
      throw new Error('Another database write operation is still in progress. Please retry in a moment.');
    }
    return await fn();
  } finally {
    if (acquiredDbLock) {
      await lockConn.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {});
    }
    lockConn.release();
    releaseInProcess();
    if (locks.get(lockName) === chained) {
      locks.delete(lockName);
    }
  }
}

export function resetPoolCache(): void {
  global._schemaInitialized = false;
  global._schemaInitPromise = undefined;
  if (global._mysqlPool) {
    global._mysqlPool.end().catch(() => {});
    global._mysqlPool = undefined;
  }
}
