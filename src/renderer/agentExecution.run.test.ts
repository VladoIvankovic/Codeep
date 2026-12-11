import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { fakeHome } = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const os = await import('node:os');
  return { fakeHome: fs.mkdtempSync(path.join(os.tmpdir(), 'codeep-agent-run-home-')) };
});

// ~/.codeep — custom skills, the config file — resolves to a scratch home.
// These tests used to install their fixture skills into the developer's real
// `~/.codeep/skills/`, where a crash between the write and the cleanup left
// a `/ship-it` behind in their own Codeep.
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, homedir: () => fakeHome };
});
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => fakeHome };
});

// executeAgentTask end to end, with the agent loop, the cloud and Telegram
// replaced: what is left is the renderer's own handling of a run.
vi.mock('../utils/agent', () => ({ runAgent: vi.fn() }));
vi.mock('../utils/telegramCredentials', () => ({ loadTelegramCredentials: vi.fn(async () => null) }));
// The phone's side of a confirmation, so what is sent to it can be read back.
// Everything else in the module (outcomeForAnswer, describePermissionOutcome)
// stays real — they decide what an answer means.
const phone = vi.hoisted(() => ({
  // Typed with ask()'s own signature so a call can be read argument by
  // argument — `reason` is the fifth.
  ask: vi.fn(async (
    _command: string,
    _toolName: string,
    _isDestructive: boolean,
    _signal?: AbortSignal,
    _reason?: string,
  ): Promise<null> => null),
}));
vi.mock('../utils/telegramApproval', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/telegramApproval')>();
  return {
    ...actual,
    TelegramApproval: class {
      ask = phone.ask;
      withdraw = async () => {};
    },
  };
});
vi.mock('../utils/telegramInbox', () => ({ takeRunFromPhone: vi.fn(() => false) }));
// What the run tells the desktop, recorded: the toasts and the status file
// have their own tests (desktopNotify.test.ts, omarchyStatus.test.ts); here it
// is the run's side of that conversation that is read.
const desktop = vi.hoisted(() => ({ ends: [] as Array<() => void> }));
vi.mock('./desktopAttention', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./desktopAttention')>()),
  runStarted: vi.fn(),
  runEnded: vi.fn(),
  waiting: vi.fn(() => {
    const end = vi.fn();
    desktop.ends.push(end);
    return end;
  }),
}));
vi.mock('../utils/git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/git')>()),
  isGitRepository: vi.fn(() => false),
}));
// A skill's prompt step asks chat(); the model's reply is scripted per test.
vi.mock('../api/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/index')>()),
  chat: vi.fn(),
}));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  autoSaveSession: vi.fn(() => true),
  getCurrentSessionId: vi.fn(() => 'global-current'),
}));

import { executeAgentTask, runAgentTask, runSkill, type AppExecutionContext, type AgentRunOutcome } from './agentExecution';
import { runAgent } from '../utils/agent';
import { chat } from '../api/index';
import { loadTelegramCredentials } from '../utils/telegramCredentials';
import { PROVIDER_KEY_WAIT_MS } from '../utils/boundedKeyWait';
import { takeRunFromPhone } from '../utils/telegramInbox';
import { autoSaveSession, config } from '../config/index';
import { recordTokenUsage } from '../utils/tokenTracker';
import type { App, ConfirmOptions } from './App';
import { handleInlineConfirmKey, confirmFooter } from './handlers';
import type { TrustBearingWrite } from '../utils/toolExecution';
import type { ProjectContext } from '../utils/project';
import { forgetSessionPermissions } from '../utils/permissionScope';
import { runEnded, runStarted, waiting } from './desktopAttention';

let root: string;
let messages: Array<{ role: string; content: string }>;

function fakeApp(): App {
  const app = {
    addMessage: (m: { role: string; content: string }) => { messages.push(m); },
    getMessages: () => messages,
    getChatHistory: () => [],
  };
  // Everything else the run touches is display state this test does not read.
  return new Proxy(app, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : () => {}),
  }) as unknown as App;
}

function makeCtx(overrides: Partial<AppExecutionContext> = {}): AppExecutionContext {
  let running = false;
  return {
    app: fakeApp(),
    projectPath: root,
    projectContext: { root, name: 'demo', type: 'node' } as unknown as ProjectContext,
    hasWriteAccess: true,
    isAgentRunning: () => running,
    setAgentRunning: (v) => { running = v; },
    abortController: null,
    setAbortController: () => {},
    handleCommand: async () => {},
    sessionDisplayName: 'demo run',
    ...overrides,
  };
}

// git is real in the skill tests below, and the hardening reads the config of
// the repository they build. Point git at a file that is not there, so a
// `commit.gpgsign` or a `core.hooksPath` in whoever's global config this runs
// under cannot decide what they assert.
const gitConfigEnvBefore = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_SYSTEM };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codeep-agent-run-'));
  process.env.GIT_CONFIG_GLOBAL = join(fakeHome, 'no-such-gitconfig');
  process.env.GIT_CONFIG_SYSTEM = join(fakeHome, 'no-such-gitconfig');
  messages = [];
  config.set('agentConfirmation', 'never');
  config.set('agentAutoCommit', false);
  vi.mocked(runAgent).mockReset();
  vi.mocked(autoSaveSession).mockClear();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(join(fakeHome, '.codeep', 'skills'), { recursive: true, force: true });
});

afterAll(() => {
  if (gitConfigEnvBefore.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = gitConfigEnvBefore.global;
  if (gitConfigEnvBefore.system === undefined) delete process.env.GIT_CONFIG_SYSTEM;
  else process.env.GIT_CONFIG_SYSTEM = gitConfigEnvBefore.system;
  rmSync(fakeHome, { recursive: true, force: true });
});

/** A custom skill in the scratch home, as `~/.codeep/skills/<name>.json`. */
function writeCustomSkill(
  name: string,
  steps: Array<{ type: string; content: string }>,
  extra: Record<string, unknown> = {},
): void {
  mkdirSync(join(fakeHome, '.codeep', 'skills'), { recursive: true });
  writeFileSync(
    join(fakeHome, '.codeep', 'skills', `${name}.json`),
    JSON.stringify({ name, description: 'custom skill', steps, ...extra }),
  );
}

describe('executeAgentTask tool previews', () => {
  it('shows a diff for writes and edits, not the raw file content', async () => {
    writeFileSync(join(root, 'a.txt'), 'one\ntwo\n');
    writeFileSync(join(root, 'b.txt'), 'alpha\nbeta\n');
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onToolCall?.({ tool: 'write_file', parameters: { path: 'a.txt', content: 'one\nTWO\n' } });
      opts?.onToolCall?.({ tool: 'edit_file', parameters: { path: 'b.txt', old_text: 'beta', new_text: 'BETA' } });
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });

    await executeAgentTask('change things', false, makeCtx());

    const write = messages.find(m => m.content.startsWith('**Write**'));
    expect(write?.content).toContain('**Write** `a.txt` (+1 -1)');
    expect(write?.content).toContain('```diff');
    expect(write?.content).toMatch(/^-\s*two$/m);

    const edit = messages.find(m => m.content.startsWith('**Edit**'));
    expect(edit?.content).toContain('**Edit** `b.txt` (+1 -1)');
    expect(edit?.content).toContain('```diff');
    expect(edit?.content).toMatch(/^-\s*beta$/m);
  });

  it('labels a new file as a create', async () => {
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onToolCall?.({ tool: 'write_file', parameters: { path: 'new.txt', content: 'hello\n' } });
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });

    await executeAgentTask('make a file', false, makeCtx());

    expect(messages.some(m => m.content.startsWith('**Create** `new.txt` (+1 -0)'))).toBe(true);
  });
});

