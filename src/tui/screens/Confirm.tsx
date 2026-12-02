import { Box, Text } from 'ink';
import { ActionBadge, Cell, fmt } from '../components.js';
import { keptSummary, planMessageCount, planTotals, type TuiState } from '../state.js';

export function Confirm({ state }: { state: TuiState }) {
  const totals = planTotals(state.plans);
  const plans = state.plans.filter((p) => p.targetThreadIds.length > 0);
  const kept = keptSummary(state);

  return (
    <Box flexDirection="column" borderStyle="double" borderColor="red" paddingX={1}>
      <Text bold color="red">
        Apply these changes to {state.account ?? 'your Gmail account'}?
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {plans.map((plan) => (
          <Box key={plan.rule.name}>
            <Cell width={9}>
              <ActionBadge action={plan.rule.action} />
            </Cell>
            <Cell width={12} align="right">
              {fmt(plan.targetThreadIds.length)} threads
            </Cell>
            <Cell width={18} align="right">
              <Text dimColor>({fmt(planMessageCount(plan))} messages)</Text>
            </Cell>
            <Text>{plan.rule.name}</Text>
          </Box>
        ))}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {totals.trashThreads > 0 && (
          <Text>
            <Text bold color="red">
              Trash {fmt(totals.trashThreads)} thread(s)
            </Text>{' '}
            ({fmt(totals.trashMessages)} messages). Gmail deletes trashed mail permanently after 30 days.
          </Text>
        )}
        {totals.archiveThreads > 0 && (
          <Text>
            <Text bold color="yellow">
              Archive {fmt(totals.archiveThreads)} thread(s)
            </Text>{' '}
            ({fmt(totals.archiveMessages)} messages).
          </Text>
        )}
        {kept.untouched > 0 && (
          <Text color="green">{fmt(kept.untouched)} thread(s) you chose to keep will not be touched.</Text>
        )}
        {kept.handledLater > 0 && (
          <Text color="yellow">
            {fmt(kept.handledLater)} thread(s) you kept from one rule will still be modified by a later rule (included in
            the counts above).
          </Text>
        )}
        <Text dimColor>This run will be recorded in history so it can be undone.</Text>
      </Box>
      <Box marginTop={1}>
        <Text>
          Press{' '}
          <Text bold color="green">
            y
          </Text>{' '}
          to apply, or{' '}
          <Text bold color="cyan">
            n
          </Text>
          /
          <Text bold color="cyan">
            esc
          </Text>{' '}
          to go back.
        </Text>
      </Box>
    </Box>
  );
}
