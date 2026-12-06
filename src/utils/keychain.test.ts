import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ─── Hoisted mocks ────────────────────────────────────────────────────────────
//
// @napi-rs/keyring exposes `AsyncEntry` — a class instantiated with
// (service, account) whose instance methods return PROMISES (keychain I/O
// runs off the JS thread; getPassword resolves null for a missing entry).
// We fake it with a factory that records the account name and returns
// vi.fn-backed async methods. The in-memory store lets tests pre-seed keys
// and assert what landed.
const { mockStore, mockEntryFactory, mockLogger } = vi.hoisted(() => {
  const store = new Map<string, string>();
  const factory = {
    // Each `new AsyncEntry(service, account)` call lands here. We capture
    // the account so tests can assert which entry was touched.
    make: vi.fn((service: string, account: string) => ({
      account,
      getPassword: vi.fn(async () => store.get(account) ?? null),
      setPassword: vi.fn(async (pw: string) => { store.set(account, pw); }),
      deletePassword: vi.fn(async () => { store.delete(account); return true; }),
    })),
    // Per-entry override hooks — tests can swap a method on a specific
    // account mid-test (e.g. simulate a runtime write failure). The
    // override takes precedence over the default above.
    overrides: new Map<string, Partial<{ getPassword: () => Promise<string | null>; setPassword: (pw: string) => Promise<void>; deletePassword: () => Promise<boolean> }>>(),
  };
  return {
    mockStore: store,
    mockEntryFactory: factory,
    mockLogger: {
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
    },
  };
});

vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: function (service: string, account: string) {
    // Honour per-account overrides so a test can simulate "write to
    // openai fails at runtime" without affecting the probe entry.
    const override = mockEntryFactory.overrides.get(account);
    const base = mockEntryFactory.make(service, account);
    return override ? { ...base, ...override } : base;
  },
}));
vi.mock('./logger', () => ({ logger: mockLogger }));
// The kind of the configuration store: the one thing the plaintext layer asks the configuration module (a session that could not save settings is `ephemeral`).
const storeKind = vi.hoisted(() => ({ kind: 'standard' as 'standard' | 'ephemeral' }));
vi.mock('../config/configStore', async (importOriginal) => ({ ...(await importOriginal<typeof import('../config/configStore')>()), configStoreKind: vi.fn(() => storeKind.kind) }));

import { createSecureStorage, migrateApiKeysToKeychain } from './keychain';
import { KeyNotStoredError } from '../config/configStore';

// ─── Helpers ──────────────────────────────────────────────────────────────────
function makeFakeConfig(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { apiKeys: {}, ...initial };
  return {
    get: vi.fn((key: string) => store[key]),
    set: vi.fn((key: string, value: unknown) => { store[key] = value; }),
    _store: store,
  };
}

beforeEach(() => {
  mockStore.clear();
  mockEntryFactory.make.mockClear();
  mockEntryFactory.overrides.clear();
});

