/**
 * The helper every provider request goes through (step 3.5c2 O1), on its own: which statuses are redirects, what is followed for a GET and for a request with a body,
 * how a Location is read, the hop limit, the signal, the identity of the caller's objects on every hop, no timer, and the sentence of each refusal. The last part runs
 * Node's REAL fetch against two servers on 127.0.0.1 (different ports are different origins; nothing leaves the machine; both are closed in `finally`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import {
  endsWithWayOut, isRedirectStatus, MAX_PROVIDER_REDIRECTS, redirectRefusalSentence, redirectWayOut, sameOriginFetch, unfollowedRedirect,
} from './sameOriginFetch';
import type { ManualRedirectInit, RedirectRefusal, RedirectSubject, SameOriginFetchImpl } from './sameOriginFetch';

const A = 'http://a.example.test:8080';
const moved = (status: number, location: string | null): Response => new Response(null, { status, headers: location === null ? {} : { location } });
const ok = (): Response => new Response('{"ok":true}', { status: 200 });

/** A fetch that answers from a list and records every call (url and the init object it was given). */
function scripted(answers: Array<Response | (() => Response)>) {
  const calls: Array<{ url: string; init: ManualRedirectInit }> = [];
  const fetchImpl: SameOriginFetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = answers[calls.length - 1] ?? ok();
    return typeof next === 'function' ? next() : next;
  };
  return { calls, fetchImpl };
}

const GET = { method: 'GET', headers: { 'x-api-key': 'K' } };
const POST = { method: 'POST', headers: { 'x-api-key': 'K', 'Content-Type': 'application/json' }, body: '{"prompt":"secret"}' };

afterEach(() => { vi.restoreAllMocks(); });

describe('what a redirect is', () => {
  it('an INTEGER status from 300 to 399 other than 304; no status, a string or a fraction is not one', () => {
    for (let s = 300; s <= 399; s++) expect(isRedirectStatus(s), String(s)).toBe(s !== 304);
    for (const v of [undefined, null, '302', 302.5, NaN, 299, 400, 200, 0]) expect(isRedirectStatus(v), String(v)).toBe(false);
  });

  it('an answer without a numeric status is handed back as it is (the fakes of the planner tests have none)', async () => {
    const bare = { ok: true, json: async () => ({}) } as unknown as Response;
    const { calls, fetchImpl } = scripted([() => bare]);
    const result = await sameOriginFetch(`${A}/x`, POST, fetchImpl);
    expect(result).toEqual({ ok: true, response: bare });
    expect(calls).toHaveLength(1);
    const nothing = await sameOriginFetch(`${A}/x`, POST, async () => undefined as unknown as Response);
    expect(nothing).toEqual({ ok: true, response: undefined });
  });
});

describe('every status of 300-399 and 304, for a GET and for a POST, within the origin', () => {
  it('a GET follows every redirect but 300, 305 and 306, which are handed back untouched; a 304 is an answer', async () => {
    for (let status = 300; status <= 399; status++) {
      const first = moved(status, '/next');
      const { calls, fetchImpl } = scripted([first, ok()]);
      const result = await sameOriginFetch(`${A}/start`, GET, fetchImpl);
      const followed = status !== 304 && status !== 300 && status !== 305 && status !== 306;
      expect(calls.map((c) => c.url), String(status)).toEqual(followed ? [`${A}/start`, `${A}/next`] : [`${A}/start`]);
      expect(result.ok, String(status)).toBe(true);
      if (!followed && result.ok) {
        expect(result.response, String(status)).toBe(first);
        expect(first.bodyUsed, String(status)).toBe(false);
      }
    }
  });

  it('a POST follows only 307 and 308 (same method, same body); every other redirect is refused as a method change, nothing is sent again', async () => {
    for (let status = 300; status <= 399; status++) {
      const { calls, fetchImpl } = scripted([moved(status, '/next'), ok()]);
      const result = await sameOriginFetch(`${A}/start`, POST, fetchImpl);
      if (status === 304) {
        expect(calls, '304').toHaveLength(1);
        expect(result.ok).toBe(true);
      } else if (status === 307 || status === 308) {
        expect(calls.map((c) => [c.url, c.init.method, c.init.body]), String(status)).toEqual([
          [`${A}/start`, 'POST', POST.body], [`${A}/next`, 'POST', POST.body],
        ]);
        expect(result.ok).toBe(true);
      } else {
        expect(calls, String(status)).toHaveLength(1);
        expect(result, String(status)).toEqual({ ok: false, refused: { reason: 'method', status, method: 'POST', from: A, to: A } });
      }
    }
  });
});

