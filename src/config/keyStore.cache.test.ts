/**
 * Step 3.5c4c0 G1-G3 (SPEC "Dokaz (3.5c4c0)", cases 1-5, 7, 8): no read puts an older key over a newer one, adopt() never overwrites a slot bound meanwhile and never
 * brings a logged-out key back, and the one-slot read without adoption. The REAL key store (createKeyStore) over the REAL SmartStorage (utils/keychain.ts) and the
 * real (per-worker, throw-away) configuration; only the native keyring is a fake. It is the fake of commands.login.race.test.ts (a read takes the value when it
 * STARTS and answers when it is released; a write LANDS when it is released): `hold` holds every read and write, as there; `holdNext(kind, account, n)` holds the
 * next n calls of one kind for one account (the race test's `holdRead` holds every read of one account), and deletes can be held too. Every wait in this file is
 * bounded (a fixed number of setImmediate rounds); every held call is released in afterEach. Keys are invented values.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Kind = 'read' | 'write' | 'delete';
const kr = vi.hoisted(() => ({
  store: new Map<string, string>(),
  hold: false,
  stuck: new Set<string>(),
  refuseOnce: new Set<string>(),
  rules: [] as Array<{ kind: 'read' | 'write' | 'delete'; account: string; left: number }>,
  held: [] as Array<{ kind: 'read' | 'write' | 'delete'; account: string; release: () => void }>,
  writes: [] as Array<{ account: string; value: string }>,
}));
vi.mock('@napi-rs/keyring', () => {
  const key = (service: string, account: string): string => `${service}::${account}`;
  const maybeHold = async (kind: 'read' | 'write' | 'delete', account: string): Promise<void> => {
    const rule = kr.rules.find((r) => r.kind === kind && r.account === account && r.left > 0);
    if (!kr.hold && !rule) return;
    if (rule) rule.left--;
    await new Promise<void>((resolve) => { kr.held.push({ kind, account, release: resolve }); });
  };
  class AsyncEntry {
    constructor(private service: string, private account: string) {}
    async getPassword() {
      const value = kr.store.get(key(this.service, this.account)) ?? null; // taken when the read starts
      await maybeHold('read', this.account);
      return value;
    }
    async setPassword(value: string) {
      await maybeHold('write', this.account); // a write in flight lands when it is released
      if (kr.refuseOnce.delete(this.account)) throw new Error('keychain refused write');
      kr.store.set(key(this.service, this.account), value);
      kr.writes.push({ account: this.account, value });
    }
    async deletePassword() { await maybeHold('delete', this.account); return !kr.stuck.has(this.account) && kr.store.delete(key(this.service, this.account)); }
    async deleteCredential() { return kr.store.delete(key(this.service, this.account)); }
  }
  class Entry {
    constructor(private service: string, private account: string) {}
    getPassword() { return kr.store.get(key(this.service, this.account)) ?? null; }
    setPassword(value: string) { kr.store.set(key(this.service, this.account), value); }
    deletePassword() { return kr.store.delete(key(this.service, this.account)); }
    deleteCredential() { return kr.store.delete(key(this.service, this.account)); }
  }
  return { AsyncEntry, Entry };
});

import { createKeyStore } from './keyStore';
import type { KeyConfig, KeyStore } from './keyStore';
import { createSecureStorage } from '../utils/keychain';
import { adoptionOriginFor, clearApiKey, config, getApiKey, keyOriginOf, loadApiKey, readKeySlot, setApiKey, storedKeyOrigins, unreadKeySlots } from './index';
import { resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderConfig } from '../providers/index';

const ID = 'acme';
const ADOPT = 'https://adopt.example.test'; // the origin 3.x used (adoptionOrigin)
const USE = 'https://use.example.test'; // the origin the provider sends to today (effectiveOrigin), when it differs
const K3X = 'sk-FAKE-3x-record-0123456789';
const OLD = 'sk-FAKE-old-0123456789';
const NEW = 'sk-FAKE-new-0123456789';
const slot = (origin: string): string => `${ID}@${origin}`;
const acct = (name: string): string => `api-key-${name}`;
const inKeychain = (name: string): string | undefined => kr.store.get(`codeep::${acct(name)}`);
const putKeychain = (name: string, value: string): void => { kr.store.set(`codeep::${acct(name)}`, value); };
const cfg = config as unknown as KeyConfig;
const index = (): string[] => (cfg.get('configuredProviders') as string[] | undefined) ?? [];

/** The real key store over a fresh SmartStorage, with the two origins of the test. The storage is probed first, so no hold ever catches the probe item. */
async function world(o: { adoption: string; origin: string }): Promise<KeyStore> {
  const storage = createSecureStorage(config);
  await storage.isKeychainAvailable?.();
  return createKeyStore({
    config: cfg,
    secure: () => storage,
    env: () => ({}),
    envNames: () => [],
    effectiveOrigin: (id) => (id === ID ? o.origin : null),
    adoptionOrigin: (id) => (id === ID ? o.adoption : null),
    kind: () => 'standard',
  });
}

