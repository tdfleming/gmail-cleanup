import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_CONCURRENCY,
  MAX_BATCH_SIZE,
  parseCliArgs,
} from '../src/cli.js';
import {
  batchModifyThreads,
  chunkArray,
  extractPreviewFromThread,
  isRetryableGmailError,
  listMatchingMessages,
  packThreadsIntoMessageBatches,
  withRetry,
  type GmailClient,
} from '../src/gmail.js';
import { DEFAULT_RULES as RULES } from '../src/rules.js';
import { formatSummaryTable } from '../src/summary.js';
import type { RuleExecutionResult } from '../src/types.js';

describe('parseCliArgs', () => {
  it('defaults to dry-run mode with batchModify defaults', () => {
    const opts = parseCliArgs([]);
    assert.equal(opts.execute, false);
    assert.equal(opts.reauth, false);
    assert.equal(opts.help, false);
    assert.equal(opts.batchSize, DEFAULT_BATCH_SIZE);
    assert.equal(opts.concurrency, DEFAULT_CONCURRENCY);
  });

  it('parses --execute and tuning flags', () => {
    const opts = parseCliArgs([
      '--execute',
      '--rule',
      'promo',
      '--limit=50',
      '--batch-size',
      '500',
      '--concurrency=3',
      '--reauth',
    ]);
    assert.equal(opts.execute, true);
    assert.equal(opts.ruleFilter, 'promo');
    assert.equal(opts.limit, 50);
    assert.equal(opts.batchSize, 500);
    assert.equal(opts.concurrency, 3);
    assert.equal(opts.reauth, true);
  });

  it('rejects passing both --dry-run and --execute', () => {
    assert.throws(() => parseCliArgs(['--dry-run', '--execute']), /Cannot pass both/);
  });

  it('rejects batch sizes exceeding Gmail batchModify max (1000)', () => {
    assert.throws(
      () => parseCliArgs(['--batch-size', String(MAX_BATCH_SIZE + 1)]),
      /cannot exceed 1000/
    );
  });

  it('rejects unknown flags and invalid integer values', () => {
    assert.throws(() => parseCliArgs(['--unknown']), /Unknown argument/);
    assert.throws(() => parseCliArgs(['--limit', '0']), /positive integer/);
    assert.throws(() => parseCliArgs(['--limit', 'abc']), /positive integer/);
  });
});

describe('DEFAULT_RULES seed configuration', () => {
  it('contains the configured cleanup rules', () => {
    assert.equal(RULES.length, 5);
    assert.deepEqual(
      RULES.map((r) => ({ action: r.action, query: r.query })),
      [
        { action: 'trash', query: 'category:promotions older_than:30d -is:starred' },
        { action: 'trash', query: 'category:social older_than:14d -is:starred' },
        {
          action: 'archive',
          query: 'in:inbox (category:updates OR category:forums) older_than:14d -is:starred',
        },
        {
          action: 'archive',
          query: 'in:inbox unsubscribe is:read older_than:7d -is:starred',
        },
        {
          action: 'archive',
          query: 'in:inbox before:2025/01/01 -is:starred',
        },
      ]
    );
  });
});

