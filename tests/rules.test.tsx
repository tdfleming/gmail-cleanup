import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { cleanup, render } from 'ink-testing-library';
import { validateRules } from '../src/core/rulesStore.js';
import type { GmailClient } from '../src/gmail.js';
import { App } from '../src/tui/App.js';
import {
  applyDraft,
  isDirty,
  moveRule,
  toDraft,
  uniqueRuleName,
  type EditorState,
} from '../src/tui/rulesEditor.js';
import type { TuiServices } from '../src/tui/services.js';
import { initialState, reducer, selectedRules, type TuiState } from '../src/tui/state.js';
import type { CleanupRule } from '../src/types.js';

afterEach(() => cleanup());

const ESC = '\u001B';
const ENTER = '\r';
const TAB = '\t';
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const SHIFT_DOWN = '\u001B[1;2B';
const CTRL_T = '\u0014';
const CTRL_U = '\u0015';

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 40));

const RULES: CleanupRule[] = [
  { name: 'promo', query: 'category:promotions -is:starred', action: 'trash', enabled: true },
  { name: 'social', query: 'category:social', action: 'trash', enabled: true },
  { name: 'old', query: 'older_than:1y', action: 'archive', enabled: true, description: 'Old stuff' },
];

function editorFor(index: number | null, draftPatch: Partial<ReturnType<typeof toDraft>> = {}): EditorState {
  const original = toDraft(index === null ? undefined : RULES[index]);
  return { index, original, draft: { ...original, ...draftPatch }, field: 0, problems: [], testRequest: 0, confirmDiscard: false };
}

describe('rulesEditor helpers', () => {
  it('applyDraft replaces or appends and normalizes', () => {
    const edited = applyDraft(RULES, editorFor(1, { query: '  category:social older_than:7d ' }));
    assert.ok(edited.ok);
    assert.equal(edited.rules[1]!.query, 'category:social older_than:7d');

    const added = applyDraft(RULES, editorFor(null, { name: 'news', query: 'unsubscribe' }));
    assert.ok(added.ok);
    assert.equal(added.index, 3);
    assert.equal(added.rules.length, 4);
  });

  it('applyDraft reports only the edited rule\'s problems, without the "rule #n" prefix', () => {
    const result = applyDraft(RULES, editorFor(2, { name: 'PROMO', query: '' }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.problems.some((p) => /duplicate name/.test(p)), result.problems.join('; '));
      assert.ok(result.problems.some((p) => /"query" must be a non-empty string/.test(p)));
      assert.ok(result.problems.every((p) => !p.startsWith('rule #')));
    }
  });

  it('moveRule moves within bounds and refuses to move past the ends', () => {
    assert.deepEqual(moveRule(RULES, 0, 1)!.map((r) => r.name), ['social', 'promo', 'old']);
    assert.equal(moveRule(RULES, 0, -1), null);
    assert.equal(moveRule(RULES, 2, 1), null);
  });

  it('suggests unique names and tracks dirtiness', () => {
    assert.equal(uniqueRuleName(RULES), 'new-rule');
    assert.equal(uniqueRuleName([...RULES, { ...RULES[0]!, name: 'new-rule' }]), 'new-rule-2');
    assert.equal(isDirty(editorFor(0)), false);
    assert.equal(isDirty(editorFor(0, { enabled: false })), true);
  });
});

