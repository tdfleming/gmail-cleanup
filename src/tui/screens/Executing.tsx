import { Box, Text } from 'ink';
import { ActionBadge, Cell, fmt, ProgressBar, Spinner, StatusText } from '../components.js';
import type { RuleRow, TuiState } from '../state.js';

function RowProgress({ row, targets }: { row: RuleRow; targets: number }) {
  if (targets === 0) {
    return <Text dimColor>nothing to do</Text>;
  }
  if (row.applyStatus === 'pending') {
    return <Text dimColor>waiting</Text>;
  }
  if (row.applyStatus === 'running') {
    const p = row.progress;
    if (!p) {
      return (
        <Text>
          <Spinner /> <Text dimColor>recording inbox state…</Text>
        </Text>
      );
    }
    return (
      <Text>
        <Spinner /> <ProgressBar ratio={p.processedMessages / Math.max(1, p.totalMessages)} />{' '}
        {fmt(p.processedThreads)}/{fmt(p.totalThreads)}
      </Text>
    );
  }
  const result = row.result;
  if (!result) return null;
  return (
    <Text>
      <StatusText status={result.status} /> <Text dimColor>{fmt(result.modifiedThreads)} modified</Text>
      {result.failedThreadCount > 0 && <Text color="red">, {fmt(result.failedThreadCount)} failed</Text>}
    </Text>
  );
}

export function Executing({ state }: { state: TuiState }) {
  return (
    <Box flexDirection="column">
      <Text bold>Applying changes…</Text>
      <Box flexDirection="column" marginTop={1}>
        {state.rows.map((row, i) => (
          <Box key={row.rule.name}>
            <Cell width={26}>{row.rule.name}</Cell>
            <Cell width={9}>
              <ActionBadge action={row.rule.action} />
            </Cell>
            <RowProgress row={row} targets={state.plans[i]?.targetThreadIds.length ?? 0} />
          </Box>
        ))}
      </Box>
      <Box marginTop={1}>
        {state.cancelling ? (
          <Text color="yellow">
            Stopping after the current batch… (press Ctrl+C again to quit immediately — the run won't be recorded)
          </Text>
        ) : (
          <Text dimColor>Ctrl+C stops after the current batch; finished work is still recorded.</Text>
        )}
      </Box>
    </Box>
  );
}
