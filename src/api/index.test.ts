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

vi.mock('../config/providers', () => ({
  getProvider: vi.fn((id: string) => ({
    defaultProtocol: 'openai',
    defaultModel: 'gpt-4',
  })),
  getProviderBaseUrl: vi.fn((_id: string, _proto: string) => 'https://api.example.com'),
  getProviderAuthHeader: vi.fn(() => 'Bearer'),
  // Since step 3.3a the rules of a model (sampling, floors, timeouts, thinking, the token field) come from the provider
  // registry (src/config/providerRegistry.ts), which these tests do NOT mock: they use its built-in templates, or
  // setProviderSource for a provider the templates do not have.
  // Added to match the real module — api/index.ts dynamically imports this
  // to decide whether to skip the API-key requirement (e.g. Ollama runs keyless).
  isNoApiKeyProvider: vi.fn((_id: string) => false),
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
import { getProviderBaseUrl, getProviderAuthHeader, getProvider } from '../config/providers';
import { providerFor, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { withRetry } from '../utils/retry';
import { recordTokenUsage, extractOpenAIUsage, extractAnthropicUsage } from '../utils/tokenTracker';

const mockConfig = config as unknown as { get: ReturnType<typeof vi.fn> };
const mockGetApiKey = getApiKey as ReturnType<typeof vi.fn>;
const mockGetProviderBaseUrl = getProviderBaseUrl as ReturnType<typeof vi.fn>;
const mockResolveBaseUrl = resolveBaseUrl as ReturnType<typeof vi.fn>;
const mockGetProviderAuthHeader = getProviderAuthHeader as ReturnType<typeof vi.fn>;
const mockGetProvider = getProvider as ReturnType<typeof vi.fn>;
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
    mockGetProviderBaseUrl.mockReturnValue('https://api.example.com');
    mockGetProviderAuthHeader.mockReturnValue('Bearer');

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

  it('uses x-api-key header when authHeader is not Bearer', async () => {
    mockGetProviderAuthHeader.mockReturnValue('x-api-key');
    const body = { choices: [{ message: { content: 'ok' } }] };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse(body));

    await chat('hi');

    const [, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(opts.headers['x-api-key']).toBe('test-key');
    expect(opts.headers['Authorization']).toBeUndefined();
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
    mockGetProviderBaseUrl.mockReturnValue('https://api.anthropic.com');
    mockGetProviderAuthHeader.mockReturnValue('x-api-key');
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
    mockGetProviderBaseUrl.mockReturnValue('https://api.example.com');
    mockGetProviderAuthHeader.mockReturnValue('Bearer');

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
    mockGetProviderBaseUrl.mockReturnValue('https://api.example.com');
    mockGetProviderAuthHeader.mockReturnValue('Bearer');
    mockGetProvider.mockReturnValue({ defaultProtocol: 'openai', defaultModel: 'gpt-4' });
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
    mockGetProvider.mockReturnValue(null);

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
    // the protocol a provider starts on is the registry's answer (step 3.3d); the old entry still supplies the model
    mockGetProvider.mockReturnValue({ defaultProtocol: 'openai', defaultModel: 'claude-3' });
    mockGetProviderBaseUrl.mockReturnValue('https://api.anthropic.com');
    mockGetProviderAuthHeader.mockReturnValue('x-api-key');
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
    mockGetProvider.mockReturnValue({ defaultProtocol: 'anthropic', defaultModel: 'glm-5.3' });
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await validateApiKey('k', 'z.ai'); // z.ai starts on openai
    const [url, opts] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toMatch(/\/chat\/completions$/);
    expect(opts.headers['anthropic-version']).toBeUndefined();
  });

  it('a name that is no provider of the registry is unknown, whatever the old catalogue answers (step 3.3d: constructor is not a provider)', async () => {
    mockGetProvider.mockReturnValue({ defaultProtocol: 'openai', defaultModel: 'm' });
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
    mockGetProviderBaseUrl.mockReturnValue('https://api.anthropic.com');
    mockGetProviderAuthHeader.mockReturnValue('x-api-key');
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(makeResponse({ content: [{ type: 'text', text: 'ok' }] }));
    await chat('hello');
    const body = JSON.parse((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    expect(body.max_tokens).toBe(32_768);
  });

  it('takes the Max-tier floor when the user chose max, and keeps what the user asked for above it', async () => {
    mockGetProviderBaseUrl.mockReturnValue('https://api.anthropic.com');
    mockGetProviderAuthHeader.mockReturnValue('x-api-key');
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
    mockGetProviderAuthHeader.mockReturnValue('Bearer');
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
    mockGetProviderBaseUrl.mockReturnValue('https://api.example.com');
    mockGetProviderAuthHeader.mockReturnValue('Bearer');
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
