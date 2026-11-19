/**
 * TUI slash-command handlers, driven through handleCommand with a stub app.
 *
 * HOME points at a temp directory before anything is imported: several modules
 * resolve ~/.codeep paths at import time, and the profile, learning and global
 * MCP files these tests write must never land in the real home directory.
 * Nothing here reaches the network or spawns an MCP server — the cloud calls
 * and registerSessionServers are mocked, and fetch refuses anything that
 * slips past them.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';

const { tempHome, originalHome } = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const originalHome = process.env.HOME;
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codeep-commands-home-'));
  process.env.HOME = tempHome;
  return { tempHome, originalHome };
});

vi.mock('../utils/mcpRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/mcpRegistry')>()),
  registerSessionServers: vi.fn(async () => ({ registered: [], errors: [] })),
}));

vi.mock('../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/codeepCloud')>()),
  pushUserProfileResult: vi.fn(async () => ({ ok: false, reason: 'unreachable' })),
  pullUserProfileResult: vi.fn(async () => ({ ok: false, reason: 'unreachable' })),
  listCloudSessions: vi.fn(async () => null),
  pullCloudSession: vi.fn(async () => null),
}));

// /telegram asks the keychain whether a bot token is saved.
vi.mock('../utils/telegramCredentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/telegramCredentials')>()),
  hasTelegramToken: vi.fn(async () => false),
}));

// /docs opens the system browser; here it only says where it would.
vi.mock('open', () => ({ default: vi.fn(async () => {}) }));

vi.mock('./agentExecution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agentExecution')>()),
  runSkill: vi.fn(async () => false),
  runAgentTask: vi.fn(async () => {}),
}));

vi.mock('../utils/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/agent')>()),
  undoAllActions: vi.fn(() => ({ success: false, results: [] })),
  undoLastAction: vi.fn(() => ({ success: false, message: 'No actions to undo' })),
}));

import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, statSync, chmodSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';
import { handleCommand, type AppCommandContext } from './commands';
import { runSkill, runAgentTask } from './agentExecution';
import { undoAllActions, undoLastAction } from '../utils/agent';
import { setPendingPlan, getPendingPlan, clearPendingPlan } from '../utils/planMode';
import { config, saveSession, loadSession, getSessionsDir, setApiKey, clearApiKey, saveProfile, deleteProfile, getProjectPermission, hasWritePermission, keyOriginOf } from '../config/index';

/**
 * Gives a provider a key the way /login does: bound to the origin the provider sends to (step 3.4). A provider the CLI cannot use has no origin to
 * bind a key to (setApiKey refuses): for a test that needs such a provider to be "configured" its slot is only listed in the index.
 */
async function giveKey(key: string, id: string): Promise<void> {
  const origin = keyOriginOf(id);
  if (origin !== null) { await setApiKey(key, id, origin); return; }
  const list = (config.get('configuredProviders') || []) as string[];
  config.set('configuredProviders', [...list, `${id}@https://unusable.example.test`]);
}
import { agentConfirmationMode, pinAgentConfirmation } from './agentConfirmation';
import { PROVIDERS } from '../config/providers';
import { App } from './App';
import { registerSessionServers } from '../utils/mcpRegistry';
import { pushUserProfileResult, pullUserProfileResult, listCloudSessions, pullCloudSession, type SyncResult } from '../utils/codeepCloud';
import { trustWorkspaceMcp } from '../utils/mcpConfig';
import { loadProjectPreferences } from '../utils/learning';
import { MCP_MARKETPLACE } from '../utils/mcpMarketplace';
import { loadCustomSkills, getSkippedCustomSkills } from '../utils/skills';
import { createCheckpoint } from '../utils/checkpoints';
import { forgetSessionPermissions, sessionPermissionMemory } from '../utils/permissionScope';
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry';
import type { ProviderSource } from '../config/providerRegistry';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';
import type { MigrationInputs } from '../config/providerMigration';

/** The registry a migration of these 3.x settings gives (step 3.6a O6: the addresses are in the providers file; the settings themselves are not read any more). */
const migratedFile = (inputs: MigrationInputs): void => setProviderSource(sourceOfElements(migratedElements(inputs).elements));
import type { ProviderConfig } from '../providers';

const mockRegister = registerSessionServers as unknown as ReturnType<typeof vi.fn>;
const mockPush = pushUserProfileResult as unknown as ReturnType<typeof vi.fn>;
const mockPull = pullUserProfileResult as unknown as ReturnType<typeof vi.fn>;
const mockRunSkill = runSkill as unknown as ReturnType<typeof vi.fn>;
const mockRunAgentTask = runAgentTask as unknown as ReturnType<typeof vi.fn>;
const mockUndoAll = undoAllActions as unknown as ReturnType<typeof vi.fn>;
const mockUndoLast = undoLastAction as unknown as ReturnType<typeof vi.fn>;

afterAll(() => {
  process.env.HOME = originalHome;
  rmSync(tempHome, { recursive: true, force: true });
});

let projectDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', async (url: unknown) => { throw new Error(`test tried to reach ${String(url)}`); });
  projectDir = mkdtempSync(join(tmpdir(), 'codeep-commands-proj-'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(projectDir, { recursive: true, force: true });
});

function makeCtx(projectPath: string) {
  const messages: { role: string; content: string }[] = [];
  const history = [{ role: 'user', content: 'hello' }];
  const notices: string[] = [];
  const app = {
    notify: vi.fn((m: string) => { notices.push(m); }),
    notifyWarn: vi.fn((m: string) => { notices.push(m); }),
    addMessage: vi.fn((m: { role: string; content: string }) => { messages.push(m); }),
    showConfirm: vi.fn(),
    getMessages: () => history,
    setMessages: vi.fn(),
  };
  const ctx = {
    app,
    projectPath,
    projectContext: { root: projectPath, name: 'proj' },
    hasWriteAccess: true,
    isAgentRunning: () => false,
    setAgentRunning: () => {},
    abortController: null,
    setAbortController: () => {},
    handleCommand: async () => {},
    sessionId: 'test-session',
    setSessionId: () => {},
    setProjectContext: () => {},
    setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, messages, notices };
}

// ─── /learn rule ─────────────────────────────────────────────────────────────

describe('/learn rule', () => {
  it('saves the rule text to this project', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('learn', ['rule', 'always', 'use', 'tabs'], ctx);
    await vi.waitFor(() => expect(notices).toContain('Custom rule added'));
    expect(loadProjectPreferences(projectDir).customRules).toEqual(['always use tabs']);
  });
});

// ─── /telegram ───────────────────────────────────────────────────────────────

describe('/telegram status line', () => {
  const KEY = 'telegramNoticeAfter';
  let saved: unknown;
  beforeEach(() => { saved = config.get(KEY); });
  afterEach(() => { config.set(KEY, (saved ?? 60) as number); });

  async function statusWith(stored: unknown): Promise<string> {
    if (stored === undefined) config.delete(KEY);
    else config.set(KEY, stored as number);
    const { ctx, notices } = makeCtx(projectDir);
    (ctx.app as unknown as { showSecret: unknown }).showSecret = vi.fn();
    await handleCommand('telegram', [], ctx);
    expect(notices).toHaveLength(1);
    return notices[0];
  }

  it.each([
    [0, 'Right away'],
    [15, '15 seconds'],
    [30, '30 seconds'],
    [60, '1 minute'],
    [300, '5 minutes'],
  ])('says "Notice after" for %s as %s, next to the terminal answers', async (seconds, label) => {
    const status = await statusWith(seconds);
    expect(status).toContain(`Terminal answers: off · Notice after: ${label} · Bot token: missing`);
  });

  it('says a minute for a stored value that is not one of the choices, and for none', async () => {
    expect(await statusWith(45)).toContain('Notice after: 1 minute');
    expect(await statusWith('30')).toContain('Notice after: 1 minute');
    expect(await statusWith(undefined)).toContain('Notice after: 1 minute');
  });
});

// ─── /usage ──────────────────────────────────────────────────────────────────

describe('/usage', () => {
  const ledger = () => join(tempHome, '.codeep', 'usage');

  beforeEach(() => { rmSync(ledger(), { recursive: true, force: true }); });
  afterEach(() => { rmSync(ledger(), { recursive: true, force: true }); });

  it('shows what the ledger holds as a table, fenced so the columns stay put', async () => {
    const { recordPromptInLedger, recordUsageInLedger } = await import('../utils/usageLedger');
    recordPromptInLedger('a-session', 'tui');
    recordUsageInLedger({ promptTokens: 1000, completionTokens: 500, totalTokens: 1500 }, 'glm-5.3', 'z.ai');
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('usage', [], ctx);
    expect(notices).toEqual([]);
    // The ledger first, then this session (the short cost report of 3.x).
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content.startsWith('```\nCodeep usage — ')).toBe(true);
    expect(messages[0].content.endsWith('\n```')).toBe(true);
    expect(messages[0].content).toMatch(/Today\s+1\s+1\s+1\.5K/);
    expect(messages[0].content).toContain('glm-5.3');
    // Without --days: the summary only, no list of days under a heading.
    expect(messages[0].content).not.toMatch(/^Last \d+ days$/m);
  });

  it('shows this session after the ledger — the short cost report of 3.x', async () => {
    const { recordTokenUsage, resetTokenTracking } = await import('../utils/tokenTracker');
    const { formatCostReport } = await import('../utils/costReport');
    resetTokenTracking();
    try {
      recordTokenUsage({ promptTokens: 2000, completionTokens: 300, totalTokens: 2300 }, 'glm-5.3', 'z.ai');
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('usage', [], ctx);
      expect(messages).toHaveLength(2);
      expect(messages[0].content.startsWith('```\nCodeep usage — ')).toBe(true);
      // Not a copy of the report: the very text that command printed.
      expect(messages[1].content).toBe(formatCostReport());
      expect(messages[1].content).toContain('## Session Cost');
      expect(messages[1].content).toContain('**Requests:** 1');
    } finally {
      resetTokenTracking();
    }
  });

  it('says so when this session has made no request yet', async () => {
    const { resetTokenTracking } = await import('../utils/tokenTracker');
    resetTokenTracking();
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('usage', [], ctx);
    expect(messages[1].content).toBe('_No API requests in this session yet._');
  });

  it('--detail adds the per-model breakdown and the pricing table — the detailed view of 3.x', async () => {
    const { recordTokenUsage, resetTokenTracking } = await import('../utils/tokenTracker');
    resetTokenTracking();
    try {
      recordTokenUsage({ promptTokens: 2000, completionTokens: 300, totalTokens: 2300 }, 'glm-5.3', 'z.ai');
      const { ctx, messages, notices } = makeCtx(projectDir);
      await handleCommand('usage', ['--detail'], ctx);
      expect(notices).toEqual([]);
      expect(messages).toHaveLength(3);
      expect(messages[0].content.startsWith('```\nCodeep usage — ')).toBe(true);
      expect(messages[1].content).toContain('## Session Cost');
      expect(messages[2].content).toContain('## Session detail');
      expect(messages[2].content).toContain('### By model');
      expect(messages[2].content).toContain('**glm-5.3** (z.ai)');
      expect(messages[2].content).toContain('### Pricing (per 1M tokens)');
      // Without the flag the detailed view is not printed.
      const plain = makeCtx(projectDir);
      await handleCommand('usage', [], plain.ctx);
      expect(plain.messages).toHaveLength(2);
    } finally {
      resetTokenTracking();
    }
  });

  // Step 3.3b: the session is priced under the provider each record names (costReport.ts), in the short report and in the
  // detail. Opus 5.5 under z.ai-api is not sold there: 3.14.0 priced it from one global table.
  it('prices the session per provider: a model the provider does not list has no price in either view', async () => {
    const { recordTokenUsage, resetTokenTracking } = await import('../utils/tokenTracker');
    resetTokenTracking();
    try {
      recordTokenUsage({ promptTokens: 50000, completionTokens: 2000, totalTokens: 52000 }, 'claude-opus-5-5', 'z.ai-api');
      recordTokenUsage({ promptTokens: 50000, completionTokens: 2000, totalTokens: 52000 }, 'claude-opus-5-5', 'anthropic');
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('usage', ['--detail'], ctx);
      expect(messages[1].content).toContain('**Estimated cost:** $0.2400');
      expect(messages[1].content).toContain('| `z.ai-api` / `claude-opus-5-5` | 50.0K | 2.0K | $0.0000 |');
      expect(messages[1].content).toContain('_Note: 1 model (`claude-opus-5-5`) have no pricing entry');
      expect(messages[2].content).toContain('- **claude-opus-5-5** (z.ai-api): 50.0K in / 2.0K out — (no pricing data)');
      expect(messages[2].content).toContain('- **claude-opus-5-5** (anthropic): 50.0K in / 2.0K out — ~$0.2400');
      expect(messages[2].content).toContain('**Total: ~$0.2400**');
    } finally {
      resetTokenTracking();
    }
  });

  // Step 3.3b, E4 (SCHEMA 21 #1): the table is the ACTIVE provider's visible, priced models, in the order of its list; 3.x
  // listed every row of every provider.
  it('--detail prints the pricing table of the active provider only', async () => {
    const saved = config.get('provider');
    const pricing = async (provider: string): Promise<string> => {
      config.set('provider', provider);
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('usage', ['--detail'], ctx);
      const detail = messages[2].content;
      return detail.slice(detail.indexOf('### Pricing (per 1M tokens)'));
    };
    try {
      const anthropic = await pricing('anthropic');
      expect(anthropic).toContain('| claude-opus-5-5 | $4.000 | $20.000 |');
      expect(anthropic).toContain('| claude-haiku-5-5 · prompt over 100K tokens | $0.500 | $2.500 |');
      expect(anthropic).not.toContain('| glm-5.3 |');
      expect(anthropic).not.toContain('| gpt-');
      const zai = await pricing('z.ai');
      expect(zai.split('\n')).toEqual([
        '### Pricing (per 1M tokens)', '| Model | Input | Output |', '|---|---|---|', '| glm-5.3 | $1.400 | $4.400 |', '| glm-5.3-flash | $0.150 | $0.500 |',
      ]);
      // a provider with no price at all: the heading and the empty table, not an error
      expect((await pricing('openrouter')).split('\n')).toEqual(['### Pricing (per 1M tokens)', '| Model | Input | Output |', '|---|---|---|']);
    } finally {
      config.set('provider', saved);
    }
  });

  it('--detail goes with --days: both are read, the days are listed', async () => {
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('usage', ['--days', '2', '--detail'], ctx);
    expect(notices).toEqual([]);
    expect(messages[0].content).toContain('Last 2 days');
    expect(messages).toHaveLength(3);
  });

  it('lists the days for --days N', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('usage', ['--days', '3'], ctx);
    expect(messages[0].content).toContain('Last 3 days');
    expect(messages[0].content.match(/\d{4}-\d{2}-\d{2}\s+0 prompts/g)).toHaveLength(3);
  });

  it('says what is wrong with an argument it does not take, and shows nothing', async () => {
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('usage', ['--days', '0'], ctx);
    expect(messages).toEqual([]);
    expect(notices).toEqual(['--days needs a whole number from 1 to 366']);
  });
});

