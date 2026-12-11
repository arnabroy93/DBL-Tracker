import express, { type NextFunction, Router, type Response } from 'express';
import crypto from 'crypto';
import multer from 'multer';
import path from 'path';
import mysql from 'mysql2/promise';
import ExcelJS from 'exceljs';
import { env } from '../config/env.ts';
import { ensureSchemaInitialized, getPool } from '../db/pool.ts';
import { type AuthRequest, requireAuth, requireRole } from '../utils/auth.ts';
import { loadAeIdentityContext } from '../services/aeIdentityService.ts';
import { type DatasetType } from '../utils/excelHeaders.ts';
import {
  type ImportMode,
  confirmWorkbookImport,
  parseAndPreviewWorkbook,
  previewParsedMatrix,
  rollbackUploadById,
  validatePreviewReadyForConfirm,
} from '../services/excelService.ts';

const router = Router();

const ALLOWED_EXTENSIONS = new Set(['.xlsx', '.xls', '.csv']);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const JOB_TTL_MS = 15 * 60 * 1000;

interface UploadAsyncJob {
  jobId: string;
  userId: number;
  type: 'PREVIEW' | 'CONFIRM';
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  stage: string;
  progressPct: number;
  result: unknown | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}

const uploadJobs = new Map<string, UploadAsyncJob>();

function cleanupUploadStores(): void {
  const now = Date.now();
  for (const [id, job] of uploadJobs.entries()) {
    const refTime = job.finishedAt ?? job.createdAt;
    if (now - refTime > JOB_TTL_MS) {
      uploadJobs.delete(id);
    }
  }
}

const rawChunkParser = express.raw({
  type: ['application/octet-stream', 'application/octet'],
  limit: '2mb',
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES, // 50 MB for large Excel files
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error('Unsupported file type. Only .xlsx, .xls, and .csv files are permitted.'));
      return;
    }
    cb(null, true);
  },
});

const singleFileMiddleware = upload.single('file');

function runSingleFileUpload(req: AuthRequest, res: Response, next: NextFunction): void {
  singleFileMiddleware(req, res, (err: unknown) => {
    if (err) {
      // Drain incoming multipart body so Chromium receives clean 400 JSON instead of ERR_CONNECTION_RESET
      req.resume();
      const message =
        err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
          ? 'File exceeds the 50 MB upload limit.'
          : err instanceof Error
            ? err.message
            : 'File upload failed.';
      res.status(400).json({ error: message });
      return;
    }
    next();
  });
}

function handlePreviewUpload(datasetType: DatasetType) {
  return async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please select an Excel or CSV file to upload.' });
        return;
      }
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const preview = await parseAndPreviewWorkbook({
        buffer: req.file.buffer,
        filename: req.file.originalname,
        fileSizeBytes: req.file.size,
        datasetType,
        user: req.user,
      });

      res.json(preview);
    } catch (err: unknown) {
      console.error(`Upload preview error (${datasetType}):`, err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.',
      });
    }
  };
}

const SLUG_TO_DATASET: Record<string, DatasetType> = {
  'dbl-observation': 'DBL_OBSERVATION',
  'session-scheduled': 'SESSION_SCHEDULED',
  'ae-alignment': 'AE_ALIGNMENT',
  'pilot-batches': 'PILOT_BATCHES',
  'control-batches': 'CONTROL_BATCHES',
  'ae-tracking': 'AE_TRACKING',
};

