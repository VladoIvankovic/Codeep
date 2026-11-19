/**
 * Step 3.5c4a (N-7), the proof table of Codeep's cloud: every KIND of cloud request (a GET with the sync token, a POST with a body, the PUT and the poll of
 * `codeep account`, a PATCH, a DELETE with and without a body), driven through the functions the program calls, against two servers on 127.0.0.1 (different
 * ports are different origins). The cloud's base is A, set through the test seam (setCloudBaseForTest takes only http://127.0.0.1:<port>). A answers a
 * redirect to B; B must receive NOTHING, A exactly the requests counted, nothing is stored (the sync token, a key), and the sentence names B's origin only.
 * B answers what WOULD be stored if its answer were read as the cloud's (a key, a sync token), so a request that reached B shows twice.
 *
 * Nothing leaves the machine: the global fetch is wrapped so that a request to any host but 127.0.0.1 is recorded and refused before it is made, and the
 * afterEach fails a test that made one. The servers are closed in `finally`, the seam is reset there too. No browser is started: child_process.spawn (what
 * codeepCloud's openBrowser calls) is a mock in this file, and the tests that reach the browser step say what the mock was given. The poll of `codeep account`
 * runs on fake setTimeout and Date (the sleeps of 2 s), with every wait bounded by real time (performance.now, not faked).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return { ...original, spawn: vi.fn(() => ({ unref: () => {} })) };
});

import { spawn } from 'child_process';
import { clearApiKey, config, loadStoredApiKey, setApiKey } from '../config/index';
import { cloudRefused, cloudRefusalSentence, isCloudRefused, setCloudBaseForTest } from './cloudRequest';
import {
  ensureDeviceRegistered, fetchTasks, markTaskDone, pullKeys, pullLearning, purgeKeys, pushKeys, reportStatsAsync, runAccountFlow, syncSessionAsync,
} from './codeepCloud';
import { runAccountPush, runAccountSync } from './accountSync';
import { unpublishBundle } from './skillBundlesCloud';

vi.setConfig({ testTimeout: 20_000 });

const TOKEN = 'tok-fake-sync-0001';
const DASH = String.fromCodePoint(0x2014);

interface Seen { method: string; url: string; token: unknown; body: string }
/** An answer of a server; `drop` destroys the socket instead, so the client's fetch rejects (a network error, not an answer). */
interface Answer { status: number; headers?: Record<string, string>; body?: string; drop?: boolean }
type Script = (seen: Seen) => Answer | null;
interface Pair { a: string; b: string; atA: Seen[]; atB: Seen[]; script: { a: Script | null } }

/** What A answers when the test's script says nothing: a plain success with every list empty. */
const A_DEFAULT: Answer = { status: 200, body: JSON.stringify({ ok: true, keys: {}, tasks: [], sessions: [], items: {} }) };

/** What B answers if it is ever reached: what would be stored if its answer were taken for the cloud's. */
function bAnswer(seen: Seen): Answer {
  const path = seen.url.split('?')[0];
  if (path === '/api/keys') return { status: 200, body: JSON.stringify({ ok: true, keys: { openai: 'sk-fake-from-B-0001' } }) };
  if (path === '/api/auth/cli') return { status: 200, body: JSON.stringify({ status: 'authorized', github_id: 'gh-from-B', username: 'from-b', sync_token: 'tok-fake-from-B' }) };
  return { status: 200, body: JSON.stringify({ ok: true, keys: {}, tasks: [], sessions: [], items: {} }) };
}

function recordingServer(seen: Seen[], answer: (s: Seen) => Answer): Server {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const s: Seen = { method: String(req.method), url: String(req.url), token: req.headers['x-sync-token'], body };
      seen.push(s);
      const a = answer(s);
      if (a.drop) { req.socket.destroy(); return; }
      res.writeHead(a.status, { 'content-type': 'application/json', ...(a.headers ?? {}) });
      res.end(a.body ?? '');
    });
  });
}

