import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, realpathSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Conf from 'conf';
import { analyzeForClarification } from '../utils/interactive';
import { PROVIDERS } from '../config/providers';
import { handleInlineConfirmKey, confirmFooter } from './handlers';
import type { ConfirmOptions } from './App';
import type { runLoginFlow } from './loginFlow';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';

/** openai at a proxy, as a providers file holds it (step 3.6a O6: until then OPENAI_BASE_URL did this; the variable is not followed any more). No approval comes with it. */
const proxyFile = () => sourceOfElements(migratedElements({ openaiBaseUrl: 'http://proxy.example.test/v1' }).elements);

// `codeep --yolo` and the launch prompt, run the way the binary runs them:
// main() reads process.argv and goes through the whole startup. The App is a
// recorder, so what the startup asked the user — and in what order the
// prompt went in — can be read back. Nothing here reaches the network, the
// keychain or a model.
const ui = vi.hoisted(() => ({
  options: null as null | Record<string, unknown>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
  /** What runAgentTask does beyond being recorded; see the mock below. */
  onRun: null as null | ((...args: unknown[]) => unknown),
}));
vi.mock('./App', () => ({
  App: class {
    constructor(options: Record<string, unknown>) {
      ui.options = options;
      return new Proxy({}, {
        get: (_target, key) => {
          // Not a thenable: something awaiting the app must not hang on it.
          if (key === 'then') return undefined;
          return (...args: unknown[]) => {
            ui.calls.push({ method: String(key), args });
            return key === 'getMessages' || key === 'getChatHistory' ? [] : undefined;
          };
        },
      });
    }
  },
}));
vi.mock('../utils/git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/git')>()),
  getGitStatus: vi.fn(() => ({ isRepo: false })),
}));
vi.mock('../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/logger')>()),
  logAppError: vi.fn(),
}));
// What the key store answers at the startup ('' = no key: the first-run login), and the login flow the startup runs then.
const startup = vi.hoisted(() => ({
  key: 'test-key',
  login: vi.fn<typeof runLoginFlow>().mockResolvedValue('configured'),
  /** Runs inside launch() after the modules are loaded and before main() starts: a place to write the config and to inject a provider source. */
  before: null as null | ((modules: { config: typeof import('../config/index'); registry: typeof import('../config/providerRegistry') }) => void),
}));
// ONE registry instance for the test, the configuration module and main(): vi.resetModules() in launch() gives the modules a
// new life but keeps the result of a mock factory, so with this mock they all read the registry the test sets a source on.
// Without it the module that '../config/index' wraps (importOriginal) and the test each end up with their own.
vi.mock('../config/providerRegistry', async (importOriginal) => importOriginal<typeof import('../config/providerRegistry')>());
vi.mock('./loginFlow', () => ({ runLoginFlow: startup.login }));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  loadAllApiKeys: vi.fn(async () => {}),
  loadApiKey: vi.fn(async () => startup.key),
  fetchOllamaModels: vi.fn(async () => null),
  setProjectPermission: vi.fn(),
  initializeAsProject: vi.fn(),
}));
vi.mock('../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/codeepCloud')>()),
  ensureDeviceRegistered: vi.fn(),
  // Startup pulls the learning preferences of a linked machine, and the
  // welcome tests below link it: unmocked, that was a real request to
  // codeep.dev with a test token.
  pullLearning: vi.fn(async () => null),
}));
vi.mock('../utils/update', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/update')>()),
  checkForUpdates: vi.fn(async () => ({ hasUpdate: false })),
}));
vi.mock('../utils/telegramCredentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/telegramCredentials')>()),
  loadTelegramInboxCredentials: vi.fn(async () => null),
}));
vi.mock('../utils/mcpRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/mcpRegistry')>()),
  registerSessionServers: vi.fn(async () => ({ registered: [], errors: [] })),
}));
// Where a submitted prompt lands with Agent Mode on (the default). `ui.onRun`
// lets a test hold the run for clarifying questions the way the real one
// does, and executeAgentTask is where the answer to them goes.
vi.mock('./agentExecution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agentExecution')>()),
  runAgentTask: vi.fn(async (...args: unknown[]) => { await ui.onRun?.(...args); }),
  executeAgentTask: vi.fn(async () => 'success'),
}));
// What the terminal tells the desktop about a question that waits, recorded.
const attention = vi.hoisted(() => ({
  waits: [] as Array<{ kind: string; what: unknown; end: () => void }>,
}));
vi.mock('./desktopAttention', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./desktopAttention')>()),
  waiting: vi.fn((kind: string, what: unknown) => {
    const end = vi.fn();
    attention.waits.push({ kind, what, end });
    return end;
  }),
}));
// Recorded, so a test can tell when startup has read the MCP config.
vi.mock('../utils/mcpConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/mcpConfig')>();
  return { ...actual, selectSessionMcpServers: vi.fn(actual.selectSessionMcpServers) };
});
// The config watch main() starts for the welcome block, kept so each test can
// stop it: fs.watchFile outlives vi.resetModules(), and a watch left over from
// an earlier launch would rewrite the welcome from that launch's state. It
// polls every 50 ms rather than every two seconds, so a write by another
// process shows within a test's wait.
const watches = vi.hoisted(() => [] as Array<{ stop(): void }>);
vi.mock('./configWatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./configWatch')>();
  return {
    ...actual,
    watchConfig: (...[target, onChange, options]: Parameters<typeof actual.watchConfig>) => {
      const watch = actual.watchConfig(target, onChange, { ...options, pollMs: 50 });
      watches.push(watch);
      return watch;
    },
  };
});

const savedArgv = process.argv;
const savedCwd = process.cwd();
let folder: string;

/** Start main.ts as `codeep <args…>` in a fresh folder that is not a repository. */
async function launch(...args: string[]) {
  process.argv = ['node', 'codeep', ...args];
  vi.resetModules();
  const config = await import('../config/index');
  const pins = await import('./agentConfirmation');
  const { runAgentTask, executeAgentTask } = await import('./agentExecution');
  const { selectSessionMcpServers } = await import('../utils/mcpConfig');
  vi.mocked(config.loadApiKey).mockClear();
  vi.mocked(config.setProjectPermission).mockClear();
  vi.mocked(config.initializeAsProject).mockClear();
  vi.mocked(runAgentTask).mockClear();
  vi.mocked(executeAgentTask).mockClear();
  const set = vi.spyOn(config.config, 'set');
  startup.before?.({ config, registry: await import('../config/providerRegistry') });
  const { main } = await import('./main');
  await main();
  return {
    config,
    set,
    pins,
    agentConfirmationMode: pins.agentConfirmationMode,
    runAgentTask: vi.mocked(runAgentTask),
    executeAgentTask: vi.mocked(executeAgentTask),
    selectSessionMcpServers: vi.mocked(selectSessionMcpServers),
  };
}