router.post(
  '/uploads/chunk/init',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: AuthRequest, res: Response) => {
    cleanupUploadStores();
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const datasetSlug = String(req.body?.datasetSlug || '');
      const datasetType = SLUG_TO_DATASET[datasetSlug];
      if (!datasetType) {
        res.status(400).json({ error: 'Invalid dataset endpoint specified.' });
        return;
      }

      const rawFilename = typeof req.body?.filename === 'string' ? req.body.filename : '';
      const filename = path.basename(rawFilename).trim() || 'upload.xlsx';
      const ext = path.extname(filename).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        res.status(400).json({ error: 'Unsupported file type. Only .xlsx, .xls, and .csv files are permitted.' });
        return;
      }

      const fileSizeBytes = Number(req.body?.fileSizeBytes);
      const totalChunks = Number(req.body?.totalChunks);
      if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: 'File must be between 1 byte and 50 MB.' });
        return;
      }
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 200) {
        res.status(400).json({ error: 'Invalid chunk count.' });
        return;
      }

      await ensureSchemaInitialized();
      const pool = getPool();
      await pool.query('DELETE FROM upload_chunk_sessions WHERE expires_at < NOW()').catch(() => {});

      const uploadSessionId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO upload_chunk_sessions
         (upload_session_id, user_id, dataset_type, filename, file_size_bytes, total_chunks, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 20 MINUTE))`,
        [uploadSessionId, req.user.id, datasetType, filename.slice(0, 255), fileSizeBytes, totalChunks]
      );

      res.status(201).json({ uploadSessionId });
    } catch (err: unknown) {
      console.error('Chunk upload init error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to initialize upload session.',
      });
    }
  }
);

router.post(
  '/uploads/chunk/:uploadSessionId/complete',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: AuthRequest, res: Response) => {
    cleanupUploadStores();
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const uploadSessionId = String(req.params.uploadSessionId || '');
      const pool = getPool();
      const [sessRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT upload_session_id, user_id, dataset_type, filename, file_size_bytes, total_chunks
         FROM upload_chunk_sessions
         WHERE upload_session_id = ? AND user_id = ? AND expires_at >= NOW()
         LIMIT 1`,
        [uploadSessionId, req.user.id]
      );
      const session = sessRows[0];
      if (!session) {
        res.status(404).json({ error: 'Upload session expired or not found. Please re-select the file.' });
        return;
      }

      const totalChunks = Number(session.total_chunks);
      const [partRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT chunk_index, chunk_data
         FROM upload_chunk_parts
         WHERE upload_session_id = ?
         ORDER BY chunk_index ASC`,
        [uploadSessionId]
      );

      const chunkMap = new Map<number, Buffer>();
      for (const p of partRows) {
        const idx = Number(p.chunk_index);
        chunkMap.set(idx, Buffer.isBuffer(p.chunk_data) ? p.chunk_data : Buffer.from(p.chunk_data));
      }

      const orderedBuffers: Buffer[] = [];
      for (let i = 0; i < totalChunks; i++) {
        const buf = chunkMap.get(i);
        if (!buf) {
          res.status(400).json({ error: `Missing upload chunk #${i + 1}. Please retry the upload.` });
          return;
        }
        orderedBuffers.push(buf);
      }

      const fullBuffer = Buffer.concat(orderedBuffers);
      await pool.query('DELETE FROM upload_chunk_sessions WHERE upload_session_id = ?', [uploadSessionId]).catch(() => {});

      if (fullBuffer.length === 0 || fullBuffer.length > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: 'Uploaded file size is invalid or exceeds the 50 MB limit.' });
        return;
      }

      const datasetType = String(session.dataset_type) as DatasetType;
      const filename = String(session.filename);
      const jobId = crypto.randomUUID();

      // Vercel serverless functions freeze execution immediately after sending HTTP response,
      // so run parsing inline inside the request lifecycle on Vercel.
      if (env.isVercel) {
        const preview = await parseAndPreviewWorkbook({
          buffer: fullBuffer,
          filename,
          fileSizeBytes: fullBuffer.length,
          datasetType,
          user: req.user,
        });
        res.json({
          jobId,
          type: 'PREVIEW',
          status: 'COMPLETED',
          stage: 'Preview ready',
          progressPct: 100,
          result: preview,
          error: null,
        });
        return;
      }

      const job: UploadAsyncJob = {
        jobId,
        userId: req.user.id,
        type: 'PREVIEW',
        status: 'PROCESSING',
        stage: 'Parsing uploaded workbook...',
        progressPct: 10,
        result: null,
        error: null,
        createdAt: Date.now(),
        finishedAt: null,
      };
      uploadJobs.set(jobId, job);

      const user = req.user;
      setImmediate(async () => {
        try {
          const preview = await parseAndPreviewWorkbook({
            buffer: fullBuffer,
            filename,
            fileSizeBytes: fullBuffer.length,
            datasetType,
            user,
            onProgress: (stage, progressPct) => {
              job.stage = stage;
              job.progressPct = progressPct;
            },
          });
          job.status = 'COMPLETED';
          job.stage = 'Preview ready';
          job.progressPct = 100;
          job.result = preview;
          job.finishedAt = Date.now();
        } catch (err: unknown) {
          console.error(`Async upload preview error (${datasetType}):`, err);
          job.status = 'FAILED';
          job.stage = 'Failed';
          job.error = err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.';
          job.finishedAt = Date.now();
        }
      });

      res.status(202).json({ jobId, status: job.status, stage: job.stage, progressPct: job.progressPct });
    } catch (err: unknown) {
      console.error('Complete chunk upload error:', err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.',
      });
    }
  }
);

