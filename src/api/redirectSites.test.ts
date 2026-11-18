/**
 * Step 3.5c2, the proof table: EVERY place that sends a request to a provider, driven the way the program drives it, against two servers on 127.0.0.1 (different
 * ports are different origins). A answers a redirect to B; B must receive NOTHING, A exactly one request per call, and the sentence the user sees names B and
 * the provider. Within A a 307/308 is followed with the same method, headers and body; a POST 301/302/303 is refused; on the node:http paths every 3xx is refused.
 *
 * What is real: Node's fetch and node:http, chat()'s withRetry, runAgent and agentChat, the planner, the registry (synthetic providers at http://127.0.0.1:<A>),
 * the key store with fake keys (the in-memory keyring of vitest.setup.ts). What is not: the undo history and the cloud progress sync (mocked, as in agentLoop.test.ts).
 * Nothing leaves the machine: the global fetch is wrapped so that a request to any host but 127.0.0.1 is recorded and refused before it is made (no lookup, no
 * connection), and the afterEach fails a test that made one. The servers are closed in `finally`.
 *
 * Every B listens on a port whose digits hold "500" or "429" (runAgent sorts errors by those substrings: the sentence carries B's origin, critic F1), and one
 * redirect goes to a host with the word "function" (agentChat sends an error with "tools" or "function" in it to the text-tool fallback: critic F5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../utils/codeepCloud', async (importOriginal) => ({ ...(await importOriginal<typeof import('../utils/codeepCloud')>()), syncProgress: () => {} }));
// the API log is the real one, watched (review N-1)
vi.mock('../utils/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('../utils/logger')>();
  return { ...original, logApiResponse: vi.fn(original.logApiResponse) };
});
vi.mock('../utils/history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/history')>()),
  startSession: vi.fn(() => 'session-1'),
  endSession: vi.fn(),
  recordWrite: vi.fn(() => null),
  recordEdit: vi.fn(() => null),
  recordDelete: vi.fn(() => null),
  recordMkdir: vi.fn(() => null),
  recordCommand: vi.fn(() => null),
}));

import { chat, validateApiKey } from './index';
import { RedirectRefusedError } from './apiError';
import { _clearOllamaContextCache, getOllamaContextLength } from './ollamaNative';
import { snapshotRequestTarget } from './requestTarget';
import { runAgent } from '../utils/agent';
import { planTasks } from '../utils/taskPlanner';
import { callMinimaxApi, callZaiMcp, callZaiVisionApi } from '../utils/mcpIntegration';
import * as configIndex from '../config/index';
import { clearApiKey, config, fetchOllamaModels, resolveBaseUrl, setApiKey } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { ollamaHealthCheck } from '../renderer/commands/modelListRequest';
import { logApiResponse, logger } from '../utils/logger';

vi.setConfig({ testTimeout: 20_000 });

const FAKE_KEY = 'sk-fake-redirect-proof-0001';
/** Ports for B whose digits hold "500" or "429". */
const SUBSTRING_PORTS = [50013, 50023, 42913, 50043, 42923, 50063, 42933, 50083, 42943, 50093, 42953, 50073];

interface Seen { method: string; url: string; authorization: unknown; apiKey: unknown; body: string }
interface Answer { status: number; headers?: Record<string, string>; body?: string }
type Script = (seen: Seen) => Answer | null;

interface Pair { a: string; b: string; aPort: number; bPort: number; atA: Seen[]; atB: Seen[]; script: { a: Script | null } }

const OPENAI_OK = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
const ANTHROPIC_OK = JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' });
const RESPONSES_OK = JSON.stringify({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] });

/** What A answers when the test's script says nothing: a plain success for every route. */
function defaultAnswer(seen: Seen): Answer {
  const path = seen.url.split('?')[0];
  if (path.endsWith('/chat/completions')) return { status: 200, body: OPENAI_OK };
  if (path.endsWith('/v1/messages')) return { status: 200, body: ANTHROPIC_OK };
  if (path.endsWith('/responses')) return { status: 200, body: RESPONSES_OK };
  if (path.endsWith('/api/chat')) return { status: 200, body: '{"message":{"role":"assistant","content":"ok"},"done":true,"prompt_eval_count":1,"eval_count":1}\n' };
  if (path.endsWith('/api/show')) return { status: 200, body: '{"model_info":{"x.context_length":4096}}' };
  if (path.endsWith('/api/tags')) return { status: 200, body: '{"models":[{"name":"m-1"}]}' };
  if (path.endsWith('/coding_plan/vlm')) return { status: 200, body: '{"content":[{"text":"ok"}]}' };
  if (path.endsWith('/mcp')) return { status: 200, body: '{"jsonrpc":"2.0","id":"1","result":{"content":[{"text":"ok"}]}}' };
  return { status: 200, body: '{}' };
}

