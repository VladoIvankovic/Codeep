/**
 * OPENAI_API_KEY belongs to the address OPENAI_BASE_URL of the SAME shell names (review B-1 and A-1 of step 3.6a). 3.x sent the variable there; since 3.6a the address of `openai`
 * comes from providers.json only (Q4). So while this shell's OPENAI_BASE_URL names another origin than the file's openai-chat entry, or no address 4.0 accepts, the shell's
 * OPENAI_API_KEY is not read for the file's address, whatever is approved (config/index.ts `envAddressDivergence`, `isEnvReadable`, the key store's `envWithheld`), and the
 * request says why without advising an approval that would change nothing. The stored key and the file's address (Q4) are unchanged.
 *
 * Whole launches as main.ts runs them (migrateProviders, reloadProviders, loadAllApiKeys, then a request through a recording fetch), each a fresh module graph over one
 * configuration folder and one fake keychain. Keys are invented; nothing leaves the process.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; if (!g.__envAddrKr) g.__envAddrKr = new Map<string, string>(); });
vi.mock('@napi-rs/keyring', () => {
  const store = (globalThis as Record<string, unknown>).__envAddrKr as Map<string, string>;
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

const KEYCHAIN = (globalThis as Record<string, unknown>).__envAddrKr as Map<string, string>;
const P1 = 'https://p1.example.test/v1';
const P2 = 'https://p2.example.test/v1';
const P1_TOKEN = 'sk-test-envaddr-p1-proxy-token-000111';
const P2_TOKEN = 'sk-test-envaddr-p2-proxy-token-000222';
const REAL_TOKEN = 'sk-test-envaddr-openai-token-000333';
const OLD_KEY = 'sk-test-envaddr-3x-stored-openai-key-999';
const VARS = ['OPENAI_BASE_URL', 'OPENAI_API_KEY'] as const;
const saved: Record<string, string | undefined> = {};
const savedDir = process.env.CODEEP_CONFIG_DIR;
const realFetch = globalThis.fetch;
let root: string;
let cfgDir: string;
let FILE: string;
let sent: Array<{ url: string; auth: string | null; headers: Record<string, string> }>;

beforeAll(() => {
  expect(process.env.HOME?.startsWith('/Users/vladoivankovic')).toBe(false);
});

beforeEach(() => {
  for (const v of VARS) { saved[v] = process.env[v]; delete process.env[v]; }
  root = mkdtempSync(join(tmpdir(), 'codeep-envaddr-'));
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
    sent.push({ url: String(url), auth: headers.authorization ?? null, headers });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const v of VARS) { if (saved[v] === undefined) delete process.env[v]; else process.env[v] = saved[v]; }
  process.env.CODEEP_CONFIG_DIR = savedDir;
  rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

function threeX(withStoredKey: boolean): void {
  const cfg: Record<string, unknown> = { migrationVersion: 4, provider: 'openai', model: 'gpt-6.1-sol', protocol: 'openai' };
  if (withStoredKey) { cfg.configuredProviderIds = ['openai']; KEYCHAIN.set('codeep::api-key-openai', OLD_KEY); }
  writeFileSync(join(cfgDir, 'config.json'), JSON.stringify(cfg));
}

type Env = { OPENAI_BASE_URL?: string; OPENAI_API_KEY?: string };
/** One launch: `sends` false is `codeep usage` (migrates, reads the file, no key); true is the TUI and its first chat request. */
async function launch(env: Env, sends: boolean): Promise<{ notice: string | null; result: string }> {
  for (const v of VARS) { const value = env[v]; if (value === undefined) delete process.env[v]; else process.env[v] = value; }
  vi.resetModules();
  const reload = await import('./providerReload');
  const migration = reload.migrateProviders(FILE);
  const reloaded = await reload.reloadProviders(FILE, { reconcile: sends });
  const notice = [migration.notice, reloaded.notice].filter((n): n is string => n !== null).join('\n') || null;
  if (!sends) return { notice, result: 'no-request' };
  const cfg = await import('./index');
  await cfg.loadAllApiKeys();
  const { chat } = await import('../api/index');
  const result = await chat('hello', []).then(() => 'sent', (e: unknown) => `refused: ${e instanceof Error ? e.message : String(e)}`);
  return { notice, result };
}
const pairs = (): string[][] => sent.map((r) => [r.url, r.auth ?? '']);

