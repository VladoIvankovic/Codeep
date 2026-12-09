/**
 * Step 3.5c3a, the rows of /settings by the KIND of the provider in use (A4, A6), and what a `list` row of OpenRouter takes (A3), at the level of the key
 * handler on the real store (this worker's own config directory). The App drives the same rows with keys in App.settingsRows.test.ts; here are the cases
 * a terminal cannot type (an escape, a bell, a C1 control: the Input reads them as keys) and the exact order of the rows of every kind.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../config/index';
import type { ProviderKind } from '../../providers/index';
import { ALL_SETTING_ROWS, handleSettingsKey, settingsFor, settingValueText, type SettingItem, type SettingsState } from './Settings';

/** The rows of 3.x before the Ollama rows, and after them, by key, written out here (the module's lists are what is under test). */
const LEADING = [
  'temperature', 'maxTokens', 'reasoningEffort', 'apiTimeout', 'rateLimitApi', 'rateLimitCommands', 'autoSave', 'autoSessionTitle', 'agentMode',
  'agentConfirmation', 'telegramApproval', 'telegramInbox', 'telegramTerminalAnswers', 'telegramNoticeAfter', 'telegramChatId', 'agentConfirmDeleteFile',
  'agentConfirmExecuteCommand', 'agentConfirmWriteFile',
];
const TRAILING = [
  'agentApiTimeout', 'agentMaxDuration', 'agentMaxIterations', 'agentAutoVerify', 'agentAutoReview', 'agentAutoCommit', 'agentAutoCommitBranch',
  'agentMaxFixAttempts', 'agentInteractive', // 'syncKeysToCloud' went with the codeep.dev cloud (4.0, O16)
];
const OLLAMA_KEYS = ['ollamaNativeApi', 'ollamaKeepAlive', 'ollamaNumCtx'];
const OPENROUTER_LABELS = ['OpenRouter: Prefer', 'OpenRouter: Ignore', 'OpenRouter: Fallbacks', 'OpenRouter: Data Collection', 'OpenRouter: Require Parameters'];
/** The rows a machine adds after all the others (notify-send, Omarchy): decided when the module loads, the same for every kind. */
const PLATFORM = ['desktopNotifications', 'followOmarchyTheme', 'omarchyAgentsPanel', 'omarchyLiveStatus'];

const keys = (rows: readonly SettingItem[]) => rows.map((r) => r.key as string);

describe('settingsFor: which rows, in which order, for each kind (step 3.5c3a A6)', () => {
  const platform = keys(settingsFor('generic')).slice(LEADING.length + TRAILING.length);

  it('the rows a machine adds are only the desktop and Omarchy rows, at the end', () => {
    expect(platform.every((k) => PLATFORM.includes(k))).toBe(true);
  });

  it('generic: the common rows in the order of 3.x, no Ollama row and no OpenRouter row', () => {
    expect(keys(settingsFor('generic'))).toEqual([...LEADING, ...TRAILING, ...platform]);
  });

  it('google: the same rows as generic', () => {
    expect(keys(settingsFor('google'))).toEqual([...LEADING, ...TRAILING, ...platform]);
    expect(settingsFor('google').map((r) => r.label)).toEqual(settingsFor('generic').map((r) => r.label));
  });

  it('ollama: the three Ollama rows where they were in 3.x', () => {
    expect(keys(settingsFor('ollama'))).toEqual([...LEADING, ...OLLAMA_KEYS, ...TRAILING, ...platform]);
  });

  it('openrouter: the five OpenRouter rows where the Ollama rows were, all on the one key openrouterPreferences', () => {
    const rows = settingsFor('openrouter');
    expect(keys(rows)).toEqual([...LEADING, ...OPENROUTER_LABELS.map(() => 'openrouterPreferences'), ...TRAILING, ...platform]);
    expect(rows.slice(LEADING.length, LEADING.length + 5).map((r) => r.label)).toEqual(OPENROUTER_LABELS);
    expect(rows.slice(LEADING.length, LEADING.length + 5).map((r) => r.type)).toEqual(['list', 'list', 'select', 'select', 'select']);
  });

  it('ALL_SETTING_ROWS holds every row of every kind once', () => {
    const all = ALL_SETTING_ROWS;
    expect(new Set(all).size).toBe(all.length);
    for (const kind of ['generic', 'google', 'openrouter', 'ollama'] as ProviderKind[]) {
      for (const row of settingsFor(kind)) expect(all, `${kind} ${row.label}`).toContain(row);
    }
    expect(all.length).toBe(LEADING.length + TRAILING.length + OLLAMA_KEYS.length + OPENROUTER_LABELS.length + platform.length);
  });

  it('a new list every time: changing one does not change the next', () => {
    const first = settingsFor('generic') as SettingItem[];
    first.length = 0;
    expect(settingsFor('generic').length).toBe(LEADING.length + TRAILING.length + platform.length);
  });
});

