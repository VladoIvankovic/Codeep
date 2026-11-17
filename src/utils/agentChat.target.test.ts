/**
 * An agent turn is one attempt, and everything in it — the request with native
 * tools and the text-tool fallback that follows a refusal of it — goes where it
 * was resolved to at the start of agentChat() (4.0 security round, point 4).
 *
 * Same harness as agentChat.request.test.ts: the real providers module, a
 * mocked config, a mocked network. `fetch` flips the active provider (or
 * rotates the key) while the first request is in flight and answers 400, which
 * is what sends agentChat() to its fallback.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const cfg = vi.hoisted(() => ({
  values: {} as Record<string, unknown>,
  keys: {} as Record<string, string>,
  urls: {} as Record<string, string | null>,
}));

vi.mock('../config/index', async () => {
  const { validTemperature } = await import('../config/temperature');
  const config = { get: vi.fn((k: string) => cfg.values[k]) };
  return {
  config,
  // step 3.6b: the one reader of the temperature, the real rule (config/temperature.ts) over this mock's own config.get
  userTemperature: () => validTemperature(config.get('temperature')),
  getApiKey: vi.fn((id?: string) => cfg.keys[id ?? String(cfg.values.provider)] ?? ''),
  // a plain object: an own address or nothing (a name like `constructor` finds Object's function otherwise)
  resolveBaseUrl: vi.fn((id: string) => (Object.prototype.hasOwnProperty.call(cfg.urls, id) ? cfg.urls[id] ?? null : null)),
  Message: {},
  };
});
vi.mock('./ratelimit', () => ({ checkApiRateLimit: vi.fn(() => ({ allowed: true })) }));
vi.mock('./openrouterPrefs', () => ({ readOpenRouterPreferences: vi.fn(() => null) }));
vi.mock('./projectIntelligence', () => ({
  loadProjectIntelligence: vi.fn(() => null),
  generateContextFromIntelligence: vi.fn(() => ''),
}));
vi.mock('./codeepCloud', () => ({ syncProgress: vi.fn(), generateProjectId: vi.fn(() => 'p') }));
vi.mock('../api/ollamaNative.js', () => ({
  getOllamaContextLength: vi.fn(async () => 8192),
  streamOllamaNativeChat: vi.fn(),
}));

import { agentChat, agentChatFallback, resolveAgentRequestTarget } from './agentChat';
import { planTasks } from './taskPlanner';
import { snapshotRequestTarget } from '../api/requestTarget';
import { ApiError } from '../api/apiError';
import { getOllamaContextLength, streamOllamaNativeChat } from '../api/ollamaNative.js';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { activeRunCount, applyWhenIdle, resetRunTracker } from '../config/runTracker';

const KEY_A = 'key-for-provider-a-0001';
const KEY_B = 'key-for-provider-b-0002';
const A = 'deepseek';
const B = 'kimi';

const originalFetch = global.fetch;
let calls: Array<{ url: string; headers: Record<string, string> }>;

function useConfig(provider: string, protocol: 'openai' | 'anthropic' = 'openai', extra: Record<string, unknown> = {}): void {
  cfg.values = {
    provider, protocol, model: 'm1', apiTimeout: 30_000, temperature: 0.7, maxTokens: 4096, reasoningEffort: 'auto', ...extra,
  };
  cfg.keys = { [A]: KEY_A, [B]: KEY_B, anthropic: KEY_A, 'z.ai': KEY_B, ollama: '' };
  cfg.urls = { [A]: 'https://a.example.test', [B]: 'https://b.example.test', anthropic: 'https://a.example.test', 'z.ai': 'https://b.example.test' };
}

const done = (protocol: 'openai' | 'anthropic') => new Response(JSON.stringify(
  protocol === 'openai' ? { choices: [{ message: { content: 'done', tool_calls: [] } }] } : { content: [{ type: 'text', text: 'done' }] },
), { status: 200 });

/** Request 1 is refused with a 400 (so the text-tool fallback follows); `during` runs while it is in flight. */
function refuseFirstThenAnswer(protocol: 'openai' | 'anthropic', during: () => void): void {
  global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
    if (calls.length === 1) {
      during();
      return new Response('this model does not support tools', { status: 400 });
    }
    return done(protocol);
  }) as typeof fetch;
}

const messages = [{ role: 'user' as const, content: 'hi' }];

beforeEach(() => { calls = []; });
afterEach(() => { global.fetch = originalFetch; });

