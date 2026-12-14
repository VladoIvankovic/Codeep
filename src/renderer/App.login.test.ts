/**
 * Step 3.5c3b, the proof of the spec's "Dokaz" for the panel: /login opened as the TUI opens it (handleCommand('login') with the App as `ctx.app`) and driven
 * with KEYS through the real App (its Input parses the bytes), the whole frame drawn by the App's own render (bottomPanelHeight and renderInlineLogin together)
 * into the Screen's buffer, which is read back cell by cell: the text and the style of each cell. Screen and terminal input are stubbed as in
 * App.settingsRows.test.ts. The providers come from setProviderSource, 24 of them with 24 DIFFERENT origins, so a line that showed a neighbour's address fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleCommand, type AppCommandContext } from './commands';
import { clearApiKey, config } from '../config/index';
import { resetProviderSource, setProviderSource, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';
import { emptyRegistrySentence } from '../config/providerFile';
import { RUN_GOING } from './commands/providerMenu';
import { palette, setPalette, resetPalette } from './palette';

type Cell = { char: string; style: string };
type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown> & { buffer: Cell[][] };
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
  loginOpen: boolean;
  loginStep: string;
  notification: string;
  renderStatusBar: (y: number, w: number, s: boolean) => void;
};

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';
const ESC = '\x1b';
const ARROW = String.fromCodePoint(0x2192);
const UP_DOWN = String.fromCodePoint(0x2191, 0x2193);
const DOT = String.fromCodePoint(0x2022);
const ELLIPSIS = String.fromCodePoint(0x2026);

const two = (i: number): string => String(i).padStart(2, '0');
const provider = (id: string, name: string, baseUrl: string, extra: Record<string, unknown> = {}): ProviderConfig => ({
  id, name, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`, ...extra,
} as unknown as ProviderConfig);
/** 24 providers, each at its own origin. */
const MANY = Array.from({ length: 24 }, (_, i) => provider(`p${two(i + 1)}-x`, `Provider ${two(i + 1)}`, `https://p${two(i + 1)}.example.test/v1`));
const originOfItem = (i: number): string => `https://p${two(i + 1)}.example.test`;

let running: App | null = null;
const SAVED = ['provider', 'protocol', 'model'] as const;
const saved: Record<string, unknown> = {};

beforeEach(() => {
  for (const k of SAVED) saved[k] = config.get(k);
});
afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.restoreAllMocks();
  resetProviderSource();
  for (const id of ['p01-x', 'p05-x', 'opt-x', 'plain-x']) await clearApiKey(id);
  for (const k of SAVED) { if (saved[k] === undefined) config.delete(k); else config.set(k, saved[k] as never); }
});

/** The App as the TUI runs it, the registry `list`, the provider `active` in use. With `stubWarn` false, notifyWarn draws its own toast. */
function startApp(list: ProviderConfig[], active: string, opts: { runGoing?: boolean; stubWarn?: boolean } = {}) {
  setProviderSource({ get: (id) => list.find((p) => p.id === id) ?? null, ids: () => list.map((p) => p.id) });
  config.set('provider', active);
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
  const notices: string[] = [];
  vi.spyOn(app, 'notify').mockImplementation((m: string) => { notices.push(m); });
  if (opts.stubWarn !== false) vi.spyOn(app, 'notifyWarn').mockImplementation((m: string) => { notices.push(m); });
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => opts.runGoing === true, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  const send = (chunk: string) => internals.input.feed(chunk);
  /** The whole frame the App draws at width x height: the text of every row and the style of every cell. */
  const frame = (width = 80, height = 24) => {
    Object.assign(internals.screen, { width, height });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    app.render();
    const rows = internals.screen.buffer;
    return { text: rows.map((row) => row.map((c) => c.char).join('').trimEnd()), styles: rows.map((row) => row.map((c) => c.style)) };
  };
  return { app, internals, ctx, send, notices, frame };
}

/** The row whose text starts with `start`, or -1. */
const rowOf = (text: string[], start: string): number => text.findIndex((t) => t.startsWith(start));

