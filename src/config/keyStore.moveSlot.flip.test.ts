/**
 * Moving a stored key when the keychain refuses the WRITE of the copy (step 3.5b2 review C-2). SmartStorage does not throw then: it turns the keychain off for the process and keeps
 * the copy in the plaintext map, after which its delete and its check see the map only, so the keychain record of the old address could neither be removed nor be seen ("Moved",
 * the old record left behind and unindexed, and a later /logout would not find it). Now the copy is taken out again: not-written (exit 1), the key stays a KEYCHAIN record at the
 * old address, indexed, so a later logout removes it. Its own file: the flip of SmartStorage sticks for the process. Keys are invented values.
 */
import { describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'fs';

const kc = vi.hoisted(() => ({ store: new Map<string, string>(), failSetOnce: new Set<string>() }));
vi.mock('@napi-rs/keyring', () => {
  const k = (s: string, a: string): string => `${s}::${a}`;
  class AsyncEntry {
    constructor(private s: string, private a: string) {}
    async getPassword() { return kc.store.get(k(this.s, this.a)) ?? null; }
    async setPassword(v: string) {
      if (kc.failSetOnce.has(this.a)) { kc.failSetOnce.delete(this.a); throw new Error('injected keychain refusal'); }
      kc.store.set(k(this.s, this.a), v);
    }
    async deletePassword() { return kc.store.delete(k(this.s, this.a)); }
    async deleteCredential() { return kc.store.delete(k(this.s, this.a)); }
  }
  return { AsyncEntry, Entry: AsyncEntry };
});

import { clearApiKey, config, getApiKey, setApiKey, storedKeyOrigins } from './index';
import { originOf } from './keyOrigin';
import { defaultProvidersPath } from './providerFile';
import { reloadProviders } from './providerReload';
import { resetProviderSource } from './providerRegistry';
import { runProviderCommand } from '../utils/providerCommand';

const KEY = 'sk-test-0002-skC2-fixed';
const OLD = 'https://acme.example';
const NEW_URL = 'https://proxy.example/v1';

describe('C-2: a keychain that refuses the write of the copy never yields "Moved"', () => {
  it('not-written, the key stays at the old address in the keychain, nothing in the plaintext map, a later logout removes it', async () => {
    const NEW = originOf(NEW_URL) as string;
    const file = defaultProvidersPath();
    rmSync(file, { force: true });
    resetProviderSource();
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, providers: [{ id: 'acme', name: 'ACME', defaultModel: 'acme-model', protocols: [{ protocol: 'openai-chat', baseUrl: `${OLD}/v1` }] }] }, null, 2)}\n`);
    await reloadProviders(file, { reconcile: false });
    await setApiKey(KEY, 'acme', OLD);
    const oldAccount = `codeep::api-key-acme@${OLD}`;
    expect(kc.store.get(oldAccount)).toBe(KEY);

    kc.failSetOnce.add(`api-key-acme@${NEW}`);
    const out: string[] = [];
    const err: string[] = [];
    const code = await runProviderCommand(['set-url', 'acme', NEW_URL, '--yes', '--move-key'], {
      log: (l) => out.push(l), error: (l) => err.push(l), env: {}, isTTY: false,
      ask: async () => null, readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
    });
    expect(code).toBe(1);
    expect(out.some((l) => l.startsWith('Moved the stored key'))).toBe(false);
    expect(err).toContain(`The stored key of acme could not be moved: it is still stored for ${OLD}. Store a key for ${NEW} with /login.`);
    expect([...out, ...err].join('\n')).not.toContain(KEY);
    expect(kc.store.get(oldAccount)).toBe(KEY);
    const map = (config.get('apiKeys' as never) ?? {}) as Record<string, unknown>;
    expect(Object.keys(map)).not.toContain(`acme@${NEW}`);
    expect(storedKeyOrigins('acme')).toEqual([OLD]);
    expect(getApiKey('acme', OLD)).toBe(KEY);

    vi.resetModules();
    const fresh = await import('./index');
    const freshReload = await import('./providerReload');
    const freshRegistry = await import('./providerRegistry');
    freshRegistry.resetProviderSource();
    await freshReload.reloadProviders(file, { reconcile: false });
    await fresh.loadAllApiKeys();
    expect(await fresh.clearApiKey('acme')).toBe(true);
    expect(kc.store.has(oldAccount)).toBe(false);
    expect(await fresh.loadApiKey('acme', OLD)).toBe('');

    await clearApiKey('acme');
    rmSync(file, { force: true });
  });
});
