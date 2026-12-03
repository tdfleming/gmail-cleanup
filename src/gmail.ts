import { gmail, type gmail_v1 } from '@googleapis/gmail';
import type { OAuth2Client } from 'google-auth-library';
import type { RuleAction, ThreadPreview } from './types.js';

export type GmailClient = gmail_v1.Gmail;

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface MatchedMessagesResult {
  /** Unique matched thread IDs in order returned by Gmail search. */
  threadIds: string[];
  /** Map of threadId -> unique matched message IDs in that thread. */
  messageIdsByThread: Map<string, string[]>;
  /** Total count of unique matched messages across all threads. */
  totalMessages: number;
}

export interface MessageBatch {
  threadIds: string[];
  messageIds: string[];
  /** True if this batch represents a partial slice of a single thread exceeding maxBatchSize. */
  partialThreadId?: string;
}

export interface BatchModifyProgress {
  processedThreads: number;
  totalThreads: number;
  processedMessages: number;
  totalMessages: number;
  completedBatches: number;
  totalBatches: number;
}

export interface BatchModifyOptions {
  batchSize?: number;
  concurrency?: number;
  batchDelayMs?: number;
  onProgress?: (progress: BatchModifyProgress) => void;
  retry?: RetryOptions;
  sleep?: (ms: number) => Promise<void>;
  /** When aborted, stops before starting the next wave (in-flight batches still finish). */
  signal?: AbortSignal;
}

export interface BatchModifyResult {
  modifiedThreads: number;
  modifiedMessages: number;
  failedThreads: Array<{ threadIds: string[]; messageCount: number; error: string }>;
  failedThreadCount: number;
  succeededThreadIds: string[];
  /** Every message ID whose batch succeeded (includes slices of partially failed oversized threads). */
  succeededMessageIds: string[];
  /** True if the signal aborted the run before every batch was attempted. */
  cancelled: boolean;
}

export const GMAIL_BATCH_MODIFY_MAX_IDS = 1000;

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_DELAY_MS = 500;
const DEFAULT_MAX_DELAY_MS = 30_000;
const DEFAULT_BATCH_SIZE = 1000;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_BATCH_DELAY_MS = 350;
const LIST_PAGE_SIZE = 500;

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createGmailClient(auth: OAuth2Client): GmailClient {
  return gmail({ version: 'v1', auth });
}

interface GaxiosLikeError {
  code?: number | string;
  status?: number;
  message?: string;
  response?: {
    status?: number;
    headers?: Record<string, string | string[] | undefined>;
    data?: {
      error?: {
        code?: number;
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
  };
  errors?: Array<{ reason?: string; message?: string }>;
}

const RETRYABLE_403_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
  'backendError',
]);

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'ECONNREFUSED',
]);

export function getHttpStatus(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as GaxiosLikeError;
  if (typeof e.response?.status === 'number') return e.response.status;
  if (typeof e.status === 'number') return e.status;
  if (typeof e.code === 'number') return e.code;
  return undefined;
}

function getRetryAfterMs(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const headers = (err as GaxiosLikeError).response?.headers;
  if (!headers) return undefined;

  const raw = headers['retry-after'] ?? headers['Retry-After'];
  const headerValue = Array.isArray(raw) ? raw[0] : raw;
  if (!headerValue) return undefined;

  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }

  const parsedDate = Date.parse(headerValue);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    return delta > 0 ? delta : 0;
  }

  return undefined;
}

export function isRetryableGmailError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as GaxiosLikeError;

  if (typeof e.code === 'string' && RETRYABLE_NETWORK_CODES.has(e.code)) {
    return true;
  }

  const status = getHttpStatus(err);
  if (status === 429 || (status !== undefined && status >= 500 && status < 600)) {
    return true;
  }

  if (status === 403) {
    const reasons = [
      ...(e.errors ?? []).map((item) => item.reason),
      ...(e.response?.data?.error?.errors ?? []).map((item) => item.reason),
    ].filter((r): r is string => Boolean(r));

    if (reasons.some((reason) => RETRYABLE_403_REASONS.has(reason))) {
      return true;
    }

    const msg = `${e.message ?? ''} ${e.response?.data?.error?.message ?? ''}`.toLowerCase();
    if (msg.includes('rate limit') || msg.includes('quota') || msg.includes('too many requests')) {
      return true;
    }
  }

  return false;
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableGmailError(err)) {
        throw err;
      }

      const retryAfterMs = getRetryAfterMs(err);
      const exponentialMs = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const jitterMs = Math.floor(Math.random() * Math.min(500, exponentialMs * 0.35 + 1));
      const delayMs =
        retryAfterMs !== undefined
          ? Math.min(maxDelayMs, Math.max(retryAfterMs, exponentialMs))
          : Math.min(maxDelayMs, exponentialMs + jitterMs);

      attempt += 1;
      await sleep(delayMs);
    }
  }
}

