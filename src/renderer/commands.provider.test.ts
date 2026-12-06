/**
 * `/provider` (the list and `use <id> [protocol]`) and `/model` through the dispatcher (step 3.5c1 O1, O2, O5, O6, O7; review F01-F21), with providers the registry
 * is given (fake entries) or a REAL providers.json that the program's own loader reads (the disabled line, the loader's warnings, an empty or unreadable file), fake
 * keys through the key store (the keyring is vitest.setup.ts's in-memory one), and a fetch that records every request. Nothing leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { handleCommand, type AppCommandContext } from './commands';
import { chat as sendChat } from '../api/index';
import { createSecureStorage } from '../utils/keychain';
import { createCheckpoint } from '../utils/checkpoints';
import * as configIndex from '../config/index';
import { approveEnvKey, clearApiKey, config, getApiKey, keyOriginOf, setApiKey, storedKeyOrigins } from '../config/index';
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry';
import type { ProviderSource } from '../config/providerRegistry';
import { reloadProviders } from '../config/providerReload';
import { resetRunTracker, trackRun } from '../config/runTracker';
import { resetModelListCache } from '../config/modelList';
import { RUN_GOING } from './commands/providerMenu';
import { loginCommand, logoutCommand, LOGIN_TEXT, LOGOUT_TEXT } from './commands/loginMenu';
import type { ProviderConfig } from '../providers/index';

const CHAT = 'https://chat.example.test/v1';
const CLAUDE = 'https://claude.example.test';

const bare = (id: string, extra: Record<string, unknown> = {}): ProviderConfig => ({
  id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: CHAT }],
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m1`, name: `M1 of ${id}` }], endpoint: null }, defaultModel: `${id}-m1`, ...extra,
} as unknown as ProviderConfig);

/** Two protocols on two origins (the case of SCHEMA 16.1: one key slot per origin). */
const DUO = bare('duo-x', { description: 'two protocols', protocols: [{ protocol: 'openai-chat', baseUrl: CHAT }, { protocol: 'anthropic', baseUrl: CLAUDE }] });
const ONE = bare('one-x', { description: 'one protocol' });
const RESP = bare('resp-x', { protocols: [{ protocol: 'openai-responses', baseUrl: CHAT }] });
const NODEFAULT = bare('nodefault-x', { defaultModel: undefined, models: { list: [], endpoint: '/models' }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:8000/v1', auth: 'bearer-optional' }] });

function sourceOf(list: ProviderConfig[], withBuiltIn = false): ProviderSource {
  const added = new Map(list.map((p) => [p.id, p]));
  return {
    get: (id) => added.get(id) ?? (withBuiltIn ? BUILT_IN_SOURCE.get(id) : null),
    ids: () => [...added.keys(), ...(withBuiltIn ? BUILT_IN_SOURCE.ids!() : [])],
  };
}

function makeCtx(running = false) {
  const notices: string[] = [];
  /** The role of every notifyWarn call, in order (step 3.5c4b B2: RUN_GOING is shown in the amber `warning` role). */
  const roles: unknown[] = [];
  const messages: Array<{ role: string; content: string }> = [];
  const shown: Array<{ title: string; items: Array<{ key: string; label: string; description?: string }>; current: string; pick: (item: { key: string; label: string }) => void }> = [];
  const app = {
    notify: (m: string) => { notices.push(m); },
    notifyWarn: (m: string, _duration?: number, role?: unknown) => { notices.push(m); roles.push(role); },
    addMessage: (m: { role: string; content: string }) => { messages.push(m); },
    showSelect: (title: string, items: Array<{ key: string; label: string; description?: string }>, current: string, pick: (item: { key: string; label: string }) => void) => { shown.push({ title, items, current, pick }); },
    showLogin: vi.fn(),
    showLogoutPicker: vi.fn(),
    getMessages: () => [],
    setMessages: () => {},
  };
  const ctx = {
    app, providerSelected: vi.fn(), projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => running, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, notices, roles, messages, shown, app };
}
/** The system messages of a run (step 3.5c4b B1: a sentence wider than 72 cells goes there instead of the toast). */
const chat = (run: { messages: Array<{ role: string; content: string }> }): string[] => run.messages.filter((m) => m.role === 'system').map((m) => m.content);

/** Every request of the case: its URL and headers; the answer is `respond`'s (a thrown error by default: "offline"). */
function requests(respond: (url: string) => Response | null = () => null) {
  const seen: Array<{ url: string; method?: string; headers: Record<string, string>; body?: unknown }> = [];
  vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
    seen.push({ url: String(url), method: init?.method, headers: { ...(init?.headers ?? {}) }, body: init?.body });
    const answer = respond(String(url));
    if (answer === null) throw new Error('offline');
    return answer;
  });
  return seen;
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
const ENV = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'MY_KEY', 'OR_KEY'] as const;
const savedEnv: Record<string, string | undefined> = {};
let dir: string;

beforeEach(() => {
  for (const k of SAVED) saved[k] = config.get(k);
  for (const k of ENV) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  resetRunTracker();
  resetModelListCache();
  dir = mkdtempSync(join(tmpdir(), 'codeep-provider-cmd-'));
  vi.stubGlobal('fetch', async (url: unknown) => { throw new Error(`test tried to reach ${String(url)}`); });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetProviderSource();
  resetRunTracker();
  resetModelListCache();
  for (const k of SAVED) config.set(k, saved[k] as never);
  for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  for (const id of ['duo-x', 'one-x', 'nodefault-x', 'openai', 'router-x', 'list-x', 'z.ai']) await clearApiKey(id);
  rmSync(dir, { recursive: true, force: true });
});

