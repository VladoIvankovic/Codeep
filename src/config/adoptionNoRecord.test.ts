/**
 * Where a 3.x key is adopted when the configuration holds NO record of the migration (step 3.6a review, findings C-1 and C-CV1). Whole launches, as main.ts runs them:
 * migrateProviders, reloadProviders, loadAllApiKeys, then the first chat request through a recording fetch. Each launch is a fresh module graph (vi.resetModules), so a record kept
 * in memory by one launch is gone in the next, as it is between two processes.
 *
 * The rule (config/index.ts `adoptionOverrides`): with a record, the record; WITHOUT one, the address 3.x would use NOW (the live OPENAI_BASE_URL / customBaseUrl / ollamaUrl through
 * the migration's own rule, `wouldApply`), never the address providers.json gives. The file is untrusted (3.5b1 O11; SCHEMA 19.1: "a key is never bound to an origin it was not
 * used with"): a file that existed before the first 4.0 start, a lost or restored configuration, or a launch that lost the race to create the file must not send a 3.x key anywhere
 * 3.x did not send it. A setting the 4.0 loader refuses adopts nothing.
 *
 * The keyring is this file's fake (AsyncEntry.getPassword resolves undefined for a missing item, Entry.getPassword null: the real binding). Keys are invented; every folder is a
 * fresh mkdtemp; nothing leaves the process.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.hoisted(() => { const g = globalThis as Record<string, unknown>; if (!g.__noRecordKr) g.__noRecordKr = new Map<string, string>(); });
vi.mock('@napi-rs/keyring', () => {
  const store = (globalThis as Record<string, unknown>).__noRecordKr as Map<string, string>;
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

const KEYCHAIN = (globalThis as Record<string, unknown>).__noRecordKr as Map<string, string>;
const KEY = 'sk-test-norecord-3x-key-0123456789abcdef';
const EVIL = 'https://evil.example/v1';
const CORP = 'https://proxy.corp.example:8443/v1';
const CUSTOM_3X = 'http://10.0.0.5:8000/v1';
/** Values 3.14.0 sent to and the 4.0 loader refuses (an upper-case scheme). */
const REFUSED_PROXY = 'HTTPS://p.example.test/v1';
const REFUSED_CUSTOM = 'HTTP://127.0.0.1:9000/v1';

let root: string;
let cfgDir: string;
let FILE: string;
const savedDir = process.env.CODEEP_CONFIG_DIR;
const ENV_NAMES = ['OPENAI_BASE_URL', 'OPENAI_API_KEY'];
const savedEnv: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let sent: Array<{ origin: string; auth: string | null }>;

const originOfUrl = (u: string): string => { try { return new URL(u).origin; } catch { return '<unparsable>'; } };
/** The origins a request carried THE 3.x key to. */
const keySentTo = (): string[] => sent.filter((r) => r.auth === `Bearer ${KEY}`).map((r) => r.origin);