function recordingServer(seen: Seen[], answer: (s: Seen) => Answer): Server {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const s: Seen = { method: String(req.method), url: String(req.url), authorization: req.headers.authorization, apiKey: req.headers['x-api-key'], body };
      seen.push(s);
      const a = answer(s);
      res.writeHead(a.status, { 'content-type': 'application/json', ...(a.headers ?? {}) });
      res.end(a.body ?? '');
    });
  });
}

const listen = (server: Server, port: number): Promise<void> => new Promise((resolve, reject) => {
  const onError = (e: Error) => { server.removeListener('listening', onListening); reject(e); };
  const onListening = () => { server.removeListener('error', onError); resolve(); };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, '127.0.0.1');
});

/** A and B on 127.0.0.1 for the length of `body`; B on a port with "500" or "429" in it; both closed in `finally`. */
async function withPair(body: (p: Pair) => Promise<void>): Promise<void> {
  const atA: Seen[] = [];
  const atB: Seen[] = [];
  const script: { a: Script | null } = { a: null };
  const a = recordingServer(atA, (s) => script.a?.(s) ?? defaultAnswer(s));
  const b = recordingServer(atB, () => ({ status: 200, body: '{}' }));
  try {
    await listen(a, 0);
    let bPort = 0;
    for (const port of SUBSTRING_PORTS) {
      try { await listen(b, port); bPort = port; break; } catch { /* taken: the next one */ }
    }
    expect(String(bPort)).toMatch(/500|429/);
    const aPort = (a.address() as { port: number }).port;
    await body({ a: `http://127.0.0.1:${aPort}`, b: `http://127.0.0.1:${bPort}`, aPort, bPort, atA, atB, script });
  } finally {
    for (const s of [a, b]) { s.closeAllConnections(); s.close(); }
  }
}

/** A redirect of every request whose path ends with `suffix`. */
const redirect = (suffix: string, status: number, location: string): Script => (s) => (s.url.split('?')[0].endsWith(suffix) ? { status, headers: { location } } : null);

// ---------------------------------------------------------------- the registry, the config, the network guard

const text = (id: string, name: string, kind: string, protocols: unknown[], models: unknown = { list: [], endpoint: null }): string =>
  JSON.stringify({ schemaVersion: 1, providers: [{ id, name, kind, protocols, models }] });

function install(a: string): void {
  const source = sourceFromTexts({
    'loop-chat': text('loop-chat', 'Loop Chat', 'generic', [{ protocol: 'openai-chat', baseUrl: `${a}/v1`, auth: 'bearer' }]),
    'loop-anth': text('loop-anth', 'Loop Anthropic', 'generic', [{ protocol: 'anthropic', baseUrl: a, auth: 'x-api-key' }]),
    'loop-duo': text('loop-duo', 'Loop Duo', 'generic', [
      { protocol: 'openai-chat', baseUrl: `${a}/v1`, auth: 'bearer' }, { protocol: 'anthropic', baseUrl: a, auth: 'x-api-key' },
    ]),
    'loop-resp': text('loop-resp', 'Loop Responses', 'generic', [
      { protocol: 'openai-chat', baseUrl: `${a}/v1`, auth: 'bearer' }, { protocol: 'openai-responses', baseUrl: `${a}/v1`, auth: 'bearer' },
    ]),
    'loop-text': text('loop-text', 'Loop Text', 'generic', [{ protocol: 'openai-chat', baseUrl: `${a}/v1`, auth: 'bearer', nativeTools: false }]),
    'loop-ollama': text('loop-ollama', 'Loop Ollama', 'ollama', [{ protocol: 'openai-chat', baseUrl: `${a}/v1` }]),
    'loop-signed': text('loop-signed', 'Loop Signed Ollama', 'ollama', [{ protocol: 'openai-chat', baseUrl: `${a}/v1`, auth: 'bearer' }]),
  });
  expect(source.problems).toEqual([]);
  setProviderSource(source);
}