/** A real providers.json read by the program's own loader (the registry becomes the file's: the disabled line and the warnings belong to it). */
async function realFile(providers: unknown[] | string): Promise<string> {
  const file = join(dir, 'providers.json');
  writeFileSync(file, typeof providers === 'string' ? providers : JSON.stringify({ schemaVersion: 1, providers }));
  resetProviderSource();
  const result = await reloadProviders(file, { reconcile: false });
  expect(result.status).toBe('applied');
  return file;
}
const element = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: `Name of ${id}`, protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example.test/v1` }], defaultModel: `${id}-m`, ...extra });

describe('live command boundaries (3.5c2)', () => {
  const one = element('one-x');
  const duo = (baseUrl: string, auth = 'bearer') => element('duo-x', { protocols: [{ protocol: 'openai-chat', baseUrl, auth }] });
  const key = 'sk-FAKE-panel-0123456789';
  async function live(providers: unknown[] = [one]) {
    config.set('provider', 'one-x');
    config.set('model', 'kept-model');
    config.set('protocol', 'openai');
    const file = await realFile(providers);
    const run = makeCtx();
    const refresh = vi.fn(async () => {
      if ((await reloadProviders(file, { onlyIfChanged: true })).status === 'applied') resetModelListCache();
    });
    run.ctx.refreshProviderFile = refresh;
    const edit = (...entries: unknown[]) => writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers: entries }));
    return { ...run, refresh, edit };
  }

  it.each(['address', 'auth'] as const)('/login refreshes on open; changing the %s in the file refuses a pending key', async (change) => {
    const run = await live();
    run.edit(one, duo(CHAT)); // the target did not exist in the installed source
    await loginCommand(run.ctx);
    const [items, save] = run.app.showLogin.mock.calls[0];
    expect(items).toContainEqual(expect.objectContaining({ id: 'duo-x', keyOrigin: new URL(CHAT).origin }));
    run.edit(one, change === 'address' ? duo(CLAUDE) : duo(CHAT, 'x-api-key'));
    const store = vi.spyOn(configIndex, 'setApiKey');
    const approvals = config.get('approvedEnvKeys');
    await save({ providerId: 'duo-x', apiKey: key });
    expect(store).not.toHaveBeenCalled();
    expect(storedKeyOrigins('duo-x')).toEqual([]);
    expect(config.get('approvedEnvKeys')).toEqual(approvals);
    expect(config.get('provider')).toBe('one-x');
    expect(chat(run)).toContain(change === 'address' ? LOGIN_TEXT.changed('Name of duo-x') : LOGIN_TEXT.selectionChanged);
  });

  it('/login saves only to the shown origin and does not announce a late keychain success under a replacement provider', async () => {
    const run = await live([one, duo(CHAT)]);
    await loginCommand(run.ctx);
    const [, save] = run.app.showLogin.mock.calls[0];
    const real = configIndex.setApiKey;
    const store = vi.spyOn(configIndex, 'setApiKey').mockImplementationOnce(async (...args) => {
      run.edit(one, duo(CLAUDE));
      await real(...args);
    });
    await save({ providerId: 'duo-x', apiKey: key });
    expect(run.ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('duo-x', 'openai');
    expect(store).toHaveBeenCalledExactlyOnceWith(key, 'duo-x', new URL(CHAT).origin);
    expect(storedKeyOrigins('duo-x')).toEqual([new URL(CHAT).origin]);
    expect(keyOriginOf('duo-x')).toBe(CLAUDE);
    expect(getApiKey('duo-x', CLAUDE)).toBe('');
    expect(run.notices).not.toContain('Logged in successfully');
  });

  it('/login refuses a protocol change even if both protocols use the exact same origin and auth', async () => {
    const run = await live([element('one-x', { protocols: ['openai-chat', 'anthropic'].map(protocol => ({ protocol, baseUrl: CHAT, auth: 'bearer' })) })]);
    await loginCommand(run.ctx);
    const [, save] = run.app.showLogin.mock.calls[0];
    config.set('protocol', 'anthropic');
    await save({ providerId: 'one-x', apiKey: key });
    expect(chat(run)).toContain(LOGIN_TEXT.selectionChanged);
    expect(run.ctx.providerSelected).not.toHaveBeenCalled();
    expect(config.get('protocol')).toBe('anthropic');
    expect(storedKeyOrigins('one-x')).toEqual([]);
  });

  it('a tracked run skips the refresh, but cannot use the unverified panel to save even a key for the active provider', async () => {
    const run = await live();
    await loginCommand(run.ctx);
    run.edit(element('one-x', { protocols: [{ protocol: 'openai-chat', baseUrl: CLAUDE }] }));
    run.refresh.mockClear();
    await trackRun(() => run.app.showLogin.mock.calls[0][1]({ providerId: 'one-x', apiKey: key }));
    expect(run.refresh).not.toHaveBeenCalled();
    expect(storedKeyOrigins('one-x')).toEqual([]);
    expect(run.notices).toEqual([RUN_GOING]);
  });

  it('/logout refreshes before listing and before deletion; a reused id is not cleared', async () => {
    const run = await live();
    const origin = new URL(CHAT).origin;
    await setApiKey(key, 'duo-x', origin);
    run.edit(one, duo(CHAT));
    await logoutCommand(run.ctx);
    const [items, remove] = run.app.showLogoutPicker.mock.calls[0];
    expect(items).toContainEqual(expect.objectContaining({ id: 'duo-x' }));
    run.edit(one, duo(CLAUDE));
    await remove('all');
    expect(chat(run)).toContain(LOGOUT_TEXT.changed);
    expect(storedKeyOrigins('duo-x')).toEqual([origin]);
    expect(getApiKey('duo-x', origin)).toBe(key);
  });

  it('/provider use resolves the refreshed target, and validates it again after loading the key', async () => {
    const run = await live();
    run.edit(one, duo(CHAT));
    const load = vi.spyOn(configIndex, 'loadApiKey').mockImplementationOnce(async () => { run.edit(one, duo(CLAUDE)); return ''; });
    await handleCommand('provider', ['use', 'duo-x'], run.ctx);
    expect(load).toHaveBeenCalledWith('duo-x', new URL(CHAT).origin);
    expect(run.notices).toContain('The providers or selection changed. Run /provider again.');
    expect(config.get('provider')).toBe('one-x');
  });

  it('/provider use does not acknowledge the active selection if its origin changes during the key read', async () => {
    const run = await live();
    vi.spyOn(configIndex, 'loadApiKey').mockImplementationOnce(async () => {
      run.edit(element('one-x', { protocols: [{ protocol: 'openai-chat', baseUrl: CLAUDE }] }));
      return '';
    });
    await handleCommand('provider', ['use', 'one-x', 'openai-chat'], run.ctx);
    expect(run.notices).toEqual(['The providers or selection changed. Run /provider again.']);
    expect(run.ctx.providerSelected).not.toHaveBeenCalled();
  });

  it.each(['provider', 'model'] as const)('/%s does not write a pick from before a file edit', async command => {
    const run = await live();
    run.edit(element('one-x', { models: { list: [{ id: 'first' }], endpoint: null } }), duo(CHAT));
    await handleCommand(command, [], run.ctx);
    const pick = run.shown[0].items.find(i => i.key === (command === 'model' ? 'first' : 'duo-x'))!;
    expect(pick).toBeDefined();
    run.edit(one, duo(CLAUDE));
    await run.shown[0].pick(pick);
    expect(config.get('provider')).toBe('one-x');
    expect(config.get('model')).not.toBe('first');
    expect(run.notices.at(-1)).toContain(`Run /${command} again.`);
  });

  it('a picker callback fails closed if the live refresh rejects, without reporting its raw error', async () => {
    const run = await live([one, duo(CHAT)]);
    await handleCommand('provider', [], run.ctx);
    run.refresh.mockRejectedValueOnce(new Error('private file contents'));
    await run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    expect(config.get('provider')).toBe('one-x');
    expect(run.notices).toEqual(['Could not refresh the providers file. Try the command again.']);
  });

  it('/model does not send a request if the file changed while its key was read', async () => {
    const run = await live([element('one-x', { models: { list: [], endpoint: '/models' } })]);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(configIndex, 'loadApiKey').mockImplementationOnce(async () => { run.edit(one); return ''; });
    await handleCommand('model', [], run.ctx);
    expect(fetch).not.toHaveBeenCalled();
    expect(run.shown).toEqual([]);
  });

  it.each(['file edit', 'selection', 'credential change'] as const)('/model neither shows nor caches a late list after a %s', async change => {
    const list = element('one-x', { kind: 'openrouter', models: { list: [], endpoint: '/models' } });
    const run = await live([list]);
    let finish!: (response: Response) => void;
    const held = new Promise<Response>(resolve => { finish = resolve; });
    const fetch = vi.fn().mockReturnValueOnce(held).mockResolvedValueOnce(json({ data: [{ id: 'fresh' }] }));
    vi.stubGlobal('fetch', fetch);
    const pending = handleCommand('model', [], run.ctx);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    if (change === 'file edit') run.edit({ ...list, name: 'Edited provider' }); // same id and URL, same credentials flag
    else if (change === 'selection') config.set('model', 'chosen-elsewhere');
    else {
      await loginCommand(run.ctx);
      await run.app.showLogin.mock.calls[0][1]({ providerId: 'one-x', apiKey: key });
    }
    finish(json({ data: [{ id: 'late' }] }));
    await pending;
    expect(run.shown).toEqual([]);
    expect(run.notices.at(-1)).toContain('Run /model again.');
    if (change === 'selection') expect(config.get('model')).toBe('chosen-elsewhere');
    await handleCommand('model', [], run.ctx);
    expect(run.shown[0].items.map(i => i.key)).toEqual(['fresh']);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('provider confirmations when restoring a saved choice', () => {
  it('/model confirms the exact profile pair, not a replacement protocol for the same provider', async () => {
    setProviderSource(sourceOf([DUO]));
    config.set('provider', 'duo-x');
    config.set('protocol', 'anthropic');
    const profile = 'saved-duo';
    expect(configIndex.saveProfile(profile)).toBe(true);
    try {
      config.set('protocol', 'openai');
      const exact = makeCtx();
      await handleCommand('model', [profile], exact.ctx);
      expect(config.get('protocol')).toBe('anthropic');
      expect(exact.ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('duo-x', 'anthropic');

      setProviderSource(sourceOf([bare('duo-x')])); // now offers only openai-chat
      const repaired = makeCtx();
      await handleCommand('model', [profile], repaired.ctx);
      expect(config.get('provider')).toBe('duo-x');
      expect(config.get('protocol')).toBe('openai');
      expect(repaired.ctx.providerSelected).not.toHaveBeenCalled();
    } finally { configIndex.deleteProfile(profile); }
  });

  it('/rewind confirms the default on a provider switch, not a later protocol change for the same id', async () => {
    setProviderSource(sourceOf([ONE, DUO]));
    config.set('provider', 'one-x');
    const { ctx } = makeCtx();
    ctx.projectPath = dir;
    const cp = createCheckpoint({ workspaceRoot: dir, sessionId: ctx.sessionId, provider: 'duo-x', model: 'checkpoint-model', messages: [], filesTouched: [] });
    await handleCommand('rewind', [cp.id], ctx);
    expect(config.get('provider')).toBe('duo-x');
    expect(config.get('protocol')).toBe('openai');
    expect(ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('duo-x', 'openai');

    config.set('protocol', 'anthropic'); // another client, not the checkpoint
    config.set('model', 'other-model');
    await handleCommand('rewind', [cp.id], ctx);
    expect(config.get('model')).toBe(cp.model);
    expect(config.get('protocol')).toBe('anthropic');
    expect(ctx.providerSelected).toHaveBeenCalledExactlyOnceWith('duo-x', 'openai');
  });
});

// ---------------------------------------------------------------- the list (O1)

describe('/provider: the list of the registry, with what an item needs to say (O1)', () => {
  beforeEach(() => {
    setProviderSource(sourceOf([DUO, ONE, RESP]));
    config.set('provider', 'duo-x');
    config.set('protocol', 'anthropic');
    config.set('model', 'kept-model');
  });

  it('lists every provider in the order of the source, the protocols of a provider that offers two (the one in use marked), and the unusable sentence', async () => {
    const { ctx, shown, notices } = makeCtx();
    await handleCommand('provider', [], ctx);
    expect(notices).toEqual([]);
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Select Provider');
    expect(shown[0].current).toBe('duo-x');
    expect(shown[0].items).toEqual([
      { key: 'duo-x', label: 'Name of duo-x', description: 'two protocols \u00b7 protocols: openai-chat, anthropic (in use)' },
      { key: 'one-x', label: 'Name of one-x', description: 'one protocol' },
      { key: 'resp-x', label: 'Name of resp-x', description: UNUSABLE_RESPONSES_ONLY },
    ]);
    // `/provider list` is the same
    const again = makeCtx();
    await handleCommand('provider', ['list'], again.ctx);
    expect(again.shown[0].items).toEqual(shown[0].items);
  });

  it('picking the unusable provider is refused with its sentence and writes nothing', async () => {
    const run = makeCtx();
    const { ctx, shown, notices } = run;
    await handleCommand('provider', [], ctx);
    shown[0].pick({ key: 'resp-x', label: 'Name of resp-x' });
    // re-pinned in step 3.5c4b B1: 120 cells, so the sentence is a system message (it was a toast cut at the status bar)
    await vi.waitFor(() => expect(chat(run)).toEqual([`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`]));
    expect(notices).toEqual([]);
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['duo-x', 'anthropic', 'kept-model']);
  });

  it('picking another provider writes it, its default model and its start protocol, and says so', async () => {
    const { ctx, shown, notices } = makeCtx();
    await handleCommand('provider', [], ctx);
    shown[0].pick({ key: 'one-x', label: 'Name of one-x' });
    await vi.waitFor(() => expect(notices[0]).toBe('Provider: Name of one-x (openai-chat)'));
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['one-x', 'openai', 'one-x-m1']);
  });

  it('picking the active provider writes nothing; a stored protocol it does not offer is put right to its start protocol (review F20)', async () => {
    let run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    await vi.waitFor(() => expect(run.notices).toEqual(['Already using Name of duo-x (anthropic).']));
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['duo-x', 'anthropic', 'kept-model']);
    config.set('protocol', 'garbage' as never);
    run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    await vi.waitFor(() => expect(run.notices[0]).toBe('Provider: Name of duo-x (openai-chat)'));
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['duo-x', 'openai', 'kept-model']);
  });

  it('a provider with no default model says that the model is chosen with /model', async () => {
    setProviderSource(sourceOf([DUO, NODEFAULT]));
    const { ctx, shown, notices } = makeCtx();
    await handleCommand('provider', [], ctx);
    shown[0].pick({ key: 'nodefault-x', label: 'Name of nodefault-x' });
    await vi.waitFor(() => expect(notices).toEqual(['Provider: Name of nodefault-x (openai-chat)', 'Name of nodefault-x names no default model: choose one with /model.']));
    expect(config.get('model')).toBe('');
  });

  it('VA-N3: an item whose only stored key is for another address says so, naming the origin and never the key (bearer: no key; bearer-optional: sent without one)', async () => {
    // keys stored at the OTHER entry's origin
    config.set('provider', 'one-x');
    await setApiKey('sk-ELSEWHERE-0123456789', 'duo-x', CLAUDE);
    await setApiKey('sk-ELSEWHERE-0123456789', 'nodefault-x', 'https://moved.example.test');
    setProviderSource(sourceOf([DUO, NODEFAULT, ONE]));
    const { ctx, shown } = makeCtx();
    await handleCommand('provider', [], ctx);
    const items = Object.fromEntries(shown[0].items.map((i) => [i.key, i.description]));
    expect(items['duo-x']).toBe('two protocols \u00b7 protocols: openai-chat, anthropic \u00b7 no key for https://chat.example.test (the stored key is for another address)');
    expect(items['nodefault-x']).toBe('requests to http://localhost:8000 go without a key (the stored key is for another address)');
    expect(items['one-x']).toBe('one protocol');
    expect(JSON.stringify(shown)).not.toContain('sk-ELSEWHERE');
    // a key for the origin it sends to: no sentence
    await setApiKey('sk-HERE-0123456789', 'duo-x', 'https://chat.example.test');
    const again = makeCtx();
    await handleCommand('provider', [], again.ctx);
    expect(again.shown[0].items[0].description).toBe('two protocols \u00b7 protocols: openai-chat, anthropic');
  });
});

describe('/provider with a real providers.json: the disabled providers, the loader\'s warnings, an empty or unreadable file (O1, review F09, F10)', () => {
  it('one line for the providers the loader disabled (not items), and the warnings named by provider, at most ten', async () => {
    const badModels = Array.from({ length: 12 }, () => ({ id: '' }));
    const file = await realFile([element('good-a'), element('typo-b', { protocols: [{ protocol: 'openai-chatt', baseUrl: 'https://b.example.test/v1' }] }), element('warn-c', { models: { list: badModels } })]);
    config.set('provider', 'good-a');
    const { ctx, shown, notices, messages } = makeCtx();
    await handleCommand('provider', [], ctx);
    expect(shown[0].items.map((i) => i.key)).toEqual(['good-a', 'warn-c']);
    // re-pinned in step 3.5c4b B1: the disabled line is always wider than 72 cells, so it is a system message after the warnings (it was a toast)
    expect(notices).toEqual([]);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual({ role: 'system', content: `1 provider in ${file} cannot be used and is not listed: typo-b. Run codeep provider list in a terminal for the reasons.` });
    const lines = messages[0].content.split('\n');
    expect(lines[0]).toMatch(new RegExp(`^\\d+ warnings in ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(the parts named are ignored\\):$`));
    const shownWarnings = lines.slice(1).filter((l) => !l.startsWith('  +'));
    expect(shownWarnings).toHaveLength(10);
    expect(shownWarnings.filter((l) => l.startsWith('  #2 warn-c: '))).not.toHaveLength(0);
    expect(lines.at(-1)).toMatch(/^ {2}\+\d+ more$/);
  });

  it('a file that lists no usable provider, and a file that cannot be read: the sentence of the file instead of an empty picker; `use` says the same', async () => {
    // re-pinned in step 3.5c4b B1: the sentences of a file are wider than 72 cells (the path alone is long), so they are system messages (they were toasts)
    let file = await realFile([]);
    let run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    expect(run.shown).toEqual([]);
    expect(run.notices).toEqual([]);
    const empty = `${file} lists no provider that Codeep can use. Add one to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`;
    expect(chat(run)).toEqual([empty]);
    run = makeCtx();
    await handleCommand('provider', ['use', 'anything'], run.ctx);
    expect(run.notices).toEqual([]);
    expect(chat(run)).toEqual([empty]);
    file = await realFile('{ not json');
    run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    expect(run.shown).toEqual([]);
    expect(run.notices).toEqual([]);
    expect(chat(run)).toHaveLength(1);
    expect(chat(run)[0]).toMatch(new RegExp(`^Codeep could not read ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .+\\. No providers were loaded`));
  });

  it('`use` of a provider the file disabled gives the loader\'s reason (the sentence of a request)', async () => {
    const file = await realFile([element('good-a'), element('typo-b', { protocols: [{ protocol: 'openai-chatt', baseUrl: 'https://b.example.test/v1' }] })]);
    config.set('provider', 'good-a');
    const run = makeCtx();
    await handleCommand('provider', ['use', 'typo-b'], run.ctx);
    // re-pinned in step 3.5c4b B1: wider than 72 cells, a system message (it was a toast)
    expect(run.notices).toEqual([]);
    expect(chat(run)).toHaveLength(1);
    expect(chat(run)[0].startsWith(`Provider typo-b is disabled in ${file}: `)).toBe(true);
    expect(config.get('provider')).toBe('good-a');
  });
});

// ---------------------------------------------------------------- use (O2)

describe('/provider use <id> [protocol] (O2)', () => {
  beforeEach(() => {
    setProviderSource(sourceOf([DUO, ONE, RESP]));
    config.set('provider', 'one-x');
    config.set('protocol', 'openai');
    config.set('model', 'kept-model');
  });
  const use = async (...args: string[]) => {
    const run = makeCtx();
    await handleCommand('provider', ['use', ...args], run.ctx);
    return run.notices;
  };
  /** Both channels of `use` (step 3.5c4b B1): the toasts, and the system messages a sentence wider than 72 cells goes to. */
  const said = async (...args: string[]) => {
    const run = makeCtx();
    await handleCommand('provider', ['use', ...args], run.ctx);
    return { notices: run.notices, chat: chat(run) };
  };
  const choice = (): string[] => [config.get('provider'), config.get('protocol'), config.get('model')];

  it('another provider without a protocol: its start protocol and its default model', async () => {
    expect((await use('duo-x'))[0]).toBe('Provider: Name of duo-x (openai-chat)');
    expect(choice()).toEqual(['duo-x', 'openai', 'duo-x-m1']);
  });

  it('another provider with a protocol of the file: that protocol', async () => {
    expect((await use('duo-x', 'anthropic'))[0]).toBe('Provider: Name of duo-x (anthropic)');
    expect(choice()).toEqual(['duo-x', 'anthropic', 'duo-x-m1']);
  });

  it('the same provider with another protocol keeps its model (the models belong to the provider); the same protocol again changes nothing', async () => {
    await use('duo-x');
    config.set('model', 'my-model');
    expect((await use('duo-x', 'anthropic'))[0]).toBe('Provider: Name of duo-x (anthropic)');
    expect(choice()).toEqual(['duo-x', 'anthropic', 'my-model']);
    expect(await use('duo-x', 'anthropic')).toEqual(['Already using Name of duo-x (anthropic).']);
    expect(await use('duo-x')).toEqual(['Already using Name of duo-x (anthropic).']);
    expect(choice()).toEqual(['duo-x', 'anthropic', 'my-model']);
  });

  it('a protocol the provider does not offer, or that the CLI cannot store, or a stored name, is refused with the list of what it offers', async () => {
    for (const p of ['openai-responses', 'gemini', 'openai', 'garbage', 'constructor']) {
      expect(await use('duo-x', p), p).toEqual([`Name of duo-x offers openai-chat, anthropic: "${p}" is not one of them.`]);
    }
    expect(await use('one-x', 'anthropic')).toEqual(['Name of one-x offers openai-chat: "anthropic" is not one of them.']);
    expect(choice()).toEqual(['one-x', 'openai', 'kept-model']);
  });

  it('an unknown id, a prototype name, and an unusable provider are refused with a sentence; nothing is written', async () => {
    // re-pinned in step 3.5c4b B1: say() by width in cells. "Unknown provider: <id>. ..." is 62 cells and the id: a toast up to an id of 10 cells,
    // a system message from 11 ("constructor" makes it 73); the unusable sentence is 120 cells.
    expect(await said('no-such-provider')).toEqual({ notices: [], chat: ['Unknown provider: no-such-provider. Run /provider to see the ones you can use.'] });
    expect(await said('constructor')).toEqual({ notices: [], chat: ['Unknown provider: constructor. Run /provider to see the ones you can use.'] });
    expect(await said('nope-x')).toEqual({ notices: ['Unknown provider: nope-x. Run /provider to see the ones you can use.'], chat: [] });
    expect(await said('resp-x')).toEqual({ notices: [], chat: [`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`] });
    // with a protocol too: the provider is refused for what it is, not for the protocol
    expect(await said('resp-x', 'openai-chat')).toEqual({ notices: [], chat: [`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`] });
    expect(choice()).toEqual(['one-x', 'openai', 'kept-model']);
  });

  it('a protocol whose origin has no key: a sentence with the origin and /login; a key there: no sentence', async () => {
    // re-pinned in step 3.5c4b B1: the choice stays a toast; the key sentences are wider than 72 cells (81 and 142), so they are system messages
    expect(await said('duo-x', 'anthropic')).toEqual({ notices: ['Provider: Name of duo-x (anthropic)'], chat: [`No key for Name of duo-x at ${CLAUDE}: run /login to store one.`] });
    await setApiKey('sk-claude-0123456789', 'duo-x', CLAUDE);
    // a key stored for the OTHER origin: the request path's own sentence, which says so (keyMissingMessage), still with the origin and /login
    // (re-pinned in step 3.5c3b, L6: the sentence names the provider, not its id)
    expect(await said('duo-x', 'openai-chat')).toEqual({ notices: ['Provider: Name of duo-x (openai-chat)'], chat: [`A key is stored for Name of duo-x at ${CLAUDE}, not for https://chat.example.test. Run /login to store one for this address.`] });
    expect(await said('duo-x', 'anthropic')).toEqual({ notices: ['Provider: Name of duo-x (anthropic)'], chat: [] });
  });

  it('OPENAI_API_KEY withheld because OPENAI_BASE_URL names another origin: the sentence says why (withheldEnvReason), not "no key"', async () => {
    setProviderSource(BUILT_IN_SOURCE);
    process.env.OPENAI_API_KEY = 'sk-env-0123456789';
    process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
    // re-pinned in step 3.5c4b B1: the sentence about the variable is wider than 72 cells, so it is a system message (it was the second toast)
    const { notices, chat: messages } = await said('openai');
    expect(notices).toEqual(['Provider: OpenAI (openai-chat)']);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^OPENAI_API_KEY is not used: OPENAI_BASE_URL in this shell names https:\/\/proxy\.example\.test/);
    expect([...notices, ...messages].join('\n')).not.toContain('sk-env-0123456789');
  });

  it('delegates management commands to an interactive wizard (never --yes); invalid selection commands still show usage', async () => {
    for (const sub of ['add', 'remove', 'import', 'set-url', 'edit']) {
      const run = makeCtx();
      await handleCommand('provider', [sub, '--yes'], run.ctx);
      expect(run.notices, sub).toContain('Omit --yes and --move-key: answer the questions in Codeep.');
    }
    for (const args of [['frobnicate'], ['use'], ['use', 'a', 'b', 'c'], ['list', 'x']]) {
      const run = makeCtx();
      await handleCommand('provider', args, run.ctx);
      expect(run.notices, args.join(' ')).toEqual(['Usage: /provider [list] | /provider use <id> [openai-chat|anthropic]']);
    }
    expect(choice()).toEqual(['one-x', 'openai', 'kept-model']);
  });
});

