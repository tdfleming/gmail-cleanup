import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { cleanup, render } from 'ink-testing-library';
import type { RunRecord } from '../src/core/history.js';
import type { GmailClient } from '../src/gmail.js';
import { App } from '../src/tui/App.js';
import type { TuiServices } from '../src/tui/services.js';
import { initialState, reducer, selectedRules, type TuiState } from '../src/tui/state.js';
import type { CleanupRule } from '../src/types.js';

afterEach(() => cleanup());

const RULES: CleanupRule[] = [
  { name: 'promo', query: 'category:promotions', action: 'trash', enabled: true },
  { name: 'old', query: 'older_than:1y', action: 'archive', enabled: true },
  { name: 'off', query: 'label:x', action: 'archive', enabled: false },
];

const ESC = '\u001B';
const ENTER = '\r';
const CTRL_C = '\u0003';
const DOWN = '\u001B[B';

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 30));

interface FakeGmailOptions {
  /** If set, batchModify awaits this before resolving (lets tests act mid-execute). */
  gate?: () => Promise<void>;
}

function fakeGmail(opts: FakeGmailOptions = {}) {
  const byQuery: Record<string, Array<{ id: string; threadId: string }>> = {
    'category:promotions': [
      { id: 'm1', threadId: 't1' },
      { id: 'm2', threadId: 't2' },
    ],
    'older_than:1y': [{ id: 'm3', threadId: 't3' }],
    '(category:promotions) in:inbox': [{ id: 'm1', threadId: 't1' }],
    '(older_than:1y) in:inbox': [{ id: 'm3', threadId: 't3' }],
  };
  const batchCalls: string[][] = [];
  const gmail = {
    users: {
      messages: {
        list: async ({ q }: { q: string }) => ({ data: { messages: byQuery[q] ?? [] } }),
        batchModify: async ({ requestBody }: { requestBody: { ids: string[] } }) => {
          batchCalls.push(requestBody.ids);
          await opts.gate?.();
          return {};
        },
      },
      threads: {
        get: async ({ id }: { id: string }) => ({
          data: { id, messages: [{ payload: { headers: [{ name: 'Subject', value: `Hello ${id}` }] } }] },
        }),
      },
    },
  } as unknown as GmailClient;
  return { gmail, batchCalls };
}

function fakeServices(gmail: GmailClient, overrides: Partial<TuiServices> = {}) {
  const saved: RunRecord[] = [];
  const connectCalls: boolean[] = [];
  const services: TuiServices = {
    loadRules: async () => ({ rules: RULES, created: false, filePath: '/tmp/rules.json' }),
    connect: async ({ reauth }) => {
      connectCalls.push(reauth);
      return { gmail, account: 'me@example.com' };
    },
    saveRun: async (record) => {
      saved.push(record);
      return `/tmp/history/${record.id}.json`;
    },
    saveRules: async (rules) => [...rules],
    listRuns: async () => ({ runs: [], invalidFiles: [] }),
    applyOptions: { batchDelayMs: 0 },
    ...overrides,
  };
  return { services, saved, connectCalls };
}

describe('TUI reducer', () => {
  const loaded = reducer(
    reducer(initialState, { type: 'rules-loaded', rules: RULES, rulesPath: 'r.json', created: false }),
    { type: 'connected', account: 'me' }
  );

  it('selects enabled rules by default and never selects disabled ones', () => {
    assert.deepEqual(selectedRules(loaded).map((r) => r.name), ['promo', 'old']);
    let s: TuiState = { ...loaded, cursor: 2 };
    s = reducer(s, { type: 'toggle-rule' });
    assert.deepEqual(selectedRules(s).map((r) => r.name), ['promo', 'old']);
  });

  it('toggles individual rules and all/none', () => {
    let s = reducer(loaded, { type: 'toggle-rule' });
    assert.deepEqual(selectedRules(s).map((r) => r.name), ['old']);
    s = reducer(s, { type: 'toggle-all' });
    assert.deepEqual(selectedRules(s).map((r) => r.name), ['promo', 'old']);
    s = reducer(s, { type: 'toggle-all' });
    assert.deepEqual(selectedRules(s), []);
    assert.equal(reducer(s, { type: 'scan-start', now: 0 }).phase, 'home', 'cannot scan with nothing selected');
  });

  it('clamps the cursor to the list', () => {
    let s = reducer(loaded, { type: 'cursor', delta: -5 });
    assert.equal(s.cursor, 0);
    s = reducer(s, { type: 'cursor', delta: 10 });
    assert.equal(s.cursor, 2);
  });

  it('refuses to confirm when there is nothing to modify', () => {
    let s = reducer(loaded, { type: 'scan-start', now: 0 });
    s = reducer(s, { type: 'scan-complete', scans: [] });
    assert.equal(s.phase, 'results');
    assert.equal(reducer(s, { type: 'confirm' }).phase, 'results');
  });

  it('only starts applying from the confirm screen', () => {
    assert.equal(reducer(loaded, { type: 'apply-start', now: 0 }).phase, 'home');
  });
});

