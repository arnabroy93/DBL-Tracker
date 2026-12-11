import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Layers,
  RotateCcw,
  Shield,
  Target,
  TrendingUp,
  UserCheck,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { AuthUser, FilterOptions, GlobalFilters } from '../types/index.ts';
import { apiFetch, buildFilterQuery, downloadAuthenticatedFile } from '../lib/api.ts';
import { StatusLabel } from '../components/StatusLabel.tsx';

interface AeTrainerPerfRow {
  trainerEmail: string;
  trainerName: string;
  employeeCode: string | null;
  role: string | null;
  state: string | null;
  centreCode: string | null;
  scheduledClasses: number;
  conductedClasses: number;
  observationsDone: number;
  observedBy: string[];
  latestObservationDate: string | null;
  observationDates: string[];
  batchCategories?: string[];
  pilotBatches?: string[];
  controlBatches?: string[];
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

interface AePerformanceSummary {
  totalObservationsDone: number;
  totalTarget: number;
  achievedPercentage: number;
  perAeTarget: number;
  aeMemberCount: number;
  effectiveStartDate: string;
  effectiveEndDate: string;
  workingDays: number;
  monToFriDays: number;
  weekendDays: number;
  cappedExtraDays: number;
  totalCalendarDays: number;
  pilotBatchCount?: number;
  controlBatchCount?: number;
  otherBatchCount?: number;
}

interface AeDetailedRow {
  aeEmail: string;
  aeName: string;
  pilotBatchesCount?: number;
  controlBatchesCount?: number;
  pilotObservations?: number;
  controlObservations?: number;
  calendarDays: number;
  daysExemptionHolidays: number;
  daysExemptionSatSun: number;
  totalDaysExemption: number;
  workingDayConsider: number;
  pilotTrainersCount?: number;
  controlTrainersCount?: number;
  otherTrainersCount?: number;
  expectedObservation: number;
  dblObservation?: number;
  otherObservation?: number;
  observationDone: number;
  laggingBehind: number;
  observationPctAchieved: number;
}

interface AeDetailedPeriod {
  calendarDays: number;
  totalDaysExemption: number;
  weekendDays: number;
  holidayDays: number;
  workingDayConsider: number;
  expectedObservations: number;
  expectedPerAe: number;
  effectiveStartDate: string;
  effectiveEndDate: string;
  holidaysMatched: Array<{ date: string; name: string }>;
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
    const dow = today.getDay(); // 0=Sun, 1=Mon..6=Sat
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

  // this-month
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  return {
    startDate: formatLocalYmd(start),
    endDate: formatLocalYmd(end),
  };
}

export function AePerformancePage({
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
  const [trainerRows, setTrainerRows] = useState<AeTrainerPerfRow[]>([]);
  const [detailedRows, setDetailedRows] = useState<AeDetailedRow[]>([]);
  const [detailedPeriod, setDetailedPeriod] = useState<AeDetailedPeriod | null>(null);
  const [summary, setSummary] = useState<AePerformanceSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTrainer, setSelectedTrainer] = useState<AeTrainerPerfRow | null>(null);
  const [history, setHistory] = useState<TrainerObsHistoryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | 'pdf' | null>(null);
  const [exportingDetailedFormat, setExportingDetailedFormat] = useState<'xlsx' | 'csv' | 'pdf' | null>(null);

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

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiFetch<{
      trainerRows?: AeTrainerPerfRow[];
      detailedRows?: AeDetailedRow[];
      detailedPeriod?: AeDetailedPeriod;
      summary?: AePerformanceSummary;
    }>(`/api/analytics/ae-members${buildFilterQuery(filters)}`)
      .then((res) => {
        setTrainerRows(Array.isArray(res?.trainerRows) ? res.trainerRows : []);
        setDetailedRows(Array.isArray(res?.detailedRows) ? res.detailedRows : []);
        setDetailedPeriod(res?.detailedPeriod ?? null);
        setSummary(res?.summary ?? null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load AE Member performance.');
      })
      .finally(() => setLoading(false));
  }, [filters]);

