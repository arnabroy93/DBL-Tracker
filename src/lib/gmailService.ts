import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.metadata',
] as const;

const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);

function createGoogleProvider(promptMode?: string): GoogleAuthProvider {
  const p = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    p.addScope(scope);
  }
  if (promptMode) {
    p.setCustomParameters({ prompt: promptMode });
  }
  return p;
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedGoogleUser: User | null = null;

export function initGmailAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      cachedGoogleUser = user;
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.();
      }
    } else {
      cachedGoogleUser = null;
      cachedAccessToken = null;
      onAuthFailure?.();
    }
  });
}

function formatFirebaseAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  if (code === 'auth/popup-blocked') {
    return 'Google sign-in popup was blocked by your browser. Please allow popups for this site and click Create Draft in Gmail again.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Google sign-in popup was closed before completing authorization. Please try again.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'Sign-in request was cancelled. Please try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Domain "${window.location.hostname}" is not authorized for Google Sign-In in Firebase Authentication.`;
  }
  if (err instanceof Error) return err.message;
  return 'Failed to sign in with Google.';
}

export async function googleSignIn(
  forceSelectAccount = false,
  forceConsent = false
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    const promptMode = forceConsent
      ? 'consent select_account'
      : forceSelectAccount
      ? 'select_account'
      : undefined;
    const provider = createGoogleProvider(promptMode);
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google sign-in succeeded, but no Gmail access token was returned. Please grant Gmail permission and try again.'
      );
    }
    cachedAccessToken = credential.accessToken;
    cachedGoogleUser = result.user;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: unknown) {
    throw new Error(formatFirebaseAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

export function getAccessToken(): string | null {
  return cachedAccessToken;
}

export function getGoogleUser(): User | null {
  return cachedGoogleUser;
}

export async function logoutGmail(): Promise<void> {
  cachedAccessToken = null;
  cachedGoogleUser = null;
  await auth.signOut();
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function wrapBase64(b64: string, lineLen = 76): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += lineLen) {
    lines.push(b64.slice(i, i + lineLen));
  }
  return lines.join('\r\n');
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return uint8ToBase64(bytes);
}

function toBase64Url(bytes: Uint8Array): string {
  return uint8ToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function encodeRfc2047Subject(subject: string): string {
  // Split by Unicode code points so multi-byte characters are never cut mid-sequence,
  // keeping each RFC 2047 encoded-word <= 75 chars: =?UTF-8?B?<max 60 b64 chars>?=
  const chunks: string[] = [];
  let current = '';
  for (const ch of Array.from(subject)) {
    const next = current + ch;
    if (utf8ToBase64(next).length > 60 && current.length > 0) {
      chunks.push(`=?UTF-8?B?${utf8ToBase64(current)}?=`);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current.length > 0) {
    chunks.push(`=?UTF-8?B?${utf8ToBase64(current)}?=`);
  }
  return chunks.join('\r\n ');
}

function sanitizeFilename(name: string): string {
  return name.replace(/["\r\n\\]/g, '_');
}

export interface MimeBuildInput {
  from?: string | null;
  to: string;
  cc?: string | null;
  subject: string;
  plainText: string;
  htmlBody: string;
  attachments?: File[];
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
}

async function buildMimeRawBase64Url(input: MimeBuildInput): Promise<string> {
  const rand = Math.random().toString(36).slice(2, 10);
  const altBoundary = `alt_boundary_${Date.now()}_${rand}`;
  const mixBoundary = `mix_boundary_${Date.now()}_${rand}`;

  const altParts = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(utf8ToBase64(input.plainText)),
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(utf8ToBase64(input.htmlBody)),
    `--${altBoundary}--`,
  ];

  const baseHeaders: string[] = [];
  if (input.from && input.from.includes('@')) {
    baseHeaders.push(`From: ${input.from}`);
  }
  baseHeaders.push(`To: ${input.to}`);
  if (input.cc && input.cc.trim().includes('@')) {
    baseHeaders.push(`Cc: ${input.cc.trim()}`);
  }
  baseHeaders.push(
    `Subject: ${encodeRfc2047Subject(input.subject)}`,
    'MIME-Version: 1.0'
  );
  if (input.inReplyTo) {
    baseHeaders.push(`In-Reply-To: ${input.inReplyTo}`);
  }
  if (input.references || input.inReplyTo) {
    baseHeaders.push(`References: ${input.references || input.inReplyTo}`);
  }

  const files = input.attachments || [];
  let mimeLines: string[];

  if (files.length === 0) {
    mimeLines = [
      ...baseHeaders,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      ...altParts,
    ];
  } else {
    const attachmentParts: string[] = [];
    for (const file of files) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const contentType = file.type || 'application/octet-stream';
      const safeName = sanitizeFilename(file.name || 'tracker');
      attachmentParts.push(
        `--${mixBoundary}`,
        `Content-Type: ${contentType}; name="${safeName}"`,
        `Content-Disposition: attachment; filename="${safeName}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(uint8ToBase64(buf))
      );
    }

    mimeLines = [
      ...baseHeaders,
      `Content-Type: multipart/mixed; boundary="${mixBoundary}"`,
      '',
      `--${mixBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      ...altParts,
      ...attachmentParts,
      `--${mixBoundary}--`,
    ];
  }

  const rawString = mimeLines.join('\r\n');
  const rawBytes = new TextEncoder().encode(rawString);
  return toBase64Url(rawBytes);
}

export interface GmailMessageMetadata {
  messageId: string;
  threadId: string;
  rfcMessageId: string | null;
  references: string | null;
  subject: string;
  to: string;
  dateHeader: string;
  internalDateMs: number | null;
}

export async function fetchMessageThreadMetadata(
  accessToken: string,
  messageId: string
): Promise<GmailMessageMetadata | null> {
  try {
    const params = new URLSearchParams({ format: 'metadata' });
    for (const h of ['Message-ID', 'References', 'Subject', 'To', 'Date']) {
      params.append('metadataHeaders', h);
    }
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      id?: string;
      threadId?: string;
      internalDate?: string;
      payload?: { headers?: Array<{ name?: string; value?: string }> };
    };
    const headers = data.payload?.headers || [];
    const getHeader = (name: string) =>
      headers.find((h) => (h.name || '').toLowerCase() === name.toLowerCase())?.value || '';

    return {
      messageId: String(data.id || messageId),
      threadId: String(data.threadId || ''),
      rfcMessageId: getHeader('Message-ID') || null,
      references: getHeader('References') || null,
      subject: getHeader('Subject') || '',
      to: getHeader('To') || '',
      dateHeader: getHeader('Date') || '',
      internalDateMs: data.internalDate ? Number(data.internalDate) : null,
    };
  } catch {
    return null;
  }
}

function toLocalYmd(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeSubjectForThreadMatch(s: string): string {
  return s
    .replace(/^(re:\s*)+/i, '')
    .replace(/[\u2013\u2014-]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface SentThreadLookupResult {
  thread: {
    gmailThreadId: string;
    lastGmailMessageId: string;
    lastRfcMessageId: string | null;
    referencesHeader: string | null;
    subject: string;
    rootInternalDateMs?: number | null;
  } | null;
  permissionMissing?: boolean;
  unsentDraftFound?: boolean;
}

export async function fetchThreadRootInternalDateMs(
  accessToken: string,
  threadId: string
): Promise<number | null> {
  try {
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=minimal`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      messages?: Array<{ internalDate?: string }>;
    };
    const timestamps = (data.messages || [])
      .map((m) => (m.internalDate ? Number(m.internalDate) : NaN))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (timestamps.length === 0) return null;
    return Math.min(...timestamps);
  } catch {
    return null;
  }
}

