import { useEffect, useState } from 'react';
import { GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface TrainerPerf {
  trainerEmail: string;
  trainerName: string;
  employeeCode: string | null;
  role: string | null;
  state: string | null;
  centreCode: string | null;
  totalScheduledClasses: number;
  totalObservations: number;
  uniqueAeObservers: number;
  lastObservationDate: string | null;
  avgDblScore: number | null;
  avgObservationPct: number | null;
  pilotBatchesCount?: number;
  controlBatchesCount?: number;
  batchCategories?: string[];
  taggedObservingAes?: string[];
}

interface TrainerObsHistoryItem {
  id: number;
  observation_date: string;
  ae_member_name: string;
  observer_email: string;
  batch_code: string;
  batch_category?: string | null;
  observing_ae_name?: string | null;
  centre_code: string;
  module_name: string;
  observation_type: string;
  total_achieved_percentage: number | null;
  matching_status: string;
}

export function TrainerReportPage({ filters }: { filters: GlobalFilters }) {
  const [trainers, setTrainers] = useState<TrainerPerf[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedTrainer, setSelectedTrainer] = useState<TrainerPerf | null>(null);
  const [history, setHistory] = useState<TrainerObsHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    setLoading(true);
    apiFetch<{ trainers: TrainerPerf[] }>(`/api/analytics/trainers${buildFilterQuery(filters)}`)
      .then((res) => setTrainers(res.trainers))
      .finally(() => setLoading(false));
  }, [filters]);

  const openTrainerHistory = async (tr: TrainerPerf) => {
    setSelectedTrainer(tr);
    setLoadingHistory(true);
    try {
      const qs = buildFilterQuery(filters, { trainerEmail: tr.trainerEmail, pageSize: 100 });
      const res = await apiFetch<{ observations: TrainerObsHistoryItem[] }>(`/api/observations${qs}`);
      setHistory(res.observations);
    } finally {
      setLoadingHistory(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Trainer-Centric DBL Observation Coverage</h2>
            <p className="text-xs text-slate-500">Click any trainer to view complete observation history and rubric scores</p>
          </div>
          <span className="text-xs font-mono text-slate-600 tabular-nums">{trainers.length} trainers</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-3 font-semibold">Trainer</th>
                <th className="px-3 py-3 font-semibold">Emp Code / Role</th>
                <th className="px-3 py-3 font-semibold">State / Centre</th>
                <th className="px-3 py-3 font-semibold">Batch Tag / Observing AE</th>
                <th className="px-3 py-3 font-semibold text-right">Scheduled</th>
                <th className="px-3 py-3 font-semibold text-right">DBL Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Unique AEs</th>
                <th className="px-3 py-3 font-semibold text-right">Avg Score</th>
                <th className="px-3 py-3 font-semibold text-right">Avg %</th>
                <th className="px-3 py-3 font-semibold text-right">Last Obs Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">Loading trainer analytics...</td>
                </tr>
              ) : trainers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-500">No trainer observation data matches the active filters.</td>
                </tr>
              ) : (
                trainers.map((tr) => (
                  <tr
                    key={tr.trainerEmail}
                    onClick={() => openTrainerHistory(tr)}
                    className="hover:bg-teal-50/40 cursor-pointer"
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-teal-800">{tr.trainerName}</div>
                      <div className="text-[11px] text-slate-500">{tr.trainerEmail}</div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{tr.employeeCode || '—'}</div>
                      <div className="text-[11px] text-slate-500">{tr.role || '—'}</div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <div>{tr.state || 'Unmapped'}</div>
                      <div className="text-[11px] text-slate-500">{tr.centreCode || '—'}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      {tr.batchCategories && tr.batchCategories.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1">
                            {(tr.pilotBatchesCount ?? 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-800 text-[10px] font-semibold">
                                Pilot ({tr.pilotBatchesCount})
                              </span>
                            )}
                            {(tr.controlBatchesCount ?? 0) > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[10px] font-semibold">
                                Control ({tr.controlBatchesCount})
                              </span>
                            )}
                          </div>
                          {tr.taggedObservingAes && tr.taggedObservingAes.length > 0 && (
                            <div className="text-[11px] text-slate-700 font-medium">
                              AE: {tr.taggedObservingAes.join(', ')}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{tr.totalScheduledClasses}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">{tr.totalObservations}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{tr.uniqueAeObservers}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{tr.avgDblScore !== null ? tr.avgDblScore : '—'}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-teal-800">
                      {tr.avgObservationPct !== null ? `${tr.avgObservationPct}%` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">{tr.lastObservationDate || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selectedTrainer && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-5xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{selectedTrainer.trainerName} · Observation History</h3>
                <p className="text-xs text-slate-500">
                  {selectedTrainer.trainerEmail} · {selectedTrainer.state || 'N/A'} · {selectedTrainer.centreCode || 'N/A'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTrainer(null)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-5 overflow-y-auto">
              {loadingHistory ? (
                <div className="py-8 text-center text-xs text-slate-500">Loading history...</div>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-y border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Observation Date</th>
                      <th className="px-3 py-2 font-semibold">Observed By (AE Name)</th>
                      <th className="px-3 py-2 font-semibold">Batch Code / Tag</th>
                      <th className="px-3 py-2 font-semibold">Centre</th>
                      <th className="px-3 py-2 font-semibold">Module Name</th>
                      <th className="px-3 py-2 font-semibold">Obs Type</th>
                      <th className="px-3 py-2 font-semibold text-right">Achieved %</th>
                      <th className="px-3 py-2 font-semibold">Matching Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="px-3 py-2 font-mono tabular-nums whitespace-nowrap">{h.observation_date}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900">{h.ae_member_name || h.observer_email}</div>
                          {h.observer_email && h.ae_member_name && h.ae_member_name !== h.observer_email && (
                            <div className="text-[11px] text-slate-500">{h.observer_email}</div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-mono">{h.batch_code}</div>
                          {h.batch_category && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-1">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                  h.batch_category === 'Control'
                                    ? 'bg-slate-100 border-slate-300 text-slate-700'
                                    : 'bg-teal-50 border-teal-200 text-teal-800'
                                }`}
                              >
                                {h.batch_category}
                              </span>
                              {h.observing_ae_name && (
                                <span className="text-[10px] text-slate-500">AE: {h.observing_ae_name}</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">{h.centre_code || '—'}</td>
                        <td className="px-3 py-2 max-w-[160px] truncate">{h.module_name || '—'}</td>
                        <td className="px-3 py-2">{h.observation_type || '—'}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold">
                          {h.total_achieved_percentage !== null ? `${h.total_achieved_percentage}%` : '—'}
                        </td>
                        <td className="px-3 py-2"><StatusLabel status={h.matching_status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