const called = (method: string) => ui.calls.filter(c => c.method === method);
const titles = () => called('showConfirm').map(c => (c.args[0] as { title: string }).title);
const userMessages = () => called('addMessage')
  .map(c => c.args[0] as { role: string; content: string })
  .filter(m => m.role === 'user')
  .map(m => m.content);

/** Every request a launch tried to send. A failed one is swallowed — the
 *  startup syncs are best-effort — so it is counted here and fails the test.
 *  Refused for the whole file, between tests too: codeepCloud retries after
 *  1 s and 2 s, and a retry that lands after its test must not find the real
 *  fetch. It counts against the test that is running then. */
const requests: string[] = [];
const refuse = async (url: unknown) => {
  requests.push(String(url));
  throw new Error(`test tried to reach ${String(url)}`);
};

afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.stubGlobal('fetch', refuse);
  // realpath: main.ts reads process.cwd(), which resolves a symlinked TMPDIR.
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-launch-')));
  process.chdir(folder);
  ui.options = null;
  ui.calls = [];
  ui.onRun = null;
  // The 30-second Ollama health check must not outlive the test.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(async () => {
  startup.key = 'test-key';
  startup.login.mockClear();
  startup.before = null;
  (await import('../config/providerRegistry')).resetProviderSource();
  for (const watch of watches.splice(0)) watch.stop();
  vi.useRealTimers();
  vi.stubGlobal('fetch', refuse);
  process.chdir(savedCwd);
  process.argv = savedArgv;
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
  expect(requests.splice(0), 'requests sent from a launch').toEqual([]);
});

describe('codeep --yolo', () => {
  it('starts without asking anything, and saves none of the answers it gave', async () => {
    const { config: stored, saveSession } = await import('../config/index');
    const before = stored.get('agentConfirmation');
    // A session to offer, so skipping the picker is a decision and not an
    // empty list.
    saveSession('yesterday', [{ role: 'user', content: 'hello' }], folder);
    const { config, set, agentConfirmationMode, pins } = await launch('--yolo');

    // No "Set as Project?", no access dialog, no session picker.
    expect(titles()).toEqual([]);
    expect(called('showPermission')).toEqual([]);
    expect(called('showSessionPicker')).toEqual([]);

    // Read & write for this process — and none of it written anywhere.
    expect(ui.options?.hasWriteAccess).toBeTypeOf('function');
    expect((ui.options?.hasWriteAccess as () => boolean)()).toBe(true);
    expect((ui.options?.hasProjectContext as () => boolean)()).toBe(true);
    expect(config.setProjectPermission).not.toHaveBeenCalled();
    expect(config.initializeAsProject).not.toHaveBeenCalled();
    expect(existsSync(join(folder, '.codeep', 'project.json'))).toBe(false);

    // Never mode and no clarifying questions for this process; the config
    // still says what it said.
    expect(agentConfirmationMode()).toBe('never');
    expect(pins.agentInteractiveMode()).toBe(false);
    // (Conf's overloads type the key as an object; it is the string here.)
    expect(set.mock.calls.map(([key]) => key as unknown)).not.toContain('agentConfirmation');
    expect(set.mock.calls.map(([key]) => key as unknown)).not.toContain('agentInteractive');
    expect(config.config.get('agentConfirmation')).toBe(before);

    // And the status bar is told, so it can say so — for as long as it holds.
    expect((ui.options?.yolo as () => boolean)()).toBe(true);
    pins.pinAgentConfirmation(null);
    expect((ui.options?.yolo as () => boolean)()).toBe(false);
  });

  it('sends a prompt after -- into a new session, as if it had been typed', async () => {
    const { runAgentTask } = await launch('--yolo', '--', 'add', 'a', 'README');

    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(userMessages()).toEqual(['add a README']);
    expect(called('setLoading').map(c => c.args[0])).toEqual([true]);
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask.mock.calls[0][0]).toBe('add a README');
    expect(titles()).toEqual([]);
  });

  it('keeps a prompt that names a subcommand a prompt', async () => {
    const { runAgentTask } = await launch('--yolo', '--', 'review');
    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(runAgentTask.mock.calls[0][0]).toBe('review');
  });
});

describe('a launch prompt without --yolo', () => {
  it('waits for the usual questions, then sends the prompt instead of offering a session', async () => {
    const { config, agentConfirmationMode, runAgentTask } = await launch('-p', 'add a README');

    // Nothing has been sent while the first question is still open.
    expect(titles()).toEqual(['Set as Project?']);
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(userMessages()).toEqual([]);

    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    expect(config.initializeAsProject).toHaveBeenCalledWith(folder);
    expect(runAgentTask).not.toHaveBeenCalled();

    // The access dialog is answered the ordinary way, and saved as before.
    const [, , answer] = called('showPermission')[0].args as [string, boolean, (level: string) => void];
    answer('write');
    expect(config.setProjectPermission).toHaveBeenCalledWith(folder, true, true);

    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(userMessages()).toEqual(['add a README']);
    expect(runAgentTask.mock.calls[0][0]).toBe('add a README');
    expect(called('showSessionPicker')).toEqual([]);
    // Without --yolo the run asks as configured.
    expect(agentConfirmationMode()).toBe(config.config.get('agentConfirmation') || 'dangerous');
    expect((ui.options?.yolo as () => boolean)()).toBe(false);
  });

  it('still offers the saved sessions to a plain `codeep`', async () => {
    const { saveSession } = await import('../config/index');
    saveSession('yesterday', [{ role: 'user', content: 'hello' }], folder);
    const { runAgentTask } = await launch();

    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('write');

    expect(called('showSessionPicker')).toHaveLength(1);
    expect(runAgentTask).not.toHaveBeenCalled();
  });
});