export async function findSentThreadForDate(
  accessToken: string,
  targetDateYmd: string,
  recipientEmail: string,
  expectedSubject?: string,
  displayDate?: string
): Promise<SentThreadLookupResult> {
  try {
    const listRes = await fetch(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?labelIds=SENT&maxResults=50',
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (listRes.status === 401 || listRes.status === 403) {
      return { thread: null, permissionMissing: true };
    }
    if (!listRes.ok) return { thread: null };

    const listData = (await listRes.json()) as {
      messages?: Array<{ id?: string; threadId?: string }>;
    };
    const ids = (listData.messages || [])
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id));

    const expectedNorm = expectedSubject
      ? normalizeSubjectForThreadMatch(expectedSubject)
      : '';
    const displayDateNorm = (displayDate || '').trim().toLowerCase();
    const targetRecipient = recipientEmail.trim().toLowerCase();

    if (ids.length > 0) {
      const metaList = await Promise.all(
        ids.map((id) => fetchMessageThreadMetadata(accessToken, id))
      );

      const isOnTargetDate = (m: GmailMessageMetadata) => {
        const msgYmd = m.internalDateMs
          ? toLocalYmd(m.internalDateMs)
          : m.dateHeader
          ? toLocalYmd(Date.parse(m.dateHeader))
          : '';
        return msgYmd === targetDateYmd;
      };

      const validMeta = metaList.filter(
        (m): m is GmailMessageMetadata => Boolean(m && m.threadId)
      );

      // Tier 1: Same recipient + same local date + exact/matching Daily Plan subject
      const tier1Exact = validMeta.filter(
        (m) =>
          m.to.toLowerCase().includes(targetRecipient) &&
          isOnTargetDate(m) &&
          expectedNorm &&
          normalizeSubjectForThreadMatch(m.subject || '') === expectedNorm
      );

      const tier1Keyword =
        tier1Exact.length > 0
          ? tier1Exact
          : validMeta.filter((m) => {
              if (!m.to.toLowerCase().includes(targetRecipient) || !isOnTargetDate(m)) {
                return false;
              }
              const subj = normalizeSubjectForThreadMatch(m.subject || '');
              return subj.includes('daily plan') && subj.includes('class observation');
            });

      // Tier 2: Exact subject match (contains date & AE name) even if To was changed during testing or sent across midnight
      const tier2ExactSubject =
        tier1Keyword.length > 0 || !expectedNorm
          ? tier1Keyword
          : validMeta.filter(
              (m) => normalizeSubjectForThreadMatch(m.subject || '') === expectedNorm
            );

      // Tier 3: Subject contains Daily Plan & Class Observation AND this displayDate (e.g. "10 dec 2026")
      const tier3DateSubject =
        tier2ExactSubject.length > 0 || !displayDateNorm
          ? tier2ExactSubject
          : validMeta.filter((m) => {
              const subj = normalizeSubjectForThreadMatch(m.subject || '');
              return (
                subj.includes('daily plan') &&
                subj.includes('class observation') &&
                subj.includes(displayDateNorm)
              );
            });

      if (tier3DateSubject.length > 0) {
        tier3DateSubject.sort((a, b) => (b.internalDateMs || 0) - (a.internalDateMs || 0));
        const latest = tier3DateSubject[0];
        const earliest = tier3DateSubject[tier3DateSubject.length - 1];
        const combinedRefs = [latest.references, latest.rfcMessageId]
          .filter(Boolean)
          .join(' ')
          .trim();
        const rootInternalDateMs =
          (await fetchThreadRootInternalDateMs(accessToken, latest.threadId)) ??
          earliest.internalDateMs ??
          null;

        return {
          thread: {
            gmailThreadId: latest.threadId,
            lastGmailMessageId: latest.messageId,
            lastRfcMessageId: latest.rfcMessageId,
            referencesHeader: combinedRefs || latest.rfcMessageId || null,
            subject: (earliest.subject || latest.subject || '')
              .replace(/^(re:\s*)+/i, '')
              .trim(),
            rootInternalDateMs,
          },
        };
      }
    }

    // Check if an unsent Initial Plan Draft exists in Gmail Drafts so we can guide the user
    let unsentDraftFound = false;
    try {
      const draftsRes = await fetch(
        'https://gmail.googleapis.com/gmail/v1/users/me/drafts?maxResults=15',
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (draftsRes.ok) {
        const draftsData = (await draftsRes.json()) as {
          drafts?: Array<{ id?: string; message?: { id?: string } }>;
        };
        const draftMsgIds = (draftsData.drafts || [])
          .map((d) => d.message?.id)
          .filter((id): id is string => Boolean(id))
          .slice(0, 10);
        if (draftMsgIds.length > 0) {
          const draftMetas = await Promise.all(
            draftMsgIds.map((id) => fetchMessageThreadMetadata(accessToken, id))
          );
          unsentDraftFound = draftMetas.some((m) => {
            if (!m) return false;
            const subj = normalizeSubjectForThreadMatch(m.subject || '');
            if (expectedNorm && subj === expectedNorm) return true;
            return (
              subj.includes('daily plan') &&
              subj.includes('class observation') &&
              (!displayDateNorm || subj.includes(displayDateNorm))
            );
          });
        }
      }
    } catch {
      // Optional diagnostic check only
    }

    return { thread: null, unsentDraftFound };
  } catch {
    return { thread: null };
  }
}

