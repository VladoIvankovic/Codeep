import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// In-memory fake keychain so these tests never touch the real OS keychain.
// SmartStorage probes the keychain (set+delete a test key); backing it with a
// working Map makes it choose the keychain path, so secrets never fall back to
// plaintext config — exactly the production behavior we want to assert.
//
// @napi-rs/keyring exposes `AsyncEntry` — a class whose instance methods
// return Promises (getPassword resolves null for a missing entry). We fake
// it with a constructor capturing (service, account) and routing through
// the shared Map.
const { mockKeyring, _defaultEntry } = vi.hoisted(() => {
  const store = new Map<string, string>();
  const k = (service: string, account: string) => `${service}::${account}`;
  function DefaultEntry(this: any, service: string, account: string) {
    this.getPassword = async () => store.get(k(service, account)) ?? null;
    this.setPassword = async (pw: string) => { store.set(k(service, account), pw); };
    this.deletePassword = async () => { store.delete(k(service, account)); return true; };
  }
  const holder: { AsyncEntry: any } = { AsyncEntry: DefaultEntry };
  return {
    _defaultEntry: DefaultEntry,
    mockKeyring: {
      _store: store,
      _holder: holder,
      get AsyncEntry() { return holder.AsyncEntry; },
      set AsyncEntry(v: any) { holder.AsyncEntry = v; },
    },
  };
});
vi.mock('@napi-rs/keyring', () => mockKeyring);

import {
  config,
  setApiKey,
  getApiKey,
  clearApiKey,
  keyOriginOf,
  loadAllApiKeys,
  loadApiKey,
  getConfiguredProviders,
  keyMissingMessage,
  approveEnvKey,
  isTelemetryEnabled,
  telemetryForcedOffByEnv,
  isKeySyncEnabled,
  keySyncForcedOffByEnv,
} from './index';
import { PROVIDERS } from './providers';
import { sourceOfElements } from './providerFile';
import { migratedElements } from './providerMigration';
import { resetProviderSource, setProviderSource } from './providerRegistry';
import { KeyNotStoredError } from './configStore';
import { NON_PROVIDER_CREDENTIALS } from './keyStore';
import { hasTelegramToken, TELEGRAM_CREDENTIAL_ID } from '../utils/telegramCredentials';

// Providers used by these tests — clear any ambient env keys so loadAllApiKeys
// can't override the values we set (loadAllApiKeys honors provider env vars).
const TEST_PROVIDERS = ['minimax', 'openrouter', 'deepseek', 'z.ai'];