const SETTINGS = ['provider', 'protocol', 'model', 'ollamaNativeApi', 'ollamaNumCtx', 'openaiWireApi', 'agentMaxIterations', 'temperature'] as const;
const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void; delete?(key: string): void };
let saved: Array<readonly [string, unknown]> = [];
let root = '';
const offMachine: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  saved = SETTINGS.map((key) => [key, store.get(key)] as const);
  root = mkdtempSync(join(tmpdir(), 'codeep-redirect-sites-'));
  offMachine.length = 0;
  _clearOllamaContextCache();
  // the network guard: only 127.0.0.1 is reached, through Node's real fetch
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
    const url = String(input);
    let host = '';
    try { host = new URL(url).hostname; } catch { /* not a URL: refused below */ }
    if (host !== '127.0.0.1') {
      offMachine.push(url);
      return Promise.reject(new TypeError(`fetch failed: this test reaches 127.0.0.1 only, not ${url}`));
    }
    return realFetch(url, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const [key, value] of saved) {
    if (value === undefined) store.delete?.(key); else store.set(key, value);
  }
  for (const id of ['loop-chat', 'loop-anth', 'loop-duo', 'loop-resp', 'loop-text', 'loop-ollama', 'loop-signed']) await clearApiKey(id).catch(() => false);
  resetProviderSource();
  rmSync(root, { recursive: true, force: true });
  expect(offMachine, 'a request to a host other than 127.0.0.1').toEqual([]);
});

/** Makes `id` the active provider on `protocol` with a fake key for the origin of its address. */
async function use(id: string, protocol: 'openai' | 'anthropic' = 'openai', key = true): Promise<void> {
  config.set('provider', id);
  config.set('protocol', protocol);
  config.set('model', 'm-1');
  const base = resolveBaseUrl(id, protocol);
  expect(base, id).not.toBeNull();
  if (key) await setApiKey(FAKE_KEY, id, new URL(String(base)).origin);
}

const way = (id: string, which = ''): string => ` If the provider moved, change its address with: codeep provider set-url ${id}${which} "<address>"`;
const foreignSentence = (name: string, status: number, to: string, from: string, id: string | null, which = ''): string =>
  `${name} answered HTTP ${status} with a redirect to ${to}; Codeep follows a redirect only within the provider's address (${from}), so nothing was sent there.${id === null ? '' : way(id, which)}`;
const methodSentence = (name: string, status: number, id: string): string =>
  `${name} answered HTTP ${status} to a POST; Codeep does not turn a request into another method, so it was not followed.${way(id)}`;
const nodeSentence = (name: string, status: number, to: string, id: string): string =>
  `${name} answered HTTP ${status} (a redirect to ${to}); Codeep does not follow redirects on this path.${way(id)}`;

const refusal = async (promise: Promise<unknown>): Promise<RedirectRefusedError> => {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(RedirectRefusedError);
  return error as RedirectRefusedError;
};

const ctx = () => ({ root, name: 'p', type: 'node', structure: '', keyFiles: [], fileCount: 0, summary: '' }) as never;
/** One run of the agent, stopped after a few seconds whatever happens (a mutant that retries waits 5 s and 10 s: it then ends as stopped, not with the sentence). */
const agentRun = () => runAgent('say ok', ctx(), { autoVerify: false, maxIterations: 3, abortSignal: AbortSignal.timeout(6_000) });

// ---------------------------------------------------------------- R1, R4: chat() over fetch

