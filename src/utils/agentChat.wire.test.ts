/**
 * Which protocol an agent turn goes over, whether it carries native tools and whether it may stream (step 3.3d), with the REAL
 * providers module and the registry. The providers here are mostly ones the 3.x catalogue never had (`local-x`, `gw-x`, ...), so a
 * call that went back to the old functions would answer "unknown provider" and these tests would fail; the corpus
 * (src/providers/wiring/wire.test.ts) covers the built-in providers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const cfg = vi.hoisted(() => ({ values: {} as Record<string, unknown>, baseUrl: 'https://gw.example.test/v1' }));

vi.mock('../config/index', async () => {
  const { validTemperature } = await import('../config/temperature');
  const config = { get: vi.fn((k: string) => cfg.values[k]) };
  return {
  config,
  // step 3.6b: the one reader of the temperature, the real rule (config/temperature.ts) over this mock's own config.get
  userTemperature: () => validTemperature(config.get('temperature')),
  getApiKey: vi.fn(() => 'sk-test'),
  resolveBaseUrl: vi.fn(() => cfg.baseUrl),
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

import { agentChat } from './agentChat';
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig, ProtocolEntry } from '../providers/index';

const originalFetch = global.fetch;
const envBefore = { wire: process.env.CODEEP_OPENAI_WIRE_API, base: process.env.OPENAI_BASE_URL };
let requests: Array<{ url: string; body: Record<string, unknown> }> = [];

function useModel(provider: string, model: string, protocol: unknown, extra: Record<string, unknown> = {}): void {
  cfg.values = { provider, model, protocol, apiTimeout: 30_000, temperature: 0.7, maxTokens: 4096, reasoningEffort: 'auto', ...extra };
}

const entry = (protocol: ProtocolEntry['protocol'], baseUrl: string, extra: Partial<ProtocolEntry> = {}): ProtocolEntry => ({ protocol, baseUrl, ...extra });
const GW = 'https://gw.example.test/v1';

/** A provider only the registry knows, built on the `openai` template (its models, with `supports.responses` on gpt-6-sol) and a patch. */
function inject(id: string, patch: Partial<ProviderConfig>): void {
  const template = BUILT_IN_SOURCE.get('openai') as ProviderConfig;
  setProviderSource({
    ids: () => [id],
    get: (asked) => (asked === id ? ({ ...template, quirks: {}, ...patch, id } as ProviderConfig) : null),
  });
}

