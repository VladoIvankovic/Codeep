import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';

// ─── Mock setup ──────────────────────────────────────────────────────────────
// Mock config module
vi.mock('../config/index', () => ({
  // Real implementation, not a stub: this guard is the reason a key with an
  // invisible character now fails with a sentence instead of a ByteString
  // error, and a stub that always passes would hide a regression in it.
  describeUnsendableKey: (key: string) => {
    for (let i = 0; i < key.length; i++) {
      if (key.charCodeAt(i) > 0xFF) return `character ${i + 1} of the key is unsendable`;
    }
    return null;
  },
  config: {
    get: vi.fn((key: string) => {
      const defaults: Record<string, unknown> = {
        protocol: 'openai',
        model: 'gpt-4',
        provider: 'openai',
        language: 'en',
        apiTimeout: 30000,
        temperature: 0.7,
        maxTokens: 4096,
      };
      return defaults[key];
    }),
  },
  getApiKey: vi.fn(() => 'test-api-key'),
  // chatOpenAI now resolves the base URL via config (handles Ollama/Custom/
  // OPENAI_BASE_URL overrides). Mock it to the same host the assertions expect.
  resolveBaseUrl: vi.fn((_id: string, _proto: string) => 'https://api.example.com'),
  Message: undefined,
}));

vi.mock('../utils/retry', () => ({
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  isNetworkError: vi.fn((e: unknown) => (e as Error).message?.includes('fetch')),
  isTimeoutError: vi.fn(() => false),
}));

vi.mock('../utils/logger', () => ({
  logApiRequest: vi.fn(),
  logApiResponse: vi.fn(),
  logAppError: vi.fn(),
}));

vi.mock('../utils/projectIntelligence', () => ({
  loadProjectIntelligence: vi.fn(() => null),
  generateContextFromIntelligence: vi.fn(() => ''),
}));

vi.mock('../utils/agent', () => ({
  loadProjectRules: vi.fn(() => ''),
}));

vi.mock('../utils/tokenTracker', () => ({
  recordTokenUsage: vi.fn(),
  extractOpenAIUsage: vi.fn(() => null),
  extractAnthropicUsage: vi.fn(() => null),
}));

// ─── Import after mocks ───────────────────────────────────────────────────────
vi.mock('./ollamaNative.js', () => ({
  getOllamaContextLength: vi.fn(async () => 8192),
  streamOllamaNativeChat: vi.fn(),
}));

import { chat, validateApiKey, setProjectContext } from './index';
import { streamOllamaNativeChat } from './ollamaNative.js';
import { config, getApiKey, resolveBaseUrl } from '../config/index';
import { providerFor, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { withRetry } from '../utils/retry';
import { recordTokenUsage, extractOpenAIUsage, extractAnthropicUsage } from '../utils/tokenTracker';

const mockConfig = config as unknown as { get: ReturnType<typeof vi.fn> };
const mockGetApiKey = getApiKey as ReturnType<typeof vi.fn>;
const mockResolveBaseUrl = resolveBaseUrl as ReturnType<typeof vi.fn>;
const mockWithRetry = withRetry as ReturnType<typeof vi.fn>;
const mockRecordTokenUsage = recordTokenUsage as ReturnType<typeof vi.fn>;
const mockExtractOpenAIUsage = extractOpenAIUsage as ReturnType<typeof vi.fn>;
const mockExtractAnthropicUsage = extractAnthropicUsage as ReturnType<typeof vi.fn>;

// Helper to build a minimal JSON Response
function makeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('parseApiError (via chat() error path)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
  });

  it('surfaces OpenAI JSON error message', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 })
    );
    await expect(chat('hi')).rejects.toThrow('invalid key');
  });

  it('surfaces Anthropic JSON error message', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Not authorized' }), { status: 401 })
    );
    await expect(chat('hi')).rejects.toThrow('Not authorized');
  });

  it('truncates long non-JSON error bodies', async () => {
    const longBody = 'x'.repeat(300);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response(longBody, { status: 500 })
    );
    await expect(chat('hi')).rejects.toThrow('...');
  });
});

