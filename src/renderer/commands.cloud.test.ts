/**
 * Step 3.5c4a (N-7, A3 "TUI"): the TUI commands that reach Codeep's cloud (/tasks, /skills, /cloud, /sync, /me sync), driven through handleCommand with a stub
 * app, against two servers on 127.0.0.1. The cloud's base is A (the test seam); A redirects to B. B must receive nothing, nothing is stored (a session, a
 * profile, a skill), and the refusal is said as a SYSTEM MESSAGE with the whole sentence (a toast would cut it at the status bar) where the command answers
 * alone, and as the clause of its line where the command's answer is a list of fragments (/sync, /me sync). /sync's pull of the profiles stays silent.
 *
 * Nothing leaves the machine: the global fetch is wrapped so that a request to any host but 127.0.0.1 is recorded and refused before it is made, and the
 * afterEach fails a test that made one. The servers are closed and the seam reset in `finally`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../utils/codeepCloud', async (importOriginal) => {
  const original = await importOriginal<typeof import('../utils/codeepCloud')>();
  // the real one, unless a test hands in a refusal no real Location can make (a control character in the origin)
  return { ...original, fetchTasks: vi.fn(original.fetchTasks) };
});

import { handleCommand, type AppCommandContext } from './commands';
import { config, deleteProfile, getSessionsDir, listProfiles, saveProfile } from '../config/index';
import { cloudRefused, setCloudBaseForTest } from '../utils/cloudRequest';
import { fetchTasks } from '../utils/codeepCloud';

vi.setConfig({ testTimeout: 20_000 });

const TOKEN = 'tok-fake-sync-0002';
const DASH = String.fromCodePoint(0x2014);
const CROSS = String.fromCodePoint(0x2717);

interface Seen { method: string; url: string; token: unknown; body: string }
interface Answer { status: number; headers?: Record<string, string>; body?: string }
type Script = (seen: Seen) => Answer | null;
interface Pair { a: string; b: string; atA: Seen[]; atB: Seen[]; script: { a: Script | null } }

const TASKS = { ok: true, tasks: [{ id: 5, project_name: 'proj', title: 'Fix the thing', description: null, type: 'task', status: 'pending' }] };
const SESSION = { sessionId: 'sess-a', sessionName: 'Remote work', projectName: 'proj', projectId: null, messageCount: 2, updatedAt: '2026-11-01T10:00:00.000Z' };

/** What B answers if it is ever reached: what would be stored if it were read as the cloud's. */
const B_ANSWER: Answer = {
  status: 200,
  body: JSON.stringify({
    ok: true, tasks: TASKS.tasks, sessions: [SESSION], profiles: { refused: { name: 'from-b' } },
    session: { ...SESSION, messages: [{ role: 'user', content: 'from B' }] },
    skill: { slug: 'from-b', body: 'from B' }, skills: [],
  }),
};

