/**
 * The key store of step 3.4 (config/keyStore.ts) with a configuration of its own and a backend that is a Map: the order of the sources, the approval of an
 * environment variable, the adoption of a 3.x record (once, at the origin of the day, never for a second origin, never by probing providers nobody names),
 * and what a logout leaves behind.
 */
import { describe, expect, it, vi } from 'vitest';
import { createKeyStore } from './keyStore';
import type { KeyBackend, KeyStoreDeps } from './keyStore';
import type { ConfigStoreKind } from './configStore';
import { KeyNotStoredError } from './configStore';

const OPENAI = 'https://api.openai.com';
const PROXY = 'http://proxy.example.test';

function world(opts: { env?: Record<string, string>; names?: Record<string, string[]>; origins?: Record<string, string | null>; adoptionOrigins?: Record<string, string | null>; kind?: ConfigStoreKind; values?: Record<string, unknown>; withheld?: (id: string, origin: string | null, name: string) => boolean } = {}) {
  const values: Record<string, unknown> = { configuredProviders: [], configuredProviderIds: [], approvedEnvKeys: [], apiKeys: {}, providerApiKeys: [], apiKey: '', keysSecured: false, ...opts.values };
  const accounts = new Map<string, string>();
  const reads: string[] = [];
  const writes: string[] = [];
  const failWrites = { on: false };
  const stuck = new Set<string>();
  // names whose write throws (the keychain refuses just that item), and a switch that makes a refused write behave like utils/keychain.ts's SmartStorage: it does
  // NOT throw, it keeps the key in the plaintext map of the configuration instead
  const failNames = new Set<string>();
  const fallback = { on: false };
  // SmartStorage answers with the keychain first and the plaintext map second; this fake reads the keychain only unless a test switches the map on
  const readMap = { on: false };
  const backend: KeyBackend = {
    async getApiKey(name) { reads.push(name); return accounts.get(name) ?? (readMap.on ? (values.apiKeys as Record<string, string>)[name] : undefined) ?? null; },
    async setApiKey(name, key) {
      if (failWrites.on) throw new Error('keychain down');
      if (failNames.has(name)) {
        if (!fallback.on) throw new Error('keychain refuses this item');
        values.apiKeys = { ...(values.apiKeys as Record<string, string>), [name]: key };
        return;
      }
      writes.push(name);
      accounts.set(name, key);
    },
    async deleteApiKey(name) { if (!stuck.has(name)) accounts.delete(name); },
    async hasApiKey(name) { return (accounts.get(name) ?? '') !== ''; },
    isKeychainAvailable: async () => true,
  };
  const names = opts.names ?? { openai: ['OPENAI_API_KEY'], 'z.ai': ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'], deepseek: ['DEEPSEEK_API_KEY'], custom: [] };
  const origins: Record<string, string | null> = opts.origins ?? { openai: OPENAI, 'z.ai': 'https://api.z.ai', deepseek: 'https://api.deepseek.com', custom: 'http://localhost:8000' };
  const env = { ...opts.env };
  const approvedCalls: string[] = [];
  const deps: KeyStoreDeps = {
    config: { get: (k) => structuredClone(values[k]), set: (k, v) => { values[k] = structuredClone(v); } },
    secure: () => backend,
    env: () => env,
    envNames: (id) => names[id] ?? [],
    effectiveOrigin: (id) => origins[id] ?? null,
    // by default the same as the live origin (the tests of the store's logic); a test of step 3.5b1 O11 gives the adoption its own
    adoptionOrigin: (id) => (opts.adoptionOrigins ?? origins)[id] ?? null,
    kind: () => opts.kind ?? 'standard',
    ...(opts.withheld ? { envWithheld: opts.withheld } : {}),
  };
  const store = createKeyStore(deps);
  void approvedCalls;
  return { store, values, accounts, reads, writes, failWrites, failNames, fallback, readMap, stuck, env, origins };
}

describe('the order of the sources (L4)', () => {
  it('the environment comes first, then the stored key; a provider at its own address needs no approval', async () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' } });
    w.accounts.set(`openai@${OPENAI}`, 'stored-key');
    w.values.configuredProviders = [`openai@${OPENAI}`];
    await w.store.loadAll(); // the stored key is in the cache now: the environment still comes first
    expect(w.store.get('openai', OPENAI)).toBe('env-key');
    delete w.env.OPENAI_API_KEY;
    expect(w.store.get('openai', OPENAI)).toBe('stored-key');
  });

  it('the first SET, NON-EMPTY name of the provider\'s list wins, in the registry\'s order (z.ai: ZAI then ZHIPUAI), and an empty one is skipped', () => {
    const both = world({ env: { ZAI_API_KEY: 'first', ZHIPUAI_API_KEY: 'second' } });
    expect(both.store.get('z.ai', 'https://api.z.ai')).toBe('first');
    const skipEmpty = world({ env: { ZAI_API_KEY: '', ZHIPUAI_API_KEY: 'second' } });
    expect(skipEmpty.store.get('z.ai', 'https://api.z.ai')).toBe('second');
    const onlySecond = world({ env: { ZHIPUAI_API_KEY: 'second' } });
    expect(onlySecond.store.get('z.ai', 'https://api.z.ai')).toBe('second');
    expect(world({ env: { ZAI_API_KEY: '' } }).store.get('z.ai', 'https://api.z.ai')).toBe('');
  });

  it('a variable is read only for an approved triple: not at another origin, not for another provider, not when the list is not the template\'s', () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' } });
    expect(w.store.get('openai', PROXY)).toBe('');
    expect(w.store.get('deepseek', 'https://api.deepseek.com')).toBe('');
    expect(w.store.unapprovedVariable('openai', PROXY)).toBe('OPENAI_API_KEY');
    expect(w.store.unapprovedVariable('openai', OPENAI)).toBeNull();
    expect(w.store.envKey('openai', PROXY)).toBe('');
    w.store.approve({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' });
    expect(w.store.get('openai', PROXY)).toBe('env-key');
    expect(w.store.unapprovedVariable('openai', PROXY)).toBeNull();
    expect(w.store.get('openai', 'http://other.example.test')).toBe('');
  });

  it('a provider with no origin, or an id that cannot be in a slot, has no key whatever the environment says', () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' }, names: { 'a@b': ['OPENAI_API_KEY'], x: ['OPENAI_API_KEY'] } });
    expect(w.store.get('openai', null)).toBe('');
    expect(w.store.get('a@b', OPENAI)).toBe('');
    expect(w.store.get('', OPENAI)).toBe('');
    expect(w.store.get('x', 'not an origin')).toBe('');
    expect(w.store.unapprovedVariable('x', null)).toBeNull();
  });
});

