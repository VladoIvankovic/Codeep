/**
 * Step 3.5c4c0 G1 and G2, the rules one by one (SPEC "Dokaz (3.5c4c0)": case 6, the counters, the heal branch, the read set), on the real key store with a configuration of
 * its own and a backend that is a Map whose calls can be HELD (a read takes the value when it starts and answers when released; a write lands when released) or made to
 * fail. Every wait is bounded (setImmediate rounds); every held call is released before the test ends. Keys are invented values.
 */
import { describe, expect, it } from 'vitest';
import { createKeyStore } from './keyStore';
import type { KeyBackend } from './keyStore';

const ID = 'acme';
const ADOPT = 'https://adopt.example.test';
const USE = 'https://use.example.test';
const OTHER = 'https://other.example.test';
const K3X = 'sk-FAKE-3x-record-0123456789';
const OLD = 'sk-FAKE-old-0123456789';
const NEW = 'sk-FAKE-new-0123456789';
const slot = (origin: string): string => `${ID}@${origin}`;
type Kind = 'read' | 'write' | 'delete';

function world(opts: { origin?: string; env?: Record<string, string> } = {}) {
  const values: Record<string, unknown> = { configuredProviders: [], configuredProviderIds: [], approvedEnvKeys: [], apiKeys: {}, providerApiKeys: [], apiKey: '', keysSecured: false };
  const accounts = new Map<string, string>();
  const rules: Array<{ kind: Kind; name: string; left: number }> = [];
  const held: Array<{ kind: Kind; name: string; release: () => void }> = [];
  const failNames = new Set<string>();
  const stuck = new Set<string>();
  const writes: Array<{ name: string; key: string }> = [];
  const maybeHold = async (kind: Kind, name: string): Promise<void> => {
    const rule = rules.find((r) => r.kind === kind && r.name === name && r.left > 0);
    if (!rule) return;
    rule.left--;
    await new Promise<void>((resolve) => { held.push({ kind, name, release: resolve }); });
  };
  const backend: KeyBackend = {
    async getApiKey(name) { const value = accounts.get(name) ?? null; await maybeHold('read', name); return value; },
    async setApiKey(name, key) {
      await maybeHold('write', name);
      if (failNames.has(name)) throw new Error('keychain refuses');
      writes.push({ name, key });
      accounts.set(name, key);
    },
    async deleteApiKey(name) { await maybeHold('delete', name); if (!stuck.has(name)) accounts.delete(name); },
    async hasApiKey(name) { const value = accounts.get(name) ?? ''; await maybeHold('read', name); return value !== ''; },
    isKeychainAvailable: async () => true,
  };
  const env = { ...opts.env };
  const store = createKeyStore({
    config: { get: (k) => structuredClone(values[k]), set: (k, v) => { values[k] = structuredClone(v); } },
    secure: () => backend,
    env: () => env,
    envNames: () => ['ACME_API_KEY'],
    effectiveOrigin: () => opts.origin ?? ADOPT,
    adoptionOrigin: () => ADOPT,
    kind: () => 'standard',
  });
  const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const holdNext = (kind: Kind, name: string, n = 1): void => { rules.push({ kind, name, left: n }); };
  const heldOf = (kind: Kind, name: string) => held.filter((h) => h.kind === kind && h.name === name);
  const release = async (entries: Array<{ release: () => void }>): Promise<void> => {
    for (const entry of entries) {
      const at = held.indexOf(entry as (typeof held)[number]);
      if (at >= 0) held.splice(at, 1);
      entry.release();
    }
    await flush();
  };
  const releaseAll = async (): Promise<void> => {
    rules.length = 0;
    for (let i = 0; i < 40 && held.length > 0; i++) await release([...held]);
  };
  /** Waits a BOUNDED time (at most 20 flushes); the caller asserts `settled`, so a call that hangs fails by that assertion, never by the test's timeout. */
  const within = async <T>(promise: Promise<T>): Promise<{ settled: boolean; value?: T; error?: string }> => {
    const state: { settled: boolean; value?: T; error?: string } = { settled: false };
    promise.then((value) => { state.settled = true; state.value = value; }, (e: Error) => { state.settled = true; state.error = e.message; });
    for (let i = 0; i < 20 && !state.settled; i++) await flush();
    return state;
  };
  const index = (): string[] => values.configuredProviders as string[];
  return { store, backend, values, accounts, failNames, stuck, writes, env, flush, holdNext, heldOf, release, releaseAll, within, index };
}