function recordingServer(seen: Seen[], answer: (s: Seen) => Answer): Server {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const s: Seen = { method: String(req.method), url: String(req.url), token: req.headers['x-sync-token'], body };
      seen.push(s);
      const a = answer(s);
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

async function withPair(body: (p: Pair) => Promise<void>): Promise<void> {
  const atA: Seen[] = [];
  const atB: Seen[] = [];
  const script: { a: Script | null } = { a: null };
  const a = recordingServer(atA, (s) => script.a?.(s) ?? { status: 200, body: '{"ok":true}' });
  const b = recordingServer(atB, () => B_ANSWER);
  try {
    const pair: Pair = { a: `http://127.0.0.1:${await listen(a)}`, b: `http://127.0.0.1:${await listen(b)}`, atA, atB, script };
    setCloudBaseForTest(pair.a);
    await body(pair);
  } finally {
    setCloudBaseForTest(null);
    for (const s of [a, b]) { s.closeAllConnections(); s.close(); }
  }
}

/** A redirect to B for every request that `when` picks; the rest is answered by `rest` (or a plain success). */
const toB = (p: Pair, status: number, when: (s: Seen) => boolean, rest: (s: Seen) => Answer | null = () => null): Script =>
  (s) => (when(s) ? { status, headers: { location: `${p.b}${s.url}` } } : rest(s));

const foreign = (status: number, to: string): string =>
  `Codeep's cloud answered HTTP ${status} with a redirect to ${to}; Codeep follows a redirect only within https://codeep.dev, so nothing was sent there.`;
const clause = (sentence: string): string => sentence.charAt(0).toLowerCase() + sentence.slice(1, -1);

// ---------------------------------------------------------------- the stub app, the guard, the config

let projectDir = '';
const realFetch = globalThis.fetch;
const offMachine: string[] = [];
const store = config as unknown as { get(key: string): unknown; set(key: string, value: unknown): void; delete(key: string): void };
let savedToken: unknown;

function makeCtx(onList?: (labels: string[], onPick: (i: number) => Promise<void>) => void) {
  const messages: { role: string; content: string }[] = [];
  const notices: string[] = [];
  const lists: string[][] = [];
  const app = {
    notify: vi.fn((m: string) => { notices.push(m); }),
    notifyWarn: vi.fn((m: string) => { notices.push(m); }),
    addMessage: vi.fn((m: { role: string; content: string }) => { messages.push(m); }),
    showConfirm: vi.fn(),
    showList: vi.fn((_title: string, labels: string[], onPick: (i: number) => Promise<void>) => { lists.push(labels); onList?.(labels, onPick); }),
    getMessages: () => [],
    setMessages: vi.fn(),
  };
  const ctx = {
    app,
    projectPath: projectDir,
    projectContext: { root: projectDir, name: 'proj' },
    hasWriteAccess: true,
    isAgentRunning: () => false,
    setAgentRunning: () => {},
    abortController: null,
    setAbortController: () => {},
    handleCommand: async () => {},
    sessionId: 'test-session',
    setSessionId: vi.fn(),
    setProjectContext: () => {},
    setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, messages, notices, lists };
}

/** Waits, bounded by real time, until `done()` holds (the /cloud pick runs after handleCommand returns). */
async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const end = performance.now() + ms;
  while (!done() && performance.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'codeep-cloud-commands-'));
  writeFileSync(join(projectDir, 'package.json'), '{}');
  offMachine.length = 0;
  savedToken = store.get('syncToken');
  config.set('syncToken', TOKEN);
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
  vi.unstubAllGlobals();
  setCloudBaseForTest(null);
  if (savedToken === undefined) store.delete('syncToken'); else store.set('syncToken', savedToken);
  rmSync(projectDir, { recursive: true, force: true });
  expect(offMachine, 'a request to a host other than 127.0.0.1').toEqual([]);
});

// ---------------------------------------------------------------- /tasks

