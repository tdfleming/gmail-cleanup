import type { RunRecord } from '../core/history.js';
import { planRun, type RuleApplyResult, type RulePlan, type RuleScan, type RunEvent } from '../core/runner.js';
import { checkUndo, type UndoCheck, type UndoProgress, type UndoResult } from '../core/undo.js';
import type { BatchModifyProgress } from '../gmail.js';
import type { CleanupRule, ThreadPreview } from '../types.js';
import {
  applyDraft,
  EDITOR_FIELDS,
  isDirty,
  moveRule,
  toDraft,
  uniqueRuleName,
  type EditorKey,
  type EditorState,
  type QueryTestResult,
  type RulesScreenState,
} from './rulesEditor.js';

/** Thread metadata is fetched in pages of this many threads. */
export const REVIEW_PAGE_SIZE = 50;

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
  | 'review'
  | 'rules'
  | 'rule-edit'
  | 'history'
  | 'undo-confirm'
  | 'undoing'
  | 'undo-done'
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
  /** Rule name → thread IDs the user chose to keep (not modify). Cleared when returning home. */
  exclusions: Map<string, Set<string>>;
  /** Lazily loaded thread metadata (subject/from/date/snippet), keyed by thread ID. */
  threadMeta: Map<string, ThreadPreview>;
  review?: ReviewState;
  rulesScreen?: RulesScreenState;
  editor?: EditorState;
  /** Incremented on every user edit to the rules; the App saves rules.json when it changes. */
  rulesVersion: number;
  /** Last version successfully written to rules.json. */
  savedRulesVersion: number;
  rulesSaveError?: string;
  history?: HistoryState;
  undo?: UndoState;
}

export interface HistoryState {
  runs: RunRecord[];
  invalidFiles: string[];
  cursor: number;
  loading: boolean;
  error?: string;
}

export interface UndoState {
  run: RunRecord;
  check: UndoCheck;
  progress?: UndoProgress;
  result?: UndoResult;
  cancelling: boolean;
  saveError?: string;
}

export interface ReviewState {
  /** Index into rows/plans of the rule being reviewed. */
  ruleIndex: number;
  /** Index into reviewRows(state). */
  cursor: number;
  filter: string;
  editingFilter: boolean;
  /** Keep fetching metadata until every candidate thread is loaded. */
  loadAll: boolean;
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
  | { type: 'toggle-help' }
  | { type: 'open-review' }
  | { type: 'review-cursor'; delta?: number; to?: 'start' | 'end' }
  | { type: 'toggle-thread' }
  | { type: 'set-excluded'; threadIds: readonly string[]; excluded: boolean }
  | { type: 'filter-edit' }
  | { type: 'filter-text'; text: string }
  /** Appends to / deletes from the current filter (reducer-side, so rapid keystrokes aren't lost). */
  | { type: 'filter-append'; text: string }
  | { type: 'filter-backspace' }
  | { type: 'filter-done' }
  | { type: 'filter-clear' }
  | { type: 'toggle-load-all' }
  | { type: 'meta-loaded'; previews: readonly ThreadPreview[] }
  | { type: 'review-set-shown'; excluded: boolean }
  | { type: 'history-open' }
  | { type: 'history-loaded'; runs: RunRecord[]; invalidFiles: string[] }
  | { type: 'history-failed'; message: string }
  | { type: 'history-cursor'; delta: number }
  | { type: 'undo-request'; now: Date }
  | { type: 'undo-start' }
  | { type: 'undo-progress'; progress: UndoProgress }
  | { type: 'undo-cancel-requested' }
  | { type: 'undo-complete'; result: UndoResult; record: RunRecord; saveError?: string }
  | { type: 'review-toggle-sender' }
  /** esc on the thread list: clears an active filter first, otherwise goes back. */
  | { type: 'review-escape' }
  | { type: 'rules-open' }
  | { type: 'rules-cursor'; delta: number }
  | { type: 'rules-toggle-enabled' }
  | { type: 'rules-move'; delta: number }
  | { type: 'rules-delete-request' }
  | { type: 'rules-delete-confirm' }
  | { type: 'rules-delete-cancel' }
  | { type: 'rules-saved'; version: number }
  | { type: 'rules-save-failed'; message: string }
  /** index 'cursor' opens the rule under the rules-list cursor (resolved against current state). */
  | { type: 'editor-open'; index: number | null | 'cursor' }
  /** Raw keypress in the editor, interpreted against the current state (no stale closures). */
  | { type: 'editor-input'; input: string; key: EditorKey }
  | { type: 'editor-field'; delta: number }
  | { type: 'editor-type'; text: string }
  | { type: 'editor-backspace' }
  | { type: 'editor-clear' }
  | { type: 'editor-toggle' }
  | { type: 'editor-save' }
  | { type: 'editor-cancel' }
  | { type: 'editor-keep-editing' }
  | { type: 'test-start' }
  | { type: 'test-result'; result: QueryTestResult };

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
  exclusions: new Map(),
  threadMeta: new Map(),
  rulesVersion: 0,
  savedRulesVersion: 0,
};