router.post(
  '/uploads/chunk/:uploadSessionId/:chunkIndex',
  requireAuth,
  requireRole(['ADMIN']),
  rawChunkParser,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }

      const uploadSessionId = String(req.params.uploadSessionId || '');
      const pool = getPool();
      const [sessRows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT total_chunks FROM upload_chunk_sessions
         WHERE upload_session_id = ? AND user_id = ? AND expires_at >= NOW()
         LIMIT 1`,
        [uploadSessionId, req.user.id]
      );
      const session = sessRows[0];
      if (!session) {
        res.status(404).json({ error: 'Upload session expired or not found. Please re-select the file.' });
        return;
      }

      const chunkIndex = Number(req.params.chunkIndex);
      const totalChunks = Number(session.total_chunks);
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
        res.status(400).json({ error: 'Invalid chunk index.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty or invalid binary upload chunk.' });
        return;
      }

      await pool.query(
        `INSERT INTO upload_chunk_parts (upload_session_id, chunk_index, chunk_data)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE chunk_data = VALUES(chunk_data)`,
        [uploadSessionId, chunkIndex, Buffer.from(req.body)]
      );

      res.json({ ok: true, chunkIndex, receivedBytes: req.body.length });
    } catch (err: unknown) {
      console.error('Upload chunk part error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to store upload chunk.',
      });
    }
  }
);

router.post('/uploads/confirm-async', requireAuth, requireRole(['ADMIN']), async (req: AuthRequest, res: Response) => {
  cleanupUploadStores();
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const previewId = typeof req.body?.previewId === 'string' ? req.body.previewId : '';
    const importMode = (req.body?.importMode === 'FULL_REFRESH' ? 'FULL_REFRESH' : 'INCREMENTAL') as ImportMode;
    const confirmFullRefresh = Boolean(req.body?.confirmFullRefresh);

    if (!previewId) {
      res.status(400).json({ error: 'previewId is required.' });
      return;
    }

    await validatePreviewReadyForConfirm({
      previewId,
      importMode,
      confirmFullRefresh,
      user: req.user,
    });

    const jobId = crypto.randomUUID();
    const user = req.user;
    const ipAddress = req.ip;

    if (env.isVercel) {
      const summary = await confirmWorkbookImport({
        previewId,
        importMode,
        confirmFullRefresh,
        user,
        ipAddress,
      });
      res.json({
        jobId,
        type: 'CONFIRM',
        status: 'COMPLETED',
        stage: 'Import complete',
        progressPct: 100,
        result: summary,
        error: null,
      });
      return;
    }

    const job: UploadAsyncJob = {
      jobId,
      userId: req.user.id,
      type: 'CONFIRM',
      status: 'PROCESSING',
      stage: 'Starting MySQL import transaction...',
      progressPct: 5,
      result: null,
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
    };
    uploadJobs.set(jobId, job);

    setImmediate(async () => {
      try {
        const summary = await confirmWorkbookImport({
          previewId,
          importMode,
          confirmFullRefresh,
          user,
          ipAddress,
          onProgress: (stage, progressPct) => {
            job.stage = stage;
            job.progressPct = progressPct;
          },
        });
        job.status = 'COMPLETED';
        job.stage = 'Import complete';
        job.progressPct = 100;
        job.result = summary;
        job.finishedAt = Date.now();
      } catch (err: unknown) {
        console.error('Async confirm import error:', err);
        job.status = 'FAILED';
        job.stage = 'Failed';
        job.error = err instanceof Error ? err.message : 'Import failed and was safely rolled back.';
        job.finishedAt = Date.now();
      }
    });

    res.status(202).json({ jobId, status: job.status, stage: job.stage, progressPct: job.progressPct });
  } catch (err: unknown) {
    console.error('Confirm async validation error:', err);
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to start import.',
    });
  }
});

router.get('/uploads/jobs/:jobId', requireAuth, requireRole(['ADMIN']), (req: AuthRequest, res: Response) => {
  cleanupUploadStores();
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const jobId = String(req.params.jobId || '');
  const job = uploadJobs.get(jobId);
  if (!job || job.userId !== req.user.id) {
    res.status(404).json({ error: 'Upload job expired or server restarted. Please retry.' });
    return;
  }
  res.json({
    jobId: job.jobId,
    type: job.type,
    status: job.status,
    stage: job.stage,
    progressPct: job.progressPct,
    result: job.status === 'COMPLETED' ? job.result : null,
    error: job.status === 'FAILED' ? job.error : null,
  });
});

router.post(
  '/uploads/:datasetSlug/preview-json',
  requireAuth,
  requireRole(['ADMIN']),
  async (req: AuthRequest, res: Response) => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const datasetType = SLUG_TO_DATASET[String(req.params.datasetSlug || '')];
      if (!datasetType) {
        res.status(404).json({ error: 'Unknown dataset upload endpoint.' });
        return;
      }

      const matrix = req.body?.matrix;
      const filename = typeof req.body?.filename === 'string' ? req.body.filename : 'upload.xlsx';
      const sheetName = typeof req.body?.sheetName === 'string' ? req.body.sheetName : 'Sheet1';
      const fileSizeBytes = Number(req.body?.fileSizeBytes || 0);
      const date1904 = Boolean(req.body?.date1904);
      const fileHashSha256 = typeof req.body?.fileHashSha256 === 'string' ? req.body.fileHashSha256 : undefined;
      const columnNumberFormats =
        req.body?.columnNumberFormats && typeof req.body.columnNumberFormats === 'object'
          ? (req.body.columnNumberFormats as Record<number, string[]>)
          : undefined;

      if (!Array.isArray(matrix) || matrix.length === 0) {
        res.status(400).json({ error: 'The uploaded worksheet is empty.' });
        return;
      }

      const preview = await previewParsedMatrix({
        matrix: matrix as unknown[][],
        sheetName,
        date1904,
        columnNumberFormats,
        filename,
        fileSizeBytes: Number.isFinite(fileSizeBytes) ? fileSizeBytes : 0,
        fileHashSha256,
        datasetType,
        user: req.user,
      });

      res.json(preview);
    } catch (err: unknown) {
      console.error(`JSON preview error (${req.params.datasetSlug}):`, err);
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to parse uploaded spreadsheet.',
      });
    }
  }
);

router.post(
  '/uploads/dbl-observation',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('DBL_OBSERVATION')
);

router.post(
  '/uploads/session-scheduled',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('SESSION_SCHEDULED')
);

router.post(
  '/uploads/ae-alignment',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('AE_ALIGNMENT')
);

router.post(
  '/uploads/pilot-batches',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('PILOT_BATCHES')
);

router.post(
  '/uploads/control-batches',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('CONTROL_BATCHES')
);

router.post(
  '/uploads/ae-tracking',
  requireAuth,
  requireRole(['ADMIN']),
  runSingleFileUpload,
  handlePreviewUpload('AE_TRACKING')
);

router.post('/uploads/confirm', requireAuth, requireRole(['ADMIN']), async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const previewId = typeof req.body?.previewId === 'string' ? req.body.previewId : '';
    const importMode = (req.body?.importMode === 'FULL_REFRESH' ? 'FULL_REFRESH' : 'INCREMENTAL') as ImportMode;
    const confirmFullRefresh = Boolean(req.body?.confirmFullRefresh);

    if (!previewId) {
      res.status(400).json({ error: 'previewId is required.' });
      return;
    }

    const summary = await confirmWorkbookImport({
      previewId,
      importMode,
      confirmFullRefresh,
      user: req.user,
      ipAddress: req.ip,
    });

    res.json(summary);
  } catch (err: unknown) {
    console.error('Confirm import error:', err);
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Import failed and was safely rolled back.',
    });
  }
});

router.get('/uploads/history', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const pool = getPool();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         id, upload_uuid, dataset_type, import_mode, original_filename, file_size_bytes,
         uploaded_by_email, total_rows, valid_rows, imported_rows, duplicate_rows, rejected_rows,
         status, error_summary,
         DATE_FORMAT(rolled_back_at, '%Y-%m-%d %H:%i:%s') AS rolled_back_at,
         DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM file_upload_history
       ORDER BY id DESC
       LIMIT ?`,
      [limit]
    );
    res.json({ uploads: rows });
  } catch (err) {
    console.error('Upload history error:', err);
    res.status(500).json({ error: 'Failed to retrieve upload history.' });
  }
});

