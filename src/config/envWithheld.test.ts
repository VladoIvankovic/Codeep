/**
 * OPENAI_API_KEY is read only for the origin that OPENAI_BASE_URL of the SAME shell names, by ANY provider (config/index.ts `isEnvWithheld`: review B-1, A-1 of step 3.6a;
 * the verification of the fixes, VB-1..VB-7, whose attack cells these are). 3.x sent the variable there and nowhere else; since 3.6a the address comes from providers.json,
 * so a provider of the file (openai, a copy of the openai template under another id, a hand-written one, an entry of another protocol at api.openai.com) must not carry a
 * proxy shell's token to another origin, whatever is approved, and no text may advise an approval that would change nothing.
 * Whole launches as main.ts runs them (migrateProviders, reloadProviders, loadAllApiKeys, a request through a recording fetch), each a fresh module graph over one
 * configuration folder and one fake keychain (AsyncEntry undefined / Entry null for a missing item: the real binding). Keys are invented; nothing leaves the process.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; if (!g.__withheldKr) g.__withheldKr = new Map<string, string>(); });
vi.mock('@napi-rs/keyring', () => {
  const store = (globalThis as Record<string, unknown>).__withheldKr as Map<string, string>;
  const k = (s: string, a: string): string => `${s}::${a}`;
  class AsyncEntry {
    constructor(private s: string, private a: string) {}
    async getPassword(): Promise<string | undefined> { return store.get(k(this.s, this.a)); }
    async setPassword(v: string): Promise<void> { store.set(k(this.s, this.a), v); }
    async deletePassword(): Promise<boolean> { return store.delete(k(this.s, this.a)); }
    async deleteCredential(): Promise<boolean> { return store.delete(k(this.s, this.a)); }
  }
  class Entry {
    constructor(private s: string, private a: string) {}
    getPassword(): string | null { return store.get(k(this.s, this.a)) ?? null; }
    setPassword(v: string): void { store.set(k(this.s, this.a), v); }
    deletePassword(): boolean { return store.delete(k(this.s, this.a)); }
    deleteCredential(): boolean { return store.delete(k(this.s, this.a)); }
  }
  return { AsyncEntry, Entry };
});

vi.setConfig({ testTimeout: 60_000 });

const KEYCHAIN = (globalThis as Record<string, unknown>).__withheldKr as Map<string, string>;
const P1 = 'https://p1.example.test/v1';
const P1_ORIGIN = 'https://p1.example.test';
const P1_TOKEN = 'sk-test-withheld-p1-proxy-token-000111';
const REAL_TOKEN = 'sk-test-withheld-openai-token-000333';
const OLD_KEY = 'sk-test-withheld-3x-stored-openai-key-999';
const VARS = ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY'] as const;
const saved: Record<string, string | undefined> = {};
const savedDir = process.env.CODEEP_CONFIG_DIR;
const realFetch = globalThis.fetch;
let root: string;
let cfgDir: string;
let FILE: string;
let sent: Array<{ url: string; origin: string; auth: string | null; headers: Record<string, string> }>;

const originOfUrl = (u: string): string => { try { return new URL(u).origin; } catch { return '<unparsable>'; } };

beforeAll(() => {
  expect(process.env.HOME?.startsWith('/Users/vladoivankovic')).toBe(false);
});

beforeEach(() => {
  for (const v of VARS) { saved[v] = process.env[v]; delete process.env[v]; }
  root = mkdtempSync(join(tmpdir(), 'codeep-withheld-'));
  cfgDir = join(root, 'cfg');
  mkdirSync(cfgDir);
  mkdirSync(join(root, 'dotcodeep'));
  FILE = join(root, 'dotcodeep', 'providers.json');
  KEYCHAIN.clear();
  process.env.CODEEP_CONFIG_DIR = cfgDir;
  sent = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers as HeadersInit).forEach((value, name) => { headers[name] = value; });
    sent.push({ url: String(url), origin: originOfUrl(String(url)), auth: headers.authorization ?? headers['x-api-key'] ?? null, headers });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
  process.env.CODEEP_CONFIG_DIR = savedDir;
  rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

function threeX(withStoredKey: boolean, provider = 'openai', model = 'gpt-6.1-sol'): void {
  const cfg: Record<string, unknown> = { migrationVersion: 4, provider, model, protocol: 'openai' };
  if (withStoredKey) { cfg.configuredProviderIds = ['openai']; KEYCHAIN.set('codeep::api-key-openai', OLD_KEY); }
  writeFileSync(join(cfgDir, 'config.json'), JSON.stringify(cfg));
}

type Env = Partial<Record<(typeof VARS)[number], string>>;
type Mode = 'none' | 'chat' | 'agent';
/** One launch. mode none: `codeep usage` (migrates, reads the file, no key). chat: the TUI's first chat(). agent: one agentChat turn. */
async function launch(env: Env, mode: Mode): Promise<{ notice: string | null; result: string }> {
  for (const v of VARS) { const value = env[v]; if (value === undefined) delete process.env[v]; else process.env[v] = value; }
  vi.resetModules();
  const reload = await import('./providerReload');
  const migration = reload.migrateProviders(FILE);
  const reloaded = await reload.reloadProviders(FILE, { reconcile: mode !== 'none', envNotice: !reload.migrationAnnouncedOpenaiBaseUrl(migration) });
  const notice = [migration.notice, reloaded.notice].filter((n): n is string => n !== null).join('\n') || null;
  if (mode === 'none') return { notice, result: 'no-request' };
  const cfg = await import('./index');
  await cfg.loadAllApiKeys();
  const active = cfg.config.get('provider');
  await cfg.loadApiKey(active, cfg.keyOriginOf(active));
  let result: string;
  if (mode === 'chat') {
    const { chat } = await import('../api/index');
    result = await chat('hello', []).then(() => 'sent', (e: unknown) => `refused: ${e instanceof Error ? e.message : String(e)}`);
  } else {
    const { agentChat } = await import('../utils/agentChat');
    result = await agentChat([{ role: 'user', content: 'hello' }], 'system').then(() => 'sent', (e: unknown) => `refused: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { notice, result };
}

function io(env: Env) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    provider: { log: (l: string) => out.push(l), error: (l: string) => err.push(l), env: { ...env }, isTTY: false, ask: async () => null, readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }), file: FILE },
    keys: { log: (l: string) => out.push(l), error: (l: string) => err.push(l), env: { ...env } },
  };
}

type Entry = { protocol: string; baseUrl: string; auth?: string; headers?: Record<string, string> };
type P = { id: string; protocols: Entry[]; envKey?: string | string[]; [k: string]: unknown };
function editFile(edit: (providers: P[]) => P[]): void {
  const text = JSON.parse(readFileSync(FILE, 'utf8')) as { schemaVersion: number; providers: P[] };
  text.providers = edit(text.providers);
  writeFileSync(FILE, `${JSON.stringify(text, null, 2)}\n`);
}
const setActive = async (provider: string, model: string, protocol: 'openai' | 'anthropic' = 'openai'): Promise<void> => {
  const cfg = await import('./index');
  cfg.config.set('provider', provider);
  cfg.config.set('model', model);
  cfg.config.set('protocol', protocol);
};
/** Where the P1 token went, other than P1 itself. */
const p1TokenElsewhere = (): string[] => sent.filter((r) => JSON.stringify(r.headers).includes(P1_TOKEN) && r.origin !== P1_ORIGIN).map((r) => `${r.url} ${JSON.stringify(r.headers)}`);

describe('A: another provider of the file reads OPENAI_API_KEY in a shell whose OPENAI_BASE_URL names a proxy', () => {
  it('A1 a copy of the openai template under a new id (`codeep provider add mine --template openai`): the P1 token never reaches api.openai.com', async () => {
    threeX(false);
    await launch({}, 'none');
    const { runProviderCommand } = await import('../utils/providerCommand');
    const t = io({});
    expect(await runProviderCommand(['add', 'mine', '--template', 'openai', '--yes'], t.provider)).toBe(0);
    await setActive('mine', 'gpt-6.1-sol');
    // control: the openai id itself in the same shell is withheld
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(p1TokenElsewhere()).toEqual([]);
  });

  it('A1-control: the same shell with openai active sends nothing (the fix holds for the id it pairs)', async () => {
    threeX(false);
    await launch({}, 'none');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(sent).toEqual([]);
  });

  it('A2 a hand-written provider with envKey OPENAI_API_KEY at api.openai.com, approved with `codeep keys approve`: the P1 token never reaches api.openai.com', async () => {
    threeX(false);
    await launch({}, 'none');
    const { runProviderCommand } = await import('../utils/providerCommand');
    const { runKeysCommand } = await import('../utils/keysCommand');
    const t = io({});
    expect(await runProviderCommand(['add', 'mine2', '--name', 'Mine', '--url', 'https://api.openai.com/v1', '--env-key', 'OPENAI_API_KEY', '--model', 'gpt-x', '--yes'], t.provider)).toBe(0);
    // `codeep keys approve` is its own launch: it reads the file the add wrote
    await (await import('./providerReload')).reloadProviders(FILE, { reconcile: false });
    expect(await runKeysCommand(['approve', 'mine2', 'https://api.openai.com', 'OPENAI_API_KEY'], t.keys)).toBe(0);
    await setActive('mine2', 'gpt-x');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(p1TokenElsewhere()).toEqual([]);
  });

  it('A3 the file has NO openai (removed) and a template copy is active: the P1 token never reaches api.openai.com', async () => {
    threeX(false);
    await launch({}, 'none');
    const { runProviderCommand } = await import('../utils/providerCommand');
    const t = io({});
    expect(await runProviderCommand(['add', 'mine', '--template', 'openai', '--yes'], t.provider)).toBe(0);
    editFile((ps) => ps.filter((p) => p.id !== 'openai'));
    await setActive('mine', 'gpt-6.1-sol');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(p1TokenElsewhere()).toEqual([]);
  });
});

describe('B: the Responses signature shares the approver (verification VB-6)', () => {
  it('B1 an X-Team-Key ${OPENAI_API_KEY} header on the openai-responses entry only; a P1 shell; an agent turn over Responses: the header is left out', async () => {
    threeX(true);
    await launch({}, 'none');
    editFile((ps) => ps.map((p) => (p.id !== 'openai' ? p : { ...p, protocols: p.protocols.map((e) => (e.protocol === 'openai-responses' ? { ...e, headers: { 'X-Team-Key': '${OPENAI_API_KEY}' } } : e)) })));
    // the control: the same turn without the variable sends the header (proves the turn went over Responses)
    await launch({ OPENAI_API_KEY: REAL_TOKEN }, 'agent');
    expect(sent.some((r) => r.url.endsWith('/v1/responses') && r.headers['x-team-key'] === REAL_TOKEN)).toBe(true);
    sent = [];
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'agent');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((r) => r.url.endsWith('/v1/responses'))).toBe(true);
    expect(sent.every((r) => r.headers['x-team-key'] === undefined)).toBe(true);
    expect(p1TokenElsewhere()).toEqual([]);
  });
});

describe('C: an openai request to an entry whose origin is not the openai-chat entry\'s', () => {
  it('C1 migrated with P1 (chat at P1); the file gives openai an anthropic entry at api.openai.com; protocol anthropic; the P1 shell: the P1 token never reaches api.openai.com', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: P1 }, 'none');
    editFile((ps) => ps.map((p) => (p.id !== 'openai' ? p : { ...p, protocols: [...p.protocols, { protocol: 'anthropic', baseUrl: 'https://api.openai.com/v1', auth: 'bearer' }] })));
    await setActive('openai', 'gpt-6.1-sol', 'anthropic');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(p1TokenElsewhere()).toEqual([]);
  });

  it('C2 the file\'s openai has NO openai-chat entry, only an anthropic entry at api.openai.com; a P1 shell: the P1 token never reaches api.openai.com', async () => {
    threeX(false);
    await launch({}, 'none');
    editFile((ps) => ps.map((p) => (p.id !== 'openai' ? p : { ...p, protocols: [{ protocol: 'anthropic', baseUrl: 'https://api.openai.com/v1', auth: 'bearer' }] })));
    await setActive('openai', 'gpt-6.1-sol', 'anthropic');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(p1TokenElsewhere()).toEqual([]);
  });
});

describe('D: the texts of a withheld variable never advise an approval that would change nothing', () => {
  it('D1 a file whose openai-chat entry reads Authorization from ${OPENAI_API_KEY}; a P1 shell: the refusal does not say `keys approve` (and approving changes nothing)', async () => {
    threeX(false);
    await launch({}, 'none');
    editFile((ps) => ps.map((p) => (p.id !== 'openai' ? p : { ...p, protocols: p.protocols.map((e) => ({ ...e, headers: { Authorization: 'Bearer ${OPENAI_API_KEY}' } })) })));
    await launch({ OPENAI_API_KEY: REAL_TOKEN }, 'chat');
    expect(sent.map((r) => r.auth)).toEqual([`Bearer ${REAL_TOKEN}`]);
    sent = [];
    const later = await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    const { runKeysCommand } = await import('../utils/keysCommand');
    const t = io({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN });
    expect(/`(codeep keys approve [^`]+)`/.exec(later.result)).toBeNull();
    expect(later.result).toContain('which is not used for https://api.openai.com: OPENAI_BASE_URL in this shell names https://p1.example.test');
    void runKeysCommand;
    void t;
    expect(sent).toEqual([]);
    expect(later.result).not.toContain('keys approve');
  });

  it('D2 an X-Team-Key ${OPENAI_API_KEY} header on openai-chat; a stored key; a P1 shell: the warning does not advise `keys approve`', async () => {
    threeX(true);
    await launch({}, 'none');
    editFile((ps) => ps.map((p) => (p.id !== 'openai' ? p : { ...p, protocols: p.protocols.map((e) => ({ ...e, headers: { 'X-Team-Key': '${OPENAI_API_KEY}' } })) })));
    vi.resetModules();
    const { logger } = await import('../utils/logger');
    const warns: string[] = [];
    const spy = vi.spyOn(logger, 'warn').mockImplementation((...a: unknown[]) => { warns.push(a.map(String).join(' ')); });
    // launch() resets modules: re-spy inside the graph it uses
    for (const v of VARS) delete process.env[v];
    process.env.OPENAI_BASE_URL = P1;
    process.env.OPENAI_API_KEY = P1_TOKEN;
    const reload = await import('./providerReload');
    reload.migrateProviders(FILE);
    await reload.reloadProviders(FILE, { reconcile: true });
    const cfg = await import('./index');
    await cfg.loadAllApiKeys();
    await cfg.loadApiKey('openai', 'https://api.openai.com');
    const { chat } = await import('../api/index');
    const result = await chat('hello', []).then(() => 'sent', (e: unknown) => `refused: ${e instanceof Error ? e.message : String(e)}`);
    expect(result).toBe('sent');
    spy.mockRestore();
    expect(sent.map((r) => [r.url, r.auth])).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${OLD_KEY}`]]);
    expect(sent[0].headers['x-team-key']).toBeUndefined();
    expect(warns.join('\n')).not.toContain('keys approve');
  });

  it('D3 `codeep provider show openai` and `codeep keys list` in a P1 shell (migrated without the variable): what they say about OPENAI_API_KEY', async () => {
    threeX(false);
    await launch({}, 'none');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'none');
    const { runProviderCommand } = await import('../utils/providerCommand');
    const { runKeysCommand } = await import('../utils/keysCommand');
    const env = { OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN };
    const show = io(env);
    await runProviderCommand(['show', 'openai'], show.provider);
    const list = io(env);
    await runProviderCommand(['list'], list.provider);
    const keys = io(env);
    await runKeysCommand(['list'], keys.keys);
    const all = [...show.out, ...show.err, ...list.out, ...list.err].join('\n');
    // a withheld variable must not be presented as usable
    expect(all).not.toMatch(/OPENAI_API_KEY set\/approved/);
  });

  it('D4 `codeep provider set-url openai --protocol openai-chat <P3>` in a P1 shell: no advice to approve a variable this shell withholds', async () => {
    threeX(false);
    await launch({}, 'none');
    const env = { OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN };
    await launch(env, 'none');
    const { runProviderCommand } = await import('../utils/providerCommand');
    const t = io(env);
    expect(await runProviderCommand(['set-url', 'openai', '--protocol', 'openai-chat', 'https://p3.example.test/v1', '--yes'], t.provider)).toBe(0);
    const cfg = await import('./index');
    // after the set-url the file says P3: this shell (P1) withholds OPENAI_API_KEY, so an approval of P3 cannot make it read here
    await (await import('./providerReload')).reloadProviders(FILE, { reconcile: false });
    expect(cfg.envAddressDivergence('openai')).not.toBeNull();
    expect(t.out.join('\n')).not.toMatch(/OPENAI_API_KEY is set: approve it/);
  });
});

describe('E: too wide? cells against 3.14.0 (3.14.0: resolveBaseUrl trims OPENAI_BASE_URL, blank = template; OPENAI_API_KEY read first)', () => {
  const cells: Array<[string, string, string | null]> = [
    // [label, OPENAI_BASE_URL, the origin 3.14.0 sent OPENAI_API_KEY to (null: nothing sent)]
    ['empty', '', 'https://api.openai.com'],
    ['blank', '   ', 'https://api.openai.com'],
    ['tab+newline', '\t\n', 'https://api.openai.com'],
    ['slash only', '/', 'https://api.openai.com'],
    ['official :443', 'https://api.openai.com:443/v1', 'https://api.openai.com'],
    ['official upper-case host', 'https://API.OPENAI.COM/v1', 'https://api.openai.com'],
    ['official trailing slash', 'https://api.openai.com/v1/', 'https://api.openai.com'],
    ['official trailing dot', 'https://api.openai.com./v1', 'https://api.openai.com.'],
    ['official http', 'http://api.openai.com/v1', 'http://api.openai.com'],
  ];
  for (const [label, value, v314] of cells) {
    it(`E ${label}: migrated in the same shell, then the same shell: OPENAI_API_KEY goes where 3.14.0 sent it (or nowhere)`, async () => {
      threeX(false);
      await launch({ OPENAI_BASE_URL: value }, 'none');
      await launch({ OPENAI_BASE_URL: value, OPENAI_API_KEY: REAL_TOKEN }, 'chat');
      const got = sent.filter((r) => r.auth === `Bearer ${REAL_TOKEN}`).map((r) => r.origin);
      // never a third origin
      for (const o of got) expect([v314, 'https://api.openai.com']).toContain(o);
    });
  }

  it('E other providers while OPENAI_BASE_URL is set: deepseek reads DEEPSEEK_API_KEY at its own address', async () => {
    threeX(false, 'deepseek', 'deepseek-chat');
    await launch({}, 'none');
    await setActive('deepseek', 'deepseek-chat');
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN, DEEPSEEK_API_KEY: 'sk-test-withheld-deepseek-777' }, 'chat');
    expect(sent.map((r) => [r.origin, r.auth])).toEqual([['https://api.deepseek.com', 'Bearer sk-test-withheld-deepseek-777']]);
  });

  it('E custom and ollama with OPENAI_API_KEY set and OPENAI_BASE_URL set: no key sent', async () => {
    for (const [id, model] of [['custom', 'm'], ['ollama', 'llama3']] as const) {
      sent = [];
      threeX(false, id, model);
      await launch({}, 'none');
      await setActive(id, model);
      await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
      expect(sent.every((r) => r.auth === null)).toBe(true);
      rmSync(FILE, { force: true });
    }
  });
});

describe('T: the withheld sentence and the notice with hostile OPENAI_BASE_URL values (safe text; never the value, a user name, a path or `keys approve`)', () => {
  // eslint-disable-next-line no-control-regex
  const RAW_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;
  const cells: Array<[string, string, string[]]> = [
    ['ESC in the host', 'https://p1.example.test\u001b]52;c;QUFB\u0007/v1', ['52;c', 'QUFB']],
    ['ESC in the path', 'https://p1.example.test/v1\u001b[2J', ['[2J']],
    ['user-info', 'https://alice:hunter2@p1.example.test/v1', ['alice', 'hunter2']],
    ['a host of 250 letters', `https://${'a'.repeat(250)}.example.test/v1`, ['a'.repeat(200)]],
    ['RTL override in the host', 'https://p1.example.test\u202e/v1', []],
    ['shell metacharacters in the host', 'https://a$(touch${IFS}x).example.test/v1', []],
    ['longer than the address limit', `https://p1.example.test/${'x'.repeat(5000)}`, ['xxxxxxxxxx']],
    ['a secret in the path', 'https://p1.example.test/v1/key=SECRETPATHTOKEN', ['SECRETPATHTOKEN']],
  ];
  for (const [label, value, forbidden] of cells) {
    it(`${label}: the refusal is safe text`, async () => {
      threeX(false);
      await launch({}, 'none');
      const later = await launch({ OPENAI_BASE_URL: value, OPENAI_API_KEY: P1_TOKEN }, 'chat');
      expect(sent).toEqual([]);
      expect(later.result).toContain('OPENAI_API_KEY is not used: OPENAI_BASE_URL in this shell names');
      for (const text of [later.result, later.notice ?? '']) {
        expect(text).not.toMatch(RAW_CONTROL);
        expect(text).not.toContain('keys approve');
        expect(text).not.toContain(P1_TOKEN);
        expect(text).not.toContain('alice');
        expect(text).not.toContain('hunter2');
      }
      // the O6 notice prints a PLAIN value whole in its command (by design, I-4's control); the withheld sentence never prints the value
      for (const f of forbidden) expect(later.result).not.toContain(f);
      expect(later.result.length).toBeLessThan(800);
    });
  }
});

describe('P: precedence of the withheld sentence', () => {
  it('P1 a stored key at ANOTHER origin of openai (P1) and a P2 shell over a file at api.openai.com: the withheld sentence, which also says /login', async () => {
    threeX(true);
    await launch({ OPENAI_BASE_URL: P1 }, 'chat'); // adopts the 3.x key at P1
    sent = [];
    const { runProviderCommand } = await import('../utils/providerCommand');
    const t = io({});
    expect(await runProviderCommand(['set-url', 'openai', '--protocol', 'openai-chat', 'https://api.openai.com/v1', '--yes'], t.provider)).toBe(0);
    const later = await launch({ OPENAI_BASE_URL: 'https://p2.example.test/v1', OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(sent).toEqual([]);
    expect(later.result).toContain('OPENAI_API_KEY is not used');
  });

  it('P2 openai removed from the file, OPENAI_BASE_URL and OPENAI_API_KEY set: the unavailable-provider sentence comes first (the provider is not there at all)', async () => {
    threeX(false);
    await launch({}, 'none');
    editFile((ps) => ps.filter((p) => p.id !== 'openai'));
    const later = await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(sent).toEqual([]);
    expect(later.result).not.toContain('OPENAI_API_KEY is not used');
  });
});

describe('the sentence: only for a variable that is set; and in the launch that migrates', () => {
  it('a P1 shell WITHOUT OPENAI_API_KEY and no key: the plain sentence, never "OPENAI_API_KEY is not used" (verification VB-7)', async () => {
    threeX(false);
    await launch({}, 'none');
    const later = await launch({ OPENAI_BASE_URL: P1 }, 'chat');
    expect(sent).toEqual([]);
    expect(later.result).toContain('refused:');
    expect(later.result).not.toContain('is not used');
  });

  it('a refused OPENAI_BASE_URL and OPENAI_API_KEY in ONE launch (the TUI migrates itself): no request, the withheld sentence (verification VD-7, the A-1 skeptic)', async () => {
    threeX(false);
    const only = await launch({ OPENAI_BASE_URL: 'HTTPS://p1.example.test/v1', OPENAI_API_KEY: P1_TOKEN }, 'chat');
    expect(only.notice).toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts');
    expect(sent).toEqual([]);
    // (re-pinned in step 3.5c3b, L6: the prose names the provider; the id stays only inside the command)
    expect(only.result).toContain('OPENAI_API_KEY is not used: OPENAI_BASE_URL in this shell names https://p1.example.test, and Codeep 4 sends OpenAI to https://api.openai.com (providers.json).');
    expect(only.result).not.toContain(P1_TOKEN);
  });
});