describe('rules reducer', () => {
  const home = (): TuiState => {
    let s = reducer(initialState, { type: 'rules-loaded', rules: RULES, rulesPath: 'rules.json', created: false });
    s = reducer(s, { type: 'connected', account: 'me' });
    return reducer(s, { type: 'rules-open' });
  };

  it('each edit bumps the version and keeps selection by name', () => {
    let s = home();
    s = reducer(s, { type: 'rules-cursor', delta: 1 });
    s = reducer(s, { type: 'rules-toggle-enabled' });
    assert.equal(s.rulesVersion, 1);
    assert.equal(s.allRules[1]!.enabled, false);
    s = reducer(s, { type: 'rules-move', delta: 1 });
    assert.deepEqual(s.allRules.map((r) => r.name), ['promo', 'old', 'social']);
    assert.equal(s.rulesScreen!.cursor, 2, 'cursor follows the moved rule');
    s = reducer(s, { type: 'back' });
    assert.deepEqual(selectedRules(s).map((r) => r.name), ['promo', 'old']);
  });

  it('delete requires confirmation', () => {
    let s = home();
    s = reducer(s, { type: 'rules-delete-confirm' });
    assert.equal(s.allRules.length, 3, 'no delete without a request');
    s = reducer(s, { type: 'rules-delete-request' });
    s = reducer(s, { type: 'rules-delete-cancel' });
    assert.equal(s.allRules.length, 3);
    s = reducer(s, { type: 'rules-delete-request' });
    s = reducer(s, { type: 'rules-delete-confirm' });
    assert.deepEqual(s.allRules.map((r) => r.name), ['social', 'old']);
  });

  it('editor validates before saving and asks before discarding changes', () => {
    let s = reducer(home(), { type: 'editor-open', index: 0 });
    s = reducer(s, { type: 'editor-clear' });
    for (const ch of 'old') s = reducer(s, { type: 'editor-type', text: ch });
    s = reducer(s, { type: 'editor-save' });
    assert.equal(s.phase, 'rule-edit');
    assert.match(s.editor!.problems.join(), /duplicate name/);

    s = reducer(s, { type: 'editor-cancel' });
    assert.equal(s.editor!.confirmDiscard, true);
    s = reducer(s, { type: 'editor-cancel' });
    assert.equal(s.phase, 'rules');
    assert.equal(s.allRules[0]!.name, 'promo');
    assert.equal(s.rulesVersion, 0);
  });

  it('ignores stale query-test results', () => {
    let s = reducer(home(), { type: 'editor-open', index: 0 });
    s = reducer(s, { type: 'test-start' });
    s = reducer(s, { type: 'test-result', result: { status: 'done', query: 'something else', threads: 1 } });
    assert.equal(s.editor!.test!.status, 'running');
  });
});

function setup(opts: { failSave?: boolean } = {}) {
  const saves: CleanupRule[][] = [];
  const gmail = {
    users: {
      messages: {
        list: async ({ q }: { q: string }) => ({
          data: {
            messages: q.includes('newsletter')
              ? [
                  { id: 'm1', threadId: 't1' },
                  { id: 'm2', threadId: 't1' },
                  { id: 'm3', threadId: 't2' },
                ]
              : [],
          },
        }),
        get: async ({ id }: { id: string }) => ({
          data: { payload: { headers: [{ name: 'Subject', value: `Weekly newsletter ${id}` }, { name: 'From', value: 'News <n@x.example>' }] } },
        }),
      },
    },
  } as unknown as GmailClient;
  const services: TuiServices = {
    loadRules: async () => ({ rules: RULES, created: false, filePath: 'rules.json' }),
    connect: async () => ({ gmail, account: 'me@example.com' }),
    saveRun: async () => 'x',
    listRuns: async () => ({ runs: [], invalidFiles: [] }),
    saveRules: async (rules) => {
      if (opts.failSave) throw new Error('disk full');
      const normalized = validateRules(rules);
      saves.push(normalized);
      return normalized;
    },
  };
  const app = render(<App services={services} />);
  const frame = () => app.lastFrame() ?? '';
  const openRules = async () => {
    await waitFor(() => frame().includes('rule(s) selected'), 'home');
    app.stdin.write('e');
    await waitFor(() => frame().includes('edit rules'), 'rules screen');
  };
  const type = (text: string) => {
    for (const ch of text) app.stdin.write(ch);
  };
  return { stdin: app.stdin, frame, openRules, saves, type };
}

