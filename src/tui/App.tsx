import { Box, Text, useApp, useInput } from 'ink';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { createRunId, type RunRecord } from '../core/history.js';
import { applyPlan, scanRules } from '../core/runner.js';
import type { GmailClient } from '../gmail.js';
import { Header, KeyHints, type KeyHint } from './components.js';
import { Confirm } from './screens/Confirm.js';
import { Done, summaryText } from './screens/Done.js';
import { Executing } from './screens/Executing.js';
import { Home } from './screens/Home.js';
import { RunTable } from './screens/RunTable.js';
import { Status } from './screens/Status.js';
import type { TuiServices } from './services.js';
import { initialState, planTotals, reducer, selectedRules, type TuiState } from './state.js';

const SUBTITLES: Record<TuiState['phase'], string> = {
  loading: 'starting',
  connecting: 'connecting',
  'auth-error': 'sign-in needed',
  fatal: 'error',
  home: 'select rules',
  scanning: 'scanning',
  results: 'review scan',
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
      return [
        { keys: '↑↓', label: 'inspect rule' },
        ...(canExecute ? [{ keys: 'x', label: 'execute…' }] : []),
        { keys: 'r', label: 'rescan' },
        { keys: 'esc', label: 'back' },
        help,
        quit,
      ];
    }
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
    ['space', 'Include/exclude the highlighted rule in this run (rules.json is not changed)'],
    ['a', 'Select all / none'],
    ['enter', 'Scan the selected rules (read-only)'],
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

  useInput((input, key) => {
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
