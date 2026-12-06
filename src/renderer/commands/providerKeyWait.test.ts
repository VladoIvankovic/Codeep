import { AsyncEntry } from '@napi-rs/keyring';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chat } from '../../api/index';
import * as keys from '../../config/index';
import { defaultProvidersPath } from '../../config/providerFile';
import { resetProviderSource } from '../../config/providerRegistry';
import { reloadProviders } from '../../config/providerReload';
import { resetRunTracker, setRunPreflight } from '../../config/runTracker';
import type { ConfirmOptions } from '../App';
import type { AppCommandContext } from '../commands';
import { loginCommand, logoutCommand } from './loginMenu';
import { requestModelList } from './modelListRequest';
import { showModelMenu } from './modelMenu';
import { hasPendingProviderChange, KEY_READ_TIMEOUT, KEY_WRITE_PENDING, PROVIDER_KEY_WAIT_MS } from './providerCommandState';
import { providerCommand } from './providerMenu';
import { handleProviderWizard } from './providerWizard';

const file = defaultProvidersPath(); // isolated vitest config and in-memory native keyring
const ids = ['alpha', 'beta', 'gamma'];
const origin = (id: string) => `https://${id}.example.test`;
const key = (id: string) => `fake-test-key-${id}`;
const { config } = keys;
const saved = { provider: config.get('provider'), protocol: config.get('protocol'), model: config.get('model') };
const refresh = () => reloadProviders(file, { onlyIfChanged: true });
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function host() {
  const notices: string[] = [];
  const say = (m: string) => { notices.push(m); };
  const app = {
    notify: say, notifyWarn: say, addMessage: (m: { content: string }) => say(m.content),
    showLogin: vi.fn(), showLogoutPicker: vi.fn(), showSelect: vi.fn(),
    showConfirm: (q: ConfirmOptions) => { q.message.forEach(say); q.onConfirm(); },
  };
  const ctx = { app, isAgentRunning: () => false, refreshProviderFile: refresh, providerSelected: vi.fn() } as unknown as AppCommandContext;
  return {
    app, ctx, notices, select: (id: string) => providerCommand(['use', id], ctx),
    login: async (id: string, value: string) => {
      await loginCommand(ctx);
      await app.showLogin.mock.lastCall![1]({ providerId: id, apiKey: value });
    },
    logout: async (id: string) => { await logoutCommand(ctx); await app.showLogoutPicker.mock.lastCall![1](id); },
  };
}
const sent: Request[] = [];
async function sendsTo(id: string, expectedKey = key(id)) {
  const count = sent.length;
  expect(await chat('check admission')).toBe('ok');
  expect(sent).toHaveLength(count + 1);
  expect(sent[count].url).toBe(`${origin(id)}/v1/chat/completions`);
  expect(sent[count].headers.get('authorization')).toBe(`Bearer ${expectedKey}`);
}
beforeEach(async () => {
  resetRunTracker(); resetProviderSource();
  config.set('provider', 'alpha'); config.set('model', 'alpha-model'); config.set('protocol', 'openai');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers: ids.map(id => ({
    id, name: id, defaultModel: `${id}-model`, models: { list: [], endpoint: '/models' },
    protocols: [{ protocol: 'openai-chat', baseUrl: `${origin(id)}/v1`, auth: 'bearer-optional' }],
  })) }));
  await refresh();
  for (const id of ids) await keys.setApiKey(key(id), id, origin(id));
  setRunPreflight(() => {
    if (hasPendingProviderChange(config.get('provider'))) throw new Error('pending change');
    return Promise.resolve();
  });
  sent.length = 0;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    sent.push(new Request(...args));
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); resetRunTracker();
  for (const id of ids) await keys.clearApiKey(id);
  resetProviderSource(); config.set(saved);
  for (const path of [file, `${file}.bak`]) rmSync(path, { force: true });
});

