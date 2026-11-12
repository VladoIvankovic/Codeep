/**
 * `moveSlot` (step 3.5b2 V3, O8, O12): moving the ONE stored key of a provider from one origin to another, copy first, read back, then delete only that record. With a configuration
 * of its own and a backend that behaves like utils/keychain.ts's SmartStorage (a keychain and the plaintext map of the configuration: a read takes the keychain first, a delete
 * removes both), in which ANY call can be made to fail. After every failure the key is at one place at least, never lost; the source is untouched unless the copy was verified.
 * The keys here are invented values.
 */
import { describe, expect, it } from 'vitest';
import { createKeyStore } from './keyStore';
import type { KeyBackend, MoveSlotResult } from './keyStore';
import type { ConfigStoreKind } from './configStore';

const ID = 'acme';
const OLD = 'https://old.example';
const NEW = 'https://new.example';
const THIRD = 'https://third.example';
const KEY = 'sk-FAKE-moveSlot-0123456789';
const slot = (origin: string): string => `${ID}@${origin}`;

type Call = 'getApiKey' | 'setApiKey' | 'deleteApiKey' | 'hasApiKey';

function world(opts: { values?: Record<string, unknown>; kind?: ConfigStoreKind; adoptionOrigin?: string | null } = {}) {
  const values: Record<string, unknown> = { configuredProviders: [], configuredProviderIds: [], approvedEnvKeys: [], apiKeys: {}, providerApiKeys: [], apiKey: '', keysSecured: false, ...opts.values };
  const keychain = new Map<string, string>();
  const calls: Array<{ call: Call; name: string }> = [];
  const fault = { call: null as Call | null, nth: 0, name: null as string | null };
  const counts: Record<string, number> = {};
  const stuck = new Set<string>(); // a delete of these does not take
  const wrongReadBack = new Set<string>(); // a read of these returns other bytes
  const map = (): Record<string, string> => values.apiKeys as Record<string, string>;
  const hit = (call: Call, name: string): void => {
    calls.push({ call, name });
    counts[call] = (counts[call] ?? 0) + 1;
    if (fault.call === call && counts[call] === fault.nth && (fault.name === null || fault.name === name)) throw new Error(`injected ${call}`);
  };
  const backend: KeyBackend = {
    async getApiKey(name) {
      hit('getApiKey', name);
      if (wrongReadBack.has(name)) return 'something-else';
      return keychain.get(name) ?? (Object.prototype.hasOwnProperty.call(map(), name) ? map()[name] : null) ?? null;
    },
    async setApiKey(name, key) { hit('setApiKey', name); keychain.set(name, key); },
    async deleteApiKey(name) {
      hit('deleteApiKey', name);
      if (stuck.has(name)) return;
      keychain.delete(name);
      if (Object.prototype.hasOwnProperty.call(map(), name)) { const next = { ...map() }; delete next[name]; values.apiKeys = next; }
    },
    async hasApiKey(name) {
      hit('hasApiKey', name);
      return (keychain.get(name) ?? '') !== '' || (Object.prototype.hasOwnProperty.call(map(), name) && map()[name] !== '');
    },
    isKeychainAvailable: async () => true,
  };
  const store = createKeyStore({
    config: { get: (k) => structuredClone(values[k]), set: (k, v) => { values[k] = structuredClone(v); } },
    secure: () => backend,
    env: () => ({}),
    envNames: () => ['ACME_API_KEY'],
    effectiveOrigin: () => NEW,
    adoptionOrigin: () => (opts.adoptionOrigin === undefined ? OLD : opts.adoptionOrigin),
    kind: () => opts.kind ?? 'standard',
  });
  const index = (): string[] => values.configuredProviders as string[];
  return { store, values, keychain, calls, fault, counts, stuck, wrongReadBack, index };
}

/** A world with the key stored (keychain) and indexed for the OLD origin, and loaded into the cache. */
async function withKeyAtOld(opts: Parameters<typeof world>[0] = {}) {
  const w = world(opts);
  await w.store.set(KEY, ID, OLD);
  w.calls.length = 0;
  for (const k of Object.keys(w.counts)) delete w.counts[k];
  return w;
}