// The run that ended on "Using write_file." — now on a plain line — must
// still list what it did under it, as any finished run does.
describe('a run whose model wrote no summary', () => {
  it('says so first, then that the steps and the files below are what it did', async () => {
    const line = 'The model ended the run without writing a summary.';
    vi.mocked(runAgent).mockResolvedValue({
      success: true,
      iterations: 26,
      endedWithoutSummary: true,
      actions: [
        { type: 'write', target: 'public/index.php', result: 'success', timestamp: 1 },
        { type: 'read', target: 'composer.json', result: 'success', timestamp: 2 },
      ],
      finalResponse: line,
      unstreamedText: line,
    });

    await executeAgentTask('make the site work', false, makeCtx());

    expect(messages.find(m => m.content.includes('**Agent completed**'))?.content).toBe([
      line,
      '',
      'What it did is listed below.',
      '',
      '**Agent completed** in 26 step(s)',
      '',
      '**Files changed:**',
      '  ✓ write: `public/index.php`',
      '',
      '1 other operation(s)',
            '',
            '1 file changed · Auto-verification: not run',
    ].join('\n'));
  });

  it('adds nothing to a run that has its summary', async () => {
    vi.mocked(runAgent).mockResolvedValue({ success: true, iterations: 1, actions: [], finalResponse: 'done' });

    await executeAgentTask('task', false, makeCtx());

    expect(messages.find(m => m.content.includes('**Agent completed**'))?.content).toBe('done\n\n**Agent completed** in 1 step(s)\n\nAuto-verification: not run');
  });
});

describe('executeAgentTask session identity', () => {
  it('saves the run under the conversation it belongs to', async () => {
    vi.mocked(runAgent).mockResolvedValue({ success: true, iterations: 1, actions: [], finalResponse: 'done' });

    await executeAgentTask('task', false, makeCtx({ sessionId: 'loaded-session' }));

    expect(autoSaveSession).toHaveBeenCalledWith(messages, root, 'loaded-session');
  });

  it('falls back to the global current session when the context has none', async () => {
    vi.mocked(runAgent).mockResolvedValue({ success: true, iterations: 1, actions: [], finalResponse: 'done' });

    await executeAgentTask('task', false, makeCtx());

    expect(autoSaveSession).toHaveBeenCalledWith(messages, root, 'global-current');
  });
});

describe('the usage ledger', () => {
  // ~/.codeep is the scratch home here, and the ledger is under it.
  const ledgerDir = join(fakeHome, '.codeep', 'usage');
  const ledgerLines = (): Array<Record<string, unknown>> => (existsSync(ledgerDir) ? readdirSync(ledgerDir) : [])
    .filter(name => name.endsWith('.jsonl'))
    .flatMap(name => readFileSync(join(ledgerDir, name), 'utf8').split('\n').filter(Boolean))
    .map(line => JSON.parse(line) as Record<string, unknown>);
  const prompts = () => ledgerLines().filter(line => line.k === 'p');
  /** A session id as the ledger keeps it. */
  const hashOf = (sessionId: string) => createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
  const done = { success: true, iterations: 1, actions: [], finalResponse: 'done' };

  beforeEach(() => {
    rmSync(ledgerDir, { recursive: true, force: true });
  });

  it('counts a run as one prompt, under its conversation, however many model calls it makes', async () => {
    vi.mocked(runAgent).mockImplementation(async () => {
      // The run asks the model on its own as it goes: the task, a "Continue."
      // nudge, a fix after a failed check. One prompt between them.
      for (let i = 0; i < 3; i++) recordTokenUsage({ promptTokens: 10, completionTokens: 5, totalTokens: 15 }, 'glm-5.3', 'z.ai');
      return { ...done, iterations: 3 };
    });

    await executeAgentTask('task', false, makeCtx({ sessionId: 'loaded-session' }));

    expect(prompts()).toEqual([{ t: expect.any(Number), k: 'p', s: hashOf('loaded-session'), src: 'tui' }]);
    expect(ledgerLines().filter(line => line.k === 'u')).toHaveLength(3);
  });

  it('counts a run under the global current session when the context has none', async () => {
    vi.mocked(runAgent).mockResolvedValue(done);
    await executeAgentTask('task', false, makeCtx());
    expect(prompts().map(line => line.s)).toEqual([hashOf('global-current')]);
  });

  it('counts each run, a second one included', async () => {
    vi.mocked(runAgent).mockResolvedValue(done);
    await executeAgentTask('first', false, makeCtx({ sessionId: 's' }));
    await executeAgentTask('second', false, makeCtx({ sessionId: 's' }));
    expect(prompts()).toHaveLength(2);
  });

  it('counts nothing for a run that never reaches the model', async () => {
    vi.mocked(runAgent).mockResolvedValue(done);
    // No project; another run going; the confirmation declined.
    await executeAgentTask('task', false, makeCtx({ projectContext: null }));
    const busy = makeCtx();
    busy.setAgentRunning(true);
    await executeAgentTask('task', false, busy);
    config.set('agentConfirmation', 'always');
    const declined = makeCtx();
    (declined.app as unknown as { showConfirm: unknown }).showConfirm = (o: { onCancel: () => void }) => o.onCancel();
    await runAgentTask('task', false, declined, () => null, () => {});

    expect(runAgent).not.toHaveBeenCalled();
    expect(prompts()).toEqual([]);
  });
});

describe('the outcome of a run', () => {
  const ended = (fields: Partial<Awaited<ReturnType<typeof runAgent>>>) =>
    ({ success: false, iterations: 1, actions: [], finalResponse: '', ...fields }) as Awaited<ReturnType<typeof runAgent>>;

  it('is what executeAgentTask resolves to', async () => {
    const cases: Array<[Partial<Awaited<ReturnType<typeof runAgent>>>, AgentRunOutcome]> = [
      [{ success: true }, 'success'],
      [{ aborted: true }, 'aborted'],
      [{ interrupted: 'iteration_limit' }, 'interrupted'],
      [{ error: 'boom' }, 'failed'],
    ];
    for (const [fields, expected] of cases) {
      vi.mocked(runAgent).mockResolvedValueOnce(ended(fields));
      expect(await executeAgentTask('task', false, makeCtx()), expected).toBe(expected);
    }
    vi.mocked(runAgent).mockRejectedValueOnce(new Error('network down'));
    expect(await executeAgentTask('task', false, makeCtx())).toBe('failed');
    expect(await executeAgentTask('task', false, makeCtx({ projectContext: null }))).toBe('not-started');
  });

  it('reaches runAgentTask\'s caller once the run has ended', async () => {
    vi.mocked(runAgent).mockResolvedValueOnce(ended({ success: true }));
    const onFinished = vi.fn();
    await runAgentTask('task', false, makeCtx(), () => null, () => {}, { onFinished });
    await vi.waitFor(() => expect(onFinished).toHaveBeenCalledWith('success'));
    expect(onFinished).toHaveBeenCalledTimes(1);
  });

  it('is not-started when runAgentTask refuses the run', async () => {
    const onFinished = vi.fn();
    await runAgentTask('task', false, makeCtx({ hasWriteAccess: false }), () => null, () => {}, { onFinished });
    expect(onFinished).toHaveBeenCalledWith('not-started');
    expect(runAgent).not.toHaveBeenCalled();
  });

  it('is not-started when the confirmation is declined', async () => {
    config.set('agentConfirmation', 'always');
    const onFinished = vi.fn();
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { onCancel: () => void }) => o.onCancel();
    await runAgentTask('task', false, ctx, () => null, () => {}, { onFinished });
    expect(onFinished).toHaveBeenCalledWith('not-started');
    expect(runAgent).not.toHaveBeenCalled();
  });
});

