import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import {
  parseOllamaChatLine,
  foldOllamaDelta,
  splitOllamaLines,
  initialOllamaAccumulator,
  extractContextLength,
  extractOllamaToolCalls,
  streamOllamaNativeChat,
  getOllamaContextLength,
  _clearOllamaContextCache,
} from './ollamaNative';

describe('parseOllamaChatLine', () => {
  it('extracts content from a streaming line', () => {
    const d = parseOllamaChatLine('{"message":{"role":"assistant","content":"Hel"},"done":false}');
    expect(d).toEqual({ content: 'Hel', done: false });
  });

  it('reads usage + done from the terminating line', () => {
    const d = parseOllamaChatLine('{"message":{"content":""},"done":true,"prompt_eval_count":42,"eval_count":7}');
    expect(d).toEqual({ content: '', done: true, promptTokens: 42, completionTokens: 7 });
  });

  it('returns null for blank lines', () => {
    expect(parseOllamaChatLine('')).toBeNull();
    expect(parseOllamaChatLine('   ')).toBeNull();
  });

  it('returns null (never throws) for non-JSON keepalive', () => {
    expect(parseOllamaChatLine('not json')).toBeNull();
  });

  it('tolerates a missing message field', () => {
    expect(parseOllamaChatLine('{"done":false}')).toEqual({ content: '', done: false });
  });
});

describe('foldOllamaDelta', () => {
  it('concatenates content across deltas and carries usage', () => {
    let acc = initialOllamaAccumulator();
    acc = foldOllamaDelta(acc, parseOllamaChatLine('{"message":{"content":"Hel"},"done":false}'));
    acc = foldOllamaDelta(acc, parseOllamaChatLine('{"message":{"content":"lo"},"done":false}'));
    acc = foldOllamaDelta(acc, parseOllamaChatLine('{"message":{"content":""},"done":true,"prompt_eval_count":10,"eval_count":3}'));
    expect(acc.text).toBe('Hello');
    expect(acc.done).toBe(true);
    expect(acc.promptTokens).toBe(10);
    expect(acc.completionTokens).toBe(3);
  });

  it('ignores null deltas (blank/keepalive lines)', () => {
    let acc = initialOllamaAccumulator();
    acc = foldOllamaDelta(acc, parseOllamaChatLine('{"message":{"content":"a"},"done":false}'));
    acc = foldOllamaDelta(acc, null);
    expect(acc.text).toBe('a');
  });
});

describe('splitOllamaLines', () => {
  it('splits complete lines and keeps the partial tail as rest', () => {
    const { lines, rest } = splitOllamaLines('{"a":1}\n{"b":2}\n{"c":');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    expect(rest).toBe('{"c":');
  });

  it('returns empty rest when buffer ends on a newline', () => {
    const { lines, rest } = splitOllamaLines('{"a":1}\n');
    expect(lines).toEqual(['{"a":1}']);
    expect(rest).toBe('');
  });

  it('reassembles a line split across chunk boundaries', () => {
    // Simulate two network chunks where a line is cut mid-way.
    let buf = '';
    const seen: string[] = [];
    for (const chunk of ['{"message":{"con', 'tent":"hi"},"done":false}\n']) {
      buf += chunk;
      const { lines, rest } = splitOllamaLines(buf);
      buf = rest;
      for (const l of lines) {
        const d = parseOllamaChatLine(l);
        if (d) seen.push(d.content);
      }
    }
    expect(seen).toEqual(['hi']);
  });
});