describe('case 6: a backend write that fails', () => {
  it('the generation and the epoch are bumped anyway: a read that started before lands after and is dropped; the cache keeps the key; the next read works', async () => {
    const w = world();
    await w.store.set(OLD, ID, ADOPT);
    w.holdNext('read', slot(ADOPT));
    const loading = w.store.load(ID, ADOPT);
    await w.flush();
    w.failNames.add(slot(ADOPT));
    await expect(w.store.set(NEW, ID, ADOPT)).rejects.toThrow('keychain refuses');
    expect(w.store.get(ID, ADOPT)).toBe(NEW); // never "restored": the session still has the key
    await w.release(w.heldOf('read', slot(ADOPT)));
    await loading;
    expect(w.store.get(ID, ADOPT)).toBe(NEW);
    // the next read, started after the failed write, writes the cache (nothing starves it)
    expect(await w.store.load(ID, ADOPT)).toBe(OLD);
    expect(w.store.get(ID, ADOPT)).toBe(OLD);
  });

  it('the load\'s generation is taken BEFORE its adoption: a set that fails while that adoption reads does not let the stale slot value in afterwards', async () => {
    const w = world();
    w.accounts.set(ID, K3X); // a 3.x record waiting for adoption
    w.accounts.set(slot(ADOPT), OLD); // and a key at the slot that no index lists (another program stored it)
    w.holdNext('read', ID);
    const loading = w.store.load(ID, ADOPT);
    await w.flush();
    expect(w.heldOf('read', ID)).toHaveLength(1);
    w.failNames.add(slot(ADOPT));
    const setting = await w.within(w.store.set(NEW, ID, ADOPT));
    expect(setting.settled).toBe(true); // set never waits for an adoption still on its 3.x read
    expect(setting.error).toBe('keychain refuses');
    await w.release(w.heldOf('read', ID));
    expect(await loading).toBe(OLD);
    expect(w.store.get(ID, ADOPT)).toBe(NEW);
    expect(w.writes).toEqual([]); // and the adoption wrote nothing (a set started meanwhile)
  });

  it('the epoch is bumped at the END too: an adoption that started while a set was in flight, and checks after that set failed, writes nothing', async () => {
    const w = world();
    w.accounts.set(ID, K3X);
    w.holdNext('write', slot(USE));
    w.failNames.add(slot(USE));
    const setting = w.store.set(NEW, ID, USE).then(() => 'stored', (e: Error) => e.message);
    await w.flush();
    w.holdNext('read', ID);
    const loading = w.store.load(ID, ADOPT);
    await w.flush();
    expect(w.heldOf('read', ID)).toHaveLength(1);
    await w.release(w.heldOf('write', slot(USE)));
    expect(await setting).toBe('keychain refuses');
    await w.release(w.heldOf('read', ID));
    await loading;
    expect(w.writes).toEqual([]);
    expect(w.index()).toEqual([]);
  });

  it('the writer count goes back to 0 after a failure: a later adoption is not blocked for ever', async () => {
    const w = world();
    w.accounts.set(ID, K3X);
    w.failNames.add(slot(ADOPT));
    await expect(w.store.set(NEW, ID, ADOPT)).rejects.toThrow('keychain refuses');
    w.failNames.clear();
    await w.store.load(ID, USE);
    expect(w.accounts.get(slot(ADOPT))).toBe(K3X);
    expect(w.index()).toEqual([slot(ADOPT)]);
  });
});

describe('loadAll reads under the read rule too (readSlots)', () => {
  it('its read of an indexed slot is held while set stores a NEW key there: dropped, the cache keeps the NEW key', async () => {
    const w = world();
    w.values.configuredProviders = [slot(ADOPT)];
    w.accounts.set(slot(ADOPT), OLD);
    w.holdNext('read', slot(ADOPT));
    const loading = w.store.loadAll();
    await w.flush();
    expect(w.heldOf('read', slot(ADOPT))).toHaveLength(1);
    await w.store.set(NEW, ID, ADOPT);
    await w.release(w.heldOf('read', slot(ADOPT)));
    await loading;
    expect(w.store.get(ID, ADOPT)).toBe(NEW);
  });
});

