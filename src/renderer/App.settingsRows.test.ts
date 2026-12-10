/**
 * Step 3.5c3a, the proof of the spec's "Dokaz": /settings opened as the TUI opens it (handleCommand('settings') with the App as `ctx.app`) and driven with
 * KEYS through the real App (its Input parses the bytes, the panel moves, edits and writes), on the REAL store (this worker's own config directory).
 * The providers come from setProviderSource, with ids that are NOT built in: the rows follow the KIND of the provider in use, never its name.
 * Screen and terminal input are stubbed as in App.input.test.ts and App.providerMenu.test.ts; the drawn rows are read back from the Screen's own buffer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleCommand, type AppCommandContext } from './commands';
import { config } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';
import { settingsFor, type SettingItem } from './components/Settings';
import { palette, resetPalette, setPalette } from './palette';

type Cell = { char: string; style: string };
type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown>;
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
  settingsState: { rows: readonly SettingItem[]; selectedIndex: number; editing: boolean; editValue: string };
  settingsOpen: boolean;
  renderInlineSettings: (y: number, w: number, h: number) => void;
};

const provider = (id: string, kind: string): ProviderConfig => ({
  id, name: `Name of ${id}`, kind, envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`,
} as unknown as ProviderConfig);
const LIST = [provider('router-x', 'openrouter'), provider('plain-x', 'generic'), provider('llama-x', 'ollama'), provider('gem-x', 'google')];

const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void; store: unknown };
const KEYS = ['provider', 'protocol', 'model', 'openrouterPreferences'] as const;
let saved: Array<readonly [string, unknown]> = [];
let running: App | null = null;

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const ENTER = '\r';
const ESC = '\x1b';
const BACKSPACE = '\x7f';

const SENTENCE = (label: string, what: string) => `${label}: ${what}`;
const TOO_MANY = (n: number) => `OpenRouter: Prefer: at most 20 names, not ${n}. Nothing was saved.`;
const TOO_LONG = 'OpenRouter: Prefer: a name is at most 64 characters. Nothing was saved.';
const HIDDEN = 'OpenRouter: Prefer: a name holds a hidden character. Nothing was saved.';

beforeEach(() => {
  saved = KEYS.map((k) => [k, store.get(k)] as const);
  setProviderSource({ get: (id) => LIST.find((p) => p.id === id) ?? null, ids: () => LIST.map((p) => p.id) });
  store.delete('openrouterPreferences');
});

afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.restoreAllMocks();
  resetProviderSource();
  for (const [k, v] of saved) {
    if (v === undefined) store.delete(k); else store.set(k, v);
  }
});

/**
 * The App as the TUI runs it, the provider `id` in use, and /settings opened through the dispatcher. With `real`, notifyWarn is not stubbed (the toast is
 * drawn by the App itself) and the App runs with --yolo, whose badge leaves the toast the least room.
 */