describe('/login: the address under the title follows the mark, in a window that scrolls (step 3.5c3b L2)', () => {
  it('at 80 x 24 with 24 providers: title, the address of the MARKED item, the window, and the hint on the last row; top, middle, bottom', async () => {
    const { ctx, send, frame, internals } = startApp(MANY, 'p01-x');
    await handleCommand('login', [], ctx);
    expect(internals.loginOpen).toBe(true);
    const at = (i: number, footer: string) => {
      const { text } = frame();
      const title = rowOf(text, 'Select Provider');
      expect(title, `item ${i}`).toBe(9); // the panel is 16 rows: rows 8..23 of 24
      const note = `${text[title + 1]} ${text[title + 2]}`;
      expect(note, `item ${i}`).toBe(`Key for Provider ${two(i + 1)}: bound to ${originOfItem(i)}, and requests send it only there.`);
      expect(text[23], `item ${i}`).toBe(`${UP_DOWN} Navigate ${DOT} Enter Select ${DOT} Esc Cancel ${footer}`);
      const marked = text.filter((t) => t.startsWith(`${ARROW} `));
      expect(marked, `item ${i}`).toEqual([`${ARROW} Provider ${two(i + 1)}`]);
    };
    at(0, '(1-9/24)');
    for (let i = 0; i < 11; i++) send(DOWN);
    at(11, '(8-16/24)');
    for (let i = 0; i < 12; i++) send(DOWN);
    at(23, '(16-24/24)');
    send(DOWN); // past the end: stays
    at(23, '(16-24/24)');
  });

  it('every one of the 24 items in turn: the line names exactly its own origin and no other', async () => {
    const { ctx, send, frame } = startApp(MANY, 'p01-x');
    await handleCommand('login', [], ctx);
    for (let i = 0; i < 24; i++) {
      const { text } = frame();
      const note = `${text[10]} ${text[11]}`;
      const named = MANY.map((_, j) => j).filter((j) => note.includes(`${originOfItem(j)},`));
      expect(named, `item ${i}`).toEqual([i]);
      send(DOWN);
    }
  });

  it('the key step shows the same line under its heading, for the item Enter was pressed on', async () => {
    const { ctx, send, frame, internals } = startApp(MANY, 'p01-x');
    await handleCommand('login', [], ctx);
    for (let i = 0; i < 4; i++) send(DOWN);
    send(ENTER);
    expect(internals.loginStep).toBe('apikey');
    const { text, styles } = frame();
    const heading = rowOf(text, 'Enter API Key for Provider 05');
    expect(heading).toBeGreaterThan(0);
    expect(`${text[heading + 1]} ${text[heading + 2]}`).toBe(`Key for Provider 05: bound to ${originOfItem(4)}, and requests send it only there.`);
    expect(styles[heading + 1][0]).toBe(palette.path);
    expect(text.slice(heading).some((t) => t.startsWith('Key: '))).toBe(true);
    const hint = rowOf(text, 'Ctrl+V Paste');
    expect(hint).toBeGreaterThan(heading);
    expect(hint).toBeLessThanOrEqual(23);
    expect(text[hint]).toBe(`Ctrl+V Paste ${DOT} Enter Submit ${DOT} Esc Back`);
  });
});