describe('the writes in flight are COUNTS, not flags (re-critic 2 N1)', () => {
  it('two sets of one slot overlap; the first lands; a read in between lands while the second is still in flight: dropped', async () => {
    const w = world();
    await w.store.set(OLD, ID, ADOPT);
    w.holdNext('write', slot(ADOPT), 2);
    const first = w.store.set('sk-FAKE-first-0123456789', ID, ADOPT);
    const second = w.store.set('sk-FAKE-second-0123456789', ID, ADOPT);
    await w.flush();
    expect(w.heldOf('write', slot(ADOPT))).toHaveLength(2);
    await w.release(w.heldOf('write', slot(ADOPT)).slice(0, 1));
    await first;
    expect(await w.store.load(ID, ADOPT)).toBe('sk-FAKE-first-0123456789'); // what the keychain holds now
    expect(w.store.get(ID, ADOPT)).toBe('sk-FAKE-second-0123456789'); // the second write is still in flight
    await w.releaseAll();
    await second;
    expect(w.store.get(ID, ADOPT)).toBe('sk-FAKE-second-0123456789');
    expect(w.accounts.get(slot(ADOPT))).toBe('sk-FAKE-second-0123456789');
  });

  it('two writers of one id overlap; the first ends (failing); an adoption that starts then still sees one writer in flight and writes nothing', async () => {
    const w = world();
    w.accounts.set(ID, K3X);
    w.holdNext('write', slot(USE));
    w.holdNext('write', slot(OTHER));
    w.failNames.add(slot(USE));
    const first = w.store.set('sk-FAKE-first-0123456789', ID, USE).then(() => 'stored', (e: Error) => e.message);
    const second = w.store.set('sk-FAKE-second-0123456789', ID, OTHER);
    await w.flush();
    await w.release(w.heldOf('write', slot(USE)));
    expect(await first).toBe('keychain refuses');
    await w.store.load(ID, ADOPT);
    await w.flush();
    expect(w.writes.filter((x) => x.name === slot(ADOPT))).toEqual([]);
    expect(w.accounts.has(slot(ADOPT))).toBe(false);
    await w.releaseAll();
    await second;
    expect(w.index()).toEqual([slot(OTHER)]);
  });
});

