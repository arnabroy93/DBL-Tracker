import mysql from 'mysql2/promise';
import {
  canonicalizeUserDisplayName,
  cleanString,
  isValidEmail,
  normalizeAeEmail,
  normalizeCode,
} from '../utils/normalize.ts';

export type BatchCategory = 'Pilot' | 'Control' | 'Pilot & Control';

export interface BatchTagInfo {
  batchCode: string;
  normalizedBatchCode: string;
  centreCode: string | null;
  normalizedCentreCode: string | null;
  isPilot: boolean;
  isControl: boolean;
  batchCategory: BatchCategory;
  pilotAeName: string | null;
  pilotAeKey: string | null;
  controlAeName: string | null;
  controlAeKey: string | null;
  aeNames: string[];
  aeKeys: string[];
}

export interface AeBatchSummary {
  aeKey: string;
  aeName: string;
  aeEmail: string | null;
  pilotBatchesCount: number;
  controlBatchesCount: number;
  pilotBatchCodes: string[];
  controlBatchCodes: string[];
  centres: string[];
}

export interface AeIdentityContext {
  resolveAeKey: (raw: string | null | undefined) => string | null;
  getAllKeysForAe: (raw: string | null | undefined) => string[];
  getAeDisplayName: (raw: string | null | undefined) => string;
  getAeEmail: (raw: string | null | undefined) => string | null;
  getBatchTag: (
    batchCode: string | null | undefined,
    centreCode?: string | null | undefined
  ) => BatchTagInfo | null;
  getAeBatchSummary: (raw: string | null | undefined) => AeBatchSummary | null;
  listAllAeIdentities: () => AeBatchSummary[];
  pilotBatches: Array<{
    centreCode: string | null;
    normalizedCentreCode: string | null;
    batchCode: string;
    normalizedBatchCode: string;
    aeName: string;
    aeKey: string;
    createdAt: string | null;
  }>;
  controlBatches: Array<{
    centreCode: string | null;
    normalizedCentreCode: string | null;
    batchCode: string;
    normalizedBatchCode: string;
    aeName: string;
    aeKey: string;
    createdAt: string | null;
  }>;
}

function toNameSignature(val: string): string {
  const trimmed = val.trim().toLowerCase();
  const base = trimmed.includes('@') ? trimmed.split('@')[0] : trimmed;
  return base
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function findUniqueFuzzyEmailMatch(
  sig: string,
  sigToEmails: Map<string, string[]>
): string | null {
  if (!sig) return null;
  const inputTokens = sig.split(' ').filter(Boolean);
  const inputCompact = inputTokens.join('');
  if (inputCompact.length < 6) return null;

  let bestDist = Infinity;
  let bestEmails: string[] = [];

  for (const [candSig, emails] of sigToEmails.entries()) {
    const candTokens = candSig.split(' ').filter(Boolean);
    const candCompact = candTokens.join('');
    if (!candCompact) continue;

    // Anchor check to prevent unrelated names from colliding
    if (inputTokens.length >= 2 && candTokens.length >= 2) {
      const firstMatch =
        inputTokens[0] === candTokens[0] ||
        (inputTokens[0].length >= 4 &&
          candTokens[0].length >= 4 &&
          levenshteinDistance(inputTokens[0], candTokens[0]) <= 1);
      if (!firstMatch) continue;
    } else if (inputTokens.length !== candTokens.length) {
      continue;
    }

    const maxLen = Math.max(inputCompact.length, candCompact.length);
    const maxAllowedDist = maxLen >= 18 ? 3 : maxLen >= 10 ? 2 : 1;
    if (Math.abs(inputCompact.length - candCompact.length) > maxAllowedDist) continue;

    const dist = levenshteinDistance(inputCompact, candCompact);
    const similarity = 1 - dist / maxLen;
    if (dist > maxAllowedDist || similarity < 0.85) continue;

    if (dist < bestDist) {
      bestDist = dist;
      bestEmails = [...emails];
    } else if (dist === bestDist) {
      for (const em of emails) {
        if (!bestEmails.includes(em)) bestEmails.push(em);
      }
    }
  }

  return bestEmails.length === 1 ? bestEmails[0] : null;
}

function formatNameCase(val: string): string {
  const s = val.trim().replace(/\s+/g, ' ');
  if (!s || isValidEmail(s.toLowerCase())) return s;
  if (s.toLowerCase() === 'arnab.roy') return 'arnab.roy';
  if (s.toLowerCase() === 'piem') return 'piem';
  // If already mixed case (not all lowercase and not all uppercase), keep as uploaded
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
  return s
    .split(' ')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ''))
    .join(' ');
}

