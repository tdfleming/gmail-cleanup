import { Box, Text, useApp, useInput, useWindowSize } from 'ink';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { createRunId, type RunRecord } from '../core/history.js';
import { applyPlan, scanRules } from '../core/runner.js';
import { fetchMessagePreviews, type GmailClient } from '../gmail.js';
import { Header, KeyHints, type KeyHint } from './components.js';
import { Confirm } from './screens/Confirm.js';
import { Done, summaryText } from './screens/Done.js';
import { Executing } from './screens/Executing.js';
import { Home } from './screens/Home.js';
import { Review } from './screens/Review.js';
import { RunTable } from './screens/RunTable.js';
import { Status } from './screens/Status.js';
import type { TuiServices } from './services.js';
import {
  initialState,
  isExcluded,
  planTotals,
  reducer,
  REVIEW_PAGE_SIZE,
  reviewPlan,
  reviewRows,
  reviewViewport,
  selectedRules,
  senderKey,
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
    case 'done':
      return [{ keys: 'enter', label: 'start over' }, help, quit];
    case 'auth-error':
      return [{ keys: 'r', label: 'sign in again' }, quit];
    case 'fatal':
      return [quit];
    default:
      return [];
  }
}

function Help() {
  const rows: Array<[string, string]> = [
    ['↑/↓ or k/j', 'Move the cursor'],
    ['space', 'Home: include/exclude the highlighted rule in this run (rules.json is not changed)'],
    ['a', 'Home: select all / none'],
    ['enter', 'Home: scan the selected rules (read-only)'],
    ['enter', 'After a scan: review the highlighted rule\'s threads one by one'],
    ['space', 'On the thread list: keep (don\'t modify) / include the highlighted thread'],
    ['f', 'On the thread list: keep/include every loaded thread from the same sender'],
    ['a / n', 'On the thread list: include / keep all (only filter matches when filtering)'],
    ['/', 'On the thread list: filter loaded threads by subject or sender'],
    ['L', 'On the thread list: load details for every thread (so filters see them all)'],
    ['pgup/pgdn g/G', 'On the thread list: page up/down, jump to start/end'],
    ['x', 'After a scan: review totals and confirm before anything is changed'],
    ['y / n', 'On the confirm screen: apply / go back'],
    ['r', 'Rescan (or sign in again after an auth error)'],
    ['R', 'Sign in with a different Google account / refresh sign-in'],
    ['esc', 'Go back'],
    ['ctrl+c', 'While applying: stop after the current batch. Otherwise: quit'],
    ['q', 'Quit (not available while scanning or applying)'],
  ];
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text bold>Keyboard shortcuts</Text>
      {rows.map(([keys, label]) => (
        <Box key={keys}>
          <Box width={14}>
            <Text color="cyan">{keys}</Text>
          </Box>
          <Text>{label}</Text>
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

  const quit = () => exit(state.phase === 'done' ? summaryText(state) : undefined);

  const handleReviewInput = (input: string, key: { [k: string]: unknown }) => {
    const rv = state.review!;
    const p = reviewPlan(state);
    if (!p) return;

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
    else if (input === 'a') dispatch({ type: 'set-excluded', threadIds: reviewRows(state), excluded: false });
    else if (input === 'n') dispatch({ type: 'set-excluded', threadIds: reviewRows(state), excluded: true });
    else if (input === '/') {
      editingFilterRef.current = true;
      dispatch({ type: 'filter-edit' });
    }
    else if (input === 'L') dispatch({ type: 'toggle-load-all' });
    else if (input === 'f') {
      const id = reviewRows(state)[rv.cursor];
      const sender = id ? senderKey(state.threadMeta.get(id)?.from) : undefined;
      if (!id || !sender) return;
      const sameSender = p.candidateThreadIds.filter((t) => senderKey(state.threadMeta.get(t)?.from) === sender);
      dispatch({ type: 'set-excluded', threadIds: sameSender, excluded: !isExcluded(state, p.rule.name, id) });
    } else if (key.escape) {
      if (rv.filter) dispatch({ type: 'filter-clear' });
      else dispatch({ type: 'back' });
    }
  };

  useInput((input, key) => {
    if (state.phase === 'review' && editingFilterRef.current && !(key.ctrl && input === 'c')) {
      handleReviewInput(input, key);
      return;
    }
    if (key.ctrl && input === 'c') {
      if (state.phase === 'executing' && !state.cancelling) {
        abortRef.current?.abort();
        dispatch({ type: 'cancel-requested' });
        return;
      }
      quit();
      return;
    }

    const busy = state.phase === 'scanning' || state.phase === 'executing';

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

    if (key.upArrow || input === 'k') dispatch({ type: 'cursor', delta: -1 });
    if (key.downArrow || input === 'j') dispatch({ type: 'cursor', delta: 1 });

    switch (state.phase) {
      case 'home':
        if (input === ' ') dispatch({ type: 'toggle-rule' });
        else if (input === 'a') dispatch({ type: 'toggle-all' });
        else if (key.return || input === 's') startScan();
        else if (input === 'R') connect(true);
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
