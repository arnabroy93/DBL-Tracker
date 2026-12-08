import { useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  LineChart,
  Line,
  Legend,
  LabelList,
} from 'recharts';
import { UploadCloud, RefreshCw } from 'lucide-react';
import { DashboardSummary, GlobalFilters, NavSection } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';

interface DashboardPageProps {
  filters: GlobalFilters;
  onNavigate: (s: NavSection) => void;
  canUpload?: boolean;
}

export function DashboardPage({ filters, onNavigate, canUpload = true }: DashboardPageProps) {
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = buildFilterQuery(filters);
      const res = await apiFetch<DashboardSummary>(`/api/dashboard/summary${qs}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, [filters]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="bg-white border border-slate-200 rounded-xl p-5 h-24 animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 h-80 animate-pulse" />
          <div className="bg-white border border-slate-200 rounded-xl p-5 h-80 animate-pulse" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700 flex items-center justify-between">
        <span>{error}</span>
        <button
          type="button"
          onClick={loadSummary}
          className="px-3 py-1.5 bg-red-50 border border-red-200 rounded-lg text-xs font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const { kpis, charts } = data;
  const isEmpty =
    kpis.totalObservations === 0 &&
    kpis.totalScheduledClasses === 0 &&
    kpis.totalTrainers === 0;

  const kpiCards = [
    { label: 'Total DBL Observations', value: kpis.totalObservations, sub: kpis.avgDblPercentage !== null ? `Avg Score ${kpis.avgDblPercentage}%` : 'Awaiting observations' },
    { label: 'Total AE Members', value: kpis.totalAeMembers, sub: 'Aligned in PAN India' },
    { label: 'Total Trainers', value: kpis.totalTrainers, sub: 'Active trainer records' },
    { label: 'Total Scheduled Classes', value: kpis.totalScheduledClasses, sub: `${kpis.eligibleConductedClasses} eligible conducted` },
    { label: 'Unique Trainers Observed', value: kpis.uniqueTrainersObserved, sub: 'Distinct faculty evaluated' },
    { label: 'AE Members Observing', value: kpis.aeMembersConductedObservations, sub: `${kpis.observationCoveragePercentage}% session coverage` },
  ];

  return (
    <div className="space-y-6">
      {isEmpty && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">No Excel Datasets Imported Yet</h2>
            <p className="text-sm text-slate-600 mt-1">
              Upload your AE Alignment – PAN India, Session Scheduled, and DBL Observation Rubric spreadsheets to populate MySQL analytics and run the matching engine.
            </p>
          </div>
          {canUpload && (
            <button
              type="button"
              onClick={() => onNavigate('uploads')}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UploadCloud className="w-4 h-4" />
              <span>Go to Upload & Data Management</span>
            </button>
          )}
        </div>
      )}

      {/* 6 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpiCards.map((card) => (
          <div key={card.label} className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">{card.label}</div>
            <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
              {card.value.toLocaleString()}
            </div>
            <div className="mt-1 text-xs text-slate-500 tabular-nums">{card.sub}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-500">
          Unique Observed Sessions: <span className="font-mono font-semibold text-slate-800 tabular-nums">{kpis.uniqueObservedSessions}</span>
          {' · '}
          Eligible Conducted Classes: <span className="font-mono font-semibold text-slate-800 tabular-nums">{kpis.eligibleConductedClasses}</span>
          {' · '}
          Coverage: <span className="font-mono font-semibold text-teal-800 tabular-nums">{kpis.observationCoveragePercentage}%</span>
        </div>
        <button
          type="button"
          onClick={loadSummary}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* A. AE Member-wise Observation Count */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-bold text-slate-900 mb-1">A. AE Member-Wise Observation Count</h3>
          <p className="text-xs text-slate-500 mb-4">Total vs matched DBL observations per AE Member</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.aeMemberObservations} margin={{ top: 22, right: 16, left: 0, bottom: 32 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={0} angle={-20} textAnchor="end" height={56} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Bar dataKey="observations" name="Total Observations" fill="#0F766E" radius={[4, 4, 0, 0]}>
                  <LabelList dataKey="observations" position="top" fontSize={10} fill="#0F172A" />
                </Bar>
                <Bar dataKey="matched" name="Matched" fill="#14B8A6" radius={[4, 4, 0, 0]}>
                  <LabelList dataKey="matched" position="top" fontSize={10} fill="#0F766E" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* B. Trainer-wise Observation Count */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-bold text-slate-900 mb-1">B. Trainer-Wise Observation Count</h3>
          <p className="text-xs text-slate-500 mb-4">Top observed trainers across dataset</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.trainerObservations} margin={{ top: 22, right: 16, left: 0, bottom: 32 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="trainerName" tick={{ fontSize: 11 }} interval={0} angle={-20} textAnchor="end" height={56} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="observations" name="Observations" fill="#0D9488" radius={[4, 4, 0, 0]}>
                  <LabelList dataKey="observations" position="top" fontSize={10} fill="#0F172A" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* C. Month-wise Trend */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-bold text-slate-900 mb-1">C. Month-Wise Observation Trend</h3>
          <p className="text-xs text-slate-500 mb-4">Monthly total observations vs matched observations</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={charts.monthlyTrend} margin={{ top: 24, right: 20, left: 4, bottom: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="monthLabel" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="observations" name="Observations" stroke="#0F766E" strokeWidth={2.5} dot={{ r: 4 }}>
                  <LabelList dataKey="observations" position="top" offset={8} fontSize={10} fill="#0F766E" />
                </Line>
                <Line type="monotone" dataKey="matched" name="Matched" stroke="#16A34A" strokeWidth={2} dot={{ r: 3 }}>
                  <LabelList dataKey="matched" position="bottom" offset={8} fontSize={10} fill="#15803D" />
                </Line>
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* D. Centre-wise Analysis */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-bold text-slate-900 mb-1">D. Centre-Wise Analysis</h3>
          <p className="text-xs text-slate-500 mb-4">Top 15 centres by observation volume</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.centreAnalysis} margin={{ top: 22, right: 16, left: 0, bottom: 24 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="centreCode" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Bar dataKey="observations" name="Observations" fill="#0F766E" radius={[4, 4, 0, 0]}>
                  <LabelList dataKey="observations" position="top" fontSize={10} fill="#0F172A" />
                </Bar>
                <Bar dataKey="matched" name="Matched" fill="#5EEAD4" radius={[4, 4, 0, 0]}>
                  <LabelList dataKey="matched" position="top" fontSize={10} fill="#0F766E" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* E. State-wise Analysis */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 lg:col-span-2">
          <h3 className="text-sm font-bold text-slate-900 mb-1">E. State-Wise Analysis</h3>
          <p className="text-xs text-slate-500 mb-4">Observation distribution across states</p>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.stateAnalysis} layout="vertical" margin={{ top: 8, right: 36, left: 40, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                <YAxis type="category" dataKey="state" tick={{ fontSize: 11 }} width={110} />
                <Tooltip />
                <Bar dataKey="observations" name="Observations" fill="#115E59" radius={[0, 4, 4, 0]}>
                  <LabelList dataKey="observations" position="right" fontSize={10} fill="#0F172A" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>
    </div>
  );
}