export async function verifyGmailThreadExists(
  accessToken: string,
  threadId: string
): Promise<boolean | null> {
  if (!threadId) return false;
  try {
    const params = new URLSearchParams({ format: 'metadata' });
    params.append('metadataHeaders', 'Subject');
    const res = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (res.status === 404) return false;
    if (res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        messages?: Array<{ labelIds?: string[] }>;
      };
      const msgs = data.messages || [];
      if (msgs.length === 0) return false;
      // If every message in this thread is in TRASH, Gmail rejects replies/drafts on it
      const hasNonTrash = msgs.some(
        (m) => !Array.isArray(m.labelIds) || !m.labelIds.includes('TRASH')
      );
      return hasNonTrash;
    }
    return null;
  } catch {
    return null;
  }
}

export interface GmailDraftResult {
  draftId: string;
  messageId: string;
  threadId: string;
  gmailDraftComposeUrl: string;
  gmailDraftsFolderUrl: string;
  staleThreadRejected?: boolean;
}

export interface GmailSendResult {
  messageId: string;
  threadId: string;
  rfcMessageId: string | null;
  referencesHeader: string | null;
  staleThreadRejected?: boolean;
}

function isEntityNotFoundError(status: number, data: unknown): boolean {
  if (status === 404) return true;
  const errObj =
    typeof data === 'object' && data !== null && 'error' in data
      ? (data as { error?: { message?: string; status?: string } }).error
      : undefined;
  const msg = (errObj?.message || '').toLowerCase();
  return msg.includes('requested entity was not found') || msg.includes('not found');
}

