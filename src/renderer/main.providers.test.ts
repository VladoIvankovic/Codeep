/**
 * providers.json at the start of the program (step 3.5b1 V6a, O1 and O12), run the way the binary runs it: main() reads process.argv.
 *
 * What is pinned here and nowhere else: the source of the providers is chosen at the very start, before any key is loaded (the observable effects: the registry the key loaders see, and
 * the address the active provider's key is asked for at); the commands that ask the registry choose it and the ones that do not, do not read the file; the notice about the file goes to
 * stderr once for a command without a TUI and into the welcome block (or before the login screen, never twice) for the TUI; an unreadable file ends in a TUI with a notice, not in a
 * login screen with no provider to pick.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sourceFromTexts } from '../providers/wiring/cloneSource';

const ui = vi.hoisted(() => ({
  options: null as null | Record<string, unknown>,
  calls: [] as Array<{ method: string; args: unknown[] }>,
}));
vi.mock('./App', () => ({
  App: class {
    constructor(options: Record<string, unknown>) {
      ui.options = options;
      return new Proxy({}, {
        get: (_target, key) => {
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
// What the key loaders saw: the registry at the moment they were called, and the arguments
const world = vi.hoisted(() => ({
  key: 'test-key',
  logins: [] as import('./loginFlow').LoginFlowOptions[],
  loads: [] as Array<{ call: string; ids: readonly string[]; args: unknown[]; at: number }>,
  clock: 0,
  registry: null as null | { providerIds(): readonly string[] },
}));
vi.mock('../config/providerRegistry', async (importOriginal) => importOriginal<typeof import('../config/providerRegistry')>());
vi.mock('./loginFlow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./loginFlow')>()),
  runLoginFlow: vi.fn<typeof import('./loginFlow').runLoginFlow>(async options => { world.logins.push(options); return 'configured'; }),
}));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  loadAllApiKeys: vi.fn(async () => { world.loads.push({ call: 'loadAllApiKeys', ids: world.registry?.providerIds() ?? [], args: [], at: world.clock++ }); }),
  loadApiKey: vi.fn(async (...args: unknown[]) => { world.loads.push({ call: 'loadApiKey', ids: world.registry?.providerIds() ?? [], args, at: world.clock++ }); return world.key; }),
  fetchOllamaModels: vi.fn(async () => null),
  setProjectPermission: vi.fn(),
  initializeAsProject: vi.fn(),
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
vi.mock('./agentExecution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agentExecution')>()),
  runAgentTask: vi.fn(async () => {}),
  executeAgentTask: vi.fn(async () => 'success'),
}));
vi.mock('./desktopAttention', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./desktopAttention')>()),
  waiting: vi.fn(() => vi.fn()),
}));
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

// the first launch of the file loads the whole program: it takes longer than the default 5 s
vi.setConfig({ testTimeout: 60_000 });

class Exited extends Error {}

const savedArgv = process.argv;
const savedCwd = process.cwd();
let folder: string;
let stdout: string[];
let stderr: string[];
/** Runs inside launch() after the modules are loaded and before main() starts: a place to put a source into the registry. */
let before: null | ((registry: typeof import('../config/providerRegistry')) => void) = null;
const configDir = (): string => process.env.CODEEP_CONFIG_DIR as string;
const providersFile = (): string => join(configDir(), 'providers.json');
const entry = (host: string): Record<string, unknown> => ({ protocol: 'openai-chat', baseUrl: `https://${host}.example/v1` });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry(id)], defaultModel: `${id}-model`, ...extra });
const writeProviders = (...providers: unknown[]): void => writeFileSync(providersFile(), JSON.stringify({ schemaVersion: 1, providers }));

const SAVED = ['provider', 'model', 'protocol'] as const;
const savedConfig: Record<string, unknown> = {};