describe('a launch prompt in a workspace with its own MCP servers', () => {
  const writeWorkspaceServers = () => writeFileSync(join(folder, '.mcp.json'),
    JSON.stringify({ mcpServers: { tools: { command: 'tools-cmd' } } }));

  // App.showConfirm replaces an open confirm without answering it. Sent beside
  // the trust question, the run's own "Potentially Dangerous Task" took its
  // place or lost its own, and the prompt never ran.
  for (const args of [['-p', 'remove the unused files'], ['--yolo', '--', 'remove the unused files']]) {
    it(`is sent once the trust question is answered: codeep ${args.join(' ')}`, async () => {
      const { config: stored } = await import('../config/index');
      writeWorkspaceServers();
      // Access already granted, so the trust question is the only one asked.
      stored.set('projectPermissions', [
        { path: folder, readPermission: true, writePermission: true, grantedAt: new Date().toISOString() },
      ]);
      const { runAgentTask } = await launch(...args);

      await vi.waitFor(() => expect(titles()).toEqual(['Trust workspace MCP servers?']));
      expect(runAgentTask).not.toHaveBeenCalled();
      expect(userMessages()).toEqual([]);

      (called('showConfirm')[0].args[0] as { onCancel: () => void }).onCancel();
      await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
      expect(userMessages()).toEqual(['remove the unused files']);
    });
  }

  it('asks the trust question after the startup questions, not over them', async () => {
    // Raised while "Set as Project?" was up, it took that question's place,
    // and the startup waiting on that answer never went on.
    writeWorkspaceServers();
    const { runAgentTask, selectSessionMcpServers } = await launch('-p', 'add a README');

    // The MCP config is read and the trust question is ready to ask.
    await vi.waitFor(() => expect(selectSessionMcpServers).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(titles()).toEqual(['Set as Project?']);

    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('write');
    await vi.waitFor(() => expect(titles()).toEqual(['Set as Project?', 'Trust workspace MCP servers?']));
    expect(runAgentTask).not.toHaveBeenCalled();

    // Trusted: sent once their servers are started, so the run has their tools.
    (called('showConfirm')[1].args[0] as { onConfirm: () => void }).onConfirm();
    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(userMessages()).toEqual(['add a README']);
  });
});

describe('the answer to clarifying questions', () => {
  it('tells the desktop a question is waiting, until it is answered', async () => {
    ui.onRun = (task, _dryRun, _ctx, _getPending, setPending) => {
      (setPending as (v: unknown) => void)({
        originalTask: task, context: analyzeForClarification(task as string), dryRun: false,
      });
    };
    attention.waits.length = 0;
    await launch('--yolo');
    const submit = ui.options?.onSubmit as (text: string) => Promise<void>;
    await submit('refactor my waybar config');
    expect(attention.waits).toHaveLength(1);
    expect(attention.waits[0].kind).toBe('question');
    // The task as it was typed: the toast's label is made from it.
    expect(attention.waits[0].what).toEqual({ task: 'refactor my waybar config' });
    expect(attention.waits[0].end).not.toHaveBeenCalled();

    await submit('proceed');
    expect(attention.waits[0].end).toHaveBeenCalledTimes(1);
    // Nothing else is waiting.
    expect(attention.waits).toHaveLength(1);
  });

  it('runs without "Confirm Agent Task" under --yolo, as the run itself would', async () => {
    // Held for questions the way runAgentTask holds a vague task. Under --yolo
    // that takes Agent Interactive Mode switched back on in /settings, which
    // ends that pin and leaves the confirmation one in force.
    ui.onRun = (task, _dryRun, _ctx, _getPending, setPending) => {
      (setPending as (v: unknown) => void)({
        originalTask: task, context: analyzeForClarification(task as string), dryRun: false,
      });
    };
    const { config, pins, runAgentTask, executeAgentTask } = await launch('--yolo');
    const before = config.config.get('agentConfirmation');
    config.config.set('agentConfirmation', 'always');
    const submit = ui.options?.onSubmit as (text: string) => Promise<void>;

    try {
      await submit('refactor my waybar config');
      expect(runAgentTask).toHaveBeenCalledTimes(1);
      await submit('proceed');
      expect(executeAgentTask).toHaveBeenCalledTimes(1);
      expect(titles()).toEqual([]);

      // The stored 'always' once nothing is pinned, as a control.
      pins.pinAgentConfirmation(null);
      await submit('refactor my waybar config');
      await submit('proceed');
      expect(titles()).toEqual(['⚠️  Confirm Agent Task']);
      expect(executeAgentTask).toHaveBeenCalledTimes(1);
    } finally {
      config.config.set('agentConfirmation', before);
    }
  });
});

// One key answers only a question that approves no agent action and grants
// no trust. Each question main.ts asks, fed the key "y" the way the App feeds
// it, either answers or only moves the selection; its hint says which.
describe('which of the startup and follow-up questions one key answers', () => {
  /** What "y" does to a confirmation built with these options. */
  function pressY(options: ConfirmOptions): 'answers' | 'selects' {
    let answered = false;
    handleInlineConfirmKey({ key: 'y', ctrl: false, alt: false, shift: false, raw: 'y' }, {
      options,
      selection: 'no',
      setSelection: () => {},
      close: () => { answered = true; },
      render: () => {},
    });
    expect(confirmFooter(options).includes('y/n quick'), `the hint of "${options.title}"`).toBe(answered);
    return answered ? 'answers' : 'selects';
  }
  const dialog = (index: number) => called('showConfirm')[index].args[0] as ConfirmOptions;

  it('"Set as Project?" answers on one key', async () => {
    await launch();
    expect(titles()).toEqual(['Set as Project?']);
    expect(pressY(dialog(0))).toBe('answers');
  });

  it('"Trust workspace MCP servers?" waits for Enter', async () => {
    const { config: stored } = await import('../config/index');
    writeFileSync(join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { tools: { command: 'tools-cmd' } } }));
    stored.set('projectPermissions', [
      { path: folder, readPermission: true, writePermission: true, grantedAt: new Date().toISOString() },
    ]);
    await launch();
    await vi.waitFor(() => expect(titles()).toEqual(['Trust workspace MCP servers?']));
    expect(pressY(dialog(0))).toBe('selects');
    dialog(0).onCancel?.();
  });

  // The task as enhanced with the answers to clarifying questions, which
  // main.ts confirms itself.
  async function followUpDialog(mode: 'always' | 'dangerous', task: string): Promise<ConfirmOptions> {
    ui.onRun = (t, _dryRun, _ctx, _getPending, setPending) => {
      (setPending as (v: unknown) => void)({
        originalTask: t, context: analyzeForClarification(t as string), dryRun: false,
      });
    };
    const { config, pins } = await launch('--yolo');
    pins.pinAgentConfirmation(null);
    const before = config.config.get('agentConfirmation');
    config.config.set('agentConfirmation', mode);
    try {
      const submit = ui.options?.onSubmit as (text: string) => Promise<void>;
      await submit(task);
      await submit('proceed');
      expect(titles()).toHaveLength(1);
      return dialog(0);
    } finally {
      config.config.set('agentConfirmation', before);
    }
  }

  it('"Confirm Agent Task" starts a task on one key, but not one that reads as dangerous', async () => {
    const plain = await followUpDialog('always', 'refactor my waybar config');
    expect(plain.title).toBe('⚠️  Confirm Agent Task');
    expect(pressY(plain)).toBe('answers');

    ui.calls = [];
    const risky = await followUpDialog('always', 'remove my waybar config');
    expect(risky.title).toBe('⚠️  Confirm Agent Task');
    expect(pressY(risky)).toBe('selects');
  });

  it('"Potentially Dangerous Task" waits for Enter', async () => {
    const risky = await followUpDialog('dangerous', 'remove my waybar config');
    expect(risky.title).toBe('⚠️  Potentially Dangerous Task');
    expect(pressY(risky)).toBe('selects');
  });
});

