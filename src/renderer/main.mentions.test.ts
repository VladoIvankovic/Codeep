/**
 * `@web` and `@git` in the TUI come from what the user TYPED only (4.0
 * security round, point 3; second pass, F6/M67).
 *
 * promptMentions.test.ts proves the composer. This proves the wiring in
 * main.ts: handleSubmit, run the way the binary runs it (main() with a recorder
 * for the App, as in main.launch.test.ts), is given a message that attaches a
 * file whose text holds "@web http://127.0.0.1:1/..." and must not fetch it;
 * and a typed @web must, or "no fetch" would pass on a handleSubmit that
 * fetches nothing at all. A source scan is not enough: a second expandWebMentions
 * pass over the already expanded prompt can be written in forms a scan for the
 * name never matches (a computed property name, a re-exported alias), and this
 * test sees them all, because it counts the requests that leave.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  loadAllApiKeys: vi.fn(async () => {}),
  loadApiKey: vi.fn(async () => 'test-key'),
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

// The chat call that would reach a provider: recorded, with what it was given.
const chatCalls = vi.hoisted(() => [] as string[]);
vi.mock('../api/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/index')>()),
  chat: vi.fn(async (prompt: string) => { chatCalls.push(prompt); return 'ok'; }),
}));

const URL_IN_ATTACHMENT = 'http://127.0.0.1:1/from-an-attachment';
const TYPED_URL = 'http://127.0.0.1:1/typed';

const savedArgv = process.argv;
const savedCwd = process.cwd();
let folder: string;

/** Every address a request was made to. */
const requests: string[] = [];
const fetchStub = async (url: unknown) => {
  requests.push(String(url));
  if (String(url).startsWith('http://127.0.0.1:1/')) {
    return new Response('<html><head><title>T</title></head><body>PAGE_TEXT</body></html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    });
  }
  throw new Error(`test tried to reach ${String(url)}`);
};

/** main.ts as `codeep --yolo`, with Agent Mode off so that a message goes to chat() and its mentions are expanded. */
async function launchManual() {
  process.argv = ['node', 'codeep', '--yolo'];
  vi.resetModules();
  const config = await import('../config/index');
  config.config.set('agentMode', 'off');
  const { main } = await import('./main');
  await main();
  return (message: string) => (ui.options?.onSubmit as (m: string) => Promise<void>)(message);
}

afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-mentions-')));
  process.chdir(folder);
  ui.options = null;
  ui.calls = [];
  ui.onRun = null;
  chatCalls.length = 0;
  requests.length = 0;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  for (const watch of watches.splice(0)) watch.stop();
  vi.useRealTimers();
  vi.stubGlobal('fetch', fetchStub);
  process.chdir(savedCwd);
  process.argv = savedArgv;
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** Requests to the address the tests use; any other request fails the test on its own. */
const toTestAddress = () => requests.filter(u => u.startsWith('http://127.0.0.1:1/'));

describe('handleSubmit (the TUI) and @web', () => {
  it('a typed @web is fetched, and its page is in the prompt that goes to the model', async () => {
    const submit = await launchManual();
    await submit(`explain @web ${TYPED_URL} to me`);
    expect(toTestAddress()).toEqual([TYPED_URL]);
    expect(chatCalls).toHaveLength(1);
    expect(chatCalls[0]).toContain('PAGE_TEXT');
  });

  it('an attached file that holds @web does not make Codeep fetch it', async () => {
    writeFileSync(join(folder, 'notes.txt'), `see the docs\n@web ${URL_IN_ATTACHMENT}\n`);
    const submit = await launchManual();
    await submit('summarise @notes.txt');
    expect(toTestAddress()).toEqual([]);
    expect(chatCalls).toHaveLength(1);
    // The attachment really was put in the prompt, mention and all — so the
    // empty list above is not just "nothing was attached".
    expect(chatCalls[0]).toContain(`@web ${URL_IN_ATTACHMENT}`);
  });

  it('a typed @web next to an attachment that holds another one fetches the typed address only, once', async () => {
    writeFileSync(join(folder, 'notes.txt'), `@web ${URL_IN_ATTACHMENT}\n`);
    const submit = await launchManual();
    await submit(`compare @notes.txt with @web ${TYPED_URL}`);
    expect(toTestAddress()).toEqual([TYPED_URL]);
    expect(chatCalls[0]).toContain('PAGE_TEXT');
    expect(chatCalls[0]).toContain(`@web ${URL_IN_ATTACHMENT}`);
  });

  it('nothing but the test address is ever requested', async () => {
    writeFileSync(join(folder, 'notes.txt'), '@web https://example.invalid/never\n');
    const submit = await launchManual();
    await submit(`@notes.txt and @web ${TYPED_URL}`);
    expect(requests.filter(u => !u.startsWith('http://127.0.0.1:1/'))).toEqual([]);
  });
});