describe('B-1: a later shell whose OPENAI_BASE_URL names another address than the file', () => {
  it('migrated without the variable; a shell with P1 and its token, no stored key: refused, nothing sent, the sentence names OPENAI_BASE_URL and set-url, never keys approve', async () => {
    threeX(false);
    await launch({}, false);
    const later = await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, true);
    expect(later.notice).toContain('OPENAI_BASE_URL is set (https://p1.example.test)');
    expect(sent).toEqual([]);
    // (re-pinned in step 3.5c3b, L6: the prose names the provider; the id stays in the command below)
    expect(later.result).toContain('OPENAI_API_KEY is not used: OPENAI_BASE_URL in this shell names https://p1.example.test, and Codeep 4 sends OpenAI to https://api.openai.com (providers.json).');
    expect(later.result).toContain('codeep provider set-url openai --protocol openai-chat "<address>"'); // quoted, as the other sentences (verification VC-5)
    expect(later.result).not.toContain('keys approve');
    expect(later.result).not.toContain(P1_TOKEN);
  });

  it('the same with a stored 3.x key: api.openai.com with the adopted stored key (Q4 stays), never the P1 token', async () => {
    threeX(true);
    await launch({}, false);
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, true);
    expect(pairs()).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${OLD_KEY}`]]);
  });

  it('migrated WITH P1 (its triple approved); a shell with P2 and its token, no stored key: the P2 token never reaches P1', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: P1 }, false);
    const later = await launch({ OPENAI_BASE_URL: P2, OPENAI_API_KEY: P2_TOKEN }, true);
    expect(sent).toEqual([]);
    expect(later.result).toContain('OPENAI_BASE_URL in this shell names https://p2.example.test');
  });

  it('the same with a stored 3.x key: P1 with the key adopted at P1, never the P2 token', async () => {
    threeX(true);
    await launch({ OPENAI_BASE_URL: P1 }, false);
    await launch({ OPENAI_BASE_URL: P2, OPENAI_API_KEY: P2_TOKEN }, true);
    expect(pairs()).toEqual([['https://p1.example.test/v1/chat/completions', `Bearer ${OLD_KEY}`]]);
  });
});

describe('A-1: an OPENAI_BASE_URL the 4.0 loader refuses, still set in the shell, never sends its token to api.openai.com', () => {
  for (const refused of ['HTTPS://p1.example.test/v1', 'https://p1.example.test/v1?api-version=1', 'p1.example.test/v1', 'https://user:pw@p1.example.test/v1', 'http://exa mple/v1', 'localhost:4000/v1']) {
    it(`${JSON.stringify(refused)}: no request, the sentence, no user name or token in it`, async () => {
      threeX(false);
      const first = await launch({ OPENAI_BASE_URL: refused }, false);
      expect(first.notice).toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts');
      const later = await launch({ OPENAI_BASE_URL: refused, OPENAI_API_KEY: P1_TOKEN }, true);
      expect(sent).toEqual([]);
      expect(later.result).toContain('OPENAI_API_KEY is not used: OPENAI_BASE_URL in this shell names');
      expect(later.result).not.toContain('pw@');
      expect(later.result).not.toContain(P1_TOKEN);
    });
  }

  it('a later shell WITHOUT the variable sends OPENAI_API_KEY to api.openai.com, as 3.14.0 did there (the record of "rejected" does not block the environment)', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: 'HTTPS://p1.example.test/v1' }, false);
    await launch({ OPENAI_API_KEY: REAL_TOKEN }, true);
    expect(pairs()).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${REAL_TOKEN}`]]);
  });

  it('a refused value on the official origin (upper-case path, a query) is not a divergence: the key is read there, as 3.14.0 sent it there', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: 'https://api.openai.com/v1?x=1' }, false);
    await launch({ OPENAI_BASE_URL: 'https://api.openai.com/v1?x=1', OPENAI_API_KEY: REAL_TOKEN }, true);
    expect(pairs()).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${REAL_TOKEN}`]]);
  });
});

describe('controls: what does NOT change', () => {
  it('the shell of the migration (P1 and the P1 token): P1 with the P1 token, no notice', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: P1 }, false);
    const later = await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, true);
    expect(later.notice).toBeNull();
    expect(pairs()).toEqual([['https://p1.example.test/v1/chat/completions', `Bearer ${P1_TOKEN}`]]);
  });

  it('no variable anywhere: api.openai.com with OPENAI_API_KEY (3.14.0)', async () => {
    threeX(false);
    await launch({}, false);
    await launch({ OPENAI_API_KEY: REAL_TOKEN }, true);
    expect(pairs()).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${REAL_TOKEN}`]]);
  });

  it('OPENAI_BASE_URL with the origin of the file and another path: the same origin, read', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: P1 }, false);
    await launch({ OPENAI_BASE_URL: 'https://p1.example.test/other/v1', OPENAI_API_KEY: P1_TOKEN }, true);
    expect(sent.map((r) => r.auth)).toEqual([`Bearer ${P1_TOKEN}`]);
  });
});

