import { useEffect, useState } from 'react';
import { GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';

interface SessionMonitoringData {
  summary: {
    totalScheduledClasses: number;
    classesConducted: number;
    classesNotConducted: number;
    classesWithObservations: number;
    classesWithoutObservations: number;
    classesWithUncertainMatching: number;
    totalLinkedObservations: number;
    observationCoveragePercentage: number;
  };
  rows: Array<{
    id: number;
    slot_date: string;
    trainer_email: string;
    trainer_name: string;
    batch_code: string;
    batch_category: string | null;
    observing_ae_name: string | null;
    centre_code: string;
    program_name: string;
    batch_status: string;
    actual_status: string;
    scheduled_start_time: string;
    actual_start_time: string;
    observation_count: number;
    matching_statuses: string | null;
  }>;
  pagination: { page: number; pageSize: number; total: number };
}

export function SessionMonitoringPage({ filters }: { filters: GlobalFilters }) {
  const [data, setData] = useState<SessionMonitoringData | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const loadData = async (p = page) => {
    setLoading(true);
    try {
      const qs = buildFilterQuery(filters, { page: p, pageSize: 25 });
      const res = await apiFetch<SessionMonitoringData>(`/api/sessions/monitoring${qs}`);
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setPage(1);
    loadData(1);
  }, [filters]);

  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Total Scheduled Classes</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {s?.totalScheduledClasses ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Eligible Conducted Classes</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {s?.classesConducted ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Not conducted: {s?.classesNotConducted ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Unique Sessions Observed</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            {s?.classesWithObservations ?? 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Without obs: {s?.classesWithoutObservations ?? 0} · Total obs: {s?.totalLinkedObservations ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Observation Coverage %</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-teal-800 mt-1">
            {s?.observationCoveragePercentage ?? 0}%
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Uncertain matching: {s?.classesWithUncertainMatching ?? 0}
          </div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Scheduled Class & Observation Coverage</h2>
            <p className="text-xs text-slate-500">
              Coverage % = (Unique matched conducted sessions with ≥1 DBL observation ÷ Eligible conducted sessions) × 100
            </p>
          </div>
        </div>

        <div className="overflow-auto max-h-[68vh]">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-3 font-semibold">Slot Date</th>
                <th className="px-3 py-3 font-semibold">Trainer</th>
                <th className="px-3 py-3 font-semibold">Batch Code</th>
                <th className="px-3 py-3 font-semibold">Batch Type / AE Name</th>
                <th className="px-3 py-3 font-semibold">Centre</th>
                <th className="px-3 py-3 font-semibold">Program</th>
                <th className="px-3 py-3 font-semibold">Scheduled / Actual</th>
                <th className="px-3 py-3 font-semibold text-right">Obs Count</th>
                <th className="px-3 py-3 font-semibold">Matching Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">Loading scheduled sessions...</td>
                </tr>
              ) : !data || data.rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">No scheduled sessions match active filters.</td>
                </tr>
              ) : (
                data.rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono tabular-nums whitespace-nowrap">{r.slot_date}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-900">{r.trainer_name}</div>
                      <div className="text-[11px] text-slate-500">{r.trainer_email}</div>
                    </td>
                    <td className="px-3 py-2.5 font-mono">{r.batch_code}</td>
                    <td className="px-3 py-2.5">
                      {r.batch_category ? (
                        <div className="space-y-0.5">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                              r.batch_category === 'Control'
                                ? 'bg-slate-100 border-slate-300 text-slate-700'
                                : 'bg-teal-50 border-teal-200 text-teal-800'
                            }`}
                          >
                            {r.batch_category}
                          </span>
                          {r.observing_ae_name && (
                            <div className="text-[11px] text-slate-700 font-medium">{r.observing_ae_name}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">{r.centre_code || '—'}</td>
                    <td className="px-3 py-2.5 max-w-[180px] truncate">{r.program_name || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{r.actual_status || r.batch_status || 'Scheduled'}</div>
                      <div className="text-[11px] font-mono text-slate-500">{r.scheduled_start_time || '—'}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">{r.observation_count}</td>
                    <td className="px-3 py-2.5 text-slate-700">{r.matching_statuses || 'Not Observed'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {page} · Showing {data.rows.length} of {data.pagination.total} sessions
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  const p = page - 1;
                  setPage(p);
                  loadData(p);
                }}
                className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page * data.pagination.pageSize >= data.pagination.total}
                onClick={() => {
                  const p = page + 1;
                  setPage(p);
                  loadData(p);
                }}
                className="px-3 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