/** Starts main.ts as `codeep <args…>`. Resolves when main() returns or process.exit was called (the first call throws Exited, as in main.usageCommand.test.ts). */
async function launch(...args: string[]): Promise<{ code: number | undefined; config: typeof import('../config/index'); registry: typeof import('../config/providerRegistry') }> {
  const codes: Array<number | undefined> = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    codes.push(code);
    if (codes.length === 1) throw new Exited();
  }) as never);
  process.argv = ['node', 'codeep', ...args];
  vi.resetModules();
  const config = await import('../config/index');
  const registry = await import('../config/providerRegistry');
  world.registry = registry;
  // this module's `installed` source is the built-in set again after resetModules, while the registry (kept by the mock) may hold the file of the launch before
  registry.resetProviderSource();
  before?.(registry);
  for (const key of SAVED) savedConfig[key] = config.config.get(key);
  const { main } = await import('./main');
  await main().catch((err) => { if (!(err instanceof Exited)) throw err; });
  return { code: codes[0], config, registry };
}
const called = (method: string) => ui.calls.filter((c) => c.method === method);
/** The welcome block as it reads now: the latest of the first one added and its updates. */
const welcome = (): string => {
  const texts: string[] = [];
  for (const c of ui.calls) {
    if (c.method === 'addMessage' && (c.args[0] as { role: string }).role === 'welcome') texts.push((c.args[0] as { content: string }).content);
    if (c.method === 'updateWelcome') texts.push(String(c.args[0]));
  }
  return texts[texts.length - 1] ?? '';
};
const everyText = (): string => [...stdout, ...stderr, ...ui.calls.map((c) => JSON.stringify(c.args))].join('\n');
const count = (text: string, part: string): number => text.split(part).length - 1;

const requests: string[] = [];
const refuse = async (url: unknown) => { requests.push(String(url)); throw new Error(`test tried to reach ${String(url)}`); };
afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.stubGlobal('fetch', refuse);
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-mainprov-')));
  process.chdir(folder);
  ui.options = null;
  ui.calls = [];
  world.key = 'test-key';
  world.logins.length = 0;
  world.loads.length = 0;
  world.clock = 0;
  stdout = [];
  stderr = [];
  before = null;
  vi.spyOn(process.stdout, 'write').mockImplementation(((text: string, callback?: () => void) => { stdout.push(String(text)); callback?.(); return true; }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((text: string, callback?: () => void) => { stderr.push(String(text)); callback?.(); return true; }) as never);
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { stdout.push(args.join(' ') + '\n'); });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { stderr.push(args.join(' ') + '\n'); });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  rmSync(providersFile(), { force: true });
});
afterEach(async () => {
  const registry = await import('../config/providerRegistry');
  // a test of the empty start took the 3.14.0 fixtures away (vitest.setup.ts): the next one runs on them again
  registry.setBuiltInProvidersForTests((globalThis as Record<string, unknown>).__codeepTestBuiltInProviders as Parameters<typeof registry.setBuiltInProvidersForTests>[0]);
  registry.resetProviderSource();
  const config = await import('../config/index');
  for (const key of SAVED) if (savedConfig[key] !== undefined) config.config.set(key, savedConfig[key] as never);
  for (const watch of watches.splice(0)) watch.stop();
  vi.useRealTimers();
  vi.stubGlobal('fetch', refuse);
  process.chdir(savedCwd);
  process.argv = savedArgv;
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
  rmSync(providersFile(), { force: true });
  expect(requests.splice(0), 'requests sent from a launch').toEqual([]);
});