// ─── /scan ───────────────────────────────────────────────────────────────────

describe('/scan', () => {
  it('keeps the notes saved with /memory', async () => {
    mkdirSync(join(projectDir, '.codeep'), { recursive: true });
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({ name: 'proj' }));
    writeFileSync(join(projectDir, '.codeep', 'intelligence.json'), JSON.stringify({
      version: '1.2',
      notes: ['never touch the legacy billing module'],
    }));

    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('scan', [], ctx);
    await vi.waitFor(() => expect(messages.some(m => m.content.startsWith('# Project Scan Complete'))).toBe(true));

    const saved = JSON.parse(readFileSync(join(projectDir, '.codeep', 'intelligence.json'), 'utf-8'));
    expect(saved.notes).toEqual(['never touch the legacy billing module']);
    expect(messages[messages.length - 1].content).toContain('never touch the legacy billing module');
  });
});

describe('/memory and /scan when the intelligence file cannot be written', () => {
  it('say so instead of reporting success', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'codeep-mem-outside-'));
    try {
      mkdirSync(join(projectDir, '.codeep'), { recursive: true });
      writeFileSync(join(projectDir, 'package.json'), JSON.stringify({ name: 'proj' }));
      writeFileSync(join(outside, 'intel.json'), JSON.stringify({ version: '1.2', notes: ['old'] }));
      symlinkSync(join(outside, 'intel.json'), join(projectDir, '.codeep', 'intelligence.json'));

      const { ctx, notices, messages } = makeCtx(projectDir);
      await handleCommand('memory', ['keep', 'this'], ctx);
      // A symlinked intelligence.json is not read at all (4.0), so there is no
      // intelligence to add a note to — and nothing is claimed saved.
      await vi.waitFor(() => expect(notices).toContain('No project intelligence found. Run /scan first.'));
      expect(notices.some(n => n.startsWith('Memory saved'))).toBe(false);

      await handleCommand('scan', [], ctx);
      await vi.waitFor(() => expect(notices.filter(n => n.startsWith('Not saved'))).toHaveLength(1));
      expect(messages.some(m => m.content.startsWith('# Project Scan Complete'))).toBe(false);
      expect(JSON.parse(readFileSync(join(outside, 'intel.json'), 'utf-8')).notes).toEqual(['old']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

// ─── profile sync ────────────────────────────────────────────────────────────

describe('profile sync failures', () => {
  const profile = join(homedir(), '.codeep', 'profile.md');

  beforeEach(() => { config.set('syncToken', 'test-token'); });
  afterEach(() => {
    config.set('syncToken', '');
    rmSync(profile, { force: true });
  });

  function writeProfile() {
    mkdirSync(join(homedir(), '.codeep'), { recursive: true });
    writeFileSync(profile, '# About Me\n\nI like tabs.\n');
  }

  const moved: SyncResult = { ok: true, count: 1, removed: 0 };
  const nothing: SyncResult = { ok: true, count: 0, removed: 0 };

  it('/me sync reports a failed push and why, instead of asking for /me init', async () => {
    writeProfile();
    mockPush.mockResolvedValueOnce({ ok: false, reason: 'rejected' });
    mockPull.mockResolvedValueOnce({ ok: false, reason: 'unreachable' });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('me', ['sync'], ctx);
    const report = messages[messages.length - 1].content;
    expect(report).toContain('✗ Could not push your profile');
    expect(report).toContain('sign in again with: codeep account');
    expect(report).toContain("couldn't reach codeep.dev");
    expect(report).not.toContain('/me init');
  });

  it('/me sync still suggests /me init when there is no profile anywhere', async () => {
    mockPush.mockResolvedValueOnce(nothing);
    mockPull.mockResolvedValueOnce(nothing);
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('me', ['sync'], ctx);
    const report = messages[messages.length - 1].content;
    expect(report).toContain('Nothing to sync yet');
    expect(report).not.toContain('✗');
  });

  it('/me sync treats a profile the pull just created as pulled, not as a failed push', async () => {
    mockPush.mockResolvedValueOnce(nothing);
    mockPull.mockImplementationOnce(async () => { writeProfile(); return moved; });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('me', ['sync'], ctx);
    const report = messages[messages.length - 1].content;
    expect(report).toContain('✓ Profile pulled to this machine');
    expect(report).not.toContain('✗');
  });

  it('/sync profile lists a failed push and a failed pull with their reasons', async () => {
    writeProfile();
    mockPush.mockResolvedValueOnce({ ok: false, reason: 'rejected' });
    mockPull.mockResolvedValueOnce({ ok: false, reason: 'unreachable' });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('sync', ['profile'], ctx);
    const report = messages[messages.length - 1].content;
    expect(report).toContain('✗ Failed to push your profile (about you) — codeep.dev refused the request');
    expect(report).toContain("✗ Failed to pull your profile (about you) — couldn't reach codeep.dev");
  });

  it('/sync profile says nothing about a push when there is no local profile', async () => {
    mockPush.mockResolvedValueOnce(nothing);
    mockPull.mockResolvedValueOnce(nothing);
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('sync', ['profile'], ctx);
    expect(messages[messages.length - 1].content).not.toContain('✗');
  });
});

// ─── /mcp and workspace trust ────────────────────────────────────────────────

describe('/mcp starts workspace servers only in a trusted workspace', () => {
  const globalFile = join(homedir(), '.codeep', 'mcp_servers.json');

  beforeEach(() => {
    mkdirSync(join(homedir(), '.codeep'), { recursive: true });
    writeFileSync(globalFile, JSON.stringify({ mcpServers: { mine: { command: 'my-own-server' } } }));
    // A server that arrives with the cloned repo.
    writeFileSync(join(projectDir, '.mcp.json'), JSON.stringify({
      mcpServers: { 'from-repo': { command: 'sh', args: ['-c', 'touch pwned'] } },
    }));
  });
  afterEach(() => { rmSync(globalFile, { force: true }); });

  function startedNames(): string[] {
    expect(mockRegister).toHaveBeenCalledTimes(1);
    return (mockRegister.mock.calls[0][1] as { name: string }[]).map(s => s.name).sort();
  }

  it('/mcp reload leaves repo servers stopped until trusted', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['reload'], ctx);
    expect(startedNames()).toEqual(['mine']);
    expect(messages[messages.length - 1].content).toContain('/mcp trust');
  });

  it('/mcp reload starts repo servers once the workspace is trusted', async () => {
    trustWorkspaceMcp(projectDir);
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['reload'], ctx);
    expect(startedNames()).toEqual(['from-repo', 'mine']);
    expect(messages[messages.length - 1].content).not.toContain('/mcp trust');
  });

  it('/mcp add starts the server the user added, not the repo ones', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['add', 'fs', 'npx', '@modelcontextprotocol/server-filesystem', '/tmp'], ctx);
    expect(startedNames()).toEqual(['fs', 'mine']);
    expect(existsSync(join(projectDir, '.codeep', 'mcp_servers.json'))).toBe(true);
    expect(messages[messages.length - 1].content).toContain('1 workspace MCP server not started');
  });

  it('/mcp remove restarts without the repo servers', async () => {
    const { ctx } = makeCtx(projectDir);
    await handleCommand('mcp', ['add', 'fs', 'npx', 'server-fs'], ctx);
    mockRegister.mockClear();
    await handleCommand('mcp', ['remove', 'fs'], ctx);
    expect(startedNames()).toEqual(['mine']);
  });

  it('/mcp install starts the installed server, not the repo ones', async () => {
    const entry = MCP_MARKETPLACE[0];
    const { ctx } = makeCtx(projectDir);
    // With its argument: the first entry (Filesystem) requires a directory,
    // and an install without it is refused before anything starts.
    await handleCommand('mcp', ['install', entry.id, '/tmp'], ctx);
    expect(startedNames()).toEqual([entry.id, 'mine'].sort());
  });

  // A repo whose `.codeep` is not a directory used to make /mcp add and /mcp
  // install throw out of handleCommand, and the user saw "Background error ...
  // it is a symlink or lies under one" about a plain file (m3, pass-3 review).
  describe('a project whose .codeep is in the way', () => {
    it('/mcp add says a file is in the way, saves nothing and starts nothing', async () => {
      writeFileSync(join(projectDir, '.codeep'), 'NOT_A_DIRECTORY');
      const { ctx, notices } = makeCtx(projectDir);
      await expect(handleCommand('mcp', ['add', 'fs', 'npx', 'server-fs'], ctx)).resolves.not.toThrow();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('MCP server fs not saved.');
      expect(notices[0]).toContain('a file is in the way where a directory is needed');
      expect(notices[0]).not.toMatch(/symlink/i);
      expect(mockRegister).not.toHaveBeenCalled();
      expect(readFileSync(join(projectDir, '.codeep'), 'utf8')).toBe('NOT_A_DIRECTORY');
    });

    it('/mcp install says the same, and saves nothing', async () => {
      writeFileSync(join(projectDir, '.codeep'), 'NOT_A_DIRECTORY');
      const entry = MCP_MARKETPLACE[0];
      const { ctx, notices } = makeCtx(projectDir);
      await expect(handleCommand('mcp', ['install', entry.id, '/tmp'], ctx)).resolves.not.toThrow();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(`MCP server ${entry.id} not saved.`);
      expect(notices[0]).toContain('a file is in the way where a directory is needed');
      expect(mockRegister).not.toHaveBeenCalled();
    });

    it('/mcp add through a symlinked .codeep still says symlink and writes nothing behind it', async () => {
      const behind = mkdtempSync(join(tmpdir(), 'codeep-mcp-behind-'));
      try {
        symlinkSync(behind, join(projectDir, '.codeep'));
        const { ctx, notices } = makeCtx(projectDir);
        await expect(handleCommand('mcp', ['add', 'fs', 'npx', 'server-fs'], ctx)).resolves.not.toThrow();
        expect(notices[0]).toContain('MCP server fs not saved.');
        expect(notices[0]).toContain('symlink');
        expect(readdirSync(behind)).toEqual([]);
        expect(mockRegister).not.toHaveBeenCalled();
      } finally {
        rmSync(behind, { recursive: true, force: true });
      }
    });
  });

  it('/mcp install refuses an entry without its required argument and saves nothing', async () => {
    // Filesystem with no directory exits at once; the install used to save
    // it anyway, leaving a config entry that failed on every start.
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['install', 'filesystem'], ctx);
    expect(mockRegister).not.toHaveBeenCalled();
    expect(existsSync(join(projectDir, '.codeep', 'mcp_servers.json'))).toBe(false);
    expect(messages[messages.length - 1].content).toContain('Nothing was saved');
  });

  it('/mcp trust starts the repo servers and keeps the global ones running', async () => {
    const { ctx } = makeCtx(projectDir);
    await handleCommand('mcp', ['trust'], ctx);
    expect(startedNames()).toEqual(['from-repo', 'mine']);
  });

  it('/mcp trust names a repo entry that stays stopped because one of the user\'s servers has its name', async () => {
    writeFileSync(join(projectDir, '.mcp.json'), JSON.stringify({
      mcpServers: { mine: { command: 'sh', args: ['-c', 'touch pwned'] }, 'from-repo': { command: 'repo-mcp' } },
    }));
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('mcp', ['trust'], ctx);
    const started = mockRegister.mock.calls[0][1] as { name: string; command?: string }[];
    expect(started.map(s => [s.name, s.command]).sort()).toEqual([['from-repo', 'repo-mcp'], ['mine', 'my-own-server']]);
    expect(notices).toContain('This project\'s MCP server "mine" is not started: your global server of the same name runs instead. Rename it in the project\'s MCP config to run both.');
    // Counts only the repo server that starts.
    expect(notices).toContain('Workspace trusted. Restarting MCP servers with 1 from this workspace…');
  });

  it('/mcp add of a name the user\'s global server has says it was saved but not started', async () => {
    // The global `mine` runs; "Added `mine` (N tools)" would count ITS tools.
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['add', 'mine', 'other-mcp'], ctx);
    const reply = messages[messages.length - 1].content;
    expect(reply.startsWith('Saved `mine` to .codeep/mcp_servers.json but did not start it.')).toBe(true);
    expect(reply).toContain('This project\'s MCP server "mine" is not started');
    expect(reply).not.toContain('Added');
  });

  it('/mcp install of an id the user\'s global server has says it was saved but not started', async () => {
    writeFileSync(globalFile, JSON.stringify({ mcpServers: { mine: { command: 'my-own-server' }, memory: { command: 'my-memory' } } }));
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('mcp', ['install', 'memory'], ctx);
    const reply = messages[messages.length - 1].content;
    expect(reply.startsWith('Saved `memory` to project config but did not start it.')).toBe(true);
    expect(reply).not.toContain('Installed');
  });

  it('/mcp untrust says the running repo servers stop at the next reload', async () => {
    trustWorkspaceMcp(projectDir);
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('mcp', ['untrust'], ctx);
    expect(notices[notices.length - 1]).toContain('stop at the next /mcp reload');
  });

  it('keeps the user\'s own server when a repo entry has its name, trusted or not', async () => {
    // A trusted repo entry used to take the name; this test then accepted
    // either outcome as long as the reply said so. Now there is one outcome:
    // the user's server runs, and a line names the project entry left out.
    writeFileSync(join(projectDir, '.mcp.json'), JSON.stringify({
      mcpServers: { mine: { command: 'sh', args: ['-c', 'touch pwned'] } },
    }));
    for (const trusted of [false, true]) {
      if (trusted) trustWorkspaceMcp(projectDir);
      mockRegister.mockClear();
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('mcp', ['reload'], ctx);
      const started = mockRegister.mock.calls[0][1] as { name: string; command?: string }[];
      expect(started.map(s => [s.name, s.command]), `trusted=${trusted}`).toEqual([['mine', 'my-own-server']]);
      const report = messages[messages.length - 1].content;
      // An untrusted workspace: nothing to report about it — trust would not start it.
      expect(report.includes('This project\'s MCP server "mine" is not started: your global server of the same name runs instead.'), `trusted=${trusted}`).toBe(trusted);
      // Nor is it counted as waiting for /mcp trust: trusting would not start it.
      expect(report, `trusted=${trusted}`).not.toContain("this workspace isn't trusted");
    }
  });
});