describe('config API key storage — secure, no plaintext, bound to (provider, origin) (step 3.4)', () => {
  const MINIMAX = 'https://api.minimax.io';
  const DEEPSEEK = 'https://api.deepseek.com';
  const OPENROUTER = 'https://openrouter.ai';
  const ZAI = 'https://api.z.ai';
  const acct = (id: string, origin: string) => `codeep::api-key-${id}@${origin}`;

  beforeEach(async () => {
    for (const id of TEST_PROVIDERS) {
      const envKey = PROVIDERS[id]?.envKey;
      if (envKey) delete process.env[envKey];
    }
    delete process.env.ZAI_API_KEY;
    delete process.env.ZHIPUAI_API_KEY;
    delete process.env.OPENAI_BASE_URL;
    config.delete('migratedAddresses');
    resetProviderSource();
    mockKeyring._store.clear();
    mockKeyring.AsyncEntry = _defaultEntry;
    // the in-memory cache lives as long as the module: a logout of every provider this file uses empties it (the stores are emptied just below)
    for (const id of [...TEST_PROVIDERS, 'openai']) await clearApiKey(id);
    config.set('providerApiKeys', []);
    config.set('configuredProviderIds', []);
    config.set('configuredProviders', []);
    config.set('approvedEnvKeys', []);
    config.set('apiKey', '');
    config.set('apiKeys', {});
    config.set('keysSecured', true); // skip the "secured" bookkeeping unless a test opts in
    mockKeyring._store.clear();
    mockKeyring.AsyncEntry = _defaultEntry; // restore working impl after failure tests
    vi.clearAllMocks();
  });

  it('setApiKey persists to secure storage under the SLOT <id>@<origin>, never the plaintext providerApiKeys array and never the bare id', async () => {
    await setApiKey('sk-minimax-123', 'minimax', MINIMAX);

    expect(getApiKey('minimax', MINIMAX)).toBe('sk-minimax-123');
    // The secret reached the (mock) keychain, under the bound account...
    expect(mockKeyring._store.get(acct('minimax', MINIMAX))).toBe('sk-minimax-123');
    expect([...mockKeyring._store.keys()].filter((k) => k.includes('minimax'))).toEqual([acct('minimax', MINIMAX)]);
    // ...and NOT the plaintext config array.
    const plaintext = (config.get('providerApiKeys') || []).find(k => k.providerId === 'minimax');
    expect(plaintext).toBeUndefined();
    // Non-secret index records the slot; the 3.x index is not written any more.
    expect(config.get('configuredProviders')).toEqual([`minimax@${MINIMAX}`]);
    expect(config.get('configuredProviderIds')).toEqual([]);
    expect(config.get('keysSecured')).toBe(true);
  });

  it('keyMissingMessage, over the real key store: a variable set and not approved first, then a key stored for another origin, then the plain sentence (step 3.5a N4)', async () => {
    const PROXY = 'http://proxy.example.test';
    process.env.OPENAI_API_KEY = 'sk-openai-env-0042';
    try {
      // 1. the variable is set and not approved at the proxy: named, with the command; a stored key for the official origin does not outrank it
      await setApiKey('sk-openai-stored', 'openai', 'https://api.openai.com');
      expect(keyMissingMessage('openai', PROXY)).toBe(`OPENAI_API_KEY is set but is not approved for ${PROXY}. Approve it with \`codeep keys approve openai ${PROXY} OPENAI_API_KEY\`, or run /login to store a key for this address.`);
      // 2. approved for the proxy: the variable is no longer the reason; the key stored for another origin is
      approveEnvKey({ id: 'openai', origin: PROXY, variable: 'OPENAI_API_KEY' });
      // (re-pinned in step 3.5c3b, L6: the sentence names the provider, not its id)
      expect(keyMissingMessage('openai', PROXY)).toBe(`A key is stored for OpenAI at https://api.openai.com, not for ${PROXY}. Run /login to store one for this address.`);
      // the slot of the address itself is never "another" origin
      expect(keyMissingMessage('openai', 'https://api.openai.com')).toBe('API key not configured');
      // 3. nothing at all
      await clearApiKey('openai');
      expect(keyMissingMessage('openai', PROXY)).toBe('API key not configured');
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('keyMissingMessage never throws and never names a value: no address, a provider nobody declared, a name of Object.prototype', () => {
    process.env.OPENAI_API_KEY = 'sk-openai-env-0042';
    try {
      for (const [id, origin] of [['openai', null], ['no-such-provider', 'http://x.example.test'], ['constructor', 'http://x.example.test'], ['', null]] as const) {
        const text = keyMissingMessage(id, origin);
        expect(text, id).toBe('API key not configured');
        expect(text).not.toContain('sk-openai-env-0042');
      }
    } finally {
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('keyOriginOf follows the stored protocol of the ACTIVE provider (a provider with two origins), and the protocol a provider starts on for any other', async () => {
    const { providerFor, setProviderSource, resetProviderSource } = await import('./providerRegistry');
    const template = providerFor('z.ai')!;
    setProviderSource({
      ids: () => ['two-origins'],
      get: (id: string) => (id === 'two-origins' ? ({
        ...template, id: 'two-origins', name: 'Two',
        protocols: [{ ...template.protocols[0], baseUrl: 'https://a.example.test/v1' }, { ...template.protocols[1], baseUrl: 'https://b.example.test' }],
      } as never) : null),
    });
    const saved = { provider: config.get('provider'), protocol: config.get('protocol') };
    try {
      config.set('provider', 'two-origins');
      config.set('protocol', 'anthropic');
      expect(keyOriginOf('two-origins')).toBe('https://b.example.test');
      config.set('protocol', 'openai');
      expect(keyOriginOf('two-origins')).toBe('https://a.example.test');
      config.set('provider', 'deepseek');
      config.set('protocol', 'anthropic');
      expect(keyOriginOf('two-origins')).toBe('https://a.example.test'); // not the active provider: the protocol it starts on
    } finally {
      config.set('provider', saved.provider);
      config.set('protocol', saved.protocol);
      resetProviderSource();
    }
  });

  it('a key is found only at the origin it was stored for (P2): the same provider at another address has none', async () => {
    await setApiKey('sk-x', 'deepseek', DEEPSEEK);
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-x');
    expect(getApiKey('deepseek', 'http://proxy.example.test')).toBe('');
    expect(getApiKey('deepseek', null)).toBe('');
    expect(getApiKey('openrouter', DEEPSEEK)).toBe('');
  });

  it('setApiKey with no origin refuses (typed error) and stores nothing', async () => {
    await expect(setApiKey('sk-x', 'deepseek', null)).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(mockKeyring._store.size).toBe(0);
    expect(config.get('configuredProviders')).toEqual([]);
  });

  it('clearApiKey removes every slot, the old records and the index entries', async () => {
    await setApiKey('sk-x', 'deepseek', DEEPSEEK);
    await setApiKey('sk-y', 'deepseek', 'http://proxy.example.test');
    mockKeyring._store.set('codeep::api-key-deepseek', 'sk-old'); // a 3.x record
    config.set('configuredProviderIds', ['deepseek']);
    config.set('apiKeys', { deepseek: 'sk-old-plain' });
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-x');

    expect(await clearApiKey('deepseek')).toBe(true);

    expect(getApiKey('deepseek', DEEPSEEK)).toBe('');
    expect(getApiKey('deepseek', 'http://proxy.example.test')).toBe('');
    expect(config.get('configuredProviders')).toEqual([]);
    expect(config.get('configuredProviderIds')).not.toContain('deepseek');
    expect([...mockKeyring._store.keys()].filter((k) => k.includes('deepseek'))).toEqual([]);
    expect((config.get('apiKeys') || {}).deepseek).toBeUndefined();
  });

  it('a logged-out key does not come back at the next start: clearApiKey takes the old records, so nothing is left to adopt', async () => {
    mockKeyring._store.set('codeep::api-key-deepseek', 'sk-old');
    config.set('configuredProviderIds', ['deepseek']);
    await loadAllApiKeys();
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-old');
    expect(await clearApiKey('deepseek')).toBe(true);
    await loadAllApiKeys();
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('');
    expect(await loadApiKey('deepseek', DEEPSEEK)).toBe('');
  });

  it('clearApiKey reports false and changes nothing when the keychain refuses the delete', async () => {
    await setApiKey('sk-stuck', 'deepseek', DEEPSEEK);
    const store = mockKeyring._store;
    mockKeyring.AsyncEntry = function (this: any, service: string, account: string) {
      this.getPassword = async () => store.get(`${service}::${account}`) ?? null;
      this.setPassword = async (pw: string) => { store.set(`${service}::${account}`, pw); };
      this.deletePassword = async () => { throw new Error('User interaction is not allowed.'); };
    };

    expect(await clearApiKey('deepseek')).toBe(false);

    // Still stored, so still usable and still listed — no silent half-logout.
    expect(store.get(acct('deepseek', DEEPSEEK))).toBe('sk-stuck');
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-stuck');
    expect(config.get('configuredProviders')).toContain(`deepseek@${DEEPSEEK}`);
  });

  it('getConfiguredProviders reflects the non-secret index of slots', async () => {
    await setApiKey('sk-a', 'minimax', MINIMAX);
    await setApiKey('sk-b', 'openrouter', OPENROUTER);
    const ids = getConfiguredProviders().map(p => p.id);
    expect(ids).toContain('minimax');
    expect(ids).toContain('openrouter');
  });

  it('adopts legacy plaintext keys into BOUND records at the provider\'s effective origin, and wipes the plaintext (the 3.x records are not touched otherwise)', async () => {
    config.set('keysSecured', false);
    config.set('providerApiKeys', [{ providerId: 'openrouter', apiKey: 'sk-legacy-arr' }]);
    config.set('apiKey', 'sk-legacy-zai'); // very-old single-key field (z.ai)

    await loadAllApiKeys();

    expect(getApiKey('openrouter', OPENROUTER)).toBe('sk-legacy-arr');
    expect(getApiKey('z.ai', ZAI)).toBe('sk-legacy-zai');
    // bound to the origin, not to the id
    expect(getApiKey('openrouter', 'http://elsewhere.example.test')).toBe('');
    // Plaintext is wiped and the flag is set.
    expect(config.get('providerApiKeys')).toEqual([]);
    expect(config.get('apiKey')).toBe('');
    expect(config.get('keysSecured')).toBe(true);
    // The new index records the slots; the old index is not written.
    expect(config.get('configuredProviders')).toEqual(expect.arrayContaining([`openrouter@${OPENROUTER}`, `z.ai@${ZAI}`]));
    expect(config.get('configuredProviderIds')).toEqual([]);
    // Secrets live in the (mock) keychain, not the config file, under the bound account only.
    expect(mockKeyring._store.get(acct('openrouter', OPENROUTER))).toBe('sk-legacy-arr');
    expect(mockKeyring._store.has('codeep::api-key-openrouter')).toBe(false);
  });

  it('adopts a 3.x keychain account and a 3.x plaintext map entry by COPYING: the old records stay (a 3.x build can still run)', async () => {
    mockKeyring._store.set('codeep::api-key-deepseek', 'sk-old-kc');
    config.set('configuredProviderIds', ['deepseek']);
    config.set('apiKeys', { minimax: 'sk-old-map' });

    await loadAllApiKeys();

    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-old-kc');
    expect(getApiKey('minimax', MINIMAX)).toBe('sk-old-map');
    expect(mockKeyring._store.get('codeep::api-key-deepseek')).toBe('sk-old-kc');
    expect(mockKeyring._store.get(acct('deepseek', DEEPSEEK))).toBe('sk-old-kc');
    expect((config.get('apiKeys') || {}).minimax).toBe('sk-old-map');
    expect(config.get('configuredProviderIds')).toEqual(['deepseek']);
  });

  it('adopts ONCE: a provider that has a slot (for any origin) is never adopted again, so a changed address does not find the old key (P2)', async () => {
    mockKeyring._store.set('codeep::api-key-openai', 'sk-old-openai');
    config.set('configuredProviderIds', ['openai']);
    await loadAllApiKeys();
    expect(getApiKey('openai', 'https://api.openai.com')).toBe('sk-old-openai');

    // the address of openai is now a proxy (step 3.6a: in the providers file; the variable is not followed any more) and the process starts again: the old record is still
    // there, the provider has a slot
    setProviderSource(sourceOfElements(migratedElements({ openaiBaseUrl: 'http://proxy.example.test/v1' }).elements));
    await loadAllApiKeys();
    expect(getApiKey('openai', keyOriginOf('openai'))).toBe('');
    expect(keyOriginOf('openai')).toBe('http://proxy.example.test');
    expect(await loadApiKey('openai', keyOriginOf('openai'))).toBe('');
    expect(mockKeyring._store.has(acct('openai', 'http://proxy.example.test'))).toBe(false);
    resetProviderSource();
  });

  // Re-pinned in step 3.6a O4: the address of the adoption is the one the MIGRATION recorded (the OPENAI_BASE_URL 3.x used, written into the file once), not the variable of the
  // adopting process: here the variable is NOT set when the key is adopted, and the key still goes to the proxy, where the file sends the requests.
  it('adopts at the address the migration recorded (OPENAI_BASE_URL of the migrating process): a key is never bound to an origin it was not used with', async () => {
    const { elements, applied } = migratedElements({ openaiBaseUrl: 'http://proxy.example.test/v1' });
    setProviderSource(sourceOfElements(elements));
    config.set('migratedAddresses', { ...applied, at: '2026-11-12T00:00:00.000Z' });
    delete process.env.OPENAI_BASE_URL;
    mockKeyring._store.set('codeep::api-key-openai', 'sk-old-openai');
    config.set('configuredProviderIds', ['openai']);
    await loadAllApiKeys();
    expect(getApiKey('openai', 'http://proxy.example.test')).toBe('sk-old-openai');
    expect(getApiKey('openai', 'https://api.openai.com')).toBe('');
    expect(mockKeyring._store.has(acct('openai', 'http://proxy.example.test'))).toBe(true);
    expect(keyOriginOf('openai')).toBe('http://proxy.example.test');
    resetProviderSource();
    config.delete('migratedAddresses');
  });

  it('a LOST INDEX does not make the next start adopt the same old key again at another address: the marker in the keychain remembers (review C-1)', async () => {
    const evil = 'http://evil-proxy.example.test';
    mockKeyring._store.set('codeep::api-key-openai', 'sk-old-openai');
    config.set('configuredProviderIds', ['openai']);
    await loadAllApiKeys();
    expect(getApiKey('openai', 'https://api.openai.com')).toBe('sk-old-openai');
    expect(mockKeyring._store.get('codeep::api-key-openai@adopted')).toBe('openai@https://api.openai.com');

    // the configuration file is deleted or restored from a backup (the new index is gone, the old one is back); the keychain is global and untouched; the address changed meanwhile
    config.set('configuredProviders', []);
    config.set('configuredProviderIds', ['openai']);
    process.env.OPENAI_BASE_URL = `${evil}/v1`;
    await loadAllApiKeys();
    expect(mockKeyring._store.has(acct('openai', evil))).toBe(false);
    expect(getApiKey('openai', evil)).toBe('');
    expect(config.get('configuredProviders')).toEqual(['openai@https://api.openai.com']); // healed, not re-bound

    // no index of any kind (a fresh CODEEP_CONFIG_DIR) and the key is asked for by load
    config.set('configuredProviders', []);
    config.set('configuredProviderIds', []);
    expect(await loadApiKey('openai', evil)).toBe('');
    expect(mockKeyring._store.has(acct('openai', evil))).toBe(false);
    expect(mockKeyring._store.get(acct('openai', 'https://api.openai.com'))).toBe('sk-old-openai');
  });

  it('a load that an approved environment variable answers still adopts the old key, at the origin of THAT day and not of a later one (review C-1)', async () => {
    const keep = process.env.OPENAI_API_KEY;
    mockKeyring._store.set('codeep::api-key-openai', 'sk-old-openai');
    process.env.OPENAI_API_KEY = 'sk-env-openai';
    try {
      expect(await loadApiKey('openai', 'https://api.openai.com')).toBe('sk-env-openai');
      expect(mockKeyring._store.get(acct('openai', 'https://api.openai.com'))).toBe('sk-old-openai');
      expect(config.get('configuredProviders')).toEqual(['openai@https://api.openai.com']);
      // a later day, behind a proxy and without the variable
      delete process.env.OPENAI_API_KEY;
      process.env.OPENAI_BASE_URL = 'http://proxy.example.test/v1';
      expect(await loadApiKey('openai', 'http://proxy.example.test')).toBe('');
      expect(mockKeyring._store.has(acct('openai', 'http://proxy.example.test'))).toBe(false);
    } finally {
      if (keep === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = keep;
    }
  });

  it('a logout whose old record refuses to die keeps the marker, so the next start does not bring the logged-out key back (review C-1)', async () => {
    mockKeyring._store.set('codeep::api-key-deepseek', 'sk-old');
    config.set('configuredProviderIds', ['deepseek']);
    await loadAllApiKeys();
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('sk-old');
    const store = mockKeyring._store;
    mockKeyring.AsyncEntry = function (this: any, service: string, account: string) {
      this.getPassword = async () => store.get(`${service}::${account}`) ?? null;
      this.setPassword = async (pw: string) => { store.set(`${service}::${account}`, pw); };
      this.deletePassword = async () => {
        if (account === 'api-key-deepseek') throw new Error('User interaction is not allowed.'); // the 3.x account is stuck
        store.delete(`${service}::${account}`);
        return true;
      };
    };
    expect(await clearApiKey('deepseek')).toBe(false); // honest: the old record is still there
    expect(store.has(acct('deepseek', DEEPSEEK))).toBe(false);
    mockKeyring.AsyncEntry = _defaultEntry;
    await loadAllApiKeys(); // "the next start"
    expect(getApiKey('deepseek', DEEPSEEK)).toBe('');
    expect(store.has(acct('deepseek', DEEPSEEK))).toBe(false);
    // and once the old record can be removed, the logout is complete: no marker left either
    expect(await clearApiKey('deepseek')).toBe(true);
    expect([...store.keys()].filter((k) => k.includes('deepseek'))).toEqual([]);
  });

  it('moves a plaintext Telegram token into the keychain once the keychain is available, and never lists it as a provider (review C-7)', async () => {
    config.set('apiKeys', { telegram: 'TG-PLAIN-TOKEN' });
    await loadAllApiKeys();
    expect(mockKeyring._store.get('codeep::api-key-telegram')).toBe('TG-PLAIN-TOKEN');
    expect((config.get('apiKeys') || {}).telegram).toBeUndefined();
    expect(config.get('configuredProviders')).toEqual([]);
    expect(config.get('configuredProviderIds')).toEqual([]);
    expect(await hasTelegramToken()).toBe(true);
    // and a provider's old-style plaintext entry is still NOT moved (it stays for a rollback to 3.x)
    config.set('apiKeys', { minimax: 'sk-old-map' });
    await loadAllApiKeys();
    expect((config.get('apiKeys') || {}).minimax).toBe('sk-old-map');
    expect(mockKeyring._store.has('codeep::api-key-minimax')).toBe(false);
  });

  it('the sweep knows the name the Telegram token is stored under', () => {
    expect(NON_PROVIDER_CREDENTIALS).toContain(TELEGRAM_CREDENTIAL_ID);
  });

  it('a stale plaintext write after the provider was adopted is not adopted again', async () => {
    config.set('keysSecured', false);
    config.set('providerApiKeys', [{ providerId: 'minimax', apiKey: 'sk-first' }]);
    await loadAllApiKeys();
    expect(config.get('keysSecured')).toBe(true);

    config.set('providerApiKeys', [{ providerId: 'minimax', apiKey: 'sk-should-not-migrate' }]);
    await loadAllApiKeys();
    expect(getApiKey('minimax', MINIMAX)).toBe('sk-first');
  });

  // Placed BEFORE the keychain-write-failure tests below: those flip the shared
  // SmartStorage's useKeychain to false (memoized for the process), which would
  // make a later sweep see the keychain as unavailable.
  it('sweeps BOUND plaintext fallback keys into the keychain once it is available (an old-style map entry is adopted, not moved)', async () => {
    // Simulate a prior keychain-less run that left a bound key in the plaintext map.
    config.set('apiKeys', { [`minimax@${MINIMAX}`]: 'sk-from-fallback' });
    config.set('configuredProviders', [`minimax@${MINIMAX}`]);
    await loadAllApiKeys(); // runs the sweep (mock keychain is available)
    expect(mockKeyring._store.get(acct('minimax', MINIMAX))).toBe('sk-from-fallback');
    expect((config.get('apiKeys') || {})[`minimax@${MINIMAX}`]).toBeUndefined();
    expect(getApiKey('minimax', MINIMAX)).toBe('sk-from-fallback');
  });

  it('adoption never copies a key that lived in the KEYCHAIN into the plaintext file when the keychain refuses the new record (review C-2)', async () => {
    mockKeyring._store.set('codeep::api-key-openai', 'sk-old-openai');
    config.set('configuredProviderIds', ['openai']);
    const store = mockKeyring._store;
    mockKeyring.AsyncEntry = function (this: any, service: string, account: string) {
      this.getPassword = async () => store.get(`${service}::${account}`) ?? null;
      this.setPassword = async (pw: string) => {
        if (account.startsWith('api-key-openai@')) throw new Error('User interaction is not allowed.'); // reads work, the NEW item is refused
        store.set(`${service}::${account}`, pw);
      };
      this.deletePassword = async () => { store.delete(`${service}::${account}`); return true; };
    };
    await loadAllApiKeys();
    // SmartStorage kept the refused key in the plaintext map; the adoption took that copy out again
    expect(JSON.stringify(config.get('apiKeys') ?? {})).not.toContain('sk-old-openai');
    expect(config.get('configuredProviders')).toEqual([]);
    expect(store.get('codeep::api-key-openai')).toBe('sk-old-openai'); // the old record is untouched
    expect(store.has('codeep::api-key-openai@adopted')).toBe(false);
    expect(getApiKey('openai', 'https://api.openai.com')).toBe('sk-old-openai'); // this session still has the key, from memory only
  });

  it('adoption retains keys that fail to persist and stays unsecured for retry (no data loss)', async () => {
    config.set('keysSecured', false);
    config.set('providerApiKeys', [{ providerId: 'minimax', apiKey: 'sk-keepme' }]);
    // Force BOTH the keychain probe/write AND the plaintext fallback write to
    // fail for this key, so secure storage genuinely cannot persist it.
    mockKeyring.AsyncEntry = function (this: any) {
      this.getPassword = () => null;
      this.setPassword = () => { throw new Error('keychain down'); };
      this.deletePassword = () => true;
    };
    const realSet = config.set.bind(config);
    const spy = vi.spyOn(config, 'set').mockImplementation((key: any, value?: any) => {
      if (key === 'apiKeys') throw new Error('disk full');
      return realSet(key, value);
    });
    try {
      await loadAllApiKeys();
      // The only copy of the key must be retained, not wiped.
      expect(config.get('providerApiKeys')).toEqual([{ providerId: 'minimax', apiKey: 'sk-keepme' }]);
      // And it must NOT be marked secured, so it retries on the next startup.
      expect(config.get('keysSecured')).toBe(false);
      expect(config.get('configuredProviders')).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('setApiKey propagates a hard persistence failure instead of reporting success', async () => {
    mockKeyring.AsyncEntry = function (this: any) {
      this.getPassword = () => null;
      this.setPassword = () => { throw new Error('keychain down'); };
      this.deletePassword = () => true;
    };
    const realSet = config.set.bind(config);
    const spy = vi.spyOn(config, 'set').mockImplementation((key: any, value?: any) => {
      if (key === 'apiKeys') throw new Error('disk full');
      return realSet(key, value);
    });
    try {
      await expect(setApiKey('sk-x', 'deepseek', DEEPSEEK)).rejects.toThrow();
      // Not recorded as configured, since the write was not confirmed.
      expect(config.get('configuredProviders')).not.toContain(`deepseek@${DEEPSEEK}`);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('telemetry opt-out (isTelemetryEnabled)', () => {
  const SAVED = { no: process.env.CODEEP_NO_TELEMETRY, dnt: process.env.DO_NOT_TRACK };
  beforeEach(() => {
    delete process.env.CODEEP_NO_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    config.set('telemetry', true);
  });
  afterEach(() => {
    if (SAVED.no === undefined) delete process.env.CODEEP_NO_TELEMETRY; else process.env.CODEEP_NO_TELEMETRY = SAVED.no;
    if (SAVED.dnt === undefined) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = SAVED.dnt;
    config.set('telemetry', true);
  });

  it('is enabled by default', () => {
    expect(isTelemetryEnabled()).toBe(true);
  });

  it('is disabled by the telemetry:false config flag', () => {
    config.set('telemetry', false);
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('is disabled by CODEEP_NO_TELEMETRY', () => {
    process.env.CODEEP_NO_TELEMETRY = '1';
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('respects the DO_NOT_TRACK convention', () => {
    process.env.DO_NOT_TRACK = '1';
    expect(isTelemetryEnabled()).toBe(false);
  });

  it('treats falsey env values ("0"/"false") as not opting out', () => {
    process.env.CODEEP_NO_TELEMETRY = '0';
    expect(isTelemetryEnabled()).toBe(true);
    process.env.CODEEP_NO_TELEMETRY = 'false';
    expect(isTelemetryEnabled()).toBe(true);
  });

  describe('telemetryForcedOffByEnv', () => {
    it('is false by default and when the flag alone is off', () => {
      expect(telemetryForcedOffByEnv()).toBe(false);
      config.set('telemetry', false); // flag off is NOT an env force
      expect(telemetryForcedOffByEnv()).toBe(false);
    });
    it('is true when an env var forces telemetry off', () => {
      process.env.CODEEP_NO_TELEMETRY = '1';
      expect(telemetryForcedOffByEnv()).toBe(true);
      delete process.env.CODEEP_NO_TELEMETRY;
      process.env.DO_NOT_TRACK = 'yes';
      expect(telemetryForcedOffByEnv()).toBe(true);
    });
    it('is false for falsey env values', () => {
      process.env.DO_NOT_TRACK = '0';
      expect(telemetryForcedOffByEnv()).toBe(false);
    });
  });
});

describe('cloud key sync opt-in (isKeySyncEnabled)', () => {
  const SAVED = process.env.CODEEP_NO_KEY_SYNC;
  beforeEach(() => {
    delete process.env.CODEEP_NO_KEY_SYNC;
    config.set('syncKeysToCloud', false);
  });
  afterEach(() => {
    if (SAVED === undefined) delete process.env.CODEEP_NO_KEY_SYNC; else process.env.CODEEP_NO_KEY_SYNC = SAVED;
    config.set('syncKeysToCloud', false);
  });

  it('is OFF by default (opt-in)', () => {
    expect(isKeySyncEnabled()).toBe(false);
  });

  it('is enabled only when the syncKeysToCloud flag is explicitly true', () => {
    config.set('syncKeysToCloud', true);
    expect(isKeySyncEnabled()).toBe(true);
  });

  it('is forced off by CODEEP_NO_KEY_SYNC even when the flag is true', () => {
    config.set('syncKeysToCloud', true);
    process.env.CODEEP_NO_KEY_SYNC = '1';
    expect(isKeySyncEnabled()).toBe(false);
  });

  it('treats falsey env values ("0"/"false"/"off") as not forcing off', () => {
    config.set('syncKeysToCloud', true);
    for (const v of ['0', 'false', 'off', 'no']) {
      process.env.CODEEP_NO_KEY_SYNC = v;
      expect(isKeySyncEnabled()).toBe(true);
    }
  });

  describe('keySyncForcedOffByEnv', () => {
    it('is false by default and when the flag alone is off', () => {
      expect(keySyncForcedOffByEnv()).toBe(false);
      config.set('syncKeysToCloud', false);
      expect(keySyncForcedOffByEnv()).toBe(false);
    });
    it('is true when CODEEP_NO_KEY_SYNC forces it off', () => {
      process.env.CODEEP_NO_KEY_SYNC = '1';
      expect(keySyncForcedOffByEnv()).toBe(true);
    });
  });
});
