import React, { useEffect, useState } from 'react';
import {
  Mail,
  X,
  Paperclip,
  Trash2,
  CheckCircle2,
  ExternalLink,
  Send,
  FileText,
  AlertCircle,
  LogOut,
  CornerUpLeft,
  Copy,
  Check,
} from 'lucide-react';
import {
  AeDailyTaskRow,
  AeTaskStatus,
  AeTaskType,
  TaskBatchType,
  TaskMailThreadRecord,
} from '../types/index.ts';
import { apiFetch } from '../lib/api.ts';
import {
  buildPreparedTaskMail,
  TASK_MAIL_RECIPIENT,
  TaskMailMode,
} from '../lib/taskMailFormatter.ts';
import { formatEntryTypeLabel } from '../lib/taskTiming.ts';
import {
  createGmailDraft,
  fetchThreadRootInternalDateMs,
  findSentThreadForDate,
  getAccessToken,
  getGoogleUser,
  GmailDraftResult,
  googleSignIn,
  initGmailAuth,
  logoutGmail,
  sendGmailMessage,
  verifyGmailThreadExists,
} from '../lib/gmailService.ts';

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
    case 'Mock Interview':
      return 'bg-cyan-50 text-cyan-800 border-cyan-200';
    case 'Other Activity':
      return 'bg-slate-100 text-slate-700 border-slate-300';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function getBatchTypeBadgeClass(batchType: TaskBatchType | null): string {
  if (batchType === 'Pilot') return 'bg-teal-50 text-teal-800 border-teal-200';
  if (batchType === 'Control') return 'bg-purple-50 text-purple-800 border-purple-200';
  if (batchType === 'Other') return 'bg-slate-100 text-slate-700 border-slate-300';
  return 'bg-slate-50 text-slate-500 border-slate-200';
}

function getStatusBadgeClass(status: AeTaskStatus): string {
  if (status === 'Completed') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (status === 'Done the planned') return 'bg-green-800 text-white border-green-900';
  if (status === 'Rescheduled By Trainer') return 'bg-purple-50 text-purple-800 border-purple-200';
  if (status === 'Cancel by AE') return 'bg-red-50 text-red-800 border-red-200';
  if (status === 'Cancel by HR') return 'bg-rose-50 text-rose-800 border-rose-200';
  return 'bg-amber-50 text-amber-800 border-amber-200';
}

interface TaskMailModalProps {
  isOpen: boolean;
  onClose: () => void;
  mailDate: string;
  tasks: AeDailyTaskRow[];
  senderName: string;
}

