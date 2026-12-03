import { APP_DIR } from './paths.js';
import type { CliOptions } from './types.js';

export const MAX_BATCH_SIZE = 1000;
export const DEFAULT_BATCH_SIZE = 1000;
export const DEFAULT_CONCURRENCY = 2;

function parsePositiveInt(flag: string, value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) {
    throw new Error(`${flag} requires a positive integer (received: ${value ?? 'nothing'})`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${flag} requires a positive integer (received: ${value})`);
  }
  return parsed;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let dryRunExplicit = false;
  let executeExplicit = false;
  let reauth = false;
  let help = false;
  let history = false;
  let undo: string | undefined;
  let ruleFilter: string | undefined;
  let limit: number | undefined;
  let batchSize = DEFAULT_BATCH_SIZE;
  let concurrency = DEFAULT_CONCURRENCY;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;

    if (arg === '--dry-run') {
      dryRunExplicit = true;
    } else if (arg === '--execute') {
      executeExplicit = true;
    } else if (arg === '--reauth') {
      reauth = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--history') {
      history = true;
    } else if (arg === '--undo') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('--undo requires a run ID (see --history) or "last"');
      }
      undo = value;
      i += 1;
    } else if (arg.startsWith('--undo=')) {
      const value = arg.slice('--undo='.length);
      if (!value) throw new Error('--undo requires a run ID (see --history) or "last"');
      undo = value;
    } else if (arg === '--rule') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('--rule requires a rule name or substring');
      }
      ruleFilter = value;
      i += 1;
    } else if (arg.startsWith('--rule=')) {
      const value = arg.slice('--rule='.length);
      if (!value) throw new Error('--rule requires a rule name or substring');
      ruleFilter = value;
    } else if (arg === '--limit') {
      limit = parsePositiveInt('--limit', argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--limit=')) {
      limit = parsePositiveInt('--limit', arg.slice('--limit='.length));
    } else if (arg === '--batch-size') {
      batchSize = parsePositiveInt('--batch-size', argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--batch-size=')) {
      batchSize = parsePositiveInt('--batch-size', arg.slice('--batch-size='.length));
    } else if (arg === '--concurrency') {
      concurrency = parsePositiveInt('--concurrency', argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = parsePositiveInt('--concurrency', arg.slice('--concurrency='.length));
    } else {
      throw new Error(`Unknown argument: ${arg}. Run with --help to see available options.`);
    }
  }

  if (dryRunExplicit && executeExplicit) {
    throw new Error('Cannot pass both --dry-run and --execute at the same time.');
  }

  if (history && undo) {
    throw new Error('Use either --history or --undo, not both.');
  }
  if ((history || undo) && (ruleFilter || limit !== undefined)) {
    throw new Error('--rule and --limit apply to cleanup runs; they cannot be combined with --history or --undo.');
  }

  if (batchSize > MAX_BATCH_SIZE) {
    throw new Error(
      `--batch-size cannot exceed ${MAX_BATCH_SIZE} (Gmail messages.batchModify API limit)`
    );
  }

  return {
    execute: executeExplicit,
    reauth,
    ruleFilter,
    limit,
    batchSize,
    concurrency,
    help,
    history,
    undo,
  };
}

export function getHelpText(): string {
  return `
Gmail Cleanup CLI — Systematically clean up your Gmail inbox via the Gmail REST API

Usage:
  gmail-cleanup [options]        Compiled command (npm run build && npm link)
  gmail-cleanup ui               Interactive terminal UI
  npm start [-- options]         From source (same options)
  npm run dry-run
  npm run execute

Options:
  --dry-run            Preview matched thread counts and first 5 subjects per rule (default)
  --execute            Apply archive/trash actions via users.messages.batchModify
  --rule <name>        Run only rules whose name contains <name> (case-insensitive)
  --limit <n>          Maximum number of threads to modify per rule
  --batch-size <n>     Max message IDs per batchModify API call (1–${MAX_BATCH_SIZE}, default: ${DEFAULT_BATCH_SIZE})
  --concurrency <n>    Max concurrent batchModify calls per wave (default: ${DEFAULT_CONCURRENCY})
  --history            List recorded execute runs (no sign-in needed)
  --undo <id|last>     Preview undoing a run; add --execute to restore the messages
  --reauth             Force a new Google OAuth2 browser sign-in flow
  -h, --help           Show this help message

Examples:
  npm start                          # Safe dry-run across all enabled rules
  npm start -- --rule promotions     # Dry-run only the promotions rule
  npm run execute -- --limit 50      # Execute up to 50 threads per rule
  npm run execute                    # Execute all enabled rules via batchModify
  npm start -- --history             # List past runs
  npm start -- --undo last           # Preview undoing the most recent run
  npm run execute -- --undo last     # Undo it
  npm run ui                         # Interactive terminal UI

Files (credentials.json, token.json, rules.json, .gmail-cleanup/history):
  ${APP_DIR}
  Override with the GMAIL_CLEANUP_DIR environment variable.
`.trim();
}