describe('extractContextLength', () => {
  it('finds an architecture-prefixed context_length key', () => {
    expect(extractContextLength({ model_info: { 'qwen2.context_length': 32768, 'qwen2.block_count': 28 } })).toBe(32768);
    expect(extractContextLength({ model_info: { 'llama.context_length': 131072 } })).toBe(131072);
  });

  it('finds a bare context_length key', () => {
    expect(extractContextLength({ model_info: { context_length: 8192 } })).toBe(8192);
  });

  it('returns null when absent or malformed', () => {
    expect(extractContextLength({ model_info: { 'llama.block_count': 32 } })).toBeNull();
    expect(extractContextLength({})).toBeNull();
    expect(extractContextLength(null)).toBeNull();
    expect(extractContextLength({ model_info: { 'llama.context_length': 0 } })).toBeNull();
  });
});

describe('extractOllamaToolCalls', () => {
  it('normalizes a native tool call (object arguments)', () => {
    const msg = { tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }] };
    expect(extractOllamaToolCalls(msg)).toEqual([{ name: 'read_file', arguments: { path: 'a.ts' } }]);
  });

  it('parses string-JSON arguments (some Ollama versions stringify)', () => {
    const msg = { tool_calls: [{ function: { name: 'edit_file', arguments: '{"path":"b.ts"}' } }] };
    expect(extractOllamaToolCalls(msg)).toEqual([{ name: 'edit_file', arguments: { path: 'b.ts' } }]);
  });

  it('returns undefined when there are no tool calls', () => {
    expect(extractOllamaToolCalls({ content: 'hi' })).toBeUndefined();
    expect(extractOllamaToolCalls({ tool_calls: [] })).toBeUndefined();
    expect(extractOllamaToolCalls(null)).toBeUndefined();
  });

  it('skips malformed entries (missing name) without throwing', () => {
    const msg = { tool_calls: [{ function: { arguments: {} } }, { function: { name: 'ok', arguments: {} } }] };
    expect(extractOllamaToolCalls(msg)).toEqual([{ name: 'ok', arguments: {} }]);
  });

  it('defaults to empty args when arguments are unparseable', () => {
    const msg = { tool_calls: [{ function: { name: 'run', arguments: 'not json' } }] };
    expect(extractOllamaToolCalls(msg)).toEqual([{ name: 'run', arguments: {} }]);
  });
});

describe('parseOllamaChatLine + fold — tool calls', () => {
  it('surfaces tool calls from a line and folds them into the accumulator', () => {
    const line = '{"message":{"content":"","tool_calls":[{"function":{"name":"list_files","arguments":{"dir":"."}}}]},"done":false}';
    const delta = parseOllamaChatLine(line);
    expect(delta?.toolCalls).toEqual([{ name: 'list_files', arguments: { dir: '.' } }]);
    let acc = initialOllamaAccumulator();
    acc = foldOllamaDelta(acc, delta);
    expect(acc.toolCalls).toEqual([{ name: 'list_files', arguments: { dir: '.' } }]);
  });

  it('accumulator starts with an empty toolCalls array', () => {
    expect(initialOllamaAccumulator().toolCalls).toEqual([]);
  });
});