describe('moveSlot: copy, read back, delete the one source record', () => {
  it('moves the key: stored and indexed for the new origin, gone from the old one, and the cache says so', async () => {
    const w = await withKeyAtOld();
    expect(w.store.get(ID, OLD)).toBe(KEY);
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'moved' });
    expect(w.keychain.get(slot(NEW))).toBe(KEY);
    expect(w.keychain.has(slot(OLD))).toBe(false);
    expect(w.index()).toEqual([slot(NEW)]);
    // the cache (getApiKey reads only the cache): the key answers for the new origin at once, and no longer for the old one
    expect(w.store.get(ID, NEW)).toBe(KEY);
    expect(w.store.get(ID, OLD)).toBe('');
    expect(w.store.slotOrigins(ID)).toEqual([NEW]);
  });

  it('the order of the calls: read the source, look at the target, write it, READ IT BACK, and only then delete the source', async () => {
    const w = await withKeyAtOld();
    await w.store.moveSlot(ID, OLD, NEW);
    const relevant = w.calls.filter((c) => c.name === slot(OLD) || c.name === slot(NEW)).map((c) => `${c.call} ${c.name === slot(OLD) ? 'from' : 'to'}`);
    expect(relevant).toEqual(['getApiKey from', 'hasApiKey to', 'setApiKey to', 'getApiKey to', 'deleteApiKey from', 'hasApiKey from']);
  });

  it('a target that already holds a key: nothing is touched (the other key is not overwritten)', async () => {
    const w = await withKeyAtOld();
    await w.store.set('sk-FAKE-other-key-at-new-000', ID, NEW);
    w.calls.length = 0;
    const before = JSON.stringify([...w.keychain]);
    const index = [...w.index()];
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'destination-taken' });
    expect(JSON.stringify([...w.keychain])).toBe(before);
    expect(w.index()).toEqual(index);
    expect(w.calls.some((c) => c.call === 'setApiKey' || c.call === 'deleteApiKey')).toBe(false);
  });

  it('nothing stored at the source: no-key, nothing written', async () => {
    const w = world();
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'no-key' });
    expect(w.keychain.size).toBe(0);
    expect(w.index()).toEqual([]);
  });

  it('not a move: the same slot, an address that is no origin, an id that cannot have a slot', async () => {
    const w = await withKeyAtOld();
    for (const [id, from, to] of [[ID, OLD, OLD], [ID, OLD, 'not a url'], [ID, `${OLD}/v1`, NEW], [ID, OLD, `${NEW}/`], ['a@b', OLD, NEW], ['', OLD, NEW]] as const) {
      expect(await w.store.moveSlot(id, from, to), `${id} ${from} ${to}`).toEqual({ status: 'invalid' });
    }
    expect(w.keychain.get(slot(OLD))).toBe(KEY);
    expect(w.calls.filter((c) => c.call !== 'getApiKey' && c.call !== 'hasApiKey')).toEqual([]);
  });

  it('only that ONE record goes (never clear(id)): a key at a third origin and the 3.x record stay', async () => {
    const w = await withKeyAtOld();
    await w.store.set('sk-FAKE-third-origin-key-00', ID, THIRD);
    w.keychain.set(ID, 'sk-FAKE-3x-record-key-0000'); // the 3.x keychain account api-key-<id>
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'moved' });
    expect(w.keychain.get(slot(THIRD))).toBe('sk-FAKE-third-origin-key-00');
    expect(w.keychain.get(ID)).toBe('sk-FAKE-3x-record-key-0000');
    expect(w.index().sort()).toEqual([slot(NEW), slot(THIRD)].sort());
    expect(w.store.get(ID, THIRD)).toBe('sk-FAKE-third-origin-key-00');
  });

  it('a source in the PLAINTEXT map (no keychain item): the plaintext copy of that name is removed, nothing else of the map', async () => {
    const w = world({ values: { configuredProviders: [slot(OLD)], apiKeys: { [slot(OLD)]: KEY, 'other@https://x.example': 'sk-FAKE-unrelated-000' } } });
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'moved' });
    expect(w.values.apiKeys).toEqual({ 'other@https://x.example': 'sk-FAKE-unrelated-000' });
    expect(w.keychain.get(slot(NEW))).toBe(KEY);
  });

  it('a read-back that does not give the key: the copy is taken out again, the key stays at the source, the index is unchanged', async () => {
    const w = await withKeyAtOld();
    w.wrongReadBack.add(slot(NEW));
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'not-written' });
    expect(w.keychain.get(slot(OLD))).toBe(KEY);
    expect(w.keychain.has(slot(NEW))).toBe(false);
    expect(w.index()).toEqual([slot(OLD)]);
    expect(w.store.get(ID, OLD)).toBe(KEY);
    expect(w.store.get(ID, NEW)).toBe('');
  });

  it('a delete of the source that does not take: both records stay and the result says so (never a lost key)', async () => {
    const w = await withKeyAtOld();
    w.stuck.add(slot(OLD));
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'source-kept' });
    expect(w.keychain.get(slot(OLD))).toBe(KEY);
    expect(w.keychain.get(slot(NEW))).toBe(KEY);
    expect(w.index().sort()).toEqual([slot(NEW), slot(OLD)].sort());
  });

  it('a throw-away (ephemeral) store: nothing is adopted there; a key that is bound moves like anywhere else', async () => {
    const w = world({ kind: 'ephemeral' });
    await w.store.set(KEY, ID, OLD);
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'moved' });
  });
});