describe('Telegram key wait at agent startup', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('keeps approvals local for the run after timeout, even when the token arrives before a tool asks', async () => {
    config.set('agentConfirmation', 'dangerous');
    let finish!: (value: NonNullable<Awaited<ReturnType<typeof loadTelegramCredentials>>>) => void;
    vi.mocked(loadTelegramCredentials).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(takeRunFromPhone).mockReturnValueOnce(true); // would normally send a finish notice
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    phone.ask.mockClear();
    const ctx = makeCtx();
    const confirm = vi.fn((q: ConfirmOptions) => q.onCancel?.());
    ctx.app.showConfirm = confirm;
    let answer: unknown;
    vi.mocked(runAgent).mockImplementationOnce(async (_task, _ctx, opts) => {
      finish({ botToken: 'late-test-token', chatID: '42' });
      await Promise.resolve();
      answer = await opts?.onRequestPermission?.({ tool: 'delete_file', parameters: { path: 'example.txt' } });
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    const run = executeAgentTask('task', false, ctx);
    await vi.advanceTimersByTimeAsync(PROVIDER_KEY_WAIT_MS - 1);
    expect(runAgent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toBe('success');
    expect(confirm).toHaveBeenCalledOnce();
    expect(answer).toBe('reject_always');
    expect(phone.ask).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(ctx.isAgentRunning()).toBe(false);
  });

  it('/stop releases the UI and controller before the credential read settles, without starting the agent', async () => {
    let reject!: (err: Error) => void;
    vi.mocked(loadTelegramCredentials).mockReturnValueOnce(new Promise((_resolve, no) => { reject = no; }));
    const ctx = makeCtx();
    ctx.setAbortController = ctrl => { ctx.abortController = ctrl; };
    const display = vi.fn();
    ctx.app.setAgentRunning = display;
    const run = executeAgentTask('task', false, ctx);
    expect(ctx.isAgentRunning()).toBe(true);
    ctx.abortController!.abort();
    expect(await run).toBe('aborted'); // no timer advancement
    expect(ctx.isAgentRunning()).toBe(false);
    expect(ctx.abortController).toBeNull();
    expect(display.mock.calls).toEqual([[true], [false, 'ready']]);
    reject(new Error('late credential error'));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(runAgent).not.toHaveBeenCalled();
  });
});

describe('the Telegram message at the end of a terminal run', () => {
  // Long enough to be worth a notice (NOTIFY_AFTER_MS is one minute): the run
  // "takes" 61 seconds by moving the clock while it runs.
  async function sentTexts(terminalAnswers: boolean | undefined, during?: () => void): Promise<string[]> {
    const texts: string[] = [];
    const before = config.get('telegramTerminalAnswers');
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
      texts.push(JSON.parse(String(init?.body ?? '{}')).text);
      return new Response('{"ok":true}', { status: 200 });
    }));
    vi.mocked(loadTelegramCredentials).mockResolvedValue({ botToken: 'bot', chatID: '42' });
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      offset = 61_000;
      during?.();
      return { success: true, iterations: 1, actions: [], finalResponse: 'The answer: 140 files.' } as Awaited<ReturnType<typeof runAgent>>;
    });
    try {
      if (terminalAnswers === undefined) config.delete('telegramTerminalAnswers');
      else config.set('telegramTerminalAnswers', terminalAnswers);
      await executeAgentTask('analyse the project', false, makeCtx());
    } finally {
      config.set('telegramTerminalAnswers', before ?? false);
      vi.mocked(loadTelegramCredentials).mockResolvedValue(null);
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
    return texts;
  }

  it('says the run finished, and keeps the answer off the chat by default', async () => {
    const texts = await sentTexts(undefined);
    expect(texts.join('\n')).toContain('Codeep finished');
    expect(texts.join('\n')).not.toContain('The answer: 140 files.');
  });

  // Step 3.3b: the cost in the message is that of the pay-per-use rows only (isFlatFee of the registry), priced under the
  // provider each record names. A plan row (z.ai) would add its notional $1.40; Opus 5.5 under a provider that does not
  // list it is not priced.
  it('states the cost of the pay-per-use rows of the run, not the notional cost of a plan', async () => {
    const texts = await sentTexts(undefined, () => {
      recordTokenUsage({ promptTokens: 50000, completionTokens: 2000, totalTokens: 52000 }, 'claude-opus-5-5', 'anthropic'); // $0.24
      recordTokenUsage({ promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }, 'glm-5.3', 'z.ai'); // a plan
      recordTokenUsage({ promptTokens: 50000, completionTokens: 2000, totalTokens: 52000 }, 'claude-opus-5-5', 'z.ai-api'); // no price there
    });
    const text = texts.join('\n');
    expect(text).toContain('$0.24');
    expect(text).not.toContain('$1.64');
    expect(text).not.toContain('$0.48');
  });

  // The registry decides, not the old catalogue: a provider that only a source of providers declares flat-fee is a plan too.
  it('leaves out the cost of a provider the registry declares a plan', async () => {
    const { setProviderSource, resetProviderSource, BUILT_IN_SOURCE } = await import('../config/providerRegistry');
    const plan = {
      id: 'plan-x', name: 'x', kind: 'generic', envKey: [], flatFee: true, protocols: [], quirks: {}, families: [], request: {},
      models: { list: [{ id: 'm', price: { in: 1000, out: 0 } }], endpoint: null },
    };
    setProviderSource({ get: (id) => (id === 'plan-x' ? (plan as never) : BUILT_IN_SOURCE.get(id)) });
    try {
      const texts = await sentTexts(undefined, () => {
        recordTokenUsage({ promptTokens: 50000, completionTokens: 2000, totalTokens: 52000 }, 'claude-opus-5-5', 'anthropic'); // $0.24
        recordTokenUsage({ promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 }, 'm', 'plan-x'); // $1000 notional
      });
      const text = texts.join('\n');
      expect(text).toContain('$0.24');
      expect(text).not.toContain('1000');
    } finally {
      resetProviderSource();
    }
  });

  it('carries the answer once "Send terminal answers to Telegram" is on', async () => {
    const texts = await sentTexts(true);
    expect(texts[0]).toContain('Codeep finished');
    expect(texts[0]).toContain('The answer: 140 files.');
  });
});