async function openSettings(id: string, protocol = 'openai', beforeOpen: () => void = () => {}, real = false) {
  config.set('provider', id);
  config.set('protocol', protocol);
  const app = new App({
    onSubmit: vi.fn(async () => {}), onCommand: vi.fn(), onExit: vi.fn(),
    getStatus: () => ({ version: '4.0.0', provider: 'X', model: 'm', agentMode: 'off', projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
    yolo: () => real,
  });
  const internals = app as unknown as Internals;
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
  for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
  app.start();
  running = app;
  const notices: string[] = [];
  const warnings: string[] = [];
  vi.spyOn(app, 'notify').mockImplementation((m: string) => { notices.push(m); });
  if (!real) vi.spyOn(app, 'notifyWarn').mockImplementation((m: string) => { warnings.push(m); });
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  beforeOpen();
  await handleCommand('settings', [], ctx);
  expect(internals.settingsOpen).toBe(true);
  const send = (chunk: string) => internals.input.feed(chunk);
  const labels = () => internals.settingsState.rows.map((r) => r.label);
  /** Moves the selection to the row with this label, with Up and Down: at most one key per row, so a Down or Up that moves nothing fails here (review F-2). */
  const goTo = (label: string) => {
    const target = labels().indexOf(label);
    expect(target, label).toBeGreaterThanOrEqual(0);
    for (let step = 0; step <= labels().length && internals.settingsState.selectedIndex !== target; step++) {
      send(internals.settingsState.selectedIndex < target ? DOWN : UP);
    }
    expect(internals.settingsState.rows[internals.settingsState.selectedIndex].label).toBe(label);
  };
  /** The text of the panel's lines as drawn into a 120 x 40 buffer (the window of 16 lines the App gives the panel). */
  const drawn = (): string[] => {
    const screen = internals.screen;
    Object.assign(screen, { width: 120, height: 40 });
    const cells = screen as unknown as { buffer: Cell[][] };
    cells.buffer = (screen.createEmptyBuffer as () => Cell[][]).call(screen);
    internals.renderInlineSettings(0, 120, 16);
    return cells.buffer.slice(0, 16).map((row) => row.map((c) => c.char).join('').trimEnd());
  };
  return { app, internals, send, notices, warnings, labels, goTo, drawn };
}

const prefs = () => store.get('openrouterPreferences');

describe('/settings for a provider of kind openrouter (step 3.5c3a A3, A6)', () => {
  it('shows the five OpenRouter rows where the Ollama rows were, and no Ollama row', async () => {
    const { labels, internals } = await openSettings('router-x');
    expect(labels()).toEqual(settingsFor('openrouter').map((r) => r.label));
    const at = labels().indexOf('OpenRouter: Prefer');
    expect(labels().slice(at, at + 5)).toEqual(['OpenRouter: Prefer', 'OpenRouter: Ignore', 'OpenRouter: Fallbacks', 'OpenRouter: Data Collection', 'OpenRouter: Require Parameters']);
    expect(labels()[at - 1]).toBe('Confirm: write_file / edit_file');
    expect(labels()[at + 5]).toBe('Agent API Timeout (ms)');
    expect(internals.settingsState.rows.some((r) => r.key === 'ollamaNativeApi' || r.key === 'ollamaKeepAlive' || r.key === 'ollamaNumCtx')).toBe(false);
  });

  it('each of the five rows writes its own field: Prefer order, Ignore ignore, Fallbacks, Data Collection and Require Parameters', async () => {
    const { send, goTo, notices } = await openSettings('router-x');
    goTo('OpenRouter: Prefer');
    send(ENTER);
    send('DeepInfra, Together\r');
    expect(prefs()).toEqual({ order: ['DeepInfra', 'Together'] });
    goTo('OpenRouter: Ignore');
    send(ENTER);
    send('OpenAI\r');
    expect(prefs()).toEqual({ order: ['DeepInfra', 'Together'], ignore: ['OpenAI'] });
    goTo('OpenRouter: Fallbacks');
    send(RIGHT);
    expect(prefs()).toEqual({ order: ['DeepInfra', 'Together'], ignore: ['OpenAI'], allow_fallbacks: true });
    goTo('OpenRouter: Data Collection');
    send(RIGHT);
    send(RIGHT);
    expect(prefs()).toEqual({ order: ['DeepInfra', 'Together'], ignore: ['OpenAI'], allow_fallbacks: true, data_collection: 'deny' });
    goTo('OpenRouter: Require Parameters');
    send(RIGHT);
    send(RIGHT);
    expect(prefs()).toEqual({ order: ['DeepInfra', 'Together'], ignore: ['OpenAI'], allow_fallbacks: true, data_collection: 'deny', require_parameters: false });
    expect(notices).toEqual([SENTENCE('OpenRouter: Prefer', 'DeepInfra, Together'), SENTENCE('OpenRouter: Ignore', 'OpenAI')]);
  });

  it('Prefer: "b, a, b, ," is written as [b, a]; "A, a" stays two names; the editor opens with the names', async () => {
    const { send, goTo, internals, notices, drawn } = await openSettings('router-x');
    goTo('OpenRouter: Prefer');
    expect(drawn().find((l) => l.includes('OpenRouter: Prefer: '))).toContain('OpenRouter: Prefer: OpenRouter decides  (Enter edit, empty clears)');
    send(ENTER);
    expect(internals.settingsState.editing).toBe(true);
    expect(internals.settingsState.editValue).toBe('');
    send('b, a, b, ,\r');
    expect(prefs()).toEqual({ order: ['b', 'a'] });
    expect(internals.settingsState.editing).toBe(false);
    expect(notices).toEqual(['OpenRouter: Prefer: b, a']);
    send(ENTER);
    expect(internals.settingsState.editValue).toBe('b, a');
    for (let i = 0; i < 4; i++) send(BACKSPACE);
    expect(internals.settingsState.editValue).toBe('');
    send('A, a\r');
    expect(prefs()).toEqual({ order: ['A', 'a'] });
  });

  // Re-pinned in step 3.5c4b B3 (named difference (e)): an invisible character can no longer be pasted into the field (it is left out), so the two cases
  // that pasted one are now "the paste comes in without it, nothing is refused or written"; the refusal of a hidden character itself is drawn in the
  // refusal test below from a field that holds one.
  it('the limits: 20 names and a name of 64 characters are taken; 21 names and 65 characters are refused, the editor stays open with the text, and nothing is written; an invisible character never enters the field', async () => {
    const { send, goTo, internals, warnings } = await openSettings('router-x');
    const twenty = Array.from({ length: 20 }, (_, i) => `p${i + 1}`);
    goTo('OpenRouter: Prefer');
    send(ENTER);
    send(`${twenty.join(', ')}\r`);
    expect(prefs()).toEqual({ order: twenty });
    expect(warnings).toEqual([]);

    const cases: Array<[string, string]> = [
      [[...twenty, 'p21'].join(', '), TOO_MANY(21)],
      [`ok, ${'a'.repeat(65)}`, TOO_LONG],
    ];
    for (const [typed, sentence] of cases) {
      send(ENTER);
      for (let i = internals.settingsState.editValue.length; i > 0; i--) send(BACKSPACE);
      send(`${typed}\r`);
      expect(warnings.at(-1), typed.slice(0, 20)).toBe(sentence);
      expect(internals.settingsState.editing).toBe(true);
      expect(internals.settingsState.editValue).toBe(typed);
      expect(prefs()).toEqual({ order: twenty });
      send(ESC);
      expect(internals.settingsState.editing).toBe(false);
    }
    expect(warnings).toHaveLength(2);
    for (const [typed, kept] of [['ok, zero\u{200b}width', 'ok, zerowidth'], ['ok, soft\u{ad}hyphen', 'ok, softhyphen']]) {
      send(ENTER);
      for (let i = internals.settingsState.editValue.length; i > 0; i--) send(BACKSPACE);
      send(typed);
      expect(internals.settingsState.editValue, kept).toBe(kept);
      expect(prefs()).toEqual({ order: twenty });
      send(ESC);
    }
    expect(warnings).toHaveLength(2);

    const sixtyFour = 'b'.repeat(64);
    send(ENTER);
    for (let i = internals.settingsState.editValue.length; i > 0; i--) send(BACKSPACE);
    send(`ok, ${sixtyFour}\r`);
    expect(prefs()).toEqual({ order: ['ok', sixtyFour] });
    // the two refusals above, nothing since (it was 4 with the two pasted invisible characters, step 3.5c4b B3)
    expect(warnings).toHaveLength(2);
  });

  it('an empty field + Enter removes the field ("OpenRouter decides"); when nothing is left, the key is gone', async () => {
    const { send, goTo, internals, notices } = await openSettings('router-x');
    store.set('openrouterPreferences', { order: ['A'], ignore: ['B'] });
    goTo('OpenRouter: Prefer');
    send(ENTER);
    for (let i = internals.settingsState.editValue.length; i > 0; i--) send(BACKSPACE);
    send(ENTER);
    expect(prefs()).toEqual({ ignore: ['B'] });
    expect(notices.at(-1)).toBe('OpenRouter: Prefer: OpenRouter decides');
    goTo('OpenRouter: Ignore');
    send(ENTER);
    send(BACKSPACE);
    expect(internals.settingsState.editValue).toBe('');
    send(ENTER);
    expect(notices.at(-1)).toBe('OpenRouter: Ignore: OpenRouter decides');
    expect(prefs()).toBeUndefined();
    expect(Object.keys(store.store as object)).not.toContain('openrouterPreferences');
  });

  it('the three choices go round all three states with Right and Left; at OpenRouter decides the field is absent', async () => {
    const { send, goTo, drawn } = await openSettings('router-x');
    const rows: Array<[string, string, [unknown, string], [unknown, string]]> = [
      ['OpenRouter: Fallbacks', 'allow_fallbacks', [true, 'Allowed'], [false, 'Disabled']],
      ['OpenRouter: Data Collection', 'data_collection', ['allow', 'Allow'], ['deny', 'Deny']],
      ['OpenRouter: Require Parameters', 'require_parameters', [true, 'On'], [false, 'Off']],
    ];
    const shown = (label: string) => drawn().find((line) => line.includes(`${label}: `)) ?? '';
    for (const [label, field, first, second] of rows) {
      goTo(label);
      expect(prefs()).toBeUndefined();
      expect(shown(label)).toContain(`${label}: OpenRouter decides`);
      send(RIGHT);
      expect(prefs()).toEqual({ [field]: first[0] });
      expect(shown(label)).toContain(`${label}: ${first[1]}`);
      send(RIGHT);
      expect(prefs()).toEqual({ [field]: second[0] });
      expect(shown(label)).toContain(`${label}: ${second[1]}`);
      send(RIGHT);
      expect(prefs()).toBeUndefined();
      send(LEFT);
      expect(prefs()).toEqual({ [field]: second[0] });
      send(LEFT);
      expect(prefs()).toEqual({ [field]: first[0] });
      send(LEFT);
      expect(prefs()).toBeUndefined();
    }
  });

  it('Enter on a choice moves on and says to what', async () => {
    const { send, goTo, notices } = await openSettings('router-x');
    goTo('OpenRouter: Data Collection');
    send(ENTER);
    send(ENTER);
    send(ENTER);
    expect(notices).toEqual(['OpenRouter: Data Collection: Allow', 'OpenRouter: Data Collection: Deny', 'OpenRouter: Data Collection: OpenRouter decides']);
    expect(prefs()).toBeUndefined();
  });

  it('a key and an invalid field written by hand are dropped by the first write', async () => {
    const { send, goTo } = await openSettings('router-x');
    store.set('openrouterPreferences', { foo: 'bar', data_collection: 'maybe', allow_fallbacks: 'yes', ignore: ['K'] });
    goTo('OpenRouter: Fallbacks');
    send(RIGHT);
    expect(prefs()).toEqual({ ignore: ['K'], allow_fallbacks: true });
  });

  it('a whole value written by hand that is no object: the choice cycles on from OpenRouter decides, as the row shows', async () => {
    const { send, goTo, drawn } = await openSettings('router-x');
    store.set('openrouterPreferences', true);
    goTo('OpenRouter: Fallbacks');
    expect(drawn().find((l) => l.includes('OpenRouter: Fallbacks: '))).toContain('OpenRouter: Fallbacks: OpenRouter decides');
    send(RIGHT);
    expect(prefs()).toEqual({ allow_fallbacks: true });
  });

  it('a name with an escape, written into the configuration by hand, is drawn safely, and the editor opens without it', async () => {
    const { send, goTo, drawn, internals } = await openSettings('router-x');
    store.set('openrouterPreferences', { order: ['Bad\x1b[31mRed', 'Ok\x07'] });
    goTo('OpenRouter: Prefer');
    const line = drawn().find((l) => l.includes('OpenRouter: Prefer: ')) ?? '';
    expect(line).toContain('OpenRouter: Prefer: Bad?[31mRed, Ok?');
    expect(drawn().join('\n')).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f]/);
    send(ENTER);
    expect(internals.settingsState.editValue).toBe('Bad[31mRed, Ok');
    // re-pinned in step 3.5c4b B3 (named difference (d)): Enter with the field as it opened writes nothing (it wrote the cleaned names); a change writes them
    send(ENTER);
    expect(internals.settingsState.editing).toBe(false);
    expect(prefs()).toEqual({ order: ['Bad\x1b[31mRed', 'Ok\x07'] });
    send(ENTER);
    send(',');
    send(ENTER);
    expect(prefs()).toEqual({ order: ['Bad[31mRed', 'Ok'] });
  });

  // Re-pinned in step 3.5c4b B6 (review C-4 of 3.5c3a): the row is cut to the room it has on its line, not at a fixed 60. At 120 columns the value starts at
  // 4 + 18 + 2 = 24, and beside the hint (two spaces and 26 cells) it has 68 cells: 65 characters and "...".
  it('the list row shows its names cut to the room on its line, with "..." before the hint', async () => {
    const { goTo, drawn } = await openSettings('router-x');
    const names = Array.from({ length: 10 }, (_, i) => `provider-${i}`);
    store.set('openrouterPreferences', { ignore: names });
    goTo('OpenRouter: Ignore');
    const line = drawn().find((l) => l.includes('OpenRouter: Ignore: ')) ?? '';
    const shown = line.slice(line.indexOf('OpenRouter: Ignore: ') + 'OpenRouter: Ignore: '.length).split('  (')[0];
    expect(shown).toBe(`${names.join(', ').slice(0, 65)}...`);
    expect(line.endsWith('...  (Enter edit, empty clears)')).toBe(true);
    expect(line).toHaveLength(120);
  });
});

