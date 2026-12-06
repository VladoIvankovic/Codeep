/**
 * keychainWriteFellBack: a refused keychain write leaves a plaintext twin that a later session without the keychain must not take for proof that the native
 * key is gone, so logout checks the keychain while the flag is set. The flag goes once a session with a working keychain has no plaintext entry left;
 * kept for ever, it made every later logout without the keychain fail (an SSH session, a locked keychain, Linux without libsecret).
 * Each "process" is a fresh module graph over the same per-worker configuration and the same fake keyring. Keys are invented values.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const kr = vi.hoisted(() => ({ store: new Map<string, string>(), refuseOnce: '', locked: false }));
vi.mock('@napi-rs/keyring', () => {
  class AsyncEntry {
    constructor(_service: string, private a: string) {}
    async getPassword() { if (kr.locked) throw new Error('locked'); return kr.store.get(this.a) ?? null; }
    async setPassword(v: string) {
      if (kr.locked) throw new Error('locked');
      if (kr.refuseOnce === this.a) { kr.refuseOnce = ''; throw new Error('User canceled'); }
      kr.store.set(this.a, v);
    }
    async deletePassword() { if (kr.locked) throw new Error('locked'); return kr.store.delete(this.a); }
  }
  return { AsyncEntry, Entry: AsyncEntry };
});

const prov = (id: string) => ({
  id, name: id, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: 'https://' + id + '.example.test/v1' }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: id + '-m' }], endpoint: null }, defaultModel: id + '-m',
});
const LIST = [prov('px'), prov('py')];
const org = (id: string): string => 'https://' + id + '.example.test';
const acct = (id: string): string => 'api-key-' + id + '@' + org(id);

async function start() {
  vi.resetModules();
  const reg = await import('../config/providerRegistry');
  reg.setProviderSource({ get: (id: string) => LIST.find((p) => p.id === id) ?? null, ids: () => LIST.map((p) => p.id) } as never);
  const c = await import('../config/index');
  const { handleCommand } = await import('./commands');
  const notices: string[] = [];
  let login: ((r: { providerId: string; apiKey: string }) => Promise<void>) | null = null;
  let logout: ((r: string) => Promise<void>) | null = null;
  const ctx = {
    app: {
      notify: (m: string) => { notices.push(m); }, notifyWarn: (m: string) => { notices.push(m); }, addMessage: (m: { content: string }) => { notices.push(m.content); },
      showLogin: (_: unknown, cb: typeof login) => { login = cb; }, showLogoutPicker: (_: unknown, cb: typeof logout) => { logout = cb; },
    },
    isAgentRunning: () => false,
  } as never;
  return {
    c, notices,
    flag: (): unknown => c.config.get('keychainWriteFellBack' as never),
    boot: async (id: string) => { await c.loadAllApiKeys(); return c.loadApiKey(id, org(id)); },
    login: async (id: string, key: string) => { login = null; await handleCommand('login', [], ctx); await login!({ providerId: id, apiKey: key }); },
    logout: async (id: string) => { logout = null; await handleCommand('logout', [], ctx); if (logout) await (logout as (r: string) => Promise<void>)(id); else notices.push('NO PICKER'); },
  };
}

beforeEach(async () => {
  kr.store.clear(); kr.refuseOnce = ''; kr.locked = false;
  const p = await start();
  for (const k of ['configuredProviders', 'configuredProviderIds', 'providerApiKeys'] as const) p.c.config.set(k as never, [] as never);
  p.c.config.set('apiKeys' as never, {} as never);
  p.c.config.set('keychainWriteFellBack' as never, false as never);
  p.c.config.set('provider', 'px');
  p.c.config.set('protocol', 'openai');
});

/** A session with a working keychain in which one write of px is refused: the old native key stays, the new one goes to the plaintext map. */
async function refusedWrite() {
  const p = await start();
  await p.boot('px');
  await p.login('px', 'sk-ONE-px-0123456789');
  kr.refuseOnce = acct('px');
  await p.login('px', 'sk-TWO-px-0123456789');
  expect(p.flag()).toBe(true);
  expect(kr.store.get(acct('px'))).toBe('sk-ONE-px-0123456789');
}

describe('keychainWriteFellBack', () => {
  it('goes once a session with a working keychain has no plaintext entry left; a later session without the keychain logs out as before', async () => {
    await refusedWrite();
    let p = await start();
    await p.boot('px');
    await p.logout('px');
    expect(p.notices.some((n) => n.startsWith('Logged out from px'))).toBe(true);
    expect(kr.store.size).toBe(0);
    expect(p.flag()).toBe(false);

    kr.locked = true;
    p = await start();
    await p.boot('px');
    await p.login('px', 'sk-THREE-px-0123456789');
    await p.logout('px');
    expect(p.notices.some((n) => n.startsWith('Logged out from px'))).toBe(true);
    expect(p.notices.some((n) => n.startsWith('Could not'))).toBe(false);
    expect(p.c.config.get('configuredProviders' as never)).toEqual([]);

    p = await start();
    await p.boot('px');
    await p.login('px', 'sk-FIVE-px-0123456789');
    expect(await p.c.moveApiKeySlot('px', org('px'), 'https://px2.example.test')).toMatchObject({ status: 'moved' });
  });

  it('stays while a plaintext entry is left, and a logout without the keychain says it cannot check the keychain', async () => {
    await refusedWrite();
    kr.locked = true;
    const p = await start();
    await p.boot('px');
    await p.logout('px');
    expect(p.notices).toContain(
      'Could not confirm that the stored key for px is gone: the system keychain is not available in this session. Still logged in; run /logout again where the keychain works.',
    );
    expect(p.notices.some((n) => n.startsWith('Logged out from px'))).toBe(false);
    expect(p.flag()).toBe(true);
    expect(kr.store.get(acct('px'))).toBe('sk-ONE-px-0123456789'); // the native key it could not see is still there: no false "Logged out"
  });

  it('stays in a session with a working keychain while another plaintext entry is left', async () => {
    const p = await start();
    p.c.config.set('keychainWriteFellBack' as never, true as never);
    p.c.config.set('apiKeys' as never, { 'unbound-entry': 'sk-OTHER-0123456789' } as never);
    await p.boot('px');
    await p.login('px', 'sk-ONE-px-0123456789');
    await p.logout('px');
    expect(p.notices.some((n) => n.startsWith('Logged out from px'))).toBe(true);
    expect(p.c.config.get('apiKeys' as never)).toEqual({ 'unbound-entry': 'sk-OTHER-0123456789' });
    expect(p.flag()).toBe(true);
  });

  it('does not go in the session that fell back, even when its plaintext map empties', async () => {
    await refusedWrite();
    // same module graph as the refusal: write refused, then a logout in that session
    const p = await start();
    kr.refuseOnce = acct('px');
    await p.boot('px');
    await p.login('px', 'sk-SIX-px-0123456789');
    await p.logout('px');
    expect(p.flag()).toBe(true);
  });
});
