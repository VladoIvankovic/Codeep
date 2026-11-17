/**
 * Step 3.6a, the whole flow over several "processes" (a fresh module graph each, as a new launch has; the same configuration folder and the same keychain), the way main.ts runs:
 * migrateProviders, reloadProviders, loadAllApiKeys, then the first request through a recording fetch. Proves O4 (two processes, both orders: the key is always where the FILE
 * sends the request, never a 401 for a parted key and address) and O7 (a folder that cannot be written: the session runs on the migrated providers in memory, the request goes to
 * the right address with the key, the notice is said, nothing is written). The keychain is this file's fake (kept on globalThis, so it outlives vi.resetModules); keys are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; if (!g.__flowKr) g.__flowKr = new Map<string, string>(); });
vi.mock('@napi-rs/keyring', () => {
  const store = (globalThis as Record<string, unknown>).__flowKr as Map<string, string>;
  const k = (s: string, a: string): string => `${s}::${a}`;
  class AsyncEntry {
    constructor(private s: string, private a: string) {}
    async getPassword() { return store.get(k(this.s, this.a)) ?? null; }
    async setPassword(v: string) { store.set(k(this.s, this.a), v); }
    async deletePassword() { return store.delete(k(this.s, this.a)); }
    async deleteCredential() { return store.delete(k(this.s, this.a)); }
  }
  class Entry {
    constructor(private s: string, private a: string) {}
    getPassword() { return store.get(k(this.s, this.a)) ?? null; }
    setPassword(v: string) { store.set(k(this.s, this.a), v); }
    deletePassword() { return store.delete(k(this.s, this.a)); }
    deleteCredential() { return store.delete(k(this.s, this.a)); }
  }
  return { AsyncEntry, Entry };
});

const KEYCHAIN = (globalThis as Record<string, unknown>).__flowKr as Map<string, string>;
const OLD_KEY = 'sk-test-flow-3x-openai-key-0123456789';
const PROXY = 'https://proxy.example:8443/v1';
let dir: string;
const savedDir = process.env.CODEEP_CONFIG_DIR;
const savedBase = process.env.OPENAI_BASE_URL;
const realFetch = globalThis.fetch;
let sent: Array<{ url: string; auth: string | null }>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-flow-'));
  KEYCHAIN.clear();
  // a clean 3.14.0 setup: openai active, its key in the keychain account of 3.x, the old index
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ migrationVersion: 4, provider: 'openai', model: 'gpt-6.1-sol', protocol: 'openai', configuredProviderIds: ['openai'] }));
  KEYCHAIN.set('codeep::api-key-openai', OLD_KEY);
  process.env.CODEEP_CONFIG_DIR = dir;
  delete process.env.OPENAI_BASE_URL;
  sent = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), auth: new Headers(init?.headers as HeadersInit).get('authorization') });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (savedBase === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = savedBase;
  process.env.CODEEP_CONFIG_DIR = savedDir;
  try { chmodSync(join(dir, 'ro'), 0o755); } catch { /* only some tests make it */ }
  rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

