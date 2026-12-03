import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { cleanup, render } from 'ink-testing-library';
import { executeArgs, getHelpText, parseCliArgs } from '../src/cli.js';
import { loadRun, saveRun, type RunRecord } from '../src/core/history.js';
import { checkUndo, planUndo, recordUndo, undoRun } from '../src/core/undo.js';
import type { GmailClient } from '../src/gmail.js';
import { App } from '../src/tui/App.js';
import type { TuiServices } from '../src/tui/services.js';

afterEach(() => cleanup());

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-02T12:00:00Z');

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    version: 1,
    id: '2026-12-01T10-00-00-000Z-abc123',
    source: 'tui',
    account: 'me@example.com',
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:01:00.000Z',
    entries: [
      {
        ruleName: 'archive-old',
        action: 'archive',
        query: 'older_than:1y',
        threadIds: ['t1', 't2'],
        messageIds: ['a1', 'a2', 'a3'],
        inboxMessageIds: ['a1', 'a2'],
      },
      {
        ruleName: 'promo',
        action: 'trash',
        query: 'category:promotions',
        threadIds: ['t3', 't4'],
        messageIds: ['p1', 'p2', 'p3'],
        inboxMessageIds: ['p1'],
      },
    ],
    ...overrides,
  };
}

type Call = { ids: string[]; addLabelIds?: string[]; removeLabelIds?: string[] };

function fakeGmail(opts: { gone?: Set<string>; failWith?: (ids: string[]) => unknown; onCall?: () => Promise<void> } = {}) {
  const calls: Call[] = [];
  const gmail = {
    users: {
      messages: {
        batchModify: async ({ requestBody }: { requestBody: Call }) => {
          calls.push(requestBody);
          await opts.onCall?.();
          const failure = opts.failWith?.(requestBody.ids);
          if (failure) throw failure;
          if (requestBody.ids.some((id) => opts.gone?.has(id))) {
            throw Object.assign(new Error('Requested entity was not found.'), { response: { status: 404 } });
          }
          return {};
        },
      },
    },
  } as unknown as GmailClient;
  return { gmail, calls };
}

describe('planUndo', () => {
  it('reverses rules newest-first and only re-inboxes messages that were in the inbox', () => {
    const ops = planUndo(makeRun());
    assert.deepEqual(ops, [
      { ruleName: 'promo', action: 'trash', addLabelIds: ['INBOX'], removeLabelIds: ['TRASH'], messageIds: ['p1'] },
      { ruleName: 'promo', action: 'trash', addLabelIds: [], removeLabelIds: ['TRASH'], messageIds: ['p2', 'p3'] },
      { ruleName: 'archive-old', action: 'archive', addLabelIds: ['INBOX'], removeLabelIds: [], messageIds: ['a1', 'a2'] },
    ]);
  });
});

describe('undoRun', () => {
  it('applies each operation and omits empty label lists', async () => {
    const { gmail, calls } = fakeGmail();
    const result = await undoRun(gmail, makeRun(), { batchDelayMs: 0 });
    assert.deepEqual(result, { restoredMessages: 5, goneMessages: 0, failedMessages: 0, errors: [], cancelled: false });
    assert.deepEqual(calls[1], { ids: ['p2', 'p3'], removeLabelIds: ['TRASH'] });
    assert.deepEqual(calls[2], { ids: ['a1', 'a2'], addLabelIds: ['INBOX'] });
  });

  it('isolates permanently deleted messages by splitting failed batches', async () => {
    const ids = Array.from({ length: 64 }, (_, i) => `m${i}`);
    const run = makeRun({
      entries: [{ ruleName: 'promo', action: 'trash', query: 'q', threadIds: ['t'], messageIds: ids, inboxMessageIds: [] }],
    });
    const { gmail, calls } = fakeGmail({ gone: new Set(['m5', 'm40']) });
    const result = await undoRun(gmail, run, { batchDelayMs: 0 });
    assert.equal(result.restoredMessages, 62);
    assert.equal(result.goneMessages, 2);
    assert.equal(result.failedMessages, 0);
    assert.ok(calls.length < 30, `bisection should be cheap (made ${calls.length} calls)`);
  });

  it('counts other errors as failures without splitting', async () => {
    const { gmail, calls } = fakeGmail({
      failWith: () => Object.assign(new Error('Insufficient Permission'), { response: { status: 403 } }),
    });
    const result = await undoRun(gmail, makeRun(), { batchDelayMs: 0, retry: { maxRetries: 0 } });
    assert.equal(result.failedMessages, 5);
    assert.deepEqual(result.errors, ['Insufficient Permission']);
    assert.equal(calls.length, 3);
  });

  it('stops before the next batch when aborted', async () => {
    const controller = new AbortController();
    const { gmail, calls } = fakeGmail({ onCall: async () => controller.abort() });
    const result = await undoRun(gmail, makeRun(), { batchDelayMs: 0, signal: controller.signal });
    assert.equal(calls.length, 1);
    assert.equal(result.cancelled, true);
    assert.equal(result.restoredMessages, 1);
  });
});