describe('3.5d: overlapping requests settle in request order without queuing their writes', () => {
  it('second set finishes first; a third set lands during the repair; its key wins everywhere', async () => {
    const w = world();
    const s = slot(USE);
    w.holdNext('write', s, 2);
    const first = w.store.set(OLD, ID, USE);
    const second = w.store.set(NEW, ID, USE);
    await w.flush();
    expect(w.heldOf('write', s)).toHaveLength(2);
    await w.release(w.heldOf('write', s).slice(1));
    expect(await w.within(second)).toEqual({ settled: true, value: undefined });
    w.holdNext('write', s);
    await w.release(w.heldOf('write', s));
    expect(w.heldOf('write', s)).toHaveLength(1); // replay of NEW, after OLD landed late
    await w.store.set('third', ID, USE);
    await w.releaseAll();
    await first;
    expect(w.accounts.get(s)).toBe('third');
    expect(w.store.get(ID, USE)).toBe('third');
    expect(w.index()).toEqual([s]);
    expect(w.store.slotRead(s)).toBe(true);
  });

  it('completion order alone cannot pick the durable value: the newer write lands first but acknowledges last', async () => {
    const w = world();
    const write = w.backend.setApiKey;
    let resume!: () => void;
    const ack = new Promise<void>((resolve) => { resume = resolve; });
    w.backend.setApiKey = async (name, key) => { await write(name, key); if (key === NEW) await ack; };
    w.holdNext('write', slot(OTHER));
    const first = w.store.set(OLD, ID, OTHER);
    const second = w.store.set(NEW, ID, OTHER);
    try {
      await w.flush();
      expect(w.accounts.get(slot(OTHER))).toBe(NEW);
      await w.releaseAll();
      expect(await w.within(first)).toEqual({ settled: true, value: undefined });
      expect(w.accounts.get(slot(OTHER))).toBe(OLD);
    } finally { resume(); }
    await second;
    expect(w.accounts.get(slot(OTHER))).toBe(NEW);
    expect(w.index()).toEqual([slot(OTHER)]);
    expect(w.store.get(ID, OTHER)).toBe(NEW);
    expect(w.store.slotRead(slot(OTHER))).toBe(true);
  });

  it('a held marker lookup discovers the target after a later login; logout does not delete that login', async () => {
    const w = world();
    const marker = `${ID}@adopted`;
    w.accounts.set(marker, slot(OTHER));
    w.accounts.set(slot(OTHER), OLD);
    w.holdNext('read', marker);
    const clearing = w.store.clear(ID);
    await w.flush();
    expect(w.heldOf('read', marker)).toHaveLength(1);
    await w.store.set(NEW, ID, OTHER);
    await w.releaseAll();
    expect(await clearing).toBe(true);
    expect([...w.accounts]).toEqual([[slot(OTHER), NEW]]);
    expect(w.index()).toEqual([slot(OTHER)]);
    expect(w.store.get(ID, OTHER)).toBe(NEW);
    expect(w.store.slotRead(slot(OTHER))).toBe(true);
  });

  it('a held clear finishes last, restores the later set only at its slot, and still clears legacy records', async () => {
    const w = world();
    await w.store.set(OLD, ID, OTHER);
    await w.store.set(OLD, ID, USE);
    w.accounts.set(ID, K3X);
    w.accounts.set(`${ID}@adopted`, slot(OTHER));
    w.holdNext('delete', slot(OTHER));
    const clearing = w.store.clear(ID);
    await w.flush();
    expect(w.heldOf('delete', slot(OTHER))).toHaveLength(1);
    await w.store.set(NEW, ID, OTHER);
    expect(await w.within(w.store.set(NEW, 'elsewhere', USE))).toEqual({ settled: true, value: undefined });
    expect(await w.within(w.store.clear('elsewhere'))).toEqual({ settled: true, value: true });
    await w.releaseAll();
    expect(await clearing).toBe(true);
    expect([...w.accounts]).toEqual([[slot(OTHER), NEW]]);
    expect(w.index()).toEqual([slot(OTHER)]);
    expect(w.store.get(ID, OTHER)).toBe(NEW);
    expect(w.store.slotRead(slot(OTHER))).toBe(true);
    expect(w.store.slotRead(slot(USE))).toBe(false);
  });

  it('a late write that cannot undo itself reports the partial logout and keeps the slot discoverable for retry', async () => {
    const w = world();
    const s = slot(OTHER); // not today's address
    w.holdNext('write', s);
    const setting = w.store.set(OLD, ID, OTHER);
    await w.flush();
    expect(await w.within(w.store.clear(ID))).toEqual({ settled: true, value: true });
    w.stuck.add(s);
    const failed = expect(setting).rejects.toThrow('Retry logout');
    await w.releaseAll();
    await failed;
    expect(w.accounts.get(s)).toBe(OLD);
    expect(w.index()).toEqual([s]);
    expect(w.store.get(ID, OTHER)).toBe('');
    expect(w.store.slotRead(s)).toBe(false);
    w.stuck.clear();
    expect(await w.store.clear(ID)).toBe(true);
    expect(w.accounts.has(s)).toBe(false);
    expect(w.index()).toEqual([]);
  });

  it('a failed restoration makes the old clear partial; a new login can retry', async () => {
    const w = world();
    const s = slot(ADOPT);
    await w.store.set(OLD, ID, ADOPT);
    w.holdNext('delete', s);
    const clearing = w.store.clear(ID);
    await w.flush();
    await w.store.set(NEW, ID, ADOPT);
    w.failNames.add(s);
    await w.releaseAll();
    expect(await clearing).toBe(false);
    expect(w.accounts.has(s)).toBe(false);
    expect(w.store.get(ID, ADOPT)).toBe(NEW);
    expect(w.store.slotRead(s)).toBe(true);
    w.failNames.clear();
    await w.store.set(NEW, ID, ADOPT);
    expect(w.accounts.get(s)).toBe(NEW);
  });

  it('a failed login after logout does not authorize an older set to resurrect a durable key', async () => {
    const w = world();
    const s = slot(OTHER);
    w.holdNext('write', s);
    const stale = w.store.set(OLD, ID, OTHER);
    await w.flush();
    expect(await w.store.clear(ID)).toBe(true);
    w.failNames.add(s);
    await expect(w.store.set(NEW, ID, OTHER)).rejects.toThrow('keychain refuses');
    w.failNames.clear();
    await w.releaseAll();
    await stale;
    expect(w.accounts.has(s)).toBe(false);
    expect(w.index()).toEqual([]);
    expect(w.store.get(ID, OTHER)).toBe(NEW); // failed set remains usable for the session only
    expect(w.store.slotRead(s)).toBe(true);
  });

  it('failed strict verification is partial; the marker and the indexed slot remain retryable', async () => {
    const w = world();
    const s = slot(OTHER);
    await w.store.set(OLD, ID, OTHER);
    w.accounts.set(`${ID}@adopted`, s);
    w.stuck.add(s);
    w.backend.hasApiKeyStrict = async (name) => {
      if (name === s) throw new Error('probe refused');
      return w.backend.hasApiKey(name);
    };
    expect(await w.store.clear(ID)).toBe(false);
    expect(w.index()).toEqual([s]);
    expect(w.accounts.get(`${ID}@adopted`)).toBe(s);
    delete w.backend.hasApiKeyStrict;
    w.stuck.clear();
    expect(await w.store.clear(ID)).toBe(true);
    expect(w.accounts.size).toBe(0);
  });
});