/** One launch: a fresh module graph; `keys` = a launch that loads keys and sends (the TUI); otherwise one that does not (`codeep usage`). Returns what it saw. */
async function launch(env: { OPENAI_BASE_URL?: string }, keys: boolean, file?: string): Promise<{ notice: string | null; origin: string | null; key: string }> {
  if (env.OPENAI_BASE_URL === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = env.OPENAI_BASE_URL;
  vi.resetModules();
  const reload = await import('./providerReload');
  const migration = reload.migrateProviders(file);
  const reloaded = await reload.reloadProviders(file, { reconcile: keys });
  const notice = [migration.notice, reloaded.notice].filter((n): n is string => n !== null).join('\n') || null;
  const cfg = await import('./index');
  const origin = cfg.keyOriginOf('openai');
  if (!keys) return { notice, origin, key: '' };
  await cfg.loadAllApiKeys();
  const key = await cfg.loadApiKey('openai', origin);
  const { chat } = await import('../api/index');
  await chat('hello', []).catch(() => 'refused');
  return { notice, origin, key };
}

describe('O4: two processes, two orders; the key is always where the file sends the request', () => {
  it('`codeep usage` WITH OPENAI_BASE_URL migrates; the TUI WITHOUT it adopts the 3.x key at the proxy and sends there with it', async () => {
    const usage = await launch({ OPENAI_BASE_URL: PROXY }, false);
    expect(usage.notice).toContain('OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443)');
    const tui = await launch({}, true);
    expect(tui.origin).toBe('https://proxy.example:8443');
    expect(tui.key).toBe(OLD_KEY);
    expect(sent.map((r) => r.url)).toEqual(['https://proxy.example:8443/v1/chat/completions']);
    expect(sent[0].auth).toBe(`Bearer ${OLD_KEY}`);
    expect([...KEYCHAIN.keys()].sort()).toEqual(['codeep::api-key-openai', 'codeep::api-key-openai@adopted', 'codeep::api-key-openai@https://proxy.example:8443']);
    expect(tui.notice).toBeNull(); // nothing to say: the file was made by the first launch, and no variable is set now
  });

  it('the TUI WITHOUT the variable migrates (official address) and adopts there; a later launch WITH it changes nothing and says so once', async () => {
    const first = await launch({}, true);
    expect(first.origin).toBe('https://api.openai.com');
    expect(first.key).toBe(OLD_KEY);
    expect(sent.map((r) => r.url)).toEqual(['https://api.openai.com/v1/chat/completions']);
    sent.length = 0;
    await launch({ OPENAI_BASE_URL: PROXY }, false); // `codeep usage` with the variable: the file exists, nothing is migrated
    const again = await launch({ OPENAI_BASE_URL: PROXY }, true);
    expect(again.origin).toBe('https://api.openai.com');
    expect(again.key).toBe(OLD_KEY);
    expect(sent.map((r) => r.url)).toEqual(['https://api.openai.com/v1/chat/completions']);
    expect(sent[0].auth).toBe(`Bearer ${OLD_KEY}`);
    expect(again.notice).toBe(`OPENAI_BASE_URL is set (https://proxy.example:8443), but Codeep 4 takes the address of openai from ${join(dir, 'providers.json')} (https://api.openai.com). Change it with: codeep provider set-url openai --protocol openai-chat ${PROXY}`);
    expect([...KEYCHAIN.keys()].filter((k) => k.includes('proxy'))).toEqual([]);
  });

  it('a refused OPENAI_BASE_URL: the template address, NO adoption (the 3.x record stays), no request with a key; the notice says which setting', async () => {
    const usage = await launch({ OPENAI_BASE_URL: 'proxy.example/v1' }, false);
    expect(usage.notice).toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts: openai keeps https://api.openai.com/v1');
    const tui = await launch({}, true);
    expect(tui.origin).toBe('https://api.openai.com');
    expect(tui.key).toBe('');
    expect(sent).toEqual([]);
    expect(KEYCHAIN.get('codeep::api-key-openai')).toBe(OLD_KEY);
    expect([...KEYCHAIN.keys()]).toEqual(['codeep::api-key-openai']);
  });
});

describe('O7: a folder that cannot be written', () => {
  it('the session runs on the migrated providers in memory: the request goes to the proxy with the 3.x key, the notice once per launch, nothing is written', async () => {
    mkdirSync(join(dir, 'ro'));
    chmodSync(join(dir, 'ro'), 0o555);
    const file = join(dir, 'ro', 'providers.json');
    const tui = await launch({ OPENAI_BASE_URL: PROXY }, true, file);
    expect(tui.notice).toMatch(/^Codeep could not create .*providers\.json \(could not [a-z ]+ \(EACCES\)\); this session uses the providers it would hold \(OPENAI_BASE_URL \u2192 openai \(https:\/\/proxy\.example:8443\)\)\.$/);
    expect(tui.notice?.split('\n')).toHaveLength(1);
    expect(tui.origin).toBe('https://proxy.example:8443');
    expect(tui.key).toBe(OLD_KEY);
    expect(sent.map((r) => r.url)).toEqual(['https://proxy.example:8443/v1/chat/completions']);
    expect(sent[0].auth).toBe(`Bearer ${OLD_KEY}`);
    expect(readdirSync(join(dir, 'ro'))).toEqual([]);
    expect(existsSync(file)).toBe(false);
    // the next launch tries again (and fails again), and says it again
    const next = await launch({ OPENAI_BASE_URL: PROXY }, false, file);
    expect(next.notice).toMatch(/^Codeep could not create /);
    expect(readdirSync(join(dir, 'ro'))).toEqual([]);
  });
});
