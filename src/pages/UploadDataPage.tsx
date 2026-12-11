import React, { useEffect, useState } from 'react';
import {
  UploadCloud,
  CheckCircle2,
  XCircle,
  Download,
  RotateCcw,
  Eye,
  FileSpreadsheet,
} from 'lucide-react';
import {
  AuthUser,
  DatasetType,
  ImportSummaryResponse,
  UploadPreviewResponse,
} from '../types/index.ts';
import { apiFetch, downloadAuthenticatedFile, isNetworkFetchError } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface UploadHistoryRow {
  id: number;
  upload_uuid: string;
  dataset_type: DatasetType;
  import_mode: string;
  original_filename: string;
  file_size_bytes: number;
  uploaded_by_email: string;
  total_rows: number;
  valid_rows: number;
  imported_rows: number;
  duplicate_rows: number;
  rejected_rows: number;
  status: string;
  created_at: string;
  rolled_back_at: string | null;
}

interface PilotBatchRow {
  id: number;
  centre_code: string | null;
  normalized_centre_code: string | null;
  batch_code: string;
  normalized_batch_code: string;
  observing_ae: string | null;
  normalized_observing_ae: string | null;
  ae_name?: string | null;
  ae_email?: string | null;
  upload_id: number | null;
  created_at: string;
}

interface AeTrackingRow {
  id: number;
  centre_code: string | null;
  program_name: string | null;
  assigned_trainers: string | null;
  assigned_ae: string | null;
  ae_name?: string | null;
  batch_code: string;
  course_code: string | null;
  batch_status: string | null;
  batch_validation_status: string | null;
  student_code: string | null;
  enrollment_status: string | null;
  validation_status_student_wise: string | null;
  created_at: string;
}

interface UploadDataPageProps {
  user: AuthUser;
  onDataMutated: () => void;
}

interface UploadJobResponse<T> {
  jobId: string;
  type: 'PREVIEW' | 'CONFIRM';
  status: 'PROCESSING' | 'COMPLETED' | 'FAILED';
  stage: string;
  progressPct: number;
  result: T | null;
  error: string | null;
}

const CHUNK_SIZE_BYTES = 512 * 1024; // 512 KB per request to stay well under proxy payload limits

const DATASET_CARDS: Array<{
  type: DatasetType;
  slug: string;
  title: string;
  subtitle: string;
  expectedCount: number;
  keyColumns: string;
}> = [
  {
    type: 'DBL_OBSERVATION',
    slug: 'dbl-observation',
    title: 'DBL OBSERVATION RUBRIC',
    subtitle: 'Upload AE classroom observation rubric submissions (.xlsx, .xls, .csv)',
    expectedCount: 46,
    keyColumns: 'Email Address, Observation Date, Faculty members email id, CMIS Batch Code, Total Achieved %',
  },
  {
    type: 'SESSION_SCHEDULED',
    slug: 'session-scheduled',
    title: 'SESSION SCHEDULED',
    subtitle: 'Upload scheduled & conducted class slots (.xlsx, .xls, .csv)',
    expectedCount: 14,
    keyColumns: 'Slot Date, FM email id, Batch Code, Actual Center Code, Schedule Clsss start time',
  },
  {
    type: 'AE_ALIGNMENT',
    slug: 'ae-alignment',
    title: 'AE ALIGNMENT – PAN INDIA',
    subtitle: 'Upload master Trainer & AE SPOC alignment sheet (.xlsx, .xls, .csv)',
    expectedCount: 17,
    keyColumns: "Trainer's Name, Trainer's Email id, AE Email ID, State, Center Code, Reporting Manager /AE SPOC",
  },
  {
    type: 'PILOT_BATCHES',
    slug: 'pilot-batches',
    title: 'PILOT BATCHES',
    subtitle: 'Upload designated pilot batches & Observing AE (AE Name) assignments (.xlsx, .xls, .csv)',
    expectedCount: 3,
    keyColumns: 'Centre Code, Batch Code, Observing AE (AE Name)',
  },
  {
    type: 'CONTROL_BATCHES',
    slug: 'control-batches',
    title: 'CONTROL BATCHES',
    subtitle: 'Upload designated control batches & Observing AE (AE Name) assignments (.xlsx, .xls, .csv)',
    expectedCount: 3,
    keyColumns: 'Centre Code, Batch Code, Observing AE (AE Name)',
  },
  {
    type: 'AE_TRACKING',
    slug: 'ae-tracking',
    title: 'AE TRACKING SHEET',
    subtitle: 'Upload AE tracking & batch/student validation master sheet (.xlsx, .xls, .csv)',
    expectedCount: 33,
    keyColumns: 'Center Code, Batch Code, Batch Status, Assigned Trainers, Assigned AE, Student Code',
  },
];

