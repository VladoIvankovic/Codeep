/**
 * What agentChat() actually puts on the wire, with the REAL providers module.
 *
 * agentChat.test.ts mocks providers wholesale, so none of the per-model rules
 * (effort mapping, the GPT-6 tools rule, response floors) is visible there.
 * Here only config, the network and the side-effecting neighbours are faked:
 * every request body is built by the production code path and captured from
 * fetch.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const cfg = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));

vi.mock('../config/index', async () => {
  const { validTemperature } = await import('../config/temperature');
  const config = { get: vi.fn((k: string) => cfg.values[k]) };
  return {
  config,
  // step 3.6b: the one reader of the temperature, the real rule (config/temperature.ts) over this mock's own config.get
  userTemperature: () => validTemperature(config.get('temperature')),
  getApiKey: vi.fn(() => 'sk-test'),
  // Not OpenAI's own URL, so `openai` agent turns stay on Chat Completions
  // under the shipped 'auto' switch — the OPENAI_BASE_URL-proxy case. The
  // Responses wire is agentChat.responses.test.ts.
  resolveBaseUrl: vi.fn(() => 'https://api.example.test'),
  Message: {},
  };
});
vi.mock('./ratelimit', () => ({ checkApiRateLimit: vi.fn(() => ({ allowed: true })) }));
// one test answers the Anthropic usage reader with a usage whose total is above prompt + completion (the real reader never does: it adds them up)
const tracker = vi.hoisted(() => ({ anthropicUsage: null as null | { promptTokens: number; completionTokens: number; totalTokens: number } }));
vi.mock('./tokenTracker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tokenTracker')>();
  return { ...actual, extractAnthropicUsage: (data: unknown) => tracker.anthropicUsage ?? actual.extractAnthropicUsage(data) };
});
vi.mock('./openrouterPrefs', () => ({ readOpenRouterPreferences: vi.fn(() => null) }));
vi.mock('./projectIntelligence', () => ({
  loadProjectIntelligence: vi.fn(() => null),
  generateContextFromIntelligence: vi.fn(() => ''),
}));
vi.mock('./codeepCloud', () => ({ syncProgress: vi.fn(), generateProjectId: vi.fn(() => 'p') }));
// the opt-in native Ollama transport (step 3.3f K5): the calls are counted, nothing is sent
vi.mock('../api/ollamaNative', () => ({
  streamOllamaNativeChat: vi.fn(async () => ({ text: 'native', toolCalls: [], promptTokens: 3, completionTokens: 4 })),
  getOllamaContextLength: vi.fn(async () => 4096),
}));

import { agentChat, agentChatFallback } from './agentChat';
import { checkApiRateLimit } from './ratelimit';
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { REASONING_TIERS } from '../config/providers';
import { resetTokenTracking } from './tokenTracker';
import { getSessionStats } from './costReport';
import { getTokenRecords } from './tokenTracker';
import { readOpenRouterPreferences } from './openrouterPrefs';
import { streamOllamaNativeChat } from '../api/ollamaNative';
import { injectProviders } from './__fixtures__/kindProviders';
import { bodyForRetry, forgetLearned, newCorrectionRun } from '../api/selfCorrection';

const originalFetch = global.fetch;
let bodies: Record<string, unknown>[] = [];
/** What the next request answers with, when a test needs other than "done". */
let reply: unknown = null;

function useModel(provider: string, model: string, protocol: 'openai' | 'anthropic', extra: Record<string, unknown> = {}): void {
  cfg.values = {
    provider, model, protocol,
    apiTimeout: 30_000,
    temperature: 0.7,
    maxTokens: 4096,
    reasoningEffort: 'auto',
    ...extra,
  };
}