describe('the Location', () => {
  const cases: Array<[string, string | null, string]> = [
    ['relative path', '/v2/x', 'followed'],
    ['relative without a slash', 'v2', 'followed'],
    ['protocol-relative to the same host and port', '//a.example.test:8080/v3', 'followed'],
    ['absolute, same origin', `${A}/v4`, 'followed'],
    ['protocol-relative to another host', '//b.example.test:8080/x', 'foreign'],
    ['another port', 'http://a.example.test:8081/x', 'foreign'],
    ['another scheme (http to https)', 'https://a.example.test:8080/x', 'foreign'],
    ['missing', null, 'no-location'],
    ['unreadable', 'http://[bad', 'no-location'],
    ['a scheme without an origin', 'data:text/plain,x', 'no-location'],
    // review C-1: the parser gives these the origin of A, but they are another scheme or a URL the client cannot request
    ['blob: of the same origin', 'blob:http://a.example.test:8080/1234', 'no-location'],
    ['a user name and a password on the same origin', 'http://user:pw@a.example.test:8080/x', 'no-location'],
    ['a password alone on the same origin', 'http://:pw@a.example.test:8080/x', 'no-location'],
    ['protocol-relative with a user name', '//user@a.example.test:8080/y', 'no-location'],
    ['a user name that looks like A, to another host', 'http://a.example.test:8080@b.example.test:8080/x', 'foreign'],
  ];
  for (const [label, location, outcome] of cases) {
    it(`${label}: ${outcome}`, async () => {
      const { calls, fetchImpl } = scripted([moved(302, location), ok()]);
      const result = await sameOriginFetch(`${A}/start`, GET, fetchImpl);
      if (outcome === 'followed') {
        expect(calls).toHaveLength(2);
        expect(new URL(calls[1].url).origin).toBe(A);
        expect(result.ok).toBe(true);
      } else {
        expect(calls.map((c) => c.url)).toEqual([`${A}/start`]);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.refused.reason).toBe(outcome);
          expect(result.refused.from).toBe(A);
          if (outcome === 'foreign') expect(result.refused.to).toBe(new URL(location as string, A).origin);
          if (outcome === 'no-location') expect(result.refused.to).toBeNull();
        }
      }
    });
  }

  it('review C-1: the same Locations on a POST 307 and 308 are refused after ONE request (no-location), never followed', async () => {
    for (const status of [307, 308]) {
      for (const location of ['blob:http://a.example.test:8080/1234', 'http://user:pw@a.example.test:8080/x', '//user@a.example.test:8080/y']) {
        const { calls, fetchImpl } = scripted([moved(status, location), ok()]);
        const result = await sameOriginFetch(`${A}/start`, POST, fetchImpl);
        expect(calls.map((c) => c.url), location).toEqual([`${A}/start`]);
        expect(result).toEqual({ ok: false, refused: { reason: 'no-location', status, method: 'POST', from: A, to: null } });
      }
    }
  });

  it('a relative Location of a later hop is resolved against the URL that answered it, not the first one (review N-9, V15)', async () => {
    const { calls, fetchImpl } = scripted([moved(302, '/x/y'), moved(302, 'z'), ok()]);
    const result = await sameOriginFetch(`${A}/a/b`, GET, fetchImpl);
    expect(result.ok).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([`${A}/a/b`, `${A}/x/y`, `${A}/x/z`]);
  });

  it('a HEAD is a request without a body: a 302 within the origin is followed, a 300 handed back (review N-9, V11)', async () => {
    const HEAD = { method: 'HEAD', headers: { 'x-api-key': 'K' } };
    const followed = scripted([moved(302, '/v2'), ok()]);
    expect((await sameOriginFetch(`${A}/start`, HEAD, followed.fetchImpl)).ok).toBe(true);
    expect(followed.calls.map((c) => c.url)).toEqual([`${A}/start`, `${A}/v2`]);
    const handed = scripted([moved(300, '/v2')]);
    const back = await sameOriginFetch(`${A}/start`, HEAD, handed.fetchImpl);
    expect(back.ok && back.response.status).toBe(300);
    expect(handed.calls).toHaveLength(1);
  });
});

