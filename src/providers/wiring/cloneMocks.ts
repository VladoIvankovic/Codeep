/**
 * What the clone proof (clone.ts, step 3.5a) fakes: the network, and nothing else that corpusMocks.ts / usageMocks.ts do not fake already.
 *
 * It differs from corpusMocks.ts in ONE way that matters here: the body of a request is kept as the RAW TEXT the caller sent, byte for byte. corpusMocks.ts
 * parses it and replaces every string longer than 60 characters by a hash, which would hide the system prompt (the one place a provider's name may
 * legitimately appear) and any other text a name could leak into.
 *
 * The header pairs are kept as the caller gave them (name case included, a name twice stays twice), the invented key is replaced by `<KEY>` and the pairs
 * are put in the order of their lower-case names. A refused connection is `usageState.failNetwork` (usageMocks.ts), the same switch the Ollama transport
 * fake reads.
 */
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { FAKE_KEY } from './corpusMocks';
import type { FakeResponse } from './corpusMocks';
import { usageState } from './usageState';

export interface RawRequest {
  via: 'fetch' | 'http' | 'https';
  method: string;
  url: string;
  /** [name, value] as sent, the key replaced by <KEY>, sorted by lower-case name (a stable sort: a name sent twice keeps its order). */
  headers: [string, string][];
  /** The body text exactly as the caller sent it ('' when there was none). */
  body: string;
}

export interface Asked {
  url: string;
  body: Record<string, unknown> | null;
  stream: boolean;
}

export const net = {
  requests: [] as RawRequest[],
  /** Request timeouts (ms, at least 1000) the code under test armed. */
  timers: [] as number[],
  /** Per-case decision about the answer; null = the default 200 answer for the URL. `n` is the index of the request within the case. */
  responder: null as null | ((asked: Asked, n: number) => FakeResponse | null),
};

export function resetNet(): void {
  net.requests = [];
  net.timers = [];
  net.responder = null;
}

const OPENAI_OK = JSON.stringify({ choices: [{ message: { content: 'ok' } }] });
const ANTHROPIC_OK = JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
const RESPONSES_OK = JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] });
const OPENAI_SSE = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
const ANTHROPIC_SSE = 'data: {"type":"content_block_delta","delta":{"text":"ok"}}\n\n';
const RESPONSES_MESSAGE = '{"id":"msg_1","type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"ok"}]}';
/** A Responses stream that ends with a text answer (an empty one makes runAgent ask again). */
const RESPONSES_SSE = [
  'data: {"type":"response.output_item.added","output_index":0,"item":{"id":"msg_1","type":"message","status":"in_progress","role":"assistant","content":[]}}\n\n',
  'data: {"type":"response.output_text.delta","item_id":"msg_1","output_index":0,"content_index":0,"delta":"ok"}\n\n',
  `data: {"type":"response.output_item.done","output_index":0,"item":${RESPONSES_MESSAGE}}\n\n`,
  `data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[${RESPONSES_MESSAGE}]}}\n\n`,
].join('');

function parsed(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function defaultAnswer(asked: Asked): FakeResponse {
  if (asked.url.endsWith('/responses')) return { status: 200, body: asked.stream ? RESPONSES_SSE : RESPONSES_OK };
  if (asked.url.endsWith('/v1/messages')) return { status: 200, body: asked.stream ? ANTHROPIC_SSE : ANTHROPIC_OK };
  if (asked.url.endsWith('/chat/completions')) return { status: 200, body: asked.stream ? OPENAI_SSE : OPENAI_OK };
  return { status: 200, body: '{}' };
}

const maskKey = (text: string): string => text.split(FAKE_KEY).join('<KEY>');

function pairsOf(headers: unknown): [string, string][] {
  const pairs: [string, string][] = [];
  if (headers instanceof Headers) headers.forEach((value, name) => pairs.push([name, value]));
  else if (headers && typeof headers === 'object') for (const [name, value] of Object.entries(headers as Record<string, unknown>)) pairs.push([name, String(value)]);
  return pairs
    .map(([name, value]): [string, string] => [name, maskKey(value)])
    .map((pair, index) => ({ pair, index }))
    .sort((a, b) => {
      const x = a.pair[0].toLowerCase();
      const y = b.pair[0].toLowerCase();
      return x < y ? -1 : x > y ? 1 : a.index - b.index;
    })
    .map((entry) => entry.pair);
}

function noteAndAnswer(via: RawRequest['via'], method: string, url: string, headers: unknown, body: string): FakeResponse {
  net.requests.push({ via, method, url, headers: pairsOf(headers), body });
  const asked: Asked = { url, body: parsed(body), stream: parsed(body)?.stream === true };
  return net.responder?.(asked, net.requests.length - 1) ?? defaultAnswer(asked);
}

/** A refused connection, as undici reports it. */
function refused(): Error {
  const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' });
  return Object.assign(new TypeError('fetch failed'), { cause });
}

/** The fetch the code under test gets. */
export async function cloneFetch(input: unknown, init?: { method?: string; headers?: unknown; body?: unknown }): Promise<Response> {
  const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
  const raw = typeof init?.body === 'string' ? init.body : '';
  const fake = noteAndAnswer('fetch', init?.method ?? 'GET', url, init?.headers, raw);
  if (usageState.failNetwork) throw refused();
  return new Response(fake.body, { status: fake.status, headers: { 'content-type': fake.body.startsWith('data:') ? 'text/event-stream' : 'application/json' } });
}

interface HttpOptions { hostname?: string; port?: number | string; path?: string; method?: string; headers?: unknown; timeout?: number }

/** node:http / node:https `request` (plain chat sends Ollama requests through them). */
export function cloneHttpRequest(scheme: 'http' | 'https') {
  return (options: HttpOptions, onResponse: (res: Readable & { statusCode?: number }) => void) => {
    const request = new EventEmitter() as EventEmitter & { write: (s: unknown) => void; end: () => void; destroy: () => void };
    const parts: string[] = [];
    request.write = (chunk: unknown) => { parts.push(String(chunk)); };
    request.destroy = () => {};
    request.end = () => {
      const url = `${scheme}://${options.hostname}:${options.port}${options.path ?? ''}`;
      if (typeof options.timeout === 'number' && options.timeout >= 1000) net.timers.push(options.timeout);
      const fake = noteAndAnswer(scheme, options.method ?? 'GET', url, options.headers, parts.join(''));
      if (usageState.failNetwork) {
        setImmediate(() => request.emit('error', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' })));
        return;
      }
      const res = Readable.from([Buffer.from(fake.body)]) as Readable & { statusCode?: number };
      res.statusCode = fake.status;
      onResponse(res);
    };
    return request;
  };
}
