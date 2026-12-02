import { Box, Text } from 'ink';
import { describeRunChanges, formatTimestamp, planUndo, runAgeDays } from '../../core/undo.js';
import type { RunRecord } from '../../core/history.js';
import { ActionBadge, Cell, fmt, ProgressBar, Spinner } from '../components.js';
import type { TuiState } from '../state.js';

function RunStatus({ run }: { run: RunRecord }) {
  if (run.undoneAt) return <Text color="green">undone</Text>;
  if (run.lastUndo) return <Text color="yellow">partly undone</Text>;
  return <Text dimColor>—</Text>;
}

function RunEntries({ run }: { run: RunRecord }) {
  return (
    <Box flexDirection="column">
      {run.entries.map((entry) => (
        <Box key={entry.ruleName}>
          <Cell width={9}>
            <ActionBadge action={entry.action} />
          </Cell>
          <Cell width={14} align="right">
            {fmt(entry.threadIds.length)} threads
          </Cell>
          <Cell width={18} align="right">
            <Text dimColor>({fmt(entry.messageIds.length)} messages)</Text>
          </Cell>
          <Text>{entry.ruleName}</Text>
        </Box>
      ))}
    </Box>
  );
}

export function History({ state }: { state: TuiState }) {
  const history = state.history;
  if (!history) return null;
  const current = history.runs[history.cursor];

  return (
    <Box flexDirection="column">
      <Text>Runs recorded when changes were applied (from the TUI or the CLI), newest first.</Text>
      {history.loading && (
        <Text>
          <Spinner /> Loading history…
        </Text>
      )}
      {history.error && <Text color="red">Could not read history: {history.error}</Text>}
      {!history.loading && history.runs.length === 0 && !history.error && (
        <Box marginTop={1}>
          <Text dimColor>No runs yet. Runs are recorded when you execute changes.</Text>
        </Box>
      )}

      {history.runs.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Box>
            <Cell width={2}> </Cell>
            <Cell width={18}>
              <Text bold>When</Text>
            </Cell>
            <Cell width={6}>
              <Text bold>Via</Text>
            </Cell>
            <Cell width={34}>
              <Text bold>Changes</Text>
            </Cell>
            <Text bold>Status</Text>
          </Box>
          {history.runs.map((run, i) => (
            <Box key={run.id}>
              <Cell width={2}>
                <Text color="cyan">{i === history.cursor ? '❯' : ' '}</Text>
              </Cell>
              <Cell width={18}>
                <Text bold={i === history.cursor}>{formatTimestamp(run.startedAt)}</Text>
              </Cell>
              <Cell width={6}>
                <Text dimColor>{run.source}</Text>
              </Cell>
              <Cell width={34}>{describeRunChanges(run)}</Cell>
              <RunStatus run={run} />
            </Box>
          ))}
        </Box>
      )}

      {current && (
        <Box flexDirection="column" marginTop={1} borderStyle="single" borderColor="gray" paddingX={1}>
          <Text>
            <Text bold>{current.id}</Text>
            <Text dimColor>
              {' '}
              · {current.account} · {runAgeDays(current)} day(s) ago
            </Text>
          </Text>
          <RunEntries run={current} />
          {current.lastUndo && (
            <Text dimColor>
              Last undo {formatTimestamp(current.lastUndo.at)}: {fmt(current.lastUndo.restoredMessages)} restored
              {current.lastUndo.goneMessages > 0 ? `, ${fmt(current.lastUndo.goneMessages)} already deleted` : ''}
              {current.lastUndo.failedMessages > 0 ? `, ${fmt(current.lastUndo.failedMessages)} failed` : ''}
              {current.lastUndo.cancelled ? ', stopped early' : ''}
            </Text>
          )}
        </Box>
      )}

      {history.invalidFiles.length > 0 && (
        <Box marginTop={1}>
          <Text color="yellow">{history.invalidFiles.length} history file(s) could not be read and are not shown.</Text>
        </Box>
      )}
    </Box>
  );
}

