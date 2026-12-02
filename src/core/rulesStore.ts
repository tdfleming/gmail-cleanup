import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_RULES } from '../rules.js';
import type { CleanupRule, RuleAction } from '../types.js';

export const DEFAULT_RULES_PATH = path.resolve(process.cwd(), 'rules.json');
export const RULES_FILE_VERSION = 1;

const RULE_ACTIONS: readonly RuleAction[] = ['archive', 'trash'];
const ALLOWED_RULE_KEYS = new Set(['name', 'description', 'query', 'action', 'enabled']);
const ALLOWED_FILE_KEYS = new Set(['version', 'rules']);

export interface RulesFile {
  version: number;
  rules: CleanupRule[];
}

export class RulesValidationError extends Error {
  constructor(
    readonly source: string,
    readonly problems: string[]
  ) {
    super(`Invalid rules in ${source}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'RulesValidationError';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates an array of rules, collecting every problem rather than stopping at the first.
 * Returns normalized copies (trimmed strings, only known keys).
 */
export function validateRules(data: unknown, source = 'rules'): CleanupRule[] {
  if (!Array.isArray(data)) {
    throw new RulesValidationError(source, ['"rules" must be an array']);
  }

  const problems: string[] = [];
  const seenNames = new Map<string, number>();
  const rules: CleanupRule[] = [];

  data.forEach((raw, index) => {
    const label = `rule #${index + 1}`;
    if (!isPlainObject(raw)) {
      problems.push(`${label} must be an object`);
      return;
    }

    for (const key of Object.keys(raw)) {
      if (!ALLOWED_RULE_KEYS.has(key)) {
        problems.push(`${label}: unknown field "${key}"`);
      }
    }

    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const named = name ? `${label} ("${name}")` : label;
    if (!name) {
      problems.push(`${label}: "name" must be a non-empty string`);
    } else {
      const key = name.toLowerCase();
      const firstIndex = seenNames.get(key);
      if (firstIndex !== undefined) {
        problems.push(`${named}: duplicate name (also used by rule #${firstIndex + 1})`);
      } else {
        seenNames.set(key, index);
      }
    }

    const query = typeof raw.query === 'string' ? raw.query.trim() : '';
    if (!query) {
      problems.push(`${named}: "query" must be a non-empty string`);
    }

    if (!RULE_ACTIONS.includes(raw.action as RuleAction)) {
      problems.push(`${named}: "action" must be one of ${RULE_ACTIONS.map((a) => `"${a}"`).join(', ')}`);
    }

    if (raw.description !== undefined && typeof raw.description !== 'string') {
      problems.push(`${named}: "description" must be a string`);
    }

    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
      problems.push(`${named}: "enabled" must be true or false`);
    }

    const rule: CleanupRule = {
      name,
      query,
      action: raw.action as RuleAction,
      enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    };
    if (typeof raw.description === 'string' && raw.description.trim()) {
      rule.description = raw.description.trim();
    }
    rules.push(rule);
  });

  if (problems.length > 0) {
    throw new RulesValidationError(source, problems);
  }
  return rules;
}

export function parseRulesFile(raw: string, source: string): CleanupRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new RulesValidationError(source, [`not valid JSON (${(err as Error).message})`]);
  }

  if (!isPlainObject(parsed)) {
    throw new RulesValidationError(source, ['expected an object like { "version": 1, "rules": [...] }']);
  }

  const problems: string[] = [];
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_FILE_KEYS.has(key)) problems.push(`unknown top-level field "${key}"`);
  }
  if (parsed.version !== RULES_FILE_VERSION) {
    problems.push(`"version" must be ${RULES_FILE_VERSION}`);
  }
  if (problems.length > 0) {
    throw new RulesValidationError(source, problems);
  }

  return validateRules(parsed.rules, source);
}

export function serializeRules(rules: readonly CleanupRule[]): string {
  const file: RulesFile = { version: RULES_FILE_VERSION, rules: [...rules] };
  return `${JSON.stringify(file, null, 2)}\n`;
}

async function writeFileAtomic(filePath: string, contents: string): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tmpPath, contents, 'utf8');
  try {
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true });
    throw err;
  }
}

/** Validates and writes rules to disk atomically. */
export async function saveRules(
  rules: readonly CleanupRule[],
  filePath: string = DEFAULT_RULES_PATH
): Promise<CleanupRule[]> {
  const normalized = validateRules(rules, filePath);
  await writeFileAtomic(filePath, serializeRules(normalized));
  return normalized;
}

export interface LoadRulesResult {
  rules: CleanupRule[];
  /** True when the file did not exist and was created from the seed rules. */
  created: boolean;
  filePath: string;
}

/**
 * Loads rules from `rules.json`, creating it from the default rules if it doesn't exist yet.
 */
export async function loadRules(
  filePath: string = DEFAULT_RULES_PATH,
  seed: readonly CleanupRule[] = DEFAULT_RULES
): Promise<LoadRulesResult> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const rules = await saveRules(seed, filePath);
    return { rules, created: true, filePath };
  }

  return { rules: parseRulesFile(raw, filePath), created: false, filePath };
}
