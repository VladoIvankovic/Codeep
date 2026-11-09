/**
 * What the usage corpus (usage.ts, step 3.3f V0) fakes beyond corpusMocks.ts: a network that can refuse the connection, and the
 * answers of a provider with a given `usage` object, as a JSON reply and as a stream.
 *
 * It imports corpusMocks.ts (unchanged since 3.3a) and nothing else of the harness, and nothing of the callers.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { fakeFetch, fakeHttpRequest, record, state as netState } from './corpusMocks';
import type { FakeResponse, Parsed } from './corpusMocks';
import { usageState } from './usageState';

/** A refused connection, as undici and node:http report it. */
function refused(): Error {
  const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
  return Object.assign(new TypeError('fetch failed'), { cause });
}

/** The fetch the callers get: the fake network, or a refused connection (the attempt is recorded either way). */
export async function usageFetch(input: unknown, init?: { method?: string; headers?: unknown; body?: unknown }): Promise<Response> {
  if (usageState.failNetwork) {
    const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
    record('fetch', init?.method ?? 'GET', url, init?.headers, typeof init?.body === 'string' ? init.body : '');
    throw refused();
  }
  return fakeFetch(input, init);
}

interface HttpOptions { hostname?: string; port?: number | string; path?: string; method?: string; headers?: unknown; timeout?: number }

/** node:http / node:https `request`: the fake of corpusMocks.ts, or a refused connection. */
export function usageHttpRequest(scheme: 'http' | 'https') {
  const real = fakeHttpRequest(scheme);
  return (options: HttpOptions, onResponse: (res: Readable & { statusCode?: number }) => void) => {
    if (!usageState.failNetwork) return real(options, onResponse);
    const request = new EventEmitter() as EventEmitter & { write: (s: unknown) => void; end: () => void; destroy: () => void };
    const parts: string[] = [];
    request.write = (chunk: unknown) => { parts.push(String(chunk)); };
    request.destroy = () => {};
    request.end = () => {
      record(scheme, options.method ?? 'GET', `${scheme}://${options.hostname}:${options.port}${options.path ?? ''}`, options.headers, parts.join(''));
      setImmediate(() => request.emit('error', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' })));
    };
    return request;
  };
}

/** `usage` objects as a provider sends them, as RAW JSON text (a number that JSON.stringify cannot write, like 1e999, has to be text). */
export const OPENAI_SHAPES: Readonly<Record<string, string | null>> = {
  plain: '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}',
  gap: '{"prompt_tokens":47,"completion_tokens":7,"total_tokens":207}',
  'gap-1': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":16}',
  below: '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":14}',
  'no-total': '{"prompt_tokens":10,"completion_tokens":5}',
  'only-total': '{"total_tokens":30}',
  zero: '{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}',
  empty: '{}',
  'cached-nested': '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105,"prompt_tokens_details":{"cached_tokens":60}}',
  'cached-top': '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105,"cached_tokens":60}',
  'cached-both': '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105,"prompt_tokens_details":{"cached_tokens":60},"cached_tokens":40}',
  'cached-hit': '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105,"prompt_cache_hit_tokens":70}',
  written: '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":105,"prompt_tokens_details":{"cached_tokens":10,"cache_write_tokens":20}}',
  'cost-num': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":0.0123}',
  'cost-str': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":"0.0123"}',
  'cost-zero': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":0}',
  'cost-neg': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":-0.5}',
  'cost-null': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":null}',
  'cost-inf': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":1e999}',
  'cost-ninf': '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":-1e999}',
  'gap-cost': '{"prompt_tokens":47,"completion_tokens":7,"total_tokens":207,"cost":0.5}',
  'gap-cost-inf': '{"prompt_tokens":47,"completion_tokens":7,"total_tokens":207,"cost":1e999}',
  none: null,
};

/** The usage of an Anthropic-protocol reply (`input_tokens` and the rest). */
export const ANTHROPIC_SHAPES: Readonly<Record<string, string | null>> = {
  'a-plain': '{"input_tokens":10,"output_tokens":5}',
  'a-cache': '{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":3,"cache_creation_input_tokens":2}',
  'a-zero': '{"input_tokens":0,"output_tokens":0}',
  'a-none': null,
};

const withUsage = (head: string, raw: string | null, tail = ''): string => `{${head}${raw === null ? '' : `,"usage":${raw}`}${tail}}`;

/** The reply of an OpenAI-protocol endpoint: one JSON document. */
export const openaiJson = (raw: string | null): string => withUsage('"choices":[{"message":{"content":"ok"}}]', raw, ',"model":"m-resp"');

/** The stream of an OpenAI-protocol endpoint. `twice`: the usage rides on two chunks (Google's compat stream), the second one is the last. */
export function openaiSse(raw: string | null, twice: boolean): string {
  const usage = (model: string) => `data: ${withUsage('"choices":[]', raw, `,"model":"${model}"`)}\n\n`;
  return [
    'data: {"choices":[{"delta":{"content":"ok"}}],"model":"m-first"}\n\n',
    raw !== null && twice ? usage('m-first') : '',
    raw !== null ? usage('m-last') : '',
    'data: [DONE]\n\n',
  ].join('');
}

/** The reply of an Anthropic-protocol endpoint: one JSON document. */
export const anthropicJson = (raw: string | null): string => withUsage('"content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn"', raw);

/** The stream of an Anthropic-protocol endpoint: `message_start` carries the input side, `message_delta` the output. */
export function anthropicSse(raw: string | null): string {
  const u = raw === null ? null : (JSON.parse(raw) as Record<string, number>);
  const start = u === null ? '' : `data: ${JSON.stringify({ type: 'message_start', message: { model: 'm-a', usage: { ...u, output_tokens: undefined } } })}\n\n`;
  const delta = u === null ? '' : `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: u.output_tokens } })}\n\n`;
  return `${start}data: {"type":"content_block_delta","delta":{"text":"ok"}}\n\n${delta}`;
}

/** Installs the responder of the fake network for one case: every OpenAI-protocol or Anthropic-protocol request gets this usage. */
export function answerWith(shape: string | null, form: string): void {
  netState.responder = (parsed: Parsed): FakeResponse | null => {
    const stream = parsed.body?.stream === true;
    if (parsed.url.endsWith('/chat/completions')) return { status: 200, body: stream ? openaiSse(shape, form === 'sse2') : openaiJson(shape) };
    if (parsed.url.endsWith('/v1/messages')) return { status: 200, body: stream ? anthropicSse(shape) : anthropicJson(shape) };
    return null;
  };
}

/** The native Ollama transport (src/api/ollamaNative.ts), reduced to the arguments a caller decides; it fails like a refused connection when the network is down. */
export const fakeOllamaNative = {
  streamOllamaNativeChat: async (opts: Record<string, unknown>) => {
    const len = (v: unknown): number | null => (Array.isArray(v) ? v.length : null);
    usageState.native.push({
      call: 'stream', baseUrl: opts.baseUrl, model: opts.model, numCtx: opts.numCtx, keepAlive: opts.keepAlive, temperature: opts.temperature,
      timeoutMs: opts.timeoutMs, hasOnChunk: typeof opts.onChunk === 'function', hasSignal: opts.signal !== undefined,
      messages: len(opts.messages), rawMessages: len(opts.rawMessages), tools: len(opts.tools),
    });
    if (usageState.failNetwork) throw refused();
    return { text: 'ok', toolCalls: [], promptTokens: 11, completionTokens: 7 };
  },
  getOllamaContextLength: async (model: string, baseUrl: string) => {
    usageState.native.push({ call: 'ctx', model, baseUrl });
    return 8192;
  },
};