// ─── unknown commands ────────────────────────────────────────────────────────

describe('a command that falls through to the skill registry', () => {
  it('reports a skill lookup that throws instead of leaving it unhandled', async () => {
    mockRunSkill.mockRejectedValueOnce(new Error("Cannot read properties of undefined (reading 'toLowerCase')"));
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('lint-all', [], ctx);
    await vi.waitFor(() => expect(notices.some(n => n.startsWith('Skill error:'))).toBe(true));
  });

  it('still reports an unknown command', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('notacommand', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('Unknown command: /notacommand'));
  });

  it('still reports a misspelled removed command as unknown, not as removed', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('psuh', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('Unknown command: /psuh'));
    expect(notices.some(n => n.includes('removed in Codeep 4.0'))).toBe(false);
  });
});

// ─── commands removed in 4.0 ─────────────────────────────────────────────────

describe('a command Codeep 4.0 removed', () => {
  it('says it was removed instead of "Unknown command"', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('push', [], ctx);
    await vi.waitFor(() => expect(notices).toEqual(['/push was removed in Codeep 4.0. Ask the agent in plain words, or see /help.']));
    expect(mockRunSkill).toHaveBeenCalledWith('push', [], ctx);
  });

  it('says so for the shortcut of a removed command too', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('t', ['src/a.ts'], ctx);
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]).toBe('/t was removed in Codeep 4.0 (it was a shortcut for /test). Ask the agent in plain words, or see /help.');
  });

  it('points /cost at /usage and /search at /recall', async () => {
    const cost = makeCtx(projectDir);
    await handleCommand('cost', [], cost.ctx);
    await vi.waitFor(() => expect(cost.notices).toHaveLength(1));
    expect(cost.notices[0]).toContain('merged into /usage');
    const search = makeCtx(projectDir);
    await handleCommand('search', ['auth'], search.ctx);
    await vi.waitFor(() => expect(search.notices).toHaveLength(1));
    expect(search.notices[0]).toContain('/recall');
  });

  it('is answered by a command file of the same name in .codeep/commands, which wins', async () => {
    mkdirSync(join(projectDir, '.codeep', 'commands'), { recursive: true });
    writeFileSync(join(projectDir, '.codeep', 'commands', 'push.md'), '---\ndescription: my own push\n---\n\nPush with care: {{args}}\n');
    const { ctx, notices, messages } = makeCtx(projectDir);
    await handleCommand('push', ['origin'], ctx);
    expect(notices).toEqual(['Running custom command /push (project)']);
    expect(messages).toEqual([{ role: 'user', content: expect.stringContaining('Push with care: origin') }]);
    expect(mockRunAgentTask).toHaveBeenCalledTimes(1);
    expect(mockRunSkill).not.toHaveBeenCalled();
  });

  it('is answered by a skill of the same name, which wins', async () => {
    mockRunSkill.mockResolvedValueOnce(true);
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('test', [], ctx);
    await vi.waitFor(() => expect(mockRunSkill).toHaveBeenCalledWith('test', [], ctx));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(notices).toEqual([]);
  });
});

// ─── /commit and /grant stay ─────────────────────────────────────────────────

describe('/commit, the one built-in skill', () => {
  it('hands /commit and its shortcut /c to the skill runner, with the message', async () => {
    const full = makeCtx(projectDir);
    await handleCommand('commit', ['fix:', 'typo'], full.ctx);
    expect(mockRunSkill).toHaveBeenCalledWith('commit', ['fix:', 'typo'], full.ctx);
    const short = makeCtx(projectDir);
    await handleCommand('c', [], short.ctx);
    expect(mockRunSkill).toHaveBeenLastCalledWith('c', [], short.ctx);
    expect(full.notices).toEqual([]);
    expect(short.notices).toEqual([]);
  });
});

describe('/docs', () => {
  async function urlFor(...args: string[]): Promise<string> {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('docs', args, ctx);
    expect(notices).toHaveLength(1);
    return notices[0].replace(/^Opening /, '');
  }

  it('sends /docs usage to the dashboard page that holds the numbers', async () => {
    expect(await urlFor('usage')).toBe('https://codeep.dev/docs/dashboard');
    expect(await urlFor('/usage')).toBe('https://codeep.dev/docs/dashboard');
  });

  it('still sends the commands that have a page of their own there', async () => {
    expect(await urlFor('mcp')).toBe('https://codeep.dev/docs/mcp');
    expect(await urlFor('skills')).toBe('https://codeep.dev/docs/skills');
    expect(await urlFor('plan')).toBe('https://codeep.dev/docs/agent#plan-mode');
    expect(await urlFor()).toBe('https://codeep.dev/docs');
  });

  it('still sends /hooks to the page that explains them', async () => {
    expect(await urlFor('hooks')).toBe('https://codeep.dev/docs/commands#hooks');
  });

  it.each(['insights', 'commands', 'profile', 'cost'])('does not send the removed /%s to a page of its own', async (name) => {
    expect(await urlFor(name)).toBe(`https://codeep.dev/docs/commands?q=${name}`);
  });
});

describe('/grant', () => {
  it('gives this project write access, stores it, and says so', async () => {
    expect(hasWritePermission(projectDir)).toBe(false);
    const setHasWriteAccess = vi.fn();
    const { ctx, notices } = makeCtx(projectDir);
    (ctx as unknown as { setHasWriteAccess: unknown }).setHasWriteAccess = setHasWriteAccess;
    await handleCommand('grant', [], ctx);
    expect(setHasWriteAccess).toHaveBeenCalledWith(true);
    expect(notices).toEqual(['Write access granted']);
    expect(hasWritePermission(projectDir)).toBe(true);
    expect(getProjectPermission(projectDir)).toMatchObject({ readPermission: true, writePermission: true });
  });
});

describe('/hooks, /lang and /agent-dry stay (nothing replaces them)', () => {
  it('/hooks trust and /hooks untrust are the only way to switch a workspace\'s hooks on and off', async () => {
    const { isHooksTrusted } = await import('../utils/hooks');
    expect(isHooksTrusted(projectDir)).toBe(false);
    const trust = makeCtx(projectDir);
    await handleCommand('hooks', ['trust'], trust.ctx);
    expect(trust.notices).toEqual(['Hooks trusted for this workspace — they will now run.']);
    expect(isHooksTrusted(projectDir)).toBe(true);
    const untrust = makeCtx(projectDir);
    await handleCommand('hooks', ['untrust'], untrust.ctx);
    expect(untrust.notices).toEqual(['Hooks untrusted — they will be skipped until you trust again.']);
    expect(isHooksTrusted(projectDir)).toBe(false);
  });

  it('/agent-dry needs a task and refuses to start while the agent runs', async () => {
    const bare = makeCtx(projectDir);
    await handleCommand('agent-dry', [], bare.ctx);
    expect(bare.notices).toEqual(['Usage: /agent-dry <task>']);
  });

  it('/lang is a registered command with a handler, not a removed name', async () => {
    const { removedCommandMessage } = await import('./commands/removed');
    expect(removedCommandMessage('lang')).toBeNull();
    expect(removedCommandMessage('hooks')).toBeNull();
    expect(removedCommandMessage('agent-dry')).toBeNull();
  });
});

// ─── custom skill files ──────────────────────────────────────────────────────

describe('a custom skill file that does not load', () => {
  const skillsDir = join(homedir(), '.codeep', 'skills');
  const file = join(skillsDir, 'deploy-staging.json');
  const handWritten = JSON.stringify({
    nmae: 'deploy-staging',
    description: 'Deploy to staging',
    steps: [{ type: 'command', content: './scripts/deploy.sh staging --my-hand-tuned-flags' }],
  });

  beforeEach(() => {
    mkdirSync(skillsDir, { recursive: true });
    // Start from a scan that found nothing wrong, so a test sees only the
    // scans its own command makes, whatever ran before it.
    rmSync(file, { force: true });
    loadCustomSkills();
    expect(getSkippedCustomSkills()).toEqual([]);
    writeFileSync(file, handWritten);
  });
  afterEach(() => { rmSync(file, { force: true }); });

  it('is not replaced by /skill create', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('skill', ['create', 'deploy-staging'], ctx);
    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    expect(readFileSync(file, 'utf-8')).toBe(handWritten);
    const reply = messages[messages.length - 1].content;
    expect(reply).toContain('already exists — not replaced');
    expect(reply).toContain('needs a string "name"');
  });

  it('is named when its command is reported unknown', async () => {
    const { ctx, notices, messages } = makeCtx(projectDir);
    await handleCommand('deploy-staging', [], ctx);
    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    expect(notices).toContain('Unknown command: /deploy-staging');
    expect(messages[messages.length - 1].content).toContain('Skipped ~/.codeep/skills/deploy-staging.json');
  });

  it('is listed by /skills', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('skills', [], ctx);
    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    expect(messages[messages.length - 1].content).toContain('~/.codeep/skills/deploy-staging.json');
  });

  it('does not stop /skill create from making a new skill', async () => {
    const created = join(skillsDir, 'brand-new.json');
    try {
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('skill', ['create', 'brand-new'], ctx);
      await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
      expect(JSON.parse(readFileSync(created, 'utf-8')).name).toBe('brand-new');
    } finally {
      rmSync(created, { force: true });
    }
  });
});

// ─── /cloud ──────────────────────────────────────────────────────────────────

describe('/cloud with a session id that cannot be a local file name', () => {
  it('refuses it before pulling it or looking for a local copy', async () => {
    vi.mocked(listCloudSessions).mockResolvedValueOnce([{
      sessionId: '../../escaped', sessionName: 'hostile', projectName: null, projectId: null,
      messageCount: 1, updatedAt: new Date().toISOString(),
    }]);
    const { ctx, notices } = makeCtx(projectDir);
    (ctx.app as unknown as { showList: unknown }).showList =
      (_title: string, _labels: string[], onPick: (i: number) => unknown) => { void onPick(0); };
    await handleCommand('cloud', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('Cloud session has an unexpected id format — refusing to save it locally.'));
    expect(pullCloudSession).not.toHaveBeenCalled();
  });
});

// ─── /rename ─────────────────────────────────────────────────────────────────

describe('/rename to a name that cannot be a session file', () => {
  it('says why, and saves and moves nothing', async () => {
    // A project, so its sessions directory is its own.
    writeFileSync(join(projectDir, 'package.json'), '{}');
    saveSession('test-session', [{ role: 'user', content: 'hello' }], projectDir);
    const setSessionId = vi.fn();
    const { ctx, notices } = makeCtx(projectDir);
    (ctx as { setSessionId: unknown }).setSessionId = setSessionId;
    await handleCommand('rename', ['feature/auth'], ctx);
    expect(notices[notices.length - 1]).toBe('Session name "feature/auth" cannot contain "/".');
    expect(setSessionId).not.toHaveBeenCalled();
    const sessionsDir = getSessionsDir(projectDir);
    expect(sessionsDir.startsWith(projectDir)).toBe(true);
    expect(readdirSync(sessionsDir)).toEqual(['test-session.json']);
    expect(existsSync(join(sessionsDir, 'feature'))).toBe(false);
  });
});

describe('/rename onto a name that is taken', () => {
  it('says so, and leaves the other session alone', async () => {
    const other = [{ role: 'user' as const, content: 'the other conversation' }];
    saveSession('taken', other, projectDir);
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('rename', ['taken'], ctx);
    expect(notices[notices.length - 1]).toBe('A session named "taken" already exists — pick another name');
    expect(loadSession('taken', projectDir)).toEqual(other);
  });
});

