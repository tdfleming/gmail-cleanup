#!/usr/bin/env node
import { render } from 'ink';
import { App } from './App.js';
import { createDefaultServices } from './services.js';

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('The Gmail Cleanup TUI needs an interactive terminal. Run without `ui` for the non-interactive CLI.');
  process.exit(1);
}

const instance = render(<App services={createDefaultServices()} />, {
  alternateScreen: true,
  // Ctrl+C is handled inside the app so an in-progress execute can stop cleanly and still be recorded.
  exitOnCtrlC: false,
});

try {
  const summary = await instance.waitUntilExit();
  // The alternate screen is cleared on exit, so reprint the last run's summary to the normal terminal.
  if (typeof summary === 'string') console.log(summary);
} catch (err) {
  console.error(`Fatal error: ${(err as Error).message}`);
  process.exitCode = 1;
}
// googleapis keeps HTTP agents alive; exit explicitly once the UI is gone.
process.exit();
