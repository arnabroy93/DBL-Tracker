import React, { useEffect, useState } from 'react';
import {
  Plus,
  CheckCircle2,
  XCircle,
  Download,
  FileSpreadsheet,
  RotateCcw,
  Trash2,
  ClipboardCheck,
  Mail,
  Link2,
  AlertCircle,
  AlertTriangle,
} from 'lucide-react';
import {
  AeDailyTaskRow,
  AeTaskStatus,
  AeTaskType,
  AuthUser,
  TaskBatchType,
} from '../types/index.ts';
import { apiFetch, downloadAuthenticatedFile } from '../lib/api.ts';
import { formatDisplayDate, parseTimingRange } from '../lib/taskMailFormatter.ts';
import {
  validateClockRange,
  WORKING_HOURS_LABEL,
} from '../lib/taskTiming.ts';
import { TaskMailModal } from '../components/TaskMailModal.tsx';

const TASK_TYPE_OPTIONS: AeTaskType[] = [
  'Observation',
  'Backup Observation',
  'Meeting',
  'Training',
  'Interview',
  'Other Activity',
];

const BATCH_TYPE_OPTIONS: TaskBatchType[] = ['Pilot', 'Control', 'Other'];
const NON_INTERVIEW_TASK_STATUS_OPTIONS: AeTaskStatus[] = [
  'Pending',
  'Completed',
  'Rescheduled By Trainer',
  'Cancel by AE',
];
const INTERVIEW_TASK_STATUS_OPTIONS: AeTaskStatus[] = [
  'Pending',
  'Completed',
  'Cancel by AE',
  'Cancel by HR',
];
const ALL_TASK_STATUS_OPTIONS: AeTaskStatus[] = [
  'Pending',
  'Completed',
  'Rescheduled By Trainer',
  'Cancel by AE',
  'Cancel by HR',
];

function getStatusOptionsForTaskType(taskType: AeTaskType): AeTaskStatus[] {
  return taskType === 'Interview'
    ? INTERVIEW_TASK_STATUS_OPTIONS
    : NON_INTERVIEW_TASK_STATUS_OPTIONS;
}

function getTaskStatusBadgeClass(status: AeTaskStatus | string): string {
  if (status === 'Completed') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (status === 'Rescheduled By Trainer') return 'bg-purple-50 text-purple-800 border-purple-200';
  if (status === 'Cancel by AE') return 'bg-red-50 text-red-800 border-red-200';
  if (status === 'Cancel by HR') return 'bg-rose-50 text-rose-800 border-rose-200';
  return 'bg-amber-50 text-amber-800 border-amber-200';
}

function sortSubmittedTaskRows(rows: AeDailyTaskRow[]): AeDailyTaskRow[] {
  return [...rows].sort((a, b) => {
    const dateCmp = b.task_date.localeCompare(a.task_date);
    if (dateCmp !== 0) return dateCmp;
    const tA = a.task_type === 'Other Activity' ? null : a.timing;
    const tB = b.task_type === 'Other Activity' ? null : b.timing;
    const rA = parseTimingRange(tA);
    const rB = parseTimingRange(tB);
    if (rA.startMinutes !== rB.startMinutes) {
      return rA.startMinutes - rB.startMinutes;
    }
    if (rA.endMinutes !== rB.endMinutes) {
      return rA.endMinutes - rB.endMinutes;
    }
    const groupA =
      a.task_type === 'Backup Observation' && a.linked_observation_id
        ? a.linked_observation_id
        : a.id;
    const groupB =
      b.task_type === 'Backup Observation' && b.linked_observation_id
        ? b.linked_observation_id
        : b.id;
    if (groupA !== groupB) {
      return groupA - groupB;
    }
    const backupRankA = a.task_type === 'Backup Observation' ? 1 : 0;
    const backupRankB = b.task_type === 'Backup Observation' ? 1 : 0;
    if (backupRankA !== backupRankB) {
      return backupRankA - backupRankB;
    }
    return a.id - b.id;
  });
}

function computeSubmittedTaskNumbers(sortedRows: AeDailyTaskRow[]): Map<number, number> {
  const idSet = new Set(sortedRows.map((r) => r.id));
  const numberById = new Map<number, number>();
  let seq = 0;

  for (const r of sortedRows) {
    const hasParentInList =
      r.task_type === 'Backup Observation' &&
      Boolean(r.linked_observation_id) &&
      idSet.has(r.linked_observation_id!);
    if (!hasParentInList) {
      seq += 1;
      numberById.set(r.id, seq);
    }
  }

  for (const r of sortedRows) {
    if (r.task_type === 'Backup Observation' && r.linked_observation_id) {
      const parentNum = numberById.get(r.linked_observation_id);
      if (parentNum !== undefined) {
        numberById.set(r.id, parentNum);
      } else if (!numberById.has(r.id)) {
        seq += 1;
        numberById.set(r.id, seq);
      }
    }
  }

  return numberById;
}

interface TaskSummary {
  totalTasks: number;
  observationTasks: number;
  backupObservationTasks: number;
  meetingTasks: number;
  trainingTasks: number;
  interviewTasks: number;
  otherActivityTasks: number;
  completedTasks: number;
  pendingTasks: number;
}

interface TaskFormOptions {
  centres: string[];
  trainers: string[];
  trainersByCentre: Record<string, string[]>;
  batches: Array<{ batchCode: string; centreCode: string | null; batchType: TaskBatchType }>;
}

function getTodayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getTaskTypeBadgeClass(taskType: AeTaskType): string {
  switch (taskType) {
    case 'Observation':
      return 'bg-teal-50 text-teal-800 border-teal-200';
    case 'Backup Observation':
      return 'bg-indigo-50 text-indigo-800 border-indigo-200';
    case 'Meeting':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Training':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'Interview':
      return 'bg-pink-50 text-pink-800 border-pink-200';
    case 'Other Activity':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function doTimingRangesOverlap(timingA: string, timingB: string): boolean {
  const rA = parseTimingRange(timingA);
  const rB = parseTimingRange(timingB);
  if (
    rA.startMinutes === Number.MAX_SAFE_INTEGER ||
    rB.startMinutes === Number.MAX_SAFE_INTEGER
  ) {
    return false;
  }
  if (rA.startMinutes === rA.endMinutes && rB.startMinutes === rB.endMinutes) {
    return rA.startMinutes === rB.startMinutes;
  }
  if (rA.startMinutes === rA.endMinutes) {
    return rA.startMinutes >= rB.startMinutes && rA.startMinutes < rB.endMinutes;
  }
  if (rB.startMinutes === rB.endMinutes) {
    return rB.startMinutes >= rA.startMinutes && rB.startMinutes < rA.endMinutes;
  }
  return Math.max(rA.startMinutes, rB.startMinutes) < Math.min(rA.endMinutes, rB.endMinutes);
}

interface TimingConflictDetail {
  source: 'submitted' | 'draft';
  summary: string;
}

function getBatchTypeBadgeClass(batchType: TaskBatchType | null): string {
  if (batchType === 'Pilot') return 'bg-teal-50 text-teal-800 border-teal-200';
  if (batchType === 'Control') return 'bg-purple-50 text-purple-800 border-purple-200';
  if (batchType === 'Other') return 'bg-slate-100 text-slate-700 border-slate-300';
  return 'bg-slate-50 text-slate-500 border-slate-200';
}

interface DraftTaskRow {
  localId: string;
  taskType: AeTaskType;
  linkedObservationRef: string;
  taskStatus: AeTaskStatus;
  centreCode: string;
  batchCode: string;
  trainerName: string;
  batchType: TaskBatchType;
  timingFrom: string;
  timingTo: string;
  description: string;
}

let draftRowCounter = 1;
function createEmptyDraftRow(): DraftTaskRow {
  draftRowCounter += 1;
  return {
    localId: `draft-${Date.now()}-${draftRowCounter}`,
    taskType: 'Observation',
    linkedObservationRef: '',
    taskStatus: 'Pending',
    centreCode: '',
    batchCode: '',
    trainerName: '',
    batchType: 'Pilot',
    timingFrom: '',
    timingTo: '',
    description: '',
  };
}

export function TaskManagementPage({ user }: { user: AuthUser }) {
  const isAeMember = user.role === 'AE_MEMBER';

  const todayYmd = getTodayYmd();

  const [showForm, setShowForm] = useState(true);
  const [taskDate, setTaskDate] = useState(getTodayYmd);
  const [draftRows, setDraftRows] = useState<DraftTaskRow[]>(() => [createEmptyDraftRow()]);

  const [submitting, setSubmitting] = useState(false);
  const [updatingStatusId, setUpdatingStatusId] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [tasks, setTasks] = useState<AeDailyTaskRow[]>([]);
  const [todayTasks, setTodayTasks] = useState<AeDailyTaskRow[]>([]);
  const [summary, setSummary] = useState<TaskSummary>({
    totalTasks: 0,
    observationTasks: 0,
    backupObservationTasks: 0,
    meetingTasks: 0,
    trainingTasks: 0,
    interviewTasks: 0,
    otherActivityTasks: 0,
    completedTasks: 0,
    pendingTasks: 0,
  });
  const [aeMembers, setAeMembers] = useState<Array<{ email: string; name: string }>>([]);
  const [options, setOptions] = useState<TaskFormOptions>({
    centres: [],
    trainers: [],
    trainersByCentre: {},
    batches: [],
  });
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'csv' | null>(null);

  // Filters
  const [filterStartDate, setFilterStartDate] = useState(getTodayYmd);
  const [filterEndDate, setFilterEndDate] = useState(getTodayYmd);
  const [filterTaskType, setFilterTaskType] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterAeMember, setFilterAeMember] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [mailDate, setMailDate] = useState(getTodayYmd);
  const [mailModalOpen, setMailModalOpen] = useState(false);
  const [notMentionedOpen, setNotMentionedOpen] = useState(false);
  const [pendingConflictSubmit, setPendingConflictSubmit] = useState<{
    preparedTasks: Array<Record<string, unknown>>;
    taskTypesLabel: string;
    conflicts: Array<{
      rowNumber: number;
      taskType: AeTaskType;
      timing: string;
      conflictSummaries: string[];
    }>;
  } | null>(null);

  const buildQueryString = () => {
    const sp = new URLSearchParams();
    if (filterStartDate) sp.set('startDate', filterStartDate);
    if (filterEndDate) sp.set('endDate', filterEndDate);
    if (filterTaskType) sp.set('taskType', filterTaskType);
    if (filterStatus) sp.set('status', filterStatus);
    if (!isAeMember && filterAeMember) sp.set('aeMember', filterAeMember);
    if (searchTerm.trim()) sp.set('search', searchTerm.trim());
    const qs = sp.toString();
    return qs ? `?${qs}` : '';
  };

  const loadTasks = async () => {
    setLoading(true);
    setListError(null);
    const currentDay = getTodayYmd();
    const hasFilters = Boolean(
      filterStartDate ||
        filterEndDate ||
        filterTaskType ||
        filterStatus ||
        (!isAeMember && filterAeMember) ||
        searchTerm.trim()
    );

    try {
      const [res, todayRes] = await Promise.all([
        apiFetch<{
          tasks: AeDailyTaskRow[];
          summary: TaskSummary;
          aeMembers: Array<{ email: string; name: string }>;
        }>(`/api/tasks${buildQueryString()}`),
        hasFilters
          ? apiFetch<{ tasks: AeDailyTaskRow[] }>(
              `/api/tasks?startDate=${encodeURIComponent(currentDay)}&endDate=${encodeURIComponent(currentDay)}`
            )
          : Promise.resolve(null),
      ]);

      const fetchedTasks = res.tasks || [];
      setTasks(fetchedTasks);
      setTodayTasks(
        todayRes
          ? (todayRes.tasks || []).filter((t) => t.task_date === currentDay)
          : fetchedTasks.filter((t) => t.task_date === currentDay)
      );
      setSummary(
        res.summary || {
          totalTasks: 0,
          observationTasks: 0,
          backupObservationTasks: 0,
          meetingTasks: 0,
          trainingTasks: 0,
          interviewTasks: 0,
          otherActivityTasks: 0,
          completedTasks: 0,
          pendingTasks: 0,
        }
      );
      setAeMembers(res.aeMembers || []);
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'Failed to load submitted tasks.');
    } finally {
      setLoading(false);
    }
  };

  const loadOptions = async () => {
    try {
      const opts = await apiFetch<TaskFormOptions>('/api/tasks/options');
      setOptions({
        centres: opts.centres || [],
        trainers: opts.trainers || [],
        trainersByCentre: opts.trainersByCentre || {},
        batches: opts.batches || [],
      });
    } catch {
      // optional autocomplete suggestions
    }
  };

  useEffect(() => {
    loadOptions();
  }, []);

  useEffect(() => {
    loadTasks();
  }, [filterStartDate, filterEndDate, filterTaskType, filterStatus, filterAeMember, searchTerm]);

  const updateDraftRow = (localId: string, updater: (prev: DraftTaskRow) => DraftTaskRow) => {
    setDraftRows((prev) => prev.map((r) => (r.localId === localId ? updater(r) : r)));
  };

  const handleAddDraftRow = () => {
    setFormError(null);
    setFormSuccess(null);
    setDraftRows((prev) => [...prev, createEmptyDraftRow()]);
  };

  const handleRemoveDraftRow = (localId: string) => {
    setFormError(null);
    const removedRef = `draft:${localId}`;
    setDraftRows((prev) =>
      prev.length > 1
        ? prev
            .filter((r) => r.localId !== localId)
            .map((r) =>
              r.linkedObservationRef === removedRef ? { ...r, linkedObservationRef: '' } : r
            )
        : prev
    );
  };

  const ownTodayObservations = todayTasks.filter(
    (t) =>
      t.task_type === 'Observation' &&
      (isAeMember ||
        t.ae_user_id === user.id ||
        t.ae_email.toLowerCase() === user.email.toLowerCase())
  );

  const sortedTodayTasks = sortSubmittedTaskRows(todayTasks);
  const todayTaskNumberById = computeSubmittedTaskNumbers(sortedTodayTasks);

  const draftTaskNumberByLocalId = (() => {
    const map = new Map<string, number>();
    const draftObsLocalIds = new Set(
      draftRows.filter((d) => d.taskType === 'Observation').map((d) => d.localId)
    );
    const ownSubmittedObsIds = new Set(ownTodayObservations.map((o) => o.id));
    let seq = 0;

    for (const d of draftRows) {
      const linksToDraftObs =
        d.taskType === 'Backup Observation' &&
        d.linkedObservationRef.startsWith('draft:') &&
        draftObsLocalIds.has(d.linkedObservationRef.slice('draft:'.length));
      const linksToSubmittedObs =
        d.taskType === 'Backup Observation' &&
        d.linkedObservationRef.startsWith('db:') &&
        ownSubmittedObsIds.has(Number(d.linkedObservationRef.slice('db:'.length)));
      if (!linksToDraftObs && !linksToSubmittedObs) {
        seq += 1;
        map.set(d.localId, seq);
      }
    }

    for (const d of draftRows) {
      if (d.taskType !== 'Backup Observation') continue;
      if (d.linkedObservationRef.startsWith('draft:')) {
        const targetLocalId = d.linkedObservationRef.slice('draft:'.length);
        const parentNum = map.get(targetLocalId);
        if (parentNum !== undefined) {
          map.set(d.localId, parentNum);
          continue;
        }
      } else if (d.linkedObservationRef.startsWith('db:')) {
        const dbId = Number(d.linkedObservationRef.slice('db:'.length));
        const parentNum = todayTaskNumberById.get(dbId);
        if (parentNum !== undefined) {
          map.set(d.localId, parentNum);
          continue;
        }
      }
      if (!map.has(d.localId)) {
        seq += 1;
        map.set(d.localId, seq);
      }
    }

    return map;
  })();

  const userTodayTasksWithTiming = todayTasks.filter(
    (t) =>
      (isAeMember ||
        t.ae_user_id === user.id ||
        t.ae_email.toLowerCase() === user.email.toLowerCase()) &&
      Boolean(t.timing) &&
      t.task_type !== 'Other Activity'
  );

  const getTimingConflictsForDraftRow = (
    rowIdx: number,
    candidateTiming: string
  ): TimingConflictDetail[] => {
    const row = draftRows[rowIdx];
    if (!row || !candidateTiming || row.taskType === 'Other Activity') {
      return [];
    }
    const conflicts: TimingConflictDetail[] = [];

    for (const et of userTodayTasksWithTiming) {
      if (!et.timing) continue;
      if (
        row.taskType === 'Backup Observation' &&
        row.linkedObservationRef === `db:${et.id}`
      ) {
        continue;
      }
      if (doTimingRangesOverlap(candidateTiming, et.timing)) {
        const extra = et.batch_code
          ? ` · ${et.batch_code}`
          : et.description
            ? ` · ${et.description.slice(0, 35)}${et.description.length > 35 ? '...' : ''}`
            : '';
        conflicts.push({
          source: 'submitted',
          summary: `Submitted ${et.task_type} (${et.timing}${extra})`,
        });
      }
    }

    for (let otherIdx = 0; otherIdx < draftRows.length; otherIdx++) {
      if (otherIdx === rowIdx) continue;
      const other = draftRows[otherIdx];
      if (other.taskType === 'Other Activity' || other.taskType === 'Backup Observation') {
        continue;
      }
      if (
        row.taskType === 'Backup Observation' &&
        row.linkedObservationRef === `draft:${other.localId}`
      ) {
        continue;
      }
      const otherTimingCheck =
        other.timingFrom.trim() && other.timingTo.trim()
          ? validateClockRange(other.timingFrom, other.timingTo)
          : null;
      if (!otherTimingCheck?.valid || !otherTimingCheck.normalized) continue;
      if (doTimingRangesOverlap(candidateTiming, otherTimingCheck.normalized)) {
        const otherTaskNum = draftTaskNumberByLocalId.get(other.localId) ?? otherIdx + 1;
        conflicts.push({
          source: 'draft',
          summary: `Task #${otherTaskNum} in this form (${other.taskType}, ${otherTimingCheck.normalized})`,
        });
      }
    }

    return conflicts;
  };

  const getObservationChoicesForRow = (rowLocalId: string) => {
    const draftChoices = draftRows
      .map((d, dIdx) => ({ d, dIdx }))
      .filter(({ d }) => d.localId !== rowLocalId && d.taskType === 'Observation')
      .map(({ d, dIdx }) => {
        const tCheck =
          d.timingFrom.trim() && d.timingTo.trim()
            ? validateClockRange(d.timingFrom, d.timingTo)
            : null;
        const timing = tCheck?.valid ? tCheck.normalized : null;
        const obsNum = draftTaskNumberByLocalId.get(d.localId) ?? dIdx + 1;
        const summaryParts = [
          d.centreCode.trim() || 'Center pending',
          d.batchCode.trim() || 'Batch pending',
          d.trainerName.trim() || null,
        ].filter(Boolean);
        return {
          ref: `draft:${d.localId}`,
          source: 'draft' as const,
          draftIndex: dIdx,
          dbId: null as number | null,
          timing,
          timingError: tCheck && !tCheck.valid ? tCheck.error || 'Invalid timing' : null,
          label: `Task #${obsNum} (This Form) · ${summaryParts.join(' · ')}${
            timing ? ` (${timing})` : ' (Timing pending)'
          }`,
        };
      });

    const dbChoices = ownTodayObservations.map((t) => {
      const obsNum = todayTaskNumberById.get(t.id) ?? t.id;
      const summaryParts = [
        t.centre_code || '—',
        t.batch_code || '—',
        t.trainer_name || null,
      ].filter(Boolean);
      return {
        ref: `db:${t.id}`,
        source: 'db' as const,
        draftIndex: null as number | null,
        dbId: t.id,
        timing: t.timing || null,
        timingError: null as string | null,
        label: `Task #${obsNum} (Submitted) · ${summaryParts.join(' · ')}${
          t.timing ? ` (${t.timing})` : ''
        }`,
      };
    });

    return { draftChoices, dbChoices, allChoices: [...draftChoices, ...dbChoices] };
  };

  const handleRowCentreChange = (localId: string, nextCentre: string) => {
    const normNext = nextCentre.trim().toUpperCase();
    updateDraftRow(localId, (row) => {
      if (!normNext) {
        return {
          ...row,
          centreCode: nextCentre,
          batchCode: '',
          trainerName: '',
          batchType: 'Pilot',
        };
      }
      const validBatch = options.batches.some(
        (b) =>
          (b.centreCode || '').trim().toUpperCase() === normNext &&
          b.batchCode.trim().toUpperCase() === row.batchCode.trim().toUpperCase()
      );
      const validTrainer = (options.trainersByCentre[normNext] || []).some(
        (tr) => tr.trim().toLowerCase() === row.trainerName.trim().toLowerCase()
      );
      return {
        ...row,
        centreCode: nextCentre,
        batchCode: validBatch ? row.batchCode : '',
        batchType: validBatch ? row.batchType : 'Pilot',
        trainerName: validTrainer ? row.trainerName : '',
      };
    });
  };

  const handleRowBatchChange = (localId: string, nextBatch: string) => {
    const norm = nextBatch.trim().toUpperCase();
    updateDraftRow(localId, (row) => {
      const rowNormCentre = row.centreCode.trim().toUpperCase();
      const matched = norm
        ? options.batches.find(
            (b) =>
              b.batchCode.trim().toUpperCase() === norm &&
              (!rowNormCentre || (b.centreCode || '').trim().toUpperCase() === rowNormCentre)
          ) || options.batches.find((b) => b.batchCode.trim().toUpperCase() === norm)
        : undefined;
      return {
        ...row,
        batchCode: nextBatch,
        centreCode: !row.centreCode.trim() && matched?.centreCode ? matched.centreCode : row.centreCode,
        batchType: matched ? matched.batchType : row.batchType,
      };
    });
  };

  const submitPreparedTasks = async (preparedTasks: Array<Record<string, unknown>>) => {
    setSubmitting(true);
    const currentDay = getTodayYmd();
    try {
      await apiFetch('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          taskDate: currentDay,
          tasks: preparedTasks,
        }),
      });

      setFormSuccess(
        preparedTasks.length === 1
          ? `Task "${String(preparedTasks[0].taskType)}" (${String(preparedTasks[0].status)}) submitted successfully.`
          : `${preparedTasks.length} tasks submitted successfully.`
      );
      setTaskDate(currentDay);
      setDraftRows([createEmptyDraftRow()]);
      setMailDate(currentDay);
      setPendingConflictSubmit(null);
      await loadTasks();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to submit tasks.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (draftRows.length === 0) {
      setFormError('Please add at least one task.');
      return;
    }

    const preparedTasks: Array<Record<string, unknown>> = [];
    for (let idx = 0; idx < draftRows.length; idx++) {
      const row = draftRows[idx];
      const rowDisplayNum = draftTaskNumberByLocalId.get(row.localId) ?? idx + 1;
      const prefix = draftRows.length > 1 ? `Task #${rowDisplayNum}: ` : '';
      const rowIsObservation =
        row.taskType === 'Observation' || row.taskType === 'Backup Observation';
      const rowIsBackup = row.taskType === 'Backup Observation';

      let linkedObservationId: number | undefined;
      let linkedDraftIndex: number | undefined;
      let normalizedTiming: string | undefined;

      if (rowIsBackup) {
        const { allChoices } = getObservationChoicesForRow(row.localId);
        const selectedObs = allChoices.find((c) => c.ref === row.linkedObservationRef);
        if (!selectedObs) {
          setFormError(
            `${prefix}Backup Observation must be linked to an Observation. Please select an Observation first.`
          );
          return;
        }
        if (!selectedObs.timing) {
          setFormError(
            `${prefix}${selectedObs.timingError || 'Please select valid From & To timing on the linked Observation first.'}`
          );
          return;
        }
        normalizedTiming = selectedObs.timing;
        if (selectedObs.source === 'draft' && selectedObs.draftIndex !== null) {
          linkedDraftIndex = selectedObs.draftIndex;
        } else if (selectedObs.source === 'db' && selectedObs.dbId !== null) {
          linkedObservationId = selectedObs.dbId;
        }
      } else if (row.taskType !== 'Other Activity') {
        const timingCheck = validateClockRange(row.timingFrom, row.timingTo);
        if (!timingCheck.valid) {
          setFormError(
            `${prefix}${timingCheck.error || `Please select valid From and To times within ${WORKING_HOURS_LABEL}.`}`
          );
          return;
        }
        normalizedTiming = timingCheck.normalized;
      }

      if (rowIsObservation) {
        if (!row.centreCode.trim()) {
          setFormError(`${prefix}Please select Center Code.`);
          return;
        }
        if (!row.batchCode.trim()) {
          setFormError(`${prefix}Please select or enter Batch Code.`);
          return;
        }
        if (!row.trainerName.trim()) {
          setFormError(`${prefix}Please select or enter Trainer Name.`);
          return;
        }
      } else {
        if (!row.description.trim()) {
          setFormError(`${prefix}Please enter Description for ${row.taskType}.`);
          return;
        }
      }

      preparedTasks.push({
        taskType: row.taskType,
        status: row.taskStatus,
        ...(linkedObservationId !== undefined ? { linkedObservationId } : {}),
        ...(linkedDraftIndex !== undefined ? { linkedDraftIndex } : {}),
        ...(normalizedTiming ? { timing: normalizedTiming } : {}),
        ...(rowIsObservation
          ? {
              centreCode: row.centreCode.trim(),
              batchCode: row.batchCode.trim(),
              trainerName: row.trainerName.trim(),
              batchType: row.batchType,
            }
          : {
              description: row.description.trim(),
            }),
      });
    }

    // Check same-time / overlapping conflicts against today's previous tasks & current form rows
    const detectedConflicts: Array<{
      rowNumber: number;
      taskType: AeTaskType;
      timing: string;
      conflictSummaries: string[];
    }> = [];

    for (let idx = 0; idx < preparedTasks.length; idx++) {
      const pTask = preparedTasks[idx];
      const timingStr = pTask.timing as string | undefined;
      if (!timingStr || draftRows[idx].taskType === 'Backup Observation') continue;

      const rowConflicts = getTimingConflictsForDraftRow(idx, timingStr);
      if (rowConflicts.length > 0) {
        const rowDisplayNum = draftTaskNumberByLocalId.get(draftRows[idx].localId) ?? idx + 1;
        detectedConflicts.push({
          rowNumber: rowDisplayNum,
          taskType: draftRows[idx].taskType,
          timing: timingStr,
          conflictSummaries: rowConflicts.map((c) => c.summary),
        });
      }
    }

    if (detectedConflicts.length > 0) {
      setPendingConflictSubmit({
        preparedTasks,
        taskTypesLabel:
          preparedTasks.length === 1
            ? draftRows[0].taskType
            : `${preparedTasks.length} tasks`,
        conflicts: detectedConflicts,
      });
      return;
    }

    await submitPreparedTasks(preparedTasks);
  };

  const handleToggleStatus = async (task: AeDailyTaskRow, nextStatus: AeTaskStatus) => {
    if (task.status === nextStatus) return;
    setListError(null);
    setUpdatingStatusId(task.id);
    try {
      await apiFetch(`/api/tasks/${task.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setTasks((prev) =>
        prev.map((row) => (row.id === task.id ? { ...row, status: nextStatus } : row))
      );
      setTodayTasks((prev) =>
        prev.map((row) => (row.id === task.id ? { ...row, status: nextStatus } : row))
      );
      setSummary((prev) => {
        const completedDelta =
          (nextStatus === 'Completed' ? 1 : 0) - (task.status === 'Completed' ? 1 : 0);
        const pendingDelta =
          (nextStatus === 'Pending' ? 1 : 0) - (task.status === 'Pending' ? 1 : 0);
        return {
          ...prev,
          completedTasks: Math.max(0, prev.completedTasks + completedDelta),
          pendingTasks: Math.max(0, prev.pendingTasks + pendingDelta),
        };
      });
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'Unable to update task status.');
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleDeleteTask = async (taskId: number) => {
    setListError(null);
    try {
      await apiFetch(`/api/tasks/${taskId}`, { method: 'DELETE' });
      await loadTasks();
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'Unable to delete task.');
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    setExportingFormat(format);
    try {
      const qs = buildQueryString();
      const joinChar = qs ? '&' : '?';
      await downloadAuthenticatedFile(
        `/api/tasks/export${qs}${joinChar}format=${format}`,
        `ae_task_management_${getTodayYmd()}.${format}`
      );
    } catch (err: unknown) {
      setListError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExportingFormat(null);
    }
  };

  const resetFilters = () => {
    setFilterStartDate(getTodayYmd());
    setFilterEndDate(getTodayYmd());
    setFilterTaskType('');
    setFilterStatus('');
    setFilterAeMember('');
    setSearchTerm('');
    setMailDate(getTodayYmd());
  };

  const mailDayTaskCount = todayTasks.length;
  const mailDisplayDate = formatDisplayDate(todayYmd);

  return (
    <div className="space-y-5">
      {/* Header & Toggle Button */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center shrink-0">
            <ClipboardCheck className="w-5 h-5 text-teal-700" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">AE Daily Task Management</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isAeMember
                ? 'View and manage your own submitted tasks and submit today\'s daily log (current date only).'
                : 'Submit today\'s tasks and review all records for all AE Members across the portal.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>{showForm ? 'Hide Add New Task' : 'Add New Task'}</span>
        </button>
      </div>

      {/* Add New Task Form */}
      {showForm && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Add New Task</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Submitting as <span className="font-semibold text-slate-800">{user.name}</span> ({user.email}) · <span className="font-bold text-teal-700">Task should be filled by 10:30 A.M.</span>
              </p>
            </div>
          </div>

          {formError && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800 flex items-center gap-2">
              <XCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span>{formError}</span>
            </div>
          )}

          {formSuccess && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 text-xs text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{formSuccess}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="w-full sm:w-64">
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Task Date <span className="text-red-600">*</span>{' '}
                  <span className="text-[11px] font-normal text-slate-500">(Current Date Only)</span>
                </label>
                <input
                  type="date"
                  value={todayYmd}
                  min={todayYmd}
                  max={todayYmd}
                  readOnly
                  onChange={() => setTaskDate(getTodayYmd())}
                  required
                  aria-label="Task Date (Current Date Only)"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-slate-50 text-slate-700 cursor-not-allowed focus:outline-none"
                />
              </div>

              <div className="text-xs text-slate-500">
                Add all your tasks below and submit them together in one go (
                <span className="font-semibold text-slate-800">
                  {draftRows.length} {draftRows.length === 1 ? 'task' : 'tasks'}
                </span>{' '}
                ready).
              </div>
            </div>

            <div className="space-y-3">
              {draftRows.map((row, idx) => {
                const rowIsObservation =
                  row.taskType === 'Observation' || row.taskType === 'Backup Observation';
                const rowIsBackup = row.taskType === 'Backup Observation';
                const rowIsOtherActivity = row.taskType === 'Other Activity';
                const normCentre = row.centreCode.trim().toUpperCase();
                const rowBatches = normCentre
                  ? options.batches.filter(
                      (b) => (b.centreCode || '').trim().toUpperCase() === normCentre
                    )
                  : [];
                const rowTrainers = normCentre ? options.trainersByCentre[normCentre] || [] : [];
                const rowTimingValidation =
                  !rowIsOtherActivity && !rowIsBackup && (row.timingFrom.trim() || row.timingTo.trim())
                    ? validateClockRange(row.timingFrom, row.timingTo)
                    : null;
                const rowTimeConflicts =
                  rowTimingValidation?.valid && rowTimingValidation.normalized
                    ? getTimingConflictsForDraftRow(idx, rowTimingValidation.normalized)
                    : [];

                const obsChoices = rowIsBackup ? getObservationChoicesForRow(row.localId) : null;
                const selectedObsChoice =
                  rowIsBackup && obsChoices
                    ? obsChoices.allChoices.find((c) => c.ref === row.linkedObservationRef) || null
                    : null;
                const backupFieldsLocked = rowIsBackup && !selectedObsChoice;

                const rowDisplayNum = draftTaskNumberByLocalId.get(row.localId) ?? idx + 1;
                const rowStatusOptions = getStatusOptionsForTaskType(row.taskType);

                return (
                  <div
                    key={row.localId}
                    className="border border-slate-200 rounded-xl p-4 bg-slate-50/50 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-2.5">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-teal-700 text-white text-[11px] font-bold tabular-nums">
                          Task #{rowDisplayNum}
                        </span>

                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-slate-700">
                            Task Type <span className="text-red-600">*</span>
                          </label>
                          <select
                            value={row.taskType}
                            onChange={(e) => {
                              const nextType = e.target.value as AeTaskType;
                              setFormError(null);
                              setFormSuccess(null);
                              const changedRef = `draft:${row.localId}`;
                              setDraftRows((prev) =>
                                prev.map((item) => {
                                  if (item.localId === row.localId) {
                                    return {
                                      ...item,
                                      taskType: nextType,
                                      ...(nextType !== 'Interview' &&
                                      item.taskStatus === 'Cancel by HR'
                                        ? { taskStatus: 'Pending' as AeTaskStatus }
                                        : {}),
                                      ...(nextType === 'Interview' &&
                                      item.taskStatus === 'Rescheduled By Trainer'
                                        ? { taskStatus: 'Pending' as AeTaskStatus }
                                        : {}),
                                      ...(nextType !== 'Backup Observation'
                                        ? { linkedObservationRef: '' }
                                        : { timingFrom: '', timingTo: '' }),
                                      ...(nextType === 'Other Activity'
                                        ? { timingFrom: '', timingTo: '' }
                                        : {}),
                                    };
                                  }
                                  if (
                                    nextType !== 'Observation' &&
                                    item.linkedObservationRef === changedRef
                                  ) {
                                    return { ...item, linkedObservationRef: '' };
                                  }
                                  return item;
                                })
                              );
                            }}
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                          >
                            {TASK_TYPE_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex items-center gap-2">
                          <label className="text-xs font-semibold text-slate-700">
                            Status <span className="text-red-600">*</span>
                          </label>
                          <select
                            value={row.taskStatus}
                            onChange={(e) =>
                              updateDraftRow(row.localId, (prev) => ({
                                ...prev,
                                taskStatus: e.target.value as AeTaskStatus,
                              }))
                            }
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                          >
                            {rowStatusOptions.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {draftRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveDraftRow(row.localId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-red-700 hover:text-red-900 hover:bg-red-50 border border-red-200 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    {rowIsBackup && obsChoices && (
                      <div className="bg-indigo-50/70 border border-indigo-200 rounded-lg p-3 space-y-2">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-950">
                            <Link2 className="w-3.5 h-3.5 text-indigo-700" />
                            <span>
                              Select Linked Observation <span className="text-red-600">*</span>
                            </span>
                          </label>
                          <span className="text-[11px] text-indigo-700">
                            Timing is automatically taken from the linked Observation
                          </span>
                        </div>

                        {obsChoices.allChoices.length === 0 ? (
                          <div className="bg-amber-50 border border-amber-200 rounded-md px-3 py-2 text-xs text-amber-900">
                            No Observation found for today. Please add an Observation first (in another task row or submitted earlier today) before adding a Backup Observation.
                          </div>
                        ) : (
                          <select
                            value={selectedObsChoice ? row.linkedObservationRef : ''}
                            onChange={(e) => {
                              setFormError(null);
                              updateDraftRow(row.localId, (prev) => ({
                                ...prev,
                                linkedObservationRef: e.target.value,
                              }));
                            }}
                            required
                            aria-label={`Task ${idx + 1} Linked Observation`}
                            className="w-full px-3 py-2 text-xs border border-indigo-300 rounded-lg bg-white text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-600/30 focus:border-indigo-700"
                          >
                            <option value="">Select Observation first...</option>
                            {obsChoices.draftChoices.length > 0 && (
                              <optgroup label="Observations in Current Form">
                                {obsChoices.draftChoices.map((c) => (
                                  <option key={c.ref} value={c.ref}>
                                    {c.label}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {obsChoices.dbChoices.length > 0 && (
                              <optgroup label="Today's Submitted Observations">
                                {obsChoices.dbChoices.map((c) => (
                                  <option key={c.ref} value={c.ref}>
                                    {c.label}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                        )}
                      </div>
                    )}

                    {rowIsObservation ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Center Code <span className="text-red-600">*</span>
                          </label>
                          {backupFieldsLocked ? (
                            <select
                              value=""
                              disabled
                              aria-label={`Task ${idx + 1} Center Code`}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed"
                            >
                              <option value="">Select Observation first</option>
                            </select>
                          ) : options.centres.length > 0 ? (
                            <select
                              value={row.centreCode}
                              onChange={(e) => handleRowCentreChange(row.localId, e.target.value)}
                              required
                              aria-label={`Task ${idx + 1} Center Code`}
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                            >
                              <option value="">Select Center Code</option>
                              {options.centres.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={row.centreCode}
                              onChange={(e) => handleRowCentreChange(row.localId, e.target.value)}
                              placeholder="e.g. WB01"
                              required
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                            />
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Batch Code <span className="text-red-600">*</span>
                          </label>
                          {backupFieldsLocked ? (
                            <select
                              value=""
                              disabled
                              aria-label={`Task ${idx + 1} Batch Code`}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed"
                            >
                              <option value="">Select Observation first</option>
                            </select>
                          ) : options.centres.length > 0 && !normCentre ? (
                            <select
                              value=""
                              disabled
                              aria-label={`Task ${idx + 1} Batch Code`}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed"
                            >
                              <option value="">Select Center Code first</option>
                            </select>
                          ) : options.centres.length > 0 && rowBatches.length > 0 ? (
                            <select
                              value={row.batchCode}
                              onChange={(e) => handleRowBatchChange(row.localId, e.target.value)}
                              required
                              aria-label={`Task ${idx + 1} Batch Code`}
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                            >
                              <option value="">Select Batch Code ({rowBatches.length})</option>
                              {rowBatches.map((b) => (
                                <option
                                  key={`${b.centreCode || ''}-${b.batchCode}`}
                                  value={b.batchCode}
                                >
                                  {b.batchCode} ({b.batchType})
                                </option>
                              ))}
                            </select>
                          ) : (
                            <>
                              <input
                                type="text"
                                value={row.batchCode}
                                onChange={(e) => handleRowBatchChange(row.localId, e.target.value)}
                                placeholder={
                                  normCentre
                                    ? 'No mapped batch — enter manually'
                                    : 'e.g. B-2026-001'
                                }
                                required
                                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                              />
                              {normCentre && (
                                <p className="text-[11px] text-slate-500 mt-1">
                                  No mapped batches found for {normCentre}.
                                </p>
                              )}
                            </>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Trainer Name <span className="text-red-600">*</span>
                          </label>
                          {backupFieldsLocked ? (
                            <select
                              value=""
                              disabled
                              aria-label={`Task ${idx + 1} Trainer Name`}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed"
                            >
                              <option value="">Select Observation first</option>
                            </select>
                          ) : options.centres.length > 0 && !normCentre ? (
                            <select
                              value=""
                              disabled
                              aria-label={`Task ${idx + 1} Trainer Name`}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed"
                            >
                              <option value="">Select Center Code first</option>
                            </select>
                          ) : options.centres.length > 0 && rowTrainers.length > 0 ? (
                            <select
                              value={row.trainerName}
                              onChange={(e) =>
                                updateDraftRow(row.localId, (prev) => ({
                                  ...prev,
                                  trainerName: e.target.value,
                                }))
                              }
                              required
                              aria-label={`Task ${idx + 1} Trainer Name`}
                              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                            >
                              <option value="">Select Trainer Name ({rowTrainers.length})</option>
                              {rowTrainers.map((tr) => (
                                <option key={tr} value={tr}>
                                  {tr}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <>
                              <input
                                type="text"
                                value={row.trainerName}
                                onChange={(e) =>
                                  updateDraftRow(row.localId, (prev) => ({
                                    ...prev,
                                    trainerName: e.target.value,
                                  }))
                                }
                                placeholder={
                                  normCentre
                                    ? 'No mapped trainer — enter manually'
                                    : 'Enter Trainer Name'
                                }
                                required
                                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                              />
                              {normCentre && (
                                <p className="text-[11px] text-slate-500 mt-1">
                                  No mapped trainers found for {normCentre}.
                                </p>
                              )}
                            </>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Batch Type <span className="text-red-600">*</span>
                          </label>
                          <select
                            value={row.batchType}
                            disabled={backupFieldsLocked}
                            onChange={(e) =>
                              updateDraftRow(row.localId, (prev) => ({
                                ...prev,
                                batchType: e.target.value as TaskBatchType,
                              }))
                            }
                            required
                            className={`w-full px-3 py-2 text-xs border rounded-lg focus:outline-none ${
                              backupFieldsLocked
                                ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                : 'border-slate-300 bg-white text-slate-900 focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700'
                            }`}
                          >
                            {BATCH_TYPE_OPTIONS.map((bt) => (
                              <option key={bt} value={bt}>
                                {bt}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-2 lg:col-span-2">
                          {rowIsBackup ? (
                            <div>
                              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                                Timing (From Linked Observation)
                              </label>
                              <input
                                type="text"
                                readOnly
                                value={
                                  !selectedObsChoice
                                    ? ''
                                    : selectedObsChoice.timing || ''
                                }
                                placeholder={
                                  !selectedObsChoice
                                    ? 'Select Observation first'
                                    : selectedObsChoice.timingError ||
                                      'Waiting for linked Observation timing'
                                }
                                aria-label={`Task ${idx + 1} Backup Observation Timing`}
                                className={`w-full px-3 py-2 text-xs border rounded-lg font-mono tabular-nums cursor-not-allowed focus:outline-none ${
                                  selectedObsChoice?.timing
                                    ? 'border-indigo-200 bg-indigo-50/70 text-indigo-900 font-semibold'
                                    : 'border-slate-200 bg-slate-100 text-slate-500'
                                }`}
                              />
                              <p
                                className={`text-[11px] mt-1 ${
                                  selectedObsChoice?.timing
                                    ? 'text-indigo-700'
                                    : selectedObsChoice?.timingError
                                      ? 'text-red-600'
                                      : 'text-slate-500'
                                }`}
                              >
                                {selectedObsChoice?.timing
                                  ? 'Synced from selected Observation'
                                  : selectedObsChoice
                                    ? selectedObsChoice.timingError ||
                                      'Set valid timing on the linked Observation'
                                    : 'Timing is inherited once an Observation is selected'}
                              </p>
                            </div>
                          ) : (
                            <>
                              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                                Timing (From &amp; To) <span className="text-red-600">*</span>
                              </label>
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                    From
                                  </span>
                                  <input
                                    type="time"
                                    value={row.timingFrom}
                                    min="06:00"
                                    max="21:00"
                                    onChange={(e) =>
                                      updateDraftRow(row.localId, (prev) => ({
                                        ...prev,
                                        timingFrom: e.target.value,
                                      }))
                                    }
                                    required
                                    aria-label={`Task ${idx + 1} Timing From`}
                                    className={`w-full px-2.5 py-2 text-xs border rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 ${
                                      rowTimingValidation &&
                                      !rowTimingValidation.valid &&
                                      row.timingFrom
                                        ? 'border-red-400 focus:ring-red-500/20 focus:border-red-600'
                                        : rowTimeConflicts.length > 0
                                          ? 'border-amber-400 focus:ring-amber-500/20 focus:border-amber-600'
                                          : 'border-slate-300 focus:ring-teal-600/30 focus:border-teal-700'
                                    }`}
                                  />
                                </div>
                                <div>
                                  <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                    To
                                  </span>
                                  <input
                                    type="time"
                                    value={row.timingTo}
                                    min={row.timingFrom || '06:00'}
                                    max="21:00"
                                    onChange={(e) =>
                                      updateDraftRow(row.localId, (prev) => ({
                                        ...prev,
                                        timingTo: e.target.value,
                                      }))
                                    }
                                    required
                                    aria-label={`Task ${idx + 1} Timing To`}
                                    className={`w-full px-2.5 py-2 text-xs border rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 ${
                                      rowTimingValidation && !rowTimingValidation.valid && row.timingTo
                                        ? 'border-red-400 focus:ring-red-500/20 focus:border-red-600'
                                        : rowTimeConflicts.length > 0
                                          ? 'border-amber-400 focus:ring-amber-500/20 focus:border-amber-600'
                                          : 'border-slate-300 focus:ring-teal-600/30 focus:border-teal-700'
                                    }`}
                                  />
                                </div>
                              </div>
                              <p
                                className={`text-[11px] mt-1 ${
                                  rowTimingValidation
                                    ? rowTimingValidation.valid
                                      ? rowTimeConflicts.length > 0
                                        ? 'text-amber-700 font-semibold'
                                        : 'text-emerald-700'
                                      : 'text-red-600'
                                    : 'text-slate-500'
                                }`}
                              >
                                {rowTimingValidation
                                  ? rowTimingValidation.valid
                                    ? `Selected: ${rowTimingValidation.normalized}`
                                    : rowTimingValidation.error
                                  : `Working hours: ${WORKING_HOURS_LABEL}`}
                              </p>
                              {rowTimeConflicts.length > 0 && rowTimingValidation?.valid && (
                                <div
                                  role="alert"
                                  className="mt-2 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 text-[11px] text-amber-950 flex items-start gap-2"
                                >
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold">Same Time Alert:</span> A previous task already exists during{' '}
                                    <span className="font-mono font-semibold">{rowTimingValidation.normalized}</span> —{' '}
                                    {rowTimeConflicts.map((c) => c.summary).join('; ')}.
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    ) : rowIsOtherActivity ? (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Description <span className="text-red-600">*</span>{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            (Timing not required for Other Activity)
                          </span>
                        </label>
                        <textarea
                          rows={2}
                          value={row.description}
                          onChange={(e) =>
                            updateDraftRow(row.localId, (prev) => ({
                              ...prev,
                              description: e.target.value,
                            }))
                          }
                          placeholder="Enter details for Other Activity..."
                          required
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
                        <div className="sm:col-span-5">
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Timing (From &amp; To) <span className="text-red-600">*</span>
                          </label>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                From
                              </span>
                              <input
                                type="time"
                                value={row.timingFrom}
                                min="06:00"
                                max="21:00"
                                onChange={(e) =>
                                  updateDraftRow(row.localId, (prev) => ({
                                    ...prev,
                                    timingFrom: e.target.value,
                                  }))
                                }
                                required
                                aria-label={`Task ${idx + 1} Timing From`}
                                className={`w-full px-2.5 py-2 text-xs border rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 ${
                                  rowTimingValidation &&
                                  !rowTimingValidation.valid &&
                                  row.timingFrom
                                    ? 'border-red-400 focus:ring-red-500/20 focus:border-red-600'
                                    : rowTimeConflicts.length > 0
                                      ? 'border-amber-400 focus:ring-amber-500/20 focus:border-amber-600'
                                      : 'border-slate-300 focus:ring-teal-600/30 focus:border-teal-700'
                                }`}
                              />
                            </div>
                            <div>
                              <span className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                To
                              </span>
                              <input
                                type="time"
                                value={row.timingTo}
                                min={row.timingFrom || '06:00'}
                                max="21:00"
                                onChange={(e) =>
                                  updateDraftRow(row.localId, (prev) => ({
                                    ...prev,
                                    timingTo: e.target.value,
                                  }))
                                }
                                required
                                aria-label={`Task ${idx + 1} Timing To`}
                                className={`w-full px-2.5 py-2 text-xs border rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 ${
                                  rowTimingValidation && !rowTimingValidation.valid && row.timingTo
                                    ? 'border-red-400 focus:ring-red-500/20 focus:border-red-600'
                                    : rowTimeConflicts.length > 0
                                      ? 'border-amber-400 focus:ring-amber-500/20 focus:border-amber-600'
                                      : 'border-slate-300 focus:ring-teal-600/30 focus:border-teal-700'
                                }`}
                              />
                            </div>
                          </div>
                          <p
                            className={`text-[11px] mt-1 ${
                              rowTimingValidation
                                ? rowTimingValidation.valid
                                  ? rowTimeConflicts.length > 0
                                    ? 'text-amber-700 font-semibold'
                                    : 'text-emerald-700'
                                  : 'text-red-600'
                                : 'text-slate-500'
                            }`}
                          >
                            {rowTimingValidation
                              ? rowTimingValidation.valid
                                ? `Selected: ${rowTimingValidation.normalized}`
                                : rowTimingValidation.error
                              : `Working hours: ${WORKING_HOURS_LABEL}`}
                          </p>
                          {rowTimeConflicts.length > 0 && rowTimingValidation?.valid && (
                            <div
                              role="alert"
                              className="mt-2 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 text-[11px] text-amber-950 flex items-start gap-2"
                            >
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                              <div>
                                <span className="font-bold">Same Time Alert:</span> A previous task already exists during{' '}
                                <span className="font-mono font-semibold">{rowTimingValidation.normalized}</span> —{' '}
                                {rowTimeConflicts.map((c) => c.summary).join('; ')}.
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="sm:col-span-7">
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Description <span className="text-red-600">*</span>
                          </label>
                          <textarea
                            rows={3}
                            value={row.description}
                            onChange={(e) =>
                              updateDraftRow(row.localId, (prev) => ({
                                ...prev,
                                description: e.target.value,
                              }))
                            }
                            placeholder={`Enter details for ${row.taskType}...`}
                            required
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/30 focus:border-teal-700"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={handleAddDraftRow}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add Another Task</span>
              </button>

              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {submitting
                  ? 'Submitting...'
                  : draftRows.length === 1
                    ? 'Submit Task'
                    : `Submit All ${draftRows.length} Tasks`}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <div className="bg-gradient-to-br from-slate-800 to-slate-900 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-slate-300">Total Submitted</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.totalTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-teal-600 to-teal-700 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-teal-100">Observation</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.observationTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-indigo-600 to-indigo-700 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-indigo-100">Backup Observation</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.backupObservationTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-amber-500 to-orange-600 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-amber-50">Meeting</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.meetingTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-emerald-600 to-emerald-700 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-emerald-100">Training</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.trainingTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-pink-600 to-rose-700 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-pink-100">Interview</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.interviewTasks}</div>
        </div>
        <div className="bg-gradient-to-br from-purple-600 to-purple-700 text-white rounded-xl p-4">
          <div className="text-[11px] font-medium text-purple-100">Other Activity</div>
          <div className="text-xl font-bold font-mono tabular-nums mt-1">{summary.otherActivityTasks}</div>
        </div>
      </div>

      {/* Filters & Export Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Search
            </label>
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search AE, Center, Batch, Trainer, Description..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              From Date
            </label>
            <input
              type="date"
              value={filterStartDate}
              onChange={(e) => setFilterStartDate(e.target.value)}
              aria-label="Start Date"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              To Date
            </label>
            <input
              type="date"
              value={filterEndDate}
              min={filterStartDate || undefined}
              onChange={(e) => setFilterEndDate(e.target.value)}
              aria-label="End Date"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Task Type
            </label>
            <select
              value={filterTaskType}
              onChange={(e) => {
                const nextType = e.target.value;
                setFilterTaskType(nextType);
                if (nextType && nextType !== 'Interview' && filterStatus === 'Cancel by HR') {
                  setFilterStatus('');
                }
                if (nextType === 'Interview' && filterStatus === 'Rescheduled By Trainer') {
                  setFilterStatus('');
                }
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
            >
              <option value="">All Task Types</option>
              {TASK_TYPE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Status
            </label>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
            >
              <option value="">All Statuses</option>
              {(filterTaskType
                ? getStatusOptionsForTaskType(filterTaskType as AeTaskType)
                : ALL_TASK_STATUS_OPTIONS
              ).map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
            <span>
              Showing <span className="font-semibold text-slate-800">{tasks.length}</span> submitted task{tasks.length === 1 ? '' : 's'}
              {' · '}
              <span className="font-semibold text-emerald-700">{summary.completedTasks} Completed</span>
              {', '}
              <span className="font-semibold text-amber-700">{summary.pendingTasks} Pending</span>
            </span>
            {!isAeMember && (
              <select
                value={filterAeMember}
                onChange={(e) => setFilterAeMember(e.target.value)}
                aria-label="Filter by AE Member"
                className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white text-slate-800"
              >
                <option value="">All AE Members</option>
                {aeMembers.map((ae) => (
                  <option key={ae.email} value={ae.email}>
                    {ae.name}
                  </option>
                ))}
              </select>
            )}
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span className="font-medium">Mail Date:</span>
              <input
                type="date"
                value={todayYmd}
                min={todayYmd}
                max={todayYmd}
                readOnly
                onChange={() => setMailDate(getTodayYmd())}
                aria-label="Mail Date (Current Date Only)"
                className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-slate-50 text-slate-700 cursor-not-allowed"
              />
              <span className="text-[11px] text-slate-500">
                (Current Date · {mailDayTaskCount} task{mailDayTaskCount === 1 ? '' : 's'})
              </span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filters</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer disabled:opacity-60"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'xlsx' ? 'Exporting...' : 'Export Excel'}</span>
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => handleExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-700 hover:bg-slate-800 text-white rounded-lg cursor-pointer disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'csv' ? 'Exporting...' : 'Export CSV'}</span>
            </button>
            {!isAeMember && (
              <button
                type="button"
                onClick={() => setNotMentionedOpen(true)}
                title="View AE Members who have not submitted tasks"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg cursor-pointer whitespace-nowrap"
              >
                <AlertCircle className="w-3.5 h-3.5" />
                <span>Not Mentioned</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setMailModalOpen(true)}
              title={`Preview and draft Gmail for ${mailDisplayDate} (${mailDayTaskCount} task${mailDayTaskCount === 1 ? '' : 's'})`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Send Mail</span>
            </button>
          </div>
        </div>
      </section>

      <NotMentionedModal
        isOpen={notMentionedOpen}
        onClose={() => setNotMentionedOpen(false)}
        aeMembers={aeMembers}
        submittedTasks={tasks}
        startDate={filterStartDate}
        endDate={filterEndDate}
      />

      <TaskMailModal
        isOpen={mailModalOpen}
        onClose={() => setMailModalOpen(false)}
        mailDate={todayYmd}
        tasks={todayTasks}
        senderName={user.name}
      />

      {pendingConflictSubmit && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="same-time-alert-title"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white border border-amber-300 rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-amber-200 flex items-center gap-3 bg-amber-50">
              <div className="w-9 h-9 rounded-full bg-amber-100 border border-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-700" />
              </div>
              <div>
                <h3 id="same-time-alert-title" className="text-sm font-bold text-amber-950">
                  Same Time Alert — Task Already Exists
                </h3>
                <p className="text-xs text-amber-800">
                  A previous task is already scheduled in the selected time slot.
                </p>
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 text-xs text-slate-700">
              <div className="space-y-2">
                {pendingConflictSubmit.conflicts.map((c, cIdx) => (
                  <div
                    key={`${c.rowNumber}-${cIdx}`}
                    className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 space-y-1"
                  >
                    <div className="font-bold text-slate-900">
                      Task #{c.rowNumber} · {c.taskType} ({c.timing})
                    </div>
                    <div className="text-[11px] text-amber-900">
                      Overlaps with: {c.conflictSummaries.join('; ')}
                    </div>
                  </div>
                ))}
              </div>
              <p className="font-medium text-slate-800">
                Do you still want to add {pendingConflictSubmit.taskTypesLabel} at the same time?
              </p>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setPendingConflictSubmit(null);
                  setFormError(
                    'Task not added: another task already exists in that time slot. Please change the timing or confirm adding it at the same time.'
                  );
                }}
                className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
              >
                No, Change Time
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitPreparedTasks(pendingConflictSubmit.preparedTasks)}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                {submitting ? 'Submitting...' : 'Yes, Add Task Anyway'}
              </button>
            </div>
          </div>
        </div>
      )}

      {listError && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-xs text-red-800">
          {listError}
        </div>
      )}

      {/* Submitted Tasks Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="py-12 text-center text-xs text-slate-500">Loading submitted tasks...</div>
        ) : tasks.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            <ClipboardCheck className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            No tasks submitted matching the selected filters.
          </div>
        ) : (
          <div className="overflow-auto max-h-[68vh]">
            <table className="w-full text-xs text-left">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 text-slate-600 shadow-[0_1px_0_0_#e2e8f0]">
                <tr>
                  <th className="px-3 py-3 font-semibold whitespace-nowrap">#</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Task Date</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">AE Name</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Task Type</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Linked Observation</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Center Code</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Batch Code</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Trainer Name</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Batch Type</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Timing</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Description</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Status</th>
                  <th className="px-3.5 py-3 font-semibold whitespace-nowrap">Submitted At</th>
                  <th className="px-3.5 py-3 font-semibold text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {(() => {
                  const sortedSubmittedTasks = sortSubmittedTaskRows(tasks);
                  const submittedTaskNumberById = computeSubmittedTaskNumbers(sortedSubmittedTasks);
                  return sortedSubmittedTasks.map((t, rowIdx) => {
                    const canModify =
                      user.role === 'ADMIN' ||
                      user.role === 'AE_MANAGER' ||
                      isAeMember ||
                      t.ae_user_id === user.id ||
                      t.ae_email.toLowerCase() === user.email.toLowerCase();
                    const displayTiming = t.task_type === 'Other Activity' ? null : t.timing;
                    const displayTaskNum = submittedTaskNumberById.get(t.id) ?? rowIdx + 1;
                    const linkedObsTaskNum =
                      t.task_type === 'Backup Observation' && t.linked_observation_id
                        ? submittedTaskNumberById.get(t.linked_observation_id)
                        : undefined;
                    const rowStatusChoices = getStatusOptionsForTaskType(t.task_type);
                    return (
                      <tr key={t.id} className="hover:bg-slate-50 align-top">
                        <td className="px-3 py-3 font-mono tabular-nums text-slate-500 font-semibold whitespace-nowrap">
                          {displayTaskNum}
                        </td>
                        <td className="px-3.5 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {t.task_date}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-900">{t.ae_name}</div>
                          <div className="text-[11px] text-slate-500">{t.ae_email}</div>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getTaskTypeBadgeClass(
                              t.task_type
                            )}`}
                          >
                            {t.task_type}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          {t.task_type === 'Backup Observation' && t.linked_observation_label ? (
                            <span className="inline-flex items-center gap-1 text-indigo-800 font-semibold">
                              <Link2 className="w-3.5 h-3.5 shrink-0 text-indigo-600" />
                              <span>
                                {linkedObsTaskNum !== undefined
                                  ? `Task #${linkedObsTaskNum} · ${t.linked_observation_label}`
                                  : t.linked_observation_label}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3.5 py-3 font-mono text-slate-800 whitespace-nowrap">
                          {t.centre_code || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-3.5 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {t.batch_code || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-3.5 py-3 text-slate-800 whitespace-nowrap">
                          {t.trainer_name || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          {t.batch_type ? (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getBatchTypeBadgeClass(
                                t.batch_type
                              )}`}
                            >
                              {t.batch_type}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3.5 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {displayTiming || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-3.5 py-3 text-slate-700 min-w-[220px] max-w-md whitespace-pre-wrap">
                          {t.description || <span className="text-slate-400">—</span>}
                        </td>
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        {canModify ? (
                          <select
                            value={t.status || 'Pending'}
                            disabled={updatingStatusId === t.id}
                            onChange={(e) =>
                              handleToggleStatus(t, e.target.value as AeTaskStatus)
                            }
                            aria-label={`Status for task ${t.id}`}
                            className={`px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer focus:outline-none focus:ring-2 focus:ring-teal-600/30 ${getTaskStatusBadgeClass(
                              t.status
                            )}`}
                          >
                            {rowStatusChoices.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getTaskStatusBadgeClass(
                              t.status
                            )}`}
                          >
                            {t.status || 'Pending'}
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {t.created_at}
                      </td>
                      <td className="px-3.5 py-3 text-right whitespace-nowrap">
                        {canModify ? (
                          <button
                            type="button"
                            onClick={() => handleDeleteTask(t.id)}
                            title="Remove task"
                            className="inline-flex items-center gap-1 text-red-700 hover:text-red-900 font-medium cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                });
                })()}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

interface NotMentionedModalProps {
  isOpen: boolean;
  onClose: () => void;
  aeMembers: Array<{ email: string; name: string }>;
  submittedTasks: AeDailyTaskRow[];
  startDate: string;
  endDate: string;
}

function NotMentionedModal({
  isOpen,
  onClose,
  aeMembers,
  submittedTasks,
  startDate,
  endDate,
}: NotMentionedModalProps) {
  if (!isOpen) return null;

  const submittedEmails = new Set(submittedTasks.map((t) => t.ae_email.toLowerCase().trim()));
  const missingMembers = aeMembers.filter(
    (ae) => !submittedEmails.has(ae.email.toLowerCase().trim())
  );

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div>
            <h3 className="text-sm font-bold text-slate-900">AE Members Not Mentioned (Missing Tasks)</h3>
            <p className="text-xs text-slate-500">
              Period: {startDate || 'All'} to {endDate || 'All'} ({missingMembers.length} missing of {aeMembers.length} total)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3">
          {missingMembers.length === 0 ? (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-center text-xs text-emerald-800 font-medium">
              All AE Members have submitted tasks for the selected date range!
            </div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {missingMembers.map((m, idx) => (
                <div key={m.email} className="px-4 py-3 flex items-center justify-between hover:bg-slate-50">
                  <div className="flex items-center gap-3">
                    <span className="w-6 h-6 rounded-full bg-amber-100 text-amber-800 font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="text-xs font-bold text-slate-900">{m.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">{m.email}</div>
                    </div>
                  </div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                    No Task Logged
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
