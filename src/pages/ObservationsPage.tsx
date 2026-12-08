import { useEffect, useState } from 'react';
import { Search, Eye, Wrench } from 'lucide-react';
import { AuthUser, GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface ObservationRow {
  id: number;
  observation_reference: string;
  observation_date: string;
  observer_email: string;
  ae_member_name: string;
  trainer_email: string;
  trainer_name: string;
  batch_code: string;
  batch_category?: string | null;
  observing_ae_name?: string | null;
  centre_code: string;
  state: string | null;
  module_name: string;
  observation_type: string;
  total_achieved_percentage: number | null;
  facilitation_skills_percentage: number | null;
  discovery_learning_percentage: number | null;
  matching_status: string;
  match_method: string | null;
}

interface ObservationsPageProps {
  user: AuthUser;
  filters: GlobalFilters;
  onClearCentreFilter?: () => void;
}

export function ObservationsPage({ user, filters, onClearCentreFilter }: ObservationsPageProps) {
  const [rows, setRows] = useState<ObservationRow[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<{
    observation: Record<string, unknown>;
    candidateSessions: Array<Record<string, unknown>>;
  } | null>(null);
  const [manualSessionId, setManualSessionId] = useState<string>('');
  const [manualStatus, setManualStatus] = useState<string>('Matched – Confirmed');
  const [manualNotes, setManualNotes] = useState<string>('');
  const [savingMatch, setSavingMatch] = useState(false);

  const loadObservations = async (targetPage = page) => {
    setLoading(true);
    try {
      const qs = buildFilterQuery(filters, {
        search: search || undefined,
        page: targetPage,
        pageSize: 25,
      });
      const res = await apiFetch<{
        observations: ObservationRow[];
        pagination: { page: number; total: number; totalPages: number };
      }>(`/api/observations${qs}`);
      setRows(res.observations);
      setTotal(res.pagination.total);
      setTotalPages(Math.max(1, res.pagination.totalPages));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setPage(1);
    loadObservations(1);
  }, [filters]);

  const openDetail = async (id: number) => {
    const res = await apiFetch<{
      observation: Record<string, unknown>;
      candidateSessions: Array<Record<string, unknown>>;
    }>(`/api/observations/${id}`);
    setDetail(res);
    setManualSessionId(res.observation.scheduled_session_id ? String(res.observation.scheduled_session_id) : '');
    setManualStatus(String(res.observation.matching_status || 'Matched – Confirmed'));
    setManualNotes(res.observation.match_notes ? String(res.observation.match_notes) : '');
  };

  const handleSaveManualMatch = async () => {
    if (!detail) return;
    setSavingMatch(true);
    try {
      await apiFetch('/api/matching/manual-correction', {
        method: 'POST',
        body: JSON.stringify({
          observationId: Number(detail.observation.id),
          scheduledSessionId: manualSessionId ? Number(manualSessionId) : null,
          matchingStatus: manualStatus,
          notes: manualNotes,
        }),
      });
      setDetail(null);
      await loadObservations(page);
    } finally {
      setSavingMatch(false);
    }
  };

  const parsedRawJson = (() => {
    if (!detail?.observation.original_row_json) return null;
    if (typeof detail.observation.original_row_json === 'string') {
      try {
        return JSON.parse(detail.observation.original_row_json) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return detail.observation.original_row_json as Record<string, unknown>;
  })();

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setPage(1);
                loadObservations(1);
              }
            }}
            placeholder="Search AE email, trainer, batch code, module..."
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-teal-700"
          />
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              setPage(1);
              loadObservations(1);
            }}
            className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            Search Records
          </button>
          {filters.centreCode && onClearCentreFilter && (
            <button
              type="button"
              onClick={onClearCentreFilter}
              className="px-3 py-1.5 bg-teal-50 border border-teal-200 text-teal-800 text-xs font-semibold rounded-lg hover:bg-teal-100 cursor-pointer"
            >
              Centre: {filters.centreCode} ×
            </button>
          )}
          <span className="text-xs text-slate-500 font-mono tabular-nums">{total.toLocaleString()} total</span>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-3 font-semibold">Obs Date</th>
                <th className="px-3 py-3 font-semibold">AE Member</th>
                <th className="px-3 py-3 font-semibold">Trainer</th>
                <th className="px-3 py-3 font-semibold">Batch Code</th>
                <th className="px-3 py-3 font-semibold">Centre</th>
                <th className="px-3 py-3 font-semibold">Module</th>
                <th className="px-3 py-3 font-semibold text-right">Achieved %</th>
                <th className="px-3 py-3 font-semibold">Matching Status</th>
                <th className="px-3 py-3 font-semibold text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">Loading observations...</td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">No observation records match the active filters.</td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap">{r.observation_date}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900 truncate max-w-[200px]">
                        {r.ae_member_name || r.observer_email}
                      </div>
                      {r.observer_email && r.ae_member_name && r.ae_member_name !== r.observer_email && (
                        <div className="text-[11px] text-slate-500 truncate max-w-[200px]">{r.observer_email}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900 truncate max-w-[170px]">{r.trainer_name}</div>
                      <div className="text-[11px] text-slate-500 truncate max-w-[170px]">{r.trainer_email}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-mono text-slate-800 whitespace-nowrap">{r.batch_code}</div>
                      {r.batch_category && (
                        <div className="mt-0.5 flex flex-wrap items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                              r.batch_category === 'Control'
                                ? 'bg-slate-100 border-slate-300 text-slate-700'
                                : 'bg-teal-50 border-teal-200 text-teal-800'
                            }`}
                          >
                            {r.batch_category}
                          </span>
                          {r.observing_ae_name && (
                            <span className="text-[10px] text-slate-500">AE: {r.observing_ae_name}</span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">{r.centre_code || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-700 max-w-[160px] truncate">{r.module_name || '—'}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {r.total_achieved_percentage !== null ? `${r.total_achieved_percentage}%` : '—'}
                    </td>
                    <td className="px-3 py-2.5"><StatusLabel status={r.matching_status} /></td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => openDetail(r.id)}
                        className="inline-flex items-center gap-1 text-teal-700 hover:text-teal-900 font-semibold cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Trace</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          <span>Page {page} of {totalPages}</span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                const p = page - 1;
                setPage(p);
                loadObservations(p);
              }}
              className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => {
                const p = page + 1;
                setPage(p);
                loadObservations(p);
              }}
              className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Observation Traceability & Manual Match Correction Modal */}
      {detail && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Observation #{String(detail.observation.id)} · Source Row Traceability
                </h3>
                <p className="text-xs text-slate-500">
                  Source File: {String(detail.observation.original_filename || 'N/A')} · Excel Row #{String(detail.observation.excel_row_number || 'N/A')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-teal-50/50 border border-teal-200 rounded-lg p-3.5">
                <div>
                  <div className="text-slate-500">Normalized Obs Date</div>
                  <div className="font-mono font-bold text-sm text-slate-900">
                    {String(detail.observation.observation_date_fmt || detail.observation.observation_date || '—')}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Raw Excel Date</div>
                  <div className="font-mono text-sm text-slate-700">
                    {String(detail.observation.original_observation_date || '—')}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">CMIS Batch Code</div>
                  <div className="font-mono font-semibold text-sm text-slate-900 truncate">
                    {String(detail.observation.batch_code || '—')}
                  </div>
                  {Boolean(detail.observation.batch_category) && (
                    <div className="text-[11px] text-teal-800 font-semibold mt-0.5">
                      {String(detail.observation.batch_category)}
                      {detail.observation.observing_ae_name ? ` · AE: ${String(detail.observation.observing_ae_name)}` : ''}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-slate-500">AE Name & Status</div>
                  <div className="font-semibold text-slate-900 truncate">
                    {String(detail.observation.ae_member_name || detail.observation.observer_email || '—')}
                  </div>
                  <div className="mt-0.5">
                    <StatusLabel status={String(detail.observation.matching_status || 'Requires Manual Verification')} />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
                <div>
                  <div className="text-slate-500">Total Achieved %</div>
                  <div className="font-mono font-bold text-sm text-slate-900">
                    {detail.observation.total_achieved_percentage !== null ? `${detail.observation.total_achieved_percentage}%` : 'NULL'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Facilitation Skills %</div>
                  <div className="font-mono font-bold text-sm text-slate-900">
                    {detail.observation.facilitation_skills_percentage !== null ? `${detail.observation.facilitation_skills_percentage}%` : 'NULL'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Discovery Learning %</div>
                  <div className="font-mono font-bold text-sm text-slate-900">
                    {detail.observation.discovery_learning_percentage !== null ? `${detail.observation.discovery_learning_percentage}%` : 'NULL'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Subject Matter %</div>
                  <div className="font-mono font-bold text-sm text-slate-900">
                    {detail.observation.subject_matter_expertise_percentage !== null ? `${detail.observation.subject_matter_expertise_percentage}%` : 'NULL'}
                  </div>
                </div>
              </div>

              {user.role === 'ADMIN' && (
                <div className="border border-teal-200 bg-teal-50/40 rounded-lg p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-teal-900">
                    <Wrench className="w-4 h-4" />
                    <span>Manual Matching Correction (Audit Logged)</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Link to Candidate Scheduled Session</label>
                      <select
                        value={manualSessionId}
                        onChange={(e) => setManualSessionId(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                      >
                        <option value="">-- No Session Linked --</option>
                        {detail.candidateSessions.map((s) => (
                          <option key={String(s.id)} value={String(s.id)}>
                            #{String(s.id)} · {String(s.slot_date)} · {String(s.batch_code)} · {String(s.scheduled_start_time || '')}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Assign Matching Status</label>
                      <select
                        value={manualStatus}
                        onChange={(e) => setManualStatus(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                      >
                        {[
                          'Matched – Confirmed',
                          'Matched – Partial',
                          'Trainer Not Found',
                          'AE Member Not Found',
                          'Batch Code Mismatch',
                          'Date Mismatch',
                          'Session Not Found',
                          'Multiple Session Matches',
                          'Requires Manual Verification',
                        ].map((st) => (
                          <option key={st} value={st}>{st}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={manualNotes}
                      onChange={(e) => setManualNotes(e.target.value)}
                      placeholder="Audit justification / verification notes..."
                      className="flex-1 px-3 py-2 border border-slate-300 rounded bg-white"
                    />
                    <button
                      type="button"
                      disabled={savingMatch}
                      onClick={handleSaveManualMatch}
                      className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded cursor-pointer"
                    >
                      {savingMatch ? 'Saving...' : 'Save Match Override'}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <h4 className="font-bold text-slate-800 mb-2">Preserved Original Excel Row Data</h4>
                {parsedRawJson ? (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-72 overflow-y-auto">
                    {Object.entries(parsedRawJson).map(([k, v]) => (
                      <div key={k} className="grid grid-cols-1 sm:grid-cols-3 px-3 py-1.5 gap-2">
                        <div className="font-semibold text-slate-700">{k}</div>
                        <div className="sm:col-span-2 font-mono text-slate-800 break-words">
                          {v !== null && v !== undefined && String(v) !== '' ? String(v) : '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-slate-500">Original JSON unavailable.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