export function UndoConfirm({ state }: { state: TuiState }) {
  const undo = state.undo;
  if (!undo) return null;
  const { run, check } = undo;
  const blocked = check.blockers.length > 0;
  const ops = planUndo(run);

  return (
    <Box flexDirection="column" borderStyle="double" borderColor={blocked ? 'red' : 'yellow'} paddingX={1}>
      <Text bold>
        Undo the run from {formatTimestamp(run.startedAt)}? <Text dimColor>({run.id})</Text>
      </Text>
      <Box marginTop={1}>
        <RunEntries run={run} />
      </Box>

      {!blocked && (
        <Box flexDirection="column" marginTop={1}>
          <Text>This will:</Text>
          {ops.map((op, i) => (
            <Text key={i}>
              {'  • '}
              {fmt(op.messageIds.length)} message(s) from <Text bold>{op.ruleName}</Text>:{' '}
              {op.removeLabelIds.includes('TRASH') && op.addLabelIds.includes('INBOX')
                ? 'out of Trash, back to the Inbox'
                : op.removeLabelIds.includes('TRASH')
                  ? 'out of Trash (they were not in the Inbox before)'
                  : 'back to the Inbox'}
            </Text>
          ))}
          <Text dimColor>Messages that weren't in the Inbox before the run stay out of it.</Text>
        </Box>
      )}

      {check.warnings.map((w) => (
        <Text key={w} color="yellow">
          ⚠ {w}
        </Text>
      ))}
      {check.blockers.map((b) => (
        <Text key={b} color="red">
          ✗ {b}
        </Text>
      ))}

      <Box marginTop={1}>
        {blocked ? (
          <Text dimColor>Press esc to go back.</Text>
        ) : (
          <Text>
            Press{' '}
            <Text bold color="green">
              y
            </Text>{' '}
            to undo, or <Text bold color="cyan">n</Text>/<Text bold color="cyan">esc</Text> to go back.
          </Text>
        )}
      </Box>
    </Box>
  );
}

export function Undoing({ state }: { state: TuiState }) {
  const undo = state.undo;
  if (!undo) return null;
  const p = undo.progress;
  return (
    <Box flexDirection="column">
      <Text bold>
        <Spinner /> Restoring messages…
      </Text>
      <Box marginTop={1}>
        <ProgressBar ratio={p ? p.processedMessages / Math.max(1, p.totalMessages) : 0} width={30} />
        <Text>
          {' '}
          {p ? `${fmt(p.processedMessages)}/${fmt(p.totalMessages)} messages` : 'starting…'}
        </Text>
      </Box>
      <Box marginTop={1}>
        {undo.cancelling ? (
          <Text color="yellow">Stopping after the current batch…</Text>
        ) : (
          <Text dimColor>Ctrl+C stops after the current batch; you can finish the undo later.</Text>
        )}
      </Box>
    </Box>
  );
}

export function UndoDone({ state }: { state: TuiState }) {
  const undo = state.undo;
  const result = undo?.result;
  if (!undo || !result) return null;
  const complete = result.failedMessages === 0 && !result.cancelled;

  return (
    <Box flexDirection="column">
      <Text bold color={complete ? 'green' : 'yellow'}>
        {result.cancelled ? 'Undo stopped early.' : complete ? 'Undo complete.' : 'Undo finished with errors.'}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>Restored: {fmt(result.restoredMessages)} message(s)</Text>
        {result.goneMessages > 0 && (
          <Text color="yellow">
            Already permanently deleted by Gmail: {fmt(result.goneMessages)} message(s) (skipped)
          </Text>
        )}
        {result.failedMessages > 0 && <Text color="red">Failed: {fmt(result.failedMessages)} message(s)</Text>}
        {result.errors.slice(0, 3).map((e) => (
          <Text key={e} color="red">
            {'  '}- {e}
          </Text>
        ))}
        {!complete && <Text dimColor>You can run undo on this run again to finish — it's safe to repeat.</Text>}
        {undo.saveError && (
          <Text color="red">Warning: could not update the run history file: {undo.saveError}</Text>
        )}
      </Box>
    </Box>
  );
}