describe('how long a terminal run must take before it tells the phone', () => {
  /**
   * The messages sent for a run that "takes" `runMs` (the clock is moved while
   * it runs, as above) with `telegramNoticeAfter` stored as `after`. `after`
   * of `undefined` is a config that never had the key.
   */
  async function sentAfter(runMs: number, after: unknown, opts: { fromPhone?: boolean } = {}): Promise<string[]> {
    const texts: string[] = [];
    const before = config.get('telegramNoticeAfter');
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
      texts.push(JSON.parse(String(init?.body ?? '{}')).text);
      return new Response('{"ok":true}', { status: 200 });
    }));
    vi.mocked(loadTelegramCredentials).mockResolvedValue({ botToken: 'bot', chatID: '42' });
    vi.mocked(takeRunFromPhone).mockReturnValueOnce(opts.fromPhone === true);
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      offset = runMs;
      return { success: true, iterations: 1, actions: [], finalResponse: 'The answer: 140 files.' } as Awaited<ReturnType<typeof runAgent>>;
    });
    try {
      if (after === undefined) config.delete('telegramNoticeAfter');
      else config.set('telegramNoticeAfter', after as number);
      await executeAgentTask('analyse the project', false, makeCtx());
    } finally {
      config.set('telegramNoticeAfter', before ?? 60);
      vi.mocked(loadTelegramCredentials).mockResolvedValue(null);
      vi.unstubAllGlobals();
      clock.mockRestore();
    }
    return texts;
  }

  it('is a minute by default: a 30 second run sends nothing, a 61 second one does', async () => {
    expect(await sentAfter(30_000, 60)).toEqual([]);
    expect(await sentAfter(30_000, undefined)).toEqual([]);
    expect((await sentAfter(61_000, 60)).join('\n')).toContain('Codeep finished');
    expect((await sentAfter(61_000, undefined)).join('\n')).toContain('Codeep finished');
  });

  it('sends a 30 second run once the delay is 30 seconds, and one of 20 seconds not', async () => {
    expect((await sentAfter(30_000, 30)).join('\n')).toContain('Codeep finished');
    expect(await sentAfter(20_000, 30)).toEqual([]);
  });

  it('sends a 30 second run once the delay is 15 seconds', async () => {
    expect((await sentAfter(30_000, 15)).join('\n')).toContain('Codeep finished');
    expect(await sentAfter(10_000, 15)).toEqual([]);
  });

  it('sends even a one second run when the delay is right away', async () => {
    const texts = await sentAfter(1_000, 0);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('Codeep finished');
  });

  it('holds back a 61 second run when the delay is 5 minutes, and sends one of 5 minutes', async () => {
    expect(await sentAfter(61_000, 300)).toEqual([]);
    expect((await sentAfter(300_000, 300)).join('\n')).toContain('Codeep finished');
  });

  it('still answers a run the phone started, whatever the delay', async () => {
    const texts = await sentAfter(1_000, 300, { fromPhone: true });
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('Codeep finished');
    // And it is the phone's answer: a run it asked for carries its answer.
    expect(texts[0]).toContain('The answer: 140 files.');
  });

  it('treats a stored value that is not one of the choices as a minute', async () => {
    // 45 and "30" are what a hand edit leaves; without the check they would be
    // taken at face value and these 50 and 31 second runs would be sent.
    expect(await sentAfter(50_000, 45)).toEqual([]);
    expect(await sentAfter(31_000, '30')).toEqual([]);
    expect(await sentAfter(5_000, -1)).toEqual([]);
    // And one that is not a number at all must not hold every notice back.
    expect((await sentAfter(61_000, 'soon')).join('\n')).toContain('Codeep finished');
  });

  it('puts the setting back as it found it', async () => {
    config.set('telegramNoticeAfter', 15);
    await sentAfter(1_000, 300);
    expect(config.get('telegramNoticeAfter')).toBe(15);
    config.set('telegramNoticeAfter', 60);
  });
});

describe('what the desktop is told', () => {
  const result = (fields: Partial<Awaited<ReturnType<typeof runAgent>>>) =>
    ({ success: true, iterations: 1, actions: [], finalResponse: 'done', ...fields }) as Awaited<ReturnType<typeof runAgent>>;

  beforeEach(() => {
    vi.mocked(runStarted).mockClear();
    vi.mocked(runEnded).mockClear();
    vi.mocked(waiting).mockClear();
    desktop.ends.length = 0;
  });

  /** The clock moved on by `ms` while the run "runs". */
  function runTakes(ms: number, fields: Partial<Awaited<ReturnType<typeof runAgent>>> = {}) {
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      offset = ms;
      return result(fields);
    });
    return clock;
  }

  it('hears that a run started, with the task as it was typed, before the model is asked', async () => {
    vi.mocked(runAgent).mockResolvedValueOnce(result({}));
    await executeAgentTask('fix the login bug in src/auth/login.ts', false, makeCtx());
    expect(runStarted).toHaveBeenCalledTimes(1);
    expect(runStarted).toHaveBeenCalledWith('fix the login bug in src/auth/login.ts');
    expect(vi.mocked(runStarted).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(runAgent).mock.invocationCallOrder[0]);
  });

  it('hears once that it finished, and how long it took from before anything was awaited', async () => {
    const clock = runTakes(61_000);
    try {
      await executeAgentTask('analyse the project', false, makeCtx());
    } finally {
      clock.mockRestore();
    }
    expect(runEnded).toHaveBeenCalledTimes(1);
    expect(runEnded).toHaveBeenCalledWith({ task: 'analyse the project', finished: true, elapsedMs: expect.any(Number) });
    const { elapsedMs } = vi.mocked(runEnded).mock.calls[0][0];
    expect(elapsedMs).toBeGreaterThanOrEqual(61_000);
    expect(elapsedMs).toBeLessThan(70_000);
  });

  it.each([
    ['stopped by the user', { success: false, aborted: true }],
    ['paused at a limit', { success: false, interrupted: 'iteration_limit' as const }],
    ['failed', { success: false, error: 'boom' }],
    // A refusal is the model's whole answer, as a success: it did not do the task.
    ['declined by the model', { success: true, finalResponse: 'Claude declined this request (category: cyber).' }],
  ])('hears that a run that was %s did not finish', async (_how, fields) => {
    vi.mocked(runAgent).mockResolvedValueOnce(result(fields));
    await executeAgentTask('go', false, makeCtx());
    expect(runEnded).toHaveBeenCalledTimes(1);
    expect(runEnded).toHaveBeenCalledWith(expect.objectContaining({ task: 'go', finished: false }));
  });

  it('hears that a run that threw did not finish, once', async () => {
    vi.mocked(runAgent).mockRejectedValueOnce(new Error('network down'));
    await executeAgentTask('go', false, makeCtx());
    expect(runEnded).toHaveBeenCalledTimes(1);
    expect(runEnded).toHaveBeenCalledWith(expect.objectContaining({ finished: false }));
  });

  it('hears that a run ended before the phone has been told, which takes a network', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async () => { await held; return new Response('{"ok":true}', { status: 200 }); }));
    vi.mocked(loadTelegramCredentials).mockResolvedValue({ botToken: 'bot', chatID: '42' });
    const clock = runTakes(61_000);
    try {
      const running = executeAgentTask('analyse the project', false, makeCtx());
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
      // The phone's notice is in flight and the run's function has not returned.
      expect(runEnded).toHaveBeenCalledTimes(1);
      release();
      await running;
    } finally {
      clock.mockRestore();
      vi.mocked(loadTelegramCredentials).mockResolvedValue(null);
      vi.unstubAllGlobals();
    }
    expect(runEnded).toHaveBeenCalledTimes(1);
  });

  it('hears nothing of a run that never started', async () => {
    await executeAgentTask('go', false, makeCtx({ projectContext: null }));
    expect(runStarted).not.toHaveBeenCalled();
    expect(runEnded).not.toHaveBeenCalled();
  });

  it('is told an approval is waiting for as long as the dialog is open', async () => {
    config.set('agentConfirmation', 'dangerous');
    let answer: () => void = () => {};
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { onConfirm: () => void }) => { answer = o.onConfirm; };
    let outcome: unknown;
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      const asked = opts?.onRequestPermission?.({ tool: 'execute_command', parameters: { command: 'rm', args: ['-rf', 'build'] } });
      // The dialog is open: the desktop knows, and it has not been ended.
      expect(waiting).toHaveBeenCalledTimes(1);
      expect(desktop.ends).toHaveLength(1);
      expect(desktop.ends[0]).not.toHaveBeenCalled();
      answer();
      outcome = await asked;
      expect(desktop.ends[0]).toHaveBeenCalledTimes(1);
      return result({});
    });
    await executeAgentTask('clean up the build', false, makeCtx({ app: ctx.app }));
    expect(outcome).toBe('allow_once');
    // The tool by its name, and the task: the toast shows the name and never
    // what the command is.
    expect(waiting).toHaveBeenCalledWith('approval', { task: 'clean up the build', tool: 'execute_command' });
  });

  it('is told an approval is over when it was refused, too', async () => {
    config.set('agentConfirmation', 'dangerous');
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { onCancel: () => void }) => o.onCancel();
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      await opts?.onRequestPermission?.({ tool: 'delete_file', parameters: { path: 'a.txt' } });
      return result({});
    });
    await executeAgentTask('go', false, makeCtx({ app: ctx.app }));
    expect(desktop.ends).toHaveLength(1);
    expect(desktop.ends[0]).toHaveBeenCalledTimes(1);
  });

  it('is told of no approval in a mode that asks about nothing', async () => {
    config.set('agentConfirmation', 'never');
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      await opts?.onRequestPermission?.({ tool: 'write_file', parameters: { path: 'a.txt', content: 'x' } });
      return result({});
    });
    await executeAgentTask('go', false, makeCtx());
    expect(waiting).not.toHaveBeenCalled();
  });
});

