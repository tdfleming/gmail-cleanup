import {
  batchModifyThreads,
  fetchThreadPreviews,
  listMatchingMessages,
  type BatchModifyProgress,
  type GmailClient,
  type RetryOptions,
} from '../gmail.js';
import type { CleanupRule, RuleExecutionResult, RuleStatus, ThreadPreview } from '../types.js';
import type { RunHistoryEntry } from './history.js';

export const PREVIEW_COUNT = 5;

/** Raw result of running one rule's Gmail search. */
export interface RuleScan {
  rule: CleanupRule;
  /** Matched thread IDs in Gmail search order. */
  threadIds: string[];
  messageIdsByThread: Map<string, string[]>;
  totalMessages: number;
  /** Sample of the first planned target threads (after dedup and limit). */
  previews: ThreadPreview[];
  durationMs: number;
  error?: string;
}

/** Which of a rule's matched threads will actually be modified. */
export interface RulePlan {
  rule: CleanupRule;
  scan: RuleScan;
  /** Matched threads not already handled by an earlier rule (includes user-excluded ones). */
  candidateThreadIds: string[];
  targetThreadIds: string[];
  /** Threads already handled by an earlier rule in this run. */
  duplicateCount: number;
  /** Threads the user chose to keep. */
  excludedCount: number;
  /** Threads dropped by the per-rule limit. */
  limitedCount: number;
}

export interface PlanOptions {
  /** Rule name → thread IDs the user unchecked. */
  exclusions?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Max threads to modify per rule. */
  limit?: number;
}

export interface RuleApplyResult {
  plan: RulePlan;
  modifiedThreads: number;
  modifiedMessages: number;
  failedThreadCount: number;
  failedBatches: Array<{ threadIds: string[]; messageCount: number; error: string }>;
  durationMs: number;
  status: RuleStatus;
  error?: string;
  /** Present when anything was modified. */
  historyEntry?: RunHistoryEntry;
}

export type RunEvent =
  | { type: 'scan-start'; index: number; rule: CleanupRule }
  | { type: 'scan-page'; index: number; rule: CleanupRule; threads: number; messages: number; pageNumber: number }
  | { type: 'scan-done'; index: number; scan: RuleScan; plan: RulePlan }
  | { type: 'apply-start'; index: number; plan: RulePlan }
  | { type: 'apply-progress'; index: number; plan: RulePlan; progress: BatchModifyProgress }
  | { type: 'apply-done'; index: number; result: RuleApplyResult };

export type RunEventListener = (event: RunEvent) => void;

export function selectRules(allRules: readonly CleanupRule[], ruleFilter?: string): CleanupRule[] {
  const enabled = allRules.filter((rule) => rule.enabled !== false);
  if (!ruleFilter) return enabled;
  const needle = ruleFilter.toLowerCase();
  return enabled.filter((rule) => rule.name.toLowerCase().includes(needle));
}

/**
 * Decides which threads each rule will modify, in rule order:
 * - a thread an earlier rule will trash is skipped by every later rule;
 * - a thread an earlier rule will archive is skipped by later archive rules
 *   (but can still be trashed by a later trash rule);
 * - user exclusions and the per-rule limit are then applied.
 *
 * Pure function — the TUI re-runs it whenever exclusions change.
 */