router.get('/uploads/pilot-batches', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         pb.id,
         pb.centre_code,
         pb.normalized_centre_code,
         pb.batch_code,
         pb.normalized_batch_code,
         pb.observing_ae,
         pb.normalized_observing_ae,
         pb.upload_id,
         DATE_FORMAT(pb.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM pilot_batches pb
       WHERE pb.is_active = 1
       ORDER BY pb.id DESC
       LIMIT ?`,
      [limit]
    );
    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM pilot_batches WHERE is_active = 1'
    );
    const enriched = rows.map((r) => {
      const rawAe = String(r.observing_ae || r.normalized_observing_ae || '');
      return {
        ...r,
        ae_name: aeCtx.getAeDisplayName(rawAe) || rawAe,
        ae_email: aeCtx.getAeEmail(rawAe),
      };
    });
    res.json({
      pilotBatches: enriched,
      totalCount: Number(countRows[0]?.total || 0),
    });
  } catch (err) {
    console.error('Pilot batches list error:', err);
    res.status(500).json({ error: 'Failed to retrieve pilot batches.' });
  }
});

router.get('/uploads/control-batches', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         cb.id,
         cb.centre_code,
         cb.normalized_centre_code,
         cb.batch_code,
         cb.normalized_batch_code,
         cb.observing_ae,
         cb.normalized_observing_ae,
         cb.upload_id,
         DATE_FORMAT(cb.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM control_batches cb
       WHERE cb.is_active = 1
       ORDER BY cb.id DESC
       LIMIT ?`,
      [limit]
    );
    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM control_batches WHERE is_active = 1'
    );
    const enriched = rows.map((r) => {
      const rawAe = String(r.observing_ae || r.normalized_observing_ae || '');
      return {
        ...r,
        ae_name: aeCtx.getAeDisplayName(rawAe) || rawAe,
        ae_email: aeCtx.getAeEmail(rawAe),
      };
    });
    res.json({
      controlBatches: enriched,
      totalCount: Number(countRows[0]?.total || 0),
    });
  } catch (err) {
    console.error('Control batches list error:', err);
    res.status(500).json({ error: 'Failed to retrieve control batches.' });
  }
});

