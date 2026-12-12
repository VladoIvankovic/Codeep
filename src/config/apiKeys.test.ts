import { describe, it, expect, beforeEach, vi } from 'vitest';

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
  getConfiguredProviders,
  keyMissingMessage } from './index';
import { PROVIDERS } from '../providers/__fixtures__/legacyCatalogue';
import { resetProviderSource } from './providerRegistry';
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

  // before the tests that break the keychain mock: the store remembers a keychain that failed for the rest of the file
  it('Codeep 4 carries a 3.x custom endpoint WITH its key: the 3.x record is adopted at the address the migration carried, and not at the starter address', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { migrateProviders, reloadProviders } = await import('./providerReload');
    const dir = mkdtempSync(join(tmpdir(), 'codeep-carry-'));
    const saved = { custom: config.get('customBaseUrl'), provider: config.get('provider') };
    try {
      config.set('customBaseUrl', 'http://gpu.example.test:8000/v1');
      config.set('provider', 'custom');
      config.set('keysSecured', false);
      mockKeyring._store.set('codeep::api-key-custom', 'sk-custom-from-3x'); // a 3.x keychain record (no origin in its name)
      config.set('configuredProviderIds', ['custom']);
      const file = join(dir, 'providers.json');
      expect(migrateProviders(file, {}).status).toBe('created');
      await reloadProviders(file, { reconcile: false });
      await loadAllApiKeys();
      expect(getApiKey('custom', 'http://gpu.example.test:8000')).toBe('sk-custom-from-3x');
      expect(getApiKey('custom', 'http://localhost:8000')).toBe('');
    } finally {
      config.set('customBaseUrl', saved.custom ?? '');
      config.set('provider', saved.provider);
      await clearApiKey('custom');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with no provider set up at all (Codeep 4 ships none), the missing key says to add a provider, not to run /login', async () => {
    const { setBuiltInProvidersForTests } = await import('./providerRegistry');
    const { NO_PROVIDER_YET } = await import('./index');
    const fixtures = (globalThis as Record<string, unknown>).__codeepTestBuiltInProviders as Parameters<typeof setBuiltInProvidersForTests>[0];
    setBuiltInProvidersForTests(null);
    try {
      expect(keyMissingMessage('', null)).toBe(NO_PROVIDER_YET);
      expect(keyMissingMessage('deepseek', DEEPSEEK)).toBe(NO_PROVIDER_YET);
      expect(NO_PROVIDER_YET).toContain('/provider add');
    } finally {
      setBuiltInProvidersForTests(fixtures);
    }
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




  // Re-pinned in step 3.6a O4: the address of the adoption is the one the MIGRATION recorded (the OPENAI_BASE_URL 3.x used, written into the file once), not the variable of the
  // adopting process: here the variable is NOT set when the key is adopted, and the key still goes to the proxy, where the file sends the requests.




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