const listen = (server: Server): Promise<number> => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    server.removeListener('error', reject);
    resolve((server.address() as { port: number }).port);
  });
});

/** A (the cloud, through the seam) and B on 127.0.0.1 for the length of `body`; both closed and the seam reset in `finally`. */
async function withPair(body: (p: Pair) => Promise<void>): Promise<void> {
  const atA: Seen[] = [];
  const atB: Seen[] = [];
  const script: { a: Script | null } = { a: null };
  const a = recordingServer(atA, (s) => script.a?.(s) ?? A_DEFAULT);
  const b = recordingServer(atB, bAnswer);
  try {
    const aPort = await listen(a);
    const bPort = await listen(b);
    const pair: Pair = { a: `http://127.0.0.1:${aPort}`, b: `http://127.0.0.1:${bPort}`, atA, atB, script };
    setCloudBaseForTest(pair.a);
    await body(pair);
  } finally {
    setCloudBaseForTest(null);
    for (const s of [a, b]) { s.closeAllConnections(); s.close(); }
  }
}

/** Every request whose method is `method` (all when null) is answered `status` with a Location of `location` (made from the request's own path). */
const redirectAll = (status: number, to: (path: string) => string, method: string | null = null): Script =>
  (s) => (method === null || s.method === method ? { status, headers: { location: to(s.url.split('?')[0]) } } : null);

/** The sentences, written out (not made by the code under test). */
const foreign = (status: number, to: string): string =>
  `Codeep's cloud answered HTTP ${status} with a redirect to ${to}; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.`;
const methodSentence = (status: number, method: string): string =>
  `Codeep's cloud answered HTTP ${status} to a ${method}; Codeep does not turn a request into another method, so it was not followed.`;
const handedBack = (status: number): string => `Codeep's cloud answered HTTP ${status}, a redirect Codeep does not follow.`;
const clause = (sentence: string): string => sentence.charAt(0).toLowerCase() + sentence.slice(1, -1);

const sentenceOf = (value: unknown): string => (isCloudRefused(value) ? cloudRefusalSentence(value.refused) : `not a refusal: ${JSON.stringify(value)}`);

// ---------------------------------------------------------------- the network guard, the output, the config

const realFetch = globalThis.fetch;
const offMachine: string[] = [];
let printed: string[] = [];
const SAVED_KEYS = ['syncToken', 'githubId', 'githubUsername', 'syncKeysToCloud', 'telemetry'] as const;
const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void; delete(key: string): void };
let saved: Array<readonly [string, unknown]> = [];

/** Waits, bounded by REAL time (performance.now is not faked), until `done()` holds; one turn of the event loop per check so that real I/O runs. */
async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const end = performance.now() + ms;
  while (!done() && performance.now() < end) await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  offMachine.length = 0;
  printed = [];
  saved = SAVED_KEYS.map((key) => [key, store.get(key)] as const);
  config.set('syncToken', TOKEN);
  config.set('githubId', 'gh-fake-1');
  config.set('syncKeysToCloud', false);
  vi.stubEnv('CODEEP_NO_KEY_SYNC', '');
  vi.stubEnv('CODEEP_NO_TELEMETRY', '');
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.stubEnv('CI', '');
  vi.mocked(spawn).mockClear();
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(`log:${args.join(' ')}`); });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { printed.push(`error:${args.join(' ')}`); });
  vi.spyOn(process.stdout, 'write').mockImplementation(((text: unknown) => { printed.push(`write:${String(text)}`); return true; }) as never);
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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setCloudBaseForTest(null);
  for (const [key, value] of saved) {
    if (value === undefined) store.delete(key); else store.set(key, value);
  }
  expect(offMachine, 'a request to a host other than 127.0.0.1').toEqual([]);
});

// ---------------------------------------------------------------- every kind of call: a redirect to another origin