export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  if (chunkSize <= 0) {
    throw new Error(`chunkSize must be greater than 0 (received ${chunkSize})`);
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await worker(items[current]!, current);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Fetches the authenticated user's Gmail email address for verification logs.
 */
export async function getAccountEmail(gmail: GmailClient): Promise<string> {
  const res = await withRetry(() => gmail.users.getProfile({ userId: 'me' }));
  return res.data.emailAddress ?? 'unknown';
}

/**
 * Lists all matching messages across all pages and groups them by thread ID,
 * enabling both thread-level previews/counts and fast messages.batchModify execution.
 */
export async function listMatchingMessages(
  gmail: GmailClient,
  query: string,
  options: {
    onPage?: (counts: { threads: number; messages: number; pageNumber: number }) => void;
    retry?: RetryOptions;
  } = {}
): Promise<MatchedMessagesResult> {
  const seenMessages = new Set<string>();
  const threadIds: string[] = [];
  const messageIdsByThread = new Map<string, string[]>();
  let pageToken: string | undefined;
  let pageNumber = 0;

  do {
    pageNumber += 1;
    const response = await withRetry(
      () =>
        gmail.users.messages.list({
          userId: 'me',
          q: query,
          maxResults: LIST_PAGE_SIZE,
          pageToken,
        }),
      options.retry
    );

    const messages = response.data.messages ?? [];
    for (const msg of messages) {
      if (!msg.id || seenMessages.has(msg.id)) continue;
      seenMessages.add(msg.id);

      const threadId = msg.threadId ?? msg.id;
      let list = messageIdsByThread.get(threadId);
      if (!list) {
        list = [];
        messageIdsByThread.set(threadId, list);
        threadIds.push(threadId);
      }
      list.push(msg.id);
    }

    options.onPage?.({
      threads: threadIds.length,
      messages: seenMessages.size,
      pageNumber,
    });
    pageToken = response.data.nextPageToken ?? undefined;
  } while (pageToken);

  return {
    threadIds,
    messageIdsByThread,
    totalMessages: seenMessages.size,
  };
}

function getHeaderValue(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  headerName: string
): string | undefined {
  if (!headers) return undefined;
  const target = headerName.toLowerCase();
  const found = headers.find((h) => h.name?.toLowerCase() === target);
  return found?.value?.trim() || undefined;
}

export function extractPreviewFromThread(thread: gmail_v1.Schema$Thread, fallbackId: string): ThreadPreview {
  const messages = thread.messages ?? [];
  let subject: string | undefined;
  let from: string | undefined;
  let date: string | undefined;

  for (const msg of messages) {
    const headers = msg.payload?.headers;
    if (!subject) subject = getHeaderValue(headers, 'Subject');
    if (!from) from = getHeaderValue(headers, 'From');
    if (!date) date = getHeaderValue(headers, 'Date');
    if (subject && from && date) break;
  }

  return {
    id: thread.id ?? fallbackId,
    subject: subject ?? '(No Subject)',
    from,
    date,
  };
}

/**
 * Fetches metadata (Subject, From, Date) for the first `count` matched threads.
 */
export async function fetchThreadPreviews(
  gmail: GmailClient,
  threadIds: readonly string[],
  count = 5,
  retry?: RetryOptions
): Promise<ThreadPreview[]> {
  const sampleIds = threadIds.slice(0, count);
  if (sampleIds.length === 0) return [];

  return runWithConcurrency(sampleIds, 5, async (id) => {
    try {
      const response = await withRetry(
        () =>
          gmail.users.threads.get({
            userId: 'me',
            id,
            format: 'metadata',
            metadataHeaders: ['Subject', 'From', 'Date'],
          }),
        retry
      );
      return extractPreviewFromThread(response.data, id);
    } catch (err) {
      return {
        id,
        subject: `(Failed to load subject: ${(err as Error).message})`,
      };
    }
  });
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Decodes the HTML entities Gmail uses in message snippets. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return HTML_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export interface MessagePreviewRequest {
  threadId: string;
  /** A matched message in the thread whose headers represent it. */
  messageId: string;
  messageCount: number;
}

/**
 * Fetches Subject/From/Date, snippet and unread state for one message per thread.
 * Uses messages.get (5 quota units) rather than threads.get (10 units).
 * Never throws: failures become previews with `error` set.
 */
export async function fetchMessagePreviews(
  gmail: GmailClient,
  requests: readonly MessagePreviewRequest[],
  options: { concurrency?: number; retry?: RetryOptions } = {}
): Promise<ThreadPreview[]> {
  return runWithConcurrency(requests, options.concurrency ?? 5, async (req) => {
    try {
      const response = await withRetry(
        () =>
          gmail.users.messages.get({
            userId: 'me',
            id: req.messageId,
            format: 'metadata',
            metadataHeaders: ['Subject', 'From', 'Date'],
          }),
        options.retry
      );
      const headers = response.data.payload?.headers;
      return {
        id: req.threadId,
        subject: getHeaderValue(headers, 'Subject') ?? '(No Subject)',
        from: getHeaderValue(headers, 'From'),
        date: getHeaderValue(headers, 'Date'),
        snippet: response.data.snippet ? decodeHtmlEntities(response.data.snippet) : undefined,
        unread: response.data.labelIds?.includes('UNREAD') ?? false,
        messageCount: req.messageCount,
      };
    } catch (err) {
      const message = (err as Error).message;
      return {
        id: req.threadId,
        subject: `(Failed to load: ${message})`,
        messageCount: req.messageCount,
        error: message,
      };
    }
  });
}

/**
 * Packs target threads into `messages.batchModify` batches of at most `maxMessagesPerBatch`
 * message IDs (capped at Gmail's 1,000 ID limit), keeping thread boundaries intact wherever possible.
 */
export function packThreadsIntoMessageBatches(
  threadIds: readonly string[],
  messageIdsByThread: ReadonlyMap<string, readonly string[]>,
  maxMessagesPerBatch = DEFAULT_BATCH_SIZE
): MessageBatch[] {
  if (maxMessagesPerBatch <= 0 || maxMessagesPerBatch > GMAIL_BATCH_MODIFY_MAX_IDS) {
    throw new Error(
      `maxMessagesPerBatch must be between 1 and ${GMAIL_BATCH_MODIFY_MAX_IDS} (received ${maxMessagesPerBatch})`
    );
  }

  const batches: MessageBatch[] = [];
  let currentThreads: string[] = [];
  let currentMessages: string[] = [];

  const flush = () => {
    if (currentMessages.length > 0) {
      batches.push({ threadIds: currentThreads, messageIds: currentMessages });
      currentThreads = [];
      currentMessages = [];
    }
  };

  for (const threadId of threadIds) {
    const msgIds = messageIdsByThread.get(threadId) ?? [];
    if (msgIds.length === 0) continue;

    if (msgIds.length > maxMessagesPerBatch) {
      flush();
      const slices = chunkArray(msgIds, maxMessagesPerBatch);
      for (const slice of slices) {
        batches.push({
          threadIds: [threadId],
          messageIds: slice,
          partialThreadId: threadId,
        });
      }
      continue;
    }

    if (currentMessages.length + msgIds.length > maxMessagesPerBatch) {
      flush();
    }

    currentThreads.push(threadId);
    currentMessages.push(...msgIds);
  }

  flush();
  return batches;
}

function buildBatchModifyRequestBody(
  ids: string[],
  action: RuleAction
): gmail_v1.Schema$BatchModifyMessagesRequest {
  if (action === 'archive') {
    return {
      ids,
      removeLabelIds: ['INBOX'],
    };
  }

  if (action === 'trash') {
    return {
      ids,
      addLabelIds: ['TRASH'],
      removeLabelIds: ['INBOX'],
    };
  }

  const exhaustiveCheck: never = action;
  throw new Error(`Unsupported rule action: ${String(exhaustiveCheck)}`);
}

/**
 * Modifies matched threads in bulk using `users.messages.batchModify` (up to 1,000
 * message IDs per request) in paced, bounded-concurrency waves with exponential backoff.
 */
export async function batchModifyThreads(
  gmail: GmailClient,
  threadIds: readonly string[],
  messageIdsByThread: ReadonlyMap<string, readonly string[]>,
  action: RuleAction,
  options: BatchModifyOptions = {}
): Promise<BatchModifyResult> {
  const batchSize = Math.min(options.batchSize ?? DEFAULT_BATCH_SIZE, GMAIL_BATCH_MODIFY_MAX_IDS);
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const batchDelayMs = options.batchDelayMs ?? DEFAULT_BATCH_DELAY_MS;
  const sleep = options.sleep ?? defaultSleep;

  const batches = packThreadsIntoMessageBatches(threadIds, messageIdsByThread, batchSize);
  const totalThreads = threadIds.length;
  const totalMessages = batches.reduce((sum, b) => sum + b.messageIds.length, 0);

  // Track partial-thread completion for any rare thread spanning >1,000 messages.
  const partialThreadBatchCounts = new Map<string, number>();
  for (const batch of batches) {
    if (batch.partialThreadId) {
      partialThreadBatchCounts.set(
        batch.partialThreadId,
        (partialThreadBatchCounts.get(batch.partialThreadId) ?? 0) + 1
      );
    }
  }
  const partialThreadSuccesses = new Map<string, number>();
  const partialThreadFailed = new Set<string>();

  let modifiedThreads = 0;
  let modifiedMessages = 0;
  let processedThreads = 0;
  let processedMessages = 0;
  let completedBatches = 0;
  let failedThreadCount = 0;
  const failedThreads: Array<{ threadIds: string[]; messageCount: number; error: string }> = [];
  const succeededThreadIds: string[] = [];
  const succeededMessageIds: string[] = [];

  const waves = chunkArray(batches, concurrency);
  let cancelled = false;

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
    if (options.signal?.aborted) {
      cancelled = true;
      break;
    }
    const wave = waves[waveIndex]!;

    await Promise.all(
      wave.map(async (batch) => {
        const requestBody = buildBatchModifyRequestBody(batch.messageIds, action);
        try {
          await withRetry(
            () =>
              gmail.users.messages.batchModify({
                userId: 'me',
                requestBody,
              }),
            options.retry
          );

          modifiedMessages += batch.messageIds.length;
          succeededMessageIds.push(...batch.messageIds);
          if (batch.partialThreadId) {
            const tid = batch.partialThreadId;
            const prev = partialThreadSuccesses.get(tid) ?? 0;
            const next = prev + 1;
            partialThreadSuccesses.set(tid, next);
            if (next === partialThreadBatchCounts.get(tid) && !partialThreadFailed.has(tid)) {
              modifiedThreads += 1;
              processedThreads += 1;
              succeededThreadIds.push(tid);
            }
          } else {
            modifiedThreads += batch.threadIds.length;
            processedThreads += batch.threadIds.length;
            succeededThreadIds.push(...batch.threadIds);
          }
        } catch (err) {
          const message = (err as Error).message;
          failedThreads.push({
            threadIds: batch.threadIds,
            messageCount: batch.messageIds.length,
            error: message,
          });
          if (batch.partialThreadId) {
            if (!partialThreadFailed.has(batch.partialThreadId)) {
              partialThreadFailed.add(batch.partialThreadId);
              failedThreadCount += 1;
              processedThreads += 1;
            }
          } else {
            failedThreadCount += batch.threadIds.length;
            processedThreads += batch.threadIds.length;
          }
        } finally {
          processedMessages += batch.messageIds.length;
          completedBatches += 1;
          options.onProgress?.({
            processedThreads,
            totalThreads,
            processedMessages,
            totalMessages,
            completedBatches,
            totalBatches: batches.length,
          });
        }
      })
    );

    if (waveIndex < waves.length - 1 && batchDelayMs > 0) {
      await sleep(batchDelayMs);
    }
  }

  return {
    modifiedThreads,
    modifiedMessages,
    failedThreads,
    failedThreadCount,
    succeededThreadIds,
    succeededMessageIds,
    cancelled,
  };
}