export function planRun(scans: readonly RuleScan[], options: PlanOptions = {}): RulePlan[] {
  const toTrash = new Set<string>();
  const toArchive = new Set<string>();

  return scans.map((scan) => {
    const { rule } = scan;
    if (scan.error) {
      return {
        rule,
        scan,
        candidateThreadIds: [],
        targetThreadIds: [],
        duplicateCount: 0,
        excludedCount: 0,
        limitedCount: 0,
      };
    }

    const excluded = options.exclusions?.get(rule.name);
    let duplicateCount = 0;
    let excludedCount = 0;
    const candidateThreadIds: string[] = [];
    const eligible: string[] = [];

    for (const id of scan.threadIds) {
      if (toTrash.has(id) || (rule.action === 'archive' && toArchive.has(id))) {
        duplicateCount += 1;
        continue;
      }
      candidateThreadIds.push(id);
      if (excluded?.has(id)) {
        excludedCount += 1;
      } else {
        eligible.push(id);
      }
    }

    const targetThreadIds = options.limit !== undefined ? eligible.slice(0, options.limit) : eligible;
    const claimed = rule.action === 'trash' ? toTrash : toArchive;
    for (const id of targetThreadIds) claimed.add(id);

    return {
      rule,
      scan,
      candidateThreadIds,
      targetThreadIds,
      duplicateCount,
      excludedCount,
      limitedCount: eligible.length - targetThreadIds.length,
    };
  });
}

export interface ScanOptions {
  limit?: number;
  previewCount?: number;
  retry?: RetryOptions;
  onEvent?: RunEventListener;
}

/** Runs every rule's search (read-only) and fetches a few preview subjects per rule. */
export async function scanRules(
  gmail: GmailClient,
  rules: readonly CleanupRule[],
  options: ScanOptions = {}
): Promise<RuleScan[]> {
  const previewCount = options.previewCount ?? PREVIEW_COUNT;
  const scans: RuleScan[] = [];

  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]!;
    const start = Date.now();
    options.onEvent?.({ type: 'scan-start', index, rule });

    let scan: RuleScan;
    try {
      const matched = await listMatchingMessages(gmail, rule.query, {
        retry: options.retry,
        onPage: ({ threads, messages, pageNumber }) =>
          options.onEvent?.({ type: 'scan-page', index, rule, threads, messages, pageNumber }),
      });
      scan = {
        rule,
        threadIds: matched.threadIds,
        messageIdsByThread: matched.messageIdsByThread,
        totalMessages: matched.totalMessages,
        previews: [],
        durationMs: 0,
      };
      // Plan incrementally so previews show threads this rule will actually touch.
      const plan = planRun([...scans, scan], { limit: options.limit }).at(-1)!;
      scan.previews = await fetchThreadPreviews(gmail, plan.targetThreadIds, previewCount, options.retry);
    } catch (err) {
      scan = {
        rule,
        threadIds: [],
        messageIdsByThread: new Map(),
        totalMessages: 0,
        previews: [],
        durationMs: 0,
        error: (err as Error).message,
      };
    }

    scan.durationMs = Date.now() - start;
    scans.push(scan);
    const plan = planRun(scans, { limit: options.limit }).at(-1)!;
    options.onEvent?.({ type: 'scan-done', index, scan, plan });
  }

  return scans;
}

export interface ApplyOptions {
  batchSize?: number;
  concurrency?: number;
  batchDelayMs?: number;
  retry?: RetryOptions;
  sleep?: (ms: number) => Promise<void>;
  /** Abort to stop after the in-flight batches; remaining rules are marked cancelled. */
  signal?: AbortSignal;
  onEvent?: RunEventListener;
}

function emptyResult(plan: RulePlan, status: RuleStatus, error?: string): RuleApplyResult {
  return {
    plan,
    modifiedThreads: 0,
    modifiedMessages: 0,
    failedThreadCount: 0,
    failedBatches: [],
    durationMs: 0,
    status,
    error,
  };
}

/**
 * Finds which of `messageIds` currently carry the INBOX label, so undo can restore it precisely.
 */
async function snapshotInboxMessages(
  gmail: GmailClient,
  query: string,
  messageIds: ReadonlySet<string>,
  retry?: RetryOptions
): Promise<Set<string>> {
  const inInbox = await listMatchingMessages(gmail, `(${query}) in:inbox`, { retry });
  const result = new Set<string>();
  for (const ids of inInbox.messageIdsByThread.values()) {
    for (const id of ids) {
      if (messageIds.has(id)) result.add(id);
    }
  }
  return result;
}

