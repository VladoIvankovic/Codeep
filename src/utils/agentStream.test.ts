import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Hoisted mocks ────────────────────────────────────────────────────────────
const { mockRecordTokenUsage, mockExtractOpenAIUsage, mockExtractAnthropicUsage,
        mockParseOpenAIToolCalls, mockParseAnthropicToolCalls, mockParseToolCalls } = vi.hoisted(() => ({
  mockRecordTokenUsage: vi.fn(),
  mockExtractOpenAIUsage: vi.fn(),
  mockExtractAnthropicUsage: vi.fn(),
  mockParseOpenAIToolCalls: vi.fn(),
  mockParseAnthropicToolCalls: vi.fn(),
  mockParseToolCalls: vi.fn(),
}));

vi.mock('./tokenTracker', () => ({
  recordTokenUsage: mockRecordTokenUsage,
  extractOpenAIUsage: mockExtractOpenAIUsage,
  extractAnthropicUsage: mockExtractAnthropicUsage,
}));
vi.mock('./toolParsing', () => ({
  parseOpenAIToolCalls: mockParseOpenAIToolCalls,
  parseAnthropicToolCalls: mockParseAnthropicToolCalls,
  parseToolCalls: mockParseToolCalls,
}));
vi.mock('./tools', () => ({}));

import { handleStream, handleOpenAIAgentStream, handleAnthropicAgentStream } from './agentStream';
import { injectProviders, resetProviderSource } from './__fixtures__/kindProviders';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a ReadableStream from SSE-formatted lines.
 */
function makeSSEStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const text = lines.join('\n') + '\n';
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function sseData(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}`;
}

describe('handleStream', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns joined content from OpenAI delta chunks', async () => {
    const lines = [
      sseData({ choices: [{ delta: { content: 'Hello ' } }] }),
      sseData({ choices: [{ delta: { content: 'world' } }] }),
      'data: [DONE]',
    ];
    const onChunk = vi.fn();
    const result = await handleStream(makeSSEStream(lines), 'openai', onChunk);
    expect(result).toBe('Hello world');
    expect(onChunk).toHaveBeenCalledWith('Hello ');
    expect(onChunk).toHaveBeenCalledWith('world');
  });

  it('returns joined content from Anthropic content_block_delta chunks', async () => {
    const lines = [
      sseData({ type: 'content_block_delta', delta: { text: 'Hi ' } }),
      sseData({ type: 'content_block_delta', delta: { text: 'there' } }),
    ];
    const onChunk = vi.fn();
    const result = await handleStream(makeSSEStream(lines), 'anthropic', onChunk);
    expect(result).toBe('Hi there');
    expect(onChunk).toHaveBeenCalledTimes(2);
  });

  it('skips [DONE] marker', async () => {
    const lines = [
      sseData({ choices: [{ delta: { content: 'text' } }] }),
      'data: [DONE]',
    ];
    const result = await handleStream(makeSSEStream(lines), 'openai', vi.fn());
    expect(result).toBe('text');
  });

  it('skips malformed JSON lines', async () => {
    const lines = [
      'data: not-valid-json',
      sseData({ choices: [{ delta: { content: 'valid' } }] }),
    ];
    const result = await handleStream(makeSSEStream(lines), 'openai', vi.fn());
    expect(result).toBe('valid');
  });

  it('returns empty string when no content chunks', async () => {
    const lines = ['data: [DONE]'];
    const result = await handleStream(makeSSEStream(lines), 'openai', vi.fn());
    expect(result).toBe('');
  });

  it('ignores non-data lines', async () => {
    const lines = [
      'event: message',
      sseData({ choices: [{ delta: { content: 'hi' } }] }),
    ];
    const result = await handleStream(makeSSEStream(lines), 'openai', vi.fn());
    expect(result).toBe('hi');
  });
});

describe('handleOpenAIAgentStream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParseOpenAIToolCalls.mockReturnValue([]);
    mockParseToolCalls.mockReturnValue([]);
    mockExtractOpenAIUsage.mockReturnValue(null);
  });

  it('returns content with usedNativeTools: true when no tool calls', async () => {
    const lines = [
      sseData({ choices: [{ delta: { content: 'Hello' } }] }),
      'data: [DONE]',
    ];
    const result = await handleOpenAIAgentStream(makeSSEStream(lines), vi.fn(), 'gpt-4', 'openai');
    expect(result.content).toBe('Hello');
    expect(result.usedNativeTools).toBe(true);
    expect(result.toolCalls).toEqual([]);
  });

  it('accumulates tool call arguments across multiple chunks', async () => {
    const mockToolCall = { tool: 'read_file', parameters: { path: 'src/index.ts' } };
    mockParseOpenAIToolCalls.mockReturnValue([mockToolCall]);

    const lines = [
      sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'tc1', function: { name: 'read_file', arguments: '{"path":' } }] } }] }),
      sseData({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"src/index.ts"}' } }] } }] }),
      'data: [DONE]',
    ];
    const result = await handleOpenAIAgentStream(makeSSEStream(lines), vi.fn(), 'gpt-4', 'openai');
    expect(mockParseOpenAIToolCalls).toHaveBeenCalledWith([
      { id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/index.ts"}' } },
    ]);
    expect(result.toolCalls).toEqual([mockToolCall]);
  });

  it('falls back to text-based tool parsing when no native tool calls but content has them', async () => {
    const mockTextToolCall = { tool: 'read_file', parameters: { path: 'foo.ts' } };
    mockParseOpenAIToolCalls.mockReturnValue([]); // no native
    mockParseToolCalls.mockReturnValue([mockTextToolCall]);

    const lines = [
      sseData({ choices: [{ delta: { content: '<read_file><path>foo.ts</path></read_file>' } }] }),
      'data: [DONE]',
    ];
    const result = await handleOpenAIAgentStream(makeSSEStream(lines), vi.fn(), 'gpt-4', 'openai');
    expect(result.usedNativeTools).toBe(false);
    expect(result.toolCalls).toEqual([mockTextToolCall]);
  });

  it('records token usage when usage data present in stream', async () => {
    const usagePayload = { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
    mockExtractOpenAIUsage.mockReturnValue({ inputTokens: 10, outputTokens: 5 });

    const lines = [
      sseData({ choices: [{ delta: { content: 'ok' } }], ...usagePayload }),
      'data: [DONE]',
    ];
    await handleOpenAIAgentStream(makeSSEStream(lines), vi.fn(), 'gpt-4', 'openai');
    expect(mockRecordTokenUsage).toHaveBeenCalled();
  });

  it('handles malformed JSON lines without throwing', async () => {
    const lines = [
      'data: {broken json',
      sseData({ choices: [{ delta: { content: 'safe' } }] }),
    ];
    const result = await handleOpenAIAgentStream(makeSSEStream(lines), vi.fn(), 'gpt-4', 'openai');
    expect(result.content).toBe('safe');
  });
});

describe('handleAnthropicAgentStream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParseAnthropicToolCalls.mockReturnValue([]);
    mockParseToolCalls.mockReturnValue([]);
  });

  it('returns text content from text blocks', async () => {
    const lines = [
      sseData({ type: 'content_block_start', content_block: { type: 'text' } }),
      sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello world' } }),
      sseData({ type: 'content_block_stop' }),
    ];
    const result = await handleAnthropicAgentStream(makeSSEStream(lines), vi.fn(), 'claude-3', 'anthropic');
    expect(result.content).toBe('Hello world');
    expect(result.usedNativeTools).toBe(true);
  });

  it('calls onChunk for each text delta', async () => {
    const onChunk = vi.fn();
    const lines = [
      sseData({ type: 'content_block_start', content_block: { type: 'text' } }),
      sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi ' } }),
      sseData({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'there' } }),
    ];
    await handleAnthropicAgentStream(makeSSEStream(lines), onChunk, 'claude-3', 'anthropic');
    expect(onChunk).toHaveBeenCalledWith('Hi ');
    expect(onChunk).toHaveBeenCalledWith('there');
  });

  it('accumulates tool use block input deltas', async () => {
    const mockToolCall = { tool: 'read_file', parameters: { path: 'src/index.ts' } };
    mockParseAnthropicToolCalls.mockReturnValue([mockToolCall]);

    const lines = [
      sseData({ type: 'content_block_start', content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file' } }),
      sseData({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"path":"src/' } }),
      sseData({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'index.ts"}' } }),
      sseData({ type: 'content_block_stop' }),
    ];
    const result = await handleAnthropicAgentStream(makeSSEStream(lines), vi.fn(), 'claude-3', 'anthropic');
    expect(result.toolCalls).toEqual([mockToolCall]);
  });

  it('records token usage from message_delta', async () => {
    mockExtractAnthropicUsage.mockReturnValue({ inputTokens: 20, outputTokens: 10 });
    const lines = [
      sseData({ type: 'message_delta', usage: { output_tokens: 10 } }),
    ];
    await handleAnthropicAgentStream(makeSSEStream(lines), vi.fn(), 'claude-3', 'anthropic');
    expect(mockRecordTokenUsage).toHaveBeenCalled();
  });

  it('returns empty content with no tool calls for empty stream', async () => {
    const result = await handleAnthropicAgentStream(makeSSEStream([]), vi.fn(), 'claude-3', 'anthropic');
    expect(result.content).toBe('');
    expect(result.toolCalls).toEqual([]);
  });

  // Opus 5.5 / Sonnet 5.5 think first; the thinking block must not leak into the reply.
  it('ignores a leading thinking block and keeps the text after it', async () => {
    const onChunk = vi.fn();
    const lines = [
      sseData({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
      sseData({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hidden' } }),
      sseData({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }),
      sseData({ type: 'content_block_stop', index: 0 }),
      sseData({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
      sseData({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Answer.' } }),
      sseData({ type: 'content_block_stop', index: 1 }),
      sseData({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }),
    ];
    const result = await handleAnthropicAgentStream(makeSSEStream(lines), onChunk, 'claude-sonnet-5-5', 'anthropic');
    expect(result.content).toBe('Answer.');
    expect(onChunk.mock.calls).toEqual([['Answer.']]);
  });

  // "A refusal can cut a tool_use off mid-input, so never execute that turn's
  // tools" (Anthropic). Before, the turn came back empty and runAgent re-sent it.
  it('turns a decline into its notice and runs none of the turn\'s tools', async () => {
    mockParseAnthropicToolCalls.mockReturnValue([{ tool: 'write_file', parameters: {} }]);
    const onChunk = vi.fn();
    const lines = [
      sseData({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      sseData({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Writing it' } }),
      sseData({ type: 'content_block_stop', index: 0 }),
      sseData({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'write_file' } }),
      sseData({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"x' } }),
      sseData({ type: 'content_block_stop', index: 1 }),
      sseData({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'general_harms' } }, usage: { output_tokens: 9 } }),
    ];
    const result = await handleAnthropicAgentStream(makeSSEStream(lines), onChunk, 'claude-sonnet-5-5', 'anthropic');
    expect(result.content).toBe('Claude declined this request (category: general_harms).');
    expect(result.toolCalls).toEqual([]);
    expect(onChunk).toHaveBeenLastCalledWith('\n\nClaude declined this request (category: general_harms).');
  });
});

describe('handleStream — Anthropic decline', () => {
  it('returns the notice for an Anthropic refusal, and leaves OpenAI streams alone', async () => {
    const onChunk = vi.fn();
    const lines = [
      sseData({ type: 'message_start', message: { usage: { input_tokens: 3 } } }),
      sseData({ type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: null }, usage: { output_tokens: 0 } }),
    ];
    expect(await handleStream(makeSSEStream(lines), 'anthropic', onChunk)).toBe('Claude declined this request.');
    expect(onChunk).toHaveBeenCalledWith('Claude declined this request.');

    const openai = [sseData({ choices: [{ delta: { content: 'ok' } }] }), 'data: [DONE]'];
    expect(await handleStream(makeSSEStream(openai), 'openai', vi.fn())).toBe('ok');
  });
});

// ─── The kind of the provider decides what is recorded (step 3.3f K2 to K4, K11) ────────────────────────────────────────────────────────────────
describe('handleOpenAIAgentStream — cost and thinking tokens follow the kind of the provider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParseOpenAIToolCalls.mockReturnValue([]);
    mockParseToolCalls.mockReturnValue([]);
    mockExtractOpenAIUsage.mockReturnValue(null);
  });
  afterEach(() => resetProviderSource());

  const run = (provider: string, usage: string | Record<string, unknown>) =>
    handleOpenAIAgentStream(makeSSEStream([sseData({ choices: [{ delta: { content: 'ok' } }] }), typeof usage === 'string' ? `data: ${usage}` : sseData(usage), 'data: [DONE]']), vi.fn(), 'm', provider);
  const GAP = { promptTokens: 47, completionTokens: 7, totalTokens: 207 };

  it('records the cost the reply reports for a provider of kind openrouter (any id) and none for a generic provider called openrouter', async () => {
    injectProviders([{ id: 'my-router', from: 'openrouter' }, { id: 'openrouter', from: 'openrouter', kind: 'generic' }]);
    mockExtractOpenAIUsage.mockReturnValue({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    await run('my-router', { choices: [], usage: { cost: 0.0123 } });
    expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
    expect(mockRecordTokenUsage.mock.calls[0][3]).toBe(0.0123);
    mockRecordTokenUsage.mockClear();
    await run('openrouter', { choices: [], usage: { cost: 0.0123 } });
    expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
    expect(mockRecordTokenUsage.mock.calls[0][3]).toBeUndefined();
  });

  it('a cost that is not finite (JSON 1e999) is not recorded as a cost: it falls back to the price list (the new minor difference, K3)', async () => {
    mockExtractOpenAIUsage.mockReturnValue({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    await run('openrouter', '{"choices":[],"usage":{"cost":1e999}}');
    expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
    expect(mockRecordTokenUsage.mock.calls[0][3]).toBeUndefined();
  });

  it('adds Google\'s thinking tokens for a provider of kind google (any id), not for a generic provider called google; extractOpenAIUsage gets ONE argument', async () => {
    injectProviders([{ id: 'my-gemini', from: 'google' }, { id: 'google', from: 'google', kind: 'generic' }]);
    mockExtractOpenAIUsage.mockImplementation(() => ({ ...GAP }));
    await run('my-gemini', { choices: [], usage: { any: 1 } });
    expect((mockRecordTokenUsage.mock.calls[0][0] as { completionTokens: number }).completionTokens).toBe(160);
    mockRecordTokenUsage.mockClear();
    await run('google', { choices: [], usage: { any: 1 } });
    expect((mockRecordTokenUsage.mock.calls[0][0] as { completionTokens: number }).completionTokens).toBe(7);
    for (const call of mockExtractOpenAIUsage.mock.calls) expect(call.length).toBe(1);
  });

  it('an unknown provider and a name from Object.prototype are generic: no cost, no gap, no exception', async () => {
    mockExtractOpenAIUsage.mockImplementation(() => ({ ...GAP }));
    for (const id of ['no-such-provider', 'constructor', '__proto__', 'toString']) {
      mockRecordTokenUsage.mockClear();
      await run(id, { choices: [], usage: { cost: 1 } });
      expect(mockRecordTokenUsage, id).toHaveBeenCalledTimes(1);
      expect(mockRecordTokenUsage.mock.calls[0][3], id).toBeUndefined();
      expect((mockRecordTokenUsage.mock.calls[0][0] as { completionTokens: number }).completionTokens, id).toBe(7);
    }
  });
});