describe('a ${OPENAI_API_KEY} header of the file follows the same rule (the request approver and validateApiKey)', () => {
  async function fileWithHeader(): Promise<void> {
    const { LEGACY_TEMPLATE_TEXTS } = await import('./legacyTemplates/bundle');
    const texts = LEGACY_TEMPLATE_TEXTS as Record<string, string>;
    const providers = Object.keys(texts).map((id) => {
      const p = JSON.parse(texts[id]).providers[0] as { id: string; protocols: Array<{ protocol: string; headers?: Record<string, string> }> };
      if (p.id === 'openai') for (const e of p.protocols) if (e.protocol === 'openai-chat') e.headers = { ...(e.headers ?? {}), 'X-Team-Key': '${OPENAI_API_KEY}' };
      return p;
    });
    writeFileSync(FILE, `${JSON.stringify({ schemaVersion: 1, providers }, null, 2)}\n`);
  }

  it('the shell names another address: the header is left out of the chat request and of the key check; without the variable it is sent (the control)', async () => {
    threeX(true);
    await fileWithHeader();
    await launch({}, true); // the 3.x key is adopted at api.openai.com (no variable in this shell)
    sent = [];
    await launch({ OPENAI_BASE_URL: P1, OPENAI_API_KEY: P1_TOKEN }, true);
    expect(pairs()).toEqual([['https://api.openai.com/v1/chat/completions', `Bearer ${OLD_KEY}`]]);
    expect(sent[0].headers['x-team-key']).toBeUndefined();
    const { validateApiKey } = await import('../api/index');
    await validateApiKey('sk-test-envaddr-explicit-key-444', 'openai');
    expect(sent).toHaveLength(2);
    expect(sent[1].headers['x-team-key']).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(P1_TOKEN);

    sent = [];
    await launch({ OPENAI_API_KEY: REAL_TOKEN }, true);
    expect(sent[0].headers['x-team-key']).toBe(REAL_TOKEN);
    const control = await import('../api/index');
    await control.validateApiKey('sk-test-envaddr-explicit-key-444', 'openai');
    expect(sent[1].headers['x-team-key']).toBe(REAL_TOKEN);
  });
});

describe('the start notice and the withholding never disagree for the address of openai', () => {
  it('for a table of values, the notice appears exactly when the variable is withheld; only openai has such a variable', async () => {
    threeX(false);
    await launch({ OPENAI_BASE_URL: P1 }, false);
    const reload = await import('./providerReload');
    const cfg = await import('./index');
    const values = [undefined, '', '   ', P1, `${P1}/`, ' https://p1.example.test/v1 ', 'https://p1.example.test/other', P2, 'https://api.openai.com/v1', 'HTTPS://p1.example.test/v1', 'p1.example.test', 'https://u:p@p1.example.test/v1'];
    let withheld = 0;
    for (const value of values) {
      const env: Record<string, string | undefined> = value === undefined ? {} : { OPENAI_BASE_URL: value };
      const divergence = cfg.envAddressDivergence('openai', env);
      expect(reload.openaiBaseUrlNotice(FILE, env) !== null, String(value)).toBe(divergence !== null);
      // for the file's openai-chat address the notice and the general rule (isEnvWithheld: variable and origin) agree
      expect(cfg.isEnvWithheld('OPENAI_API_KEY', 'https://p1.example.test', env), String(value)).toBe(divergence !== null);
      if (divergence !== null) { withheld++; expect(divergence.variables).toEqual(['OPENAI_API_KEY']); }
    }
    // P2, the official address and a value with no scheme; an upper-case scheme and a user name keep the origin of the file (the URL parser), so they are not withheld
    expect(withheld).toBe(3);
    for (const id of ['custom', 'ollama', 'anthropic', 'z.ai', 'constructor']) expect(cfg.envAddressDivergence(id, { OPENAI_BASE_URL: P2 }), id).toBeNull();
    expect(JSON.parse(readFileSync(join(cfgDir, 'config.json'), 'utf8')).migratedAddresses.openai).toBe(P1);
  });
});