describe('/tasks: a refused redirect is a system message with the whole sentence, never "Not linked", "Done", "Deleted" or "added"', () => {
  it('/tasks (the list, GET)', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 302, () => true);
      const { ctx, messages, notices } = makeCtx();
      await handleCommand('tasks', [], ctx);
      expect(messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(notices).toEqual([]);
      expect(p.atA.map((s) => s.method)).toEqual(['GET']);
      expect(p.atB).toEqual([]);
    });
  });

  it('/tasks done 1 (the PATCH refused after a good list)', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 307, (s) => s.method === 'PATCH', () => ({ status: 200, body: JSON.stringify(TASKS) }));
      const { ctx, messages, notices } = makeCtx();
      await handleCommand('tasks', ['done', '1'], ctx);
      expect(messages).toEqual([{ role: 'system', content: foreign(307, p.b) }]);
      expect(notices).toEqual([]);
      expect(p.atA.map((s) => s.method)).toEqual(['GET', 'PATCH']);
      expect(p.atB).toEqual([]);
    });
  });

  it('/tasks delete 1 (the DELETE with a body) and /tasks add (the POST): the two calls that had their own codeep.dev URL', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 302, (s) => s.method !== 'GET', () => ({ status: 200, body: JSON.stringify(TASKS) }));
      const deleting = makeCtx();
      await handleCommand('tasks', ['delete', '1'], deleting.ctx);
      expect(deleting.messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(deleting.notices).toEqual([]);
      const adding = makeCtx();
      await handleCommand('tasks', ['add', 'New', 'thing', '--bug'], adding.ctx);
      expect(adding.messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(adding.notices).toEqual([]);
      expect(p.atA.map((s) => [s.method, s.url])).toEqual([['GET', expect.stringMatching(/^\/api\/tasks\?projectId=/)], ['DELETE', '/api/tasks'], ['POST', '/api/tasks']]);
      expect(p.atA[1].body).toBe(JSON.stringify({ id: 5 }));
      expect(p.atA[1].token).toBe(TOKEN);
      expect(p.atB).toEqual([]);
    });
  });

  it('an origin of 200 characters (a real Location) is cut to 120; a control character (handed in) is not drawn', async () => {
    await withPair(async (p) => {
      const host = `${'d'.repeat(200)}.example.test`;
      p.script.a = () => ({ status: 302, headers: { location: `http://${host}/api/tasks` } });
      const { ctx, messages } = makeCtx();
      await handleCommand('tasks', [], ctx);
      expect(messages).toEqual([{ role: 'system', content: foreign(302, `http://${host}`.slice(0, 120)) }]);
    });
    vi.mocked(fetchTasks).mockResolvedValueOnce(cloudRefused({ reason: 'foreign', status: 308, method: 'GET', from: 'https://codeep.dev', to: 'http://x\u001b[2J\u009b.example.test' }));
    const { ctx, messages } = makeCtx();
    await handleCommand('tasks', [], ctx);
    expect(messages).toEqual([{ role: 'system', content: foreign(308, 'http://x [2J .example.test') }]);
  });
});

// ---------------------------------------------------------------- /skills

