/**
 * Step 3.5c4c0 G1, SPEC "Dokaz (3.5c4c0)" case 5b (skeptic S1 c): the keychain REFUSES the write of the adoption account, so SmartStorage (utils/keychain.ts) turns the
 * keychain off for the process and keeps the key in the plaintext map instead; adopt() then takes that copy out again (a key that lived in the keychain is never copied
 * into the file by a background adoption, review C-2 of 3.4). A /login `set` of the same slot that comes in between the plaintext write and that restore must keep its
 * key: the plaintext map holds set's value afterwards. The REAL key store over the REAL SmartStorage; the native keyring is a fake whose write of one account throws.
 * The window is held by a thin wrapper around the storage: adopt's own write of the 3.x key answers only when the test releases it, AFTER SmartStorage wrote the map.
 * Its own file: the flip of SmartStorage sticks for the process. Every wait is bounded; the held answer is released in finally. Keys are invented values.
 */
import { describe, expect, it, vi } from 'vitest';

const kr = vi.hoisted(() => ({ store: new Map<string, string>(), refuse: '' }));
vi.mock('@napi-rs/keyring', () => {
  const key = (service: string, account: string): string => `${service}::${account}`;
  class AsyncEntry {
    constructor(private service: string, private account: string) {}
    async getPassword() { return kr.store.get(key(this.service, this.account)) ?? null; }
    async setPassword(value: string) {
      if (this.account === kr.refuse) throw new Error('injected keychain refusal');
      kr.store.set(key(this.service, this.account), value);
    }
    async deletePassword() { return kr.store.delete(key(this.service, this.account)); }
    async deleteCredential() { return kr.store.delete(key(this.service, this.account)); }
  }
  return { AsyncEntry, Entry: AsyncEntry };
});

import { createKeyStore } from './keyStore';
import type { KeyBackend, KeyConfig } from './keyStore';
import { createSecureStorage } from '../utils/keychain';
import { config } from './index';

const ID = 'acme';
const ADOPT = 'https://adopt.example.test';
const SLOT = `${ID}@${ADOPT}`;
const K3X = 'sk-FAKE-3x-record-0123456789';
const NEW = 'sk-FAKE-new-0123456789';
const cfg = config as unknown as KeyConfig;
const map = (): Record<string, unknown> => (cfg.get('apiKeys') as Record<string, unknown> | undefined) ?? {};
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };
function track(promise: Promise<unknown>): { settled: boolean } {
  const state = { settled: false };
  promise.then(() => { state.settled = true; }, () => { state.settled = true; });
  return state;
}

/** One run of the scenario. `holdSetWrite`: set's own write is held too, BEFORE it reaches the storage, so the test can look at the cache between the end of the
 *  adoption's write phase and set's write (the restore branch's cache write follows the read rule). Each run makes its own SmartStorage (the flip is per instance). */
async function scenario(holdSetWrite: boolean): Promise<void> {
  // (one block, kept at the indentation of the test it was)
  {
    for (const k of ['configuredProviders', 'configuredProviderIds', 'providerApiKeys']) cfg.set(k, []);
    cfg.set('apiKeys', {});
    kr.store.clear();
    const storage = createSecureStorage(config);
    expect(await storage.isKeychainAvailable?.()).toBe(true); // probed now, while the keychain still works
    const paused: Array<() => void> = [];
    const pause = { armed: true };
    const setHeld: Array<() => void> = [];
    const backend: KeyBackend = {
      getApiKey: (name) => storage.getApiKey(name),
      deleteApiKey: (name) => storage.deleteApiKey(name),
      hasApiKey: (name) => storage.hasApiKey(name),
      isKeychainAvailable: () => (storage.isKeychainAvailable ? storage.isKeychainAvailable() : Promise.resolve(true)),
      async setApiKey(name, key) {
        if (holdSetWrite && name === SLOT && key === NEW) await new Promise<void>((resolve) => { setHeld.push(resolve); });
        await storage.setApiKey(name, key);
        if (pause.armed && name === SLOT && key === K3X) { // the adoption's own write: SmartStorage has written the map; hold the answer
          pause.armed = false;
          await new Promise<void>((resolve) => { paused.push(resolve); });
        }
      },
    };
    const store = createKeyStore({
      config: cfg, secure: () => backend, env: () => ({}), envNames: () => [], effectiveOrigin: () => ADOPT, adoptionOrigin: () => ADOPT, kind: () => 'standard',
    });
    kr.store.set(`codeep::api-key-${ID}`, K3X); // the 3.x record lives in the KEYCHAIN
    kr.refuse = `api-key-${SLOT}`;
    try {
      const loading = store.load(ID, ADOPT);
      for (let i = 0; i < 20 && paused.length === 0; i++) await flush();
      expect(paused).toHaveLength(1);
      expect(map()[SLOT]).toBe(K3X); // the fallback write landed; the restore has not run yet
      const setting = store.set(NEW, ID, ADOPT);
      const state = track(setting);
      await flush();
      expect(state.settled).toBe(false); // it waits for the adoption's write phase
      paused.splice(0).forEach((resume) => resume());
      await loading;
      if (holdSetWrite) {
        for (let i = 0; i < 20 && setHeld.length === 0; i++) await flush();
        expect(setHeld).toHaveLength(1);
        expect(Object.values(map())).not.toContain(K3X); // the restore ran
        expect(store.get(ID, ADOPT)).toBe(NEW); // and its cache write did not put the 3.x key over set's
        setHeld.splice(0).forEach((resume) => resume());
      }
      await setting;
      expect(map()[SLOT]).toBe(NEW);
      expect(Object.values(map())).not.toContain(K3X);
      expect(store.get(ID, ADOPT)).toBe(NEW);
      expect(kr.store.get(`codeep::api-key-${ID}`)).toBe(K3X);
      expect(kr.store.has(`codeep::api-key-${SLOT}`)).toBe(false);
    } finally {
      paused.splice(0).forEach((resume) => resume());
      setHeld.splice(0).forEach((resume) => resume());
      kr.refuse = '';
      await flush();
    }
  }
}

describe('case 5b: setPassword refused for the adoption account, plaintext fallback, a set between the fallback write and the restore', () => {
  it('the plaintext map holds set\'s value afterwards; the 3.x key copy is gone from it; the 3.x record stays in the keychain', async () => {
    await scenario(false);
  });

  it('between the end of the adoption\'s write phase and set\'s own write, the cache holds set\'s key (the restore branch caches only under the read rule)', async () => {
    await scenario(true);
  });
});