router.get('/uploads/ae-tracking', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    await ensureSchemaInitialized();
    const pool = getPool();
    const aeCtx = await loadAeIdentityContext(pool);
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 200)));
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         t.id,
         t.centre_code,
         t.normalized_centre_code,
         t.funder_name,
         t.program_name,
         t.assigned_trainers,
         t.assigned_ae,
         t.normalized_assigned_ae,
         t.rm_sh_zh,
         t.batch_code,
         t.normalized_batch_code,
         t.course_code,
         DATE_FORMAT(t.batch_start_date, '%Y-%m-%d') AS batch_start_date,
         DATE_FORMAT(t.batch_end_date, '%Y-%m-%d') AS batch_end_date,
         t.batch_status,
         t.batch_validation_status,
         t.student_code,
         t.enrollment_status,
         t.dropout_modified,
         t.validation_status_student_wise,
         t.validation_done_by,
         t.upload_id,
         DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM ae_tracking_sheet t
       WHERE t.is_active = 1
       ORDER BY t.id DESC
       LIMIT ?`,
      [limit]
    );
    const [countRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         COUNT(*) AS total,
         COUNT(DISTINCT normalized_batch_code) AS distinct_batches
       FROM ae_tracking_sheet
       WHERE is_active = 1`
    );
    const enriched = rows.map((r) => {
      const rawAe = String(r.assigned_ae || r.normalized_assigned_ae || '');
      return {
        ...r,
        ae_name: rawAe ? aeCtx.getAeDisplayName(rawAe) || rawAe : null,
      };
    });
    res.json({
      aeTrackingRows: enriched,
      totalCount: Number(countRows[0]?.total || 0),
      distinctBatchesCount: Number(countRows[0]?.distinct_batches || 0),
    });
  } catch (err) {
    console.error('AE tracking sheet list error:', err);
    res.status(500).json({ error: 'Failed to retrieve AE Tracking Sheet records.' });
  }
});

