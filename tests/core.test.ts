import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  createRunId,
  listRuns,
  loadRun,
  saveRun,
  type RunRecord,
} from '../src/core/history.js';
import {
  loadRules,
  parseRulesFile,
  RulesValidationError,
  saveRules,
  validateRules,
} from '../src/core/rulesStore.js';
import {
  applyPlan,
  planRun,
  scanRules,
  selectRules,
  toExecutionResult,
  type RuleScan,
  type RunEvent,
} from '../src/core/runner.js';
import type { GmailClient } from '../src/gmail.js';
import { DEFAULT_RULES } from '../src/rules.js';
import type { CleanupRule } from '../src/types.js';

let tmpDir: string;
before(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gmail-cleanup-test-'));
});
after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const trashRule: CleanupRule = { name: 'promo', query: 'category:promotions', action: 'trash', enabled: true };
const archiveRule: CleanupRule = { name: 'old', query: 'in:inbox older_than:1y', action: 'archive', enabled: true };
const archiveRule2: CleanupRule = { name: 'news', query: 'unsubscribe', action: 'archive', enabled: true };

function fakeScan(rule: CleanupRule, threads: Record<string, string[]>, error?: string): RuleScan {
  return {
    rule,
    threadIds: Object.keys(threads),
    messageIdsByThread: new Map(Object.entries(threads)),
    totalMessages: Object.values(threads).flat().length,
    previews: [],
    durationMs: 1,
    error,
  };
}

/** Minimal fake Gmail: messages.list keyed by query, threads.get, batchModify recorder. */
function fakeGmail(
  byQuery: Record<string, Array<{ id: string; threadId: string }>>,
  opts: { failBatchModify?: (ids: string[]) => boolean } = {}
) {
  const batchCalls: Array<{ ids?: string[]; addLabelIds?: string[]; removeLabelIds?: string[] }> = [];
  const listQueries: string[] = [];
  const gmail = {
    users: {
      messages: {
        list: async ({ q }: { q: string }) => {
          listQueries.push(q);
          if (!(q in byQuery)) throw Object.assign(new Error(`bad query ${q}`), { response: { status: 400 } });
          return { data: { messages: byQuery[q] } };
        },
        batchModify: async ({ requestBody }: { requestBody: { ids: string[] } }) => {
          batchCalls.push(requestBody);
          if (opts.failBatchModify?.(requestBody.ids)) {
            throw Object.assign(new Error('boom'), { response: { status: 400 } });
          }
          return {};
        },
      },
      threads: {
        get: async ({ id }: { id: string }) => ({
          data: { id, messages: [{ payload: { headers: [{ name: 'Subject', value: `Subject ${id}` }] } }] },
        }),
      },
    },
  } as unknown as GmailClient;
  return { gmail, batchCalls, listQueries };
}