describe('a redirect to another origin is refused for every kind of cloud request: B receives nothing, A one request, the sentence names B', () => {
  for (const status of [302, 307]) {
    it(`GET with the sync token (pullKeys, through the retry; fetchTasks, direct): ${status}`, async () => {
      await withPair(async (p) => {
        p.script.a = redirectAll(status, (path) => `${p.b}${path}`);
        const keys = await pullKeys();
        expect(sentenceOf(keys)).toBe(foreign(status, p.b));
        const tasks = await fetchTasks('proj', 'pid-1');
        expect(sentenceOf(tasks)).toBe(foreign(status, p.b));
        expect(p.atA).toEqual([
          { method: 'GET', url: '/api/keys', token: TOKEN, body: '' },
          { method: 'GET', url: '/api/tasks?projectId=pid-1', token: TOKEN, body: '' },
        ]);
        expect(p.atB).toEqual([]);
      });
    });

    it(`POST with a body (pushKeys: the provider keys stay home): ${status}`, async () => {
      await withPair(async (p) => {
        p.script.a = redirectAll(status, (path) => `${p.b}${path}`);
        const pushed = await pushKeys({ openai: 'sk-fake-push-0001' });
        expect(sentenceOf(pushed)).toBe(foreign(status, p.b));
        expect(p.atA).toEqual([{ method: 'POST', url: '/api/keys', token: TOKEN, body: JSON.stringify({ keys: { openai: 'sk-fake-push-0001' } }) }]);
        expect(p.atB).toEqual([]);
      });
    });

    it(`PATCH (markTaskDone): ${status}`, async () => {
      await withPair(async (p) => {
        p.script.a = redirectAll(status, (path) => `${p.b}${path}`);
        expect(sentenceOf(await markTaskDone(7))).toBe(foreign(status, p.b));
        expect(p.atA).toEqual([{ method: 'PATCH', url: '/api/tasks', token: TOKEN, body: JSON.stringify({ id: 7, status: 'done' }) }]);
        expect(p.atB).toEqual([]);
      });
    });

    it(`DELETE without a body (unpublishBundle) and with one (purgeKeys): ${status}`, async () => {
      await withPair(async (p) => {
        p.script.a = redirectAll(status, (path) => `${p.b}${path}`);
        const unpublished = await unpublishBundle('owner/slug');
        expect(unpublished.ok).toBe(false);
        expect(unpublished.error).toBe(foreign(status, p.b));
        expect(unpublished.refused).toMatchObject({ reason: 'foreign', status, method: 'DELETE', to: p.b });
        expect(sentenceOf(await purgeKeys())).toBe(foreign(status, p.b));
        expect(p.atA).toEqual([
          { method: 'DELETE', url: '/api/skills/owner%2Fslug', token: TOKEN, body: '' },
          { method: 'DELETE', url: '/api/keys', token: TOKEN, body: JSON.stringify({ all: true }) },
        ]);
        expect(p.atB).toEqual([]);
      });
    });

    it(`PUT of codeep account (:50): ${status}: the whole sentence on stderr, no browser, no poll, no sync token`, async () => {
      config.set('syncToken', '');
      await withPair(async (p) => {
        p.script.a = redirectAll(status, (path) => `${p.b}${path}`);
        expect(await runAccountFlow()).toBe(false);
        expect(p.atA.map((s) => [s.method, s.url.split('?')[0]])).toEqual([['PUT', '/api/auth/cli']]);
        expect(p.atB).toEqual([]);
        expect(printed).toEqual([`error:\n  ${foreign(status, p.b)}\n`]);
        expect(spawn).not.toHaveBeenCalled();
        expect(config.get('syncToken')).toBe('');
        expect(config.get('githubId')).toBe('gh-fake-1');
      });
    });

    it(`the poll of codeep account (:89, no init): ${status}: the poll ENDS at the first refusal, the sync token is not stored`, async () => {
      config.set('syncToken', '');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      await withPair(async (p) => {
        p.script.a = (s) => (s.method === 'PUT' ? { status: 200, body: '{}' } : { status, headers: { location: `${p.b}/api/auth/cli` } });
        let settled = false;
        const flow = runAccountFlow().then((linked) => { settled = true; return linked; });
        // the PUT is answered and the browser step is passed (the mock got it): the flow now sleeps 2 s on the fake clock
        await until(() => vi.mocked(spawn).mock.calls.length === 1);
        expect(vi.isMockFunction(spawn)).toBe(true);
        const [command, args] = vi.mocked(spawn).mock.calls[0] as unknown as [string, string[]];
        expect(['open', 'xdg-open', 'start']).toContain(command);
        expect(args).toHaveLength(1);
        expect(args[0]).toMatch(new RegExp(`^${p.a.replace(/[.]/g, '\\.')}/auth/cli\\?code=[0-9a-f]{48}$`));
        await vi.advanceTimersByTimeAsync(2_000);
        await until(() => settled);
        expect(settled, 'the poll ended at the refusal').toBe(true);
        expect(await flow).toBe(false);
        expect(printed.filter((line) => line.startsWith('error:'))).toEqual([`error:\n\n  ${foreign(status, p.b)}\n`]);
        // five more minutes of the fake clock: no second poll
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        await until(() => false, 200);
        expect(p.atA.map((s) => [s.method, s.url.split('?')[0]])).toEqual([['PUT', '/api/auth/cli'], ['GET', '/api/auth/cli']]);
        expect(p.atA[1].url).toBe(`/api/auth/cli?code=${new URL(args[0]).searchParams.get('code')}`);
        expect(p.atB).toEqual([]);
        expect(config.get('syncToken')).toBe('');
        expect(config.get('githubId')).toBe('gh-fake-1');
        expect(printed.some((line) => line.includes('Timed out'))).toBe(false);
      });
    });
  }
});