function parseGmailApiError(status: number, data: unknown): string {
  const errObj =
    typeof data === 'object' && data !== null && 'error' in data
      ? (data as { error?: { message?: string; status?: string } }).error
      : undefined;
  const msg = errObj?.message || `Gmail API request failed (status ${status}).`;
  if (status === 401) {
    cachedAccessToken = null;
    return 'Your Google session expired. Please sign in with Google again.';
  }
  if (status === 403 && msg.toLowerCase().includes('insufficient')) {
    cachedAccessToken = null;
    return 'Required Gmail permissions were not granted. Please click "Switch Account" or "Sign in with Google" and allow Gmail permissions.';
  }
  return msg;
}

async function postGmailDraftRequest(
  accessToken: string,
  input: MimeBuildInput,
  authUserEmail?: string | null
) {
  const raw = await buildMimeRawBase64Url({
    ...input,
    from: authUserEmail || input.from,
  });

  const messagePayload: { raw: string; threadId?: string } = { raw };
  if (input.threadId) {
    messagePayload.threadId = input.threadId;
  }

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: messagePayload,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    message?: { id?: string; threadId?: string };
    error?: { message?: string; status?: string };
  };

  return { res, data };
}

export async function createGmailDraft(
  accessToken: string,
  input: MimeBuildInput,
  authUserEmail?: string | null
): Promise<GmailDraftResult> {
  let staleThreadRejected = false;
  let { res, data } = await postGmailDraftRequest(accessToken, input, authUserEmail);

  // If the stored threadId does not exist in this Gmail mailbox (deleted, in Trash, or different account),
  // automatically retry cleanly without the stale threadId instead of failing with 404.
  if (!res.ok && input.threadId && isEntityNotFoundError(res.status, data)) {
    staleThreadRejected = true;
    const cleanInput: MimeBuildInput = {
      ...input,
      threadId: undefined,
      inReplyTo: undefined,
      references: undefined,
    };
    ({ res, data } = await postGmailDraftRequest(accessToken, cleanInput, authUserEmail));
  }

  if (!res.ok) {
    throw new Error(parseGmailApiError(res.status, data));
  }

  const draftId = String(data.id || '');
  const messageId = String(data.message?.id || '');
  const threadId = String(
    data.message?.threadId || (!staleThreadRejected ? input.threadId : '') || ''
  );
  const authQuery = authUserEmail
    ? `?authuser=${encodeURIComponent(authUserEmail)}`
    : '';

  const isReplyInThread = Boolean(input.threadId && !staleThreadRejected && threadId);
  return {
    draftId,
    messageId,
    threadId,
    gmailDraftComposeUrl: isReplyInThread
      ? `https://mail.google.com/mail/${authQuery}#all/${encodeURIComponent(threadId)}`
      : messageId
      ? `https://mail.google.com/mail/${authQuery}#inbox?compose=${encodeURIComponent(messageId)}`
      : `https://mail.google.com/mail/${authQuery}#drafts`,
    gmailDraftsFolderUrl: `https://mail.google.com/mail/${authQuery}#drafts`,
    staleThreadRejected,
  };
}