describe('chat() — OpenAI protocol', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();

    mockConfig.get.mockImplementation((key: string) => {
      const vals: Record<string, unknown> = {
        protocol: 'openai',
        model: 'gpt-4',
        provider: 'openai',
        language: 'en',
        apiTimeout: 30000,
        temperature: 0.7,
        maxTokens: 4096,
      };
      return vals[key];
    });

    mockGetApiKey.mockReturnValue('test-key');

    // Let withRetry pass-through by default
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
  });

  it('throws if API key is missing', async () => {
    mockGetApiKey.mockReturnValue('');
    await expect(chat('hello')).rejects.toThrow('API key not configured');
  });

  // Google removed temperature/top_p/top_k in the Gemini 3.7 generation, and
  // Google is served over THIS path, not the Anthropic one — so gating the
  // omission on a provider-level flag alone would let the parameter through to
  // a model that rejects it. The entry of the model says `supports.temperature: false`.
  it('omits temperature for a model whose generation removed it', async () => {
    mockConfig.get.mockImplementation((key: string) => ({
      protocol: 'openai', model: 'gemini-3.7-flash', provider: 'google',
      language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096,
    } as Record<string, unknown>)[key]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse({ choices: [{ message: { content: 'ok' } }] }),
    );

    await chat('hi');

    const [, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    const sent = JSON.parse((opts as RequestInit).body as string);
    expect(sent.model).toBe('gemini-3.7-flash');
    expect(sent).not.toHaveProperty('temperature');
  });

  it('still sends temperature for a model that accepts it', async () => {
    mockConfig.get.mockImplementation((key: string) => ({
      protocol: 'openai', model: 'glm-5.3', provider: 'z.ai',
      language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096,
    } as Record<string, unknown>)[key]);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse({ choices: [{ message: { content: 'ok' } }] }),
    );

    await chat('hi');

    const [, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    const sent = JSON.parse((opts as RequestInit).body as string);
    expect(sent.temperature).toBe(0.7);
  });

  // OpenAI's whole provider takes the default temperature only: its `*` family says `supports.temperature: false`.
  it('omits temperature for every model of OpenAI, which only takes the default', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeResponse({ choices: [{ message: { content: 'ok' } }] }),
    );

    await chat('hi');

    const [, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    const sent = JSON.parse((opts as RequestInit).body as string);
    expect(sent).not.toHaveProperty('temperature');
    expect(sent.max_completion_tokens).toBe(4096);
    expect(sent).not.toHaveProperty('max_tokens');
  });

  it('calls /chat/completions with correct headers and returns content', async () => {
    const body = { choices: [{ message: { content: 'Hello!' } }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    const result = await chat('hi');

    expect(result).toBe('Hello!');
    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toContain('/chat/completions');
    expect(opts.headers['Authorization']).toBe('Bearer test-key');
  });

  // The auth header is the ENTRY's `auth` (step 3.3e), not a style the caller picks: a provider whose OpenAI entry says `x-api-key` sends that.
  it('sends x-api-key and no Authorization when the entry of the provider says x-api-key', async () => {
    const template = providerFor('openai')!;
    setProviderSource({ ids: () => ['xkey'], get: (id) => (id === 'xkey' ? ({ ...template, id: 'xkey', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://xkey.example.test/v1', auth: 'x-api-key' }] } as never) : null) });
    try {
      mockConfig.get.mockImplementation((key: string) => ({ protocol: 'openai', model: 'm', provider: 'xkey', language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096 } as Record<string, unknown>)[key]);
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
      await chat('hi');
      const [, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(opts.headers['x-api-key']).toBe('test-key');
      expect(opts.headers['Authorization']).toBeUndefined();
      expect(opts.headers['Content-Type']).toBe('application/json');
    } finally {
      resetProviderSource();
    }
  });

  it('strips <think> tags from response', async () => {
    const body = { choices: [{ message: { content: '<think>internal</think>Final answer' } }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    const result = await chat('hi');
    expect(result).toBe('Final answer');
    expect(result).not.toContain('<think>');
  });

  it('records token usage when API returns usage', async () => {
    const body = {
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));
    mockExtractOpenAIUsage.mockReturnValueOnce({ promptTokens: 10, completionTokens: 20, totalTokens: 30 });

    await chat('hi');

    expect(mockRecordTokenUsage).toHaveBeenCalledWith(
      { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      'gpt-4',
      'openai',
      undefined,    // actualCostUsd — only set for OpenRouter responses
    );
  });

  it('throws user-friendly network error on fetch failure', async () => {
    const netErr = new TypeError('Failed to fetch');
    mockWithRetry.mockRejectedValueOnce(netErr);

    // isNetworkError mock needs to return true for this
    const { isNetworkError } = await import('../utils/retry');
    (isNetworkError as ReturnType<typeof vi.fn>).mockReturnValueOnce(true);

    await expect(chat('hi')).rejects.toThrow(/internet|network/i);
  });

  it('re-throws timeout error without wrapping', async () => {
    const { TimeoutError } = await import('./index');
    const timeoutErr = new TimeoutError('timed out');
    mockWithRetry.mockRejectedValueOnce(timeoutErr);

    await expect(chat('hi')).rejects.toBeInstanceOf(TimeoutError);
  });

  it('re-throws AbortError without network-error wrapping', async () => {
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    mockWithRetry.mockRejectedValueOnce(abortErr);

    await expect(chat('hi')).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('chat() — Anthropic protocol', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();

    mockConfig.get.mockImplementation((key: string) => {
      const vals: Record<string, unknown> = {
        protocol: 'anthropic',
        model: 'claude-3',
        provider: 'anthropic',
        language: 'en',
        apiTimeout: 30000,
        temperature: 0.7,
        maxTokens: 4096,
      };
      return vals[key];
    });

    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
  });

  it('calls /v1/messages with anthropic-version header', async () => {
    const body = { content: [{ type: 'text', text: 'Hi there' }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    const result = await chat('hello');

    expect(result).toBe('Hi there');
    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toContain('/v1/messages');
    expect(opts.headers['anthropic-version']).toBe('2023-06-01');
    expect(opts.headers['x-api-key']).toBe('test-key');
  });

  it('strips <think> tags from Anthropic response', async () => {
    const body = { content: [{ type: 'text', text: '<think>reasoning</think>Result' }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    const result = await chat('hi');
    expect(result).toBe('Result');
  });

  it('records token usage from Anthropic response', async () => {
    const body = { content: [{ type: 'text', text: 'ok' }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));
    mockExtractAnthropicUsage.mockReturnValueOnce({ promptTokens: 5, completionTokens: 15, totalTokens: 20 });

    await chat('hi');

    expect(mockRecordTokenUsage).toHaveBeenCalledWith(
      { promptTokens: 5, completionTokens: 15, totalTokens: 20 },
      'claude-3',
      'anthropic'
    );
  });

  // "A response can begin with thinking blocks, so code that reads
  // content[0].text breaks" (Migrating to Claude Sonnet 5.5). At the default
  // display "omitted" the thinking block carries no text at all.
  it('reads the reply by block type when a thinking block comes first', async () => {
    const body = {
      content: [
        { type: 'thinking', thinking: '', signature: 'sig' },
        { type: 'text', text: 'First part. ' },
        { type: 'text', text: 'Second part.' },
      ],
      stop_reason: 'end_turn',
    };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    expect(await chat('hi')).toBe('First part. Second part.');
  });

  // A decline is HTTP 200 with stop_reason "refusal" and no content; it used to
  // come back as an empty reply.
  it('says Claude declined, with the category, instead of returning nothing', async () => {
    const body = { content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: null } };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    expect(await chat('hi')).toBe('Claude declined this request (category: cyber).');
  });

  it('streams the decline notice too, after any partial text', async () => {
    const events = [
      { type: 'message_start', message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Partial' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'bio' } }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ];
    const sse = events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n`).join('\n');
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response(sse, { status: 200 }));
    const chunks: string[] = [];

    const result = await chat('hi', [], (c) => chunks.push(c));

    expect(chunks).toEqual(['Partial', '\n\nClaude declined this request (category: bio).']);
    expect(result).toBe('Claude declined this request (category: bio).');
  });
});

describe('chat() — shouldRetry predicate', () => {
  let capturedShouldRetry: ((e: Error) => boolean) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();

    mockConfig.get.mockImplementation((key: string) => {
      const vals: Record<string, unknown> = {
        protocol: 'openai', model: 'gpt-4', provider: 'openai',
        language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096,
      };
      return vals[key];
    });
    mockGetApiKey.mockReturnValue('key');

    // Capture shouldRetry so we can test it
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>, opts: { shouldRetry?: (e: Error) => boolean }) => {
      capturedShouldRetry = opts?.shouldRetry;
      return fn();
    });

    // Fake a successful fetch so the wrapping succeeds
    const successBody = { choices: [{ message: { content: 'ok' } }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(makeResponse(successBody));
  });

  it('does not retry on AbortError', async () => {
    await chat('hi');
    const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(capturedShouldRetry?.(abortErr)).toBe(false);
  });

  it('does not retry on timeout errors', async () => {
    await chat('hi');
    const { TimeoutError } = await import('./index');
    const timeoutErr = new TimeoutError('timeout');
    expect(capturedShouldRetry?.(timeoutErr)).toBe(false);
  });

  it('does not retry on 400 client errors', async () => {
    await chat('hi');
    const { ApiError } = await import('./index');
    const err = new ApiError('bad request', 400);
    expect(capturedShouldRetry?.(err)).toBe(false);
  });

  it('does not retry on 401 client errors', async () => {
    await chat('hi');
    const { ApiError } = await import('./index');
    const err = new ApiError('unauthorized', 401);
    expect(capturedShouldRetry?.(err)).toBe(false);
  });

  it('retries on 429 rate limit', async () => {
    await chat('hi');
    const { ApiError } = await import('./index');
    const err = new ApiError('rate limited', 429);
    expect(capturedShouldRetry?.(err)).toBe(true);
  });

  it('retries on 500 server error', async () => {
    await chat('hi');
    const { ApiError } = await import('./index');
    const err = new ApiError('server error', 500);
    expect(capturedShouldRetry?.(err)).toBe(true);
  });

  it('retries on network errors', async () => {
    await chat('hi');
    // status undefined — treated as retryable
    const err = new Error('network failure');
    expect(capturedShouldRetry?.(err)).toBe(true);
  });
});

describe('an unsendable key', () => {
  // The first version of this message told people to run `/key`, which does
  // not exist — the command is `/login`. A message that names a command the
  // app does not have is worse than a vague one.
  it('points at a command that actually exists', async () => {
    const { COMMANDS } = await import('../renderer/commands/registry');
    const names = new Set(COMMANDS.flatMap(c => [c.name, ...(c.aliases ?? [])]));
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
    const referenced = [...source.matchAll(/run \/([a-z]+) to/g)].map(m => m[1]);

    expect(referenced.length).toBeGreaterThan(0);
    for (const cmd of referenced) {
      expect(names.has(cmd), `/${cmd} is referenced in an error but is not a command`).toBe(true);
    }
  });
});

describe('validateApiKey()', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();

    mockConfig.get.mockImplementation((key: string) => {
      const vals: Record<string, unknown> = { provider: 'openai' };
      return vals[key];
    });
  });

  it('returns valid:true when API responds 200', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('{}', { status: 200 })
    );

    const result = await validateApiKey('my-key');
    expect(result.valid).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it('returns valid:false with error on non-200 response', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401 })
    );

    const result = await validateApiKey('bad-key');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('401');
  });

  it('returns valid:false when provider is unknown', async () => {

    const result = await validateApiKey('any-key', 'nonexistent-provider');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Unknown provider');
  });

  it('returns valid:false when baseUrl is missing', async () => {
    // validateApiKey resolves the endpoint via resolveBaseUrl now.
    mockResolveBaseUrl.mockReturnValueOnce(null);

    const result = await validateApiKey('any-key');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('No endpoint');
  });

  it('returns valid:false on fetch error', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await validateApiKey('my-key');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('sends anthropic-version header for anthropic protocol', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('{}', { status: 200 })
    );

    await validateApiKey('claude-key', 'anthropic');

    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toMatch(/\/v1\/messages$/);
    expect(opts.headers['anthropic-version']).toBe('2023-06-01');
    expect(opts.headers['x-api-key']).toBe('claude-key');
  });

  it('goes over the protocol the REGISTRY says the provider starts on, not the old entry\'s defaultProtocol (step 3.3d)', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await validateApiKey('k', 'z.ai'); // z.ai starts on openai
    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toMatch(/\/chat\/completions$/);
    expect(opts.headers['anthropic-version']).toBeUndefined();
  });

  it('a name that is no provider of the registry is unknown, whatever the old catalogue answers (step 3.3d: constructor is not a provider)', async () => {
    for (const id of ['constructor', '__proto__', 'toString', 'no-such-provider']) {
      const result = await validateApiKey('k', id);
      expect(result, id).toEqual({ valid: false, error: `Unknown provider: ${id}` });
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('setProjectContext()', () => {
  it('sets project context to null without error', () => {
    expect(() => setProjectContext(null)).not.toThrow();
  });

  it('accepts a valid ProjectContext without error', () => {
    const ctx = {
      root: '/my/project',
      name: 'my-project',
      type: 'node',
      structure: 'src/',
      keyFiles: ['package.json'],
      fileCount: 10,
      summary: 'A test project',
    };
    expect(() => setProjectContext(ctx)).not.toThrow();
  });
});


describe('chat over the native Ollama API', () => {
  it('passes the user\'s Stop to the request', async () => {
    const settings: Record<string, unknown> = {
      protocol: 'openai', model: 'llama3', provider: 'ollama', language: 'en',
      apiTimeout: 30000, temperature: 0.7, maxTokens: 4096, ollamaNativeApi: true,
    };
    mockConfig.get.mockImplementation((key: string) => settings[key]);
    let seen: AbortSignal | undefined;
    vi.mocked(streamOllamaNativeChat).mockImplementation(async (opts) => {
      seen = opts.signal;
      await new Promise((_, reject) => opts.signal!.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      }));
      return { text: '', toolCalls: [] } as never;
    });
    try {
      const stop = new AbortController();
      const pending = chat('hi', [], undefined, undefined, undefined, stop.signal);
      await vi.waitFor(() => expect(seen).toBeDefined());
      stop.abort();
      await expect(pending).rejects.toThrow();
      expect(seen!.aborted).toBe(true);
    } finally {
      mockConfig.get.mockReset();
    }
  });
});

describe('chat() — response floor', () => {
  // Plain chat sends config maxTokens through; a model whose thinking shares that limit (Opus 5.5) must never get
  // less than its floor. The floor is `outputFloor` of the resolved model (src/providers/limits.ts), read from the
  // provider's template; at the Max tier it is higher (SCHEMA 13: the tier the user chose, not the resolved one).
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
  });

  function useConfig(vals: Record<string, unknown>): void {
    mockConfig.get.mockImplementation((key: string) => ({
      language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096, reasoningEffort: 'high', ...vals,
    } as Record<string, unknown>)[key]);
  }

  it('raises max_tokens to the floor on the Anthropic protocol', async () => {
    useConfig({ protocol: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await chat('hello');
    const body = JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    expect(body.max_tokens).toBe(32_768);
  });

  it('takes the Max-tier floor when the user chose max, and keeps what the user asked for above it', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    useConfig({ protocol: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'max' });
    await chat('hello');
    useConfig({ protocol: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', reasoningEffort: 'auto', maxTokens: 100_000 });
    await chat('hello');
    const bodies = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map(c => JSON.parse(c[1].body));
    expect(bodies.map(b => b.max_tokens)).toEqual([128_000, 100_000]);
  });

  it('raises max_tokens to the floor on the OpenAI protocol, and leaves other models alone', async () => {
    useConfig({ protocol: 'openai', provider: 'openrouter', model: 'anthropic/claude-opus-5.5' });
    mockResolveBaseUrl.mockReturnValue('https://api.example.com');
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello');
    useConfig({ protocol: 'openai', provider: 'openai', model: 'gpt-4' });
    await chat('hello');
    const bodies = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map(c => JSON.parse(c[1].body));
    // OpenAI names the field max_completion_tokens (quirks.useMaxCompletionTokens); OpenRouter keeps max_tokens.
    expect(bodies[0].max_tokens).toBe(32_768);
    expect(bodies[1].max_completion_tokens).toBe(4096);
  });
});

describe('chat() — request timeout floor', () => {
  // A one-line prompt took 59.7 s at high effort on Gemini 4 Argon (owner's run,
  // 2026-10-14), against the 60 s apiTimeout plain chat() runs on. What is pinned HERE is that both transports read
  // the model's `requestTimeoutMs`, take the larger of it and apiTimeout, and ask for THIS model. The Anthropic
  // transport is driven with a provider the test injects: no built-in provider has both an Anthropic wire and a timeout.
  let timers: { mock: { calls: unknown[][] }; mockRestore: () => void };

  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockReturnValue('https://api.example.com');
    timers = vi.spyOn(globalThis, 'setTimeout');
  });

  afterEach(() => {
    timers.mockRestore();
    resetProviderSource();
  });

  function useConfig(vals: Record<string, unknown>): void {
    mockConfig.get.mockImplementation((key: string) => ({
      language: 'en', apiTimeout: 60_000, temperature: 0.7, maxTokens: 4096, reasoningEffort: 'auto', ...vals,
    } as Record<string, unknown>)[key]);
  }

  /** The delays of every timer chat() armed. */
  const delays = () => timers.mock.calls.map((c: unknown[]) => c[1]);

  it('arms the OpenAI-protocol request timer at the floor, not at apiTimeout', async () => {
    useConfig({ protocol: 'openai', provider: 'google', model: 'gemini-4-argon' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello');
    expect(delays()).toContain(300_000);
    expect(delays()).not.toContain(60_000);
  });

  it('arms the Anthropic-protocol request timer at the floor too', async () => {
    const base = providerFor('anthropic')!;
    setProviderSource({
      get: (id) => (id === 'slow-claude'
        ? { ...base, id: 'slow-claude', models: { list: [{ id: 'slow-model', requestTimeoutMs: 300_000 }], endpoint: null } }
        : null),
    });
    useConfig({ protocol: 'anthropic', provider: 'slow-claude', model: 'slow-model' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await chat('hello');
    expect(delays()).toContain(300_000);
    expect(delays()).not.toContain(60_000);
  });

  it('does not use the timeout of a model that is not the one asked for', async () => {
    const base = providerFor('anthropic')!;
    setProviderSource({
      get: (id) => (id === 'slow-claude'
        ? { ...base, id: 'slow-claude', models: { list: [{ id: 'slow-model', requestTimeoutMs: 300_000 }], endpoint: null } }
        : null),
    });
    useConfig({ protocol: 'anthropic', provider: 'slow-claude', model: 'fast-model' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await chat('hello');
    expect(delays()).toContain(60_000);
    expect(delays()).not.toContain(300_000);
  });

  it('keeps a larger apiTimeout the user set', async () => {
    useConfig({ protocol: 'openai', provider: 'google', model: 'gemini-4-argon', apiTimeout: 900_000 });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello');
    expect(delays()).toContain(900_000);
    expect(delays()).not.toContain(300_000);
  });

  it('leaves every other model on apiTimeout', async () => {
    useConfig({ protocol: 'openai', provider: 'google', model: 'gemini-3.8-flash' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello');
    expect(delays()).toContain(60_000);
    expect(delays()).not.toContain(300_000);
  });
});

// ─── Step 3.3e: where a request goes and how it is signed comes from the entry of the provider ──────────────────────────
// `resolveBaseUrl` is mocked in this file (every address is https://api.example.com); the header style, the extra headers, the key rule and the
// default model are the registry's, which these tests do NOT mock.
describe('chat() — the headers are the snapshot of the entry (step 3.3e)', () => {
  const sentHeaders = (n = 0): Record<string, string> => (global.fetch as ReturnType<typeof vi.fn>).mock.calls[n][1].headers;
  const useConfig = (provider: string, protocol: 'openai' | 'anthropic', model = 'm'): void => {
    mockConfig.get.mockImplementation((key: string) => ({ protocol, model, provider, language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096 } as Record<string, unknown>)[key]);
  };
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
  });
  const okOpenAI = () => (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
  const okAnthropic = () => (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));

  it('Z.AI on its Anthropic protocol sends Authorization: Bearer and the version header, no x-api-key (SCHEMA 21 #4)', async () => {
    useConfig('z.ai', 'anthropic', 'glm-5.3');
    okAnthropic();
    await chat('hi');
    expect(sentHeaders()).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer test-key', 'anthropic-version': '2023-06-01' });
  });

  it('Anthropic, MiniMax and DeepSeek on the Anthropic protocol keep x-api-key (the control of the line above)', async () => {
    for (const provider of ['anthropic', 'minimax', 'deepseek']) {
      (global.fetch as ReturnType<typeof vi.fn>).mockClear();
      useConfig(provider, 'anthropic');
      okAnthropic();
      await chat('hi');
      expect(sentHeaders(), provider).toEqual({ 'Content-Type': 'application/json', 'x-api-key': 'test-key', 'anthropic-version': '2023-06-01' });
    }
  });

  it('asks resolveBaseUrl for the stored protocol, `anthropic` for anthropic and `openai` for anything else (a stray value in the settings)', async () => {
    useConfig('anthropic', 'anthropic');
    okAnthropic();
    await chat('hi');
    expect(mockResolveBaseUrl).toHaveBeenLastCalledWith('anthropic', 'anthropic');
    useConfig('openai', 'garbage' as never);
    okOpenAI();
    await chat('hi');
    expect(mockResolveBaseUrl).toHaveBeenLastCalledWith('openai', 'openai');
  });

  it('OpenRouter\'s attribution headers are the entry\'s: on chat() as before, and no other provider has them', async () => {
    useConfig('openrouter', 'openai', 'openrouter/auto');
    okOpenAI();
    await chat('hi');
    expect(sentHeaders()).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer test-key', 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    useConfig('z.ai', 'openai', 'glm-5.3');
    okOpenAI();
    await chat('hi');
    expect(sentHeaders()).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer test-key' });
  });

  it('a provider that needs no key does not ask for one: the custom endpoint with no key sends no Authorization header at all (SCHEMA 21 #12)', async () => {
    mockGetApiKey.mockReturnValue('');
    useConfig('custom', 'openai');
    okOpenAI();
    await expect(chat('hi')).resolves.toBe('ok');
    expect(sentHeaders()).toEqual({ 'Content-Type': 'application/json' });
    // with a key it is sent
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    mockGetApiKey.mockReturnValue('custom-key');
    okOpenAI();
    await chat('hi');
    expect(sentHeaders().Authorization).toBe('Bearer custom-key');
  });

  it('a provider that needs a key still refuses without one, before anything is sent, with the old sentence', async () => {
    mockGetApiKey.mockReturnValue('');
    const { ApiError } = await import('./index');
    for (const [provider, protocol] of [['z.ai', 'openai'], ['anthropic', 'anthropic'], ['openrouter', 'openai'], ['no-such-provider', 'openai']] as const) {
      useConfig(provider, protocol);
      await expect(chat('hi'), provider).rejects.toThrow('API key not configured');
      // an ApiError 401, the status the server would have answered, and the same class the agent turns throw (review A-1)
      const error = await chat('hi').catch((e: unknown) => e);
      expect(error, provider).toBeInstanceOf(ApiError);
      expect((error as InstanceType<typeof ApiError>).status, provider).toBe(401);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('refuses a key that cannot be sent BEFORE the request timer and the abort listener exist: nothing is left armed (review A-2)', async () => {
    vi.useFakeTimers();
    try {
      for (const [provider, protocol, model] of [['z.ai', 'openai', 'glm-5.3'], ['anthropic', 'anthropic', 'claude-opus-5-5']] as const) {
        useConfig(provider, protocol, model);
        for (const key of ['abc\u200bdef', 'abc\u0001def', 'abc\u007fdef']) {
          mockGetApiKey.mockReturnValue(key);
          const controller = new AbortController();
          const listen = vi.spyOn(controller.signal, 'addEventListener');
          await expect(chat('hi', [], undefined, undefined, undefined, controller.signal), `${provider} ${JSON.stringify(key)}`).rejects.toThrow('This API key cannot be used');
          expect(vi.getTimerCount(), `${provider} ${JSON.stringify(key)}: timers`).toBe(0);
          expect(listen, `${provider} ${JSON.stringify(key)}: listener`).not.toHaveBeenCalled();
        }
      }
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a key that cannot be sent, as an ApiError 400 that names no part of the key, before the request: the characters describeUnsendableKey knows, and (E7) a control character it does not; on both protocols', async () => {
    const { ApiError } = await import('./index');
    for (const [provider, protocol, model] of [['z.ai', 'openai', 'glm-5.3'], ['anthropic', 'anthropic', 'claude-opus-5-5']] as const) {
      useConfig(provider, protocol, model);
      for (const [key, text] of [['abc\u200bdef', 'character 4 of the key'], ['abc\u0001def', 'cannot be sent in an HTTP header']] as const) {
        mockGetApiKey.mockReturnValue(key);
        const error = await chat('hi').catch((e: unknown) => e);
        expect(error, `${protocol} ${JSON.stringify(key)}`).toBeInstanceOf(ApiError);
        expect((error as InstanceType<typeof ApiError>).status).toBe(400);
        expect((error as Error).message).toContain('This API key cannot be used');
        expect((error as Error).message).toContain(text);
        expect((error as Error).message).not.toContain('abc');
      }
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('validateApiKey() — the registry answers (step 3.3e)', () => {
  const sent = (n = 0) => {
    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[n];
    return { url: String(url), headers: opts.headers as Record<string, string>, body: JSON.parse(opts.body as string) as Record<string, unknown> };
  };
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    mockConfig.get.mockImplementation((key: string) => ({ provider: 'z.ai' } as Record<string, unknown>)[key]);
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
    mockGetApiKey.mockReturnValue('STORED-KEY-OF-THE-ACTIVE-PROVIDER');
  });

  it('checks the CANDIDATE key and never the stored one', async () => {
    await validateApiKey('CANDIDATE-KEY', 'z.ai');
    const request = sent();
    expect(request.headers.Authorization).toBe('Bearer CANDIDATE-KEY');
    expect(JSON.stringify(request)).not.toContain('STORED-KEY');
    expect(mockGetApiKey).not.toHaveBeenCalled();
  });

  it('asks resolveBaseUrl for the protocol the provider starts on, and takes the default model and the token field from the registry', async () => {
    await validateApiKey('k', 'z.ai');
    expect(mockResolveBaseUrl).toHaveBeenLastCalledWith('z.ai', 'openai');
    expect(sent().url).toBe('https://api.example.com/chat/completions');
    expect(sent().body).toEqual({ model: 'glm-5.3', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 });
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    await validateApiKey('k', 'openai');
    expect(sent().body.model).toBe('gpt-6.1-sol');
    expect(sent().body).toHaveProperty('max_completion_tokens', 5);
    expect(sent().body).not.toHaveProperty('max_tokens');
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    await validateApiKey('k', 'minimax');
    expect(mockResolveBaseUrl).toHaveBeenLastCalledWith('minimax', 'anthropic');
    expect(sent().url).toBe('https://api.example.com/v1/messages');
    expect(sent().body.model).toBe('MiniMax-M3.1-Flash');
    expect(sent().headers).toEqual({ 'Content-Type': 'application/json', 'x-api-key': 'k', 'anthropic-version': '2023-06-01' });
  });

  it('OpenRouter\'s key check carries the attribution headers of the entry (SCHEMA 21 #18 proposed), the others do not', async () => {
    await validateApiKey('k', 'openrouter');
    expect(sent().headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer k', 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
  });

  it('Ollama\'s key check carries no Authorization header, and the custom endpoint\'s only when a candidate is given (SCHEMA 21 #12)', async () => {
    await validateApiKey('whatever', 'ollama');
    expect(sent().headers).toEqual({ 'Content-Type': 'application/json' });
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    await expect(validateApiKey('', 'custom')).resolves.toEqual({ valid: true });
    expect(sent().headers).toEqual({ 'Content-Type': 'application/json' });
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    await validateApiKey('c-key', 'custom');
    expect(sent().headers.Authorization).toBe('Bearer c-key');
  });

  it('an empty candidate for a provider that needs a key is not sent (E7): the answer says so, and no request leaves', async () => {
    for (const id of ['z.ai', 'anthropic', 'minimax', 'openrouter']) {
      await expect(validateApiKey('', id), id).resolves.toEqual({ valid: false, error: 'API key not configured' });
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('a candidate that cannot be sent is refused with the sentence of chat(): U+200B by describeUnsendableKey, a control character by the header builder', async () => {
    for (const [key, text] of [['abc​def', 'character 4 of the key'], ['abc\u0001def', 'cannot be sent in an HTTP header']] as const) {
      const error = await validateApiKey(key, 'z.ai').catch((e: unknown) => e);
      expect(error, JSON.stringify(key)).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('This API key cannot be used');
      expect((error as Error).message).toContain(text);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('keeps its answers for the other refusals: an unknown provider and a provider with no address', async () => {
    await expect(validateApiKey('k', 'no-such-provider')).resolves.toEqual({ valid: false, error: 'Unknown provider: no-such-provider' });
    mockResolveBaseUrl.mockReturnValueOnce(null);
    await expect(validateApiKey('k', 'z.ai')).resolves.toEqual({ valid: false, error: 'No endpoint configured for z.ai' });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
