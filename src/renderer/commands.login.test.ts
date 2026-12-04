/**
 * Step 3.5c3b: /login and /logout through the dispatcher, on the REAL key store (the keyring is vitest.setup.ts's in-memory one) and the real configuration of
 * this worker, with providers the registry is given (setProviderSource; no id here is a built-in one unless the test says so). Every key and every variable value
 * is invented. The panel is stood in for by its key handler (handlers.ts handleLoginKey) over the items the command built, so the step a key reaches is the real
 * one; App.login.test.ts drives the real App.
 *
 * Each callback case checks the store: which slots the provider has and what they hold.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { handleCommand, type AppCommandContext } from './commands';
import * as configIndex from '../config/index';
import * as registry from '../config/providerRegistry';
import { KeyNotStoredError } from '../config/configStore';
import { reloadProviders } from '../config/providerReload';
import { approveEnvKey, clearApiKey, config, getApiKey, loadStoredApiKey, setApiKey, storedKeyOrigins } from '../config/index';
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry';
import type { ProviderSource } from '../config/providerRegistry';
import { emptyRegistrySentence } from '../config/providerFile';
import { resetRunTracker } from '../config/runTracker';
import { resetModelListCache } from '../config/modelList';
import { RUN_GOING } from './commands/providerMenu';
import { LOGIN_TEXT, LOGOUT_TEXT } from './commands/loginMenu';
import type { LoginItem } from './commands/loginMenu';
import { handleLoginKey } from './handlers';
import type { KeyEvent } from './Input';
import type { ProviderConfig } from '../providers/index';

const bare = (id: string, extra: Record<string, unknown> = {}): ProviderConfig => ({
  id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example.test/v1` }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`, ...extra,
} as unknown as ProviderConfig);

const KEYED = bare('keyed-x');
const OTHER = bare('other-x');
const NONE = bare('none-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'http://none-host.example.test:11434/v1', auth: 'none' }] });
const OPTIONAL = bare('opt-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://opt.example.test/v1', auth: 'bearer-optional' }] });
/** Critic F1: it STARTS on an entry that takes no key, and its second entry (another origin) needs one. */
const SPLIT = bare('split-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://none-entry.example.test/v1', auth: 'none' }, { protocol: 'anthropic', baseUrl: 'https://keyed-entry.example.test', auth: 'x-api-key' }] });
/** The reverse: it starts on an entry that needs a key, its second entry takes none. */
const REVERSE = bare('rev-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://keyed-start.example.test/v1' }, { protocol: 'anthropic', baseUrl: 'https://none-second.example.test', auth: 'none' }] });
const RESP = bare('resp-x', { protocols: [{ protocol: 'openai-responses', baseUrl: 'https://resp.example.test/v1' }] });
/** An address over 4096 characters: originOf has none for it, so keyOriginOf is null WITHOUT any mock. */
const FAR = bare('far-x', { protocols: [{ protocol: 'openai-chat', baseUrl: `https://${'a'.repeat(60)}.${'b'.repeat(4100)}.example.test/v1` }] });
const DUO = bare('duo-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://chat.duo.example.test/v1' }, { protocol: 'anthropic', baseUrl: 'https://claude.duo.example.test' }] });
const GW = bare('gw-x', { envKey: ['GW_TOKEN'] });
const ALL = [KEYED, OTHER, NONE, OPTIONAL, SPLIT, REVERSE, RESP, FAR, DUO, GW];
const IDS = ALL.map((p) => p.id);

const sourceOf = (list: ProviderConfig[]): ProviderSource => ({ get: (id) => list.find((p) => p.id === id) ?? null, ids: () => list.map((p) => p.id) });

const GW_VALUE = 'v-FAKE-gw-token-0123456789';
const OPENAI_VALUE = 'v-FAKE-openai-0123456789';

interface Run {
  ctx: AppCommandContext;
  notices: string[];
  warnings: Array<{ message: string; role: unknown }>;
  messages: Array<{ role: string; content: string }>;
  login: { items: LoginItem[]; callback: (r: { providerId: string; apiKey: string } | null) => Promise<void>; synced: () => boolean } | null;
  logout: { items: Array<{ id: string; name: string; isCurrent: boolean }>; callback: (r: string | null) => Promise<void> } | null;
  running: { on: boolean };
}

function makeRun(): Run {
  const run: Run = { ctx: null as unknown as AppCommandContext, notices: [], warnings: [], messages: [], login: null, logout: null, running: { on: false } };
  const app = {
    notify: (m: string) => { run.notices.push(m); },
    notifyWarn: (m: string, _d?: number, role?: unknown) => { run.warnings.push({ message: m, role }); },
    addMessage: (m: { role: string; content: string }) => { run.messages.push(m); },
    showSelect: vi.fn(),
    showLogin: (items: LoginItem[], callback: (r: { providerId: string; apiKey: string } | null) => Promise<void>, synced: () => boolean) => { run.login = { items, callback, synced }; },
    showLogoutPicker: (items: Array<{ id: string; name: string; isCurrent: boolean }>, callback: (r: string | null) => Promise<void>) => { run.logout = { items, callback }; },
    getMessages: () => [],
    setMessages: () => {},
  };
  run.ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => run.running.on, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return run;
}

async function openLogin(run: Run = makeRun()): Promise<Run & { login: NonNullable<Run['login']> }> {
  await handleCommand('login', [], run.ctx);
  expect(run.login).not.toBeNull();
  return run as Run & { login: NonNullable<Run['login']> };
}
const item = (run: Run, id: string): LoginItem => {
  const found = run.login!.items.find((i) => i.id === id);
  expect(found, id).toBeDefined();
  return found!;
};

/** The panel's key handler over the command's items: Enter on `id` in the provider step, then (when the key step opens) the typed key and Enter. */
function press(run: Run, id: string, typed?: string): { step: 'provider' | 'apikey'; closed: { providerId: string; apiKey: string } | null | undefined; error: string } {
  const items = run.login!.items;
  const state = { step: 'provider' as 'provider' | 'apikey', index: items.findIndex((i) => i.id === id), apiKey: '', error: '', closed: undefined as { providerId: string; apiKey: string } | null | undefined };
  expect(state.index, id).toBeGreaterThanOrEqual(0);
  const key = (k: string): void => handleLoginKey({ key: k } as KeyEvent, {
    step: state.step, providerIndex: state.index, providers: items, apiKey: state.apiKey,
    setStep: (v) => { state.step = v; }, setProviderIndex: (v) => { state.index = v; }, setApiKey: (v) => { state.apiKey = v; }, setError: (m) => { state.error = m; },
    close: (r) => { state.closed = r; }, render: () => {},
  });
  key('enter');
  if (state.step === 'apikey' && typed !== undefined && state.closed === undefined) {
    for (const ch of typed) key(ch);
    key('enter');
  }
  return state;
}

