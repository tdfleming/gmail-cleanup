import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { createRunId, type RunRecord } from '../core/history.js';
import { applyPlan, scanRules } from '../core/runner.js';
import { recordUndo, undoRun } from '../core/undo.js';
import { fetchMessagePreviews, listMatchingMessages, type GmailClient } from '../gmail.js';
import { Header, KeyHints, type KeyHint } from './components.js';
import { Confirm } from './screens/Confirm.js';
import { Done, summaryText } from './screens/Done.js';
import { Executing } from './screens/Executing.js';
import { History, UndoConfirm, UndoDone, Undoing } from './screens/History.js';
import { Home } from './screens/Home.js';
import { Review } from './screens/Review.js';
import { RuleEditor } from './screens/RuleEditor.js';
import { Rules } from './screens/Rules.js';
import { RunTable } from './screens/RunTable.js';
import { Status } from './screens/Status.js';
import type { TuiServices } from './services.js';
import type { EditorKey } from './rulesEditor.js';
import {
  currentField,
  initialState,
  planTotals,
  reducer,
  REVIEW_PAGE_SIZE,
  reviewPlan,
  reviewViewport,
  selectedRules,
  type TuiState,
} from './state.js';

/** Rows of chrome around the review list (header, summary, details pane, key hints). */
const REVIEW_CHROME_ROWS = 19;

function reviewVisibleRows(terminalRows: number): number {
  return Math.max(5, Math.min(40, terminalRows - REVIEW_CHROME_ROWS));
}

const SUBTITLES: Record<TuiState['phase'], string> = {
  loading: 'starting',
  connecting: 'connecting',
  'auth-error': 'sign-in needed',
  fatal: 'error',
  home: 'select rules',
  scanning: 'scanning',
  results: 'review scan',
  review: 'review threads',
  rules: 'edit rules',
  'rule-edit': 'edit rule',
  history: 'history',
  'undo-confirm': 'confirm undo',
  undoing: 'undoing',
  'undo-done': 'undo finished',
  confirm: 'confirm',
  executing: 'applying changes',
  done: 'finished',
};

function hintsFor(state: TuiState): KeyHint[] {
  const quit = { keys: 'q', label: 'quit' };
  const help = { keys: '?', label: 'help' };
  switch (state.phase) {
    case 'home':
      return [
        { keys: '↑↓', label: 'move' },
        { keys: 'space', label: 'toggle' },
        { keys: 'a', label: 'all/none' },
        { keys: 'enter', label: 'scan' },
        { keys: 'e', label: 'edit rules' },
        { keys: 'h', label: 'history' },
        help,
        quit,
      ];
    case 'scanning':
      return [{ keys: '↑↓', label: 'inspect rule' }, { keys: 'ctrl+c', label: 'quit' }];
    case 'results': {
      const totals = planTotals(state.plans);
      const canExecute = totals.trashThreads + totals.archiveThreads > 0;
      const canReview = (state.plans[state.cursor]?.candidateThreadIds.length ?? 0) > 0;
      return [
        { keys: '↑↓', label: 'inspect rule' },
        ...(canReview ? [{ keys: 'enter', label: 'review threads' }] : []),
        ...(canExecute ? [{ keys: 'x', label: 'execute…' }] : []),
        { keys: 'r', label: 'rescan' },
        { keys: 'esc', label: 'back' },
        help,
        quit,
      ];
    }
    case 'review':
      if (state.review?.editingFilter) {
        return [
          { keys: 'type', label: 'filter subject/sender' },
          { keys: 'enter', label: 'done' },
          { keys: 'esc', label: 'clear' },
        ];
      }
      return [
        { keys: '↑↓ pgup/pgdn', label: 'move' },
        { keys: 'space', label: 'keep/include' },
        { keys: 'f', label: 'same sender' },
        { keys: 'a/n', label: state.review?.filter ? 'include/keep matches' : 'include/keep all' },
        { keys: '/', label: 'filter' },
        { keys: 'L', label: state.review?.loadAll ? 'stop loading' : 'load all' },
        { keys: 'esc', label: 'back' },
        help,
      ];
    case 'rules':
      if (state.rulesScreen?.confirmDelete) return [{ keys: 'y', label: 'delete' }, { keys: 'any key', label: 'cancel' }];
      return [
        { keys: '↑↓', label: 'move' },
        { keys: 'enter', label: 'edit' },
        { keys: 'n', label: 'new' },
        { keys: 'space', label: 'enable/disable' },
        { keys: 'shift+↑↓ / K J', label: 'reorder' },
        { keys: 'd', label: 'delete' },
        { keys: 'esc', label: 'back' },
        help,
      ];
    case 'rule-edit': {
      if (state.editor?.confirmDiscard) return [{ keys: 'y', label: 'discard' }, { keys: 'n/esc', label: 'keep editing' }];
      const kind = currentField(state)?.kind;
      return [
        { keys: '↑↓/tab', label: 'field' },
        ...(kind === 'text'
          ? [
              { keys: 'type', label: 'edit' },
              { keys: 'ctrl+u', label: 'clear' },
            ]
          : kind === 'toggle'
            ? [{ keys: 'space', label: 'toggle' }]
            : [{ keys: 'enter', label: 'press' }]),
        { keys: 'ctrl+t', label: 'test query' },
        { keys: 'esc', label: 'cancel' },
      ];
    }
    case 'done':
      return [{ keys: 'enter', label: 'start over' }, help, quit];
    case 'history':
      return [
        { keys: '↑↓', label: 'move' },
        ...(state.history?.runs.length ? [{ keys: 'u', label: 'undo run…' }] : []),
        { keys: 'esc', label: 'back' },
        help,
        quit,
      ];
    case 'undo-confirm':
      return state.undo?.check.blockers.length
        ? [{ keys: 'esc', label: 'back' }]
        : [
            { keys: 'y', label: 'undo' },
            { keys: 'n/esc', label: 'back' },
          ];
    case 'undoing':
      return [{ keys: 'ctrl+c', label: 'stop after current batch' }];
    case 'undo-done':
      return [{ keys: 'enter', label: 'back to history' }, quit];
    case 'auth-error':
      return [{ keys: 'r', label: 'sign in again' }, quit];
    case 'fatal':
      return [quit];
    default:
      return [];
  }
}

