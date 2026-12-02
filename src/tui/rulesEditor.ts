import { RulesValidationError, validateRules } from '../core/rulesStore.js';
import type { CleanupRule, RuleAction, ThreadPreview } from '../types.js';

/** Editable copy of a rule (all fields present, as typed). */
export interface RuleDraft {
  name: string;
  query: string;
  action: RuleAction;
  enabled: boolean;
  description: string;
}

export type FieldKind = 'text' | 'toggle' | 'button';

export interface FieldDef {
  key: 'name' | 'query' | 'action' | 'enabled' | 'description' | 'test' | 'save' | 'cancel';
  label: string;
  kind: FieldKind;
}

export const EDITOR_FIELDS: readonly FieldDef[] = [
  { key: 'name', label: 'Name', kind: 'text' },
  { key: 'query', label: 'Gmail query', kind: 'text' },
  { key: 'action', label: 'Action', kind: 'toggle' },
  { key: 'enabled', label: 'Enabled', kind: 'toggle' },
  { key: 'description', label: 'Description', kind: 'text' },
  { key: 'test', label: 'Test query', kind: 'button' },
  { key: 'save', label: 'Save', kind: 'button' },
  { key: 'cancel', label: 'Cancel', kind: 'button' },
];

export interface QueryTestResult {
  status: 'running' | 'done' | 'error';
  /** The query that was tested (so the UI can flag when the draft has changed since). */
  query: string;
  threads?: number;
  messages?: number;
  previews?: ThreadPreview[];
  error?: string;
}

export interface EditorState {
  /** Index of the rule being edited, or null for a new rule. */
  index: number | null;
  original: RuleDraft;
  draft: RuleDraft;
  field: number;
  problems: string[];
  test?: QueryTestResult;
  /** Incremented when the user asks to test the query; the App runs the search when it changes. */
  testRequest: number;
  confirmDiscard: boolean;
}

/** The subset of Ink's key info the editor reducer needs. */
export interface EditorKey {
  return?: boolean;
  escape?: boolean;
  backspace?: boolean;
  delete?: boolean;
  tab?: boolean;
  shift?: boolean;
  ctrl?: boolean;
  meta?: boolean;
  upArrow?: boolean;
  downArrow?: boolean;
  leftArrow?: boolean;
  rightArrow?: boolean;
}

export interface RulesScreenState {
  cursor: number;
  confirmDelete: boolean;
}

export function toDraft(rule?: CleanupRule): RuleDraft {
  return {
    name: rule?.name ?? '',
    query: rule?.query ?? '',
    action: rule?.action ?? 'archive',
    enabled: rule?.enabled !== false,
    description: rule?.description ?? '',
  };
}

export function fromDraft(draft: RuleDraft): CleanupRule {
  const rule: CleanupRule = {
    name: draft.name,
    query: draft.query,
    action: draft.action,
    enabled: draft.enabled,
  };
  if (draft.description.trim()) rule.description = draft.description;
  return rule;
}

export function isDirty(editor: EditorState): boolean {
  const { original, draft } = editor;
  return (Object.keys(draft) as Array<keyof RuleDraft>).some((k) => draft[k] !== original[k]);
}

/** Suggests a unique name like "new-rule", "new-rule-2", … */
export function uniqueRuleName(rules: readonly CleanupRule[], base = 'new-rule'): string {
  const taken = new Set(rules.map((r) => r.name.toLowerCase()));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) {
    if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }
}

export type SaveDraftResult = { ok: true; rules: CleanupRule[]; index: number } | { ok: false; problems: string[] };

/**
 * Places the draft into the rule list (replacing `index`, or appending) and validates the
 * whole list with the same rules the CLI uses when loading rules.json.
 */
export function applyDraft(rules: readonly CleanupRule[], editor: EditorState): SaveDraftResult {
  const next = [...rules];
  const rule = fromDraft(editor.draft);
  const index = editor.index ?? next.length;
  if (editor.index === null) next.push(rule);
  else next[index] = rule;

  try {
    return { ok: true, rules: validateRules(next, 'rule'), index };
  } catch (err) {
    if (err instanceof RulesValidationError) {
      // Report only problems about the edited rule (others can't be fixed from this form).
      const prefix = `rule #${index + 1}`;
      const own = err.problems.filter((p) => p.startsWith(prefix)).map((p) => p.replace(/^rule #\d+( \("[^"]*"\))?: /, ''));
      return { ok: false, problems: own.length > 0 ? own : err.problems };
    }
    throw err;
  }
}

export function moveRule(rules: readonly CleanupRule[], from: number, delta: number): CleanupRule[] | null {
  const to = from + delta;
  if (from < 0 || from >= rules.length || to < 0 || to >= rules.length) return null;
  const next = [...rules];
  const [rule] = next.splice(from, 1);
  next.splice(to, 0, rule!);
  return next;
}