describe('a list row of OpenRouter at the key handler (step 3.5c3a A3)', () => {
  const ROWS = settingsFor('openrouter');
  const PREFER = ROWS.findIndex((r) => r.label === 'OpenRouter: Prefer');
  const IGNORE = ROWS.findIndex((r) => r.label === 'OpenRouter: Ignore');
  const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void };
  let saved: unknown;
  beforeEach(() => { saved = store.get('openrouterPreferences'); store.delete('openrouterPreferences'); });
  afterEach(() => { if (saved === undefined) store.delete('openrouterPreferences'); else store.set('openrouterPreferences', saved); });

  const editing = (editValue: string, selectedIndex = PREFER): SettingsState => ({ rows: ROWS, selectedIndex, editing: true, editValue });
  const HIDDEN = 'OpenRouter: Prefer: a name holds a hidden character. Nothing was saved.';

  it.each([
    ['an escape', 'ok, a\x1b[31mb'],
    ['a bell', 'ok, a\x07b'],
    ['a C1 control', 'ok, a\u009bb'],
    ['a direction override', 'ok, a\u202eb'],
    ['a word joiner', 'ok, a\u2060b'],
    ['a zero-width joiner', 'ok, a\u200db'],
    ['a Hangul filler', 'ok, a\u3164b'],
    ['a Braille blank', 'ok, a\u2800b'],
    ['a variation selector', 'ok, a\ufe0fb'],
  ])('a name with %s is refused: the sentence, the editor stays open with the text, nothing is written', (_what, typed) => {
    store.set('openrouterPreferences', { order: ['before'] });
    const r = handleSettingsKey('enter', false, editing(typed));
    expect(r.warn).toBe(HIDDEN);
    expect(r.notify).toBeUndefined();
    expect(r.close).toBe(false);
    expect(r.newState.editing).toBe(true);
    expect(r.newState.editValue).toBe(typed);
    expect(store.get('openrouterPreferences')).toEqual({ order: ['before'] });
  });

  it('a name with a space inside, and a name with letters of any script, are names', () => {
    const r = handleSettingsKey('enter', false, editing('Google AI Studio, Cafe\u00e9, \u0417\u0435\u043c\u043b\u044f'));
    expect(r.warn).toBeUndefined();
    expect(store.get('openrouterPreferences')).toEqual({ order: ['Google AI Studio', 'Cafe\u00e9', '\u0417\u0435\u043c\u043b\u044f'] });
    expect(r.notify).toBe('OpenRouter: Prefer: Google AI Studio, Cafe\u00e9, \u0417\u0435\u043c\u043b\u044f');
  });

  it('a length is counted in characters, not in UTF-16 units: 40 emoji are one name of 40, 65 are refused', () => {
    const face = String.fromCodePoint(0x1f600);
    expect(handleSettingsKey('enter', false, editing(face.repeat(40))).warn).toBeUndefined();
    expect(store.get('openrouterPreferences')).toEqual({ order: [face.repeat(40)] });
    expect(handleSettingsKey('enter', false, editing(face.repeat(64))).warn).toBeUndefined();
    expect(handleSettingsKey('enter', false, editing(face.repeat(65))).warn).toBe('OpenRouter: Prefer: a name is at most 64 characters. Nothing was saved.');
    expect(store.get('openrouterPreferences')).toEqual({ order: [face.repeat(64)] });
  });

  it('the limit of 20 names counts the names that are written: 21 entries with one repeat are 20 names', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `n${i}`);
    const r = handleSettingsKey('enter', false, editing([...twenty, 'n0'].join(',')));
    expect(r.warn).toBeUndefined();
    expect(store.get('openrouterPreferences')).toEqual({ order: twenty });
    const refused = handleSettingsKey('enter', false, editing([...twenty, 'n20'].join(',')));
    expect(refused.warn).toBe('OpenRouter: Prefer: at most 20 names, not 21. Nothing was saved.');
  });

  it('a name at the ends of a comma keeps its inside: trimmed, empty ones dropped, the first of a repeat kept, case counts', () => {
    handleSettingsKey('enter', false, editing(' z ,, y,z ,Z,  , y '));
    expect(store.get('openrouterPreferences')).toEqual({ order: ['z', 'y', 'Z'] });
  });

  it('only commas and spaces is an empty field: the field goes', () => {
    store.set('openrouterPreferences', { order: ['A'], ignore: ['B'] });
    const r = handleSettingsKey('enter', false, editing(' , ,, '));
    expect(r.notify).toBe('OpenRouter: Prefer: OpenRouter decides');
    expect(r.newState.editing).toBe(false);
    expect(store.get('openrouterPreferences')).toEqual({ ignore: ['B'] });
  });

  // Re-pinned in step 3.5c4b: the row's text is safe and NOT cut here (B6: the App cuts it to the room on its line; it was cut at 60), and Enter with the field
  // as it opened writes nothing (B3, named difference (d): it wrote the cleaned names); a change to the field writes them.
  it('the editor opens with the stored names without hidden characters, not cut; the row\'s text shows them safely, whole; Enter with no change writes nothing', () => {
    const long = 'x'.repeat(64);
    store.set('openrouterPreferences', { ignore: ['a\u200bb', 'c\x1bd', long] });
    const open = handleSettingsKey('enter', false, { rows: ROWS, selectedIndex: IGNORE, editing: false, editValue: '' });
    expect(open.newState.editing).toBe(true);
    expect(open.newState.editValue).toBe(`ab, cd, ${long}`);
    expect(open.newState.openedWith).toBe(`ab, cd, ${long}`);
    expect(settingValueText(ROWS[IGNORE])).toBe(`a?b, c?d, ${long}`);
    const same = handleSettingsKey('enter', false, open.newState);
    expect(same.newState.editing).toBe(false);
    expect(same.newState.openedWith).toBeUndefined();
    expect(same.notify).toBeUndefined();
    expect(store.get('openrouterPreferences')).toEqual({ ignore: ['a\u{200b}b', 'c\x1bd', long] });
    // a change: the names are written without the hidden characters
    handleSettingsKey('enter', false, { ...open.newState, editValue: `${open.newState.editValue},` });
    expect(store.get('openrouterPreferences')).toEqual({ ignore: ['ab', 'cd', long] });
  });

  it('typing goes into a list field one character at a time, and Backspace takes one off', () => {
    let state = editing('');
    for (const ch of ['A', ',', ' ', 'b']) state = handleSettingsKey(ch, false, state).newState;
    expect(state.editValue).toBe('A, b');
    state = handleSettingsKey('backspace', false, state).newState;
    expect(state.editValue).toBe('A, ');
  });

  it('Left and Right do nothing on a list row', () => {
    store.set('openrouterPreferences', { order: ['A'] });
    for (const key of ['left', 'right']) {
      const r = handleSettingsKey(key, false, { rows: ROWS, selectedIndex: PREFER, editing: false, editValue: '' });
      expect(r.newState.editing).toBe(false);
    }
    expect(store.get('openrouterPreferences')).toEqual({ order: ['A'] });
  });

  it('a paste goes into the field whole; a line break or a tab between names separates them, as a comma does (review C-2)', () => {
    for (const [pasted, names] of [
      ['A,\nB', ['xA', 'B']],
      ['A\nB', ['xA', 'B']],
      ['A\r\nB', ['xA', 'B']],
      ['A\tB', ['xA', 'B']],
      ['A\n\n\tB\n', ['xA', 'B']],
      ['A B', ['xA B']],
    ] as const) {
      store.delete('openrouterPreferences');
      const r = handleSettingsKey(pasted, false, editing('x'), true);
      expect(r.newState.editing, JSON.stringify(pasted)).toBe(true);
      const saved = handleSettingsKey('enter', false, r.newState);
      expect(saved.warn, JSON.stringify(pasted)).toBeUndefined();
      expect(store.get('openrouterPreferences'), JSON.stringify(pasted)).toEqual({ order: names });
    }
  });

  it('a text row still drops the line breaks and tabs of a paste (only a list row takes them as separators)', () => {
    const text = settingsFor('ollama');
    const keepAlive = text.findIndex((r) => r.key === 'ollamaKeepAlive');
    const r = handleSettingsKey('3\n0\tm', false, { rows: text, selectedIndex: keepAlive, editing: true, editValue: '' }, true);
    expect(r.newState.editValue).toBe('30m');
  });
});
