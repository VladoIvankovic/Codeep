import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';

// ─── Mock setup ──────────────────────────────────────────────────────────────
// Mock config module
vi.mock('../config/index', async () => {
  const { validTemperature } = await import('../config/temperature');
  const mocked = {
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
  // step 3.6b: the one reader of the temperature, the real rule (config/temperature.ts) over this mock's own config.get
  userTemperature: () => validTemperature(mocked.config.get('temperature')),
  };
  return mocked;
});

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

// node:https: the real one unless a test installs a handler (the Ollama transport of chat() goes through node:http/https, step 3.3f K5)
const httpsState = vi.hoisted(() => ({ handler: null as null | ((options: unknown, onResponse: unknown) => unknown), seen: [] as unknown[] }));
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  const request = (options: unknown, onResponse: unknown) => {
    if (!httpsState.handler) return (actual.request as (a: unknown, b: unknown) => unknown)(options, onResponse);
    httpsState.seen.push(options);
    return httpsState.handler(options, onResponse);
  };
  return { ...actual, request, default: { ...actual, request } };
});

// ─── Import after mocks ───────────────────────────────────────────────────────
vi.mock('./ollamaNative.js', () => ({
  getOllamaContextLength: vi.fn(async () => 8192),
  streamOllamaNativeChat: vi.fn(),
}));

