import { Box, Text } from 'ink';
import { describeAuthError } from '../services.js';
import { Spinner } from '../components.js';
import type { TuiState } from '../state.js';

/** Loading, connecting/sign-in, and error screens. */
export function Status({ state }: { state: TuiState }) {
  switch (state.phase) {
    case 'loading':
      return (
        <Text>
          <Spinner /> Loading rules…
        </Text>
      );

    case 'connecting':
      return (
        <Box flexDirection="column">
          <Text>
            <Spinner /> {state.authUrl ? 'Waiting for you to sign in with Google…' : 'Connecting to Gmail…'}
          </Text>
          {state.authUrl && (
            <Box flexDirection="column" marginTop={1}>
              <Text>Your browser should have opened. If not, open this URL:</Text>
              <Text color="cyan">{state.authUrl}</Text>
            </Box>
          )}
          {state.notice && <Text dimColor>{state.notice}</Text>}
        </Box>
      );

    case 'auth-error':
      return (
        <Box flexDirection="column">
          <Text color="red">{describeAuthError(state.error ?? 'unknown error')}</Text>
          <Box marginTop={1}>
            <Text>
              Press{' '}
              <Text bold color="cyan">
                r
              </Text>{' '}
              to sign in again in your browser, or{' '}
              <Text bold color="cyan">
                q
              </Text>{' '}
              to quit.
            </Text>
          </Box>
        </Box>
      );

    case 'fatal':
      return (
        <Box flexDirection="column">
          <Text color="red">{state.error}</Text>
          <Box marginTop={1}>
            <Text dimColor>Fix the problem above and restart. Press q to quit.</Text>
          </Box>
        </Box>
      );

    default:
      return null;
  }
}
