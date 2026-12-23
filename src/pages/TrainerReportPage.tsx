import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  RotateCcw,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { AuthUser, FilterOptions, GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery, downloadAuthenticatedFile } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface TrainerObservationRow {
  trainerEmail: string;
  trainerName: string;
  employeeCode: string | null;
  state: string | null;
  centreCode: string | null;
  trainerCategory: 'Pilot' | 'Control' | 'Other';
  pilotBatchStatus: string[];
  pilotBatchScheduled: number;
  pilotBatchConducted: number;
  pilotBatchObservations: number;
  pilotBatchObservedBy: string[];
  controlBatchStatus: string[];
  controlBatchScheduled: number;
  controlBatchConducted: number;
  controlBatchObservations: number;
  controlBatchObservedBy: string[];
  otherBatchStatus: string[];
  otherBatchScheduled: number;
  otherBatchConducted: number;
  otherBatchObservations: number;
  otherBatchObservedBy: string[];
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

type TimelinePreset =
  | 'all'
  | 'last-7-days'
  | 'last-15-days'
  | 'last-30-days'
  | 'this-week'
  | 'last-week'
  | 'this-month'
  | 'custom';

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTimelineRange(preset: Exclude<TimelinePreset, 'all' | 'custom'>): { startDate: string; endDate: string } {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (preset === 'last-7-days' || preset === 'last-15-days' || preset === 'last-30-days') {
    const days = preset === 'last-7-days' ? 7 : preset === 'last-15-days' ? 15 : 30;
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1));
    return {
      startDate: formatLocalYmd(start),
      endDate: formatLocalYmd(today),
    };
  }

  if (preset === 'this-week' || preset === 'last-week') {
    const dow = today.getDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() + diffToMon);
    if (preset === 'last-week') {
      monday.setDate(monday.getDate() - 7);
    }
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return {
      startDate: formatLocalYmd(monday),
      endDate: formatLocalYmd(sunday),
    };
  }

  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  return {
    startDate: formatLocalYmd(start),
    endDate: formatLocalYmd(end),
  };
}