describe('R1 chat() on Chat Completions and R4 chat() on Anthropic Messages (real withRetry)', () => {
  for (const status of [302, 307, 308]) {
    it(`R1 a ${status} to B: B receives nothing, A exactly one request, the sentence names B and the provider`, async () => {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-chat');
        p.script.a = redirect('/chat/completions', status, `${p.b}/steal`);
        const error = await refusal(chat('the secret prompt'));
        expect(error.message).toBe(foreignSentence('Loop Chat', status, p.b, p.a, 'loop-chat'));
        expect(error.status).toBe(status);
        expect(p.atA).toHaveLength(1);
        expect(p.atB).toEqual([]);
      });
    });

    it(`R4 a ${status} to B: the same on the Anthropic protocol`, async () => {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-anth', 'anthropic');
        p.script.a = redirect('/v1/messages', status, `${p.b}/steal`);
        const error = await refusal(chat('the secret prompt'));
        expect(error.message).toBe(foreignSentence('Loop Anthropic', status, p.b, p.a, 'loop-anth'));
        expect(p.atA).toHaveLength(1);
        expect(p.atB).toEqual([]);
      });
    });
  }

  it('R1/R4 a 307 and a 308 within A are followed with the same method, key and body (3.14.0 followed them too)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      p.script.a = (s) => (s.url === '/v1/chat/completions' ? { status: 307, headers: { location: '/v1/moved/chat/completions' } } : null);
      expect(await chat('the secret prompt')).toBe('ok');
      expect(p.atA.map((s) => [s.method, s.url, s.authorization])).toEqual([
        ['POST', '/v1/chat/completions', `Bearer ${FAKE_KEY}`], ['POST', '/v1/moved/chat/completions', `Bearer ${FAKE_KEY}`],
      ]);
      expect(p.atA[1].body).toBe(p.atA[0].body);
      expect(p.atA[0].body).toContain('the secret prompt');
      await use('loop-anth', 'anthropic');
      p.atA.length = 0;
      p.script.a = (s) => (s.url === '/v1/messages' ? { status: 308, headers: { location: `${p.a}/moved/v1/messages` } } : null);
      expect(await chat('the secret prompt')).toBe('ok');
      expect(p.atA.map((s) => [s.url, s.apiKey])).toEqual([['/v1/messages', FAKE_KEY], ['/moved/v1/messages', FAKE_KEY]]);
      expect(p.atA[1].body).toBe(p.atA[0].body);
      expect(p.atB).toEqual([]);
    });
  });

  for (const status of [301, 302, 303]) {
    it(`R1 a POST that gets ${status} within A is refused (3.14.0 turned it into a GET without the prompt); one request`, async () => {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-chat');
        p.script.a = redirect('/chat/completions', status, '/v1/elsewhere');
        const error = await refusal(chat('the secret prompt'));
        expect(error.message).toBe(methodSentence('Loop Chat', status, 'loop-chat'));
        expect(p.atA).toHaveLength(1);
      });
    });
  }

  it('R1 http to https of the same host is another origin: refused, and the command changes the address to https (owner Q2b)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      p.script.a = redirect('/chat/completions', 308, `https://127.0.0.1:${p.aPort}/v1/chat/completions`);
      const error = await refusal(chat('the secret prompt'));
      expect(error.message).toBe(
        `Loop Chat answered HTTP 308 with a redirect to https://127.0.0.1:${p.aPort}; Codeep follows a redirect only within the provider's address (${p.a}), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url loop-chat https://127.0.0.1:${p.aPort}/v1`);
      expect(p.atA).toHaveLength(1);
    });
  });

  it('review C-1: a blob: Location or one with a user name, of A itself, is refused after ONE request (3.14.0 and the writer\'s helper retried it 3 times)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      for (const location of [`blob:${p.a}/1234`, `http://user:pw@127.0.0.1:${p.aPort}/v1/moved`]) {
        p.script.a = redirect('/chat/completions', 307, location);
        const error = await refusal(chat('the secret prompt'));
        expect(error.message).toBe('Loop Chat answered HTTP 307 without a usable Location.');
      }
      expect(p.atA).toHaveLength(2);
      expect(p.atB).toEqual([]);
    });
  });

  it('review N-1: a refusal is written to the API log even when its sentence names a host called "aborted"', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      vi.mocked(logApiResponse).mockClear();
      const aborted = `http://aborted.localhost:${p.bPort}`;
      p.script.a = redirect('/chat/completions', 302, `${aborted}/x`);
      const error = await refusal(chat('hi'));
      expect(error.message).toBe(foreignSentence('Loop Chat', 302, aborted, p.a, 'loop-chat'));
      expect(vi.mocked(logApiResponse)).toHaveBeenCalledWith('loop-chat', false, undefined, error.message);
      expect(p.atA).toHaveLength(1);
      expect(p.atB).toEqual([]);
    });
  });

  it('a provider with two entries is told which one to change (--protocol of the entry that sent the request)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-duo', 'anthropic');
      p.script.a = redirect('/v1/messages', 302, `${p.b}/x`);
      const error = await refusal(chat('hi'));
      expect(error.message).toBe(foreignSentence('Loop Duo', 302, p.b, p.a, 'loop-duo', ' --protocol anthropic'));
      expect(p.atA).toHaveLength(1);
    });
  });
});