async function postGmailSendRequest(
  accessToken: string,
  input: MimeBuildInput,
  authUserEmail?: string | null
) {
  const raw = await buildMimeRawBase64Url({
    ...input,
    from: authUserEmail || input.from,
  });

  const bodyPayload: { raw: string; threadId?: string } = { raw };
  if (input.threadId) {
    bodyPayload.threadId = input.threadId;
  }

  const res = await fetch(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    }
  );

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    threadId?: string;
    error?: { message?: string; status?: string };
  };

  return { res, data };
}

export async function sendGmailMessage(
  accessToken: string,
  input: MimeBuildInput,
  authUserEmail?: string | null
): Promise<GmailSendResult> {
  let staleThreadRejected = false;
  let effectiveInput = input;
  let { res, data } = await postGmailSendRequest(accessToken, effectiveInput, authUserEmail);

  if (!res.ok && input.threadId && isEntityNotFoundError(res.status, data)) {
    staleThreadRejected = true;
    effectiveInput = {
      ...input,
      threadId: undefined,
      inReplyTo: undefined,
      references: undefined,
    };
    ({ res, data } = await postGmailSendRequest(accessToken, effectiveInput, authUserEmail));
  }

  if (!res.ok) {
    throw new Error(parseGmailApiError(res.status, data));
  }

  const messageId = String(data.id || '');
  const threadId = String(data.threadId || effectiveInput.threadId || '');
  let meta = messageId
    ? await fetchMessageThreadMetadata(accessToken, messageId)
    : null;
  if (messageId && !meta?.rfcMessageId) {
    await new Promise((r) => setTimeout(r, 350));
    meta = await fetchMessageThreadMetadata(accessToken, messageId);
  }
  const rfcMessageId = meta?.rfcMessageId || null;
  const combinedRefs = [effectiveInput.references, rfcMessageId]
    .filter(Boolean)
    .join(' ')
    .trim();

  return {
    messageId,
    threadId,
    rfcMessageId,
    referencesHeader: combinedRefs || rfcMessageId || effectiveInput.references || null,
    staleThreadRejected,
  };
}
