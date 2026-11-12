/**
 * The control of review C-2 (step 3.5b2): a keychain that is unusable for the WHOLE process (its self-test fails) keeps every key in the private plaintext map; a move there is
 * plaintext -> plaintext and is still "Moved" (the undo of C-2 is for a key that came from the keychain only). Its own file: SmartStorage decides once per process. Invented keys.
 */
import { describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'fs';

const kc = vi.hoisted(() => ({ store: new Map<string, string>() }));
vi.mock('@napi-rs/keyring', () => {
  const k = (s: string, a: string): string => `${s}::${a}`;
  class AsyncEntry {
    constructor(private s: string, private a: string) {}
    async getPassword() { return kc.store.get(k(this.s, this.a)) ?? null; }
    async setPassword(v: string) {
      if (this.a === '__codeep_test__') throw new Error('injected: no keychain in this process');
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

const KEY = 'sk-test-0003-skC2-plain';
const OLD = 'https://acme.example';
const NEW_URL = 'https://proxy.example/v1';

describe('C-2 control: a store that has no keychain at all', () => {
  it('a move from the plaintext map to the plaintext map is still "Moved"', async () => {
    const NEW = originOf(NEW_URL) as string;
    const file = defaultProvidersPath();
    rmSync(file, { force: true });
    resetProviderSource();
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, providers: [{ id: 'acme', name: 'ACME', defaultModel: 'acme-model', protocols: [{ protocol: 'openai-chat', baseUrl: `${OLD}/v1` }] }] }, null, 2)}\n`);
    await reloadProviders(file, { reconcile: false });
    await setApiKey(KEY, 'acme', OLD);
    const mapBefore = (config.get('apiKeys' as never) ?? {}) as Record<string, unknown>;
    expect(mapBefore[`acme@${OLD}`]).toBe(KEY);
    expect(kc.store.size).toBe(0);

    const out: string[] = [];
    const err: string[] = [];
    const code = await runProviderCommand(['set-url', 'acme', NEW_URL, '--yes', '--move-key'], {
      log: (l) => out.push(l), error: (l) => err.push(l), env: {}, isTTY: false,
      ask: async () => null, readStdin: async () => ({ bytes: Buffer.alloc(0), over: false, failed: false }),
    });
    expect(code).toBe(0);
    expect(out).toContain(`Moved the stored key of acme from ${OLD} to ${NEW}.`);
    const map = (config.get('apiKeys' as never) ?? {}) as Record<string, unknown>;
    expect(map[`acme@${NEW}`]).toBe(KEY);
    expect(Object.keys(map)).not.toContain(`acme@${OLD}`);
    expect(storedKeyOrigins('acme')).toEqual([NEW]);
    expect(getApiKey('acme', NEW)).toBe(KEY);
    expect(kc.store.size).toBe(0);

    await clearApiKey('acme');
    rmSync(file, { force: true });
  });
});