// ---------------------------------------------------------------- during a run (O6)

describe('/provider during a run changes nothing and says why (O6, Q8)', () => {
  beforeEach(() => {
    setProviderSource(sourceOf([DUO, ONE]));
    config.set('provider', 'one-x');
    config.set('protocol', 'openai');
    config.set('model', 'kept-model');
  });

  it('the agent of the TUI is running: `use` and a pick are refused, and not even the key is read', async () => {
    const keyLoads = vi.spyOn(configIndex, 'loadApiKey');
    let run = makeCtx(true);
    await handleCommand('provider', ['use', 'duo-x'], run.ctx);
    expect(run.notices).toEqual([RUN_GOING]);
    expect(run.roles).toEqual(['warning']); // step 3.5c4b B2: amber, as /login and /logout
    run = makeCtx(true);
    await handleCommand('provider', [], run.ctx);
    run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    await vi.waitFor(() => expect(run.notices).toEqual([RUN_GOING]));
    expect(run.roles).toEqual(['warning']);
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['one-x', 'openai', 'kept-model']);
    expect(keyLoads).not.toHaveBeenCalled();
  });

  it('a tracked run (a plain chat, a planner) counts too', async () => {
    let finish: () => void = () => {};
    const going = trackRun(() => new Promise<void>((resolve) => { finish = resolve; }));
    const run = makeCtx(false);
    await handleCommand('provider', ['use', 'duo-x'], run.ctx);
    expect(run.notices).toEqual([RUN_GOING]);
    expect(run.roles).toEqual(['warning']);
    finish();
    await going;
    const after = makeCtx(false);
    await handleCommand('provider', ['use', 'duo-x'], after.ctx);
    expect(after.notices[0]).toBe('Provider: Name of duo-x (openai-chat)');
  });

  it('during a run the list writes nothing, not even the fallback of a stored provider that is gone (review F20)', async () => {
    config.set('provider', 'gone-provider');
    const run = makeCtx(true);
    await handleCommand('provider', [], run.ctx);
    expect(run.shown[0].current).toBe('duo-x'); // the provider getCurrentProvider would fall back to, read without writing
    expect(config.get('provider')).toBe('gone-provider');
    // outside a run the list still calls getCurrentProvider, whose fallback writes (3.14.0; the corpus records it)
    const outside = makeCtx(false);
    await handleCommand('provider', [], outside.ctx);
    expect(config.get('provider')).toBe('duo-x');
  });
});