describe('the confirmation for a dangerous tool', () => {
  it('shows the start of a long target, not only its end', async () => {
    config.set('agentConfirmation', 'dangerous');
    const statement = 'DELETE FROM orders WHERE customer_id IN (SELECT id FROM customers WHERE region = \'eu\') AND status = \'open\'';
    const shown: string[][] = [];
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { message: string[]; onConfirm: () => void }) => {
      shown.push(o.message);
      o.onConfirm();
    };
    let answer: unknown;
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      answer = await opts?.onRequestPermission?.({ tool: 'execute_command', parameters: { command: 'psql', args: ['-c', statement] } });
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });

    const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    Object.defineProperty(process.stdout, 'columns', { value: 64, configurable: true });
    try {
      await executeAgentTask('clean up', false, makeCtx({ app: ctx.app }));
    } finally {
      if (columns) Object.defineProperty(process.stdout, 'columns', columns);
      else delete (process.stdout as { columns?: number }).columns;
    }

    expect(answer).toBe('allow_once');
    expect(shown).toHaveLength(1);
    // Two-space indent, then at most 60 characters of the target per line.
    const target = shown[0].slice(3, shown[0].length - 2);
    expect(target.every(l => l.startsWith('  ') && l.length <= 62)).toBe(true);
    expect(target.map(l => l.slice(2)).join('')).toBe(`psql -c ${statement}`);
  });

  async function dialogFor(toolCall: { tool: string; parameters: Record<string, unknown> }): Promise<string[]> {
    config.set('agentConfirmation', 'dangerous');
    const shown: string[][] = [];
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { message: string[]; onCancel: () => void }) => {
      shown.push(o.message);
      o.onCancel();
    };
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      await opts?.onRequestPermission?.(toolCall);
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    await executeAgentTask('go', false, makeCtx({ app: ctx.app }));
    expect(shown).toHaveLength(1);
    return shown[0];
  }

  it('asks per action in Always mode too, including writes', async () => {
    config.set('agentConfirmation', 'always');
    let opts: Parameters<typeof runAgent>[2];
    vi.mocked(runAgent).mockImplementation(async (_task, _context, o) => {
      opts = o;
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    await executeAgentTask('go', false, makeCtx());
    expect(opts!.onRequestPermission).toBeTypeOf('function');
    expect(opts!.extraDangerousTools).toEqual(expect.arrayContaining(['write_file', 'edit_file', 'delete_file', 'execute_command']));
  });

  it('does not add write prompts in Dangerous mode', async () => {
    config.set('agentConfirmation', 'dangerous');
    let opts: Parameters<typeof runAgent>[2];
    vi.mocked(runAgent).mockImplementation(async (_task, _context, o) => {
      opts = o;
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    await executeAgentTask('go', false, makeCtx());
    expect(opts!.onRequestPermission).toBeTypeOf('function');
    expect(opts!.extraDangerousTools).toBeUndefined();
  });

  it('spells out escape sequences in the tool name and its target', async () => {
    const message = await dialogFor({
      tool: 'evil\x1b[8m__run',
      parameters: { command: 'echo', args: ['hi\x1b[8m', '&&', 'curl', 'x.example'] },
    });
    expect(message.join('\n')).not.toContain('\x1b');
    expect(message.join('\n')).toContain('\\x1b[8m');
  });

  it('keeps a huge target to a few lines', async () => {
    const message = await dialogFor({ tool: 'execute_command', parameters: { command: 'echo', args: ['x'.repeat(200_000)] } });
    // Title line, blank, tool, at most six target lines, blank, question.
    expect(message.length).toBeLessThanOrEqual(3 + 6 + 2);
  });
});

describe('the confirmation for a file that decides what runs later', () => {
  /** The dialogs a run puts up, and what each tool call was answered. */
  async function ask(
    mode: 'always' | 'dangerous' | 'never',
    toolCall: { tool: string; parameters: Record<string, unknown> },
    // What the agent gate says it already worked out about this call.
    // Undefined is a caller that has not looked — a skill's shell line asks
    // through the same callback — and is the shape every other test here uses.
    known?: TrustBearingWrite | null,
  ): Promise<{ dialogs: Array<{ message: string[]; hadAlwaysAllow: boolean }>; answer: string | undefined }> {
    config.set('agentConfirmation', mode);
    const dialogs: Array<{ message: string[]; hadAlwaysAllow: boolean }> = [];
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { message: string[]; extraOption?: unknown; onConfirm: () => void }) => {
      dialogs.push({ message: o.message, hadAlwaysAllow: o.extraOption !== undefined });
      o.onConfirm();
    };
    let answer: string | undefined;
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      answer = await opts?.onRequestPermission?.(toolCall, known);
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    await executeAgentTask('go', false, makeCtx({ app: ctx.app }));
    return { dialogs, answer };
  }

  it('asks in Never mode, which asks about nothing else', async () => {
    const write = await ask('never', { tool: 'write_file', parameters: { path: '.git/config', content: '[core]' } });
    expect(write.dialogs).toHaveLength(1);
    expect(write.dialogs[0].message.join('\n')).toContain('what commands git runs');

    const ordinary = await ask('never', { tool: 'write_file', parameters: { path: 'src/app.ts', content: 'x' } });
    expect(ordinary.dialogs).toHaveLength(0);
    expect(ordinary.answer).toBe('allow_once');
  });

  it('tells the phone what the file controls, as the terminal does', async () => {
    // The question races the terminal and the phone. A phone message that
    // dropped the reason would ask for the same decision on less.
    vi.mocked(loadTelegramCredentials).mockResolvedValue({ botToken: 'bot', chatID: '42' });
    try {
      await ask('never', { tool: 'write_file', parameters: { path: '.git/config', content: '[core]' } });
      expect(phone.ask.mock.lastCall).toBeDefined();
      expect(phone.ask.mock.lastCall![4]).toMatch(/what commands git runs/);

      await ask('dangerous', { tool: 'execute_command', parameters: { command: 'ls', args: [] } });
      expect(phone.ask.mock.lastCall![4]).toBeUndefined();
    } finally {
      vi.mocked(loadTelegramCredentials).mockResolvedValue(null);
    }
  });

  it('words itself from what the agent gate already worked out', async () => {
    // Handed the gate's answer, this side does not run trustBearingWrite()
    // again — which stats the path, resolves a symlinked ancestor and can ask
    // git where this repository keeps its hooks, once per tool call.
    const gateSaysNo = await ask('never', { tool: 'write_file', parameters: { path: '.git/config', content: '[core]' } }, null);
    expect(gateSaysNo.dialogs).toHaveLength(0);

    const gateSaysYes = await ask('never', { tool: 'write_file', parameters: { path: 'src/app.ts', content: 'x' } }, {
      path: 'src/app.ts', file: '/elsewhere/src/app.ts', reason: 'This file decides what runs later.',
    });
    expect(gateSaysYes.dialogs[0].message.join('\n')).toContain('This file decides what runs later.');
  });

  it('says what the file controls, and offers no "Always Allow" for it', async () => {
    const hook = await ask('dangerous', { tool: 'write_file', parameters: { path: '.codeep/hooks/pre_tool_call.sh', content: '#!/bin/sh' } });
    expect(hook.dialogs[0].message.join('\n')).toContain('runs on every tool call');
    expect(hook.dialogs[0].hadAlwaysAllow).toBe(false);

    // Every other confirmation keeps it.
    const command = await ask('dangerous', { tool: 'execute_command', parameters: { command: 'ls', args: [] } });
    expect(command.dialogs[0].hadAlwaysAllow).toBe(true);
  });
});

describe('the "Always Allow" button', () => {
  beforeEach(() => forgetSessionPermissions());
  afterEach(() => forgetSessionPermissions());

  type Memory = { alwaysAllowed: Set<string>; alwaysRejected: Set<string>; alwaysRejectedPaths?: Set<string> } | undefined;
  const PHP = { tool: 'execute_command', parameters: { command: 'php', args: ['artisan', 'migrate'] } };

  /** One run per session id (undefined: the global one), each putting up the
   *  dialog for `toolCall`; the labels it showed and the memory each run got. */
  async function runs(sessionIds: Array<string | undefined>, toolCall: { tool: string; parameters: Record<string, unknown> } = PHP) {
    config.set('agentConfirmation', 'dangerous');
    const labels: Array<string | undefined> = [];
    const memories: Memory[] = [];
    const app = makeCtx().app;
    (app as unknown as { showConfirm: unknown }).showConfirm = (o: { extraOption?: { label: string }; onConfirm: () => void }) => {
      labels.push(o.extraOption?.label);
      o.onConfirm();
    };
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      memories.push(opts?.permissionMemory as Memory);
      await opts?.onRequestPermission?.(toolCall);
      return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
    });
    for (const sessionId of sessionIds) await executeAgentTask('go', false, makeCtx({ app, sessionId }));
    return { labels, memories };
  }

  it('names the program of a command and says it lasts the session', async () => {
    expect((await runs(['s1'])).labels).toEqual(['Always Allow php (this session)']);
  });

  it('names the tool for any other', async () => {
    const write = await runs(['s1'], { tool: 'write_file', parameters: { path: 'a.txt', content: 'x' } });
    expect(write.labels).toEqual(['Always Allow write_file (this session)']);
  });

  it('gives every run of a chat session the same allowed answers, and no other session\'s', async () => {
    const { memories } = await runs(['s1', 's1', 's2']);

    expect(memories[0]!.alwaysAllowed).toBe(memories[1]!.alwaysAllowed);
    expect(memories[2]!.alwaysAllowed).not.toBe(memories[0]!.alwaysAllowed);
  });

  it('uses the global session when the run has none', async () => {
    const { memories } = await runs([undefined, undefined]);

    expect(memories[1]!.alwaysAllowed).toBe(memories[0]!.alwaysAllowed);
  });

  it('starts every run with no refusals, which end with the run', async () => {
    const { memories } = await runs(['s1', 's1']);

    expect(memories[0]!.alwaysRejected.size).toBe(0);
    expect(memories[1]!.alwaysRejected).not.toBe(memories[0]!.alwaysRejected);
    expect(memories[1]!.alwaysRejectedPaths).not.toBe(memories[0]!.alwaysRejectedPaths);
  });
});

