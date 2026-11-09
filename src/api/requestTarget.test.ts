/**
 * A request goes where, and with the key, it was resolved to at the start —
 * not to wherever the configuration points by the time an attempt runs (4.0
 * security round, point 4).
 *
 * The story: the first attempt of chat() fails, the user (or a script, or the
 * phone) switches provider with `/provider`, and `withRetry` runs the second
 * attempt. It used to re-read the active provider, so the second attempt went
 * to provider B's address carrying provider A's key. Here `fetch` is a mock
 * that flips the active provider DURING the first attempt, then answers 500 so
 * that the attempt is retried; the retry loop is the real one with its sleeps
 * taken out. The providers module is the real one, so the header style, URL
 * rules and identity line come from production code.
 *
 * Every key is made up and says which provider it belongs to.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const cfg = vi.hoisted(() => ({
  values: {} as Record<string, unknown>,
  keys: {} as Record<string, string>,
  urls: {} as Record<string, string | null>,
  /** step 3.4: the origin a key is bound to (by provider id); a provider not listed has its key at EVERY origin (the old tests do not care) */
  boundTo: {} as Record<string, string>,
  /** the origins a provider has a stored key for (the message of a key stored for another origin) */
  slots: {} as Record<string, string[]>,
  /** the approvals: `${id}|${origin}|${variable}` */
  approved: new Set<string>(),
}));

vi.mock('../config/index', async () => {
  // The Anthropic-protocol address is the registry's entry (what the real resolveBaseUrl does for it); the OpenAI one comes from `cfg.urls`
  const { defaultBaseUrlFor } = await import('../config/providerRequest');
  return {
  config: { get: vi.fn((k: string) => cfg.values[k]) },
  // The key stored for the NAMED provider; with no name, for the active one —
  // which is exactly the lookup a re-read would make.
  getApiKey: vi.fn((id: string, origin: string | null) => (Object.prototype.hasOwnProperty.call(cfg.boundTo, id) && cfg.boundTo[id] !== origin ? '' : cfg.keys[id] ?? '')),
  isEnvApproved: vi.fn((id: string, origin: string | null, variable: string) => cfg.approved.has(`${id}|${origin}|${variable}`)),
  storedKeyOrigins: vi.fn((id: string) => cfg.slots[id] ?? []),
  resolveBaseUrl: vi.fn((id: string, protocol?: string) => (protocol === 'anthropic' ? defaultBaseUrlFor(id, 'anthropic') : cfg.urls[id] ?? null)),
  describeUnsendableKey: vi.fn(() => null),
  Message: undefined,
  };
});
vi.mock('../utils/logger', () => ({ logApiRequest: vi.fn(), logApiResponse: vi.fn(), logAppError: vi.fn() }));
vi.mock('../utils/projectIntelligence', () => ({
  loadProjectIntelligence: vi.fn(() => null),
  generateContextFromIntelligence: vi.fn(() => ''),
}));
vi.mock('../utils/agent', () => ({ loadProjectRules: vi.fn(() => '') }));
vi.mock('../utils/ratelimit', () => ({ checkApiRateLimit: vi.fn(() => ({ allowed: true })) }));
vi.mock('../utils/tokenTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/tokenTracker')>()),
  recordTokenUsage: vi.fn(),
}));
// The real retry loop, minus the waiting between attempts.
vi.mock('../utils/retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/retry')>();
  return {
    ...actual,
    withRetry: async <T>(fn: () => Promise<T>, options: Parameters<typeof actual.withRetry>[1] = {}): Promise<T> => {
      const max = options.maxAttempts ?? 3;
      let last: unknown;
      for (let attempt = 1; attempt <= max; attempt++) {
        try { return await fn(); } catch (error) {
          last = error;
          if (attempt < max && (options.shouldRetry ? options.shouldRetry(error as Error) : true)) continue;
          throw error;
        }
      }
      throw last;
    },
  };
});
vi.mock('./ollamaNative.js', () => ({
  getOllamaContextLength: vi.fn(async () => 8192),
  streamOllamaNativeChat: vi.fn(),
}));
// Ollama's plain transport is node:http (not fetch); nothing here opens a socket.
vi.mock('node:http', async (importOriginal) => ({ ...(await importOriginal<typeof import('node:http')>()), request: vi.fn() }));