// The welcome block is written before the startup questions are answered.
// On the Omarchy box it still said "Chat only · no project context" after
// "Set as Project? → Yes" and "Folder Access → Read & Write".
describe('the welcome block', () => {
  /** The welcome as it reads now: the first one added, or its latest update. */
  const welcome = () => {
    const updates = called('updateWelcome');
    if (updates.length > 0) return updates[updates.length - 1].args[0] as string;
    const added = called('addMessage').map(c => c.args[0] as { role: string; content: string })
      .find(m => m.role === 'welcome');
    return added?.content ?? '';
  };

  it('shows the access granted at startup once it is granted', async () => {
    await launch();
    // Asked, not yet answered: it does not claim a mode it cannot know.
    expect(welcome()).not.toContain('Chat only');
    expect(welcome()).not.toContain('Access');

    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('write');

    expect(welcome()).toContain(`Project  ${folder}`);
    expect(welcome()).toContain('Access   Read & Write');
    expect(welcome()).not.toContain('Chat only');
  });

  it('shows read-only access, and chat only when that was the answer', async () => {
    await launch();
    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('read');
    expect(welcome()).toContain('Access   Read Only');

    ui.calls = [];
    await launch();
    (called('showConfirm')[0].args[0] as { onCancel: () => void }).onCancel();
    expect(welcome()).toContain('Mode     Chat only');
  });

  it('follows /grant', async () => {
    await launch();
    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('read');
    expect(welcome()).toContain('Access   Read Only');

    await (ui.options?.onCommand as (command: string, args: string[]) => Promise<void>)('grant', []);
    expect(welcome()).toContain('Access   Read & Write');
  });

  it('shows read & write from the start under --yolo, which asks nothing', async () => {
    await launch('--yolo');
    expect(welcome()).toContain('Access   Read & Write');
    expect(welcome()).not.toContain('Chat only');
  });

  // Until 3.10.1 everything but the access stayed as it was at startup:
  // /provider, /model, /agent, or `codeep account` in another terminal,
  // showed only after a restart.
  describe('follows the config', () => {
    /** The config as a test found it, put back however the test ends. */
    async function keep(...keys: string[]): Promise<() => void> {
      const { config } = await import('../config/index');
      const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void };
      const saved = keys.map(key => [key, store.get(key)] as const);
      return () => { for (const [key, value] of saved) store.set(key, value); };
    }
    const refreshes = () => called('updateWelcome').length;

    it('changed by /provider and /model', async () => {
      const restore = await keep('provider', 'model', 'protocol');
      try {
        const { config } = await launch('--yolo');
        config.setProvider('openai');
        await vi.waitFor(() => expect(welcome().split('\n')[0])
          .toContain(`  ·  ${PROVIDERS.openai.name}  ·  ${PROVIDERS.openai.defaultModel}`));

        config.config.set('model', 'a-model-picked-by-hand');
        await vi.waitFor(() => expect(welcome().split('\n')[0])
          .toContain(`  ·  ${PROVIDERS.openai.name}  ·  a-model-picked-by-hand`));
      } finally {
        restore();
      }
    });

    it('changed by /agent', async () => {
      const restore = await keep('agentMode');
      try {
        const { config: stored } = await import('../config/index');
        stored.set('agentMode', 'off');
        const { config } = await launch('--yolo');
        expect(welcome()).not.toContain('Agent Mode ON');

        config.config.set('agentMode', 'on');
        await vi.waitFor(() => expect(welcome()).toContain('Agent Mode ON'));
        config.config.set('agentMode', 'off');
        await vi.waitFor(() => expect(welcome()).not.toContain('Agent Mode ON'));
      } finally {
        restore();
      }
    });

    it('in its account line, which a sync token decides and not a GitHub id', async () => {
      const restore = await keep('githubId', 'syncToken');
      try {
        const { config } = await launch('--yolo');
        expect(welcome()).toContain('Account  not linked');

        // An older link, which never got its token: `account sync` says "Not
        // linked", so the welcome must too.
        const before = refreshes();
        config.config.set('githubId', '4242');
        await vi.waitFor(() => expect(refreshes()).toBeGreaterThan(before));
        expect(welcome()).toContain('Account  not linked');

        config.config.set('syncToken', 'sync-token');
        await vi.waitFor(() => expect(welcome()).toContain('Account  codeep.dev linked'));
      } finally {
        restore();
      }
    });

    it('written by another process: `codeep account` in another terminal', async () => {
      const restore = await keep('syncToken');
      try {
        await launch('--yolo');
        expect(welcome()).toContain('Account  not linked');

        // A Conf of its own on the same file, as another `codeep` has: a real
        // atomic write, and no event in this process.
        const other = new Conf<Record<string, unknown>>({ projectName: 'codeep', cwd: process.env.CODEEP_CONFIG_DIR });
        other.set('syncToken', 'linked-in-another-terminal');
        await vi.waitFor(() => expect(welcome()).toContain('Account  codeep.dev linked'), { timeout: 3000 });
      } finally {
        restore();
      }
    });

    // The status bar shows the tier THIS model runs (providers/reasoning.ts displayTier, step 3.3a): the stored tier
    // where the model distinguishes it, otherwise the nearest one above, and nothing for 'auto' or for a model with
    // no thinking control.
    it('in the status bar: the thinking tier the model actually runs', async () => {
      const restore = await keep('provider', 'model', 'protocol', 'reasoningEffort');
      try {
        const { config } = await launch('--yolo');
        const status = () => (ui.options?.getStatus as () => { reasoningEffort?: string })().reasoningEffort;
        const use = (provider: string, model: string, tier: string) => {
          config.config.set('provider', provider);
          config.config.set('model', model);
          config.config.set('reasoningEffort', tier as 'auto');
        };
        use('anthropic', 'claude-opus-5-5', 'medium');
        expect(status()).toBe('medium');
        use('kimi', 'k3', 'medium'); // low / high / max: medium runs as high
        expect(status()).toBe('high');
        use('z.ai', 'glm-5.2', 'low'); // high / max
        expect(status()).toBe('high');
        use('kimi', 'k3', 'auto');
        expect(status()).toBeUndefined();
        use('ollama', 'llama3.2', 'max'); // no thinking control at all
        expect(status()).toBeUndefined();
      } finally {
        restore();
      }
    });

    // The totals of the status bar are priced per provider (costReport.ts, step 3.3b): Opus 5.5 recorded under a provider that
    // does not list it is not priced (3.14.0 priced it from one global table), and a flat-fee provider keeps its notional
    // cost in `estimatedCost` but not in `billableCost`.
    it('in the status bar: the cost of the session, priced under the provider each record names', async () => {
      await launch('--yolo');
      const { recordTokenUsage, createTokenScope, runWithTokenScope } = await import('../utils/tokenTracker');
      type Stats = { requestCount: number; estimatedCost: number; billableCost: number; hasFlatFeeUsage: boolean };
      const status = () => (ui.options?.getStatus as () => { tokenStats: Stats })().tokenStats;
      const usage = (prompt: number, completion: number) => ({ promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion });
      const stats = runWithTokenScope(createTokenScope(), () => {
        recordTokenUsage(usage(50000, 2000), 'claude-opus-5-5', 'anthropic'); // $0.24
        recordTokenUsage(usage(50000, 2000), 'claude-opus-5-5', 'z.ai-api'); // not listed there: no price
        recordTokenUsage(usage(1_000_000, 0), 'glm-5.3', 'z.ai'); // a plan: $1.40 notional
        return status();
      });
      expect(stats.requestCount).toBe(3);
      expect(stats.estimatedCost).toBeCloseTo(0.24 + 1.4, 9);
      expect(stats.billableCost).toBeCloseTo(0.24, 9);
      expect(stats.hasFlatFeeUsage).toBe(true);
    });

    it('shows the notice a corrected request leaves (selfCorrection -> notifyWarn), review 3.3a T-2', async () => {
      await launch('--yolo');
      const { bodyForRetry, newCorrectionRun, forgetLearned } = await import('../api/selfCorrection');
      forgetLearned();
      try {
        const retry = bodyForRetry(newCorrectionRun(), {
          providerId: 'z.ai', baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.3', protocol: 'openai-chat', status: 400,
          text: 'temperature is not supported for this model', body: { model: 'glm-5.3', temperature: 0.7 }, carriesTools: false, streaming: false,
        });
        expect(retry).not.toBeNull();
        retry!.confirm();
        const warns = called('notifyWarn').map((c) => String(c.args[0]));
        expect(warns.some((w) => w.startsWith('learned: this model does not accept temperature'))).toBe(true);
      } finally {
        forgetLearned();
      }
    });

    it('with reads alone, so a refresh never writes and never sets off another', async () => {
      const restore = await keep('provider', 'model', 'protocol');
      try {
        const { config, set } = await launch('--yolo');
        set.mockClear();

        // A provider this version does not have, as another version can leave it.
        config.config.set('provider', 'retired-provider');
        await vi.waitFor(() => expect(welcome().split('\n')[0]).toContain('  ·  retired-provider  ·  '));
        // getCurrentProvider() would have put the catalogue's first in its
        // place: a write, from inside the refresh, that starts the next one.
        expect(config.config.get('provider')).toBe('retired-provider');

        // The status bar does make that repair, on its next frame. That is one
        // more refresh, which writes nothing either.
        (ui.options?.getStatus as () => unknown)();
        await vi.waitFor(() => expect(welcome()).not.toContain('retired-provider'));
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(set.mock.calls.map(([key]) => key as unknown)).toEqual(['provider', 'provider']);
      } finally {
        restore();
      }
    });
  });
});

