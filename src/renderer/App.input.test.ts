import { describe, expect, it, vi, afterEach } from 'vitest';
import { App } from './App';
import { PASTE_END_WAIT_MS } from './Input';

/**
 * What the chat input does with a read from the terminal, end to end: the
 * App's real Input parses the chunk and the App acts on the keys. Found on
 * the Omarchy box with tmux: `send-keys "/skills bundles" Enter` showed
 * "/skills bundlesm" and sent nothing, and after `send-keys -l "<a long
 * prompt>"` the first Enter did nothing visible — a paste dialog had opened
 * below the status bar and that Enter only took the text into the input.
 */

type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown>;
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
  editor: { getValue: () => string };
  pasteDialog: { open: boolean; info: { fullText: string } | null };
};

let running: App | null = null;

function startApp() {
  const onSubmit = vi.fn(async (_text: string) => {});
  const onCommand = vi.fn();
  const onExit = vi.fn();
  const app = new App({
    onSubmit,
    onCommand,
    onExit,
    getStatus: () => ({
      version: '3.9.1', provider: 'Z.AI', model: 'glm-5.3', agentMode: 'off',
      projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0,
    }),
  });
  const internals = app as unknown as Internals;
  // Keep the Screen off stdout and the Input off the real stdin; the Input's
  // own parser (feed) is what is under test.
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) {
    vi.spyOn(internals.screen, method).mockImplementation(() => {});
  }
  for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
  app.start();
  running = app;
  const send = (chunk: string) => internals.input.feed(chunk);
  return { app, internals, send, onSubmit, onCommand, onExit };
}