/** Replaces the rule list after a user edit, preserving per-session selection by rule name. */
function withRules(state: TuiState, rules: CleanupRule[], cursor: number): TuiState {
  const previous = new Map(state.allRules.map((rule, i) => [rule.name, state.selected[i] ?? true]));
  return {
    ...state,
    allRules: rules,
    selected: rules.map((rule) => isSelectable(rule) && (previous.get(rule.name) ?? true)),
    rulesVersion: state.rulesVersion + 1,
    rulesSaveError: undefined,
    rulesScreen: { cursor: Math.max(0, Math.min(rules.length - 1, cursor)), confirmDelete: false },
  };
}

function withEditor(state: TuiState, patch: Partial<EditorState>): TuiState {
  return state.editor ? { ...state, editor: { ...state.editor, ...patch } } : state;
}

export function currentField(state: TuiState) {
  return state.editor ? EDITOR_FIELDS[state.editor.field] : undefined;
}

/** Extracts the email address from a From header, lowercased, for grouping by sender. */
export function senderKey(from: string | undefined): string | undefined {
  if (!from) return undefined;
  const address = from.match(/<([^>]+)>/)?.[1] ?? from;
  return address.trim().toLowerCase() || undefined;
}

/** Display name from a From header ("Shop <a@b>" → "Shop"), falling back to the address. */
export function senderLabel(from: string | undefined): string {
  if (!from) return '';
  const name = from
    .replace(/<[^>]*>/, '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();
  return name || senderKey(from) || from;
}

export function matchesFilter(meta: ThreadPreview | undefined, filter: string): boolean {
  if (!filter) return true;
  if (!meta) return false;
  const needle = filter.toLowerCase();
  return meta.subject.toLowerCase().includes(needle) || (meta.from?.toLowerCase().includes(needle) ?? false);
}

export function reviewPlan(state: TuiState): RulePlan | undefined {
  return state.review ? state.plans[state.review.ruleIndex] : undefined;
}

/** Thread IDs shown on the review screen (all candidates, or loaded ones matching the filter). */
export function reviewRows(state: TuiState): string[] {
  const plan = reviewPlan(state);
  if (!plan || !state.review) return [];
  const { filter } = state.review;
  if (!filter) return plan.candidateThreadIds;
  return plan.candidateThreadIds.filter((id) => matchesFilter(state.threadMeta.get(id), filter));
}

export function isExcluded(state: TuiState, ruleName: string, threadId: string): boolean {
  return state.exclusions.get(ruleName)?.has(threadId) ?? false;
}

/** Scroll window that keeps the cursor roughly centered. */
export function reviewViewport(cursor: number, total: number, visible: number): { start: number; end: number } {
  const size = Math.max(1, visible);
  const start = Math.max(0, Math.min(cursor - Math.floor(size / 2), total - size));
  return { start, end: Math.min(total, start + size) };
}

/**
 * For threads excluded from the rule at `ruleIndex`: which later rule (if any) will still modify them.
 */
export function laterHandlers(state: TuiState, ruleIndex: number): Map<string, RulePlan> {
  const handlers = new Map<string, RulePlan>();
  const excluded = state.exclusions.get(state.plans[ruleIndex]?.rule.name ?? '');
  if (!excluded || excluded.size === 0) return handlers;
  for (const plan of state.plans.slice(ruleIndex + 1)) {
    for (const id of plan.targetThreadIds) {
      if (excluded.has(id) && !handlers.has(id)) handlers.set(id, plan);
    }
  }
  return handlers;
}

export interface KeptSummary {
  /** Kept threads no rule will modify. */
  untouched: number;
  /** Kept from one rule but still modified by a later rule. */
  handledLater: number;
}

export function keptSummary(state: TuiState): KeptSummary {
  const kept = new Set<string>();
  for (const ids of state.exclusions.values()) for (const id of ids) kept.add(id);
  const targeted = new Set(state.plans.flatMap((p) => p.targetThreadIds));
  let handledLater = 0;
  for (const id of kept) if (targeted.has(id)) handledLater += 1;
  return { untouched: kept.size - handledLater, handledLater };
}

function withExclusions(
  state: TuiState,
  ruleName: string,
  threadIds: readonly string[],
  excluded: boolean
): TuiState {
  if (threadIds.length === 0) return state;
  const exclusions = new Map(state.exclusions);
  const set = new Set(exclusions.get(ruleName));
  for (const id of threadIds) {
    if (excluded) set.add(id);
    else set.delete(id);
  }
  if (set.size > 0) exclusions.set(ruleName, set);
  else exclusions.delete(ruleName);
  return {
    ...state,
    exclusions,
    plans: planRun(
      state.plans.map((p) => p.scan),
      { exclusions }
    ),
  };
}

function withReview(state: TuiState, patch: Partial<ReviewState>): TuiState {
  return state.review ? { ...state, review: { ...state.review, ...patch } } : state;
}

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

function requestTest(state: TuiState): TuiState {
  return state.editor ? withEditor(state, { testRequest: state.editor.testRequest + 1 }) : state;
}

/** Interprets one keypress in the rule editor. */
function editorInput(state: TuiState, input: string, key: EditorKey): TuiState {
  const editor = state.editor;
  if (state.phase !== 'rule-edit' || !editor) return state;

  if (editor.confirmDiscard) {
    if (input === 'y') return reducer(state, { type: 'editor-cancel' });
    if (input === 'n' || key.escape) return reducer(state, { type: 'editor-keep-editing' });
    return state;
  }
  if (key.escape) return reducer(state, { type: 'editor-cancel' });
  if (key.ctrl && input === 't') return requestTest(state);
  if (key.ctrl && input === 'u') return reducer(state, { type: 'editor-clear' });
  if (key.upArrow || (key.tab && key.shift)) return reducer(state, { type: 'editor-field', delta: -1 });
  if (key.downArrow || key.tab) return reducer(state, { type: 'editor-field', delta: 1 });

  const def = EDITOR_FIELDS[editor.field];
  if (!def) return state;
  switch (def.kind) {
    case 'text':
      if (key.return) return reducer(state, { type: 'editor-field', delta: 1 });
      if (key.backspace || key.delete) return reducer(state, { type: 'editor-backspace' });
      if (input && !key.ctrl && !key.meta) return reducer(state, { type: 'editor-type', text: input });
      return state;
    case 'toggle':
      if (input === ' ' || key.return || key.leftArrow || key.rightArrow) {
        return reducer(state, { type: 'editor-toggle' });
      }
      return state;
    case 'button':
      if (!key.return && input !== ' ') return state;
      if (def.key === 'test') return requestTest(state);
      if (def.key === 'save') return reducer(state, { type: 'editor-save' });
      return reducer(state, { type: 'editor-cancel' });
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
      return { ...state, phase: 'results', plans: planRun(action.scans, { exclusions: state.exclusions }) };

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
        case 'review':
          return { ...state, phase: 'results', cursor: state.review?.ruleIndex ?? 0, review: undefined };
        case 'history':
          return { ...state, phase: 'home', history: state.history && { ...state.history, loading: false } };
        case 'undo-confirm':
        case 'undo-done':
          return { ...state, phase: 'history', undo: undefined };
        case 'rules':
          if (state.rulesScreen?.confirmDelete) {
            return { ...state, rulesScreen: { ...state.rulesScreen, confirmDelete: false } };
          }
          return { ...state, phase: 'home', cursor: state.rulesScreen?.cursor ?? 0, rulesScreen: undefined };
        case 'results':
        case 'done':
          return {
            ...state,
            phase: 'home',
            cursor: 0,
            rows: [],
            plans: [],
            cancelling: false,
            exclusions: new Map(),
          };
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

    case 'open-review': {
      if (state.phase !== 'results') return state;
      const plan = state.plans[state.cursor];
      if (!plan || plan.candidateThreadIds.length === 0) return state;
      return {
        ...state,
        phase: 'review',
        review: { ruleIndex: state.cursor, cursor: 0, filter: '', editingFilter: false, loadAll: false },
      };
    }

    case 'review-cursor': {
      if (!state.review) return state;
      const total = reviewRows(state).length;
      if (total === 0) return state;
      let cursor = state.review.cursor + (action.delta ?? 0);
      if (action.to === 'start') cursor = 0;
      if (action.to === 'end') cursor = total - 1;
      cursor = Math.max(0, Math.min(total - 1, cursor));
      return cursor === state.review.cursor ? state : withReview(state, { cursor });
    }

    case 'toggle-thread': {
      const plan = reviewPlan(state);
      const id = reviewRows(state)[state.review?.cursor ?? 0];
      if (!plan || !id) return state;
      return withExclusions(state, plan.rule.name, [id], !isExcluded(state, plan.rule.name, id));
    }

    case 'set-excluded': {
      const plan = reviewPlan(state);
      if (!plan) return state;
      return withExclusions(state, plan.rule.name, action.threadIds, action.excluded);
    }

    case 'filter-edit':
      return withReview(state, { editingFilter: true });

    case 'filter-text':
      return withReview(state, { filter: action.text, cursor: 0 });

    case 'filter-append':
      return state.review ? withReview(state, { filter: state.review.filter + action.text, cursor: 0 }) : state;

    case 'filter-backspace':
      return state.review ? withReview(state, { filter: state.review.filter.slice(0, -1), cursor: 0 }) : state;

    case 'filter-done':
      return withReview(state, { editingFilter: false });

    case 'filter-clear':
      return withReview(state, { filter: '', editingFilter: false, cursor: 0 });

    case 'toggle-load-all':
      return withReview(state, { loadAll: !state.review?.loadAll });

    case 'rules-open':
      if (state.phase !== 'home') return state;
      return {
        ...state,
        phase: 'rules',
        rulesScreen: { cursor: Math.min(state.cursor, Math.max(0, state.allRules.length - 1)), confirmDelete: false },
      };

    case 'rules-cursor': {
      if (!state.rulesScreen || state.allRules.length === 0) return state;
      const cursor = Math.max(0, Math.min(state.allRules.length - 1, state.rulesScreen.cursor + action.delta));
      return { ...state, rulesScreen: { cursor, confirmDelete: false } };
    }

    case 'rules-toggle-enabled': {
      const cursor = state.rulesScreen?.cursor ?? 0;
      const rule = state.allRules[cursor];
      if (state.phase !== 'rules' || !rule) return state;
      const rules = state.allRules.map((r, i) => (i === cursor ? { ...r, enabled: r.enabled === false } : r));
      return withRules(state, rules, cursor);
    }

    case 'rules-move': {
      const cursor = state.rulesScreen?.cursor ?? 0;
      if (state.phase !== 'rules') return state;
      const rules = moveRule(state.allRules, cursor, action.delta);
      return rules ? withRules(state, rules, cursor + action.delta) : state;
    }

    case 'rules-delete-request':
      if (state.phase !== 'rules' || !state.rulesScreen || state.allRules.length === 0) return state;
      return { ...state, rulesScreen: { ...state.rulesScreen, confirmDelete: true } };

    case 'rules-delete-confirm': {
      if (state.phase !== 'rules' || !state.rulesScreen?.confirmDelete) return state;
      const cursor = state.rulesScreen.cursor;
      return withRules(
        state,
        state.allRules.filter((_, i) => i !== cursor),
        cursor
      );
    }

    case 'rules-delete-cancel':
      return state.rulesScreen ? { ...state, rulesScreen: { ...state.rulesScreen, confirmDelete: false } } : state;

    case 'rules-saved':
      return {
        ...state,
        savedRulesVersion: Math.max(state.savedRulesVersion, action.version),
        rulesSaveError: undefined,
      };

    case 'rules-save-failed':
      return { ...state, rulesSaveError: action.message };

    case 'editor-open': {
      if (state.phase !== 'rules') return state;
      const index = action.index === 'cursor' ? (state.rulesScreen?.cursor ?? 0) : action.index;
      const rule = index === null ? undefined : state.allRules[index];
      if (index !== null && !rule) return state;
      const original = rule ? toDraft(rule) : { ...toDraft(), name: uniqueRuleName(state.allRules) };
      return {
        ...state,
        phase: 'rule-edit',
        editor: {
          index,
          original,
          draft: original,
          field: 0,
          problems: [],
          testRequest: 0,
          confirmDiscard: false,
        },
      };
    }

    case 'editor-input':
      return editorInput(state, action.input, action.key);

    case 'history-open':
      if (state.phase !== 'home') return state;
      return {
        ...state,
        phase: 'history',
        history: { runs: state.history?.runs ?? [], invalidFiles: [], cursor: 0, loading: true },
      };

    case 'history-loaded':
      if (!state.history) return state;
      return {
        ...state,
        history: {
          ...state.history,
          runs: action.runs,
          invalidFiles: action.invalidFiles,
          loading: false,
          error: undefined,
          cursor: Math.min(state.history.cursor, Math.max(0, action.runs.length - 1)),
        },
      };

    case 'history-failed':
      return state.history ? { ...state, history: { ...state.history, loading: false, error: action.message } } : state;

    case 'history-cursor': {
      if (!state.history || state.history.runs.length === 0) return state;
      const cursor = Math.max(0, Math.min(state.history.runs.length - 1, state.history.cursor + action.delta));
      return { ...state, history: { ...state.history, cursor } };
    }

    case 'undo-request': {
      if (state.phase !== 'history' || !state.history) return state;
      const run = state.history.runs[state.history.cursor];
      if (!run) return state;
      return {
        ...state,
        phase: 'undo-confirm',
        undo: { run, check: checkUndo(run, state.account ?? '', action.now), cancelling: false },
      };
    }

    case 'undo-start':
      if (state.phase !== 'undo-confirm' || !state.undo || state.undo.check.blockers.length > 0) return state;
      return { ...state, phase: 'undoing' };

    case 'undo-progress':
      return state.undo ? { ...state, undo: { ...state.undo, progress: action.progress } } : state;

    case 'undo-cancel-requested':
      return state.phase === 'undoing' && state.undo ? { ...state, undo: { ...state.undo, cancelling: true } } : state;

    case 'undo-complete': {
      if (!state.undo) return state;
      const runs = state.history?.runs.map((r) => (r.id === action.record.id ? action.record : r)) ?? [];
      return {
        ...state,
        phase: 'undo-done',
        undo: { ...state.undo, run: action.record, result: action.result, saveError: action.saveError },
        history: state.history ? { ...state.history, runs } : state.history,
      };
    }

    case 'review-set-shown': {
      const plan = reviewPlan(state);
      return plan ? withExclusions(state, plan.rule.name, reviewRows(state), action.excluded) : state;
    }

    case 'review-escape':
      if (state.phase !== 'review') return state;
      return state.review?.filter ? reducer(state, { type: 'filter-clear' }) : reducer(state, { type: 'back' });

    case 'review-toggle-sender': {
      const plan = reviewPlan(state);
      const id = reviewRows(state)[state.review?.cursor ?? 0];
      const sender = id ? senderKey(state.threadMeta.get(id)?.from) : undefined;
      if (!plan || !id || !sender) return state;
      const sameSender = plan.candidateThreadIds.filter((t) => senderKey(state.threadMeta.get(t)?.from) === sender);
      return withExclusions(state, plan.rule.name, sameSender, !isExcluded(state, plan.rule.name, id));
    }

    case 'editor-field': {
      if (!state.editor) return state;
      const field = (state.editor.field + action.delta + EDITOR_FIELDS.length) % EDITOR_FIELDS.length;
      return withEditor(state, { field, confirmDiscard: false });
    }

    case 'editor-type':
    case 'editor-backspace':
    case 'editor-clear': {
      const def = currentField(state);
      if (!state.editor || def?.kind !== 'text') return state;
      const key = def.key as 'name' | 'query' | 'description';
      const value = state.editor.draft[key];
      const next =
        action.type === 'editor-type'
          ? value + action.text.replace(/[\r\n]+/g, ' ')
          : action.type === 'editor-backspace'
            ? value.slice(0, -1)
            : '';
      return withEditor(state, { draft: { ...state.editor.draft, [key]: next }, problems: [], confirmDiscard: false });
    }

    case 'editor-toggle': {
      const def = currentField(state);
      if (!state.editor || def?.kind !== 'toggle') return state;
      const draft = { ...state.editor.draft };
      if (def.key === 'action') draft.action = draft.action === 'trash' ? 'archive' : 'trash';
      else draft.enabled = !draft.enabled;
      return withEditor(state, { draft, confirmDiscard: false });
    }

    case 'editor-save': {
      if (!state.editor) return state;
      const result = applyDraft(state.allRules, state.editor);
      if (!result.ok) return withEditor(state, { problems: result.problems });
      return { ...withRules(state, result.rules, result.index), phase: 'rules', editor: undefined };
    }

    case 'editor-cancel':
      if (!state.editor) return state;
      if (isDirty(state.editor) && !state.editor.confirmDiscard) return withEditor(state, { confirmDiscard: true });
      return { ...state, phase: 'rules', editor: undefined };

    case 'editor-keep-editing':
      return withEditor(state, { confirmDiscard: false });

    case 'test-start':
      if (!state.editor) return state;
      return withEditor(state, { test: { status: 'running', query: state.editor.draft.query.trim() } });

    case 'test-result':
      // Ignore results for a query that's no longer the one being tested.
      if (!state.editor?.test || state.editor.test.query !== action.result.query) return state;
      return withEditor(state, { test: action.result });

    case 'meta-loaded': {
      if (action.previews.length === 0) return state;
      const threadMeta = new Map(state.threadMeta);
      for (const preview of action.previews) threadMeta.set(preview.id, preview);
      return { ...state, threadMeta };
    }
  }
}