import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import * as http from 'node:http';
import { chat } from './index';
import { recordTokenUsage } from '../utils/tokenTracker';
import { streamOllamaNativeChat } from './ollamaNative.js';
import { snapshotRequestTarget, ollamaNativeBase, requestHeaders } from './requestTarget';
import { ApiError } from './apiError';
import { getApiKey, isEnvApproved } from '../config/index';
import { providerFor, resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';

const KEY_A = 'key-for-provider-a-0001';
const KEY_B = 'key-for-provider-b-0002';
const A = 'deepseek';
const B = 'kimi';

const originalFetch = global.fetch;
let calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }>; // eslint-disable-line @typescript-eslint/no-explicit-any

function useConfig(provider: string, protocol: 'openai' | 'anthropic' = 'openai', extra: Record<string, unknown> = {}): void {
  cfg.values = {
    provider, protocol, model: 'm1', language: 'en',
    apiTimeout: 30_000, temperature: 0.7, maxTokens: 4096, reasoningEffort: 'auto',
    ...extra,
  };
  cfg.keys = { [A]: KEY_A, [B]: KEY_B, anthropic: KEY_A, 'z.ai': KEY_B, ollama: '' };
  cfg.urls = { [A]: 'https://a.example.test/v1', [B]: 'https://b.example.test/v1', 'z.ai': 'https://b.example.test/v1' };
}

const ok = (protocol: 'openai' | 'anthropic') => new Response(JSON.stringify(
  protocol === 'openai'
    ? { choices: [{ message: { content: 'done' } }] }
    : { content: [{ type: 'text', text: 'done' }] },
), { status: 200 });

/** Record the call; on the first one switch the active provider, then fail. */
function installFetch(opts: { flipTo?: string; protocol?: 'openai' | 'anthropic'; respond?: (n: number) => Response }): void {
  global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) }, body: JSON.parse(String(init?.body)) });
    const n = calls.length;
    if (n === 1 && opts.flipTo) cfg.values.provider = opts.flipTo; // /provider, mid-attempt
    return (opts.respond ?? ((i: number) => (i === 1 ? new Response('upstream broke', { status: 500 }) : ok(opts.protocol ?? 'openai'))))(n);
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  cfg.boundTo = {};
  cfg.slots = {};
  cfg.approved = new Set();
  vi.mocked(getApiKey).mockClear();
  vi.mocked(isEnvApproved).mockClear();
  vi.mocked(recordTokenUsage).mockClear();
});
afterEach(() => {
  global.fetch = originalFetch;
});