const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };
const holdNext = (kind: Kind, account: string, n = 1): void => { kr.rules.push({ kind, account, left: n }); };
const heldWhere = (kind: Kind, account: string) => kr.held.filter((h) => h.kind === kind && h.account === account);
async function release(entries: Array<{ release: () => void }>): Promise<void> {
  for (const entry of entries) {
    const at = kr.held.indexOf(entry as (typeof kr.held)[number]);
    if (at >= 0) kr.held.splice(at, 1);
    entry.release();
  }
  await flush();
}
/** Releases every held call, round after round (FIFO or LIFO within a round), until none is held; at most 40 rounds. */
async function drain(order: 'fifo' | 'lifo' = 'fifo'): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await flush();
    if (kr.held.length === 0) return;
    const now = [...kr.held];
    await release(order === 'lifo' ? now.reverse() : now);
  }
  expect(kr.held.length, 'calls still held after 40 rounds').toBe(0);
}
/** With every call held: releases the READS that come, until a write of `account` is held; at most 40 rounds. */
async function untilWriteHeld(account: string): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await flush();
    if (heldWhere('write', account).length > 0) return;
    await release(kr.held.filter((h) => h.kind === 'read'));
  }
  expect(heldWhere('write', account).length, `no write of ${account} came`).toBeGreaterThan(0);
}
function track(promise: Promise<unknown>): { settled: boolean } {
  const state = { settled: false };
  promise.then(() => { state.settled = true; }, () => { state.settled = true; });
  return state;
}
/** Waits a BOUNDED time (at most 20 flushes) for the promise; the caller asserts `settled` (a call that hangs fails by that assertion, never by the test's timeout). */
async function within<T>(promise: Promise<T>): Promise<{ settled: boolean; value?: T }> {
  const state: { settled: boolean; value?: T } = { settled: false };
  promise.then((value) => { state.settled = true; state.value = value; }, () => { state.settled = true; });
  for (let i = 0; i < 20 && !state.settled; i++) await flush();
  return state;
}

beforeEach(() => {
  kr.hold = false;
  kr.rules.length = 0;
  kr.held.length = 0;
  kr.writes.length = 0;
  kr.stuck.clear();
  kr.refuseOnce.clear();
  kr.store.clear();
  for (const k of ['configuredProviders', 'configuredProviderIds', 'providerApiKeys']) cfg.set(k, []);
  cfg.set('apiKeys', {});
  cfg.set('keychainWriteFellBack', false);
  cfg.set('apiKey', '');
});
afterEach(async () => {
  kr.hold = false;
  kr.rules.length = 0;
  for (let i = 0; i < 40 && kr.held.length > 0; i++) { for (const h of kr.held.splice(0)) h.release(); await flush(); }
});

describe('case 1: a read held while set finishes', () => {
  it('the read answers with the OLD key after set stored the NEW one: the cache keeps the NEW key', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('read', acct(slot(ADOPT)));
    const loading = store.load(ID, ADOPT);
    await flush();
    expect(heldWhere('read', acct(slot(ADOPT)))).toHaveLength(1);
    await store.set(NEW, ID, ADOPT);
    await release(heldWhere('read', acct(slot(ADOPT))));
    await loading;
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(inKeychain(slot(ADOPT))).toBe(NEW);
  });
});

describe('case 2: set\'s write held, a load starts in that window', () => {
  it('the load\'s read lands while the write is still in flight: dropped, the cache says NEW at once and afterwards', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('write', acct(slot(ADOPT)));
    const setting = store.set(NEW, ID, ADOPT);
    await flush();
    expect(heldWhere('write', acct(slot(ADOPT)))).toHaveLength(1);
    expect(await store.load(ID, ADOPT)).toBe(OLD); // the keychain still answers OLD
    expect(store.get(ID, ADOPT)).toBe(NEW); // the write is in flight: the read wrote nothing
    await release(heldWhere('write', acct(slot(ADOPT))));
    await setting;
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(inKeychain(slot(ADOPT))).toBe(NEW);
  });

  it('the load\'s read is held too and lands AFTER set ended (the end bump drops it): cache and keychain hold NEW', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('write', acct(slot(ADOPT)));
    const setting = store.set(NEW, ID, ADOPT);
    await flush();
    holdNext('read', acct(slot(ADOPT)));
    const loading = store.load(ID, ADOPT);
    await flush();
    expect(heldWhere('read', acct(slot(ADOPT)))).toHaveLength(1); // it took OLD when it started
    await release(heldWhere('write', acct(slot(ADOPT))));
    await setting;
    expect(store.get(ID, ADOPT)).toBe(NEW);
    await release(heldWhere('read', acct(slot(ADOPT))));
    await loading;
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(inKeychain(slot(ADOPT))).toBe(NEW);
  });
});

