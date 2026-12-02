import {
  chunkArray,
  defaultSleep,
  getHttpStatus,
  GMAIL_BATCH_MODIFY_MAX_IDS,
  withRetry,
  type GmailClient,
  type RetryOptions,
} from '../gmail.js';
import type { RuleAction } from '../types.js';
import type { RunRecord } from './history.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const GMAIL_TRASH_RETENTION_DAYS = 30;

/** One label change to apply to a group of messages. */
export interface UndoOperation {
  ruleName: string;
  action: RuleAction;
  addLabelIds: string[];
  removeLabelIds: string[];
  messageIds: string[];
}

/**
 * Builds the label changes that reverse a run, newest rule first:
 * - trash: remove TRASH from every message; add INBOX back only to messages that were in the inbox;
 * - archive: add INBOX back to messages that were in the inbox.
 * Reverse order matters when an earlier rule archived a thread that a later rule then trashed.
 */
export function planUndo(record: RunRecord): UndoOperation[] {
  const ops: UndoOperation[] = [];
  for (const entry of [...record.entries].reverse()) {
    const inbox = new Set(entry.inboxMessageIds);
    const wasInInbox = entry.messageIds.filter((id) => inbox.has(id));
    const base = { ruleName: entry.ruleName, action: entry.action };

    if (entry.action === 'trash') {
      const notInInbox = entry.messageIds.filter((id) => !inbox.has(id));
      if (wasInInbox.length > 0) {
        ops.push({ ...base, addLabelIds: ['INBOX'], removeLabelIds: ['TRASH'], messageIds: wasInInbox });
      }
      if (notInInbox.length > 0) {
        ops.push({ ...base, addLabelIds: [], removeLabelIds: ['TRASH'], messageIds: notInInbox });
      }
    } else if (wasInInbox.length > 0) {
      ops.push({ ...base, addLabelIds: ['INBOX'], removeLabelIds: [], messageIds: wasInInbox });
    }
  }
  return ops;
}

export interface RunTotals {
  trashThreads: number;
  trashMessages: number;
  archiveThreads: number;
  archiveMessages: number;
}

export function summarizeRun(record: RunRecord): RunTotals {
  const totals: RunTotals = { trashThreads: 0, trashMessages: 0, archiveThreads: 0, archiveMessages: 0 };
  for (const entry of record.entries) {
    if (entry.action === 'trash') {
      totals.trashThreads += entry.threadIds.length;
      totals.trashMessages += entry.messageIds.length;
    } else {
      totals.archiveThreads += entry.threadIds.length;
      totals.archiveMessages += entry.messageIds.length;
    }
  }
  return totals;
}

export function runAgeDays(record: RunRecord, now: Date = new Date()): number {
  return Math.floor((now.getTime() - new Date(record.finishedAt).getTime()) / DAY_MS);
}

export interface UndoCheck {
  /** Reasons undo must not run. */
  blockers: string[];
  /** Things the user should know before confirming. */
  warnings: string[];
}

export function checkUndo(record: RunRecord, currentAccount: string, now: Date = new Date()): UndoCheck {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (record.undoneAt) {
    blockers.push(`This run was already undone on ${formatTimestamp(record.undoneAt)}.`);
  }
  if (record.account.toLowerCase() !== currentAccount.toLowerCase()) {
    blockers.push(
      `This run changed ${record.account}, but you're signed in as ${currentAccount}. Sign in to that account to undo it.`
    );
  }
  if (planUndo(record).length === 0) {
    blockers.push('There is nothing to restore for this run.');
  }

  const age = runAgeDays(record, now);
  const hasTrash = record.entries.some((e) => e.action === 'trash');
  if (hasTrash && age >= GMAIL_TRASH_RETENTION_DAYS) {
    warnings.push(
      `This run is ${age} days old. Gmail permanently deletes trash after ${GMAIL_TRASH_RETENTION_DAYS} days, so some trashed messages are probably gone; they'll be skipped.`
    );
  } else if (hasTrash && age >= GMAIL_TRASH_RETENTION_DAYS - 5) {
    warnings.push(
      `This run is ${age} days old. Gmail permanently deletes trash after ${GMAIL_TRASH_RETENTION_DAYS} days — undo soon.`
    );
  }
  if (record.lastUndo && !record.undoneAt) {
    warnings.push(
      `A previous undo attempt on ${formatTimestamp(record.lastUndo.at)} didn't finish (${record.lastUndo.failedMessages} failed${record.lastUndo.cancelled ? ', stopped early' : ''}). Running it again is safe.`
    );
  }

  return { blockers, warnings };
}