describe('codeep account, the console surface: the origin of a real Location of 200 characters is cut to 120', () => {
  it('the PUT redirected to a host of 200 characters', async () => {
    config.set('syncToken', '');
    await withPair(async (p) => {
      const host = `${'e'.repeat(200)}.example.test`;
      p.script.a = () => ({ status: 302, headers: { location: `http://${host}/api/auth/cli?code=steal` } });
      expect(await runAccountFlow()).toBe(false);
      expect(printed).toEqual([`error:\n  ${foreign(302, `http://${host}`.slice(0, 120))}\n`]);
      expect(printed.join('')).not.toMatch(/steal|e{121}/);
      expect(spawn).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------- within the origin

describe('within the origin: 307 and 308 keep the method and body, a method with a body is refused on 301/302/303, a GET follows 302 and is handed 300 back', () => {
  it('a POST 307 is followed with its body (pushKeys)', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.url === '/api/keys' ? { status: 307, headers: { location: '/api/keys/v2' } } : null);
      expect(await pushKeys({ openai: 'sk-fake-push-0002' })).toBe(true);
      const body = JSON.stringify({ keys: { openai: 'sk-fake-push-0002' } });
      expect(p.atA).toEqual([{ method: 'POST', url: '/api/keys', token: TOKEN, body }, { method: 'POST', url: '/api/keys/v2', token: TOKEN, body }]);
      expect(p.atB).toEqual([]);
    });
  });

  it('a POST 301 is refused (method): one request, its sentence', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.url === '/api/keys' ? { status: 301, headers: { location: '/api/keys/v2' } } : null);
      expect(sentenceOf(await pushKeys({ openai: 'sk-fake-push-0003' }))).toBe(methodSentence(301, 'POST'));
      expect(p.atA.map((s) => s.url)).toEqual(['/api/keys']);
    });
  });

  it('a DELETE 302 is refused (method), with a body and without one', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.method === 'DELETE' && !s.url.endsWith('/v2') ? { status: 302, headers: { location: `${s.url}/v2` } } : null);
      expect(sentenceOf(await purgeKeys())).toBe(methodSentence(302, 'DELETE'));
      const unpublished = await unpublishBundle('owner/slug');
      expect(unpublished.error).toBe(methodSentence(302, 'DELETE'));
      expect(p.atA.map((s) => [s.method, s.url])).toEqual([['DELETE', '/api/keys'], ['DELETE', '/api/skills/owner%2Fslug']]);
    });
  });

  it('a GET 302 is followed, with the sync token, and its answer is read', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.url === '/api/keys' ? { status: 302, headers: { location: '/api/keys/v2' } }
        : { status: 200, body: JSON.stringify({ ok: true, keys: { openai: 'sk-fake-moved-0001' } }) });
      expect(await pullKeys()).toEqual({ openai: 'sk-fake-moved-0001' });
      expect(p.atA).toEqual([{ method: 'GET', url: '/api/keys', token: TOKEN, body: '' }, { method: 'GET', url: '/api/keys/v2', token: TOKEN, body: '' }]);
    });
  });

  it('a GET answered 300 is a failure with the N2 sentence, one request, not retried (pullKeys) and not read as tasks (fetchTasks)', async () => {
    await withPair(async (p) => {
      p.script.a = () => ({ status: 300, headers: { location: '/elsewhere' }, body: '{"ok":true,"keys":{"openai":"sk-fake-300"},"tasks":[]}' });
      expect(sentenceOf(await pullKeys())).toBe(handedBack(300));
      expect(sentenceOf(await fetchTasks())).toBe(handedBack(300));
      expect(p.atA.map((s) => s.url)).toEqual(['/api/keys', '/api/tasks']);
    });
  });
});

