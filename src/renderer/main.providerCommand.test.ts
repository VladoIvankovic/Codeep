/**
 * `codeep provider ...` run the way the binary runs it (step 3.5b2 V4/V5, proof "Launch-razina"): main() reads process.argv. Pinned here: the launch kind exists and reaches
 * runProviderCommand with its words; the source is chosen first (the notice about the file goes to stderr once, stdout is the command's own, `--json` is one document); the saved
 * choice is NOT touched by list/show (no reconcile) and IS put right, with the one sentence, when a write removed the active provider; no key is loaded by list/show; the exit codes
 * (0 done, 1 refused, 2 usage); a file created by the command (the 24 templates + the change) gives no start notice to the next launch; `keys`, `usage` and `acp` are unchanged.
 * The harness (mocks of the TUI and of the key loaders) is the one of main.providers.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { runLoginFlow } from './loginFlow';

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

  loads: [] as Array<{ call: string; ids: readonly string[]; args: unknown[]; at: number }>,
  clock: 0,
  registry: null as null | { providerIds(): readonly string[] },
}));
vi.mock('../config/providerRegistry', async (importOriginal) => importOriginal<typeof import('../config/providerRegistry')>());
vi.mock('./loginFlow', () => ({
  runLoginFlow: vi.fn<typeof runLoginFlow>().mockResolvedValue('configured'),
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


describe('codeep provider: through main()', () => {
  it('list: the notice about the file once on stderr, the list on stdout, the saved choice untouched, no key loaded', async () => {
    writeProviders(provider('acme'), { id: 'dead', name: 'D', protocols: [] });
    const { code, config } = await launch('provider', 'list');
    expect(code).toBe(0);
    expect(count(stderr.join(''), '1 provider in')).toBe(1);
    expect(stdout.join('')).toContain(`${providersFile()}: 2 providers`);
    expect(stdout.join('')).toContain('#0   acme  ACME  ok');
    expect(stdout.join('')).not.toContain('cannot be used');
    expect(config.config.get('provider')).toBe(savedConfig.provider);
    expect(world.loads).toEqual([]);
  });

  it('list --json: stdout is exactly one JSON document; show of an id that is not there: exit 1; an unknown word: exit 2; --help: exit 0', async () => {
    writeProviders(provider('acme'));
    const json = await launch('provider', 'list', '--json');
    expect(json.code).toBe(0);
    expect(JSON.parse(stdout.join('')).providers[0].id).toBe('acme');
    stdout.length = 0;
    expect((await launch('provider', 'show', 'nope')).code).toBe(1);
    expect((await launch('provider', 'frobnicate')).code).toBe(2);
    stdout.length = 0;
    expect((await launch('provider', '--help')).code).toBe(0);
    expect(stdout.join('')).toContain('codeep provider import <file | -> [--yes]');
    stdout.length = 0;
    await launch('--help');
    expect(stdout.join('')).toContain('codeep provider list  The providers of providers.json');
  });

  // Codeep 4 as shipped: no providers until the user adds one; main() still migrates before the dispatch (3.5b2 review C-CV7), and with nothing of Codeep 3 to carry writes nothing.
  it('add --yes with no file and nothing of Codeep 3 to carry: the file is created with the one provider the user typed; the NEXT launch gives no start notice', async () => {
    before = (registry) => registry.setBuiltInProvidersForTests(null);
    const first = await launch('provider', 'list');
    expect(first.code).toBe(0);
    expect(stderr.join('')).not.toContain('Codeep 4 created');
    expect(existsSync(providersFile())).toBe(false);
    expect(first.registry.listProviders()).toEqual([]);
    stdout.length = 0;
    stderr.length = 0;
    const { code } = await launch('provider', 'add', 'acme', '--name', 'Acme', '--url', 'https://acme.example/v1', '--yes');
    expect(code).toBe(0);
    expect(stdout.join('')).toMatch(/Created \S*providers\.json\./); // the folder may print through /private (macOS tmpdir), as in the remove test
    const created = JSON.parse(readFileSync(providersFile(), 'utf8'));
    expect(created.providers.map((p: { id: string }) => p.id)).toEqual(['acme']);
    stdout.length = 0;
    stderr.length = 0;
    const next = await launch('keys', 'list');
    expect(next.code).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(next.registry.providerIds()).toEqual(['acme']);
    expect(next.registry.firstUsableProviderId()).toBe('acme');
  });

  it('without --yes and without a terminal nothing is written (exit 1)', async () => {
    writeProviders(provider('acme'), provider('beta'));
    const before = readFileSync(providersFile(), 'utf8');
    const { code } = await launch('provider', 'remove', 'acme');
    expect(code).toBe(1);
    expect(stderr.join('')).toContain('needs --yes when it cannot ask');
    expect(readFileSync(providersFile(), 'utf8')).toBe(before);
  });

  it('remove of the ACTIVE provider: written, the choice put right, and the one sentence once on stderr', async () => {
    writeProviders(provider('acme'), provider('beta'));
    const config = (await import('../config/index')).config;
    const original = [config.get('provider'), config.get('model'), config.get('protocol')];
    try {
      config.set('provider', 'acme');
      config.set('model', 'acme-model');
      config.set('protocol', 'openai');
      const { code } = await launch('provider', 'remove', 'acme', '--yes');
      expect(code).toBe(0);
      expect(count(stderr.join(''), 'Codeep switched from acme (acme-model) to beta (beta-model): acme is not in ')).toBe(1);
      expect((await import('../config/index')).config.get('provider')).toBe('beta');
      expect(stdout.join('')).toContain(`Removed acme (#0) from ${providersFile()}.`);
    } finally {
      const after = (await import('../config/index')).config;
      after.set('provider', original[0] as never);
      after.set('model', original[1] as never);
      after.set('protocol', original[2] as never);
    }
  });

  it('import <file> --yes and set-url --yes go through main() with their exit codes; keys, usage and acp still do what they did', async () => {
    writeProviders(provider('acme'));
    const src = join(folder, 'import.json');
    writeFileSync(src, JSON.stringify({ schemaVersion: 1, providers: [provider('beta')] }));
    expect((await launch('provider', 'import', src, '--yes')).code).toBe(0);
    expect(JSON.parse(readFileSync(providersFile(), 'utf8')).providers.map((p: { id: string }) => p.id)).toEqual(['acme', 'beta']);
    expect((await launch('provider', 'set-url', 'beta', 'https://moved.example/v1', '--yes')).code).toBe(0);
    expect(JSON.parse(readFileSync(providersFile(), 'utf8')).providers[1].protocols[0].baseUrl).toBe('https://moved.example/v1');
    expect((await launch('provider', 'set-url', 'openai', 'https://x.example', '--yes')).code).toBe(1);
    stdout.length = 0;
    expect((await launch('keys', 'list')).code).toBe(0);
    expect(stdout.join('')).toContain('Approved by you');
    stdout.length = 0;
    expect((await launch('usage', '--json')).code).toBe(0);
    expect(() => JSON.parse(stdout.join(''))).not.toThrow();
    expect((await launch('acp')).code).toBe(2);
  });
});