describe('TUI app', () => {
  it('runs scan → confirm → execute → done and records history', async () => {
    const { gmail, batchCalls } = fakeGmail();
    const { services, saved } = fakeServices(gmail);
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('2 of 2 rule(s) selected'), 'home screen');
    assert.match(frame(), /me@example\.com/);
    assert.match(frame(), /disabled in rules\.json/);

    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'scan results');
    assert.match(frame(), /Will trash 2 and archive 1 thread\(s\)/);
    assert.match(frame(), /Hello t1/);
    assert.equal(batchCalls.length, 0, 'scanning must not modify anything');

    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm screen');
    assert.match(frame(), /Trash 2 thread\(s\)/);
    assert.equal(batchCalls.length, 0, 'confirm screen must not modify anything');

    stdin.write('y');
    await waitFor(() => frame().includes('Done!'), 'done screen');
    assert.match(frame(), /EXECUTE MODE/);
    assert.match(frame(), /Recorded as run/);

    assert.deepEqual(batchCalls, [['m1', 'm2'], ['m3']]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.source, 'tui');
    assert.deepEqual(
      saved[0]!.entries.map((e) => [e.ruleName, e.messageIds, e.inboxMessageIds]),
      [
        ['promo', ['m1', 'm2'], ['m1']],
        ['old', ['m3'], ['m3']],
      ]
    );

    stdin.write(ENTER);
    await waitFor(() => frame().includes('select rules'), 'back to home');
  });

  it('only scans the rules left selected', async () => {
    const { gmail } = fakeGmail();
    const { services } = fakeServices(gmail);
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('2 of 2 rule(s) selected'), 'home');
    stdin.write(' ');
    await waitFor(() => frame().includes('1 of 2 rule(s) selected'), 'toggled');
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'scan results');
    assert.doesNotMatch(frame(), /promo/);
    assert.match(frame(), /Will trash 0 and archive 1/);
  });

  it('going back from confirm changes nothing', async () => {
    const { gmail, batchCalls } = fakeGmail();
    const { services, saved } = fakeServices(gmail);
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm');
    stdin.write('n');
    await waitFor(() => frame().includes('Scan complete'), 'back to results');
    stdin.write(ESC);
    await waitFor(() => frame().includes('rule(s) selected'), 'back to home');
    assert.equal(batchCalls.length, 0);
    assert.equal(saved.length, 0);
  });

  it('explains an expired sign-in and retries with reauth', async () => {
    const { gmail } = fakeGmail();
    let attempts = 0;
    const { services, connectCalls } = fakeServices(gmail);
    const baseConnect = services.connect;
    services.connect = async (opts) => {
      attempts += 1;
      if (attempts === 1) {
        connectCalls.push(opts.reauth);
        throw new Error('invalid_grant');
      }
      opts.onAuthUrl('https://accounts.example/auth');
      return baseConnect(opts);
    };
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('expired or was revoked'), 'auth error');
    stdin.write('r');
    await waitFor(() => frame().includes('rule(s) selected'), 'home after reauth');
    assert.deepEqual(connectCalls, [false, true]);
  });

  it('shows a fatal error when rules.json is invalid', async () => {
    const { gmail } = fakeGmail();
    const { services } = fakeServices(gmail, {
      loadRules: async () => {
        throw new Error('Invalid rules in rules.json:\n  - rule #1: "query" must be a non-empty string');
      },
    });
    const { lastFrame } = render(<App services={services} />);
    await waitFor(() => (lastFrame() ?? '').includes('"query" must be a non-empty string'), 'fatal');
  });

  it('Ctrl+C during execute stops after the current batch and still records finished work', async () => {
    let release!: () => void;
    let firstBatchStarted = false;
    const { gmail, batchCalls } = fakeGmail({
      gate: () =>
        new Promise<void>((resolve) => {
          firstBatchStarted = true;
          release = resolve;
        }),
    });
    const { services, saved } = fakeServices(gmail, {
      applyOptions: { batchDelayMs: 0, batchSize: 1, concurrency: 1 },
    });
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm');
    stdin.write('y');
    await waitFor(() => firstBatchStarted, 'first batch in flight');

    stdin.write(CTRL_C);
    await waitFor(() => frame().includes('Stopping after the current batch'), 'cancelling notice');
    release();

    await waitFor(() => frame().includes('Run stopped early'), 'done (cancelled)');
    assert.deepEqual(batchCalls, [['m1']], 'no batches start after cancelling');
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0]!.entries.map((e) => e.messageIds), [['m1']]);
    assert.match(frame(), /cancelled/);
  });

  it('q is ignored while applying', async () => {
    let release!: () => void;
    const { gmail } = fakeGmail({ gate: () => new Promise<void>((r) => (release = r)) });
    const { services } = fakeServices(gmail, { applyOptions: { batchDelayMs: 0, batchSize: 1, concurrency: 1 } });
    const { lastFrame, stdin } = render(<App services={services} />);
    const frame = () => lastFrame() ?? '';

    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    stdin.write(DOWN);
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm');
    stdin.write('y');
    await waitFor(() => frame().includes('Applying changes'), 'executing');
    stdin.write('q');
    await tick();
    assert.match(frame(), /Applying changes/);
    // Let the remaining batches through so the run finishes.
    const drain = setInterval(() => release?.(), 5);
    await waitFor(() => frame().includes('Done!'), 'done');
    clearInterval(drain);
  });
});