// ---------------------------------------------------------------- the retry

describe('the retry of codeepCloud (fetchWithRetry) sends a refused request ONCE, not three times', () => {
  it('a refused redirect: one request (counted at A), for a GET and for a POST', async () => {
    await withPair(async (p) => {
      p.script.a = redirectAll(302, (path) => `${p.b}${path}`);
      await pullKeys();
      expect(p.atA).toHaveLength(1);
      await pushKeys({ openai: 'sk-fake-push-0004' });
      expect(p.atA).toHaveLength(2);
      expect(p.atB).toEqual([]);
    });
  });

  it('a GET handed back 300 and a 304: one request each (3.14.0 sent three)', async () => {
    await withPair(async (p) => {
      p.script.a = (s) => (s.url === '/api/keys' ? { status: 300, headers: { location: '/x' } } : { status: 304 });
      await pullKeys();
      expect(p.atA).toHaveLength(1);
      expect(await pullLearning()).toBeNull();
      expect(p.atA).toHaveLength(2);
    });
  });

  it('a 5xx is still retried: three requests, then no answer (null), as before; the bounds 500 and 599 are 5xx, 499 and 600 are sent once', async () => {
    for (const [status, requests] of [[500, 3], [599, 3], [499, 1], [600, 1]] as const) {
      await withPair(async (p) => {
        p.script.a = () => ({ status, body: '{}' });
        expect(await pullKeys(), `HTTP ${status}`).toBeNull();
        expect(p.atA, `HTTP ${status}`).toHaveLength(requests);
      });
    }
  });
});

// ---------------------------------------------------------------- silent calls