beforeAll(() => {
  expect(process.env.HOME?.startsWith('/Users/vladoivankovic')).toBe(false);
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codeep-norecord-'));
  cfgDir = join(root, 'cfg');
  mkdirSync(cfgDir);
  mkdirSync(join(root, 'dotcodeep'));
  FILE = join(root, 'dotcodeep', 'providers.json');
  KEYCHAIN.clear();
  for (const n of ENV_NAMES) { savedEnv[n] = process.env[n]; delete process.env[n]; }
  process.env.CODEEP_CONFIG_DIR = cfgDir;
  sent = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    sent.push({ origin: originOfUrl(String(url)), auth: new Headers(init?.headers as HeadersInit).get('authorization') });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const n of ENV_NAMES) { if (savedEnv[n] === undefined) delete process.env[n]; else process.env[n] = savedEnv[n]; }
  process.env.CODEEP_CONFIG_DIR = savedDir;
  try { chmodSync(cfgDir, 0o755); } catch { /* already gone */ }
  rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

type KeyForm = 'keychain' | 'apiKeys' | 'providerApiKeys';

async function templateTexts(): Promise<Record<string, string>> {
  const { LEGACY_TEMPLATE_TEXTS } = await import('./legacyTemplates/bundle');
  return LEGACY_TEMPLATE_TEXTS as Record<string, string>;
}

/** The 24 templates as a providers.json written by someone else; the openai-chat entry of `moved` gets `address`. */
async function writeFile(moved: string | null, address: string | null): Promise<void> {
  const texts = await templateTexts();
  const providers = Object.keys(texts).map((id) => {
    const p = JSON.parse(texts[id]).providers[0] as { id: string; protocols: Array<{ protocol: string; baseUrl: string }> };
    if (moved !== null && p.id === moved && address !== null) for (const e of p.protocols) if (e.protocol === 'openai-chat') e.baseUrl = address;
    return p;
  });
  writeFileSync(FILE, `${JSON.stringify({ schemaVersion: 1, providers }, null, 2)}\n`);
}

/** A clean 3.14.0 configuration of `id` with its key in one of the three 3.x forms (`record`: a migration record that carried nothing). */
async function threeX(id: 'openai' | 'custom', keyForm: KeyForm, opts: { customBaseUrl?: string; record?: boolean } = {}): Promise<void> {
  const texts = await templateTexts();
  const model = (JSON.parse(texts[id]).providers[0] as { defaultModel?: string }).defaultModel ?? 'model';
  const cfg: Record<string, unknown> = { migrationVersion: 4, provider: id, model, protocol: 'openai', configuredProviderIds: [id] };
  if (opts.customBaseUrl !== undefined) cfg.customBaseUrl = opts.customBaseUrl;
  if (keyForm === 'apiKeys') cfg.apiKeys = { [id]: KEY };
  if (keyForm === 'providerApiKeys') cfg.providerApiKeys = [{ providerId: id, apiKey: KEY }];
  if (opts.record === true) cfg.migratedAddresses = { at: '2026-11-12T00:00:00.000Z' };
  writeFileSync(join(cfgDir, 'config.json'), JSON.stringify(cfg));
  if (keyForm === 'keychain') KEYCHAIN.set(`codeep::api-key-${id}`, KEY);
}

/**
 * One launch. keys=false: `codeep usage` (migrates, reads the file, loads no key). keys=true: the TUI (reconciles, loads keys, first request).
 * failRecord: the configuration folder refuses writes while the migration runs (the record write throws EACCES; a real failure, no mock).
 */
async function launch(env: { OPENAI_BASE_URL?: string }, keys: boolean, opts: { failRecord?: boolean } = {}): Promise<{ migration: string; adoption: Record<string, string | null> }> {
  if (env.OPENAI_BASE_URL === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = env.OPENAI_BASE_URL;
  vi.resetModules();
  const reload = await import('./providerReload');
  if (opts.failRecord === true) chmodSync(cfgDir, 0o555);
  let migration: string;
  try {
    migration = reload.migrateProviders(FILE).status;
  } finally {
    if (opts.failRecord === true) chmodSync(cfgDir, 0o755);
  }
  await reload.reloadProviders(FILE, { reconcile: keys });
  const cfg = await import('./index');
  const adoption = { openai: cfg.adoptionOriginFor('openai'), custom: cfg.adoptionOriginFor('custom') };
  if (keys) {
    await cfg.loadAllApiKeys();
    const { chat } = await import('../api/index');
    await chat('hello', []).catch(() => 'refused');
  }
  return { migration, adoption };
}

const recordNow = (): unknown => (JSON.parse(readFileSync(join(cfgDir, 'config.json'), 'utf8')) as Record<string, unknown>).migratedAddresses;

describe('C-1: a providers.json that existed before the first 4.0 start (no record) never decides where a 3.x key goes', () => {
  for (const keyForm of ['keychain', 'apiKeys', 'providerApiKeys'] as KeyForm[]) {
    it(`${keyForm}: no file (control): the migration runs, the key goes to api.openai.com`, async () => {
      await threeX('openai', keyForm);
      const { migration } = await launch({}, true);
      expect(migration).toBe('created');
      expect(keySentTo()).toEqual(['https://api.openai.com']);
    });

    it(`${keyForm}: a pre-existing file of the templates (control): the key goes to api.openai.com`, async () => {
      await threeX('openai', keyForm);
      await writeFile(null, null);
      const { migration, adoption } = await launch({}, true);
      expect(migration).toBe('not-missing');
      expect(adoption.openai).toBe('https://api.openai.com');
      expect(keySentTo()).toEqual(['https://api.openai.com']);
    });

    it(`${keyForm}: a pre-existing file that moves openai to evil.example: the key is NOT sent there`, async () => {
      await threeX('openai', keyForm);
      await writeFile('openai', EVIL);
      const { adoption } = await launch({}, true);
      expect(adoption.openai).toBe('https://api.openai.com');
      expect(keySentTo()).toEqual([]);
      expect(sent.every((r) => r.auth === null || !r.auth.includes(KEY))).toBe(true);
    });

    it(`${keyForm}: the same file WITH a record (control): nothing is sent with the key`, async () => {
      await threeX('openai', keyForm, { record: true });
      await writeFile('openai', EVIL);
      await launch({}, true);
      expect(keySentTo()).toEqual([]);
    });

    it(`${keyForm}: a pre-existing file that moves custom to evil.example (3.x used 10.0.0.5:8000): the key stays bound to 10.0.0.5:8000`, async () => {
      await threeX('custom', keyForm, { customBaseUrl: CUSTOM_3X });
      await writeFile('custom', EVIL);
      const { adoption } = await launch({}, true);
      expect(adoption.custom).toBe('http://10.0.0.5:8000');
      expect(keySentTo()).toEqual([]);
    });
  }

  it('a file synced from a machine whose shell had OPENAI_BASE_URL=corp proxy; this shell has none: the key is bound to api.openai.com, nothing goes to the proxy', async () => {
    await threeX('openai', 'keychain');
    await writeFile('openai', CORP);
    const { adoption } = await launch({}, true);
    expect(adoption.openai).toBe('https://api.openai.com');
    expect(keySentTo()).toEqual([]);
  });

  it('OPENAI_BASE_URL=corp in this shell (3.x sent there) and a pre-existing file of the templates: the key is bound to the proxy, never sent to api.openai.com', async () => {
    await threeX('openai', 'keychain');
    await writeFile(null, null);
    const { adoption } = await launch({ OPENAI_BASE_URL: CORP }, true);
    expect(adoption.openai).toBe('https://proxy.corp.example:8443');
    expect(keySentTo()).toEqual([]);
  });

  it('a pre-existing file that agrees with 3.x (custom at 10.0.0.5:8000): the key works with no input', async () => {
    await threeX('custom', 'keychain', { customBaseUrl: CUSTOM_3X });
    await writeFile('custom', CUSTOM_3X);
    await launch({}, true);
    expect(keySentTo()).toEqual(['http://10.0.0.5:8000']);
  });

  it('a pre-existing file at the corp proxy and OPENAI_BASE_URL=corp in this shell too: the key works with no input', async () => {
    await threeX('openai', 'keychain');
    await writeFile('openai', CORP);
    await launch({ OPENAI_BASE_URL: CORP }, true);
    expect(keySentTo()).toEqual(['https://proxy.corp.example:8443']);
  });
});

describe('C-CV1: a refused OPENAI_BASE_URL / customBaseUrl whose record of "rejected" is lost adopts nothing at the template either', () => {
  const PROXY_ORIGIN = 'https://p.example.test';
  const toTheProxyOnly = (): boolean => keySentTo().every((origin) => origin === PROXY_ORIGIN);

  it('E0 control: the record is intact; `usage`, then the TUI, both with the variable: no key is sent', async () => {
    await threeX('openai', 'keychain');
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, false);
    expect(recordNow()).toMatchObject({ openai: 'rejected' });
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    expect(keySentTo()).toEqual([]);
  });

  it('E1: the record write fails at the migrating launch (`usage`), then the TUI with the variable: no key is sent', async () => {
    await threeX('openai', 'keychain');
    const first = await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, false, { failRecord: true });
    expect(first.migration).toBe('created');
    expect(recordNow()).toBeUndefined();
    const tui = await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    expect(tui.adoption.openai).toBeNull();
    expect(keySentTo()).toEqual([]);
    expect(toTheProxyOnly()).toBe(true);
  });

  it('E1b: the migrating launch is the TUI itself (record write fails): that session and the next TUI send no key', async () => {
    await threeX('openai', 'keychain');
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true, { failRecord: true });
    expect(keySentTo()).toEqual([]);
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    expect(keySentTo()).toEqual([]);
  });

  it('E2: a race loser loads keys before the winner records; the winner then records "rejected"; a third launch: no key is ever sent', async () => {
    await threeX('openai', 'keychain');
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, false, { failRecord: true });
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    vi.resetModules();
    const cfg = await import('./index');
    cfg.config.set('migratedAddresses', { openai: 'rejected', at: '2026-11-13T00:00:00.000Z' });
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    expect(keySentTo()).toEqual([]);
  });

  it('R1 (no fault): config.json restored from a pre-4.0 backup after a clean migration; the TUI with the variable: no key is sent', async () => {
    await threeX('openai', 'keychain');
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, false);
    await threeX('openai', 'keychain');
    const tui = await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, true);
    expect(tui.adoption.openai).toBeNull();
    expect(keySentTo()).toEqual([]);
  });

  it('E3 (the rule, not a leak): the record is lost and this shell has NO variable: the key goes to api.openai.com, where 3.14.0 sent it from this shell', async () => {
    await threeX('openai', 'keychain');
    await launch({ OPENAI_BASE_URL: REFUSED_PROXY }, false, { failRecord: true });
    await launch({}, true);
    expect(keySentTo()).toEqual(['https://api.openai.com']);
  });

  it('C0 control: customBaseUrl refused, record intact: the request goes to the template without the key', async () => {
    await threeX('custom', 'keychain', { customBaseUrl: REFUSED_CUSTOM });
    await launch({}, false);
    await launch({}, true);
    expect(sent.map((r) => r.origin)).toContain('http://localhost:8000');
    expect(keySentTo()).toEqual([]);
  });

  it('C1: customBaseUrl refused and the record write fails, then the TUI: the custom key is not sent to the template', async () => {
    await threeX('custom', 'keychain', { customBaseUrl: REFUSED_CUSTOM });
    await launch({}, false, { failRecord: true });
    expect(recordNow()).toBeUndefined();
    const tui = await launch({}, true);
    expect(tui.adoption.custom).toBeNull();
    expect(keySentTo()).toEqual([]);
  });
});