describe('the TUI: the source is chosen before any key is loaded', () => {
  it('with a providers.json, the key loaders see the providers of the FILE, and the key of the active provider is asked for at the address of the file', async () => {
    writeProviders(provider('acme'), provider('beta'));
    const { config } = await launch();
    const all = world.loads.find((l) => l.call === 'loadAllApiKeys');
    const one = world.loads.find((l) => l.call === 'loadApiKey');
    expect(all?.ids).toEqual(['acme', 'beta']);
    expect(one?.ids).toEqual(['acme', 'beta']);
    // the saved provider (z.ai) is not in the file: the first usable provider was made the active one, with its model, BEFORE the key was asked for
    expect(config.config.get('provider')).toBe('acme');
    expect(config.config.get('model')).toBe('acme-model');
    expect(one?.args).toEqual(['acme', 'https://acme.example']);
    expect(all!.at).toBeLessThan(one!.at);
  });

  // Re-pinned in step 3.6a: with no providers.json the launch MIGRATES (the temporary rule of 3.5b1 "no file = the built-in set" is gone). The file holds the 24 templates (nothing was
  // set in this configuration), the key of the saved provider is asked for at the address of the file (the same as the template's), and the welcome block says once that it was created.
  it('Codeep 4 as shipped, with no providers.json and nothing of Codeep 3 to carry: no file, no key loaded, and the TUI asks for a provider (/provider add)', async () => {
    before = (registry) => registry.setBuiltInProvidersForTests(null);
    const { registry } = await launch('--yolo'); // no folder question: the start goes straight to its last step
    expect(registry.providerIds()).toEqual([]);
    expect(existsSync(providersFile())).toBe(false);
    expect(world.loads.filter((l) => l.call === 'loadApiKey')).toEqual([]);
    await vi.waitFor(() => expect(called('showSelect').some((c) => c.args[0] === 'Add a provider')).toBe(true));
    expect(welcome()).not.toContain('Codeep 4 created');
  });

  const openPicker = (args: string[] = []): Promise<void> => (ui.options!.onCommand as (cmd: string, args: string[]) => Promise<void>)('provider', args);
  const pickerKeys = (): string[] => (called('showSelect').at(-1)!.args[1] as Array<{ key: string }>).map(item => item.key);

  it('an idle /provider picks up an atomic save, even with the same size and timestamp; identical bytes leave the registry alone', async () => {
    writeProviders(provider('acme', { name: 'Old label' }));
    const time = new Date('2026-01-01T12:00:00Z');
    utimesSync(providersFile(), time, time);
    const { registry } = await launch();
    const before = registry.currentProviderSource();
    const next = providersFile() + '.tmp';
    writeFileSync(next, readFileSync(providersFile(), 'utf8').replace('Old label', 'New label'));
    utimesSync(next, time, time);
    renameSync(next, providersFile());
    await openPicker(['list']);
    expect(pickerKeys()).toEqual(['acme']);
    expect(called('showSelect').at(-1)!.args[1]).toMatchObject([{ label: 'New label' }]);
    expect(welcome()).toContain('New label');
    const changed = registry.currentProviderSource();
    expect(changed).not.toBe(before);
    await openPicker();
    expect(registry.currentProviderSource()).toBe(changed);
  });

  it('during a tracked run the picker lists the installed source; reopening after the run applies the change and announces the switch', async () => {
    writeProviders(provider('acme'));
    const { config } = await launch();
    const { trackRun } = await import('../config/runTracker');
    await trackRun(async () => {
      writeProviders(provider('beta'));
      await openPicker();
      expect(pickerKeys()).toEqual(['acme']);
      expect(config.config.get('provider')).toBe('acme');
    });
    await openPicker();
    expect(pickerKeys()).toEqual(['beta']);
    expect(config.config.get('provider')).toBe('beta');
    expect(called('addMessage').map(call => call.args[0])).toContainEqual({ role: 'system', content: expect.stringContaining('Codeep switched from acme (acme-model) to beta (beta-model)') });
  });

  it('an invalid or removed file leaves no providers, not a built-in fallback; restoring the file recovers without restart or migration', async () => {
    writeFileSync(providersFile(), '{');
    const { registry, config } = await launch();
    expect(welcome()).toContain('invalid JSON');
    writeProviders(provider('acme'));
    await openPicker();
    expect(pickerKeys()).toEqual(['acme']);
    expect(welcome()).not.toContain('invalid JSON');
    writeFileSync(providersFile(), '{');
    await openPicker();
    expect(registry.providerIds()).toEqual([]);
    expect(config.config.get('provider')).toBe('acme');
    rmSync(providersFile());
    await openPicker();
    expect(registry.providerIds()).toEqual([]);
    expect(called('addMessage').at(-1)!.args[0]).toMatchObject({ content: expect.stringContaining('the file no longer exists') });
    expect(() => readFileSync(providersFile())).toThrow();
    writeProviders(provider('acme'));
    await openPicker();
    expect(pickerKeys()).toEqual(['acme']);
  });

  describe('live reload at the chat transport', () => {
    const chatProvider = (id: string, host = id) => provider(id, { protocols: [{ ...entry(host), auth: 'bearer-optional' }] });
    const submit = (text: string) => (ui.options!.onSubmit as (message: string) => Promise<void>)(text);
    function captureFetch(): Request[] {
      const sent: Request[] = [];
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        sent.push(new Request(...args));
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      });
      return sent;
    }

    it('sends to the edited address without opening a picker or forwarding the old origin’s key', async () => {
      writeProviders(chatProvider('acme'));
      const { config } = await launch();
      const sent = captureFetch();
      const oldKey = 'test-key-only-for-acme';
      try {
        await config.setApiKey(oldKey, 'acme', 'https://acme.example');
        await submit('before the edit');
        expect(sent.map(r => r.url)).toEqual(['https://acme.example/v1/chat/completions']);
        expect(sent[0].headers.get('authorization')).toBe(`Bearer ${oldKey}`);

        writeProviders(chatProvider('acme', 'moved'));
        await submit('after the edit');
        expect(sent.map(r => r.url)).toEqual(['https://acme.example/v1/chat/completions', 'https://moved.example/v1/chat/completions']);
        expect(sent[1].headers.has('authorization')).toBe(false);
        expect([...sent[1].headers.values()].join('\n')).not.toContain(oldKey);
        const body = await sent[1].text();
        expect(body).not.toContain(oldKey);
        expect(JSON.parse(body)).toMatchObject({ model: 'acme-model', messages: expect.arrayContaining([{ role: 'user', content: 'after the edit' }]) });
      } finally {
        await config.clearApiKey('acme');
      }
    });

    it.each(['provider', 'protocol'] as const)('checks a shared %s change on an overlapping submit, not just when idle', async field => {
      writeProviders(provider('acme', { protocols: [
        { ...entry('acme'), auth: 'bearer-optional' },
        { protocol: 'anthropic', baseUrl: 'https://other-wire.example', auth: 'none' },
      ] }), chatProvider('beta'));
      const { config } = await launch();
      const urls: string[] = [];
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        urls.push(new Request(...args).url);
        if (urls.length === 1) await held;
        return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
      });
      const first = submit('original provider');
      try {
        await vi.waitFor(() => expect(urls).toEqual(['https://acme.example/v1/chat/completions']));
        // Another process writes the shared settings without using this TUI's confirmation callback.
        const path = config.config.path;
        const shared = JSON.parse(readFileSync(path, 'utf8'));
        writeFileSync(path, JSON.stringify({ ...shared, ...(field === 'provider' ? { provider: 'beta' } : { protocol: 'anthropic' }) }));
        await submit('do not forward this message');
        expect(urls).toHaveLength(1);
        expect(called('notifyWarn').at(-1)?.args[0]).toContain('/provider');
      } finally {
        release(); await first;
      }
      await submit('still not approved while idle');
      expect(urls).toHaveLength(1);
      await openPicker(['use', field === 'provider' ? 'beta' : 'acme']);
      await submit('explicitly approved');
      expect(urls.slice(1)).toEqual([field === 'provider' ? 'https://beta.example/v1/chat/completions' : 'https://other-wire.example/v1/messages']);
    });

    it.each(['acme', 'beta'])('blocks only the actual destination of a planner request while a key write for %s is outstanding', async pendingId => {
      writeProviders(chatProvider('acme'), chatProvider('beta'));
      await launch(); // acme selected here; beta is an explicit planner override
      const { writeProviderKey, KEY_WRITE_PENDING } = await import('./commands/providerCommandState');
      const { planTasks } = await import('../utils/taskPlanner');
      const urls: string[] = [];
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        urls.push(new Request(...args).url);
        return Response.json({ choices: [{ message: { content: '{"tasks":[{"id":1,"description":"test"}]}' } }] });
      });
      let finish!: () => void;
      const write = writeProviderKey(pendingId, () => new Promise<void>(resolve => { finish = resolve; }));
      const plan = (id: string) => planTasks('test', { name: 'p', type: 'test', structure: '' }, id === 'acme' ? {} : { providerId: id, protocol: 'openai' });
      const freeId = pendingId === 'beta' ? 'acme' : 'beta';
      try {
        await expect(plan(pendingId)).rejects.toMatchObject({ name: 'ApiError', status: 409, message: KEY_WRITE_PENDING });
        await plan(freeId);
        expect(urls).toEqual([`https://${freeId}.example/v1/chat/completions`]);
      } finally { finish(); await write; }
    });

    it('does not send during an in-flight provider choice, or make that choice fail as busy', async () => {
      writeProviders(chatProvider('acme'), chatProvider('beta'));
      const { config } = await launch();
      const sent = captureFetch();
      let finishRead!: (key: string) => void;
      const load = vi.mocked(config.loadApiKey).mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
      const switching = openPicker(['use', 'beta']);
      try {
        await vi.waitFor(() => expect(load).toHaveBeenCalledWith('beta', 'https://beta.example'));
        await submit('not while switching');
        expect(sent).toHaveLength(0);
        expect(called('notifyWarn').at(-1)?.args[0]).toMatch(/update in progress/i);
      } finally {
        finishRead?.('');
        await switching;
      }
      await submit('after the local choice');
      expect(sent.map(r => r.url)).toEqual(['https://beta.example/v1/chat/completions']);
    });

    it.each([
      { change: 'the active provider is removed', external: false },
      { change: 'another client removes it and already selects the replacement in shared config', external: true },
    ])('sends nothing when $change; retry sends to the reviewed provider', async ({ external }) => {
      writeProviders(chatProvider('acme'), chatProvider('beta'));
      const { config } = await launch();
      expect(config.config.get('provider')).toBe('acme');
      const sent = captureFetch();
      writeProviders(chatProvider('beta'));
      if (external) {
        // Bypass this TUI's commands. The saved choice is already valid, so reload has no switch of its own to report.
        const file = config.config.path;
        const shared = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(file, JSON.stringify({ ...shared, provider: 'beta', model: 'beta-model', protocol: 'openai' }));
      }
      const since = ui.calls.length;
      await submit('first submit');
      expect(sent.map(r => r.url)).toEqual([]);
      expect(JSON.stringify(ui.calls.slice(since))).toMatch(/\/provider\b/);
      await submit('retry without reviewing');
      expect(sent).toHaveLength(0);

      await openPicker();
      expect(pickerKeys()).toEqual(['beta']);
      const [, items, current, choose] = called('showSelect').at(-1)!.args;
      expect(current).toBe('beta');
      await (choose as (item: { key: string }) => Promise<void>)((items as Array<{ key: string }>)[0]);
      await submit('reviewed retry');
      expect(sent.map(r => r.url)).toEqual(['https://beta.example/v1/chat/completions']);
      expect(await sent[0].json()).toMatchObject({ model: 'beta-model', messages: expect.arrayContaining([{ role: 'user', content: 'reviewed retry' }]) });
    });
  });

  it('a source a test put into the registry is kept, also when a providers.json exists', async () => {
    writeProviders(provider('acme'));
    const mine = sourceFromTexts({ mine: JSON.stringify({ schemaVersion: 1, providers: [provider('mine')] }) });
    before = (registry) => registry.setProviderSource(mine);
    const { registry } = await launch();
    expect(registry.currentProviderSource()).toBe(mine);
    expect(world.loads.find((l) => l.call === 'loadAllApiKeys')?.ids).toEqual(['mine']);
  });

  it('a providers.json that cannot be read: the TUI starts, there is no login screen with no provider to pick, and the welcome block says where and why (once)', async () => {
    writeFileSync(providersFile(), '{ "schemaVersion": 1, "providers": [ ');
    world.key = '';
    const { registry } = await launch();
    expect(registry.providerIds()).toEqual([]);
    expect(world.logins).toEqual([]);
    expect(ui.options).not.toBeNull(); // the App was created
    expect(called('start').length).toBe(1);
    const text = welcome();
    expect(text).toContain(providersFile());
    expect(text).toContain('invalid JSON');
    expect(text).toContain('No providers were loaded; Codeep will not change the file.');
    expect(count(everyText(), 'No providers were loaded')).toBe(1);
  });

  it('a file with providers that cannot be used: named in the welcome block, once; the login screen (no key yet) shows the providers of the file and the notice is printed before it instead', async () => {
    writeProviders(provider('acme'), { id: 'broken', name: 'B', apiKey: 'sk-test-0001', protocols: [entry('broken')] });
    await launch();
    expect(welcome()).toContain('1 provider in');
    expect(welcome()).toContain('broken');
    expect(everyText()).not.toContain('sk-test-0001');
    expect(world.logins).toEqual([]);

    ui.calls = [];
    stdout.length = 0;
    world.loads.length = 0;
    world.key = '';
    await launch();
    expect(world.logins).toHaveLength(1);
    expect(world.logins[0].providers.map((p) => p.id)).toEqual(['acme']);
    expect(stdout.join('')).toContain('cannot be used');
    expect(count(everyText(), '1 provider in')).toBe(1); // before the login screen; the welcome block does not repeat it
    expect(welcome()).not.toContain('cannot be used');
  });
});