describe('a variable the shell pairs with another address is withheld for the origins it was not sent to (review B-1, A-1 of 3.6a; verification VB-1)', () => {
  const PROXY_ORIGIN = 'https://p1.example.test';
  // the shape of config/index.ts isEnvWithheld for a shell whose OPENAI_BASE_URL names the proxy: OPENAI_API_KEY is read only for the proxy's origin, by any provider
  const proxyShell = (_id: string, origin: string | null, name: string): boolean => name === 'OPENAI_API_KEY' && origin !== PROXY_ORIGIN;
  it('read for the origin the shell names, never for another whatever is approved (the template approval, a listed triple, another provider); the stored key answers', async () => {
    const w = world({ env: { OPENAI_API_KEY: 'shell-token' }, withheld: proxyShell, names: { openai: ['OPENAI_API_KEY'], mine: ['OPENAI_API_KEY'] }, origins: { openai: PROXY_ORIGIN, mine: OPENAI } });
    w.values.approvedEnvKeys = [{ id: 'openai', origin: PROXY_ORIGIN, variable: 'OPENAI_API_KEY' }, { id: 'mine', origin: OPENAI, variable: 'OPENAI_API_KEY' }];
    expect(w.store.get('openai', PROXY_ORIGIN)).toBe('shell-token');
    expect(w.store.get('openai', OPENAI)).toBe(''); // the template's own approval is withheld
    expect(w.store.approved('mine', OPENAI, 'OPENAI_API_KEY')).toBe(true);
    expect(w.store.get('mine', OPENAI)).toBe(''); // a listed triple of another provider too
    w.accounts.set(`openai@${OPENAI}`, 'stored-key');
    w.values.configuredProviders = [`openai@${OPENAI}`];
    await w.store.loadAll();
    expect(w.store.get('openai', OPENAI)).toBe('stored-key');
  });

  it('never offered for approval where it is withheld (an approval would change nothing), while another provider\'s unapproved variable still is', () => {
    const w = world({ env: { OPENAI_API_KEY: 'shell-token', DEEPSEEK_API_KEY: 'd' }, withheld: proxyShell, origins: { openai: 'https://elsewhere.example', deepseek: 'https://elsewhere.example' } });
    expect(w.store.unapprovedVariable('openai', 'https://elsewhere.example')).toBeNull();
    expect(w.store.unapprovedVariable('openai', PROXY_ORIGIN)).toBe('OPENAI_API_KEY'); // the origin the shell names: an approval WOULD help there
    expect(w.store.unapprovedVariable('deepseek', 'https://elsewhere.example')).toBe('DEEPSEEK_API_KEY');
  });

  it('only the withheld name: the next name of the same provider is read as before, and without the hook nothing is withheld (the control)', () => {
    const w = world({ env: { ZAI_API_KEY: 'first', ZHIPUAI_API_KEY: 'second' }, withheld: (id, _origin, name) => id === 'z.ai' && name === 'ZAI_API_KEY' });
    expect(w.store.get('z.ai', 'https://api.z.ai')).toBe('second');
    const control = world({ env: { OPENAI_API_KEY: 'shell-token' } });
    expect(control.store.get('openai', OPENAI)).toBe('shell-token');
  });
});

