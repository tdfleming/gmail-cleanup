import { Box, Text } from 'ink';
import { truncateText } from '../../summary.js';
import { ActionBadge, fmt, Spinner } from '../components.js';
import { EDITOR_FIELDS, isDirty } from '../rulesEditor.js';
import { senderLabel, type TuiState } from '../state.js';

function Button({ label, active, color }: { label: string; active: boolean; color: string }) {
  return active ? (
    <Text inverse bold color={color}>
      {` ${label} `}
    </Text>
  ) : (
    <Text color={color}>{`[ ${label} ]`}</Text>
  );
}

export function RuleEditor({ state }: { state: TuiState }) {
  const editor = state.editor;
  if (!editor) return null;
  const { draft, field, test } = editor;
  const activeKey = EDITOR_FIELDS[field]?.key;
  const testStale = test && test.query !== draft.query.trim();

  const textRow = (key: 'name' | 'query' | 'description', label: string, placeholder: string) => {
    const active = activeKey === key;
    const value = draft[key];
    return (
      <Box>
        <Box width={14} flexShrink={0}>
          <Text color={active ? 'cyan' : undefined} bold={active}>
            {active ? '❯ ' : '  '}
            {label}
          </Text>
        </Box>
        <Text wrap="wrap">
          {value ? <Text>{value}</Text> : <Text dimColor>{placeholder}</Text>}
          {active && <Text inverse> </Text>}
        </Text>
      </Box>
    );
  };

  const toggleRow = (key: 'action' | 'enabled', label: string) => {
    const active = activeKey === key;
    return (
      <Box>
        <Box width={14} flexShrink={0}>
          <Text color={active ? 'cyan' : undefined} bold={active}>
            {active ? '❯ ' : '  '}
            {label}
          </Text>
        </Box>
        {key === 'action' ? (
          <Text>
            <ActionBadge action={draft.action} />
            {active && <Text dimColor> (space/←→ to switch)</Text>}
          </Text>
        ) : (
          <Text>
            {draft.enabled ? <Text color="green">yes</Text> : <Text dimColor>no</Text>}
            {active && <Text dimColor> (space to toggle)</Text>}
          </Text>
        )}
      </Box>
    );
  };

  return (
    <Box flexDirection="column">
      <Text bold>
        {editor.index === null ? 'New rule' : `Edit rule #${editor.index + 1}`}
        {isDirty(editor) && <Text color="yellow"> (unsaved changes)</Text>}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {textRow('name', 'Name', 'short-unique-name')}
        {textRow('query', 'Gmail query', 'e.g. category:promotions older_than:30d -is:starred')}
        {toggleRow('action', 'Action')}
        {toggleRow('enabled', 'Enabled')}
        {textRow('description', 'Description', '(optional)')}
      </Box>
      <Box marginTop={1} marginLeft={2}>
        <Button label="Test query" active={activeKey === 'test'} color="cyan" />
        <Text> </Text>
        <Button label="Save" active={activeKey === 'save'} color="green" />
        <Text> </Text>
        <Button label="Cancel" active={activeKey === 'cancel'} color="gray" />
      </Box>

      {editor.problems.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {editor.problems.map((problem) => (
            <Text key={problem} color="red">
              ✗ {problem}
            </Text>
          ))}
        </Box>
      )}

      {draft.action === 'trash' && (
        <Box marginTop={1}>
          <Text color="yellow">
            Tip: trash rules usually include -is:starred so starred mail is never trashed.
            {draft.query.includes('-is:starred') ? ' ✓' : ''}
          </Text>
        </Box>
      )}

      {test && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          {test.status === 'running' && (
            <Text>
              <Spinner /> Searching Gmail for: <Text dimColor>{test.query}</Text>
            </Text>
          )}
          {test.status === 'error' && <Text color="red">Query failed: {test.error}</Text>}
          {test.status === 'done' && (
            <>
              <Text>
                Matches <Text bold>{fmt(test.threads ?? 0)}</Text> thread(s) ({fmt(test.messages ?? 0)} messages)
                {testStale && <Text color="yellow"> — query changed since this test</Text>}
              </Text>
              {test.previews?.map((p) => (
                <Text key={p.id} wrap="truncate">
                  {'  • '}
                  {truncateText(p.subject, 60)}
                  {p.from && <Text dimColor> — {senderLabel(p.from)}</Text>}
                </Text>
              ))}
            </>
          )}
        </Box>
      )}

      {editor.confirmDiscard && (
        <Box marginTop={1} borderStyle="double" borderColor="yellow" paddingX={1}>
          <Text>
            Discard your changes? Press{' '}
            <Text bold color="yellow">
              y
            </Text>{' '}
            to discard, <Text bold>n</Text>/<Text bold>esc</Text> to keep editing.
          </Text>
        </Box>
      )}
    </Box>
  );
}