describe('rules screens', () => {
  it('space enables/disables a rule and saves immediately', async () => {
    const { stdin, frame, openRules, saves } = setup();
    await openRules();
    stdin.write(' ');
    await waitFor(() => saves.length === 1, 'save');
    assert.equal(saves[0]![0]!.enabled, false);
    await waitFor(() => frame().includes('Saved to rules.json'), 'saved status');

    stdin.write(ESC);
    await waitFor(() => frame().includes('select rules'), 'home');
    assert.match(frame(), /2 of 2 rule\(s\) selected/);
  });

  it('rapid reorders all land, in order', async () => {
    const { stdin, openRules, saves } = setup();
    await openRules();
    const lastOrder = () => saves.at(-1)?.map((r) => r.name).join(',');
    // Back-to-back keypresses may be coalesced into one write; what matters is the final order.
    stdin.write('J');
    stdin.write(SHIFT_DOWN);
    await waitFor(() => lastOrder() === 'social,old,promo', 'both moves saved');
    stdin.write('K');
    await waitFor(() => lastOrder() === 'social,promo,old', 'third move saved');
  });

  it('d asks before deleting; any other key cancels', async () => {
    const { stdin, frame, openRules, saves } = setup();
    await openRules();
    stdin.write('d');
    await waitFor(() => frame().includes('Delete rule'), 'confirm');
    stdin.write('x');
    await waitFor(() => !frame().includes('Delete rule'), 'cancelled');
    assert.equal(saves.length, 0);

    stdin.write(DOWN);
    stdin.write('d');
    await waitFor(() => frame().includes('Delete rule'), 'confirm again');
    stdin.write('y');
    await waitFor(() => saves.length === 1, 'deleted');
    assert.deepEqual(saves[0]!.map((r) => r.name), ['promo', 'old']);
  });

  it('adds a new rule: fast typing right after "n" goes into the form, not the rules list', async () => {
    const { stdin, frame, openRules, saves, type } = setup();
    await openRules();
    stdin.write('n');
    stdin.write(CTRL_U);
    type('newsletters'); // contains "n", "e", "s", "l" — none may act as rules-list commands
    stdin.write(TAB);
    type('newsletter older_than:7d');
    await waitFor(() => frame().includes('newsletter older_than:7d'), 'query typed');
    assert.equal(saves.length, 0);

    // Action → toggle to trash
    stdin.write(DOWN);
    stdin.write(' ');
    await waitFor(() => frame().includes('Tip: trash rules usually include -is:starred'), 'trash tip');

    // Jump to Save (fields: name, query, action, enabled, description, test, save)
    stdin.write(DOWN);
    stdin.write(DOWN);
    stdin.write(DOWN);
    stdin.write(DOWN);
    await settle();
    stdin.write(ENTER);
    await waitFor(() => saves.length === 1, 'saved');
    const added = saves[0]!.at(-1)!;
    assert.deepEqual(added, { name: 'newsletters', query: 'newsletter older_than:7d', action: 'trash', enabled: true });
    await waitFor(() => frame().includes('edit rules'), 'back on rules list');
    assert.match(frame(), /newsletters/);
  });

  it('shows validation problems and does not save', async () => {
    const { stdin, frame, openRules, saves, type } = setup();
    await openRules();
    stdin.write(DOWN);
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Edit rule #2'), 'editor');
    stdin.write(CTRL_U);
    type('promo');
    for (let i = 0; i < 6; i += 1) stdin.write(DOWN); // to Save
    await settle();
    stdin.write(ENTER);
    await waitFor(() => frame().includes('duplicate name'), 'problem shown');
    assert.equal(saves.length, 0);
  });

  it('ctrl+t tests the query against Gmail', async () => {
    const { stdin, frame, openRules, type } = setup();
    await openRules();
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Edit rule #1'), 'editor');
    stdin.write(DOWN);
    stdin.write(CTRL_U);
    type('newsletter');
    stdin.write(CTRL_T);
    await waitFor(() => frame().includes('Matches 2 thread(s) (3 messages)'), 'test result');
    assert.match(frame(), /Weekly newsletter m1/);

    type(' x');
    await waitFor(() => frame().includes('query changed since this test'), 'stale marker');
  });

  it('esc with unsaved changes asks first; y discards', async () => {
    const { stdin, frame, openRules, saves, type } = setup();
    await openRules();
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Edit rule #1'), 'editor');
    type('-v2');
    await waitFor(() => frame().includes('unsaved changes'), 'dirty');
    stdin.write(ESC);
    await waitFor(() => frame().includes('Discard your changes?'), 'confirm discard');
    stdin.write('n');
    await waitFor(() => !frame().includes('Discard your changes?'), 'kept editing');
    stdin.write(ESC);
    await waitFor(() => frame().includes('Discard your changes?'), 'confirm again');
    stdin.write('y');
    await waitFor(() => frame().includes('edit rules'), 'rules list');
    assert.doesNotMatch(frame(), /promo-v2/);
    assert.equal(saves.length, 0);
  });

  it('q and ? are typed as text in the editor', async () => {
    const { stdin, frame, openRules, type } = setup();
    await openRules();
    stdin.write(ENTER);
    await waitFor(() => frame().includes('Edit rule #1'), 'editor');
    type('q?');
    await waitFor(() => frame().includes('promoq?'), 'typed');
    assert.match(frame(), /edit rule/);
  });

  it('reports save failures', async () => {
    const { stdin, frame, openRules } = setup({ failSave: true });
    await openRules();
    stdin.write(' ');
    await waitFor(() => frame().includes('Could not save rules.json: disk full'), 'error shown');
    stdin.write(UP);
  });
});