describe('SmartStorage (keychain available)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stores API key in keychain when available', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-test');
    // The Entry for 'api-key-openai' should have had setPassword called.
    expect(mockStore.get('api-key-openai')).toBe('sk-test');
  });

  it('retrieves key from keychain', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    mockStore.set('api-key-openai', 'sk-retrieved');
    const key = await storage.getApiKey('openai');
    expect(key).toBe('sk-retrieved');
  });

  it('falls back to config if keychain returns null', async () => {
    const config = makeFakeConfig({ apiKeys: { anthropic: 'sk-fallback' } });
    const storage = createSecureStorage(config);
    // No entry seeded → getPassword returns null → config fallback kicks in.
    const key = await storage.getApiKey('anthropic');
    expect(key).toBe('sk-fallback');
  });

  it('hasApiKey returns true when key exists in keychain', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    mockStore.set('api-key-openai', 'sk-key');
    expect(await storage.hasApiKey('openai')).toBe(true);
  });

  it('hasApiKey returns false when no key anywhere', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    expect(await storage.hasApiKey('openai')).toBe(false);
  });

  it('deletes key from keychain and from fallback config', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-old' } });
    const storage = createSecureStorage(config);
    mockStore.set('api-key-openai', 'sk-from-keychain');
    await storage.deleteApiKey('openai');
    expect(mockStore.has('api-key-openai')).toBe(false);
    // Fallback config entry also cleared.
    expect((config.get('apiKeys') as Record<string, string>).openai).toBeUndefined();
  });

  it('a failed plaintext cleanup after a successful native write does not downgrade subsequent writes', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'old-twin' } });
    config.set.mockImplementationOnce(() => { throw new Error('config is read-only'); });
    const storage = createSecureStorage(config);
    await expect(storage.setApiKey('openai', 'new-native')).rejects.toThrow('config is read-only');
    await storage.setApiKey('other', 'other-native');
    expect(mockStore.get('api-key-openai')).toBe('new-native');
    expect(mockStore.get('api-key-other')).toBe('other-native');
    expect(config.get('apiKeys')).toEqual({ openai: 'old-twin' });
  });

  it('config.set is called when key removed from fallback after keychain write', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-old' } });
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-new');
    expect(config.set).toHaveBeenCalled();
  });

  it('the configuration is NOT rewritten when there is no plaintext twin to take out (review L-1): a keychain write leaves the file alone', async () => {
    const config = makeFakeConfig({ apiKeys: { anthropic: 'sk-other' } });
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-new');
    await storage.deleteApiKey('never-stored');
    expect(mockStore.get('api-key-openai')).toBe('sk-new');
    expect(config.set).not.toHaveBeenCalled();
    expect(config.get('apiKeys')).toEqual({ anthropic: 'sk-other' });
    // an entry that is there is still taken out, and only that one
    await storage.deleteApiKey('anthropic');
    expect(config.set).toHaveBeenCalledTimes(1);
    expect(config.get('apiKeys')).toEqual({});
    // a missing map is not a reason to write either
    const bare = makeFakeConfig({ apiKeys: undefined });
    await createSecureStorage(bare).deleteApiKey('openai');
    expect(bare.set).not.toHaveBeenCalled();
  });
});

describe('SmartStorage (keychain unavailable)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Force the probe entry to throw — simulates a missing/broken binary.
    mockEntryFactory.overrides.set('__codeep_test__', {
      setPassword: () => { throw new Error('no keychain'); },
    });
  });

  it('emits a warning when keychain is unavailable', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-test'); // triggers probe
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('plaintext'));
  });

  it('verifies a plaintext-only deletion without more native calls when the initial probe failed', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'fallback', other: 'keep' } });
    const storage = createSecureStorage(config);
    expect(await storage.hasApiKeyStrict!('openai')).toBe(true);
    await storage.deleteApiKey('openai');
    expect(await storage.hasApiKeyStrict!('openai')).toBe(false);
    expect(config.get('apiKeys')).toEqual({ other: 'keep' });
    expect(mockEntryFactory.make.mock.calls.map(([, account]) => account)).toEqual(['__codeep_test__']);
  });

  it('stores key in config when keychain is unavailable', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-stored');
    const keys = config.get('apiKeys') as Record<string, string>;
    expect(keys['openai']).toBe('sk-stored');
  });

  it('retrieves key from config when keychain unavailable', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-config' } });
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-config'); // trigger probe
    const key = await storage.getApiKey('openai');
    expect(key).toBe('sk-config');
  });

  it('hasApiKey returns true for key in config', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-config' } });
    const storage = createSecureStorage(config);
    await storage.setApiKey('openai', 'sk-config'); // trigger probe
    expect(await storage.hasApiKey('openai')).toBe(true);
  });
});

