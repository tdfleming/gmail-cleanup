import { authorize } from '../auth.js';
import { listRuns, saveRun, type ListRunsResult, type RunRecord } from '../core/history.js';
import { loadRules, saveRules, type LoadRulesResult } from '../core/rulesStore.js';
import type { ApplyOptions } from '../core/runner.js';
import { createGmailClient, getAccountEmail, type GmailClient } from '../gmail.js';
import type { CleanupRule } from '../types.js';

export interface ConnectOptions {
  reauth: boolean;
  onAuthUrl: (url: string) => void;
  log: (message: string) => void;
}

/** Side effects the TUI depends on — injected so tests can use fakes. */
export interface TuiServices {
  loadRules: () => Promise<LoadRulesResult>;
  connect: (options: ConnectOptions) => Promise<{ gmail: GmailClient; account: string }>;
  saveRun: (record: RunRecord) => Promise<string>;
  listRuns: () => Promise<ListRunsResult>;
  /** Validates and writes rules.json; returns the normalized rules. */
  saveRules: (rules: readonly CleanupRule[]) => Promise<CleanupRule[]>;
  /** Extra options passed to applyPlan (tests use this to disable pacing delays). */
  applyOptions?: Partial<ApplyOptions>;
}

export function createDefaultServices(): TuiServices {
  return {
    loadRules: () => loadRules(),
    connect: async ({ reauth, onAuthUrl, log }) => {
      const auth = await authorize({
        reauth,
        onAuthUrl: (url) => onAuthUrl(url),
        log: (message) => log(message.trim()),
      });
      const gmail = createGmailClient(auth);
      const account = await getAccountEmail(gmail);
      return { gmail, account };
    },
    saveRun: (record) => saveRun(record),
    listRuns: () => listRuns(),
    saveRules: (rules) => saveRules(rules),
  };
}

/** Turns raw auth errors into something actionable. */
export function describeAuthError(message: string): string {
  if (/invalid_grant/i.test(message)) {
    return 'Your saved Google sign-in has expired or was revoked. (If this happens every week, your Google OAuth app is in Testing mode: publish it to production, then sign in again. See the README.)';
  }
  if (/credentials\.json/i.test(message)) {
    return message;
  }
  return `Could not connect to Gmail: ${message}`;
}
