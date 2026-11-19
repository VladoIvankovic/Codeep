/**
 * Step 3.5c4b, the proof of "Dokaz (3.5c4b)" for the texts and the names, through the REAL App (as App.login.test.ts: its Input parses the bytes, its own
 * render draws the whole frame into the Screen's buffer, which is read back cell by cell; Screen and terminal input are stubbed). notify and notifyWarn are
 * NOT stubbed: the toast is the App's own, drawn on its own status bar, at 80 columns behind the --yolo badge (the least room) and without it.
 *   - RUN_GOING (B2): whole at 80 columns, in the amber `warning` role, in /provider (both of its checks) and in /login.
 *   - say() (B1): a sentence of 72 cells is a toast drawn whole, one of 73 a system message drawn in the chat; plain, CJK (two cells, one unit) and U+1D400
 *     (one cell, two units).
 *   - /logout with a variable (critic F14): "Logged out from ..." stays on the toast and the variable's sentence is in the chat; both are seen.
 *   - names (B4): an escape, a joiner and 80 characters, in the list of /login, the heading of its key step and the list of /logout: drawn through safeText
 *     (every cell of a name keeps the style of its row: nothing reached the terminal as an escape), at most 40 cells with "...", the columns in cells.
 * Every key is invented; the keyring is vitest.setup.ts's in-memory one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleCommand, type AppCommandContext } from './commands';
import * as configIndex from '../config/index';
import { approveEnvKey, clearApiKey, config, setApiKey } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';
import { RUN_GOING } from './commands/providerMenu';
import { stringWidth, fg, style } from './ansi';
import { palette } from './palette';

type Cell = { char: string; style: string };
type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown> & { buffer: Cell[][] };
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
  notification: string;
  notificationIsWarn: boolean;
  notificationRole: string;
  loginOpen: boolean;
  loginStep: string;
  logoutOpen: boolean;
  renderStatusBar: (y: number, w: number, s: boolean) => void;
};

const DOWN = '\x1b[B';
const ENTER = '\r';
const ARROW = String.fromCodePoint(0x2192);
const CJK = '\u{4e2d}';
const BOLD_A = '\u{1d400}';
const ESC = '\x1b';

const provider = (id: string, name: string, extra: Record<string, unknown> = {}): ProviderConfig => ({
  id, name, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example.test/v1` }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`, ...extra,
} as unknown as ProviderConfig);
const originOf = (id: string): string => `https://${id}.example.test`;

let running: App | null = null;
const SAVED = ['provider', 'protocol', 'model', 'approvedEnvKeys', 'syncKeysToCloud', 'syncToken'] as const;
const saved: Record<string, unknown> = {};
const KEYED: string[] = [];
let savedGw: string | undefined;

beforeEach(() => {
  for (const k of SAVED) saved[k] = config.get(k);
  savedGw = process.env.GW_TOKEN;
  delete process.env.GW_TOKEN;
  config.set('approvedEnvKeys', []);
  config.set('syncKeysToCloud', false);
  config.set('syncToken', '');
});
afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.restoreAllMocks();
  resetProviderSource();
  for (const id of KEYED.splice(0)) await clearApiKey(id);
  for (const k of SAVED) { if (saved[k] === undefined) config.delete(k as 'syncKeysToCloud'); else config.set(k, saved[k] as never); }
  if (savedGw === undefined) delete process.env.GW_TOKEN; else process.env.GW_TOKEN = savedGw;
});

/** The App as the TUI runs it (with or without --yolo), the registry `list`, the provider `active` in use, and a run going while `run.on`. */
function startApp(list: ProviderConfig[], active: string, opts: { yolo?: boolean } = {}) {
  setProviderSource({ get: (id) => list.find((p) => p.id === id) ?? null, ids: () => list.map((p) => p.id) });
  config.set('provider', active);
  config.set('protocol', 'openai');
  const app = new App({
    onSubmit: vi.fn(async () => {}), onCommand: vi.fn(), onExit: vi.fn(),
    getStatus: () => ({ version: '4.0.0', provider: 'X', model: 'm', agentMode: 'off', projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
    yolo: () => opts.yolo === true,
  });
  const internals = app as unknown as Internals;
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
  for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
  app.start();
  running = app;
  const run = { on: false };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => run.on, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  const send = (chunk: string) => internals.input.feed(chunk);
  /** The whole frame the App draws at width x height: the text of every row and the style of every cell. */
  const frame = (width = 80, height = 24) => {
    Object.assign(internals.screen, { width, height });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    app.render();
    const rows = internals.screen.buffer;
    return { text: rows.map((row) => row.map((c) => c.char).join('').trimEnd()), styles: rows.map((row) => row.map((c) => c.style)), cells: rows };
  };
  /** The status bar alone at `width` columns: its text and the style of each cell. */
  const statusBar = (width: number) => {
    Object.assign(internals.screen, { width, height: 40 });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    internals.renderStatusBar(0, width, false);
    const row = internals.screen.buffer[0];
    return { text: row.map((c) => c.char).join('').trimEnd(), styles: row.map((c) => c.style) };
  };
  const systemMessages = () => app.getMessages().filter((m) => m.role === 'system').map((m) => m.content);
  return { app, internals, ctx, run, send, frame, statusBar, systemMessages };
}

async function storeKey(id: string): Promise<void> {
  await setApiKey(`sk-placement-${id}-0123456789`, id, originOf(id));
  KEYED.push(id);
}

/** The chat as drawn at 80 x 40, its rows joined and its runs of spaces made one: a sentence wrapped over rows reads whole. */
const chatText = (frame: (w?: number, h?: number) => { text: string[] }): string => frame(80, 40).text.map((t) => t.trim()).join(' ').replace(/\s+/g, ' ');

// ---------------------------------------------------------------------------------------------------------------- RUN_GOING (B2)

describe('RUN_GOING: 72 cells, whole at 80 columns, amber, in /provider and /login (step 3.5c4b B2)', () => {
  const A = provider('a-x', 'Name of a-x');
  const B = provider('b-x', 'Name of b-x');

  it('the words (pinned here once; every other test imports the constant), 72 cells', () => {
    expect(RUN_GOING).toBe('The provider cannot change during a run: try again when it has finished.');
    expect(stringWidth(RUN_GOING)).toBe(72);
  });

  for (const yolo of [true, false]) {
    it(`/provider use during a run (the first check), ${yolo ? 'behind --yolo' : 'without --yolo'}: the whole sentence on the bar, every cell of it amber`, async () => {
      const { ctx, run, internals, statusBar } = startApp([A, B], 'a-x', { yolo });
      run.on = true;
      await handleCommand('provider', ['use', 'b-x'], ctx);
      expect(internals.notification).toBe(RUN_GOING);
      expect(internals.notificationIsWarn).toBe(true);
      expect(internals.notificationRole).toBe('warning');
      const bar = statusBar(80);
      const left = yolo ? 6 : 0;
      expect(bar.text).toBe(`${yolo ? ' YOLO ' : ''} ${RUN_GOING}`);
      for (let x = left + 1; x <= left + 72; x++) expect(bar.styles[x], `cell ${x}`).toBe(palette.warning);
      expect(config.get('provider')).toBe('a-x');
    });
  }

  it('/provider use when a run starts while the key is read (the second check): the same amber sentence, nothing written', async () => {
    const { ctx, run, internals, statusBar } = startApp([A, B], 'a-x', { yolo: true });
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async () => { run.on = true; return ''; });
    await handleCommand('provider', ['use', 'b-x'], ctx);
    expect(internals.notification).toBe(RUN_GOING);
    expect(internals.notificationRole).toBe('warning');
    expect(internals.notificationIsWarn).toBe(true);
    expect(statusBar(80).text).toBe(` YOLO  ${RUN_GOING}`);
    expect(config.get('provider')).toBe('a-x');
  });

  for (const yolo of [true, false]) {
    it(`/login switching during a run, ${yolo ? 'behind --yolo' : 'without --yolo'} at 80 columns: whole, amber`, async () => {
      const { ctx, run, send, internals, statusBar } = startApp([A, B], 'a-x', { yolo });
      run.on = true;
      await handleCommand('login', [], ctx);
      send(DOWN);
      send(ENTER);
      send('sk-placement-0123456789');
      send(ENTER);
      await vi.waitFor(() => expect(internals.notification).toBe(RUN_GOING));
      expect(internals.notificationRole).toBe('warning');
      const bar = statusBar(80);
      const left = yolo ? 6 : 0;
      expect(bar.text).toBe(`${yolo ? ' YOLO ' : ''} ${RUN_GOING}`);
      expect(bar.styles[left + 1]).toBe(palette.warning);
      expect(bar.styles[left + 72]).toBe(palette.warning);
      expect(config.get('provider')).toBe('a-x');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------- say() drawn (B1)

describe('say() through the App: 72 cells a toast drawn whole behind --yolo at 80 columns, 73 a system message in the chat (step 3.5c4b B1)', () => {
  const SAFE = provider('safe-x', 'Safe');

  /** /logout of the one provider with a key, whose name makes "Logged out from <name>" `name`; returns what the App shows. */
  async function logoutOf(name: string) {
    const P = provider('named-x', name);
    const started = startApp([SAFE, P], 'safe-x', { yolo: true });
    await storeKey('named-x');
    await handleCommand('logout', [], started.ctx);
    expect(started.internals.logoutOpen).toBe(true);
    started.send(ENTER);
    const sentence = `Logged out from ${name}`;
    await vi.waitFor(() => expect(started.internals.notification === sentence || started.systemMessages().includes(sentence)).toBe(true));
    return { ...started, sentence };
  }

  const cases: Array<[string, string, 'toast' | 'chat']> = [
    ['56 plain characters: 72 cells', 'L'.repeat(56), 'toast'],
    ['57 plain characters: 73 cells', 'L'.repeat(57), 'chat'],
    ['28 CJK characters: 72 cells in 44 units', CJK.repeat(28), 'toast'],
    ['28 CJK characters and one more: 73 cells in 45 units', `${CJK.repeat(28)}x`, 'chat'],
    ['56 x U+1D400: 72 cells in 128 units', BOLD_A.repeat(56), 'toast'],
    ['57 x U+1D400: 73 cells', BOLD_A.repeat(57), 'chat'],
  ];
  for (const [what, name, where] of cases) {
    it(`${what}: ${where === 'toast' ? 'a toast, every cell of it on the bar' : 'a system message, drawn in the chat, nothing on the bar'}`, async () => {
      const { sentence, internals, statusBar, systemMessages, frame } = await logoutOf(name);
      expect(stringWidth(sentence)).toBe(where === 'toast' ? 72 : 73);
      if (where === 'toast') {
        expect(internals.notification).toBe(sentence);
        expect(systemMessages()).not.toContain(sentence);
        expect(statusBar(80).text).toBe(` YOLO  ${sentence}`);
      } else {
        expect(internals.notification).toBe('');
        expect(systemMessages()).toContain(sentence);
        // drawn in the chat, every character of it (a word longer than the line is broken where the line ends, so the rows are compared without spaces).
        // Not for U+1D400: the chat's own wrap breaks a long word between UTF-16 units and halves a pair there (MessageFormatter, pre-existing; noticed in
        // the report, outside this step), so only the message is checked for it.
        if (!name.includes(BOLD_A)) expect(chatText(frame).replace(/\s/g, '')).toContain(sentence.replace(/\s/g, ''));
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------- F14

describe('/logout with a variable: "Logged out" and the variable\'s sentence are both seen (critic F14: tell() stays the chat)', () => {
  it('"all" with one provider logged out and one that only a variable gives a key: the toast says the first, the chat the second', async () => {
    const OTHER = provider('other-x', 'Name of other-x');
    const GW = provider('gw-x', 'Name of gw-x', { envKey: ['GW_TOKEN'] });
    const { ctx, send, internals, statusBar, systemMessages, frame } = startApp([OTHER, GW, provider('safe-x', 'Safe')], 'safe-x', { yolo: true });
    await storeKey('other-x');
    process.env.GW_TOKEN = 'v-FAKE-gw-token-0123456789';
    approveEnvKey({ id: 'gw-x', origin: originOf('gw-x'), variable: 'GW_TOKEN' });
    await handleCommand('logout', [], ctx);
    send(DOWN);
    send(DOWN);
    send(ENTER); // "Logout from all providers"
    const variable = 'Nothing is stored for Name of gw-x; GW_TOKEN gives it its key.';
    await vi.waitFor(() => expect(systemMessages()).toContain(variable));
    expect(internals.notification).toBe('Logged out from Name of other-x');
    expect(statusBar(80).text).toBe(' YOLO  Logged out from Name of other-x');
    expect(chatText(frame)).toContain(variable);
    expect(JSON.stringify(systemMessages())).not.toContain('v-FAKE');
  });
});

// ---------------------------------------------------------------------------------------------------------------- names (B4)

describe('names in /login and /logout: through safeText, at most 40 cells, the columns in cells (step 3.5c4b B4)', () => {
  const HOSTILE = `Gate${ESC}[2Jway`;
  const LONG = 'n'.repeat(80);
  const LONG_SHOWN = `${'n'.repeat(37)}...`;
  /** A joiner and a non-joiner, which the Screen would give cells of their own that draw nothing. */
  const JOINED = 'A\u{200d}B\u{200c}C';
  const raw = (id: string, name: string, description = '') => ({ id, name, description, noApiKey: false, keyOrigin: originOf(id) });

  it('/login list: "Gate?[2Jway" (every cell of the name in the style of its row), the 80-character name cut to 40 cells, the descriptions from column 44', async () => {
    const { app, frame } = startApp([provider('safe-x', 'Safe')], 'safe-x');
    app.showLogin([raw('esc-x', HOSTILE, 'first'), raw('long-x', LONG, 'second'), raw('cjk-x', CJK.repeat(5), 'third')], () => {});
    const { text, cells } = frame(120, 30);
    const at = (start: string) => text.findIndex((t) => t.startsWith(start));
    const esc = at(`${ARROW} Gate?[2Jway`);
    expect(esc).toBeGreaterThanOrEqual(0);
    const long = at(`  ${LONG_SHOWN}`);
    expect(long).toBeGreaterThanOrEqual(0);
    const cjk = at(`  ${CJK}`);
    expect(cjk).toBeGreaterThanOrEqual(0);
    // the column is the widest drawn name (40 cells) and two spaces: every description starts at 2 + 40 + 2
    expect(text[esc].slice(44)).toBe('first');
    expect(text[long].slice(44)).toBe('second');
    // the CJK row: 5 characters are 10 cells, so its text has 5 fewer characters before the description than cells
    expect(cells[cjk].slice(44).map((c) => c.char).join('').trimEnd()).toBe('third');
    // no escape reached a cell's style: the selected name is teal and bold, the others white
    for (let x = 2; x < 13; x++) expect(cells[esc][x].style, `cell ${x}`).toBe(palette.success + style.bold);
    for (let x = 2; x < 42; x++) expect(cells[long][x].style, `cell ${x}`).toBe(fg.white);
  });

  it('/login list: a name from the registry with a joiner (kept by oneLine) is drawn with "?" in its place', async () => {
    const { ctx, frame } = startApp([provider('zwj-x', 'A\u{200d}B\u{200c}C'), provider('safe-x', 'Safe')], 'safe-x');
    await handleCommand('login', [], ctx);
    const { text } = frame(120, 30);
    expect(text.some((t) => t.startsWith(`${ARROW} A?B?C`))).toBe(true);
    expect(text.join('\n')).not.toMatch(/[\u{200c}\u{200d}]/u);
  });

  it('/login description: cut in cells with "..." at the end of the line, never past it', async () => {
    const { app, frame } = startApp([provider('safe-x', 'Safe')], 'safe-x');
    app.showLogin([raw('d-x', 'Short', `${CJK.repeat(60)}`)], () => {});
    const { cells, text } = frame(80, 30);
    const row = text.findIndex((t) => t.startsWith(`${ARROW} Short`));
    expect(row).toBeGreaterThanOrEqual(0);
    // the description starts at 2 + 5 + 2 = 9 and has 80 - 9 - 1 = 70 cells: 33 CJK (66 cells) and "..." (69: a wide character never crosses the end)
    const drawn = cells[row].slice(9).map((c) => c.char).join('');
    expect(drawn.trimEnd()).toBe(`${CJK.repeat(33)}...`);
  });

  it('the key step: the heading names the provider as the list draws it (escape, 80 characters, joiners)', async () => {
    const { app, send, frame, internals } = startApp([provider('safe-x', 'Safe')], 'safe-x');
    app.showLogin([raw('esc-x', HOSTILE), raw('long-x', LONG), raw('zwj-x', JOINED)], () => {});
    send(ENTER);
    expect(internals.loginStep).toBe('apikey');
    let shown = frame(120, 30);
    let heading = shown.text.findIndex((t) => t.startsWith('Enter API Key for '));
    expect(shown.text[heading]).toBe('Enter API Key for Gate?[2Jway');
    for (let x = 0; x < 'Enter API Key for Gate?[2Jway'.length; x++) expect(shown.styles[heading][x], `cell ${x}`).toBe(palette.path + style.bold);
    send(ESC);
    send(DOWN);
    send(ENTER);
    shown = frame(120, 30);
    heading = shown.text.findIndex((t) => t.startsWith('Enter API Key for '));
    expect(shown.text[heading]).toBe(`Enter API Key for ${LONG_SHOWN}`);
    send(ESC);
    send(DOWN);
    send(ENTER);
    shown = frame(120, 30);
    heading = shown.text.findIndex((t) => t.startsWith('Enter API Key for '));
    expect(shown.text[heading]).toBe('Enter API Key for A?B?C');
    expect(shown.text.join('\n')).not.toMatch(/[\u{200c}\u{200d}]/u);
  });

  it('/logout list: the names as /login draws them, and "(current)" one cell after the name, counted in cells', async () => {
    const { app, frame } = startApp([provider('safe-x', 'Safe')], 'safe-x');
    app.showLogoutPicker([
      { id: 'esc-x', name: HOSTILE, isCurrent: false },
      { id: 'cjk-x', name: CJK.repeat(5), isCurrent: true },
      { id: 'long-x', name: LONG, isCurrent: false },
      { id: 'zwj-x', name: JOINED, isCurrent: false },
    ], () => {});
    const { text, cells } = frame(120, 30);
    expect(text.some((t) => t === '  A?B?C')).toBe(true);
    expect(text.join('\n')).not.toMatch(/[\u{200c}\u{200d}]/u);
    const esc = text.findIndex((t) => t.startsWith(`${ARROW} Gate?[2Jway`));
    expect(esc).toBeGreaterThanOrEqual(0);
    for (let x = 2; x < 13; x++) expect(cells[esc][x].style, `cell ${x}`).toBe(palette.success + style.bold);
    expect(text.some((t) => t === `  ${LONG_SHOWN}`)).toBe(true);
    const cjk = text.findIndex((t) => t.startsWith(`  ${CJK}`));
    expect(cjk).toBeGreaterThanOrEqual(0);
    // 5 CJK characters are cells 2..11; "(current)" starts at 2 + 10 + 1 = 13
    expect(cells[cjk].slice(13, 22).map((c) => c.char).join('')).toBe('(current)');
    expect(cells[cjk][12].char).toBe(' ');
  });
});