afterEach(async () => {
  // Let renders scheduled by the keys run against the stubbed Screen.
  await new Promise(resolve => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.restoreAllMocks();
});

describe('the chat input and one read from the terminal', () => {
  it('sends text that arrives together with its Enter', () => {
    const { internals, send, onSubmit } = startApp();
    send('what is 2 + 2?\r');
    expect(onSubmit).toHaveBeenCalledWith('what is 2 + 2?');
    expect(internals.editor.getValue()).toBe('');
  });

  it('runs a command that arrives together with its Enter', () => {
    const { internals, send, onCommand } = startApp();
    send('/skills bundles\r');
    expect(onCommand).toHaveBeenCalledWith('skills', ['bundles']);
    expect(internals.editor.getValue()).toBe('');
  });

  it('sends a long one-line paste on the first Enter after it', () => {
    const { internals, send, onSubmit } = startApp();
    const prompt = 'Use the omarchy skill: which of its files covers theming, and what is its first heading? Answer in one short line.';
    expect(prompt.length).toBeGreaterThan(100);
    send(prompt);
    expect(internals.pasteDialog.open).toBe(false);
    expect(internals.editor.getValue()).toBe(prompt);
    send('\r');
    expect(onSubmit).toHaveBeenCalledWith(prompt);
  });

  it('sends a long line that arrives together with its Enter', () => {
    const { send, onSubmit } = startApp();
    const prompt = 'x'.repeat(300);
    send(prompt + '\r');
    expect(onSubmit).toHaveBeenCalledWith(prompt);
  });

  it('still asks about a multi-line paste, and sends nothing', () => {
    const { internals, send, onSubmit } = startApp();
    send('\x1b[200~line 1\rline 2\rline 3\rline 4\r\x1b[201~');
    expect(internals.pasteDialog.open).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('takes text and Enter that arrive together as the reply while the agent runs', () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const onStopAgent = vi.fn();
      const { app, internals, send, onSubmit } = startApp();
      (app as unknown as { options: { onStopAgent: () => void } }).options.onStopAgent = onStopAgent;
      app.setAgentRunning(true);
      send('f');
      send('ix it\r');
      expect(onStopAgent).toHaveBeenCalledTimes(1);
      expect(internals.editor.getValue()).toBe('fix it');
      app.setAgentRunning(false);
      vi.advanceTimersByTime(100);
      expect(onSubmit).toHaveBeenCalledWith('fix it');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps no carriage return from a clipboard paste in the input', () => {
    const { app, internals } = startApp();
    app.handlePaste('first\r\nsecond');
    expect(internals.editor.getValue()).toBe('first\nsecond');
  });
});

// A bracketed paste that pauses part-way for longer than PASTE_END_WAIT_MS:
// the first part is handed over, the rest comes later. Before, the rest was
// read as typed keys, so its line breaks were Enters and sent a broken part
// of the paste — the review's three cases below.
describe('a paste whose end marker is late', () => {
  function startPausedPaste() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const onStopAgent = vi.fn();
    const started = startApp();
    (started.app as unknown as { options: { onStopAgent: () => void } }).options.onStopAgent = onStopAgent;
    const pause = () => vi.advanceTimersByTime(PASTE_END_WAIT_MS + 100);
    return { ...started, onStopAgent, pause };
  }

  afterEach(() => { vi.useRealTimers(); });

  it('(a) goes into the input whole, line breaks and all, and sends nothing', () => {
    const { internals, send, pause, onSubmit } = startPausedPaste();
    send('\x1b[200~line1\rline2\r');
    pause();
    send('line3\rline4\r\x1b[201~');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(internals.pasteDialog.open).toBe(false);
    expect(internals.editor.getValue()).toBe('line1\nline2\nline3\nline4');
  });

  it('(b) joins the paste dialog the first part opened, and Enter adds all of it', () => {
    const { internals, send, pause, onSubmit } = startPausedPaste();
    const first = 'x'.repeat(120);
    send(`\x1b[200~${first}\rline2\r`);
    pause();
    expect(internals.pasteDialog.open).toBe(true);
    // The rest in several reads, as a slow link delivers it.
    send('line3\r');
    pause();
    send('line4\r');
    send('line5\x1b[201~');
    expect(internals.pasteDialog.info?.fullText).toBe(`${first}\nline2\nline3\nline4\nline5`);
    expect(onSubmit).not.toHaveBeenCalled();

    send('\r');
    expect(internals.pasteDialog.open).toBe(false);
    expect(internals.editor.getValue()).toBe(`${first}\nline2\nline3\nline4\nline5`);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('(b) is not taken as the dialog\'s answer when the rest is one letter', () => {
    const { internals, send, pause } = startPausedPaste();
    const first = 'x'.repeat(120);
    send(`\x1b[200~${first}\rline2\r`);
    pause();
    expect(internals.pasteDialog.open).toBe(true);
    send('n\x1b[201~');
    expect(internals.pasteDialog.open).toBe(true);
    expect(internals.pasteDialog.info?.fullText).toBe(`${first}\nline2\nn`);
  });

  it('ends at a Ctrl+C pressed on its own, which quits as it always does', () => {
    const { send, pause, onExit, onSubmit } = startPausedPaste();
    send('\x1b[200~line1\rline2\r');
    pause();
    send('line3');
    send('\x03');
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('(c) neither stops the agent nor sends anything while it runs', () => {
    const { app, internals, send, pause, onSubmit, onStopAgent } = startPausedPaste();
    app.setAgentRunning(true);
    send('\x1b[200~line1\rline2\r');
    pause();
    send('line3\rline4\r\x1b[201~');
    expect(onStopAgent).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(internals.editor.getValue()).toBe('line1\nline2\nline3\nline4');
    app.setAgentRunning(false);
  });
});

// /settings text fields took one character per event. A paste, or a value
// typed ahead and read together with its Enter, is one text event: it was
// dropped, and the Enter saved what the field held before.
// The field was `customBaseUrl` until step 3.6a took that setting out of /settings (the migration wrote it into providers.json); `ollamaKeepAlive` is another free text field.
// Since step 3.5c3a it is a row of kind ollama: the panel is opened with those rows, and the setting is put back after each test.
describe('a /settings field and one read from the terminal', () => {
  let savedKeepAlive: unknown;
  afterEach(async () => {
    const { config } = await import('../config/index');
    config.set('ollamaKeepAlive', savedKeepAlive as string);
  });

  async function editTextField() {
    const { config } = await import('../config/index');
    const { settingsFor } = await import('./components/Settings');
    savedKeepAlive = config.get('ollamaKeepAlive');
    config.set('ollamaKeepAlive', '');
    const started = startApp();
    const rows = settingsFor('ollama');
    started.app.showSettings(rows);
    (started.internals as unknown as { settingsState: { selectedIndex: number } }).settingsState.selectedIndex =
      rows.findIndex(s => s.key === 'ollamaKeepAlive');
    started.send('\r'); // edit the field
    return { ...started, config };
  }

  it('saves a value that arrives together with its Enter', async () => {
    const { send, config } = await editTextField();
    send('http://localhost:8080/v1\r');
    expect(config.get('ollamaKeepAlive')).toBe('http://localhost:8080/v1');
  });

  it('takes a bracketed paste whole, and saves it on the Enter after it', async () => {
    const { send, config } = await editTextField();
    send('\x1b[200~http://gpu-box:8000/v1\n\x1b[201~');
    expect(config.get('ollamaKeepAlive')).toBe('');
    send('\r');
    expect(config.get('ollamaKeepAlive')).toBe('http://gpu-box:8000/v1');
  });
});

describe('Chat frame and pickers', () => {
  function chat(width: number, height: number) {
    const { app, internals, send } = startApp();
    const screen = internals.screen as unknown as { width: number; height: number; buffer: { char: string }[][] };
    Object.assign(screen, { width, height });
    const rows = () => {
      app.render();
      return screen.buffer.map(row => row.map(c => c.char).join(''));
    };
    return { app, rows, send };
  }

  it('shows temporary recovery help without sending the notice to chat', () => {
    const { app, rows } = chat(40, 10);
    app.notifyWarn('Error: API key not configured');
    const page = rows().join('\n');
    expect(page).toContain('API key not configured');
    expect(page).toContain('/login');
    expect(app.getMessages()).toEqual([]);
    app.notify('Saved');
    expect(rows().join('\n')).not.toContain('/login');
    expect(rows()[9]).toContain('Saved');
  });

  it('keeps the recovery command visible and escapes controls in provider notices', () => {
    const { app, rows } = chat(40, 10);
    app.notifyWarn('Error: Remote \x1b[8m rejected the request. ' + 'Detail. '.repeat(30) + 'Try /provider.');
    const page = rows().join('\n');
    expect(page).toContain('\\x1b[8m');
    expect(page).toContain('/provider');
    expect(page).not.toContain('/login');
  });

  it('opens the command palette with / and keeps the selected command visible after scrolling', () => {
    const { rows, send } = chat(40, 10);
    send('/');
    expect(rows().join('\n')).toContain('Command palette');
    for (let i = 0; i < 10; i++) send('\x1b[B');
    const page = rows();
    expect(page.join('\n')).toContain('11 / ');
    expect(page.some(row => row.includes('❯') && row.includes('/'))).toBe(true);
    expect(page[9]).toContain('Esc Close');
  });

  it('keeps filenames, parent folders and Tab visible on a short terminal', () => {
    const { app, rows, send } = chat(40, 10);
    const items = Array.from({ length: 14 }, (_, i) => {
      const detail = `src/components/feature-${i}`;
      const label = `${detail}/index.ts`;
      return { label, insertPath: label, detail };
    });
    Object.assign(app, { mention: { open: true, items, index: 0, atStart: 0 } });
    for (let i = 0; i < 13; i++) send('\x1b[B');
    const page = rows();
    expect(page.join('\n')).toContain('14 / 14');
    expect(page.find(row => row.includes('❯') && row.includes('@index'))).toMatch(/@index.ts.*feature-13\//);
    expect(page[9]).toContain('Tab Insert   Esc Close');
    send('\t');
    expect(rows().join('\n')).not.toContain('Add file to context');
  });

  it('filters models by description, displays an empty state and keeps selection distinct from current', () => {
    const { app, rows, send } = chat(100, 16);
    const pick = vi.fn();
    const items = [{ key: 'a', label: 'Alpha' }, { key: 'b', label: 'Beta', description: 'Coding' }];
    app.showSelect('Select model', items, 'a', pick, 'model');
    send('\x1b[B');
    expect(rows().find(row => row.includes('Alpha'))).toContain('Current');
    expect(rows().find(row => row.includes('❯') && row.includes('Beta'))).toContain('Coding');
    send('z');
    expect(rows().join('\n')).toContain('No matches');
    send('\x7f');
    send('c');
    expect(rows().join('\n')).not.toContain('Alpha');
    send('\r');
    expect(pick).toHaveBeenCalledWith(items[1]);
  });

  it('searches help by command and clears the query before exiting', () => {
    const { rows, send } = chat(80, 24);
    send('/help provider add\r');
    expect(rows().join('\n')).toContain('/provider add');
    send('\x1b');
    expect(rows().join('\n')).toContain('General');
    for (const key of '/keyboard') send(key);
    expect(rows().join('\n')).toContain('Keyboard Shortcuts');
    send('\x1b');
    send('q');
    expect(rows().join('\n')).not.toContain('Keyboard Shortcuts');
  });

  it('pages to the last status row at the smallest supported size', () => {
    const { rows, send } = chat(40, 10);
    send('/status \r');
    expect(rows().join('\n')).toContain('Connection');
    for (let i = 0; i < 6; i++) { send('\x1b[6~'); rows(); }
    const last = rows().join('\n');
    expect(last).toContain('40 × 10');
    expect(last).toContain('Esc Close');
    send('q');
    expect(rows().join('\n')).not.toContain('40 × 10');
  });

  const sessions = [
    { name: 'first', title: 'Checkout', messageCount: 6, createdAt: '2026-03-04' },
    { name: 'second', title: 'Android build', messageCount: 4, createdAt: '2026-03-03' },
  ];

  it('resumes a filtered result by ID without triggering N or D in the search', () => {
    const { app, rows, send } = chat(40, 10);
    const pick = vi.fn(), remove = vi.fn();
    app.showSessionPicker(sessions, pick, remove);
    Object.assign(app, { questionShownAt: 0 });
    for (const key of '/and') send(key);
    const page = rows().join('\n');
    expect(page).toContain('Android build');
    expect(page).not.toContain('Checkout');
    expect(page).toContain('ID · second');
    send('\r');
    expect(pick).toHaveBeenCalledWith('second');
    expect(remove).not.toHaveBeenCalled();
  });

  it('clears an empty search before closing without changing the current chat', () => {
    const { app, rows, send } = chat(80, 24);
    const pick = vi.fn();
    app.showSessionPicker(sessions, pick, undefined, 'first');
    Object.assign(app, { questionShownAt: 0 });
    send('/');
    send('z');
    expect(rows().join('\n')).toContain('No matches');
    send('\x1b');
    expect(rows().join('\n')).toContain('Current · first');
    send('\x1b');
    expect(rows().join('\n')).not.toContain('Current · first');
    expect(pick).not.toHaveBeenCalled();
  });

  it('offers a new conversation with no saved sessions', () => {
    const { app, rows, send } = chat(40, 10);
    const pick = vi.fn();
    app.showSessionPicker([], pick, undefined, 'first');
    Object.assign(app, { questionShownAt: 0 });
    expect(rows().join('\n')).toContain('No saved sessions');
    send('n');
    expect(pick).toHaveBeenCalledWith(null);
  });

  it('keeps the reply, latest activity and stop shortcut separate at 40 × 10', () => {
    const { app, rows } = chat(40, 10);
    app.setAgentRunning(true);
    for (let n = 1; n <= 5; n++) app.addAgentLog('✓ Read file' + n);
    const page = rows();
    expect(page[1]).toContain('Reply to agent');
    expect(page[3]).toContain('AGENT');
    expect(page[7]).toContain('file5');
    expect(page[9]).toContain('Esc to stop');
    app.setAgentRunning(false);
  });

  it('only uses spare space for welcome art; resizing never costs a notice or a shortcut', () => {
    const { app, rows } = chat(40, 10);
    app.addMessage({ role: 'welcome', content: 'Codeep v1  ·  A  ·  M\n\n  Project  /repo\n  ⚠  Agent Mode ON\n\n  /help  ·  Esc cancel' });
    const compact = rows();
    expect(compact[0]).toContain('Codeep v1');
    expect(compact[3]).toContain('Agent Mode ON');
    expect(compact[5]).toContain('/help');
    expect(compact[7]).toContain('Deep Bot · Ready');
    expect(compact[8]).toContain('❯');
    expect(compact[9]).toContain('glm-5.3');
    const screen = (app as unknown as { screen: object }).screen;
    Object.assign(screen, { width: 80, height: 24 });
    const roomy = rows();
    expect(roomy.slice(2, 7).join('')).toMatch(/[▀▄█]/);
    expect(roomy.join('\n')).toContain('Agent Mode ON');
    expect(roomy[21]).toContain('Deep Bot · Ready');
    expect(app.getChatHistory()).toEqual([]);
  });

  it.each([[40, 10], [140, 40]])('keeps the action, its safe target and the keys visible over a run at %ix%i', (w, h) => {
    const { app, rows } = chat(w, h);
    app.setAgentRunning(true);
    app.showConfirm({ title: 'Confirm Action', target: 'echo 界\x1b[8m\nend',
      message: ['Review the command', '', '  execute_command', '  echo 界', '', 'Allow this action?'],
      confirmLabel: 'Allow', cancelLabel: 'Deny', onConfirm: vi.fn() });
    const confirm = rows().join('\n');
    expect(confirm).toContain('[▪ ▪] Deep Bot · Your turn');
    expect(confirm).toContain('Review: echo 界\\x1b[8m\\x0aend');
    expect(confirm).toContain('► Deny');
    expect(confirm).toContain('Esc cancel');
    expect(confirm).not.toContain('Reply to agent');
    app.dismissConfirm();
    app.showPermission('/tmp/界\u202efile', true, vi.fn());
    const permission = rows().join('\n');
    expect(permission).toContain('Your turn');
    expect(permission).toContain('Choose access: /tmp/界\\u202efile');
    expect(permission).toContain('No Access');
    expect(permission).toContain('Esc skip');
  });

  it('does not keep Node alive or overwrite a later outcome with the success timeout', () => {
    const { app, rows } = chat(80, 24);
    const state = app as unknown as { successTimeout?: NodeJS.Timeout };
    app.setAgentRunning(true);
    app.setAgentRunning(false, 'success');
    expect(state.successTimeout?.hasRef()).toBe(false);
    app.setAgentRunning(true);
    app.setAgentRunning(false, 'error');
    expect(state.successTimeout).toBeUndefined();
    expect(rows()[21]).toContain('Error');
  });

  it('leaves the composer available for a clarification', () => {
    const { app, rows } = chat(40, 10);
    app.setLoading(true);
    app.setAwaitingClarification(true);
    expect(rows().join('\n')).toContain('Answer above or type "proceed"');
    expect(rows()[7]).toContain('Your turn');
    app.setAwaitingClarification(false);
    expect(rows()[7]).toContain('Ready');
  });

  it('uses the live stream, result and confirmation; Esc is not success', () => {
    const { app, rows, send } = chat(80, 24);
    const badge = () => rows().find(row => row.includes('Deep Bot ·'));
    app.startStreaming();
    expect(badge()).toContain('Thinking');
    app.addStreamChunk('Hi!');
    expect(badge()).toContain('Working');
    app.endStreaming();
    expect(badge()).toContain('Ready');
    app.startStreaming();
    app.endStreaming('error');
    expect(badge()).toContain('Error');
    app.startStreaming();
    send('\x1b');
    expect(badge()).toContain('Ready');
    app.showConfirm({ title: 'Apply changes?', message: ['Review the edit.'], onConfirm: () => {} });
    expect(badge()).toContain('[▪ ▪] Deep Bot · Your turn');
    expect(rows().join('\n')).toContain('Apply changes?');
    app.dismissConfirm();
    expect(badge()).toContain('Ready');
  });
});

describe('the welcome block', () => {
  it('is rewritten in place, and only when there is one', () => {
    const { app } = startApp();
    const messages = () => (app as unknown as { messages: Array<{ role: string; content: string }> }).messages;
    app.updateWelcome('nothing to update');
    expect(messages()).toEqual([]);

    app.addMessage({ role: 'welcome', content: 'Mode     Chat only' } as never);
    app.addMessage({ role: 'user', content: 'hi' });
    app.updateWelcome('Access   Read & Write');
    expect(messages().map(m => m.content)).toEqual(['Access   Read & Write', 'hi']);
  });

  // It is rewritten after every config change now (configWatch.ts), most of
  // which it does not show: a rewrite that says the same must cost nothing.
  it('is left alone when it would say the same, and stays gone after Ctrl+L', () => {
    const { app, send } = startApp();
    const internals = app as unknown as { messages: Array<{ role: string; content: string }>; messageCache: unknown[] };
    app.addMessage({ role: 'welcome', content: 'Account  codeep.dev linked' } as never);
    // What the last frame drew of it, kept until its content changes.
    internals.messageCache[0] = ['a rendered line'];
    const render = vi.spyOn(app, 'scheduleRender');

    app.updateWelcome('Account  codeep.dev linked');
    expect(internals.messageCache[0]).toEqual(['a rendered line']);
    expect(render).not.toHaveBeenCalled();

    send('\x0c'); // Ctrl+L clears the chat, the welcome with it.
    expect(internals.messages).toEqual([]);
    app.updateWelcome('Account  not linked  ·  run: codeep account');
    expect(internals.messages).toEqual([]);
  });
});
