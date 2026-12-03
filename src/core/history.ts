import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { appPath } from '../paths.js';
import type { RuleAction } from '../types.js';

export const DEFAULT_HISTORY_DIR = appPath('.gmail-cleanup', 'history');
export const HISTORY_RECORD_VERSION = 1;

const RUN_ID_PATTERN = /^[A-Za-z0-9-]+$/;

/** What one rule changed during an execute run — enough to reverse it later. */
export interface RunHistoryEntry {
  ruleName: string;
  action: RuleAction;
  query: string;
  /** Threads whose messages were all modified successfully. */
  threadIds: string[];
  /** Every message ID that was modified. */
  messageIds: string[];
  /**
   * Subset of `messageIds` that carried the INBOX label just before the change.
   * Undo re-adds INBOX only to these, so it restores the original state rather than
   * pulling previously-archived mail into the inbox.
   */
  inboxMessageIds: string[];
}

export type RunSource = 'cli' | 'tui';

export interface UndoSummary {
  at: string;
  restoredMessages: number;
  /** Messages Gmail no longer has (e.g. trash permanently deleted after 30 days). */
  goneMessages: number;
  failedMessages: number;
  cancelled: boolean;
}

export interface RunRecord {
  version: number;
  id: string;
  source: RunSource;
  account: string;
  startedAt: string;
  finishedAt: string;
  entries: RunHistoryEntry[];
  /** Set once the run has been fully undone (no failures, not cancelled). */
  undoneAt?: string;
  /** Outcome of the most recent undo attempt (present even if it was partial). */
  lastUndo?: UndoSummary;
}

function isUndoSummary(value: unknown): value is UndoSummary {
  if (!value || typeof value !== 'object') return false;
  const u = value as Partial<UndoSummary>;
  return (
    typeof u.at === 'string' &&
    typeof u.restoredMessages === 'number' &&
    typeof u.goneMessages === 'number' &&
    typeof u.failedMessages === 'number' &&
    typeof u.cancelled === 'boolean'
  );
}

export function createRunId(date: Date = new Date()): string {
  const stamp = date.toISOString().replace(/[:.]/g, '-');
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

function assertValidRunId(id: string): void {
  if (!RUN_ID_PATTERN.test(id)) {
    throw new Error(`Invalid run ID "${id}"`);
  }
}

function runPath(dir: string, id: string): string {
  assertValidRunId(id);
  return path.join(dir, `${id}.json`);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function isRunRecord(value: unknown): value is RunRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<RunRecord>;
  return (
    r.version === HISTORY_RECORD_VERSION &&
    typeof r.id === 'string' &&
    RUN_ID_PATTERN.test(r.id) &&
    (r.source === 'cli' || r.source === 'tui') &&
    typeof r.account === 'string' &&
    typeof r.startedAt === 'string' &&
    typeof r.finishedAt === 'string' &&
    (r.undoneAt === undefined || typeof r.undoneAt === 'string') &&
    (r.lastUndo === undefined || isUndoSummary(r.lastUndo)) &&
    Array.isArray(r.entries) &&
    r.entries.every(
      (e) =>
        e &&
        typeof e.ruleName === 'string' &&
        (e.action === 'archive' || e.action === 'trash') &&
        typeof e.query === 'string' &&
        isStringArray(e.threadIds) &&
        isStringArray(e.messageIds) &&
        isStringArray(e.inboxMessageIds)
    )
  );
}

export async function saveRun(record: RunRecord, dir: string = DEFAULT_HISTORY_DIR): Promise<string> {
  if (!isRunRecord(record)) {
    throw new Error('Refusing to save malformed run record');
  }
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = runPath(dir, record.id);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpPath, filePath);
  return filePath;
}

export async function loadRun(id: string, dir: string = DEFAULT_HISTORY_DIR): Promise<RunRecord> {
  const filePath = runPath(dir, id);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`No run found with ID "${id}"`);
    }
    throw err;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isRunRecord(parsed)) {
    throw new Error(`Run history file ${filePath} is malformed`);
  }
  return parsed;
}

export interface ListRunsResult {
  /** Valid runs, newest first. */
  runs: RunRecord[];
  /** Files that could not be parsed (reported rather than silently dropped). */
  invalidFiles: string[];
}

export async function listRuns(dir: string = DEFAULT_HISTORY_DIR): Promise<ListRunsResult> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [], invalidFiles: [] };
    throw err;
  }

  const runs: RunRecord[] = [];
  const invalidFiles: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const filePath = path.join(dir, name);
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (isRunRecord(parsed)) runs.push(parsed);
      else invalidFiles.push(filePath);
    } catch {
      invalidFiles.push(filePath);
    }
  }

  runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return { runs, invalidFiles };
}