describe('rulesStore', () => {
  it('normalizes valid rules and defaults enabled to true', () => {
    const rules = validateRules([{ name: ' a ', query: ' q ', action: 'trash', description: '  d ' }]);
    assert.deepEqual(rules, [{ name: 'a', query: 'q', action: 'trash', enabled: true, description: 'd' }]);
  });

  it('reports every problem at once', () => {
    try {
      validateRules([
        { name: 'dup', query: 'q', action: 'archive' },
        { name: 'DUP', query: '', action: 'delete', enable: false },
        'nope',
      ]);
      assert.fail('expected validation error');
    } catch (err) {
      assert.ok(err instanceof RulesValidationError);
      const text = err.problems.join('\n');
      assert.match(text, /duplicate name/);
      assert.match(text, /"query" must be a non-empty string/);
      assert.match(text, /"action" must be one of/);
      assert.match(text, /unknown field "enable"/);
      assert.match(text, /rule #3 must be an object/);
    }
  });

  it('rejects bad file structure and invalid JSON', () => {
    assert.throws(() => parseRulesFile('{', 'x.json'), /not valid JSON/);
    assert.throws(() => parseRulesFile('[]', 'x.json'), /expected an object/);
    assert.throws(() => parseRulesFile('{"version":2,"rules":[]}', 'x.json'), /"version" must be 1/);
  });

  it('seeds rules.json from defaults on first load, then round-trips saves', async () => {
    const file = path.join(tmpDir, 'rules.json');
    const first = await loadRules(file);
    assert.equal(first.created, true);
    assert.deepEqual(
      first.rules.map((r) => r.name),
      DEFAULT_RULES.map((r) => r.name)
    );

    const edited = [...first.rules.slice(0, 2), { ...first.rules[2]!, enabled: false }];
    await saveRules(edited, file);
    const second = await loadRules(file);
    assert.equal(second.created, false);
    assert.equal(second.rules.length, 3);
    assert.equal(second.rules[2]!.enabled, false);
  });

  it('refuses to save invalid rules and leaves the file untouched', async () => {
    const file = path.join(tmpDir, 'rules-invalid.json');
    await saveRules([trashRule], file);
    const before = await fs.readFile(file, 'utf8');
    await assert.rejects(saveRules([trashRule, trashRule], file), RulesValidationError);
    assert.equal(await fs.readFile(file, 'utf8'), before);
  });
});

describe('selectRules', () => {
  it('drops disabled rules and filters by case-insensitive substring', () => {
    const rules = [trashRule, { ...archiveRule, enabled: false }, archiveRule2];
    assert.deepEqual(selectRules(rules).map((r) => r.name), ['promo', 'news']);
    assert.deepEqual(selectRules(rules, 'PRO').map((r) => r.name), ['promo']);
  });
});

describe('planRun', () => {
  const scans = [
    fakeScan(trashRule, { t1: ['m1'], t2: ['m2'] }),
    fakeScan(archiveRule, { t2: ['m2'], t3: ['m3'], t4: ['m4'] }),
    fakeScan(archiveRule2, { t3: ['m3'], t5: ['m5'] }),
  ];

  it('skips threads already trashed or archived by earlier rules', () => {
    const plans = planRun(scans);
    assert.deepEqual(plans.map((p) => p.targetThreadIds), [['t1', 't2'], ['t3', 't4'], ['t5']]);
    assert.deepEqual(plans.map((p) => p.duplicateCount), [0, 1, 1]);
  });

  it('lets a later trash rule still trash a thread an earlier rule archives', () => {
    const plans = planRun([fakeScan(archiveRule, { t1: ['m1'] }), fakeScan(trashRule, { t1: ['m1'] })]);
    assert.deepEqual(plans.map((p) => p.targetThreadIds), [['t1'], ['t1']]);
  });

  it('applies exclusions, and excluded threads become available to later rules', () => {
    const plans = planRun(scans, { exclusions: new Map([['promo', new Set(['t2'])]]) });
    assert.deepEqual(plans[0]!.targetThreadIds, ['t1']);
    assert.equal(plans[0]!.excludedCount, 1);
    assert.deepEqual(plans[1]!.targetThreadIds, ['t2', 't3', 't4']);
  });

  it('applies the per-rule limit; threads cut by the limit stay available to later rules', () => {
    const plans = planRun(scans, { limit: 1 });
    assert.deepEqual(plans.map((p) => p.targetThreadIds), [['t1'], ['t2'], ['t3']]);
    assert.deepEqual(plans.map((p) => p.limitedCount), [1, 2, 1]);
  });

  it('gives errored scans an empty plan', () => {
    const [plan] = planRun([fakeScan(trashRule, {}, 'nope')]);
    assert.deepEqual(plan!.targetThreadIds, []);
    assert.equal(toExecutionResult(plan!).status, 'failed');
  });
});

describe('scanRules', () => {
  it('scans each rule, emits events, previews planned targets, and isolates failures', async () => {
    const { gmail } = fakeGmail({
      'category:promotions': [
        { id: 'm1', threadId: 't1' },
        { id: 'm2', threadId: 't1' },
      ],
      unsubscribe: [
        { id: 'm1', threadId: 't1' },
        { id: 'm3', threadId: 't3' },
      ],
    });
    const events: RunEvent['type'][] = [];
    const scans = await scanRules(gmail, [trashRule, archiveRule, archiveRule2], {
      onEvent: (e) => events.push(e.type),
    });

    assert.deepEqual(scans[0]!.threadIds, ['t1']);
    assert.equal(scans[0]!.totalMessages, 2);
    assert.match(scans[1]!.error ?? '', /bad query/);
    // t1 is trashed by the first rule, so the preview for rule 3 only shows t3.
    assert.deepEqual(scans[2]!.previews.map((p) => p.subject), ['Subject t3']);
    assert.deepEqual(events.filter((t) => t === 'scan-done').length, 3);

    const results = planRun(scans).map((p) => toExecutionResult(p));
    assert.deepEqual(results.map((r) => r.status), ['dry-run', 'failed', 'dry-run']);
    assert.deepEqual(results.map((r) => r.skippedCount), [0, 0, 1]);
  });
});

describe('applyPlan', () => {
  it('modifies only planned threads and records which messages were in the inbox', async () => {
    const { gmail, batchCalls, listQueries } = fakeGmail({
      '(category:promotions) in:inbox': [{ id: 'm1', threadId: 't1' }],
      '(unsubscribe) in:inbox': [{ id: 'm9', threadId: 't9' }],
    });
    const plans = planRun(
      [
        fakeScan(trashRule, { t1: ['m1', 'm2'], t2: ['m3'] }),
        fakeScan(archiveRule2, { t9: ['m9'] }),
        fakeScan(archiveRule, {}),
      ],
      { exclusions: new Map([['promo', new Set(['t2'])]]) }
    );

    const results = await applyPlan(gmail, plans, { batchDelayMs: 0 });

    assert.deepEqual(listQueries, ['(category:promotions) in:inbox', '(unsubscribe) in:inbox']);
    assert.deepEqual(batchCalls, [
      { ids: ['m1', 'm2'], addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] },
      { ids: ['m9'], removeLabelIds: ['INBOX'] },
    ]);
    assert.deepEqual(results.map((r) => r.status), ['ok', 'ok', 'no-matches']);
    assert.deepEqual(results[0]!.historyEntry, {
      ruleName: 'promo',
      action: 'trash',
      query: 'category:promotions',
      threadIds: ['t1'],
      messageIds: ['m1', 'm2'],
      inboxMessageIds: ['m1'],
    });
    assert.equal(results[2]!.historyEntry, undefined);

    const row = toExecutionResult(plans[0]!, results[0]);
    assert.equal(row.modifiedCount, 1);
    assert.equal(row.skippedCount, 1);
  });

  it('marks failed batches and omits history when nothing changed', async () => {
    const { gmail } = fakeGmail(
      { '(category:promotions) in:inbox': [] },
      { failBatchModify: () => true }
    );
    const plans = planRun([fakeScan(trashRule, { t1: ['m1'] })]);
    const [result] = await applyPlan(gmail, plans, { batchDelayMs: 0, retry: { maxRetries: 0 } });
    assert.equal(result!.status, 'failed');
    assert.equal(result!.failedThreadCount, 1);
    assert.equal(result!.historyEntry, undefined);
  });
});

