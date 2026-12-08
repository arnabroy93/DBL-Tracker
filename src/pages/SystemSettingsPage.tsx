import { useEffect, useState } from 'react';
import { Database, RefreshCw, Play } from 'lucide-react';
import { AuthUser } from '../types/index.ts';
import { apiFetch } from '../lib/api.ts';

interface SystemStatus {
  mysqlConfigured: boolean;
  mysqlConnected: boolean;
  mysqlVersion: string | null;
  mysqlError: string | null;
  mysqlHost: string | null;
  mysqlDatabase: string;
  reconciliation: {
    raw_dbl_rows: number;
    imported_dbl_rows: number;
    duplicate_dbl_rows: number;
    rejected_dbl_rows: number;
    active_dbl_observations: number;
    active_scheduled_sessions: number;
    active_ae_alignment_rows: number;
    active_trainers: number;
    open_exceptions: number;
  } | null;
}

export function SystemSettingsPage({
  user,
  onDataMutated,
}: {
  user: AuthUser;
  onDataMutated: () => void;
}) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadStatus = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<SystemStatus>('/api/system/status');
      setStatus(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const handleInitSchema = async () => {
    setActionMessage(null);
    const res = await apiFetch<{ initialized: boolean; tablesCreated: number; error?: string }>(
      '/api/system/init-schema',
      { method: 'POST' }
    );
    setActionMessage(
      res.initialized
        ? `Schema verified successfully (${res.tablesCreated} tables initialized).`
        : `Schema error: ${res.error}`
    );
    await loadStatus();
  };

  const handleRunMatching = async () => {
    setActionMessage(null);
    const res = await apiFetch<{
      processedObservations: number;
      confirmed: number;
      partial: number;
      unmatched: number;
    }>('/api/matching/run', { method: 'POST', body: JSON.stringify({}) });
    setActionMessage(
      `Matching engine completed: ${res.processedObservations} processed (${res.confirmed} confirmed, ${res.partial} partial, ${res.unmatched} unmatched).`
    );
    await loadStatus();
    onDataMutated();
  };

  return (
    <div className="space-y-6">
      {actionMessage && (
        <div className="bg-teal-50 border border-teal-200 rounded-xl p-4 text-xs text-teal-900 font-medium">
          {actionMessage}
        </div>
      )}

      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Database className="w-5 h-5 text-teal-700" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">MySQL 8+ Database Diagnostics</h2>
              <p className="text-xs text-slate-500">Server-side connection pool status (credentials never exposed to frontend)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadStatus}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Check Status</span>
          </button>
        </div>

        {status && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Connection State</div>
              <div className={`font-bold mt-1 ${status.mysqlConnected ? 'text-emerald-700' : 'text-red-700'}`}>
                {status.mysqlConnected ? 'Connected' : 'Disconnected'}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Server Version</div>
              <div className="font-mono font-semibold text-slate-900 mt-1">{status.mysqlVersion || '—'}</div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Host</div>
              <div className="font-mono font-semibold text-slate-900 mt-1">{status.mysqlHost || 'Not configured'}</div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Schema / Database</div>
              <div className="font-mono font-semibold text-slate-900 mt-1">{status.mysqlDatabase}</div>
            </div>
          </div>
        )}

        {user.role === 'ADMIN' && (
          <div className="flex flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={handleInitSchema}
              className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
            >
              Verify / Initialize MySQL Schema
            </button>
            <button
              type="button"
              onClick={handleRunMatching}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Re-Run Deterministic Matching Engine</span>
            </button>
          </div>
        )}
      </section>

      {/* Raw-to-Dashboard Reconciliation */}
      {status?.reconciliation && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Raw Imported Data vs Dashboard Reconciliation</h2>
            <p className="text-xs text-slate-500">Verifies raw Excel row preservation against active normalized MySQL tables</p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs">
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Raw DBL Rows Stored</div>
              <div className="font-mono font-bold text-lg tabular-nums text-slate-900 mt-1">
                {status.reconciliation.raw_dbl_rows}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Active DBL Observations</div>
              <div className="font-mono font-bold text-lg tabular-nums text-teal-800 mt-1">
                {status.reconciliation.active_dbl_observations}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Skipped Duplicates</div>
              <div className="font-mono font-bold text-lg tabular-nums text-amber-700 mt-1">
                {status.reconciliation.duplicate_dbl_rows}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Rejected Raw Rows</div>
              <div className="font-mono font-bold text-lg tabular-nums text-red-700 mt-1">
                {status.reconciliation.rejected_dbl_rows}
              </div>
            </div>
            <div className="border border-slate-200 rounded-lg p-3.5">
              <div className="text-slate-500">Open Data Exceptions</div>
              <div className="font-mono font-bold text-lg tabular-nums text-slate-900 mt-1">
                {status.reconciliation.open_exceptions}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
