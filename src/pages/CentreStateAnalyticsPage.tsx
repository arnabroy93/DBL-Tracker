import { useEffect, useState } from 'react';
import { GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';

interface StateRow {
  state: string;
  centresCount: number;
  totalAeMembers: number;
  totalTrainers: number;
  pilotBatchesCount?: number;
  controlBatchesCount?: number;
  totalScheduledClasses: number;
  totalObservations: number;
  uniqueTrainersObserved: number;
  uniqueClassesObserved: number;
  observationCoveragePercentage: number;
}

interface CentreRow {
  centreCode: string;
  state: string;
  totalAeMembers: number;
  totalTrainers: number;
  pilotBatchesCount?: number;
  controlBatchesCount?: number;
  totalScheduledClasses: number;
  totalObservations: number;
  uniqueTrainersObserved: number;
  uniqueClassesObserved: number;
  observationCoveragePercentage: number;
  avgScorePct: number | null;
}

export function CentreStateAnalyticsPage({
  filters,
  onDrillToCentreObservations,
}: {
  filters: GlobalFilters;
  onDrillToCentreObservations?: (centreCode: string) => void;
}) {
  const [states, setStates] = useState<StateRow[]>([]);
  const [centres, setCentres] = useState<CentreRow[]>([]);
  const [selectedState, setSelectedState] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiFetch<{ states: StateRow[]; centres: CentreRow[] }>(
      `/api/analytics/states${buildFilterQuery(filters)}`
    )
      .then((res) => {
        setStates(Array.isArray(res?.states) ? res.states : []);
        setCentres(Array.isArray(res?.centres) ? res.centres : []);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load state and centre analytics.');
      })
      .finally(() => setLoading(false));
  }, [filters]);

  const displayedCentres = selectedState
    ? centres.filter((c) => c.state === selectedState)
    : centres;

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs font-medium">
          {error}
        </div>
      )}
      {/* State-Wise Summary */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">State-Wise Analytics</h2>
            <p className="text-xs text-slate-500">Click any state to filter centres below</p>
          </div>
          {selectedState && (
            <button
              type="button"
              onClick={() => setSelectedState('')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-900 cursor-pointer"
            >
              Clear State Filter ({selectedState})
            </button>
          )}
        </div>

        <div className="overflow-auto max-h-[65vh]">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-3 font-semibold">State</th>
                <th className="px-3 py-3 font-semibold text-right">Centres</th>
                <th className="px-3 py-3 font-semibold text-right">AE Members</th>
                <th className="px-3 py-3 font-semibold text-right">Trainers</th>
                <th className="px-3 py-3 font-semibold text-right">Pilot</th>
                <th className="px-3 py-3 font-semibold text-right">Control</th>
                <th className="px-3 py-3 font-semibold text-right">Scheduled</th>
                <th className="px-3 py-3 font-semibold text-right">DBL Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Trainers Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Classes Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Coverage %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-500">Loading state analytics...</td>
                </tr>
              ) : states.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-500">No state data available.</td>
                </tr>
              ) : (
                states.map((st) => (
                  <tr
                    key={st.state}
                    onClick={() => setSelectedState(st.state === selectedState ? '' : st.state)}
                    className={`cursor-pointer ${
                      selectedState === st.state ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="px-3 py-2.5 font-semibold text-teal-800">{st.state}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.centresCount}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.totalAeMembers}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.totalTrainers}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800">{st.pilotBatchesCount ?? 0}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">{st.controlBatchesCount ?? 0}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.totalScheduledClasses}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">{st.totalObservations}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.uniqueTrainersObserved}</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">{st.uniqueClassesObserved}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-teal-800 tabular-nums">
                      {st.observationCoveragePercentage}%
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Centre-Wise Drilldown */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Centre-Wise Analytics {selectedState ? `· ${selectedState}` : ''}
            </h2>
            <p className="text-xs text-slate-500">
              {onDrillToCentreObservations
                ? 'Click any centre to drill down into individual observation records'
                : 'Centre-level trainer, session, and DBL observation coverage'}
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600 tabular-nums">{displayedCentres.length} centres</span>
        </div>

        <div className="overflow-auto max-h-[68vh]">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-3 py-3 font-semibold">Centre Code</th>
                <th className="px-3 py-3 font-semibold">State</th>
                <th className="px-3 py-3 font-semibold text-right">AEs</th>
                <th className="px-3 py-3 font-semibold text-right">Trainers</th>
                <th className="px-3 py-3 font-semibold text-right">Pilot</th>
                <th className="px-3 py-3 font-semibold text-right">Control</th>
                <th className="px-3 py-3 font-semibold text-right">Scheduled</th>
                <th className="px-3 py-3 font-semibold text-right">DBL Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Trainers Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Classes Obs</th>
                <th className="px-3 py-3 font-semibold text-right">Coverage %</th>
                <th className="px-3 py-3 font-semibold text-right">Avg %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {displayedCentres.map((c) => (
                <tr
                  key={c.centreCode}
                  onClick={onDrillToCentreObservations ? () => onDrillToCentreObservations(c.centreCode) : undefined}
                  className={onDrillToCentreObservations ? 'hover:bg-teal-50/40 cursor-pointer' : 'hover:bg-slate-50'}
                >
                  <td className="px-3 py-2.5 font-mono font-semibold text-teal-800">{c.centreCode}</td>
                  <td className="px-3 py-2.5 text-slate-700">{c.state}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.totalAeMembers}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.totalTrainers}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800">{c.pilotBatchesCount ?? 0}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">{c.controlBatchesCount ?? 0}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.totalScheduledClasses}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums">{c.totalObservations}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.uniqueTrainersObserved}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">{c.uniqueClassesObserved}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-semibold text-teal-800 tabular-nums">
                    {c.observationCoveragePercentage}%
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {c.avgScorePct !== null ? `${c.avgScorePct}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