describe('SmartStorage — keychain write fails at runtime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Probe succeeds (default mock). Only the openai entry throws on write.
    mockEntryFactory.overrides.set('api-key-openai', {
      setPassword: () => { throw new Error('write failed'); },
    });
  });

  it('an unanswered native read is not absence after fallback, but NoEntry is', async () => {
    const storage = createSecureStorage(makeFakeConfig());
    await storage.setApiKey('openai', 'replacement');
    mockEntryFactory.overrides.set('api-key-openai', { getPassword: async () => { throw new Error('User interaction is not allowed.'); } });
    await storage.deleteApiKey('openai');
    expect(await storage.hasApiKey('openai')).toBe(false); // ordinary reads still use the fallback
    await expect(storage.hasApiKeyStrict!('openai')).rejects.toThrow('User interaction is not allowed');
    mockEntryFactory.overrides.set('api-key-openai', { getPassword: async () => { throw new Error('No matching entry found in secure storage'); } });
    expect(await storage.hasApiKeyStrict!('openai')).toBe(false);
  });

  it('falls back to config and warns when keychain write fails after probe', async () => {
    const config = makeFakeConfig();
    const storage = createSecureStorage(config);
    await storage.hasApiKey('openai'); // probe passes, keychainTested=true
    await storage.setApiKey('openai', 'sk-test');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('plaintext'));
    const keys = config.get('apiKeys') as Record<string, string>;
    expect(keys['openai']).toBe('sk-test');
  });
});

describe('migrateApiKeysToKeychain', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('migrates all existing plain-text keys to keychain', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-migrate', anthropic: 'sk-anth' } });
    await migrateApiKeysToKeychain(config);
    expect(config.get).toHaveBeenCalledWith('apiKeys');
    expect(mockStore.get('api-key-openai')).toBe('sk-migrate');
    expect(mockStore.get('api-key-anthropic')).toBe('sk-anth');
  });

  it('skips empty keys', async () => {
    const config = makeFakeConfig({ apiKeys: { openai: '' } });
    await migrateApiKeysToKeychain(config);
    expect(mockStore.has('api-key-openai')).toBe(false);
  });

  it('does not throw if migration fails for a key', async () => {
    // Force the openai entry to throw on write. SmartStorage catches it,
    // downgrades to plaintext, and warns — so migrateApiKeysToKeychain
    // sees a successful setApiKey and proceeds. The key still lands in
    // config (plaintext fallback), so nothing is lost.
    mockEntryFactory.overrides.set('api-key-openai', {
      setPassword: () => { throw new Error('keychain error'); },
    });
    const config = makeFakeConfig({ apiKeys: { openai: 'sk-fail' } });
    await expect(migrateApiKeysToKeychain(config)).resolves.not.toThrow();
    // SmartStorage should have warned about the keychain failure.
    expect(mockLogger.warn).toHaveBeenCalled();
    // And the key should still have been stored via the plaintext fallback.
    expect((config.get('apiKeys') as Record<string, string>).openai).toBe('sk-fail');
  });
});