describe('a command line that cannot mean what it says', () => {
  it('exits with the reason instead of starting without the prompt', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);

    await expect(launch('--yolo', '-p')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('-p needs a value');
    expect(ui.options).toBeNull(); // the TUI never started
  });
});

describe('a launch prompt from a file (--prompt-file)', () => {
  // Outside the project folder: a launcher's temp file is nowhere near it.
  let drop: string;
  const SECRET = 'rotate the signing key and tell nobody';
  beforeEach(() => { drop = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-promptdrop-'))); });
  afterEach(() => { rmSync(drop, { recursive: true, force: true }); });

  const put = (name: string, text: string, mode = 0o600) => {
    const path = join(drop, name);
    writeFileSync(path, text, { mode });
    chmodSync(path, mode);
    return path;
  };
  const failing = () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    return errors;
  };

  it('sends what the file says as the first message, as `-- <prompt>` would, and removes the launcher\'s file', async () => {
    const path = put('codeep-prompt-AbC123xyz0', '  add a README with "quotes" and $HOME\n');
    const { runAgentTask } = await launch('--yolo', '--prompt-file', path);

    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(userMessages()).toEqual(['add a README with "quotes" and $HOME']);
    expect(runAgentTask.mock.calls[0][0]).toBe('add a README with "quotes" and $HOME');
    expect(called('setLoading').map(c => c.args[0])).toEqual([true]);
    expect(titles()).toEqual([]);
    expect(called('showSessionPicker')).toEqual([]);
    expect(existsSync(path)).toBe(false);
    // --yolo means what it always meant.
    expect((ui.options?.yolo as () => boolean)()).toBe(true);
  });

  it('waits for the usual questions without --yolo, then sends it instead of offering a session', async () => {
    const path = put('codeep-prompt-AbC123xyz0', 'add a README');
    const { agentConfirmationMode, config, runAgentTask } = await launch('--prompt-file=' + path);

    // The file is read before any question, so it is gone while the first is open.
    expect(titles()).toEqual(['Set as Project?']);
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(existsSync(path)).toBe(false);

    (called('showConfirm')[0].args[0] as { onConfirm: () => void }).onConfirm();
    (called('showPermission')[0].args[2] as (level: string) => void)('write');

    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(runAgentTask.mock.calls[0][0]).toBe('add a README');
    expect(called('showSessionPicker')).toEqual([]);
    expect(agentConfirmationMode()).toBe(config.config.get('agentConfirmation') || 'dangerous');
    expect((ui.options?.yolo as () => boolean)()).toBe(false);
  });

  it('keeps a leading "/" text and a leading "-v" a prompt, and a subcommand name a prompt', async () => {
    for (const text of ['/commit everything', '-v is this verbose', 'review']) {
      ui.calls = [];
      const path = put('codeep-prompt-AbC123xyz0', `${text}\n`);
      const { runAgentTask } = await launch('--yolo', '--prompt-file', path);
      await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
      expect(runAgentTask.mock.calls[0][0]).toBe(text);
      expect(userMessages()).toEqual([text]);
    }
  });

  it('leaves a file that is not a launcher\'s own where it is', async () => {
    const path = put('notes.txt', 'summarize this repository', 0o644);
    const { runAgentTask } = await launch('--yolo', '--prompt-file', path);
    await vi.waitFor(() => expect(runAgentTask).toHaveBeenCalledTimes(1));
    expect(runAgentTask.mock.calls[0][0]).toBe('summarize this repository');
    expect(existsSync(path)).toBe(true);
  });

  it('exits 1 with the reason, and starts nothing, when the file cannot be taken', async () => {
    const errors = failing();
    const cases: Array<[string, string]> = [
      [put('codeep-prompt-Writable123', SECRET, 0o666), 'written by its group or by others'],
      [join(drop, 'codeep-prompt-NotThere123'), 'cannot read the prompt file (ENOENT)'],
      [put('codeep-prompt-Empty123456', '  \n'), 'the prompt file is empty'],
      ['relative/codeep-prompt-AbC123xyz0', 'must be absolute'],
    ];
    for (const [path, reason] of cases) {
      errors.length = 0;
      ui.options = null;
      await expect(launch('--yolo', '--prompt-file', path)).rejects.toThrow('exit 1');
      const said = errors.join('\n');
      expect(said).toContain(reason);
      expect(said).toContain('Run codeep --help for usage.');
      expect(said).not.toContain(SECRET);
      // Neither the path (a buggy launcher can put the prompt there) nor the
      // launcher's file-name prefix: the message is a fixed phrase.
      expect(said).not.toContain(path);
      expect(said).not.toContain('codeep-prompt-');
      expect(ui.options).toBeNull(); // the TUI never started
    }
    // A file that was refused before it was read stays.
    expect(existsSync(join(drop, 'codeep-prompt-Writable123'))).toBe(true);
  });

  it('never echoes the path argument, even when that argument is the prompt text', async () => {
    const errors = failing();
    ui.options = null;
    await expect(launch('--yolo', '--prompt-file', SECRET)).rejects.toThrow('exit 1');
    const said = errors.join('\n');
    expect(said).toContain('must be absolute');
    expect(said).not.toContain(SECRET);
    expect(ui.options).toBeNull();
  });

  it('is in codeep --help, in one line', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    await expect(launch('--help')).rejects.toThrow('exit 0');
    const flag = lines.join('\n').split('\n').filter(l => l.includes('--prompt-file'));
    expect(flag).toHaveLength(1);
    expect(flag[0]).toMatch(/^\s*codeep --prompt-file <path>\s+The same, from a file/);
  });

  it('refuses a second prompt before it reads, or removes, the file', async () => {
    const errors = failing();
    const path = put('codeep-prompt-AbC123xyz0', 'the one in the file');
    await expect(launch('-p', 'and the one on the line', '--prompt-file', path)).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('Give the prompt once');
    expect(existsSync(path)).toBe(true);
    expect(ui.options).toBeNull();
  });
});