import { chat, validateApiKey, setProjectContext } from './index';
import { streamOllamaNativeChat } from './ollamaNative.js';
import { config, getApiKey, resolveBaseUrl } from '../config/index';
import { providerFor, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { injectProviders } from '../utils/__fixtures__/kindProviders';
import { fakeHttpRequest } from '../providers/wiring/corpusMocks';
import { state as netState } from '../providers/wiring/corpusMocks';
import { withRetry } from '../utils/retry';
import { activeRunCount, applyWhenIdle, resetRunTracker } from '../config/runTracker';
import { bodyForRetry, forgetLearned, newCorrectionRun } from './selfCorrection';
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

// ─── Behaviour follows the KIND of the provider, not its name (step 3.3f K2 to K5, K11) ────────────────────────────────────────────────────────
describe('chat() — the kind of the provider decides (step 3.3f)', () => {
  const settings: Record<string, unknown> = {};
  const useConfig = (provider: string, extra: Record<string, unknown> = {}): void => {
    for (const k of Object.keys(settings)) delete settings[k];
    Object.assign(settings, { protocol: 'openai', model: 'm', provider, language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096, ...extra });
    mockConfig.get.mockImplementation((key: string) => settings[key]);
  };
  const bodyOf = (n = 0): Record<string, unknown> => JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[n][1].body as string);
  const reply = (usage?: unknown) => makeResponse({ choices: [{ message: { content: 'ok' } }], ...(usage === undefined ? {} : { usage }) });
  const sse = (...chunks: unknown[]) => new Response(chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const PREFS = { order: ['up-a'], allow_fallbacks: false };

  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
    mockExtractOpenAIUsage.mockImplementation(() => null);
    httpsState.handler = null;
    httpsState.seen = [];
  });
  afterEach(() => {
    resetProviderSource();
    httpsState.handler = null;
    mockExtractOpenAIUsage.mockReset();
    mockExtractOpenAIUsage.mockImplementation(() => null);
    mockConfig.get.mockReset();
  });

  describe('OpenRouter fields (K2)', () => {
    it('a provider of kind openrouter under ANOTHER id gets usage:{include:true} and the preferences the user set', async () => {
      injectProviders([{ id: 'my-router', from: 'openrouter' }]);
      useConfig('my-router', { openrouterPreferences: PREFS });
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
      await chat('hi');
      expect(bodyOf().usage).toEqual({ include: true });
      expect(bodyOf().provider).toEqual(PREFS);
    });

    it('a provider CALLED openrouter whose kind is generic gets neither, however it is called', async () => {
      injectProviders([{ id: 'openrouter', from: 'openrouter', kind: 'generic' }]);
      useConfig('openrouter', { openrouterPreferences: PREFS });
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
      await chat('hi');
      expect(Object.keys(bodyOf())).not.toContain('usage');
      expect(Object.keys(bodyOf())).not.toContain('provider');
    });

    it('the real openrouter without preferences: usage only, no provider field; and no other built-in provider has either field', async () => {
      useConfig('openrouter', { model: 'openrouter/auto' });
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
      await chat('hi');
      expect(Object.keys(bodyOf()).filter((k) => k === 'usage' || k === 'provider')).toEqual(['usage']);
      for (const id of ['openai', 'z.ai', 'google', 'ollama', 'deepseek', 'custom']) {
        (global.fetch as ReturnType<typeof vi.fn>).mockClear();
        useConfig(id, { openrouterPreferences: PREFS });
        (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
        httpsState.handler = fakeHttpRequest('https') as never;
        netState.requests = [];
        await chat('hi').catch(() => undefined);
        const body = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.length > 0 ? bodyOf() : (netState.requests[0]?.body as Record<string, unknown>) ?? {};
        expect(Object.keys(body), id).not.toContain('usage');
        expect(Object.keys(body), id).not.toContain('provider');
      }
    });
  });

  describe('the reported cost (K2, K3)', () => {
    const USAGE = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
    const costOf = (): unknown => mockRecordTokenUsage.mock.calls[0][3];

    it('a reply of a provider of kind openrouter (any id) records usage.cost; a generic one called openrouter records none', async () => {
      mockExtractOpenAIUsage.mockImplementation(() => ({ ...USAGE }));
      injectProviders([{ id: 'my-router', from: 'openrouter' }, { id: 'openrouter', from: 'openrouter', kind: 'generic' }]);
      useConfig('my-router');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply({ cost: 0.0123 }));
      await chat('hi');
      expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
      expect(costOf()).toBe(0.0123);
      mockRecordTokenUsage.mockClear();
      useConfig('openrouter');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply({ cost: 0.0123 }));
      await chat('hi');
      expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
      expect(costOf()).toBeUndefined();
    });

    it('the streamed reply records ONE usage with the cost of the LAST chunk that carries one (usage on two chunks)', async () => {
      mockExtractOpenAIUsage.mockImplementation(() => ({ ...USAGE }));
      injectProviders([{ id: 'my-router', from: 'openrouter' }]);
      useConfig('my-router');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(sse(
        { choices: [{ delta: { content: 'o' } }] }, { choices: [], usage: { cost: 0.1 }, model: 'm1' }, { choices: [], usage: { cost: 0.2 }, model: 'm2' },
      ));
      await chat('hi', [], () => undefined);
      expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
      expect(mockRecordTokenUsage.mock.calls[0].slice(1)).toEqual(['m2', 'my-router', 0.2]);
    });

    it('a cost that is not finite is not recorded as a cost, plain and streamed', async () => {
      mockExtractOpenAIUsage.mockImplementation(() => ({ ...USAGE }));
      useConfig('openrouter', { model: 'openrouter/auto' });
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response('{"choices":[{"message":{"content":"ok"}}],"usage":{"cost":1e999}}', { status: 200 }));
      await chat('hi');
      expect(costOf()).toBeUndefined();
      mockRecordTokenUsage.mockClear();
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(sse({ choices: [{ delta: { content: 'o' } }] }, '{"choices":[],"usage":{"cost":1e999}}'));
      await chat('hi', [], () => undefined);
      expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
      expect(costOf()).toBeUndefined();
    });
  });

  describe('Google\'s thinking tokens (K4)', () => {
    const GAP = { promptTokens: 47, completionTokens: 7, totalTokens: 207 };
    const recorded = (): { completionTokens: number } => mockRecordTokenUsage.mock.calls[0][0] as { completionTokens: number };

    it('a provider of kind google under another id gets the gap added to the completion tokens; one called google that is generic does not', async () => {
      mockExtractOpenAIUsage.mockImplementation(() => ({ ...GAP }));
      injectProviders([{ id: 'my-gemini', from: 'google' }, { id: 'google', from: 'google', kind: 'generic' }]);
      useConfig('my-gemini');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply({ any: 1 }));
      await chat('hi');
      expect(recorded().completionTokens).toBe(160);
      // the plain reply too reads the usage with ONE argument (the oracle's google branch is never reached)
      expect(mockExtractOpenAIUsage.mock.calls.length).toBeGreaterThan(0);
      for (const call of mockExtractOpenAIUsage.mock.calls) expect(call.length).toBe(1);
      mockRecordTokenUsage.mockClear();
      useConfig('google');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply({ any: 1 }));
      await chat('hi');
      expect(recorded().completionTokens).toBe(7);
    });

    it('the stream records one usage with the gap, and extractOpenAIUsage is called with ONE argument (the oracle\'s google branch is never reached)', async () => {
      mockExtractOpenAIUsage.mockImplementation(() => ({ ...GAP }));
      injectProviders([{ id: 'my-gemini', from: 'google' }]);
      useConfig('my-gemini');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(sse({ choices: [{ delta: { content: 'o' } }] }, { choices: [], usage: { x: 1 } }, { choices: [], usage: { x: 2 } }));
      await chat('hi', [], () => undefined);
      expect(mockRecordTokenUsage).toHaveBeenCalledTimes(1);
      expect(recorded().completionTokens).toBe(160);
      expect(mockExtractOpenAIUsage.mock.calls.length).toBeGreaterThan(0);
      for (const call of mockExtractOpenAIUsage.mock.calls) expect(call.length).toBe(1);
    });
  });

  describe('Ollama (K5)', () => {
    const fakeOllama = (): void => {
      netState.requests = [];
      netState.responder = null;
      httpsState.handler = fakeHttpRequest('https') as never;
    };
    afterEach(() => { netState.requests = []; netState.responder = null; });

    it('the node:http transport is chosen by kind: a provider of kind ollama under another id uses it, a generic one called ollama uses fetch', async () => {
      injectProviders([{ id: 'my-local', from: 'ollama' }, { id: 'ollama', from: 'ollama', kind: 'generic' }]);
      fakeOllama();
      useConfig('my-local');
      await expect(chat('hi')).resolves.toBe('ok');
      expect(netState.requests.map((r) => r.via)).toEqual(['https']);
      expect(global.fetch).not.toHaveBeenCalled();
      netState.requests = [];
      useConfig('ollama');
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
      await chat('hi');
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(netState.requests).toEqual([]);
    });

    it('the opt-in native transport follows the kind and the setting together', async () => {
      injectProviders([{ id: 'my-local', from: 'ollama' }, { id: 'ollama', from: 'ollama', kind: 'generic' }]);
      vi.mocked(streamOllamaNativeChat).mockReset();
      vi.mocked(streamOllamaNativeChat).mockResolvedValue({ text: 'native', toolCalls: [] } as never);
      useConfig('my-local', { ollamaNativeApi: true });
      await expect(chat('hi')).resolves.toBe('native');
      expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
      useConfig('my-local', { ollamaNativeApi: false });
      fakeOllama();
      await chat('hi');
      expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
      useConfig('ollama', { ollamaNativeApi: true });
      (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reply());
      await chat('hi');
      expect(streamOllamaNativeChat).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('on the node:http transport a provider of kind ollama records no cost and no gap whatever it is CALLED (openrouter, google), plain and streamed', async () => {
      for (const name of ['openrouter', 'google']) {
        injectProviders([{ id: name, from: 'ollama' }]);
        mockExtractOpenAIUsage.mockImplementation(() => ({ promptTokens: 47, completionTokens: 7, totalTokens: 207 }));
        for (const stream of [false, true]) {
          mockRecordTokenUsage.mockClear();
          useConfig(name);
          fakeOllama();
          netState.responder = (parsed) => ({
            status: 200,
            body: parsed.body?.stream === true
              ? 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[],"usage":{"cost":0.5}}\n\ndata: [DONE]\n\n'
              : '{"choices":[{"message":{"content":"ok"}}],"usage":{"cost":0.5}}',
          });
          await chat('hi', [], stream ? () => undefined : undefined);
          expect(mockRecordTokenUsage, `${name} ${stream}`).toHaveBeenCalledTimes(1);
          expect(mockRecordTokenUsage.mock.calls[0][3], `${name} ${stream}`).toBeUndefined();
          expect((mockRecordTokenUsage.mock.calls[0][0] as { completionTokens: number }).completionTokens, `${name} ${stream}`).toBe(7);
        }
      }
    });

    it('a refused connection says "Cannot connect to Ollama at <address>" for the kind, and "No internet connection" for a generic provider called ollama (the text is unchanged)', async () => {
      injectProviders([{ id: 'my-local', from: 'ollama' }, { id: 'ollama', from: 'ollama', kind: 'generic' }]);
      mockResolveBaseUrl.mockImplementation(() => 'https://ollama.example.test:1/v1');
      httpsState.handler = ((_options: unknown, _cb: unknown) => {
        const req = new (require('node:events').EventEmitter)() as import('node:events').EventEmitter & { write: () => void; end: () => void; destroy: () => void };
        req.write = () => undefined; req.destroy = () => undefined;
        req.end = () => setImmediate(() => req.emit('error', Object.assign(new Error('fetch failed: connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
        return req;
      }) as never;
      mockExtractOpenAIUsage.mockImplementation(() => null);
      useConfig('my-local');
      await expect(chat('hi')).rejects.toThrow('Cannot connect to Ollama at https://ollama.example.test:1. Make sure Ollama is running and OLLAMA_HOST=0.0.0.0 is set.');
      useConfig('ollama');
      (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(chat('hi')).rejects.toThrow('No internet connection');
    });
  });
});

// ─── The system prompt of a plain chat() on the Anthropic protocol (step 3.3f K6, K6b; SCHEMA 21 #6) ────────────────────────────────────────────
describe('chat() — native system on every Anthropic-protocol request (step 3.3f K6, K6b)', () => {
  const SIX = ['anthropic', 'deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn'];
  type Turn = { role: 'user' | 'assistant' | 'system'; content: string };
  const useConfig = (provider: string, protocol: 'openai' | 'anthropic' = 'anthropic'): void => {
    mockConfig.get.mockImplementation((key: string) => ({ protocol, model: 'm', provider, language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096 } as Record<string, unknown>)[key]);
  };
  const raw = (): string => (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string;
  const body = (): { system?: Array<Record<string, unknown>>; messages: Array<{ role: string; content: string }>; stream: boolean } => JSON.parse(raw());
  /** Occurrences of a key in the SERIALISED body: counted, never `toContain`. */
  const count = (needle: string): number => raw().split(needle).length - 1;
  const send = async (provider: string, history: Turn[], stream = false): Promise<void> => {
    useConfig(provider);
    (global.fetch as ReturnType<typeof vi.fn>).mockReset();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => (stream
      ? new Response('data: {"type":"content_block_delta","delta":{"text":"ok"}}\n\n', { status: 200 })
      : makeResponse({ content: [{ type: 'text', text: 'ok' }] })));
    await chat('hello', history, stream ? () => undefined : undefined);
  };
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
  });

  it.each(SIX)('%s: the system prompt is ONE cached block of `system`, `messages` holds the history and the new message and no made-up turn', async (provider) => {
    for (const stream of [false, true]) {
      await send(provider, [{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }], stream);
      expect(body().stream).toBe(stream);
      expect(body().system).toHaveLength(1);
      expect(body().system![0]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
      expect(typeof body().system![0].text).toBe('string');
      expect((body().system![0].text as string).length).toBeGreaterThan(100);
      expect(count('"system"')).toBe(1);
      expect(count('"cache_control"')).toBe(1);
      expect(count('Understood.')).toBe(0);
      // none of OpenRouter's fields rides on an Anthropic-protocol body
      expect(Object.keys(body())).not.toContain('usage');
      expect(Object.keys(body())).not.toContain('provider');
      expect(body().messages).toEqual([{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'hello' }]);
      // the prompt is in the field and nowhere else
      expect(body().messages.some((m) => m.content === body().system![0].text)).toBe(false);
    }
  });

  it.each(SIX)('%s: no history gives exactly one message, and the first message of the request is always the user\'s', async (provider) => {
    await send(provider, []);
    expect(body().messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it.each(SIX)('%s: system messages of the history leave `messages` and follow the cached block as plain text blocks, in the order they appeared (K6b)', async (provider) => {
    await send(provider, [
      { role: 'system', content: 'S1' }, { role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }, { role: 'system', content: 'S2' }, { role: 'user', content: 'U2' }, { role: 'system', content: 'S3' },
    ]);
    expect(body().system).toHaveLength(4);
    expect(body().system![0]).toHaveProperty('cache_control');
    expect(body().system!.slice(1)).toEqual([{ type: 'text', text: 'S1' }, { type: 'text', text: 'S2' }, { type: 'text', text: 'S3' }]);
    expect(count('"cache_control"')).toBe(1);
    expect(body().messages).toEqual([{ role: 'user', content: 'U1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'U2' }, { role: 'user', content: 'hello' }]);
    expect(count('"role":"system"')).toBe(0);
  });

  it('the real caller of the session title: a history of one system message and the transcript as the message', async () => {
    await send('anthropic', [{ role: 'system', content: 'Write a title for this session.' }]);
    expect(body().system).toHaveLength(2);
    expect(body().system![1]).toEqual({ type: 'text', text: 'Write a title for this session.' });
    expect(body().messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('a system message with no text adds no block (the API refuses an empty text block) but is not a turn either', async () => {
    await send('deepseek', [{ role: 'system', content: '' }, { role: 'system', content: '   ' }, { role: 'user', content: 'U1' }]);
    expect(body().system).toHaveLength(1);
    expect(body().messages).toEqual([{ role: 'user', content: 'U1' }, { role: 'user', content: 'hello' }]);
  });

  it('the text of a system message of the history reaches the model verbatim, not trimmed (review F-1)', async () => {
    await send('deepseek', [{ role: 'system', content: '  keep my padding\n' }]);
    expect(body().system![1]).toEqual({ type: 'text', text: '  keep my padding\n' });
  });

  it('a system message whose content is not a string (a hand-edited session file) adds nothing and does not throw (review J-3)', async () => {
    await send('deepseek', [{ role: 'system', content: undefined as unknown as string }, { role: 'system', content: 42 as unknown as string }, { role: 'user', content: 'U1' }]);
    expect(body().system).toHaveLength(1);
    expect(body().messages).toEqual([{ role: 'user', content: 'U1' }, { role: 'user', content: 'hello' }]);
  });

  // Review C-1. The five providers of #6 always had a user turn first (the made-up prompt turn); the plain history starts with the assistant after `/compact`
  // with an odd number of kept messages, and an MCP sampling request can open with an assistant turn.
  it('the text of the user turn that goes in front of an assistant-first history is pinned', async () => {
    const { LEADING_USER_TURN } = await import('./index');
    expect(LEADING_USER_TURN).toBe('(continuing an earlier conversation)');
  });

  it.each(SIX)('%s: a history that starts with the assistant gets ONE neutral user turn in front and loses nothing (C-1)', async (provider) => {
    const { LEADING_USER_TURN } = await import('./index');
    for (const stream of [false, true]) {
      await send(provider, [{ role: 'assistant', content: 'A1' }, { role: 'user', content: 'U1' }], stream);
      expect(body().messages).toEqual([
        { role: 'user', content: LEADING_USER_TURN }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'U1' }, { role: 'user', content: 'hello' },
      ]);
      expect(count(LEADING_USER_TURN)).toBe(1);
      expect(body().system).toHaveLength(1);
    }
  });

  it.each(SIX)('%s: a system message in front of the assistant turn is folded out first, THEN the user turn goes in front of what is left (C-1 with K6b)', async (provider) => {
    const { LEADING_USER_TURN } = await import('./index');
    await send(provider, [{ role: 'system', content: 'S1' }, { role: 'assistant', content: 'A1' }]);
    expect(body().system).toHaveLength(2);
    expect(body().messages).toEqual([{ role: 'user', content: LEADING_USER_TURN }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'hello' }]);
  });

  it.each(SIX)('%s: a history that starts with the user, is empty, or only has system messages is sent as it is, with no user turn added (C-1 control)', async (provider) => {
    const { LEADING_USER_TURN } = await import('./index');
    for (const history of [[], [{ role: 'user' as const, content: 'U1' }, { role: 'assistant' as const, content: 'A1' }], [{ role: 'system' as const, content: 'S1' }], [{ role: 'user' as const, content: 'U1' }, { role: 'user' as const, content: 'U2' }]]) {
      await send(provider, history);
      expect(count(LEADING_USER_TURN)).toBe(0);
      expect(body().messages[0].role).toBe('user');
      expect(body().messages).toHaveLength(history.filter((m) => m.role !== 'system').length + 1);
    }
  });

  it('the OpenAI protocol is not touched by C-1: an assistant-first history stays as it is', async () => {
    useConfig('deepseek', 'openai');
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello', [{ role: 'assistant', content: 'A1' }]);
    const sent = JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string) as { messages: Array<{ role: string; content: string }> };
    expect(sent.messages.map((m) => m.role)).toEqual(['system', 'assistant', 'user']);
    expect(JSON.stringify(sent)).not.toContain('continuing an earlier conversation');
  });

  it('the OpenAI protocol is not touched: system stays a role in `messages`, there is no `system` field (K6b is for the Anthropic wire only)', async () => {
    useConfig('deepseek', 'openai');
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await chat('hello', [{ role: 'system', content: 'S1' }, { role: 'user', content: 'U1' }]);
    const sent = JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string) as { messages: Array<{ role: string; content: string }>; system?: unknown };
    expect(sent.system).toBeUndefined();
    expect(sent.messages.map((m) => `${m.role}:${m.content === 'S1' || m.content === 'U1' || m.content === 'hello' ? m.content : '<prompt>'}`)).toEqual(['system:<prompt>', 'system:S1', 'user:U1', 'user:hello']);
  });

  it('the request that corrects itself (a 400 naming temperature) keeps the same system field and messages in the retry', async () => {
    useConfig('deepseek');
    (global.fetch as ReturnType<typeof vi.fn>).mockReset();
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'temperature is deprecated for this model' } }), { status: 400 }))
      .mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await chat('hello', [{ role: 'system', content: 'S1' }]);
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => JSON.parse(c[1].body as string) as { system: unknown[]; messages: unknown[]; temperature?: number });
    expect(calls).toHaveLength(2);
    expect(calls[1].temperature).toBeUndefined();
    expect(calls[1].system).toEqual(calls[0].system);
    expect(calls[1].messages).toEqual(calls[0].messages);
    expect(calls[1].system).toHaveLength(2);
  });
});

// ─── A key that is not sent is not refused (step 3.3f K8, the debt A-3 of the 3.3e review) ──────────────────────────────────────────────────────
describe('an unsendable key is refused only where the entry would send it (step 3.3f K8)', () => {
  const BAD = 'sk-test​key';
  const SENTENCE = 'This API key cannot be used';
  const useConfig = (provider: string, protocol: 'openai' | 'anthropic' = 'openai'): void => {
    mockConfig.get.mockImplementation((key: string) => ({ protocol, model: 'm', provider, language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096 } as Record<string, unknown>)[key]);
  };
  const sentHeaders = (): Record<string, string> => (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].headers;
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockImplementation(async () => makeResponse({ choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }] }));
    mockGetApiKey.mockReturnValue(BAD);
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
    httpsState.handler = null;
  });
  afterEach(() => { httpsState.handler = null; netState.requests = []; mockConfig.get.mockReset(); });

  it('Ollama (auth: none) with such a key stored: chat() sends the request, with no auth header at all, and does not throw', async () => {
    useConfig('ollama');
    netState.requests = [];
    httpsState.handler = fakeHttpRequest('https') as never;
    await expect(chat('hi')).resolves.toBe('ok');
    expect(netState.requests).toHaveLength(1);
    expect(netState.requests[0].headers.map(([name]) => name.toLowerCase())).not.toContain('authorization');
    expect(JSON.stringify(netState.requests[0].headers)).not.toContain('sk-test');
  });

  it('the key check of Ollama with such a candidate sends the request without an auth header and answers valid', async () => {
    await expect(validateApiKey(BAD, 'ollama')).resolves.toEqual({ valid: true });
    expect(Object.keys(sentHeaders()).map((n) => n.toLowerCase())).toEqual(['content-type']);
  });

  it('every entry that sends the key still refuses it, with the sentence and before anything is sent: bearer, x-api-key, and bearer-optional (custom)', async () => {
    // the sentence that names the character (describeUnsendableKey), not the one of the header builder that comes after it
    const NAMED = 'character 8 of the key is unsendable';
    for (const [provider, protocol] of [['z.ai', 'openai'], ['openrouter', 'openai'], ['anthropic', 'anthropic'], ['deepseek', 'anthropic'], ['custom', 'openai']] as const) {
      useConfig(provider, protocol);
      await expect(chat('hi'), provider).rejects.toThrow(SENTENCE);
      await expect(chat('hi'), provider).rejects.toThrow(NAMED);
      await expect(validateApiKey(BAD, provider), `${provider} validate`).rejects.toThrow(NAMED);
    }
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('the Anthropic protocol follows the entry too: a provider whose Anthropic entry says auth none sends no key and is not refused, one that sends it is', async () => {
    injectProviders([{ id: 'anth-none', from: 'deepseek', auth: 'none' }, { id: 'anth-bearer', from: 'deepseek', auth: 'bearer' }]);
    useConfig('anth-none', 'anthropic');
    await expect(chat('hi')).resolves.toBe('ok');
    expect(Object.keys(sentHeaders()).map((n) => n.toLowerCase()).sort()).toEqual(['anthropic-version', 'content-type']);
    (global.fetch as ReturnType<typeof vi.fn>).mockClear();
    useConfig('anth-bearer', 'anthropic');
    await expect(chat('hi')).rejects.toThrow('character 8 of the key is unsendable');
    expect(global.fetch).not.toHaveBeenCalled();
    resetProviderSource();
  });

  it('the refusal still comes before the request timer and the abort listener (3.3e review A-2) for the entries that send the key', async () => {
    vi.useFakeTimers();
    try {
      useConfig('z.ai');
      const signal = new AbortController().signal;
      const add = vi.spyOn(signal, 'addEventListener');
      await expect(chat('hi', [], undefined, undefined, undefined, signal)).rejects.toThrow(SENTENCE);
      expect(vi.getTimerCount()).toBe(0);
      expect(add).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── The request limit and the thinking field of a plain chat() (step 3.3f K9: sites A02 A03 A11 A12 A13 of the 3.3a review T-3 had only the corpus) ───
describe('chat() — max_tokens and the thinking field are those of the protocol, the tier and the kind (step 3.3f K9)', () => {
  const useConfig = (provider: string, protocol: 'openai' | 'anthropic', model: string, reasoningEffort = 'auto', maxTokens = 4096): void => {
    mockConfig.get.mockImplementation((key: string) => ({ protocol, model, provider, language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens, reasoningEffort } as Record<string, unknown>)[key]);
  };
  const sentBody = (): Record<string, unknown> => JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body as string) as Record<string, unknown>;
  const ask = async (provider: string, protocol: 'openai' | 'anthropic', model: string, tier = 'auto', maxTokens = 4096): Promise<Record<string, unknown>> => {
    useConfig(provider, protocol, model, tier, maxTokens);
    (global.fetch as ReturnType<typeof vi.fn>).mockReset();
    (global.fetch as ReturnType<typeof vi.fn>).mockImplementation(async () => makeResponse({ choices: [{ message: { content: 'ok' } }], content: [{ type: 'text', text: 'ok' }] }));
    await chat('hi');
    return sentBody();
  };
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    mockResolveBaseUrl.mockImplementation(() => 'https://api.example.com');
  });
  afterEach(() => { mockConfig.get.mockReset(); });

  it('A02: the Anthropic protocol does not get the Responses minimum of 32768: what the user asked for goes out on a model without a floor', async () => {
    for (const provider of ['deepseek', 'minimax', 'z.ai']) expect((await ask(provider, 'anthropic', 'm', 'auto', 4096)).max_tokens, provider).toBe(4096);
    expect((await ask('z.ai', 'openai', 'glm-5.3', 'auto', 4096)).max_tokens).toBe(4096);
  });

  it('A03: the tier the user chose reaches the limit and the thinking field of a plain chat on the OpenAI protocol (max: the 128000 floor of Opus 5.5 and a nested effort)', async () => {
    const auto = await ask('openrouter', 'openai', 'anthropic/claude-opus-5.5', 'auto');
    const max = await ask('openrouter', 'openai', 'anthropic/claude-opus-5.5', 'max');
    expect(auto.max_tokens).toBe(32_768);
    expect(auto.reasoning).toBeUndefined();
    expect(max.max_tokens).toBe(128_000);
    expect(max.reasoning).toEqual({ effort: 'max' });
  });

  it('A11: the OpenAI protocol carries the thinking effort as reasoning_effort, never in the Anthropic shape', async () => {
    const body = await ask('openai', 'openai', 'gpt-6.1-sol', 'high');
    expect(body.reasoning_effort).toBe('high');
    expect(body.output_config).toBeUndefined();
    expect(body.thinking).toBeUndefined();
    expect((await ask('google', 'openai', 'gemini-4-argon', 'high')).reasoning_effort).toBe('high');
  });

  it('A12: the Anthropic protocol of Anthropic and MiniMax carries it as output_config.effort, never as reasoning_effort', async () => {
    for (const [provider, model] of [['anthropic', 'claude-opus-5-5'], ['minimax', 'MiniMax-M3.1-Flash']] as const) {
      const body = await ask(provider, 'anthropic', model, 'high');
      expect(body.output_config, provider).toEqual({ effort: 'high' });
      expect(body.reasoning_effort, provider).toBeUndefined();
    }
  });

  it('A13: the kind of the provider shapes the field: OpenRouter nests it (reasoning.effort), the others send reasoning_effort', async () => {
    const router = await ask('openrouter', 'openai', 'anthropic/claude-opus-5.5', 'high');
    expect(router.reasoning).toEqual({ effort: 'high' });
    expect(router.reasoning_effort).toBeUndefined();
    const flat = await ask('z.ai', 'openai', 'glm-5.3', 'high');
    expect(flat.reasoning_effort).toBe('high');
    expect(flat.reasoning).toBeUndefined();
  });
});

describe('chat() is a tracked run (step 3.5b1 O5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRunTracker();
    mockConfig.get.mockImplementation((key: string) => ({
      protocol: 'openai', model: 'gpt-4', provider: 'openai', language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096,
    } as Record<string, unknown>)[key]);
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
  });
  afterEach(() => { resetRunTracker(); });

  it('holds the count from the call to the end of the answer; a swap asked for meanwhile waits and happens once', async () => {
    let answer!: (r: Response) => void;
    global.fetch = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const run = chat('hi');
    expect(activeRunCount()).toBe(1);
    await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(activeRunCount()).toBe(1);
    const swap = vi.fn();
    expect(applyWhenIdle({ swap })).toBe('deferred');
    answer(makeResponse({ choices: [{ message: { content: 'ok' } }] }));
    await expect(run).resolves.toBe('ok');
    expect(activeRunCount()).toBe(0);
    expect(swap).toHaveBeenCalledTimes(1);
  });

  it('the Anthropic protocol is tracked too', async () => {
    mockConfig.get.mockImplementation((key: string) => ({
      protocol: 'anthropic', model: 'claude-opus-5-5', provider: 'anthropic', language: 'en', apiTimeout: 30000, temperature: 0.7, maxTokens: 4096,
    } as Record<string, unknown>)[key]);
    let answer!: (r: Response) => void;
    global.fetch = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const run = chat('hi');
    expect(activeRunCount()).toBe(1);
    await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled());
    answer(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await run;
    expect(activeRunCount()).toBe(0);
  });

  it('a chat that is refused before any request (no key) and one that fails leave no count behind', async () => {
    mockGetApiKey.mockReturnValue('');
    const refused = chat('hi');
    expect(activeRunCount()).toBe(1);
    await expect(refused).rejects.toThrow('API key not configured');
    expect(activeRunCount()).toBe(0);
    mockGetApiKey.mockReturnValue('test-key');
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 401 }));
    await expect(chat('hi')).rejects.toThrow('nope');
    expect(activeRunCount()).toBe(0);
  });
});