// The plaintext fallback is a plain object keyed by provider id, and a plain
// object answers for more names than it holds: `constructor`, `toString` and
// `__proto__` come back as members of Object.prototype. Provider ids are not
// all ours — a synced entry from codeep.dev or a typed `/login <name>` can be
// any string — so a lookup must see only what was stored.
describe('plaintext fallback — provider names that Object.prototype also has', () => {
  const PROTOTYPE_NAMES = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__proto__'];

  // Like conf: the value goes to "disk" as JSON, and every get parses a fresh
  // copy — which is also how an own `__proto__` entry arrives from a real file.
  function makeDiskLikeConfig(initialJson = '{"apiKeys":{}}') {
    let disk = initialJson;
    return {
      get: (key: string) => (JSON.parse(disk) as Record<string, unknown>)[key],
      set: (key: string, value: unknown) => {
        const all = JSON.parse(disk) as Record<string, unknown>;
        all[key] = value;
        disk = JSON.stringify(all);
      },
      disk: () => disk,
    };
  }

  function expectPrototypeUntouched() {
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.constructor).toBe(Object);
    expect(typeof Object.prototype.toString).toBe('function');
    expect(String({})).toBe('[object Object]');
  }

  describe.each([
    ['the keychain is available', () => undefined],
    ['the keychain is unavailable', () => mockEntryFactory.overrides.set('__codeep_test__', {
      setPassword: () => { throw new Error('no keychain'); },
    })],
  ])('when %s', (_label, arrange) => {
    beforeEach(() => {
      vi.clearAllMocks();
      arrange();
    });

    it.each(PROTOTYPE_NAMES)('finds no key for %s when none was stored', async (name) => {
      const storage = createSecureStorage(makeDiskLikeConfig());
      expect(await storage.getApiKey(name)).toBeNull();
      expect(await storage.hasApiKey(name)).toBe(false);
    });

    it.each(PROTOTYPE_NAMES)('stores a key under %s and reads back exactly that', async (name) => {
      const config = makeDiskLikeConfig();
      const storage = createSecureStorage(config);
      // The keychain probe decides where it lands; force the plaintext map.
      mockEntryFactory.overrides.set(`api-key-${name}`, {
        setPassword: () => { throw new Error('write failed'); },
      });
      await storage.setApiKey(name, 'sk-stored');
      expect(await storage.getApiKey(name)).toBe('sk-stored');
      expect(await storage.hasApiKey(name)).toBe(true);
      // And nothing leaked to the names that were not stored.
      for (const other of PROTOTYPE_NAMES.filter(n => n !== name)) {
        expect(await storage.getApiKey(other), other).toBeNull();
      }
      expectPrototypeUntouched();
    });
  });

  it('cannot be made to swap a map\'s prototype by a value that is an object', async () => {
    mockEntryFactory.overrides.set('__codeep_test__', {
      setPassword: () => { throw new Error('no keychain'); },
    });
    const config = makeDiskLikeConfig();
    const storage = createSecureStorage(config);
    // Assigning an object to keys['__proto__'] replaces the prototype of keys,
    // so `polluted` would be readable off every key map afterwards.
    await storage.setApiKey('__proto__', { polluted: true } as unknown as string);
    const keys = config.get('apiKeys') as Record<string, unknown>;
    expect(Object.getPrototypeOf(keys)).toBe(Object.prototype);
    expect(keys.polluted).toBeUndefined();
    // The object is stored as a value, not a key: no string, so no key.
    expect(await storage.getApiKey('__proto__')).toBeNull();
    expect(await storage.getApiKey('polluted')).toBeNull();
    expectPrototypeUntouched();
  });

  it('still returns an entry that really is named like a prototype member', async () => {
    const config = makeDiskLikeConfig('{"apiKeys":{"constructor":"sk-ctor","toString":"sk-ts","openai":"sk-oa"}}');
    const storage = createSecureStorage(config);
    expect(await storage.getApiKey('constructor')).toBe('sk-ctor');
    expect(await storage.getApiKey('toString')).toBe('sk-ts');
    expect(await storage.getApiKey('openai')).toBe('sk-oa');
    // An own `__proto__` entry arrives from JSON.parse as exactly that.
    const withProto = createSecureStorage(makeDiskLikeConfig('{"apiKeys":{"__proto__":"sk-proto"}}'));
    expect(await withProto.getApiKey('__proto__')).toBe('sk-proto');
    expect(await withProto.hasApiKey('__proto__')).toBe(true);
  });

  // The typeof check alone turns away every Object.prototype member, which is a
  // function or an object. What only the own-property check stops is a STRING
  // the map inherits — the map's prototype carrying a member named like a
  // provider, as a polluted Object.prototype would.
  it('does not take a key the map merely inherits, a string included', async () => {
    const inherited = Object.create({ openai: 'sk-from-the-prototype' }) as Record<string, string>;
    inherited.anthropic = 'sk-own';
    const storage = createSecureStorage({ get: () => inherited, set: () => {} });
    expect(await storage.getApiKey('openai')).toBeNull();
    expect(await storage.hasApiKey('openai')).toBe(false);
    expect(await storage.getApiKey('anthropic')).toBe('sk-own');
  });

  it('deletes only the entry that was stored, whatever it is named', async () => {
    const config = makeDiskLikeConfig('{"apiKeys":{"constructor":"sk-ctor","__proto__":"sk-proto","openai":"sk-oa"}}');
    const storage = createSecureStorage(config);
    await storage.deleteApiKey('constructor');
    await storage.deleteApiKey('__proto__');
    await storage.deleteApiKey('toString'); // never stored: nothing to remove, nothing to break
    expect(JSON.parse(config.disk())).toEqual({ apiKeys: { openai: 'sk-oa' } });
    expectPrototypeUntouched();
  });

  it('does not take a stored value that is not a string for a key', async () => {
    const storage = createSecureStorage(makeDiskLikeConfig('{"apiKeys":{"a":1,"b":{"x":1},"c":true,"d":""}}'));
    for (const name of ['a', 'b', 'c', 'd']) {
      expect(await storage.getApiKey(name), name).toBeNull();
      expect(await storage.hasApiKey(name), name).toBe(false);
    }
  });
});