describe('chat() on the OpenAI protocol', () => {
  it('sends the retry to the same address with the same key, whatever the provider is by then', async () => {
    useConfig(A);
    installFetch({ flipTo: B });

    await expect(chat('hello')).resolves.toBe('done');

    expect(calls).toHaveLength(2);
    expect(calls.map(c => c.url)).toEqual([
      'https://a.example.test/v1/chat/completions',
      'https://a.example.test/v1/chat/completions',
    ]);
    expect(calls.map(c => c.headers.Authorization)).toEqual([`Bearer ${KEY_A}`, `Bearer ${KEY_A}`]);
    // Provider A's key was never in a request to B, and B's never in one to A.
    for (const c of calls) {
      expect(JSON.stringify(c)).not.toContain(KEY_B);
      expect(c.url).not.toContain('b.example.test');
    }
    expect(cfg.values.provider).toBe(B); // the switch really happened mid-flight
  });

  it('a chat() started after the switch goes to B with B\'s key — so the above is not vacuous', async () => {
    useConfig(A);
    installFetch({ flipTo: B });
    await chat('first');
    calls.length = 0;

    installFetch({ respond: () => ok('openai') });
    await chat('second');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://b.example.test/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEY_B}`);
    expect(JSON.stringify(calls[0])).not.toContain(KEY_A);
  });

  it('names the same provider in both attempts\' system prompt (no re-read for the identity line)', async () => {
    useConfig(A);
    installFetch({ flipTo: B });
    await chat('hello');
    const systems = calls.map(c => String(c.body.messages[0].content));
    for (const s of systems) {
      expect(s).toContain('via DeepSeek'); // provider A's display name in the identity line
      expect(s).not.toContain(`via ${B}`);
    }
  });

  it('records the usage of a reply under the provider it came from, even when the switch came before it ended', async () => {
    useConfig(A);
    const sse = (...chunks: object[]) => new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          for (const chunk of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          c.enqueue(enc.encode('data: [DONE]\n\n'));
          c.close();
        },
      }),
      { status: 200 },
    );
    installFetch({
      flipTo: B,
      respond: i => (i === 1
        ? new Response('upstream broke', { status: 500 })
        : sse({ choices: [{ delta: { content: 'hi' } }] }, { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })),
    });

    await chat('hello', [], () => {});

    const recorded = vi.mocked(recordTokenUsage).mock.calls;
    expect(recorded).toHaveLength(1);
    expect(recorded[0][2]).toBe(A);
  });

  it('records a non-streamed reply\'s usage under the provider it was sent to', async () => {
    useConfig(A);
    installFetch({
      flipTo: B,
      respond: i => (i === 1
        ? new Response('upstream broke', { status: 500 })
        : new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }), { status: 200 })),
    });
    await chat('hello');
    expect(vi.mocked(recordTokenUsage).mock.calls.map(c => c[2])).toEqual([A]);
  });

  it('still refuses with the same messages: no key, and a provider without the protocol', async () => {
    installFetch({ respond: () => ok('openai') });
    useConfig(A);
    cfg.keys[A] = '';
    await expect(chat('hi')).rejects.toThrow('API key not configured');

    useConfig(A);
    cfg.urls[A] = null;
    await expect(chat('hi')).rejects.toThrow(`Provider ${A} does not support OpenAI protocol`);
    expect(calls).toHaveLength(0); // nothing was sent, and nothing was retried
  });
});

describe('chat() on the Anthropic protocol', () => {
  it('sends the retry to the same address with the same key', async () => {
    useConfig('anthropic', 'anthropic');
    installFetch({ flipTo: 'z.ai', protocol: 'anthropic' });

    await expect(chat('hello')).resolves.toBe('done');

    expect(calls.map(c => c.url)).toEqual([
      'https://api.anthropic.com/v1/messages',
      'https://api.anthropic.com/v1/messages',
    ]);
    expect(calls.map(c => c.headers['x-api-key'])).toEqual([KEY_A, KEY_A]);
    for (const c of calls) expect(JSON.stringify(c)).not.toContain(KEY_B);
    // Every Anthropic-protocol request carries the native system field (#6, step 3.3f); before, the provider the request was made for decided.
    for (const c of calls) expect(c.body.system).toBeDefined();
  });

  it('keeps the provider it was started for when the active one flips to `anthropic`: its address and its Bearer header, and (since #6, step 3.3f) the same native system field as every Anthropic-protocol request', async () => {
    useConfig('z.ai', 'anthropic');
    installFetch({ flipTo: 'anthropic', protocol: 'anthropic' });
    await chat('hello');
    for (const c of calls) {
      // 3.3e: no `system` here (Z.AI got made-up turns, `anthropic` alone the field), and the test said a flip must not switch it to the native form. Since #6 every
      // Anthropic-protocol chat() sends the field, so the flip cannot change it; what the flip must not change is whose request it is
      expect(Array.isArray(c.body.system) && (c.body.system as unknown[]).length === 1).toBe(true);
      expect(JSON.stringify(c.body).split('Understood.').length - 1).toBe(0);
      // Z.AI's Anthropic entry says `auth: bearer` (SCHEMA 21 #4)
      expect(c.headers.Authorization).toBe(`Bearer ${KEY_B}`);
      expect(c.headers['x-api-key']).toBeUndefined();
    }
  });

  it('records the usage of a non-streamed reply under the provider it was sent to', async () => {
    useConfig('anthropic', 'anthropic');
    installFetch({
      flipTo: 'z.ai',
      respond: i => (i === 1
        ? new Response('upstream broke', { status: 500 })
        : new Response(JSON.stringify({ content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 4, output_tokens: 2 } }), { status: 200 })),
    });
    await chat('hello');
    expect(vi.mocked(recordTokenUsage).mock.calls.map(c => c[2])).toEqual(['anthropic']);
  });

  it('records the usage of a streamed reply under the provider it was sent to', async () => {
    useConfig('anthropic', 'anthropic');
    const sse = (...chunks: object[]) => new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          for (const chunk of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          c.close();
        },
      }),
      { status: 200 },
    );
    installFetch({
      flipTo: 'z.ai',
      respond: i => (i === 1
        ? new Response('upstream broke', { status: 500 })
        : sse(
          { type: 'message_start', message: { model: 'm1', usage: { input_tokens: 4 } } },
          { type: 'content_block_delta', delta: { text: 'hi' } },
          { type: 'message_delta', usage: { output_tokens: 2 } },
        )),
    });
    await chat('hello', [], () => {});
    expect(vi.mocked(recordTokenUsage).mock.calls.map(c => c[2])).toEqual(['anthropic']);
  });
});