describe('a refusal on the status bar (step 3.5c3a review G-1, C-1)', () => {
  /** The status bar as the App draws it at `width` columns, read back from the Screen's buffer: its text and the style of each cell. */
  const statusBar = (internals: Internals, width: number) => {
    const screen = internals.screen;
    Object.assign(screen, { width, height: 40 });
    const cells = screen as unknown as { buffer: Cell[][] };
    cells.buffer = (screen.createEmptyBuffer as () => Cell[][]).call(screen);
    (internals as unknown as { renderStatusBar: (y: number, w: number, s: boolean) => void }).renderStatusBar(0, width, false);
    return { text: cells.buffer[0].map((c) => c.char).join('').trimEnd(), styles: cells.buffer[0].map((c) => c.style) };
  };

  // Distinguish the two independently themeable roles that default to amber.
  beforeEach(() => { setPalette({ warningToast: [255, 135, 0] }); });
  afterEach(() => { resetPalette(); });

  it('each refusal is drawn whole at 80 columns behind the --yolo badge, in the amber attention role, not the toast role', async () => {
    const { app, send, goTo, internals } = await openSettings('router-x', 'openai', () => {}, true);
    expect(palette.warning).not.toBe(palette.warningToast);
    const twenty = Array.from({ length: 20 }, (_, i) => `p${i + 1}`);
    const thousand = Array.from({ length: 1000 }, (_, i) => `n${i}`);
    goTo('OpenRouter: Prefer');
    const cases: Array<[string, string]> = [
      [[...twenty, 'p21'].join(', '), TOO_MANY(21)],
      [thousand.join(','), TOO_MANY(1000)],
      [`ok, ${'a'.repeat(65)}`, TOO_LONG],
      ['ok, zero\u{200b}width', HIDDEN],
    ];
    for (const [typed, sentence] of cases) {
      if (sentence === HIDDEN) {
        // step 3.5c4b B3: a hidden character can no longer be typed or pasted in, so the field that holds one is set as it stands (the refusal stays for it)
        internals.settingsState = { ...internals.settingsState, editing: true, editValue: typed };
        send('\r');
      } else {
        send(ENTER);
        send(`${typed}\r`);
      }
      expect((app as unknown as { notification: string }).notification, typed.slice(0, 20)).toBe(sentence);
      const bar = statusBar(internals, 80);
      // the badge, then a space, then the whole sentence: nothing was cut
      expect(bar.text, typed.slice(0, 20)).toBe(` YOLO  ${sentence}`);
      expect(bar.styles[7]).toBe(palette.warning);
      expect(bar.styles[6 + sentence.length]).toBe(palette.warning);
      send(ESC);
    }
    expect(prefs()).toBeUndefined();
  });

  it('the role is read when the bar is drawn, and a warning toast after a refusal takes its own role again', async () => {
    const { app, send, goTo, internals } = await openSettings('router-x', 'openai', () => {}, true);
    goTo('OpenRouter: Prefer');
    send(ENTER);
    // a refusal that typing can reach (step 3.5c4b B3: a hidden character no longer enters the field, so it is the 65-character name now)
    send(`ok, ${'a'.repeat(65)}\r`);
    expect((app as unknown as { notification: string }).notification).toBe(TOO_LONG);
    try {
      setPalette({ warning: [1, 2, 3] });
      expect(statusBar(internals, 80).styles[7]).toBe('\x1b[38;2;1;2;3m');
    } finally {
      resetPalette();
    }
    expect(statusBar(internals, 80).styles[7]).toBe(palette.warning);
    app.notifyWarn('Rate limited, retrying in 4s');
    const bar = statusBar(internals, 80);
    expect(bar.text).toBe(' YOLO  Rate limited, retrying in 4s');
    expect(bar.styles[7]).toBe(palette.warningToast);
  });
});