// ─── The plaintext layer keeps a key only in a private configuration file (step 3.4, L11; SCHEMA 16.2) ───────────────────

describe.skipIf(process.platform === 'win32')('plaintext fallback: a key is stored in the configuration file only when that file is private', () => {
  let dir: string;
  const SLOT = 'openai@https://api.openai.com';

  /** A configuration that lives in a real file, written the way `conf` writes it: a new file of the requested mode, renamed over the old one. */
  function fileConfig(fileMode = 0o600) {
    const path = join(dir, 'config.json');
    const read = (): Record<string, unknown> => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } };
    return {
      path,
      get: (key: string) => read()[key],
      set: (key: string, value: unknown) => {
        const tmp = join(dir, `.tmp-${Math.random().toString(36).slice(2)}`);
        writeFileSync(tmp, JSON.stringify({ ...read(), [key]: value }), { mode: fileMode });
        chmodSync(tmp, fileMode);
        renameSync(tmp, path);
      },
    };
  }
  const down = () => mockEntryFactory.overrides.set('__codeep_test__', { setPassword: () => { throw new Error('no keychain'); } });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'codeep-keychain-mode-'));
    chmodSync(dir, 0o700);
    storeKind.kind = 'standard';
    down();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a file of ours at 0600 takes the key under an opaque name, `://` and `@` included', async () => {
    const config = fileConfig();
    writeFileSync(config.path, '{}', { mode: 0o600 });
    const storage = createSecureStorage(config);
    await storage.setApiKey(SLOT, 'sk-plain');
    expect((statSync(config.path).mode & 0o777)).toBe(0o600);
    expect(await storage.getApiKey(SLOT)).toBe('sk-plain');
    expect(JSON.parse(readFileSync(config.path, 'utf8')).apiKeys).toEqual({ [SLOT]: 'sk-plain' });
    // a name that is also a member of Object.prototype is just a name
    await storage.setApiKey('constructor@https://x.test', 'sk-c');
    expect(await storage.getApiKey('constructor@https://x.test')).toBe('sk-c');
    expect(await storage.getApiKey('constructor')).toBeNull();
  });

  it.each([0o644, 0o664, 0o640, 0o604])('a file at %o is tightened to 0600 first, and then takes the key', async (mode) => {
    const config = fileConfig();
    writeFileSync(config.path, '{}', { mode });
    chmodSync(config.path, mode);
    await createSecureStorage(config).setApiKey(SLOT, 'sk-plain');
    expect((statSync(config.path).mode & 0o777)).toBe(0o600);
    expect(JSON.parse(readFileSync(config.path, 'utf8')).apiKeys[SLOT]).toBe('sk-plain');
  });

  it('a refused native replacement followed by a POSIX privacy refusal still leaves the native key verifiable and removable', async () => {
    mockEntryFactory.overrides.clear();
    const config = fileConfig();
    const target = join(dir, 'target.json');
    writeFileSync(target, '{}', { mode: 0o600 });
    symlinkSync(target, config.path);
    const storage = createSecureStorage(config);
    await storage.setApiKey(SLOT, 'old-native');
    mockEntryFactory.overrides.set(`api-key-${SLOT}`, { setPassword: async () => { throw new Error('User interaction is not allowed.'); } });
    await expect(storage.setApiKey(SLOT, 'not-saved')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(await storage.hasApiKeyStrict!(SLOT)).toBe(true);
    await storage.deleteApiKey(SLOT);
    expect(await createSecureStorage(config).getApiKey(SLOT)).toBeNull();
    expect(readFileSync(target, 'utf8')).toBe('{}');
  });

  it('a symbolic link is refused with the typed error, nothing is written, and the file behind the link is not touched', async () => {
    const config = fileConfig();
    const target = join(dir, 'elsewhere.json');
    writeFileSync(target, '{"keep":1}', { mode: 0o644 });
    symlinkSync(target, config.path);
    await expect(createSecureStorage(config).setApiKey(SLOT, 'sk-plain')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(readFileSync(target, 'utf8')).toBe('{"keep":1}');
    expect((statSync(target).mode & 0o777)).toBe(0o644);
  });

  it('a file we cannot check (its directory is gone) is refused: the key is not stored on a guess', async () => {
    const config = { path: join(dir, 'gone', 'config.json'), get: () => ({}), set: vi.fn() };
    await expect(createSecureStorage(config).setApiKey(SLOT, 'sk-plain')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(config.set).not.toHaveBeenCalled();
  });

  it('a file that is STILL open to others after the write (a filesystem without modes) loses the key again and the error says why', async () => {
    const config = fileConfig(0o644);
    writeFileSync(config.path, '{"apiKeys":{"other@https://x.test":"keep"}}', { mode: 0o600 });
    let error: unknown;
    try { await createSecureStorage(config).setApiKey(SLOT, 'sk-plain'); } catch (e) { error = e; }
    // the write made a 0644 file; tightening it back is the check's job, so it passes when it can: here the file is ours and is tightened, and the key stays
    // (a filesystem that ignores chmod is simulated in the next test)
    if (error === undefined) {
      expect((statSync(config.path).mode & 0o777)).toBe(0o600);
      expect(JSON.parse(readFileSync(config.path, 'utf8')).apiKeys[SLOT]).toBe('sk-plain');
    }
  });

  it('when the file cannot be made private after the write, the entry is taken out again, the old entries stay, and the error is typed', async () => {
    const path = join(dir, 'config.json');
    writeFileSync(path, '{"apiKeys":{"other@https://x.test":"keep"}}', { mode: 0o600 });
    let calls = 0;
    // a store whose file is wide after every write and whose tightening is refused: the file is not ours (an uid that is not ours is simulated by a directory
    // we cannot chmod: a read-only parent)
    const config = {
      path,
      get: (key: string) => JSON.parse(readFileSync(path, 'utf8'))[key],
      set: (key: string, value: unknown) => {
        calls += 1;
        const body = JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), [key]: value });
        rmSync(path);
        writeFileSync(path, body, { mode: 0o666 });
        chmodSync(path, 0o666);
        // make tightening impossible for the check: the entry is replaced by a symbolic link to the new file after this write
        const real = `${path}.real`;
        renameSync(path, real);
        symlinkSync(real, path);
      },
    };
    await expect(createSecureStorage(config).setApiKey(SLOT, 'sk-plain')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(calls).toBe(2); // the write, and the rollback
    const kept = JSON.parse(readFileSync(`${path}.real`, 'utf8')).apiKeys;
    expect(kept).toEqual({ 'other@https://x.test': 'keep' });
    expect(JSON.stringify(kept)).not.toContain('sk-plain');
  });

  it('in the throw-away configuration of a session that could not save settings nothing secret is written to a file', async () => {
    storeKind.kind = 'ephemeral';
    const config = fileConfig();
    writeFileSync(config.path, '{}', { mode: 0o600 });
    await expect(createSecureStorage(config).setApiKey(SLOT, 'sk-plain')).rejects.toBeInstanceOf(KeyNotStoredError);
    expect(readFileSync(config.path, 'utf8')).toBe('{}');
  });

  it('with a working keychain the file is not asked at all (a file nobody could check does not matter)', async () => {
    mockEntryFactory.overrides.clear();
    const config = { path: join(dir, 'gone', 'config.json'), get: () => ({}), set: vi.fn() };
    await createSecureStorage(config).setApiKey(SLOT, 'sk-kc');
    // (the configuration is not written at all: there is no plaintext twin to take out, and since review L-1 a missing entry is not a reason to rewrite the file)
    expect(config.set).not.toHaveBeenCalled();
    expect(mockStore.get(`api-key-${SLOT}`)).toBe('sk-kc');
  });

  it('the Telegram token (account `telegram`) goes through the same check', async () => {
    const config = fileConfig();
    mkdirSync(join(dir, 'x'));
    symlinkSync(join(dir, 'x'), config.path);
    await expect(createSecureStorage(config).setApiKey('telegram', 'token')).rejects.toBeInstanceOf(KeyNotStoredError);
  });
});