/**
 * Applies each plan's action to exactly the planned thread IDs (no re-query), recording
 * what changed so the run can be undone.
 */
export async function applyPlan(
  gmail: GmailClient,
  plans: readonly RulePlan[],
  options: ApplyOptions = {}
): Promise<RuleApplyResult[]> {
  const results: RuleApplyResult[] = [];

  for (let index = 0; index < plans.length; index += 1) {
    const plan = plans[index]!;
    const { rule, scan } = plan;
    let result: RuleApplyResult;

    if (scan.error) {
      result = emptyResult(plan, 'failed', scan.error);
    } else if (options.signal?.aborted) {
      result = emptyResult(plan, 'cancelled');
    } else if (plan.targetThreadIds.length === 0) {
      result = emptyResult(plan, scan.threadIds.length === 0 ? 'no-matches' : 'skipped');
    } else {
      const start = Date.now();
      options.onEvent?.({ type: 'apply-start', index, plan });
      try {
        const targetMessageIds = new Set(
          plan.targetThreadIds.flatMap((id) => scan.messageIdsByThread.get(id) ?? [])
        );
        const inboxIds = await snapshotInboxMessages(gmail, rule.query, targetMessageIds, options.retry);

        const res = await batchModifyThreads(
          gmail,
          plan.targetThreadIds,
          scan.messageIdsByThread,
          rule.action,
          {
            batchSize: options.batchSize,
            concurrency: options.concurrency,
            batchDelayMs: options.batchDelayMs,
            retry: options.retry,
            sleep: options.sleep,
            signal: options.signal,
            onProgress: (progress) => options.onEvent?.({ type: 'apply-progress', index, plan, progress }),
          }
        );

        const status: RuleStatus = res.cancelled
          ? 'cancelled'
          : res.failedThreadCount === 0
            ? 'ok'
            : res.modifiedMessages > 0
              ? 'partial'
              : 'failed';

        result = {
          plan,
          modifiedThreads: res.modifiedThreads,
          modifiedMessages: res.modifiedMessages,
          failedThreadCount: res.failedThreadCount,
          failedBatches: res.failedThreads,
          durationMs: Date.now() - start,
          status,
          historyEntry:
            res.succeededMessageIds.length > 0
              ? {
                  ruleName: rule.name,
                  action: rule.action,
                  query: rule.query,
                  threadIds: res.succeededThreadIds,
                  messageIds: res.succeededMessageIds,
                  inboxMessageIds: res.succeededMessageIds.filter((id) => inboxIds.has(id)),
                }
              : undefined,
        };
      } catch (err) {
        result = { ...emptyResult(plan, 'failed', (err as Error).message), durationMs: Date.now() - start };
      }
    }

    results.push(result);
    options.onEvent?.({ type: 'apply-done', index, result });
  }

  return results;
}

/** Converts a plan (dry-run) or apply result (execute) into a summary-table row. */
export function toExecutionResult(plan: RulePlan, applied?: RuleApplyResult): RuleExecutionResult {
  const { scan } = plan;
  const base = {
    rule: plan.rule,
    matchedCount: scan.threadIds.length,
    targetCount: plan.targetThreadIds.length,
    skippedCount: plan.duplicateCount + plan.excludedCount + plan.limitedCount,
    previews: scan.previews,
  };

  if (applied) {
    return {
      ...base,
      modifiedCount: applied.modifiedThreads,
      failedCount: applied.failedThreadCount,
      durationMs: scan.durationMs + applied.durationMs,
      status: applied.status,
      error: applied.error,
    };
  }

  let status: RuleStatus = 'dry-run';
  if (scan.error) status = 'failed';
  else if (plan.targetThreadIds.length === 0) status = scan.threadIds.length === 0 ? 'no-matches' : 'skipped';

  return {
    ...base,
    modifiedCount: 0,
    failedCount: 0,
    durationMs: scan.durationMs,
    status,
    error: scan.error,
  };
}