describe('/login: what the line says, and in which role it is painted (step 3.5c3b L2, the Izgled rule)', () => {
  // Both warning roles ship in amber; distinguish them to catch a swapped role.
  beforeEach(() => { setPalette({ warningToast: [255, 135, 0] }); });
  afterEach(() => { resetPalette(); });
  const PLAIN = provider('plain-x', 'Plain', 'http://gpu.example.test:9000/v1');
  const LOCAL = provider('local-x', 'Local', 'http://127.0.0.1:9100/v1');
  const SAFE = provider('safe-x', 'Safe', 'https://safe.example.test/v1');

  it('http:// to another computer: the warning line in amber (palette.warning), the address line in teal (palette.path), in both steps; loopback and https: no warning', async () => {
    const { ctx, send, frame } = startApp([PLAIN, LOCAL, SAFE], 'safe-x');
    await handleCommand('login', [], ctx);
    let { text, styles } = frame();
    const warn = rowOf(text, 'warning: http://gpu.example.test:9000');
    expect(warn).toBeGreaterThan(0);
    expect(`${text[warn]} ${text[warn + 1]}`.trim()).toBe('warning: http://gpu.example.test:9000 is http:// and not on this computer: a key sent there travels unencrypted.');
    expect(styles[warn][0]).toBe(palette.warning);
    expect(styles[warn][8]).toBe(palette.warning);
    const address = rowOf(text, 'Key for Plain: bound to');
    expect(styles[address][0]).toBe(palette.path);
    expect(palette.warning).not.toBe(palette.warningToast);
    send(ENTER);
    ({ text, styles } = frame());
    const inKeyStep = rowOf(text, 'warning: http://gpu.example.test:9000');
    expect(inKeyStep).toBeGreaterThan(rowOf(text, 'Enter API Key for Plain'));
    expect(styles[inKeyStep][0]).toBe(palette.warning);
    send(ESC);
    const titleRow = rowOf(frame().text, 'Select Provider');
    send(DOWN);
    ({ text } = frame());
    expect(text.some((t) => t.startsWith('Key for Local: bound to http://127.0.0.1:9100'))).toBe(true);
    expect(text.some((t) => t.startsWith('warning:'))).toBe(false);
    // the panel keeps the rows of the item that needs the most, so the title and the list do not jump while the mark moves
    expect(rowOf(text, 'Select Provider')).toBe(titleRow);
    send(DOWN);
    ({ text } = frame());
    expect(text.some((t) => t.startsWith('warning:'))).toBe(false);
    expect(rowOf(text, 'Select Provider')).toBe(titleRow);
  });

  it('on a short terminal the window gets what is left, so the hint stays on the last row', async () => {
    const { ctx, send, frame } = startApp(MANY, 'p01-x');
    await handleCommand('login', [], ctx);
    for (let i = 0; i < 12; i++) send(DOWN);
    const { text } = frame(80, 16);
    expect(text[15].startsWith(`${UP_DOWN} Navigate`)).toBe(true);
    expect(text.filter((t) => t.startsWith(`${ARROW} `))).toEqual([`${ARROW} Provider 13`]);
    expect(`${text[rowOf(text, 'Select Provider') + 1]} ${text[rowOf(text, 'Select Provider') + 2]}`).toContain(`${originOfItem(12)},`);
  });

  // Codeep 4.0 (O16): no key is ever uploaded to codeep.dev, so the note under the title says where the key is bound and nothing about an account.
  it('the note says only where the key is bound: no upload, no Codeep account', async () => {
    const DEEP = provider('deepseek', 'Deep', 'https://api.deepseek.com/v1');
    const { ctx, send, frame } = startApp([DEEP, SAFE], 'deepseek');
    await handleCommand('login', [], ctx);
    const words = (): string => frame(160).text.slice(0, 24).join(' ');
    expect(words()).toContain('Key for Deep: bound to https://api.deepseek.com, and requests send it only there.');
    send(DOWN);
    expect(words()).toContain('Key for Safe: bound to https://safe.example.test, and requests send it only there.');
    expect(words()).not.toMatch(/codeep account|Codeep account|Sync API Keys/);
  });

  it('a long origin is cut in the MIDDLE: its start and the end of the host stay on one line', async () => {
    const host = `https://${'a'.repeat(40)}.${'b'.repeat(40)}.end-of-host.example`;
    const { ctx, frame } = startApp([provider('long-x', 'Long', `${host}/v1`)], 'long-x');
    await handleCommand('login', [], ctx);
    const { text } = frame();
    const line = text.find((t) => t.includes(ELLIPSIS));
    expect(line).toBeDefined();
    expect(line!.startsWith('https://')).toBe(true);
    expect(line).toContain('end-of-host.example,');
    expect(line!.length).toBeLessThanOrEqual(79);
  });

  it('a refused item: the refusal under the title in amber, Enter does nothing new, Up and Down still move the mark', async () => {
    const RESP = provider('resp-x', 'Resp', 'https://resp.example.test/v1', { protocols: [{ protocol: 'openai-responses', baseUrl: 'https://resp.example.test/v1' }] });
    const FAR = provider('far-x', 'Far', `https://${'c'.repeat(4100)}.example.test/v1`);
    const { ctx, send, frame, internals, notices } = startApp([RESP, FAR, SAFE], 'safe-x');
    await handleCommand('login', [], ctx);
    let { text, styles } = frame(200);
    const refusal = rowOf(text, 'Resp cannot be selected');
    expect(text[refusal]).toBe(`Resp cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`);
    expect(styles[refusal][0]).toBe(palette.warning);
    send(ENTER);
    expect(internals.loginStep).toBe('provider');
    expect(internals.loginOpen).toBe(true);
    send(DOWN);
    ({ text, styles } = frame(200));
    const far = rowOf(text, 'Far has no address');
    expect(text[far]).toBe('Far has no address a key can be bound to. Change it with: codeep provider set-url far-x "<address>"');
    expect(styles[far][0]).toBe(palette.warning);
    send(ENTER);
    expect(internals.loginStep).toBe('provider');
    send(UP);
    expect(rowOf(frame(200).text, 'Resp cannot be selected')).toBe(refusal);
    expect(notices).toEqual([]);
    expect(config.get('provider')).toBe('safe-x');
  });

  it('a refusal on the status bar (a switch while a run is going) is painted in the amber role, not the warning-toast role', async () => {
    const { ctx, send, internals } = startApp([SAFE, PLAIN], 'safe-x', { runGoing: true, stubWarn: false });
    await handleCommand('login', [], ctx);
    send(DOWN);
    send(ENTER);
    send('sk-plain-0123456789');
    send(ENTER);
    await vi.waitFor(() => expect(internals.notification).toBe(RUN_GOING));
    Object.assign(internals.screen, { width: 100, height: 40 });
    internals.screen.buffer = (internals.screen.createEmptyBuffer as () => Cell[][]).call(internals.screen);
    internals.renderStatusBar(0, 100, false);
    const row = internals.screen.buffer[0];
    expect(row.map((c) => c.char).join('').trimEnd()).toBe(` ${RUN_GOING}`);
    expect(row[1].style).toBe(palette.warning);
    expect(row[RUN_GOING.length].style).toBe(palette.warning);
    expect(config.get('provider')).toBe('safe-x');
  });
});

