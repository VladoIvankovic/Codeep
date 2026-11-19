/**
 * Step 3.5c4b B3, B5, B6 through the REAL App (as App.settingsRows.test.ts: /settings opened by the dispatcher, driven with keys through the App's Input, on
 * the REAL store of this worker; Screen and terminal input stubbed; the panel read back from the Screen's buffer, text AND style of each cell).
 *   - B3 drawn: a value written into the configuration by hand (text, number, a select value that is no option) with an escape, a direction character and a
 *     character outside the BMP is drawn terminal-safe: '?' in the text, and every cell of the value in the value's own style (an escape that reached the
 *     terminal would sit in a cell's style: Screen.write moves ESC...letter there, so the text alone cannot show it).
 *   - B3 editor: it opens with the cleaned value; Enter with no change writes nothing (spies on config.set and config.delete) and shows no toast, on a text,
 *     a number and a list row; a typed or pasted hidden character never enters the field; Backspace takes a whole character outside the BMP.
 *   - B5: at 5, 6, 7 and 8 lines the selected row is in the window, at the top, in the middle and at the bottom of the list.
 *   - B6: the configuration's text is cut to the room on its line with "..." beside the hint, at 80, 100 and 120 columns and at the named smallest width (56
 *     for the OpenRouter list rows), below which the hint is left out; the hint's column counts cells; an option's label is drawn as it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleCommand, type AppCommandContext } from './commands';
import { config } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';
import type { SettingItem } from './components/Settings';
import { stringWidth } from './ansi';
import { palette } from './palette';

type Cell = { char: string; style: string };
type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown> & { buffer: Cell[][] };
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
  settingsState: { rows: readonly SettingItem[]; selectedIndex: number; editing: boolean; editValue: string; openedWith?: string };
  settingsOpen: boolean;
  notification: string;
  renderInlineSettings: (y: number, w: number, h: number) => void;
};

const provider = (id: string, kind: string): ProviderConfig => ({
  id, name: `Name of ${id}`, kind, envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`,
} as unknown as ProviderConfig);
const LIST = [provider('router-x', 'openrouter'), provider('plain-x', 'generic'), provider('llama-x', 'ollama')];

const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void };
const KEYS = ['provider', 'protocol', 'model', 'openrouterPreferences', 'ollamaKeepAlive', 'ollamaNumCtx', 'ollamaNativeApi', 'apiTimeout', 'agentMode', 'telegramChatId', 'temperature', 'maxTokens'] as const;
let saved: Array<readonly [string, unknown]> = [];
let running: App | null = null;

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';
const BACKSPACE = '\x7f';
const PASTE = (text: string) => `\x1b[200~${text}\x1b[201~`;
const ESC = '\x1b';
const BOLD_A = '\u{1d400}';
const CJK2 = '\u{4e2d}\u{6587}';
const RLO = '\u{202e}';
const ZWSP = '\u{200b}';
const POINTER = '\u{25ba}';
const BLOCK = '\u{2588}';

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

/** The App as the TUI runs it, the provider `id` in use, and /settings opened through the dispatcher; notify is the App's own (the toast is drawn). */
async function openSettings(id: string, beforeOpen: () => void = () => {}) {
  config.set('provider', id);
  config.set('protocol', 'openai');
  const app = new App({
    onSubmit: vi.fn(async () => {}), onCommand: vi.fn(), onExit: vi.fn(),
    getStatus: () => ({ version: '4.0.0', provider: 'X', model: 'm', agentMode: 'off', projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
  });
  const internals = app as unknown as Internals;
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
  for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
  app.start();
  running = app;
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
  /** Moves the selection to the row with this label, with Up and Down, at most one key per row. */
  const goTo = (label: string) => {
    const target = labels().indexOf(label);
    expect(target, label).toBeGreaterThanOrEqual(0);
    for (let step = 0; step <= labels().length && internals.settingsState.selectedIndex !== target; step++) {
      send(internals.settingsState.selectedIndex < target ? DOWN : UP);
    }
    expect(internals.settingsState.rows[internals.settingsState.selectedIndex].label).toBe(label);
  };
  /** The panel drawn at `width` columns into the 16 lines a tall terminal gives it: the cells of each line. */
  const panel = (width = 120): Cell[][] => {
    Object.assign(internals.screen, { width, height: 40 });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    internals.renderInlineSettings(0, width, 16);
    return internals.screen.buffer.slice(0, 16).map((row) => row.slice(0, width));
  };
  return { app, internals, send, labels, goTo, panel };
}

const textOf = (cells: Cell[]): string => cells.map((c) => c.char).join('').trimEnd();
/** The cells of the panel line of the row `label` (the label, ': ' and the value follow the pointer at column 4). */
const lineOf = (lines: Cell[][], label: string): Cell[] => {
  const found = lines.find((cells) => textOf(cells).slice(4).startsWith(`${label}: `));
  expect(found, label).toBeDefined();
  return found as Cell[];
};
const valueX = (label: string): number => 4 + label.length + 2;
/** The writes of the store from now on (an OpenRouter row removes its field with config.delete). */
const spyWrites = () => [vi.spyOn(config, 'set'), vi.spyOn(config, 'delete')];

// ---------------------------------------------------------------------------------------------------------------- B3: drawn safely

describe('a value written into the configuration by hand is drawn terminal-safe (step 3.5c4b B3)', () => {
  const hostile = `a${ESC}[2Jb${RLO}c${BOLD_A}`;
  const shown = `a?[2Jb?c${BOLD_A}`;

  it('a text row (Ollama Keep-Alive), a number row (API Timeout) and a select value that is no option (Agent Mode): "?" for each hidden character, every value cell in the value style', async () => {
    const { panel, goTo } = await openSettings('llama-x', () => {
      store.set('ollamaKeepAlive', hostile);
      store.set('apiTimeout', `${ESC}[2J9`);
      store.set('agentMode', `x${ESC}[31m`);
    });
    for (const [label, text] of [['Ollama Keep-Alive', shown], ['API Timeout (ms)', '?[2J9'], ['Agent Mode', 'x?[31m']] as const) {
      goTo(label);
      const lines = panel();
      const cells = lineOf(lines, label);
      const value = cells.slice(valueX(label), valueX(label) + stringWidth(text));
      expect(value.map((c) => c.char).join(''), label).toBe(text);
      for (const cell of value) expect(cell.style, `${label} ${cell.char}`).toBe(palette.success);
      expect(lines.flat().some((c) => c.style.includes(`${ESC}[2J`) || c.style.includes(`${ESC}[31m`)), label).toBe(false);
    }
  });

  it('a long value is cut between code points: a character outside the BMP at the end of the room stays whole, with "..." after it', async () => {
    // Ollama Keep-Alive's value starts at 4 + 17 + 2 = 23; at 80 columns it has 57 cells, 54 before "...": 53 'k' and one U+1D400
    const { panel, goTo } = await openSettings('llama-x', () => { store.set('ollamaKeepAlive', `${'k'.repeat(53)}${BOLD_A.repeat(5)}`); });
    // the row above it is selected, so the row itself has no hint: its value takes the line
    goTo('Ollama Native API (beta)');
    const cells = lineOf(panel(80), 'Ollama Keep-Alive');
    const value = cells.slice(23).map((c) => c.char).join('');
    expect(value).toBe(`${'k'.repeat(53)}${BOLD_A}...`);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(cells.map((c) => c.char).join(''))).toBe(false);
  });

  it('the editor opens with the cleaned value, so the field shows what Enter would save', async () => {
    const { send, goTo, internals, panel } = await openSettings('llama-x', () => { store.set('ollamaKeepAlive', hostile); });
    goTo('Ollama Keep-Alive');
    send(ENTER);
    expect(internals.settingsState.editing).toBe(true);
    expect(internals.settingsState.editValue).toBe(`a[2Jbc${BOLD_A}`);
    const cells = lineOf(panel(), 'Ollama Keep-Alive');
    expect(cells.slice(23).map((c) => c.char).join('').trimEnd()).toBe(`a[2Jbc${BOLD_A}${BLOCK}`);
  });
});

// ---------------------------------------------------------------------------------------------------------------- B3: Enter with no change

describe('Enter with no change writes nothing and shows no toast (step 3.5c4b B3, named difference (d))', () => {
  it('a text row: nothing written, no toast, the editor closed; a change is still written', async () => {
    const { app, send, goTo, internals } = await openSettings('llama-x', () => { store.set('ollamaKeepAlive', '30m'); });
    goTo('Ollama Keep-Alive');
    const notify = vi.spyOn(app, 'notify');
    send(ENTER);
    const writes = spyWrites();
    send(ENTER);
    expect(internals.settingsState.editing).toBe(false);
    for (const w of writes) expect(w).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(internals.notification).toBe('');
    // the control: a change is written, with its toast
    send(ENTER);
    send('5');
    send(ENTER);
    expect(store.get('ollamaKeepAlive')).toBe('30m5');
    expect(notify).toHaveBeenCalledWith('Ollama Keep-Alive: 30m5');
  });

  it('a number row out of range (a hand edit of 999999 for API Timeout, max 300000): not clamped, nothing written, no toast', async () => {
    const { app, send, goTo, internals } = await openSettings('plain-x', () => { store.set('apiTimeout', 999999); });
    goTo('API Timeout (ms)');
    const notify = vi.spyOn(app, 'notify');
    send(ENTER);
    expect(internals.settingsState.editValue).toBe('999999');
    const writes = spyWrites();
    send(ENTER);
    for (const w of writes) expect(w).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(store.get('apiTimeout')).toBe(999999);
  });

  it('a list row whose stored names are not normalized (spaces, a hidden character): Enter with the field as it opened writes nothing', async () => {
    const { app, send, goTo, internals } = await openSettings('router-x', () => { store.set('openrouterPreferences', { order: [' a ', `b${ZWSP}c`, 'a'] }); });
    goTo('OpenRouter: Prefer');
    const notify = vi.spyOn(app, 'notify');
    send(ENTER);
    expect(internals.settingsState.editValue).toBe(' a , bc, a');
    const writes = spyWrites();
    send(ENTER);
    expect(internals.settingsState.editing).toBe(false);
    for (const w of writes) expect(w).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(store.get('openrouterPreferences')).toEqual({ order: [' a ', `b${ZWSP}c`, 'a'] });
  });

  it('a row that is not set (Temperature: Default): Enter, Enter is no write and no toast; an emptied field from a value still chooses Default', async () => {
    const { app, send, goTo, internals } = await openSettings('plain-x', () => { store.set('temperature', null); });
    goTo('Temperature');
    const notify = vi.spyOn(app, 'notify');
    send(ENTER);
    expect(internals.settingsState.editValue).toBe('');
    const writes = spyWrites();
    send(ENTER);
    for (const w of writes) expect(w).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    store.set('temperature', 0.7);
    send(ENTER);
    expect(internals.settingsState.editValue).toBe('0.7');
    for (let i = 0; i < 3; i++) send(BACKSPACE);
    send(ENTER);
    expect(store.get('temperature')).toBeNull();
    expect(notify).toHaveBeenCalledWith('Temperature: default (not sent)');
  });
});

// ---------------------------------------------------------------------------------------------------------------- B3: typing and pasting

describe('a hidden character cannot be typed or pasted into a field; Backspace takes a whole character (step 3.5c4b B3, named difference (e))', () => {
  it('pasted into a text row: the direction, invisible and C1 characters are left out; typed one by one, too', async () => {
    const { send, goTo, internals } = await openSettings('plain-x', () => { store.set('telegramChatId', ''); });
    goTo('Telegram chat ID');
    send(ENTER);
    send(PASTE(`12${RLO}3${ZWSP}4\x855`));
    expect(internals.settingsState.editValue).toBe('12345');
    send(RLO);
    send(ZWSP);
    send('6');
    expect(internals.settingsState.editValue).toBe('123456');
    send(ENTER);
    expect(store.get('telegramChatId')).toBe('123456');
  });

  it('pasted into a list row: names on separate lines stay apart, and the hidden characters inside a name go', async () => {
    const { send, goTo, internals } = await openSettings('router-x');
    goTo('OpenRouter: Prefer');
    send(ENTER);
    send(PASTE(`open${RLO}ai\nanth${ZWSP}ropic`));
    expect(internals.settingsState.editValue).toBe('openai, anthropic');
    send(ENTER);
    expect(store.get('openrouterPreferences')).toEqual({ order: ['openai', 'anthropic'] });
  });

  it('Backspace after a character outside the BMP removes all of it, never half of its pair', async () => {
    const { send, goTo, internals } = await openSettings('llama-x', () => { store.set('ollamaKeepAlive', ''); });
    goTo('Ollama Keep-Alive');
    send(ENTER);
    send(PASTE(`5m${BOLD_A}`));
    expect(internals.settingsState.editValue).toBe(`5m${BOLD_A}`);
    send(BACKSPACE);
    expect(internals.settingsState.editValue).toBe('5m');
    send(BACKSPACE);
    expect(internals.settingsState.editValue).toBe('5');
  });
});

// ---------------------------------------------------------------------------------------------------------------- B5: the window

// The App draws nothing but "Terminal too small" below 10 lines (App.ts renderChat), and then gives the panel at least 9 lines; so the heights here are the
// lines the App's own renderInlineSettings is given (separator, title, the window, footer), as settings.render.test.ts draws it: 4 to 8 lines are windows
// of 1 to 5 rows.
describe('the selected row stays in the window of a short panel (step 3.5c4b B5, review E-1)', () => {
  /** The panel drawn into `height` lines at 120 columns, open on row `index`: its lines as text. */
  const panelAt = (internals: Internals, height: number, index: number): string[] => {
    internals.settingsState = { ...internals.settingsState, selectedIndex: index };
    Object.assign(internals.screen, { width: 120, height: 40 });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    internals.renderInlineSettings(0, 120, height);
    return internals.screen.buffer.slice(0, height).map((row) => row.map((c) => c.char).join('').trimEnd());
  };

  for (const height of [4, 5, 6, 7, 8]) {
    it(`${height} lines (a window of ${height - 3}): the selected row is drawn, with the pointer, at the top, in the middle and at the end of the list`, async () => {
      const { internals } = await openSettings('plain-x');
      const rows = internals.settingsState.rows;
      expect(rows.length).toBeGreaterThan(12);
      for (const index of [0, 1, Math.floor(rows.length / 2), rows.length - 2, rows.length - 1]) {
        const text = panelAt(internals, height, index);
        const marked = text.filter((t) => t.includes(`${POINTER} `));
        expect(marked, `height ${height}, row ${index}`).toHaveLength(1);
        expect(marked[0].slice(marked[0].indexOf(POINTER) + 2).startsWith(`${rows[index].label}: `), `height ${height}, row ${index}`).toBe(true);
        // the footer says the rows drawn, and the selected one is among them
        const footer = /\((\d+)-(\d+)\/(\d+)\)$/.exec(text[height - 1]);
        expect(footer, `height ${height}, row ${index}`).not.toBeNull();
        const [first, last] = [Number(footer![1]), Number(footer![2])];
        expect(index + 1 >= first && index + 1 <= last, `height ${height}, row ${index}: ${text[height - 1]}`).toBe(true);
        expect(last - first + 1).toBe(height - 3);
      }
    });
  }

  it('5 lines (a window of 2): one row below the selected one stays in view; 8 lines (a window of 5): two, as at 16 (unchanged from three rows up)', async () => {
    const { internals } = await openSettings('plain-x');
    const rows = internals.settingsState.rows;
    const five = panelAt(internals, 5, 5).slice(2, 4).map((t) => t.slice(4));
    expect(five[0].startsWith(`${rows[5].label}: `), five[0]).toBe(true);
    expect(five[1].startsWith(`${rows[6].label}: `), five[1]).toBe(true);
    const eight = panelAt(internals, 8, 5).join('\n');
    for (const i of [3, 4, 5, 6, 7]) expect(eight).toContain(`${rows[i].label}: `);
    expect(eight).not.toContain(`${rows[8].label}: `);
  });
});

// ---------------------------------------------------------------------------------------------------------------- B6: the cut and the hint

describe('the list row is cut to the room on its line, with "..." and the hint (step 3.5c4b B6, review C-4)', () => {
  const NAMES = Array.from({ length: 10 }, (_, i) => `provider-${i}`);
  const JOINED = NAMES.join(', ');
  const HINT = '(Enter edit, empty clears)';
  const PREFER = 'OpenRouter: Prefer';

  for (const width of [80, 100, 120, 56]) {
    it(`${width} columns: the selected row is the label, the names cut with "...", two spaces and the whole hint, ending at the last column`, async () => {
      const { goTo, panel } = await openSettings('router-x', () => { store.set('openrouterPreferences', { order: NAMES, ignore: NAMES }); });
      goTo(PREFER);
      const lines = panel(width);
      const line = textOf(lineOf(lines, PREFER));
      const room = width - valueX(PREFER) - 2 - HINT.length;
      expect(line).toBe(`  ${POINTER} ${PREFER}: ${JOINED.slice(0, room - 3)}...  ${HINT}`);
      expect(stringWidth(line)).toBe(width);
      // a row that is not selected has no hint: its names take the line
      const ignore = textOf(lineOf(lines, 'OpenRouter: Ignore'));
      expect(ignore).toBe(`    OpenRouter: Ignore: ${JOINED.slice(0, width - valueX('OpenRouter: Ignore') - 3)}...`);
    });
  }

  it('55 columns, one below the named smallest width (56): the hint is left out and the names take the line', async () => {
    const { goTo, panel } = await openSettings('router-x', () => { store.set('openrouterPreferences', { order: NAMES }); });
    goTo(PREFER);
    const line = textOf(lineOf(panel(55), PREFER));
    expect(line).toBe(`  ${POINTER} ${PREFER}: ${JOINED.slice(0, 55 - valueX(PREFER) - 3)}...`);
    expect(line).not.toContain('(Enter');
  });

  it('names that fit, at the named smallest width and one below it (review I-1): the hint is shown at 56 and left out at 55 and 50, where it would show', async () => {
    const { goTo, panel } = await openSettings('router-x', () => { store.set('openrouterPreferences', { order: ['abcd'] }); });
    goTo(PREFER);
    // the value ends at column 28; two spaces and the hint end exactly at 56
    expect(textOf(lineOf(panel(56), PREFER))).toBe(`  ${POINTER} ${PREFER}: abcd  ${HINT}`);
    expect(textOf(lineOf(panel(55), PREFER))).toBe(`  ${POINTER} ${PREFER}: abcd`);
    expect(textOf(lineOf(panel(50), PREFER))).toBe(`  ${POINTER} ${PREFER}: abcd`);
  });

  it('the toast of a saved list keeps its cut at 60 characters with "..." (B6: "Toast spremanja zadrzava 60"; review coverage C-1)', async () => {
    const { send, goTo, internals } = await openSettings('router-x');
    goTo(PREFER);
    const names = Array.from({ length: 8 }, (_, i) => `provider-name-0${i}`);
    const joined = names.join(', ');
    expect(joined.length).toBeGreaterThan(61);
    send(ENTER);
    send(PASTE(joined));
    send(ENTER);
    expect(store.get('openrouterPreferences')).toEqual({ order: names });
    expect(internals.notification).toBe(`${PREFER}: ${joined.slice(0, 60)}...`);
  });

  it('names that fit are drawn whole with the hint after them, its column counted in cells (two CJK characters are four)', async () => {
    const { goTo, panel } = await openSettings('router-x', () => { store.set('openrouterPreferences', { order: [CJK2] }); });
    goTo(PREFER);
    const cells = lineOf(panel(80), PREFER);
    const x = valueX(PREFER);
    expect(cells[x].char).toBe('\u{4e2d}');
    expect(cells[x + 2].char).toBe('\u{6587}');
    expect(cells.slice(x + 4, x + 6).map((c) => c.char).join('')).toBe('  ');
    expect(cells.slice(x + 6, x + 6 + HINT.length).map((c) => c.char).join('')).toBe(HINT);
  });

  it('an option\'s label is drawn as it is, never cut (only the configuration\'s own text is)', async () => {
    const { goTo, panel } = await openSettings('llama-x', () => { store.set('ollamaNativeApi', true); });
    goTo('Ollama Native API (beta)');
    const label = 'On \u{2014} beta: native /api/chat (num_ctx + keep_alive)';
    const line = textOf(lineOf(panel(70), 'Ollama Native API (beta)'));
    expect(line.startsWith(`  ${POINTER} Ollama Native API (beta): On \u{2014} beta: native /api/chat (num_ctx`)).toBe(true);
    expect(line).not.toContain('...');
    expect(textOf(lineOf(panel(120), 'Ollama Native API (beta)'))).toBe(`  ${POINTER} Ollama Native API (beta): ${label}  (\u{2190}/\u{2192} toggle)`);
  });
});