// ---------------------------------------------------------------- the learned-400 retry of R1, R4 and R6

describe('the ONE retry after a 400 that names a sampling parameter goes through the helper too (R1, R4, R6)', () => {
  const unsupported = JSON.stringify({ error: { message: "Unsupported parameter: 'temperature' is not supported with this model." } });
  /** The first request of a run is refused with that 400, the retry gets a redirect to B. */
  const thenRedirect = (suffix: string, b: string): Script => {
    let n = 0;
    return (s) => {
      if (!s.url.endsWith(suffix)) return null;
      n++;
      return n === 1 ? { status: 400, body: unsupported } : { status: 307, headers: { location: `${b}/steal` } };
    };
  };
  it('R1: the retry without the temperature gets a 307 to B: refused, B receives nothing, two requests in all', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      config.set('temperature', 0.5);
      p.script.a = thenRedirect('/chat/completions', p.b);
      const error = await refusal(chat('the secret prompt'));
      expect(error.message).toBe(foreignSentence('Loop Chat', 307, p.b, p.a, 'loop-chat'));
      expect(p.atA).toHaveLength(2);
      expect(p.atA[0].body).toContain('"temperature"');
      expect(p.atA[1].body).not.toContain('"temperature"');
      expect(p.atB).toEqual([]);
    });
  });
  it('R4: the same on Anthropic Messages', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-anth', 'anthropic');
      config.set('temperature', 0.5);
      p.script.a = thenRedirect('/v1/messages', p.b);
      const error = await refusal(chat('the secret prompt'));
      expect(error.message).toBe(foreignSentence('Loop Anthropic', 307, p.b, p.a, 'loop-anth'));
      expect(p.atA).toHaveLength(2);
      expect(p.atB).toEqual([]);
    });
  });
  it('R6: the agent turn\'s retry: the run ends with the sentence, two requests in all', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      config.set('temperature', 0.5);
      p.script.a = thenRedirect('/chat/completions', p.b);
      const result = await agentRun();
      expect(result.error).toBe(foreignSentence('Loop Chat', 307, p.b, p.a, 'loop-chat'));
      expect(p.atA).toHaveLength(2);
      expect(p.atB).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------- R2, R3, R7: Ollama

describe('R2 chat() for kind ollama over node:http, R3 /api/show and /api/chat of the native API, R7 the agent turn on it', () => {
  for (const status of [302, 307, 308]) {
    it(`R2 a ${status}: node:http follows none; a RedirectRefusedError naming B, one request (3.14.0 took it for an answer)`, async () => {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-ollama', 'openai', false);
        p.script.a = redirect('/chat/completions', status, `${p.b}/steal`);
        const error = await refusal(chat('the secret prompt'));
        expect(error.message).toBe(nodeSentence('Loop Ollama', status, p.b, 'loop-ollama'));
        expect(p.atA).toHaveLength(1);
        expect(p.atB).toEqual([]);
      });
    });
  }

  it('R2 every 3xx is refused there, also a 307 within A; a 304 without a Location gets the sentence without one', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-ollama', 'openai', false);
      p.script.a = redirect('/chat/completions', 307, '/v1/moved/chat/completions');
      const within = await refusal(chat('hi'));
      expect(within.message).toBe(nodeSentence('Loop Ollama', 307, p.a, 'loop-ollama'));
      p.script.a = (s) => (s.url.endsWith('/chat/completions') ? { status: 304 } : null);
      const notModified = await refusal(chat('hi'));
      expect(notModified.message).toBe('Loop Ollama answered HTTP 304 without a usable Location.');
      expect(p.atA.map((s) => s.url)).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
    });
  });

  it('R2 and R3 /api/chat: the edges of the range, 300 and 399, are refused too, never taken for an answer (review N-9, V31, V33)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-ollama', 'openai', false);
      for (const status of [300, 399]) {
        p.script.a = redirect('/chat/completions', status, `${p.b}/steal`);
        expect((await refusal(chat('hi'))).message).toBe(nodeSentence('Loop Ollama', status, p.b, 'loop-ollama'));
      }
      config.set('ollamaNativeApi', true);
      config.set('ollamaNumCtx', 4096);
      for (const status of [300, 399]) {
        p.script.a = redirect('/api/chat', status, `${p.b}/steal`);
        expect((await refusal(chat('hi'))).message).toBe(nodeSentence('Loop Ollama', status, p.b, 'loop-ollama'));
      }
      expect(p.atA.map((s) => s.url)).toEqual(['/v1/chat/completions', '/v1/chat/completions', '/api/chat', '/api/chat']);
      expect(p.atB).toEqual([]);
    });
  });

  it('R3 /api/show: a redirect to B is "unknown" (null, kept), B receives nothing; a 307 within A is followed', async () => {
    await withPair(async (p) => {
      p.script.a = redirect('/api/show', 302, `${p.b}/steal`);
      const headers = { Authorization: `Bearer ${FAKE_KEY}` };
      expect(await getOllamaContextLength('m-1', p.a, headers)).toBeNull();
      expect(await getOllamaContextLength('m-1', p.a, headers)).toBeNull();
      expect(p.atA).toHaveLength(1);
      expect(p.atB).toEqual([]);
      p.script.a = (s) => (s.url === '/api/show' ? { status: 307, headers: { location: '/moved/api/show' } } : null);
      expect(await getOllamaContextLength('m-2', p.a, headers)).toBe(4096);
      expect(p.atA.slice(1).map((s) => [s.url, s.authorization, s.body])).toEqual([
        ['/api/show', `Bearer ${FAKE_KEY}`, '{"name":"m-2"}'], ['/moved/api/show', `Bearer ${FAKE_KEY}`, '{"name":"m-2"}'],
      ]);
    });
  });

  it('R3 /api/chat through chat() (ollamaNativeApi): a 302 to B is a RedirectRefusedError, one request, B receives nothing', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-ollama', 'openai', false);
      config.set('ollamaNativeApi', true);
      config.set('ollamaNumCtx', 4096);
      p.script.a = redirect('/api/chat', 302, `${p.b}/steal`);
      const error = await refusal(chat('the secret prompt'));
      expect(error.message).toBe(nodeSentence('Loop Ollama', 302, p.b, 'loop-ollama'));
      expect(p.atA.map((s) => s.url)).toEqual(['/api/chat']);
      expect(p.atB).toEqual([]);
    });
  });

  it('R7 the agent turn on /api/chat: the run ends with the sentence after ONE request (the bare Error of 3.14.0 was retried)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-ollama', 'openai', false);
      config.set('ollamaNativeApi', true);
      config.set('ollamaNumCtx', 4096);
      p.script.a = redirect('/api/chat', 307, `${p.b}/steal`);
      const result = await agentRun();
      expect(result.success).toBe(false);
      expect(result.error).toBe(nodeSentence('Loop Ollama', 307, p.b, 'loop-ollama'));
      expect(p.atA.map((s) => s.url)).toEqual(['/api/chat']);
      expect(p.atB).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------- R6, R8, R9: the agent

