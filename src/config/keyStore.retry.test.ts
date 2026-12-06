/**
 * A clear that cannot finish keeps every slot it found discoverable for a retry, and it follows the adoption marker in both stores. The REAL key store over the
 * REAL SmartStorage and the real (per-worker, throw-away) configuration; only the native keyring is a fake, the one of keyStore.cache.test.ts (a delete of an
 * account in `kr.stuck` answers but removes nothing). Keys are invented values.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
import { config } from './index';

const ID = 'acme';
const A_ORIGIN = 'https://a.example.test';
const B_ORIGIN = 'https://b.example.test';
const TODAY = 'https://today.example.test';
const KA = 'sk-FAKE-a-0123456789';
const KB = 'sk-FAKE-b-0123456789';
const slot = (origin: string): string => `${ID}@${origin}`;
const acct = (name: string): string => `api-key-${name}`;
const inKeychain = (name: string): string | undefined => kr.store.get(`codeep::${acct(name)}`);
const putKeychain = (name: string, value: string): void => { kr.store.set(`codeep::${acct(name)}`, value); };
const cfg = config as unknown as KeyConfig;
const index = (): string[] => (cfg.get('configuredProviders') as string[] | undefined) ?? [];

async function world(today: string): Promise<KeyStore> {
  const storage = createSecureStorage(config);
  await storage.isKeychainAvailable?.();
  return createKeyStore({
    config: cfg,
    secure: () => storage,
    env: () => ({}),
    envNames: () => [],
    effectiveOrigin: (id) => (id === ID ? today : null),
    adoptionOrigin: (id) => (id === ID ? today : null),
    kind: () => 'standard',
  });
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

describe('a failed clear keeps a slot found only through its plaintext twin listed for a retry', () => {
  it('A indexed and deletable, B unindexed with native item plus plaintext twin, native delete of B silently fails', async () => {
    const store = await world(TODAY);
    putKeychain(slot(A_ORIGIN), KA);
    cfg.set('configuredProviders', [slot(A_ORIGIN)]);
    putKeychain(slot(B_ORIGIN), KB);
    cfg.set('apiKeys', { [slot(B_ORIGIN)]: KB });
    kr.stuck.add(acct(slot(B_ORIGIN)));
    const ok = await store.clear(ID);
    expect(ok).toBe(false);
    expect(inKeychain(slot(B_ORIGIN))).toBe(KB);
    expect(Object.keys(cfg.get('apiKeys') as object)).not.toContain(slot(B_ORIGIN)); // the twin pointer is gone
    expect(index()).toContain(slot(B_ORIGIN)); // must stay discoverable for retry
  });
  it('A indexed and also stuck, B as above', async () => {
    const store = await world(TODAY);
    putKeychain(slot(A_ORIGIN), KA);
    cfg.set('configuredProviders', [slot(A_ORIGIN)]);
    putKeychain(slot(B_ORIGIN), KB);
    cfg.set('apiKeys', { [slot(B_ORIGIN)]: KB });
    kr.stuck.add(acct(slot(A_ORIGIN)));
    kr.stuck.add(acct(slot(B_ORIGIN)));
    expect(await store.clear(ID)).toBe(false);
    expect(index()).toContain(slot(B_ORIGIN));
  });
});

describe('clear follows the adoption marker in the plaintext map as well as in the keychain', () => {
  it('plaintext marker names A, native marker names B: both slots are cleared', async () => {
    const store = await world(TODAY);
    const marker = `${ID}@adopted`;
    putKeychain(slot(A_ORIGIN), KA); // native only, not indexed, no twin
    putKeychain(slot(B_ORIGIN), KB);
    putKeychain(marker, slot(B_ORIGIN));
    cfg.set('apiKeys', { [marker]: slot(A_ORIGIN) });
    await store.clear(ID);
    expect(inKeychain(slot(B_ORIGIN))).toBeUndefined();
    expect(inKeychain(slot(A_ORIGIN))).toBeUndefined();
  });
});