describe('case 3: adopt() held on its 3.x READ while /login stores the same slot', () => {
  it('set does not wait for it (named difference b); adopt writes nothing afterwards: keychain and cache hold NEW, the 3.x record is untouched', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    putKeychain(ID, K3X);
    holdNext('read', acct(ID));
    const loading = store.load(ID, ADOPT); // as the model list does (modelListRequest.ts:64)
    await flush();
    expect(heldWhere('read', acct(ID))).toHaveLength(1);
    const setting = track(store.set(NEW, ID, ADOPT));
    await flush();
    expect(setting.settled).toBe(true); // never behind a keychain prompt of the 3.x read
    await release(heldWhere('read', acct(ID)));
    await loading;
    await flush();
    expect(inKeychain(slot(ADOPT))).toBe(NEW);
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(inKeychain(ID)).toBe(K3X);
    expect(kr.writes.filter((w) => w.value === K3X)).toEqual([]);
    expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
    expect(index()).toEqual([slot(ADOPT)]);
  });
});

describe('case 3b: adopt() held on its WRITE, /login of the same slot wins in both release orders (skeptic S1 b1)', () => {
  for (const order of ['fifo', 'lifo'] as const) {
    it(`release order ${order}: set waits for the write phase, then lands over it; the index and the marker of the adoption land too`, async () => {
      const store = await world({ adoption: ADOPT, origin: ADOPT });
      putKeychain(ID, K3X);
      kr.hold = true;
      const loading = store.load(ID, ADOPT);
      await untilWriteHeld(acct(slot(ADOPT)));
      const setting = track(store.set(NEW, ID, ADOPT));
      await flush();
      expect(setting.settled).toBe(false); // named difference (b): /login waits for an adoption already writing
      const writes = heldWhere('write', acct(slot(ADOPT)));
      await release(order === 'lifo' ? [...writes].reverse() : writes);
      expect(store.get(ID, ADOPT)).toBe(NEW); // the adoption's cache write follows the read rule
      await drain(order);
      await loading;
      await flush();
      expect(setting.settled).toBe(true);
      expect(inKeychain(slot(ADOPT))).toBe(NEW);
      expect(store.get(ID, ADOPT)).toBe(NEW);
      expect(index()).toEqual([slot(ADOPT)]);
      expect(inKeychain(`${ID}@adopted`)).toBe(slot(ADOPT)); // the marker always lands once the write phase began
      expect(inKeychain(ID)).toBe(K3X);
    });
  }
});

describe('case 3c: set\'s write held, adopt() starts later (skeptic S1 b2)', () => {
  it('adopt() writes nothing: one write of the slot in flight, keychain and cache hold NEW afterwards', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    putKeychain(ID, K3X);
    holdNext('write', acct(slot(ADOPT)), 5);
    const setting = store.set(NEW, ID, ADOPT);
    await flush();
    expect((await within(store.load(ID, ADOPT))).settled).toBe(true); // an adoption that wrote would be held here
    expect(heldWhere('write', acct(slot(ADOPT)))).toHaveLength(1); // only set's: the adoption did not write
    await drain();
    await setting;
    expect(inKeychain(slot(ADOPT))).toBe(NEW);
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(kr.writes.filter((w) => w.value === K3X)).toEqual([]);
    expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
  });
});