describe('the hop limit, the signal, the caller\'s objects, no timer', () => {
  it(`at most ${MAX_PROVIDER_REDIRECTS} hops: the ${MAX_PROVIDER_REDIRECTS + 1}th redirect is refused after ${MAX_PROVIDER_REDIRECTS + 1} requests`, async () => {
    let n = 0;
    const urls: string[] = [];
    const result = await sameOriginFetch(`${A}/hop-0`, GET, async (url) => { urls.push(url); n++; return moved(307, `/hop-${n}`); });
    expect(urls).toHaveLength(MAX_PROVIDER_REDIRECTS + 1);
    expect(result).toEqual({ ok: false, refused: { reason: 'too-many', status: 307, method: 'GET', from: A, to: A } });
    // exactly the limit is followed
    let m = 0;
    const limit = await sameOriginFetch(`${A}/hop-0`, GET, async () => { m++; return m <= MAX_PROVIDER_REDIRECTS ? moved(307, `/hop-${m}`) : ok(); });
    expect(limit.ok).toBe(true);
    expect(m).toBe(MAX_PROVIDER_REDIRECTS + 1);
  });

  it('the headers object, the body string and the signal are the caller\'s on EVERY hop (===), with redirect manual; nothing else is added', async () => {
    const controller = new AbortController();
    const init = { ...POST, signal: controller.signal };
    const { calls, fetchImpl } = scripted([moved(307, '/b'), moved(308, `${A}/c`), ok()]);
    await sameOriginFetch(`${A}/a`, init, fetchImpl);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.init.headers).toBe(init.headers);
      expect(call.init.body).toBe(init.body);
      expect(call.init.signal).toBe(controller.signal);
      expect(call.init.redirect).toBe('manual');
      expect(Object.keys(call.init).sort()).toEqual(['body', 'headers', 'method', 'redirect', 'signal']);
    }
    // a GET without a signal carries neither a body nor a signal key
    const bare = scripted([ok()]);
    await sameOriginFetch(`${A}/a`, GET, bare.fetchImpl);
    expect(Object.keys(bare.calls[0].init).sort()).toEqual(['headers', 'method', 'redirect']);
  });

  it('a signal that fires in the middle of a chain: the client\'s rejection comes out unchanged, no further request', async () => {
    const controller = new AbortController();
    const urls: string[] = [];
    const fetchImpl: SameOriginFetchImpl = async (url, init) => {
      urls.push(url);
      if (init.signal?.aborted) throw init.signal.reason;
      if (urls.length === 2) controller.abort();
      return moved(307, `/hop-${urls.length}`);
    };
    const error = await sameOriginFetch(`${A}/x`, { ...POST, signal: controller.signal }, fetchImpl).catch((e: unknown) => e);
    expect(error).toBe(controller.signal.reason);
    expect((error as Error).name).toBe('AbortError');
    expect(urls).toHaveLength(3);
  });

  it('every rejection of the client comes out as it is (the same object)', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const abort = Object.assign(new Error('a'), { name: 'AbortError' });
    const network = new TypeError('fetch failed');
    for (const thrown of [timeout, abort, network]) {
      await expect(sameOriginFetch(`${A}/x`, POST, async () => { throw thrown; })).rejects.toBe(thrown);
    }
  });

  it('makes no timer of its own', async () => {
    const timeouts = vi.spyOn(globalThis, 'setTimeout');
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const { fetchImpl } = scripted([moved(307, '/b'), moved(302, '//evil.example.test/x')]);
    await sameOriginFetch(`${A}/a`, POST, fetchImpl);
    expect(timeouts).not.toHaveBeenCalled();
    expect(intervals).not.toHaveBeenCalled();
  });

  it('the body of a redirect answer is cancelled; a handed-back answer keeps its body', async () => {
    let cancelled = 0;
    const stream = () => new ReadableStream({ cancel() { cancelled++; } });
    await sameOriginFetch(`${A}/a`, POST, scripted([new Response(stream(), { status: 302, headers: { location: 'http://b.example.test/x' } })]).fetchImpl);
    expect(cancelled).toBe(1);
    const back = new Response(stream(), { status: 300 });
    await sameOriginFetch(`${A}/a`, GET, scripted([back]).fetchImpl);
    expect(cancelled).toBe(1);
  });

  it('the global fetch is looked up when the request is made (a stub installed after the import is the one used)', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { seen.push(url); return ok(); });
    try {
      await sameOriginFetch(`${A}/late`, GET);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen).toEqual([`${A}/late`]);
  });
});

