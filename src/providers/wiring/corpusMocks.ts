/**
 * What the request corpus fakes (step 3.3a, A0): the network and nothing else.
 *
 * The corpus runs the REAL callers (chat(), agentChat(), the task planner, /thinking) against a fake `fetch`, a fake
 * `node:http`/`node:https` (chat() sends Ollama requests through them) and invented values. This file holds the state
 * the vi.mock factories in corpus.test.ts read, and the fakes themselves. It never mocks src/config/providers.ts,
 * src/providers/** or the registry: a mock of those would make the test check the mock instead of the wiring.
 *
 * Nothing here is a real key: FAKE_KEY is an invented marker, replaced by `<KEY>` in every recorded header.
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

export const FAKE_KEY = 'sk-FAKE-wiring-corpus-0123456789';

export interface RecordedRequest {
  via: 'fetch' | 'http' | 'https';
  method: string;
  url: string;
  /** [name, value] sorted by lower-case name; the key is replaced by <KEY>. */
  headers: [string, string][];
  /** Parsed JSON body, strings longer than 60 characters replaced by <length:hash>, keys sorted. */
  body: unknown;
}

export interface FakeResponse {
  status: number;
  body: string;
}

export interface Parsed {
  url: string;
  body: Record<string, unknown> | null;
}

export const state = {
  requests: [] as RecordedRequest[],
  /** Timeouts (ms, at least 1000) the code under test armed during the case. */
  timers: [] as number[],
  /** What getOpenAITools / getAnthropicTools return: one tiny tool, or none. */
  toolsOn: true,
  /** Per-case decision about the answer; null = the default 200 answer for the URL. */
  responder: null as null | ((parsed: Parsed, n: number) => FakeResponse | null),
};

export function resetState(): void {
  state.requests = [];
  state.timers = [];
  state.toolsOn = true;
  state.responder = null;
}

function hash8(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8);
}

/** The token a long string is recorded as: `<length:hash>`. */
export function tokenOf(text: string): string {
  return `<${text.length}:${hash8(text)}>`;
}

/**
 * A recorded system prompt is a token (`<length:hash>`), which cannot be turned back into text. Step 3.5a N6 changed the NAME in the identity sentence of a plain chat
 * (the table of api/index.ts gave 'Z.AI', the registry says 'Z.AI (ZhipuAI)'), so the token of such a prompt differs from the recorded one by that name and nothing else. To
 * let an allowance PROVE that, the pieces of every long string that holds the identity sentence are kept here, by token: the text before the name, the name, the text after
 * it. An allowance puts the OLD name back, takes the token of that text and requires it to be the recorded one (identityNames.ts). The map is never emptied during a
 * process; it holds one entry per distinct prompt the corpora produce. It is not part of any recorded cell.
 */
export interface IdentityParts { before: string; name: string; after: string }
export const identityParts = new Map<string, IdentityParts>();
const IDENTITY_SENTENCE = / via (.*?)\. If asked which model or provider you are, answer truthfully with these details — do not claim to be a different model\./;

/** Long strings (system prompts, message texts) become <length:hash>; everything else stays readable. Keys are sorted. */
export function canonValue(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.length <= 60) return value;
    const token = tokenOf(value);
    const at = IDENTITY_SENTENCE.exec(value);
    if (at) identityParts.set(token, { before: `${value.slice(0, at.index)} via `, name: at[1], after: value.slice(at.index + ' via '.length + at[1].length) });
    return token;
  }
  if (Array.isArray(value)) return value.map(canonValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = canonValue((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

function maskKey(text: string): string {
  return text.split(FAKE_KEY).join('<KEY>');
}

function headerPairs(headers: unknown): [string, string][] {
  const pairs: [string, string][] = [];
  if (headers instanceof Headers) {
    headers.forEach((value, name) => pairs.push([name, value]));
  } else if (headers && typeof headers === 'object') {
    for (const [name, value] of Object.entries(headers as Record<string, unknown>)) pairs.push([name, String(value)]);
  }
  return pairs
    .map(([name, value]): [string, string] => [name, maskKey(value)])
    .sort((a, b) => (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : a[0].toLowerCase() > b[0].toLowerCase() ? 1 : 0));
}

function parseBody(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const OPENAI_OK = JSON.stringify({ choices: [{ message: { content: 'ok' } }] });
const ANTHROPIC_OK = JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
const RESPONSES_OK = JSON.stringify({
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
});
const OPENAI_SSE = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
const ANTHROPIC_SSE = 'data: {"type":"content_block_delta","delta":{"text":"ok"}}\n\n';
const RESPONSES_SSE = 'data: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n';

function defaultAnswer(parsed: Parsed): FakeResponse {
  const stream = parsed.body?.stream === true;
  if (parsed.url.endsWith('/responses')) return { status: 200, body: stream ? RESPONSES_SSE : RESPONSES_OK };
  if (parsed.url.endsWith('/v1/messages')) return { status: 200, body: stream ? ANTHROPIC_SSE : ANTHROPIC_OK };
  if (parsed.url.endsWith('/chat/completions')) return { status: 200, body: stream ? OPENAI_SSE : OPENAI_OK };
  return { status: 200, body: '{}' };
}

function answer(url: string, rawBody: string): FakeResponse {
  const parsed: Parsed = { url, body: parseBody(rawBody) };
  const n = state.requests.length - 1;
  return state.responder?.(parsed, n) ?? defaultAnswer(parsed);
}

export function record(via: RecordedRequest['via'], method: string, url: string, headers: unknown, rawBody: string): void {
  const parsed = parseBody(rawBody);
  state.requests.push({
    via,
    method,
    url,
    headers: headerPairs(headers),
    body: parsed === null ? rawBody : canonValue(parsed),
  });
}

/** The fetch the code under test gets. Anything that is not a POST with a string body is an error: no case may reach a real host. */
export async function fakeFetch(input: unknown, init?: { method?: string; headers?: unknown; body?: unknown }): Promise<Response> {
  const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
  const rawBody = typeof init?.body === 'string' ? init.body : '';
  record('fetch', init?.method ?? 'GET', url, init?.headers, rawBody);
  const fake = answer(url, rawBody);
  return new Response(fake.body, { status: fake.status, headers: { 'content-type': fake.body.startsWith('data:') ? 'text/event-stream' : 'application/json' } });
}

interface HttpOptions {
  hostname?: string;
  port?: number | string;
  path?: string;
  method?: string;
  headers?: unknown;
  timeout?: number;
}

/** node:http / node:https `request`: chat() uses it for Ollama (undici's pool breaks there). */
export function fakeHttpRequest(scheme: 'http' | 'https') {
  return (options: HttpOptions, onResponse: (res: Readable & { statusCode?: number }) => void) => {
    const request = new EventEmitter() as EventEmitter & { write: (s: unknown) => void; end: () => void; destroy: () => void };
    const parts: string[] = [];
    request.write = (chunk: unknown) => { parts.push(String(chunk)); };
    request.destroy = () => {};
    request.end = () => {
      const url = `${scheme}://${options.hostname}:${options.port}${options.path ?? ''}`;
      if (typeof options.timeout === 'number' && options.timeout >= 1000) state.timers.push(options.timeout);
      const rawBody = parts.join('');
      record(scheme, options.method ?? 'GET', url, options.headers, rawBody);
      const fake = answer(url, rawBody);
      const res = Readable.from([Buffer.from(fake.body)]) as Readable & { statusCode?: number };
      res.statusCode = fake.status;
      onResponse(res);
    };
    return request;
  };
}
