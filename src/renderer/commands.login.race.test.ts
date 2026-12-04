/**
 * Step 3.5c3b (decision 3.3 of the writer's report): /login stores a NEW key for a provider that is not in use and already has an OLD one. setProvider starts a
 * key load in the background; a keychain read in flight when the new key is stored answers with the OLD value, and that load then put the old key back into the
 * cache, so the session kept sending the old key. /login writes the switch itself after loading the key (O5 of 3.5c1), with no load left running.
 *
 * The keyring of this file is an in-memory fake (it replaces vitest.setup.ts's) whose reads and writes can be HELD: a read takes the value when it starts and
 * a write lands when it is released, as a real keychain call in flight does; the test releases them in the order they came. Every wait in this file is bounded.
 *
 * Review A-1 of the step: /logout switched to the next provider with setProvider, whose key load was not awaited, so the same thing happened on a /login right after
 * a /logout. Its case holds only the READS of one account (`holdRead`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const keyring = vi.hoisted(() => ({ store: new Map<string, string>(), hold: false, holdRead: '', readsHeld: 0, held: [] as Array<() => void> }));
vi.mock('@napi-rs/keyring', () => {
  const key = (service: string, account: string): string => `${service}::${account}`;
  class AsyncEntry {
    constructor(private service: string, private account: string) {}
    async getPassword() {
      const value = keyring.store.get(key(this.service, this.account)) ?? null; // taken when the read starts
      if (keyring.hold || (keyring.holdRead !== '' && this.account === keyring.holdRead)) {
        if (!keyring.hold) keyring.readsHeld++;
        await new Promise<void>((resolve) => { keyring.held.push(resolve); });
      }
      return value;
    }
    async setPassword(value: string) {
      if (keyring.hold) await new Promise<void>((resolve) => { keyring.held.push(resolve); }); // a write in flight lands when it is released
      keyring.store.set(key(this.service, this.account), value);
    }
    async deletePassword() { return keyring.store.delete(key(this.service, this.account)); }
    async deleteCredential() { return keyring.store.delete(key(this.service, this.account)); }
  }
  class Entry {
    constructor(private service: string, private account: string) {}
    getPassword() { return keyring.store.get(key(this.service, this.account)) ?? null; }
    setPassword(value: string) { keyring.store.set(key(this.service, this.account), value); }
    deletePassword() { return keyring.store.delete(key(this.service, this.account)); }
    deleteCredential() { return keyring.store.delete(key(this.service, this.account)); }
  }
  return { AsyncEntry, Entry };
});

import { handleCommand, type AppCommandContext } from './commands';
import { loginCommand } from './commands/loginMenu';
import { clearApiKey, config, getApiKey, loadStoredApiKey, setApiKey } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';

const bare = (id: string): ProviderConfig => ({
  id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example.test/v1` }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`,
} as unknown as ProviderConfig);
const LIST = [bare('keyed-x'), bare('other-x')];
const ORIGIN = 'https://keyed-x.example.test';

const saved: Record<string, unknown> = {};
beforeEach(() => {
  for (const k of ['provider', 'protocol', 'model'] as const) saved[k] = config.get(k);
  setProviderSource({ get: (id) => LIST.find((p) => p.id === id) ?? null, ids: () => LIST.map((p) => p.id) });
  config.set('provider', 'other-x');
  config.set('protocol', 'openai');
  keyring.hold = false;
  keyring.holdRead = '';
  keyring.readsHeld = 0;
  keyring.held.length = 0;
});
afterEach(async () => {
  keyring.hold = false;
  keyring.holdRead = '';
  for (const release of keyring.held.splice(0)) release();
  for (const p of LIST) await clearApiKey(p.id);
  resetProviderSource();
  for (const k of ['provider', 'protocol', 'model'] as const) config.set(k, saved[k] as never);
});

/** Lets every pending microtask and immediate run, a bounded number of times. */
const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve)); };