export function TaskMailModal({
  isOpen,
  onClose,
  mailDate,
  tasks,
  senderName,
}: TaskMailModalProps) {
  const [activeThread, setActiveThread] = useState<TaskMailThreadRecord | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadPermissionMissing, setThreadPermissionMissing] = useState(false);
  const [unsentDraftNotice, setUnsentDraftNotice] = useState(false);
  const [mailMode, setMailMode] = useState<TaskMailMode>('INITIAL');

  const mailDraft = buildPreparedTaskMail(mailDate, tasks, senderName, {
    mode: mailMode,
    replyToSubject: activeThread?.subject,
    initialTaskIds: activeThread?.initial_task_ids,
    initialSentAtMs: activeThread?.initial_sent_at_ms,
  });

  const [subject, setSubject] = useState(mailDraft.subject);
  const [cc, setCc] = useState(mailDraft.cc);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [accessToken, setAccessToken] = useState<string | null>(() => getAccessToken());
  const [googleEmail, setGoogleEmail] = useState<string | null>(
    () => getGoogleUser()?.email ?? null
  );
  const [isConnecting, setIsConnecting] = useState(false);
  const [workingAction, setWorkingAction] = useState<'draft' | 'send' | null>(null);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [draftResult, setDraftResult] = useState<GmailDraftResult | null>(null);
  const [sentSuccessMsg, setSentSuccessMsg] = useState<string | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);

  useEffect(() => {
    setSubject(mailDraft.subject);
  }, [mailDraft.subject]);

  useEffect(() => {
    if (mailMode === 'REPLY' && activeThread) {
      setSubject(mailDraft.subject);
    }
  }, [mailMode, activeThread, mailDraft.subject]);

  useEffect(() => {
    const unsub = initGmailAuth(
      (user, token) => {
        setAccessToken(token);
        setGoogleEmail(user.email || null);
      },
      () => {
        setAccessToken(null);
        setGoogleEmail(null);
      }
    );
    return () => unsub();
  }, []);

  const clearStaleDbThread = async () => {
    setActiveThread(null);
    try {
      await apiFetch(`/api/tasks/mail-thread?taskDate=${encodeURIComponent(mailDate)}`, {
        method: 'DELETE',
      });
    } catch {
      // Ignore cleanup failure
    }
  };

  const syncThreadFromGmailIfMissing = async (
    token: string,
    email: string | null,
    existingDbThread: TaskMailThreadRecord | null
  ): Promise<{
    thread: TaskMailThreadRecord | null;
    permissionMissing?: boolean;
    unsentDraftFound?: boolean;
  }> => {
    let validDbThread = existingDbThread;

    if (validDbThread?.gmail_thread_id) {
      const accountMismatch =
        Boolean(validDbThread.sender_google_email) &&
        Boolean(email) &&
        validDbThread.sender_google_email!.toLowerCase() !== email!.toLowerCase();
      const existsInGmail = accountMismatch
        ? false
        : await verifyGmailThreadExists(token, validDbThread.gmail_thread_id);

      if (existsInGmail === false) {
        await clearStaleDbThread();
        validDbThread = null;
      } else if (validDbThread.last_rfc_message_id) {
        if (
          validDbThread.initial_sent_at_ms == null &&
          (!validDbThread.initial_task_ids || validDbThread.initial_task_ids.length === 0)
        ) {
          const rootMs = await fetchThreadRootInternalDateMs(token, validDbThread.gmail_thread_id);
          if (rootMs !== null) {
            const enrichedThread: TaskMailThreadRecord = {
              ...validDbThread,
              initial_sent_at_ms: rootMs,
            };
            setActiveThread(enrichedThread);
            return { thread: enrichedThread };
          }
        }
        return { thread: validDbThread };
      }
    }

    const lookup = await findSentThreadForDate(
      token,
      mailDate,
      TASK_MAIL_RECIPIENT,
      mailDraft.subject,
      mailDraft.displayDate
    );
    setThreadPermissionMissing(Boolean(lookup.permissionMissing));
    setUnsentDraftNotice(Boolean(lookup.unsentDraftFound && !lookup.thread));

    const found = lookup.thread;
    if (!found) {
      return {
        thread: validDbThread,
        permissionMissing: lookup.permissionMissing,
        unsentDraftFound: lookup.unsentDraftFound,
      };
    }

    setUnsentDraftNotice(false);
    const sameDayTasks = tasks.filter((t) => t.task_date === mailDate);
    const rootSentMs = found.rootInternalDateMs ?? null;
    const derivedInitialIds =
      rootSentMs !== null
        ? sameDayTasks
            .filter((t) => !t.created_at_ms || t.created_at_ms <= rootSentMs)
            .map((t) => t.id)
        : null;

    try {
      const saved = await apiFetch<{ thread: TaskMailThreadRecord | null }>(
        '/api/tasks/mail-thread',
        {
          method: 'POST',
          body: JSON.stringify({
            taskDate: mailDate,
            gmailThreadId: found.gmailThreadId,
            messageId: found.lastGmailMessageId,
            rfcMessageId: found.lastRfcMessageId,
            referencesHeader: found.referencesHeader,
            subject: found.subject || mailDraft.subject,
            senderGoogleEmail: email,
            mailKind: 'INITIAL',
            initialSentAtMs: rootSentMs,
            initialTaskIds: derivedInitialIds,
          }),
        }
      );
      if (saved.thread) {
        setActiveThread(saved.thread);
        setMailMode('REPLY');
        return { thread: saved.thread };
      }
    } catch {
      // Fallback to in-memory thread object if DB sync fails
    }

    const fallbackThread: TaskMailThreadRecord = {
      task_date: mailDate,
      gmail_thread_id: found.gmailThreadId,
      last_gmail_message_id: found.lastGmailMessageId,
      last_rfc_message_id: found.lastRfcMessageId,
      references_header: found.referencesHeader,
      subject: found.subject || mailDraft.subject,
      mail_count: 1,
      last_mail_kind: 'INITIAL',
      initial_sent_at_ms: rootSentMs,
      initial_task_ids: derivedInitialIds,
      sender_google_email: email,
    };
    setActiveThread(fallbackThread);
    setMailMode('REPLY');
    return { thread: fallbackThread };
  };

  useEffect(() => {
    if (!isOpen) return;
    setDraftResult(null);
    setSentSuccessMsg(null);
    setConfirmSendOpen(false);
    setErrorMsg(null);
    setCopiedEmail(false);
    setCc(mailDraft.cc);
    setThreadPermissionMissing(false);
    setUnsentDraftNotice(false);

    let cancelled = false;
    setThreadLoading(true);
    apiFetch<{ thread: TaskMailThreadRecord | null }>(
      `/api/tasks/mail-thread?taskDate=${encodeURIComponent(mailDate)}`
    )
      .then(async (res) => {
        if (cancelled) return;
        const dbThread = res.thread || null;
        setActiveThread(dbThread);
        setMailMode(dbThread ? 'REPLY' : 'INITIAL');

        const token = getAccessToken();
        if (token) {
          await syncThreadFromGmailIfMissing(token, getGoogleUser()?.email ?? null, dbThread);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setActiveThread(null);
          setMailMode('INITIAL');
        }
      })
      .finally(() => {
        if (!cancelled) setThreadLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, mailDate]);

  if (!isOpen) return null;

  const handleRecheckThread = async () => {
    setErrorMsg(null);
    setThreadLoading(true);
    try {
      let token = getAccessToken() || accessToken;
      let email = googleEmail;
      if (!token) {
        const res = await googleSignIn(false, false);
        token = res.accessToken;
        email = res.user.email || null;
        setAccessToken(token);
        setGoogleEmail(email);
      }
      await syncThreadFromGmailIfMissing(token, email, activeThread);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to check Gmail sent threads.'
      );
    } finally {
      setThreadLoading(false);
    }
  };

  const handleGoogleConnect = async (
    forceSelectAccount = false,
    forceConsent = false
  ) => {
    setIsConnecting(true);
    setErrorMsg(null);
    try {
      const res = await googleSignIn(forceSelectAccount, forceConsent);
      setAccessToken(res.accessToken);
      setGoogleEmail(res.user.email || null);
      await syncThreadFromGmailIfMissing(
        res.accessToken,
        res.user.email || null,
        activeThread
      );
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to connect your Google account.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    await logoutGmail();
    setAccessToken(null);
    setGoogleEmail(null);
    setDraftResult(null);
    setConfirmSendOpen(false);
  };

  const handleAttachFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || []);
    if (selected.length > 0) {
      setAttachments((prev) => [...prev, ...selected]);
      setDraftResult(null);
    }
    e.target.value = '';
  };

  const removeAttachment = (idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
    setDraftResult(null);
  };

  const handleCopyEmail = async () => {
    setErrorMsg(null);
    try {
      const bodyMatch = mailDraft.htmlBody.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const htmlFragment = bodyMatch ? bodyMatch[1] : mailDraft.htmlBody;

      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([htmlFragment], { type: 'text/html' }),
            'text/plain': new Blob([mailDraft.plainText], { type: 'text/plain' }),
          }),
        ]);
      } else {
        const container = document.createElement('div');
        container.innerHTML = htmlFragment;
        container.style.position = 'fixed';
        container.style.left = '-99999px';
        container.style.top = '0';
        container.style.backgroundColor = '#ffffff';
        document.body.appendChild(container);
        try {
          const range = document.createRange();
          range.selectNodeContents(container);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          const ok = document.execCommand('copy');
          sel?.removeAllRanges();
          if (!ok) {
            await navigator.clipboard.writeText(mailDraft.plainText);
          }
        } finally {
          document.body.removeChild(container);
        }
      }

      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2500);
    } catch {
      try {
        await navigator.clipboard.writeText(mailDraft.plainText);
        setCopiedEmail(true);
        window.setTimeout(() => setCopiedEmail(false), 2500);
      } catch {
        setErrorMsg('Unable to copy email to clipboard in this browser.');
      }
    }
  };

  const resolveThreadForOutgoing = async (
    token: string,
    email: string | null
  ): Promise<{
    effectiveMode: TaskMailMode;
    threadToUse: TaskMailThreadRecord | null;
  }> => {
    const syncRes = await syncThreadFromGmailIfMissing(token, email, activeThread);
    const threadToUse = syncRes.thread;
    if (mailMode === 'REPLY' && !threadToUse) {
      if (syncRes.permissionMissing) {
        throw new Error(
          'Gmail thread permission is required to reply on the Initial Plan thread. Please click "Grant Permission" above and try again.'
        );
      }
      if (syncRes.unsentDraftFound) {
        throw new Error(
          'Your Initial Plan Draft is still in Gmail Drafts (not sent yet). Please send the Initial Plan email in Gmail first, then click Re-check Thread so the Completion Reply links to that thread.'
        );
      }
    }
    const effectiveMode: TaskMailMode =
      threadToUse && mailMode === 'REPLY' ? 'REPLY' : mailMode;
    return { effectiveMode, threadToUse };
  };

  const handleCreateDraft = async () => {
    setWorkingAction('draft');
    setErrorMsg(null);
    setSentSuccessMsg(null);
    setConfirmSendOpen(false);
    try {
      let token = getAccessToken() || accessToken;
      let email = googleEmail;
      if (!token) {
        const authRes = await googleSignIn(false, false);
        token = authRes.accessToken;
        email = authRes.user.email || null;
        setAccessToken(token);
        setGoogleEmail(email);
      }

      const { effectiveMode, threadToUse } = await resolveThreadForOutgoing(token, email);
      const effectiveDraft = buildPreparedTaskMail(mailDate, tasks, senderName, {
        mode: effectiveMode,
        replyToSubject: threadToUse?.subject,
        initialTaskIds: threadToUse?.initial_task_ids,
        initialSentAtMs: threadToUse?.initial_sent_at_ms,
      });

      const useReplyHeaders = effectiveMode === 'REPLY' && threadToUse;
      const finalSubject =
        useReplyHeaders && threadToUse
          ? effectiveDraft.subject
          : subject.trim() || effectiveDraft.subject;

      const result = await createGmailDraft(
        token,
        {
          to: effectiveDraft.to,
          cc: cc.trim() || effectiveDraft.cc,
          subject: finalSubject,
          plainText: effectiveDraft.plainText,
          htmlBody: effectiveDraft.htmlBody,
          attachments,
          threadId: useReplyHeaders ? threadToUse.gmail_thread_id : undefined,
          inReplyTo: useReplyHeaders ? threadToUse.last_rfc_message_id : undefined,
          references: useReplyHeaders
            ? threadToUse.references_header || threadToUse.last_rfc_message_id
            : undefined,
        },
        email
      );
      if (result.staleThreadRejected) {
        await clearStaleDbThread();
      }
      setDraftResult(result);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to create Gmail draft.';
      setErrorMsg(msg);
      if (!getAccessToken()) {
        setAccessToken(null);
      }
    } finally {
      setWorkingAction(null);
    }
  };

  const handlePrepareDirectSend = async () => {
    setErrorMsg(null);
    setDraftResult(null);
    setSentSuccessMsg(null);
    const token = getAccessToken() || accessToken;
    if (!token) {
      setIsConnecting(true);
      try {
        const authRes = await googleSignIn(false, false);
        setAccessToken(authRes.accessToken);
        setGoogleEmail(authRes.user.email || null);
        await syncThreadFromGmailIfMissing(
          authRes.accessToken,
          authRes.user.email || null,
          activeThread
        );
        setConfirmSendOpen(true);
      } catch (err: unknown) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Please sign in with Google to send email.'
        );
      } finally {
        setIsConnecting(false);
      }
      return;
    }
    setConfirmSendOpen(true);
  };

  const handleConfirmedSend = async () => {
    const token = getAccessToken() || accessToken;
    if (!token) {
      setConfirmSendOpen(false);
      setErrorMsg('Please sign in with Google first to send email via Gmail.');
      return;
    }

    setWorkingAction('send');
    setErrorMsg(null);
    setDraftResult(null);
    try {
      const { effectiveMode, threadToUse } = await resolveThreadForOutgoing(
        token,
        googleEmail
      );
      const effectiveDraft = buildPreparedTaskMail(mailDate, tasks, senderName, {
        mode: effectiveMode,
        replyToSubject: threadToUse?.subject,
        initialTaskIds: threadToUse?.initial_task_ids,
        initialSentAtMs: threadToUse?.initial_sent_at_ms,
      });

      const useReplyHeaders = effectiveMode === 'REPLY' && threadToUse;
      const finalSubject =
        useReplyHeaders && threadToUse
          ? effectiveDraft.subject
          : subject.trim() || effectiveDraft.subject;

      const sent = await sendGmailMessage(
        token,
        {
          to: effectiveDraft.to,
          cc: cc.trim() || effectiveDraft.cc,
          subject: finalSubject,
          plainText: effectiveDraft.plainText,
          htmlBody: effectiveDraft.htmlBody,
          attachments,
          threadId: useReplyHeaders ? threadToUse.gmail_thread_id : undefined,
          inReplyTo: useReplyHeaders ? threadToUse.last_rfc_message_id : undefined,
          references: useReplyHeaders
            ? threadToUse.references_header || threadToUse.last_rfc_message_id
            : undefined,
        },
        googleEmail
      );

      if (sent.threadId) {
        const finalMailKind = sent.staleThreadRejected ? 'INITIAL' : effectiveMode;
        const sentBaselineIds =
          finalMailKind === 'INITIAL'
            ? effectiveDraft.dayTasks.map((t) => t.id)
            : threadToUse?.initial_task_ids ?? null;
        const sentBaselineMs =
          finalMailKind === 'INITIAL'
            ? Date.now()
            : threadToUse?.initial_sent_at_ms ?? null;
        try {
          const saved = await apiFetch<{ thread: TaskMailThreadRecord | null }>(
            '/api/tasks/mail-thread',
            {
              method: 'POST',
              body: JSON.stringify({
                taskDate: mailDate,
                gmailThreadId: sent.threadId,
                messageId: sent.messageId,
                rfcMessageId: sent.rfcMessageId,
                referencesHeader: sent.referencesHeader,
                subject: finalSubject,
                senderGoogleEmail: googleEmail,
                mailKind: finalMailKind,
                initialSentAtMs: sentBaselineMs,
                initialTaskIds: sentBaselineIds,
              }),
            }
          );
          if (saved.thread) {
            setActiveThread(saved.thread);
            setMailMode('REPLY');
          }
        } catch {
          // Non-fatal if DB log fails after Gmail send succeeds
        }
      }

      setDraftResult(null);
      setConfirmSendOpen(false);
      setSentSuccessMsg(
        effectiveMode === 'REPLY' && !sent.staleThreadRejected
          ? `Reply email sent on today's thread to ${effectiveDraft.to} via Gmail (${googleEmail || 'connected account'}).`
          : `Email sent successfully to ${effectiveDraft.to} via Gmail (${googleEmail || 'connected account'}). Subsequent emails today will automatically reply on this thread.`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send email.';
      setErrorMsg(msg);
      if (!getAccessToken()) {
        setAccessToken(null);
      }
    } finally {
      setWorkingAction(null);
    }
  };

  const mainTasks: AeDailyTaskRow[] = mailDraft.mainTasks;
  const additionalTasks: AeDailyTaskRow[] = mailDraft.additionalTasks;

  const renderPreviewTable = (rows: AeDailyTaskRow[]) => (
    <div className="overflow-x-auto border border-slate-300 rounded-lg">
      <table className="w-full text-[11px] text-left border-collapse">
        <thead className="bg-slate-100 text-slate-700">
          <tr>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Task Date</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">AE Name</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Task Type</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Linked Observation</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-center">Center Code</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Batch Code</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Trainer Name</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-center">Batch Type</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Timing / Duration</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Description</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-left">Remarks</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-center">Status</th>
            <th className="px-2 py-2 font-bold border border-slate-300 text-center">Entry Type</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t, idx) => (
            <tr
              key={t.id}
              className={idx % 2 === 0 ? 'bg-white align-top' : 'bg-slate-50/70 align-top'}
            >
              <td className="px-2 py-2 border border-slate-300 font-mono text-[10.5px] text-slate-700 whitespace-nowrap">
                {t.task_date}
              </td>
              <td className="px-2 py-2 border border-slate-300 font-semibold text-slate-900">
                {t.ae_name || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-semibold ${getTaskTypeBadgeClass(
                    t.task_type
                  )}`}
                >
                  {t.task_type}
                </span>
              </td>
              <td className="px-2 py-2 border border-slate-300">
                {t.task_type === 'Backup Observation' && t.linked_observation_label ? (
                  <span className="font-semibold text-indigo-800">
                    {t.linked_observation_label}
                  </span>
                ) : t.task_type === 'Observation' && t.backup_status ? (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-semibold bg-amber-50 text-amber-800 border-amber-200">
                    {t.backup_status}
                  </span>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td className="px-2 py-2 border border-slate-300 font-mono text-slate-800 text-center whitespace-nowrap">
                {t.centre_code || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 font-mono font-bold text-slate-900 break-words">
                {t.batch_code || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-slate-800">
                {t.trainer_name || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-center whitespace-nowrap">
                {t.batch_type ? (
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-semibold ${getBatchTypeBadgeClass(
                      t.batch_type
                    )}`}
                  >
                    {t.batch_type}
                  </span>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-[10.5px] text-slate-700 whitespace-nowrap">
                {t.timing || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-slate-700 whitespace-pre-wrap break-words">
                {t.description || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-slate-700 whitespace-pre-wrap break-words">
                {t.remarks || '—'}
              </td>
              <td className="px-2 py-2 border border-slate-300 text-center whitespace-nowrap">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-semibold ${getStatusBadgeClass(
                    t.status
                  )}`}
                >
                  {t.status}
                </span>
              </td>
              <td className="px-2 py-2 border border-slate-300 text-center whitespace-nowrap">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-semibold ${
                    t.is_late_entry
                      ? 'bg-red-50 text-red-700 border-red-200'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  }`}
                >
                  {formatEntryTypeLabel(t.is_late_entry, t.late_by_minutes)}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="task-mail-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4 text-blue-700" />
            </div>
            <div>
              <h3 id="task-mail-modal-title" className="text-sm font-bold text-slate-900">
                Gmail Compose Draft &amp; Preview ({mailDraft.displayDate})
              </h3>
              <p className="text-[11px] text-slate-500">
                {mailMode === 'REPLY'
                  ? "Replying on today's existing email thread with your updated task completion status."
                  : 'Creates a formatted Gmail draft with the exact Task Table preserved — no manual copy-paste needed.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Google Connection Status */}
          {!accessToken ? (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-slate-900">
                  Connect Google Account for Gmail
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Sign in with Google to save formatted drafts, continue existing daily email threads, or send directly.
                </p>
              </div>
              <button
                type="button"
                disabled={isConnecting || workingAction !== null}
                onClick={() => handleGoogleConnect(false, false)}
                className="inline-flex items-center gap-3 px-4 py-2 bg-white hover:bg-slate-50 active:bg-slate-100 border border-[#747775] rounded-full text-xs font-medium text-[#1f1f1f] shadow-xs cursor-pointer disabled:opacity-60 shrink-0"
              >
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  className="block w-4 h-4 shrink-0"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
                <span>{isConnecting ? 'Connecting...' : 'Sign in with Google'}</span>
              </button>
            </div>
          ) : (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  Gmail connected as{' '}
                  <span className="font-semibold">{googleEmail || 'Google Account'}</span>
                </span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => handleGoogleConnect(true, true)}
                  className="text-emerald-800 hover:text-emerald-950 font-semibold underline cursor-pointer"
                >
                  Switch Account
                </button>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          )}

          {/* Email Thread / Mode Selector */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs">
              <CornerUpLeft className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
              <div>
                {threadLoading ? (
                  <span className="text-slate-600">Checking today&apos;s sent email thread in Gmail...</span>
                ) : threadPermissionMissing ? (
                  <div>
                    <div className="font-bold text-amber-900">
                      Gmail thread lookup permission needed
                    </div>
                    <div className="text-[11px] text-amber-800 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>
                        Allow Gmail metadata permission so Completion Reply can find your Initial Plan email thread automatically.
                      </span>
                      <button
                        type="button"
                        onClick={() => handleGoogleConnect(false, true)}
                        className="px-2.5 py-0.5 bg-amber-700 hover:bg-amber-800 text-white font-semibold rounded cursor-pointer"
                      >
                        Grant Permission
                      </button>
                    </div>
                  </div>
                ) : activeThread ? (
                  <div>
                    <div className="font-bold text-emerald-900">
                      Linked to Initial Plan Thread ({mailDraft.displayDate})
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>
                        Replying on the same thread keeps the conversation together in Gmail ({activeThread.mail_count}{' '}
                        sent earlier).
                      </span>
                      <button
                        type="button"
                        onClick={handleRecheckThread}
                        className="text-teal-700 hover:text-teal-900 font-semibold underline cursor-pointer"
                      >
                        Re-check
                      </button>
                    </div>
                  </div>
                ) : unsentDraftNotice ? (
                  <div>
                    <div className="font-bold text-amber-900">
                      Initial Plan Draft is still in Gmail Drafts (not sent yet)
                    </div>
                    <div className="text-[11px] text-amber-800 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>
                        Send your Initial Plan Draft in Gmail first, then click Re-check Thread so the Completion Reply links to that thread.
                      </span>
                      <button
                        type="button"
                        onClick={handleRecheckThread}
                        className="px-2.5 py-0.5 bg-amber-700 hover:bg-amber-800 text-white font-semibold rounded cursor-pointer"
                      >
                        Re-check Thread
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="font-bold text-slate-900">
                      {mailMode === 'REPLY'
                        ? `No sent Initial Plan email found yet for ${mailDraft.displayDate}`
                        : `First Email of the Day (${mailDraft.displayDate})`}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>
                        {mailMode === 'REPLY'
                          ? 'If you already sent the Initial Plan email from Gmail, click Check Sent Thread to link it.'
                          : `Once sent, subsequent Send Mail updates for ${mailDraft.displayDate} will automatically reply on this same email thread.`}
                      </span>
                      <button
                        type="button"
                        onClick={handleRecheckThread}
                        className="text-teal-700 hover:text-teal-900 font-semibold underline cursor-pointer"
                      >
                        Check Sent Thread
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMailMode('INITIAL');
                  setDraftResult(null);
                  setConfirmSendOpen(false);
                  setSentSuccessMsg(null);
                  setCopiedEmail(false);
                }}
                className={`px-3 py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                  mailMode === 'INITIAL'
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                Initial Plan Draft
              </button>
              <button
                type="button"
                onClick={() => {
                  setMailMode('REPLY');
                  setDraftResult(null);
                  setConfirmSendOpen(false);
                  setSentSuccessMsg(null);
                  setCopiedEmail(false);
                }}
                className={`px-3 py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                  mailMode === 'REPLY'
                    ? 'bg-emerald-700 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                Completion Reply{activeThread ? ' (Same Thread)' : ''}
              </button>
            </div>
          </div>

          {/* Email Metadata Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                To (Fixed)
              </label>
              <input
                type="text"
                value={mailDraft.to}
                readOnly
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-slate-50 text-slate-800 font-medium"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                CC (Default)
              </label>
              <input
                type="text"
                value={cc}
                onChange={(e) => {
                  setCc(e.target.value);
                  setDraftResult(null);
                }}
                placeholder={mailDraft.cc}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-700"
              />
            </div>
            <div className="sm:col-span-6">
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                Subject {mailMode === 'REPLY' && activeThread ? '(Matched to Original Thread)' : ''}
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                readOnly={mailMode === 'REPLY' && Boolean(activeThread)}
                className={`w-full px-3 py-2 text-xs border rounded-lg ${
                  mailMode === 'REPLY' && activeThread
                    ? 'border-slate-200 bg-slate-50 text-slate-700'
                    : 'border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-700'
                }`}
              />
            </div>
          </div>

          {/* Optional Tracker Attachment */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-slate-500" />
                <span>Attach Tracker File (Optional — or attach inside Gmail Draft)</span>
              </span>
              <label className="inline-flex items-center gap-1.5 px-3 py-1 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer">
                <Paperclip className="w-3.5 h-3.5" />
                <span>Choose File</span>
                <input
                  type="file"
                  multiple
                  onChange={handleAttachFiles}
                  className="hidden"
                />
              </label>
            </div>
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {attachments.map((file, idx) => (
                  <div
                    key={`${file.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-slate-200 rounded-md text-[11px] text-slate-700"
                  >
                    <span className="font-medium truncate max-w-[220px]">{file.name}</span>
                    <span className="text-slate-400">
                      ({Math.max(1, Math.round(file.size / 1024))} KB)
                    </span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      aria-label={`Remove ${file.name}`}
                      className="text-red-600 hover:text-red-800 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Exact Email Body & Table Preview (rendered cleanly via React JSX) */}
          <div className="border border-slate-300 rounded-xl overflow-hidden bg-white">
            <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
              Email Body Preview ({mailMode === 'REPLY' ? 'Task Completion Reply' : 'Initial Plan'} — Exact Table Format Preserved)
            </div>
            <div className="p-5 space-y-4 text-xs text-slate-800 leading-relaxed">
              <p className="font-semibold text-slate-900">Respected Sir,</p>
              <p>{mailDraft.introText}</p>

              <div className="border border-slate-300 rounded-xl overflow-hidden">
                <div
                  className={`${
                    mailMode === 'REPLY' ? 'bg-emerald-700' : 'bg-teal-700'
                  } text-white px-4 py-2.5 flex items-center justify-between gap-2`}
                >
                  <span className="font-bold text-xs">{mailDraft.bannerTitle}</span>
                  <span className="text-[11px] font-semibold text-teal-100">
                    {mailDraft.displayDate} &bull; {mainTasks.length} Task
                    {mainTasks.length === 1 ? '' : 's'} ({mailDraft.mainCompletedCount} Completed,{' '}
                    {mailDraft.mainPendingCount} Pending)
                  </span>
                </div>
                <div className="p-3 bg-white">
                  {mainTasks.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg">
                      {additionalTasks.length > 0
                        ? 'No initial start-of-day tasks recorded.'
                        : `No tasks recorded for ${mailDraft.displayDate}.`}
                    </div>
                  ) : (
                    renderPreviewTable(mainTasks)
                  )}
                </div>
              </div>

              {mailMode === 'REPLY' && additionalTasks.length > 0 && (
                <div className="border border-indigo-200 rounded-xl overflow-hidden">
                  <div className="bg-indigo-700 text-white px-4 py-2.5 flex items-center justify-between gap-2">
                    <span className="font-bold text-xs">Additional Activity</span>
                    <span className="text-[11px] font-semibold text-indigo-100">
                      {mailDraft.displayDate} &bull; {additionalTasks.length}{' '}
                      {additionalTasks.length === 1 ? 'Activity' : 'Activities'} (
                      {mailDraft.additionalCompletedCount} Completed,{' '}
                      {mailDraft.additionalPendingCount} Pending)
                    </span>
                  </div>
                  <div className="p-3 bg-white">
                    {renderPreviewTable(additionalTasks)}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Always-Visible Status / Result / Confirmation Dock */}
        {(errorMsg || draftResult || sentSuccessMsg || confirmSendOpen) && (
          <div className="px-5 py-3 border-t border-slate-200 bg-white space-y-2.5">
            {errorMsg && (
              <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 text-xs text-red-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span className="break-words">{errorMsg}</span>
              </div>
            )}

            {draftResult && (
              <div className="bg-amber-50/80 border border-amber-300 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-xs text-amber-950">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">
                      {mailMode === 'REPLY' && activeThread && !draftResult.staleThreadRejected
                        ? `Reply Draft created inside today's Initial Plan thread for ${googleEmail || 'your account'}!`
                        : `Gmail Draft created successfully for ${googleEmail || 'your account'}!`}
                    </div>
                    <div className="text-[11px] text-amber-900 mt-0.5">
                      {mailMode === 'REPLY' && activeThread && !draftResult.staleThreadRejected
                        ? 'Click "Open Draft in Gmail" to review and send your Completion Reply inside the Initial Plan email thread.'
                        : 'Click "Open Draft in Gmail" to open and send your styled Task Table draft directly from Gmail.'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <a
                    href={draftResult.gmailDraftComposeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white text-xs font-bold rounded-lg animate-dbl-draft-cta transition-colors"
                  >
                    <span className="relative flex h-2 w-2 shrink-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-85" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open Draft in Gmail</span>
                  </a>
                  <a
                    href={draftResult.gmailDraftsFolderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-lg"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Drafts Folder</span>
                  </a>
                </div>
              </div>
            )}

            {sentSuccessMsg && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-emerald-900 flex items-center gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>{sentSuccessMsg}</span>
              </div>
            )}

            {confirmSendOpen && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-amber-950">
                  <span className="font-bold">
                    {mailMode === 'REPLY' && activeThread
                      ? 'Confirm sending reply on existing thread:'
                      : 'Confirm sending email:'}
                  </span>{' '}
                  Send this formatted update to <span className="font-semibold">{mailDraft.to}</span>{' '}
                  (CC: <span className="font-semibold">{cc.trim() || mailDraft.cc}</span>) from{' '}
                  <span className="font-semibold">{googleEmail || 'your Google account'}</span>
                  {attachments.length > 0
                    ? ` with ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`
                    : ''}
                  ?
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={workingAction === 'send'}
                    onClick={() => setConfirmSendOpen(false)}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={workingAction === 'send'}
                    onClick={handleConfirmedSend}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{workingAction === 'send' ? 'Sending...' : 'Confirm & Send'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500">
            Sorted by Task Date &amp; Timing (A.M. to P.M.) for{' '}
            <span className="font-semibold text-slate-700">{mailDraft.displayDate}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleCopyEmail}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold border rounded-lg cursor-pointer transition-colors ${
                copiedEmail
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-white hover:bg-slate-100 border-slate-300 text-slate-700'
              }`}
            >
              {copiedEmail ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Copied Email</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Email</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={workingAction !== null || isConnecting}
              onClick={handleCreateDraft}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 text-white rounded-lg cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>
                {workingAction === 'draft'
                  ? 'Creating Draft...'
                  : isConnecting
                  ? 'Signing in...'
                  : mailMode === 'REPLY' && activeThread
                  ? 'Create Reply Draft in Gmail'
                  : 'Create Draft in Gmail'}
              </span>
            </button>
            {draftResult && (
              <button
                type="button"
                disabled={workingAction !== null || isConnecting || confirmSendOpen}
                onClick={handlePrepareDirectSend}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white rounded-lg cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {mailMode === 'REPLY' && activeThread
                    ? 'Send Reply on Same Thread'
                    : 'Send Email Now'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
