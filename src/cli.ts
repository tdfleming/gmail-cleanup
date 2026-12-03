import { APP_DIR, commandFor } from './paths.js';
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
  const example = (args: string, comment: string) => `  ${commandFor(args).padEnd(44)} # ${comment}`;
  return `
Gmail Cleanup — clean up your Gmail inbox in bulk with rules (Gmail searches)

Usage:
  ${commandFor('[options]').padEnd(30)} Run the enabled rules (dry run unless --execute)
  ${commandFor('ui').padEnd(30)} Interactive terminal UI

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
${[
  example('', 'Safe dry run across all enabled rules'),
  example('--rule promotions', 'Dry run only rules matching "promotions"'),
  example('--execute --limit 50', 'Apply, at most 50 threads per rule'),
  example('--execute', 'Apply all enabled rules'),
  example('--history', 'List past runs'),
  example('--undo last', 'Preview undoing the most recent run'),
  example('--execute --undo last', 'Undo it'),
  example('ui', 'Interactive terminal UI'),
].join('\n')}

Files (credentials.json, token.json, rules.json, .gmail-cleanup/history):
  ${APP_DIR}
  Override with the GMAIL_CLEANUP_DIR environment variable.
`.trim();
}

/** The same command-line arguments with --dry-run swapped for --execute, shell-quoted where needed. */
export function executeArgs(argv: readonly string[]): string {
  const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  return ['--execute', ...argv.filter((a) => a !== '--dry-run' && a !== '--execute')].map(quote).join(' ');
}
