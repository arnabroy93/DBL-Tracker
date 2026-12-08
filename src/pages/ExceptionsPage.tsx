import { useEffect, useState } from 'react';
import { Play, Check } from 'lucide-react';
import { AuthUser } from '../types/index.ts';
import { apiFetch } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface ExceptionItem {
  id: number;
  observation_id: number | null;
  dataset_type: string;
  original_filename: string | null;
  excel_row_number: number | null;
  error_category: string;
  error_explanation: string;
  suggested_correction: string | null;
  resolution_status: string;
  resolution_notes: string | null;
  observer_email: string | null;
  trainer_email: string | null;
  batch_code: string | null;
  observation_date: string | null;
  created_at: string;
}

export function ExceptionsPage({
  user,
  onDataMutated,
}: {
  user: AuthUser;
  onDataMutated: () => void;
}) {
  const [exceptions, setExceptions] = useState<ExceptionItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('OPEN');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [runningMatch, setRunningMatch] = useState(false);
  const [resolvingItem, setResolvingItem] = useState<ExceptionItem | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [resolutionStatus, setResolutionStatus] = useState<'RESOLVED' | 'IN_REVIEW' | 'IGNORED'>('RESOLVED');

  const canResolve = user.role === 'ADMIN' || user.role === 'AE_MANAGER';

  const loadExceptions = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      const res = await apiFetch<{ exceptions: ExceptionItem[] }>(`/api/exceptions?${qs.toString()}`);
      setExceptions(res.exceptions);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExceptions();
  }, [statusFilter, categoryFilter]);

  const handleRerunMatching = async () => {
    setRunningMatch(true);
    try {
      await apiFetch('/api/matching/run', { method: 'POST', body: JSON.stringify({}) });
      await loadExceptions();
      onDataMutated();
    } finally {
      setRunningMatch(false);
    }
  };

  const handleResolveSubmit = async () => {
    if (!resolvingItem) return;
    await apiFetch(`/api/exceptions/${resolvingItem.id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ resolutionStatus, resolutionNotes }),
    });
    setResolvingItem(null);
    setResolutionNotes('');
    await loadExceptions();
    onDataMutated();
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="">All Resolution Statuses</option>
            <option value="OPEN">OPEN</option>
            <option value="IN_REVIEW">IN_REVIEW</option>
            <option value="RESOLVED">RESOLVED</option>
            <option value="IGNORED">IGNORED</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="">All Error Categories</option>
            {[
              'AE Member Not Found',
              'Trainer Not Found',
              'Batch Code Mismatch',
              'Date Mismatch',
              'Session Not Found',
              'Multiple Session Matches',
              'Import Validation Error',
            ].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>

        {canResolve && (
          <button
            type="button"
            disabled={runningMatch}
            onClick={handleRerunMatching}
            className="inline-flex items-center gap-2 px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{runningMatch ? 'Running Matching Engine...' : 'Re-Run Matching Engine'}</span>
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-3 font-semibold">ID</th>
                <th className="px-3 py-3 font-semibold">Source File & Row</th>
                <th className="px-3 py-3 font-semibold">Error Category</th>
                <th className="px-3 py-3 font-semibold">Explanation</th>
                <th className="px-3 py-3 font-semibold">Suggested Correction</th>
                <th className="px-3 py-3 font-semibold">Status</th>
                <th className="px-3 py-3 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">Loading exceptions...</td>
                </tr>
              ) : exceptions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">No exceptions found for the selected filter.</td>
                </tr>
              ) : (
                exceptions.map((ex) => (
                  <tr key={ex.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono tabular-nums text-slate-600">#{ex.id}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900 max-w-[160px] truncate">{ex.original_filename || ex.dataset_type}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Row #{ex.excel_row_number ?? '—'} {ex.observation_id ? `· Obs #${ex.observation_id}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-semibold text-slate-900 whitespace-nowrap">{ex.error_category}</td>
                    <td className="px-3 py-2.5 text-slate-700 max-w-xs">{ex.error_explanation}</td>
                    <td className="px-3 py-2.5 text-slate-600 max-w-xs">{ex.suggested_correction || '—'}</td>
                    <td className="px-3 py-2.5"><StatusLabel status={ex.resolution_status} /></td>
                    <td className="px-3 py-2.5 text-right">
                      {canResolve && (
                        <button
                          type="button"
                          onClick={() => {
                            setResolvingItem(ex);
                            setResolutionStatus('RESOLVED');
                            setResolutionNotes(ex.resolution_notes || '');
                          }}
                          className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 font-semibold cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Resolve</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {resolvingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4 text-xs">
            <h3 className="text-sm font-bold text-slate-900">
              Update Exception #{resolvingItem.id} · {resolvingItem.error_category}
            </h3>
            <p className="text-slate-600">{resolvingItem.error_explanation}</p>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Resolution Status</label>
              <select
                value={resolutionStatus}
                onChange={(e) => setResolutionStatus(e.target.value as 'RESOLVED' | 'IN_REVIEW' | 'IGNORED')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="RESOLVED">RESOLVED</option>
                <option value="IN_REVIEW">IN_REVIEW</option>
                <option value="IGNORED">IGNORED</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Audit Resolution Notes</label>
              <textarea
                rows={3}
                value={resolutionNotes}
                onChange={(e) => setResolutionNotes(e.target.value)}
                placeholder="Describe the corrective action taken..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolvingItem(null)}
                className="px-4 py-2 border border-slate-300 rounded-lg font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleResolveSubmit}
                className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-lg font-semibold cursor-pointer"
              >
                Save Resolution
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