describe('/skills publish, install, browse and unpublish: the refusal is a system message, never "<x> failed: ..." in a toast', () => {
  it('each of the four, and install writes nothing', async () => {
    await withPair(async (p) => {
      const setup = makeCtx();
      await handleCommand('skills', ['create-bundle', 'my-skill'], setup.ctx);
      p.script.a = toB(p, 302, () => true);
      const runs: Array<[string[], string]> = [
        [['publish', 'my-skill'], 'POST'], [['install', 'owner/other-skill'], 'GET'], [['browse', 'lint'], 'GET'], [['unpublish', 'owner/my-skill'], 'DELETE'],
      ];
      for (const [args] of runs) {
        const { ctx, messages, notices } = makeCtx();
        await handleCommand('skills', args, ctx);
        expect(messages, args.join(' ')).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
        expect(notices.filter((n) => /failed/i.test(n)), args.join(' ')).toEqual([]);
      }
      expect(p.atA.map((s) => s.method)).toEqual(runs.map(([, method]) => method));
      expect(p.atA.map((s) => s.url)).toEqual(['/api/skills', '/api/skills/owner%2Fother-skill?install=1', '/api/skills?q=lint', '/api/skills/owner%2Fmy-skill']);
      expect(existsSync(join(projectDir, '.codeep', 'skills', 'other-skill'))).toBe(false);
      expect(existsSync(join(projectDir, '.codeep', 'skills', 'from-b'))).toBe(false);
      expect(p.atB).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------- /cloud

describe('/cloud: the list, the unscoped re-list, "Show all" and the pull: a system message, and no session is saved', () => {
  it('the first list refused', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 302, () => true);
      const { ctx, messages, notices } = makeCtx();
      await handleCommand('cloud', [], ctx);
      expect(messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(notices.filter((n) => /Not linked|No cloud sessions/.test(n))).toEqual([]);
      expect(p.atB).toEqual([]);
    });
  });

  it('an empty project list, then the unscoped re-list refused', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 307, (s) => s.url === '/api/sessions', () => ({ status: 200, body: JSON.stringify({ ok: true, sessions: [] }) }));
      const { ctx, messages, notices } = makeCtx();
      await handleCommand('cloud', [], ctx);
      expect(messages).toEqual([{ role: 'system', content: foreign(307, p.b) }]);
      expect(notices.filter((n) => /No cloud sessions/.test(n))).toEqual([]);
      expect(p.atA.map((s) => s.url)).toEqual([expect.stringMatching(/^\/api\/sessions\?projectId=/), '/api/sessions']);
      expect(p.atB).toEqual([]);
    });
  });

  it('"Show all" refused, and the pull of a picked session refused: nothing saved under .codeep/sessions', async () => {
    await withPair(async (p) => {
      p.script.a = toB(p, 302, (s) => !s.url.includes('projectId='), () => ({ status: 200, body: JSON.stringify({ ok: true, sessions: [SESSION] }) }));
      const all = makeCtx((labels, onPick) => { void onPick(labels.length - 1); });
      await handleCommand('cloud', [], all.ctx);
      await until(() => all.messages.length > 0);
      expect(all.messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(all.notices.filter((n) => /No other cloud sessions/.test(n))).toEqual([]);
      const pick = makeCtx((_labels, onPick) => { void onPick(0); });
      await handleCommand('cloud', [], pick.ctx);
      await until(() => pick.messages.length > 0);
      expect(pick.messages).toEqual([{ role: 'system', content: foreign(302, p.b) }]);
      expect(pick.notices.filter((n) => /Failed to pull/.test(n))).toEqual([]);
      const dir = getSessionsDir(projectDir);
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
      expect(p.atA.map((s) => s.url.replace(/projectId=[0-9a-f]+/, 'projectId=P'))).toEqual([
        '/api/sessions?projectId=P', '/api/sessions', '/api/sessions?projectId=P', '/api/sessions?id=sess-a',
      ]);
      expect(p.atB).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------- /sync and /me sync

describe('/sync and /me sync: the line of each refused push says the clause; the pull of the profiles stays silent and writes no file', () => {
  it('/sync: learning, profiles and profile lines with the clause, no "pushed", no profile file from a refusal', async () => {
    expect(saveProfile('cloud-test-profile')).toBe(true);
    const before = listProfiles();
    expect(before).toContain('cloud-test-profile');
    try {
      await withPair(async (p) => {
        p.script.a = toB(p, 302, () => true);
        const { ctx, messages } = makeCtx();
        await handleCommand('sync', [], ctx);
        expect(messages).toHaveLength(1);
        const c = clause(foreign(302, p.b));
        const text = messages[0].content;
        expect(text).toContain(`- ${CROSS} Failed to push learning preferences ${DASH} ${c}\n`);
        expect(text).toContain(`- ${CROSS} Failed to push profiles ${DASH} ${c}\n`);
        expect(text).toContain(`- ${CROSS} Failed to pull your profile (about you) ${DASH} ${c}`);
        expect(text).not.toMatch(/pushed|pulled/);
        expect(listProfiles()).toEqual(before);
        expect(p.atA.map((s) => [s.method, s.url])).toEqual([
          ['POST', '/api/sync/learning'], ['POST', '/api/sync/profiles'], ['GET', '/api/sync/profiles'], ['GET', '/api/sync/user-profile'],
        ]);
        expect(p.atB).toEqual([]);
      });
    } finally {
      deleteProfile('cloud-test-profile');
    }
  });

  it('/me sync: both lines with the clause (formatMeSyncReport takes the whole failure)', async () => {
    const profile = join(homedir(), '.codeep', 'profile.md');
    mkdirSync(join(homedir(), '.codeep'), { recursive: true });
    writeFileSync(profile, '# About me\n');
    try {
      await withPair(async (p) => {
        p.script.a = toB(p, 307, () => true);
        const { ctx, messages } = makeCtx();
        await handleCommand('me', ['sync'], ctx);
        expect(messages).toHaveLength(1);
        const c = clause(foreign(307, p.b));
        expect(messages[0].content).toContain(`${CROSS} Could not push your profile to the dashboard ${DASH} ${c}\n`);
        expect(messages[0].content).toContain(`${CROSS} Could not fetch your profile from the dashboard ${DASH} ${c}`);
        expect(p.atA.map((s) => [s.method, s.url])).toEqual([['POST', '/api/sync/user-profile'], ['GET', '/api/sync/user-profile']]);
        expect(p.atB).toEqual([]);
      });
    } finally {
      rmSync(profile, { force: true });
    }
  });
});