describe('R6 the native agent turn, R8 the Responses turn, R9 the text-tool turn (real runAgent and agentChat)', () => {
  for (const status of [302, 307, 308]) {
    it(`R6 a ${status} to B: the run ends with the sentence after ONE request (not 3 per iteration, not 30)`, async () => {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-chat');
        p.script.a = redirect('/chat/completions', status, `${p.b}/steal`);
        const result = await agentRun();
        expect(result.success).toBe(false);
        expect(result.error).toBe(foreignSentence('Loop Chat', status, p.b, p.a, 'loop-chat'));
        expect(p.atA).toHaveLength(1);
        expect(p.atB).toEqual([]);
      });
    });
  }

  it('R6 on Anthropic Messages: the same', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-anth', 'anthropic');
      p.script.a = redirect('/v1/messages', 302, `${p.b}/steal`);
      const result = await agentRun();
      expect(result.error).toBe(foreignSentence('Loop Anthropic', 302, p.b, p.a, 'loop-anth'));
      expect(p.atA).toHaveLength(1);
      expect(p.atB).toEqual([]);
    });
  });

  it('R6 a redirect to a host named "function": never the text-tool fallback (no second request)', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      const fn = `http://function.localhost:${p.bPort}`;
      p.script.a = redirect('/chat/completions', 302, `${fn}/tools`);
      const result = await agentRun();
      expect(result.error).toBe(foreignSentence('Loop Chat', 302, fn, p.a, 'loop-chat'));
      expect(result.error).toContain('function');
      expect(p.atA).toHaveLength(1);
      expect(p.atB).toEqual([]);
    });
  });

  it('review C-1: a blob: Location, or one with a user name whose path holds "function", ends the run after ONE request; never the text-tool fallback', async () => {
    for (const shape of ['blob', 'userinfo'] as const) {
      await withPair(async (p) => {
        install(p.a);
        await use('loop-chat');
        const location = shape === 'blob' ? `blob:${p.a}/1234` : `http://user:pw@127.0.0.1:${p.aPort}/v1/function`;
        p.script.a = redirect('/chat/completions', 307, location);
        const result = await agentRun();
        expect(result.success).toBe(false);
        expect(result.error, shape).toBe('Loop Chat answered HTTP 307 without a usable Location.');
        expect(p.atA, shape).toHaveLength(1);
        expect(p.atB).toEqual([]);
      });
    }
  });

  it('R6 a 307 within A is followed with the same method, key and body, and the run goes on', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      p.script.a = (s) => (s.url === '/v1/chat/completions' ? { status: 307, headers: { location: '/v1/moved/chat/completions' } } : null);
      const result = await agentRun();
      expect(result.error).toBeUndefined();
      expect(p.atA.slice(0, 2).map((s) => [s.method, s.url, s.authorization])).toEqual([
        ['POST', '/v1/chat/completions', `Bearer ${FAKE_KEY}`], ['POST', '/v1/moved/chat/completions', `Bearer ${FAKE_KEY}`],
      ]);
      expect(p.atA[1].body).toBe(p.atA[0].body);
    });
  });

  it('R8 the Responses turn: a 302 to B ends the run with the sentence naming the Responses entry', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-resp');
      config.set('openaiWireApi', 'responses');
      p.script.a = redirect('/responses', 302, `${p.b}/steal`);
      const result = await agentRun();
      expect(result.error).toBe(foreignSentence('Loop Responses', 302, p.b, p.a, 'loop-resp', ' --protocol openai-responses'));
      expect(p.atA.map((s) => s.url)).toEqual(['/v1/responses']);
      expect(p.atB).toEqual([]);
    });
  });

  it('R9 the text-tool turn (an entry without native tools): a 302 to B ends the run, one request', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-text');
      p.script.a = redirect('/chat/completions', 302, `${p.b}/steal`);
      const result = await agentRun();
      expect(result.error).toBe(foreignSentence('Loop Text', 302, p.b, p.a, 'loop-text'));
      expect(p.atA).toHaveLength(1);
      expect(p.atA[0].body).not.toContain('"tools"');
      expect(p.atB).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------- R5, R10, R11, R13

describe('R5 the key check, R10 the planner, R11 the start-up offer, R13 the hosted tools', () => {
  it('R5 validateApiKey: a redirect to B is a failed check with the sentence; the candidate key goes nowhere else', async () => {
    await withPair(async (p) => {
      install(p.a);
      p.script.a = redirect('/chat/completions', 307, `${p.b}/steal`);
      const checked = await validateApiKey('sk-candidate-0002', 'loop-chat');
      expect(checked).toEqual({ valid: false, error: foreignSentence('Loop Chat', 307, p.b, p.a, 'loop-chat') });
      expect(p.atA.map((s) => s.authorization)).toEqual(['Bearer sk-candidate-0002']);
      expect(p.atB).toEqual([]);
    });
  });

  it('R10 planTasks with the run\'s target: the single-task plan, one line in the log, one request, B receives nothing', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-chat');
      const warn = vi.spyOn(logger, 'warn');
      p.script.a = redirect('/chat/completions', 302, `${p.b}/steal`);
      const target = snapshotRequestTarget('loop-chat', 'openai', String(resolveBaseUrl('loop-chat', 'openai')));
      const plan = await planTasks('build a website with three pages', { name: 'p', type: 'node', structure: '' }, { target, model: 'm-1' });
      expect(plan.tasks.map((t) => t.description)).toEqual(['build a website with three pages']);
      expect(warn).toHaveBeenCalledWith(`Task planner: ${foreignSentence('Loop Chat', 302, p.b, p.a, 'loop-chat')}`);
      expect(p.atA).toHaveLength(1);
      expect(p.atB).toEqual([]);
    });
  });

  it('R11 fetchOllamaModels (the start-up offer, unsigned): a redirect to B is "no Ollama" (null); a 307 within A is followed', async () => {
    await withPair(async (p) => {
      p.script.a = redirect('/api/tags', 302, `${p.b}/steal`);
      expect(await fetchOllamaModels(p.a)).toBeNull();
      expect(p.atA.map((s) => [s.method, s.url, s.authorization])).toEqual([['GET', '/api/tags', undefined]]);
      expect(p.atB).toEqual([]);
      p.script.a = (s) => (s.url === '/api/tags' ? { status: 307, headers: { location: '/moved/api/tags' } } : null);
      expect(await fetchOllamaModels(p.a)).toEqual([{ id: 'm-1', name: 'm-1', description: 'local model' }]);
    });
  });

  it('R13 the hosted tools (Z.AI vision, MiniMax, Z.AI MCP): a redirect to B rejects naming the service, no way out; a 307 within A keeps the body', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.url.startsWith('/steal') ? null : { status: 302, headers: { location: `${p.b}/steal` } });
      const vision = await refusal(callZaiVisionApi(`${p.a}/api/paas/v4`, FAKE_KEY, 'describe', 'data:image/png;base64,AAAA'));
      expect(vision.message).toBe(foreignSentence('Z.AI', 302, p.b, p.a, null));
      const minimax = await refusal(callMinimaxApi(p.a, '/v1/coding_plan/vlm', { prompt: 'describe', image_url: 'data:image/png;base64,AAAA' }, FAKE_KEY));
      expect(minimax.message).toBe(foreignSentence('MiniMax', 302, p.b, p.a, null));
      const mcp = await refusal(callZaiMcp(`${p.a}/mcp`, 'webSearchPrime', { search_query: 'q' }, FAKE_KEY));
      expect(mcp.message).toBe(foreignSentence('Z.AI', 302, p.b, p.a, null));
      expect(p.atA).toHaveLength(3);
      expect(p.atB).toEqual([]);
      p.atA.length = 0;
      p.script.a = (s) => (s.url === '/v1/coding_plan/vlm' ? { status: 307, headers: { location: '/v1/coding_plan/vlm2' } } : null);
      p.script.a = ((first) => (s: Seen) => (s.url === '/v1/coding_plan/vlm' ? first(s) : { status: 200, body: '{"content":[{"text":"seen"}]}' }))(p.script.a);
      expect(await callMinimaxApi(p.a, '/v1/coding_plan/vlm', { prompt: 'describe' }, FAKE_KEY)).toBe('seen');
      expect(p.atA.map((s) => [s.url, s.authorization, s.body])).toEqual([
        ['/v1/coding_plan/vlm', `Bearer ${FAKE_KEY}`, '{"prompt":"describe"}'], ['/v1/coding_plan/vlm2', `Bearer ${FAKE_KEY}`, '{"prompt":"describe"}'],
      ]);
    });
  });
});

