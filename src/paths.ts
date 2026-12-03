import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleFile = fileURLToPath(import.meta.url);

/**
 * True when running as a compiled single-file executable (`bun build --compile`), whose
 * modules live in Bun's embedded filesystem rather than on disk.
 */
export const IS_STANDALONE = moduleFile.includes('$bunfs') || moduleFile.includes('~BUN');

/** True when running from TypeScript source via tsx (`npm start`, `npm run ui`). */
export const IS_SOURCE = /\.tsx?$/.test(moduleFile);

/**
 * How to write a command for the way the app is being run, for help text and hints:
 * `npm start -- --execute` from source, `gmail-cleanup --execute` for the executable or dist build.
 */
export function commandFor(args = ''): string {
  if (args === 'ui') return IS_SOURCE ? 'npm run ui' : 'gmail-cleanup ui';
  if (IS_SOURCE) return args ? `npm start -- ${args}` : 'npm start';
  return args ? `gmail-cleanup ${args}` : 'gmail-cleanup';
}

/** Per-user config folder: ~/.config/gmail-cleanup (or $XDG_CONFIG_HOME), %APPDATA%\gmail-cleanup on Windows. */
export function userConfigDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'gmail-cleanup');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'gmail-cleanup');
}

/**
 * Directory holding credentials.json, token.json, rules.json and .gmail-cleanup/.
 *
 * - GMAIL_CLEANUP_DIR, if set;
 * - the standalone executable: the per-user config folder (it has no project folder);
 * - otherwise (npm start / dist): the project root, one level above src/ or dist/.
 */
export const APP_DIR = process.env.GMAIL_CLEANUP_DIR
  ? path.resolve(process.env.GMAIL_CLEANUP_DIR)
  : IS_STANDALONE
    ? userConfigDir()
    : path.resolve(path.dirname(moduleFile), '..');

export const appPath = (...segments: string[]): string => path.join(APP_DIR, ...segments);

/** Creates the app folder (private to the user) if it doesn't exist yet. */
export function ensureAppDir(): void {
  fs.mkdirSync(APP_DIR, { recursive: true, mode: 0o700 });
}