const HELP_SECTIONS: Array<[string, Array<[string, string]>]> = [
  [
    'Home',
    [
      ['↑↓ / k j', 'Move the cursor'],
      ['space', 'Include/exclude a rule in this run (rules.json is not changed)'],
      ['a', 'Select all / none'],
      ['enter', 'Scan the selected rules (read-only)'],
      ['e', 'Edit rules'],
      ['h', 'Run history and undo'],
      ['R', 'Sign in again / switch Google account'],
    ],
  ],
  [
    'Scan results',
    [
      ['enter', "Review the highlighted rule's threads"],
      ['x', 'Review totals and confirm before anything changes'],
      ['r', 'Rescan'],
    ],
  ],
  [
    'Thread list',
    [
      ['space', 'Keep (leave alone) / include the highlighted thread'],
      ['f', 'Keep/include every loaded thread from the same sender'],
      ['a / n', 'Include / keep all (only filter matches when filtering)'],
      ['/', 'Filter loaded threads by subject or sender'],
      ['L', 'Load details for every thread (so filters see them all)'],
      ['pgup/pgdn g G', 'Page up/down, jump to start/end'],
    ],
  ],
  [
    'Rules',
    [
      ['enter / n', 'Edit the highlighted rule / add a new one'],
      ['space', 'Enable/disable (saved immediately)'],
      ['shift+↑↓ K J', 'Move a rule up/down (order matters)'],
      ['d', 'Delete (asks first)'],
      ['ctrl+t', 'In the editor: test the query against Gmail'],
    ],
  ],
  [
    'History',
    [
      ['u', 'Undo the highlighted run (asks first; safe to repeat if it stops partway)'],
    ],
  ],
  [
    'Anywhere',
    [
      ['esc', 'Go back'],
      ['ctrl+c', 'While applying: stop after the current batch. Otherwise: quit'],
      ['q', 'Quit (not while scanning, applying, or typing)'],
    ],
  ],
];

function Help() {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text bold>Keyboard shortcuts</Text>
      {HELP_SECTIONS.map(([section, rows]) => (
        <Box key={section} flexDirection="column" marginTop={1}>
          <Text underline>{section}</Text>
          {rows.map(([keys, label]) => (
            <Box key={`${section}-${keys}`}>
              <Box width={16} flexShrink={0}>
                <Text color="cyan">{keys}</Text>
              </Box>
              <Text>{label}</Text>
            </Box>
          ))}
        </Box>
      ))}
      <Box marginTop={1}>
        <Text dimColor>Press ? or esc to close.</Text>
      </Box>
    </Box>
  );
}