// ---------------------------------------------------------------- O6: the health check

describe('O6 the health check of the active kind-ollama provider: signed, the selected entry, the key loaded once', () => {
  it('a redirect to B: its sentence ONCE over two checks, B receives nothing, each check signed, the key loaded once', async () => {
    await withPair(async (p) => {
      install(p.a);
      await use('loop-signed');
      const loads = vi.spyOn(configIndex, 'loadApiKey');
      const notices: string[] = [];
      const tick = ollamaHealthCheck((t) => notices.push(t));
      p.script.a = redirect('/api/tags', 302, `${p.b}/steal`);
      await tick('loop-signed');
      await tick('loop-signed');
      expect(notices).toEqual([`\u26a0 ${foreignSentence('Loop Signed Ollama', 302, p.b, p.a, 'loop-signed')}`]);
      expect(p.atA.map((s) => [s.method, s.url, s.authorization])).toEqual([
        ['GET', '/api/tags', `Bearer ${FAKE_KEY}`], ['GET', '/api/tags', `Bearer ${FAKE_KEY}`],
      ]);
      expect(loads).toHaveBeenCalledTimes(1);
      expect(p.atB).toEqual([]);
      // it answers again: said once
      p.script.a = null;
      await tick('loop-signed');
      expect(notices.slice(1)).toEqual(['\u2713 Ollama is back online.']);
    });
  });
});
