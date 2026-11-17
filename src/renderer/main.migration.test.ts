/**
 * The migration of a 3.x setup at the start of the program (step 3.6a V2: decisions O1, O5, O6, O7, O8), run the way the binary runs it: main() reads process.argv. The scaffolding is
 * the one of main.providers.test.ts (the TUI, the key loaders and the network are fakes; nothing reaches a key store).
 *
 * Pinned here: the launches that ask the registry migrate a MISSING providers.json BEFORE the source is chosen and before `provider` is dispatched (3.5b2 review C-CV7); the ones that do
 * not ask (`--version`, `--help`, `hook`, an error, `acp`) create nothing; a link to nothing, an unreadable file, `"providers": []` and a read-only file are never migrated over; the
 * notice is said once, on stderr for a command without a TUI and in the welcome block for the TUI; the record and the approval are written; a second launch says nothing.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
  logins: [] as Array<{ providers: Array<Record<string, unknown>> }>,
  loads: [] as Array<{ call: string; ids: readonly string[]; args: unknown[]; at: number }>,
  clock: 0,
  registry: null as null | { providerIds(): readonly string[] },
}));
vi.mock('../config/providerRegistry', async (importOriginal) => importOriginal<typeof import('../config/providerRegistry')>());
vi.mock('./loginFlow', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./loginFlow')>()),
  runLoginFlow: vi.fn(async (options: { providers: Array<Record<string, unknown>> }) => { world.logins.push(options); return 'sk-test-0123456789'; }),
}));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  loadAllApiKeys: vi.fn(async () => { world.loads.push({ call: 'loadAllApiKeys', ids: world.registry?.providerIds() ?? [], args: [], at: world.clock++ }); }),
  loadApiKey: vi.fn(async (...args: unknown[]) => { world.loads.push({ call: 'loadApiKey', ids: world.registry?.providerIds() ?? [], args, at: world.clock++ }); return world.key; }),
  fetchOllamaModels: vi.fn(async () => null),
  setProjectPermission: vi.fn(),
  initializeAsProject: vi.fn(),
}));
vi.mock('../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/codeepCloud')>()),
  ensureDeviceRegistered: vi.fn(),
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

const SAVED = ['provider', 'model', 'protocol'] as const;
const savedConfig: Record<string, unknown> = {};

/** Starts main.ts as `codeep <args...>`. Resolves when main() returns or process.exit was called (the first call throws Exited, as in main.usageCommand.test.ts). */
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
/** The welcome block as it reads now: the latest of the first one added and its updates. */
const welcome = (): string => {
  const texts: string[] = [];
  for (const c of ui.calls) {
    if (c.method === 'addMessage' && (c.args[0] as { role: string }).role === 'welcome') texts.push((c.args[0] as { content: string }).content);
    if (c.method === 'updateWelcome') texts.push(String(c.args[0]));
  }
  return texts[texts.length - 1] ?? '';
};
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


const PROXY = 'https://proxy.example:8443/v1';
const listing = (): string[] => readdirSync(configDir()).filter((n) => n.startsWith('providers.json')).sort();
const fileIds = (): string[] => (JSON.parse(readFileSync(providersFile(), 'utf8')) as { providers: Array<{ id: string }> }).providers.map((p) => p.id);
const chatAddress = (id: string): string =>
  ((JSON.parse(readFileSync(providersFile(), 'utf8')) as { providers: Array<{ id: string; protocols: Array<{ protocol: string; baseUrl: string }> }> }).providers.find((p) => p.id === id)!.protocols.find((e) => e.protocol === 'openai-chat')!.baseUrl);

/** The 3.x settings this file sets, put back after each test (the configuration of the worker is shared by the tests of the file). */
async function cleanSettings(): Promise<void> {
  const { config } = await import('../config/index');
  config.delete('migratedAddresses');
  config.set('approvedEnvKeys', []);
  config.set('customBaseUrl', '');
  config.set('ollamaUrl', 'http://localhost:11434');
  delete process.env.OPENAI_BASE_URL;
  rmSync(`${providersFile()}.bak`, { force: true });
}
beforeEach(cleanSettings);
afterEach(cleanSettings);