function extractRawObservingAeFromJson(rawJsonVal: unknown): string | null {
  if (!rawJsonVal) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof rawJsonVal === 'string') {
    try {
      obj = JSON.parse(rawJsonVal) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (typeof rawJsonVal === 'object') {
    obj = rawJsonVal as Record<string, unknown>;
  }
  if (!obj) return null;
  for (const [k, v] of Object.entries(obj)) {
    const normK = k.trim().replace(/\s+/g, ' ').toLowerCase();
    if (normK === 'observing ae' || normK === 'ae name') {
      return cleanString(v);
    }
  }
  return null;
}

export async function loadAeIdentityContext(
  executor: Pick<mysql.Pool, 'query'>
): Promise<AeIdentityContext> {
  const [userRows, aeAlignRows, obsAeRows, pilotRows, controlRows] = await Promise.all([
    executor.query<mysql.RowDataPacket[]>(
      `SELECT name, email, role FROM users WHERE is_active = 1`
    ),
    executor.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT normalized_ae_email
       FROM ae_members
       WHERE is_active = 1 AND normalized_ae_email IS NOT NULL AND normalized_ae_email <> ''`
    ),
    executor.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT normalized_observer_email
       FROM dbl_observations
       WHERE is_active = 1 AND normalized_observer_email IS NOT NULL AND normalized_observer_email <> ''`
    ),
    executor.query<mysql.RowDataPacket[]>(
      `SELECT centre_code, normalized_centre_code, batch_code, normalized_batch_code,
              observing_ae, normalized_observing_ae, original_row_json,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM pilot_batches
       WHERE is_active = 1`
    ).catch(() => [[] as mysql.RowDataPacket[]]),
    executor.query<mysql.RowDataPacket[]>(
      `SELECT centre_code, normalized_centre_code, batch_code, normalized_batch_code,
              observing_ae, normalized_observing_ae, original_row_json,
              DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM control_batches
       WHERE is_active = 1`
    ).catch(() => [[] as mysql.RowDataPacket[]]),
  ]);

  const knownEmails = new Set<string>();
  const userNameToEmail = new Map<string, string>();
  const emailToUserName = new Map<string, string>();

  for (const u of userRows[0]) {
    const rawEmail = cleanString(u.email)?.toLowerCase() ?? null;
    const email = rawEmail ? normalizeAeEmail(rawEmail) || rawEmail : null;
    const role = String(u.role || '');
    const canonicalName = canonicalizeUserDisplayName(email, cleanString(u.name), role);
    const name = canonicalName || cleanString(u.name);
    if (email && isValidEmail(email)) {
      if (role === 'AE_MEMBER') {
        knownEmails.add(email);
      }
      if (name && !isValidEmail(name.toLowerCase())) {
        const cleanDisplay = formatNameCase(name);
        if (!emailToUserName.has(email)) {
          emailToUserName.set(email, cleanDisplay);
        }
        const normName = normalizeAeEmail(name);
        if (normName && (role === 'AE_MEMBER' || knownEmails.has(email))) {
          if (!userNameToEmail.has(normName)) {
            userNameToEmail.set(normName, email);
          }
        }
      }
    }
  }

  for (const r of aeAlignRows[0]) {
    const email = normalizeAeEmail(r.normalized_ae_email);
    if (email && isValidEmail(email)) knownEmails.add(email);
  }
  for (const r of obsAeRows[0]) {
    const email = normalizeAeEmail(r.normalized_observer_email);
    if (email && isValidEmail(email)) knownEmails.add(email);
  }

  const allPilotControlRows = [...pilotRows[0], ...controlRows[0]];
  for (const r of allPilotControlRows) {
    const normObsAe = normalizeAeEmail(r.normalized_observing_ae || r.observing_ae);
    if (normObsAe && isValidEmail(normObsAe)) {
      knownEmails.add(normObsAe);
    }
  }

  // Re-index all users whose email is in knownEmails so ADMIN/AE_MANAGER names also map if they observe
  for (const u of userRows[0]) {
    const rawEmail = cleanString(u.email)?.toLowerCase() ?? null;
    const email = rawEmail ? normalizeAeEmail(rawEmail) || rawEmail : null;
    const role = String(u.role || '');
    const canonicalName = canonicalizeUserDisplayName(email, cleanString(u.name), role);
    const name = canonicalName || cleanString(u.name);
    if (email && knownEmails.has(email) && name && !isValidEmail(name.toLowerCase())) {
      const cleanDisplay = formatNameCase(name);
      emailToUserName.set(email, cleanDisplay);
      const normName = normalizeAeEmail(name);
      if (normName && !userNameToEmail.has(normName)) {
        userNameToEmail.set(normName, email);
      }
    }
  }

  const sigToEmails = new Map<string, string[]>();
  for (const email of knownEmails) {
    const sig = toNameSignature(email);
    if (!sig) continue;
    const existing = sigToEmails.get(sig) || [];
    if (!existing.includes(email)) existing.push(email);
    sigToEmails.set(sig, existing);
  }

  const rawAliasesByKey = new Map<string, Set<string>>();
  const keyToDisplayName = new Map<string, string>();
  const keyToEmail = new Map<string, string>();
  const unmappedSigToKey = new Map<string, string>();

  const registerAlias = (canonicalKey: string, rawVal: string | null | undefined) => {
    const cleanedLower = cleanString(rawVal)?.toLowerCase();
    if (!rawAliasesByKey.has(canonicalKey)) {
      rawAliasesByKey.set(canonicalKey, new Set([canonicalKey]));
    }
    if (cleanedLower) {
      rawAliasesByKey.get(canonicalKey)!.add(cleanedLower);
    }
  };

  const resolveAeKey = (raw: string | null | undefined): string | null => {
    const cleaned = cleanString(raw);
    if (!cleaned) return null;
    const rawLower = cleaned.toLowerCase().replace(/\s+/g, ' ');
    const norm = normalizeAeEmail(cleaned);
    if (!norm) return null;

    if (isValidEmail(norm)) {
      registerAlias(norm, norm);
      registerAlias(norm, rawLower);
      if (!keyToEmail.has(norm)) keyToEmail.set(norm, norm);
      return norm;
    }

    const fromUser = userNameToEmail.get(norm);
    if (fromUser) {
      registerAlias(fromUser, norm);
      registerAlias(fromUser, rawLower);
      keyToEmail.set(fromUser, fromUser);
      return fromUser;
    }

    const sig = toNameSignature(norm);
    const sigMatches = sig ? sigToEmails.get(sig) || [] : [];
    if (sigMatches.length === 1) {
      const matchedEmail = sigMatches[0];
      registerAlias(matchedEmail, norm);
      registerAlias(matchedEmail, rawLower);
      keyToEmail.set(matchedEmail, matchedEmail);
      return matchedEmail;
    }

    const fuzzyMatchedEmail = findUniqueFuzzyEmailMatch(sig, sigToEmails);
    if (fuzzyMatchedEmail) {
      registerAlias(fuzzyMatchedEmail, norm);
      registerAlias(fuzzyMatchedEmail, rawLower);
      keyToEmail.set(fuzzyMatchedEmail, fuzzyMatchedEmail);
      return fuzzyMatchedEmail;
    }

    if (sig && unmappedSigToKey.has(sig)) {
      const existingUnmapped = unmappedSigToKey.get(sig)!;
      registerAlias(existingUnmapped, norm);
      registerAlias(existingUnmapped, rawLower);
      return existingUnmapped;
    }

    if (sig) unmappedSigToKey.set(sig, norm);
    registerAlias(norm, norm);
    registerAlias(norm, rawLower);
    return norm;
  };

  // Seed display names from users first
  for (const [email, name] of emailToUserName.entries()) {
    keyToDisplayName.set(email, name);
    keyToEmail.set(email, email);
    const normName = normalizeAeEmail(name);
    if (normName) registerAlias(email, normName);
  }

  // Register raw DB observer/alignment aliases before resolving batch rows
  for (const r of aeAlignRows[0]) {
    const rawDb = cleanString(r.normalized_ae_email)?.toLowerCase();
    const key = resolveAeKey(rawDb);
    if (key && rawDb) registerAlias(key, rawDb);
  }
  for (const r of obsAeRows[0]) {
    const rawDb = cleanString(r.normalized_observer_email)?.toLowerCase();
    const key = resolveAeKey(rawDb);
    if (key && rawDb) registerAlias(key, rawDb);
  }

  // Seed display names and aliases from pilot_batches & control_batches Observing AE
  const parseBatchRow = (r: mysql.RowDataPacket) => {
    const rawFromJson = extractRawObservingAeFromJson(r.original_row_json);
    const rawStored = cleanString(r.observing_ae);
    const rawObservingAe =
      rawFromJson && !isValidEmail(rawFromJson.toLowerCase())
        ? rawFromJson
        : rawStored || rawFromJson || cleanString(r.normalized_observing_ae) || '';

    const rawDbNorm = cleanString(r.normalized_observing_ae)?.toLowerCase();
    const normObservingAe = normalizeAeEmail(r.normalized_observing_ae || rawObservingAe);
    const aeKey =
      resolveAeKey(rawObservingAe) ||
      resolveAeKey(rawDbNorm) ||
      resolveAeKey(normObservingAe) ||
      normObservingAe ||
      '';

    if (aeKey) {
      if (rawDbNorm) registerAlias(aeKey, rawDbNorm);
      if (normObservingAe) registerAlias(aeKey, normObservingAe);
    }

    // Prefer existing user display name or email over dotted typo usernames (e.g. "biswajit.chakroborty")
    const canonicalBatchDisplay =
      aeKey && isValidEmail(aeKey)
        ? canonicalizeUserDisplayName(aeKey, rawObservingAe)
        : rawObservingAe;
    const isDottedUsername = Boolean(
      canonicalBatchDisplay &&
        /^[^\s@]+\.[^\s@]+$/.test(canonicalBatchDisplay) &&
        !isValidEmail(canonicalBatchDisplay.toLowerCase()) &&
        canonicalBatchDisplay.toLowerCase() !== 'arnab.roy'
    );
    const isSpacedHumanName = Boolean(
      canonicalBatchDisplay && /\s/.test(canonicalBatchDisplay) && !isValidEmail(canonicalBatchDisplay.toLowerCase())
    );

    if (aeKey && isValidEmail(aeKey)) {
      if ((isSpacedHumanName || canonicalBatchDisplay.toLowerCase() === 'arnab.roy' || canonicalBatchDisplay.toLowerCase() === 'piem') && !emailToUserName.has(aeKey) && !keyToDisplayName.has(aeKey)) {
        keyToDisplayName.set(aeKey, formatNameCase(canonicalBatchDisplay));
      }
    } else if (canonicalBatchDisplay && !isValidEmail(canonicalBatchDisplay.toLowerCase()) && !isDottedUsername) {
      if (aeKey && !keyToDisplayName.has(aeKey)) {
        keyToDisplayName.set(aeKey, formatNameCase(canonicalBatchDisplay));
      }
    } else if (canonicalBatchDisplay && !isValidEmail(canonicalBatchDisplay.toLowerCase()) && aeKey && !isValidEmail(aeKey) && !keyToDisplayName.has(aeKey)) {
      keyToDisplayName.set(aeKey, formatNameCase(canonicalBatchDisplay));
    }

    const displayAeName =
      (aeKey && keyToDisplayName.get(aeKey)) ||
      (aeKey && isValidEmail(aeKey) ? aeKey : formatNameCase(canonicalBatchDisplay) || aeKey);

    const batchCode = cleanString(r.batch_code) || '';
    const normBatch = normalizeCode(r.normalized_batch_code || batchCode) || '';
    const centreCode = cleanString(r.centre_code);
    const normCentre = normalizeCode(r.normalized_centre_code || centreCode);

    return {
      centreCode,
      normalizedCentreCode: normCentre,
      batchCode,
      normalizedBatchCode: normBatch,
      aeName: displayAeName || aeKey,
      aeKey,
      createdAt: r.created_at ? String(r.created_at) : null,
    };
  };

  const pilotBatches = pilotRows[0].map(parseBatchRow).filter((b) => Boolean(b.normalizedBatchCode));
  const controlBatches = controlRows[0].map(parseBatchRow).filter((b) => Boolean(b.normalizedBatchCode));

  // Ensure every known email also registers its own name signature in aliases
  for (const email of knownEmails) {
    registerAlias(email, email);
    keyToEmail.set(email, email);
    const name = keyToDisplayName.get(email);
    if (name) {
      const normName = normalizeAeEmail(name);
      if (normName) registerAlias(email, normName);
    }
  }

  const getAeDisplayName = (raw: string | null | undefined): string => {
    const cleaned = cleanString(raw);
    if (!cleaned) return '';
    const key = resolveAeKey(cleaned);
    if (key && keyToDisplayName.has(key)) {
      return keyToDisplayName.get(key)!;
    }
    if (!isValidEmail(cleaned.toLowerCase())) {
      return formatNameCase(cleaned);
    }
    return key || cleaned.toLowerCase();
  };

  const getAeEmail = (raw: string | null | undefined): string | null => {
    const key = resolveAeKey(raw);
    if (!key) return null;
    if (keyToEmail.has(key)) return keyToEmail.get(key)!;
    return isValidEmail(key) ? key : null;
  };

  const getAllKeysForAe = (raw: string | null | undefined): string[] => {
    const key = resolveAeKey(raw);
    if (!key) return [];
    const set = new Set<string>(rawAliasesByKey.get(key) || [key]);
    const normRaw = normalizeAeEmail(raw);
    if (normRaw) set.add(normRaw);
    set.add(key);
    return Array.from(set);
  };

  // Build batch tag lookup: exact (batch|centre) and batch-only
  interface MutableBatchTag {
    batchCode: string;
    normalizedBatchCode: string;
    centreCode: string | null;
    normalizedCentreCode: string | null;
    isPilot: boolean;
    isControl: boolean;
    pilotAeName: string | null;
    pilotAeKey: string | null;
    controlAeName: string | null;
    controlAeKey: string | null;
  }

  const exactBatchMap = new Map<string, MutableBatchTag>();
  const batchOnlyMap = new Map<string, MutableBatchTag>();

  const upsertBatchTag = (
    targetMap: Map<string, MutableBatchTag>,
    mapKey: string,
    b: ReturnType<typeof parseBatchRow>,
    kind: 'PILOT' | 'CONTROL'
  ) => {
    let entry = targetMap.get(mapKey);
    if (!entry) {
      entry = {
        batchCode: b.batchCode,
        normalizedBatchCode: b.normalizedBatchCode,
        centreCode: b.centreCode,
        normalizedCentreCode: b.normalizedCentreCode,
        isPilot: false,
        isControl: false,
        pilotAeName: null,
        pilotAeKey: null,
        controlAeName: null,
        controlAeKey: null,
      };
      targetMap.set(mapKey, entry);
    }
    if (kind === 'PILOT') {
      entry.isPilot = true;
      if (b.aeName) entry.pilotAeName = getAeDisplayName(b.aeKey || b.aeName);
      if (b.aeKey) entry.pilotAeKey = b.aeKey;
    } else {
      entry.isControl = true;
      if (b.aeName) entry.controlAeName = getAeDisplayName(b.aeKey || b.aeName);
      if (b.aeKey) entry.controlAeKey = b.aeKey;
    }
  };

  for (const b of pilotBatches) {
    if (b.normalizedCentreCode) {
      upsertBatchTag(exactBatchMap, `${b.normalizedBatchCode}|${b.normalizedCentreCode}`, b, 'PILOT');
    }
    upsertBatchTag(batchOnlyMap, b.normalizedBatchCode, b, 'PILOT');
  }
  for (const b of controlBatches) {
    if (b.normalizedCentreCode) {
      upsertBatchTag(exactBatchMap, `${b.normalizedBatchCode}|${b.normalizedCentreCode}`, b, 'CONTROL');
    }
    upsertBatchTag(batchOnlyMap, b.normalizedBatchCode, b, 'CONTROL');
  }

  const finalizeBatchTag = (m: MutableBatchTag): BatchTagInfo => {
    const batchCategory: BatchCategory =
      m.isPilot && m.isControl
        ? 'Pilot & Control'
        : m.isPilot
          ? 'Pilot'
          : 'Control';
    const aeNames = Array.from(
      new Set([m.pilotAeName, m.controlAeName].filter((v): v is string => Boolean(v)))
    );
    const aeKeys = Array.from(
      new Set([m.pilotAeKey, m.controlAeKey].filter((v): v is string => Boolean(v)))
    );
    return {
      ...m,
      batchCategory,
      aeNames,
      aeKeys,
    };
  };

  const finalizedExactMap = new Map<string, BatchTagInfo>();
  for (const [k, v] of exactBatchMap.entries()) finalizedExactMap.set(k, finalizeBatchTag(v));
  const finalizedBatchOnlyMap = new Map<string, BatchTagInfo>();
  for (const [k, v] of batchOnlyMap.entries()) finalizedBatchOnlyMap.set(k, finalizeBatchTag(v));

  const getBatchTag = (
    batchCode: string | null | undefined,
    centreCode?: string | null | undefined
  ): BatchTagInfo | null => {
    const normBatch = normalizeCode(batchCode);
    if (!normBatch) return null;
    const normCentre = normalizeCode(centreCode);
    if (normCentre) {
      const exact = finalizedExactMap.get(`${normBatch}|${normCentre}`);
      if (exact) return exact;
    }
    return finalizedBatchOnlyMap.get(normBatch) ?? null;
  };

  // Build per-AE batch summary
  const aeBatchMap = new Map<
    string,
    {
      aeKey: string;
      pilotSet: Set<string>;
      controlSet: Set<string>;
      centreSet: Set<string>;
    }
  >();

  const ensureAeEntry = (aeKey: string) => {
    if (!aeBatchMap.has(aeKey)) {
      aeBatchMap.set(aeKey, {
        aeKey,
        pilotSet: new Set<string>(),
        controlSet: new Set<string>(),
        centreSet: new Set<string>(),
      });
    }
    return aeBatchMap.get(aeKey)!;
  };

  for (const email of knownEmails) {
    ensureAeEntry(email);
  }
  for (const b of pilotBatches) {
    if (!b.aeKey) continue;
    const entry = ensureAeEntry(b.aeKey);
    entry.pilotSet.add(b.normalizedBatchCode);
    if (b.normalizedCentreCode) entry.centreSet.add(b.normalizedCentreCode);
  }
  for (const b of controlBatches) {
    if (!b.aeKey) continue;
    const entry = ensureAeEntry(b.aeKey);
    entry.controlSet.add(b.normalizedBatchCode);
    if (b.normalizedCentreCode) entry.centreSet.add(b.normalizedCentreCode);
  }

  const getAeBatchSummary = (raw: string | null | undefined): AeBatchSummary | null => {
    const key = resolveAeKey(raw);
    if (!key) return null;
    const entry = aeBatchMap.get(key);
    return {
      aeKey: key,
      aeName: getAeDisplayName(key),
      aeEmail: getAeEmail(key),
      pilotBatchesCount: entry ? entry.pilotSet.size : 0,
      controlBatchesCount: entry ? entry.controlSet.size : 0,
      pilotBatchCodes: entry ? Array.from(entry.pilotSet).sort() : [],
      controlBatchCodes: entry ? Array.from(entry.controlSet).sort() : [],
      centres: entry ? Array.from(entry.centreSet).sort() : [],
    };
  };

  const listAllAeIdentities = (): AeBatchSummary[] => {
    return Array.from(aeBatchMap.keys())
      .map((k) => getAeBatchSummary(k)!)
      .sort((a, b) => a.aeName.localeCompare(b.aeName));
  };

  return {
    resolveAeKey,
    getAllKeysForAe,
    getAeDisplayName,
    getAeEmail,
    getBatchTag,
    getAeBatchSummary,
    listAllAeIdentities,
    pilotBatches,
    controlBatches,
  };
}