beforeEach(() => {
  bodies = [];
  reply = null;
  global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const openai = { choices: [{ message: { content: 'done', tool_calls: [] } }] };
    const anthropic = { content: [{ type: 'text', text: 'done' }] };
    return new Response(JSON.stringify(reply ?? (cfg.values.protocol === 'anthropic' ? anthropic : openai)), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

const messages = [{ role: 'user' as const, content: 'hi' }];

describe('GPT-6 Sol/Luna agent turns on Chat Completions', () => {
  // OpenAI: "Chat Completions supports function calling only with
  // `reasoning_effort` set to `none`" for GPT-6 Sol and Luna.
  it('send reasoning_effort "none" with the tools, even when /thinking is auto', async () => {
    useModel('openai', 'gpt-6-sol', 'openai', { reasoningEffort: 'auto' });
    await agentChat(messages, 'system');
    expect(Array.isArray(bodies[0].tools) && (bodies[0].tools as unknown[]).length).toBeTruthy();
    expect(bodies[0].reasoning_effort).toBe('none');
  });

  it('send "none" at Max as well, and on Luna', async () => {
    useModel('openai', 'gpt-6-sol', 'openai', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    useModel('openai', 'gpt-6-luna', 'openai', { reasoningEffort: 'high' });
    await agentChat(messages, 'system');
    expect(bodies.map(b => b.reasoning_effort)).toEqual(['none', 'none']);
  });

  it('keep the tier on the text-tool fallback, which sends no tools array', async () => {
    useModel('openai', 'gpt-6-sol', 'openai', { reasoningEffort: 'max' });
    await agentChatFallback(messages, 'system');
    expect(bodies[0].tools).toBeUndefined();
    expect(bodies[0].reasoning_effort).toBe('max');
  });

  it('leave other GPTs on the tier, with Max sent as "max" from GPT-5.6 on', async () => {
    useModel('openai', 'gpt-5.6-sol', 'openai', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    expect(bodies[0].reasoning_effort).toBe('max');
  });
});

describe('GPT-6.1 Sol agent turns on Chat Completions', () => {
  // "Use the Responses API for tool calling. Chat Completions is supported
  // without tool calling", and "The none and minimal reasoning efforts are not
  // supported" (models/gpt-6.1-sol). Through a proxy its agent turns use the
  // text-tool format from the FIRST request (SCHEMA 21 #5, step 3.3d: the model
  // has `supports.toolsOnChat: false`; 3.14.0 sent the tools, was refused with
  // a 400 and fell back) — and neither may carry "none", which is a 400 of its
  // own.
  function refuseToolsThenAnswer(): void {
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.tools) {
        return new Response(JSON.stringify({ error: {
          message: 'Function calling is not supported with gpt-6.1-sol on Chat Completions. Use the Responses API.',
          type: 'invalid_request_error',
        } }), { status: 400 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] }), { status: 200 });
    }) as typeof fetch;
  }

  it('sends no tools at all (one request, in the text-tool format) and keeps the tier, never "none"', async () => {
    refuseToolsThenAnswer();
    for (const tier of REASONING_TIERS) {
      bodies = [];
      useModel('openai', 'gpt-6.1-sol', 'openai', { reasoningEffort: tier });
      await agentChat(messages, 'system');
      expect(bodies, tier).toHaveLength(1); // no refused tools request first
      expect(bodies[0].tools, tier).toBeUndefined();
      expect(bodies[0].tool_choice, tier).toBeUndefined();
      const expected = tier === 'auto' ? undefined : tier;
      expect(bodies[0].reasoning_effort, tier).toEqual(expected);
      expect(bodies[0], tier).not.toHaveProperty('temperature');
    }
  });

  it('GPT-6 Astra is the same: the text-tool request from the start', async () => {
    refuseToolsThenAnswer();
    useModel('openai', 'gpt-6-astra', 'openai');
    await agentChat(messages, 'system');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].tools).toBeUndefined();
  });

  it('GPT-6 Sol and Luna still send their tools on chat (they call tools there, with reasoning off)', async () => {
    for (const model of ['gpt-6-sol', 'gpt-6-luna']) {
      useModel('openai', model, 'openai');
      await agentChat(messages, 'system');
    }
    expect(bodies.map((b) => Array.isArray(b.tools) && (b.tools as unknown[]).length > 0)).toEqual([true, true]);
  });
});