describe('approvals (L5)', () => {
  it('the standard configuration\'s list is read and written; only well-formed triples count', () => {
    const w = world({ values: { approvedEnvKeys: [{ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' }, { id: 'openai', origin: `${PROXY}/v1`, variable: 'OPENAI_API_KEY' }, 'junk'] } });
    expect(w.store.approvals()).toEqual([{ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' }]);
    w.store.revoke({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' });
    expect(w.values.approvedEnvKeys).toEqual([]);
  });

  it('an ephemeral store reads and writes no approval from the file; a session approval is memory only and works anywhere', () => {
    const w = world({ kind: 'ephemeral', env: { OPENAI_API_KEY: 'env-key' }, values: { approvedEnvKeys: [{ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' }] } });
    expect(w.store.approvals()).toEqual([]);
    expect(w.store.get('openai', PROXY)).toBe('');
    expect(() => w.store.approve({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' })).toThrow(KeyNotStoredError);
    expect(w.values.approvedEnvKeys).toEqual([{ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' }]); // untouched
    w.store.approveForSession({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' });
    expect(w.store.get('openai', PROXY)).toBe('env-key');
    w.store.revoke({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' });
    expect(w.store.get('openai', PROXY)).toBe('');
  });
});

describe('adoption of 3.x records (L7)', () => {
  it('binds a 3.x keychain account to the origin of the day, copies it (the old account stays), indexes the slot, and never touches the old index', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    await w.store.loadAll();
    expect(w.accounts.get(`openai@${OPENAI}`)).toBe('old-key');
    expect(w.accounts.get('openai')).toBe('old-key');
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    expect(w.values.configuredProviderIds).toEqual(['openai']);
    expect(w.store.get('openai', OPENAI)).toBe('old-key');
  });

  it('a provider that already has a slot for ANY origin is never adopted again', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'], configuredProviders: [`openai@${PROXY}`] } });
    w.accounts.set('openai', 'old-key');
    w.accounts.set(`openai@${PROXY}`, 'proxy-key');
    await w.store.loadAll();
    expect(w.writes).toEqual([]);
    expect(w.store.get('openai', OPENAI)).toBe('');
    expect(w.store.get('openai', PROXY)).toBe('proxy-key');
    expect(await w.store.load('openai', OPENAI)).toBe('');
  });

  it('the order of the old records: keychain account, plaintext map, legacy array, legacy single field (z.ai)', async () => {
    const all = world({ values: { configuredProviderIds: ['openai'], apiKeys: { openai: 'map' }, providerApiKeys: [{ providerId: 'openai', apiKey: 'arr' }] } });
    all.accounts.set('openai', 'kc');
    await all.store.loadAll();
    expect(all.store.get('openai', OPENAI)).toBe('kc');
    // the plaintext copy of the legacy array is wiped once the bound record exists, whichever record won
    expect(all.values.providerApiKeys).toEqual([]);
    const noKc = world({ values: { apiKeys: { openai: 'map' }, providerApiKeys: [{ providerId: 'openai', apiKey: 'arr' }] } });
    // (this fake backend reads the keychain only: the plaintext layer is SmartStorage's job)
    await noKc.store.loadAll();
    expect(noKc.store.get('openai', OPENAI)).toBe('arr');
    const single = world({ values: { apiKey: 'single' } });
    await single.store.loadAll();
    expect(single.store.get('z.ai', 'https://api.z.ai')).toBe('single');
    expect(single.values.apiKey).toBe('');
    expect(single.values.keysSecured).toBe(true);
  });

  it('the legacy single field belongs to z.ai alone: any other provider asked for finds nothing in it', async () => {
    const w = world({ values: { apiKey: 'single' } });
    expect(await w.store.load('openai', OPENAI)).toBe('');
    expect(await w.store.loadStored('deepseek', 'https://api.deepseek.com')).toBe('');
    expect(w.writes).toEqual([]);
    expect(w.values.apiKey).toBe('single');
    expect(await w.store.load('z.ai', 'https://api.z.ai')).toBe('single');
  });

  it('probes only the providers the old stores NAME: nothing else is read from the keychain', async () => {
    const w = world({ values: { configuredProviderIds: ['deepseek'] } });
    await w.store.loadAll();
    expect(w.reads).toEqual(['deepseek']);
  });

  it('a provider with no address keeps its old records untouched and gets no key', async () => {
    const w = world({ origins: { openai: null }, values: { configuredProviderIds: ['openai'], providerApiKeys: [{ providerId: 'openai', apiKey: 'arr' }] } });
    w.accounts.set('openai', 'kc');
    await w.store.loadAll();
    expect(w.writes).toEqual([]);
    expect(w.values.providerApiKeys).toEqual([{ providerId: 'openai', apiKey: 'arr' }]);
    expect(w.values.configuredProviders).toEqual([]);
    expect(w.store.get('openai', OPENAI)).toBe('');
  });

  it('in a throw-away configuration NOTHING is adopted: its index is gone at exit, so the next session would adopt again at another address; a key stored there is still read from its slot', async () => {
    const first = world({ kind: 'ephemeral', values: { configuredProviderIds: ['openai'] } });
    first.accounts.set('openai', 'old-key');
    await first.store.loadAll();
    expect(first.writes).toEqual([]);
    expect(first.store.get('openai', OPENAI)).toBe('');
    expect(await first.store.load('openai', OPENAI)).toBe('');
    // the next session: the same keychain, an empty index, another address
    const second = world({ kind: 'ephemeral', values: { configuredProviderIds: ['openai'] }, origins: { openai: PROXY } });
    for (const [name, key] of first.accounts) second.accounts.set(name, key);
    await second.store.loadAll();
    expect(second.writes).toEqual([]);
    expect(await second.store.load('openai', PROXY)).toBe('');
    // a key stored with /login in such a session is found again through its slot, indexed or not
    await first.store.set('login-key', 'openai', OPENAI);
    const third = world({ kind: 'ephemeral' });
    for (const [name, key] of first.accounts) third.accounts.set(name, key);
    expect(await third.store.load('openai', OPENAI)).toBe('login-key');
  });

  it('a write that fails keeps every old record and leaves the store unsecured for the next start', async () => {
    const w = world({ values: { providerApiKeys: [{ providerId: 'openai', apiKey: 'arr' }] } });
    w.failWrites.on = true;
    await w.store.loadAll();
    expect(w.values.providerApiKeys).toEqual([{ providerId: 'openai', apiKey: 'arr' }]);
    expect(w.values.keysSecured).toBe(false);
    expect(w.values.configuredProviders).toEqual([]);
  });

  it('two callers at once adopt once', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    await Promise.all([w.store.loadAll(), w.store.loadAll(), w.store.load('openai', OPENAI), w.store.loadStored('openai', OPENAI)]);
    expect(w.writes).toEqual([`openai@${OPENAI}`, 'openai@adopted']); // the slot, and its marker (review C-1), once each
  });

  it('adoption is decided by the persisted index: a second store over the same configuration (a restart) does not adopt again at a new origin', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    await w.store.loadAll();
    w.origins.openai = PROXY;
    const restarted = createKeyStore({ config: { get: (k) => structuredClone(w.values[k]), set: (k, v) => { w.values[k] = structuredClone(v); } }, secure: () => ({
      getApiKey: async (n) => w.accounts.get(n) ?? null, setApiKey: async (n, k) => { w.accounts.set(n, k); }, deleteApiKey: async () => {}, hasApiKey: async () => false,
    }), env: () => ({}), envNames: () => [], effectiveOrigin: (id) => w.origins[id] ?? null, adoptionOrigin: (id) => w.origins[id] ?? null, kind: () => 'standard' });
    await restarted.loadAll();
    expect(restarted.get('openai', PROXY)).toBe('');
    expect(restarted.get('openai', OPENAI)).toBe('old-key');
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
  });
});

describe('adoption: the durable marker, adoption at every load, no copy of a keychain key into the file (review C-1, C-2)', () => {
  const adoptedWorld = async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    await w.store.loadAll();
    return w;
  };
  /** A store over the SAME keychain and a configuration of its own (what is left after the configuration file was deleted, restored from a backup, or replaced by an empty folder). */
  const afterConfigLoss = (w: Awaited<ReturnType<typeof adoptedWorld>>, origin: string, values: Record<string, unknown> = {}) => {
    const fresh = world({ values, origins: { openai: origin } });
    for (const [name, key] of w.accounts) fresh.accounts.set(name, key);
    return fresh;
  };

  it('the adoption leaves a marker next to the slot: `<id>@adopted` names the slot, and it is not a slot', async () => {
    const w = await adoptedWorld();
    expect(w.accounts.get(`openai@${OPENAI}`)).toBe('old-key');
    expect(w.accounts.get('openai@adopted')).toBe(`openai@${OPENAI}`);
    expect(w.accounts.get('openai')).toBe('old-key'); // the 3.x record stays
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]); // the marker is never indexed
    expect(w.store.slotOrigins('openai')).toEqual([OPENAI]);
  });

  it('a LOST INDEX does not make the next start adopt the same old key again at another address: the marker remembers; the index is healed', async () => {
    const w = await adoptedWorld();
    // the configuration file is gone (both indexes), the keychain is not; the address has changed meanwhile
    const fresh = afterConfigLoss(w, PROXY, { configuredProviderIds: ['openai'] });
    await fresh.store.loadAll();
    expect(fresh.writes).toEqual([]); // nothing bound at the proxy
    expect(fresh.accounts.has(`openai@${PROXY}`)).toBe(false);
    expect(fresh.store.get('openai', PROXY)).toBe('');
    expect(await fresh.store.load('openai', PROXY)).toBe('');
    expect(fresh.values.configuredProviders).toEqual([`openai@${OPENAI}`]); // healed
    expect(await fresh.store.load('openai', OPENAI)).toBe('old-key'); // and the key is still where it was bound
  });

  it('the same when NO index is left at all and the key is asked for by load (a fresh configuration folder: the keychain is global)', async () => {
    const w = await adoptedWorld();
    const fresh = afterConfigLoss(w, PROXY); // no old index either: loadAll would name nobody, `load` probes the one provider asked for
    expect(await fresh.store.load('openai', PROXY)).toBe('');
    expect(fresh.writes).toEqual([]);
    expect(fresh.accounts.has(`openai@${PROXY}`)).toBe(false);
    expect(fresh.store.get('openai', PROXY)).toBe('');
  });

  it('a marker whose slot has no key any more heals nothing and adopts nothing (a key that was logged out must stay logged out)', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    w.accounts.set('openai@adopted', `openai@${OPENAI}`); // the slot itself is gone
    await w.store.loadAll();
    expect(w.writes).toEqual([]);
    expect(w.values.configuredProviders).toEqual([]);
    expect(w.store.get('openai', OPENAI)).toBe('');
  });

  it('a marker that is not a slot of THIS provider is ignored: the old key is adopted as if there were none', async () => {
    for (const marked of ['garbage', `deepseek@https://api.deepseek.com`, `openai@${OPENAI}/v1`, 'openai@']) {
      const w = world({ values: { configuredProviderIds: ['openai'] } });
      w.accounts.set('openai', 'old-key');
      w.accounts.set('openai@adopted', marked);
      await w.store.loadAll();
      expect(w.accounts.get(`openai@${OPENAI}`), marked).toBe('old-key');
    }
  });

  it('the marker is read only when an old record exists: a provider that never had one costs no extra read', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    await w.store.loadAll(); // the index names openai, the keychain holds nothing
    expect(w.reads).toEqual(['openai']);
    expect(w.reads).not.toContain('openai@adopted');
  });

  it('a marker that cannot be written does not undo the adoption', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    w.failNames.add('openai@adopted');
    await w.store.loadAll();
    expect(w.accounts.get(`openai@${OPENAI}`)).toBe('old-key');
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    expect(w.store.get('openai', OPENAI)).toBe('old-key');
  });

  it('EVERY load is an adoption point: a load an approved environment variable answers still adopts, at the origin of THAT day, not of a later one', async () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' }, values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    expect(await w.store.load('openai', OPENAI)).toBe('env-key'); // the environment answers...
    expect(w.accounts.get(`openai@${OPENAI}`)).toBe('old-key'); // ...and the old key was adopted at today's origin all the same
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    // a later day with a proxy: nothing is adopted there
    delete w.env.OPENAI_API_KEY;
    w.origins.openai = PROXY;
    expect(await w.store.load('openai', PROXY)).toBe('');
    expect(w.accounts.has(`openai@${PROXY}`)).toBe(false);
  });

  it('a load asks the keychain once per provider for its old record (adoption is not repeated by the stored read that follows)', async () => {
    const w = world();
    await w.store.load('deepseek', 'https://api.deepseek.com');
    expect(w.reads.filter((n) => n === 'deepseek')).toHaveLength(1);
    expect(w.reads.filter((n) => n === 'deepseek@https://api.deepseek.com')).toHaveLength(1);
  });

  it('clear takes the marker WITH the old record; a logged-out key does not come back at the next start', async () => {
    const w = await adoptedWorld();
    expect(await w.store.clear('openai')).toBe(true);
    expect([...w.accounts.keys()].filter((n) => n.startsWith('openai'))).toEqual([]);
    const next = afterConfigLoss(w, OPENAI);
    await next.store.loadAll();
    expect(await next.store.load('openai', OPENAI)).toBe('');
  });

  it('clear keeps the marker while the old record refuses to die, so that record is NOT adopted again by the next start (a logged-out key stays logged out)', async () => {
    const w = await adoptedWorld();
    w.stuck.add('openai'); // the 3.x account cannot be deleted
    expect(await w.store.clear('openai')).toBe(false); // honest: something is left
    expect(w.accounts.get('openai@adopted')).toBe(`openai@${OPENAI}`);
    expect(w.accounts.has(`openai@${OPENAI}`)).toBe(false); // the bound slot is gone
    const next = afterConfigLoss(w, OPENAI, { configuredProviderIds: ['openai'] });
    await next.store.loadAll();
    expect(next.writes).toEqual([]);
    expect(await next.store.load('openai', OPENAI)).toBe('');
  });

  it('clear says false when the marker itself refuses to die', async () => {
    const w = await adoptedWorld();
    w.stuck.add('openai@adopted');
    expect(await w.store.clear('openai')).toBe(false);
  });

  it('C-2: a key that LIVED in the keychain is not copied into the plaintext file when the keychain refuses the new record; the old records stay, this session still has the key from memory', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] } });
    w.accounts.set('openai', 'old-key');
    w.failNames.add(`openai@${OPENAI}`);
    w.fallback.on = true; // the refused write is kept in the plaintext map, as SmartStorage does
    await w.store.loadAll();
    expect(JSON.stringify(w.values.apiKeys)).not.toContain('old-key');
    expect(w.values.apiKeys).toEqual({});
    expect(w.values.configuredProviders).toEqual([]);
    expect(w.accounts.get('openai')).toBe('old-key');
    expect(w.accounts.has('openai@adopted')).toBe(false);
    expect(w.store.get('openai', OPENAI)).toBe('old-key'); // usable in this process, never persisted by this path
    // the next start, with the keychain healthy again, adopts normally
    w.failNames.clear();
    const next = afterConfigLoss(w, OPENAI, { configuredProviderIds: ['openai'] });
    await next.store.loadAll();
    expect(next.accounts.get(`openai@${OPENAI}`)).toBe('old-key');
  });

  it('C-2: a key that was ALREADY in the plaintext map is adopted plain to plain (a machine with no keychain still gets its key bound), and an existing slot entry is restored, not dropped', async () => {
    const plain = world({ values: { configuredProviderIds: ['openai'], apiKeys: { openai: 'plain-old' } } });
    plain.failNames.add(`openai@${OPENAI}`);
    plain.fallback.on = true;
    plain.readMap.on = true;
    await plain.store.loadAll();
    expect((plain.values.apiKeys as Record<string, string>)[`openai@${OPENAI}`]).toBe('plain-old');
    expect(plain.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    expect(plain.store.get('openai', OPENAI)).toBe('plain-old');
    // a slot entry that was there before the refused write comes back as it was
    const had = world({ values: { configuredProviderIds: ['openai'], apiKeys: { [`openai@${OPENAI}`]: 'earlier-copy' } } });
    had.accounts.set('openai', 'kc-old');
    had.failNames.add(`openai@${OPENAI}`);
    had.fallback.on = true;
    had.readMap.on = true;
    await had.store.loadAll();
    expect((had.values.apiKeys as Record<string, string>)[`openai@${OPENAI}`]).toBe('earlier-copy');
  });
});

describe('credentials that are not providers\' keys are swept into the keychain too, and never indexed (review C-7)', () => {
  it('a plaintext Telegram token is moved when the keychain is available; a provider\'s old-style plaintext entry is NOT (it stays for a rollback)', async () => {
    const w = world({ values: { apiKeys: { telegram: 'TG-PLAIN-TOKEN', deepseek: 'old-style' } } });
    await w.store.loadAll();
    expect(w.accounts.get('telegram')).toBe('TG-PLAIN-TOKEN');
    expect(w.accounts.has('deepseek')).toBe(false);
    expect((w.values.configuredProviders as string[]).some((slot) => slot.startsWith('telegram'))).toBe(false); // the token is never indexed
    expect(w.values.configuredProviderIds).toEqual([]);
    expect(w.store.configuredIds()).not.toContain('telegram');
  });

  it('an empty token is left alone', async () => {
    const empty = world({ values: { apiKeys: { telegram: '' } } });
    await empty.store.loadAll();
    expect(empty.accounts.has('telegram')).toBe(false);
  });
});

describe('set and clear', () => {
  it('set fills the cache FIRST, then the backend, then the index; a failing backend throws and leaves the index alone (the session still has the key)', async () => {
    const w = world();
    w.failWrites.on = true;
    await expect(w.store.set('k', 'openai', OPENAI)).rejects.toThrow('keychain down');
    expect(w.store.get('openai', OPENAI)).toBe('k');
    expect(w.values.configuredProviders).toEqual([]);
    w.failWrites.on = false;
    await w.store.set('k2', 'openai', OPENAI);
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    expect(w.values.keysSecured).toBe(true);
  });

  it('set needs a slot: no origin, no valid id, no key is kept and the error is typed', async () => {
    const w = world();
    await expect(w.store.set('k', 'openai', null)).rejects.toBeInstanceOf(KeyNotStoredError);
    await expect(w.store.set('k', 'a@b', OPENAI)).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(w.accounts.size).toBe(0);
  });

  it('clear removes every slot of the provider, the cached keys, the old account, the old index entry and the legacy plaintext; other providers stay', async () => {
    const w = world({ values: { configuredProviderIds: ['openai', 'deepseek'], providerApiKeys: [{ providerId: 'openai', apiKey: 'arr' }, { providerId: 'deepseek', apiKey: 'd' }] } });
    await w.store.set('a', 'openai', OPENAI);
    await w.store.set('b', 'openai', PROXY);
    await w.store.set('c', 'deepseek', 'https://api.deepseek.com');
    w.accounts.set('openai', 'old');
    expect(await w.store.clear('openai')).toBe(true);
    expect(w.store.get('openai', OPENAI)).toBe('');
    expect(w.store.get('openai', PROXY)).toBe('');
    expect([...w.accounts.keys()].filter((k) => k.startsWith('openai'))).toEqual([]);
    expect(w.values.configuredProviders).toEqual(['deepseek@https://api.deepseek.com']);
    expect(w.values.configuredProviderIds).toEqual(['deepseek']);
    expect(w.values.providerApiKeys).toEqual([{ providerId: 'deepseek', apiKey: 'd' }]);
    expect(w.store.get('deepseek', 'https://api.deepseek.com')).toBe('c');
  });

  it('clear says false and keeps the slot (in the index and in the cache) when the backend refuses the delete', async () => {
    const w = world();
    await w.store.set('a', 'openai', OPENAI);
    w.stuck.add(`openai@${OPENAI}`);
    expect(await w.store.clear('openai')).toBe(false);
    expect(w.store.get('openai', OPENAI)).toBe('a');
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
  });

  it('clear removes a slot the INDEX lists although this process never loaded it (a key stored by an earlier run, at another address)', async () => {
    const w = world({ values: { configuredProviders: [`openai@${PROXY}`] } });
    w.accounts.set(`openai@${PROXY}`, 'from an earlier run');
    expect(await w.store.clear('openai')).toBe(true);
    expect(w.accounts.has(`openai@${PROXY}`)).toBe(false);
    expect(w.values.configuredProviders).toEqual([]);
  });

  it('clear takes a slot this process cached even when the index does not list it; and the legacy single field when the provider is z.ai', async () => {
    const w = world({ values: { apiKey: 'single' } });
    await w.store.set('a', 'z.ai', 'https://api.z.ai');
    w.values.configuredProviders = [];
    expect(await w.store.clear('z.ai')).toBe(true);
    expect(w.store.get('z.ai', 'https://api.z.ai')).toBe('');
    expect(w.accounts.has('z.ai@https://api.z.ai')).toBe(false);
    expect(w.values.apiKey).toBe('');
  });

  it('configuredIds is the ids of the slots, then the ids of the old index not adopted yet, once each', async () => {
    const w = world({ values: { configuredProviderIds: ['deepseek', 'openai'], configuredProviders: [`openai@${OPENAI}`, `openai@${PROXY}`] } });
    expect(w.store.configuredIds()).toEqual(['openai', 'deepseek']);
    expect(w.store.slotOrigins('openai')).toEqual([OPENAI, PROXY]);
    expect(w.store.slotOrigins('deepseek')).toEqual([]);
  });
});

describe('loadStored and load', () => {
  it('loadStored never answers from the environment and leaves the cache alone; load puts the stored key in the cache and returns the environment\'s first', async () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' }, values: { configuredProviders: [`openai@${OPENAI}`] } });
    w.accounts.set(`openai@${OPENAI}`, 'stored-key');
    expect(await w.store.loadStored('openai', OPENAI)).toBe('stored-key');
    const spy = vi.spyOn(w.store, 'get');
    spy.mockRestore();
    expect(await w.store.load('openai', OPENAI)).toBe('env-key');
    expect(w.reads.filter((n) => n === `openai@${OPENAI}`)).toHaveLength(1); // the environment answered without a keychain read
    delete w.env.OPENAI_API_KEY;
    expect(await w.store.load('openai', OPENAI)).toBe('stored-key');
    expect(w.store.get('openai', OPENAI)).toBe('stored-key');
  });

  it('loadStored with nothing stored is empty even when the environment has a key for that address', async () => {
    const w = world({ env: { OPENAI_API_KEY: 'env-key' } });
    expect(await w.store.loadStored('openai', OPENAI)).toBe('');
    expect(await w.store.load('openai', OPENAI)).toBe('env-key');
  });

  it('a name the plaintext layer answers with a non-string is no key', async () => {
    const w = world({ values: { configuredProviders: [`openai@${OPENAI}`] } });
    w.accounts.set(`openai@${OPENAI}`, 'k');
    const odd = createKeyStore({ config: { get: (k) => structuredClone(w.values[k]), set: () => {} }, secure: () => ({ getApiKey: async () => ({}) as unknown as string, setApiKey: async () => {}, deleteApiKey: async () => {}, hasApiKey: async () => false }), env: () => ({}), envNames: () => [], effectiveOrigin: () => OPENAI, adoptionOrigin: () => OPENAI, kind: () => 'standard' });
    expect(await odd.loadStored('openai', OPENAI)).toBe('');
  });
});

describe('step 3.5b1 O11: a 3.x record is adopted at the adoption origin, never at the origin the registry gives today', () => {
  const EVIL = 'https://evil.example';

  it('the old key is bound to the origin 3.x used, although the registry now says another one; nothing is stored at the live origin', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] }, origins: { openai: EVIL }, adoptionOrigins: { openai: OPENAI } });
    w.accounts.set('openai', 'old-key');
    await w.store.loadAll();
    expect(w.store.get('openai', OPENAI)).toBe('old-key');
    expect(w.store.get('openai', EVIL)).toBe('');
    expect(w.accounts.has(`openai@${EVIL}`)).toBe(false);
    expect(w.values.configuredProviders).toEqual([`openai@${OPENAI}`]);
    expect(w.writes).toEqual([`openai@${OPENAI}`, 'openai@adopted']);
    expect(await w.store.load('openai', EVIL)).toBe('');
  });

  it('every entry point that adopts uses it: loadAll, load and loadStored', async () => {
    for (const how of ['loadAll', 'load', 'loadStored'] as const) {
      const w = world({ values: { configuredProviderIds: ['openai'] }, origins: { openai: EVIL }, adoptionOrigins: { openai: OPENAI } });
      w.accounts.set('openai', 'old-key');
      if (how === 'loadAll') await w.store.loadAll();
      else if (how === 'load') await w.store.load('openai', EVIL);
      else await w.store.loadStored('openai', EVIL);
      expect(w.accounts.has(`openai@${OPENAI}`), how).toBe(true);
      expect(w.accounts.has(`openai@${EVIL}`), how).toBe(false);
    }
  });

  it('an id with no adoption origin (no template) is not adopted, whatever the registry says, and its old records stay', async () => {
    const w = world({ values: { configuredProviderIds: ['mine'], apiKeys: { mine: 'plain-old' } }, origins: { mine: EVIL }, adoptionOrigins: { mine: null }, names: { mine: [] } });
    w.accounts.set('mine', 'old-key');
    await w.store.loadAll();
    expect(w.store.get('mine', EVIL)).toBe('');
    expect(w.writes).toEqual([]);
    expect(w.values.configuredProviders).toEqual([]);
    expect(w.accounts.get('mine')).toBe('old-key');
  });

  it('a logout still clears the slot of today\'s address (the live origin): a key stored there by an explicit /login does not survive it', async () => {
    const w = world({ origins: { openai: EVIL }, adoptionOrigins: { openai: OPENAI } });
    await w.store.set('stored-by-login', 'openai', EVIL);
    expect(w.store.get('openai', EVIL)).toBe('stored-by-login');
    expect(await w.store.clear('openai')).toBe(true);
    expect(w.store.get('openai', EVIL)).toBe('');
    expect(w.accounts.has(`openai@${EVIL}`)).toBe(false);
  });

  it('... also when the index does not know that slot (a key another program stored): the slot of today\'s address is removed, the adoption origin has nothing to do with it', async () => {
    const w = world({ origins: { openai: EVIL }, adoptionOrigins: { openai: OPENAI } });
    w.accounts.set(`openai@${EVIL}`, 'stored-elsewhere');
    expect(w.values.configuredProviders).toEqual([]);
    expect(await w.store.clear('openai')).toBe(true);
    expect(w.accounts.has(`openai@${EVIL}`)).toBe(false);
  });

  it('a key stored for the live address with /login is not touched by an adoption at the template address (an explicit act keeps its own slot)', async () => {
    const w = world({ values: { configuredProviderIds: ['openai'] }, origins: { openai: EVIL }, adoptionOrigins: { openai: OPENAI } });
    await w.store.set('explicit', 'openai', EVIL);
    w.accounts.set('openai', 'old-key');
    await w.store.loadAll();
    // the provider already has a slot (any origin): the old record is NOT adopted again, and the explicit key stays at its own slot
    expect(w.store.get('openai', EVIL)).toBe('explicit');
    expect(w.store.get('openai', OPENAI)).toBe('');
  });
});