describe('streamOllamaNativeChat — stopping', () => {
  // A local stand-in for Ollama that sends one line and then never finishes.
  let server: http.Server | undefined;
  let closed: Promise<void>;
  const hangingServer = async () => {
    let onClose!: () => void;
    closed = new Promise(r => { onClose = r; });
    server = http.createServer((req, res) => {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"message":{"content":"Hel"},"done":false}\n');
      res.on('close', onClose);
    });
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  };

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise(r => server ? server.close(r) : r(undefined));
    server = undefined;
  });

  it('rejects with an AbortError and closes the request when the signal fires', async () => {
    const baseUrl = await hangingServer();
    const controller = new AbortController();
    const chunks: string[] = [];
    const started = Date.now();

    const request = streamOllamaNativeChat({
      baseUrl, model: 'm', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000,
      signal: controller.signal,
      onChunk: (t) => { chunks.push(t); if (chunks.length === 1) controller.abort(); },
    });

    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(chunks).toEqual(['Hel']);
    await closed; // the server saw the connection go away
  });

  it('does not send a request when already stopped', async () => {
    const baseUrl = await hangingServer();
    let requests = 0;
    server!.on('request', () => { requests++; });
    const controller = new AbortController();
    controller.abort();

    await expect(streamOllamaNativeChat({
      baseUrl, model: 'm', messages: [], signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise(r => setTimeout(r, 50));
    expect(requests).toBe(0);
  });
});

describe('the native transport is signed by the provider\'s entry (review B-1 of step 3.5a)', () => {
  // A local stand-in for Ollama that records the headers of every request and answers like /api/chat and /api/show do.
  let server: http.Server | undefined;
  let seen: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  const start = async (contextLength = 4096): Promise<string> => {
    seen = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        seen.push({ path: req.url ?? '', headers: req.headers, body });
        if (req.url === '/api/show') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ model_info: { 'llama.context_length': contextLength } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end('{"message":{"content":"ok"},"done":true,"prompt_eval_count":1,"eval_count":1}\n');
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  };
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((r) => (server ? server.close(r) : r(undefined)));
    server = undefined;
    _clearOllamaContextCache();
  });
  const chatWith = (baseUrl: string, headers?: Record<string, string>) =>
    streamOllamaNativeChat({ baseUrl, model: 'm', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, ...(headers ? { headers } : {}) });

  it('the auth and the headers the entry signs with reach /api/chat; Content-Type and Content-Length stay the transport\'s own', async () => {
    const baseUrl = await start();
    await chatWith(baseUrl, { Authorization: 'Bearer sk-test-0001', 'X-Org': 'acme', 'Content-Type': 'text/plain', 'Content-Length': '1' });
    const [request] = seen;
    expect(request.path).toBe('/api/chat');
    expect(request.headers.authorization).toBe('Bearer sk-test-0001');
    expect(request.headers['x-org']).toBe('acme');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['content-length']).toBe(String(Buffer.byteLength(request.body)));
  });

  it('without headers the request carries exactly what it always did: the built-in ollama has no auth and no headers of its own', async () => {
    const baseUrl = await start();
    await chatWith(baseUrl);
    await chatWith(baseUrl, { 'Content-Type': 'application/json' }); // what requestHeaders gives for auth none and no headers
    for (const request of seen) {
      expect(Object.keys(request.headers).sort()).toEqual(['connection', 'content-length', 'content-type', 'host']);
    }
  });

  it('/api/show gets the same headers (an authenticating proxy would answer 401, which would be cached as "unknown"), and the answer is cached per server AND model (review A-1)', async () => {
    const first = await start(4096);
    expect(await getOllamaContextLength('m', first, { Authorization: 'Bearer sk-test-0001', 'X-Org': 'acme' })).toBe(4096);
    expect(seen[0].path).toBe('/api/show');
    expect(seen[0].headers.authorization).toBe('Bearer sk-test-0001');
    expect(seen[0].headers['x-org']).toBe('acme');
    expect(seen[0].headers['content-type']).toBe('application/json');
    // the same server and model: from the cache, no second request
    expect(await getOllamaContextLength('m', `${first}/v1`)).toBe(4096);
    expect(seen).toHaveLength(1);
    // the same model name on another server: asked there, and it has its own window
    await new Promise((r) => server!.close(r));
    server = undefined;
    const second = await start(8192);
    expect(second).not.toBe(first);
    expect(await getOllamaContextLength('m', second)).toBe(8192);
    expect(seen).toHaveLength(1);
    // another model on the first server's address is asked too (the cache key is the pair)
    expect(await getOllamaContextLength('other', second)).toBe(8192);
    expect(seen).toHaveLength(2);
  });

  it('a failed /api/show is remembered for that server and model only', async () => {
    const dead = 'http://127.0.0.1:1';
    expect(await getOllamaContextLength('m', dead)).toBeNull();
    const alive = await start(2048);
    expect(await getOllamaContextLength('m', alive)).toBe(2048);
  });
});