describe('/login of a provider not in use that has an old key: the new key is the one in the cache afterwards (decision 3.3)', () => {
  it('with every keychain call held (a read answers with the value it started with), no read left running puts the old key back', async () => {
    await setApiKey('sk-OLD-keyed-0123456789', 'keyed-x', ORIGIN);
    let callback: ((r: { providerId: string; apiKey: string } | null) => Promise<void>) | null = null;
    const notices: string[] = [];
    const ctx = {
      app: {
        notify: (m: string) => { notices.push(m); }, notifyWarn: (m: string) => { notices.push(m); }, addMessage: () => {},
        showLogin: (_items: unknown, cb: typeof callback) => { callback = cb; },
      },
      isAgentRunning: () => false,
    } as unknown as AppCommandContext;
    await handleCommand('login', [], ctx);
    expect(callback).not.toBeNull();
    keyring.hold = true;
    const done = callback!({ providerId: 'keyed-x', apiKey: 'sk-NEW-keyed-0123456789' });
    // release the calls one by one as they come (the load before the switch, the write of the new key, and any other), at most 12, while the login runs
    for (let i = 0; i < 12; i++) {
      await flush();
      const release = keyring.held.shift();
      if (release) release();
    }
    await done;
    expect(notices).toEqual(['Logged in successfully']);
    keyring.hold = false;
    for (const release of keyring.held.splice(0)) release();
    await flush();
    expect(config.get('provider')).toBe('keyed-x');
    expect(getApiKey('keyed-x', ORIGIN)).toBe('sk-NEW-keyed-0123456789');
    expect(await loadStoredApiKey('keyed-x', ORIGIN)).toBe('sk-NEW-keyed-0123456789');
  });
});

describe('/logout of the provider in use, then /login of the provider it switched to (review A-1)', () => {
  it('the read of the /logout switch is awaited in the queue: the NEW key /login stores right after is the one in the cache once everything has answered', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-OLD-keyed-0123456789', 'keyed-x', ORIGIN);
    const notices: string[] = [];
    let login: ((r: { providerId: string; apiKey: string } | null) => Promise<void>) | null = null;
    let logout: ((r: string | null) => Promise<void>) | null = null;
    const ctx = {
      app: {
        notify: (m: string) => { notices.push(m); }, notifyWarn: (m: string) => { notices.push(m); }, addMessage: (m: { content: string }) => { notices.push(m.content); },
        showLogin: (_items: unknown, cb: typeof login) => { login = cb; },
        showLogoutPicker: (_items: unknown, cb: typeof logout) => { logout = cb; },
      },
      isAgentRunning: () => false,
    } as unknown as AppCommandContext;
    // /logout of other-x (in use): the switch goes to keyed-x, and its read of keyed-x's slot is held
    keyring.holdRead = `api-key-keyed-x@${ORIGIN}`;
    await handleCommand('logout', [], ctx);
    expect(logout).not.toBeNull();
    const loggedOut = logout!('other-x');
    await flush();
    expect(keyring.readsHeld).toBe(1);
    // A live /login waits to open against the new choice, not the old one.
    ctx.refreshProviderFile = async () => {};
    const opening = loginCommand(ctx);
    await flush();
    expect(login).toBeNull();
    // the held read answers (with the value it started with: the OLD key), then everything settles; bounded
    keyring.holdRead = '';
    for (let i = 0; i < 12 && keyring.held.length > 0; i++) { keyring.held.shift()!(); await flush(); }
    await loggedOut;
    await opening;
    expect(login).not.toBeNull();
    await login!({ providerId: 'keyed-x', apiKey: 'sk-NEW-keyed-0123456789' });
    await flush();
    expect(notices).toEqual(['Logged out from Name of other-x', 'Switched to Name of keyed-x', 'Logged in successfully']);
    expect(config.get('provider')).toBe('keyed-x');
    expect(await loadStoredApiKey('keyed-x', ORIGIN)).toBe('sk-NEW-keyed-0123456789');
    expect(getApiKey('keyed-x', ORIGIN)).toBe('sk-NEW-keyed-0123456789');
  });
});