describe('TUI provider keychain deadline', () => {
  it.each(['alpha', 'beta'])('abandons /provider use %s, drains a queued live panel and keeps the later send/selection', async id => {
    const h = host(), read = deferred<string>();
    const load = vi.spyOn(keys, 'loadApiKey').mockReturnValueOnce(read.promise);
    const choice = h.select(id);
    await flush();
    expect(load).toHaveBeenCalledWith(id, origin(id));
    const panel = loginCommand(h.ctx);
    expect(h.app.showLogin).not.toHaveBeenCalled();
    await expect(chat('before the deadline')).rejects.toThrow('pending change');
    await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS);
    await Promise.all([choice, panel]);
    expect(h.notices).toContain(KEY_READ_TIMEOUT);
    expect(h.app.showLogin).toHaveBeenCalledOnce();
    expect(h.ctx.providerSelected).not.toHaveBeenCalled();
    await sendsTo('alpha'); // no restart and the old read is still outstanding
    await h.select('gamma'); await sendsTo('gamma');
    read.resolve('late-read'); await flush();
    expect(config.get('model')).toBe('gamma-model');
    expect(h.ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('gamma', 'openai');
  });

  it('abandons an optional stored-key read in /login without switching or storing, even on late rejection', async () => {
    const h = host(), read = deferred<string>();
    vi.spyOn(keys, 'loadStoredApiKey').mockReturnValueOnce(read.promise);
    const save = vi.spyOn(keys, 'setApiKey');
    const login = h.login('beta', '');
    await flush(); await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await login;
    await h.select('gamma');
    read.reject(new Error('private backend detail')); await flush();
    expect(h.notices).toContain(KEY_READ_TIMEOUT);
    expect(h.notices.join(' ')).not.toContain('private');
    expect(save).not.toHaveBeenCalled();
    await sendsTo('gamma');
  });

  it.each(['saved', 'rejected'])('a timed-out save fences only its provider; a late %s result cannot replay the login', async outcome => {
    const h = host(), write = deferred<void>();
    const real = keys.setApiKey;
    const save = vi.spyOn(keys, 'setApiKey').mockImplementationOnce(async (...args) => {
      if (outcome === 'saved') await real(...args); // native write visible before acknowledgement
      await write.promise;
    });
    const pending = h.login('beta', 'fake-new-key');
    await flush(); expect(save).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await pending;
    expect(h.notices.join(' ')).toContain('may still be saved');
    await expect(chat('not confirmed')).rejects.toThrow('pending change');
    expect(await requestModelList('beta', { loadKey: () => false })).toEqual({ asked: false, why: 'update-pending' });
    await h.login('beta', 'do-not-queue');
    expect(save).toHaveBeenCalledOnce();
    expect(h.notices).toContain(KEY_WRITE_PENDING);
    expect(sent).toHaveLength(0);
    await h.select('gamma'); await sendsTo('gamma');
    expect(hasPendingProviderChange('beta')).toBe(true);
    if (outcome === 'saved') write.resolve(); else write.reject(new Error('private backend detail'));
    await flush();
    expect(hasPendingProviderChange('beta')).toBe(false);
    expect(h.notices.join(' ')).not.toMatch(/Logged in successfully|private backend detail/);
    expect(config.get('provider')).toBe('gamma');
    await h.select('beta'); await sendsTo('beta', outcome === 'saved' ? 'fake-new-key' : key('beta'));
  });

  it('reports the completed portion of /logout all; never deletes the rest or switches on late completion', async () => {
    const h = host(), gate = deferred<void>();
    const clear = keys.clearApiKey;
    const remove = vi.spyOn(keys, 'clearApiKey').mockImplementation(async id => {
      if (id === 'beta') await gate.promise;
      return clear(id);
    });
    const pending = h.logout('all');
    await flush(); expect(remove.mock.calls.flat()).toEqual(['alpha', 'beta']);
    await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await pending;
    expect(h.notices).toContain('Logged out from alpha');
    expect(h.notices.join(' ')).toContain('keys may still be removed');
    expect(hasPendingProviderChange('beta')).toBe(true);
    await h.select('gamma'); await sendsTo('gamma');
    gate.resolve(); await flush();
    expect(remove.mock.calls.flat()).toEqual(['alpha', 'beta']);
    expect(keys.storedKeyOrigins('beta')).toEqual([]);
    expect(config.get('provider')).toBe('gamma');
    expect(hasPendingProviderChange('beta')).toBe(false);
  });

  it('keeps a partial logout in the picker until even its legacy key is verified gone', async () => {
    const h = host(), gate = deferred<boolean>();
    const legacy = new AsyncEntry('codeep', 'api-key-alpha');
    await legacy.setPassword('test-legacy');
    const remove = AsyncEntry.prototype.deletePassword;
    const blocked = vi.spyOn(AsyncEntry.prototype, 'deletePassword').mockImplementation(async function (this: AsyncEntry) {
      if (await this.getPassword() === 'test-legacy') return gate.promise;
      return remove.call(this);
    });
    try {
      const logout = h.logout('alpha');
      await flush(); await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await logout;
      expect(keys.storedKeyOrigins('alpha')).toEqual([]); // all bound slots gone, legacy delete still pending
      await h.logout('all');
      expect(h.notices.join(' ')).not.toContain('Logged out from all providers');
      expect(h.app.showLogoutPicker.mock.lastCall![0]).toContainEqual(expect.objectContaining({ id: 'alpha' }));
    } finally { gate.resolve(false); await flush(); blocked.mockRestore(); }
    await logoutCommand(h.ctx); // a refused late delete must be retryable too
    expect(h.app.showLogoutPicker.mock.lastCall![0]).toContainEqual(expect.objectContaining({ id: 'alpha' }));
    await h.logout('all');
    expect(h.notices.join(' ')).toContain('Logged out from all providers');
    expect(await legacy.getPassword()).toBeFalsy();
  });

  it('after removing the active key, a timed-out fallback read cannot resume the logout switch', async () => {
    const h = host(), read = deferred<string>();
    vi.spyOn(keys, 'loadApiKey').mockReturnValueOnce(read.promise);
    const logout = h.logout('alpha');
    await flush(); await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await logout;
    expect(keys.storedKeyOrigins('alpha')).toEqual([]);
    expect(config.get('provider')).toBe('alpha');
    expect(h.notices).toContain(KEY_READ_TIMEOUT);
    await h.select('gamma'); await sendsTo('gamma');
    read.resolve('late'); await flush();
    expect(h.ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('gamma', 'openai');
  });

  it('does not send a timed-out model-list read and does not stack new native reads behind it', async () => {
    const h = host(), read = deferred<string>();
    const load = vi.spyOn(keys, 'loadApiKey').mockReturnValueOnce(read.promise);
    const pending = showModelMenu(h.ctx);
    await flush(); await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await pending;
    expect(await requestModelList('alpha')).toEqual({ asked: false, why: 'key-timeout' });
    expect(load).toHaveBeenCalledOnce();
    expect(h.notices).toContain(KEY_READ_TIMEOUT);
    await h.select('beta');
    read.resolve('late'); await flush();
    expect(sent).toHaveLength(0); expect(h.app.showSelect).not.toHaveBeenCalled();
    await sendsTo('beta');
  });

  it('refreshes a wizard file already committed, but fences its native move even after the wizard returns', async () => {
    const h = host(), gate = deferred<void>();
    const destination = 'https://moved.example.test';
    const real = AsyncEntry.prototype.setPassword;
    const copy = vi.spyOn(AsyncEntry.prototype, 'setPassword').mockImplementationOnce(async function (this: AsyncEntry, value: string) {
      await gate.promise; return real.call(this, value); // after the native move checked the destination
    });
    const wizard = handleProviderWizard(['set-url', 'alpha', destination], h.ctx);
    await flush(); expect(copy).toHaveBeenCalledWith(key('alpha'));
    await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS); await wizard;
    expect(readFileSync(file, 'utf8')).toContain(destination);
    expect(keys.keyOriginOf('alpha')).toBe(destination);
    const committed = readFileSync(file, 'utf8');
    await handleProviderWizard(['remove', 'alpha'], h.ctx);
    expect(readFileSync(file, 'utf8')).toBe(committed);
    expect(h.notices.join(' ')).toMatch(/key move timed out and may still complete/i);
    await expect(chat('no partial move')).rejects.toThrow('pending change');
    const store = vi.spyOn(keys, 'setApiKey');
    await h.login('alpha', 'conflicting-key'); expect(store).not.toHaveBeenCalled();
    await h.select('gamma'); await sendsTo('gamma');
    gate.resolve(); await flush();
    expect(config.get('provider')).toBe('gamma');
    expect(hasPendingProviderChange('alpha')).toBe(false);
    await h.login('alpha', 'later-confirmed-key');
    expect(await keys.loadStoredApiKey('alpha', destination)).toBe('later-confirmed-key');
  });
});