describe('case 4: clear during a held read', () => {
  it('a read that started before the clear lands after it: dropped, the key stays logged out', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('read', acct(slot(ADOPT)));
    const loading = store.load(ID, ADOPT);
    await flush();
    expect(await store.clear(ID)).toBe(true);
    await release(heldWhere('read', acct(slot(ADOPT))));
    await loading;
    expect(store.get(ID, ADOPT)).toBe('');
    expect(inKeychain(slot(ADOPT))).toBeUndefined();
    expect(index()).toEqual([]);
  });

  it('a read that started DURING the clear (its delete held) lands after the clear ended: dropped (the end bump)', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('delete', acct(slot(ADOPT)));
    const clearing = store.clear(ID);
    await flush();
    expect(heldWhere('delete', acct(slot(ADOPT)))).toHaveLength(1);
    holdNext('read', acct(slot(ADOPT)));
    const loading = store.load(ID, ADOPT); // the slot is still indexed: no adoption; the read takes OLD
    await flush();
    expect(heldWhere('read', acct(slot(ADOPT)))).toHaveLength(1);
    await release(heldWhere('delete', acct(slot(ADOPT))));
    expect(await clearing).toBe(true);
    await release(heldWhere('read', acct(slot(ADOPT))));
    await loading;
    expect(store.get(ID, ADOPT)).toBe('');
  });
});

describe('case 5: /logout during adopt(): nothing comes back (keychain, index, cache, marker)', () => {
  for (const origins of [{ name: 'adoption origin DIFFERENT from the origin in use', adoption: ADOPT, origin: USE }, { name: 'the same origin', adoption: ADOPT, origin: ADOPT }]) {
    it(`${origins.name}: adopt() held on its 3.x read`, async () => {
      const store = await world(origins);
      putKeychain(ID, K3X);
      holdNext('read', acct(ID));
      const loading = store.load(ID, origins.origin);
      await flush();
      expect(heldWhere('read', acct(ID))).toHaveLength(1);
      const cleared = await within(store.clear(ID));
      expect(cleared.settled).toBe(true); // /logout never waits for an adoption still on its 3.x read (Q6)
      expect(cleared.value).toBe(true);
      await release(heldWhere('read', acct(ID)));
      await loading;
      await flush();
      expect(inKeychain(slot(origins.adoption))).toBeUndefined();
      expect(inKeychain(slot(origins.origin))).toBeUndefined();
      expect(index()).toEqual([]);
      expect(store.get(ID, origins.adoption)).toBe('');
      expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
      expect(inKeychain(ID)).toBeUndefined();
    });

    it(`${origins.name}: adopt() held on its WRITE (clear waits for the write phase, then finds the slot it bound)`, async () => {
      const store = await world(origins);
      putKeychain(ID, K3X);
      kr.hold = true;
      const loading = store.load(ID, origins.origin);
      await untilWriteHeld(acct(slot(origins.adoption)));
      const clearing = store.clear(ID);
      const cleared = track(clearing);
      await flush();
      expect(cleared.settled).toBe(false); // named difference (b): /logout waits for an adoption already writing
      await drain();
      expect(await clearing).toBe(true);
      await loading;
      kr.hold = false;
      await flush();
      expect(inKeychain(slot(origins.adoption))).toBeUndefined();
      expect(inKeychain(slot(origins.origin))).toBeUndefined();
      expect(index()).toEqual([]);
      expect(store.get(ID, origins.adoption)).toBe('');
      expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
      expect(inKeychain(ID)).toBeUndefined();
    });
  }

  for (const origins of [{ name: 'adoption origin DIFFERENT from the origin in use', adoption: ADOPT, origin: USE }, { name: 'the same origin', adoption: ADOPT, origin: ADOPT }]) {
    it(`${origins.name}: adopt() held on its MARKER write (the write phase covers the marker too; review G-1)`, async () => {
      const store = await world(origins);
      putKeychain(ID, K3X);
      holdNext('write', acct(`${ID}@adopted`));
      const loading = store.load(ID, origins.origin);
      await flush();
      // the slot write landed and the slot is indexed; only the marker write is in flight
      expect(inKeychain(slot(origins.adoption))).toBe(K3X);
      expect(index()).toEqual([slot(origins.adoption)]);
      expect(heldWhere('write', acct(`${ID}@adopted`))).toHaveLength(1);
      const clearing = store.clear(ID);
      const cleared = track(clearing);
      await flush();
      expect(cleared.settled).toBe(false); // clear waits for the whole write phase, marker included
      await release(heldWhere('write', acct(`${ID}@adopted`)));
      const done = await within(clearing);
      expect(done.settled).toBe(true);
      expect(done.value).toBe(true);
      await loading;
      await flush();
      expect(inKeychain(slot(origins.adoption))).toBeUndefined();
      expect(inKeychain(slot(origins.origin))).toBeUndefined();
      expect(index()).toEqual([]);
      expect(store.get(ID, origins.adoption)).toBe('');
      expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
      expect(inKeychain(ID)).toBeUndefined();
    });
  }

  it('precondition of the first pair: the two origins differ (a fixture with one origin hides the hole, skeptic S1)', () => {
    expect(ADOPT).not.toBe(USE);
  });
});

