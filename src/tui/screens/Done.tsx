import { Box, Text } from 'ink';
import { toExecutionResult } from '../../core/runner.js';
import { formatSummaryTable } from '../../summary.js';
import type { TuiState } from '../state.js';

export function summaryText(state: TuiState): string {
  const results = state.plans.map((plan, i) => toExecutionResult(plan, state.rows[i]?.result));
  const totalDurationMs = (state.finishedAt ?? 0) - (state.startedAt ?? 0);
  return formatSummaryTable(results, { execute: true, totalDurationMs });
}

export function Done({ state }: { state: TuiState }) {
  const failures = state.rows.filter((row) => row.result && (row.result.error || row.result.failedBatches.length > 0));
  const cancelled = state.rows.some((row) => row.result?.status === 'cancelled');

  return (
    <Box flexDirection="column">
      <Text bold color={failures.length > 0 ? 'yellow' : 'green'}>
        {cancelled ? 'Run stopped early.' : failures.length > 0 ? 'Finished with some errors.' : 'Done!'}
      </Text>
      <Box marginTop={1}>
        <Text>{summaryText(state)}</Text>
      </Box>
      {failures.map((row) => (
        <Box key={row.rule.name} flexDirection="column" marginTop={1}>
          <Text color="red">{row.rule.name}:</Text>
          {row.result!.error && <Text color="red"> {row.result!.error}</Text>}
          {row.result!.failedBatches.slice(0, 3).map((batch, i) => (
            <Text key={i} color="red" wrap="truncate">
              {'  '}Batch of {batch.threadIds.length} threads / {batch.messageCount} msgs: {batch.error}
            </Text>
          ))}
        </Box>
      ))}
      <Box marginTop={1} flexDirection="column">
        {state.runId && (
          <Text>
            Recorded as run <Text bold>{state.runId}</Text>
            <Text dimColor> ({state.historyPath})</Text>
          </Text>
        )}
        {state.historyError && (
          <Text color="red">Warning: could not save run history, so this run can't be undone: {state.historyError}</Text>
        )}
        {!state.runId && !state.historyError && <Text dimColor>Nothing was modified, so no run was recorded.</Text>}
      </Box>
    </Box>
  );
}