describe('response budget', () => {
  // Opus 5.5's always-on thinking spends the same max_tokens as the answer.
  it('never sends Opus 5.5 less than 32K, or 128K at Max', async () => {
    useModel('anthropic', 'claude-opus-5-5', 'anthropic', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-opus-5-5', 'anthropic', { maxTokens: 4096, reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-opus-5-5', 'anthropic', { maxTokens: 4096 });
    await agentChatFallback(messages, 'system');
    expect(bodies.map(b => b.max_tokens)).toEqual([32_768, 128_000, 32_768]);
  });

  it('reaches Opus 5.5 through OpenRouter too, and leaves other models at the old floor', async () => {
    useModel('openrouter', 'anthropic/claude-opus-5.5', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-opus-5', 'anthropic', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    expect(bodies.map(b => b.max_tokens)).toEqual([32_768, 16_384]);
  });
});

describe('Claude Sonnet 5.5 on the wire', () => {
  // Thinking on by default at effort high, spending max_tokens with the answer.
  it('never sends it less than 32K, or 128K at Max — native, fallback, and via OpenRouter', async () => {
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic', { maxTokens: 4096, reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic', { maxTokens: 4096 });
    await agentChatFallback(messages, 'system');
    useModel('openrouter', 'anthropic/claude-sonnet-5.5', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    // Sonnet 5 keeps the old 16K floor.
    useModel('anthropic', 'claude-sonnet-5', 'anthropic', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    expect(bodies.map(b => b.max_tokens)).toEqual([32_768, 128_000, 32_768, 32_768, 16_384]);
  });

  // Non-default temperature is a 400; effort goes as output_config (Anthropic)
  // or reasoning.effort (OpenRouter, which lists "max" for it).
  it('sends no temperature, and the tier as each surface spells it', async () => {
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic', { reasoningEffort: 'auto' });
    await agentChatFallback(messages, 'system');
    useModel('openrouter', 'anthropic/claude-sonnet-5.5', 'openai', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    for (const b of bodies) expect(b).not.toHaveProperty('temperature');
    expect(bodies[0].output_config).toEqual({ effort: 'max' });
    expect(bodies[1]).not.toHaveProperty('output_config');
    expect(bodies[2].reasoning).toEqual({ effort: 'max' });
    // Forced tool_choice (any/tool) is a 400 on Sonnet 5.5, and thinking
    // "disabled" too: the Anthropic bodies send neither field, OpenRouter "auto".
    expect(bodies[0]).not.toHaveProperty('tool_choice');
    expect(bodies[1]).not.toHaveProperty('tool_choice');
    expect(bodies[2].tool_choice).toBe('auto');
    expect(bodies[0]).not.toHaveProperty('thinking');
    expect(bodies[1]).not.toHaveProperty('thinking');
  });
});

describe('Gemini 4 Argon on the wire', () => {
  // Thinking counts inside max_output_tokens, a hard limit: Google says to raise
  // a limit below 32,768 to at least that, since Argon can spend more of it on
  // thinking. maxTokens 4096 is below even the 16K floor every turn has.
  it('never sends it less than 32K — native, fallback, and via OpenRouter — and 3.8 Flash keeps 16K', async () => {
    useModel('google', 'gemini-4-argon', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    useModel('google', 'gemini-4-argon', 'openai', { maxTokens: 4096, reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    useModel('google', 'gemini-4-argon', 'openai', { maxTokens: 4096 });
    await agentChatFallback(messages, 'system');
    useModel('openrouter', 'google/gemini-4-argon', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    useModel('google', 'gemini-3.8-flash', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'system');
    // Max sends `high`, the same request as High, so it gets the same 32K.
    expect(bodies.map(b => b.max_tokens)).toEqual([32_768, 32_768, 32_768, 32_768, 16_384]);
  });

  // 65,536 is Google's own default max_output_tokens; nothing here shows that a
  // plain request is accepted above it (that is the long-decode path).
  it('keeps a larger configured maxTokens', async () => {
    useModel('google', 'gemini-4-argon', 'openai', { maxTokens: 65_536 });
    await agentChat(messages, 'system');
    expect(bodies[0].max_tokens).toBe(65_536);
  });

  // "Remove temperature, top_p, and top_k from your requests. If provided, they
  // are ignored." Every tier goes as a thinking level Argon accepts.
  it('sends no sampling parameters, with the tools, and each tier as low|medium|high', async () => {
    for (const tier of REASONING_TIERS) {
      useModel('google', 'gemini-4-argon', 'openai', { reasoningEffort: tier });
      await agentChat(messages, 'system');
    }
    expect(bodies).toHaveLength(REASONING_TIERS.length);
    for (const b of bodies) {
      expect(b.model).toBe('gemini-4-argon');
      expect(b).not.toHaveProperty('temperature');
      expect(b).not.toHaveProperty('top_p');
      expect(b).not.toHaveProperty('top_k');
      expect(Array.isArray(b.tools) && (b.tools as unknown[]).length).toBeTruthy();
    }
    // auto, low, medium, high, max
    expect(bodies.map(b => b.reasoning_effort)).toEqual([undefined, 'low', 'medium', 'high', 'high']);
  });

  it('sends the tier as reasoning.effort through OpenRouter, Max as high', async () => {
    useModel('openrouter', 'google/gemini-4-argon', 'openai', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    expect(bodies[0]).not.toHaveProperty('temperature');
    expect(bodies[0].reasoning).toEqual({ effort: 'high' });
  });

  // Gemini 3.6 Flash still takes a temperature (it is not in the list) — the
  // new entry must not have widened the rule.
  it('still sends a temperature to Gemini 3.6 Flash', async () => {
    useModel('google', 'gemini-3.6-flash', 'openai');
    await agentChat(messages, 'system');
    expect(bodies[0].temperature).toBe(0.7);
  });
});

// The real token tracker, behind the real call sites. agentChat.test.ts and
// agentStream.test.ts mock `extractOpenAIUsage`, so they cannot see whether a
// call site hands it the provider. The figures are the owner's own run of
// Gemini 4 Argon on 2026-10-14: Google's compat usage leaves thinking out of
// completion_tokens, so 7 reported + 153 thinking = 160 billed as output.
describe('Gemini 4 Argon usage: thinking tokens reach the tracker', () => {
  const LIVE = { completion_tokens: 7, prompt_tokens: 47, total_tokens: 207 };

  beforeEach(() => resetTokenTracking());

  function streamedReply(usage: Record<string, unknown>): void {
    const sse = [
      { choices: [{ delta: { content: 'done' } }] },
      { choices: [], usage },
    ].map(chunk => `data: ${JSON.stringify(chunk)}`).join('\n\n') + '\n\ndata: [DONE]\n\n';
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(sse, { status: 200 });
    }) as typeof fetch;
  }

  it('counts them on a non-streamed agent turn', async () => {
    useModel('google', 'gemini-4-argon', 'openai');
    reply = { choices: [{ message: { content: 'done', tool_calls: [] } }], usage: LIVE };
    await agentChat(messages, 'system');
    expect(getSessionStats().totalCompletionTokens).toBe(160);
  });

  it('counts them on a streamed agent turn, from the final chunk', async () => {
    useModel('google', 'gemini-4-argon', 'openai');
    streamedReply(LIVE);
    const result = await agentChat(messages, 'system', () => {});
    expect(result.content).toBe('done');
    expect(getSessionStats().totalCompletionTokens).toBe(160);
  });

  it('counts them on the text-tool fallback', async () => {
    useModel('google', 'gemini-4-argon', 'openai');
    reply = { choices: [{ message: { content: 'done' } }], usage: LIVE };
    await agentChatFallback(messages, 'system');
    expect(getSessionStats().totalCompletionTokens).toBe(160);
  });

  it('does not add a gap on OpenRouter or any other provider', async () => {
    reply = { choices: [{ message: { content: 'done', tool_calls: [] } }], usage: LIVE };
    for (const [provider, model] of [['openrouter', 'google/gemini-4-argon'], ['z.ai', 'glm-5.3']] as const) {
      resetTokenTracking();
      useModel(provider, model, 'openai');
      await agentChat(messages, 'system');
      expect(getSessionStats().totalCompletionTokens, provider).toBe(7);
    }
    resetTokenTracking();
    useModel('openrouter', 'google/gemini-4-argon', 'openai');
    streamedReply(LIVE);
    await agentChat(messages, 'system', () => {});
    expect(getSessionStats().totalCompletionTokens).toBe(7);
  });
});

describe('Anthropic replies read by block type', () => {
  const thinkingFirst = {
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: 'Plain answer.' },
    ],
    stop_reason: 'end_turn',
  };

  // The text-tool fallback read content[0].text, which is the thinking block.
  it('finds the text after a thinking block on the text-tool fallback', async () => {
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic');
    reply = thinkingFirst;
    const res = await agentChatFallback(messages, 'system');
    expect(res.content).toBe('Plain answer.');
  });

  it('finds it on the native path too', async () => {
    useModel('anthropic', 'claude-opus-5-5', 'anthropic');
    reply = thinkingFirst;
    const res = await agentChat(messages, 'system');
    expect(res.content).toBe('Plain answer.');
  });
});

describe('an Anthropic decline', () => {
  const refused = {
    content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a' } }],
    stop_reason: 'refusal',
    stop_details: { type: 'refusal', category: 'cyber', explanation: null },
  };

  it('ends the turn on a one-line notice and runs none of its tools (native)', async () => {
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic');
    reply = refused;
    const res = await agentChat(messages, 'system');
    expect(res.content).toBe('Claude declined this request (category: cyber).');
    expect(res.toolCalls).toEqual([]);
  });

  it('does the same on the text-tool fallback', async () => {
    useModel('anthropic', 'claude-sonnet-5-5', 'anthropic');
    reply = { content: [], stop_reason: 'refusal', stop_details: null };
    const res = await agentChatFallback(messages, 'system');
    expect(res.content).toBe('Claude declined this request.');
    expect(res.toolCalls).toEqual([]);
  });
});

describe('MiniMax M3.1 Flash on the wire', () => {
  // The same tier is a different field per protocol (text-generation, "Thinking
  // depth"): `output_config.effort` on the Anthropic endpoint, `reasoning_effort`
  // on the OpenAI one. `minimax` defaults to Anthropic, which has no native
  // tools for it, so its agent turns go over the text-tool fallback; the OpenAI
  // protocol takes the native path.
  it('puts the tier in output_config.effort on the Anthropic protocol', async () => {
    useModel('minimax', 'MiniMax-M3.1-Flash', 'anthropic', { reasoningEffort: 'high' });
    await agentChat(messages, 'system');
    expect(bodies[0].output_config).toEqual({ effort: 'high' });
    expect(bodies[0].reasoning_effort).toBeUndefined();
  });

  it('puts it in reasoning_effort on the OpenAI protocol, with the tools', async () => {
    useModel('minimax', 'MiniMax-M3.1-Flash', 'openai', { reasoningEffort: 'low' });
    await agentChat(messages, 'system');
    expect(Array.isArray(bodies[0].tools) && (bodies[0].tools as unknown[]).length).toBeTruthy();
    expect(bodies[0].reasoning_effort).toBe('low');
    expect(bodies[0].output_config).toBeUndefined();
  });

  it('follows the protocol on the pay-per-use provider as well', async () => {
    useModel('minimax-api', 'MiniMax-M3.1-Flash', 'openai', { reasoningEffort: 'max' });
    await agentChat(messages, 'system');
    expect(bodies[0].reasoning_effort).toBe('max');
  });

  it('keeps the tier on the text-tool fallback, for both protocols', async () => {
    useModel('minimax', 'MiniMax-M3.1-Flash', 'anthropic', { reasoningEffort: 'medium' });
    await agentChatFallback(messages, 'system');
    useModel('minimax', 'MiniMax-M3.1-Flash', 'openai', { reasoningEffort: 'medium' });
    await agentChatFallback(messages, 'system');
    expect(bodies[0].output_config).toEqual({ effort: 'medium' });
    expect(bodies[1].reasoning_effort).toBe('medium');
  });

  it('sends no effort field on auto, so the model keeps its own default', async () => {
    useModel('minimax', 'MiniMax-M3.1-Flash', 'anthropic', { reasoningEffort: 'auto' });
    await agentChat(messages, 'system');
    expect(bodies[0].output_config).toBeUndefined();
    expect(bodies[0].reasoning_effort).toBeUndefined();
  });

  it('sends nothing to MiniMax M3, at any tier', async () => {
    for (const tier of REASONING_TIERS) {
      useModel('minimax', 'MiniMax-M3', 'anthropic', { reasoningEffort: tier });
      await agentChat(messages, 'system');
    }
    for (const body of bodies) {
      expect(body.output_config).toBeUndefined();
      expect(body.reasoning_effort).toBeUndefined();
    }
  });
});


// Which providers skip the API rate limiter (they have no quota to protect) is the registry's answer since step 3.3c: the auth of
// the protocol the provider starts on. Proven on built-in ids that the registry is made to contradict the old catalogue about.
describe('the API rate limiter is skipped for a provider the registry says needs no key', () => {
  afterEach(() => resetProviderSource());
  const withAuth = (id: string, auth: string): void => {
    const base = BUILT_IN_SOURCE.get(id)!;
    setProviderSource({
      get: (wanted) => (wanted === id ? ({ ...base, protocols: base.protocols.map((p, i) => (i === 0 ? { ...p, auth } : p)) } as never) : BUILT_IN_SOURCE.get(wanted)),
      ids: () => BUILT_IN_SOURCE.ids!(),
    });
  };
  const checks = (): number => vi.mocked(checkApiRateLimit).mock.calls.length;

  it.each([['agentChat', agentChat], ['agentChatFallback', agentChatFallback]] as const)('%s: asks the limiter for a provider that needs a key, not for ollama or custom', async (_name, run) => {
    for (const [provider, asked] of [['openai', 1], ['z.ai', 1], ['ollama', 0], ['custom', 0]] as const) {
      vi.mocked(checkApiRateLimit).mockClear();
      useModel(provider, 'some-model', 'openai');
      await run(messages, 'system');
      expect(checks(), provider).toBe(asked);
    }
  });

  it.each([['agentChat', agentChat], ['agentChatFallback', agentChatFallback]] as const)('%s: does not ask for a provider made keyless by the registry, and asks for one made to need a key', async (_name, run) => {
    withAuth('openai', 'none');
    vi.mocked(checkApiRateLimit).mockClear();
    useModel('openai', 'some-model', 'openai');
    await run(messages, 'system');
    expect(checks()).toBe(0); // 3.14.0: openai needs a key, so the limiter was asked
    withAuth('ollama', 'bearer');
    vi.mocked(checkApiRateLimit).mockClear();
    useModel('ollama', 'some-model', 'openai');
    await run(messages, 'system');
    expect(checks()).toBe(1); // 3.14.0: ollama needs no key, so the limiter was skipped
  });

  it('a limiter that refuses stops a provider that needs a key (the check is a real gate, not a count)', async () => {
    vi.mocked(checkApiRateLimit).mockReturnValueOnce({ allowed: false, message: 'slow down' } as never);
    useModel('openai', 'some-model', 'openai');
    await expect(agentChat(messages, 'system')).rejects.toThrow('slow down');
  });
});

// ─── The kind of the provider decides, on the native turn and on the text-tool turn (step 3.3f K2 to K5, K11) ───────────────────────────────────
describe('agent turns — behaviour follows the kind of the provider, not its name', () => {
  const PREFS = { order: ['up-a'], allow_fallbacks: false };
  beforeEach(() => {
    resetTokenTracking();
    vi.mocked(readOpenRouterPreferences).mockReset();
    vi.mocked(readOpenRouterPreferences).mockReturnValue(PREFS);
    vi.mocked(streamOllamaNativeChat).mockClear();
  });
  afterEach(() => resetProviderSource());

  const TURNS = [['agentChat', agentChat], ['agentChatFallback', agentChatFallback]] as const;
  const runtime = (id: string) => ({ providerId: id, model: 'm', protocol: 'openai' as const });
  const records = () => getTokenRecords();

  it.each(TURNS)('%s: a provider of kind openrouter under ANOTHER id gets usage:{include:true} and the preferences; a generic one called openrouter gets neither and is not asked for them', async (name, run) => {
    injectProviders([{ id: 'my-router', from: 'openrouter' }, { id: 'openrouter', from: 'openrouter', kind: 'generic' }]);
    useModel('my-router', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('my-router'));
    if (name === 'agentChat') {
      expect(bodies[0].usage).toEqual({ include: true });
      expect(bodies[0].provider).toEqual(PREFS);
      expect(readOpenRouterPreferences).toHaveBeenCalledTimes(1);
    }
    vi.mocked(readOpenRouterPreferences).mockClear();
    bodies = [];
    useModel('openrouter', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('openrouter'));
    expect(Object.keys(bodies[0])).not.toContain('usage');
    expect(Object.keys(bodies[0])).not.toContain('provider');
    expect(readOpenRouterPreferences).not.toHaveBeenCalled();
  });

  it.each(TURNS)('%s: the cost the reply reports is recorded for the kind openrouter under any id, once, and not for a generic provider called openrouter', async (_name, run) => {
    injectProviders([{ id: 'my-router', from: 'openrouter' }, { id: 'openrouter', from: 'openrouter', kind: 'generic' }]);
    reply = { choices: [{ message: { content: 'done', tool_calls: [] } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0123 } };
    useModel('my-router', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('my-router'));
    expect(records().map((r) => [r.provider, r.actualCostUsd])).toEqual([['my-router', 0.0123]]);
    resetTokenTracking();
    useModel('openrouter', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('openrouter'));
    expect(records().map((r) => [r.provider, r.actualCostUsd])).toEqual([['openrouter', undefined]]);
  });

  it.each(TURNS)('%s: a cost that is not finite (JSON 1e999) is no cost: the new minor difference of K3 (3.3e recorded Infinity)', async (_name, run) => {
    global.fetch = vi.fn(async () => new Response('{"choices":[{"message":{"content":"done","tool_calls":[]}}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":1e999}}', { status: 200 })) as typeof fetch;
    useModel('openrouter', 'openrouter/auto', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('openrouter'));
    expect(records().map((r) => r.actualCostUsd)).toEqual([undefined]);
  });

  it.each(TURNS)('%s: Google\'s thinking tokens are added for the kind google under any id and not for a generic provider called google', async (_name, run) => {
    injectProviders([{ id: 'my-gemini', from: 'google' }, { id: 'google', from: 'google', kind: 'generic' }]);
    reply = { choices: [{ message: { content: 'done', tool_calls: [] } }], usage: { prompt_tokens: 47, completion_tokens: 7, total_tokens: 207 } };
    useModel('my-gemini', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('my-gemini'));
    expect(records().map((r) => [r.provider, r.completionTokens])).toEqual([['my-gemini', 160]]);
    resetTokenTracking();
    useModel('google', 'm', 'openai');
    await run(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('google'));
    expect(records().map((r) => [r.provider, r.completionTokens])).toEqual([['google', 7]]);
  });

  it('the thinking-token rule of kind google is for the OpenAI protocol only: on the Anthropic protocol a total above prompt + completion adds nothing', async () => {
    injectProviders([{ id: 'g-anth', from: 'deepseek', kind: 'google' }]);
    tracker.anthropicUsage = { promptTokens: 47, completionTokens: 7, totalTokens: 207 };
    try {
      reply = { content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 47, output_tokens: 7 } };
      useModel('g-anth', 'm', 'anthropic');
      await agentChat(messages, 'SYS', undefined, undefined, undefined, undefined, { providerId: 'g-anth', model: 'm', protocol: 'anthropic' });
      expect(getTokenRecords().map((r) => [r.provider, r.completionTokens])).toEqual([['g-anth', 7]]);
    } finally {
      tracker.anthropicUsage = null;
    }
  });

  it('the opt-in native Ollama transport of an agent turn follows the kind and the setting: a provider of kind ollama under another id, yes; a generic one called ollama, no', async () => {
    injectProviders([{ id: 'my-local', from: 'ollama' }, { id: 'ollama', from: 'ollama', kind: 'generic' }]);
    useModel('my-local', 'llama3', 'openai', { ollamaNativeApi: true });
    const out = await agentChat(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('my-local'));
    expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
    expect(out.content).toBe('native');
    expect(bodies).toEqual([]);
    useModel('my-local', 'llama3', 'openai', { ollamaNativeApi: false });
    await agentChat(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('my-local'));
    expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
    expect(bodies.length).toBe(1);
    useModel('ollama', 'llama3', 'openai', { ollamaNativeApi: true });
    await agentChat(messages, 'SYS', undefined, undefined, undefined, undefined, runtime('ollama'));
    expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
    expect(bodies.length).toBe(2);
  });

  it.each(['no-such-provider', 'constructor', '__proto__'])('%s: an id nobody declared is generic: it never reaches the body fields, the cost or the gap (and nothing throws a TypeError)', async (id) => {
    useModel(id, 'm', 'openai');
    reply = { choices: [{ message: { content: 'done', tool_calls: [] } }], usage: { prompt_tokens: 47, completion_tokens: 7, total_tokens: 207, cost: 1 } };
    const error = await agentChat(messages, 'SYS', undefined, undefined, undefined, undefined, runtime(id)).catch((e: Error) => e);
    expect(String((error as Error)?.message ?? '')).not.toMatch(/Cannot read properties/);
    for (const body of bodies) {
      expect(Object.keys(body)).not.toContain('usage');
      expect(Object.keys(body)).not.toContain('provider');
    }
    expect(getTokenRecords().map((r) => [r.completionTokens, r.actualCostUsd])).toEqual([[7, undefined]]);
  });
});

// ─── The output limit and the token field name of an agent turn (step 3.3f K9: sites G15 and G19 of the 3.3a review T-3 had only the corpus) ───────
describe('agent turns — the 16384 minimum and the name of the token field', () => {
  it('G15: the text-tool turn (agentChatFallback) never asks for less than the agent budget of 16384, on both protocols', async () => {
    useModel('z.ai', 'glm-5.3', 'openai', { maxTokens: 4096 });
    await agentChatFallback(messages, 'SYS');
    expect(bodies[0].max_tokens).toBe(16_384);
    bodies = [];
    useModel('z.ai', 'glm-5.3', 'anthropic', { maxTokens: 4096 });
    await agentChatFallback(messages, 'SYS');
    expect(bodies[0].max_tokens).toBe(16_384);
    bodies = [];
    // above the budget the user's value stands
    useModel('z.ai', 'glm-5.3', 'openai', { maxTokens: 30_000 });
    await agentChatFallback(messages, 'SYS');
    expect(bodies[0].max_tokens).toBe(30_000);
  });

  it('G19: a native agent turn on Chat Completions names the field as the provider says: max_completion_tokens for OpenAI, max_tokens for the others', async () => {
    useModel('openai', 'gpt-5.5', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'SYS');
    expect(bodies[0].max_completion_tokens).toBe(16_384);
    expect(bodies[0]).not.toHaveProperty('max_tokens');
    bodies = [];
    useModel('z.ai', 'glm-5.3', 'openai', { maxTokens: 4096 });
    await agentChat(messages, 'SYS');
    expect(bodies[0].max_tokens).toBe(16_384);
    expect(bodies[0]).not.toHaveProperty('max_completion_tokens');
  });

  it('G19, text-tool turn: the same field names', async () => {
    useModel('openai', 'gpt-5.5', 'openai', { maxTokens: 4096 });
    await agentChatFallback(messages, 'SYS');
    expect(bodies[0].max_completion_tokens).toBe(16_384);
    expect(bodies[0]).not.toHaveProperty('max_tokens');
  });
});

// Step 3.6b O1/O2: the agent turn, the text-tool turn and Ollama's own API take their sampling fields from the one rule (api/sampling.ts): the user's
// temperature or none, at most 1.0 on the Anthropic protocol, none for `supports.temperature: false`, none where a 400 taught it (on Ollama's own API
// too: 3.14.0 read the setting raw there and did not look at what was learned).
describe('the agent turn sends the temperature the user set, or none (step 3.6b)', () => {
  const ADDRESS = 'https://api.example.test';
  const nativeTemperature = (): unknown => {
    const calls = vi.mocked(streamOllamaNativeChat).mock.calls;
    return (calls[calls.length - 1][0] as { temperature?: unknown }).temperature;
  };
  const teach = (provider: string, model: string) => bodyForRetry(newCorrectionRun(), {
    providerId: provider, baseUrl: ADDRESS, model, protocol: 'openai-chat', status: 400,
    text: 'temperature is not supported for this model', body: { temperature: 1 }, carriesTools: false, streaming: false,
  })!.confirm();
  type Turn = 'agent' | 'fallback';
  async function body(turn: Turn, provider: string, model: string, protocol: 'openai' | 'anthropic', temperature: unknown): Promise<Record<string, unknown>> {
    bodies = [];
    useModel(provider, model, protocol, { temperature });
    if (turn === 'agent') await agentChat(messages, 'system');
    else await agentChatFallback(messages, 'system');
    expect(bodies.length, `${turn} ${provider}`).toBeGreaterThan(0);
    return bodies[0];
  }
  async function native(temperature: unknown): Promise<unknown> {
    useModel('ollama', 'llama3.2', 'openai', { temperature, ollamaNativeApi: true, ollamaNumCtx: 4096 });
    await agentChat(messages, 'system');
    return nativeTemperature();
  }
  beforeEach(() => { forgetLearned(); vi.mocked(streamOllamaNativeChat).mockClear(); });
  afterEach(() => { forgetLearned(); });

  it('sends none by default (null, or no value), on the agent turn and the text-tool turn of both protocols and on Ollama\'s own API', async () => {
    for (const turn of ['agent', 'fallback'] as const) {
      for (const [provider, model, protocol] of [['z.ai', 'glm-5.3', 'openai'], ['z.ai', 'glm-5.3', 'anthropic'], ['anthropic', 'claude-sonnet-4-6', 'anthropic']] as const) {
        expect(await body(turn, provider, model, protocol, null), `${turn} ${provider} ${protocol}`).not.toHaveProperty('temperature');
        expect(await body(turn, provider, model, protocol, undefined), `${turn} ${provider} ${protocol}`).not.toHaveProperty('temperature');
      }
    }
    expect(await native(null)).toBeUndefined();
    expect(await native(undefined)).toBeUndefined();
  });

  it('sends the user\'s value as it is on Chat Completions and Ollama\'s own API, at most 1.0 on the Anthropic protocol; 0 is a value', async () => {
    for (const turn of ['agent', 'fallback'] as const) {
      expect((await body(turn, 'z.ai', 'glm-5.3', 'openai', 1.5)).temperature, turn).toBe(1.5);
      expect((await body(turn, 'z.ai', 'glm-5.3', 'anthropic', 1.5)).temperature, turn).toBe(1);
      expect((await body(turn, 'anthropic', 'claude-sonnet-4-6', 'anthropic', 1.5)).temperature, turn).toBe(1);
      expect((await body(turn, 'anthropic', 'claude-sonnet-4-6', 'anthropic', 0.3)).temperature, turn).toBe(0.3);
      expect((await body(turn, 'z.ai', 'glm-5.3', 'openai', 0)).temperature, turn).toBe(0);
      expect((await body(turn, 'z.ai', 'glm-5.3', 'anthropic', 0)).temperature, turn).toBe(0);
    }
    expect(await native(1.5)).toBe(1.5);
    expect(await native(2)).toBe(2);
    expect(await native(0)).toBe(0);
  });

  it('sends none for a stored value that is not a valid temperature (Number(null) would be 0 there: it is not sent)', async () => {
    for (const junk of ['0.5', 'hot', -1, 3, Number.NaN, true]) {
      for (const turn of ['agent', 'fallback'] as const) {
        expect(await body(turn, 'z.ai', 'glm-5.3', 'openai', junk), `${turn} ${String(junk)}`).not.toHaveProperty('temperature');
        expect(await body(turn, 'anthropic', 'claude-sonnet-4-6', 'anthropic', junk), `${turn} ${String(junk)}`).not.toHaveProperty('temperature');
      }
      expect(await native(junk), String(junk)).toBeUndefined();
    }
  });

  it('sends none for a model whose entry says supports.temperature: false', async () => {
    for (const turn of ['agent', 'fallback'] as const) {
      expect(await body(turn, 'anthropic', 'claude-opus-5-5', 'anthropic', 0.5), turn).not.toHaveProperty('temperature');
      expect(await body(turn, 'google', 'gemini-3.7-flash', 'openai', 1.5), turn).not.toHaveProperty('temperature');
    }
  });

  it('sends none where a 400 taught it, on every turn of that provider and model (Ollama\'s own API included), and the user\'s value elsewhere', async () => {
    teach('z.ai', 'glm-5.3');
    for (const turn of ['agent', 'fallback'] as const) {
      expect(await body(turn, 'z.ai', 'glm-5.3', 'openai', 1.5), turn).not.toHaveProperty('temperature');
      expect(await body(turn, 'z.ai', 'glm-5.3', 'anthropic', 1.5), turn).not.toHaveProperty('temperature');
      expect((await body(turn, 'z.ai', 'glm-5.3-flash', 'openai', 1.5)).temperature, turn).toBe(1.5);
      expect((await body(turn, 'deepseek', 'glm-5.3', 'openai', 1.5)).temperature, turn).toBe(1.5);
    }
    expect(await native(1.5)).toBe(1.5);
    teach('ollama', 'llama3.2');
    expect(await native(1.5)).toBeUndefined();
  });
});