describe('case 5 through config/index.ts: the adoption origin is the template\'s, the origin in use is providers.json\'s (A != U by construction)', () => {
  const PROXY = 'https://ds-proxy.example.test';
  const bare = (id: string, baseUrl: string): ProviderConfig => ({
    id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl }],
    quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`,
  } as unknown as ProviderConfig);
  afterEach(async () => {
    kr.hold = false;
    for (const h of kr.held.splice(0)) h.release();
    await flush();
    await clearApiKey('deepseek');
    resetProviderSource();
  });

  it('/logout while the model list\'s load is adopting (its 3.x read held): no key at the template origin, no slot, nothing cached', async () => {
    setProviderSource({ get: (id) => (id === 'deepseek' ? bare('deepseek', `${PROXY}/v1`) : null), ids: () => ['deepseek'] });
    const adoption = adoptionOriginFor('deepseek') as string;
    const inUse = keyOriginOf('deepseek') as string;
    expect(adoption).toBe('https://api.deepseek.com');
    expect(inUse).toBe(PROXY);
    await setApiKey('sk-FAKE-warm-0123456789', 'deepseek', inUse); // the storage is probed before any hold
    expect(await clearApiKey('deepseek')).toBe(true);
    kr.store.set(`codeep::${acct('deepseek')}`, K3X);
    holdNext('read', acct('deepseek'));
    const loading = loadApiKey('deepseek', inUse);
    await flush();
    expect(heldWhere('read', acct('deepseek'))).toHaveLength(1);
    const cleared = await within(clearApiKey('deepseek'));
    expect(cleared.settled).toBe(true);
    expect(cleared.value).toBe(true);
    await release(heldWhere('read', acct('deepseek')));
    await loading;
    await flush();
    expect(kr.store.has(`codeep::${acct(`deepseek@${adoption}`)}`)).toBe(false);
    expect(storedKeyOrigins('deepseek')).toEqual([]);
    expect(getApiKey('deepseek', adoption)).toBe('');
    expect(kr.store.has(`codeep::${acct('deepseek@adopted')}`)).toBe(false);
  });
});

describe('case 7: set, then a later clear of the same id, overlapping directly on the key store (outside the TUI queue; re-critic 2 N2)', () => {
  it('clear finishes while set is held; the late set leaves the slot logged out everywhere', async () => {
    const store = await world({ adoption: ADOPT, origin: USE });
    holdNext('write', acct(slot(USE)));
    const setting = store.set(NEW, ID, USE);
    await flush();
    expect(store.get(ID, USE)).toBe(NEW);
    expect(await store.clear(ID)).toBe(true);
    expect(store.get(ID, USE)).toBe('');
    await release(heldWhere('write', acct(slot(USE))));
    await setting;
    expect(store.get(ID, USE)).toBe('');
    expect(store.slotRead(slot(USE))).toBe(false);
    expect(inKeychain(slot(USE))).toBeUndefined();
    expect(index()).toEqual([]);
  });

  it('a clear that started BEFORE set empties the cache while set is in flight; set ends before that clear: its end puts the key back (review A-3)', async () => {
    const store = await world({ adoption: ADOPT, origin: USE });
    await store.set(OLD, ID, USE);
    expect(store.get(ID, USE)).toBe(OLD);
    holdNext('delete', acct(slot(USE)));
    holdNext('delete', acct(`${ID}@adopted`));
    const clearing = store.clear(ID);
    await flush();
    expect(heldWhere('delete', acct(slot(USE)))).toHaveLength(1);
    holdNext('write', acct(slot(USE)));
    const setting = track(store.set(NEW, ID, USE));
    await flush();
    expect(store.get(ID, USE)).toBe(NEW); // set's synchronous cache write
    await release(heldWhere('delete', acct(slot(USE))));
    expect(store.get(ID, USE)).toBe(''); // clear removed the slot from the cache and now holds on the marker delete
    expect(heldWhere('delete', acct(`${ID}@adopted`))).toHaveLength(1);
    await release(heldWhere('write', acct(slot(USE))));
    expect(setting.settled).toBe(true);
    expect(store.get(ID, USE)).toBe(NEW); // set's end re-write: no other writer started after set
    await release(heldWhere('delete', acct(`${ID}@adopted`)));
    const done = await within(clearing);
    expect(done.settled).toBe(true);
    expect(done.value).toBe(true);
    expect(store.slotRead(slot(USE))).toBe(true);
    expect(inKeychain(slot(USE))).toBe(NEW);
    expect(index()).toEqual([slot(USE)]);
    expect(store.get(ID, USE)).toBe(NEW);
  });
});

describe('/logout after a native write refusal', () => {
  const origins = { adoption: ADOPT, origin: USE };
  const other = `other@${USE}`;

  it('removes the old native key and the fallback replacement before reporting success across restart', async () => {
    const store = await world(origins);
    await store.set(OLD, ID, USE);
    await store.set('other-native', 'other', USE);
    kr.refuseOnce.add(acct(slot(USE)));
    await store.set(NEW, ID, USE);
    expect(await store.loadStored(ID, USE)).toBe(NEW);
    expect(inKeychain(slot(USE))).toBe(OLD);
    cfg.set('apiKeys', { [slot(USE)]: NEW, telegram: 'other-plain' });

    const cleared = await store.clear(ID);
    const restarted = await world(origins); // same config and native items, no process-local cache or fallback decision
    expect({ cleared, reloaded: await restarted.loadStored(ID, USE) }).toEqual({ cleared: true, reloaded: '' });
    expect(index()).toEqual([other]);
    expect(inKeychain(other)).toBe('other-native');
    expect(cfg.get('apiKeys')).toEqual({ telegram: 'other-plain' });
  });

  it('does not forget the native twin if a restart between the fallback and logout also refuses the probe', async () => {
    const store = await world(origins);
    await store.set(OLD, ID, USE);
    kr.refuseOnce.add(acct(slot(USE)));
    await store.set(NEW, ID, USE);
    kr.refuseOnce.add('__codeep_test__');
    const restarted = await world(origins);
    kr.stuck.add(acct(slot(USE)));
    expect(await restarted.clear(ID)).toBe(false);
    expect(inKeychain(slot(USE))).toBe(OLD);
    expect(index()).toContain(slot(USE));
    kr.stuck.clear();
    expect(await restarted.clear(ID)).toBe(true);
    expect(await (await world(origins)).loadStored(ID, USE)).toBe('');
  });

  it.each([true, false])('keeps a non-current slot discoverable after a refused delete (initially indexed: %s)', async (indexed) => {
    const store = await world(origins);
    await store.set(OLD, ID, ADOPT);
    kr.refuseOnce.add(acct(slot(ADOPT)));
    await store.set(NEW, ID, ADOPT);
    if (!indexed) cfg.set('configuredProviders', []); // only the fallback twin names this slot on disk
    kr.stuck.add(acct(slot(ADOPT)));
    const cleared = await store.clear(ID);
    const restarted = await world(origins);
    expect({ cleared, reloaded: await restarted.loadStored(ID, ADOPT) }).toEqual({ cleared: false, reloaded: OLD });
    expect(index()).toContain(slot(ADOPT));
    expect(cfg.get('apiKeys')).toEqual({});
    expect(await restarted.clear(ID)).toBe(false); // a retry still sees the surviving item
    kr.stuck.clear();
    expect(await restarted.clear(ID)).toBe(true);
    expect(inKeychain(slot(ADOPT))).toBeUndefined();
  });

  it('rolling back a refused move takes out its plaintext copy, not a concurrent native destination item', async () => {
    const store = await world(origins);
    await store.set(OLD, ID, ADOPT);
    holdNext('write', acct(slot(USE)));
    kr.refuseOnce.add(acct(slot(USE)));
    const move = store.moveSlot(ID, ADOPT, USE);
    await untilWriteHeld(acct(slot(USE)));
    putKeychain(slot(USE), 'other-native'); // installed after the destination was checked
    await release(heldWhere('write', acct(slot(USE))));
    expect(await move).toEqual({ status: 'not-written' });
    expect(inKeychain(slot(USE))).toBe('other-native');
    expect(inKeychain(slot(ADOPT))).toBe(OLD);
    expect(cfg.get('apiKeys')).toEqual({});
  });

  it('follows the native marker after an unrelated refusal, not a plaintext marker pointing at another provider', async () => {
    const store = await world(origins);
    putKeychain(`${ID}@adopted`, slot(ADOPT));
    putKeychain(ID, K3X);
    putKeychain(slot(ADOPT), OLD); // no index and not the current origin
    putKeychain(other, 'other-native');
    kr.refuseOnce.add(acct(other));
    await store.set('other-plain', 'other', USE);
    cfg.set('apiKeys', { [other]: 'other-plain', [`${ID}@adopted`]: other });

    expect(await store.clear(ID)).toBe(true);
    const restarted = await world(origins);
    expect(await restarted.loadStored(ID, ADOPT)).toBe('');
    expect(inKeychain(ID)).toBeUndefined();
    expect(inKeychain(`${ID}@adopted`)).toBeUndefined();
    expect(inKeychain(other)).toBe('other-native');
    expect(cfg.get('apiKeys')).toEqual({ [other]: 'other-plain' });
    expect(index()).toEqual([other]);
  });
});

describe('3.5d: the bound plaintext sweep is not a later login', () => {
  for (const request of ['set', 'clear'] as const) {
    it(`an in-flight sweep cannot undo a subsequent ${request}`, async () => {
      const store = await world({ adoption: ADOPT, origin: USE });
      const s = slot(ADOPT);
      cfg.set('apiKeys', { [s]: OLD }); // non-current, unindexed, and not cached
      holdNext('write', acct(s));
      const sweeping = store.loadAll();
      await flush();
      expect(heldWhere('write', acct(s))).toHaveLength(1);
      if (request === 'set') expect(await within(store.set(NEW, ID, ADOPT))).toEqual({ settled: true, value: undefined });
      else expect(await within(store.clear(ID))).toEqual({ settled: true, value: true });
      await release(heldWhere('write', acct(s)));
      await sweeping;
      expect(cfg.get('apiKeys')).toEqual({});
      expect(inKeychain(s)).toBe(request === 'set' ? NEW : undefined);
      expect(index()).toEqual(request === 'set' ? [s] : []);
      expect(store.get(ID, ADOPT)).toBe(request === 'set' ? NEW : '');
      expect(store.slotRead(s)).toBe(request === 'set');
    });
  }

  it('a failed compensating delete rejects loadAll and indexes the remaining swept key for retry', async () => {
    const store = await world({ adoption: ADOPT, origin: USE });
    const s = slot(ADOPT);
    cfg.set('apiKeys', { [s]: OLD });
    holdNext('write', acct(s));
    const sweeping = store.loadAll();
    await flush();
    expect(heldWhere('write', acct(s))).toHaveLength(1);
    expect(await store.clear(ID)).toBe(true);
    kr.stuck.add(acct(s));
    const failed = expect(sweeping).rejects.toThrow('Retry logout');
    await release(heldWhere('write', acct(s)));
    await failed;
    expect(inKeychain(s)).toBe(OLD);
    expect(index()).toEqual([s]);
    expect(store.get(ID, ADOPT)).toBe('');
    expect(store.slotRead(s)).toBe(false);
    kr.stuck.clear();
    expect(await store.clear(ID)).toBe(true);
    expect(inKeychain(s)).toBeUndefined();
  });

  it('a switch to plaintext cannot verify or forget a late native write; retry with a working keychain', async () => {
    const store = await world({ adoption: ADOPT, origin: USE });
    const s = slot(ADOPT);
    holdNext('write', acct(s));
    const first = store.set(OLD, ID, ADOPT);
    await flush();
    expect(heldWhere('write', acct(s))).toHaveLength(1);
    kr.refuseOnce.add(acct(s));
    await store.set(NEW, ID, ADOPT); // SmartStorage's explicit login fell back to the private map
    expect(cfg.get('apiKeys')).toEqual({ [s]: NEW });
    const failed = expect(first).rejects.toThrow('keychain');
    await release(heldWhere('write', acct(s)));
    await failed;
    expect(inKeychain(s)).toBe(OLD); // now invisible to this instance of SmartStorage
    expect(cfg.get('apiKeys')).toEqual({ [s]: NEW }); // the accessible half was repaired
    expect(store.get(ID, ADOPT)).toBe(NEW);
    expect(store.slotRead(s)).toBe(true);
    expect(index()).toEqual([s]);
    expect(await store.clear(ID)).toBe(false);
    expect(cfg.get('apiKeys')).toEqual({});
    expect(index()).toEqual([s]);
    const recovered = await world({ adoption: ADOPT, origin: USE });
    expect(await recovered.clear(ID)).toBe(true);
    expect(inKeychain(s)).toBeUndefined();
    expect(cfg.get('apiKeys')).toEqual({});
    expect(index()).toEqual([]);
  });

  it('does not dispatch a stale snapshot for a later slot while an earlier sweep write was held', async () => {
    const store = await world({ adoption: ADOPT, origin: USE });
    cfg.set('apiKeys', { [slot(ADOPT)]: OLD, [slot(USE)]: OLD });
    holdNext('write', acct(slot(ADOPT)));
    const sweeping = store.loadAll();
    await flush();
    expect(heldWhere('write', acct(slot(ADOPT)))).toHaveLength(1);
    await store.set(NEW, ID, USE);
    await release(heldWhere('write', acct(slot(ADOPT))));
    await sweeping;
    expect(inKeychain(slot(USE))).toBe(NEW);
    expect(kr.writes.filter((w) => w.account === acct(slot(USE))).map((w) => w.value)).toEqual([NEW]);
    expect(index()).toEqual([slot(USE)]); // a sweep is not an adoption
  });
});

describe('case 8: readSlot (G3), a read of one slot without adoption', () => {
  it('does not adopt: the 3.x record stays, nothing is written, nothing is indexed', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    kr.writes.length = 0; // the probe item of the fresh storage
    putKeychain(ID, K3X);
    expect(await store.readSlot(ID, ADOPT, { mark: true })).toBe(false);
    expect(kr.writes).toEqual([]);
    expect(inKeychain(ID)).toBe(K3X);
    expect(inKeychain(slot(ADOPT))).toBeUndefined();
    expect(index()).toEqual([]);
    expect(store.get(ID, ADOPT)).toBe('');
  });

  it('held while set finishes: dropped, the cache keeps the NEW key', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(OLD, ID, ADOPT);
    holdNext('read', acct(slot(ADOPT)));
    const reading = store.readSlot(ID, ADOPT, { mark: true });
    await flush();
    await store.set(NEW, ID, ADOPT);
    await release(heldWhere('read', acct(slot(ADOPT))));
    expect(await reading).toBe(false);
    expect(store.get(ID, ADOPT)).toBe(NEW);
  });

  it('mark: false fills the cache and leaves the read set alone; mark: true marks it', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    putKeychain(slot(ADOPT), OLD);
    cfg.set('configuredProviders', [slot(ADOPT)]);
    expect(await store.readSlot(ID, ADOPT, { mark: false })).toBe(true);
    expect(store.get(ID, ADOPT)).toBe(OLD);
    expect(store.slotRead(slot(ADOPT))).toBe(false);
    expect(store.unreadIndexedSlots()).toEqual([slot(ADOPT)]);
    expect(await store.readSlot(ID, ADOPT, { mark: true })).toBe(true);
    expect(store.slotRead(slot(ADOPT))).toBe(true);
    expect(store.unreadIndexedSlots()).toEqual([]);
  });

  it('an empty value does not write the cache (a key another process removed stays in this session until a writer changes it)', async () => {
    const store = await world({ adoption: ADOPT, origin: ADOPT });
    await store.set(NEW, ID, ADOPT);
    kr.store.delete(`codeep::${acct(slot(ADOPT))}`);
    expect(await store.readSlot(ID, ADOPT, { mark: true })).toBe(false);
    expect(store.get(ID, ADOPT)).toBe(NEW);
  });
});

describe('G3 through config/index.ts: readKeySlot and unreadKeySlots', () => {
  const A_ORIGIN = 'https://exp-a.example.test';
  const B_ORIGIN = 'https://exp-b.example.test';
  afterEach(async () => {
    await clearApiKey('exp-a');
    await clearApiKey('exp-b');
  });

  it('a slot stored with /login is read; an indexed slot another process stored is unread until readKeySlot reads it with mark: true', async () => {
    await setApiKey('sk-FAKE-exp-a-0123456789', 'exp-a', A_ORIGIN);
    expect(unreadKeySlots()).not.toContain(`exp-a@${A_ORIGIN}`);
    kr.store.set(`codeep::${acct(`exp-b@${B_ORIGIN}`)}`, 'sk-FAKE-exp-b-0123456789');
    cfg.set('configuredProviders', [...index(), `exp-b@${B_ORIGIN}`]);
    expect(unreadKeySlots()).toContain(`exp-b@${B_ORIGIN}`);
    expect(getApiKey('exp-b', B_ORIGIN)).toBe('');
    expect(await readKeySlot('exp-b', B_ORIGIN, { mark: false })).toBe(true);
    expect(getApiKey('exp-b', B_ORIGIN)).toBe('sk-FAKE-exp-b-0123456789');
    expect(unreadKeySlots()).toContain(`exp-b@${B_ORIGIN}`);
    expect(await readKeySlot('exp-b', B_ORIGIN, { mark: true })).toBe(true);
    expect(unreadKeySlots()).not.toContain(`exp-b@${B_ORIGIN}`);
    expect(await readKeySlot('exp-b', null, { mark: true })).toBe(false);
  });
});
