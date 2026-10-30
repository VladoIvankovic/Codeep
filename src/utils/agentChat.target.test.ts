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

vi.mock('../config/index', () => ({
  config: { get: vi.fn((k: string) => cfg.values[k]) },
  getApiKey: vi.fn((id?: string) => cfg.keys[id ?? String(cfg.values.provider)] ?? ''),
  resolveBaseUrl: vi.fn((id: string) => cfg.urls[id] ?? null),
  Message: {},
}));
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

import { agentChat, agentChatFallback } from './agentChat';
import { planTasks } from './taskPlanner';
import { snapshotRequestTarget } from '../api/requestTarget';
import { streamOllamaNativeChat } from '../api/ollamaNative.js';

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

  it('still say so when the provider has no endpoint for the protocol', async () => {
    useConfig(A);
    cfg.urls[A] = null;
    await expect(agentChat(messages, 'system')).rejects.toThrow(`Provider ${A} does not support openai protocol`);
    await expect(agentChatFallback(messages, 'system')).rejects.toThrow(`Provider ${A} does not support openai protocol`);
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