export interface UndoProgress {
  processedMessages: number;
  totalMessages: number;
}

export interface UndoOptions {
  batchSize?: number;
  batchDelayMs?: number;
  retry?: RetryOptions;
  sleep?: (ms: number) => Promise<void>;
  /** Stops before the next batch when aborted. */
  signal?: AbortSignal;
  onProgress?: (progress: UndoProgress) => void;
}

export interface UndoResult {
  restoredMessages: number;
  goneMessages: number;
  failedMessages: number;
  errors: string[];
  cancelled: boolean;
}

function isMissingMessageError(err: unknown): boolean {
  const status = getHttpStatus(err);
  const message = (err as Error)?.message ?? '';
  return status === 404 || (status === 400 && /not found|invalid/i.test(message));
}

/**
 * Applies planUndo's label changes via messages.batchModify. A batch that fails with 400/404
 * (typically because some messages were permanently deleted) is split in half and retried,
 * isolating the missing messages without giving up on the rest.
 */
export async function undoRun(gmail: GmailClient, record: RunRecord, options: UndoOptions = {}): Promise<UndoResult> {
  const batchSize = Math.min(options.batchSize ?? GMAIL_BATCH_MODIFY_MAX_IDS, GMAIL_BATCH_MODIFY_MAX_IDS);
  const batchDelayMs = options.batchDelayMs ?? 350;
  const sleep = options.sleep ?? defaultSleep;
  const ops = planUndo(record);
  const totalMessages = ops.reduce((n, op) => n + op.messageIds.length, 0);

  const result: UndoResult = { restoredMessages: 0, goneMessages: 0, failedMessages: 0, errors: [], cancelled: false };
  let processedMessages = 0;

  const modify = async (op: UndoOperation, ids: string[]): Promise<void> => {
    try {
      await withRetry(
        () =>
          gmail.users.messages.batchModify({
            userId: 'me',
            requestBody: {
              ids,
              ...(op.addLabelIds.length > 0 ? { addLabelIds: op.addLabelIds } : {}),
              ...(op.removeLabelIds.length > 0 ? { removeLabelIds: op.removeLabelIds } : {}),
            },
          }),
        options.retry
      );
      result.restoredMessages += ids.length;
    } catch (err) {
      const status = getHttpStatus(err);
      if ((status === 400 || status === 404) && ids.length > 1) {
        const mid = Math.ceil(ids.length / 2);
        await modify(op, ids.slice(0, mid));
        await modify(op, ids.slice(mid));
      } else if (isMissingMessageError(err)) {
        result.goneMessages += ids.length;
      } else {
        result.failedMessages += ids.length;
        const message = (err as Error).message;
        if (!result.errors.includes(message)) result.errors.push(message);
      }
    }
  };

  let first = true;
  outer: for (const op of ops) {
    for (const ids of chunkArray(op.messageIds, batchSize)) {
      if (options.signal?.aborted) {
        result.cancelled = true;
        break outer;
      }
      if (!first && batchDelayMs > 0) await sleep(batchDelayMs);
      first = false;
      await modify(op, ids);
      processedMessages += ids.length;
      options.onProgress?.({ processedMessages, totalMessages });
    }
  }

  return result;
}

/** Returns the record updated with the undo outcome (marked undone only if it fully succeeded). */
export function recordUndo(record: RunRecord, result: UndoResult, now: Date = new Date()): RunRecord {
  const at = now.toISOString();
  const complete = result.failedMessages === 0 && !result.cancelled;
  return {
    ...record,
    ...(complete ? { undoneAt: at } : {}),
    lastUndo: {
      at,
      restoredMessages: result.restoredMessages,
      goneMessages: result.goneMessages,
      failedMessages: result.failedMessages,
      cancelled: result.cancelled,
    },
  };
}

/** Local "YYYY-MM-DD HH:MM". */
export function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function describeRunChanges(record: RunRecord): string {
  const t = summarizeRun(record);
  const parts: string[] = [];
  if (t.trashThreads > 0) parts.push(`trash ${t.trashThreads.toLocaleString('en-US')}`);
  if (t.archiveThreads > 0) parts.push(`archive ${t.archiveThreads.toLocaleString('en-US')}`);
  return parts.length > 0 ? `${parts.join(' · ')} thread(s)` : 'no changes';
}

export function describeRunStatus(record: RunRecord): string {
  if (record.undoneAt) return `undone ${formatTimestamp(record.undoneAt)}`;
  if (record.lastUndo) return 'partially undone';
  return '';
}