// Who the providers are is read from the registry (step 3.3c): the status bar name, the welcome name, the login list and the
// key check of the startup. The corpus (providers/wiring/identity.test.ts) leaves main() out because a launch costs a module
// graph per case; these tests drive it with providers the old catalogue never had, so only the registry can answer them.
describe('provider identity at the launch (step 3.3c)', () => {
  const welcome = () => {
    const updates = called('updateWelcome');
    if (updates.length > 0) return updates[updates.length - 1].args[0] as string;
    return called('addMessage').map(c => c.args[0] as { role: string; content: string }).find(m => m.role === 'welcome')?.content ?? '';
  };
  const provider = (id: string, extra: Record<string, unknown> = {}, auth?: string): Record<string, unknown> => ({
    id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, quirks: {}, families: [], request: {},
    protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1', ...(auth ? { auth } : {}) }],
    models: { list: [], endpoint: null }, ...extra,
  });
  /** The built-in providers plus these (the injected ones come last in both orders). */
  const withProviders = (extra: Array<Record<string, unknown>>) => (registry: typeof import('../config/providerRegistry')) => {
    const added = new Map(extra.map((p) => [String(p.id), p]));
    registry.setProviderSource({
      get: (id) => (added.get(id) as never) ?? registry.BUILT_IN_SOURCE.get(id),
      ids: () => [...registry.BUILT_IN_SOURCE.ids!(), ...added.keys()],
      displayOrder: () => [...registry.BUILT_IN_SOURCE.displayOrder!(), ...added.keys()],
    });
  };
  const keep = async (...keys: string[]): Promise<() => void> => {
    const { config } = await import('../config/index');
    const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void };
    const saved = keys.map(key => [key, store.get(key)] as const);
    return () => { for (const [key, value] of saved) store.set(key, value); };
  };

  it('the status bar and the welcome block name the provider as the registry does', async () => {
    const restore = await keep('provider', 'model', 'protocol');
    try {
      startup.before = ({ config, registry }) => {
        withProviders([provider('local-x', { name: 'Local X' })])(registry);
        config.config.set('provider', 'local-x');
        config.config.set('model', 'm-1');
      };
      const { config } = await launch('--yolo');
      expect((ui.options?.getStatus as () => { provider: string })().provider).toBe('Local X');
      await vi.waitFor(() => expect(welcome().split('\n')[0]).toContain('  ·  Local X  ·  m-1'));
      // a built-in provider is named by the registry too
      config.config.set('provider', 'ollama');
      expect((ui.options?.getStatus as () => { provider: string })().provider).toBe('Ollama (local)');
    } finally {
      restore();
    }
  });

  it('the status bar says Unknown when the registry holds no provider at all, and the welcome shows the stored id', async () => {
    const restore = await keep('provider', 'model', 'protocol');
    try {
      startup.before = ({ config, registry }) => {
        registry.setProviderSource({ get: () => null });
        config.config.set('provider', 'whatever');
      };
      await launch('--yolo');
      expect((ui.options?.getStatus as () => { provider: string })().provider).toBe('Unknown');
      await vi.waitFor(() => expect(welcome().split('\n')[0]).toContain('  ·  whatever  ·  '));
    } finally {
      restore();
    }
  });

  it('the first-run login lists the registry\'s providers in display order, with their key links and protocol-specific key modes', async () => {
    const restore = await keep('provider', 'model', 'protocol');
    try {
      startup.key = '';
      startup.before = ({ config, registry }) => {
        withProviders([provider('keyless-x', { description: 'd' }, 'none'), provider('linked-x', { keyUrl: 'https://keys.example.test/new' })])(registry);
        config.config.set('provider', 'anthropic');
        config.config.set('protocol', 'anthropic');
      };
      await launch('--yolo');
      expect(startup.login).toHaveBeenCalledTimes(1);
      const { providers: items } = startup.login.mock.calls[0][0];
      expect(items).toHaveLength(26);
      expect(items.slice(0, 3).map((i) => i.id)).toEqual(['anthropic', 'openai', 'openrouter']);
      expect(items.slice(-2).map((i) => i.id)).toEqual(['keyless-x', 'linked-x']);
      expect(items.find((i) => i.id === 'z.ai')).toEqual({
        id: 'z.ai', name: 'Z.AI (ZhipuAI)', description: 'GLM Coding Plan', subscribeUrl: 'https://z.ai/subscribe',
        target: { protocol: 'openai', origin: 'https://api.z.ai', keyMode: 'required' },
      });
      expect(items.find((i) => i.id === 'keyless-x')).toMatchObject({ description: 'd', target: { keyMode: 'none' } });
      expect(items.find((i) => i.id === 'linked-x')).toMatchObject({
        subscribeUrl: 'https://keys.example.test/new', target: { protocol: 'openai', origin: 'https://x.example.test', keyMode: 'required' },
      });
      expect(items.filter((i) => i.target?.keyMode === 'none').map((i) => i.id)).toEqual(['ollama', 'keyless-x']);
      expect(items.filter((i) => i.target?.keyMode === 'optional').map((i) => i.id)).toEqual(['custom']);
    } finally {
      restore();
    }
  });

  it('without a key, startup opens setup for a missing provider or a required key, not an optional key or no auth', async () => {
    const restore = await keep('provider', 'model', 'protocol');
    try {
      startup.key = '';
      for (const [stored, asks] of [['anthropic', true], ['bearer-x', true], ['keyless-x', false], ['optional-x', false], ['ollama', false], ['custom', false], ['no-such-provider', true]] as const) {
        startup.login.mockClear();
        startup.before = ({ config, registry }) => {
          withProviders([provider('bearer-x'), provider('keyless-x', {}, 'none'), provider('optional-x', {}, 'bearer-optional')])(registry);
          config.config.set('provider', stored);
          config.config.set('protocol', stored === 'anthropic' ? 'anthropic' : 'openai');
        };
        await launch('--yolo');
        expect(startup.login, stored).toHaveBeenCalledTimes(asks ? 1 : 0);
      }
    } finally {
      restore();
    }
  });
});