  const openTrainerHistory = async (tr: AeTrainerPerfRow) => {
    setSelectedTrainer(tr);
    setLoadingHistory(true);
    setHistory([]);
    try {
      const qs = buildFilterQuery(undefined, {
        trainerEmail: tr.trainerEmail,
        aeEmail: filters.aeMember || undefined,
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
    filters.startDate || filters.endDate || filters.aeMember || filters.month || filters.year
  );

  const detailedTotals = useMemo(() => {
    const pilotTrainers = detailedRows.reduce((sum, r) => sum + (r.pilotTrainersCount ?? 0), 0);
    const controlTrainers = detailedRows.reduce((sum, r) => sum + (r.controlTrainersCount ?? 0), 0);
    const otherTrainers = detailedRows.reduce((sum, r) => sum + (r.otherTrainersCount ?? 0), 0);
    const expected = detailedRows.reduce((sum, r) => sum + r.expectedObservation, 0);
    const done = detailedRows.reduce((sum, r) => sum + r.observationDone, 0);
    const pilotBatches = detailedRows.reduce((sum, r) => sum + (r.pilotBatchesCount ?? 0), 0);
    const controlBatches = detailedRows.reduce((sum, r) => sum + (r.controlBatchesCount ?? 0), 0);
    const pilotObs = detailedRows.reduce((sum, r) => sum + (r.pilotObservations ?? 0), 0);
    const controlObs = detailedRows.reduce((sum, r) => sum + (r.controlObservations ?? 0), 0);
    const dblObs = detailedRows.reduce(
      (sum, r) => sum + (r.dblObservation ?? ((r.pilotObservations ?? 0) + (r.controlObservations ?? 0))),
      0
    );
    const otherObs = detailedRows.reduce((sum, r) => {
      const dbl = r.dblObservation ?? ((r.pilotObservations ?? 0) + (r.controlObservations ?? 0));
      return sum + (r.otherObservation ?? Math.max(0, r.observationDone - dbl));
    }, 0);
    const lagging = Math.max(0, expected - done);
    const pct = expected > 0 ? Number(((done / expected) * 100).toFixed(1)) : 0;
    return {
      pilotTrainers,
      controlTrainers,
      otherTrainers,
      expected,
      dblObs,
      otherObs,
      done,
      pilotBatches,
      controlBatches,
      pilotObs,
      controlObs,
      lagging,
      pct,
    };
  }, [detailedRows]);

  const handleExportDetailed = async (format: 'xlsx' | 'csv' | 'pdf') => {
    setError(null);
    setExportingDetailedFormat(format);
    const dateStamp = new Date().toISOString().slice(0, 10);

    try {
      if (format === 'xlsx' || format === 'csv') {
        const qs = buildFilterQuery(filters, { format });
        await downloadAuthenticatedFile(
          `/api/reports/ae-detailed-performance${qs}`,
          `ae_detailed_report_${dateStamp}.${format}`
        );
        return;
      }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 32;

      doc.setFillColor(15, 118, 110);
      doc.rect(0, 0, pageWidth, 54, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.text('DBL Lens – AE Member Detailed Report', marginX, 24);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const aeLabel =
        user.role === 'AE_MEMBER'
          ? user.email
          : filters.aeMember || 'All AE Members';
      const periodLabel = detailedPeriod
        ? `${detailedPeriod.effectiveStartDate} to ${detailedPeriod.effectiveEndDate}`
        : 'All Dates';
      doc.text(
        `Anudip Foundation  |  AE Member: ${aeLabel}  |  Period: ${periodLabel}  |  Generated: ${dateStamp}`,
        marginX,
        41
      );

      let startY = 70;
      if (detailedPeriod) {
        const cardGap = 10;
        const cardWidth = (pageWidth - marginX * 2 - cardGap * 3) / 4;
        const holidayDesc =
          detailedPeriod.holidaysMatched.length > 0
            ? `${detailedPeriod.holidayDays} weekday holiday(s)`
            : '0 weekday holidays';
        const summaryCards = [
          { label: 'CALENDAR DAYS', value: String(detailedPeriod.calendarDays), sub: periodLabel },
          {
            label: 'TOTAL DAYS EXEMPTION',
            value: String(detailedPeriod.totalDaysExemption),
            sub: `${detailedPeriod.weekendDays} Sat/Sun · ${holidayDesc}`,
          },
          {
            label: 'WORKING DAY CONSIDER',
            value: String(detailedPeriod.workingDayConsider),
            sub: `${detailedPeriod.calendarDays} - ${detailedPeriod.totalDaysExemption} (Mon/Thu: 2, Tue/Wed/Fri: 1)`,
          },
          {
            label: 'OVERALL % ACHIEVED',
            value: `${detailedTotals.pct}%`,
            sub: `${detailedTotals.done} / ${detailedTotals.expected} obs · Lag: ${detailedTotals.lagging}`,
          },
        ];

        summaryCards.forEach((c, idx) => {
          const x = marginX + idx * (cardWidth + cardGap);
          doc.setDrawColor(226, 232, 240);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(x, startY, cardWidth, 50, 6, 6, 'FD');

          doc.setTextColor(100, 116, 139);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.5);
          doc.text(c.label, x + 9, startY + 14);

          doc.setTextColor(15, 23, 42);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(13);
          doc.text(c.value, x + 9, startY + 31);

          doc.setTextColor(100, 116, 139);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7);
          doc.text(c.sub, x + 9, startY + 43);
        });
        startY += 64;
      }

      const bodyRows = detailedRows.map((r) => {
        const dblObs = r.dblObservation ?? ((r.pilotObservations ?? 0) + (r.controlObservations ?? 0));
        const otherObs = r.otherObservation ?? Math.max(0, r.observationDone - dblObs);
        return [
          r.aeName !== r.aeEmail ? `${r.aeName}\n${r.aeEmail}` : r.aeName,
          `${r.pilotBatchesCount ?? 0} / ${r.controlBatchesCount ?? 0}`,
          String(r.calendarDays),
          String(r.daysExemptionHolidays),
          String(r.daysExemptionSatSun),
          String(r.totalDaysExemption),
          String(r.workingDayConsider),
          String(r.pilotTrainersCount ?? 0),
          String(r.controlTrainersCount ?? 0),
          String(r.otherTrainersCount ?? 0),
          String(r.expectedObservation),
          String(dblObs),
          String(otherObs),
          String(r.observationDone),
          String(r.laggingBehind),
          `${r.observationPctAchieved}%`,
        ];
      });

      if (detailedPeriod && detailedRows.length > 0) {
        bodyRows.push([
          'Total / Overall',
          `${detailedTotals.pilotBatches} / ${detailedTotals.controlBatches}`,
          String(detailedPeriod.calendarDays),
          String(detailedPeriod.holidayDays),
          String(detailedPeriod.weekendDays),
          String(detailedPeriod.totalDaysExemption),
          String(detailedPeriod.workingDayConsider),
          String(detailedTotals.pilotTrainers),
          String(detailedTotals.controlTrainers),
          String(detailedTotals.otherTrainers),
          String(detailedTotals.expected),
          String(detailedTotals.dblObs),
          String(detailedTotals.otherObs),
          String(detailedTotals.done),
          String(detailedTotals.lagging),
          `${detailedTotals.pct}%`,
        ]);
      }

      autoTable(doc, {
        startY,
        margin: { left: marginX, right: marginX, bottom: 32 },
        head: [[
          'AE Name',
          'Pilot / Ctrl',
          'Calendar Days',
          'Days Exemption for Holidays',
          'Days Exemption for Sat/Sun',
          'Total Days Exemption',
          'Working Day Consider',
          'No. of Pilot Trainers',
          'No. of Control Trainers',
          'No. of Other Trainers',
          'Expected Observation',
          'DBL Observation',
          'Other Observation',
          'Observation Done',
          'Lagging Behind',
          'Observation % Achieved',
        ]],
        body: bodyRows,
        styles: {
          fontSize: 6.2,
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
          fontSize: 5.8,
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        columnStyles: {
          0: { cellWidth: 96 },
          1: { halign: 'center' },
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right' },
          7: { halign: 'right' },
          8: { halign: 'right' },
          9: { halign: 'right' },
          10: { halign: 'right' },
          11: { halign: 'right' },
          12: { halign: 'right' },
          13: { halign: 'right', fontStyle: 'bold' },
          14: { halign: 'right' },
          15: { halign: 'right', fontStyle: 'bold' },
        },
        didParseCell: (hookData) => {
          if (
            detailedRows.length > 0 &&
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

      doc.save(`ae_detailed_report_${dateStamp}.pdf`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to export Detailed Report (${format.toUpperCase()}).`);
    } finally {
      setExportingDetailedFormat(null);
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
          `/api/reports/ae-performance${qs}`,
          `ae_member_performance_${dateStamp}.${format}`
        );
        return;
      }

      // PDF export using jsPDF + autoTable
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const marginX = 32;

      // Header Banner
      doc.setFillColor(15, 118, 110);
      doc.rect(0, 0, pageWidth, 54, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.text('DBL Lens – AE Member Observation Performance', marginX, 24);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const aeLabel =
        user.role === 'AE_MEMBER'
          ? user.email
          : filters.aeMember || 'All AE Members';
      const periodLabel = summary
        ? `${summary.effectiveStartDate} to ${summary.effectiveEndDate}`
        : filters.startDate || filters.endDate
          ? `${filters.startDate || 'Start'} to ${filters.endDate || 'Present'}`
          : 'All Dates';
      doc.text(
        `Anudip Foundation  |  AE Member: ${aeLabel}  |  Period: ${periodLabel}  |  Generated: ${dateStamp}`,
        marginX,
        41
      );

      // Summary KPI Row
      let startY = 70;
      if (summary) {
        const cardGap = 12;
        const cardWidth = (pageWidth - marginX * 2 - cardGap * 2) / 3;
        const cards = [
          {
            label: 'TOTAL OBSERVATION DONE',
            value: String(summary.totalObservationsDone.toLocaleString()),
            sub: `${summary.aeMemberCount} AE member${summary.aeMemberCount === 1 ? '' : 's'}`,
          },
          {
            label: 'TOTAL TARGET',
            value: String(summary.totalTarget.toLocaleString()),
            sub: `Mon/Thu: 2, Tue/Wed/Fri: 1 · ${summary.workingDays}d × ${summary.aeMemberCount} AE`,
          },
          {
            label: '% ACHIEVED AGAINST TARGET',
            value: `${summary.achievedPercentage}%`,
            sub: `Per AE Target: ${summary.perAeTarget}`,
          },
        ];

        cards.forEach((c, idx) => {
          const x = marginX + idx * (cardWidth + cardGap);
          doc.setDrawColor(226, 232, 240);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(x, startY, cardWidth, 52, 6, 6, 'FD');

          doc.setTextColor(100, 116, 139);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.5);
          doc.text(c.label, x + 10, startY + 15);

          doc.setTextColor(15, 23, 42);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(14);
          doc.text(c.value, x + 10, startY + 33);

          doc.setTextColor(100, 116, 139);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.5);
          doc.text(c.sub, x + 10, startY + 45);
        });
        startY += 66;
      }

      autoTable(doc, {
        startY,
        margin: { left: marginX, right: marginX, bottom: 32 },
        head: [[
          'Trainer',
          'Emp Code / Role',
          'State / Center',
          'Batch Tag / Observing AE',
          'Scheduled',
          'Total Class Conduction',
          'Observation Done',
          'Observed By (AE Name)',
          'Observation Date',
        ]],
        body: trainerRows.map((tr) => [
          `${tr.trainerName}\n${tr.trainerEmail}`,
          `${tr.employeeCode || '—'}\n${tr.role || '—'}`,
          `${tr.state || 'Unmapped'}\n${tr.centreCode || '—'}`,
          `${tr.batchCategories && tr.batchCategories.length > 0 ? tr.batchCategories.join(' & ') : '—'}${tr.taggedObservingAes && tr.taggedObservingAes.length > 0 ? `\n${tr.taggedObservingAes.join(', ')}` : ''}`,
          String(tr.scheduledClasses),
          String(tr.conductedClasses),
          String(tr.observationsDone),
          tr.observedBy.length > 0 ? tr.observedBy.join(', ') : '—',
          tr.observationDates.length > 0 ? tr.observationDates.join(', ') : '—',
        ]),
        styles: {
          fontSize: 7.5,
          cellPadding: 4.5,
          textColor: [30, 41, 59],
          lineColor: [226, 232, 240],
          lineWidth: 0.5,
          valign: 'middle',
        },
        headStyles: {
          fillColor: [15, 118, 110],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          fontSize: 7.5,
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        columnStyles: {
          3: { cellWidth: 105 },
          4: { halign: 'right', cellWidth: 50 },
          5: { halign: 'right', cellWidth: 64 },
          6: { halign: 'right', cellWidth: 56, fontStyle: 'bold' },
          7: { cellWidth: 110 },
          8: { halign: 'right', cellWidth: 88 },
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

      doc.save(`ae_member_performance_${dateStamp}.pdf`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setExportingFormat(null);
    }
  };

  const achievedPct = summary?.achievedPercentage ?? 0;
  const progressBarColor =
    achievedPct >= 100
      ? 'bg-emerald-600'
      : achievedPct >= 75
        ? 'bg-teal-700'
        : achievedPct >= 50
          ? 'bg-amber-600'
          : 'bg-rose-600';

  const achievedTextColor =
    achievedPct >= 100
      ? 'text-emerald-700'
      : achievedPct >= 75
        ? 'text-teal-800'
        : achievedPct >= 50
          ? 'text-amber-700'
          : 'text-rose-700';

  return (
    <div className="space-y-5">
      {/* Inline Filter Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-teal-700" />
            <span className="text-xs font-bold text-slate-900 uppercase tracking-wide">
              Performance Filters & Timeline
            </span>
          </div>

          {/* Timeline Quick Presets */}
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
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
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
              AE Member
            </label>
            <select
              value={user.role === 'AE_MEMBER' ? user.email : filters.aeMember}
              disabled={user.role === 'AE_MEMBER'}
              onChange={(e) =>
                onUpdateFilters({
                  ...filters,
                  aeMember: e.target.value,
                })
              }
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-800 disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            >
              {user.role === 'AE_MEMBER' ? (
                <option value={user.email}>
                  {user.name && user.name !== user.email ? `${user.name} (${user.email})` : user.email}
                </option>
              ) : (
                <>
                  <option value="">All AE Members</option>
                  {filterOptions.aeMembers.map((ae) => (
                    <option key={ae.email} value={ae.email}>
                      {ae.name && ae.name !== ae.email ? `${ae.name} (${ae.email})` : ae.email}
                    </option>
                  ))}
                </>
              )}
            </select>
          </div>

          <div className="flex items-center justify-between lg:justify-end gap-2">
            {hasLocalFilterActive && (
              <button
                type="button"
                onClick={() =>
                  onUpdateFilters({
                    ...filters,
                    startDate: '',
                    endDate: '',
                    month: '',
                    year: '',
                    aeMember: '',
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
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

      {/* 3 Dynamic KPI Cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Total Observation Done</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading && !summary ? '—' : (summary?.totalObservationsDone ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500 flex items-center gap-1.5 tabular-nums">
            <UserCheck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>
              {summary
                ? `${summary.aeMemberCount} AE member${summary.aeMemberCount === 1 ? '' : 's'} · ${summary.effectiveStartDate} to ${summary.effectiveEndDate}`
                : 'Calculating active period...'}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Total Target</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading && !summary ? '—' : (summary?.totalTarget ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Target className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 space-y-0.5 text-xs text-slate-500 tabular-nums">
            <div>
              {summary
                ? `${summary.workingDays} working day${summary.workingDays === 1 ? '' : 's'} × ${summary.aeMemberCount} AE${summary.aeMemberCount === 1 ? '' : 's'} (Per AE: ${summary.perAeTarget})`
                : 'Mon/Thu: 2/day · Tue/Wed/Fri: 1/day · Sat/Sun: 0'}
            </div>
            {summary && (
              <div className="text-[11px] text-slate-400">
                Mon/Thu: 2 · Tue/Wed/Fri: 1 · Sat/Sun: 0 (max 20 days/month)
                {summary.cappedExtraDays > 0 ? ` · ${summary.monToFriDays} Mon–Fri days capped to ${summary.workingDays}` : ''}
              </div>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">% Achieved Against Target</div>
              <div className={`mt-2 text-2xl font-bold font-mono tabular-nums ${achievedTextColor}`}>
                {loading && !summary ? '—' : `${achievedPct}%`}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 space-y-2">
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${progressBarColor}`}
                style={{ width: `${Math.min(100, Math.max(0, achievedPct))}%` }}
              />
            </div>
            <div className="text-xs text-slate-500 tabular-nums">
              {summary
                ? `${summary.totalObservationsDone.toLocaleString()} / ${summary.totalTarget.toLocaleString()} observations · Per AE target: ${summary.perAeTarget}`
                : 'Computing achievement...'}
            </div>
          </div>
        </div>
      </section>

      {/* 3 Batch Count Cards (Pilot, Control, Other) */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Pilot Batch</div>
              <div className="mt-2 text-2xl font-bold text-teal-800 font-mono tabular-nums">
                {loading && !summary ? '—' : (summary?.pilotBatchCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500">
            Active pilot batches in filtered scope
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Control Batch</div>
              <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                {loading && !summary ? '—' : (summary?.controlBatchCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Shield className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500">
            Active control batches in filtered scope
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-slate-500">Count of Other Batch</div>
              <div className="mt-2 text-2xl font-bold text-slate-700 font-mono tabular-nums">
                {loading && !summary ? '—' : (summary?.otherBatchCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
              <FolderKanban className="w-5 h-5" />
            </div>
          </div>
          <div className="mt-3 text-xs text-slate-500">
            Other observed or scheduled batches
          </div>
        </div>
      </section>

      {/* Detailed Report (Calendar Days, Exemptions, Working Days, Expected vs Done, Lagging, % Achieved) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Detailed Report</h2>
            <p className="text-xs text-slate-500">
              {detailedPeriod ? (
                <>
                  {detailedPeriod.effectiveStartDate} to {detailedPeriod.effectiveEndDate} · Calendar Days:{' '}
                  <span className="font-mono font-semibold text-slate-700">{detailedPeriod.calendarDays}</span> · Exemption:{' '}
                  <span className="font-mono font-semibold text-slate-700">{detailedPeriod.totalDaysExemption}</span> (
                  {detailedPeriod.weekendDays} Sat/Sun + {detailedPeriod.holidayDays} holiday
                  {detailedPeriod.holidayDays === 1 ? '' : 's'}) · Working Day Consider:{' '}
                  <span className="font-mono font-semibold text-teal-800">{detailedPeriod.workingDayConsider}</span> (Expected:{' '}
                  <span className="font-mono font-semibold text-teal-800">{detailedPeriod.expectedPerAe}</span>/AE)
                  {detailedPeriod.holidaysMatched.length > 0 && (
                    <span className="text-slate-400">
                      {' '}
                      [{detailedPeriod.holidaysMatched.map((h) => `${h.date} ${h.name}`).join(', ')}]
                    </span>
                  )}
                </>
              ) : (
                'Calendar Days, Holidays + Sat/Sun Exemptions, Working Day Consider (Mon/Thu: 2, Tue/Wed/Fri: 1), and Achievement'
              )}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Trainer counts: Pilot Trainers (all in Pilot) · Control Trainers (in Control, excluding Pilot/Other) · Other Trainers (in Other, excluding Pilot/Control)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-xs font-mono text-slate-600 tabular-nums mr-1">
              {detailedRows.length} AE{detailedRows.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              disabled={loading || detailedRows.length === 0 || exportingDetailedFormat !== null}
              onClick={() => handleExportDetailed('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingDetailedFormat === 'xlsx' ? 'Exporting...' : 'Excel'}</span>
            </button>
            <button
              type="button"
              disabled={loading || detailedRows.length === 0 || exportingDetailedFormat !== null}
              onClick={() => handleExportDetailed('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingDetailedFormat === 'csv' ? 'Exporting...' : 'CSV'}</span>
            </button>
            <button
              type="button"
              disabled={loading || detailedRows.length === 0 || exportingDetailedFormat !== null}
              onClick={() => handleExportDetailed('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{exportingDetailedFormat === 'pdf' ? 'Exporting...' : 'PDF'}</span>
            </button>
          </div>
        </div>

        <div className="w-full overflow-auto max-h-[68vh]">
          <table className="w-full min-w-[1520px] border-collapse text-xs text-left">
            <thead className="sticky top-0 z-20 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
              <tr className="align-bottom">
                <th className="sticky left-0 top-0 z-30 bg-slate-50 border-r border-slate-200 min-w-[190px] max-w-[230px] px-3 py-3 text-[11px] leading-snug font-semibold">
                  AE Name
                </th>
                <th className="min-w-[115px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Pilot / Ctrl Batches
                </th>
                <th className="min-w-[80px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Calendar Days
                </th>
                <th className="min-w-[108px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Days Exemption for Holidays
                </th>
                <th className="min-w-[104px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Days Exemption for Sat/Sun
                </th>
                <th className="min-w-[92px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Total Days Exemption
                </th>
                <th className="min-w-[96px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Working Day Consider
                </th>
                <th className="min-w-[92px] px-3 py-3 text-[11px] leading-snug font-semibold text-right bg-teal-50/40 text-teal-900">
                  No. of Pilot Trainers
                </th>
                <th className="min-w-[98px] px-3 py-3 text-[11px] leading-snug font-semibold text-right bg-slate-100/60 text-slate-800">
                  No. of Control Trainers
                </th>
                <th className="min-w-[92px] px-3 py-3 text-[11px] leading-snug font-semibold text-right bg-slate-100/40 text-slate-700">
                  No. of Other Trainers
                </th>
                <th className="min-w-[96px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Expected Observation
                </th>
                <th className="min-w-[90px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  DBL Observation
                </th>
                <th className="min-w-[90px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Other Observation
                </th>
                <th className="min-w-[90px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Observation Done
                </th>
                <th className="min-w-[82px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Lagging Behind
                </th>
                <th className="min-w-[102px] px-3 py-3 text-[11px] leading-snug font-semibold text-right">
                  Observation % Achieved
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={16} className="px-4 py-8 text-center text-slate-500">
                    Loading detailed report...
                  </td>
                </tr>
              ) : detailedRows.length === 0 ? (
                <tr>
                  <td colSpan={16} className="px-4 py-8 text-center text-slate-500">
                    No AE Members found matching the active filters.
                  </td>
                </tr>
              ) : (
                detailedRows.map((row) => {
                  const dblObs =
                    row.dblObservation ?? ((row.pilotObservations ?? 0) + (row.controlObservations ?? 0));
                  const otherObs =
                    row.otherObservation ?? Math.max(0, row.observationDone - dblObs);
                  return (
                    <tr key={row.aeEmail} className="group hover:bg-slate-50">
                      <td className="sticky left-0 z-10 bg-white group-hover:bg-slate-50 border-r border-slate-200 min-w-[190px] max-w-[230px] px-3 py-2.5">
                        <div className="font-semibold text-slate-900 truncate" title={row.aeName}>
                          {row.aeName}
                        </div>
                        {row.aeEmail && row.aeEmail !== row.aeName && (
                          <div className="text-[10px] text-slate-500 truncate" title={row.aeEmail}>
                            {row.aeEmail}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        <span className="text-teal-800 font-semibold">{row.pilotBatchesCount ?? 0}P</span>
                        {' / '}
                        <span className="text-slate-700 font-semibold">{row.controlBatchesCount ?? 0}C</span>
                        {((row.pilotObservations ?? 0) > 0 || (row.controlObservations ?? 0) > 0) && (
                          <div className="text-[10px] text-slate-500">
                            {row.pilotObservations ?? 0}P / {row.controlObservations ?? 0}C obs
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.calendarDays}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.daysExemptionHolidays}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.daysExemptionSatSun}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                        {row.totalDaysExemption}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {row.workingDayConsider}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-teal-800 bg-teal-50/20 whitespace-nowrap">
                        {row.pilotTrainersCount ?? 0}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-800 bg-slate-50/40 whitespace-nowrap">
                        {row.controlTrainersCount ?? 0}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-medium text-slate-700 bg-slate-50/25 whitespace-nowrap">
                        {row.otherTrainersCount ?? 0}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.expectedObservation}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-teal-800 whitespace-nowrap">
                        {dblObs}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-medium text-slate-700 whitespace-nowrap">
                        {otherObs}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-teal-800 whitespace-nowrap">
                        {row.observationDone}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className={row.laggingBehind > 0 ? 'font-semibold text-rose-700' : 'text-emerald-700'}>
                          {row.laggingBehind}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                        <span
                          className={
                            row.observationPctAchieved >= 100
                              ? 'text-emerald-700'
                              : row.observationPctAchieved >= 75
                                ? 'text-teal-800'
                                : row.observationPctAchieved >= 50
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                          }
                        >
                          {row.observationPctAchieved}%
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {!loading && detailedRows.length > 0 && detailedPeriod && (
              <tfoot className="bg-teal-50/80 border-t-2 border-slate-200 font-bold text-slate-900">
                <tr>
                  <td className="sticky left-0 z-10 bg-[#eefaf8] border-r border-slate-200 px-3 py-2.5 text-teal-900 whitespace-nowrap">
                    Total / Overall
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                    {detailedTotals.pilotBatches}P / {detailedTotals.controlBatches}C
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedPeriod.calendarDays}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedPeriod.holidayDays}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedPeriod.weekendDays}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedPeriod.totalDaysExemption}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedPeriod.workingDayConsider}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800 whitespace-nowrap">{detailedTotals.pilotTrainers}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">{detailedTotals.controlTrainers}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">{detailedTotals.otherTrainers}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">{detailedTotals.expected}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800 whitespace-nowrap">{detailedTotals.dblObs}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">{detailedTotals.otherObs}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800 whitespace-nowrap">{detailedTotals.done}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-700 whitespace-nowrap">{detailedTotals.lagging}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-900 whitespace-nowrap">{detailedTotals.pct}%</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Trainer-wise AE Observation Performance Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">AE Member Observation Performance</h2>
            <p className="text-xs text-slate-500">
              Trainer-wise scheduled sessions vs DBL observations done under the active filters (click any row for observation history)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-xs font-mono text-slate-600 tabular-nums mr-1">
              {trainerRows.length} trainers
            </span>
            <button
              type="button"
              disabled={loading || trainerRows.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Exporting...' : 'Excel'}</span>
            </button>
            <button
              type="button"
              disabled={loading || trainerRows.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'csv' ? 'Exporting...' : 'CSV'}</span>
            </button>
            <button
              type="button"
              disabled={loading || trainerRows.length === 0 || exportingFormat !== null}
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'pdf' ? 'Exporting...' : 'PDF'}</span>
            </button>
          </div>
        </div>

        <div className="overflow-auto max-h-[68vh]">
          <table className="w-full text-xs text-left">
            <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-4 py-3 font-semibold">Trainer</th>
                <th className="px-4 py-3 font-semibold">Emp Code / Role</th>
                <th className="px-4 py-3 font-semibold">State / Center</th>
                <th className="px-4 py-3 font-semibold">Batch Tag / Observing AE</th>
                <th className="px-4 py-3 font-semibold text-right">Scheduled</th>
                <th className="px-4 py-3 font-semibold text-right">Total Class Conduction</th>
                <th className="px-4 py-3 font-semibold text-right">Observation Done</th>
                <th className="px-4 py-3 font-semibold">Observed By (AE Name)</th>
                <th className="px-4 py-3 font-semibold text-right">Observation Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    Loading AE Member performance...
                  </td>
                </tr>
              ) : trainerRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                    No trainers found matching the active filters.
                  </td>
                </tr>
              ) : (
                trainerRows.map((tr) => (
                  <tr
                    key={tr.trainerEmail}
                    onClick={() => openTrainerHistory(tr)}
                    className="hover:bg-teal-50/40 cursor-pointer"
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-teal-800">{tr.trainerName}</div>
                      <div className="text-[11px] text-slate-500">{tr.trainerEmail}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div>{tr.employeeCode || '—'}</div>
                      <div className="text-[11px] text-slate-500">{tr.role || '—'}</div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div>{tr.state || 'Unmapped'}</div>
                      <div className="text-[11px] text-slate-500">{tr.centreCode || '—'}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      {tr.batchCategories && tr.batchCategories.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap gap-1">
                            {tr.batchCategories.includes('Pilot') && (
                              <span className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-800 text-[10px] font-semibold">
                                Pilot{tr.pilotBatches && tr.pilotBatches.length > 0 ? ` (${tr.pilotBatches.length})` : ''}
                              </span>
                            )}
                            {tr.batchCategories.includes('Control') && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 text-slate-700 text-[10px] font-semibold">
                                Control{tr.controlBatches && tr.controlBatches.length > 0 ? ` (${tr.controlBatches.length})` : ''}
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
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {tr.scheduledClasses}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {tr.conductedClasses}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums">
                      <span className={tr.observationsDone > 0 ? 'text-teal-800' : 'text-slate-400'}>
                        {tr.observationsDone}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {tr.observedBy.length > 0 ? tr.observedBy.join(', ') : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                      {tr.observationDates.length > 0 ? tr.observationDates.join(', ') : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Trainer Observation History Modal */}
      {selectedTrainer && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-5xl w-full max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {selectedTrainer.trainerName} · Observation History
                </h3>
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
            <div className="px-5 pb-5 pt-0 overflow-auto">
              {loadingHistory ? (
                <div className="py-8 text-center text-xs text-slate-500">Loading observation records...</div>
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
                      <th className="px-3 py-2 font-semibold">Batch Code / Tag</th>
                      <th className="px-3 py-2 font-semibold">Center</th>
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