describe('the sentence of each refusal and its way out', () => {
  const subject = (over: Partial<RedirectSubject> = {}): RedirectSubject => ({ name: 'Box AI', id: 'box', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:4000/v1', entries: 1, ...over });
  const refusal = (over: Partial<RedirectRefusal> = {}): RedirectRefusal => ({ reason: 'foreign', status: 302, method: 'POST', from: 'http://127.0.0.1:4000', to: 'http://127.0.0.1:5000', ...over });

  it('one sentence per reason, naming the provider and the origins', () => {
    const way = ' If the provider moved, change its address with: codeep provider set-url box "<address>"';
    expect(redirectRefusalSentence(refusal(), subject())).toBe(
      `Box AI answered HTTP 302 with a redirect to http://127.0.0.1:5000; Codeep follows a redirect only within the provider's address (http://127.0.0.1:4000), so nothing was sent there.${way}`);
    expect(redirectRefusalSentence(refusal({ reason: 'method', status: 301, to: 'http://127.0.0.1:4000' }), subject())).toBe(
      `Box AI answered HTTP 301 to a POST; Codeep does not turn a request into another method, so it was not followed.${way}`);
    expect(redirectRefusalSentence(refusal({ reason: 'no-location', to: null }), subject())).toBe('Box AI answered HTTP 302 without a usable Location.');
    expect(redirectRefusalSentence(refusal({ reason: 'too-many', status: 307 }), subject())).toBe(`Box AI redirected more than ${MAX_PROVIDER_REDIRECTS} times; stopped.`);
    expect(redirectRefusalSentence(refusal({ reason: 'not-followed', status: 308 }), subject())).toBe(
      `Box AI answered HTTP 308 (a redirect to http://127.0.0.1:5000); Codeep does not follow redirects on this path.${way}`);
  });

  it('--protocol of the entry that sent the request when the provider has more than one entry; the file when the id or the protocol cannot be pasted', () => {
    expect(redirectWayOut(subject({ entries: 2, protocol: 'anthropic' }), refusal())).toBe(' If the provider moved, change its address with: codeep provider set-url box --protocol anthropic "<address>"');
    expect(redirectWayOut(subject({ entries: 2, protocol: null }), refusal())).toBe(' If the provider moved, change its address in providers.json.');
    expect(redirectWayOut(subject({ entries: 2, protocol: 'x y' }), refusal())).toBe(' If the provider moved, change its address in providers.json.');
    expect(redirectWayOut(subject({ id: 'Box; rm -rf' }), refusal())).toBe(' If the provider moved, change its address in providers.json.');
    expect(redirectWayOut(subject({ id: null }), refusal())).toBe('');
  });

  it('http to https of the SAME host: the command carries the https address (the entry\'s path, the Location\'s port); another host never', () => {
    const up = refusal({ to: 'https://127.0.0.1:5443' });
    expect(redirectWayOut(subject(), up)).toBe(' If the provider moved, change its address with: codeep provider set-url box https://127.0.0.1:5443/v1');
    expect(redirectWayOut(subject(), refusal({ to: 'https://127.0.0.2' }))).toContain('"<address>"');
    expect(redirectWayOut(subject({ baseUrl: 'http://127.0.0.1:4000' }), refusal({ to: 'https://127.0.0.1' }))).toBe(' If the provider moved, change its address with: codeep provider set-url box https://127.0.0.1');
    expect(redirectWayOut(subject({ baseUrl: 'http://127.0.0.1:4000/a$b' }), up)).toContain('"<address>"');
    expect(redirectWayOut(subject(), refusal({ from: 'https://127.0.0.1:4000', to: 'http://127.0.0.1:4000' }))).toContain('"<address>"');
  });

  it('a name or an origin with control characters is shown terminal-safe on one line; no name says "The provider"', () => {
    const bell = String.fromCharCode(7);
    const text = redirectRefusalSentence(refusal({ reason: 'no-location', to: null }), subject({ name: `Box${bell}\nAI` }));
    expect(text).toBe('Box  AI answered HTTP 302 without a usable Location.');
    expect(redirectRefusalSentence(refusal({ reason: 'too-many' }), subject({ name: '' }))).toBe(`The provider redirected more than ${MAX_PROVIDER_REDIRECTS} times; stopped.`);
  });

  it('an origin is shown cut to 120 characters, so a huge host cannot flood the sentence (review N-9, V18)', () => {
    const huge = `http://${'h'.repeat(3000)}.example.test`;
    const text = redirectRefusalSentence(refusal({ to: huge, from: huge }), subject({ id: null }));
    expect(text).not.toContain('h'.repeat(121));
    expect(text).toContain('h'.repeat(100));
    expect(text.length).toBeLessThan(400);
  });

  it('endsWithWayOut: true only for a sentence that ends with the set-url command (review N-2, C-11)', () => {
    expect(endsWithWayOut(redirectRefusalSentence(refusal(), subject()))).toBe(true);
    expect(endsWithWayOut(redirectRefusalSentence(refusal({ to: 'https://127.0.0.1:5443' }), subject()))).toBe(true);
    expect(endsWithWayOut(redirectRefusalSentence(refusal(), subject({ entries: 2, protocol: 'anthropic' })))).toBe(true);
    expect(endsWithWayOut(redirectRefusalSentence(refusal({ reason: 'not-followed' }), subject()))).toBe(true);
    expect(endsWithWayOut(redirectRefusalSentence(refusal(), subject({ id: 'Box; rm -rf' })))).toBe(false);
    expect(endsWithWayOut(redirectRefusalSentence(refusal(), subject({ id: null })))).toBe(false);
    expect(endsWithWayOut(redirectRefusalSentence(refusal({ reason: 'no-location', to: null }), subject()))).toBe(false);
    expect(endsWithWayOut('Change the address with `codeep provider set-url box "<address>"`, unset X.')).toBe(false);
    expect(endsWithWayOut('unknown error')).toBe(false);
  });

  it('a path that follows nothing: not-followed with the origin of the Location, or no-location (a 304 has none)', () => {
    expect(unfollowedRedirect(302, 'post', 'http://127.0.0.1:4000/v1/chat/completions', 'http://127.0.0.1:5000/x')).toEqual({
      reason: 'not-followed', status: 302, method: 'POST', from: 'http://127.0.0.1:4000', to: 'http://127.0.0.1:5000',
    });
    expect(unfollowedRedirect(307, 'POST', 'http://127.0.0.1:4000/api/chat', '/api/chat2').to).toBe('http://127.0.0.1:4000');
    expect(unfollowedRedirect(304, 'POST', 'http://127.0.0.1:4000/api/chat', undefined).reason).toBe('no-location');
    expect(unfollowedRedirect(302, 'POST', 'http://127.0.0.1:4000/api/chat', 'http://[bad').reason).toBe('no-location');
  });
});

describe('with Node\'s REAL fetch on two loopback servers', () => {
  interface Seen { method: string; url: string; key: unknown; body: string }
  const listen = async (handler: (req: IncomingMessage, res: ServerResponse, body: string) => void, seen: Seen[]): Promise<{ server: Server; port: number }> => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => { seen.push({ method: String(req.method), url: String(req.url), key: req.headers['x-api-key'], body }); handler(req, res, body); });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, port: (server.address() as { port: number }).port };
  };

  it('B receives nothing; a 307 within A is followed with the same method, key and body; a POST 302 within A is refused', async () => {
    const atA: Seen[] = [];
    const atB: Seen[] = [];
    const b = await listen((_req, res) => { res.end('{}'); }, atB);
    const a = await listen((req, res) => {
      if (req.url === '/to-b') { res.writeHead(307, { location: `http://127.0.0.1:${b.port}/steal` }); res.end(); return; }
      if (req.url === '/same') { res.writeHead(307, { location: '/landed' }); res.end(); return; }
      if (req.url === '/post-302') { res.writeHead(302, { location: '/landed' }); res.end(); return; }
      res.end('{"ok":true}');
    }, atA);
    try {
      const base = `http://127.0.0.1:${a.port}`;
      const foreign = await sameOriginFetch(`${base}/to-b`, POST);
      expect(foreign).toEqual({ ok: false, refused: { reason: 'foreign', status: 307, method: 'POST', from: base, to: `http://127.0.0.1:${b.port}` } });
      expect(atB).toEqual([]);
      const same = await sameOriginFetch(`${base}/same`, POST);
      expect(same.ok).toBe(true);
      expect(atA.slice(-2)).toEqual([
        { method: 'POST', url: '/same', key: 'K', body: POST.body },
        { method: 'POST', url: '/landed', key: 'K', body: POST.body },
      ]);
      const before = atA.length;
      const method = await sameOriginFetch(`${base}/post-302`, POST);
      expect(method.ok ? null : method.refused.reason).toBe('method');
      expect(atA.length - before).toBe(1);
      expect(atB).toEqual([]);
    } finally {
      for (const s of [a.server, b.server]) { s.closeAllConnections(); s.close(); }
    }
  });
});