describe('Ollama at the launch follows the KIND of the active provider (step 3.3f K5)', () => {
  const entry = (id: string, kind: string): Record<string, unknown> => ({
    id, name: `Name of ${id}`, kind, envKey: [], flatFee: false, quirks: {}, families: [], request: {},
    protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:11434/v1', auth: 'none' }], models: { list: [], endpoint: null },
  });
  const notices = () => called('notify').map((c) => String(c.args[0]));
  /** Launch with `active` as the provider, the given providers injected, and a running Ollama (two models) behind fetchOllamaModels. */
  const launchWith = async (active: string, injected: Array<Record<string, unknown>>) => {
    startup.before = ({ config, registry }) => {
      const added = new Map(injected.map((p) => [String(p.id), p]));
      registry.setProviderSource({
        get: (id) => (added.get(id) as never) ?? registry.BUILT_IN_SOURCE.get(id),
        ids: () => [...registry.BUILT_IN_SOURCE.ids!(), ...added.keys()],
        displayOrder: () => [...registry.BUILT_IN_SOURCE.displayOrder!(), ...added.keys()],
      });
      config.config.set('provider', active);
      vi.mocked(config.fetchOllamaModels).mockReset();
      vi.mocked(config.fetchOllamaModels).mockResolvedValue([{ name: 'llama3.2' }, { name: 'qwen3' }] as never);
    };
    return launch('--yolo');
  };
  const keep = async (): Promise<() => void> => {
    const { config } = await import('../config/index');
    const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void };
    const saved = ['provider', 'model', 'protocol'].map((key) => [key, store.get(key)] as const);
    return () => { for (const [key, value] of saved) store.set(key, value); };
  };
  /**
   * The Ollama the HEALTH CHECK asks (step 3.5c2 O6: the signed request of /model over the selected entry, renderer/commands/modelListRequest.ts, no longer
   * fetchOllamaModels): installed after the launch, it answers a list while `up` and refuses the connection otherwise; every URL asked is kept (never a real request).
   */
  const ollamaBehindHealthCheck = () => {
    const state = { up: true, asked: [] as string[] };
    vi.stubGlobal('fetch', async (url: unknown) => {
      state.asked.push(String(url));
      if (!state.up) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ models: [{ name: 'llama3.2' }] }), { status: 200 });
    });
    return state;
  };

  it('a generic provider is offered a running Ollama at the start and is not health-checked', async () => {
    const restore = await keep();
    try {
      const { config } = await launchWith('openai', []);
      await vi.waitFor(() => expect(notices().some((n) => n.startsWith('Ollama detected (2 models: llama3.2, qwen3)'))).toBe(true));
      const asked = vi.mocked(config.fetchOllamaModels).mock.calls.length;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(vi.mocked(config.fetchOllamaModels).mock.calls.length).toBe(asked);
    } finally { restore(); }
  });

  it('a provider of kind ollama under ANOTHER id is not offered Ollama and IS health-checked every 30 seconds (3.5c2: /api/tags of its root, the URL named)', async () => {
    const restore = await keep();
    try {
      const { config } = await launchWith('my-local', [entry('my-local', 'ollama')]);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(config.fetchOllamaModels)).not.toHaveBeenCalled();
      expect(notices().some((n) => n.startsWith('Ollama detected'))).toBe(false);
      const ollama = ollamaBehindHealthCheck();
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(ollama.asked).toEqual(['http://localhost:11434/api/tags']));
      ollama.up = false;
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(notices()).toContain('\u26a0 Ollama is not responding at http://localhost:11434/api/tags. Check if it is still running.'));
      expect(ollama.asked).toHaveLength(2);
      // the start-up offer's unsigned request is not the health check any more
      expect(vi.mocked(config.fetchOllamaModels)).not.toHaveBeenCalled();
    } finally { restore(); }
  });

  it('a provider CALLED ollama whose kind is generic is offered Ollama like any other and is not health-checked', async () => {
    const restore = await keep();
    try {
      const { config } = await launchWith('ollama', [entry('ollama', 'generic')]);
      await vi.waitFor(() => expect(notices().some((n) => n.startsWith('Ollama detected'))).toBe(true));
      const asked = vi.mocked(config.fetchOllamaModels).mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.mocked(config.fetchOllamaModels).mock.calls.length).toBe(asked);
    } finally { restore(); }
  });

  it('the built-in ollama keeps its behaviour: no offer, a check every 30 seconds (3.5c2: its models.endpoint over the selected entry)', async () => {
    const restore = await keep();
    try {
      const { config } = await launchWith('ollama', []);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.mocked(config.fetchOllamaModels)).not.toHaveBeenCalled();
      const ollama = ollamaBehindHealthCheck();
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(ollama.asked).toEqual(['http://localhost:11434/api/tags']));
      expect(vi.mocked(config.fetchOllamaModels)).not.toHaveBeenCalled();
    } finally { restore(); }
  });
});

