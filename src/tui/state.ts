import { planRun, type RuleApplyResult, type RulePlan, type RuleScan, type RunEvent } from '../core/runner.js';
import type { BatchModifyProgress } from '../gmail.js';
import type { CleanupRule } from '../types.js';

export type StepStatus = 'pending' | 'running' | 'done' | 'error';

/** Live state of one rule during a scan/execute run. */
export interface RuleRow {
  rule: CleanupRule;
  scanStatus: StepStatus;
  /** Running totals while Gmail search pages stream in. */
  scannedThreads: number;
  scannedMessages: number;
  scan?: RuleScan;
  applyStatus: StepStatus;
  progress?: BatchModifyProgress;
  result?: RuleApplyResult;
}

export type Phase =
  | 'loading'
  | 'connecting'
  | 'auth-error'
  | 'fatal'
  | 'home'
  | 'scanning'
  | 'results'
  | 'confirm'
  | 'executing'
  | 'done';

export interface TuiState {
  phase: Phase;
  rulesPath?: string;
  rulesCreated: boolean;
  allRules: CleanupRule[];
  /** Parallel to allRules: which rules to include in the next run (session-only). */
  selected: boolean[];
  account?: string;
  authUrl?: string;
  notice?: string;
  error?: string;
  cursor: number;
  rows: RuleRow[];
  plans: RulePlan[];
  cancelling: boolean;
  runId?: string;
  historyPath?: string;
  historyError?: string;
  startedAt?: number;
  finishedAt?: number;
  showHelp: boolean;
}

export type Action =
  | { type: 'rules-loaded'; rules: CleanupRule[]; rulesPath: string; created: boolean }
  | { type: 'fatal'; message: string }
  | { type: 'connecting' }
  | { type: 'auth-url'; url: string }
  | { type: 'notice'; message: string }
  | { type: 'connected'; account: string }
  | { type: 'auth-failed'; message: string }
  | { type: 'cursor'; delta: number }
  | { type: 'toggle-rule' }
  | { type: 'toggle-all' }
  | { type: 'scan-start'; now: number }
  | { type: 'run-event'; event: RunEvent }
  | { type: 'scan-complete'; scans: RuleScan[] }
  | { type: 'confirm' }
  | { type: 'back' }
  | { type: 'apply-start'; now: number }
  | { type: 'cancel-requested' }
  | {
      type: 'apply-complete';
      now: number;
      results: RuleApplyResult[];
      runId?: string;
      historyPath?: string;
      historyError?: string;
    }
  | { type: 'toggle-help' };

export const initialState: TuiState = {
  phase: 'loading',
  rulesCreated: false,
  allRules: [],
  selected: [],
  cursor: 0,
  rows: [],
  plans: [],
  cancelling: false,
  showHelp: false,
};

export function isSelectable(rule: CleanupRule): boolean {
  return rule.enabled !== false;
}

export function selectedRules(state: TuiState): CleanupRule[] {
  return state.allRules.filter((rule, i) => state.selected[i] && isSelectable(rule));
}

export interface PlanTotals {
  trashThreads: number;
  trashMessages: number;
  archiveThreads: number;
  archiveMessages: number;
}

export function planMessageCount(plan: RulePlan): number {
  return plan.targetThreadIds.reduce(
    (sum, id) => sum + (plan.scan.messageIdsByThread.get(id)?.length ?? 0),
    0
  );
}

export function planTotals(plans: readonly RulePlan[]): PlanTotals {
  const totals: PlanTotals = { trashThreads: 0, trashMessages: 0, archiveThreads: 0, archiveMessages: 0 };
  for (const plan of plans) {
    const threads = plan.targetThreadIds.length;
    const messages = planMessageCount(plan);
    if (plan.rule.action === 'trash') {
      totals.trashThreads += threads;
      totals.trashMessages += messages;
    } else {
      totals.archiveThreads += threads;
      totals.archiveMessages += messages;
    }
  }
  return totals;
}

function cursorLimit(state: TuiState): number {
  switch (state.phase) {
    case 'home':
      return state.allRules.length;
    case 'scanning':
    case 'results':
    case 'executing':
    case 'done':
      return state.rows.length;
    default:
      return 0;
  }
}

function updateRow(rows: RuleRow[], index: number, patch: (row: RuleRow) => Partial<RuleRow>): RuleRow[] {
  return rows.map((row, i) => (i === index ? { ...row, ...patch(row) } : row));
}