const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'syncKeysToCloud', 'syncToken'] as const;
const saved: Record<string, unknown> = {};
const ENV = ['GW_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEEP_NO_KEY_SYNC'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of SAVED) saved[k] = config.get(k);
  for (const k of ENV) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  config.set('approvedEnvKeys', []);
  resetRunTracker();
  resetModelListCache();
  setProviderSource(sourceOf(ALL));
  config.set('provider', 'other-x');
  config.set('protocol', 'openai');
  config.set('model', 'kept-model');
  vi.stubGlobal('fetch', async (url: unknown) => { throw new Error(`test tried to reach ${String(url)}`); });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const id of [...IDS, 'openai']) await clearApiKey(id);
  resetProviderSource();
  resetRunTracker();
  resetModelListCache();
  for (const k of SAVED) { if (saved[k] === undefined) config.delete(k as 'syncKeysToCloud'); else config.set(k, saved[k] as never); }
  for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});

const choice = (): unknown[] => [config.get('provider'), config.get('protocol'), config.get('model')];

// ---------------------------------------------------------------- L1: the items

describe('/login items (step 3.5c3b L1)', () => {
  it('each item carries the origin its key is bound to; keyOptional only on bearer-optional; refusal only on a refused item, in the order unusable, then no address', async () => {
    const run = await openLogin();
    expect(item(run, 'keyed-x')).toEqual({ id: 'keyed-x', name: 'Name of keyed-x', description: '', subscribeUrl: undefined, noApiKey: false, keyOrigin: 'https://keyed-x.example.test' });
    expect(item(run, 'none-x')).toEqual({ id: 'none-x', name: 'Name of none-x', description: '', subscribeUrl: undefined, noApiKey: true, keyOrigin: 'http://none-host.example.test:11434' });
    expect(item(run, 'opt-x')).toEqual({ id: 'opt-x', name: 'Name of opt-x', description: '', subscribeUrl: undefined, noApiKey: true, keyOptional: true, keyOrigin: 'https://opt.example.test' });
    expect(item(run, 'resp-x').refusal).toBe(`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`);
    expect(item(run, 'resp-x').keyOrigin).toBeNull();
    expect(item(run, 'far-x')).toMatchObject({ keyOrigin: null, refusal: 'Name of far-x has no address a key can be bound to. Change it with: codeep provider set-url far-x "<address>"' });
    for (const id of ['keyed-x', 'other-x', 'none-x', 'opt-x', 'split-x', 'rev-x', 'duo-x', 'gw-x']) expect(Object.keys(item(run, id)), id).not.toContain('refusal');
    for (const id of ['keyed-x', 'none-x', 'split-x', 'rev-x', 'resp-x', 'far-x']) expect(Object.keys(item(run, id)), id).not.toContain('keyOptional');
  });

  it('a refused id that no command can hold names the file instead (critic N5)', () => {
    expect(LOGIN_TEXT.noAddress('Odd', 'Odd_Id')).toBe('Odd has no address a key can be bound to. Change its address in providers.json.');
    expect(LOGIN_TEXT.couldNotSwitch('Name of x')).toBe('Could not switch to Name of x: the CLI cannot use that provider. Nothing was saved.');
  });

  it('critic F1: a provider ACTIVE on its second entry is read on that entry: it needs a key, at the second origin, and Enter opens the key step', async () => {
    config.set('provider', 'split-x');
    config.set('protocol', 'anthropic');
    const run = await openLogin();
    expect(item(run, 'split-x')).toMatchObject({ noApiKey: false, keyOrigin: 'https://keyed-entry.example.test' });
    const pressed = press(run, 'split-x', 'sk-split-0123456789');
    expect(pressed.closed).toEqual({ providerId: 'split-x', apiKey: 'sk-split-0123456789' });
    await run.login.callback(pressed.closed!);
    expect(run.notices).toEqual(['Logged in successfully']);
    expect(storedKeyOrigins('split-x')).toEqual(['https://keyed-entry.example.test']);
    expect(await loadStoredApiKey('split-x', 'https://keyed-entry.example.test')).toBe('sk-split-0123456789');
    expect(choice()).toEqual(['split-x', 'anthropic', 'kept-model']);
    // not active, the same provider is read on the entry it starts on: no key
    config.set('provider', 'other-x');
    config.set('protocol', 'openai');
    expect(item(await openLogin(), 'split-x')).toMatchObject({ noApiKey: true, keyOrigin: 'https://none-entry.example.test' });
  });

  it('critic F1, the reverse: active on a second entry that takes no key, no key step and nothing stored', async () => {
    config.set('provider', 'rev-x');
    config.set('protocol', 'anthropic');
    const run = await openLogin();
    expect(item(run, 'rev-x')).toMatchObject({ noApiKey: true, keyOrigin: 'https://none-second.example.test' });
    const pressed = press(run, 'rev-x');
    expect(pressed.step).toBe('provider');
    expect(pressed.closed).toEqual({ providerId: 'rev-x', apiKey: '' });
    await run.login.callback(pressed.closed!);
    expect(run.notices).toEqual(['Name of rev-x needs no API key.']);
    expect(storedKeyOrigins('rev-x')).toEqual([]);
  });

  it('the auth is read with config.get, never getCurrentProvider: a stored provider that is gone is not replaced by opening /login', async () => {
    config.set('provider', 'gone-x');
    const run = await openLogin();
    expect(config.get('provider')).toBe('gone-x');
    expect(run.login.items).toHaveLength(IDS.length);
  });

  it('an empty registry: the sentence of the source, and no panel', async () => {
    setProviderSource({ get: () => null, ids: () => [] });
    const run = makeRun();
    await handleCommand('login', [], run.ctx);
    expect(run.login).toBeNull();
    expect(run.notices).toEqual([emptyRegistrySentence()]);
  });

  // Re-pinned after the review (C-2, C-4): the note said a key "is also stored in your Codeep account" whenever the setting was on, but nothing uploads a key by itself:
  // `codeep account push` does, only on a linked machine (a sync token). The panel asks per item whether the key is one push uploads (components/LoginPanel.ts).
  it('the panel gets a reader of key upload: on only when key sync is on (CODEEP_NO_KEY_SYNC does not force it off) and the machine is linked', async () => {
    const run = await openLogin();
    config.set('syncToken', '');
    config.set('syncKeysToCloud', false);
    expect(run.login.synced()).toBe(false);
    config.set('syncKeysToCloud', true);
    expect(run.login.synced()).toBe(false);
    config.set('syncToken', 'tok-FAKE-0123456789');
    expect(run.login.synced()).toBe(true);
    process.env.CODEEP_NO_KEY_SYNC = '1';
    expect(run.login.synced()).toBe(false);
  });
});