export function UploadDataPage({ user, onDataMutated }: UploadDataPageProps) {
  const [uploadingType, setUploadingType] = useState<DatasetType | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [preview, setPreview] = useState<UploadPreviewResponse | null>(null);
  const [importMode, setImportMode] = useState<'INCREMENTAL' | 'FULL_REFRESH'>('INCREMENTAL');
  const [confirmRefresh, setConfirmRefresh] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmProgress, setConfirmProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [importSummary, setImportSummary] = useState<ImportSummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<UploadHistoryRow[]>([]);
  const [pilotBatches, setPilotBatches] = useState<PilotBatchRow[]>([]);
  const [pilotBatchesTotal, setPilotBatchesTotal] = useState(0);
  const [controlBatches, setControlBatches] = useState<PilotBatchRow[]>([]);
  const [controlBatchesTotal, setControlBatchesTotal] = useState(0);
  const [aeTrackingRows, setAeTrackingRows] = useState<AeTrackingRow[]>([]);
  const [aeTrackingTotal, setAeTrackingTotal] = useState(0);
  const [aeTrackingBatches, setAeTrackingBatches] = useState(0);
  const [inspectModal, setInspectModal] = useState<{
    upload: Record<string, unknown>;
    sourceHeaders: Array<Record<string, unknown>>;
    logs: Array<Record<string, unknown>>;
  } | null>(null);

  const isAdmin = user.role === 'ADMIN';

  const loadHistory = async () => {
    try {
      const [histRes, pilotRes, controlRes, trackingRes] = await Promise.all([
        apiFetch<{ uploads: UploadHistoryRow[] }>('/api/uploads/history'),
        apiFetch<{ pilotBatches: PilotBatchRow[]; totalCount: number }>('/api/uploads/pilot-batches'),
        apiFetch<{ controlBatches: PilotBatchRow[]; totalCount: number }>('/api/uploads/control-batches'),
        apiFetch<{ aeTrackingRows: AeTrackingRow[]; totalCount: number; distinctBatchesCount: number }>('/api/uploads/ae-tracking'),
      ]);
      setHistory(histRes.uploads);
      setPilotBatches(pilotRes.pilotBatches || []);
      setPilotBatchesTotal(pilotRes.totalCount || 0);
      setControlBatches(controlRes.controlBatches || []);
      setControlBatchesTotal(controlRes.totalCount || 0);
      setAeTrackingRows(trackingRes.aeTrackingRows || []);
      setAeTrackingTotal(trackingRes.totalCount || 0);
      setAeTrackingBatches(trackingRes.distinctBatchesCount || 0);
    } catch {
      // handled silently if empty
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const pollUploadJob = async <T,>(
    jobId: string,
    onProgress: (stage: string, pct: number) => void
  ): Promise<T> => {
    let consecutiveNetworkFailures = 0;
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 650));
      try {
        const job = await apiFetch<UploadJobResponse<T>>(`/api/uploads/jobs/${encodeURIComponent(jobId)}`);
        consecutiveNetworkFailures = 0;
        onProgress(job.stage || 'Processing...', job.progressPct ?? 50);

        if (job.status === 'COMPLETED') {
          if (!job.result) {
            throw new Error('Server finished processing without returning a result.');
          }
          return job.result;
        }
        if (job.status === 'FAILED') {
          throw new Error(job.error || 'Background processing failed.');
        }
      } catch (err: unknown) {
        if (isNetworkFetchError(err) && consecutiveNetworkFailures < 5) {
          consecutiveNetworkFailures++;
          continue;
        }
        throw err;
      }
    }
  };

  const handleFileSelect = async (card: (typeof DATASET_CARDS)[number], file: File | null) => {
    if (!file) return;
    setError(null);
    setImportSummary(null);
    setPreview(null);
    setImportMode('INCREMENTAL');
    setConfirmRefresh(false);
    setUploadingType(card.type);
    setUploadProgress({ stage: 'Reading file bytes...', pct: 5 });

    try {
      // Read bytes into memory immediately to prevent browser ERR_UPLOAD_FILE_CHANGED on synced/open files
      const arrayBuf = await file.arrayBuffer();
      if (arrayBuf.byteLength === 0) {
        throw new Error('The selected file is empty.');
      }

      const totalChunks = Math.max(1, Math.ceil(arrayBuf.byteLength / CHUNK_SIZE_BYTES));

      const { uploadSessionId } = await apiFetch<{ uploadSessionId: string }>('/api/uploads/chunk/init', {
        method: 'POST',
        body: JSON.stringify({
          datasetSlug: card.slug,
          filename: file.name,
          fileSizeBytes: arrayBuf.byteLength,
          totalChunks,
        }),
      });

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * CHUNK_SIZE_BYTES;
        const end = Math.min(arrayBuf.byteLength, start + CHUNK_SIZE_BYTES);
        const chunkSlice = arrayBuf.slice(start, end);

        let uploaded = false;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await apiFetch(`/api/uploads/chunk/${encodeURIComponent(uploadSessionId)}/${chunkIndex}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: chunkSlice,
            });
            uploaded = true;
            break;
          } catch (chunkErr: unknown) {
            lastErr = chunkErr;
            if (!isNetworkFetchError(chunkErr) || attempt === 2) {
              throw chunkErr;
            }
            await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
          }
        }
        if (!uploaded) {
          throw lastErr instanceof Error ? lastErr : new Error('Failed to upload file chunk.');
        }

        const pct = Math.min(45, Math.round(((chunkIndex + 1) / totalChunks) * 45));
        setUploadProgress({
          stage: totalChunks > 1 ? `Uploaded chunk ${chunkIndex + 1} of ${totalChunks}...` : 'Uploaded file, starting parser...',
          pct,
        });
      }

      const jobInit = await apiFetch<{
        jobId: string;
        status?: 'PROCESSING' | 'COMPLETED' | 'FAILED';
        stage: string;
        progressPct: number;
        result?: UploadPreviewResponse | null;
        error?: string | null;
      }>(
        `/api/uploads/chunk/${encodeURIComponent(uploadSessionId)}/complete`,
        { method: 'POST' }
      );
      setUploadProgress({
        stage: jobInit.stage || 'Parsing uploaded workbook...',
        pct: Math.max(45, jobInit.progressPct ?? 50),
      });

      let res: UploadPreviewResponse;
      if (jobInit.status === 'COMPLETED' && jobInit.result) {
        res = jobInit.result;
      } else if (jobInit.status === 'FAILED') {
        throw new Error(jobInit.error || 'Failed to parse uploaded file.');
      } else {
        res = await pollUploadJob<UploadPreviewResponse>(jobInit.jobId, (stage, jobPct) => {
          const scaledPct = Math.min(100, 45 + Math.round((jobPct / 100) * 55));
          setUploadProgress({ stage, pct: scaledPct });
        });
      }

      if (!res || !res.previewId || !res.summary || !res.headerValidation) {
        throw new Error('Server returned an incomplete preview payload. Please retry the upload.');
      }
      setPreview({
        ...res,
        sampleRows: Array.isArray(res.sampleRows) ? res.sampleRows : [],
        rejectedPreview: Array.isArray(res.rejectedPreview) ? res.rejectedPreview : [],
        headerValidation: {
          ...res.headerValidation,
          originalHeaders: res.headerValidation.originalHeaders ?? [],
          matchedExpectedHeaders: res.headerValidation.matchedExpectedHeaders ?? [],
          missingMandatoryHeaders: res.headerValidation.missingMandatoryHeaders ?? [],
          missingOptionalHeaders: res.headerValidation.missingOptionalHeaders ?? [],
          unexpectedHeaders: res.headerValidation.unexpectedHeaders ?? [],
        },
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to parse uploaded file.');
    } finally {
      setUploadingType(null);
      setUploadProgress(null);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setError(null);
    setConfirming(true);
    setConfirmProgress({ stage: 'Starting MySQL import transaction...', pct: 5 });
    try {
      const jobInit = await apiFetch<{
        jobId: string;
        status?: 'PROCESSING' | 'COMPLETED' | 'FAILED';
        stage: string;
        progressPct: number;
        result?: ImportSummaryResponse | null;
        error?: string | null;
      }>(
        '/api/uploads/confirm-async',
        {
          method: 'POST',
          body: JSON.stringify({
            previewId: preview.previewId,
            importMode,
            confirmFullRefresh: confirmRefresh,
          }),
        }
      );

      let summary: ImportSummaryResponse;
      if (jobInit.status === 'COMPLETED' && jobInit.result) {
        summary = jobInit.result;
      } else if (jobInit.status === 'FAILED') {
        throw new Error(jobInit.error || 'Import confirmation failed.');
      } else {
        summary = await pollUploadJob<ImportSummaryResponse>(jobInit.jobId, (stage, pct) => {
          setConfirmProgress({ stage, pct });
        });
      }

      if (!summary || !summary.matchingSummary) {
        throw new Error('Server returned an incomplete import summary.');
      }
      setImportSummary(summary);
      setPreview(null);
      await loadHistory();
      onDataMutated();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Import confirmation failed.');
    } finally {
      setConfirming(false);
      setConfirmProgress(null);
    }
  };

  const handleRollback = async (uploadId: number, filename: string) => {
    setError(null);
    try {
      await apiFetch(`/api/uploads/${uploadId}/rollback`, { method: 'POST' });
      await loadHistory();
      onDataMutated();
    } catch (err: unknown) {
      setError(`Rollback failed for ${filename}: ${err instanceof Error ? err.message : 'Error'}`);
    }
  };

  const handleInspectUpload = async (uploadId: number) => {
    try {
      const res = await apiFetch<{
        upload: Record<string, unknown>;
        sourceHeaders: Array<Record<string, unknown>>;
        logs: Array<Record<string, unknown>>;
      }>(`/api/uploads/${uploadId}`);
      setInspectModal(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load upload details.');
    }
  };

  return (
    <div className="space-y-6">
      {!isAdmin && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900">
          Only Administrators can upload new Excel datasets or roll back imports. You may inspect upload history and download rejected rows below.
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} className="text-xs font-semibold underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Six Separate Upload Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-4">
        {DATASET_CARDS.map((card) => {
          const isParsing = uploadingType === card.type;
          return (
            <div key={card.type} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-xs font-bold tracking-wide text-teal-800">{card.title}</span>
                  <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {card.expectedCount} headers
                  </span>
                </div>
                <p className="text-xs text-slate-600 mb-3">{card.subtitle}</p>
                <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5 mb-4">
                  <span className="font-semibold text-slate-700">Mandatory / Key Columns:</span> {card.keyColumns}
                </div>
              </div>

              <label
                className={`flex flex-col items-center justify-center border border-dashed rounded-lg p-4 transition-colors ${
                  isAdmin && !uploadingType
                    ? 'border-teal-300 bg-teal-50/40 hover:bg-teal-50 cursor-pointer'
                    : 'border-slate-200 bg-slate-50 cursor-not-allowed opacity-60'
                }`}
              >
                <UploadCloud className="w-5 h-5 text-teal-700 mb-1.5" />
                <span className="text-xs font-semibold text-slate-800 text-center">
                  {isParsing ? (uploadProgress?.stage || 'Parsing & Validating...') : 'Select .xlsx, .xls or .csv'}
                </span>
                {isParsing && uploadProgress ? (
                  <div className="w-full mt-2 space-y-1">
                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-teal-600 transition-all duration-300"
                        style={{ width: `${uploadProgress.pct}%` }}
                      />
                    </div>
                    <div className="text-[10px] font-mono text-teal-700 text-center tabular-nums">
                      {uploadProgress.pct}%
                    </div>
                  </div>
                ) : (
                  <span className="text-[11px] text-slate-500 mt-0.5">Preserves original headers & raw JSON</span>
                )}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  disabled={!isAdmin || Boolean(uploadingType)}
                  onChange={(e) => {
                    const inputEl = e.currentTarget;
                    const f = inputEl.files?.[0] || null;
                    void handleFileSelect(card, f).finally(() => {
                      inputEl.value = '';
                    });
                  }}
                  className="hidden"
                />
              </label>
            </div>
          );
        })}
      </div>

      {/* Import Preview Panel */}
      {preview && preview.summary && preview.headerValidation && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <div className="text-xs font-semibold text-teal-800">Import Preview & Header Validation</div>
              <h2 className="text-base font-bold text-slate-900 mt-0.5">
                {preview.filename} · Sheet: {preview.sheetName}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Dataset: {preview.datasetType} · {((preview.fileSizeBytes ?? 0) / 1024).toFixed(1)} KB
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Cancel Preview
            </button>
          </div>

          {/* 4 Summary Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">Total Rows</div>
              <div className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                {preview.summary?.totalRows ?? 0}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">Valid Rows</div>
              <div className="text-xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                {preview.summary?.validRows ?? 0}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">Duplicate Rows</div>
              <div className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                {preview.summary?.duplicateRows ?? 0}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">Invalid Rows</div>
              <div className="text-xl font-bold font-mono tabular-nums text-red-700 mt-1">
                {preview.summary?.invalidRows ?? 0}
              </div>
            </div>
          </div>

          {/* Header Validation Report */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="font-semibold text-slate-900 mb-1">
                Missing Mandatory Headers ({preview.headerValidation.missingMandatoryHeaders.length})
              </div>
              {preview.headerValidation.missingMandatoryHeaders.length === 0 ? (
                <div className="text-emerald-700">All mandatory columns detected.</div>
              ) : (
                <ul className="text-red-700 space-y-0.5 list-disc list-inside">
                  {preview.headerValidation.missingMandatoryHeaders.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="font-semibold text-slate-900 mb-1">
                Missing Optional Headers ({preview.headerValidation.missingOptionalHeaders.length})
              </div>
              {preview.headerValidation.missingOptionalHeaders.length === 0 ? (
                <div className="text-slate-500">None missing.</div>
              ) : (
                <div className="text-amber-700 max-h-24 overflow-y-auto">
                  {preview.headerValidation.missingOptionalHeaders.join(', ')}
                </div>
              )}
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="font-semibold text-slate-900 mb-1">
                Unexpected Extra Headers ({preview.headerValidation.unexpectedHeaders.length})
              </div>
              {preview.headerValidation.unexpectedHeaders.length === 0 ? (
                <div className="text-slate-500">No extra columns.</div>
              ) : (
                <div className="text-slate-700 max-h-24 overflow-y-auto">
                  {preview.headerValidation.unexpectedHeaders.join(', ')}
                </div>
              )}
            </div>
          </div>

          {/* Sample Rows Table */}
          <div>
            <h3 className="text-xs font-bold text-slate-800 mb-2">
              Row Preview (First {preview.sampleRows.length} rows)
            </h3>
            <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-72">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-semibold text-slate-700">Row #</th>
                    <th className="px-3 py-2 font-semibold text-slate-700">Validation</th>
                    <th className="px-3 py-2 font-semibold text-slate-700">Notes</th>
                    {preview.headerValidation.originalHeaders.slice(0, 7).map((h) => (
                      <th key={h} className="px-3 py-2 font-semibold text-slate-700 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {preview.sampleRows.map((row) => (
                    <tr key={row.rowNumber} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-600">{row.rowNumber}</td>
                      <td className="px-3 py-2">
                        <StatusLabel status={row.status} />
                      </td>
                      <td className="px-3 py-2 text-slate-600 max-w-xs truncate">{row.reason || 'Ready'}</td>
                      {preview.headerValidation.originalHeaders.slice(0, 7).map((h) => (
                        <td key={h} className="px-3 py-2 text-slate-800 whitespace-nowrap max-w-[180px] truncate">
                          {row.raw[h] !== null && row.raw[h] !== undefined ? String(row.raw[h]) : '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Import Mode & Confirmation */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-900">Import Operation Mode</div>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'INCREMENTAL'}
                    onChange={() => {
                      setImportMode('INCREMENTAL');
                      setConfirmRefresh(false);
                    }}
                  />
                  <span className="font-medium text-slate-800">Incremental Import (append new rows, skip duplicates)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'FULL_REFRESH'}
                    onChange={() => setImportMode('FULL_REFRESH')}
                  />
                  <span className="font-medium text-red-800">Full Dataset Refresh (replace active dataset)</span>
                </label>
              </div>
              {importMode === 'FULL_REFRESH' && (
                <label className="inline-flex items-center gap-2 text-xs text-red-700 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmRefresh}
                    onChange={(e) => setConfirmRefresh(e.target.checked)}
                  />
                  <span>
                    I explicitly confirm replacing the active {preview.datasetType} records (raw upload history remains preserved).
                  </span>
                </label>
              )}
            </div>

            <div className="flex flex-col items-end gap-2 shrink-0">
              <button
                type="button"
                disabled={
                  !preview.headerValidation.isValid ||
                  confirming ||
                  (importMode === 'FULL_REFRESH' && !confirmRefresh)
                }
                onClick={handleConfirmImport}
                className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                {confirming ? (confirmProgress?.stage || 'Importing & Running Matching Engine...') : 'Confirm Import to MySQL'}
              </button>
              {confirming && confirmProgress && (
                <div className="w-64 space-y-1">
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all duration-300"
                      style={{ width: `${confirmProgress.pct}%` }}
                    />
                  </div>
                  <div className="text-[10px] font-mono text-slate-600 text-right tabular-nums">
                    {confirmProgress.pct}%
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Import Summary Screen */}
      {importSummary && (
        <section className="bg-white border border-emerald-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-emerald-800">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            <h2 className="text-base font-bold">Import Summary & Matching Execution Complete</h2>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <span className="text-slate-500">File Name</span>
              <div className="font-semibold text-slate-900 mt-0.5">{importSummary.filename}</div>
            </div>
            <div>
              <span className="text-slate-500">Dataset Type</span>
              <div className="font-semibold text-slate-900 mt-0.5">{importSummary.datasetType}</div>
            </div>
            <div>
              <span className="text-slate-500">Import Mode</span>
              <div className="font-semibold text-slate-900 mt-0.5">{importSummary.importMode}</div>
            </div>
            <div>
              <span className="text-slate-500">Import Status</span>
              <div className="mt-0.5">
                <StatusLabel status={importSummary.status} />
              </div>
            </div>
            <div>
              <span className="text-slate-500">Total Rows</span>
              <div className="font-mono font-bold text-slate-900 text-base tabular-nums mt-0.5">
                {importSummary.totalRows}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Successfully Imported</span>
              <div className="font-mono font-bold text-emerald-700 text-base tabular-nums mt-0.5">
                {importSummary.importedRows}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Duplicate Rows</span>
              <div className="font-mono font-bold text-amber-700 text-base tabular-nums mt-0.5">
                {importSummary.duplicateRows}
              </div>
            </div>
            <div>
              <span className="text-slate-500">Rejected Rows</span>
              <div className="font-mono font-bold text-red-700 text-base tabular-nums mt-0.5">
                {importSummary.rejectedRows}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700">
            <div>
              Matching Engine Processed <span className="font-mono font-semibold">{importSummary.matchingSummary.processedObservations}</span> observations:
              {' '}Confirmed <span className="font-mono font-semibold text-emerald-700">{importSummary.matchingSummary.confirmed}</span>
              {' · '}Partial <span className="font-mono font-semibold text-amber-700">{importSummary.matchingSummary.partial}</span>
              {' · '}Unmatched <span className="font-mono font-semibold text-red-700">{importSummary.matchingSummary.unmatched}</span>
            </div>
            {(importSummary.rejectedRows > 0 || importSummary.duplicateRows > 0) && (
              <button
                type="button"
                onClick={() =>
                  downloadAuthenticatedFile(
                    `/api/uploads/${importSummary.uploadId}/rejected-rows?format=csv`,
                    `rejected_${importSummary.uploadId}.csv`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg font-semibold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Rejected / Duplicate Rows</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Upload History Table */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Import History & Source Preservation</h2>
            <p className="text-xs text-slate-500">All uploaded files, original source headers, rejected row downloads, and transaction rollback</p>
          </div>
        </div>

        {history.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            <FileSpreadsheet className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            No files have been uploaded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-y border-slate-200 text-slate-600">
                <tr>
                  <th className="px-3 py-2.5 font-semibold">File Name</th>
                  <th className="px-3 py-2.5 font-semibold">Dataset</th>
                  <th className="px-3 py-2.5 font-semibold">Mode</th>
                  <th className="px-3 py-2.5 font-semibold">Uploaded By</th>
                  <th className="px-3 py-2.5 font-semibold">Upload Date</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Total</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Imported</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Duplicate</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Rejected</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {history.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-medium text-slate-900 max-w-[200px] truncate">{u.original_filename}</td>
                    <td className="px-3 py-2.5 text-slate-600">{u.dataset_type}</td>
                    <td className="px-3 py-2.5 text-slate-600">{u.import_mode}</td>
                    <td className="px-3 py-2.5 text-slate-600">{u.uploaded_by_email}</td>
                    <td className="px-3 py-2.5 font-mono tabular-nums text-slate-600 whitespace-nowrap">{u.created_at}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{u.total_rows}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 font-semibold">{u.imported_rows}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-700">{u.duplicate_rows}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700">{u.rejected_rows}</td>
                    <td className="px-3 py-2.5"><StatusLabel status={u.status} /></td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => handleInspectUpload(u.id)}
                        className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 font-medium cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Logs</span>
                      </button>
                      {(u.rejected_rows > 0 || u.duplicate_rows > 0) && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthenticatedFile(
                              `/api/uploads/${u.id}/rejected-rows?format=csv`,
                              `rejected_${u.id}.csv`
                            )
                          }
                          className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 font-medium cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Rejected</span>
                        </button>
                      )}
                      {isAdmin && u.status === 'COMPLETED' && (
                        <button
                          type="button"
                          onClick={() => handleRollback(u.id, u.original_filename)}
                          className="inline-flex items-center gap-1 text-red-700 hover:text-red-900 font-medium cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Rollback</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Active Pilot & Control Batches Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Active Pilot Batches in MySQL</h2>
              <p className="text-xs text-slate-500">
                Stored Centre Code, Batch Code, and AE Name (Observing AE) records ({pilotBatchesTotal} total active)
              </p>
            </div>
          </div>

          {pilotBatches.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              No pilot batches uploaded yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-y border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Centre Code</th>
                    <th className="px-3 py-2.5 font-semibold">Batch Code</th>
                    <th className="px-3 py-2.5 font-semibold">AE Name (Observing AE)</th>
                    <th className="px-3 py-2.5 font-semibold">Uploaded Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {pilotBatches.map((pb) => {
                    const displayAe = pb.ae_name || pb.observing_ae || '—';
                    return (
                      <tr key={pb.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono text-slate-800">{pb.centre_code || '—'}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">{pb.batch_code}</td>
                        <td className="px-3 py-2 text-slate-700">
                          <div className="font-medium text-slate-900">{displayAe}</div>
                          {pb.ae_email && pb.ae_email !== displayAe && (
                            <div className="text-[11px] text-slate-500">{pb.ae_email}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">{pb.created_at}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Active Control Batches in MySQL</h2>
              <p className="text-xs text-slate-500">
                Stored Centre Code, Batch Code, and AE Name (Observing AE) records ({controlBatchesTotal} total active)
              </p>
            </div>
          </div>

          {controlBatches.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto mb-2" />
              No control batches uploaded yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-y border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Centre Code</th>
                    <th className="px-3 py-2.5 font-semibold">Batch Code</th>
                    <th className="px-3 py-2.5 font-semibold">AE Name (Observing AE)</th>
                    <th className="px-3 py-2.5 font-semibold">Uploaded Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {controlBatches.map((cb) => {
                    const displayAe = cb.ae_name || cb.observing_ae || '—';
                    return (
                      <tr key={cb.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono text-slate-800">{cb.centre_code || '—'}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">{cb.batch_code}</td>
                        <td className="px-3 py-2 text-slate-700">
                          <div className="font-medium text-slate-900">{displayAe}</div>
                          {cb.ae_email && cb.ae_email !== displayAe && (
                            <div className="text-[11px] text-slate-500">{cb.ae_email}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">{cb.created_at}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Active AE Tracking Sheet Preview Table */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Active AE Tracking Sheet in MySQL</h2>
            <p className="text-xs text-slate-500">
              Primary source for Batch Status across reports ({aeTrackingTotal} total active · {aeTrackingBatches} batches)
            </p>
          </div>
        </div>

        {aeTrackingRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            <FileSpreadsheet className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            No AE Tracking Sheet uploaded yet.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-y border-slate-200 text-slate-600 sticky top-0">
                <tr>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Center Code</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Batch Code</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Batch Status</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Programname</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Assigned Trainers</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Assigned AE</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Student Code</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Enrollment Status</th>
                  <th className="px-3 py-2.5 font-semibold whitespace-nowrap">Validation Status (Student)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {aeTrackingRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-slate-800 whitespace-nowrap">{row.centre_code || '—'}</td>
                    <td className="px-3 py-2 font-mono font-semibold text-slate-900 whitespace-nowrap">{row.batch_code}</td>
                    <td className="px-3 py-2 text-slate-800 font-medium whitespace-nowrap">{row.batch_status || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 max-w-[180px] truncate">{row.program_name || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 max-w-[180px] truncate">{row.assigned_trainers || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 whitespace-nowrap">{row.ae_name || row.assigned_ae || '—'}</td>
                    <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">{row.student_code || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 whitespace-nowrap">{row.enrollment_status || '—'}</td>
                    <td className="px-3 py-2 text-slate-700 whitespace-nowrap">{row.validation_status_student_wise || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Inspect Upload Headers & Logs Modal */}
      {inspectModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {String(inspectModal.upload.original_filename)} · Source Headers & Import Logs
                </h3>
                <p className="text-xs text-slate-500">
                  UUID: {String(inspectModal.upload.upload_uuid)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectModal(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              <div>
                <h4 className="font-bold text-slate-800 mb-2">
                  Preserved Original Source Headers ({inspectModal.sourceHeaders.length})
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 border border-slate-200 rounded-lg p-3 max-h-48 overflow-y-auto">
                  {inspectModal.sourceHeaders.map((h) => (
                    <div key={String(h.column_index)} className="flex items-center justify-between gap-2 py-0.5">
                      <span className="font-mono text-slate-700 truncate">
                        {String(h.column_index)}. {String(h.original_header)}
                      </span>
                      {Number(h.is_unexpected) === 1 && (
                        <span className="text-[10px] text-amber-700 font-semibold shrink-0">Extra</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <h4 className="font-bold text-slate-800 mb-2">Import Execution Logs</h4>
                <div className="space-y-2">
                  {inspectModal.logs.map((l) => (
                    <div key={String(l.id)} className="border border-slate-200 rounded-lg p-2.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1">
                        <span className="font-semibold text-slate-700">{String(l.stage)} · {String(l.log_level)}</span>
                        <span className="font-mono">{String(l.created_at)}</span>
                      </div>
                      <div className="text-slate-800">{String(l.message)}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