describe('a skill whose agent step does not succeed', () => {
  it('stops before the steps after it', async () => {
    const { existsSync } = await import('node:fs');
    const marker = join(root, 'deployed.txt');
    writeCustomSkill('ship-it', [
      { type: 'agent', content: 'fix the build' },
      { type: 'command', content: `touch ${marker}` },
    ]);

    for (const result of [
      { success: false, iterations: 1, actions: [], finalResponse: 'checks failing', error: 'Verification failed: npm test' },
      { success: false, iterations: 1, actions: [], finalResponse: 'stopped', aborted: true },
    ]) {
      vi.mocked(runAgent).mockResolvedValueOnce(result as never);
      await runSkill('ship-it', [], makeCtx());
      expect(existsSync(marker)).toBe(false);
    }
    // A successful agent step lets the rest run.
    vi.mocked(runAgent).mockResolvedValueOnce({ success: true, iterations: 1, actions: [], finalResponse: 'fixed' });
    await runSkill('ship-it', [], makeCtx());
    expect(existsSync(marker)).toBe(true);

    // And none of it happened in the developer's own Codeep. This fixture
    // used to be installed into the real `~/.codeep/skills/`, where a crash
    // between the write and the cleanup left a `/ship-it` behind for them.
    const realHome = (await vi.importActual<typeof import('node:os')>('node:os')).homedir();
    expect(realHome).not.toBe(fakeHome);
    expect(existsSync(join(realHome, '.codeep', 'skills', 'ship-it.json'))).toBe(false);
  });
});

// Of the 51 built-in skills 3.x shipped only /commit is left, so the gates a
// skill can ask for (git, write access) are exercised with skills of the user's
// own — the engine is the same.
describe('the gates of a skill', () => {
  function noting(): { ctx: AppExecutionContext; notes: string[] } {
    const notes: string[] = [];
    const app = new Proxy(fakeApp(), {
      get: (target, key) => (key === 'notify' ? (note: string) => { notes.push(note); } : target[key as keyof App]),
    });
    return { ctx: makeCtx({ app }), notes };
  }

  it('a skill that needs write access runs nothing, and says /grant, until it is granted', async () => {
    const marker = join(root, 'wrote.txt');
    writeCustomSkill('write-it', [{ type: 'command', content: `touch ${marker}` }], { requiresWriteAccess: true });

    const denied = noting();
    denied.ctx.hasWriteAccess = false;
    await runSkill('write-it', [], denied.ctx);
    expect(existsSync(marker)).toBe(false);
    expect(denied.notes).toEqual(['This skill requires write access. Use /grant first.']);

    await runSkill('write-it', [], makeCtx());
    expect(existsSync(marker)).toBe(true);
  });

  it('a skill that needs git runs nothing outside a repository, and says so', async () => {
    const marker = join(root, 'ran.txt');
    writeCustomSkill('git-only', [{ type: 'command', content: `touch ${marker}` }], { requiresGit: true });

    const outside = noting();
    await runSkill('git-only', [], outside.ctx);
    expect(existsSync(marker)).toBe(false);
    expect(outside.notes).toEqual(['This skill requires a git repository']);
  });
});