describe('names pasted one per line (step 3.5c3a review C-2)', () => {
  it('a bracketed paste of names on separate lines, or with tabs, writes them as separate names', async () => {
    const { send, goTo, internals, notices } = await openSettings('router-x');
    goTo('OpenRouter: Prefer');
    send(ENTER);
    send('\x1b[200~openai\nanthropic\x1b[201~');
    send(ENTER);
    expect(prefs()).toEqual({ order: ['openai', 'anthropic'] });
    expect(notices.at(-1)).toBe('OpenRouter: Prefer: openai, anthropic');
    goTo('OpenRouter: Ignore');
    send(ENTER);
    send('\x1b[200~deepinfra\r\ntogether\tfireworks\x1b[201~');
    send(ENTER);
    expect(prefs()).toEqual({ order: ['openai', 'anthropic'], ignore: ['deepinfra', 'together', 'fireworks'] });
    expect(internals.settingsState.editing).toBe(false);
  });
});

describe('/settings for the other kinds (step 3.5c3a A4, A6)', () => {
  it('a generic provider has no OpenRouter row and no Ollama row; the stored preferences stay', async () => {
    store.set('openrouterPreferences', { order: ['Kept'] });
    const { internals, labels } = await openSettings('plain-x');
    expect(labels()).toEqual(settingsFor('generic').map((r) => r.label));
    expect(internals.settingsState.rows.some((r) => r.key === 'openrouterPreferences')).toBe(false);
    expect(internals.settingsState.rows.some((r) => r.key === 'ollamaNativeApi')).toBe(false);
    expect(prefs()).toEqual({ order: ['Kept'] });
  });

  it('a google provider has the rows of a generic one', async () => {
    const { labels } = await openSettings('gem-x');
    expect(labels()).toEqual(settingsFor('generic').map((r) => r.label));
  });

  it('an ollama provider has the three Ollama rows where they were, and no OpenRouter row', async () => {
    const { internals, labels } = await openSettings('llama-x');
    expect(labels()).toEqual(settingsFor('ollama').map((r) => r.label));
    const keys = internals.settingsState.rows.map((r) => r.key);
    const at = keys.indexOf('ollamaNativeApi');
    expect(keys.slice(at, at + 3)).toEqual(['ollamaNativeApi', 'ollamaKeepAlive', 'ollamaNumCtx']);
    expect(labels()[at - 1]).toBe('Confirm: write_file / edit_file');
    expect(keys).not.toContain('openrouterPreferences');
  });

  it('a stored provider id that is gone: /settings writes nothing (no fallback provider is chosen), and shows the rows of a generic provider', async () => {
    let before = '';
    const { labels } = await openSettings('gone-x', 'anthropic', () => { before = JSON.stringify(store.store); });
    expect(before).toContain('gone-x');
    expect(labels()).toEqual(settingsFor('generic').map((r) => r.label));
    expect(config.get('provider')).toBe('gone-x');
    expect(config.get('protocol')).toBe('anthropic');
    expect(JSON.stringify(store.store)).toBe(before);
  });

  it('the rows stay those of the provider /settings was opened with while it is open (owner Q3)', async () => {
    const { internals, labels } = await openSettings('router-x');
    config.set('provider', 'plain-x');
    expect(labels()).toEqual(settingsFor('openrouter').map((r) => r.label));
    expect(internals.settingsState.rows.some((r) => r.key === 'openrouterPreferences')).toBe(true);
  });
});
