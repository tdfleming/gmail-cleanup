import { Box, Text } from 'ink';
import { truncateText } from '../../summary.js';
import { ActionBadge, Cell } from '../components.js';
import { isSelectable, selectedRules, type TuiState } from '../state.js';

export function Home({ state }: { state: TuiState }) {
  const count = selectedRules(state).length;

  return (
    <Box flexDirection="column">
      <Text>
        Choose which rules to scan. Scanning is read-only — nothing changes until you confirm.
      </Text>
      {state.rulesCreated && (
        <Text color="yellow">Created {state.rulesPath} from the default rules.</Text>
      )}
      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Cell width={6}> </Cell>
          <Cell width={26}>
            <Text bold>Rule</Text>
          </Cell>
          <Cell width={9}>
            <Text bold>Action</Text>
          </Cell>
          <Text bold>Query</Text>
        </Box>
        {state.allRules.map((rule, i) => {
          const active = i === state.cursor;
          const selectable = isSelectable(rule);
          const checked = selectable && state.selected[i];
          return (
            <Box key={rule.name}>
              <Cell width={6}>
                <Text color="cyan">{active ? '❯' : ' '}</Text> {selectable ? (checked ? '[x]' : '[ ]') : ' - '}
              </Cell>
              <Cell width={26}>
                <Text dimColor={!selectable} bold={active}>
                  {rule.name}
                </Text>
              </Cell>
              <Cell width={9}>{selectable ? <ActionBadge action={rule.action} /> : <Text dimColor>{rule.action}</Text>}</Cell>
              <Text dimColor wrap="truncate">
                {selectable ? truncateText(rule.query, 60) : 'disabled in rules.json'}
              </Text>
            </Box>
          );
        })}
      </Box>
      {state.allRules[state.cursor]?.description && (
        <Box marginTop={1}>
          <Text dimColor>{state.allRules[state.cursor]!.description}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text>
          {count} of {state.allRules.filter(isSelectable).length} rule(s) selected
        </Text>
      </Box>
    </Box>
  );
}