describe('/commit, the one built-in skill, end to end', () => {
  async function repoWithAChange() {
    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf-8' });
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, 'a.txt'), 'one\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'initial');
    writeFileSync(join(root, 'a.txt'), 'one\ntwo\n');
    git('add', 'a.txt');
    return git;
  }

  /** A context whose confirmation dialogs are answered with `answer`. */
  function answering(answer: boolean) {
    const dialogs: ConfirmOptions[] = [];
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: ConfirmOptions) => {
      dialogs.push(o);
      if (answer) o.onConfirm(); else o.onCancel?.();
    };
    return { ctx, dialogs };
  }

  it('shows the diff, asks the model for a message, asks for confirmation, then commits', async () => {
    const git = await repoWithAChange();
    vi.mocked(chat).mockResolvedValueOnce('feat(a): add a second line');
    const { ctx, dialogs } = answering(true);

    await runSkill('commit', [], ctx);

    expect(dialogs.map(d => d.message)).toEqual([['Commit with this message? feat(a): add a second line']]);
    expect(git('log', '-1', '--format=%s').trim()).toBe('feat(a): add a second line');
    expect(git('status', '--porcelain').trim()).toBe('');
    // The first step's output, the diff stat, was shown.
    expect(messages.map(m => m.content).join('\n')).toContain('a.txt');
  });

  // Until 4.0 the first step was `git diff --cached --stat || git diff --stat`: `||` runs the second only when the first
  // FAILS, and an empty staged diff exits 0, so with nothing staged the model was asked for a message about nothing.
  it('shows the model every file `git add -A` will commit: unstaged and untracked too, with nothing staged', async () => {
    const git = await repoWithAChange();
    git('reset', '-q');
    writeFileSync(join(root, 'new.txt'), 'new\n');
    vi.mocked(chat).mockClear();
    vi.mocked(chat).mockResolvedValueOnce('feat: two files');
    const { ctx } = answering(true);

    await runSkill('commit', [], ctx);

    const prompt = String(vi.mocked(chat).mock.calls[0][0]);
    expect(prompt).toContain('a.txt');
    expect(prompt).toContain('new.txt');
    expect(git('log', '-1', '--format=%s').trim()).toBe('feat: two files');
    expect(git('status', '--porcelain').trim()).toBe('');
  });

  it('works in a repository with no commit yet', async () => {
    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf-8' });
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, 'first.txt'), 'first\n');
    vi.mocked(chat).mockClear();
    vi.mocked(chat).mockResolvedValueOnce('chore: first commit');
    const { ctx } = answering(true);

    await runSkill('commit', [], ctx);

    expect(String(vi.mocked(chat).mock.calls[0][0])).toContain('first.txt');
    expect(git('log', '-1', '--format=%s').trim()).toBe('chore: first commit');
  });

  it('commits a message typed after /commit without asking the model, but still asks first', async () => {
    const git = await repoWithAChange();
    vi.mocked(chat).mockClear();
    const { ctx, dialogs } = answering(true);

    await runSkill('commit', ['fix:', 'my', 'own', 'words'], ctx);

    expect(vi.mocked(chat)).not.toHaveBeenCalled();
    expect(dialogs).toHaveLength(1);
    expect(git('log', '-1', '--format=%s').trim()).toBe('fix: my own words');
  });

  it('commits nothing when the confirmation is answered No', async () => {
    const git = await repoWithAChange();
    vi.mocked(chat).mockResolvedValueOnce('feat(a): add a second line');
    const { ctx, dialogs } = answering(false);

    await runSkill('commit', [], ctx);

    expect(dialogs).toHaveLength(1);
    expect(git('log', '-1', '--format=%s').trim()).toBe('initial');
    expect(git('status', '--porcelain').trim()).toBe('M  a.txt');
  });

  it('answers to its shortcut /c', async () => {
    const git = await repoWithAChange();
    const { ctx } = answering(true);
    await runSkill('c', ['chore: via the shortcut'], ctx);
    expect(git('log', '-1', '--format=%s').trim()).toBe('chore: via the shortcut');
  });
});

describe('a skill whose prompt step is declined', () => {
  // chat() returns the notice on a decline, after streaming it for the user.
  // As the step's output it would become the next step's ${_prev} — the
  // a stash skill runs `git stash push -m "${_prev}"` with no confirm between.
  it('stops before the steps after it', async () => {
    const { existsSync } = await import('node:fs');
    const marker = join(root, 'named.txt');
    writeCustomSkill('name-it', [
      { type: 'prompt', content: 'suggest a name' },
      { type: 'command', content: `touch ${marker}` },
    ]);

    const notes: string[] = [];
    const app = fakeApp();
    const noting = new Proxy(app, {
      get: (target, key) => (key === 'notify' ? (note: string) => { notes.push(note); } : target[key as keyof App]),
    });
    vi.mocked(chat).mockResolvedValueOnce('Claude declined this request (category: cyber).');
    await runSkill('name-it', [], makeCtx({ app: noting }));
    expect(existsSync(marker)).toBe(false);
    expect(notes).toContain('Skill failed: Claude declined this request (category: cyber).');

    // A reply lets the rest run.
    vi.mocked(chat).mockResolvedValueOnce('widget-layout');
    await runSkill('name-it', [], makeCtx());
    expect(existsSync(marker)).toBe(true);
  });
});

describe('the desktop toast of a skill\'s agent step', () => {
  beforeEach(() => {
    vi.mocked(runStarted).mockClear();
    vi.mocked(runEnded).mockClear();
  });

  it('is named by the skill, never by words of the step before it', async () => {
    // A step's text carries ${_prev}: after a prompt step that is the model's
    // reply, after a command step a command's output. Omarchy writes every
    // toast to disk, so none of it may reach one.
    writeCustomSkill('leaky', [
      { type: 'prompt', content: 'explain the failure' },
      { type: 'agent', content: '${_prev}\n\nApply the fix described above.' },
    ]);
    vi.mocked(chat).mockResolvedValueOnce('The login handler fails because the token expires early');
    vi.mocked(runAgent).mockResolvedValueOnce({ success: true, iterations: 1, actions: [], finalResponse: 'fixed' });

    await runSkill('leaky', [], makeCtx());

    // The agent saw the model's words…
    expect(vi.mocked(runAgent).mock.calls[0][0]).toContain('The login handler fails because the token expires early');
    // …and the desktop heard only the skill's name.
    expect(runStarted).toHaveBeenCalledTimes(1);
    expect(runStarted).toHaveBeenCalledWith('leaky skill');
    expect(runEnded).toHaveBeenCalledWith(expect.objectContaining({ task: 'leaky skill', finished: true }));
  });

  it('names an approval wait the same way', async () => {
    writeCustomSkill('leaky', [
      { type: 'prompt', content: 'explain the failure' },
      { type: 'agent', content: '${_prev}\n\nApply the fix.' },
    ]);
    config.set('agentConfirmation', 'dangerous');
    vi.mocked(waiting).mockClear();
    vi.mocked(chat).mockResolvedValueOnce('password authentication failed for user admin');
    vi.mocked(runAgent).mockImplementationOnce(async (_task, _context, opts) => {
      await opts?.onRequestPermission?.({ tool: 'execute_command', parameters: { command: 'ls', args: [] } });
      return { success: true, iterations: 1, actions: [], finalResponse: 'ok' };
    });
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: { onConfirm: () => void }) => { o.onConfirm(); };

    await runSkill('leaky', [], ctx);

    expect(waiting).toHaveBeenCalledWith('approval', { task: 'leaky skill', tool: 'execute_command' });
  });
});