describe('checkUndo and recordUndo', () => {
  it('blocks already-undone runs and other accounts (case-insensitive match is fine)', () => {
    assert.deepEqual(checkUndo(makeRun(), 'ME@example.com', NOW).blockers, []);
    assert.match(checkUndo(makeRun(), 'other@example.com', NOW).blockers.join(), /signed in as other@example\.com/);
    assert.match(checkUndo(makeRun({ undoneAt: NOW.toISOString() }), 'me@example.com', NOW).blockers.join(), /already undone/);
  });

  it('warns about Gmail trash retention for old runs with trash', () => {
    const at = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
    assert.match(checkUndo(makeRun({ finishedAt: at(31) }), 'me@example.com', NOW).warnings.join(), /probably gone/);
    assert.match(checkUndo(makeRun({ finishedAt: at(27) }), 'me@example.com', NOW).warnings.join(), /undo soon/);
    const archiveOnly = makeRun({ finishedAt: at(90), entries: [makeRun().entries[0]!] });
    assert.deepEqual(checkUndo(archiveOnly, 'me@example.com', NOW).warnings, []);
  });

  it('marks the run undone only when the undo fully succeeded, and the record still loads', async () => {
    const ok = recordUndo(makeRun(), { restoredMessages: 5, goneMessages: 1, failedMessages: 0, errors: [], cancelled: false }, NOW);
    assert.equal(ok.undoneAt, NOW.toISOString());
    const partial = recordUndo(makeRun(), { restoredMessages: 2, goneMessages: 0, failedMessages: 3, errors: ['x'], cancelled: false }, NOW);
    assert.equal(partial.undoneAt, undefined);
    assert.equal(partial.lastUndo!.failedMessages, 3);
    assert.match(checkUndo(partial, 'me@example.com', NOW).warnings.join(), /safe/);

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'undo-test-'));
    try {
      await saveRun(partial, dir);
      assert.deepEqual(await loadRun(partial.id, dir), partial);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('CLI flags', () => {
  it('parses --history and --undo', () => {
    assert.equal(parseCliArgs(['--history']).history, true);
    assert.equal(parseCliArgs(['--undo', 'last']).undo, 'last');
    const opts = parseCliArgs(['--execute', '--undo=2026-12-01T10-00-00-000Z-abc123']);
    assert.equal(opts.undo, '2026-12-01T10-00-00-000Z-abc123');
    assert.equal(opts.execute, true);
  });

  it('suggests the execute command with the same flags, quoted for the shell', () => {
    assert.equal(executeArgs([]), '--execute');
    assert.equal(executeArgs(['--dry-run', '--rule', 'promotions', '--limit', '50']), '--execute --rule promotions --limit 50');
    assert.equal(executeArgs(['--rule', "old news's"]), `--execute --rule 'old news'\\''s'`);
  });

  it('writes help examples for how the app is being run (source here)', () => {
    const help = getHelpText();
    assert.match(help, /npm start -- --execute --limit 50 +# Apply/);
    assert.match(help, /npm run ui +# Interactive terminal UI/);
    assert.doesNotMatch(help, /npm run execute/);
  });

  it('rejects conflicting or incomplete flags', () => {
    assert.throws(() => parseCliArgs(['--history', '--undo', 'last']), /either --history or --undo/);
    assert.throws(() => parseCliArgs(['--undo']), /requires a run ID/);
    assert.throws(() => parseCliArgs(['--undo', '--execute']), /requires a run ID/);
    assert.throws(() => parseCliArgs(['--undo', 'last', '--limit', '5']), /cannot be combined/);
  });
});

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function setupTui(opts: { runs: RunRecord[]; account?: string; onCall?: () => Promise<void> }) {
  const { gmail, calls } = fakeGmail({ onCall: opts.onCall });
  const saved: RunRecord[] = [];
  const services: TuiServices = {
    loadRules: async () => ({
      rules: [{ name: 'promo', query: 'q', action: 'trash', enabled: true }],
      created: false,
      filePath: 'rules.json',
    }),
    connect: async () => ({ gmail, account: opts.account ?? 'me@example.com' }),
    saveRun: async (record) => {
      saved.push(record);
      return 'x';
    },
    saveRules: async (rules) => [...rules],
    listRuns: async () => ({ runs: opts.runs, invalidFiles: [] }),
    applyOptions: { batchDelayMs: 0, batchSize: 1 },
  };
  const app = render(<App services={services} />);
  const frame = () => app.lastFrame() ?? '';
  const openHistory = async () => {
    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    app.stdin.write('h');
    await waitFor(() => frame().includes('Runs recorded when'), 'history screen');
  };
  return { stdin: app.stdin, frame, openHistory, calls, saved };
}

describe('TUI history and undo', () => {
  it('shows an empty state', async () => {
    const { frame, openHistory } = setupTui({ runs: [] });
    await openHistory();
    await waitFor(() => frame().includes('No runs yet'), 'empty state');
  });

  it('lists runs, confirms, undoes, and records the result', async () => {
    const { stdin, frame, openHistory, calls, saved } = setupTui({ runs: [makeRun()] });
    await openHistory();
    await waitFor(() => frame().includes('trash 2 · archive 2 thread(s)'), 'run listed');
    assert.match(frame(), /promo/);

    stdin.write('u');
    await waitFor(() => frame().includes('Undo the run from'), 'confirm');
    assert.match(frame(), /out of Trash, back to the Inbox/);
    assert.match(frame(), /they were not in the Inbox before/);
    assert.equal(calls.length, 0);

    stdin.write('y');
    await waitFor(() => frame().includes('Undo complete.'), 'done');
    assert.match(frame(), /Restored: 5 message\(s\)/);
    assert.equal(saved.length, 1);
    assert.ok(saved[0]!.undoneAt);

    stdin.write('\r');
    await waitFor(() => frame().includes('Runs recorded when'), 'back to history');
    assert.match(frame(), /undone/);

    stdin.write('u');
    await waitFor(() => frame().includes('already undone'), 'blocked second undo');
  });

  it('refuses to undo a run from a different account', async () => {
    const { stdin, frame, openHistory, calls } = setupTui({ runs: [makeRun()], account: 'someone@else.example' });
    await openHistory();
    stdin.write('u');
    await waitFor(() => frame().includes("you're signed in as someone@else.example"), 'blocker');
    stdin.write('y');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls.length, 0);
    assert.match(frame(), /confirm undo/);
  });

  it('Ctrl+C stops the undo early and records a partial result', async () => {
    let release!: () => void;
    let started = false;
    const { stdin, frame, openHistory, calls, saved } = setupTui({
      runs: [makeRun()],
      onCall: () =>
        new Promise<void>((resolve) => {
          started = true;
          release = resolve;
        }),
    });
    await openHistory();
    stdin.write('u');
    await waitFor(() => frame().includes('Undo the run from'), 'confirm');
    stdin.write('y');
    await waitFor(() => started, 'first batch in flight');
    stdin.write('\u0003');
    await waitFor(() => frame().includes('Stopping after the current batch'), 'cancelling');
    release();
    await waitFor(() => frame().includes('Undo stopped early.'), 'stopped');
    assert.equal(calls.length, 1);
    assert.equal(saved[0]!.undoneAt, undefined);
    assert.equal(saved[0]!.lastUndo!.cancelled, true);
  });
});