export function App({ services }: { services: TuiServices }) {
  const { exit } = useApp();
  const [state, dispatch] = useReducer(reducer, initialState);
  const gmailRef = useRef<GmailClient | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Guards against double-starting async work from rapid repeated keypresses.
  const busyRef = useRef(false);
  // Metadata pages currently being fetched, keyed by thread-ID page start.
  const inFlightRef = useRef(new Set<string>());
  // Filter-typing mode, tracked synchronously: keys typed right after "/" can arrive before the
  // next render, and must not be treated as review commands (e.g. "n" would keep every thread).
  const editingFilterRef = useRef(false);
  if (state.phase !== 'review') editingFilterRef.current = false;
  // Same idea for the rule editor: once enter/n opens it, following keys are text, not commands.
  const inEditorRef = useRef(false);
  if (state.phase === 'rule-edit') inEditorRef.current = true;
  else inEditorRef.current = false;
  // rules.json writes are serialized so rapid edits can't land out of order.
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const { rows: terminalRows } = useWindowSize();
  const visibleRows = reviewVisibleRows(terminalRows);

  const connect = useCallback(
    (reauth: boolean) => {
      dispatch({ type: 'connecting' });
      services
        .connect({
          reauth,
          onAuthUrl: (url) => dispatch({ type: 'auth-url', url }),
          log: (message) => dispatch({ type: 'notice', message }),
        })
        .then(({ gmail, account }) => {
          gmailRef.current = gmail;
          dispatch({ type: 'connected', account });
        })
        .catch((err: unknown) => dispatch({ type: 'auth-failed', message: (err as Error).message }));
    },
    [services]
  );

  useEffect(() => {
    services
      .loadRules()
      .then(({ rules, filePath, created }) => {
        dispatch({ type: 'rules-loaded', rules, rulesPath: filePath, created });
        connect(false);
      })
      .catch((err: unknown) => dispatch({ type: 'fatal', message: (err as Error).message }));
  }, [services, connect]);

  // Load run history when the history screen opens.
  const historyLoading = state.phase === 'history' && state.history?.loading;
  useEffect(() => {
    if (!historyLoading) return;
    services
      .listRuns()
      .then(({ runs, invalidFiles }) => dispatch({ type: 'history-loaded', runs, invalidFiles }))
      .catch((err: unknown) => dispatch({ type: 'history-failed', message: (err as Error).message }));
  }, [historyLoading, services]);

  // Persist rules.json whenever the user edits rules (writes are queued in order).
  useEffect(() => {
    if (state.rulesVersion === 0 || state.rulesVersion <= state.savedRulesVersion) return;
    const version = state.rulesVersion;
    const rules = state.allRules;
    saveChainRef.current = saveChainRef.current
      .then(() => services.saveRules(rules))
      .then(() => dispatch({ type: 'rules-saved', version }))
      .catch((err: unknown) => dispatch({ type: 'rules-save-failed', message: (err as Error).message }));
    // Only react to new edit versions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.rulesVersion]);

  // Run a query test whenever the editor requests one (ctrl+t or the Test button).
  const testRequest = state.editor?.testRequest ?? 0;
  useEffect(() => {
    if (testRequest === 0) return;
    const gmail = gmailRef.current;
    const query = state.editor?.draft.query.trim() ?? '';
    if (!gmail) return;
    dispatch({ type: 'test-start' });
    if (!query) {
      dispatch({ type: 'test-result', result: { status: 'error', query, error: 'Enter a query first.' } });
      return;
    }
    void (async () => {
      try {
        const matched = await listMatchingMessages(gmail, query);
        const previews = await fetchMessagePreviews(
          gmail,
          matched.threadIds.slice(0, 5).map((threadId) => {
            const ids = matched.messageIdsByThread.get(threadId) ?? [];
            return { threadId, messageId: ids[0] ?? threadId, messageCount: ids.length };
          })
        );
        dispatch({
          type: 'test-result',
          result: { status: 'done', query, threads: matched.threadIds.length, messages: matched.totalMessages, previews },
        });
      } catch (err) {
        dispatch({ type: 'test-result', result: { status: 'error', query, error: (err as Error).message } });
      }
    })();
    // Only re-run when a new test is requested.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testRequest]);

  // Lazily fetch thread details for the rows around the cursor (or everything, with L).
  const plan = state.phase === 'review' ? reviewPlan(state) : undefined;
  const review = state.review;
  useEffect(() => {
    const gmail = gmailRef.current;
    if (!gmail || !plan || !review) return;
    const candidates = plan.candidateThreadIds;
    const inFlight = inFlightRef.current;

    const pageIsMissing = (page: number) =>
      candidates.slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE).some((id) => !state.threadMeta.has(id));

    let pages: number[] = [];
    const totalPages = Math.ceil(candidates.length / REVIEW_PAGE_SIZE);
    if (review.loadAll) {
      if (inFlight.size === 0) {
        const next = Array.from({ length: totalPages }, (_, p) => p).find(pageIsMissing);
        if (next !== undefined) pages = [next];
      }
    } else if (!review.filter) {
      const { start, end } = reviewViewport(review.cursor, candidates.length, visibleRows);
      const first = Math.floor(start / REVIEW_PAGE_SIZE);
      // Prefetch one page beyond what's visible.
      const last = Math.min(totalPages - 1, Math.floor(Math.max(start, end - 1) / REVIEW_PAGE_SIZE) + 1);
      for (let p = first; p <= last; p += 1) pages.push(p);
    }

    for (const page of pages) {
      const ids = candidates
        .slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE)
        .filter((id) => !state.threadMeta.has(id));
      const key = ids[0];
      if (!key || inFlight.has(key)) continue;
      inFlight.add(key);
      const requests = ids.map((threadId) => {
        const messageIds = plan.scan.messageIdsByThread.get(threadId) ?? [];
        return { threadId, messageId: messageIds[0] ?? threadId, messageCount: messageIds.length };
      });
      fetchMessagePreviews(gmail, requests)
        .then((previews) => dispatch({ type: 'meta-loaded', previews }))
        .finally(() => inFlight.delete(key));
    }
  }, [plan, review, state.threadMeta, visibleRows]);

  const startScan = () => {
    const gmail = gmailRef.current;
    const rules = selectedRules(state);
    if (!gmail || rules.length === 0 || busyRef.current) return;
    busyRef.current = true;
    dispatch({ type: 'scan-start', now: Date.now() });
    scanRules(gmail, rules, { onEvent: (event) => dispatch({ type: 'run-event', event }) })
      .then((scans) => dispatch({ type: 'scan-complete', scans }))
      .catch((err: unknown) => dispatch({ type: 'fatal', message: `Scan failed: ${(err as Error).message}` }))
      .finally(() => {
        busyRef.current = false;
      });
  };

  const startApply = () => {
    const gmail = gmailRef.current;
    if (!gmail || busyRef.current) return;
    busyRef.current = true;
    const plans = state.plans;
    const account = state.account ?? 'unknown';
    const startedAt = new Date();
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: 'apply-start', now: startedAt.getTime() });

    void (async () => {
      try {
        const results = await applyPlan(gmail, plans, {
          ...services.applyOptions,
          signal: controller.signal,
          onEvent: (event) => dispatch({ type: 'run-event', event }),
        });

        const entries = results.flatMap((r) => (r.historyEntry ? [r.historyEntry] : []));
        let runId: string | undefined;
        let historyPath: string | undefined;
        let historyError: string | undefined;
        if (entries.length > 0) {
          const record: RunRecord = {
            version: 1,
            id: createRunId(startedAt),
            source: 'tui',
            account,
            startedAt: startedAt.toISOString(),
            finishedAt: new Date().toISOString(),
            entries,
          };
          try {
            historyPath = await services.saveRun(record);
            runId = record.id;
          } catch (err) {
            historyError = (err as Error).message;
          }
        }
        dispatch({ type: 'apply-complete', now: Date.now(), results, runId, historyPath, historyError });
      } catch (err) {
        dispatch({ type: 'fatal', message: `Execute failed: ${(err as Error).message}` });
      } finally {
        abortRef.current = null;
        busyRef.current = false;
      }
    })();
  };

  const startUndo = () => {
    const gmail = gmailRef.current;
    const run = state.undo?.run;
    if (!gmail || !run || busyRef.current || (state.undo?.check.blockers.length ?? 1) > 0) return;
    busyRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    dispatch({ type: 'undo-start' });

    void (async () => {
      try {
        const result = await undoRun(gmail, run, {
          batchDelayMs: services.applyOptions?.batchDelayMs,
          batchSize: services.applyOptions?.batchSize,
          signal: controller.signal,
          onProgress: (progress) => dispatch({ type: 'undo-progress', progress }),
        });
        const record = recordUndo(run, result);
        let saveError: string | undefined;
        try {
          await services.saveRun(record);
        } catch (err) {
          saveError = (err as Error).message;
        }
        dispatch({ type: 'undo-complete', result, record, saveError });
      } catch (err) {
        dispatch({ type: 'fatal', message: `Undo failed: ${(err as Error).message}` });
      } finally {
        abortRef.current = null;
        busyRef.current = false;
      }
    })();
  };

  const quit = () => {
    const summary = state.phase === 'done' ? summaryText(state) : undefined;
    // Let any pending rules.json write finish before exiting.
    void saveChainRef.current.finally(() => exit(summary));
  };

  const handleEditorInput = (input: string, key: EditorKey) => {
    dispatch({ type: 'editor-input', input, key });
  };

  const handleRulesInput = (input: string, key: { [k: string]: unknown }) => {
    if (state.rulesScreen?.confirmDelete) {
      if (input === 'y') dispatch({ type: 'rules-delete-confirm' });
      else dispatch({ type: 'rules-delete-cancel' });
      return;
    }
    if ((key.shift && key.upArrow) || input === 'K') dispatch({ type: 'rules-move', delta: -1 });
    else if ((key.shift && key.downArrow) || input === 'J') dispatch({ type: 'rules-move', delta: 1 });
    else if (key.upArrow || input === 'k') dispatch({ type: 'rules-cursor', delta: -1 });
    else if (key.downArrow || input === 'j') dispatch({ type: 'rules-cursor', delta: 1 });
    else if (input === ' ') dispatch({ type: 'rules-toggle-enabled' });
    else if (input === 'd') dispatch({ type: 'rules-delete-request' });
    else if (key.return && state.allRules.length > 0) {
      inEditorRef.current = true;
      dispatch({ type: 'editor-open', index: 'cursor' });
    } else if (input === 'n') {
      inEditorRef.current = true;
      dispatch({ type: 'editor-open', index: null });
    } else if (key.escape) dispatch({ type: 'back' });
  };

  const handleReviewInput = (input: string, key: { [k: string]: unknown }) => {
    if (editingFilterRef.current) {
      if (key.return) {
        editingFilterRef.current = false;
        dispatch({ type: 'filter-done' });
      } else if (key.escape) {
        editingFilterRef.current = false;
        dispatch({ type: 'filter-clear' });
      }
      else if (key.backspace || key.delete) dispatch({ type: 'filter-backspace' });
      else if (input && !key.ctrl && !key.meta && !key.tab) dispatch({ type: 'filter-append', text: input });
      return;
    }

    const page = Math.max(1, visibleRows - 1);
    if (key.upArrow || input === 'k') dispatch({ type: 'review-cursor', delta: -1 });
    else if (key.downArrow || input === 'j') dispatch({ type: 'review-cursor', delta: 1 });
    else if (key.pageUp) dispatch({ type: 'review-cursor', delta: -page });
    else if (key.pageDown) dispatch({ type: 'review-cursor', delta: page });
    else if (key.home || input === 'g') dispatch({ type: 'review-cursor', to: 'start' });
    else if (key.end || input === 'G') dispatch({ type: 'review-cursor', to: 'end' });
    else if (input === ' ') dispatch({ type: 'toggle-thread' });
    else if (input === 'a') dispatch({ type: 'review-set-shown', excluded: false });
    else if (input === 'n') dispatch({ type: 'review-set-shown', excluded: true });
    else if (input === '/') {
      editingFilterRef.current = true;
      dispatch({ type: 'filter-edit' });
    }
    else if (input === 'L') dispatch({ type: 'toggle-load-all' });
    else if (input === 'f') dispatch({ type: 'review-toggle-sender' });
    else if (key.escape) dispatch({ type: 'review-escape' });
  };

  useInput((input, key) => {
    if (state.phase === 'review' && editingFilterRef.current && !(key.ctrl && input === 'c')) {
      handleReviewInput(input, key);
      return;
    }
    if (inEditorRef.current && !(key.ctrl && input === 'c')) {
      handleEditorInput(input, key);
      return;
    }
    if (key.ctrl && input === 'c') {
      if (state.phase === 'executing' && !state.cancelling) {
        abortRef.current?.abort();
        dispatch({ type: 'cancel-requested' });
        return;
      }
      if (state.phase === 'undoing' && !state.undo?.cancelling) {
        abortRef.current?.abort();
        dispatch({ type: 'undo-cancel-requested' });
        return;
      }
      quit();
      return;
    }

    const busy = state.phase === 'scanning' || state.phase === 'executing' || state.phase === 'undoing';

    if (input === '?' && !busy) {
      dispatch({ type: 'toggle-help' });
      return;
    }
    if (state.showHelp) {
      if (key.escape) dispatch({ type: 'back' });
      return;
    }
    if (input === 'q' && !busy) {
      quit();
      return;
    }

    if (state.phase === 'review') {
      handleReviewInput(input, key);
      return;
    }
    if (state.phase === 'rules') {
      handleRulesInput(input, key);
      return;
    }

    if (key.upArrow || input === 'k') dispatch({ type: 'cursor', delta: -1 });
    if (key.downArrow || input === 'j') dispatch({ type: 'cursor', delta: 1 });

    switch (state.phase) {
      case 'home':
        if (input === ' ') dispatch({ type: 'toggle-rule' });
        else if (input === 'a') dispatch({ type: 'toggle-all' });
        else if (key.return || input === 's') startScan();
        else if (input === 'R') connect(true);
        else if (input === 'e') dispatch({ type: 'rules-open' });
        else if (input === 'h') dispatch({ type: 'history-open' });
        break;
      case 'history':
        if (key.upArrow || input === 'k') dispatch({ type: 'history-cursor', delta: -1 });
        else if (key.downArrow || input === 'j') dispatch({ type: 'history-cursor', delta: 1 });
        else if (input === 'u') dispatch({ type: 'undo-request', now: new Date() });
        else if (key.escape) dispatch({ type: 'back' });
        break;
      case 'undo-confirm':
        if (input === 'y') startUndo();
        else if (input === 'n' || key.escape) dispatch({ type: 'back' });
        break;
      case 'undo-done':
        if (key.return || key.escape) dispatch({ type: 'back' });
        break;
      case 'results':
        if (input === 'x') dispatch({ type: 'confirm' });
        else if (key.return) dispatch({ type: 'open-review' });
        else if (input === 'r') startScan();
        else if (key.escape) dispatch({ type: 'back' });
        break;
      case 'confirm':
        if (input === 'y') startApply();
        else if (input === 'n' || key.escape) dispatch({ type: 'back' });
        break;
      case 'done':
        if (key.return || key.escape) dispatch({ type: 'back' });
        break;
      case 'auth-error':
        if (input === 'r' || input === 'R') connect(true);
        break;
    }
  }, { isActive: true });

  let body;
  switch (state.phase) {
    case 'home':
      body = <Home state={state} />;
      break;
    case 'scanning':
    case 'results':
      body = <RunTable state={state} />;
      break;
    case 'review':
      body = <Review state={state} visibleRows={visibleRows} />;
      break;
    case 'rules':
      body = <Rules state={state} />;
      break;
    case 'rule-edit':
      body = <RuleEditor state={state} />;
      break;
    case 'history':
      body = <History state={state} />;
      break;
    case 'undo-confirm':
      body = <UndoConfirm state={state} />;
      break;
    case 'undoing':
      body = <Undoing state={state} />;
      break;
    case 'undo-done':
      body = <UndoDone state={state} />;
      break;
    case 'confirm':
      body = <Confirm state={state} />;
      break;
    case 'executing':
      body = <Executing state={state} />;
      break;
    case 'done':
      body = <Done state={state} />;
      break;
    default:
      body = <Status state={state} />;
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Header account={state.account} subtitle={SUBTITLES[state.phase]} />
      <Box flexDirection="column" marginTop={1}>
        {state.showHelp ? <Help /> : body}
      </Box>
      {!state.showHelp && <KeyHints hints={hintsFor(state)} />}
    </Box>
  );
}