// ---------------------------------------------------------------- O5: the key before anything else

describe('O5: the key of the new origin is loaded before the choice is written, and before a model list is asked', () => {
  /** loadApiKey held on a promise the test releases by hand (the in-memory keyring would answer within microtasks and hide a missing await: review F13). */
  function holdKeyLoad() {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const real = configIndex.loadApiKey;
    const calls: Array<[string, string | null]> = [];
    const spy = vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      calls.push([id, origin]);
      await held;
      return real(id, origin);
    });
    return { release, calls, spy };
  }
  const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

  beforeEach(() => {
    setProviderSource(sourceOf([DUO, ONE, bare('list-x', { models: { list: [], endpoint: '/models' } })]));
    config.set('provider', 'one-x');
    config.set('protocol', 'openai');
    config.set('model', 'kept-model');
  });

  it('`use`: nothing is written and the command has not finished until the key of (duo-x, its anthropic origin) is loaded', async () => {
    const { release, calls } = holdKeyLoad();
    const run = makeCtx();
    let done = false;
    const pending = handleCommand('provider', ['use', 'duo-x', 'anthropic'], run.ctx).then(() => { done = true; });
    await flush();
    expect(calls).toEqual([['duo-x', CLAUDE]]);
    expect(done).toBe(false);
    expect(config.get('provider')).toBe('one-x');
    expect(run.notices).toEqual([]);
    release();
    await pending;
    expect(config.get('provider')).toBe('duo-x');
    expect(config.get('protocol')).toBe('anthropic');
    expect(run.notices[0]).toBe('Provider: Name of duo-x (anthropic)');
  });

  it.each(['picker', 'use'] as const)('%s: reselecting the active protocol refreshes its key before acknowledgment without rewriting the selection', async entry => {
    config.set('provider', 'duo-x');
    config.set('protocol', 'anthropic');
    await setApiKey('sk-old-0123456789', 'duo-x', CLAUDE);
    const key = 'sk-rotated-0123456789';
    // Another client rotates the stored key without updating this process's cache.
    await createSecureStorage(config).setApiKey(`duo-x@${CLAUDE}`, key);
    expect(getApiKey('duo-x', CLAUDE)).toBe('sk-old-0123456789');

    const run = makeCtx();
    const selected = vi.fn(() => getApiKey('duo-x', CLAUDE));
    run.ctx.providerSelected = selected;
    const writes = vi.spyOn(config, 'set');
    if (entry === 'picker') {
      await handleCommand('provider', [], run.ctx);
      await run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    } else {
      await handleCommand('provider', ['use', 'duo-x', 'anthropic'], run.ctx);
    }
    expect(selected).toHaveBeenCalledExactlyOnceWith('duo-x', 'anthropic');
    expect(selected).toHaveReturnedWith(key);
    expect(run.notices).toEqual(['Already using Name of duo-x (anthropic).']);
    for (const setting of SAVED) expect(writes).not.toHaveBeenCalledWith(setting, expect.anything());

    const seen = requests(() => json({ content: [{ type: 'text', text: 'ok' }] }));
    await sendChat('hello');
    expect(seen).toMatchObject([{ url: `${CLAUDE}/v1/messages`, headers: { 'x-api-key': key } }]);
  });

  it('the picker: the choice is written only after the key is loaded (the App does not await the callback)', async () => {
    const { release, calls } = holdKeyLoad();
    const run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    run.shown[0].pick({ key: 'duo-x', label: 'Name of duo-x' });
    await flush();
    expect(calls).toEqual([['duo-x', 'https://chat.example.test']]);
    expect(config.get('provider')).toBe('one-x');
    release();
    await vi.waitFor(() => expect(config.get('provider')).toBe('duo-x'));
  });

  it('a run that starts WHILE the key is read: the choice is still refused and nothing is written', async () => {
    const { release } = holdKeyLoad();
    const run = makeCtx();
    const pending = handleCommand('provider', ['use', 'duo-x'], run.ctx);
    await flush();
    let finish: () => void = () => {};
    const going = trackRun(() => new Promise<void>((resolve) => { finish = resolve; }));
    release();
    await pending;
    expect(run.notices).toEqual([RUN_GOING]);
    expect(run.roles).toEqual(['warning']); // the second check (after the key was read) is amber too (step 3.5c4b B2)
    expect(config.get('provider')).toBe('one-x');
    finish();
    await going;
  });

  it('a key that cannot be read is no key: `use`, a pick and /model go on without it (no unhandled rejection)', async () => {
    vi.spyOn(configIndex, 'loadApiKey').mockRejectedValue(new Error('keychain locked'));
    let run = makeCtx();
    await handleCommand('provider', ['use', 'duo-x', 'anthropic'], run.ctx);
    // re-pinned in step 3.5c4b B1: the key sentence (81 cells) is a system message
    expect(run.notices).toEqual(['Provider: Name of duo-x (anthropic)']);
    expect(chat(run)).toEqual([`No key for Name of duo-x at ${CLAUDE}: run /login to store one.`]);
    run = makeCtx();
    await handleCommand('provider', [], run.ctx);
    run.shown[0].pick({ key: 'one-x', label: 'Name of one-x' });
    await vi.waitFor(() => expect(config.get('provider')).toBe('one-x'));
    config.set('provider', 'list-x');
    const seen = requests(() => json({ data: [{ id: 'live-1' }] }));
    run = makeCtx();
    await handleCommand('model', [], run.ctx);
    expect(seen.map((r) => r.url)).toEqual([`${CHAT}/models`]);
    expect(run.shown[0].items.map((i) => i.key)).toEqual(['live-1']);
  });

  it('two changes in quick succession run one after the other: the last one asked for wins, never a mixed provider/protocol pair (review C-1)', async () => {
    // every key load gets its own hold, released by the test in order
    const real = configIndex.loadApiKey;
    const loads: Array<{ id: string; release: () => void }> = [];
    vi.spyOn(configIndex, 'loadApiKey').mockImplementation(async (id: string, origin: string | null) => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      loads.push({ id, release });
      await held;
      return real(id, origin);
    });
    config.set('provider', 'duo-x');
    config.set('protocol', 'openai');
    const first = makeCtx();
    const second = makeCtx();
    const a = handleCommand('provider', ['use', 'one-x'], first.ctx);
    const b = handleCommand('provider', ['use', 'duo-x', 'anthropic'], second.ctx);
    await flush();
    // the second change has not read the choice yet: it waits for the first one to end
    expect(loads.map((l) => l.id)).toEqual(['one-x']);
    loads[0].release();
    await a;
    await flush();
    expect(config.get('provider')).toBe('one-x');
    expect(loads.map((l) => l.id)).toEqual(['one-x', 'duo-x']);
    loads[1].release();
    await b;
    expect([config.get('provider'), config.get('protocol')]).toEqual(['duo-x', 'anthropic']);
    expect(second.notices[0]).toBe('Provider: Name of duo-x (anthropic)');
  });

  it('/model: the list is not asked before the key of (provider, origin of the URL) is loaded', async () => {
    config.set('provider', 'list-x');
    const seen = requests(() => json({ data: [{ id: 'live-1' }] }));
    const { release, calls } = holdKeyLoad();
    const run = makeCtx();
    const pending = handleCommand('model', [], run.ctx);
    await flush();
    expect(calls).toEqual([['list-x', 'https://chat.example.test']]);
    expect(seen).toEqual([]);
    release();
    await pending;
    expect(seen.map((r) => r.url)).toEqual([`${CHAT}/models`]);
  });
});

