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
import {
  Activity,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  FolderKanban,
  GraduationCap,
  Layers,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  UserCheck,
  Users,
} from 'lucide-react';
import { AuthUser, DashboardSummary, GlobalFilters, NavSection } from '../types/index.ts';
import { apiFetch, buildFilterQuery } from '../lib/api.ts';

interface DashboardPageProps {
  user: AuthUser;
  filters: GlobalFilters;
  onUpdateFilters?: (f: GlobalFilters) => void;
  onNavigate: (s: NavSection) => void;
  canUpload?: boolean;
}

export function DashboardPage({ user, filters, onUpdateFilters, onNavigate, canUpload = true }: DashboardPageProps) {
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

  const { kpis, charts, aeMemberDashboard } = data;
  const isAeMemberView = user.role === 'AE_MEMBER' && Boolean(aeMemberDashboard);
  const isEmpty = isAeMemberView
    ? (aeMemberDashboard?.totalObservations ?? 0) === 0 &&
      (aeMemberDashboard?.pilotBatchesCount ?? 0) === 0 &&
      (aeMemberDashboard?.controlBatchesCount ?? 0) === 0
    : kpis.totalObservations === 0 &&
      kpis.totalScheduledClasses === 0 &&
      kpis.totalTrainers === 0;

  const aeColourfulCards = aeMemberDashboard
    ? [
        {
          label: 'Count of DBL Observation',
          value: aeMemberDashboard.dblObservations,
          sub: `${aeMemberDashboard.pilotObservations} Pilot + ${aeMemberDashboard.controlObservations} Control obs`,
          gradient: 'from-teal-600 to-emerald-600',
          icon: CheckCircle2,
        },
        {
          label: 'Count of Other Observation',
          value: aeMemberDashboard.otherObservations,
          sub: 'Observations excluding Pilot & Control',
          gradient: 'from-amber-500 to-orange-600',
          icon: Layers,
        },
        {
          label: 'Count of Total Observation',
          value: aeMemberDashboard.totalObservations,
          sub:
            kpis.avgDblPercentage !== null
              ? `Avg Score ${kpis.avgDblPercentage}%`
              : 'All recorded observations by you',
          gradient: 'from-indigo-600 to-blue-600',
          icon: Activity,
        },
        {
          label: 'Count of Pilot Batches',
          value: aeMemberDashboard.pilotBatchesCount,
          sub: 'Pilot batches assigned to you',
          gradient: 'from-violet-600 to-purple-600',
          icon: Sparkles,
        },
        {
          label: 'Count of Control Batches',
          value: aeMemberDashboard.controlBatchesCount,
          sub: 'Control batches assigned to you',
          gradient: 'from-sky-600 to-cyan-600',
          icon: ShieldCheck,
        },
        {
          label: 'Count of Other Batches',
          value: aeMemberDashboard.nonPilotBatchesCount,
          sub: 'Other batches observed or scheduled',
          gradient: 'from-cyan-600 to-blue-700',
          icon: FolderKanban,
        },
      ]
    : [];

  const kpiCards = [
    {
      label: 'Total DBL Observations',
      value: kpis.totalObservations,
      sub: kpis.avgDblPercentage !== null ? `Avg Score ${kpis.avgDblPercentage}%` : 'Awaiting observations',
      gradient: 'from-teal-600 to-emerald-700',
      icon: ClipboardCheck,
    },
    {
      label: 'Total AE Members',
      value: kpis.totalAeMembers,
      sub: 'Aligned in PAN India',
      gradient: 'from-indigo-600 to-blue-700',
      icon: Users,
    },
    {
      label: 'Total Trainers',
      value: kpis.totalTrainers,
      sub: 'Active trainer records',
      gradient: 'from-violet-600 to-purple-700',
      icon: GraduationCap,
    },
    {
      label: 'Total Scheduled Classes',
      value: kpis.totalScheduledClasses,
      sub: `${kpis.eligibleConductedClasses} eligible conducted`,
      gradient: 'from-amber-600 to-orange-600',
      icon: CalendarClock,
    },
    {
      label: 'Unique Trainers Observed',
      value: kpis.uniqueTrainersObserved,
      sub: 'Distinct faculty evaluated',
      gradient: 'from-sky-600 to-cyan-700',
      icon: CheckCircle2,
    },
    {
      label: 'AE Members Observing',
      value: kpis.aeMembersConductedObservations,
      sub: `${kpis.observationCoveragePercentage}% session coverage`,
      gradient: 'from-rose-600 to-pink-700',
      icon: Activity,
    },
  ];

  const hasDateFilter = Boolean(filters.startDate || filters.endDate);

  return (
    <div className="space-y-6">
      {/* Date Range Filters */}
      {onUpdateFilters && (
        <section className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700 pb-2 mr-1">
              <Calendar className="w-4 h-4 text-teal-700" />
              <span>Date Range</span>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                From Date
              </label>
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => onUpdateFilters({ ...filters, startDate: e.target.value })}
                aria-label="Dashboard Date From"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                To Date
              </label>
              <input
                type="date"
                value={filters.endDate}
                min={filters.startDate || undefined}
                onChange={(e) => onUpdateFilters({ ...filters, endDate: e.target.value })}
                aria-label="Dashboard Date To"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            {hasDateFilter && (
              <button
                type="button"
                onClick={() => onUpdateFilters({ ...filters, startDate: '', endDate: '' })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Dates</span>
              </button>
            )}
            <button
              type="button"
              onClick={loadSummary}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </section>
      )}

      {isAeMemberView && aeMemberDashboard && (
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <UserCheck className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs font-bold text-slate-900">
                My AE Member Dashboard · {aeMemberDashboard.aeName}
              </div>
              <div className="text-[11px] text-slate-500">
                Showing observations and batches assigned to {aeMemberDashboard.aeEmail} only
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ae-members')}
            className="text-xs font-semibold text-teal-700 hover:text-teal-800 cursor-pointer"
          >
            View Detailed Performance →
          </button>
        </div>
      )}

      {isEmpty && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {isAeMemberView ? 'No Observations or Batches Assigned Yet' : 'No Excel Datasets Imported Yet'}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              {isAeMemberView
                ? 'Once DBL observations, Pilot/Control batches, or scheduled sessions are mapped to your account, your summary cards will appear here.'
                : 'Upload your AE Alignment – PAN India, Session Scheduled, and DBL Observation Rubric spreadsheets to populate MySQL analytics and run the matching engine.'}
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

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {(isAeMemberView ? aeColourfulCards : kpiCards).map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className={`bg-gradient-to-br ${card.gradient} text-white rounded-xl p-5 shadow-sm flex flex-col justify-between`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white/95">{card.label}</div>
                  <div className="mt-2 text-3xl font-bold font-mono tabular-nums tracking-tight">
                    {card.value.toLocaleString()}
                  </div>
                </div>
                <div className="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                  <Icon className="w-5 h-5 text-white" />
                </div>
              </div>
              <div className="mt-3 text-xs text-white/90 tabular-nums">{card.sub}</div>
            </div>
          );
        })}
      </div>

      {/* Batch Count Cards (Admin & Manager View) */}
      {!isAeMemberView && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Pilot Batches</div>
              <div className="mt-1 text-2xl font-bold text-teal-800 font-mono tabular-nums">
                {(kpis.pilotBatchesCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Control Batches</div>
              <div className="mt-1 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {(kpis.controlBatchesCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-sky-50 text-sky-700 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Other Batches</div>
              <div className="mt-1 text-2xl font-bold text-cyan-800 font-mono tabular-nums">
                {(kpis.otherBatchesCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-cyan-50 text-cyan-700 flex items-center justify-center shrink-0">
              <FolderKanban className="w-4 h-4" />
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-500">
          Unique Observed Sessions: <span className="font-mono font-semibold text-slate-800 tabular-nums">{kpis.uniqueObservedSessions}</span>
          {' · '}
          Eligible Conducted Classes: <span className="font-mono font-semibold text-slate-800 tabular-nums">{kpis.eligibleConductedClasses}</span>
          {' · '}
          Coverage: <span className="font-mono font-semibold text-teal-800 tabular-nums">{kpis.observationCoveragePercentage}%</span>
        </div>
        {!onUpdateFilters && (
          <button
            type="button"
            onClick={loadSummary}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        )}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* A. AE Member-wise Observation Count */}
        <section className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-bold text-slate-900 mb-1">
            {isAeMemberView ? 'A. My Observation Summary' : 'A. AE Member-Wise Observation Count'}
          </h3>
          <p className="text-xs text-slate-500 mb-4">
            {isAeMemberView ? 'Your total vs matched DBL observations' : 'Total vs matched DBL observations per AE Member'}
          </p>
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