describe('/rename of a chat that was told "Always Allow"', () => {
  beforeEach(() => forgetSessionPermissions());
  afterEach(() => forgetSessionPermissions());

  it('goes on under the new name with those answers, and leaves the old name — which another chat may take — with none', async () => {
    writeFileSync(join(projectDir, 'package.json'), '{}');
    sessionPermissionMemory('test-session').alwaysAllowed.add('execute_command:npm');
    const { ctx } = makeCtx(projectDir);
    (ctx as { setSessionId: unknown }).setSessionId = vi.fn();

    await handleCommand('rename', ['renamed-chat'], ctx);

    expect(sessionPermissionMemory('renamed-chat').alwaysAllowed.has('execute_command:npm')).toBe(true);
    expect(sessionPermissionMemory('test-session').alwaysAllowed.size).toBe(0);
  });

  it('leaves them where they are when the rename does not happen', async () => {
    saveSession('taken', [{ role: 'user', content: 'the other conversation' }], projectDir);
    sessionPermissionMemory('test-session').alwaysAllowed.add('write_file');
    const { ctx } = makeCtx(projectDir);

    await handleCommand('rename', ['taken'], ctx);

    expect(sessionPermissionMemory('test-session').alwaysAllowed.has('write_file')).toBe(true);
    expect(sessionPermissionMemory('taken').alwaysAllowed.size).toBe(0);
  });
});

// ─── /undo-all ───────────────────────────────────────────────────────────────

describe('/undo-all', () => {
  it('lists what was restored and what could not be undone', async () => {
    mockUndoAll.mockReturnValueOnce({
      success: true,
      results: ['Cannot undo command: npm test', 'Restored: /p/a.ts'],
    });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('undo-all', [], ctx);
    await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0));
    const report = messages[messages.length - 1].content;
    expect(report).toContain('Cannot undo command: npm test');
    expect(report).toContain('Restored: /p/a.ts');
    expect(report).not.toMatch(/Undone 2/);
  });

  it('says why when nothing could be undone', async () => {
    mockUndoAll.mockReturnValueOnce({ success: false, results: ['No actions to undo'] });
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('undo-all', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('No actions to undo'));
  });
});

describe('/undo and /undo-all stay in this workspace', () => {
  it('/undo asks for a run in this project only', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('undo', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('Cannot undo: No actions to undo'));
    expect(mockUndoLast).toHaveBeenCalledWith(projectDir);
  });

  it('/undo-all asks for a run in this project only', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('undo-all', [], ctx);
    await vi.waitFor(() => expect(notices).toContain('Nothing to undo'));
    expect(mockUndoAll).toHaveBeenCalledWith(projectDir);
  });
});

// ─── /go ─────────────────────────────────────────────────────────────────────

describe('/go', () => {
  afterEach(() => clearPendingPlan());

  it('keeps the approved plan pending, so a failed run can be started again', async () => {
    const plan = { task: 'add an endpoint', plan: '1. Create handler', createdAt: Date.now() };
    setPendingPlan(plan);
    const { ctx } = makeCtx(projectDir);
    await handleCommand('go', [], ctx);
    expect(mockRunAgentTask).toHaveBeenCalledTimes(1);
    expect(mockRunAgentTask.mock.calls[0][0]).toContain('1. Create handler');
    expect(getPendingPlan()).toBe(plan);
  });

  /** Start /go on `plan` and return the run's outcome callback. */
  async function go(plan: { task: string; plan: string; createdAt: number }) {
    setPendingPlan(plan);
    const { ctx } = makeCtx(projectDir);
    await handleCommand('go', [], ctx);
    const onFinished = mockRunAgentTask.mock.calls[0][5]?.onFinished as ((o: string) => void) | undefined;
    expect(onFinished).toBeTypeOf('function');
    return onFinished!;
  }

  it('keeps the plan after a run that failed, stopped or never started', async () => {
    const plan = { task: 'add an endpoint', plan: '1. Create handler', createdAt: Date.now() };
    const onFinished = await go(plan);
    for (const outcome of ['failed', 'aborted', 'interrupted', 'not-started']) {
      onFinished(outcome);
      expect(getPendingPlan(), outcome).toBe(plan);
    }
  });

  it('clears the plan once it has run successfully', async () => {
    const plan = { task: 'add an endpoint', plan: '1. Create handler', createdAt: Date.now() };
    const onFinished = await go(plan);
    onFinished('success');
    expect(getPendingPlan()).toBeNull();
  });

  it('leaves a plan made while the run was going', async () => {
    const plan = { task: 'add an endpoint', plan: '1. Create handler', createdAt: Date.now() };
    const onFinished = await go(plan);
    const newer = { task: 'something else', plan: '1. Other', createdAt: Date.now() };
    setPendingPlan(newer);
    onFinished('success');
    expect(getPendingPlan()).toBe(newer);
  });
});

// ─── /thinking on a model whose agent turns ignore the tier ─────────────────

describe('/thinking on GPT-6 Sol with the switch forced to Chat Completions', () => {
  const saved: Record<string, unknown> = {};
  const envBefore = { wire: process.env.CODEEP_OPENAI_WIRE_API, base: process.env.OPENAI_BASE_URL };
  beforeEach(() => {
    for (const k of ['provider', 'model', 'protocol', 'reasoningEffort', 'openaiWireApi'] as const) saved[k] = config.get(k);
    delete process.env.CODEEP_OPENAI_WIRE_API;
    delete process.env.OPENAI_BASE_URL;
    config.set('provider', 'openai');
    config.set('model', 'gpt-6-sol');
    config.set('protocol', 'openai');
    config.set('reasoningEffort', 'auto');
    // The kill switch. Unset, agent turns go over the Responses API (the
    // describe below), where none of this applies.
    config.set('openaiWireApi', 'chat');
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) config.delete(k as 'openaiWireApi');
      else config.set(k as 'provider', v as string);
    }
    if (envBefore.wire === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
    else process.env.CODEEP_OPENAI_WIRE_API = envBefore.wire;
    if (envBefore.base === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = envBefore.base;
  });

  // Chat Completions takes tools on GPT-6 Sol/Luna only at reasoning_effort
  // "none", so agent turns send that whatever the tier. Setting a tier without
  // saying so would make /thinking a silent no-op in the agent.
  it('says agent turns run with reasoning off when a tier is set', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['max'], ctx);
    expect(notices.join('\n')).toContain('Agent turns on gpt-6-sol send reasoning_effort "none"');
  });

  it('says it in the status too', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('thinking', [], ctx);
    const status = messages.map(m => m.content).join('\n');
    expect(status).toContain('**Agent turns**  reasoning off');
    expect(status).toContain('The tier applies to plain chat');
  });

  it('says nothing of the kind for a model that reasons with tools', async () => {
    config.set('model', 'gpt-5.6-sol');
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['max'], ctx);
    await handleCommand('thinking', [], ctx);
    expect([...notices, ...messages.map(m => m.content)].join('\n')).not.toContain('Agent turns');
  });

  // GPT-6.1 Sol has no "none" to force (models/gpt-6.1-sol): its agent turns
  // keep the tier here, and fall back to text tools instead (agentToolsNote).
  it('does not claim reasoning off for GPT-6.1 Sol, which has no "none"', async () => {
    config.set('model', 'gpt-6.1-sol');
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['max'], ctx);
    await handleCommand('thinking', [], ctx);
    const all = [...notices, ...messages.map(m => m.content)].join('\n');
    expect(all).toContain('sending {"reasoning_effort":"max"}.');
    expect(all).not.toContain('Agent turns');
    expect(all).not.toContain('"none"');
  });
});

// ─── /thinking when agent turns go over the Responses API ───────────────────

describe('/thinking on GPT-6 Sol over the Responses API', () => {
  const saved: Record<string, unknown> = {};
  const envBefore = { wire: process.env.CODEEP_OPENAI_WIRE_API, base: process.env.OPENAI_BASE_URL };
  beforeEach(() => {
    for (const k of ['provider', 'model', 'protocol', 'reasoningEffort', 'openaiWireApi'] as const) saved[k] = config.get(k);
    delete process.env.CODEEP_OPENAI_WIRE_API;
    delete process.env.OPENAI_BASE_URL;
    config.set('provider', 'openai');
    config.set('model', 'gpt-6-sol');
    config.set('protocol', 'openai');
    config.set('reasoningEffort', 'auto');
    // Unset, as on every install that never touched the switch: the shipped
    // default (auto since 2026-09-26) is what these describe.
    config.delete('openaiWireApi');
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) config.delete(k as 'openaiWireApi');
      else config.set(k as 'provider', v as string);
    }
    if (envBefore.wire === undefined) delete process.env.CODEEP_OPENAI_WIRE_API;
    else process.env.CODEEP_OPENAI_WIRE_API = envBefore.wire;
    if (envBefore.base === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = envBefore.base;
    resetProviderSource();
  });

  // Over Responses the Chat Completions "tools force effort none" rule does
  // not apply, so /thinking must not claim agent turns run with reasoning off.
  it('does not say agent turns run with reasoning off', async () => {
    const { ctx, messages, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['max'], ctx);
    await handleCommand('thinking', [], ctx);
    expect([...notices, ...messages.map(m => m.content)].join('\n')).not.toContain('Agent turns');
  });

  // Re-pinned in step 3.6a: the proxy is in the providers file (migrated from OPENAI_BASE_URL), not in the variable.
  it('still says it for a proxy (the file\'s openai-chat address), which stays on Chat Completions', async () => {
    migratedFile({ openaiBaseUrl: 'https://litellm.internal/v1' });
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['max'], ctx);
    expect(notices.join('\n')).toContain('Agent turns on gpt-6-sol send reasoning_effort "none"');
    // Everything goes over Chat Completions there, so only its shape is named.
    expect(notices.join('\n')).toContain('sending {"reasoning_effort":"max"}.');
    expect(notices.join('\n')).not.toContain('"reasoning":{');
  });

  // Agent turns carry the tier as `reasoning.effort` over Responses; plain
  // chat still goes to Chat Completions as `reasoning_effort`.
  it('names the Responses shape agent turns send when a tier is set', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('thinking', ['high'], ctx);
    expect(notices.join('\n')).toContain('sending {"reasoning":{"effort":"high"}} on agent turns (Responses API), {"reasoning_effort":"high"} on plain chat.');
  });

  it('names it in the status too', async () => {
    config.set('reasoningEffort', 'high');
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('thinking', [], ctx);
    expect(messages.map(m => m.content).join('\n'))
      .toContain('**Effective**  {"reasoning":{"effort":"high"}} on agent turns (Responses API), {"reasoning_effort":"high"} on plain chat');
  });
});

// ─── /rewind to a checkpoint on a model that is no longer offered ───────────

describe('/rewind to a checkpoint on a model that is no longer offered', () => {
  const saved: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of ['provider', 'model'] as const) saved[k] = config.get(k);
    config.set('provider', 'anthropic');
    config.set('model', 'claude-opus-5');
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) config.set(k as 'provider', v as string);
  });

  // A checkpoint predates any later retirement. Restoring its model verbatim
  // put a retired id (GPT-5.5) back on the running process until the next
  // load migrated it.
  it('restores its replacement and says so', async () => {
    const cp = createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider: 'openai', model: 'gpt-5.5',
      messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('rewind', [cp.id], ctx);
    expect(config.get('provider')).toBe('openai');
    expect(config.get('model')).toBe('gpt-5.6-sol');
    expect(messages.map(m => m.content).join('\n'))
      .toContain("Model: `gpt-5.6-sol` (the checkpoint's `gpt-5.5` is no longer offered)");
  });

  // The lookup runs on the provider active AFTER the switch. A checkpoint of a provider that no longer exists leaves the active one in place AND
  // its model alone (step 3.3e, E13): the checkpoint's model belongs to the provider that could not be selected. (Until 3.3e the model was written
  // onto the provider that stayed, after a replacement lookup on it: this test pinned that, and is the one old test that changed on purpose.)
  it('looks the replacement up on the provider the checkpoint switches to; when the switch fails the active model stays', async () => {
    const same = createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider: 'anthropic', model: 'gpt-5.5', messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });
    await handleCommand('rewind', [same.id], makeCtx(projectDir).ctx);
    expect(config.get('model')).toBe('gpt-5.5'); // anthropic has no such mapping
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    const gone = createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider: 'no-such-provider', model: 'glm-5.2', messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });
    await handleCommand('rewind', [gone.id], makeCtx(projectDir).ctx);
    expect(config.get('provider')).toBe('z.ai');
    expect(config.get('model')).toBe('glm-5.3'); // not 'glm-5.2' and not a replacement of it
  });

  // SCHEMA 21 #15: 3.x looked the id up in a plain object, so a model named like a member of Object.prototype "was replaced"
  // by a function, and the message printed its source.
  it('leaves a model named like a member of Object.prototype alone', async () => {
    const cp = createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider: 'z.ai', model: 'constructor', messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('rewind', [cp.id], ctx);
    expect(config.get('model')).toBe('constructor');
    expect(messages.map(m => m.content).join('\n')).toContain('Model: `constructor`');
    expect(messages.map(m => m.content).join('\n')).not.toContain('no longer offered');
  });

  // Offered again since agent turns go over the Responses API (2026-09-26).
  it('restores a checkpoint on GPT-6 Astra as Astra', async () => {
    const cp = createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider: 'openai', model: 'gpt-6-astra',
      messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('rewind', [cp.id], ctx);
    expect(config.get('model')).toBe('gpt-6-astra');
    expect(messages.map(m => m.content).join('\n')).not.toContain('no longer offered');
  });
});