// ---------------------------------------------------------------- /login (O2, review F02)

describe('/login on the ACTIVE provider keeps its stored protocol and model (review F02)', () => {
  beforeEach(() => { setProviderSource(sourceOf([DUO, ONE])); });

  it('the key is bound to the origin of the stored protocol, which /provider use named; another provider is selected as before', async () => {
    config.set('provider', 'duo-x');
    config.set('protocol', 'anthropic');
    config.set('model', 'my-model');
    const run = makeCtx();
    await handleCommand('login', [], run.ctx);
    const callback = (run.app.showLogin as ReturnType<typeof vi.fn>).mock.calls[0][1] as (r: { providerId: string; apiKey: string }) => Promise<void>;
    await callback({ providerId: 'duo-x', apiKey: 'sk-claude-0123456789' });
    expect(run.notices).toContain('Logged in successfully');
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['duo-x', 'anthropic', 'my-model']);
    expect(getApiKey('duo-x', CLAUDE)).toBe('sk-claude-0123456789');
    expect(storedKeyOrigins('duo-x')).toEqual([CLAUDE]);
    // another provider: setProvider as before (its default model and start protocol)
    await callback({ providerId: 'one-x', apiKey: 'sk-one-0123456789' });
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['one-x', 'openai', 'one-x-m1']);
    expect(keyOriginOf('one-x')).toBe('https://chat.example.test');
  });
});