describe('a command without a TUI: the notice goes to stderr, once, and stdout stays the command\'s own', () => {
  it('codeep keys list', async () => {
    writeFileSync(providersFile(), '[1, 2, 3]');
    const { code } = await launch('keys', 'list');
    expect(code).toBe(0);
    expect(count(stderr.join(''), 'No providers were loaded')).toBe(1);
    expect(stdout.join('')).not.toContain('No providers were loaded');
    expect(stdout.join('')).toContain('Approved by you');
    expect(world.loads).toEqual([]); // and no key was read for it
  });

  it('codeep usage --json: valid JSON on stdout, the notice on stderr', async () => {
    writeProviders(provider('acme'), { id: 'dead', name: 'D', protocols: [] });
    const { code } = await launch('usage', '--json');
    expect(code).toBe(0);
    expect(() => JSON.parse(stdout.join(''))).not.toThrow();
    expect(count(stderr.join(''), 'cannot be used')).toBe(1);
    expect(stdout.join('')).not.toContain('cannot be used');
    expect(world.loads).toEqual([]);
  });

  it('codeep review --help also chooses the source first', async () => {
    writeFileSync(providersFile(), 'not json at all');
    const review = await launch('review', '--help');
    expect(review.code).toBe(0);
    expect(count(stderr.join(''), 'No providers were loaded')).toBe(1);
  });

  it('codeep acp (removed in 4.0: it only prints that, and exits 2) reads no file: nothing about providers.json is said and the registry is not touched', async () => {
    writeFileSync(providersFile(), '{ broken');
    const { code, registry } = await launch('acp');
    expect(code).toBe(2);
    expect(stderr.join('')).toContain('codeep acp was removed in Codeep 4.0');
    expect(stderr.join('')).not.toContain('No providers were loaded');
    expect(stdout.join('')).not.toContain('No providers were loaded');
    expect(registry.providerIds()).toHaveLength(24); // the built-in set: the file was not read
    expect(world.loads).toEqual([]);
  });

  it('codeep account push (removed in 4.0: it only prints that, and exits 2) reads no file and sends nothing', async () => {
    writeFileSync(providersFile(), '{ broken');
    const { code, registry } = await launch('account', 'push');
    expect(code).toBe(2);
    expect(stderr.join('')).toContain('codeep account was removed in Codeep 4.0');
    expect(stderr.join('')).not.toContain('No providers were loaded');
    expect(stdout.join('')).toBe('');
    expect(registry.providerIds()).toHaveLength(24); // the built-in set: the file was not read
    expect(world.loads).toEqual([]);
  });

  it('a clean file says nothing anywhere', async () => {
    writeProviders(provider('acme'));
    await launch('keys', 'list');
    expect(stderr.join('')).toBe('');
  });
});