describe('/login: an empty registry, an empty panel, and the Telegram token (step 3.5c3b L1, L2)', () => {
  it('an empty registry: the sentence, no panel, nothing thrown; an empty panel takes keys and draws without throwing', async () => {
    const { app, ctx, send, frame, internals, notices } = startApp([], 'none');
    await handleCommand('login', [], ctx);
    expect(internals.loginOpen).toBe(false);
    expect(notices).toEqual([emptyRegistrySentence()]);
    const answered = vi.fn();
    app.showLogin([], answered);
    for (const key of [DOWN, UP, ENTER]) send(key);
    expect(() => frame()).not.toThrow();
    expect(internals.loginOpen).toBe(true);
    expect(answered).not.toHaveBeenCalled();
    send(ESC);
    expect(internals.loginOpen).toBe(false);
  });

  it('the Telegram token: no address line in the key step, the hint says Esc Cancel, and Esc CLOSES the panel with no answer', async () => {
    const { app, send, frame, internals } = startApp([provider('safe-x', 'Safe', 'https://safe.example.test/v1')], 'safe-x');
    const answered = vi.fn();
    app.showSecret('Paste your Telegram bot token (from @BotFather)', answered);
    const { text } = frame();
    const heading = rowOf(text, 'Paste your Telegram bot token');
    expect(text[heading + 1]).toBe('');
    expect(text[heading + 2]).toBe('Key: (type your API key)');
    expect(text.some((t) => t.includes('bound to'))).toBe(false);
    expect(text.some((t) => t.endsWith(`Enter Submit ${DOT} Esc Cancel`))).toBe(true);
    send(ESC);
    expect(internals.loginOpen).toBe(false);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(answered).toHaveBeenCalledWith(null);
    expect(text.some((t) => t.startsWith('Select Provider'))).toBe(false);
  });

  it('the Telegram token never gets the empty Enter of an optional key (critic N8): an empty Enter is "too short"', async () => {
    const { app, send, internals } = startApp([provider('safe-x', 'Safe', 'https://safe.example.test/v1')], 'safe-x');
    const answered = vi.fn();
    app.showSecret('Paste your token', answered);
    send(ENTER);
    expect(answered).not.toHaveBeenCalled();
    expect((internals as unknown as { loginError: string }).loginError).toBe('API key too short (min 10 characters)');
  });
});