describe('keys at the launch are keys of (provider, origin) (step 3.4)', () => {
  const keep = async (): Promise<() => void> => {
    const { config } = await import('../config/index');
    const saved = { provider: config.get('provider'), model: config.get('model'), protocol: config.get('protocol'), openaiBase: process.env.OPENAI_BASE_URL, openaiKey: process.env.OPENAI_API_KEY };
    return () => {
      config.set('provider', saved.provider);
      config.set('model', saved.model);
      config.set('protocol', saved.protocol);
      if (saved.openaiBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = saved.openaiBase;
      if (saved.openaiKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.openaiKey;
    };
  };

  it('loads the key of the ACTIVE provider at the origin it sends to, once', async () => {
    const restore = await keep();
    try {
      startup.before = ({ config }) => { config.config.set('provider', 'z.ai'); config.config.set('protocol', 'openai'); };
      const { config } = await launch('--yolo');
      expect(vi.mocked(config.loadApiKey).mock.calls).toEqual([['z.ai', 'https://api.z.ai']]);
      // with openai at a proxy in the providers file the origin of `openai` is the proxy's, not api.openai.com (re-pinned in 3.6a: the file, no longer OPENAI_BASE_URL)
      startup.before = ({ config: c, registry }) => { registry.setProviderSource(proxyFile()); c.config.set('provider', 'openai'); c.config.set('protocol', 'openai'); };
      const second = await launch('--yolo');
      expect(vi.mocked(second.config.loadApiKey).mock.calls).toEqual([['openai', 'http://proxy.example.test']]);
    } finally {
      restore();
    }
  });

  it('the first-run login saves the key under the provider the user PICKED, at the origin that provider sends to', async () => {
    const restore = await keep();
    try {
      startup.key = '';
      delete process.env.OPENAI_API_KEY;
      startup.before = ({ config, registry }) => {
        registry.setProviderSource(proxyFile());
        config.config.set('provider', 'anthropic');
        config.config.set('protocol', 'anthropic');
      };
      const { config } = await launch('--yolo');
      expect(startup.login).toHaveBeenCalledTimes(1);
      const { providers, setApiKey } = startup.login.mock.calls[0][0];
      const picked = providers.find(p => p.id === 'openai')!;
      expect(picked.target).toEqual({ protocol: 'openai', origin: 'http://proxy.example.test', keyMode: 'required' });

      // The callback must use the displayed origin even if a fresh lookup would now return api.openai.com.
      (await import('../config/providerRegistry')).resetProviderSource();
      const key = 'sk-launch-0123456789';
      await setApiKey(key, picked.id, picked.target!.origin);
      expect(config.getApiKey('openai', 'http://proxy.example.test')).toBe(key);
      expect(config.getApiKey('openai', 'https://api.openai.com')).toBe('');
      expect(config.getApiKey('anthropic', 'http://proxy.example.test')).toBe('');
      expect(await config.clearApiKey('openai')).toBe(true);
    } finally {
      restore();
    }
  });

  it('says once, before the login screen, that a variable of the provider is set but not approved for the address, with the command; the value is nowhere', async () => {
    const restore = await keep();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      process.env.OPENAI_API_KEY = 'sk-FAKE-launch-notice-0123456789';
      startup.key = '';
      startup.before = ({ config, registry }) => { registry.setProviderSource(proxyFile()); config.config.set('provider', 'openai'); config.config.set('protocol', 'openai'); };
      await launch('--yolo');
      const lines = log.mock.calls.map((c) => String(c[0]));
      const notices = lines.filter((l) => l.includes('is set but is not approved'));
      expect(notices).toEqual([expect.stringContaining('codeep keys approve openai http://proxy.example.test OPENAI_API_KEY')]);
      expect(lines.join('\n')).not.toContain('sk-FAKE-launch-notice-0123456789');
    } finally {
      log.mockRestore();
      restore();
    }
  });

  it('the notice is about the ACTIVE provider only: another provider\'s unapproved variable is not mentioned', async () => {
    const restore = await keep();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      process.env.OPENAI_API_KEY = 'sk-FAKE-launch-notice-0123456789';
      startup.key = '';
      // openai would be unapproved at the proxy of the file, but openai is not the active provider
      startup.before = ({ config, registry }) => { registry.setProviderSource(proxyFile()); config.config.set('provider', 'z.ai'); config.config.set('protocol', 'openai'); };
      await launch('--yolo');
      expect(log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('is set but is not approved'))).toEqual([]);
    } finally {
      log.mockRestore();
      restore();
    }
  });

  it('with a key present the notice goes to the TUI (once), and a provider whose variable is approved by default (a built-in at its own address) gets none', async () => {
    const restore = await keep();
    try {
      process.env.OPENAI_API_KEY = 'sk-FAKE-launch-notice-0123456789';
      startup.key = 'test-key';
      startup.before = ({ config, registry }) => { registry.setProviderSource(proxyFile()); config.config.set('provider', 'openai'); config.config.set('protocol', 'openai'); };
      await launch('--yolo');
      expect(called('notify').map((c) => String(c.args[0])).filter((m) => m.includes('is set but is not approved'))).toHaveLength(1);
      ui.calls = [];
      startup.before = ({ config, registry }) => { registry.resetProviderSource(); config.config.set('provider', 'openai'); config.config.set('protocol', 'openai'); };
      await launch('--yolo');
      expect(called('notify').map((c) => String(c.args[0])).filter((m) => m.includes('is set but is not approved'))).toEqual([]);
    } finally {
      restore();
    }
  });
});

describe('a redirect Codeep does not follow, where the user sees it (step 3.5c2 O9)', () => {
  const provider = (id: string, kind: string, baseUrl: string): Record<string, unknown> => ({
    id, name: `Name of ${id}`, kind, envKey: [], flatFee: false, quirks: {}, families: [], request: {},
    protocols: [{ protocol: 'openai-chat', baseUrl, auth: 'none' }], models: { list: [], endpoint: null },
  });
  const keep = async (): Promise<() => void> => {
    const { config } = await import('../config/index');
    const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void };
    const saved = ['provider', 'model', 'protocol', 'agentMode'].map((key) => [key, store.get(key)] as const);
    return () => { for (const [key, value] of saved) store.set(key, value); };
  };
  const launchOn = async (injected: Record<string, unknown>) => {
    startup.before = ({ config, registry }) => {
      registry.setProviderSource({
        get: (id) => (id === injected.id ? (injected as never) : registry.BUILT_IN_SOURCE.get(id)),
        ids: () => [...registry.BUILT_IN_SOURCE.ids!(), String(injected.id)],
        displayOrder: () => [...registry.BUILT_IN_SOURCE.displayOrder!(), String(injected.id)],
      });
      config.config.set('provider', String(injected.id));
      config.config.set('protocol', 'openai');
      config.config.set('agentMode', 'off');
    };
    await launch('--yolo');
  };
  /** Every provider request answers a 302 to another origin; nothing is sent anywhere (a stub). */
  const redirectingProvider = () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: unknown) => {
      sent.push(String(url));
      return new Response(null, { status: 302, headers: { location: 'http://elsewhere.example.test/x' } });
    });
    return sent;
  };
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };

  it('TUI chat: ONE request, then "Error: <the sentence>" (main.ts handleSubmit)', async () => {
    const restore = await keep();
    try {
      await launchOn(provider('redir-x', 'generic', 'http://redir.example.test/v1'));
      const sent = redirectingProvider();
      await (ui.options?.onSubmit as (text: string) => Promise<void>)('hello there');
      expect(sent).toEqual(['http://redir.example.test/v1/chat/completions']);
      expect(called('notify').map((c) => c.args)).toContainEqual([
        'Error: Name of redir-x answered HTTP 302 with a redirect to http://elsewhere.example.test; Codeep follows a redirect only within the provider\'s address (http://redir.example.test), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url redir-x "<address>"',
        5000,
      ]);
    } finally { restore(); }
  });

  it('the Ollama health check on the 30-second clock: a refused redirect is said ONCE, in its sentence, not as "not responding"', async () => {
    const restore = await keep();
    try {
      await launchOn(provider('redir-o', 'ollama', 'http://redir.example.test:11434/v1'));
      await vi.advanceTimersByTimeAsync(0);
      const sent = redirectingProvider();
      const said = () => called('notify').map((c) => String(c.args[0])).filter((n) => n.includes('redir.example.test'));
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(said()).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      await flush();
      expect(sent).toEqual(['http://redir.example.test:11434/api/tags', 'http://redir.example.test:11434/api/tags']);
      expect(said()).toEqual([
        '\u26a0 Name of redir-o answered HTTP 302 with a redirect to http://elsewhere.example.test; Codeep follows a redirect only within the provider\'s address (http://redir.example.test:11434), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url redir-o "<address>"',
      ]);
    } finally { restore(); }
  });
});