describe('moveSlot with a failure at EVERY call of the backend: the key is never lost, the source is untouched unless the copy was verified', () => {
  const discovered = (async () => {
    const w = await withKeyAtOld();
    await w.store.moveSlot(ID, OLD, NEW);
    return { ...w.counts };
  })();

  it('discovery: a move makes these calls', async () => {
    const counts = await discovered;
    expect(Object.keys(counts).sort()).toEqual(['deleteApiKey', 'getApiKey', 'hasApiKey', 'setApiKey'].sort());
  });

  for (const call of ['getApiKey', 'setApiKey', 'deleteApiKey', 'hasApiKey'] as Call[]) {
    for (let nth = 1; nth <= 6; nth++) {
      it(`${call} #${nth} fails`, async () => {
        const counts = await discovered;
        if (nth > (counts[call] ?? 0)) return; // that call is not made that many times
        const w = await withKeyAtOld();
        w.fault.call = call;
        w.fault.nth = nth;
        const result: MoveSlotResult = await w.store.moveSlot(ID, OLD, NEW);
        const atOld = w.keychain.get(slot(OLD));
        const atNew = w.keychain.get(slot(NEW));
        // never lost
        expect(atOld === KEY || atNew === KEY, `${call} #${nth}: ${result.status}`).toBe(true);
        expect(JSON.stringify(result)).not.toContain(KEY);
        if (result.status === 'not-written' || result.status === 'no-key') {
          expect(atOld).toBe(KEY); // the source is untouched
          expect(atNew).toBeUndefined();
          expect(w.index()).toEqual([slot(OLD)]);
        } else if (result.status === 'source-kept') {
          // the copy was verified; the source could not be removed OR its removal could not be checked: it MAY still hold the key, and stays in the index
          expect(atNew).toBe(KEY);
          expect(w.index()).toContain(slot(OLD));
        } else {
          expect(result.status).toBe('moved');
          expect(atNew).toBe(KEY);
        }
      });
    }
  }
});

describe('a 3.x record: moveSlot adopts it first (O12), then moves it; the next start does not bring it back to the old address', () => {
  it('a 3.x keychain record of a provider with no slot: adopted at the address 3.x used (OLD), then moved to NEW; the 3.x record stays (until 4.1)', async () => {
    const w = world({ values: { configuredProviderIds: [ID] } });
    w.keychain.set(ID, KEY); // api-key-<id>, the 3.x account
    expect(w.store.slotOrigins(ID)).toEqual([]); // not adopted yet: no slot to see
    expect(await w.store.moveSlot(ID, OLD, NEW)).toEqual({ status: 'moved' });
    expect(w.keychain.get(slot(NEW))).toBe(KEY);
    expect(w.keychain.has(slot(OLD))).toBe(false);
    expect(w.keychain.get(ID)).toBe(KEY); // the 3.x record is never deleted by 4.0
    expect(w.store.slotOrigins(ID)).toEqual([NEW]);
    // the adoption marker points where the key is now
    expect(w.keychain.get(`${ID}@adopted`)).toBe(slot(NEW));
    // the next start: loadAll adopts nothing again (the provider has a slot), the key is not bound to OLD again
    await w.store.loadAll();
    expect(w.keychain.has(slot(OLD))).toBe(false);
    expect(w.store.slotOrigins(ID)).toEqual([NEW]);
    // and a lost index heals to the new slot (the marker), never back to OLD
    w.values.configuredProviders = [];
    await w.store.loadAll();
    expect(w.store.slotOrigins(ID)).toEqual([NEW]);
    expect(w.keychain.has(slot(OLD))).toBe(false);
  });

  it('a marker that names another slot is left alone', async () => {
    const w = await withKeyAtOld();
    w.keychain.set(`${ID}@adopted`, slot(THIRD));
    await w.store.moveSlot(ID, OLD, NEW);
    expect(w.keychain.get(`${ID}@adopted`)).toBe(slot(THIRD));
  });
});
