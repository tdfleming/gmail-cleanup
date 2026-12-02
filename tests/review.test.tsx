import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { cleanup, render } from 'ink-testing-library';
import type { RunRecord } from '../src/core/history.js';
import { planRun, type RuleScan } from '../src/core/runner.js';
import { decodeHtmlEntities, fetchMessagePreviews, type GmailClient } from '../src/gmail.js';
import { App } from '../src/tui/App.js';
import type { TuiServices } from '../src/tui/services.js';
import {
  initialState,
  keptSummary,
  reducer,
  reviewRows,
  reviewViewport,
  senderKey,
  senderLabel,
  type TuiState,
} from '../src/tui/state.js';
import type { CleanupRule } from '../src/types.js';

afterEach(() => cleanup());

const ESC = '\u001B';
const ENTER = '\r';

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const PROMO: CleanupRule = { name: 'promo', query: 'category:promotions', action: 'trash', enabled: true };
const ARCHIVE_OLD: CleanupRule = { name: 'archive-old', query: 'older_than:1y', action: 'archive', enabled: true };

/** Every third thread is from the bank; the rest from a shop. */
const senderFor = (i: number) => (i % 3 === 0 ? 'Bank <alerts@bank.example>' : '"Shop" <deals@shop.example>');

function setup(opts: { promoThreads: number; archiveOverlap?: number }) {
  const promo = Array.from({ length: opts.promoThreads }, (_, i) => ({ id: `m${i}`, threadId: `t${i}` }));
  const overlap = promo.slice(0, opts.archiveOverlap ?? 0);
  const byQuery: Record<string, Array<{ id: string; threadId: string }>> = {
    [PROMO.query]: promo,
    [ARCHIVE_OLD.query]: overlap,
    [`(${PROMO.query}) in:inbox`]: promo,
    [`(${ARCHIVE_OLD.query}) in:inbox`]: overlap,
  };
  const getCalls: string[] = [];
  const batchCalls: Array<{ ids: string[]; addLabelIds?: string[] }> = [];
  const gmail = {
    users: {
      messages: {
        list: async ({ q }: { q: string }) => ({ data: { messages: byQuery[q] ?? [] } }),
        get: async ({ id }: { id: string }) => {
          getCalls.push(id);
          const i = Number(id.slice(1));
          return {
            data: {
              id,
              snippet: 'Hi &amp; welcome &#39;friend&#39;',
              labelIds: i % 2 === 0 ? ['INBOX', 'UNREAD'] : ['INBOX'],
              payload: {
                headers: [
                  { name: 'Subject', value: `Subject t${i}` },
                  { name: 'From', value: senderFor(i) },
                  { name: 'Date', value: 'Tue, 3 Nov 2026 10:00:00 +0000' },
                ],
              },
            },
          };
        },
        batchModify: async ({ requestBody }: { requestBody: { ids: string[]; addLabelIds?: string[] } }) => {
          batchCalls.push(requestBody);
          return {};
        },
      },
      threads: {
        get: async ({ id }: { id: string }) => ({
          data: { id, messages: [{ payload: { headers: [{ name: 'Subject', value: `Sample ${id}` }] } }] },
        }),
      },
    },
  } as unknown as GmailClient;

  const saved: RunRecord[] = [];
  const services: TuiServices = {
    loadRules: async () => ({
      rules: opts.archiveOverlap ? [PROMO, ARCHIVE_OLD] : [PROMO],
      created: false,
      filePath: 'rules.json',
    }),
    connect: async () => ({ gmail, account: 'me@example.com' }),
    saveRun: async (record) => {
      saved.push(record);
      return `/tmp/${record.id}.json`;
    },
    saveRules: async (rules) => [...rules],
    listRuns: async () => ({ runs: [], invalidFiles: [] }),
    applyOptions: { batchDelayMs: 0 },
  };

  const app = render(<App services={services} />);
  const frame = () => app.lastFrame() ?? '';
  const openReview = async () => {
    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    app.stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    app.stdin.write(ENTER);
    await waitFor(() => frame().includes('review threads'), 'review screen');
    await waitFor(() => frame().includes('Subject t0'), 'first page of metadata');
  };
  return { app, frame, stdin: app.stdin, openReview, getCalls, batchCalls, saved };
}