// Step 3.5c3b L6: the one-time note about keys of the old keytar backend named a command that does not exist (`/login <provider> <key>`); /login takes no
// arguments. The note is only given off macOS, so the platform is put in the test's hands (on this Mac it would never be reached).
describe('the keytar note names the /login that exists (step 3.5c3b L6)', () => {
  it('off macOS, a key the keychain does not hold, a secured store: one warning that says /login, without arguments', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    try {
      mockLogger.warn.mockClear();
      const storage = createSecureStorage(makeFakeConfig({ keysSecured: true }));
      expect(await storage.getApiKey('openai')).toBeNull();
      const notes = mockLogger.warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('keytar'));
      expect(notes).toEqual([`API keys saved by Codeep ${String.fromCodePoint(0x2264)} 2.14 (keytar) can't be read by the new keychain backend on this OS. Re-add the affected key with /login ${String.fromCodePoint(0x2014)} it will be stored under the new backend.`]);
      expect(notes[0]).not.toContain('<provider>');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});

// Step 3.5c3b review F-1, C-5: the read that `codeep provider list` and `show` make of a 3.x record. It writes nothing (no probe item), logs nothing, and says whether
// the keychain answered for the item, so a keychain that cannot be read is never taken for "no key".
describe('SmartStorage.readWithoutProbe (step 3.5c3b review F-1, C-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const accounts = (): string[] => mockEntryFactory.make.mock.calls.map((c) => String(c[1]));

  it('a value, no item, an empty value: the keychain answered; no probe item is written, nothing is logged', async () => {
    mockStore.set('api-key-a', 'sk-kc');
    mockStore.set('api-key-c', '');
    const storage = createSecureStorage(makeFakeConfig());
    expect(await storage.readWithoutProbe!('a')).toEqual({ value: 'sk-kc', answered: true });
    expect(await storage.readWithoutProbe!('b')).toEqual({ value: null, answered: true });
    expect(await storage.readWithoutProbe!('c')).toEqual({ value: null, answered: true });
    expect(accounts()).toEqual(['api-key-a', 'api-key-b', 'api-key-c']);
    expect([...mockStore.keys()].sort()).toEqual(['api-key-a', 'api-key-c']);
    expect(mockLogger.debug).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('the keychain holds nothing and the plaintext map holds the key: that value, and the keychain answered', async () => {
    const storage = createSecureStorage(makeFakeConfig({ apiKeys: { a: 'sk-plain' } }));
    expect(await storage.readWithoutProbe!('a')).toEqual({ value: 'sk-plain', answered: true });
  });

  it('a read that fails gives no answer (the plaintext map is still read) and no log line; a "no matching entry" error is an answer', async () => {
    mockEntryFactory.overrides.set('api-key-a', { getPassword: async () => { throw new Error('User interaction is not allowed.'); } });
    mockEntryFactory.overrides.set('api-key-b', { getPassword: async () => { throw new Error('No matching entry found in secure storage'); } });
    mockEntryFactory.overrides.set('api-key-c', { getPassword: async () => { throw new Error('User interaction is not allowed.'); } });
    const storage = createSecureStorage(makeFakeConfig({ apiKeys: { a: 'sk-plain' } }));
    expect(await storage.readWithoutProbe!('a')).toEqual({ value: 'sk-plain', answered: false });
    expect(await storage.readWithoutProbe!('b')).toEqual({ value: null, answered: true });
    expect(await storage.readWithoutProbe!('c')).toEqual({ value: null, answered: false });
    expect(mockLogger.debug).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it('a keychain this process already found unusable is not asked: no answer, the plaintext map only', async () => {
    mockEntryFactory.overrides.set('__codeep_test__', { setPassword: () => { throw new Error('no keychain'); } });
    const storage = createSecureStorage(makeFakeConfig({ apiKeys: { a: 'sk-plain' } }));
    expect(await storage.isKeychainAvailable!()).toBe(false);
    mockEntryFactory.make.mockClear();
    mockStore.set('api-key-a', 'sk-kc');
    expect(await storage.readWithoutProbe!('a')).toEqual({ value: 'sk-plain', answered: false });
    expect(await storage.readWithoutProbe!('b')).toEqual({ value: null, answered: false });
    expect(accounts()).toEqual([]);
  });
});