function applyRunEvent(state: TuiState, event: RunEvent): TuiState {
  const { index } = event;
  switch (event.type) {
    case 'scan-start':
      return { ...state, rows: updateRow(state.rows, index, () => ({ scanStatus: 'running' })) };
    case 'scan-page':
      return {
        ...state,
        rows: updateRow(state.rows, index, () => ({
          scannedThreads: event.threads,
          scannedMessages: event.messages,
        })),
      };
    case 'scan-done':
      return {
        ...state,
        rows: updateRow(state.rows, index, () => ({
          scanStatus: event.scan.error ? 'error' : 'done',
          scan: event.scan,
          scannedThreads: event.scan.threadIds.length,
          scannedMessages: event.scan.totalMessages,
        })),
        // Keep plans in sync so the table can show "will modify" counts as rules finish.
        plans: [...state.plans.slice(0, index), event.plan],
      };
    case 'apply-start':
      return { ...state, rows: updateRow(state.rows, index, () => ({ applyStatus: 'running' })) };
    case 'apply-progress':
      return { ...state, rows: updateRow(state.rows, index, () => ({ progress: event.progress })) };
    case 'apply-done':
      return {
        ...state,
        rows: updateRow(state.rows, index, () => ({
          applyStatus: event.result.status === 'failed' ? 'error' : 'done',
          result: event.result,
        })),
      };
  }
}

export function reducer(state: TuiState, action: Action): TuiState {
  switch (action.type) {
    case 'rules-loaded':
      return {
        ...state,
        allRules: action.rules,
        selected: action.rules.map(isSelectable),
        rulesPath: action.rulesPath,
        rulesCreated: action.created,
      };

    case 'fatal':
      return { ...state, phase: 'fatal', error: action.message };

    case 'connecting':
      return { ...state, phase: 'connecting', authUrl: undefined, error: undefined, notice: undefined };

    case 'auth-url':
      return { ...state, authUrl: action.url };

    case 'notice':
      return { ...state, notice: action.message };

    case 'connected':
      return { ...state, phase: 'home', account: action.account, authUrl: undefined, cursor: 0 };

    case 'auth-failed':
      return { ...state, phase: 'auth-error', error: action.message, authUrl: undefined };

    case 'cursor': {
      const limit = cursorLimit(state);
      if (limit === 0) return state;
      const cursor = Math.max(0, Math.min(limit - 1, state.cursor + action.delta));
      return cursor === state.cursor ? state : { ...state, cursor };
    }

    case 'toggle-rule': {
      if (state.phase !== 'home') return state;
      const rule = state.allRules[state.cursor];
      if (!rule || !isSelectable(rule)) return state;
      const selected = [...state.selected];
      selected[state.cursor] = !selected[state.cursor];
      return { ...state, selected };
    }

    case 'toggle-all': {
      if (state.phase !== 'home') return state;
      const selectable = state.allRules.map(isSelectable);
      const allOn = state.allRules.every((rule, i) => !selectable[i] || state.selected[i]);
      return { ...state, selected: selectable.map((ok) => ok && !allOn) };
    }

    case 'scan-start': {
      if (state.phase !== 'home' && state.phase !== 'results') return state;
      const rules = selectedRules(state);
      if (rules.length === 0) return state;
      return {
        ...state,
        phase: 'scanning',
        cursor: 0,
        plans: [],
        rows: rules.map((rule) => ({
          rule,
          scanStatus: 'pending',
          scannedThreads: 0,
          scannedMessages: 0,
          applyStatus: 'pending',
        })),
        runId: undefined,
        historyPath: undefined,
        historyError: undefined,
        startedAt: action.now,
        finishedAt: undefined,
      };
    }

    case 'run-event':
      return applyRunEvent(state, action.event);

    case 'scan-complete':
      return { ...state, phase: 'results', plans: planRun(action.scans) };

    case 'confirm': {
      if (state.phase !== 'results') return state;
      const totals = planTotals(state.plans);
      if (totals.trashThreads + totals.archiveThreads === 0) return state;
      return { ...state, phase: 'confirm' };
    }

    case 'back':
      if (state.showHelp) return { ...state, showHelp: false };
      switch (state.phase) {
        case 'confirm':
          return { ...state, phase: 'results' };
        case 'results':
        case 'done':
          return { ...state, phase: 'home', cursor: 0, rows: [], plans: [], cancelling: false };
        default:
          return state;
      }

    case 'apply-start':
      if (state.phase !== 'confirm') return state;
      return { ...state, phase: 'executing', cursor: 0, cancelling: false, startedAt: action.now };

    case 'cancel-requested':
      return state.phase === 'executing' ? { ...state, cancelling: true } : state;

    case 'apply-complete':
      return {
        ...state,
        phase: 'done',
        finishedAt: action.now,
        rows: state.rows.map((row, i) => {
          const result = action.results[i];
          return result
            ? { ...row, result, applyStatus: result.status === 'failed' ? 'error' : 'done' }
            : row;
        }),
        runId: action.runId,
        historyPath: action.historyPath,
        historyError: action.historyError,
      };

    case 'toggle-help':
      return { ...state, showHelp: !state.showHelp };
  }
}