// Step 3.6b O1/O2: chat() takes its sampling fields from the one rule (api/sampling.ts): the temperature the user set or none, at most 1.0 on the Anthropic
// protocol, none for `supports.temperature: false` and none where a 400 taught it; Ollama's own API gets the same (its `options.temperature`).
describe('chat() sends the temperature the user set, or none (step 3.6b)', () => {
  type Vals = Record<string, unknown>;
  const ZAI: Vals = { protocol: 'openai', provider: 'z.ai', model: 'glm-5.3' };
  const ANTHROPIC: Vals = { protocol: 'anthropic', provider: 'anthropic', model: 'claude-sonnet-4-6' };
  const ZAI_ANTHROPIC: Vals = { protocol: 'anthropic', provider: 'z.ai', model: 'glm-5.3' };
  const OLLAMA: Vals = { protocol: 'openai', provider: 'ollama', model: 'llama3', ollamaNativeApi: true, ollamaNumCtx: 4096 };

  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mockGetApiKey.mockReturnValue('test-key');
    mockWithRetry.mockImplementation(async (fn: () => Promise<unknown>) => fn());
    forgetLearned();
  });
  afterEach(() => { forgetLearned(); mockConfig.get.mockReset(); });

  const useConfig = (vals: Vals) => mockConfig.get.mockImplementation((key: string) => ({ language: 'en', apiTimeout: 30000, maxTokens: 4096, ...vals } as Vals)[key]);
  async function sent(vals: Vals): Promise<Vals> {
    useConfig(vals);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(vals.protocol === 'anthropic' ? { content: [{ type: 'text', text: 'ok' }] } : { choices: [{ message: { content: 'ok' } }] }));
    await chat('hi');
    const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls;
    return JSON.parse(calls[calls.length - 1][1].body as string) as Vals;
  }
  async function native(vals: Vals): Promise<{ temperature?: unknown }> {
    useConfig({ ...OLLAMA, ...vals });
    let seen: { temperature?: unknown } = {};
    vi.mocked(streamOllamaNativeChat).mockImplementation(async (opts) => { seen = opts as { temperature?: unknown }; return { text: 'ok', toolCalls: [] } as never; });
    await chat('hi');
    return seen;
  }
  const teach = (provider: string, model: string) => bodyForRetry(newCorrectionRun(), {
    providerId: provider, baseUrl: 'https://api.example.com', model, protocol: 'openai-chat', status: 400,
    text: 'temperature is not supported for this model', body: { temperature: 1 }, carriesTools: false, streaming: false,
  })!.confirm();

  it('sends none by default (null, or no value at all), on both protocols and on Ollama\'s own API', async () => {
    for (const vals of [ZAI, ANTHROPIC, ZAI_ANTHROPIC]) {
      expect(await sent({ ...vals, temperature: null }), String(vals.provider)).not.toHaveProperty('temperature');
      expect(await sent(vals), String(vals.provider)).not.toHaveProperty('temperature');
    }
    expect((await native({ temperature: null })).temperature).toBeUndefined();
  });

  it('sends the user\'s value as it is on Chat Completions and on Ollama\'s own API, at most 1.0 on the Anthropic protocol; 0 is a value', async () => {
    expect((await sent({ ...ZAI, temperature: 1.5 })).temperature).toBe(1.5);
    expect((await sent({ ...ZAI, temperature: 2 })).temperature).toBe(2);
    expect((await sent({ ...ANTHROPIC, temperature: 1.5 })).temperature).toBe(1);
    expect((await sent({ ...ZAI_ANTHROPIC, temperature: 1.5 })).temperature).toBe(1);
    expect((await sent({ ...ANTHROPIC, temperature: 0.4 })).temperature).toBe(0.4);
    expect((await sent({ ...ZAI, temperature: 0 })).temperature).toBe(0);
    expect((await sent({ ...ANTHROPIC, temperature: 0 })).temperature).toBe(0);
    expect((await native({ temperature: 1.5 })).temperature).toBe(1.5);
    expect((await native({ temperature: 0 })).temperature).toBe(0);
  });

  it('sends none for a stored value that is not a valid temperature', async () => {
    for (const junk of ['0.5', 'hot', -1, 3, Number.NaN, true]) {
      expect(await sent({ ...ZAI, temperature: junk }), String(junk)).not.toHaveProperty('temperature');
      expect(await sent({ ...ANTHROPIC, temperature: junk }), String(junk)).not.toHaveProperty('temperature');
      expect((await native({ temperature: junk })).temperature, String(junk)).toBeUndefined();
    }
  });

  it('sends none for a model whose entry says supports.temperature: false, whatever the user set', async () => {
    expect(await sent({ protocol: 'openai', provider: 'openai', model: 'gpt-5.5', temperature: 1.5 })).not.toHaveProperty('temperature');
    expect(await sent({ protocol: 'openai', provider: 'google', model: 'gemini-3.7-flash', temperature: 1.5 })).not.toHaveProperty('temperature');
    expect(await sent({ protocol: 'anthropic', provider: 'anthropic', model: 'claude-opus-5-5', temperature: 0.5 })).not.toHaveProperty('temperature');
  });

  it('sends none where a 400 taught it for this provider, origin and model, on both protocols and on Ollama\'s own API, and the user\'s value elsewhere', async () => {
    teach('z.ai', 'glm-5.3');
    expect(await sent({ ...ZAI, temperature: 1.5 })).not.toHaveProperty('temperature');
    expect(await sent({ ...ZAI_ANTHROPIC, temperature: 1.5 })).not.toHaveProperty('temperature');
    expect((await sent({ ...ZAI, model: 'glm-5.3-flash', temperature: 1.5 })).temperature).toBe(1.5);
    expect((await sent({ ...ANTHROPIC, temperature: 0.5 })).temperature).toBe(0.5);
    expect((await native({ temperature: 1.5 })).temperature).toBe(1.5);
    teach('ollama', 'llama3');
    expect((await native({ temperature: 1.5 })).temperature).toBeUndefined();
  });
});