describe('gmail helpers', () => {
  it('detects retryable rate-limit and transient errors only', () => {
    assert.equal(isRetryableGmailError({ response: { status: 429 } }), true);
    assert.equal(isRetryableGmailError({ response: { status: 503 } }), true);
    assert.equal(
      isRetryableGmailError({
        response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } },
      }),
      true
    );
    assert.equal(
      isRetryableGmailError({
        response: { status: 403, data: { error: { errors: [{ reason: 'insufficientPermissions' }] } } },
      }),
      false
    );
    assert.equal(isRetryableGmailError({ response: { status: 400 } }), false);
    assert.equal(isRetryableGmailError({ code: 'ECONNRESET' }), true);
  });

  it('retries retryable errors with backoff and eventually succeeds', async () => {
    let attempts = 0;
    const sleeps: number[] = [];

    const result = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw { response: { status: 429 } };
        }
        return 'ok';
      },
      {
        maxRetries: 4,
        baseDelayMs: 100,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );

    assert.equal(result, 'ok');
    assert.equal(attempts, 3);
    assert.equal(sleeps.length, 2);
  });

  it('chunks arrays accurately', () => {
    assert.deepEqual(chunkArray([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunkArray([], 5), []);
  });

  it('paginates messages.list, deduplicates message IDs, and groups by threadId', async () => {
    const pages: Record<
      string,
      { messages: Array<{ id: string; threadId: string }>; nextPageToken?: string }
    > = {
      first: {
        messages: [
          { id: 'm1', threadId: 't1' },
          { id: 'm2', threadId: 't1' },
          { id: 'm3', threadId: 't2' },
        ],
        nextPageToken: 'p2',
      },
      p2: {
        messages: [
          { id: 'm3', threadId: 't2' },
          { id: 'm4', threadId: 't3' },
        ],
      },
    };

    const mockGmail = {
      users: {
        messages: {
          list: async ({ pageToken }: { pageToken?: string }) => ({
            data: pages[pageToken ?? 'first'],
          }),
        },
      },
    } as unknown as GmailClient;

    const matched = await listMatchingMessages(mockGmail, 'category:promotions');
    assert.deepEqual(matched.threadIds, ['t1', 't2', 't3']);
    assert.equal(matched.totalMessages, 4);
    assert.deepEqual(matched.messageIdsByThread.get('t1'), ['m1', 'm2']);
    assert.deepEqual(matched.messageIdsByThread.get('t2'), ['m3']);
    assert.deepEqual(matched.messageIdsByThread.get('t3'), ['m4']);
  });

  it('packs threads into message batches without splitting normal threads and splits oversized threads', () => {
    const map = new Map<string, string[]>([
      ['t1', ['m1', 'm2']],
      ['t2', ['m3', 'm4']],
      ['t3', ['m5', 'm6', 'm7', 'm8', 'm9']],
      ['t4', ['m10']],
    ]);

    const batches = packThreadsIntoMessageBatches(['t1', 't2', 't3', 't4'], map, 3);
    assert.deepEqual(batches, [
      { threadIds: ['t1'], messageIds: ['m1', 'm2'] },
      { threadIds: ['t2'], messageIds: ['m3', 'm4'] },
      { threadIds: ['t3'], messageIds: ['m5', 'm6', 'm7'], partialThreadId: 't3' },
      { threadIds: ['t3'], messageIds: ['m8', 'm9'], partialThreadId: 't3' },
      { threadIds: ['t4'], messageIds: ['m10'] },
    ]);
  });

  it('calls users.messages.batchModify for archive and trash with pacing and error handling', async () => {
    const calls: Array<{
      ids?: string[];
      addLabelIds?: string[];
      removeLabelIds?: string[];
    }> = [];
    const sleeps: number[] = [];

    const mockGmail = {
      users: {
        messages: {
          batchModify: async ({
            requestBody,
          }: {
            requestBody: { ids?: string[]; addLabelIds?: string[]; removeLabelIds?: string[] };
          }) => {
            calls.push(requestBody);
            if (requestBody.ids?.includes('bad-msg')) {
              throw Object.assign(new Error('Invalid message ID'), { response: { status: 404 } });
            }
            return {};
          },
        },
      },
    } as unknown as GmailClient;

    const archiveMap = new Map<string, string[]>([
      ['t1', ['m1', 'm2']],
      ['t2', ['m3']],
      ['t3', ['m4']],
    ]);

    const archiveRes = await batchModifyThreads(mockGmail, ['t1', 't2', 't3'], archiveMap, 'archive', {
      batchSize: 2,
      concurrency: 1,
      batchDelayMs: 50,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    assert.equal(archiveRes.modifiedThreads, 3);
    assert.equal(archiveRes.modifiedMessages, 4);
    assert.equal(archiveRes.failedThreadCount, 0);
    assert.deepEqual(calls, [
      { ids: ['m1', 'm2'], removeLabelIds: ['INBOX'] },
      { ids: ['m3', 'm4'], removeLabelIds: ['INBOX'] },
    ]);
    assert.deepEqual(sleeps, [50]);

    calls.length = 0;
    const trashMap = new Map<string, string[]>([
      ['t1', ['m1']],
      ['t2', ['bad-msg']],
    ]);

    const trashRes = await batchModifyThreads(mockGmail, ['t1', 't2'], trashMap, 'trash', {
      batchSize: 1,
      concurrency: 2,
      batchDelayMs: 0,
      sleep: async () => {},
    });

    assert.equal(trashRes.modifiedThreads, 1);
    assert.equal(trashRes.modifiedMessages, 1);
    assert.equal(trashRes.failedThreadCount, 1);
    assert.deepEqual(trashRes.succeededThreadIds, ['t1']);
    assert.deepEqual(
      calls.find((c) => c.ids?.[0] === 'm1'),
      { ids: ['m1'], addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] }
    );
  });

  it('extracts Subject header or falls back to (No Subject)', () => {
    const preview = extractPreviewFromThread(
      {
        id: 't1',
        messages: [
          {
            payload: {
              headers: [
                { name: 'From', value: 'sender@example.com' },
                { name: 'subject', value: '  50% Off Flash Sale  ' },
              ],
            },
          },
        ],
      },
      'fallback'
    );
    assert.equal(preview.subject, '50% Off Flash Sale');
    assert.equal(preview.from, 'sender@example.com');

    const emptyPreview = extractPreviewFromThread({ id: 't2', messages: [] }, 't2');
    assert.equal(emptyPreview.subject, '(No Subject)');
  });
});

describe('formatSummaryTable', () => {
  it('renders a cleanly aligned dry-run summary table with totals', () => {
    const sampleResults: RuleExecutionResult[] = [
      {
        rule: RULES[0]!,
        matchedCount: 120,
        targetCount: 120,
        modifiedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        previews: [],
        durationMs: 420,
        status: 'dry-run',
      },
      {
        rule: RULES[2]!,
        matchedCount: 45,
        targetCount: 45,
        modifiedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        previews: [],
        durationMs: 310,
        status: 'dry-run',
      },
    ];

    const table = formatSummaryTable(sampleResults, { execute: false, totalDurationMs: 730 });
    assert.match(table, /DRY-RUN MODE/);
    assert.match(table, /Would Modify/);
    assert.match(table, /promotions-30d/);
    assert.match(table, /TOTAL/);
    assert.match(table, /165/);

    // Verify all box-drawn lines have identical character width
    const boxLines = table.split('\n').slice(1);
    const expectedLen = boxLines[0]!.length;
    for (const line of boxLines) {
      assert.equal(line.length, expectedLen);
    }
  });
});