// ---------------------------------------------------------------- L3, L4: the callback

describe('the /login callback (step 3.5c3b L3, L4, L0)', () => {
  it('a provider not in use: switched to (its default model, the protocol it starts on), the key bound to the origin shown', async () => {
    const run = await openLogin();
    const pressed = press(run, 'keyed-x', 'sk-keyed-0123456789');
    await run.login.callback(pressed.closed!);
    expect(run.notices).toEqual(['Logged in successfully']);
    expect(choice()).toEqual(['keyed-x', 'openai', 'keyed-x-m']);
    expect(storedKeyOrigins('keyed-x')).toEqual(['https://keyed-x.example.test']);
    expect(getApiKey('keyed-x', 'https://keyed-x.example.test')).toBe('sk-keyed-0123456789');
  });

  it('the provider in use keeps its protocol and model; the key goes to the origin of the protocol in use', async () => {
    config.set('provider', 'duo-x');
    config.set('protocol', 'anthropic');
    const run = await openLogin();
    expect(item(run, 'duo-x').keyOrigin).toBe('https://claude.duo.example.test');
    await run.login.callback(press(run, 'duo-x', 'sk-duo-0123456789').closed!);
    expect(choice()).toEqual(['duo-x', 'anthropic', 'kept-model']);
    expect(storedKeyOrigins('duo-x')).toEqual(['https://claude.duo.example.test']);
  });

  it('a new key for a provider not in use that has an old one: the cache holds the NEW key afterwards (no background load puts the old one back)', async () => {
    await setApiKey('sk-old-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const run = await openLogin();
    await run.login.callback(press(run, 'keyed-x', 'sk-new-keyed-0123456789').closed!);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(getApiKey('keyed-x', 'https://keyed-x.example.test')).toBe('sk-new-keyed-0123456789');
    expect(await loadStoredApiKey('keyed-x', 'https://keyed-x.example.test')).toBe('sk-new-keyed-0123456789');
  });

  it('auth none: no key step, nothing stored, the sentence names the provider and says it switched', async () => {
    const run = await openLogin();
    const pressed = press(run, 'none-x');
    expect(pressed.step).toBe('provider');
    await run.login.callback(pressed.closed!);
    expect(run.notices).toEqual(['Name of none-x needs no API key. Switched to it.']);
    expect(choice()).toEqual(['none-x', 'openai', 'none-x-m']);
    expect(storedKeyOrigins('none-x')).toEqual([]);
    expect(await loadStoredApiKey('none-x', 'http://none-host.example.test:11434')).toBe('');
  });

  it('bearer-optional, empty Enter and no key stored: nothing stored, the sentence (whole, in the chat) says requests go without one', async () => {
    const run = await openLogin();
    const pressed = press(run, 'opt-x', '');
    expect(pressed.closed).toEqual({ providerId: 'opt-x', apiKey: '' });
    await run.login.callback(pressed.closed!);
    expect(run.messages).toEqual([{ role: 'system', content: 'Name of opt-x: no key stored; requests to https://opt.example.test go without one. Switched to it.' }]);
    expect(run.notices).toEqual([]);
    expect(config.get('provider')).toBe('opt-x');
    expect(storedKeyOrigins('opt-x')).toEqual([]);
  });

  it('bearer-optional, empty Enter with a key stored: that key stays, never overwritten by an empty one', async () => {
    await setApiKey('sk-opt-kept-0123456789', 'opt-x', 'https://opt.example.test');
    config.set('provider', 'opt-x');
    const run = await openLogin();
    await run.login.callback(press(run, 'opt-x', '').closed!);
    expect(run.messages.map((m) => m.content)).toEqual(['Name of opt-x: no new key stored; the key stored for https://opt.example.test stays.']);
    expect(await loadStoredApiKey('opt-x', 'https://opt.example.test')).toBe('sk-opt-kept-0123456789');
    expect(getApiKey('opt-x', 'https://opt.example.test')).toBe('sk-opt-kept-0123456789');
  });

  // Review C-1: an approved variable gives a bearer-optional provider its key whatever is stored (getApiKey: the environment first). The empty Enter said "go without one"
  // while the variable's key was sent; it names the variable now, by its name only.
  describe('bearer-optional, an empty Enter, with an approved variable (review C-1)', () => {
    const ENVOPT = bare('envopt-x', { envKey: ['GW_TOKEN'], protocols: [{ protocol: 'openai-chat', baseUrl: 'https://envopt.example.test/v1', auth: 'bearer-optional' }] });
    const ORIGIN = 'https://envopt.example.test';
    beforeEach(() => { setProviderSource(sourceOf([...ALL, ENVOPT])); });
    afterEach(async () => { await clearApiKey('envopt-x'); });

    it('nothing stored, the variable approved: the sentence says which variable gives the key (the words of /logout), never "go without one"', async () => {
      process.env.GW_TOKEN = GW_VALUE;
      approveEnvKey({ id: 'envopt-x', origin: ORIGIN, variable: 'GW_TOKEN' });
      const run = await openLogin();
      await run.login.callback(press(run, 'envopt-x', '').closed!);
      expect(run.messages).toEqual([{ role: 'system', content: 'Nothing is stored for Name of envopt-x; GW_TOKEN gives it its key. Switched to it.' }]);
      expect(run.notices).toEqual([]);
      expect(LOGIN_TEXT.envGives('Name of envopt-x', 'GW_TOKEN', false)).toBe(LOGOUT_TEXT.nothingStored('Name of envopt-x', 'GW_TOKEN'));
      expect(getApiKey('envopt-x', ORIGIN)).toBe(GW_VALUE); // what a request sends: the sentence is true
      expect(storedKeyOrigins('envopt-x')).toEqual([]);
      expect(JSON.stringify([run.messages, run.notices, run.warnings])).not.toContain(GW_VALUE);
    });

    it('a key stored and the variable approved: the stored key stays, and the variable is named as the one used first', async () => {
      await setApiKey('sk-envopt-kept-0123456789', 'envopt-x', ORIGIN);
      config.set('provider', 'envopt-x');
      process.env.GW_TOKEN = GW_VALUE;
      approveEnvKey({ id: 'envopt-x', origin: ORIGIN, variable: 'GW_TOKEN' });
      const run = await openLogin();
      await run.login.callback(press(run, 'envopt-x', '').closed!);
      expect(run.messages.map((m) => m.content)).toEqual([
        'Name of envopt-x: no new key stored; the key stored for https://envopt.example.test stays.',
        'GW_TOKEN in the environment is used before the stored key while it is set.',
      ]);
      expect(await loadStoredApiKey('envopt-x', ORIGIN)).toBe('sk-envopt-kept-0123456789');
      expect(JSON.stringify([run.messages, run.notices])).not.toContain(GW_VALUE);
    });

    it('the variable set but not approved gives no key: the sentence says requests go without one', async () => {
      process.env.GW_TOKEN = GW_VALUE;
      const run = await openLogin();
      await run.login.callback(press(run, 'envopt-x', '').closed!);
      expect(run.messages.map((m) => m.content)).toEqual(['Name of envopt-x: no key stored; requests to https://envopt.example.test go without one. Switched to it.']);
      expect(getApiKey('envopt-x', ORIGIN)).toBe('');
    });
  });

  it('bearer-optional, a short key: refused in the panel (min 10); ten characters or more: stored as any key', async () => {
    const run = await openLogin();
    const short = press(run, 'opt-x', 'short');
    expect(short.closed).toBeUndefined();
    expect(short.error).toBe('API key too short (min 10 characters)');
    const long = press(run, 'opt-x', 'sk-opt-0123456789');
    await run.login.callback(long.closed!);
    expect(await loadStoredApiKey('opt-x', 'https://opt.example.test')).toBe('sk-opt-0123456789');
  });

  it('an empty key for a provider that needs one never reaches the store: the panel refuses it, and the callback too', async () => {
    const run = await openLogin();
    expect(press(run, 'keyed-x', '').error).toBe('API key too short (min 10 characters)');
    await run.login.callback({ providerId: 'keyed-x', apiKey: '' });
    expect(run.notices).toEqual(['An empty key is not stored.']);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
  });

  it('an unusable provider never reaches the key step, and a callback that gets it anyway changes nothing', async () => {
    const run = await openLogin();
    const pressed = press(run, 'resp-x', 'sk-resp-0123456789');
    expect(pressed.step).toBe('provider');
    expect(pressed.closed).toBeUndefined();
    await run.login.callback({ providerId: 'resp-x', apiKey: 'sk-resp-0123456789' });
    expect(run.messages.map((m) => m.content)).toEqual([`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('resp-x')).toEqual([]);
  });

  it('an address with no origin (over 4096 characters, no mock): refused in the list and by the callback, before any switch', async () => {
    const run = await openLogin();
    expect(press(run, 'far-x', 'sk-far-0123456789').closed).toBeUndefined();
    await run.login.callback({ providerId: 'far-x', apiKey: 'sk-far-0123456789' });
    expect(run.messages.map((m) => m.content)).toEqual(['Name of far-x has no address a key can be bound to. Change it with: codeep provider set-url far-x "<address>"']);
    expect(run.notices).toEqual([]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('far-x')).toEqual([]);
  });

  it('L3: the source changed while /login was open (a provider not in use): nothing is switched or stored', async () => {
    const run = await openLogin();
    setProviderSource(sourceOf([bare('keyed-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://moved.example.test/v1' }] }), OTHER]));
    await run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    expect(run.messages.map((m) => m.content)).toEqual(['The address of Name of keyed-x changed while /login was open. Nothing was saved; run /login again.']);
    expect(run.notices).toEqual([]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
  });

  it('L3: the stored protocol of the provider in use changed while /login was open: nothing is stored', async () => {
    config.set('provider', 'duo-x');
    config.set('protocol', 'openai');
    const run = await openLogin();
    expect(item(run, 'duo-x').keyOrigin).toBe('https://chat.duo.example.test');
    config.set('protocol', 'anthropic');
    await run.login.callback(press(run, 'duo-x', 'sk-duo-0123456789').closed!);
    expect(run.messages.map((m) => m.content)).toEqual(['The address of Name of duo-x changed while /login was open. Nothing was saved; run /login again.']);
    expect(storedKeyOrigins('duo-x')).toEqual([]);
  });

  // Review A-2, A-3: the address is read again AFTER the key of the new origin was read and BEFORE anything is written; the second check (after the switch, against a
  // change by another process) stays, and each is pinned by its own case.
  it('L3: the address of a provider not in use moves while the key of its origin is read: refused before the switch, nothing switched or stored', async () => {
    const real = configIndex.loadApiKey;
    const run = await openLogin();
    const pressed = press(run, 'keyed-x', 'sk-keyed-0123456789');
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      setProviderSource(sourceOf([bare('keyed-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://moved.example.test/v1' }] }), OTHER]));
      return real(id, origin);
    });
    await run.login.callback(pressed.closed!);
    expect(run.messages.map((m) => m.content)).toEqual(['The address of Name of keyed-x changed while /login was open. Nothing was saved; run /login again.']);
    expect(run.notices).toEqual([]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
    expect(await loadStoredApiKey('keyed-x', 'https://moved.example.test')).toBe('');
    expect(getApiKey('keyed-x', 'https://moved.example.test')).toBe('');
  });

  it('L3: the address moves between the switch and the binding (another process writing): no key is stored at an address never shown', async () => {
    const run = await openLogin();
    const pressed = press(run, 'keyed-x', 'sk-keyed-0123456789');
    const realSet = config.set.bind(config) as (key: string, value: unknown) => void;
    let armed = true;
    vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => {
      realSet(key, value);
      // the last write of the switch: the address moves right after it
      if (armed && key === 'protocol') { armed = false; setProviderSource(sourceOf([bare('keyed-x', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://moved.example.test/v1' }] }), OTHER])); }
    }) as never);
    await run.login.callback(pressed.closed!);
    expect(armed).toBe(false);
    expect(run.messages.map((m) => m.content)).toEqual(['The address of Name of keyed-x changed while /login was open. Nothing was saved; run /login again.']);
    expect(run.notices).toEqual([]);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
    expect(await loadStoredApiKey('keyed-x', 'https://moved.example.test')).toBe('');
    expect(await loadStoredApiKey('keyed-x', 'https://keyed-x.example.test')).toBe('');
  });

  it('while a run is going neither a switch nor a new key for the provider in use is written', async () => {
    const run = await openLogin();
    run.running.on = true;
    await run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(run.notices).toEqual([]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
    for (const id of ['none-x', 'opt-x']) {
      await run.login.callback({ providerId: id, apiKey: '' });
      expect(config.get('provider'), id).toBe('other-x');
    }
    expect(run.warnings).toHaveLength(3);
    await run.login.callback(press(run, 'other-x', 'sk-other-0123456789').closed!);
    expect(run.notices).toEqual([]);
    expect(run.warnings).toHaveLength(4);
    expect(storedKeyOrigins('other-x')).toEqual([]);
  });

  it.each([
    ['fails', 'The key was not saved.'],
    ['succeeds', LOGIN_TEXT.savedFor('Name of other-x', 'https://other-x.example.test')],
  ])('a run that starts while the key is being saved does not hide the result: the save %s', async (outcome, sentence) => {
    const real = configIndex.setApiKey;
    const run = await openLogin();
    vi.spyOn(configIndex, 'setApiKey').mockImplementation(async (key: string, id: string, origin: string | null) => {
      run.running.on = true;
      if (outcome === 'fails') throw new KeyNotStoredError('The key was not saved.');
      await real(key, id, origin);
    });
    await run.login.callback(press(run, 'other-x', 'sk-other-0123456789').closed!);
    expect(run.messages.map((m) => m.content)).toEqual([sentence]);
    expect(run.notices).toEqual([]);
    expect(storedKeyOrigins('other-x')).toEqual(outcome === 'fails' ? [] : ['https://other-x.example.test']);
  });

  it('L0: a run that starts while the key of the new origin is read stops the switch (the check after the read)', async () => {
    const real = configIndex.loadApiKey;
    const run = await openLogin();
    // the run starts exactly while the key is being read: after the check before the read, before the write
    const load = vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => { run.running.on = true; return real(id, origin); });
    await run.login.callback(press(run, 'none-x').closed!);
    expect(load).toHaveBeenCalledTimes(1);
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(config.get('provider')).toBe('other-x');
  });

  it('L0: a run that is going when Enter is pressed refuses the switch before the key of the new origin is even read (the check before the read)', async () => {
    const run = await openLogin();
    run.running.on = true;
    const load = vi.spyOn(configIndex, 'loadApiKey');
    await run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    expect(load).not.toHaveBeenCalled();
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
  });

  it('L0: /provider and /login run one after the other in the same queue: /login waits for the change before it, then refuses the stale panel', async () => {
    const real = configIndex.loadApiKey;
    const loads: Array<{ id: string; release: () => void }> = [];
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      loads.push({ id, release });
      await held;
      return real(id, origin);
    });
    const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
    const run = await openLogin();
    const provider = makeRun();
    const first = handleCommand('provider', ['use', 'duo-x', 'anthropic'], provider.ctx);
    const second = run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    await flush();
    expect(loads.map((l) => l.id)).toEqual(['duo-x']); // /login has not started: it waits in the queue
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
    loads[0].release();
    await first;
    await flush();
    expect([config.get('provider'), config.get('protocol')]).toEqual(['duo-x', 'anthropic']);
    await second;
    expect(loads.map((l) => l.id)).toEqual(['duo-x']);
    expect(run.messages.map((m) => m.content)).toEqual([LOGIN_TEXT.selectionChanged]);
    expect(choice()).toEqual(['duo-x', 'anthropic', 'duo-x-m']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
  });

  it('L5 (critic F6 b): after a key is stored, an approved variable that answers first is named; never its value; an unapproved one is not named', async () => {
    process.env.GW_TOKEN = GW_VALUE;
    let run = await openLogin();
    await run.login.callback(press(run, 'gw-x', 'sk-gw-0123456789').closed!);
    expect(run.messages).toEqual([]);
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    run = await openLogin();
    await run.login.callback(press(run, 'gw-x', 'sk-gw-0123456789').closed!);
    expect(run.notices).toEqual(['Logged in successfully']);
    expect(run.messages).toEqual([{ role: 'system', content: 'GW_TOKEN in the environment is used before the stored key while it is set.' }]);
    expect(JSON.stringify([run.messages, run.notices])).not.toContain(GW_VALUE);
  });
});

// ---------------------------------------------------------------- L5: /logout

describe('/logout (step 3.5c3b L5, L0)', () => {
  async function openLogout(run: Run = makeRun()): Promise<Run & { logout: NonNullable<Run['logout']> }> {
    await handleCommand('logout', [], run.ctx);
    expect(run.logout).not.toBeNull();
    return run as Run & { logout: NonNullable<Run['logout']> };
  }
  const texts = (run: Run): string => JSON.stringify([run.notices, run.messages, run.warnings]);

  it('a variable approved with codeep keys approve still gives the provider a key: said with its name and the revoke command; the stored key is gone', async () => {
    await setApiKey('sk-gw-0123456789', 'gw-x', 'https://gw-x.example.test');
    process.env.GW_TOKEN = GW_VALUE;
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    const run = await openLogout();
    expect(run.logout.items.map((p) => p.id)).toEqual(['gw-x']);
    await run.logout.callback('gw-x');
    expect(run.notices).toEqual(['Logged out from Name of gw-x']);
    expect(run.messages).toEqual([{ role: 'system', content: 'GW_TOKEN still gives Name of gw-x a key: Codeep reads it from the environment it was started with. Unset it and start Codeep again to log out fully. Or run: codeep keys revoke gw-x https://gw-x.example.test GW_TOKEN' }]);
    expect(storedKeyOrigins('gw-x')).toEqual([]);
    expect(await loadStoredApiKey('gw-x', 'https://gw-x.example.test')).toBe('');
    expect(texts(run)).not.toContain(GW_VALUE);
  });

  it('a built-in provider\'s own variable at its own address (approved automatically): the sentence, without a revoke command', async () => {
    setProviderSource(BUILT_IN_SOURCE);
    config.set('provider', 'z.ai');
    await setApiKey('sk-openai-0123456789', 'openai', 'https://api.openai.com');
    process.env.OPENAI_API_KEY = OPENAI_VALUE;
    const run = await openLogout();
    await run.logout.callback('openai');
    expect(run.messages).toEqual([{ role: 'system', content: 'OPENAI_API_KEY still gives OpenAI a key: Codeep reads it from the environment it was started with. Unset it and start Codeep again to log out fully.' }]);
    expect(texts(run)).not.toContain(OPENAI_VALUE);
    expect(storedKeyOrigins('openai')).toEqual([]);
  });

  it('a variable that is set but not approved, or approved and withheld by this shell, gives no key: no sentence about it', async () => {
    await setApiKey('sk-gw-0123456789', 'gw-x', 'https://gw-x.example.test');
    process.env.GW_TOKEN = GW_VALUE;
    let run = await openLogout();
    await run.logout.callback('gw-x');
    expect(run.notices).toEqual(['Logged out from Name of gw-x']);
    expect(run.messages).toEqual([]);
    // withheld: OPENAI_BASE_URL in this shell names another address, so OPENAI_API_KEY is not read for api.openai.com (whatever is approved)
    setProviderSource(BUILT_IN_SOURCE);
    config.set('provider', 'z.ai');
    await setApiKey('sk-openai-0123456789', 'openai', 'https://api.openai.com');
    process.env.OPENAI_API_KEY = OPENAI_VALUE;
    process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
    run = await openLogout();
    await run.logout.callback('openai');
    expect(run.notices).toEqual(['Logged out from OpenAI']);
    expect(run.messages).toEqual([]);
  });

  it('only a variable, nothing stored: it is listed, and the sentence says nothing is stored and which variable gives the key; no "Logged out"', async () => {
    process.env.GW_TOKEN = GW_VALUE;
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    const run = await openLogout();
    expect(run.logout.items.map((p) => p.id)).toEqual(['gw-x']);
    await run.logout.callback('gw-x');
    expect(run.notices).toEqual([]);
    expect(run.messages).toEqual([{ role: 'system', content: 'Nothing is stored for Name of gw-x; GW_TOKEN gives it its key.' }]);
    expect(texts(run)).not.toContain(GW_VALUE);
  });

  it('"all" with a variable: the stored keys go, the all-sentence, then the variable', async () => {
    await setApiKey('sk-gw-0123456789', 'gw-x', 'https://gw-x.example.test');
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    process.env.GW_TOKEN = GW_VALUE;
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    const run = await openLogout();
    await run.logout.callback('all');
    expect(run.notices).toEqual(['Logged out from all providers. Use /login to sign in.']);
    expect(run.messages.map((m) => m.content)).toEqual([LOGOUT_TEXT.variableStays('Name of gw-x', 'GW_TOKEN', 'codeep keys revoke gw-x https://gw-x.example.test GW_TOKEN')]);
    expect([storedKeyOrigins('gw-x'), storedKeyOrigins('other-x')]).toEqual([[], []]);
  });

  it('Q8: the provider in use that a variable still gives a key stays in use; without the variable it moves on as before', async () => {
    config.set('provider', 'gw-x');
    await setApiKey('sk-gw-0123456789', 'gw-x', 'https://gw-x.example.test');
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    process.env.GW_TOKEN = GW_VALUE;
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    let run = await openLogout();
    await run.logout.callback('gw-x');
    expect(config.get('provider')).toBe('gw-x');
    expect(run.notices).toEqual(['Logged out from Name of gw-x']);
    // extended in step 3.5c4b B1: "Switched to" goes through say(), so the chat is looked at too
    expect([...run.notices, ...run.messages.map((m) => m.content)].some((n) => n.startsWith('Switched to'))).toBe(false);
    delete process.env.GW_TOKEN;
    await setApiKey('sk-gw-0123456789', 'gw-x', 'https://gw-x.example.test');
    run = await openLogout();
    await run.logout.callback('gw-x');
    expect(config.get('provider')).toBe('other-x');
    expect(run.notices).toEqual(['Logged out from Name of gw-x', 'Switched to Name of other-x']);
  });

  it('while a run is going the provider in use is not logged out (the sentence whole); another provider\'s key also stays', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const run = makeRun();
    run.running.on = true;
    await openLogout(run);
    expect(run.logout!.items.find((p) => p.isCurrent)?.id).toBe('other-x');
    for (const pick of ['other-x', 'all']) {
      await run.logout!.callback(pick);
      expect(storedKeyOrigins('other-x'), pick).toEqual(['https://other-x.example.test']);
      expect(storedKeyOrigins('keyed-x'), pick).toEqual(['https://keyed-x.example.test']);
    }
    expect(run.messages.map((m) => m.content)).toEqual([LOGOUT_TEXT.runGoing('Name of other-x'), LOGOUT_TEXT.runGoing('Name of other-x')]);
    expect(LOGOUT_TEXT.runGoing('Name of other-x')).toBe('Name of other-x is in use by the run that is going: try /logout again when it has finished.');
    await run.logout!.callback('keyed-x');
    expect(storedKeyOrigins('keyed-x')).toEqual(['https://keyed-x.example.test']);
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(run.notices).toEqual([]);
    expect(config.get('provider')).toBe('other-x');
  });

  it.each([
    [false, 'Could not remove the stored key for Name of keyed-x'],
    [true, 'Logged out from Name of keyed-x'],
  ])('a run that starts while a key is being removed does not hide the result (removed: %s), and the rest of "all" stays', async (gone, start) => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const real = configIndex.clearApiKey;
    const run = makeRun();
    await openLogout(run);
    const clear = vi.spyOn(configIndex, 'clearApiKey').mockImplementation(async (id: string) => {
      run.running.on = true;
      return gone ? real(id) : false;
    });
    await run.logout!.callback('all');
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith('keyed-x');
    expect(run.messages).toHaveLength(1);
    expect(run.messages[0].content.startsWith(start), run.messages[0].content).toBe(true);
    expect(run.notices).toEqual([]);
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(storedKeyOrigins('other-x')).toEqual(['https://other-x.example.test']);
    expect(config.get('provider')).toBe('other-x');
  });

  it('L0: opening /logout during a run writes no fallback provider (as /provider)', async () => {
    config.set('provider', 'gone-x');
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    const run = makeRun();
    run.running.on = true;
    await openLogout(run);
    expect(config.get('provider')).toBe('gone-x');
    expect(run.logout!.items).toEqual([{ id: 'other-x', name: 'Name of other-x', isCurrent: false }]);
  });

  it('a run that starts while the keys are removed stops the switch to another provider', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const run = await openLogout();
    const real = configIndex.clearApiKey;
    vi.spyOn(configIndex, 'clearApiKey').mockImplementation(async (id: string) => { const done = await real(id); run.running.on = true; return done; });
    const load = vi.spyOn(configIndex, 'loadApiKey');
    await run.logout.callback('other-x');
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(config.get('provider')).toBe('other-x');
    // refused before the next provider's key is even read (review A-1 added a read before the switch; the check before it saves that read)
    expect(load).not.toHaveBeenCalled();
  });

  // Review A-1: the switch of /logout loads the next provider's key BEFORE it writes the choice (as /login), so the checks after that read are pinned too.
  it('the switch of /logout reads the next provider\'s key first; a run that starts during that read stops the switch (the check after the read)', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const run = await openLogout();
    const real = configIndex.loadApiKey;
    const load = vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => { run.running.on = true; return real(id, origin); });
    await run.logout.callback('other-x');
    expect(load).toHaveBeenCalledWith('keyed-x', 'https://keyed-x.example.test');
    expect(run.notices).toEqual(['Logged out from Name of other-x']);
    expect(run.warnings).toEqual([{ message: RUN_GOING, role: 'warning' }]);
    expect(config.get('provider')).toBe('other-x');
  });

  it('the next provider leaves the registry while its key is read: /logout keeps the provider in use, with the sentence', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const run = await openLogout();
    const real = configIndex.loadApiKey;
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      setProviderSource(sourceOf(ALL.filter((p) => p.id !== 'keyed-x')));
      return real(id, origin);
    });
    await run.logout.callback('other-x');
    expect(run.notices).toEqual(['Logged out from Name of other-x']);
    expect(run.messages.map((m) => m.content)).toEqual([LOGOUT_TEXT.changed]);
    expect(config.get('provider')).toBe('other-x');
  });

  // Review E-1: the revoke command is offered only when every part of it can be pasted. A host the URL parser keeps can hold ; { } $ ( ) (keyOrigin.ts), and a listed
  // approval can name it; such a line would run commands when pasted into a shell. An id a slot takes but no command can hold is left out the same way.
  it('a LISTED approval whose origin or id cannot be pasted: the sentence without "Or run:"', async () => {
    const SHELL = bare('sh-x', { envKey: ['GW_TOKEN'], protocols: [{ protocol: 'openai-chat', baseUrl: 'https://a.example;{touch,mark};$(id);x.example/v1' }] });
    const ODD = bare('Odd_X', { envKey: ['GW_TOKEN'] });
    setProviderSource(sourceOf([...ALL, SHELL, ODD]));
    const shellOrigin = 'https://a.example;{touch,mark};$(id);x.example';
    try {
      process.env.GW_TOKEN = GW_VALUE;
      for (const [id, origin] of [['sh-x', shellOrigin], ['Odd_X', 'https://Odd_X.example.test'.toLowerCase()]] as const) {
        expect(configIndex.keyOriginOf(id), id).toBe(origin);
        await setApiKey('sk-paste-0123456789', id, origin);
        approveEnvKey({ id, origin, variable: 'GW_TOKEN' });
        expect(configIndex.revocableEnvApproval(id, origin, 'GW_TOKEN'), id).toBe(true);
        const run = await openLogout();
        await run.logout.callback(id);
        expect(run.notices, id).toEqual([`Logged out from Name of ${id}`]);
        expect(run.messages, id).toEqual([{ role: 'system', content: `GW_TOKEN still gives Name of ${id} a key: Codeep reads it from the environment it was started with. Unset it and start Codeep again to log out fully.` }]);
        expect(texts(run), id).not.toContain('Or run');
        expect(texts(run), id).not.toContain(GW_VALUE);
      }
    } finally {
      await clearApiKey('sh-x');
      await clearApiKey('Odd_X');
    }
  });

  // Review E-2: a key stored for ANOTHER origin of the provider counts as stored (it is removed: "Logged out"), even when the variable answers for the origin in use.
  it('a key stored at the second origin, the variable approved for the origin in use: "Logged out" and the variable stays, with the revoke command', async () => {
    const TWO = bare('ef-x', { envKey: ['GW_TOKEN'], protocols: [{ protocol: 'openai-chat', baseUrl: 'https://ef-one.example.test/v1' }, { protocol: 'anthropic', baseUrl: 'https://ef-two.example.test' }] });
    setProviderSource(sourceOf([...ALL, TWO]));
    try {
      await setApiKey('sk-ef-two-0123456789', 'ef-x', 'https://ef-two.example.test');
      process.env.GW_TOKEN = GW_VALUE;
      approveEnvKey({ id: 'ef-x', origin: 'https://ef-one.example.test', variable: 'GW_TOKEN' });
      const run = await openLogout();
      expect(run.logout.items.map((p) => p.id)).toEqual(['ef-x']);
      await run.logout.callback('ef-x');
      expect(run.notices).toEqual(['Logged out from Name of ef-x']);
      expect(run.messages.map((m) => m.content)).toEqual([LOGOUT_TEXT.variableStays('Name of ef-x', 'GW_TOKEN', 'codeep keys revoke ef-x https://ef-one.example.test GW_TOKEN')]);
      expect(storedKeyOrigins('ef-x')).toEqual([]);
      expect(await loadStoredApiKey('ef-x', 'https://ef-two.example.test')).toBe('');
    } finally {
      await clearApiKey('ef-x');
    }
  });

  it('an empty registry: the sentence of the source', async () => {
    setProviderSource({ get: () => null, ids: () => [] });
    const run = makeRun();
    await handleCommand('logout', [], run.ctx);
    expect(run.logout).toBeNull();
    expect(run.notices).toEqual([emptyRegistrySentence()]);
  });

  it('"all" with a provider that only a variable gives a key: no all-sentence (not everything was logged out), the names, then the variable', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    process.env.GW_TOKEN = GW_VALUE;
    approveEnvKey({ id: 'gw-x', origin: 'https://gw-x.example.test', variable: 'GW_TOKEN' });
    const run = await openLogout();
    expect(run.logout.items.map((p) => p.id)).toEqual(['other-x', 'gw-x']);
    await run.logout.callback('all');
    expect(run.notices).toEqual(['Logged out from Name of other-x']);
    expect(run.messages.map((m) => m.content)).toEqual(['Nothing is stored for Name of gw-x; GW_TOKEN gives it its key.']);
  });

  it('L0: the switch of /logout waits in the queue of /provider: a /provider change that is still loading its key goes first, then /logout refuses the stale picker', async () => {
    await setApiKey('sk-other-0123456789', 'other-x', 'https://other-x.example.test');
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    const real = configIndex.loadApiKey;
    const loads: Array<{ id: string; release: () => void }> = [];
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      loads.push({ id, release });
      await held;
      return real(id, origin);
    });
    const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
    const run = await openLogout();
    const provider = makeRun();
    const first = handleCommand('provider', ['use', 'keyed-x'], provider.ctx);
    await flush();
    const second = run.logout.callback('other-x');
    await flush();
    // /logout has not removed anything yet: it waits for the change before it
    expect(storedKeyOrigins('other-x')).toEqual(['https://other-x.example.test']);
    loads[0].release();
    await first;
    await second;
    expect(storedKeyOrigins('other-x')).toEqual(['https://other-x.example.test']);
    expect(config.get('provider')).toBe('keyed-x');
    expect(run.notices).toEqual([]);
    expect(run.messages.map((m) => m.content)).toEqual([LOGOUT_TEXT.changed]);
  });
});

// ---------------------------------------------------------------- step 3.5c4b B1: say()

describe('the notify calls of /login and /logout that B1 names go through say(): a toast up to 72 cells, a system message past it (step 3.5c4b B1)', () => {
  const chatOf = (run: Run): string[] => run.messages.filter((m) => m.role === 'system').map((m) => m.content);
  const openLogoutRun = async (): Promise<Run & { logout: NonNullable<Run['logout']> }> => {
    const run = makeRun();
    await handleCommand('logout', [], run.ctx);
    expect(run.logout).not.toBeNull();
    return run as Run & { logout: NonNullable<Run['logout']> };
  };

  it('an empty registry from a providers.json: /login and /logout say the file\'s sentence (wider than 72 cells) in the chat (loginMenu.ts:124, :210)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-login-say-'));
    try {
      const file = join(dir, 'providers.json');
      writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers: [] }));
      resetProviderSource();
      expect((await reloadProviders(file, { reconcile: false })).status).toBe('applied');
      const sentence = `${file} lists no provider that Codeep can use. Add one to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`;
      expect(emptyRegistrySentence()).toBe(sentence);
      for (const command of ['login', 'logout']) {
        const run = makeRun();
        await handleCommand(command, [], run.ctx);
        expect(run.notices, command).toEqual([]);
        expect(chatOf(run), command).toEqual([sentence]);
      }
    } finally {
      resetProviderSource();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auth none with the switch: a name of 38 cells makes 72, a toast; 39 makes 73, a system message (loginMenu.ts:174)', async () => {
    for (const [name, toast] of [['N'.repeat(38), true], ['N'.repeat(39), false]] as const) {
      const NK = bare('nk-x', { name, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://nk-host.example.test:11434/v1', auth: 'none' }] });
      setProviderSource(sourceOf([...ALL, NK]));
      config.set('provider', 'other-x');
      const run = await openLogin();
      const pressed = press(run, 'nk-x');
      await run.login.callback(pressed.closed!);
      const sentence = `${name} needs no API key. Switched to it.`;
      expect(run.notices, name).toEqual(toast ? [sentence] : []);
      expect(chatOf(run), name).toEqual(toast ? [] : [sentence]);
      expect(config.get('provider')).toBe('nk-x');
    }
  });

  it('the switch cannot be written after all: the sentence (always wider than 72 cells) is in the chat, nothing is written (loginMenu.ts:171)', async () => {
    // the registry stops offering a stored protocol for the provider between the list and the switch (a reload while the key is read): switchTo refuses
    const realOrigin = configIndex.keyOriginOf;
    const realDefault = registry.defaultStoredProtocol;
    vi.spyOn(configIndex, 'keyOriginOf').mockImplementation((id: string) => (id === 'keyed-x' ? 'https://keyed-x.example.test' : realOrigin(id)));
    vi.spyOn(registry, 'defaultStoredProtocol').mockImplementation((id: string) => (id === 'keyed-x' ? undefined : realDefault(id)));
    const run = await openLogin();
    const pressed = press(run, 'keyed-x', 'sk-keyed-0123456789');
    await run.login.callback(pressed.closed!);
    expect(run.notices).toEqual([]);
    expect(chatOf(run)).toEqual([LOGIN_TEXT.couldNotSwitch('Name of keyed-x')]);
    expect(choice()).toEqual(['other-x', 'openai', 'kept-model']);
    expect(storedKeyOrigins('keyed-x')).toEqual([]);
  });

  it('the store refuses with a sentence wider than 72 cells: in the chat; a short one stays a toast (loginMenu.ts:200)', async () => {
    const long = 'The key was not saved: this session cannot save settings, and the system keychain is not available. Set it in the environment instead.';
    vi.spyOn(configIndex, 'setApiKey').mockRejectedValueOnce(new KeyNotStoredError(long)).mockRejectedValueOnce(new KeyNotStoredError('The key was not saved: short.'));
    config.set('provider', 'keyed-x');
    let run = await openLogin();
    await run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    expect(run.notices).toEqual([]);
    expect(chatOf(run)).toEqual([long]);
    run = await openLogin();
    await run.login.callback(press(run, 'keyed-x', 'sk-keyed-0123456789').closed!);
    expect(run.notices).toEqual(['The key was not saved: short.']);
    expect(chatOf(run)).toEqual([]);
  });

  it('a key the keychain will not remove: the sentence (always wider than 72 cells) is in the chat (loginMenu.ts:267)', async () => {
    await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
    vi.spyOn(configIndex, 'clearApiKey').mockResolvedValue(false);
    const run = await openLogoutRun();
    await run.logout.callback('keyed-x');
    expect(run.notices).toEqual([]);
    expect(chatOf(run)).toEqual(['Could not remove the stored key for Name of keyed-x \u{2014} still logged in. Delete the "codeep" item from your system keychain, then run /logout again.']);
  });

  it('"Logged out from <name>": a name of 56 cells makes 72, a toast; 57 makes 73, a system message (loginMenu.ts:275)', async () => {
    for (const [name, toast] of [['L'.repeat(56), true], ['L'.repeat(57), false]] as const) {
      setProviderSource(sourceOf([...ALL, bare('long-x', { name })]));
      await setApiKey('sk-long-0123456789', 'long-x', 'https://long-x.example.test');
      const run = await openLogoutRun();
      await run.logout.callback('long-x');
      const sentence = `Logged out from ${name}`;
      expect(run.notices, name).toEqual(toast ? [sentence] : []);
      expect(chatOf(run), name).toEqual(toast ? [] : [sentence]);
      expect(storedKeyOrigins('long-x')).toEqual([]);
    }
  });

  it('"Switched to <name>" after /logout of the provider in use: a name of 60 cells makes 72, a toast; 61 makes 73, a system message (loginMenu.ts:290)', async () => {
    for (const [name, toast] of [['S'.repeat(60), true], ['S'.repeat(61), false]] as const) {
      setProviderSource(sourceOf([KEYED, bare('next-x', { name })]));
      config.set('provider', 'keyed-x');
      await setApiKey('sk-keyed-0123456789', 'keyed-x', 'https://keyed-x.example.test');
      await setApiKey('sk-next-0123456789', 'next-x', 'https://next-x.example.test');
      const run = await openLogoutRun();
      await run.logout.callback('keyed-x');
      const sentence = `Switched to ${name}`;
      expect(run.notices, name).toEqual(toast ? ['Logged out from Name of keyed-x', sentence] : ['Logged out from Name of keyed-x']);
      expect(chatOf(run), name).toEqual(toast ? [] : [sentence]);
      expect(config.get('provider')).toBe('next-x');
      await clearApiKey('next-x');
    }
  });
});