describe('the silent calls stay silent on a refusal: nothing printed, nothing sent to B, one request', () => {
  it('reportStatsAsync, syncSessionAsync, the start-up device heartbeat and pullLearning', async () => {
    config.set('telemetry', true);
    await withPair(async (p) => {
      p.script.a = redirectAll(302, (path) => `${p.b}${path}`);
      await reportStatsAsync({ model: 'm', provider: 'p', sessionId: 's-1', cliVersion: '4.0.0' });
      await syncSessionAsync({ sessionId: 's-1', messages: [{ role: 'user', content: 'hello' }] });
      ensureDeviceRegistered();
      await until(() => p.atA.length === 3);
      const learning = await pullLearning();
      expect(isCloudRefused(learning)).toBe(true);
      expect(p.atA.map((s) => [s.method, s.url])).toEqual([['POST', '/api/stats'], ['POST', '/api/sessions'], ['POST', '/api/auth/cli/device'], ['GET', '/api/sync/learning']]);
      expect(p.atB).toEqual([]);
      expect(printed).toEqual([]);
    });
  });

  it('the device registration inside codeep account (:103): a refusal is silent, the link stands, the new token never reaches B', async () => {
    config.set('syncToken', '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await withPair(async (p) => {
      const linked = JSON.stringify({ status: 'authorized', github_id: 'gh-fake-2', username: 'fake-user', sync_token: 'tok-fake-linked-0001' });
      p.script.a = (s) => (s.method === 'PUT' ? { status: 200, body: '{}' }
        : s.url === '/api/auth/cli/device' ? { status: 302, headers: { location: `${p.b}/api/auth/cli/device` } }
          : { status: 200, body: linked });
      let settled = false;
      const flow = runAccountFlow().then((ok) => { settled = true; return ok; });
      await until(() => vi.mocked(spawn).mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(2_000);
      await until(() => settled);
      expect(await flow).toBe(true);
      expect(printed.filter((line) => line.startsWith('error:'))).toEqual([]);
      expect(printed.some((line) => line.includes("Codeep's cloud") || line.includes("codeep's cloud"))).toBe(false);
      expect(printed.some((line) => line.includes('Connected as @fake-user'))).toBe(true);
      expect(p.atA.map((s) => [s.method, s.url.split('?')[0]])).toEqual([['PUT', '/api/auth/cli'], ['GET', '/api/auth/cli'], ['POST', '/api/auth/cli/device']]);
      expect(p.atA[2].token).toBe('tok-fake-linked-0001');
      expect(p.atB).toEqual([]);
      expect(config.get('syncToken')).toBe('tok-fake-linked-0001');
      expect(config.get('githubId')).toBe('gh-fake-2');
    });
  });
});

// ---------------------------------------------------------------- the poll of codeep account: only a refusal ends it

/**
 * Runs `codeep account` against the pair's A with the 2 s sleeps on the fake clock: each time the poll sleeps (a fake timer is pending) the clock moves 2 s,
 * at most `maxTicks` times, until the flow settles. Returns what the flow returned; a flow that never settles fails here.
 */
async function accountFlow(maxTicks: number): Promise<boolean> {
  let settled = false;
  const flow = runAccountFlow().then((linked) => { settled = true; return linked; });
  await until(() => vi.mocked(spawn).mock.calls.length === 1);
  for (let ticks = 0; !settled && ticks < maxTicks; ticks += 1) {
    await until(() => settled || vi.getTimerCount() > 0);
    if (!settled) await vi.advanceTimersByTimeAsync(2_000);
  }
  await until(() => settled);
  expect(settled, 'the flow of codeep account settled').toBe(true);
  return flow;
}

const pollsAt = (seen: Seen[]): number => seen.filter((s) => s.method === 'GET' && s.url.split('?')[0] === '/api/auth/cli').length;

