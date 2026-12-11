import { normalizeHeaderKey } from './normalize.ts';

export type DatasetType = 'DBL_OBSERVATION' | 'SESSION_SCHEDULED' | 'AE_ALIGNMENT' | 'PILOT_BATCHES' | 'CONTROL_BATCHES' | 'AE_TRACKING';

export const EXPECTED_HEADERS: Record<DatasetType, string[]> = {
  DBL_OBSERVATION: [
    'Conc',
    'Submission Date',
    'Submission Time',
    'Email Address',
    'Observation Date',
    'Faculty members email id',
    'Module Name',
    'CMIS Batch Code',
    'Number of students attending the class',
    'Centre Code',
    'Please write the topic:',
    'Session readiness',
    'Objective Achievement',
    'English Focused Clear Communication',
    'Inclusive participation',
    'Time management',
    'Self-learning discipline and formative assessment completion',
    'Use of prior knowledge',
    'Independent problem-solving before explanation',
    'Uses AI purposefully',
    'Context Set up',
    'Need extraction',
    'Guided Handling',
    'Open Ended Questioning and Probing',
    'Relevant activity-based facilitation',
    'Reflection and transfer',
    'CFU through reasoning or performance evidence',
    'Subject accuracy and preparedness',
    'Terminology and jargon scaffolding',
    'Total Target',
    'Total NA',
    'Final Target',
    'Total Achieved',
    'Total Achieved %',
    'Facilitation Skills %',
    'Independent Learning & Exploration %',
    'Discovery-Based Learning Practice %',
    'Validation, Application & Transfer %',
    'Subject Matter Expertise %',
    'Observation type',
    'Did you interact with students',
    'Total number of students present during the interaction',
    'Number of students who actively responded / interacted during the discussion',
    'Remarks if any:',
    'Percentage of interacted student',
    'The overall experience of the interaction',
  ],
  SESSION_SCHEDULED: [
    'Slot Date',
    'FM email id',
    'Batch Code',
    'Actual Center Code',
    'Program Name',
    'G-meet ID',
    'Batch Status',
    'Actual Status',
    'Schedule Clsss start time',
    'Actual Class Started',
    'Schedule Clsss end time',
    'Actual Class ended',
    'class_link',
    'Form Status',
  ],
  AE_ALIGNMENT: [
    "Trainer's Name",
    "Trainer's Email id",
    'EMP Code',
    'Role',
    'State',
    'Center Code',
    'Reporting Manager /AE SPOC',
    'EMP Code of Manager',
    'Dotted Line Reporting',
    'AE Email ID',
    'Latest Grade (Q1 Extended)',
    'Funder Name',
    'DOJ',
    'Emp_Name & ID',
    'Dotted Line Reporting Email ID',
    'DBL Training Completed (Yes/No)',
    'Foucus Trainer (Yes/No)',
  ],
  PILOT_BATCHES: [
    'Centre Code',
    'Batch Code',
    'Observing AE',
  ],
  CONTROL_BATCHES: [
    'Centre Code',
    'Batch Code',
    'Observing AE',
  ],
  AE_TRACKING: [
    'Center Code',
    'Funder Name',
    'Programname',
    'Assigned Trainers',
    'Assigned AE',
    'RM / SH / ZH',
    'Batch Code',
    'Course Code',
    'Batch Start Date',
    'Batch Initial Start Date',
    'Batch Initial End Date',
    'Batch End Date',
    'Batch Actual End Date',
    'Batch Status',
    'Batch Validation Status',
    'Student Code',
    'Enrollment Status',
    'Dropout(modified)',
    'Email verification status',
    'Final Exam Marks',
    'Placement Type',
    'Joining Date',
    'Exam Schedule Date',
    'ILT completion%',
    'ILT_as_on_Joining_Date',
    'FM Class Completion % (Running)',
    'Running Attendance %',
    'Beneficiary Class Attendance %',
    'Exception taken Incomplete Attendance',
    'Exception Taken Incomplete Module',
    'Validation Status Student wise',
    'Validation done by',
    'Special Case',
  ],
};

export const MANDATORY_HEADERS: Record<DatasetType, string[]> = {
  DBL_OBSERVATION: [
    'Email Address',
    'Observation Date',
    'Faculty members email id',
    'CMIS Batch Code',
  ],
  SESSION_SCHEDULED: [
    'Slot Date',
    'FM email id',
    'Batch Code',
  ],
  AE_ALIGNMENT: [
    "Trainer's Name",
    "Trainer's Email id",
    'AE Email ID',
  ],
  PILOT_BATCHES: [
    'Centre Code',
    'Batch Code',
    'Observing AE',
  ],
  CONTROL_BATCHES: [
    'Centre Code',
    'Batch Code',
    'Observing AE',
  ],
  AE_TRACKING: [
    'Center Code',
    'Batch Code',
    'Batch Status',
  ],
};

export interface HeaderValidationResult {
  originalHeaders: string[];
  matchedExpectedHeaders: string[];
  missingMandatoryHeaders: string[];
  missingOptionalHeaders: string[];
  unexpectedHeaders: string[];
  isValid: boolean;
  headerLookup: Record<string, string>; // normalized_expected_key -> exact_original_header
}

export function validateHeaders(datasetType: DatasetType, originalHeaders: string[]): HeaderValidationResult {
  const expected = EXPECTED_HEADERS[datasetType];
  const mandatorySet = new Set(MANDATORY_HEADERS[datasetType].map(normalizeHeaderKey));
  const expectedNormToOriginal = new Map<string, string>();
  for (const h of expected) {
    expectedNormToOriginal.set(normalizeHeaderKey(h), h);
  }

  const uploadedNormToOriginal = new Map<string, string>();
  const unexpectedHeaders: string[] = [];
  const matchedExpectedHeaders: string[] = [];

  for (const rawHeader of originalHeaders) {
    const norm = normalizeHeaderKey(rawHeader);
    if (!norm) continue;
    if (!uploadedNormToOriginal.has(norm)) {
      uploadedNormToOriginal.set(norm, rawHeader);
    }
    if (expectedNormToOriginal.has(norm)) {
      matchedExpectedHeaders.push(rawHeader);
    } else {
      unexpectedHeaders.push(rawHeader);
    }
  }

  const missingMandatoryHeaders: string[] = [];
  const missingOptionalHeaders: string[] = [];

  for (const exp of expected) {
    const norm = normalizeHeaderKey(exp);
    if (!uploadedNormToOriginal.has(norm)) {
      if (mandatorySet.has(norm)) {
        missingMandatoryHeaders.push(exp);
      } else {
        missingOptionalHeaders.push(exp);
      }
    }
  }

  const headerLookup: Record<string, string> = {};
  for (const [norm, orig] of uploadedNormToOriginal.entries()) {
    headerLookup[norm] = orig;
  }

  return {
    originalHeaders,
    matchedExpectedHeaders,
    missingMandatoryHeaders,
    missingOptionalHeaders,
    unexpectedHeaders,
    isValid: missingMandatoryHeaders.length === 0,
    headerLookup,
  };
}

export function getCellByHeader(
  rowObj: Record<string, unknown>,
  headerLookup: Record<string, string>,
  expectedHeaderName: string,
  aliases: string[] = []
): unknown {
  const candidates = [expectedHeaderName, ...aliases];
  for (const candidate of candidates) {
    const norm = normalizeHeaderKey(candidate);
    const actualKey = headerLookup[norm];
    if (actualKey) return rowObj[actualKey];
  }
  return undefined;
}