beforeEach(() => {
  delete process.env.CODEEP_OPENAI_WIRE_API;
  delete process.env.OPENAI_BASE_URL;
  cfg.baseUrl = GW;
  requests = [];
  global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    const body = JSON.parse(String(init?.body));
    requests.push({ url: u, body });
    if (u.endsWith('/responses')) {
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }] }), { status: 200 });
    }
    const openai = { choices: [{ message: { content: 'done', tool_calls: [] } }] };
    const anthropic = { content: [{ type: 'text', text: 'done' }] };
    return new Response(JSON.stringify(u.endsWith('/v1/messages') ? anthropic : openai), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
  resetProviderSource();
  for (const [name, value] of [['CODEEP_OPENAI_WIRE_API', envBefore.wire], ['OPENAI_BASE_URL', envBefore.base]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const messages = [{ role: 'user' as const, content: 'hi' }];
const tools = (n: number): unknown[] | undefined => requests[n].body.tools as unknown[] | undefined;

describe('native tools: the entry in use decides (H6)', () => {
  it('a provider only the registry knows sends native tools on its chat entry', async () => {
    inject('local-x', { protocols: [entry('openai-chat', GW)] });
    useModel('local-x', 'any-model', 'openai');
    await agentChat(messages, 'system');
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`${GW}/chat/completions`);
    expect(Array.isArray(tools(0)) && tools(0)!.length).toBeGreaterThan(0);
  });

  it('an entry that says nativeTools false is the text-tool format from the first request', async () => {
    inject('local-x', { protocols: [entry('openai-chat', GW, { nativeTools: false })] });
    useModel('local-x', 'any-model', 'openai');
    await agentChat(messages, 'system');
    expect(requests).toHaveLength(1);
    expect(requests[0].body.tools).toBeUndefined();
    expect(JSON.stringify(requests[0].body.messages)).toContain('### read_file'); // the tools are text in the prompt
  });

  // The entry IN USE decides (H6): after the Responses upgrade it is the Responses entry, and when that one has no native tools the turn
  // takes the text-tool format. The text-tool request itself is a Chat Completions one, so nothing goes to /responses.
  it('a Responses entry with nativeTools false (upgraded to, or forced) is the text-tool format on Chat Completions, not a tools request to /responses', async () => {
    inject('local-x', { protocols: [entry('openai-chat', GW), entry('openai-responses', GW, { nativeTools: false })] });
    for (const extra of [{}, { openaiWireApi: 'responses' }]) {
      requests = [];
      useModel('local-x', 'gpt-6-sol', 'openai', extra);
      await agentChat(messages, 'system');
      expect(requests.map((r) => r.url), JSON.stringify(extra)).toEqual([`${GW}/chat/completions`]);
      expect(requests[0].body.tools).toBeUndefined();
      expect(JSON.stringify(requests[0].body.messages)).toContain('### read_file');
    }
  });

  it('MiniMax on its anthropic entry sends no tools (its entry says nativeTools false); on its chat entry it does', async () => {
    cfg.baseUrl = 'https://api.minimax.io/anthropic';
    useModel('minimax', 'MiniMax-M3.1-Flash', 'anthropic');
    await agentChat(messages, 'system');
    expect(requests[0].url.endsWith('/v1/messages')).toBe(true);
    expect(requests[0].body.tools).toBeUndefined();
    cfg.baseUrl = 'https://api.minimax.io/v1';
    useModel('minimax', 'MiniMax-M3.1-Flash', 'openai');
    await agentChat(messages, 'system');
    expect(Array.isArray(tools(1))).toBe(true);
  });

  it('H3: a stored protocol the provider does not offer sends no native tools (selectProtocol would have quietly taken the chat entry)', async () => {
    inject('local-x', { protocols: [entry('openai-chat', GW)] });
    for (const stored of ['anthropic', 'responses', 'openai-chat', 'constructor', 'garbage', undefined]) {
      requests = [];
      useModel('local-x', 'any-model', stored);
      await agentChat(messages, 'system').catch(() => {});
      for (const r of requests) expect(r.body.tools, String(stored)).toBeUndefined();
    }
  });
});

describe('streaming: noStreamWithTools is a property of the provider (H7)', () => {
  const stream = () => requests[0].body.stream;

  it('a provider only the registry knows with the quirk is not streamed when it carries tools', async () => {
    inject('slow-x', { protocols: [entry('openai-chat', GW)], quirks: { noStreamWithTools: true } });
    useModel('slow-x', 'any-model', 'openai');
    await agentChat(messages, 'system', () => {});
    expect(stream()).toBe(false);
  });

  it('without the quirk it streams, whatever the model is', async () => {
    inject('fast-x', { protocols: [entry('openai-chat', GW)] });
    useModel('fast-x', 'qwen3.8-max', 'openai');
    await agentChat(messages, 'system', () => {});
    expect(stream()).toBe(true);
  });

  it('a request that does not ask to stream (no onChunk) never streams', async () => {
    inject('fast-x', { protocols: [entry('openai-chat', GW)] });
    useModel('fast-x', 'any-model', 'openai');
    await agentChat(messages, 'system');
    expect(stream() === undefined || stream() === false).toBe(true);
  });

  it('the built-in Qwen providers are not streamed with tools, OpenAI is', async () => {
    cfg.baseUrl = 'https://coding-intl.dashscope.aliyuncs.com/v1';
    useModel('qwen', 'qwen3.8-max', 'openai');
    await agentChat(messages, 'system', () => {});
    expect(requests[0].body.stream).toBe(false);
    cfg.baseUrl = 'https://proxy.example.test/v1';
    useModel('openai', 'gpt-6-luna', 'openai');
    await agentChat(messages, 'system', () => {});
    expect(requests[1].body.stream).toBe(true);
  });
});

describe('the wire: Responses or chat (H2, H4, H5, H11)', () => {
  const responsesProvider = (dialect?: 'openai' | 'xai') => inject('gw-x', {
    protocols: [entry('openai-chat', GW), entry('openai-responses', GW, dialect ? { responsesDialect: dialect } : {})],
  });

  it('a provider only the registry knows goes to /responses for a model its file lists, at its own address', async () => {
    responsesProvider();
    useModel('gw-x', 'gpt-6-sol', 'openai');
    await agentChat(messages, 'system');
    expect(requests[0].url).toBe(`${GW}/responses`);
  });

  it('H4: another path of the same host is not its address: chat, as in 3.x', async () => {
    responsesProvider();
    cfg.baseUrl = 'https://gw.example.test/other';
    useModel('gw-x', 'gpt-6-sol', 'openai');
    await agentChat(messages, 'system');
    expect(requests[0].url).toBe('https://gw.example.test/other/chat/completions');
  });

  it('a model its file does not list stays on chat; forcing Responses takes it (and a foreign address) to /responses', async () => {
    responsesProvider();
    useModel('gw-x', 'zzz-unlisted', 'openai');
    await agentChat(messages, 'system');
    expect(requests[0].url).toBe(`${GW}/chat/completions`);
    cfg.baseUrl = 'https://proxy.example.test/v1';
    useModel('gw-x', 'zzz-unlisted', 'openai', { openaiWireApi: 'responses' });
    await agentChat(messages, 'system');
    expect(requests[1].url).toBe('https://proxy.example.test/v1/responses');
  });

  it('the kill switch (config chat, or the environment) wins; the environment wins over the config', async () => {
    responsesProvider();
    useModel('gw-x', 'gpt-6-sol', 'openai', { openaiWireApi: 'chat' });
    await agentChat(messages, 'system');
    expect(requests[0].url).toBe(`${GW}/chat/completions`);
    process.env.CODEEP_OPENAI_WIRE_API = 'auto';
    await agentChat(messages, 'system');
    expect(requests[1].url).toBe(`${GW}/responses`);
  });

  it('H11: the dialect is the one of the Responses entry in use: xai sends no `strict` on its tools, openai sends strict false', async () => {
    responsesProvider('xai');
    useModel('gw-x', 'gpt-6-sol', 'openai');
    await agentChat(messages, 'system');
    const xaiTools = requests[0].body.tools as Array<Record<string, unknown>>;
    expect(xaiTools.length).toBeGreaterThan(0);
    expect(xaiTools.every((t) => !('strict' in t))).toBe(true);
    responsesProvider();
    await agentChat(messages, 'system');
    const openaiTools = requests[1].body.tools as Array<Record<string, unknown>>;
    expect(openaiTools.every((t) => t.strict === false)).toBe(true);
  });

  it('the stored protocol anthropic never goes to /responses, forced or not', async () => {
    responsesProvider();
    inject('gw-x', { protocols: [entry('openai-chat', GW), entry('anthropic', 'https://gw.example.test'), entry('openai-responses', GW)] });
    cfg.baseUrl = 'https://gw.example.test';
    useModel('gw-x', 'gpt-6-sol', 'anthropic', { openaiWireApi: 'responses' });
    await agentChat(messages, 'system');
    expect(requests[0].url).toBe('https://gw.example.test/v1/messages');
  });

  it('one selection: the native request and the Responses request carry tools; the chat one is the same selection', async () => {
    responsesProvider();
    useModel('gw-x', 'gpt-6-sol', 'openai');
    await agentChat(messages, 'system');
    useModel('gw-x', 'gpt-6-sol', 'openai', { openaiWireApi: 'chat' });
    await agentChat(messages, 'system');
    expect(Array.isArray(requests[0].body.tools)).toBe(true);
    expect(Array.isArray(requests[1].body.tools)).toBe(true);
    expect(requests.map((r) => r.url.endsWith('/responses'))).toEqual([true, false]);
  });
});