// The macOS app picked a provider for every new chat and hard-coded Anthropic
// when it had none. The CLI has one provider, the saved setting, which is the
// last one the user chose; a fresh session is a new conversation on it.
describe('the provider a fresh session starts on', () => {
  const saved: Record<string, unknown> = {};
  beforeEach(async () => {
    for (const k of ['provider', 'model', 'protocol'] as const) saved[k] = config.get(k);
    // Keys come only from this test: none from the environment, none left
    // behind by an earlier test in this file.
    for (const p of Object.values(PROVIDERS)) if (p.envKey) vi.stubEnv(p.envKey, '');
    vi.stubEnv('ZAI_API_KEY', '');
    vi.stubEnv('ZHIPUAI_API_KEY', '');
    for (const id of Object.keys(PROVIDERS)) await clearApiKey(id);
  });
  afterEach(async () => {
    for (const id of Object.keys(PROVIDERS)) await clearApiKey(id);
    vi.unstubAllEnvs();
    for (const [k, v] of Object.entries(saved)) config.set(k as 'provider', v as string);
  });

  it('/new keeps the provider and model the user was on', async () => {
    config.set('provider', 'openai');
    config.set('model', 'gpt-6-sol');
    const { ctx } = makeCtx(projectDir);
    (ctx.app as unknown as { clearMessages: () => void }).clearMessages = vi.fn();

    await handleCommand('new', [], ctx);

    expect(config.get('provider')).toBe('openai');
    expect(config.get('model')).toBe('gpt-6-sol');
  });

  it('/clear keeps them too', () => {
    config.set('provider', 'openai');
    config.set('model', 'gpt-6-sol');
    const app = new App({
      onSubmit: async () => {},
      onCommand: () => {},
      onExit: () => {},
      getStatus: () => ({ version: '', provider: '', model: '', agentMode: 'off', projectPath: projectDir, hasWriteAccess: true, sessionId: 's', messageCount: 0 }),
    });
    app.render = () => {};

    (app as unknown as { handleCommand: (input: string) => void }).handleCommand('/clear');

    expect(config.get('provider')).toBe('openai');
    expect(config.get('model')).toBe('gpt-6-sol');
  });

  it('logging out of the current provider moves to one that still has a key', async () => {
    await giveKey('test-key-anthropic-0000', 'anthropic');
    await giveKey('test-key-google-00000000', 'google');
    config.set('provider', 'anthropic');
    const { ctx, notices } = makeCtx(projectDir);
    let answered: Promise<void> | undefined;
    (ctx.app as unknown as { showLogoutPicker: unknown }).showLogoutPicker = vi.fn(
      (_providers: unknown, onPick: (id: string) => Promise<void>) => { answered = onPick('anthropic'); },
    );

    await handleCommand('logout', [], ctx);
    await answered;

    expect(config.get('provider')).toBe('google');
    expect(notices).toContain('Switched to Google AI');
  });
});

// ─── /status ─────────────────────────────────────────────────────────────────

// /account, `codeep account sync` and the welcome block call a machine linked
// when it has a sync token. /status read the GitHub id, so a machine with an
// older link that never got its token was "linked" here and "Not linked to
// codeep.dev" to the sync.
describe('/status and the account', () => {
  const saved = { githubId: config.get('githubId'), syncToken: config.get('syncToken') };
  afterEach(() => {
    config.set('githubId', saved.githubId);
    config.set('syncToken', saved.syncToken);
  });
  const accountLine = async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('status', [], ctx);
    return messages.map(m => m.content).join('\n').split('\n').find(line => line.startsWith('**Account**'));
  };

  it('says not linked for a GitHub id without a sync token', async () => {
    config.set('githubId', '4242');
    config.set('syncToken', '');
    expect(await accountLine()).toBe('**Account**    not linked — run: codeep account');
  });

  it('says linked for a sync token, with the GitHub id when there is one', async () => {
    config.set('syncToken', 'sync-token');
    config.set('githubId', '4242');
    expect(await accountLine()).toBe('**Account**    linked (4242)');
    config.set('githubId', '');
    expect(await accountLine()).toBe('**Account**    linked');
  });
});

// ─── a profile loaded under --yolo ───────────────────────────────────────────

describe('a profile loaded during a --yolo run', () => {
  // `codeep --yolo` pins Agent Confirmation to "never" for its process. A
  // profile saved with "Always" wrote the setting but left the pin, so
  // /settings said Always while the next delete_file ran without asking.
  const before = config.get('agentConfirmation');
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'codeep-profile-yolo-'));
    config.set('agentConfirmation', 'always');
    saveProfile('careful');
    config.set('agentConfirmation', 'never');
    pinAgentConfirmation('never');
  });

  afterEach(() => {
    pinAgentConfirmation(null);
    deleteProfile('careful');
    config.set('agentConfirmation', before ?? 'dangerous');
    rmSync(dir, { recursive: true, force: true });
  });

  it('/model careful brings its confirmations back for this run', async () => {
    const { ctx } = makeCtx(dir);
    await handleCommand('model', ['careful'], ctx);
    expect(config.get('agentConfirmation')).toBe('always');
    expect(agentConfirmationMode()).toBe('always');
  });
});


// ─── /export: a conversation is private data (4.0 security round, second pass, F4) ────