describe('the heal branch of adopt() has the same check right before its addSlot', () => {
  it('a /logout while the heal\'s check of the marked slot is held: the marked slot does not come back into the index', async () => {
    const w = world({ origin: USE });
    const EARLIER = slot(OTHER);
    w.accounts.set(ID, K3X);
    w.accounts.set(`${ID}@adopted`, EARLIER);
    w.accounts.set(EARLIER, 'sk-FAKE-earlier-0123456789');
    w.holdNext('read', EARLIER); // the heal's hasApiKey(earlier)
    const loading = w.store.load(ID, USE);
    await w.flush();
    expect(w.heldOf('read', EARLIER)).toHaveLength(1);
    const cleared = await w.within(w.store.clear(ID));
    expect(cleared.settled).toBe(true);
    expect(cleared.value).toBe(true);
    await w.release(w.heldOf('read', EARLIER));
    await loading;
    expect(w.index()).toEqual([]);
    expect(w.store.get(ID, OTHER)).toBe('');
    // The lost-index slot was named by its marker. Logout followed it without waiting for the held heal.
    expect(w.accounts.has(EARLIER)).toBe(false);
    expect(w.accounts.has(`${ID}@adopted`)).toBe(false);
    expect(w.store.slotRead(EARLIER)).toBe(false);
  });
});

describe('logout with no index', () => {
  it.each(['other-id@https://valid.test', 'telegram', 'acme@https://not-canonical.test/path'])('does not follow an unsafe marker: %s', async (value) => {
    const w = world();
    w.accounts.set(value, OLD);
    w.accounts.set(`${ID}@adopted`, value);
    expect(await w.store.clear(ID)).toBe(true);
    expect([...w.accounts]).toEqual([[value, OLD]]);
  });

  it('does not discard the only pointer if the marker read fails; retry can find the slot', async () => {
    const w = world();
    const marker = `${ID}@adopted`;
    w.accounts.set(marker, slot(OTHER));
    w.accounts.set(slot(OTHER), OLD);
    const read = w.backend.getApiKey;
    w.backend.getApiKey = (name) => name === marker ? Promise.reject(new Error('locked')) : read(name);
    expect(await w.store.clear(ID)).toBe(false);
    expect(w.accounts.get(marker)).toBe(slot(OTHER));
    w.backend.getApiKey = read;
    expect(await w.store.clear(ID)).toBe(true);
    expect(w.accounts.size).toBe(0);
  });
});

