export type UserRole = 'ADMIN' | 'AE_MANAGER' | 'AE_MEMBER';

export type DatasetType = 'DBL_OBSERVATION' | 'SESSION_SCHEDULED' | 'AE_ALIGNMENT' | 'PILOT_BATCHES' | 'CONTROL_BATCHES';

export type NavSection =
  | 'dashboard'
  | 'uploads'
  | 'observations'
  | 'ae-members'
  | 'trainers'
  | 'sessions'
  | 'centre-state'
  | 'exceptions'
  | 'reports'
  | 'users'
  | 'settings';

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  state: string | null;
  centre_code: string | null;
}

export interface AuthStatusResponse {
  mysqlConfigured: boolean;
  mysqlConnected: boolean;
  mysqlVersion?: string;
  mysqlError?: string;
  hasAdminUser: boolean;
  bootstrapPasscodeConfigured: boolean;
}

export interface GlobalFilters {
  startDate: string;
  endDate: string;
  month: string;
  year: string;
  state: string;
  centreCode: string;
  aeMember: string;
  trainer: string;
  batchCode: string;
  programName: string;
  observationType: string;
  matchingStatus: string;
}

export interface FilterOptions {
  states: string[];
  centres: string[];
  aeMembers: Array<{ email: string; name?: string; manager: string | null }>;
  trainers: Array<{ email: string; name: string }>;
  programs: string[];
  observationTypes: string[];
}

export interface UploadPreviewResponse {
  previewId: string;
  datasetType: DatasetType;
  filename: string;
  sheetName: string;
  fileSizeBytes: number;
  headerValidation: {
    originalHeaders: string[];
    matchedExpectedHeaders: string[];
    missingMandatoryHeaders: string[];
    missingOptionalHeaders: string[];
    unexpectedHeaders: string[];
    isValid: boolean;
  };
  summary: {
    totalRows: number;
    validRows: number;
    duplicateRows: number;
    invalidRows: number;
  };
  sampleRows: Array<{
    rowNumber: number;
    status: 'VALID' | 'DUPLICATE' | 'INVALID';
    reason: string | null;
    raw: Record<string, unknown>;
  }>;
  rejectedPreview: Array<{
    rowNumber: number;
    status: 'VALID' | 'DUPLICATE' | 'INVALID';
    reason: string | null;
  }>;
}

export interface ImportSummaryResponse {
  uploadId: number;
  uploadUuid: string;
  datasetType: DatasetType;
  importMode: 'INCREMENTAL' | 'FULL_REFRESH';
  filename: string;
  totalRows: number;
  importedRows: number;
  duplicateRows: number;
  rejectedRows: number;
  status: string;
  matchingSummary: {
    processedObservations: number;
    confirmed: number;
    partial: number;
    unmatched: number;
    exceptionsGenerated: number;
  };
}

export interface AeMemberDashboardStats {
  aeEmail: string;
  aeName: string;
  dblObservations: number;
  nonDblObservations: number;
  totalObservations: number;
  pilotObservations: number;
  controlObservations: number;
  pilotBatchesCount: number;
  controlBatchesCount: number;
  nonPilotBatchesCount: number;
}

export interface DashboardSummary {
  kpis: {
    totalObservations: number;
    totalAeMembers: number;
    totalTrainers: number;
    totalScheduledClasses: number;
    matchedObservations: number;
    unmatchedObservations: number;
    uniqueTrainersObserved: number;
    aeMembersConductedObservations: number;
    avgDblPercentage: number | null;
    eligibleConductedClasses: number;
    uniqueObservedSessions: number;
    observationCoveragePercentage: number;
  };
  aeMemberDashboard?: AeMemberDashboardStats | null;
  charts: {
    aeMemberObservations: Array<{ aeEmail: string; label: string; observations: number; matched: number; uniqueTrainers: number }>;
    trainerObservations: Array<{ trainerEmail: string; trainerName: string; observations: number; avgScorePct: number | null }>;
    monthlyTrend: Array<{ monthKey: string; monthLabel: string; observations: number; matched: number; uniqueTrainers: number }>;
    centreAnalysis: Array<{ centreCode: string; observations: number; matched: number; avgScorePct: number | null }>;
    stateAnalysis: Array<{ state: string; observations: number; matched: number; uniqueTrainers: number }>;
    matchingStatusDistribution: Array<{ status: string; count: number }>;
    scheduledCoverage: Array<{ name: string; count: number }>;
  };
}