describe('the poll of codeep account polls on at every answer that is neither a refusal nor authorized with a sync token (as 3.14.0)', () => {
  it('500, a dropped connection, 404, 200 pending, authorized without a token, 403, then authorized: linked at the 7th poll', async () => {
    config.set('syncToken', '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await withPair(async (p) => {
      const polls: Answer[] = [
        { status: 500, body: JSON.stringify({ error: 'Server error' }) },
        { status: 200, drop: true },
        { status: 404, body: JSON.stringify({ error: 'Code not found' }) },
        { status: 200, body: JSON.stringify({ status: 'pending' }) },
        { status: 200, body: JSON.stringify({ status: 'authorized', github_id: 'gh-early', username: 'early' }) },
        { status: 403, body: JSON.stringify({ error: 'nope' }) },
        { status: 200, body: JSON.stringify({ status: 'authorized', github_id: 'gh-fake-7', username: 'fake-seven', sync_token: 'tok-fake-linked-0007' }) },
      ];
      p.script.a = (s) => (s.method === 'GET' && s.url.startsWith('/api/auth/cli?') ? polls[Math.min(pollsAt(p.atA), polls.length) - 1] : null);
      expect(await accountFlow(20)).toBe(true);
      expect(p.atA.map((s) => `${s.method} ${s.url.split('?')[0]}`)).toEqual([
        'PUT /api/auth/cli', ...Array.from({ length: 7 }, () => 'GET /api/auth/cli'), 'POST /api/auth/cli/device',
      ]);
      expect(p.atA[8].token).toBe('tok-fake-linked-0007');
      expect(p.atB).toEqual([]);
      expect(config.get('syncToken')).toBe('tok-fake-linked-0007');
      expect(config.get('githubId')).toBe('gh-fake-7');
      expect(printed.filter((line) => line === 'write:.')).toHaveLength(7);
      expect(printed.some((line) => line.includes('Connected as @fake-seven'))).toBe(true);
      expect(printed.filter((line) => line.startsWith('error:'))).toEqual([]);
      expect(printed.some((line) => line.includes('Timed out'))).toBe(false);
    });
  });

  it('authorized without a token, a dropped connection and 503 in turn until the time-out: 150 polls, Timed out, nothing stored, no device POST', async () => {
    config.set('syncToken', '');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await withPair(async (p) => {
      const polls: Answer[] = [
        { status: 200, body: JSON.stringify({ status: 'authorized', github_id: 'gh-no-token', username: 'no-token' }) },
        { status: 200, drop: true },
        { status: 503, body: JSON.stringify({ error: 'down' }) },
      ];
      p.script.a = (s) => (s.method === 'GET' && s.url.startsWith('/api/auth/cli?') ? polls[(pollsAt(p.atA) - 1) % polls.length] : null);
      expect(await accountFlow(400)).toBe(false);
      expect(pollsAt(p.atA)).toBe(150);
      expect(p.atA.filter((s) => s.url.split('?')[0] !== '/api/auth/cli')).toEqual([]);
      expect(p.atB).toEqual([]);
      expect(printed.some((line) => line.includes('Timed out'))).toBe(true);
      expect(printed.some((line) => line.includes('Connected as'))).toBe(false);
      expect(printed.filter((line) => line.startsWith('error:'))).toEqual([]);
      expect(config.get('syncToken')).toBe('');
      expect(config.get('githubId')).toBe('gh-fake-1');
    });
  });
});

// ---------------------------------------------------------------- the account frames (accountSync): the clause form

/** The account command's output, as the terminal would show it. */
function terminal() {
  const out: string[] = [];
  return {
    io: { log: (line: string) => { out.push(`${line}\n`); }, write: (text: string) => { out.push(text); }, stdinIsTTY: false, stdoutIsTTY: false },
    text: () => out.join(''),
  };
}