describe('G2: the read set marks a slot only when the cache now reflects it', () => {
  it('loadAll marks every indexed slot whose key it put into the cache; an indexed slot with nothing stored stays unread', async () => {
    const w = world();
    w.values.configuredProviders = [slot(ADOPT), slot(OTHER)];
    w.accounts.set(slot(ADOPT), OLD);
    await w.store.loadAll();
    expect(w.store.slotRead(slot(ADOPT))).toBe(true);
    expect(w.store.slotRead(slot(OTHER))).toBe(false);
    expect(w.store.unreadIndexedSlots()).toEqual([slot(OTHER)]);
  });

  it('load marks the slot it read; a load that an approved variable answers before the slot is read does not', async () => {
    const w = world({ env: { ACME_API_KEY: 'sk-FAKE-env-0123456789' } });
    w.values.configuredProviders = [slot(ADOPT)];
    w.accounts.set(slot(ADOPT), OLD);
    w.store.approveForSession({ id: ID, origin: ADOPT, variable: 'ACME_API_KEY' });
    expect(await w.store.load(ID, ADOPT)).toBe('sk-FAKE-env-0123456789');
    expect(w.store.slotRead(slot(ADOPT))).toBe(false);
    delete w.env.ACME_API_KEY;
    expect(await w.store.load(ID, ADOPT)).toBe(OLD);
    expect(w.store.slotRead(slot(ADOPT))).toBe(true);
  });

  it('loadStored does not mark (it leaves the cache alone)', async () => {
    const w = world();
    w.values.configuredProviders = [slot(ADOPT)];
    w.accounts.set(slot(ADOPT), OLD);
    expect(await w.store.loadStored(ID, ADOPT)).toBe(OLD);
    expect(w.store.slotRead(slot(ADOPT))).toBe(false);
    expect(w.store.get(ID, ADOPT)).toBe('');
  });

  it('set marks its slot', async () => {
    const w = world();
    await w.store.set(NEW, ID, ADOPT);
    expect(w.store.slotRead(slot(ADOPT))).toBe(true);
    expect(w.store.unreadIndexedSlots()).toEqual([]);
  });

  it('the bind of adopt() marks the slot it bound; the heal branch (index only, no cache) does not', async () => {
    const bound = world({ origin: USE });
    bound.accounts.set(ID, K3X);
    await bound.store.load(ID, USE);
    expect(bound.index()).toEqual([slot(ADOPT)]);
    expect(bound.store.slotRead(slot(ADOPT))).toBe(true);
    const healed = world({ origin: USE });
    healed.accounts.set(ID, K3X);
    healed.accounts.set(`${ID}@adopted`, slot(OTHER));
    healed.accounts.set(slot(OTHER), 'sk-FAKE-earlier-0123456789');
    await healed.store.load(ID, USE);
    expect(healed.index()).toEqual([slot(OTHER)]);
    expect(healed.store.slotRead(slot(OTHER))).toBe(false);
    expect(healed.store.unreadIndexedSlots()).toEqual([slot(OTHER)]);
  });

  it('moveSlot marks its target and unmarks its source', async () => {
    const w = world();
    await w.store.set(OLD, ID, ADOPT);
    expect(await w.store.moveSlot(ID, ADOPT, OTHER)).toEqual({ status: 'moved' });
    expect(w.store.slotRead(slot(OTHER))).toBe(true);
    expect(w.store.slotRead(slot(ADOPT))).toBe(false);
  });

  it('clear unmarks the slots it removed; a clear that fails for one slot keeps that slot marked (and in the index and the cache)', async () => {
    const w = world();
    await w.store.set(OLD, ID, ADOPT);
    await w.store.set(NEW, ID, OTHER);
    w.stuck.add(slot(OTHER));
    expect(await w.store.clear(ID)).toBe(false);
    expect(w.store.slotRead(slot(ADOPT))).toBe(false);
    expect(w.store.slotRead(slot(OTHER))).toBe(true);
    expect(w.store.get(ID, OTHER)).toBe(NEW);
    expect(w.index()).toEqual([slot(OTHER)]);
    w.stuck.clear();
    expect(await w.store.clear(ID)).toBe(true);
    expect(w.store.slotRead(slot(OTHER))).toBe(false);
  });
});
