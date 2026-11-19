/**
 * Step 3.5c4a (N-7), the helper of every request to Codeep's cloud: the test seam, the one base, the method always named, the value form of a refusal, the
 * sentences (A3) and the brand of a refusal. The wire against two real servers is in cloudRequest.sites.test.ts; here fetch is a stub that records and answers,
 * and refuses any host but codeep.dev and 127.0.0.1 (nothing leaves the machine: the stub never calls the real fetch).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CLOUD_ORIGIN, cloudFetch, cloudRefusalClause, cloudRefusalSentence, cloudRefused, cloudUrl, isCloudRefused, setCloudBaseForTest,
  type CloudRefusal,
} from './cloudRequest';
import { redirectRefusalSentence, type RedirectRefusal } from '../config/sameOriginFetch';

interface Call { url: string; init: Record<string, unknown> }
let calls: Call[] = [];
let answers: Array<() => Response> = [];

beforeEach(() => {
  calls = [];
  answers = [];
  setCloudBaseForTest(null);
  vi.stubGlobal('fetch', async (input: unknown, init?: Record<string, unknown>) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    const host = new URL(url).hostname;
    if (host !== 'codeep.dev' && host !== '127.0.0.1') throw new TypeError(`this test answers codeep.dev and 127.0.0.1 only, not ${url}`);
    const next = answers.shift();
    if (next === undefined) throw new TypeError(`no answer scripted for ${url}`);
    return next();
  });
});

afterEach(() => {
  setCloudBaseForTest(null);
  vi.unstubAllGlobals();
});

const answer = (status: number, location?: string, body: string | null = null) => () =>
  new Response(body, { status, headers: location === undefined ? {} : { location } });

describe('the test seam (A2): only http://127.0.0.1:<port>, never read from the environment or the config', () => {
  it('takes a loopback base, and null puts CLOUD_ORIGIN back', () => {
    expect(CLOUD_ORIGIN).toBe('https://codeep.dev');
    expect(cloudUrl('/api/tasks')).toBe('https://codeep.dev/api/tasks');
    for (const base of ['http://127.0.0.1:1', 'http://127.0.0.1:8080', 'http://127.0.0.1:65535']) {
      setCloudBaseForTest(base);
      expect(cloudUrl('/api/tasks')).toBe(`${base}/api/tasks`);
    }
    setCloudBaseForTest(null);
    expect(cloudUrl('/api/tasks')).toBe('https://codeep.dev/api/tasks');
  });

  it('refuses every other value with a TypeError and keeps the base it had', () => {
    setCloudBaseForTest('http://127.0.0.1:4100');
    const refused = [
      'https://codeep.dev', 'http://localhost:4100', 'https://127.0.0.1:4100', 'http://127.0.0.1', 'http://127.0.0.1:', 'http://127.0.0.1:0',
      'http://127.0.0.1:65536', 'http://127.0.0.1:099', 'http://127.0.0.1:4100/', 'http://127.0.0.1:4100/api', 'http://user@127.0.0.1:4100',
      'http://127.0.0.2:4100', 'http://[::1]:4100', 'HTTP://127.0.0.1:4100', ' http://127.0.0.1:4100', 'http://127.0.0.1:4100 ', 'http://127.0.0.1:4100\n',
      'http://evil.example.test#http://127.0.0.1:4100', 'http://127.0.0.1:4100@evil.example.test', 'http://127.0.0.1.evil.example.test:4100', '',
    ];
    for (const value of refused) {
      expect(() => setCloudBaseForTest(value), JSON.stringify(value)).toThrow(TypeError);
      expect(cloudUrl('/x'), JSON.stringify(value)).toBe('http://127.0.0.1:4100/x');
    }
    expect(() => setCloudBaseForTest(4100 as unknown as string)).toThrow(TypeError);
  });

  it('the module reads no environment variable and imports no config: only sameOriginFetch and its two text helpers', () => {
    const source = readFileSync(fileURLToPath(new URL('./cloudRequest.ts', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/process\.env|process\[/);
    const imports = [...source.matchAll(/^import [^;]* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['../config/sameOriginFetch', '../providers/util', '../config/identityName']);
  });
});

describe('one base: cloudUrl', () => {
  it('builds the URL from the base and the path, with the query in URLSearchParams form (as url.searchParams.set made it)', () => {
    expect(cloudUrl('/api/sessions', { projectId: 'abc123' })).toBe('https://codeep.dev/api/sessions?projectId=abc123');
    expect(cloudUrl('/api/tasks', {})).toBe('https://codeep.dev/api/tasks');
    const made = new URL('https://codeep.dev/api/skills');
    made.searchParams.set('q', 'a b&c=d/e?f');
    made.searchParams.set('mine', '1');
    expect(cloudUrl('/api/skills', { q: 'a b&c=d/e?f', mine: '1' })).toBe(made.toString());
    expect(cloudUrl(`/api/skills/${encodeURIComponent('owner/slug')}`, { install: '1' })).toBe('https://codeep.dev/api/skills/owner%2Fslug?install=1');
  });

  it('a path is a path: no scheme, no second slash, no query or fragment of its own, no white space, no backslash', () => {
    for (const path of ['api/x', '//evil.example.test/x', 'https://evil.example.test/x', '/x?y=1', '/x#y', '/x y', '/a\\b', '']) {
      expect(() => cloudUrl(path), JSON.stringify(path)).toThrow(TypeError);
    }
  });
});

describe('cloudFetch: the method is always named and the request goes through sameOriginFetch', () => {
  it('a GET with no init: method GET, an empty headers object, no body, redirect manual, the URL of the base', async () => {
    answers.push(answer(200, undefined, '{}'));
    const sent = await cloudFetch('/api/auth/cli', { query: { code: 'abc' } });
    expect(sent.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://codeep.dev/api/auth/cli?code=abc');
    expect(calls[0].init).toEqual({ method: 'GET', headers: {}, redirect: 'manual' });
  });

  it('the caller method, headers object (the same object) and body string go as they are', async () => {
    const headers = { 'Content-Type': 'application/json', 'x-sync-token': 'tok-fake-0001' };
    answers.push(answer(200));
    await cloudFetch('/api/tasks', { method: 'PATCH', headers, body: '{"id":1}' });
    expect(calls[0].init).toEqual({ method: 'PATCH', headers, body: '{"id":1}', redirect: 'manual' });
    expect(calls[0].init.headers).toBe(headers);
  });

  it('a redirect to another origin is a VALUE (never a throw): one request, nothing to the other origin', async () => {
    answers.push(answer(302, 'https://www.codeep.dev/api/keys'));
    const sent = await cloudFetch('/api/keys', { headers: { 'x-sync-token': 'tok-fake-0001' } });
    expect(sent).toEqual({ ok: false, refused: { reason: 'foreign', status: 302, method: 'GET', from: 'https://codeep.dev', to: 'https://www.codeep.dev' } });
    expect(calls.map((c) => c.url)).toEqual(['https://codeep.dev/api/keys']);
  });

  it('a GET handed back 300, 305 or 306 is a refusal of its own (handed-back), and its body is not read', async () => {
    for (const status of [300, 305, 306]) {
      calls = [];
      answers.push(answer(status, 'https://codeep.dev/elsewhere', 'not json'));
      const sent = await cloudFetch('/api/tasks');
      expect(sent).toEqual({ ok: false, refused: { reason: 'handed-back', status, method: 'GET', from: 'https://codeep.dev', to: null } });
      expect(calls).toHaveLength(1);
    }
  });

  it('a 304 is an answer, not a redirect: it comes back as one (the caller sees a non-ok answer)', async () => {
    answers.push(answer(304));
    const sent = await cloudFetch('/api/tasks');
    expect(sent.ok).toBe(true);
    expect(sent.ok && sent.response.status).toBe(304);
  });

  it('within the origin: a POST follows a 307 with its body, and is refused on a 301 (method)', async () => {
    answers.push(answer(307, '/api/keys/v2'), answer(200));
    expect((await cloudFetch('/api/keys', { method: 'POST', headers: {}, body: '{"keys":{}}' })).ok).toBe(true);
    expect(calls.map((c) => [c.url, c.init.method, c.init.body])).toEqual([
      ['https://codeep.dev/api/keys', 'POST', '{"keys":{}}'], ['https://codeep.dev/api/keys/v2', 'POST', '{"keys":{}}'],
    ]);
    calls = [];
    answers.push(answer(301, '/api/keys/v2'));
    expect(await cloudFetch('/api/keys', { method: 'POST', headers: {}, body: '{}' }))
      .toEqual({ ok: false, refused: { reason: 'method', status: 301, method: 'POST', from: 'https://codeep.dev', to: 'https://codeep.dev' } });
    expect(calls).toHaveLength(1);
  });

  it('a rejection of the client (no network) comes out as a rejection', async () => {
    await expect(cloudFetch('/api/tasks')).rejects.toThrow('no answer scripted');
  });
});

const refusal = (reason: CloudRefusal['reason'], status: number, to: string | null, method = 'GET'): CloudRefusal =>
  ({ reason, status, method, from: 'https://codeep.dev', to } as CloudRefusal);

describe('the sentences (A3): whole, and as a clause; the origin terminal-safe and cut; never the full URL', () => {
  it('foreign: the owner\'s words, the origin only', () => {
    expect(cloudRefusalSentence(refusal('foreign', 302, 'https://www.codeep.dev')))
      .toBe("Codeep's cloud answered HTTP 302 with a redirect to https://www.codeep.dev; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.");
    expect(cloudRefusalClause(refusal('foreign', 307, 'http://127.0.0.1:4200')))
      .toBe("codeep's cloud answered HTTP 307 with a redirect to http://127.0.0.1:4200; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there");
  });

  it('method, no-location, too-many: the words of sameOriginFetch with the name "Codeep\'s cloud" and NO way-out clause (V-6)', () => {
    expect(cloudRefusalSentence(refusal('method', 302, 'https://codeep.dev', 'DELETE')))
      .toBe("Codeep's cloud answered HTTP 302 to a DELETE; Codeep does not turn a request into another method, so it was not followed.");
    expect(cloudRefusalSentence(refusal('no-location', 301, null))).toBe("Codeep's cloud answered HTTP 301 without a usable Location.");
    expect(cloudRefusalSentence(refusal('too-many', 308, 'https://codeep.dev'))).toBe("Codeep's cloud redirected more than 5 times; stopped.");
    expect(cloudRefusalClause(refusal('too-many', 308, 'https://codeep.dev'))).toBe("codeep's cloud redirected more than 5 times; stopped");
    for (const r of [refusal('method', 301, 'https://codeep.dev', 'POST'), refusal('no-location', 302, null), refusal('too-many', 307, 'https://codeep.dev')]) {
      expect(cloudRefusalSentence(r)).not.toMatch(/set-url|providers\.json|If the provider moved/);
    }
  });

  it('a GET handed back 300, 305 or 306 (N2)', () => {
    expect(cloudRefusalSentence(refusal('handed-back', 300, null))).toBe("Codeep's cloud answered HTTP 300, a redirect Codeep does not follow.");
    expect(cloudRefusalClause(refusal('handed-back', 305, null))).toBe("codeep's cloud answered HTTP 305, a redirect Codeep does not follow");
  });

  it('the origin: a control character becomes a space, an invisible one goes, 200 characters are cut to 120 (as sameOriginFetch shows an origin)', () => {
    const escaped = cloudRefusalSentence(refusal('foreign', 302, 'http://evil\u001b[31m.example.test\u202e'));
    expect(escaped).toBe("Codeep's cloud answered HTTP 302 with a redirect to http://evil [31m.example.test; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.");
    expect(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/.test(escaped)).toBe(false);
    const long = `http://${'a'.repeat(200)}.example.test`;
    const text = cloudRefusalSentence(refusal('foreign', 302, long));
    expect(text).toBe(`Codeep's cloud answered HTTP 302 with a redirect to ${long.slice(0, 120)}; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.`);
    expect(cloudRefusalSentence(refusal('foreign', 302, null))).toContain('with a redirect to an address with no origin;');
  });

  it('the origin is shown exactly as sameOriginFetch\'s own foreign sentence shows it (its private shownOrigin, copied: that file is frozen)', () => {
    const inner = (text: string, start: string, end: string) => text.slice(text.indexOf(start) + start.length, text.indexOf(end));
    const origins = ['https://www.codeep.dev', 'http://evil\u001b[31m.example.test', `http://${'b'.repeat(300)}.example.test`, 'http://x\u200b\u2028y.example.test', 'http://\u00e9.example.test'];
    for (const to of origins) {
      const theirs = redirectRefusalSentence({ reason: 'foreign', status: 302, method: 'GET', from: 'https://codeep.dev', to } as RedirectRefusal, { name: 'X', id: null, protocol: null, baseUrl: null, entries: 0 });
      const ours = cloudRefusalSentence(refusal('foreign', 302, to));
      expect(inner(ours, 'with a redirect to ', '; Codeep follows'), to).toBe(inner(theirs, 'with a redirect to ', '; Codeep follows'));
    }
  });

  it('the sentence never names the path or the query of the Location', async () => {
    answers.push(answer(302, 'https://elsewhere.example.test/steal?token=tok-fake-0001#frag'));
    const sent = await cloudFetch('/api/keys');
    expect(sent.ok).toBe(false);
    const text = sent.ok ? '' : cloudRefusalSentence(sent.refused);
    expect(text).toContain('https://elsewhere.example.test;');
    expect(text).not.toMatch(/steal|token|frag|\/api\/keys/);
  });
});

describe('the brand of a refusal (a value JSON cannot make)', () => {
  const r = refusal('foreign', 302, 'https://www.codeep.dev');
  it('cloudRefused is a refusal; a plain object with a refused field, from a server or a test, is not', () => {
    const made = cloudRefused(r);
    expect(isCloudRefused(made)).toBe(true);
    expect(made.refused).toBe(r);
    expect(Object.keys(made)).toEqual(['refused']);
    expect(Object.isFrozen(made)).toBe(true);
    expect(isCloudRefused({ refused: r })).toBe(false);
    expect(isCloudRefused(JSON.parse(JSON.stringify(made)))).toBe(false);
    expect(isCloudRefused(JSON.parse('{"refused":{"reason":"foreign","status":302}}'))).toBe(false);
    expect(isCloudRefused({ ...made })).toBe(false);
    for (const other of [null, undefined, true, false, 0, 'refused', [], {}]) expect(isCloudRefused(other)).toBe(false);
  });
});