router.get('/uploads/:id', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const uploadId = Number(req.params.id);
    if (!Number.isInteger(uploadId) || uploadId <= 0) {
      res.status(400).json({ error: 'Invalid upload ID.' });
      return;
    }

    const pool = getPool();
    const [uploads] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         id, upload_uuid, dataset_type, import_mode, original_filename, file_size_bytes, file_hash_sha256,
         uploaded_by_email, total_rows, valid_rows, imported_rows, duplicate_rows, rejected_rows,
         status, header_validation_json, error_summary,
         DATE_FORMAT(rolled_back_at, '%Y-%m-%d %H:%i:%s') AS rolled_back_at,
         DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM file_upload_history WHERE id = ? LIMIT 1`,
      [uploadId]
    );
    if (!uploads[0]) {
      res.status(404).json({ error: 'Upload record not found.' });
      return;
    }

    const [headers] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT column_index, original_header, normalized_header, is_expected, is_unexpected
       FROM upload_source_headers WHERE upload_id = ? ORDER BY column_index ASC`,
      [uploadId]
    );

    const [logs] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT id, log_level, stage, message, details_json, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM import_logs WHERE upload_id = ? ORDER BY id ASC`,
      [uploadId]
    );

    res.json({
      upload: uploads[0],
      sourceHeaders: headers,
      logs,
    });
  } catch (err) {
    console.error('Upload details error:', err);
    res.status(500).json({ error: 'Failed to fetch upload details.' });
  }
});

router.get('/uploads/:id/rejected-rows', requireAuth, requireRole(['ADMIN', 'AE_MANAGER']), async (req: AuthRequest, res: Response) => {
  try {
    const uploadId = Number(req.params.id);
    if (!Number.isInteger(uploadId) || uploadId <= 0) {
      res.status(400).json({ error: 'Invalid upload ID.' });
      return;
    }

    const pool = getPool();
    const [uploads] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT original_filename FROM file_upload_history WHERE id = ? LIMIT 1',
      [uploadId]
    );
    if (!uploads[0]) {
      res.status(404).json({ error: 'Upload not found.' });
      return;
    }

    const [headers] = await pool.query<mysql.RowDataPacket[]>(
      'SELECT original_header FROM upload_source_headers WHERE upload_id = ? ORDER BY column_index ASC',
      [uploadId]
    );

    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT excel_row_number, ingestion_status, rejection_reason, raw_json
       FROM raw_imported_rows
       WHERE upload_id = ? AND ingestion_status IN ('REJECTED', 'DUPLICATE')
       ORDER BY excel_row_number ASC`,
      [uploadId]
    );

    const origCols = headers.map((h) => String(h.original_header));
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Rejected & Duplicate Rows');
    sheet.addRow(['Excel Row Number', 'Ingestion Status', 'Rejection / Duplicate Reason', ...origCols]);

    for (const r of rows) {
      const rawObj =
        typeof r.raw_json === 'string' ? (JSON.parse(r.raw_json) as Record<string, unknown>) : (r.raw_json as Record<string, unknown>);
      const values: Array<string | number | null> = [
        Number(r.excel_row_number),
        String(r.ingestion_status),
        r.rejection_reason ? String(r.rejection_reason) : '',
      ];
      for (const col of origCols) {
        const v = rawObj?.[col];
        values.push(v === undefined || v === null ? '' : String(v));
      }
      sheet.addRow(values);
    }

    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const baseName = path.parse(String(uploads[0].original_filename)).name;

    if (format === 'xlsx') {
      const buf = Buffer.from(await workbook.xlsx.writeBuffer());
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}_rejected_rows.xlsx"`);
      res.send(buf);
      return;
    }

    const csvBuf = Buffer.from(await workbook.csv.writeBuffer());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}_rejected_rows.csv"`);
    res.send(csvBuf);
  } catch (err) {
    console.error('Rejected rows export error:', err);
    res.status(500).json({ error: 'Failed to export rejected rows.' });
  }
});

router.post('/uploads/:id/rollback', requireAuth, requireRole(['ADMIN']), async (req: AuthRequest, res: Response) => {
  try {
    const uploadId = Number(req.params.id);
    if (!Number.isInteger(uploadId) || uploadId <= 0 || !req.user) {
      res.status(400).json({ error: 'Invalid upload ID.' });
      return;
    }
    const result = await rollbackUploadById({
      uploadId,
      user: req.user,
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (err: unknown) {
    console.error('Rollback error:', err);
    res.status(400).json({ error: err instanceof Error ? err.message : 'Rollback failed.' });
  }
});

export default router;