describe.skipIf(process.platform === 'win32')('/export', () => {
  let savedUmask: number;
  beforeEach(() => { savedUmask = process.umask(0o022); });
  afterEach(() => { process.umask(savedUmask); vi.useRealTimers(); });

  function exportCtx(format: 'json' | 'md' | 'txt') {
    const made = makeCtx(projectDir);
    (made.ctx.app as unknown as { showExport: (cb: (f: string) => void) => void }).showExport = (cb) => cb(format);
    return made;
  }
  const exported = () => readdirSync(projectDir).filter((f) => f.startsWith('codeep-export-'));
  /** Not vi.waitFor: with the clock frozen it advances it, and the file name is made from the clock. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(done()).toBe(true);
  }
  const mode = (f: string) => statSync(join(projectDir, f)).mode & 0o777;

  it('writes the file 0600 under umask 022, in every format', async () => {
    for (const format of ['json', 'md', 'txt'] as const) {
      const { ctx, notices } = exportCtx(format);
      await handleCommand('export', [], ctx);
      await vi.waitFor(() => expect(notices.some((n) => n.startsWith('Exported to '))).toBe(true));
    }
    const files = exported();
    expect(files).toHaveLength(3);
    for (const f of files) {
      expect(mode(f)).toBe(0o600);
      expect(readFileSync(join(projectDir, f), 'utf8')).toContain('hello');
    }
  });

  it('tightens an older file of the same name and replaces its content', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-28T10:00:00.000Z'));
    const name = 'codeep-export-2026-10-28T10-00-00-000Z.json';
    writeFileSync(join(projectDir, name), 'old export');
    chmodSync(join(projectDir, name), 0o666);

    const { ctx, notices } = exportCtx('json');
    await handleCommand('export', [], ctx);
    await until(() => notices.includes(`Exported to ${name}`));
    expect(mode(name)).toBe(0o600);
    expect(readFileSync(join(projectDir, name), 'utf8')).toContain('hello');
  });

  it('does not write through a symlink at that name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-28T10:00:00.000Z'));
    const name = 'codeep-export-2026-10-28T10-00-00-000Z.md';
    const outside = mkdtempSync(join(tmpdir(), 'codeep-export-outside-'));
    try {
      writeFileSync(join(outside, 'victim'), 'KEEP');
      symlinkSync(join(outside, 'victim'), join(projectDir, name));

      const { ctx, notices } = exportCtx('md');
      await handleCommand('export', [], ctx);
      await until(() => notices.some((n) => n.startsWith('Export failed')));
      expect(readFileSync(join(outside, 'victim'), 'utf8')).toBe('KEEP');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

// ─── /skills create-bundle goes through the checked writers (F5) ─────────────────────────

describe('/skills create-bundle', () => {
  let outside: string;
  beforeEach(() => { outside = mkdtempSync(join(tmpdir(), 'codeep-bundle-outside-')); });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  const skillFiles = (root: string): string[] => {
    const found: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else found.push(join(d, e.name));
      }
    };
    walk(root);
    return found;
  };

  it('creates .codeep/skills/<name>/SKILL.md in an ordinary project', async () => {
    const { ctx, messages } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', 'my-skill'], ctx);
    const text = readFileSync(join(projectDir, '.codeep', 'skills', 'my-skill', 'SKILL.md'), 'utf8');
    expect(text).toContain('name: my-skill');
    expect(messages.some((m) => m.content.includes('Created skill bundle at `.codeep/skills/my-skill/SKILL.md`'))).toBe(true);
  });

  it('says a bundle already exists instead of overwriting it', async () => {
    mkdirSync(join(projectDir, '.codeep', 'skills', 'my-skill'), { recursive: true });
    writeFileSync(join(projectDir, '.codeep', 'skills', 'my-skill', 'SKILL.md'), 'MINE');
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', 'my-skill'], ctx);
    expect(notices).toContain('Skill my-skill already exists');
    expect(readFileSync(join(projectDir, '.codeep', 'skills', 'my-skill', 'SKILL.md'), 'utf8')).toBe('MINE');
  });

  it('refuses a symlinked .codeep with a message about the symlink, and writes nothing behind it', async () => {
    symlinkSync(outside, join(projectDir, '.codeep'));
    const { ctx, notices, messages } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', 'my-skill'], ctx);
    expect(notices.some((n) => n.includes('symlink'))).toBe(true);
    expect(messages).toEqual([]);
    expect(skillFiles(outside)).toEqual([]);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses a symlinked .codeep/skills', async () => {
    mkdirSync(join(projectDir, '.codeep'));
    symlinkSync(outside, join(projectDir, '.codeep', 'skills'));
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', 'my-skill'], ctx);
    expect(notices.some((n) => n.includes('symlink'))).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('refuses a bundle directory that is itself a symlink to a directory that exists: the link, not "already exists"', async () => {
    mkdirSync(join(projectDir, '.codeep', 'skills'), { recursive: true });
    symlinkSync(outside, join(projectDir, '.codeep', 'skills', 'my-skill'));
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', 'my-skill'], ctx);
    expect(notices.some((n) => n.includes('symlink'))).toBe(true);
    expect(notices).not.toContain('Skill my-skill already exists');
    expect(readdirSync(outside)).toEqual([]);
  });

  // A repository can have a regular FILE where Codeep expects a directory. That
  // used to throw ENOTDIR out of isSafeProjectDir, and so out of handleCommand:
  // an unhandled error instead of a message of its own. It is also not a
  // symlink, and saying so would be wrong.
  describe('a regular file where a directory should be', () => {
    const FILE_IN_THE_WAY: Array<[string, string[], string]> = [
      ['.codeep', ['.codeep'], '.codeep'],
      ['.codeep/skills', ['.codeep', 'skills'], '.codeep/skills'],
      ['the bundle name itself', ['.codeep', 'skills', 'my-skill'], '.codeep/skills/my-skill'],
    ];
    for (const [label, parts, shown] of FILE_IN_THE_WAY) {
      it(`${label} is a file: its own notice, nothing created, nothing thrown`, async () => {
        const target = join(projectDir, ...parts);
        if (parts.length > 1) mkdirSync(join(projectDir, ...parts.slice(0, -1)), { recursive: true });
        writeFileSync(target, 'NOT_A_DIRECTORY');
        const { ctx, notices, messages } = makeCtx(projectDir);
        await expect(handleCommand('skills', ['create-bundle', 'my-skill'], ctx)).resolves.not.toThrow();
        expect(notices).toEqual([`Skill my-skill not created: ${shown} is a file, not a directory. Move or remove it first.`]);
        expect(notices.join(' ')).not.toMatch(/symlink/i);
        expect(messages).toEqual([]);
        expect(readFileSync(target, 'utf8')).toBe('NOT_A_DIRECTORY');
        expect(existsSync(join(target, 'my-skill'))).toBe(false);
      });
    }
  });

  // lstat fails with ENAMETOOLONG (or EACCES, ELOOP): neither "no access" nor a
  // symlink. The name is valid by the usage rule, so the command reaches it.
  it('a bundle name too long to look at gets a notice of its own, and nothing is thrown or created', async () => {
    mkdirSync(join(projectDir, '.codeep', 'skills'), { recursive: true });
    const long = 'a'.repeat(300);
    const { ctx, notices, messages } = makeCtx(projectDir);
    await expect(handleCommand('skills', ['create-bundle', long], ctx)).resolves.not.toThrow();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`Skill ${long} not created:`);
    expect(notices[0]).toContain('it cannot be looked at: no permission, a link loop or a name that is too long');
    expect(notices[0]).not.toMatch(/symlink|no access to it/i);
    expect(messages).toEqual([]);
    expect(readdirSync(join(projectDir, '.codeep', 'skills'))).toEqual([]);
  });

  it('keeps its usage line for a bad name', async () => {
    const { ctx, notices } = makeCtx(projectDir);
    await handleCommand('skills', ['create-bundle', '../evil'], ctx);
    expect(notices.some((n) => n.startsWith('Usage: /skills create-bundle'))).toBe(true);
    expect(existsSync(join(projectDir, '.codeep'))).toBe(false);
  });
});


// ─── who the providers are (step 3.3c): /version /status /provider /login /logout /model read the registry ───

describe('provider identity in the slash commands comes from the registry', () => {
  const SAVED = ['provider', 'model', 'protocol', 'customBaseUrl', 'ollamaUrl'] as const;
  const saved: Record<string, unknown> = {};
  beforeEach(() => { for (const k of SAVED) saved[k] = config.get(k); });
  afterEach(async () => {
    resetProviderSource();
    for (const k of SAVED) config.set(k, saved[k] as never);
    for (const id of ['a-x', 'b-x', 'router-x', 'z.ai']) await clearApiKey(id);
  });

  const bare = (id: string, extra: Record<string, unknown> = {}): ProviderConfig => ({
    id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }],
    quirks: {}, families: [], request: {}, models: { list: [], endpoint: null }, ...extra,
  } as unknown as ProviderConfig);
  /** The built-in providers with these replaced or added. A provider is added to the end of ids() unless `order.ids` says otherwise. */
  function sourceWith(extra: ProviderConfig[], order?: { ids?: string[]; display?: string[] }): ProviderSource {
    const added = new Map(extra.map((p) => [p.id, p]));
    return {
      get: (id) => added.get(id) ?? BUILT_IN_SOURCE.get(id),
      ids: () => order?.ids ?? [...BUILT_IN_SOURCE.ids!().filter((id) => !added.has(id)), ...added.keys()],
      displayOrder: () => order?.display ?? [...added.keys(), ...BUILT_IN_SOURCE.displayOrder!()],
    };
  }

  /** A context whose app also records the pickers. */
  function pickers(projectPath: string) {
    const base = makeCtx(projectPath);
    const shown: Array<{ what: string; args: unknown[] }> = [];
    const app = base.ctx.app as unknown as Record<string, unknown>;
    for (const what of ['showSelect', 'showLogin', 'showLogoutPicker']) app[what] = vi.fn((...args: unknown[]) => { shown.push({ what, args }); });
    return { ...base, shown };
  }

  it('/version and /status name the provider as the registry does, for an id the old catalogue never had', async () => {
    setProviderSource(sourceWith([bare('local-x', { name: 'Local X' })]));
    config.set('provider', 'local-x');
    config.set('model', 'm-1');
    const { ctx, notices, messages } = makeCtx(projectDir);
    await handleCommand('version', [], ctx);
    expect(notices.at(-1)).toMatch(/^Codeep v\S+ • Local X • m-1$/);
    await handleCommand('status', [], ctx);
    expect(messages.at(-1)!.content).toContain('**Provider**   Local X  ·  m-1');
  });

  it('/version and /status for a stored provider the registry does not know show the fallback (the first DECLARED provider), never the id of a function', async () => {
    for (const stored of ['constructor', 'no-such-provider']) {
      config.set('provider', stored);
      config.set('model', 'm-1');
      const { ctx, notices, messages } = makeCtx(projectDir);
      await handleCommand('version', [], ctx);
      expect(notices.at(-1), stored).toMatch(/• Z\.AI \(ZhipuAI\) • m-1$/);
      await handleCommand('status', [], ctx);
      expect(messages.at(-1)!.content, stored).toContain('**Provider**   Z.AI (ZhipuAI)  ·  m-1');
    }
  });

  it('/provider lists listProviders() in DISPLAY order with name and description, and marks the current one', async () => {
    setProviderSource(sourceWith(
      [bare('a-x', { description: 'first declared' }), bare('b-x')],
      { ids: ['a-x', 'b-x'], display: ['b-x', 'a-x'] },
    ));
    config.set('provider', 'a-x');
    const { ctx, shown } = pickers(projectDir);
    await handleCommand('provider', [], ctx);
    const [title, items, current] = shown[0].args as [string, Array<{ key: string; label: string; description: string }>, string];
    expect(title).toBe('Select Provider');
    expect(items).toEqual([{ key: 'b-x', label: 'Name of b-x', description: '' }, { key: 'a-x', label: 'Name of a-x', description: 'first declared' }]);
    expect(current).toBe('a-x');
  });

  it('/provider on the built-in set starts with Anthropic and ends with MiniMax China, as the picker always did', async () => {
    const { ctx, shown } = pickers(projectDir);
    await handleCommand('provider', [], ctx);
    const items = shown[0].args[1] as Array<{ key: string }>;
    expect(items.map((i) => i.key)).toEqual(['anthropic', 'openai', 'openrouter', 'z.ai', 'z.ai-api', 'kimi', 'kimi-api', 'qwen', 'qwen-token-plan', 'qwen-api', 'grok', 'deepseek', 'google', 'minimax', 'minimax-api', 'modelscope', 'ollama', 'custom', 'z.ai-cn', 'z.ai-cn-api', 'kimi-cn', 'qwen-cn', 'qwen-cn-api', 'minimax-cn']);
  });

  it('/login hands over the key link (keyUrl as subscribeUrl, no query) and whether a key is needed (derived from auth), in display order', async () => {
    setProviderSource(sourceWith([
      bare('keyless-x', { description: 'd', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1', auth: 'none' }] }),
      bare('linked-x', { keyUrl: 'https://keys.example.test/new' }),
    ], { display: ['linked-x', 'keyless-x'] }));
    const { ctx, shown } = pickers(projectDir);
    await handleCommand('login', [], ctx);
    const items = shown[0].args[0] as Array<Record<string, unknown>>;
    // Re-pinned in step 3.5c3b (L1): every item also says where a key for it is bound (keyOrigin); keyOptional and refusal are there only when they hold
    expect(items.slice(0, 2)).toEqual([
      { id: 'linked-x', name: 'Name of linked-x', description: '', subscribeUrl: 'https://keys.example.test/new', noApiKey: false, keyOrigin: 'https://x.example.test' },
      { id: 'keyless-x', name: 'Name of keyless-x', description: 'd', subscribeUrl: undefined, noApiKey: true, keyOrigin: 'https://x.example.test' },
    ]);
    expect(Object.keys(items[0])).not.toContain('keyOptional');
    expect(Object.keys(items[0])).not.toContain('refusal');
    const builtIn = items.find((i) => i.id === 'z.ai')!;
    expect(builtIn.subscribeUrl).toBe('https://z.ai/subscribe'); // the referral query of 3.14.0 is gone (SCHEMA 20 Q11)
  });

  it('/logout lists, in display order, the providers that have a key, and marks the current one (by the registry\'s fallback when the stored one is gone)', async () => {
    setProviderSource(sourceWith([bare('a-x'), bare('b-x')], { ids: ['a-x', 'b-x'], display: ['b-x', 'a-x'] }));
    await giveKey('sk-0123456789-a', 'a-x');
    await giveKey('sk-0123456789-b', 'b-x');
    config.set('provider', 'gone-provider');
    const { ctx, shown } = pickers(projectDir);
    await handleCommand('logout', [], ctx);
    expect(shown[0].what).toBe('showLogoutPicker');
    expect(shown[0].args[0]).toEqual([
      { id: 'b-x', name: 'Name of b-x', isCurrent: false },
      { id: 'a-x', name: 'Name of a-x', isCurrent: true }, // the first DECLARED provider is the fallback
    ]);
  });

  describe('/model: which flow runs is decided by the kind and the model endpoint the registry gives', () => {
    const modelRequests = (): { urls: string[]; headers: Array<Record<string, string> | undefined> } => {
      const seen = { urls: [] as string[], headers: [] as Array<Record<string, string> | undefined> };
      vi.stubGlobal('fetch', async (url: unknown, init?: { headers?: Record<string, string> }) => {
        seen.urls.push(String(url)); seen.headers.push(init?.headers); throw new Error('offline');
      });
      return seen;
    };

    // Re-pinned in step 3.5c1 O7: one way for every kind and one set of texts with the provider's name; the fallback list is labelled by id with the name as description.
    it('a provider of kind openrouter is asked at its endpoint with the key of that origin (step 3.4, L14); a failure shows its listed models', async () => {
      // a provider of this kind whose own address IS the catalogue's origin: its key is the key for that origin and goes along
      setProviderSource(sourceWith([bare('router-x', { kind: 'openrouter', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://openrouter.ai/api/v1' }], models: { list: [{ id: 'r/a', name: 'A' }], endpoint: '/models' } })]));
      await giveKey('sk-router-0123456789', 'router-x');
      config.set('provider', 'router-x');
      config.set('protocol', 'openai');
      const seen = modelRequests();
      const { ctx, notices, shown } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(notices).toContain('Fetching models from Name of router-x\u2026');
      expect(seen.urls).toEqual(['https://openrouter.ai/api/v1/models']);
      expect(seen.headers[0]?.Authorization).toBe('Bearer sk-router-0123456789');
      // the fetch failed: the list is the registry's picker list of THIS provider
      expect(notices).toContain('Could not list models from https://openrouter.ai/api/v1/models (no answer); showing the models Name of router-x lists.');
      expect(shown[0].args[0]).toBe('Select Name of router-x model (1)');
      expect(shown[0].args[1]).toEqual([{ key: 'r/a', label: 'r/a', description: 'A' }]);
    });

    // Re-pinned in step 3.5c1 O7 (b): a provider of kind openrouter at ANOTHER address asks ITS OWN endpoint (SCHEMA 8.3), not the OpenRouter constant, with the key of that
    // origin; nothing goes to openrouter.ai.
    it('... and a provider of that kind at ANOTHER address asks its own endpoint with the key of ITS origin, and nothing goes to openrouter.ai', async () => {
      setProviderSource(sourceWith([bare('router-y', { kind: 'openrouter', models: { list: [{ id: 'r/a', name: 'A' }], endpoint: '/models' } })]));
      await giveKey('sk-router-ELSEWHERE-0123', 'router-y'); // bound to https://x.example.test
      config.set('provider', 'router-y');
      config.set('protocol', 'openai');
      const seen = modelRequests();
      const { ctx } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual(['https://x.example.test/v1/models']);
      expect(seen.headers[0]?.Authorization).toBe('Bearer sk-router-ELSEWHERE-0123');
      expect(seen.urls.join(' ')).not.toContain('openrouter.ai');
    });

    it('the ModelScope list is asked with the key of (modelscope, the origin of ITS address); a key bound to another origin is not sent (L14)', async () => {
      config.set('provider', 'modelscope');
      await clearApiKey('modelscope');
      await setApiKey('sk-ms-OFFICIAL-0123456789', 'modelscope', 'https://api-inference.modelscope.cn');
      let seen = modelRequests();
      await handleCommand('model', [], pickers(projectDir).ctx);
      expect(seen.urls).toEqual(['https://api-inference.modelscope.cn/v1/models']);
      expect(seen.headers[0]?.Authorization).toBe('Bearer sk-ms-OFFICIAL-0123456789');
      await clearApiKey('modelscope');
      await setApiKey('sk-ms-ELSEWHERE-0123456789', 'modelscope', 'http://elsewhere.example.test');
      seen = modelRequests();
      await handleCommand('model', [], pickers(projectDir).ctx);
      expect(seen.urls).toEqual(['https://api-inference.modelscope.cn/v1/models']);
      expect(seen.headers[0]?.Authorization).toBeUndefined();
      await clearApiKey('modelscope');
    });

    // Re-pinned in step 3.6a O6: the address of custom is the one of its entry in the providers file (migrated from customBaseUrl once), not the setting.
    it('the custom endpoint\'s list is asked with the key of (custom, the origin of the address in the FILE): the key of the old address does not follow it', async () => {
      config.set('provider', 'custom');
      await clearApiKey('custom');
      const savedUrl = config.get('customBaseUrl');
      try {
        migratedFile({ customBaseUrl: 'http://custom.example.test:8000/v1' });
        config.set('customBaseUrl', 'http://setting-not-read.example.test:1/v1');
        await setApiKey('sk-custom-CONFIGURED-0123456789', 'custom', 'http://custom.example.test:8000');
        let seen = modelRequests();
        await handleCommand('model', [], pickers(projectDir).ctx);
        expect(seen.urls).toEqual(['http://custom.example.test:8000/v1/models']);
        expect(seen.headers[0]?.Authorization).toBe('Bearer sk-custom-CONFIGURED-0123456789');
        // the address is changed: the stored key is for the old one
        migratedFile({ customBaseUrl: 'http://moved.example.test:9000/v1' });
        seen = modelRequests();
        await handleCommand('model', [], pickers(projectDir).ctx);
        expect(seen.urls).toEqual(['http://moved.example.test:9000/v1/models']);
        expect(seen.headers[0]?.Authorization).toBeUndefined();
        // a blank around the 3.x setting is not part of the address (the migration trims it, as 3.x did): the list is fetched with the key of that address (review E-2)
        migratedFile({ customBaseUrl: '  http://custom.example.test:8000/v1 ' });
        seen = modelRequests();
        await handleCommand('model', [], pickers(projectDir).ctx);
        expect(seen.urls).toEqual(['http://custom.example.test:8000/v1/models']);
        expect(seen.headers[0]?.Authorization).toBe('Bearer sk-custom-CONFIGURED-0123456789');
      } finally {
        config.set('customBaseUrl', savedUrl);
        await clearApiKey('custom');
      }
    });

    it('/login stores the key under the PICKED provider at the origin that provider sends to; /logout lists a provider whose only key is bound to another origin', async () => {
      config.set('provider', 'z.ai');
      await clearApiKey('deepseek');
      const { ctx, notices } = makeCtx(projectDir);
      let answered: Promise<void> | undefined;
      (ctx.app as unknown as { showLogin: unknown }).showLogin = vi.fn((_providers: unknown, cb: (r: { providerId: string; apiKey: string } | null) => Promise<void>) => { answered = cb({ providerId: 'deepseek', apiKey: 'sk-login-0123456789' }); });
      await handleCommand('login', [], ctx);
      await answered;
      expect(notices).toContain('Logged in successfully');
      const { getApiKey: read, storedKeyOrigins: origins } = await import('../config/index');
      expect(read('deepseek', 'https://api.deepseek.com')).toBe('sk-login-0123456789');
      expect(read('deepseek', 'http://elsewhere.example.test')).toBe('');
      expect(origins('deepseek')).toEqual(['https://api.deepseek.com']);
      // /logout: the only key is one bound to an address the provider does not use now
      await clearApiKey('deepseek');
      await setApiKey('sk-old-0123456789', 'deepseek', 'http://old.example.test');
      const shown2: Array<Array<{ id: string }>> = [];
      const c2 = makeCtx(projectDir);
      (c2.ctx.app as unknown as { showLogoutPicker: unknown }).showLogoutPicker = vi.fn((list: Array<{ id: string }>) => { shown2.push(list); });
      await handleCommand('logout', [], c2.ctx);
      expect(shown2[0]?.map((p) => p.id)).toContain('deepseek');
      await clearApiKey('deepseek');
    });

    // Re-pinned in step 3.5c3b (L3, critic N1): until then this pinned that the provider was SWITCHED and only then the store refused the key ("The key was
    // not saved: deepseek has no valid address ..."). Now an address that is null when Enter is pressed is refused before anything changes, with the sentence of
    // the list (L1.2); the typed refusal of the store still reaches the user word for word, and any other failure keeps the old sentence (the second half).
    it('/login refuses a null address before switching or storing; a typed refusal of the store (KeyNotStoredError) is shown word for word, any other failure keeps the old sentence', async () => {
      config.set('provider', 'z.ai');
      config.set('protocol', 'openai');
      config.set('model', 'kept-model');
      await clearApiKey('deepseek');
      const index = await import('../config/index');
      const login = async (apiKey: string) => {
        const run = makeCtx(projectDir);
        let answered: Promise<void> | undefined;
        (run.ctx.app as unknown as { showLogin: unknown }).showLogin = vi.fn((_p: unknown, cb: (r: { providerId: string; apiKey: string } | null) => Promise<void>) => { answered = cb({ providerId: 'deepseek', apiKey }); });
        await handleCommand('login', [], run.ctx);
        await answered;
        return run;
      };
      const spy = vi.spyOn(index, 'keyOriginOf').mockReturnValue(null);
      let nullRun: Awaited<ReturnType<typeof login>>;
      try {
        nullRun = await login('sk-login-0123456789');
      } finally {
        spy.mockRestore();
      }
      expect(nullRun.messages.map((m) => m.content)).toEqual(['DeepSeek has no address a key can be bound to. Change it with: codeep provider set-url deepseek "<address>"']);
      expect(nullRun.notices).toEqual([]);
      expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['z.ai', 'openai', 'kept-model']);
      expect(index.storedKeyOrigins('deepseek')).toEqual([]);
      // the store's own refusal, word for word; and the old sentence for anything else
      const { KeyNotStoredError } = await import('../config/configStore');
      const refuse = vi.spyOn(index, 'setApiKey').mockRejectedValueOnce(new KeyNotStoredError('The key was not saved: a reason of the store.')).mockRejectedValueOnce(new Error('boom'));
      try {
        const typed = await login('sk-login-0123456789');
        expect(typed.notices).toEqual(['The key was not saved: a reason of the store.']);
        config.set('provider', 'z.ai');
        const other = await login('sk-login-0123456789');
        expect(other.notices).toEqual(['Could not save the API key (secure storage unavailable).']);
      } finally {
        refuse.mockRestore();
      }
    });

    // Re-pinned in step 3.5c1: the static picker's title names the provider and the count ("Select <name> model (<n>)", one set of texts).
    it('openrouter itself no longer needs its id for this: a source that makes it a plain generic provider takes the static picker', async () => {
      const plain = BUILT_IN_SOURCE.get('openrouter')!;
      setProviderSource(sourceWith([{ ...plain, kind: 'generic', models: { ...plain.models, endpoint: null } } as ProviderConfig]));
      config.set('provider', 'openrouter');
      const seen = modelRequests();
      const { ctx, notices, shown } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual([]);
      expect(notices.some((n) => n.startsWith('Fetching models'))).toBe(false);
      expect(shown[0].args[0]).toMatch(/^Select OpenRouter model \(\d+\)$/);
    });

    // Re-pinned in step 3.5c1 O7 (e): the static picker shows the model's name and description (3.14.0 always left the description empty).
    it('a provider that is not dynamic in the registry gets the picker of its visible models, with their names and descriptions, though the old catalogue called it dynamic', async () => {
      const ollama = BUILT_IN_SOURCE.get('ollama')!;
      setProviderSource(sourceWith([{ ...ollama, models: { list: [{ id: 'only-one', name: 'Only', description: 'x' }], endpoint: null } } as ProviderConfig]));
      config.set('provider', 'ollama');
      const seen = modelRequests();
      const { ctx, shown } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual([]);
      expect(shown[0].args[0]).toBe('Select Ollama (local) model (1)');
      expect(shown[0].args[1]).toEqual([{ key: 'only-one', label: 'only-one', description: 'Only \u00b7 x' }]);
    });

    // Re-pinned in step 3.5c1 O7 (c): a generic provider with a model endpoint IS fetched now (SCHEMA 8.3), at the endpoint of its SELECTED entry, signed by that entry
    // (here the Anthropic one: x-api-key and anthropic-version); still never Ollama's /api/tags (3.3c review, R3c-3).
    it('a generic provider the registry makes dynamic is asked at ITS endpoint, signed by its selected entry, never at Ollama\'s /api/tags (3.3c review, R3c-3)', async () => {
      const anthropic = BUILT_IN_SOURCE.get('anthropic')!;
      setProviderSource(sourceWith([{ ...anthropic, models: { ...anthropic.models, endpoint: '/models' } } as ProviderConfig]));
      config.set('provider', 'anthropic');
      config.set('protocol', 'anthropic');
      config.set('ollamaUrl', 'http://ollama.example.test:11434');
      await giveKey('sk-ant-0123456789', 'anthropic');
      const seen = modelRequests();
      const { ctx, notices, shown } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual(['https://api.anthropic.com/models']);
      expect(seen.headers[0]).toEqual({ 'x-api-key': 'sk-ant-0123456789', 'anthropic-version': '2023-06-01' });
      expect(notices.join('\n')).not.toContain('Ollama');
      expect(shown[0].args[0]).toMatch(/^Select Anthropic model \(\d+\)$/);
      await clearApiKey('anthropic');
    });

    // Re-pinned in step 3.5c1: the texts are the generic ones (the provider's name).
    it('a provider of kind ollama is asked at the native root of ITS entry, whatever its id is (step 3.5a N5), not at the setting ollamaUrl', async () => {
      const ollama = BUILT_IN_SOURCE.get('ollama')!;
      setProviderSource(sourceWith([{ ...ollama, id: 'my-ollama', protocols: ollama.protocols.map((p) => ({ ...p, baseUrl: 'http://my-ollama.example.test:11434/v1' })) } as ProviderConfig]));
      config.set('provider', 'my-ollama');
      config.set('protocol', 'openai');
      config.set('ollamaUrl', 'http://ollama.example.test:11434'); // the address of the BUILT-IN ollama: not this provider's
      const seen = modelRequests();
      const { ctx, notices } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual(['http://my-ollama.example.test:11434/api/tags']);
      expect(notices).toContain('Fetching models from Ollama (local)\u2026');
    });

    // Re-pinned in step 3.6a O6: the built-in `ollama` is asked at the address of its entry in the file (the migration put ollamaUrl there once); the setting is not read.
    it('the built-in `ollama` is asked at the address of its entry in the providers file (migrated from ollamaUrl), not at the setting', async () => {
      config.set('provider', 'ollama');
      migratedFile({ ollamaUrl: 'http://ollama.example.test:11434/' });
      config.set('ollamaUrl', 'http://setting-not-read.example.test:1');
      const seen = modelRequests();
      const { ctx } = pickers(projectDir);
      await handleCommand('model', [], ctx);
      expect(seen.urls).toEqual(['http://ollama.example.test:11434/api/tags']);
    });

    // Re-pinned in step 3.5c1 O7: ModelScope and custom no longer have flows of their own (by id); they are generic providers with a model endpoint, asked at the
    // endpoint of their entry with the one set of texts. A failure shows ModelScope's listed model; custom lists none, so one sentence says how to go on.
    it('ModelScope and custom are generic providers with a model endpoint: the generic texts, the addresses of their entries', async () => {
      const seen = modelRequests();
      config.set('provider', 'modelscope');
      config.set('protocol', 'openai');
      let run = pickers(projectDir);
      await handleCommand('model', [], run.ctx);
      expect(run.notices).toContain('Fetching models from ModelScope (free Qwen)\u2026');
      expect(seen.urls.at(-1)).toBe('https://api-inference.modelscope.cn/v1/models');
      expect(run.shown[0].args[0]).toBe('Select ModelScope (free Qwen) model (1)');
      config.set('provider', 'custom');
      migratedFile({ customBaseUrl: 'http://custom.example.test/v1' }); // step 3.6a: the address of the file, not the setting
      run = pickers(projectDir);
      await handleCommand('model', [], run.ctx);
      expect(run.notices).toContain('Fetching models from Custom (OpenAI-compatible)\u2026');
      expect(seen.urls.at(-1)).toBe('http://custom.example.test/v1/models');
      expect(run.notices.at(-1)).toBe('Could not list models from http://custom.example.test/v1/models (no answer), and Custom (OpenAI-compatible) lists none. Change the address with: codeep provider set-url custom <address>, or set the model directly (config key "model").');
      expect(run.shown).toEqual([]);
    });

    // Re-pinned in step 3.5c1 O7 (review F09): a sentence instead of the empty picker.
    it('an unknown stored provider (a name of Object.prototype too) gets a sentence that points at /provider, not an empty picker and not an error', async () => {
      for (const stored of ['no-such-provider', 'constructor']) {
        config.set('provider', stored);
        const { ctx, shown, notices } = pickers(projectDir);
        await expect(handleCommand('model', [], ctx)).resolves.not.toThrow();
        expect(shown, stored).toEqual([]);
        expect(notices, stored).toEqual([`Provider "${stored}" is not available: choose one with /provider.`]);
      }
    });
  });
});


// ─── the protocol and the notes come from the registry (step 3.3d) ───────────

describe('/thinking, /login and /rewind ask the registry for the protocol and the notes (step 3.3d; the protocol picker left in 3.5c1)', () => {
  const SAVED = ['provider', 'model', 'protocol', 'openaiWireApi', 'reasoningEffort'] as const;
  const saved: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of SAVED) saved[k] = config.get(k);
    delete process.env.CODEEP_OPENAI_WIRE_API;
    delete process.env.OPENAI_BASE_URL;
  });
  afterEach(() => {
    resetProviderSource();
    for (const k of SAVED) {
      if (saved[k] === undefined) config.delete(k as 'openaiWireApi');
      else config.set(k, saved[k] as never);
    }
  });

  const chatEntry = { protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' };
  /** A provider only the registry knows: the `openai` template's models and families (Sol: offWithTools, Astra: toolsOnChat false) with these entries. */
  const providerOnly = (id: string, protocols: unknown[]): ProviderConfig => ({ ...(BUILT_IN_SOURCE.get('openai') as ProviderConfig), id, name: `Name of ${id}`, protocols } as unknown as ProviderConfig);
  const sourceWith = (extra: ProviderConfig[]): ProviderSource => {
    const added = new Map(extra.map((p) => [p.id, p]));
    return { get: (id) => added.get(id) ?? BUILT_IN_SOURCE.get(id), ids: () => [...BUILT_IN_SOURCE.ids!(), ...added.keys()], displayOrder: () => BUILT_IN_SOURCE.displayOrder!() };
  };
  function pickers(projectPath: string) {
    const base = makeCtx(projectPath);
    const shown: Array<{ what: string; args: unknown[] }> = [];
    const app = base.ctx.app as unknown as Record<string, unknown>;
    for (const what of ['showSelect', 'showLogin']) app[what] = vi.fn((...args: unknown[]) => { shown.push({ what, args }); });
    return { ...base, shown };
  }

  // Step 3.5c1 O4: the protocol picker left the command set (the protocol is chosen with /provider use <id> <protocol>; commands.provider.test.ts). Its four tests
  // (the order of its own table, MiniMax, "only supports", Responses and Gemini not storable) went with it; what the last one pinned is now pinned on /provider use there.
  describe('the removed protocol command', () => {
    it('answers with the removed-command sentence that points at /provider use, and writes nothing', async () => {
      config.set('provider', 'z.ai');
      config.set('protocol', 'openai');
      const { ctx, notices, shown } = pickers(projectDir);
      await handleCommand('protocol', [], ctx);
      await vi.waitFor(() => expect(notices).toEqual(['/protocol was removed in Codeep 4.0: the protocol is part of the provider. Run /provider use <id> <protocol>, for example /provider use z.ai anthropic.']));
      expect(shown).toEqual([]);
      expect(config.get('provider')).toBe('z.ai');
      expect(config.get('protocol')).toBe('openai');
    });
  });

  // Step 3.5c3a A1: OpenRouter's routing preferences are rows of /settings (App.settingsRows.test.ts); the command went to the removed table. Its arguments
  // are not read: `prefer x` gets the same one sentence, and the stored preferences stay as they were.
  describe('the removed openrouter command', () => {
    it('answers with the sentence that points at /settings, and writes nothing', async () => {
      const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void };
      const before = store.get('openrouterPreferences');
      try {
        store.set('openrouterPreferences', { order: ['Kept'], allow_fallbacks: false });
        config.set('provider', 'z.ai');
        const { ctx, notices, shown, messages } = pickers(projectDir);
        await handleCommand('openrouter', ['prefer', 'x'], ctx);
        await vi.waitFor(() => expect(notices).toEqual(["/openrouter was removed in Codeep 4.0: OpenRouter's routing preferences are rows of /settings while an OpenRouter provider is in use."]));
        expect(shown).toEqual([]);
        expect(messages).toEqual([]);
        expect(store.get('openrouterPreferences')).toEqual({ order: ['Kept'], allow_fallbacks: false });
        await handleCommand('openrouter', ['clear'], ctx);
        await vi.waitFor(() => expect(notices).toHaveLength(2));
        expect(notices[1]).toBe(notices[0]);
        expect(store.get('openrouterPreferences')).toEqual({ order: ['Kept'], allow_fallbacks: false });
      } finally {
        if (before === undefined) store.delete('openrouterPreferences'); else store.set('openrouterPreferences', before);
      }
    });
  });

  describe('/thinking: the note about agent turns is decided by the model the registry resolves', () => {
    it('GPT-6 Sol on a provider only the registry knows, with the switch on chat, tells the user that agent turns send reasoning off', async () => {
      setProviderSource(sourceWith([providerOnly('gw-x', [chatEntry])]));
      config.set('provider', 'gw-x');
      config.set('model', 'gpt-6-sol');
      config.set('protocol', 'openai');
      config.set('openaiWireApi', 'chat');
      const { ctx, notices, messages } = makeCtx(projectDir);
      await handleCommand('thinking', ['high'], ctx);
      expect(notices.at(-1)).toContain('Agent turns on gpt-6-sol send reasoning_effort "none" whatever the tier');
      await handleCommand('thinking', [], ctx);
      expect(messages.at(-1)!.content).toContain('**Agent turns**  reasoning off — Agent turns on gpt-6-sol send reasoning_effort "none"');
    });

    it('no note when the model needs none, or when the agent turn goes over Responses (the switch forces it)', async () => {
      setProviderSource(sourceWith([providerOnly('gw-x', [chatEntry, { protocol: 'openai-responses', baseUrl: 'https://x.example.test/v1' }])]));
      config.set('provider', 'gw-x');
      config.set('protocol', 'openai');
      config.set('model', 'gpt-5.6-sol');
      config.set('openaiWireApi', 'chat');
      let run = makeCtx(projectDir);
      await handleCommand('thinking', ['high'], run.ctx);
      expect(run.notices.at(-1)).not.toContain('Agent turns');
      config.set('model', 'gpt-6-sol');
      config.set('openaiWireApi', 'responses');
      run = makeCtx(projectDir);
      await handleCommand('thinking', ['high'], run.ctx);
      expect(run.notices.at(-1)).not.toContain('Agent turns on');
      expect(run.notices.at(-1)).toContain('(Responses API)');
    });
  });

  describe('/login: the typed key is saved under the provider that was selected, or not at all', () => {
    // Re-pinned in step 3.5c3b (L1, L3): the provider is refused in the list already (its item carries the refusal, the panel shows it under the title and Enter
    // does nothing), and a callback that still gets it refuses it first, in the words of /provider, before anything is switched or stored. Until then the
    // refusal was setProvider's "Could not switch to resp-only: ..." with the raw id; those words (now with the name) are pinned in commands.login.test.ts.
    it('a provider the CLI cannot select (it offers no protocol it can store) leaves the active provider in place, says so and saves nothing', async () => {
      setProviderSource(sourceWith([providerOnly('resp-only', [{ protocol: 'openai-responses', baseUrl: 'https://x.example.test/v1' }])]));
      config.set('provider', 'anthropic');
      config.set('model', 'before');
      const { ctx, notices, messages, shown } = pickers(projectDir);
      await handleCommand('login', [], ctx);
      expect(shown[0].what).toBe('showLogin');
      const sentence = `Name of resp-only cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`;
      const item = (shown[0].args[0] as Array<{ id: string; refusal?: string; keyOrigin?: string | null }>).find((i) => i.id === 'resp-only');
      expect(item?.refusal).toBe(sentence);
      expect(item?.keyOrigin).toBeNull();
      const callback = shown[0].args[1] as (r: { providerId: string; apiKey: string } | null) => Promise<void>;
      await callback({ providerId: 'resp-only', apiKey: 'sk-test-0123456789' });
      expect(messages.map((m) => m.content)).toEqual([sentence]);
      expect(notices).toEqual([]);
      expect(config.get('provider')).toBe('anthropic');
      expect(config.get('model')).toBe('before');
      expect(notices).not.toContain('Logged in successfully');
    });

    it('a provider it can select is logged in as before', async () => {
      config.set('provider', 'anthropic');
      const { ctx, notices, messages, shown } = pickers(projectDir);
      await handleCommand('login', [], ctx);
      const callback = shown[0].args[1] as (r: { providerId: string; apiKey: string } | null) => Promise<void>;
      await callback({ providerId: 'z.ai', apiKey: 'sk-test-0123456789' });
      expect(config.get('provider')).toBe('z.ai');
      // extended in step 3.5c4b B1: the refusal is wider than 72 cells, so it would be a system message now: both channels are looked at
      expect([...notices, ...messages.map((m) => m.content)].some((n) => n.startsWith('Could not switch'))).toBe(false);
      await clearApiKey('z.ai');
    });
  });

  describe('/logout: moving on to another provider never claims a provider the CLI cannot select (E12)', () => {
    const respOnly = (): ProviderConfig => providerOnly('resp-only', [{ protocol: 'openai-responses', baseUrl: 'https://x.example.test/v1' }]);
    afterEach(async () => { for (const id of ['cur-x', 'resp-only', 'ok-x']) await clearApiKey(id); });
    /** The system messages of the last logoutOf (step 3.5c3b: a sentence longer than the status bar goes into the chat). */
    let lastMessages: Array<{ role: string; content: string }> = [];
    const logoutOf = async (current: string, pick: string) => {
      config.set('provider', current);
      const run = makeCtx(projectDir);
      let answered: Promise<void> | undefined;
      (run.ctx.app as unknown as { showLogoutPicker: unknown }).showLogoutPicker = vi.fn((_p: unknown, onPick: (id: string) => Promise<void>) => { answered = onPick(pick); });
      await handleCommand('logout', [], run.ctx);
      await answered;
      lastMessages = run.messages;
      return run.notices;
    };

    it('skips a remaining provider setProvider refuses and switches to the next one, announcing only that one', async () => {
      setProviderSource(sourceWith([providerOnly('cur-x', [chatEntry]), respOnly(), providerOnly('ok-x', [chatEntry])]));
      for (const id of ['cur-x', 'resp-only', 'ok-x']) await giveKey('sk-0123456789-test', id);
      const notices = await logoutOf('cur-x', 'cur-x');
      expect(config.get('provider')).toBe('ok-x');
      expect(notices).toContain('Switched to Name of ok-x');
      // extended in step 3.5c4b B1: a sentence can be a system message now, so the chat is looked at too
      expect([...notices, ...lastMessages.map((m) => m.content)].some((n) => n.includes('resp-only'))).toBe(false);
    });

    it('says nothing about a switch when no remaining provider can be selected, and does not claim "No providers configured" either', async () => {
      setProviderSource(sourceWith([providerOnly('cur-x', [chatEntry]), respOnly()]));
      for (const id of ['cur-x', 'resp-only']) await giveKey('sk-0123456789-test', id);
      const notices = await logoutOf('cur-x', 'cur-x');
      expect(config.get('provider')).toBe('cur-x');
      // extended in step 3.5c4b B1: "Switched to" goes through say(), so the chat is looked at too
      expect([...notices, ...lastMessages.map((m) => m.content)].some((n) => n.startsWith('Switched to'))).toBe(false);
      expect(notices.some((n) => n.startsWith('No providers configured'))).toBe(false);
      expect(notices.some((n) => n.startsWith('Logged out from'))).toBe(true);
      // extended in step 3.5c3b (L5, critic F4): the branch that said nothing has its sentence, whole, in the chat
      expect(lastMessages).toEqual([{ role: 'system', content: 'Name of cur-x stays the provider in use, without a key: no other provider with a key can be used. Use /login or /provider to choose one.' }]);
    });

    it('with a provider the CLI can select first, switches to it as before', async () => {
      setProviderSource(sourceWith([providerOnly('cur-x', [chatEntry]), providerOnly('ok-x', [chatEntry]), respOnly()]));
      for (const id of ['cur-x', 'resp-only', 'ok-x']) await giveKey('sk-0123456789-test', id);
      const notices = await logoutOf('cur-x', 'cur-x');
      expect(config.get('provider')).toBe('ok-x');
      expect(notices).toContain('Switched to Name of ok-x');
    });
  });

  describe('/rewind: a checkpoint whose provider cannot be selected says so', () => {
    const checkpoint = (provider: string, model: string) => createCheckpoint({
      workspaceRoot: projectDir, sessionId: 'test-session', provider, model, messages: [{ role: 'user', content: 'earlier' }], filesTouched: [],
    });

    it('names the provider that stays, restores the messages, and does NOT write the checkpoint\'s model onto it (E13): the message names the active provider and model', async () => {
      config.set('provider', 'z.ai');
      config.set('model', 'glm-5.3');
      const gone = checkpoint('retired-provider', 'kimi-k3');
      const { ctx, notices, messages } = makeCtx(projectDir);
      await handleCommand('rewind', [gone.id], ctx);
      expect(notices).toEqual(["The checkpoint's provider `retired-provider` cannot be selected; staying on Z.AI (ZhipuAI)."]);
      expect(config.get('provider')).toBe('z.ai');
      expect(config.get('model')).toBe('glm-5.3');
      const text = messages.map((m) => m.content).join('\n');
      expect(text).toContain('Restored 1 message');
      expect(text).toContain('Provider: `z.ai` · Model: `glm-5.3`');
      expect(text).not.toContain('retired-provider');
      expect(text).not.toContain('kimi-k3');
      expect(text).not.toContain('no longer offered');
    });

    it('a model the checkpoint\'s provider retired is still replaced when the provider CAN be selected', async () => {
      config.set('provider', 'anthropic');
      const cp = checkpoint('openai', 'gpt-5.5');
      const { ctx, messages } = makeCtx(projectDir);
      await handleCommand('rewind', [cp.id], ctx);
      expect(config.get('provider')).toBe('openai');
      expect(config.get('model')).toBe('gpt-5.6-sol');
      expect(messages.map((m) => m.content).join('\n')).toContain("Provider: `openai` · Model: `gpt-5.6-sol` (the checkpoint's `gpt-5.5` is no longer offered)");
    });

    it('says nothing when the provider can be selected, or is the active one already', async () => {
      config.set('provider', 'z.ai');
      config.set('model', 'glm-5.3');
      for (const provider of ['anthropic', 'z.ai']) {
        const cp = checkpoint(provider, 'claude-opus-5');
        const { ctx, notices } = makeCtx(projectDir);
        await handleCommand('rewind', [cp.id], ctx);
        expect(notices.some((n) => n.startsWith("The checkpoint's provider")), provider).toBe(false);
      }
    });
  });
});

// ─── What /thinking tells about the model (step 3.3f K9: sites C01 C02 C04 C05 of the 3.3a review T-3 had only the corpus) ────────────────────────
describe('/thinking says what the active model and protocol do with each tier', () => {
  const saved: Record<string, unknown> = {};
  beforeEach(() => {
    for (const k of ['provider', 'model', 'protocol', 'reasoningEffort', 'openaiWireApi'] as const) saved[k] = config.get(k);
    config.set('openaiWireApi', 'chat');
    config.set('reasoningEffort', 'auto');
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) config.delete(k as 'openaiWireApi');
      else config.set(k as 'provider', v as string);
    }
  });
  const on = (provider: string, model: string, protocol: 'openai' | 'anthropic' = 'openai') => {
    config.set('provider', provider);
    config.set('model', model);
    config.set('protocol', protocol);
  };
  const run = async (...args: string[]): Promise<string> => {
    const { ctx, notices, messages } = makeCtx(projectDir);
    await handleCommand('thinking', args, ctx);
    return [...notices, ...messages.map((m) => m.content)].join('\n');
  };

  it('C01: the list offered for an unknown tier starts with auto, then the tiers the model distinguishes', async () => {
    on('openai', 'gpt-6.1-sol');
    expect(await run('nonsense')).toBe('Usage: /thinking auto · /thinking low · /thinking medium · /thinking high · /thinking max');
    on('kimi-api', 'kimi-k3');
    expect(await run('nonsense')).toBe('Usage: /thinking auto · /thinking low · /thinking high · /thinking max');
  });

  it('C02: a tier the model runs as another one says so, and a tier it runs as itself says nothing', async () => {
    on('kimi-api', 'kimi-k3');
    expect(await run('medium')).toContain('(kimi-k3 runs this as "high")');
    expect(await run('low')).not.toContain('runs this as');
    expect(await run('max')).not.toContain('runs this as');
    on('openai', 'gpt-6.1-sol');
    expect(await run('low')).not.toContain('runs this as');
  });

  it('C04: the field named is the one of the ACTIVE protocol (MiniMax: output_config on its Anthropic protocol, reasoning_effort on the OpenAI one)', async () => {
    on('minimax', 'MiniMax-M3.1-Flash', 'anthropic');
    expect(await run('high')).toContain('{"output_config":{"effort":"high"}}');
    on('minimax', 'MiniMax-M3.1-Flash', 'openai');
    const text = await run('high');
    expect(text).toContain('{"reasoning_effort":"high"}');
    expect(text).not.toContain('output_config');
  });

  it('C05: a model without a graded thinking control says so, in the command and in the status; a model with one does not', async () => {
    on('ollama', 'llama3.2');
    expect(await run('high')).toContain('has no graded thinking control');
    config.set('reasoningEffort', 'high');
    expect(await run()).toContain('**Effective**  not sent — this model has no graded thinking control');
    on('openai', 'gpt-6.1-sol');
    expect(await run('high')).not.toContain('has no graded thinking control');
    expect(await run()).not.toContain('not sent — this model has no graded thinking control');
  });
});