describe('thread review screen', () => {
  it('lazy-loads metadata a page at a time with messages.get', async () => {
    const { frame, stdin, openReview, getCalls } = setup({ promoThreads: 160 });
    await openReview();
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(getCalls.length >= 50 && getCalls.length <= 100, `loaded ${getCalls.length} (visible page + prefetch)`);
    assert.match(frame(), /details loaded for (50|100)\/160/);

    stdin.write('G');
    await waitFor(() => frame().includes('Subject t159'), 'last page after jumping to end');
    assert.equal(new Set(getCalls).size, getCalls.length, 'no thread fetched twice');
  });

  it('L loads every thread', async () => {
    const { frame, stdin, openReview, getCalls } = setup({ promoThreads: 160 });
    await openReview();
    stdin.write('L');
    await waitFor(() => frame().includes('details loaded for 160/160'), 'all loaded');
    assert.equal(getCalls.length, 160);
  });

  it('shows sender, date, unread marker, and decoded snippet', async () => {
    const { frame, openReview } = setup({ promoThreads: 5 });
    await openReview();
    assert.match(frame(), /2026-11-0[23]/);
    assert.match(frame(), /Bank/);
    assert.match(frame(), /Shop/);
    assert.match(frame(), /•/);
    assert.match(frame(), /Hi & welcome 'friend'/);
  });

  it('kept threads are excluded from execute and the counts update everywhere', async () => {
    const { frame, stdin, openReview, batchCalls, saved } = setup({ promoThreads: 30 });
    await openReview();

    stdin.write(' ');
    stdin.write('j');
    stdin.write(' ');
    await waitFor(() => frame().includes('2 kept by you'), 'two kept');
    assert.match(frame(), /Will trash 28 of 30/);

    stdin.write(ESC);
    await waitFor(() => frame().includes('Scan complete'), 'back to results');
    assert.match(frame(), /2 thread\(s\) kept by you/);
    assert.match(frame(), /Will trash 28 and archive 0/);

    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm');
    assert.match(frame(), /2 thread\(s\) you chose to keep will not be touched/);

    stdin.write('y');
    await waitFor(() => frame().includes('Done!'), 'done');
    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0]!.ids.length, 28);
    assert.ok(!batchCalls[0]!.ids.includes('m0') && !batchCalls[0]!.ids.includes('m1'));
    assert.equal(saved[0]!.entries[0]!.messageIds.length, 28);
  });

  it('space toggles a kept thread back to included', async () => {
    const { frame, stdin, openReview } = setup({ promoThreads: 5 });
    await openReview();
    stdin.write(' ');
    await waitFor(() => frame().includes('1 kept by you'), 'kept');
    stdin.write(' ');
    await waitFor(() => !frame().includes('kept by you'), 'included again');
    assert.match(frame(), /Will trash 5 of 5/);
  });

  it('filter + n keeps only matching threads; esc clears the filter', async () => {
    const { frame, stdin, openReview } = setup({ promoThreads: 30 });
    await openReview();

    stdin.write('/');
    for (const ch of 'bank') stdin.write(ch);
    await waitFor(() => frame().includes('10 match(es) among 30 loaded'), 'filtered');
    assert.doesNotMatch(frame(), /Subject t1\b/);
    stdin.write(ENTER);
    stdin.write('n');
    await waitFor(() => frame().includes('10 kept by you'), 'matches kept');

    stdin.write(ESC);
    await waitFor(() => !frame().includes('Filter:'), 'filter cleared');
    assert.match(frame(), /Subject t1\b/);
    assert.match(frame(), /Will trash 20 of 30/);
  });

  it('backspace edits the filter', async () => {
    const { frame, stdin, openReview } = setup({ promoThreads: 6 });
    await openReview();
    stdin.write('/');
    for (const ch of 'shopx') stdin.write(ch);
    await waitFor(() => frame().includes('0 match(es)'), 'no matches');
    stdin.write('\u007F');
    await waitFor(() => frame().includes('4 match(es)'), 'shop matches after backspace');
  });

  it('f keeps every loaded thread from the same sender', async () => {
    const { frame, stdin, openReview } = setup({ promoThreads: 30 });
    await openReview();
    stdin.write('f');
    await waitFor(() => frame().includes('10 kept by you'), 'bank threads kept');
    stdin.write('f');
    await waitFor(() => !frame().includes('kept by you'), 'bank threads included again');
  });

  it('warns when a kept thread will still be modified by a later rule', async () => {
    const { frame, stdin, openReview } = setup({ promoThreads: 10, archiveOverlap: 3 });
    await openReview();
    stdin.write(' ');
    await waitFor(() => frame().includes('archive-old will archive it'), 'later-rule note');

    stdin.write(ESC);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    stdin.write('x');
    await waitFor(() => frame().includes('Apply these changes'), 'confirm');
    assert.match(frame(), /1 thread\(s\) you kept from one rule will still be modified by a later rule/);
    assert.doesNotMatch(frame(), /will not be touched/);
  });

  it('enter does nothing for a rule with no candidate threads', async () => {
    const { frame, stdin } = setup({ promoThreads: 0 });
    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Scan complete'), 'results');
    stdin.write(ENTER);
    await new Promise((r) => setTimeout(r, 30));
    assert.match(frame(), /Scan complete/);
  });
});