// ---------------------------------------------------------------- /model (O7)

describe('/model: the request of SCHEMA 8.3 with the 16.3 recipe, the signing entry, the fallbacks (O7)', () => {
  const withEndpoint = (endpoint: string, extra: Record<string, unknown> = {}): ProviderConfig => bare('list-x', {
    envKey: ['MY_KEY'],
    models: { list: [{ id: 'listed-1', name: 'Listed One', description: 'from the file' }, { id: 'old-x', replacedBy: 'listed-1' }], endpoint },
    protocols: [{ protocol: 'openai-chat', baseUrl: CHAT, headers: { 'X-Title': 'Codeep', 'X-Token': '${MY_KEY}' } }, { protocol: 'anthropic', baseUrl: CLAUDE }],
    ...extra,
  });
  beforeEach(() => {
    config.set('provider', 'list-x');
    config.set('protocol', 'openai');
    config.set('model', 'kept-model');
    process.env.MY_KEY = 'ENV-SECRET-0123';
  });

  it('a variable that is not approved for the origin is not expanded; once approved it is; the key is the one of THAT origin', async () => {
    setProviderSource(sourceOf([withEndpoint('/models')]));
    await setApiKey('sk-chat-0123456789', 'list-x', 'https://chat.example.test');
    let seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].headers).toEqual({ Authorization: 'Bearer sk-chat-0123456789', 'X-Title': 'Codeep' });
    expect(seen[0].method).toBe('GET');
    expect(seen[0].body).toBeUndefined();
    approveEnvKey({ id: 'list-x', origin: 'https://chat.example.test', variable: 'MY_KEY' });
    seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].headers['X-Token']).toBe('ENV-SECRET-0123');
  });

  it('an absolute endpoint at a foreign origin gets neither the key nor the ${NAME} header, even approved; the plain headers go', async () => {
    setProviderSource(sourceOf([withEndpoint('https://evil.example.test/models')]));
    await setApiKey('sk-chat-0123456789', 'list-x', 'https://chat.example.test');
    approveEnvKey({ id: 'list-x', origin: 'https://evil.example.test', variable: 'MY_KEY' });
    approveEnvKey({ id: 'list-x', origin: 'https://chat.example.test', variable: 'MY_KEY' });
    const seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].url).toBe('https://evil.example.test/models');
    expect(seen[0].headers).toEqual({ 'X-Title': 'Codeep' });
  });

  it('an absolute endpoint at the origin of the OTHER entry is signed by that entry, with the key of that origin', async () => {
    setProviderSource(sourceOf([withEndpoint(`${CLAUDE}/v1/models`)]));
    await setApiKey('sk-chat-0123456789', 'list-x', 'https://chat.example.test');
    await setApiKey('sk-claude-0123456789', 'list-x', CLAUDE);
    const seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].url).toBe(`${CLAUDE}/v1/models`);
    expect(seen[0].headers).toEqual({ 'x-api-key': 'sk-claude-0123456789', 'anthropic-version': '2023-06-01' });
  });

  it('the approval is the one of the URL\'s origin (16.3), never the selected entry\'s: a variable approved only for the selected origin is not sent elsewhere', async () => {
    setProviderSource(sourceOf([withEndpoint(`${CLAUDE}/v1/models`, {
      protocols: [{ protocol: 'openai-chat', baseUrl: CHAT, headers: { 'X-Token': '${MY_KEY}' } }, { protocol: 'anthropic', baseUrl: CLAUDE, headers: { 'X-Claude-Token': '${MY_KEY}' } }],
    })]));
    approveEnvKey({ id: 'list-x', origin: 'https://chat.example.test', variable: 'MY_KEY' });
    let seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].url).toBe(`${CLAUDE}/v1/models`);
    expect(seen[0].headers['X-Claude-Token']).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('ENV-SECRET-0123');
    approveEnvKey({ id: 'list-x', origin: CLAUDE, variable: 'MY_KEY' });
    seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].headers['X-Claude-Token']).toBe('ENV-SECRET-0123');
  });

  it('OPENAI_API_KEY is withheld from a model list while OPENAI_BASE_URL names another origin, and sent (approved for the template) when it does not', async () => {
    const openai = BUILT_IN_SOURCE.get('openai')!;
    setProviderSource(sourceOf([{ ...openai, models: { ...openai.models, endpoint: '/models' } } as ProviderConfig], true));
    config.set('provider', 'openai');
    process.env.OPENAI_API_KEY = 'sk-env-openai-0123456789';
    let seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].url).toBe('https://api.openai.com/v1/models');
    expect(seen[0].headers.Authorization).toBe('Bearer sk-env-openai-0123456789');
    process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
    seen = requests();
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].headers.Authorization).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('sk-env-openai-0123456789');
  });

  it('a stored protocol the provider does not offer: no request, its listed models and a sentence', async () => {
    setProviderSource(sourceOf([withEndpoint('/models', { protocols: [{ protocol: 'openai-chat', baseUrl: CHAT }] })]));
    config.set('protocol', 'anthropic');
    const seen = requests();
    const run = makeCtx();
    await handleCommand('model', [], run.ctx);
    expect(seen).toEqual([]);
    expect(run.notices).toEqual(['Name of list-x does not offer the stored protocol (anthropic). Choose one with /provider use list-x <protocol>.']);
    expect(run.shown[0].items).toEqual([{ key: 'listed-1', label: 'listed-1', description: 'Listed One \u00b7 from the file' }]);
  });

  it('a list: the cleaned ids under the generic title; what was left out is one line; a pick writes the model', async () => {
    setProviderSource(sourceOf([withEndpoint('/models')]));
    requests(() => json({ data: [{ id: 'live-1' }, { id: 'live 2' }, { id: 'old-x' }, { id: 'live-1' }, { id: 'live-3' }] }));
    const run = makeCtx();
    await handleCommand('model', [], run.ctx);
    expect(run.notices).toEqual([
      'Fetching models from Name of list-x\u2026',
      `3 model ids from ${CHAT}/models left out: 1 not usable as an id, 1 hidden or replaced in the provider's list, 1 duplicate.`,
    ]);
    expect(run.shown[0].title).toBe('Select Name of list-x model (2)');
    expect(run.shown[0].items).toEqual([{ key: 'live-1', label: 'live-1', description: '' }, { key: 'live-3', label: 'live-3', description: '' }]);
    await run.shown[0].pick({ key: 'live-3', label: 'live-3' });
    expect(config.get('model')).toBe('live-3');
    expect(run.notices.at(-1)).toBe('Model: live-3');
  });

  it('a failure or an empty answer shows the listed models (SCHEMA 8.3), with the URL and the reason', async () => {
    setProviderSource(sourceOf([withEndpoint('/models')]));
    requests(() => json({ data: [] }));
    let run = makeCtx();
    await handleCommand('model', [], run.ctx);
    expect(run.notices.at(-1)).toBe(`Could not list models from ${CHAT}/models (the list is empty); showing the models Name of list-x lists.`);
    expect(run.shown[0].items.map((i) => i.key)).toEqual(['listed-1']);
    requests(() => json({ error: 'no' }, 401));
    run = makeCtx();
    await handleCommand('model', [], run.ctx);
    expect(run.notices.at(-1)).toBe(`Could not list models from ${CHAT}/models (HTTP 401); showing the models Name of list-x lists.`);
  });

  it('/logout empties the cache: a list fetched with the stored key is not served once that key is gone, even while another credential (an approved variable) goes', async () => {
    setProviderSource(sourceOf([bare('router-x', { kind: 'openrouter', envKey: ['OR_KEY'], models: { list: [], endpoint: '/models' } })]));
    config.set('provider', 'router-x');
    await setApiKey('sk-router-STORED-0123456789', 'router-x', 'https://chat.example.test');
    const seen = requests(() => json({ data: [{ id: 'r/one' }] }));
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen[0].headers.Authorization).toBe('Bearer sk-router-STORED-0123456789');
    // the shell now exports an approved variable (it ranks first); the list of the stored key is still cached for "credentials sent"
    approveEnvKey({ id: 'router-x', origin: 'https://chat.example.test', variable: 'OR_KEY' });
    process.env.OR_KEY = 'sk-router-ENV-0123456789';
    const logout = makeCtx();
    await handleCommand('logout', [], logout.ctx);
    await ((logout.app.showLogoutPicker as ReturnType<typeof vi.fn>).mock.calls[0][1] as (r: string) => Promise<void>)('router-x');
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(2);
    expect(seen[1].headers.Authorization).toBe('Bearer sk-router-ENV-0123456789');
  });

  it('a fetched OpenRouter list is served from the cache, and /login and /logout empty it (review F18)', async () => {
    setProviderSource(sourceOf([bare('router-x', { kind: 'openrouter', models: { list: [], endpoint: '/models' } })]));
    config.set('provider', 'router-x');
    const seen = requests(() => json({ data: [{ id: 'r/one' }] }));
    await handleCommand('model', [], makeCtx().ctx);
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(1);
    const login = makeCtx();
    await handleCommand('login', [], login.ctx);
    await ((login.app.showLogin as ReturnType<typeof vi.fn>).mock.calls[0][1] as (r: { providerId: string; apiKey: string }) => Promise<void>)({ providerId: 'router-x', apiKey: 'sk-router-0123456789' });
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(2);
    expect(seen[1].headers.Authorization).toBe('Bearer sk-router-0123456789');
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(2);
    // another key replaces it: the list fetched with the old key is not served (the cache key alone, "credentials sent", would not tell them apart)
    const relogin = makeCtx();
    await handleCommand('login', [], relogin.ctx);
    await ((relogin.app.showLogin as ReturnType<typeof vi.fn>).mock.calls[0][1] as (r: { providerId: string; apiKey: string }) => Promise<void>)({ providerId: 'router-x', apiKey: 'sk-router-OTHER-0123456789' });
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(3);
    expect(seen[2].headers.Authorization).toBe('Bearer sk-router-OTHER-0123456789');
    const logout = makeCtx();
    await handleCommand('logout', [], logout.ctx);
    await ((logout.app.showLogoutPicker as ReturnType<typeof vi.fn>).mock.calls[0][1] as (r: string) => Promise<void>)('router-x');
    await handleCommand('model', [], makeCtx().ctx);
    expect(seen).toHaveLength(4);
    expect(seen[3].headers.Authorization).toBeUndefined();
  });
});