describe('chat() with Ollama\'s native transport', () => {
  it('gives the retry the address the first attempt had, not a second read of the setting', async () => {
    useConfig('ollama', 'openai', { ollamaNativeApi: true, ollamaUrl: 'http://one.example.test:11434' });
    cfg.urls.ollama = 'http://one.example.test:11434/v1';
    const native = vi.mocked(streamOllamaNativeChat);
    native.mockReset();
    native.mockImplementationOnce(async () => {
      // The user edits the Ollama address while the first attempt is failing.
      cfg.urls.ollama = 'http://two.example.test:11434/v1';
      cfg.values.ollamaUrl = 'http://two.example.test:11434';
      throw new Error('first attempt broke');
    });
    native.mockImplementationOnce(async () => ({ text: 'done', promptTokens: null, completionTokens: null }) as never);

    await expect(chat('hello')).resolves.toBe('done');

    expect(native.mock.calls.map(c => c[0].baseUrl)).toEqual(['http://one.example.test:11434', 'http://one.example.test:11434']);
  });
});

describe('chat() with Ollama over node:http', () => {
  it('records a streamed reply\'s usage under Ollama when the provider was switched while it streamed', async () => {
    useConfig('ollama', 'openai');
    cfg.urls.ollama = 'http://ollama.example.test:11434/v1';
    const sent: Array<{ hostname: string; headers: Record<string, string> }> = [];
    vi.mocked(http.request).mockImplementation(((options: { hostname: string; headers: Record<string, string> }, onResponse: (res: unknown) => void) => {
      sent.push({ hostname: options.hostname, headers: options.headers });
      const req = new EventEmitter() as EventEmitter & { write: () => boolean; destroy: () => void; end: () => void };
      req.write = () => true;
      req.destroy = () => {};
      req.end = () => {
        cfg.values.provider = B; // /provider, while the reply is on its way
        const res = Readable.from([
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\n`,
          `data: ${JSON.stringify({ usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\n`,
          'data: [DONE]\n\n',
        ]) as Readable & { statusCode: number };
        res.statusCode = 200;
        onResponse(res);
      };
      return req;
    }) as never);

    await expect(chat('hello', [], () => {})).resolves.toBe('hi');

    expect(sent.map(s => s.hostname)).toEqual(['ollama.example.test']);
    // Ollama's entry says `auth: none`: no Authorization header, no stand-in key (SCHEMA 21 #12)
    expect(Object.keys(sent[0].headers).map(h => h.toLowerCase()).sort()).toEqual(['connection', 'content-type']);
    expect(vi.mocked(recordTokenUsage).mock.calls.map(c => c[2])).toEqual(['ollama']);
  });
});

describe('the snapshot itself', () => {
  it('holds the key, the auth mode and the headers of the provider it was taken for, not the active one', () => {
    useConfig(B);
    const target = snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1');
    expect(target).toEqual({
      providerId: A, protocol: 'openai', baseUrl: 'https://a.example.test/v1', origin: 'https://a.example.test', auth: 'bearer', apiKey: KEY_A,
      headers: { Authorization: `Bearer ${KEY_A}` }, omitted: [],
    });
    expect(Object.isFrozen(target)).toBe(true);
    expect(Object.isFrozen(target.headers)).toBe(true);
    expect(JSON.stringify(target)).not.toContain(KEY_B);
  });

  it('carries x-api-key and the version header on the Anthropic protocol, and Z.AI\'s bearer (SCHEMA 21 #4)', () => {
    useConfig(A);
    expect(snapshotRequestTarget('anthropic', 'anthropic', 'https://x.test').headers).toEqual({ 'x-api-key': KEY_A, 'anthropic-version': '2023-06-01' });
    expect(snapshotRequestTarget('z.ai', 'anthropic', 'https://x.test')).toMatchObject({ auth: 'bearer', headers: { Authorization: `Bearer ${KEY_B}`, 'anthropic-version': '2023-06-01' } });
  });

  it('has no stand-in key for a provider that needs none: the key is the stored one or empty, and `none` sends no header at all (SCHEMA 21 #12)', () => {
    useConfig(A);
    expect(snapshotRequestTarget('ollama', 'openai', 'http://localhost:11434/v1')).toMatchObject({ apiKey: '', auth: 'none', headers: {} });
    expect(snapshotRequestTarget('custom', 'openai', 'http://localhost:8000/v1')).toMatchObject({ apiKey: '', auth: 'bearer-optional', headers: {} });
    // a stored key stays on the snapshot; `none` does not send it, `bearer-optional` does
    cfg.keys.ollama = 'stored-ollama-key';
    cfg.keys.custom = 'stored-custom-key';
    expect(snapshotRequestTarget('ollama', 'openai', 'http://localhost:11434/v1')).toMatchObject({ apiKey: 'stored-ollama-key', headers: {} });
    expect(snapshotRequestTarget('custom', 'openai', 'http://localhost:8000/v1')).toMatchObject({ apiKey: 'stored-custom-key', headers: { Authorization: 'Bearer stored-custom-key' } });
    cfg.keys[A] = '';
    expect(snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1')).toMatchObject({ apiKey: '', headers: {} });
  });

  it('asks the REGISTRY which providers need no key: `auth` of the entry decides, under any id', async () => {
    const { setProviderSource, resetProviderSource, BUILT_IN_SOURCE } = await import('../config/providerRegistry');
    const { keyRequired } = await import('../config/providerRequest');
    const keyless = { id: 'keyless-x', name: 'x', kind: 'generic', envKey: [], flatFee: false, quirks: {}, families: [], request: {}, models: { list: [], endpoint: null }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://x.example.test/v1', auth: 'none' }] };
    const ollama = BUILT_IN_SOURCE.get('ollama')!;
    const needsKey = { ...ollama, protocols: ollama.protocols.map((p) => ({ ...p, auth: 'bearer' })) };
    useConfig(A);
    cfg.keys['keyless-x'] = 'k-x';
    cfg.keys.ollama = 'k-o';
    setProviderSource({ get: (id) => (id === 'keyless-x' ? (keyless as never) : id === 'ollama' ? (needsKey as never) : BUILT_IN_SOURCE.get(id)), ids: () => BUILT_IN_SOURCE.ids!() });
    try {
      const x = snapshotRequestTarget('keyless-x', 'openai', 'http://x.example.test/v1');
      expect(keyRequired(x.auth)).toBe(false);
      expect(x.headers).toEqual({});
      const o = snapshotRequestTarget('ollama', 'openai', 'http://localhost:11434/v1');
      expect(keyRequired(o.auth)).toBe(true);
      expect(o.headers).toEqual({ Authorization: 'Bearer k-o' });
      expect(snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1').apiKey).toBe(KEY_A); // a stored key always wins
    } finally {
      resetProviderSource();
    }
  });

  it('does not throw for a provider the registry does not know or for a name from Object.prototype: no entry, no headers (SCHEMA 21 #15)', () => {
    useConfig(A);
    for (const id of ['no-such-provider', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      for (const protocol of ['openai', 'anthropic'] as const) {
        const target = snapshotRequestTarget(id, protocol, 'https://x.test');
        expect(target, `${id} ${protocol}`).toMatchObject({ providerId: id, protocol, headers: {}, omitted: [], auth: 'bearer' });
      }
    }
  });

  it('a target the provider cannot serve answers the key question as the provider\'s own start protocol does (Ollama needs none whatever is stored)', () => {
    useConfig(A);
    expect(snapshotRequestTarget('ollama', 'anthropic', '').auth).toBe('none');
    expect(snapshotRequestTarget('custom', 'anthropic', '').auth).toBe('bearer-optional');
    expect(snapshotRequestTarget('anthropic', 'openai', '').auth).toBe('x-api-key');
    expect(snapshotRequestTarget('z.ai', 'openai', 'https://x.test').auth).toBe('bearer');
  });

  it('an unsendable key leaves the auth header out and says so, never the value; requestHeaders refuses the request', () => {
    useConfig(A);
    cfg.keys[A] = 'abc\u0001def';
    const target = snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1');
    expect(target.headers).toEqual({});
    expect(target.omitted).toEqual([{ header: 'Authorization', variable: '', reason: 'invalid-value' }]);
    expect(() => requestHeaders(target)).toThrow(/This API key cannot be used/);
    expect(() => requestHeaders(target)).not.toThrow(/abc/);
  });

  it('requestHeaders adds Content-Type to the snapshot\'s headers, and refuses a request with no key where the entry needs one (E7)', () => {
    useConfig(A);
    expect(requestHeaders(snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1'))).toEqual({ 'Content-Type': 'application/json', Authorization: `Bearer ${KEY_A}` });
    expect(requestHeaders(snapshotRequestTarget('ollama', 'openai', 'http://localhost:11434/v1'))).toEqual({ 'Content-Type': 'application/json' });
    cfg.keys[A] = '';
    expect(() => requestHeaders(snapshotRequestTarget(A, 'openai', 'https://a.example.test/v1'))).toThrow('API key not configured');
  });

  it('derives Ollama\'s native root from the snapshot', () => {
    expect(ollamaNativeBase({ baseUrl: 'http://localhost:11434/v1' })).toBe('http://localhost:11434');
    expect(ollamaNativeBase({ baseUrl: 'http://host:1/v1/' })).toBe('http://host:1');
    expect(ollamaNativeBase({ baseUrl: 'http://host:1' })).toBe('http://host:1');
  });
});

describe('the key is the key of (provider, origin of the address) (step 3.4, L3, L9, L12)', () => {
  afterEach(() => resetProviderSource());

  it('the snapshot asks for the key of the provider it is for, at the origin of ITS address, once, and carries that origin', () => {
    useConfig(B);
    const target = snapshotRequestTarget(A, 'openai', 'https://a.example.test:8443/v1/x?y=1');
    expect(vi.mocked(getApiKey).mock.calls).toEqual([[A, 'https://a.example.test:8443']]);
    expect(target.origin).toBe('https://a.example.test:8443');
    expect(target.apiKey).toBe(KEY_A);
  });

  it('a key bound to ANOTHER origin of the provider is not carried: no key, no auth header', () => {
    useConfig(A);
    cfg.boundTo[A] = 'https://api.official.example.test';
    const target = snapshotRequestTarget(A, 'openai', 'https://proxy.example.test/v1');
    expect(target.apiKey).toBe('');
    expect(target.headers).toEqual({});
    expect(JSON.stringify(target)).not.toContain(KEY_A);
  });

  it('an address with no origin asks with null (and the target says so)', () => {
    useConfig(A);
    for (const address of ['', 'not a url', 'ftp://a.example.test/v1']) {
      vi.mocked(getApiKey).mockClear();
      const target = snapshotRequestTarget(A, 'openai', address);
      expect(vi.mocked(getApiKey).mock.calls).toEqual([[A, null]]);
      expect(target.origin).toBeNull();
    }
  });

  it('chat() takes ONE snapshot for a request that is retried: the key is looked up once, for the provider that was active at the start, whatever the provider is by then', async () => {
    useConfig(A);
    installFetch({ flipTo: B });
    await chat('hello');
    expect(calls).toHaveLength(2);
    expect(vi.mocked(getApiKey).mock.calls).toEqual([[A, 'https://a.example.test']]);
  });

  it('the approver of the snapshot asks the configuration about (this provider, THIS origin, the variable) and nothing else', () => {
    useConfig(A);
    const template = providerFor('z.ai')!;
    const source = {
      ids: () => ['envhdr'],
      get: (id: string) => (id === 'envhdr' ? ({
        ...template, id: 'envhdr', envKey: ['CODEEP_T34_VAR'],
        protocols: [{ ...template.protocols[0], baseUrl: 'https://e.example.test/v1', auth: 'bearer', headers: { 'X-From-Env': '${CODEEP_T34_VAR}' } }],
      } as ProviderConfig) : null),
    };
    setProviderSource(source);
    process.env.CODEEP_T34_VAR = 'env-value-t34';
    try {
      let target = snapshotRequestTarget('envhdr', 'openai', 'https://e.example.test/v1');
      expect(vi.mocked(isEnvApproved).mock.calls).toEqual([['envhdr', 'https://e.example.test', 'CODEEP_T34_VAR']]);
      expect(target.omitted).toEqual([{ header: 'X-From-Env', variable: 'CODEEP_T34_VAR', reason: 'not-approved' }]);
      expect(JSON.stringify(target)).not.toContain('env-value-t34');
      cfg.approved.add('envhdr|https://e.example.test|CODEEP_T34_VAR');
      target = snapshotRequestTarget('envhdr', 'openai', 'https://e.example.test/v1');
      expect(target.headers['X-From-Env']).toBe('env-value-t34');
      // the same provider at ANOTHER origin is a new triple: not approved
      target = snapshotRequestTarget('envhdr', 'openai', 'https://other.example.test/v1');
      expect(target.omitted).toEqual([{ header: 'X-From-Env', variable: 'CODEEP_T34_VAR', reason: 'not-approved' }]);
    } finally {
      delete process.env.CODEEP_T34_VAR;
    }
  });

  it('the key check signs the CANDIDATE key and approves a placeholder only for (this provider, the origin of ITS address, that variable)', async () => {
    const { validateApiKey } = await import('./index');
    useConfig(A);
    const template = providerFor('z.ai')!;
    setProviderSource({
      ids: () => ['envhdr'],
      get: (id: string) => (id === 'envhdr' ? ({
        ...template, id: 'envhdr', envKey: ['CODEEP_T34_VAR'],
        protocols: [{ ...template.protocols[0], baseUrl: 'https://e.example.test/v1', auth: 'bearer', headers: { 'X-From-Env': '${CODEEP_T34_VAR}' } }],
      } as ProviderConfig) : null),
    });
    cfg.urls.envhdr = 'https://e.example.test/v1';
    process.env.CODEEP_T34_VAR = 'env-value-t34';
    try {
      installFetch({ respond: () => ok('openai') });
      expect((await validateApiKey('cand-key-0123456789', 'envhdr')).valid).toBe(true);
      expect(vi.mocked(isEnvApproved).mock.calls).toEqual([['envhdr', 'https://e.example.test', 'CODEEP_T34_VAR']]);
      expect(calls[0].headers['X-From-Env']).toBeUndefined(); // not approved
      expect(calls[0].headers.Authorization).toBe('Bearer cand-key-0123456789'); // the candidate, never a stored key
      expect(JSON.stringify(calls[0])).not.toContain('env-value-t34');
      calls = [];
      cfg.approved.add('envhdr|https://e.example.test|CODEEP_T34_VAR');
      await validateApiKey('cand-key-0123456789', 'envhdr');
      expect(calls[0].headers['X-From-Env']).toBe('env-value-t34');
    } finally {
      delete process.env.CODEEP_T34_VAR;
    }
  });

  it('a request with no key for THIS origin while another origin has one says so, as an ApiError 401 that names origins and no key (L12)', async () => {
    useConfig(A);
    cfg.keys[A] = '';
    cfg.slots[A] = ['https://old.example.test'];
    installFetch({});
    const error = await chat('hello').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect((error as Error).message).toBe('A key is stored for deepseek at https://old.example.test, not for https://a.example.test. Run /login to store one for this address.');
    expect(calls).toHaveLength(0);
  });

  it('with no key anywhere the sentence is the old one, also an ApiError 401; a slot for THIS origin does not count as "another"', async () => {
    useConfig(A);
    cfg.keys[A] = '';
    installFetch({});
    for (const slots of [[], ['https://a.example.test']]) {
      cfg.slots[A] = slots;
      const error = await chat('hello').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(401);
      expect((error as Error).message).toBe('API key not configured');
    }
    expect(calls).toHaveLength(0);
  });
});
