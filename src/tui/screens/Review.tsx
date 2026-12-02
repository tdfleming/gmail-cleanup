import { Box, Text } from 'ink';
import { truncateText } from '../../summary.js';
import { ActionBadge, Cell, fmt, Spinner } from '../components.js';
import {
  isExcluded,
  laterHandlers,
  reviewPlan,
  reviewRows,
  reviewViewport,
  senderLabel,
  type TuiState,
} from '../state.js';

/** Formats a Date header as YYYY-MM-DD (falls back to the raw header). */
export function formatHeaderDate(date: string | undefined): string {
  if (!date) return '';
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, '0');
  const d = String(parsed.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function Review({ state, visibleRows }: { state: TuiState; visibleRows: number }) {
  const plan = reviewPlan(state);
  const review = state.review;
  if (!plan || !review) return null;

  const { rule } = plan;
  const rows = reviewRows(state);
  const candidates = plan.candidateThreadIds;
  const loaded = candidates.reduce((n, id) => n + (state.threadMeta.has(id) ? 1 : 0), 0);
  const { start, end } = reviewViewport(review.cursor, rows.length, visibleRows);
  const currentId = rows[review.cursor];
  const current = currentId ? state.threadMeta.get(currentId) : undefined;
  const verb = rule.action === 'trash' ? 'trash' : 'archive';
  const handledLater = laterHandlers(state, review.ruleIndex);

  return (
    <Box flexDirection="column">
      <Text wrap="truncate">
        <Text bold>{rule.name}</Text> · <ActionBadge action={rule.action} /> <Text dimColor>· {rule.query}</Text>
      </Text>
      <Text>
        Will {verb} <Text bold>{fmt(plan.targetThreadIds.length)}</Text> of {fmt(candidates.length)} thread(s)
        {plan.excludedCount > 0 && (
          <Text color="green">
            {' '}
            · {fmt(plan.excludedCount)} kept by you
          </Text>
        )}
        <Text dimColor>
          {' '}
          · details loaded for {fmt(loaded)}/{fmt(candidates.length)}
        </Text>
        {review.loadAll && loaded < candidates.length && (
          <Text>
            {' '}
            <Spinner /> loading all
          </Text>
        )}
      </Text>
      {plan.duplicateCount > 0 && (
        <Text dimColor>
          {fmt(plan.duplicateCount)} more matched thread(s) are hidden because an earlier rule already handles them.
        </Text>
      )}

      {(review.editingFilter || review.filter) && (
        <Text>
          Filter: <Text color="cyan">{review.filter}</Text>
          {review.editingFilter ? <Text inverse> </Text> : null}
          <Text dimColor>
            {' '}
            — {fmt(rows.length)} match(es) among {fmt(loaded)} loaded
            {loaded < candidates.length ? ' (press L to load all)' : ''}
          </Text>
        </Text>
      )}

      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Cell width={8}> </Cell>
          <Cell width={12}>
            <Text bold>Date</Text>
          </Cell>
          <Cell width={24}>
            <Text bold>From</Text>
          </Cell>
          <Text bold>Subject</Text>
        </Box>
        {rows.length === 0 && <Text dimColor>No threads match the filter.</Text>}
        {rows.slice(start, end).map((id, offset) => {
          const index = start + offset;
          const active = index === review.cursor;
          const kept = isExcluded(state, rule.name, id);
          const meta = state.threadMeta.get(id);
          return (
            <Box key={id}>
              <Cell width={8}>
                <Text color="cyan">{active ? '❯' : ' '}</Text>{' '}
                {kept ? (
                  handledLater.has(id) ? (
                    <Text color="yellow">[~]</Text>
                  ) : (
                    <Text color="green">[ ]</Text>
                  )
                ) : (
                  '[x]'
                )}{' '}
                {meta?.unread ? <Text color="cyan">•</Text> : ' '}
              </Cell>
              {meta ? (
                <>
                  <Cell width={12}>
                    <Text dimColor>{formatHeaderDate(meta.date)}</Text>
                  </Cell>
                  <Cell width={24}>
                    <Text dimColor={kept}>{senderLabel(meta.from)}</Text>
                  </Cell>
                  <Text wrap="truncate" dimColor={kept} color={meta.error ? 'red' : undefined} bold={active && !kept}>
                    {meta.subject}
                    {kept &&
                      (handledLater.has(id) ? (
                        <Text color="yellow">
                          {' '}
                          (kept here — {handledLater.get(id)!.rule.name} will {handledLater.get(id)!.rule.action} it)
                        </Text>
                      ) : (
                        <Text color="green"> (kept)</Text>
                      ))}
                  </Text>
                </>
              ) : (
                <Text dimColor>loading…</Text>
              )}
            </Box>
          );
        })}
        {rows.length > end - start && (
          <Text dimColor>
            {'        '}
            {fmt(start + 1)}–{fmt(end)} of {fmt(rows.length)}
          </Text>
        )}
      </Box>

      {current && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text wrap="truncate">
            <Text bold>{current.subject}</Text>
          </Text>
          <Text wrap="truncate" dimColor>
            {current.from} · {current.date}
            {current.messageCount && current.messageCount > 1 ? ` · ${current.messageCount} messages` : ''}
          </Text>
          {current.snippet && <Text wrap="truncate">{truncateText(current.snippet, 200)}</Text>}
          {currentId && handledLater.has(currentId) && (
            <Text color="yellow">
              Kept from this rule, but {handledLater.get(currentId)!.rule.name} will still{' '}
              {handledLater.get(currentId)!.rule.action} it. Review that rule to keep it there too.
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}