describe('a launch that asks the registry migrates a MISSING providers.json first', () => {
  it('the TUI: the file holds the 3.x addresses, the record and the approval are written, the welcome block says it once, the key is asked for at the proxy', async () => {
    const { config: before } = await import('../config/index');
    before.set('customBaseUrl', '  http://gpu.example:8000/v1/ ');
    before.set('ollamaUrl', 'http://o.example:11434');
    before.set('provider', 'openai');
    before.set('model', 'gpt-6.1-sol');
    before.set('protocol', 'openai');
    process.env.OPENAI_BASE_URL = PROXY;
    const { config, registry } = await launch();
    expect(listing()).toEqual(['providers.json']);
    expect(fileIds()).toEqual([...registry.DISPLAY_ORDER]);
    expect([chatAddress('openai'), chatAddress('custom'), chatAddress('ollama')]).toEqual([PROXY, 'http://gpu.example:8000/v1', 'http://o.example:11434/v1']);
    expect(config.config.get('migratedAddresses')).toMatchObject({ openai: PROXY, custom: 'http://gpu.example:8000/v1', ollama: 'http://o.example:11434/v1' });
    expect(config.isEnvApproved('openai', 'https://proxy.example:8443', 'OPENAI_API_KEY')).toBe(true);
    expect(world.loads.find((l) => l.call === 'loadApiKey')?.args).toEqual(['openai', 'https://proxy.example:8443']);
    expect(count(welcome(), `Codeep 4 created ${providersFile()} with the 24 built-in providers; from your Codeep 3 settings: OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443), customBaseUrl \u2192 custom (http://gpu.example:8000), ollamaUrl \u2192 ollama (http://o.example:11434).`)).toBe(1);
    expect(stderr.join('')).not.toContain('Codeep 4 created');
    // the second launch finds the file: nothing more is said or written
    ui.calls = [];
    const bytes = readFileSync(providersFile());
    await launch();
    expect(welcome()).not.toContain('Codeep 4 created');
    expect(readFileSync(providersFile()).equals(bytes)).toBe(true);
    expect(listing()).toEqual(['providers.json']);
  });

  it('codeep usage --json: the notice on stderr once, stdout is the JSON document alone', async () => {
    const { code } = await launch('usage', '--json');
    expect(code).toBe(0);
    expect(() => JSON.parse(stdout.join(''))).not.toThrow();
    expect(stderr.join('')).toBe(`Codeep 4 created ${providersFile()} with the 24 built-in providers.\n`);
    expect(fileIds()).toHaveLength(24);
    expect(world.loads).toEqual([]); // the migration reads no key
  });

  it('a refused OPENAI_BASE_URL is announced ONCE at the launch that migrates (the sentence of the migration), and by the O6 sentence on the next launch (review I-2)', async () => {
    process.env.OPENAI_BASE_URL = 'https://proxy.example:8443/v1?api-version=1';
    const { code } = await launch('usage', '--json');
    expect(code).toBe(0);
    const first = stderr.join('');
    expect(count(first, 'OPENAI_BASE_URL is not an address Codeep 4 accepts')).toBe(1);
    expect(first).not.toContain('OPENAI_BASE_URL is set');
    stderr = [];
    await launch('usage', '--json');
    const second = stderr.join('');
    expect(second).not.toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts');
    expect(count(second, 'OPENAI_BASE_URL is set (https://proxy.example:8443), but Codeep 4 takes the address of openai from')).toBe(1);
  });

  it('codeep provider list: the migration runs BEFORE the command (3.5b2 review C-CV7): the list is the migrated file, with the proxy', async () => {
    process.env.OPENAI_BASE_URL = PROXY;
    const { code } = await launch('provider', 'list');
    expect(code).toBe(0);
    expect(stdout.join('')).not.toContain('No providers file yet');
    expect(stdout.join('')).toContain(`${providersFile()}: 24 providers`);
    expect(stdout.join('')).toMatch(/#1 . openai {2}OpenAI {2}ok\n {6}addresses: https:\/\/proxy\.example:8443 \(openai-chat\), https:\/\/api\.openai\.com \(openai-responses\)/);
    expect(count(stderr.join(''), 'Codeep 4 created')).toBe(1);
  });

  it('codeep keys list, review --help and account push migrate too (once each launch kind, the first one creates)', async () => {
    expect((await launch('keys', 'list')).code).toBe(0);
    expect(count(stderr.join(''), 'Codeep 4 created')).toBe(1);
    stderr.length = 0;
    rmSync(providersFile());
    expect((await launch('review', '--help')).code).toBe(0);
    expect(count(stderr.join(''), 'Codeep 4 created')).toBe(1);
    stderr.length = 0;
    rmSync(providersFile());
    expect((await launch('account', 'push')).code).toBe(1);
    expect(count(stderr.join(''), 'Codeep 4 created')).toBe(1);
  });
});

describe('the launches that never ask the registry create nothing', () => {
  for (const args of [['--version'], ['--help'], ['--prompt'], ['hook', 'status'], ['acp']]) {
    it(`codeep ${args.join(' ')}`, async () => {
      process.env.OPENAI_BASE_URL = PROXY;
      await launch(...args);
      expect(existsSync(providersFile())).toBe(false);
      expect(listing()).toEqual([]);
      expect((await import('../config/index')).config.get('migratedAddresses')).toBeUndefined();
      expect([...stdout, ...stderr].join('')).not.toContain('Codeep 4 created');
    });
  }
});

describe('never over something that is not a missing file: nothing is created or changed, no .bak, no record', () => {
  const cases: Array<[string, () => void]> = [
    ['a link to nothing', () => symlinkSync(join(configDir(), 'nowhere', 'providers.json'), providersFile())],
    ['an unreadable file', () => writeFileSync(providersFile(), '{ "schemaVersion": 1, "providers": [ ')],
    ['"providers": []', () => writeFileSync(providersFile(), '{"schemaVersion":1,"providers":[]}\n')],
    ['a file of a newer version', () => writeFileSync(providersFile(), '{"schemaVersion":7,"providers":[]}\n')],
  ];
  for (const [label, make] of cases) {
    it(label, async () => {
      make();
      process.env.OPENAI_BASE_URL = PROXY;
      const before = listing();
      const bytes = label === 'a link to nothing' ? null : readFileSync(providersFile());
      await launch('keys', 'list');
      expect(listing()).toEqual(before);
      if (bytes !== null) expect(readFileSync(providersFile()).equals(bytes)).toBe(true);
      expect(existsSync(join(configDir(), 'nowhere'))).toBe(false);
      const mod = await import('../config/index');
      expect(mod.config.get('migratedAddresses')).toBeUndefined();
      expect(mod.isEnvApproved('openai', 'https://proxy.example:8443', 'OPENAI_API_KEY')).toBe(false);
      expect([...stdout, ...stderr].join('')).not.toContain('Codeep 4 created');
      rmSync(providersFile(), { force: true });
    });
  }
});