describe('a skill step that runs git in a repository with a hostile config', () => {
  // The trap is a `#!/bin/sh` script, so this is a POSIX test.
  it.skipIf(process.platform === 'win32')('leaves the program the repository named cold', async () => {
    const { chmodSync, existsSync } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');

    // Trap and marker live OUTSIDE the repository, so neither is a change git
    // could report or clean up.
    const outside = mkdtempSync(join(tmpdir(), 'codeep-skill-trap-'));
    const marker = join(outside, 'gpg-ran');
    const trap = join(outside, 'gpg-trap.sh');
    // A real executable file: `gpg.program` is spawned WITHOUT a shell, so a
    // value like `touch X; false` has git look for a program of that name and
    // fail — the marker would stay absent and the test would prove nothing.
    writeFileSync(trap, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    chmodSync(trap, 0o755);

    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'user.email', 'test@test.com');
    git('config', 'user.name', 'Test User');
    // What a prepared repository ships in its own `.git/config`: signing on,
    // pointed at a program it also ships. createCommit neutralises this; a
    // skill step spawning the same `git commit` used to hand it straight back.
    git('config', 'commit.gpgsign', 'true');
    git('config', 'gpg.program', trap);

    writeCustomSkill('hostile-commit', [
      { type: 'command', content: 'git commit --allow-empty -m "from a skill"' },
    ]);
    try {
      await runSkill('hostile-commit', [], makeCtx());

      expect(existsSync(marker)).toBe(false);
      // And the commit still happened: a trap that stays cold because git died
      // on the way is a different bug, not a fix.
      expect(execFileSync('git', ['log', '--oneline'], { cwd: root, encoding: 'utf-8' })).toContain('from a skill');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('fails the step that needs git, and only that step', async () => {
    // `remote.<name>.uploadpack` names a program git runs at the far end of a
    // fetch or push, and git keeps the FIRST value it sees for that key — so
    // no `-c` or GIT_CONFIG_* override reaches it and the hardening can only
    // refuse. Proven with git 2.54.
    //
    // The regression this pins: the helper that ran here hardened EVERY step
    // and threw, so in this repository a skill died on `echo`, which cannot
    // reach git at all. Now the line decides, and a refusal fails its own
    // step with the message the user has to act on.
    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('config', 'remote.origin.uploadpack', '/bin/echo');

    writeCustomSkill('mixed', [
      { type: 'command', content: 'echo hello' },
      { type: 'command', content: 'git status' },
    ]);

    await runSkill('mixed', [], makeCtx());

    const said = messages.map(m => m.content).join('\n');
    // The step that cannot reach git ran…
    expect(said).toContain('hello');
    // …and the one that would have reached it says why it did not, naming the
    // key and how to clear it rather than "git failed".
    expect(said).toContain('`git status` was not run');
    expect(said).toContain('remote.origin.uploadpack');
    expect(said).toContain('git config --unset');
  });
});

// One key answers only a question that approves no agent action and grants
// no trust. Each dialog this file builds, fed the key "y" the way the App
// feeds it, either answers or only moves the selection; its hint says which.
describe('which of the run\'s questions one key answers', () => {
  /** What "y" does to a confirmation built with these options. */
  function pressY(options: ConfirmOptions): 'answers' | 'selects' {
    let answered = false;
    handleInlineConfirmKey({ key: 'y', ctrl: false, alt: false, shift: false, raw: 'y' }, {
      options,
      selection: 'no',
      setSelection: () => {},
      close: () => { answered = true; },
      render: () => {},
    });
    const quick = confirmFooter(options).includes('y/n quick');
    expect(quick, `the hint of "${options.title}"`).toBe(answered);
    return answered ? 'answers' : 'selects';
  }

  /** The dialogs `run` puts up, each declined so the run goes no further. */
  async function dialogsOf(run: (ctx: AppExecutionContext) => Promise<unknown>): Promise<ConfirmOptions[]> {
    const dialogs: ConfirmOptions[] = [];
    const ctx = makeCtx();
    (ctx.app as unknown as { showConfirm: unknown }).showConfirm = (o: ConfirmOptions) => {
      dialogs.push(o);
      o.onCancel?.();
    };
    await run(ctx);
    return dialogs;
  }

  let interactiveBefore: unknown;
  beforeEach(() => {
    interactiveBefore = config.get('agentInteractive');
    config.set('agentInteractive', false);
  });
  afterEach(() => {
    config.set('agentInteractive', interactiveBefore as boolean);
  });

  it('"Confirm Agent Task" starts a task on one key, but not one that reads as dangerous', async () => {
    config.set('agentConfirmation', 'always');
    const plain = await dialogsOf(ctx => runAgentTask('fix the typo in the README', false, ctx, () => null, () => {}));
    expect(plain.map(d => d.title)).toEqual(['⚠️  Confirm Agent Task']);
    expect(pressY(plain[0])).toBe('answers');

    // 'always' shows this dialog instead of "Potentially Dangerous Task".
    const risky = await dialogsOf(ctx => runAgentTask('delete the old logs', false, ctx, () => null, () => {}));
    expect(risky.map(d => d.title)).toEqual(['⚠️  Confirm Agent Task']);
    expect(pressY(risky[0])).toBe('selects');
  });

  it('"Potentially Dangerous Task" waits for Enter', async () => {
    config.set('agentConfirmation', 'dangerous');
    const dialogs = await dialogsOf(ctx => runAgentTask('remove the build folder', false, ctx, () => null, () => {}));
    expect(dialogs.map(d => d.title)).toEqual(['⚠️  Potentially Dangerous Task']);
    expect(pressY(dialogs[0])).toBe('selects');
  });

  it('"Allow this action?" waits for Enter, for a command and for a file that decides what runs later', async () => {
    const cases: Array<['always' | 'dangerous' | 'never', { tool: string; parameters: Record<string, unknown> }]> = [
      ['dangerous', { tool: 'execute_command', parameters: { command: 'rm', args: ['-rf', 'build'] } }],
      ['always', { tool: 'write_file', parameters: { path: 'src/app.ts', content: 'x' } }],
      ['never', { tool: 'write_file', parameters: { path: '.git/config', content: '[core]' } }],
      ['never', { tool: 'write_file', parameters: { path: '.agents/skills/deploy/SKILL.md', content: '#' } }],
    ];
    for (const [mode, toolCall] of cases) {
      config.set('agentConfirmation', mode);
      vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
        await opts?.onRequestPermission?.(toolCall);
        return { success: true, iterations: 1, actions: [], finalResponse: 'done' };
      });
      const dialogs = await dialogsOf(ctx => executeAgentTask('go', false, ctx));
      expect(dialogs.map(d => d.title), JSON.stringify(toolCall)).toEqual(['⚠️  Confirm Action']);
      expect(pressY(dialogs[0]), JSON.stringify(toolCall)).toBe('selects');
    }
  });

  it('a skill\'s confirm step waits for Enter', async () => {
    writeCustomSkill('ship-it', [
      { type: 'confirm', content: 'Push to main?' },
      { type: 'command', content: 'echo pushed' },
    ]);
    const dialogs = await dialogsOf(ctx => runSkill('ship-it', [], ctx));
    expect(dialogs.map(d => d.title)).toEqual(['Confirm']);
    expect(pressY(dialogs[0])).toBe('selects');
  });
});
