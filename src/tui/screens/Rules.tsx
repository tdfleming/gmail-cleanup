import { Box, Text } from 'ink';
import { truncateText } from '../../summary.js';
import { ActionBadge, Cell } from '../components.js';
import type { TuiState } from '../state.js';

export function SaveStatus({ state }: { state: TuiState }) {
  if (state.rulesSaveError) {
    return <Text color="red">Could not save rules.json: {state.rulesSaveError}</Text>;
  }
  if (state.rulesVersion > state.savedRulesVersion) {
    return <Text dimColor>Saving…</Text>;
  }
  if (state.rulesVersion > 0) {
    return <Text color="green">Saved to {state.rulesPath ?? 'rules.json'}</Text>;
  }
  return <Text dimColor>Changes are saved to {state.rulesPath ?? 'rules.json'} immediately.</Text>;
}

export function Rules({ state }: { state: TuiState }) {
  const screen = state.rulesScreen;
  const cursor = screen?.cursor ?? 0;
  const current = state.allRules[cursor];

  return (
    <Box flexDirection="column">
      <Text>Rules run top to bottom. A thread trashed by one rule is skipped by the rules below it.</Text>
      <Box flexDirection="column" marginTop={1}>
        <Box>
          <Cell width={4}> </Cell>
          <Cell width={4}>
            <Text bold>On</Text>
          </Cell>
          <Cell width={26}>
            <Text bold>Rule</Text>
          </Cell>
          <Cell width={9}>
            <Text bold>Action</Text>
          </Cell>
          <Text bold>Query</Text>
        </Box>
        {state.allRules.length === 0 && <Text dimColor>No rules yet. Press n to add one.</Text>}
        {state.allRules.map((rule, i) => {
          const active = i === cursor;
          const enabled = rule.enabled !== false;
          return (
            <Box key={rule.name}>
              <Cell width={4}>
                <Text color="cyan">{active ? '❯' : ' '}</Text>
                <Text dimColor>{String(i + 1).padStart(2)}</Text>
              </Cell>
              <Cell width={4}>{enabled ? <Text color="green">●</Text> : <Text dimColor>○</Text>}</Cell>
              <Cell width={26}>
                <Text bold={active} dimColor={!enabled}>
                  {rule.name}
                </Text>
              </Cell>
              <Cell width={9}>
                <ActionBadge action={rule.action} />
              </Cell>
              <Text wrap="truncate" dimColor>
                {truncateText(rule.query, 70)}
              </Text>
            </Box>
          );
        })}
      </Box>

      {current && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text>
            <Text bold>{current.name}</Text>
            <Text dimColor>{current.enabled === false ? ' (disabled)' : ''}</Text>
          </Text>
          <Text wrap="wrap">{current.query}</Text>
          {current.description && <Text dimColor>{current.description}</Text>}
        </Box>
      )}

      {screen?.confirmDelete && current && (
        <Box marginTop={1} borderStyle="double" borderColor="red" paddingX={1}>
          <Text>
            Delete rule <Text bold>{current.name}</Text>? Press{' '}
            <Text bold color="red">
              y
            </Text>{' '}
            to delete, any other key to cancel.
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <SaveStatus state={state} />
      </Box>
    </Box>
  );
}