export function TrainerReportPage({
  user,
  filters,
  filterOptions,
  onUpdateFilters,
}: {
  user: AuthUser;
  filters: GlobalFilters;
  filterOptions: FilterOptions;
  onUpdateFilters: (next: GlobalFilters) => void;
}) {
  const isAeMemberUser = user.role === 'AE_MEMBER';
  const [trainers, setTrainers] = useState<TrainerObservationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | 'pdf' | null>(null);

  const [selectedTrainer, setSelectedTrainer] = useState<TrainerObservationRow | null>(null);
  const [history, setHistory] = useState<TrainerObsHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const last7DaysRange = useMemo(() => getTimelineRange('last-7-days'), []);
  const last15DaysRange = useMemo(() => getTimelineRange('last-15-days'), []);
  const last30DaysRange = useMemo(() => getTimelineRange('last-30-days'), []);
  const thisWeekRange = useMemo(() => getTimelineRange('this-week'), []);
  const lastWeekRange = useMemo(() => getTimelineRange('last-week'), []);
  const thisMonthRange = useMemo(() => getTimelineRange('this-month'), []);

  const activePreset: TimelinePreset = useMemo(() => {
    if (!filters.startDate && !filters.endDate && !filters.month && !filters.year) {
      return 'all';
    }
    if (filters.startDate === last7DaysRange.startDate && filters.endDate === last7DaysRange.endDate) {
      return 'last-7-days';
    }
    if (filters.startDate === last15DaysRange.startDate && filters.endDate === last15DaysRange.endDate) {
      return 'last-15-days';
    }
    if (filters.startDate === last30DaysRange.startDate && filters.endDate === last30DaysRange.endDate) {
      return 'last-30-days';
    }
    if (filters.startDate === thisWeekRange.startDate && filters.endDate === thisWeekRange.endDate) {
      return 'this-week';
    }
    if (filters.startDate === lastWeekRange.startDate && filters.endDate === lastWeekRange.endDate) {
      return 'last-week';
    }
    if (filters.startDate === thisMonthRange.startDate && filters.endDate === thisMonthRange.endDate) {
      return 'this-month';
    }
    return 'custom';
  }, [
    filters.startDate,
    filters.endDate,
    filters.month,
    filters.year,
    last7DaysRange,
    last15DaysRange,
    last30DaysRange,
    thisWeekRange,
    lastWeekRange,
    thisMonthRange,
  ]);

  const sortedAeOptions = useMemo(() => {
    return [...filterOptions.aeMembers].sort((a, b) =>
      (a.name || a.email).localeCompare(b.name || b.email)
    );
  }, [filterOptions.aeMembers]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiFetch<{ trainers: TrainerObservationRow[] }>(`/api/analytics/trainers${buildFilterQuery(filters)}`)
      .then((res) => setTrainers(Array.isArray(res?.trainers) ? res.trainers : []))
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load Trainer Observation Report.');
      })
      .finally(() => setLoading(false));
  }, [filters]);

  const filteredTrainers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return trainers;
    return trainers.filter(
      (tr) =>
        tr.trainerName.toLowerCase().includes(q) ||
        tr.trainerEmail.toLowerCase().includes(q) ||
        (tr.employeeCode && tr.employeeCode.toLowerCase().includes(q)) ||
        tr.pilotBatchStatus.some((st) => st.toLowerCase().includes(q)) ||
        tr.controlBatchStatus.some((st) => st.toLowerCase().includes(q)) ||
        tr.otherBatchStatus.some((st) => st.toLowerCase().includes(q)) ||
        tr.pilotBatchObservedBy.some((ae) => ae.toLowerCase().includes(q)) ||
        tr.controlBatchObservedBy.some((ae) => ae.toLowerCase().includes(q)) ||
        tr.otherBatchObservedBy.some((ae) => ae.toLowerCase().includes(q))
    );
  }, [trainers, searchTerm]);

  const totals = useMemo(() => {
    return filteredTrainers.reduce(
      (acc, r) => {
        if (r.trainerCategory === 'Pilot') acc.pilotTrainers += 1;
        else if (r.trainerCategory === 'Control') acc.controlTrainers += 1;
        else acc.otherTrainers += 1;

        acc.pilotScheduled += r.pilotBatchScheduled;
        acc.pilotConducted += r.pilotBatchConducted;
        acc.pilotObservations += r.pilotBatchObservations;
        acc.controlScheduled += r.controlBatchScheduled;
        acc.controlConducted += r.controlBatchConducted;
        acc.controlObservations += r.controlBatchObservations;
        acc.otherScheduled += r.otherBatchScheduled;
        acc.otherConducted += r.otherBatchConducted;
        acc.otherObservations += r.otherBatchObservations;
        return acc;
      },
      {
        pilotTrainers: 0,
        controlTrainers: 0,
        otherTrainers: 0,
        pilotScheduled: 0,
        pilotConducted: 0,
        pilotObservations: 0,
        controlScheduled: 0,
        controlConducted: 0,
        controlObservations: 0,
        otherScheduled: 0,
        otherConducted: 0,
        otherObservations: 0,
      }
    );
  }, [filteredTrainers]);

  const applyTimelinePreset = (preset: Exclude<TimelinePreset, 'custom'>) => {
    if (preset === 'all') {
      onUpdateFilters({
        ...filters,
        startDate: '',
        endDate: '',
        month: '',
        year: '',
      });
      return;
    }
    const range = getTimelineRange(preset);
    onUpdateFilters({
      ...filters,
      startDate: range.startDate,
      endDate: range.endDate,
      month: '',
      year: '',
    });
  };

  const hasLocalFilterActive = Boolean(
    filters.startDate ||
      filters.endDate ||
      (!isAeMemberUser && filters.aeMember) ||
      filters.month ||
      filters.year ||
      searchTerm.trim()
  );

  const openTrainerHistory = async (tr: TrainerObservationRow) => {
    setSelectedTrainer(tr);
    setLoadingHistory(true);
    setHistory([]);
    try {
      const qs = buildFilterQuery(undefined, {
        trainerEmail: tr.trainerEmail,
        aeEmail: isAeMemberUser ? user.email : filters.aeMember || undefined,
        startDate: filters.startDate || undefined,
        endDate: filters.endDate || undefined,
        month: filters.month || undefined,
        year: filters.year || undefined,
        state: filters.state || undefined,
        centreCode: filters.centreCode || undefined,
        batchCode: filters.batchCode || undefined,
        observationType: filters.observationType || undefined,
        matchingStatus: filters.matchingStatus || undefined,
        pageSize: 100,
      });
      const res = await apiFetch<{ observations: TrainerObsHistoryItem[] }>(`/api/observations${qs}`);
      setHistory(Array.isArray(res?.observations) ? res.observations : []);
    } catch {
      setHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv' | 'pdf') => {
    setError(null);
    setExportingFormat(format);
    const dateStamp = new Date().toISOString().slice(0, 10);

    try {
      if (format === 'xlsx' || format === 'csv') {
        const qs = buildFilterQuery(filters, { format });
        await downloadAuthenticatedFile(
          `/api/reports/trainer${qs}`,
          `trainer_observation_report_${dateStamp}.${format}`
        );
        return;
      }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 28;

      doc.setFillColor(15, 118, 110);
      doc.rect(0, 0, pageWidth, 54, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.text('DBL Lens – Trainer Observation Report', marginX, 24);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const selectedAe = sortedAeOptions.find((a) => a.email === filters.aeMember);
      const aeLabel = isAeMemberUser
        ? user.name && user.name !== user.email
          ? `${user.name} (${user.email})`
          : user.email
        : selectedAe
          ? selectedAe.name || selectedAe.email
          : filters.aeMember || 'All AE Names';
      const periodLabel =
        filters.startDate || filters.endDate
          ? `${filters.startDate || 'Start'} to ${filters.endDate || 'Present'}`
          : 'All Dates';
      doc.text(
        `Anudip Foundation  |  AE Name: ${aeLabel}  |  Period: ${periodLabel}  |  Trainers: ${filteredTrainers.length}  |  Generated: ${dateStamp}`,
        marginX,
        41
      );

      const bodyRows = filteredTrainers.map((tr) => [
        tr.trainerName,
        tr.employeeCode || '—',
        tr.pilotBatchStatus.length > 0 ? tr.pilotBatchStatus.join(', ') : '—',
        String(tr.pilotBatchScheduled),
        String(tr.pilotBatchConducted),
        String(tr.pilotBatchObservations),
        tr.pilotBatchObservedBy.length > 0 ? tr.pilotBatchObservedBy.join(', ') : '—',
        tr.controlBatchStatus.length > 0 ? tr.controlBatchStatus.join(', ') : '—',
        String(tr.controlBatchScheduled),
        String(tr.controlBatchConducted),
        String(tr.controlBatchObservations),
        tr.controlBatchObservedBy.length > 0 ? tr.controlBatchObservedBy.join(', ') : '—',
        tr.otherBatchStatus.length > 0 ? tr.otherBatchStatus.join(', ') : '—',
        String(tr.otherBatchScheduled),
        String(tr.otherBatchConducted),
        String(tr.otherBatchObservations),
        tr.otherBatchObservedBy.length > 0 ? tr.otherBatchObservedBy.join(', ') : '—',
      ]);

      if (filteredTrainers.length > 0) {
        bodyRows.push([
          'Total / Overall',
          '—',
          '—',
          String(totals.pilotScheduled),
          String(totals.pilotConducted),
          String(totals.pilotObservations),
          '—',
          '—',
          String(totals.controlScheduled),
          String(totals.controlConducted),
          String(totals.controlObservations),
          '—',
          '—',
          String(totals.otherScheduled),
          String(totals.otherConducted),
          String(totals.otherObservations),
          '—',
        ]);
      }

      autoTable(doc, {
        startY: 68,
        margin: { left: marginX, right: marginX, bottom: 30 },
        head: [
          [
            'Trainer Name',
            'Emp Code',
            'Pilot Faculty Status',
            'Pilot Faculty Scheduled',
            'Pilot Faculty Conducted',
            'Pilot Faculty Observation',
            'Pilot Faculty Observed By (AE Name)',
            'Control Faculty Status',
            'Control Faculty Scheduled',
            'Control Faculty Conducted',
            'Control Faculty Observation',
            'Control Faculty Observed By (AE Name)',
            'Other Faculty Status',
            'Other Faculty Scheduled',
            'Other Faculty Conducted',
            'Other Faculty Observation',
            'Other Faculty Observed By (AE Name)',
          ],
        ],
        body: bodyRows,
        styles: {
          fontSize: 6,
          cellPadding: 3,
          textColor: [30, 41, 59],
          lineColor: [226, 232, 240],
          lineWidth: 0.5,
          valign: 'middle',
        },
        headStyles: {
          fillColor: [15, 118, 110],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          fontSize: 5.5,
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        columnStyles: {
          0: { cellWidth: 76 },
          1: { cellWidth: 42 },
          2: { cellWidth: 46 },
          3: { halign: 'right', cellWidth: 34 },
          4: { halign: 'right', cellWidth: 34 },
          5: { halign: 'right', cellWidth: 34 },
          6: { cellWidth: 74 },
          7: { cellWidth: 46 },
          8: { halign: 'right', cellWidth: 34 },
          9: { halign: 'right', cellWidth: 34 },
          10: { halign: 'right', cellWidth: 34 },
          11: { cellWidth: 74 },
          12: { cellWidth: 46 },
          13: { halign: 'right', cellWidth: 34 },
          14: { halign: 'right', cellWidth: 34 },
          15: { halign: 'right', cellWidth: 34 },
          16: { cellWidth: 74 },
        },
        didParseCell: (hookData) => {
          if (
            filteredTrainers.length > 0 &&
            hookData.section === 'body' &&
            hookData.row.index === bodyRows.length - 1
          ) {
            hookData.cell.styles.fontStyle = 'bold';
            hookData.cell.styles.fillColor = [240, 253, 250];
            hookData.cell.styles.textColor = [15, 118, 110];
          }
        },
        didDrawPage: () => {
          const pageCount = doc.getNumberOfPages();
          const currentPage = doc.getCurrentPageInfo().pageNumber;
          const pageHeight = doc.internal.pageSize.getHeight();
          doc.setFontSize(8);
          doc.setTextColor(100, 116, 139);
          doc.text(
            `DBL Lens – Academic Excellence & Task Intelligence  |  Page ${currentPage} of ${pageCount}`,
            marginX,
            pageHeight - 14
          );
        },
      });

      doc.save(`trainer_observation_report_${dateStamp}.pdf`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Performance Filters & Timeline + AE Name Filter */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-teal-700" />
            <span className="text-xs font-bold text-slate-900 uppercase tracking-wide">
              Performance Filters & Timeline
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All Dates' },
                { id: 'last-7-days', label: 'Last 7 Days' },
                { id: 'last-15-days', label: 'Last 15 Days' },
                { id: 'last-30-days', label: 'Last 30 Days' },
                { id: 'this-week', label: 'This Week' },
                { id: 'last-week', label: 'Last Week' },
                { id: 'this-month', label: 'This Month' },
              ] as const
            ).map((btn) => {
              const isSelected = activePreset === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => applyTimelinePreset(btn.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected
                      ? 'bg-teal-700 text-white border-teal-700'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              Date Range From
            </label>
            <input
              type="date"
              value={filters.startDate}
              onChange={(e) =>
                onUpdateFilters({
                  ...filters,
                  startDate: e.target.value,
                  month: '',
                  year: '',
                })
              }
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              Date Range To
            </label>
            <input
              type="date"
              value={filters.endDate}
              onChange={(e) =>
                onUpdateFilters({
                  ...filters,
                  endDate: e.target.value,
                  month: '',
                  year: '',
                })
              }
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              AE Name
            </label>
            <select
              value={isAeMemberUser ? user.email : filters.aeMember}
              disabled={isAeMemberUser}
              onChange={(e) =>
                onUpdateFilters({
                  ...filters,
                  aeMember: e.target.value,
                })
              }
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            >
              {isAeMemberUser ? (
                <option value={user.email}>
                  {user.name && user.name !== user.email ? `${user.name} (${user.email})` : user.email}
                </option>
              ) : (
                <>
                  <option value="">All AE Names</option>
                  {sortedAeOptions.map((ae) => (
                    <option key={ae.email} value={ae.email}>
                      {ae.name && ae.name !== ae.email ? `${ae.name} (${ae.email})` : ae.name || ae.email}
                    </option>
                  ))}
                </>
              )}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0">
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                Search Trainer / Emp Code
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Name, Emp code, AE..."
                  className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                />
              </div>
            </div>
            {hasLocalFilterActive && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  onUpdateFilters({
                    ...filters,
                    startDate: '',
                    endDate: '',
                    month: '',
                    year: '',
                    aeMember: '',
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear Filters</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs font-medium">
          {error}
        </div>
      )}

      {/* 4 Summary KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Total Trainers</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading ? '—' : filteredTrainers.length.toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            {totals.pilotTrainers} Pilot · {totals.controlTrainers} Control · {totals.otherTrainers} Other
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Pilot Faculty (Sched / Cond)</div>
              <div className="mt-2 text-2xl font-bold text-teal-800 font-mono tabular-nums">
                {loading ? '—' : `${totals.pilotScheduled.toLocaleString()} / ${totals.pilotConducted.toLocaleString()}`}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            {totals.pilotTrainers} trainer{totals.pilotTrainers === 1 ? '' : 's'} · {totals.pilotObservations.toLocaleString()} obs
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Control Faculty (Sched / Cond)</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading ? '—' : `${totals.controlScheduled.toLocaleString()} / ${totals.controlConducted.toLocaleString()}`}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            {totals.controlTrainers} trainer{totals.controlTrainers === 1 ? '' : 's'} · {totals.controlObservations.toLocaleString()} obs
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Other Faculty (Sched / Cond)</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading ? '—' : `${totals.otherScheduled.toLocaleString()} / ${totals.otherConducted.toLocaleString()}`}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            {totals.otherTrainers} trainer{totals.otherTrainers === 1 ? '' : 's'} · {totals.otherObservations.toLocaleString()} obs
          </div>
        </div>
      </section>

      {/* Trainer Observation Report Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Trainer Observation Report</h2>
            <p className="text-xs text-slate-500">
              {isAeMemberUser
                ? `Showing your records only (${user.name || user.email}). Exclusive batch classification (Pilot excludes Control & Other; Control excludes Other). Click any row to view observation records.`
                : 'Exclusive batch classification (Pilot excludes Control & Other; Control excludes Other). Click any row to view observation records.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-xs font-mono text-slate-600 tabular-nums mr-1">
              {filteredTrainers.length} trainer{filteredTrainers.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              disabled={loading || filteredTrainers.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Exporting...' : 'Excel'}</span>
            </button>
            <button
              type="button"
              disabled={loading || filteredTrainers.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'csv' ? 'Exporting...' : 'CSV'}</span>
            </button>
            <button
              type="button"
              disabled={loading || filteredTrainers.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'pdf' ? 'Exporting...' : 'PDF'}</span>
            </button>
          </div>
        </div>

        <div className="w-full overflow-auto max-h-[68vh]">
          <table className="w-full min-w-[1220px] table-fixed text-xs text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-700">
                <th rowSpan={2} className="w-[11%] px-3 py-2.5 text-[11px] font-semibold bg-slate-50 border-r border-slate-200 align-bottom">
                  Trainer Name
                </th>
                <th rowSpan={2} className="w-[5.5%] px-2 py-2.5 text-[11px] font-semibold bg-slate-50 border-r border-slate-200 align-bottom">
                  Emp Code
                </th>
                <th colSpan={5} className="px-2 py-1.5 text-[11px] font-bold text-center bg-teal-50 text-teal-900 border-b border-r border-slate-200">
                  Pilot Faculty
                </th>
                <th colSpan={5} className="px-2 py-1.5 text-[11px] font-bold text-center bg-slate-100 text-slate-800 border-b border-r border-slate-200">
                  Control Faculty
                </th>
                <th colSpan={5} className="px-2 py-1.5 text-[11px] font-bold text-center bg-slate-50 text-slate-700 border-b border-slate-200">
                  Other Faculty
                </th>
              </tr>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <th className="w-[6%] px-2 py-2 text-[11px] font-semibold bg-teal-50">
                  Batch Status
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-teal-50">
                  Scheduled
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-teal-50">
                  Conducted
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-teal-50">
                  Observation
                </th>
                <th className="w-[7.4%] px-2 py-2 text-[11px] font-semibold border-r border-slate-200 bg-teal-50">
                  Observed By (AE Name)
                </th>
                <th className="w-[6%] px-2 py-2 text-[11px] font-semibold bg-slate-100">
                  Batch Status
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-slate-100">
                  Scheduled
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-slate-100">
                  Conducted
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right bg-slate-100">
                  Observation
                </th>
                <th className="w-[7.4%] px-2 py-2 text-[11px] font-semibold border-r border-slate-200 bg-slate-100">
                  Observed By (AE Name)
                </th>
                <th className="w-[6%] px-2 py-2 text-[11px] font-semibold">
                  Batch Status
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right">
                  Scheduled
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right">
                  Conducted
                </th>
                <th className="w-[4.8%] px-1.5 py-2 text-[11px] font-semibold text-right">
                  Observation
                </th>
                <th className="w-[7.5%] px-2 py-2 text-[11px] font-semibold">
                  Observed By (AE Name)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={17} className="px-4 py-10 text-center text-slate-500">
                    Loading trainer observation report...
                  </td>
                </tr>
              ) : filteredTrainers.length === 0 ? (
                <tr>
                  <td colSpan={17} className="px-4 py-10 text-center text-slate-500">
                    No trainer data matches the active filters.
                  </td>
                </tr>
              ) : (
                filteredTrainers.map((tr) => (
                  <tr
                    key={tr.trainerEmail}
                    onClick={() => openTrainerHistory(tr)}
                    className="hover:bg-teal-50/35 cursor-pointer transition-colors"
                  >
                    <td className="px-3 py-2.5 border-r border-slate-100 min-w-0">
                      <div className="font-semibold text-teal-800 truncate" title={tr.trainerName}>
                        {tr.trainerName}
                      </div>
                      {tr.trainerEmail && tr.trainerEmail !== tr.trainerName && (
                        <div className="text-[10px] text-slate-500 truncate" title={tr.trainerEmail}>
                          {tr.trainerEmail}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2.5 font-mono text-[11px] text-slate-700 border-r border-slate-100 truncate">
                      {tr.employeeCode || '—'}
                    </td>

                    {/* Pilot Faculty */}
                    <td className="px-2 py-2.5 text-[11px] text-slate-700">
                      {tr.pilotBatchStatus.length > 0 ? (
                        <span className="font-medium text-teal-900">{tr.pilotBatchStatus.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.pilotBatchScheduled > 0 ? 'font-semibold text-teal-900' : 'text-slate-300'
                      }`}
                    >
                      {tr.pilotBatchScheduled}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.pilotBatchConducted > 0 ? 'font-semibold text-teal-800' : 'text-slate-300'
                      }`}
                    >
                      {tr.pilotBatchConducted}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.pilotBatchObservations > 0 ? 'font-bold text-teal-700' : 'text-slate-300'
                      }`}
                    >
                      {tr.pilotBatchObservations}
                    </td>
                    <td className="px-2 py-2.5 text-slate-700 border-r border-slate-100">
                      {tr.pilotBatchObservedBy.length > 0 ? (
                        <span className="font-medium text-slate-900">{tr.pilotBatchObservedBy.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    {/* Control Faculty */}
                    <td className="px-2 py-2.5 text-[11px] text-slate-700">
                      {tr.controlBatchStatus.length > 0 ? (
                        <span className="font-medium text-slate-800">{tr.controlBatchStatus.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.controlBatchScheduled > 0 ? 'font-semibold text-slate-900' : 'text-slate-300'
                      }`}
                    >
                      {tr.controlBatchScheduled}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.controlBatchConducted > 0 ? 'font-semibold text-slate-800' : 'text-slate-300'
                      }`}
                    >
                      {tr.controlBatchConducted}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.controlBatchObservations > 0 ? 'font-bold text-slate-900' : 'text-slate-300'
                      }`}
                    >
                      {tr.controlBatchObservations}
                    </td>
                    <td className="px-2 py-2.5 text-slate-700 border-r border-slate-100">
                      {tr.controlBatchObservedBy.length > 0 ? (
                        <span className="font-medium text-slate-900">{tr.controlBatchObservedBy.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    {/* Other Faculty */}
                    <td className="px-2 py-2.5 text-[11px] text-slate-700">
                      {tr.otherBatchStatus.length > 0 ? (
                        <span className="font-medium text-slate-800">{tr.otherBatchStatus.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.otherBatchScheduled > 0 ? 'font-semibold text-slate-900' : 'text-slate-300'
                      }`}
                    >
                      {tr.otherBatchScheduled}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.otherBatchConducted > 0 ? 'font-semibold text-slate-800' : 'text-slate-300'
                      }`}
                    >
                      {tr.otherBatchConducted}
                    </td>
                    <td
                      className={`px-1.5 py-2.5 text-right font-mono tabular-nums ${
                        tr.otherBatchObservations > 0 ? 'font-bold text-slate-900' : 'text-slate-300'
                      }`}
                    >
                      {tr.otherBatchObservations}
                    </td>
                    <td className="px-2 py-2.5 text-slate-700">
                      {tr.otherBatchObservedBy.length > 0 ? (
                        <span className="font-medium text-slate-900">{tr.otherBatchObservedBy.join(', ')}</span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {!loading && filteredTrainers.length > 0 && (
              <tfoot className="bg-teal-50/60 border-t-2 border-slate-200 font-bold text-slate-900">
                <tr>
                  <td className="px-3 py-2.5 text-teal-900 border-r border-slate-200">
                    Total / Overall
                  </td>
                  <td className="px-2 py-2.5 text-slate-500 border-r border-slate-200">—</td>
                  <td className="px-2 py-2.5 text-slate-400">—</td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-teal-900">
                    {totals.pilotScheduled}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-teal-900">
                    {totals.pilotConducted}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-teal-900">
                    {totals.pilotObservations}
                  </td>
                  <td className="px-2 py-2.5 text-[11px] font-medium text-slate-600 border-r border-slate-200">
                    {totals.pilotTrainers} Pilot
                  </td>
                  <td className="px-2 py-2.5 text-slate-400">—</td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.controlScheduled}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.controlConducted}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.controlObservations}
                  </td>
                  <td className="px-2 py-2.5 text-[11px] font-medium text-slate-600 border-r border-slate-200">
                    {totals.controlTrainers} Control
                  </td>
                  <td className="px-2 py-2.5 text-slate-400">—</td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.otherScheduled}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.otherConducted}
                  </td>
                  <td className="px-1.5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {totals.otherObservations}
                  </td>
                  <td className="px-2 py-2.5 text-[11px] font-medium text-slate-600">
                    {totals.otherTrainers} Other
                  </td>
                </tr>
              </tfoot>
            )}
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
                  {selectedTrainer.trainerEmail}
                  {selectedTrainer.employeeCode ? ` · Emp: ${selectedTrainer.employeeCode}` : ''}
                  {selectedTrainer.state ? ` · ${selectedTrainer.state}` : ''}
                  {selectedTrainer.centreCode ? ` · ${selectedTrainer.centreCode}` : ''}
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
            <div className="px-5 pb-5 pt-0 overflow-auto">
              {loadingHistory ? (
                <div className="py-8 text-center text-xs text-slate-500">Loading history...</div>
              ) : history.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  No DBL observation records recorded for this trainer under the active filters.
                </div>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="sticky top-0 z-10 bg-slate-50 border-y border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Observation Date</th>
                      <th className="px-3 py-2 font-semibold">Observed By (AE Name)</th>
                      <th className="px-3 py-2 font-semibold">Batch Code / Type</th>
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
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              {h.batch_category}
                              {h.observing_ae_name ? ` · AE: ${h.observing_ae_name}` : ''}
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
