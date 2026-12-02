export type RuleAction = 'archive' | 'trash';

export interface CleanupRule {
  /** Unique short identifier for the rule (displayed in logs and summary table). */
  name: string;
  /** Optional human-readable description of what this rule cleans up. */
  description?: string;
  /** Standard Gmail search query string. */
  query: string;
  /** Action to apply to matched threads. */
  action: RuleAction;
  /** Set to false to disable the rule without removing it. Defaults to true. */
  enabled?: boolean;
}

export interface ThreadPreview {
  id: string;
  subject: string;
  from?: string;
  date?: string;
  /** Plain-text excerpt of the message body (HTML entities decoded). */
  snippet?: string;
  unread?: boolean;
  /** Number of matched messages in the thread. */
  messageCount?: number;
  /** Set when metadata could not be fetched. */
  error?: string;
}

export type RuleStatus =
  | 'dry-run'
  | 'ok'
  | 'partial'
  | 'failed'
  | 'no-matches'
  | 'skipped'
  | 'cancelled';

export interface RuleExecutionResult {
  rule: CleanupRule;
  /** Total number of threads matched by the Gmail search query. */
  matchedCount: number;
  /** Number of threads targeted after deduplication and --limit. */
  targetCount: number;
  /** Number of threads actually modified (0 in dry-run). */
  modifiedCount: number;
  /** Number of matched threads skipped (e.g., already trashed by an earlier rule or excluded by --limit). */
  skippedCount: number;
  /** Number of threads that failed to modify after retries. */
  failedCount: number;
  /** First N thread previews fetched for inspection. */
  previews: ThreadPreview[];
  /** Elapsed time in milliseconds for this rule. */
  durationMs: number;
  status: RuleStatus;
  error?: string;
}

export interface CliOptions {
  /** When false (default), runs in --dry-run mode without modifying Gmail. */
  execute: boolean;
  /** Forces a fresh OAuth2 browser consent flow even if token.json exists. */
  reauth: boolean;
  /** Optional case-insensitive substring filter matching rule names. */
  ruleFilter?: string;
  /** Optional cap on threads modified per rule. */
  limit?: number;
  /** Number of threads per paced batch. */
  batchSize: number;
  /** Max concurrent thread modifications within a batch. */
  concurrency: number;
  /** Print CLI usage help and exit. */
  help: boolean;
  /** List recorded execute runs and exit. */
  history: boolean;
  /** Run ID (or "last") to undo. Previews unless `execute` is also set. */
  undo?: string;
}