describe('agentChat() and the text-tool fallback after a refused tools request', () => {
  it('go to the same address with the same key when the provider is switched in between', async () => {
    useConfig(A);
    refuseFirstThenAnswer('openai', () => { cfg.values.provider = B; });

    const res = await agentChat(messages, 'system');

    expect(res.usedNativeTools).toBe(false); // it really did take the fallback
    expect(calls.map(c => c.url)).toEqual(['https://a.example.test/chat/completions', 'https://a.example.test/chat/completions']);
    expect(calls.map(c => c.headers.Authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
    for (const c of calls) expect(JSON.stringify(c)).not.toContain(KEY_B);
  });

  it('go to the same address with the same key when the key and the URL of the same provider change in between', async () => {
    useConfig(A);
    refuseFirstThenAnswer('openai', () => { cfg.keys[A] = 'rotated-key-0003'; cfg.urls[A] = 'https://elsewhere.example.test'; });

    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, { providerId: A, protocol: 'openai', model: 'm1' });

    expect(calls.map(c => c.url)).toEqual(['https://a.example.test/chat/completions', 'https://a.example.test/chat/completions']);
    expect(calls.map(c => c.headers.Authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
  });

  it('do the same on the Anthropic protocol', async () => {
    useConfig('anthropic', 'anthropic');
    refuseFirstThenAnswer('anthropic', () => { cfg.values.provider = 'z.ai'; });

    await agentChat(messages, 'system');

    expect(calls.map(c => c.url)).toEqual(['https://a.example.test/v1/messages', 'https://a.example.test/v1/messages']);
    expect(calls.map(c => c.headers['x-api-key'])).toEqual([KEY_A, KEY_A]);
  });

  it('go to the same address with the same key when the first request fails with an error about tools', async () => {
    // The other way into the fallback: fetch itself throws (the catch in agentChat).
    useConfig(A);
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      if (calls.length === 1) {
        cfg.values.provider = B;
        throw new Error('the tools parameter is not supported');
      }
      return done('openai');
    }) as typeof fetch;

    const res = await agentChat(messages, 'system');

    expect(res.usedNativeTools).toBe(false);
    expect(calls.map(c => c.url)).toEqual(['https://a.example.test/chat/completions', 'https://a.example.test/chat/completions']);
    expect(calls.map(c => c.headers.Authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
  });

  it('use the run\'s snapshot as it is, whatever the configuration says now', async () => {
    useConfig(B); // the user is on B ...
    const target = snapshotRequestTarget(A, 'openai', 'https://a.example.test'); // ... the run began on A
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return done('openai');
    }) as typeof fetch;

    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, { providerId: B, protocol: 'openai', model: 'm1', target });
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, { providerId: B, protocol: 'openai', model: 'm1', target });

    expect(calls.map(c => c.url)).toEqual(['https://a.example.test/chat/completions', 'https://a.example.test/chat/completions']);
    expect(calls.map(c => c.headers.Authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
  });

  it('a turn started after the switch goes to the new provider — so the above is not vacuous', async () => {
    useConfig(A);
    refuseFirstThenAnswer('openai', () => { cfg.values.provider = B; });
    await agentChat(messages, 'system');
    calls.length = 0;

    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return done('openai');
    }) as typeof fetch;
    await agentChat(messages, 'system');

    expect(calls.map(c => c.url)).toEqual(['https://b.example.test/chat/completions']);
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY_B}`);
  });

  it('give Ollama\'s native transport the snapshot\'s address, not a second read of the setting', async () => {
    // The run began with Ollama at one address; the setting has been edited since.
    useConfig('ollama', 'openai', { ollamaNativeApi: true, ollamaUrl: 'http://two.example.test:11434' });
    const target = snapshotRequestTarget('ollama', 'openai', 'http://one.example.test:11434/v1');
    const native = vi.mocked(streamOllamaNativeChat);
    native.mockReset();
    native.mockImplementation(async () => ({ text: 'done', toolCalls: [], promptTokens: null, completionTokens: null }) as never);

    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, { providerId: 'ollama', protocol: 'openai', model: 'm1', target });

    expect(native.mock.calls[0][0].baseUrl).toBe('http://one.example.test:11434');
  });

  it('sign Ollama\'s native transport with the auth and the headers of the provider\'s entry, also for /api/show (review B-1 of step 3.5a)', async () => {
    const OL = 'http://ol2.example.test:11434';
    const source = sourceFromTexts({
      ol2: JSON.stringify({ schemaVersion: 1, providers: [{ id: 'ol2', name: 'Ollama two', kind: 'ollama', protocols: [{ protocol: 'openai-chat', baseUrl: `${OL}/v1`, auth: 'bearer', headers: { 'X-Org': 'acme' } }] }] }),
    });
    expect(source.problems).toEqual([]);
    setProviderSource(source);
    try {
      useConfig('ol2', 'openai', { ollamaNativeApi: true });
      cfg.urls.ol2 = `${OL}/v1`;
      cfg.keys.ol2 = 'sk-test-0001-native';
      const native = vi.mocked(streamOllamaNativeChat);
      native.mockReset();
      native.mockImplementation(async () => ({ text: 'done', toolCalls: [], promptTokens: null, completionTokens: null }) as never);
      vi.mocked(getOllamaContextLength).mockClear();

      await agentChat(messages, 'system', undefined, undefined, undefined, undefined, { providerId: 'ol2', protocol: 'openai', model: 'm1' });

      const signed = { 'Content-Type': 'application/json', Authorization: 'Bearer sk-test-0001-native', 'X-Org': 'acme' };
      expect(native.mock.calls[0][0].baseUrl).toBe(OL);
      expect(native.mock.calls[0][0].headers).toEqual(signed);
      expect(vi.mocked(getOllamaContextLength).mock.calls[0]).toEqual(['m1', OL, signed]);
    } finally {
      resetProviderSource();
    }
  });

  it('still say so when the provider has no endpoint for the protocol', async () => {
    useConfig(A);
    cfg.urls[A] = null;
    await expect(agentChat(messages, 'system')).rejects.toThrow(`Provider ${A} does not support openai protocol`);
    await expect(agentChatFallback(messages, 'system')).rejects.toThrow(`Provider ${A} does not support openai protocol`);
    // an ApiError 400, not a bare Error (review B-2 of 3.5a): runAgent stops at once on a 4xx ApiError and RETRIES every other error (5 s + 10 s per iteration)
    for (const call of [
      () => agentChat(messages, 'system'),
      () => agentChatFallback(messages, 'system'),
    ]) {
      const error = await call().then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(400);
    }
    const direct = (() => { try { resolveAgentRequestTarget(); } catch (e) { return e; } return null; })();
    expect(direct).toBeInstanceOf(ApiError);
    expect((direct as ApiError).status).toBe(400);
  });
});

describe('the task planner', () => {
  const project = { name: 'p', type: 'node', structure: '' };
  const plan = JSON.stringify({ tasks: [{ id: 1, description: 'one', dependencies: [] }, { id: 2, description: 'two', dependencies: [1] }] });

  it('sends its one request where the run\'s snapshot says, whatever the key and URL of that provider are now', async () => {
    useConfig(B);
    const target = snapshotRequestTarget(A, 'openai', 'https://snapshot.example.test'); // taken when the run began
    cfg.keys[A] = 'rotated-key-0004'; // /login since
    cfg.urls[A] = 'https://elsewhere.example.test';
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return new Response(JSON.stringify({ choices: [{ message: { content: plan } }] }), { status: 200 });
    }) as typeof fetch;

    const result = await planTasks('build a thing in several steps', project, { providerId: B, protocol: 'openai', target });

    expect(result.tasks).toHaveLength(2); // it really got the plan
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://snapshot.example.test/chat/completions');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY_A}`);
    expect(JSON.stringify(calls[0])).not.toContain(KEY_B);
    expect(JSON.stringify(calls[0])).not.toContain('rotated-key-0004');
  });

  it('without a snapshot takes one for the provider it is given', async () => {
    useConfig(B);
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return new Response(JSON.stringify({ choices: [{ message: { content: plan } }] }), { status: 200 });
    }) as typeof fetch;

    await planTasks('build a thing in several steps', project, { providerId: A, protocol: 'openai' });

    expect(calls[0].url).toBe('https://a.example.test/chat/completions');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY_A}`);
  });
});

// ─── Step 3.3e: the headers of every agent request are the snapshot's, built once by buildRequestHeaders ───────────────────
describe('the headers of the agent turns and the planner are the snapshot\'s (step 3.3e, E1)', () => {
  const planProject = { name: 'proj', type: 'node', structure: '' };
  const planBody = JSON.stringify({ choices: [{ message: { content: '{"tasks":[{"id":1,"description":"x","dependencies":[]}]}' } }] });
  const urlsFor = () => {
    Object.assign(cfg.urls, {
      openrouter: 'https://or.example.test/v1', ollama: 'http://o.example.test:11434/v1', custom: 'http://c.example.test/v1', minimax: 'https://m.example.test', deepseek: 'https://d.example.test',
    });
    Object.assign(cfg.keys, { openrouter: 'key-or-0005', custom: '', minimax: 'key-mm-0006' });
  };
  const record = (body: string = JSON.stringify({ choices: [{ message: { content: 'done', tool_calls: [] } }] })) => {
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
  };
  const runtime = (providerId: string, protocol: 'openai' | 'anthropic' = 'openai') => ({ providerId, protocol, model: 'm1' });
  const names = (c: { headers: Record<string, string> }) => Object.keys(c.headers).map(h => h.toLowerCase()).sort();

  it('Z.AI on its Anthropic protocol: Authorization: Bearer and the version header, on the native turn, the text-tool turn and the planner (SCHEMA 21 #4)', async () => {
    useConfig('z.ai', 'anthropic');
    const body = JSON.stringify({ content: [{ type: 'text', text: '{"tasks":[]}' }] });
    record(body);
    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime('z.ai', 'anthropic'));
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime('z.ai', 'anthropic'));
    await planTasks('build a thing in several steps', planProject, runtime('z.ai', 'anthropic'));
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.url).toBe('https://b.example.test/v1/messages');
      expect(c.headers).toEqual({ 'Content-Type': 'application/json', Authorization: `Bearer ${KEY_B}`, 'anthropic-version': '2023-06-01' });
    }
  });

  it('Anthropic, MiniMax and DeepSeek on the Anthropic protocol keep x-api-key on all three paths (the control of the test above)', async () => {
    urlsFor();
    for (const id of ['anthropic', 'minimax', 'deepseek']) {
      calls = [];
      useConfig(id, 'anthropic');
      urlsFor();
      record(JSON.stringify({ content: [{ type: 'text', text: '{"tasks":[]}' }] }));
      await agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime(id, 'anthropic'));
      await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(id, 'anthropic'));
      await planTasks('build a thing in several steps', planProject, runtime(id, 'anthropic'));
      expect(calls, id).toHaveLength(3);
      for (const c of calls) {
        expect(names(c), id).toEqual(['anthropic-version', 'content-type', 'x-api-key']);
        expect(c.headers['x-api-key'], id).toBe(id === 'minimax' ? 'key-mm-0006' : KEY_A);
      }
    }
  });

  it('OpenRouter\'s two attribution headers ride on the native turn, the text-tool turn and the planner alike (SCHEMA 6; 3.14.0: the native turn only)', async () => {
    useConfig('openrouter');
    urlsFor();
    record(planBody);
    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime('openrouter'));
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime('openrouter'));
    await planTasks('build a thing in several steps', planProject, runtime('openrouter'));
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer key-or-0005', 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
    }
    // and nobody else carries them
    calls = [];
    useConfig(A);
    record(planBody);
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(A));
    expect(names(calls[0])).toEqual(['authorization', 'content-type']);
  });

  it('a provider that needs no key sends none: Ollama has no auth header at all, the custom endpoint without a key neither, and nothing is refused (SCHEMA 21 #12)', async () => {
    useConfig('ollama');
    urlsFor();
    record(planBody);
    for (const id of ['ollama', 'custom']) {
      calls = [];
      await agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime(id));
      await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(id));
      const plan = await planTasks('build a thing in several steps', planProject, runtime(id));
      expect(plan.tasks).toHaveLength(1);
      expect(calls, id).toHaveLength(3);
      for (const c of calls) expect(c.headers, id).toEqual({ 'Content-Type': 'application/json' });
    }
    // a stored key of the custom endpoint is sent, Ollama's is not
    cfg.keys.custom = 'key-cu-0007';
    cfg.keys.ollama = 'key-ol-0008';
    calls = [];
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime('custom'));
    await agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime('ollama'));
    expect(calls.map(c => c.headers.Authorization)).toEqual(['Bearer key-cu-0007', undefined]);
  });

  it('refuses before anything is sent a request whose entry needs a key that is not there (E7): the native turn, the text-tool turn, and the planner (a one-task plan)', async () => {
    useConfig(A);
    cfg.keys[A] = '';
    record(planBody);
    // An ApiError with a 4xx status, not a bare Error: runAgent retries every other error (5 s + 10 s of waiting per iteration, then a wrong
    // "safety limit" text) and stops at once on a 4xx ApiError. The keyless run-level test is in agent.test.ts (review A-1).
    for (const run of [
      () => agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime(A)),
      () => agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(A)),
    ]) {
      const error = await run().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(401);
      expect((error as Error).message).toBe('API key not configured');
    }
    const plan = await planTasks('build a thing in several steps', planProject, runtime(A));
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0].description).toBe('build a thing in several steps');
    expect(calls).toHaveLength(0);
  });

  it('refuses a key the header builder cannot send with an ApiError 400 that names no part of it, before the timer starts, on the native turn and the text-tool turn (E7)', async () => {
    const { ApiError } = await import('../api/index');
    vi.useFakeTimers();
    try {
      useConfig(A);
      cfg.keys[A] = 'abc\u0001def';
      record(planBody);
      for (const run of [
        () => agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime(A)),
        () => agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(A)),
      ]) {
        const error = await run().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ApiError);
        expect((error as InstanceType<typeof ApiError>).status).toBe(400);
        expect((error as Error).message).toContain('This API key cannot be used');
        expect((error as Error).message).not.toContain('abc');
      }
      expect(vi.getTimerCount()).toBe(0); // no request timer was left running by the refusal
      expect((await planTasks('build a thing in several steps', planProject, runtime(A))).tasks).toHaveLength(1);
      expect(calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a name from Object.prototype is an unknown provider, not a TypeError: every entry point says it does not support the protocol (SCHEMA 21 #15)', async () => {
    useConfig('constructor');
    record(planBody);
    const { resolveAgentRequestTarget } = await import('./agentChat');
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(() => resolveAgentRequestTarget(runtime(id)), id).toThrow(`Provider ${id} does not support openai protocol`);
      await expect(agentChat(messages, 'system', undefined, undefined, undefined, undefined, runtime(id)), id).rejects.toThrow(`Provider ${id} does not support openai protocol`);
      await expect(agentChatFallback(messages, 'system', undefined, undefined, undefined, undefined, runtime(id)), id).rejects.toThrow(`Provider ${id} does not support openai protocol`);
      expect((await planTasks('build a thing in several steps', planProject, runtime(id))).tasks).toHaveLength(1);
    }
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- step 3.5a N1: the turn is signed by the entry that SENDS it

describe('an agent turn that goes over the Responses API is signed by the Responses entry (step 3.5a N1, E10)', () => {
  const GW = 'https://gw.example.test';
  const responsesBody = JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }] });
  const install = (): void => {
    const source = sourceFromTexts({
      gw: JSON.stringify({
        schemaVersion: 1,
        providers: [{
          id: 'gw', name: 'Gateway', defaultModel: 'm1', models: { list: [{ id: 'm1', supports: { responses: true } }] },
          protocols: [
            { protocol: 'openai-chat', baseUrl: `${GW}/v1`, auth: 'bearer', headers: { 'X-Chat': 'chat-entry' } },
            { protocol: 'openai-responses', baseUrl: `${GW}/v1`, auth: 'x-api-key', headers: { 'X-Resp': 'resp-entry' } },
          ],
        }],
      }),
    });
    expect(source.problems).toEqual([]);
    setProviderSource(source);
    useConfig('gw', 'openai', { openaiWireApi: 'auto' });
    cfg.keys.gw = 'key-for-gw-0001';
    cfg.urls.gw = `${GW}/v1`;
  };
  afterEach(() => { resetProviderSource(); });
  const record = (): void => {
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return new Response(String(url).endsWith('/responses') ? responsesBody : JSON.stringify({ choices: [{ message: { content: 'done', tool_calls: [] } }] }), { status: 200 });
    }) as typeof fetch;
  };

  it('the Responses turn carries the Responses entry\'s auth and headers and nothing of the chat entry', async () => {
    install();
    record();
    await agentChat(messages, 'system');
    expect(calls.map((c) => c.url)).toEqual([`${GW}/v1/responses`]);
    expect(calls[0].headers).toEqual({ 'Content-Type': 'application/json', 'x-api-key': 'key-for-gw-0001', 'X-Resp': 'resp-entry' });
  });

  it('the same provider with the switch on `chat` goes over the chat entry with the chat entry\'s headers', async () => {
    install();
    cfg.values.openaiWireApi = 'chat';
    record();
    await agentChat(messages, 'system');
    expect(calls.map((c) => c.url)).toEqual([`${GW}/v1/chat/completions`]);
    expect(calls[0].headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer key-for-gw-0001', 'X-Chat': 'chat-entry' });
  });

  it('a snapshot taken by the run (runtime.target) is used as it is: the Responses turn is still signed by the Responses entry', async () => {
    install();
    const target = snapshotRequestTarget('gw', 'openai', `${GW}/v1`);
    record();
    cfg.keys.gw = 'rotated-key-0002'; // after the snapshot: no effect
    await agentChat(messages, 'system', undefined, undefined, undefined, undefined, { providerId: 'gw', model: 'm1', protocol: 'openai', target });
    expect(calls[0].headers['x-api-key']).toBe('key-for-gw-0001');
    expect(calls[0].headers).not.toHaveProperty('Authorization');
  });
});

describe('agentChat() and agentChatFallback() are tracked runs (step 3.5b1 O5)', () => {
  beforeEach(() => { resetRunTracker(); });
  afterEach(() => { resetRunTracker(); });

  /** fetch that answers only when the test says so; `inFlight` is how many requests are waiting. */
  function slowFetch(protocol: 'openai' | 'anthropic', refuseFirst = false): { answerAll: () => void; waiting: () => number } {
    const pending: Array<() => void> = [];
    let n = 0;
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      n++;
      await new Promise<void>((resolve) => pending.push(resolve));
      return refuseFirst && n === 1 ? new Response('this model does not support tools', { status: 400 }) : done(protocol);
    }) as typeof fetch;
    return { answerAll: () => { while (pending.length) pending.shift()?.(); }, waiting: () => pending.length };
  }

  it('agentChat holds the count while its native request is in flight; a swap asked for meanwhile waits and happens once', async () => {
    useConfig(A);
    const net = slowFetch('openai');
    const run = agentChat(messages, 'system');
    expect(activeRunCount()).toBe(1);
    await vi.waitFor(() => expect(net.waiting()).toBe(1));
    expect(activeRunCount()).toBe(1);
    const swap = vi.fn();
    expect(applyWhenIdle({ swap })).toBe('deferred');
    net.answerAll();
    const res = await run;
    expect(res.usedNativeTools).toBe(true);
    expect(swap).toHaveBeenCalledTimes(1);
    expect(activeRunCount()).toBe(0);
  });

  it('agentChatFallback reached directly holds the count too', async () => {
    useConfig(A);
    const net = slowFetch('openai');
    const run = agentChatFallback(messages, 'system');
    expect(activeRunCount()).toBe(1);
    await vi.waitFor(() => expect(net.waiting()).toBe(1));
    const swap = vi.fn();
    expect(applyWhenIdle({ swap })).toBe('deferred');
    net.answerAll();
    await run;
    expect(swap).toHaveBeenCalledTimes(1);
    expect(activeRunCount()).toBe(0);
  });

  it('the fallback that agentChat falls back to nests: 2 while it is in flight, 0 at the end, one swap', async () => {
    useConfig(A);
    const net = slowFetch('openai', true);
    const run = agentChat(messages, 'system');
    await vi.waitFor(() => expect(net.waiting()).toBe(1));
    net.answerAll(); // the 400 comes back; the text-tool request follows
    await vi.waitFor(() => expect(calls.length).toBe(2));
    await vi.waitFor(() => expect(net.waiting()).toBe(1));
    expect(activeRunCount()).toBe(2);
    const swap = vi.fn();
    expect(applyWhenIdle({ swap })).toBe('deferred');
    net.answerAll();
    const res = await run;
    expect(res.usedNativeTools).toBe(false);
    expect(activeRunCount()).toBe(0);
    expect(swap).toHaveBeenCalledTimes(1);
  });

  it('a turn refused before any request (no key for the address) leaves no count behind', async () => {
    useConfig(A);
    cfg.keys[A] = '';
    global.fetch = vi.fn() as typeof fetch;
    const run = agentChat(messages, 'system');
    expect(activeRunCount()).toBe(1);
    await expect(run).rejects.toBeInstanceOf(ApiError);
    expect(activeRunCount()).toBe(0);
    const direct = agentChatFallback(messages, 'system');
    expect(activeRunCount()).toBe(1);
    await expect(direct).rejects.toBeInstanceOf(ApiError);
    expect(activeRunCount()).toBe(0);
  });
});
