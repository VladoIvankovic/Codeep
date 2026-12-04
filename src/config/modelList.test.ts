/**
 * The model list of a provider fetched from its `models.endpoint` (step 3.5c1 O7; SCHEMA 8.3, 6, 8.2, 16.3): the pure module config/modelList.ts.
 *
 * Which entry signs the request (review F06): for a path the selected entry; for an absolute URL the selected entry when it has the URL's origin, else the first entry in
 * file order that has it; at a foreign origin only the plain headers of the selected entry. The key and the approver are the caller's (the 16.3 recipe), and this module
 * gates both on `sendCredentials` once more. The answer by kind, the cleaning of what a remote server sends, the limits, the timeouts and the cache of OpenRouter lists.
 * No network: every fetch here is a function of the test.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanModelList, EMPTY_LIST_REASON, fetchModelList, isUsableModelId, MAX_FETCHED_MODELS, MAX_MODEL_LIST_BYTES, MAX_MODEL_LIST_REDIRECTS, MODEL_LIST_CACHE_MS, modelListEntries, modelListHeaders, modelListTarget, resetModelListCache } from './modelList';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { ModelListFetch, ModelListTarget } from './modelList';
import type { ProtocolEntry, ProviderConfig } from '../providers/index';

const API = 'https://api.example.test';
const CLAUDE = 'https://claude.example.test';
const EVIL = 'https://evil.example.test';

const chat: ProtocolEntry = { protocol: 'openai-chat', baseUrl: `${API}/v1`, headers: { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep', 'X-Token': '${MY_KEY}' } };
const claude: ProtocolEntry = { protocol: 'anthropic', baseUrl: CLAUDE };
const sameOriginClaude: ProtocolEntry = { protocol: 'anthropic', baseUrl: API };

const provider = (extra: Partial<ProviderConfig> = {}): ProviderConfig => ({
  id: 'p-x', name: 'P X', kind: 'generic', envKey: ['MY_KEY'], flatFee: false, protocols: [chat, claude], quirks: {}, families: [], request: {},
  models: { list: [], endpoint: '/models' }, ...extra,
} as unknown as ProviderConfig);

const ENV = { MY_KEY: 'ENV-SECRET' };
const PLAIN = { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' };

afterEach(() => { resetModelListCache(); });

describe('the request: the URL and the entry that signs it (SCHEMA 8.3, review F06)', () => {
  it('1. a path goes to the selected entry\'s baseUrl and the selected entry signs it', () => {
    const p = provider();
    expect(modelListTarget(p, chat, '/models')).toMatchObject({ url: `${API}/v1/models`, origin: API, sendCredentials: true, signer: chat });
    expect(modelListTarget(p, claude, '/models')).toMatchObject({ url: `${CLAUDE}/models`, origin: CLAUDE, sendCredentials: true, signer: claude });
  });

  it('2a. an absolute URL at the selected entry\'s origin is signed by the selected entry, also when another entry has the same origin (z.ai, deepseek)', () => {
    const p = provider({ protocols: [chat, sameOriginClaude] });
    expect(modelListTarget(p, sameOriginClaude, `${API}/list`).signer).toBe(sameOriginClaude);
    expect(modelListTarget(p, chat, `${API}/list`).signer).toBe(chat);
  });

  it('2b. an absolute URL at ANOTHER origin of the provider is signed by the first entry in file order that has it', () => {
    const second: ProtocolEntry = { protocol: 'openai-responses', baseUrl: `${CLAUDE}/v2` };
    const p = provider({ protocols: [chat, claude, second] });
    expect(modelListTarget(p, chat, `${CLAUDE}/models`)).toMatchObject({ sendCredentials: true, origin: CLAUDE, signer: claude });
  });

  it('3. an absolute URL at a foreign origin: the selected entry, no credentials', () => {
    expect(modelListTarget(provider(), chat, `${EVIL}/models`)).toMatchObject({ url: `${EVIL}/models`, sendCredentials: false, signer: chat });
  });

  it('kind ollama: a path goes to the native root (without /v1)', () => {
    const entry: ProtocolEntry = { protocol: 'openai-chat', baseUrl: 'http://localhost:11999/v1' };
    expect(modelListTarget(provider({ kind: 'ollama', protocols: [entry] }), entry, '/api/tags').url).toBe('http://localhost:11999/api/tags');
  });

  it('timeouts by kind: OpenRouter 10 s, everything else 5 s (SCHEMA 8.3)', () => {
    expect(modelListTarget(provider({ kind: 'openrouter' }), chat, '/models').timeoutMs).toBe(10_000);
    for (const kind of ['generic', 'google', 'ollama'] as const) expect(modelListTarget(provider({ kind }), chat, '/models').timeoutMs, kind).toBe(5_000);
  });
});

describe('the headers: the 16.3 recipe is the caller\'s, the origin rule is enforced here too', () => {
  const approveAll = (): boolean => true;
  const approveNone = (): boolean => false;

  it('own origin, approved: the key and the ${NAME} header go, plus the plain headers', () => {
    const p = provider();
    const h = modelListHeaders(p, modelListTarget(p, chat, '/models'), 'KEY-API', approveAll, ENV);
    expect(h.headers).toEqual({ Authorization: 'Bearer KEY-API', ...PLAIN, 'X-Token': 'ENV-SECRET' });
    expect(h.credentialsSent).toBe(true);
  });

  it('own origin, the variable NOT approved: it is not expanded (a stored key needs no approval)', () => {
    const p = provider();
    const h = modelListHeaders(p, modelListTarget(p, chat, '/models'), 'KEY-API', approveNone, ENV);
    expect(h.headers).toEqual({ Authorization: 'Bearer KEY-API', ...PLAIN });
    expect(JSON.stringify(h)).not.toContain('ENV-SECRET');
  });

  it('a foreign origin gets neither a key nor a ${NAME} header, whatever the caller passes; the plain headers still go', () => {
    const p = provider();
    const h = modelListHeaders(p, modelListTarget(p, chat, `${EVIL}/models`), 'KEY-API', approveAll, ENV);
    expect(h.headers).toEqual({ ...PLAIN });
    expect(JSON.stringify(h)).not.toContain('KEY-API');
    expect(JSON.stringify(h)).not.toContain('ENV-SECRET');
    expect(h.credentialsSent).toBe(false);
  });

  it('an Anthropic signer: x-api-key and anthropic-version; provider-wide request.headers go too; no Content-Type', () => {
    const p = provider({ request: { headers: { 'X-Org': 'org-1' } } });
    const h = modelListHeaders(p, modelListTarget(p, claude, '/models'), 'KEY-C', approveNone, ENV);
    expect(h.headers).toEqual({ 'x-api-key': 'KEY-C', 'X-Org': 'org-1', 'anthropic-version': '2023-06-01' });
    expect(Object.keys(h.headers).map((k) => k.toLowerCase())).not.toContain('content-type');
  });

  it('nothing is added to the signed headers (SCHEMA 8.3): an entry with only an Accept header of its own sends exactly that', () => {
    const own: ProtocolEntry = { protocol: 'openai-chat', baseUrl: `${API}/v1`, headers: { accept: 'text/plain' } };
    const p = provider({ protocols: [own] });
    expect(modelListHeaders(p, modelListTarget(p, own, '/models'), null, approveNone, {}).headers).toEqual({ accept: 'text/plain' });
  });

  it('no key and nothing approved: no credentials went along', () => {
    const p = provider();
    expect(modelListHeaders(p, modelListTarget(p, chat, '/models'), null, approveNone, ENV).credentialsSent).toBe(false);
  });
});

describe('what the server sends is data (3.5a C3): the ids are cleaned, hidden and replaced ids are not offered, duplicates dropped, everything counted', () => {
  it('an id is 1 to 200 characters with no white space, control or invisible character', () => {
    for (const ok of ['gpt-6', 'a', 'org/model:tag', 'x'.repeat(200), 'mod\u00e8le']) expect(isUsableModelId(ok), ok).toBe(true);
    for (const bad of ['', ' ', 'a b', 'a\tb', 'a\nb', 'a\u00a0b', 'a\u3000b', 'a\u200bb', 'a\u202eb', 'a\u0007b', 'a\u001bb', 'x'.repeat(201), 'a\ufeffb', 42, null, undefined, {}]) {
      expect(isUsableModelId(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('an id with a character that draws nothing (default-ignorable, a Hangul filler, the Braille blank) is not usable: it would look like another id (review B-2)', () => {
    for (const bad of ['gpt-6-astra\u034f', 'a\u034fb', 'a\u00adb', 'a\u2060b', 'a\u115fb', 'a\u1160b', 'a\u2800b', 'a\u3164b', 'a\uffa0b', 'a\u{e0041}b']) {
      expect(isUsableModelId(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isUsableModelId('gpt-6-astra')).toBe(true);
  });

  it('generic: {data:[{id}]}; a bad id, a hidden or replaced listed id and a duplicate are left out and counted', () => {
    const listed = [{ id: 'old-one', replacedBy: 'new-one' }, { id: 'secret', hidden: true }, { id: 'kept', name: 'Kept' }];
    const list = cleanModelList('generic', [{ id: 'a' }, { id: 'a b' }, { id: 'old-one' }, { id: 'secret' }, { id: 'kept' }, { id: 'a' }, 'x', { name: 'no id' }], listed as never);
    expect(list.models.map((m) => m.id)).toEqual(['a', 'kept']);
    expect(list).toMatchObject({ unusable: 3, hidden: 2, duplicates: 1, beyondCap: 0 });
    expect(list.models[0]).toEqual({ id: 'a', name: '', description: '' });
  });

  it('at most 5000 ids are offered; the rest are counted', () => {
    const many = Array.from({ length: MAX_FETCHED_MODELS + 7 }, (_, i) => ({ id: `m-${i}` }));
    const list = cleanModelList('generic', many, []);
    expect(list.models).toHaveLength(MAX_FETCHED_MODELS);
    expect(list.beyondCap).toBe(7);
  });

  it('openrouter: the name and the description are one terminal-safe line; price and context are shown, never used', () => {
    const list = cleanModelList('openrouter', [
      { id: 'or/a', name: 'Model\nA\u001b[31m', description: 'Line one\nline two', pricing: { prompt: '0.000003', completion: '0.000015' }, context_length: 200000 },
      { id: 'or/b', name: 'or/b' },
      { id: 'or/c', pricing: { prompt: 'x', completion: '1' }, context_length: -3 },
    ], []);
    expect(list.models[0]).toEqual({ id: 'or/a', name: 'Model A [31m', description: 'Line one line two \u00b7 $3.00 in / $15.00 out per 1M \u00b7 200K ctx' });
    for (const m of list.models) for (const text of [m.id, m.name, m.description]) expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/); // no escape reaches a terminal
    expect(list.models[1]).toEqual({ id: 'or/b', name: '', description: '' });
    expect(list.models[2]).toEqual({ id: 'or/c', name: '', description: '' });
  });

  it('the shape is decided by kind: ollama reads models[].name, the others data[].id', () => {
    const body = { data: [{ id: 'from-data' }], models: [{ name: 'from-models', size: 1 }] };
    expect(modelListEntries('ollama', body)).toEqual([{ name: 'from-models', size: 1 }]);
    for (const kind of ['generic', 'google', 'openrouter'] as const) expect(modelListEntries(kind, body), kind).toEqual([{ id: 'from-data' }]);
    expect(cleanModelList('ollama', [{ name: 'llama3:8b', size: 4e9 }, { name: 'bad name' }], []).models.map((m) => m.id)).toEqual(['llama3:8b']);
    expect(modelListEntries('generic', { models: [] })).toBeNull();
    expect(modelListEntries('ollama', { data: [] })).toBeNull();
    expect(modelListEntries('generic', [])).toBeNull();
  });
});

describe('the fetch: GET with no body, the reasons of a failure, the limits, the cache of OpenRouter lists', () => {
  const answer = (body: unknown, status = 200): Response => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const recording = (respond: () => Response | Promise<Response>) => {
    const calls: Array<{ url: string; init: Parameters<ModelListFetch>[1] }> = [];
    const fetcher: ModelListFetch = async (url, init) => { calls.push({ url, init }); return respond(); };
    return { calls, fetcher };
  };
  const p = provider();
  const target = (kind: ProviderConfig['kind'] = 'generic'): ModelListTarget => modelListTarget(provider({ kind }), chat, '/models');
  const headers = { headers: { Accept: 'application/json' }, credentialsSent: false };

  it('a GET with the headers, no body, no Content-Type, and a timeout signal', async () => {
    const { calls, fetcher } = recording(() => answer({ data: [{ id: 'a' }] }));
    const result = await fetchModelList(p, target(), headers, fetcher);
    expect(result).toMatchObject({ ok: true, fromCache: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${API}/v1/models`);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init).not.toHaveProperty('body');
    expect(calls[0].init.headers).toEqual({ Accept: 'application/json' });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it('says why there is no list: no answer, a timeout, an HTTP status, not a list, an empty list, no usable id', async () => {
    const reason = async (fetcher: ModelListFetch, kind: ProviderConfig['kind'] = 'generic') => {
      const r = await fetchModelList(provider({ kind }), target(kind), headers, fetcher);
      return r.ok ? 'ok' : r.reason;
    };
    expect(await reason(async () => { throw new Error('offline'); })).toBe('no answer');
    expect(await reason(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); })).toBe('no answer within 5 s');
    expect(await reason(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, 'openrouter')).toBe('no answer within 10 s');
    expect(await reason(async () => answer({ error: 'x' }, 401))).toBe('HTTP 401');
    expect(await reason(async () => answer('not json'))).toBe('the answer is not a model list');
    expect(await reason(async () => answer({ models: [{ name: 'a' }] }))).toBe('the answer is not a model list');
    expect(await reason(async () => answer({ data: [] }))).toBe('the list is empty');
    expect(await reason(async () => answer({ data: [{ id: 'a b' }] }))).toBe('no usable model id in the list');
  });

  it('an answer larger than 8 MB is not read (streamed, or announced by content-length)', async () => {
    const big = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024).fill(0x20);
        for (let i = 0; i < 9; i++) controller.enqueue(chunk);
        controller.close();
      },
    });
    const streamed = await fetchModelList(p, target(), headers, async () => new Response(big, { status: 200 }));
    expect(streamed).toEqual({ ok: false, reason: 'the answer is larger than 8 MB' });
    const announced = await fetchModelList(p, target(), headers, async () => new Response('{"data":[]}', { status: 200, headers: { 'content-length': String(MAX_MODEL_LIST_BYTES + 1) } }));
    expect(announced).toEqual({ ok: false, reason: 'the answer is larger than 8 MB' });
  });

  it('two signing protocols at the same OpenRouter list URL do not share a cached response', async () => {
    const router = provider({ kind: 'openrouter', protocols: [chat, sameOriginClaude] });
    const endpoint = `${API}/models`;
    const first = modelListTarget(router, chat, endpoint);
    const second = modelListTarget(router, sameOriginClaude, endpoint);
    const { fetcher, calls } = recording(() => answer({ data: [{ id: 'ok' }] }));
    await fetchModelList(router, first, headers, fetcher);
    expect(await fetchModelList(router, second, headers, fetcher)).toMatchObject({ fromCache: false });
    expect(calls).toHaveLength(2);
  });

  it('a response still in flight at reset cannot replace the new list in the identical cache slot', async () => {
    const router = provider({ kind: 'openrouter' });
    const t = modelListTarget(router, chat, '/models');
    let finish!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { finish = resolve; });
    const old = fetchModelList(router, t, headers, async () => held);
    resetModelListCache();
    const fresh = recording(() => answer({ data: [{ id: 'fresh' }] }));
    expect(await fetchModelList(router, t, headers, fresh.fetcher)).toMatchObject({ fromCache: false });
    finish(answer({ data: [{ id: 'obsolete' }] }));
    await old;
    expect(await fetchModelList(router, t, headers, fresh.fetcher)).toMatchObject({ fromCache: true, list: { models: [{ id: 'fresh' }] } });
    expect(fresh.calls).toHaveLength(1);
  });

  it('an OpenRouter list that was fetched is kept for 5 minutes per (provider, URL, credentials sent); a failure is never kept; other kinds are never kept', async () => {
    const router = provider({ kind: 'openrouter' });
    const t = modelListTarget(router, chat, '/models');
    let now = 1_000_000;
    const clock = (): number => now;
    let ok = true;
    const { calls, fetcher } = recording(() => (ok ? answer({ data: [{ id: 'r/a' }] }) : answer({}, 500)));
    expect((await fetchModelList(router, t, headers, fetcher, clock)).ok).toBe(true);
    expect(await fetchModelList(router, t, headers, fetcher, clock)).toMatchObject({ ok: true, fromCache: true });
    expect(calls).toHaveLength(1);
    // another credentials state is another entry
    expect(await fetchModelList(router, t, { ...headers, credentialsSent: true }, fetcher, clock)).toMatchObject({ ok: true, fromCache: false });
    expect(calls).toHaveLength(2);
    // another provider at the same URL is another entry
    expect(await fetchModelList({ ...router, id: 'other' } as ProviderConfig, t, headers, fetcher, clock)).toMatchObject({ fromCache: false });
    expect(calls).toHaveLength(3);
    // after 5 minutes it is asked again
    now += MODEL_LIST_CACHE_MS;
    expect(await fetchModelList(router, t, headers, fetcher, clock)).toMatchObject({ fromCache: false });
    expect(calls).toHaveLength(4);
    // a failure is not kept: the next call asks again
    resetModelListCache();
    ok = false;
    expect((await fetchModelList(router, t, headers, fetcher, clock)).ok).toBe(false);
    ok = true;
    expect(await fetchModelList(router, t, headers, fetcher, clock)).toMatchObject({ ok: true, fromCache: false });
    expect(calls).toHaveLength(6);
    // the reset empties it
    resetModelListCache();
    expect(await fetchModelList(router, t, headers, fetcher, clock)).toMatchObject({ fromCache: false });
    // a generic provider is never kept
    const before = calls.length;
    await fetchModelList(p, target(), headers, fetcher, clock);
    await fetchModelList(p, target(), headers, fetcher, clock);
    expect(calls.length - before).toBe(2);
  });
});

describe('redirects: followed by hand and only within the origin of the request (step 3.5c1 review B-1)', () => {
  const ok = (): Response => new Response(JSON.stringify({ data: [{ id: 'm-1' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const moved = (location: string | null, status = 302): Response => new Response(null, { status, headers: location === null ? {} : { location } });
  const signed = { headers: { 'x-api-key': 'K-SECRET', 'X-Token': 'ENV-SECRET', ...PLAIN }, credentialsSent: true };
  const target = (): ModelListTarget => modelListTarget(provider(), chat, '/models');

  it('every request asks fetch NOT to follow redirects itself (fetch would carry x-api-key and the ${NAME} headers to another origin)', async () => {
    const inits: Array<Parameters<ModelListFetch>[1]> = [];
    await fetchModelList(provider(), target(), signed, async (_url, init) => { inits.push(init); return ok(); });
    expect(inits.map((i) => i.redirect)).toEqual(['manual']);
  });

  it('a hop to ANOTHER origin is not followed: nothing is sent there, and the reason names that origin', async () => {
    const urls: string[] = [];
    const result = await fetchModelList(provider(), target(), signed, async (url) => { urls.push(url); return urls.length === 1 ? moved(`${EVIL}/steal`) : ok(); });
    expect(urls).toEqual([`${API}/v1/models`]);
    expect(result).toEqual({ ok: false, reason: `HTTP 302 to ${EVIL}, not followed` });
    // a scheme change is another origin too
    const plain = await fetchModelList(provider(), target(), signed, async () => moved('http://api.example.test/v1/models', 301));
    expect(plain).toEqual({ ok: false, reason: 'HTTP 301 to http://api.example.test, not followed' });
  });

  it('a hop within the origin is followed with the same headers (3.14.0 followed it too), relative or absolute', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const answers = [moved('/v2/models', 307), moved(`${API}/v3/models`, 308), ok()];
    const result = await fetchModelList(provider(), target(), signed, async (url, init) => { seen.push({ url, headers: init.headers }); return answers[seen.length - 1]; });
    expect(result).toMatchObject({ ok: true });
    expect(seen.map((s) => s.url)).toEqual([`${API}/v1/models`, `${API}/v2/models`, `${API}/v3/models`]);
    for (const s of seen) expect(s.headers).toEqual(signed.headers);
  });

  it('too many hops, a missing or unreadable Location: a failure, never a list', async () => {
    let n = 0;
    const loop = await fetchModelList(provider(), target(), signed, async () => { n++; return moved(`/hop-${n}`); });
    expect(loop).toEqual({ ok: false, reason: 'too many redirects' });
    expect(n).toBe(MAX_MODEL_LIST_REDIRECTS + 1);
    expect(await fetchModelList(provider(), target(), signed, async () => moved(null))).toEqual({ ok: false, reason: 'HTTP 302' });
    expect(await fetchModelList(provider(), target(), signed, async () => moved('http://[bad'))).toEqual({ ok: false, reason: 'HTTP 302' });
    // 304 is not a redirect to follow
    expect(await fetchModelList(provider(), target(), signed, async () => new Response(null, { status: 304 }))).toEqual({ ok: false, reason: 'HTTP 304' });
  });

  it('a GET answered 300, 305 or 306 is handed back, not followed, even within the origin: one request, "HTTP <status>" (step 3.5c2 O1.7; review N-6)', async () => {
    for (const status of [300, 305, 306]) {
      const urls: string[] = [];
      const result = await fetchModelList(provider(), target(), signed, async (url) => { urls.push(url); return urls.length === 1 ? moved('/v2/models', status) : ok(); });
      expect(result).toEqual({ ok: false, reason: `HTTP ${status}` });
      expect(urls).toEqual([`${API}/v1/models`]);
    }
  });

  it('an empty list has its own reason (an Ollama with nothing pulled is running, not unreachable: review A-2)', async () => {
    const result = await fetchModelList(provider(), target(), signed, async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    expect(result).toEqual({ ok: false, reason: EMPTY_LIST_REASON });
  });

  it('with Node\'s REAL fetch on loopback: the other origin receives nothing, a same-origin hop is followed (two local servers; nothing leaves the machine)', async () => {
    const seenAtB: Array<Record<string, unknown>> = [];
    const b: Server = createServer((req, res) => { seenAtB.push({ ...req.headers }); res.end(JSON.stringify({ data: [{ id: 'foreign' }] })); });
    await new Promise<void>((resolve) => b.listen(0, '127.0.0.1', resolve));
    const portB = (b.address() as { port: number }).port;
    const seenAtA: Array<{ url: string; key: unknown }> = [];
    const a: Server = createServer((req, res) => {
      seenAtA.push({ url: String(req.url), key: req.headers['x-api-key'] });
      if (req.url === '/v1/models') { res.writeHead(302, { location: `http://127.0.0.1:${portB}/steal` }); res.end(); return; }
      if (req.url === '/same/models') { res.writeHead(302, { location: '/v1/list' }); res.end(); return; }
      res.end(JSON.stringify({ data: [{ id: 'home' }] }));
    });
    await new Promise<void>((resolve) => a.listen(0, '127.0.0.1', resolve));
    const portA = (a.address() as { port: number }).port;
    try {
      const local: ProtocolEntry = { protocol: 'openai-chat', baseUrl: `http://127.0.0.1:${portA}/v1` };
      const p = provider({ protocols: [local] });
      const cross = await fetchModelList(p, modelListTarget(p, local, '/models'), signed);
      expect(cross).toEqual({ ok: false, reason: `HTTP 302 to http://127.0.0.1:${portB}, not followed` });
      expect(seenAtB).toEqual([]);
      const viaSame = modelListTarget(p, { ...local, baseUrl: `http://127.0.0.1:${portA}/same` }, '/models');
      const same = await fetchModelList(p, viaSame, signed);
      expect(same).toMatchObject({ ok: true });
      expect(seenAtA.slice(-2)).toEqual([{ url: '/same/models', key: 'K-SECRET' }, { url: '/v1/list', key: 'K-SECRET' }]);
    } finally {
      a.close();
      b.close();
    }
  });
});