describe('review state helpers', () => {
  const scan = (rule: CleanupRule, ids: string[]): RuleScan => ({
    rule,
    threadIds: ids,
    messageIdsByThread: new Map(ids.map((id) => [id, [`m-${id}`]])),
    totalMessages: ids.length,
    previews: [],
    durationMs: 0,
  });

  const base = (): TuiState => {
    let s = reducer(initialState, { type: 'rules-loaded', rules: [PROMO, ARCHIVE_OLD], rulesPath: 'r', created: false });
    s = reducer(s, { type: 'connected', account: 'me' });
    s = reducer(s, { type: 'scan-start', now: 0 });
    return reducer(s, {
      type: 'scan-complete',
      scans: [scan(PROMO, ['a', 'b', 'c']), scan(ARCHIVE_OLD, ['a', 'z'])],
    });
  };

  it('plans expose candidates excluding earlier-rule duplicates', () => {
    const plans = planRun([scan(PROMO, ['a', 'b']), scan(ARCHIVE_OLD, ['a', 'z'])]);
    assert.deepEqual(plans[1]!.candidateThreadIds, ['z']);
  });

  it('opens review on the highlighted rule and returns to it', () => {
    let s = reducer(base(), { type: 'cursor', delta: 1 });
    s = reducer(s, { type: 'open-review' });
    assert.equal(s.phase, 'review');
    assert.deepEqual(reviewRows(s), ['z']);
    s = reducer(s, { type: 'back' });
    assert.equal(s.phase, 'results');
    assert.equal(s.cursor, 1);
  });

  it('filtering only matches loaded threads and resets the cursor', () => {
    let s = reducer(base(), { type: 'open-review' });
    s = reducer(s, { type: 'review-cursor', to: 'end' });
    assert.equal(s.review!.cursor, 2);
    s = reducer(s, { type: 'meta-loaded', previews: [{ id: 'b', subject: 'Invoice', from: 'Acme <billing@acme.example>' }] });
    s = reducer(s, { type: 'filter-text', text: 'acme' });
    assert.deepEqual(reviewRows(s), ['b']);
    assert.equal(s.review!.cursor, 0);
  });

  it('keeping a trash thread hands it to a later archive rule, and keptSummary reports it', () => {
    let s = reducer(base(), { type: 'open-review' });
    s = reducer(s, { type: 'set-excluded', threadIds: ['a', 'b'], excluded: true });
    assert.deepEqual(s.plans[0]!.targetThreadIds, ['c']);
    assert.deepEqual(s.plans[1]!.targetThreadIds, ['a', 'z']);
    assert.deepEqual(keptSummary(s), { untouched: 1, handledLater: 1 });
  });

  it('exclusions survive a rescan but are cleared when returning home', () => {
    let s = reducer(base(), { type: 'open-review' });
    s = reducer(s, { type: 'toggle-thread' });
    s = reducer(s, { type: 'back' });
    s = reducer(s, { type: 'scan-start', now: 0 });
    s = reducer(s, { type: 'scan-complete', scans: [scan(PROMO, ['a', 'b', 'c']), scan(ARCHIVE_OLD, ['a', 'z'])] });
    assert.equal(s.plans[0]!.excludedCount, 1);
    s = reducer(s, { type: 'back' });
    assert.equal(s.exclusions.size, 0);
  });

  it('viewport keeps the cursor visible and in bounds', () => {
    assert.deepEqual(reviewViewport(0, 100, 10), { start: 0, end: 10 });
    assert.deepEqual(reviewViewport(50, 100, 10), { start: 45, end: 55 });
    assert.deepEqual(reviewViewport(99, 100, 10), { start: 90, end: 100 });
    assert.deepEqual(reviewViewport(2, 3, 10), { start: 0, end: 3 });
  });

  it('parses sender names and addresses', () => {
    assert.equal(senderKey('"Shop" <Deals@Shop.example>'), 'deals@shop.example');
    assert.equal(senderKey('plain@example.com'), 'plain@example.com');
    assert.equal(senderLabel('"Shop" <deals@shop.example>'), 'Shop');
    assert.equal(senderLabel('<only@example.com>'), 'only@example.com');
  });
});

describe('message previews', () => {
  it('decodes snippet HTML entities', () => {
    assert.equal(decodeHtmlEntities('A &amp; B &lt;3 &#39;x&#39; &#x263A; &bogus;'), "A & B <3 'x' ☺ &bogus;");
  });

  it('turns per-message failures into error previews instead of throwing', async () => {
    const gmail = {
      users: {
        messages: {
          get: async ({ id }: { id: string }) => {
            if (id === 'bad') throw Object.assign(new Error('Not Found'), { response: { status: 404 } });
            return { data: { snippet: 's', labelIds: [], payload: { headers: [{ name: 'Subject', value: 'ok' }] } } };
          },
        },
      },
    } as unknown as GmailClient;
    const previews = await fetchMessagePreviews(gmail, [
      { threadId: 't1', messageId: 'good', messageCount: 2 },
      { threadId: 't2', messageId: 'bad', messageCount: 1 },
    ]);
    assert.equal(previews[0]!.subject, 'ok');
    assert.equal(previews[0]!.messageCount, 2);
    assert.equal(previews[1]!.error, 'Not Found');
  });
});