describe('/logout: the panel holds its list window, "Logout from all providers", "Cancel" and the hint (step 3.5c3b L5)', () => {
  const TEN = MANY.slice(0, 10);
  afterEach(async () => { for (const p of TEN) await clearApiKey(p.id); });

  it('at 80 x 24 with 10 providers with keys: a window of 7 that follows the mark, the two options and the hint with (a-b/n) all on screen', async () => {
    const { setApiKey } = await import('../config/index');
    for (let i = 0; i < TEN.length; i++) await setApiKey(`sk-logout-${two(i)}-0123456789`, TEN[i].id, originOfItem(i));
    const { ctx, send, frame } = startApp(TEN, 'p01-x');
    await handleCommand('logout', [], ctx);
    const at = (marked: string, footer: string, first: number) => {
      const { text } = frame();
      const title = rowOf(text, 'Select provider to logout:');
      expect(title, marked).toBe(11); // the panel is 14 rows: rows 10..23
      const window = text.slice(title + 2, title + 9);
      expect(window.map((t) => t.replace(/^(\S+ )?/, '').replace(' (current)', '').trim()), marked).toEqual(TEN.slice(first, first + 7).map((p) => (p.name as string)));
      expect(text[title + 9].trim().endsWith('Logout from all providers'), marked).toBe(true);
      expect(text[title + 10].trim().endsWith('Cancel'), marked).toBe(true);
      expect(text[23], marked).toBe(`${UP_DOWN} Navigate ${DOT} Enter Select ${DOT} Esc Cancel ${footer}`);
      expect(text.filter((t) => t.startsWith(`${ARROW} `)).map((t) => t.slice(2).replace(' (current)', '')), marked).toEqual([marked]);
    };
    at('Provider 01', '(1-7/10)', 0);
    for (let i = 0; i < 5; i++) send(DOWN);
    at('Provider 06', '(3-9/10)', 2);
    for (let i = 0; i < 4; i++) send(DOWN);
    at('Provider 10', '(4-10/10)', 3);
    send(DOWN);
    at('Logout from all providers', '(4-10/10)', 3);
    send(DOWN);
    at('Cancel', '(4-10/10)', 3);
  });
});

describe('a sentence longer than the status bar is shown whole, in the chat (the placement rule of this step)', () => {
  it('bearer-optional with an empty Enter: the sentence is a system message, every word of it drawn in the chat at 80 columns', async () => {
    const OPT = provider('opt-x', 'Name of opt-x', 'https://opt.example.test/v1', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://opt.example.test/v1', auth: 'bearer-optional' }] });
    const { app, ctx, send, frame } = startApp([provider('safe-x', 'Safe', 'https://safe.example.test/v1'), OPT], 'safe-x');
    await handleCommand('login', [], ctx);
    send(DOWN);
    send(ENTER);
    const { text } = frame();
    expect(text.some((t) => t.startsWith('API key for Name of opt-x (optional)'))).toBe(true);
    send(ENTER);
    const sentence = 'Name of opt-x: no key stored; requests to https://opt.example.test go without one. Switched to it.';
    expect(sentence.length).toBeGreaterThan(72);
    await vi.waitFor(() => expect(app.getMessages().map((m) => m.content)).toContain(sentence));
    expect(app.getMessages().find((m) => m.content === sentence)?.role).toBe('system');
    const drawn = frame(80, 24).text.map((t) => t.trim()).join(' ').replace(/\s+/g, ' ');
    expect(drawn).toContain(sentence);
  });
});

describe('Compact provider access', () => {
  it('keeps the HTTP destination, warning and masked field visible at 40 × 10', async () => {
    const { ctx, send, frame } = startApp([provider('plain-x', 'Plain', 'http://gpu.example.test:9000/v1')], 'plain-x');
    await handleCommand('login', [], ctx);
    expect(frame(40, 10).text.join('\n')).toContain('→ Plain');
    send(ENTER);
    for (const char of 'demo') send(char);
    const screen = frame(40, 10).text.join('\n');
    expect(screen).toContain('http://gpu.example.test:9000');
    expect(screen).toContain('unencrypted');
    expect(screen).toContain('Key: ****');
    expect(screen).not.toContain('demo');
    expect(screen).toContain('Esc Back');
  });

  it('keeps both sign-out actions and the hint visible while scrolling', () => {
    const { app, send, frame } = startApp(MANY, 'p01-x');
    app.showLogoutPicker(MANY.map(({ id, name }) => ({ id, name, isCurrent: false })), () => {});
    for (let i = 0; i < MANY.length; i++) send(DOWN);
    const rows = frame(40, 10).text;
    expect(rows).toContain('→ Logout from all providers');
    expect(rows).toContain('  Cancel');
    expect(rows[9]).toContain('Esc');
  });
});