describe('only a launch that SENDS a request with the saved choice puts the choice right (review F-2, E-1)', () => {
  const CHOICE = ['z.ai', 'my-typed-model', 'anthropic'] as const;
  /** Saves the choice of this test, sets the one under test, runs `fn`, and puts the saved one back (launch() records what it finds, which would be the test's own). */
  async function withChoice(fn: () => Promise<void>): Promise<void> {
    const config = (await import('../config/index')).config;
    const original = SAVED.map((key) => config.get(key));
    try {
      config.set('provider', CHOICE[0]);
      config.set('model', CHOICE[1]);
      config.set('protocol', CHOICE[2]);
      await fn();
    } finally {
      SAVED.forEach((key, i) => config.set(key, original[i] as never));
    }
  }
  const choiceNow = async (): Promise<string[]> => {
    const config = (await import('../config/index')).config;
    return SAVED.map((key) => String(config.get(key)));
  };

  for (const args of [['usage', '--json'], ['keys', 'list'], ['review', '--help'], ['review', '--rules']]) {
    it(`codeep ${args.join(' ')}: the file is read (the registry is the file's), the saved provider, model and protocol are NOT touched`, async () => {
      writeProviders(provider('acme'));
      await withChoice(async () => {
        const { registry } = await launch(...args);
        expect(registry.providerIds()).toEqual(['acme']);
        expect(await choiceNow()).toEqual([...CHOICE]);
        expect(stderr.join('')).not.toContain('Codeep switched');
      });
    });
  }

  for (const args of [['review', '--ai', '--help'], ['review', '--fix', '--help']]) {
    it(`codeep ${args.join(' ')}: it will send a request with the saved choice, so the choice is put right, and the stderr line says what was replaced`, async () => {
      writeProviders(provider('acme'));
      await withChoice(async () => {
        await launch(...args);
        expect((await choiceNow())[0]).toBe('acme');
        expect(count(stderr.join(''), 'Codeep switched from z.ai (my-typed-model) to acme (acme-model): z.ai is not in ')).toBe(1);
      });
    });
  }

  it('the TUI puts the choice right and says so in the welcome block, once', async () => {
    writeProviders(provider('acme'));
    await withChoice(async () => {
      await launch();
      expect((await choiceNow())[0]).toBe('acme');
      expect(welcome()).toContain('Codeep switched from z.ai (my-typed-model) to acme (acme-model)');
      expect(count(everyText(), 'Codeep switched from')).toBe(1);
    });
  });
});

describe('the commands that never ask the registry do not read the file', () => {
  it('--version, --help and an unknown option print what they print and nothing about providers.json', async () => {
    writeFileSync(providersFile(), 'not json at all');
    for (const args of [['--version'], ['--help'], ['--prompt']]) {
      stdout.length = 0;
      stderr.length = 0;
      await launch(...args);
      expect(stderr.join(''), args.join(' ')).not.toContain('providers');
      expect(stdout.join(''), args.join(' ')).not.toContain('No providers were loaded');
    }
  });
});