describe('codeep account sync / push: a refusal is said in the clause form of the frame, and nothing is stored', () => {
  it('pull keys refused: "failed - <clause>.", exit 1, no key stored, nothing else pulled', async () => {
    await withPair(async (p) => {
      p.script.a = redirectAll(302, (path) => `${p.b}${path}`);
      const t = terminal();
      expect(await runAccountSync({ ...t.io, keys: true })).toBe(1);
      expect(t.text()).toContain(`  Pulling keys from codeep.dev... failed ${DASH} ${clause(foreign(302, p.b))}.\n\n`);
      expect(t.text()).not.toContain('Check your connection');
      expect(await loadStoredApiKey('openai', 'https://api.openai.com')).toBe('');
      expect(p.atA.map((s) => s.url)).toEqual(['/api/keys']);
      expect(p.atB).toEqual([]);
    });
  });

  it('push keys refused: "failed - <clause>.", not " done.", exit 1; the key never reaches B', async () => {
    config.set('syncKeysToCloud', true);
    await setApiKey('sk-fake-stored-0001', 'openai', 'https://api.openai.com');
    try {
      await withPair(async (p) => {
        p.script.a = redirectAll(307, (path) => `${p.b}${path}`);
        const t = terminal();
        expect(await runAccountPush(t.io)).toBe(1);
        expect(t.text()).toContain(`  Pushing 1 key to codeep.dev... failed ${DASH} ${clause(foreign(307, p.b))}.\n`);
        expect(t.text()).not.toContain(' done.');
        expect(p.atA[0]).toEqual({ method: 'POST', url: '/api/keys', token: TOKEN, body: JSON.stringify({ keys: { openai: 'sk-fake-stored-0001' } }) });
        expect(p.atB).toEqual([]);
      });
    } finally {
      await clearApiKey('openai');
    }
  });

  it('pull agents, custom commands and profile refused: "Could not pull <x> - <clause>." each (describeSyncFailure takes the whole failure)', async () => {
    await withPair(async (p) => {
      p.script.a = redirectAll(302, (path) => `${p.b}${path}`);
      const t = terminal();
      expect(await runAccountSync(t.io)).toBe(0);
      const c = clause(foreign(302, p.b));
      expect(t.text()).toContain(`  Could not pull agents ${DASH} ${c}.\n  Could not pull custom commands ${DASH} ${c}.\n  Could not pull your profile (about you) ${DASH} ${c}.\n`);
      expect(t.text()).not.toContain("couldn't reach");
      expect(p.atB).toEqual([]);
    });
  });

  it('push agents refused: "Could not push agents - <clause>.", exit 1', async () => {
    const dir = join(homedir(), '.codeep', 'personalities');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'helper.md'), '# helper\n');
    try {
      await withPair(async (p) => {
        p.script.a = redirectAll(308, (path) => `${p.b}${path}`);
        const t = terminal();
        expect(await runAccountPush(t.io)).toBe(1);
        expect(t.text()).toContain(`  Could not push agents ${DASH} ${clause(foreign(308, p.b))}.\n`);
        expect(p.atB).toEqual([]);
      });
    } finally {
      rmSync(join(dir, 'helper.md'), { force: true });
    }
  });

  it('a 200-character origin is cut to 120, a control character is not drawn (a refusal handed in: no real Location can carry one)', async () => {
    const long = `http://${'c'.repeat(200)}.example.test`;
    for (const [to, shown] of [[long, long.slice(0, 120)], ['http://evil\u001b]0;x\u0007.example.test', 'http://evil ]0;x .example.test']] as const) {
      const t = terminal();
      const refusal = { reason: 'foreign' as const, status: 302, method: 'GET', from: 'https://codeep.dev', to };
      expect(await runAccountSync({ ...t.io, keys: true, requests: { pullKeys: async () => cloudRefused(refusal) } })).toBe(1);
      expect(t.text()).toContain(`  Pulling keys from codeep.dev... failed ${DASH} codeep's cloud answered HTTP 302 with a redirect to ${shown}; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.\n`);
      expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(t.text())).toBe(false);
    }
  });

  it('a key list from the server that has a key named "refused" is a key list, not a refusal', async () => {
    const t = terminal();
    const nothing = async () => ({ ok: true as const, count: 0, removed: 0 });
    const requests = { pullKeys: async () => ({ refused: 'sk-fake-odd-0001' }), pullPersonalities: nothing, pullCommands: nothing, pullUserProfileResult: nothing };
    const code = await runAccountSync({ ...t.io, keys: true, requests });
    expect(code).toBe(0);
    expect(t.text()).toContain('Pulling keys from codeep.dev... synced 0 keys.');
    expect(t.text()).not.toContain("Codeep's cloud");
  });
});