describe('history', () => {
  const makeRecord = (startedAt: Date): RunRecord => ({
    version: 1,
    id: createRunId(startedAt),
    source: 'cli',
    account: 'me@example.com',
    startedAt: startedAt.toISOString(),
    finishedAt: startedAt.toISOString(),
    entries: [
      {
        ruleName: 'promo',
        action: 'trash',
        query: 'category:promotions',
        threadIds: ['t1'],
        messageIds: ['m1'],
        inboxMessageIds: ['m1'],
      },
    ],
  });

  it('saves, loads, and lists runs newest first, reporting bad files', async () => {
    const dir = path.join(tmpDir, 'history');
    const older = makeRecord(new Date('2026-01-01T00:00:00Z'));
    const newer = makeRecord(new Date('2026-02-01T00:00:00Z'));
    await saveRun(older, dir);
    await saveRun(newer, dir);
    await fs.writeFile(path.join(dir, 'garbage.json'), '{nope');

    assert.deepEqual(await loadRun(older.id, dir), older);
    const { runs, invalidFiles } = await listRuns(dir);
    assert.deepEqual(runs.map((r) => r.id), [newer.id, older.id]);
    assert.equal(invalidFiles.length, 1);
  });

  it('rejects path-traversal run IDs and reports missing runs', async () => {
    await assert.rejects(loadRun('../../etc/passwd', tmpDir), /Invalid run ID/);
    await assert.rejects(loadRun('missing-run', tmpDir), /No run found/);
  });

  it('returns an empty list when no history exists yet', async () => {
    assert.deepEqual(await listRuns(path.join(tmpDir, 'nope')), { runs: [], invalidFiles: [] });
  });
});
