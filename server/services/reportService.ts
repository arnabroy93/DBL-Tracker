import ExcelJS from 'exceljs';
import mysql from 'mysql2/promise';
import { getPool } from '../db/pool.ts';
import { type AuthUser } from '../utils/auth.ts';
import { loadAeIdentityContext } from './aeIdentityService.ts';
import {
  type AnalyticsFilters,
  getAeMemberAnalytics,
  getAeMemberPerformanceReport,
  getCentreAndStateAnalytics,
  getObservationMatrix,
  getPilotControlBatchReportRows,
  getSessionMonitoringSummary,
  getTrainerAnalytics,
} from './analyticsService.ts';

export type ReportType =
  | 'ae-member'
  | 'ae-performance'
  | 'ae-detailed-performance'
  | 'trainer'
  | 'observation-matrix'
  | 'centre'
  | 'state'
  | 'monthly'
  | 'session-vs-observation'
  | 'unmatched'
  | 'duplicates'
  | 'raw-detailed'
  | 'pilot-control-batches';

export async function generateReportBuffer(params: {
  reportType: ReportType;
  format: 'xlsx' | 'csv';
  filters: AnalyticsFilters;
  user: AuthUser;
}): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'DBL Lens – Anudip Foundation';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet('Report');

  const pool = getPool();
  const dateStamp = new Date().toISOString().slice(0, 10);
  let filenameBase = `dbl_${params.reportType}_${dateStamp}`;

  if (params.reportType === 'ae-member') {
    const data = await getAeMemberAnalytics(params.filters, params.user);
    sheet.columns = [
      { header: 'AE Member Name', key: 'aeName', width: 26 },
      { header: 'AE Email / ID', key: 'aeEmail', width: 32 },
      { header: 'Employee Code', key: 'employeeCode', width: 16 },
      { header: 'Role', key: 'role', width: 20 },
      { header: 'State', key: 'state', width: 18 },
      { header: 'Centre Code', key: 'centreCode', width: 16 },
      { header: 'Reporting Manager', key: 'reportingManager', width: 24 },
      { header: 'Pilot Batches', key: 'pilotBatchesCount', width: 14 },
      { header: 'Control Batches', key: 'controlBatchesCount', width: 15 },
      { header: 'Total Observations', key: 'totalObservations', width: 18 },
      { header: 'Pilot Observations', key: 'pilotObservations', width: 18 },
      { header: 'Control Observations', key: 'controlObservations', width: 18 },
      { header: 'DBL Observation', key: 'dblObservations', width: 18 },
      { header: 'Other Observation', key: 'otherObservations', width: 20 },
      { header: 'Unique Trainers Observed', key: 'uniqueTrainersObserved', width: 22 },
      { header: 'Unique Batches Observed', key: 'uniqueBatchesObserved', width: 22 },
      { header: 'Matched Observations', key: 'matchedObservations', width: 20 },
      { header: 'Unmatched Observations', key: 'unmatchedObservations', width: 20 },
      { header: 'Avg Achieved %', key: 'avgAchievedPct', width: 16 },
      { header: 'Latest Observation Date', key: 'latestObservationDate', width: 20 },
    ];
    for (const row of data) sheet.addRow(row);
  } else if (params.reportType === 'ae-performance') {
    const perf = await getAeMemberPerformanceReport(params.filters, params.user);
    sheet.name = 'Trainer Performance';
    sheet.columns = [
      { header: 'Trainer Name', key: 'trainerName', width: 26 },
      { header: 'Trainer Email', key: 'trainerEmail', width: 32 },
      { header: 'Emp Code', key: 'employeeCode', width: 16 },
      { header: 'Role', key: 'role', width: 20 },
      { header: 'State', key: 'state', width: 18 },
      { header: 'Center', key: 'centreCode', width: 16 },
      { header: 'Batch Tag (Pilot/Control)', key: 'batchCategories', width: 22 },
      { header: 'Pilot Batches', key: 'pilotBatches', width: 24 },
      { header: 'Control Batches', key: 'controlBatches', width: 24 },
      { header: 'Tagged Observing AE (AE Name)', key: 'taggedObservingAes', width: 28 },
      { header: 'Scheduled', key: 'scheduledClasses', width: 14 },
      { header: 'Total Class Conduction', key: 'conductedClasses', width: 22 },
      { header: 'Observation Done', key: 'observationsDone', width: 18 },
      { header: 'Observed By (AE Name)', key: 'observedBy', width: 32 },
      { header: 'Observation Date', key: 'observationDates', width: 28 },
    ];
    for (const row of perf.trainerRows) {
      sheet.addRow({
        trainerName: row.trainerName,
        trainerEmail: row.trainerEmail,
        employeeCode: row.employeeCode || '',
        role: row.role || '',
        state: row.state || 'Unmapped',
        centreCode: row.centreCode || '',
        batchCategories: row.batchCategories.length > 0 ? row.batchCategories.join(', ') : '',
        pilotBatches: row.pilotBatches.length > 0 ? row.pilotBatches.join(', ') : '',
        controlBatches: row.controlBatches.length > 0 ? row.controlBatches.join(', ') : '',
        taggedObservingAes: row.taggedObservingAes.length > 0 ? row.taggedObservingAes.join(', ') : '',
        scheduledClasses: row.scheduledClasses,
        conductedClasses: row.conductedClasses,
        observationsDone: row.observationsDone,
        observedBy: row.observedBy.length > 0 ? row.observedBy.join(', ') : '',
        observationDates: row.observationDates.length > 0 ? row.observationDates.join(', ') : '',
      });
    }

    if (params.format === 'xlsx') {
      const summarySheet = workbook.addWorksheet('Target Summary');
      summarySheet.columns = [
        { header: 'Metric', key: 'metric', width: 34 },
        { header: 'Value', key: 'value', width: 32 },
      ];
      summarySheet.addRows([
        { metric: 'Total Observation Done', value: perf.summary.totalObservationsDone },
        { metric: 'Total Target', value: perf.summary.totalTarget },
        { metric: '% Achieved Against Target', value: `${perf.summary.achievedPercentage}%` },
        { metric: 'Per AE Target (Mon/Thu: 2, Tue/Wed/Fri: 1)', value: perf.summary.perAeTarget },
        { metric: 'AE Member Count', value: perf.summary.aeMemberCount },
        { metric: 'Working Days (Mon–Fri, max 20/month)', value: perf.summary.workingDays },
        { metric: 'Effective Start Date', value: perf.summary.effectiveStartDate },
        { metric: 'Effective End Date', value: perf.summary.effectiveEndDate },
        { metric: 'AE Member Filter', value: params.filters.aeMember || 'All AE Members' },
      ]);
      const sumHeader = summarySheet.getRow(1);
      sumHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sumHeader.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0F766E' },
      };
    }
    filenameBase = `ae_member_performance_${dateStamp}`;
  } else if (params.reportType === 'ae-detailed-performance') {
    const perf = await getAeMemberPerformanceReport(params.filters, params.user);
    sheet.name = 'AE Detailed Report';
    sheet.columns = [
      { header: 'AE Name', key: 'aeName', width: 28 },
      { header: 'AE Email / ID', key: 'aeEmail', width: 32 },
      { header: 'Pilot Batches', key: 'pilotBatchesCount', width: 14 },
      { header: 'Control Batches', key: 'controlBatchesCount', width: 15 },
      { header: 'Pilot Obs', key: 'pilotObservations', width: 12 },
      { header: 'Control Obs', key: 'controlObservations', width: 12 },
      { header: 'Calendar Days', key: 'calendarDays', width: 16 },
      { header: 'Days Exemption for Holidays', key: 'daysExemptionHolidays', width: 26 },
      { header: 'Days Exemption for Sat/Sun', key: 'daysExemptionSatSun', width: 26 },
      { header: 'Total Days Exemption', key: 'totalDaysExemption', width: 22 },
      { header: 'Working Day Consider', key: 'workingDayConsider', width: 22 },
      { header: 'No. of Pilot Trainers', key: 'pilotTrainersCount', width: 20 },
      { header: 'No. of Control Trainers', key: 'controlTrainersCount', width: 22 },
      { header: 'No. of Other Trainers', key: 'otherTrainersCount', width: 20 },
      { header: 'Expected Observation', key: 'expectedObservation', width: 22 },
      { header: 'DBL Observation', key: 'dblObservation', width: 18 },
      { header: 'Other Observation', key: 'otherObservation', width: 20 },
      { header: 'Observation Done', key: 'observationDone', width: 18 },
      { header: 'Lagging Behind', key: 'laggingBehind', width: 16 },
      { header: 'Observation % Achieved', key: 'observationPctAchieved', width: 22 },
    ];
    let totalPilotTrainers = 0;
    let totalControlTrainers = 0;
    let totalOtherTrainers = 0;
    let totalExpected = 0;
    let totalDblObs = 0;
    let totalOtherObs = 0;
    let totalDone = 0;
    let totalPilotBatches = 0;
    let totalControlBatches = 0;
    let totalPilotObs = 0;
    let totalControlObs = 0;
    for (const row of perf.detailedRows) {
      totalPilotTrainers += row.pilotTrainersCount ?? 0;
      totalControlTrainers += row.controlTrainersCount ?? 0;
      totalOtherTrainers += row.otherTrainersCount ?? 0;
      totalExpected += row.expectedObservation;
      totalDblObs += row.dblObservation;
      totalOtherObs += row.otherObservation;
      totalDone += row.observationDone;
      totalPilotBatches += row.pilotBatchesCount;
      totalControlBatches += row.controlBatchesCount;
      totalPilotObs += row.pilotObservations;
      totalControlObs += row.controlObservations;
      sheet.addRow({
        aeName: row.aeName,
        aeEmail: row.aeEmail,
        pilotBatchesCount: row.pilotBatchesCount,
        controlBatchesCount: row.controlBatchesCount,
        pilotObservations: row.pilotObservations,
        controlObservations: row.controlObservations,
        calendarDays: row.calendarDays,
        daysExemptionHolidays: row.daysExemptionHolidays,
        daysExemptionSatSun: row.daysExemptionSatSun,
        totalDaysExemption: row.totalDaysExemption,
        workingDayConsider: row.workingDayConsider,
        pilotTrainersCount: row.pilotTrainersCount ?? 0,
        controlTrainersCount: row.controlTrainersCount ?? 0,
        otherTrainersCount: row.otherTrainersCount ?? 0,
        expectedObservation: row.expectedObservation,
        dblObservation: row.dblObservation,
        otherObservation: row.otherObservation,
        observationDone: row.observationDone,
        laggingBehind: row.laggingBehind,
        observationPctAchieved: `${row.observationPctAchieved}%`,
      });
    }
    const totalLagging = Math.max(0, totalExpected - totalDone);
    const totalPct = totalExpected > 0 ? Number(((totalDone / totalExpected) * 100).toFixed(1)) : 0;
    const totalRow = sheet.addRow({
      aeName: 'Total / Overall',
      aeEmail: '',
      pilotBatchesCount: totalPilotBatches,
      controlBatchesCount: totalControlBatches,
      pilotObservations: totalPilotObs,
      controlObservations: totalControlObs,
      calendarDays: perf.detailedPeriod.calendarDays,
      daysExemptionHolidays: perf.detailedPeriod.holidayDays,
      daysExemptionSatSun: perf.detailedPeriod.weekendDays,
      totalDaysExemption: perf.detailedPeriod.totalDaysExemption,
      workingDayConsider: perf.detailedPeriod.workingDayConsider,
      pilotTrainersCount: totalPilotTrainers,
      controlTrainersCount: totalControlTrainers,
      otherTrainersCount: totalOtherTrainers,
      expectedObservation: totalExpected,
      dblObservation: totalDblObs,
      otherObservation: totalOtherObs,
      observationDone: totalDone,
      laggingBehind: totalLagging,
      observationPctAchieved: `${totalPct}%`,
    });
    totalRow.font = { bold: true };

    if (params.format === 'xlsx') {
      const metaSheet = workbook.addWorksheet('Exemption Breakdown');
      metaSheet.columns = [
        { header: 'Item', key: 'item', width: 36 },
        { header: 'Details', key: 'details', width: 42 },
      ];
      metaSheet.addRows([
        { item: 'Effective Date Range', details: `${perf.detailedPeriod.effectiveStartDate} to ${perf.detailedPeriod.effectiveEndDate}` },
        { item: 'Calendar Days', details: perf.detailedPeriod.calendarDays },
        { item: 'Weekend Days Excluded (Sat & Sun)', details: perf.detailedPeriod.weekendDays },
        { item: 'Weekday Holidays Excluded', details: perf.detailedPeriod.holidayDays },
        { item: 'Total Days Exemption', details: perf.detailedPeriod.totalDaysExemption },
        { item: 'Working Day Consider', details: perf.detailedPeriod.workingDayConsider },
        { item: 'Expected Observation per AE (Mon/Thu: 2, Tue/Wed/Fri: 1)', details: perf.detailedPeriod.expectedPerAe },
        {
          item: 'Holidays in Range',
          details:
            perf.detailedPeriod.holidaysMatched.length > 0
              ? perf.detailedPeriod.holidaysMatched.map((h) => `${h.date} (${h.name})`).join('; ')
              : 'None',
        },
      ]);
      const metaHeader = metaSheet.getRow(1);
      metaHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      metaHeader.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0F766E' },
      };
    }
    filenameBase = `ae_detailed_report_${dateStamp}`;
  } else if (params.reportType === 'trainer') {
    const data = await getTrainerAnalytics(params.filters, params.user);
    sheet.columns = [
      { header: 'Trainer Name', key: 'trainerName', width: 28 },
      { header: 'Emp Code', key: 'employeeCode', width: 16 },
      { header: 'Pilot Faculty Status', key: 'pilotBatchStatus', width: 20 },
      { header: 'Pilot Faculty Scheduled', key: 'pilotBatchScheduled', width: 20 },
      { header: 'Pilot Faculty Conducted', key: 'pilotBatchConducted', width: 20 },
      { header: 'Pilot Faculty Observation', key: 'pilotBatchObservations', width: 22 },
      { header: 'Pilot Faculty Observed By (AE Name)', key: 'pilotBatchObservedBy', width: 28 },
      { header: 'Control Faculty Status', key: 'controlBatchStatus', width: 20 },
      { header: 'Control Faculty Scheduled', key: 'controlBatchScheduled', width: 22 },
      { header: 'Control Faculty Conducted', key: 'controlBatchConducted', width: 22 },
      { header: 'Control Faculty Observation', key: 'controlBatchObservations', width: 24 },
      { header: 'Control Faculty Observed By (AE Name)', key: 'controlBatchObservedBy', width: 28 },
      { header: 'Other Faculty Status', key: 'otherBatchStatus', width: 20 },
      { header: 'Other Faculty Scheduled', key: 'otherBatchScheduled', width: 20 },
      { header: 'Other Faculty Conducted', key: 'otherBatchConducted', width: 20 },
      { header: 'Other Faculty Observation', key: 'otherBatchObservations', width: 22 },
      { header: 'Other Faculty Observed By (AE Name)', key: 'otherBatchObservedBy', width: 28 },
    ];
    let totPilotSched = 0;
    let totPilotCond = 0;
    let totPilotObs = 0;
    let totCtrlSched = 0;
    let totCtrlCond = 0;
    let totCtrlObs = 0;
    let totOtherSched = 0;
    let totOtherCond = 0;
    let totOtherObs = 0;
    for (const row of data) {
      totPilotSched += row.pilotBatchScheduled;
      totPilotCond += row.pilotBatchConducted;
      totPilotObs += row.pilotBatchObservations;
      totCtrlSched += row.controlBatchScheduled;
      totCtrlCond += row.controlBatchConducted;
      totCtrlObs += row.controlBatchObservations;
      totOtherSched += row.otherBatchScheduled;
      totOtherCond += row.otherBatchConducted;
      totOtherObs += row.otherBatchObservations;
      sheet.addRow({
        trainerName: row.trainerName,
        employeeCode: row.employeeCode || '',
        pilotBatchStatus: row.pilotBatchStatus.join(', '),
        pilotBatchScheduled: row.pilotBatchScheduled,
        pilotBatchConducted: row.pilotBatchConducted,
        pilotBatchObservations: row.pilotBatchObservations,
        pilotBatchObservedBy: row.pilotBatchObservedBy.join(', '),
        controlBatchStatus: row.controlBatchStatus.join(', '),
        controlBatchScheduled: row.controlBatchScheduled,
        controlBatchConducted: row.controlBatchConducted,
        controlBatchObservations: row.controlBatchObservations,
        controlBatchObservedBy: row.controlBatchObservedBy.join(', '),
        otherBatchStatus: row.otherBatchStatus.join(', '),
        otherBatchScheduled: row.otherBatchScheduled,
        otherBatchConducted: row.otherBatchConducted,
        otherBatchObservations: row.otherBatchObservations,
        otherBatchObservedBy: row.otherBatchObservedBy.join(', '),
      });
    }
    const totalRow = sheet.addRow({
      trainerName: 'Total / Overall',
      employeeCode: '',
      pilotBatchStatus: '',
      pilotBatchScheduled: totPilotSched,
      pilotBatchConducted: totPilotCond,
      pilotBatchObservations: totPilotObs,
      pilotBatchObservedBy: '',
      controlBatchStatus: '',
      controlBatchScheduled: totCtrlSched,
      controlBatchConducted: totCtrlCond,
      controlBatchObservations: totCtrlObs,
      controlBatchObservedBy: '',
      otherBatchStatus: '',
      otherBatchScheduled: totOtherSched,
      otherBatchConducted: totOtherCond,
      otherBatchObservations: totOtherObs,
      otherBatchObservedBy: '',
    });
    totalRow.font = { bold: true };
    filenameBase = `trainer_observation_report_${dateStamp}`;
  } else if (params.reportType === 'observation-matrix') {
    const matrix = await getObservationMatrix(params.filters, params.user);
    const headers = ['AE Member (AE Name)', ...matrix.trainers.map((t) => `${t.name} (${t.email})`), 'Row Total'];
    sheet.addRow(headers);
    for (const ae of matrix.aeMembers) {
      const label = ae.name && ae.name !== ae.email ? `${ae.name} (${ae.email})` : ae.name || ae.email;
      const rowValues: Array<string | number> = [label];
      for (const tr of matrix.trainers) {
        rowValues.push(matrix.cells[ae.email]?.[tr.email] || 0);
      }
      rowValues.push(ae.total);
      sheet.addRow(rowValues);
    }
    const footerRow: Array<string | number> = ['Column Total'];
    for (const tr of matrix.trainers) {
      footerRow.push(tr.total);
    }
    footerRow.push(matrix.grandTotal);
    sheet.addRow(footerRow);
    filenameBase = `ae_member_vs_trainer_matrix_${dateStamp}`;
  } else if (params.reportType === 'centre' || params.reportType === 'state') {
    const { centres, states } = await getCentreAndStateAnalytics(params.filters, params.user);
    if (params.reportType === 'centre') {
      sheet.columns = [
        { header: 'Centre Code', key: 'centreCode', width: 18 },
        { header: 'State', key: 'state', width: 20 },
        { header: 'Total AE Members', key: 'totalAeMembers', width: 18 },
        { header: 'Total Trainers', key: 'totalTrainers', width: 16 },
        { header: 'Pilot Batches', key: 'pilotBatchesCount', width: 14 },
        { header: 'Control Batches', key: 'controlBatchesCount', width: 15 },
        { header: 'Total Scheduled Classes', key: 'totalScheduledClasses', width: 22 },
        { header: 'Total DBL Observations', key: 'totalObservations', width: 22 },
        { header: 'Unique Trainers Observed', key: 'uniqueTrainersObserved', width: 22 },
        { header: 'Unique Classes Observed', key: 'uniqueClassesObserved', width: 22 },
        { header: 'Observation Coverage %', key: 'observationCoveragePercentage', width: 22 },
      ];
      for (const c of centres) sheet.addRow(c);
    } else {
      sheet.columns = [
        { header: 'State', key: 'state', width: 22 },
        { header: 'Centres Count', key: 'centresCount', width: 16 },
        { header: 'Total AE Members', key: 'totalAeMembers', width: 18 },
        { header: 'Total Trainers', key: 'totalTrainers', width: 16 },
        { header: 'Pilot Batches', key: 'pilotBatchesCount', width: 14 },
        { header: 'Control Batches', key: 'controlBatchesCount', width: 15 },
        { header: 'Total Scheduled Classes', key: 'totalScheduledClasses', width: 22 },
        { header: 'Total DBL Observations', key: 'totalObservations', width: 22 },
        { header: 'Unique Trainers Observed', key: 'uniqueTrainersObserved', width: 22 },
        { header: 'Unique Classes Observed', key: 'uniqueClassesObserved', width: 22 },
        { header: 'Observation Coverage %', key: 'observationCoveragePercentage', width: 22 },
      ];
      for (const s of states) sheet.addRow(s);
    }
  } else if (params.reportType === 'monthly') {
    const aeCtx = await loadAeIdentityContext(pool);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         DATE_FORMAT(o.observation_date, '%Y-%m') AS month_key,
         COUNT(*) AS total_observations,
         SUM(CASE WHEN m.matching_status IN ('Matched – Confirmed', 'Matched – Partial') THEN 1 ELSE 0 END) AS matched_observations,
         COUNT(DISTINCT o.normalized_observer_email) AS active_ae_members,
         COUNT(DISTINCT o.normalized_trainer_email) AS unique_trainers_observed,
         ROUND(AVG(o.total_achieved_percentage), 2) AS avg_achieved_pct
       FROM dbl_observations o
       LEFT JOIN observation_session_matches m ON m.observation_id = o.id
       WHERE o.is_active = 1 AND o.observation_date IS NOT NULL
       GROUP BY DATE_FORMAT(o.observation_date, '%Y-%m')
       ORDER BY month_key ASC`
    );
    const [batchMonthRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         DATE_FORMAT(o.observation_date, '%Y-%m') AS month_key,
         o.normalized_batch_code AS batch_code,
         o.normalized_centre_code AS centre_code,
         COUNT(*) AS obs_count
       FROM dbl_observations o
       WHERE o.is_active = 1 AND o.observation_date IS NOT NULL AND o.normalized_batch_code IS NOT NULL
       GROUP BY DATE_FORMAT(o.observation_date, '%Y-%m'), o.normalized_batch_code, o.normalized_centre_code`
    );
    const monthlyTagCounts = new Map<string, { pilot: number; control: number }>();
    for (const b of batchMonthRows) {
      const mk = String(b.month_key);
      const tag = aeCtx.getBatchTag(
        b.batch_code ? String(b.batch_code) : null,
        b.centre_code ? String(b.centre_code) : null
      );
      if (!tag) continue;
      if (!monthlyTagCounts.has(mk)) monthlyTagCounts.set(mk, { pilot: 0, control: 0 });
      const bucket = monthlyTagCounts.get(mk)!;
      const cnt = Number(b.obs_count || 0);
      if (tag.isPilot) bucket.pilot += cnt;
      if (tag.isControl) bucket.control += cnt;
    }

    sheet.columns = [
      { header: 'Month', key: 'month_key', width: 14 },
      { header: 'Total Observations', key: 'total_observations', width: 18 },
      { header: 'Pilot Observations', key: 'pilot_observations', width: 18 },
      { header: 'Control Observations', key: 'control_observations', width: 18 },
      { header: 'Matched Observations', key: 'matched_observations', width: 20 },
      { header: 'Active AE Members', key: 'active_ae_members', width: 18 },
      { header: 'Unique Trainers Observed', key: 'unique_trainers_observed', width: 22 },
      { header: 'Avg Total Achieved %', key: 'avg_achieved_pct', width: 20 },
    ];
    for (const r of rows) {
      const mk = String(r.month_key);
      const counts = monthlyTagCounts.get(mk);
      sheet.addRow({
        ...r,
        pilot_observations: counts?.pilot ?? 0,
        control_observations: counts?.control ?? 0,
      });
    }
  } else if (params.reportType === 'session-vs-observation') {
    const sess = await getSessionMonitoringSummary(params.filters, 1, 5000);
    sheet.columns = [
      { header: 'Slot Date', key: 'slot_date', width: 14 },
      { header: 'Trainer Name', key: 'trainer_name', width: 24 },
      { header: 'Trainer Email', key: 'trainer_email', width: 30 },
      { header: 'Batch Code', key: 'batch_code', width: 20 },
      { header: 'Batch Type (Pilot/Control)', key: 'batch_category', width: 22 },
      { header: 'AE Name (Observing AE)', key: 'observing_ae_name', width: 26 },
      { header: 'Centre Code', key: 'centre_code', width: 16 },
      { header: 'Program Name', key: 'program_name', width: 26 },
      { header: 'Batch Status', key: 'batch_status', width: 16 },
      { header: 'Actual Status', key: 'actual_status', width: 16 },
      { header: 'Linked Observations', key: 'observation_count', width: 18 },
      { header: 'Matching Status(es)', key: 'matching_statuses', width: 28 },
    ];
    for (const r of sess.rows) sheet.addRow(r);
  } else if (params.reportType === 'pilot-control-batches') {
    const rows = await getPilotControlBatchReportRows(params.filters, params.user);
    sheet.name = 'Pilot & Control Batches';
    sheet.columns = [
      { header: 'Batch Type', key: 'batchType', width: 14 },
      { header: 'Centre Code', key: 'centreCode', width: 18 },
      { header: 'Batch Code', key: 'batchCode', width: 22 },
      { header: 'AE Name (Observing AE)', key: 'aeName', width: 28 },
      { header: 'AE Email', key: 'aeEmail', width: 30 },
      { header: 'Scheduled Classes', key: 'scheduledClasses', width: 18 },
      { header: 'Conducted Classes', key: 'conductedClasses', width: 18 },
      { header: 'Observations Done', key: 'observationsDone', width: 18 },
      { header: 'Avg Score %', key: 'avgScorePct', width: 14 },
      { header: 'Uploaded At', key: 'createdAt', width: 20 },
    ];
    for (const r of rows) sheet.addRow(r);
    filenameBase = `pilot_control_batches_ae_tagging_${dateStamp}`;
  } else if (params.reportType === 'unmatched') {
    const aeCtx = await loadAeIdentityContext(pool);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         o.id, o.observation_reference, DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date,
         COALESCE(NULLIF(o.normalized_observer_email, ''), o.observer_email) AS observer_email,
         o.trainer_email, o.batch_code, o.normalized_batch_code, o.centre_code, o.normalized_centre_code,
         o.module_name,
         COALESCE(m.matching_status, 'Requires Manual Verification') AS matching_status,
         m.notes
       FROM dbl_observations o
       LEFT JOIN observation_session_matches m ON m.observation_id = o.id
       WHERE o.is_active = 1
         AND COALESCE(m.matching_status, 'Requires Manual Verification') NOT IN ('Matched – Confirmed', 'Matched – Partial')
       ORDER BY o.observation_date DESC`
    );
    sheet.columns = [
      { header: 'Observation ID', key: 'id', width: 14 },
      { header: 'Reference', key: 'observation_reference', width: 22 },
      { header: 'Observation Date', key: 'observation_date', width: 16 },
      { header: 'AE Name', key: 'ae_name', width: 26 },
      { header: 'AE Observer Email', key: 'observer_email', width: 30 },
      { header: 'Trainer Email', key: 'trainer_email', width: 30 },
      { header: 'CMIS Batch Code', key: 'batch_code', width: 20 },
      { header: 'Batch Type (Pilot/Control)', key: 'batch_category', width: 22 },
      { header: 'Observing AE (AE Name)', key: 'observing_ae_name', width: 26 },
      { header: 'Centre Code', key: 'centre_code', width: 16 },
      { header: 'Module Name', key: 'module_name', width: 24 },
      { header: 'Matching Status', key: 'matching_status', width: 26 },
      { header: 'Notes', key: 'notes', width: 36 },
    ];
    for (const r of rows) {
      const tag = aeCtx.getBatchTag(
        r.normalized_batch_code ? String(r.normalized_batch_code) : r.batch_code ? String(r.batch_code) : null,
        r.normalized_centre_code ? String(r.normalized_centre_code) : r.centre_code ? String(r.centre_code) : null
      );
      sheet.addRow({
        ...r,
        ae_name: aeCtx.getAeDisplayName(r.observer_email ? String(r.observer_email) : null),
        batch_category: tag ? tag.batchCategory : '',
        observing_ae_name: tag && tag.aeNames.length > 0 ? tag.aeNames.join(', ') : '',
      });
    }
  } else if (params.reportType === 'duplicates') {
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         r.id AS raw_row_id, h.original_filename, h.dataset_type, r.excel_row_number,
         r.row_fingerprint, r.rejection_reason, DATE_FORMAT(r.created_at, '%Y-%m-%d %H:%i:%s') AS detected_at
       FROM raw_imported_rows r
       INNER JOIN file_upload_history h ON h.id = r.upload_id
       WHERE r.ingestion_status = 'DUPLICATE'
       ORDER BY r.id DESC
       LIMIT 5000`
    );
    sheet.columns = [
      { header: 'Raw Row ID', key: 'raw_row_id', width: 14 },
      { header: 'Source File', key: 'original_filename', width: 30 },
      { header: 'Dataset Type', key: 'dataset_type', width: 20 },
      { header: 'Excel Row #', key: 'excel_row_number', width: 14 },
      { header: 'Fingerprint', key: 'row_fingerprint', width: 32 },
      { header: 'Reason', key: 'rejection_reason', width: 40 },
      { header: 'Detected At', key: 'detected_at', width: 20 },
    ];
    for (const r of rows) sheet.addRow(r);
  } else {
    // raw-detailed
    const aeCtx = await loadAeIdentityContext(pool);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT
         o.id, o.observation_reference, DATE_FORMAT(o.observation_date, '%Y-%m-%d') AS observation_date,
         COALESCE(o.normalized_observer_email, o.observer_email, '') AS observer_email,
         COALESCE(o.normalized_observer_email, o.observer_email, '') AS ae_manager,
         o.trainer_email, COALESCE(tr.name, '') AS trainer_name,
         o.batch_code, o.normalized_batch_code, o.centre_code, o.normalized_centre_code,
         o.module_name, o.observation_type,
         o.total_achieved, o.total_achieved_percentage, o.facilitation_skills_percentage,
         o.independent_learning_percentage, o.discovery_learning_percentage,
         o.validation_application_percentage, o.subject_matter_expertise_percentage,
         o.interaction_percentage, COALESCE(m.matching_status, 'Requires Manual Verification') AS matching_status
       FROM dbl_observations o
       LEFT JOIN observation_session_matches m ON m.observation_id = o.id
       LEFT JOIN ae_members ae ON ae.id = COALESCE(m.ae_member_id, o.observer_ae_member_id)
       LEFT JOIN trainers tr ON tr.id = COALESCE(m.trainer_id, o.trainer_id)
       WHERE o.is_active = 1
       ORDER BY o.observation_date DESC, o.id DESC
       LIMIT 10000`
    );
    sheet.columns = [
      { header: 'ID', key: 'id', width: 10 },
      { header: 'Reference', key: 'observation_reference', width: 22 },
      { header: 'Observation Date', key: 'observation_date', width: 16 },
      { header: 'AE Name', key: 'ae_name', width: 26 },
      { header: 'Observer Email', key: 'observer_email', width: 28 },
      { header: 'AE Manager', key: 'ae_manager', width: 24 },
      { header: 'Trainer Email', key: 'trainer_email', width: 28 },
      { header: 'Trainer Name', key: 'trainer_name', width: 24 },
      { header: 'CMIS Batch Code', key: 'batch_code', width: 20 },
      { header: 'Batch Type (Pilot/Control)', key: 'batch_category', width: 22 },
      { header: 'Observing AE (AE Name)', key: 'observing_ae_name', width: 26 },
      { header: 'Centre Code', key: 'centre_code', width: 16 },
      { header: 'Module Name', key: 'module_name', width: 24 },
      { header: 'Observation Type', key: 'observation_type', width: 20 },
      { header: 'Total Achieved', key: 'total_achieved', width: 14 },
      { header: 'Total Achieved %', key: 'total_achieved_percentage', width: 16 },
      { header: 'Facilitation Skills %', key: 'facilitation_skills_percentage', width: 18 },
      { header: 'Independent Learning %', key: 'independent_learning_percentage', width: 20 },
      { header: 'Discovery Learning %', key: 'discovery_learning_percentage', width: 20 },
      { header: 'Validation & Transfer %', key: 'validation_application_percentage', width: 22 },
      { header: 'SME %', key: 'subject_matter_expertise_percentage', width: 14 },
      { header: 'Student Interaction %', key: 'interaction_percentage', width: 20 },
      { header: 'Matching Status', key: 'matching_status', width: 24 },
    ];
    for (const r of rows) {
      const tag = aeCtx.getBatchTag(
        r.normalized_batch_code ? String(r.normalized_batch_code) : r.batch_code ? String(r.batch_code) : null,
        r.normalized_centre_code ? String(r.normalized_centre_code) : r.centre_code ? String(r.centre_code) : null
      );
      const aeName = aeCtx.getAeDisplayName(r.observer_email ? String(r.observer_email) : null);
      sheet.addRow({
        ...r,
        ae_name: aeName,
        ae_manager: aeName || r.ae_manager,
        batch_category: tag ? tag.batchCategory : '',
        observing_ae_name: tag && tag.aeNames.length > 0 ? tag.aeNames.join(', ') : '',
      });
    }
  }

  // Style header row cleanly for Excel
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F766E' },
  };

  if (params.format === 'csv') {
    const csvBuffer = await workbook.csv.writeBuffer();
    return {
      buffer: Buffer.from(csvBuffer),
      filename: `${filenameBase}.csv`,
      contentType: 'text/csv; charset=utf-8',
    };
  }

  const xlsxBuffer = await workbook.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(xlsxBuffer),
    filename: `${filenameBase}.xlsx`,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}
