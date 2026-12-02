import { Box, Text } from 'ink';
import { truncateText } from '../../summary.js';
import { ActionBadge, Cell, fmt, Spinner } from '../components.js';
import { planMessageCount, planTotals, type RuleRow, type TuiState } from '../state.js';

function ScanStatus({ row, targets }: { row: RuleRow; targets?: number }) {
  switch (row.scanStatus) {
    case 'pending':
      return <Text dimColor>waiting</Text>;
    case 'running':
      return (
        <Text>
          <Spinner /> scanning
        </Text>
      );
    case 'error':
      return <Text color="red">error</Text>;
    case 'done':
      if (row.scan?.threadIds.length === 0) return <Text dimColor>no matches</Text>;
      if (targets === 0) return <Text dimColor>nothing to do</Text>;
      return <Text color="green">ready</Text>;
  }
}

/** Live scan progress (while scanning) and the scan results (afterwards). */
export function RunTable({ state }: { state: TuiState }) {
  const current = state.rows[state.cursor];
  const currentPlan = state.plans[state.cursor];
  const scanning = state.phase === 'scanning';
  const totals = planTotals(state.plans);
  // Sample the threads that will actually be modified (reflects threads you chose to keep).
  const sample = currentPlan
    ? currentPlan.targetThreadIds
        .slice(0, 5)
        .map((id) => state.threadMeta.get(id) ?? current?.scan?.previews.find((p) => p.id === id))
        .filter((p) => p !== undefined)
    : (current?.scan?.previews ?? []);

  return (
    <Box flexDirection="column">
      <Text>
        {scanning
          ? 'Scanning Gmail (read-only)…'
          : 'Scan complete. Nothing has been changed yet.'}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Cell width={2}> </Cell>
          <Cell width={26}>
            <Text bold>Rule</Text>
          </Cell>
          <Cell width={9}>
            <Text bold>Action</Text>
          </Cell>
          <Cell width={10} align="right">
            <Text bold>Matched</Text>
          </Cell>
          <Cell width={13} align="right">
            <Text bold>Will modify</Text>
          </Cell>
          <Cell width={9} align="right">
            <Text bold>Skipped</Text>
          </Cell>
          <Cell width={16}>
            <Text bold>Status</Text>
          </Cell>
        </Box>
        {state.rows.map((row, i) => {
          const plan = state.plans[i];
          const skipped = plan ? plan.duplicateCount + plan.excludedCount + plan.limitedCount : undefined;
          return (
            <Box key={row.rule.name}>
              <Cell width={2}>
                <Text color="cyan">{i === state.cursor ? '❯' : ' '}</Text>
              </Cell>
              <Cell width={26}>
                <Text bold={i === state.cursor}>{row.rule.name}</Text>
              </Cell>
              <Cell width={9}>
                <ActionBadge action={row.rule.action} />
              </Cell>
              <Cell width={10} align="right">
                {row.scanStatus === 'pending' ? '' : fmt(row.scannedThreads)}
              </Cell>
              <Cell width={13} align="right">
                {plan ? <Text bold>{fmt(plan.targetThreadIds.length)}</Text> : ''}
              </Cell>
              <Cell width={9} align="right">
                {skipped !== undefined ? <Text dimColor>{fmt(skipped)}</Text> : ''}
              </Cell>
              <Cell width={16}>
                <ScanStatus row={row} targets={plan?.targetThreadIds.length} />
              </Cell>
            </Box>
          );
        })}
      </Box>

      {current && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text>
            <Text bold>{current.rule.name}</Text>
            <Text dimColor> · {current.rule.query}</Text>
          </Text>
          {current.scan?.error && <Text color="red">Error: {current.scan.error}</Text>}
          {currentPlan && currentPlan.duplicateCount > 0 && (
            <Text dimColor>
              {fmt(currentPlan.duplicateCount)} thread(s) skipped because an earlier rule already handles them.
            </Text>
          )}
          {currentPlan && currentPlan.excludedCount > 0 && (
            <Text color="green">{fmt(currentPlan.excludedCount)} thread(s) kept by you.</Text>
          )}
          {currentPlan && currentPlan.targetThreadIds.length > 0 && (
            <Text dimColor>
              {fmt(currentPlan.targetThreadIds.length)} thread(s), {fmt(planMessageCount(currentPlan))} message(s).
              {' '}Sample:
            </Text>
          )}
          {sample.map((preview) => (
            <Text key={preview.id} wrap="truncate">
              {'  • '}
              {truncateText(preview.subject, 60)}
              {preview.from && <Text dimColor> — {truncateText(preview.from, 40)}</Text>}
            </Text>
          ))}
          {current.scanStatus === 'pending' && <Text dimColor>Waiting to scan…</Text>}
          {current.scanStatus === 'running' && (
            <Text dimColor>
              {fmt(current.scannedThreads)} threads / {fmt(current.scannedMessages)} messages so far…
            </Text>
          )}
        </Box>
      )}

      {!scanning && (
        <Box marginTop={1}>
          <Text>
            Will <Text color="red">trash {fmt(totals.trashThreads)}</Text> and{' '}
            <Text color="yellow">archive {fmt(totals.archiveThreads)}</Text> thread(s).
          </Text>
        </Box>
      )}
    </Box>
  );
}
