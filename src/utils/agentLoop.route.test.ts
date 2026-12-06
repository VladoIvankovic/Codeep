/**
 * Route admission (renderer/commands/providerCommandState.ts admitRoute, installed by main.ts through setRunPreflight) inside a real agent run. Only a call
 * without a provider of its own is compared with the shared selection: the agent turns, the planner and a sub-agent carry the target pinned when their run
 * started, so another terminal's /provider cannot stop a run halfway. The key-write fence applies to every call. The agentChat mock is wrapped in the real
 * trackRun with the same override argument as src/utils/agentChat.ts uses.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type ChatResponse = { content: string; toolCalls: Array<{ tool: string; parameters: Record<string, unknown> }>; usedNativeTools: boolean };
type ChatCall = { system: string; sub: boolean; runtime?: Record<string, unknown>; route?: Record<string, unknown> };

const h = vi.hoisted(() => ({
  script: (() => ({ content: 'Done.', toolCalls: [], usedNativeTools: true })) as (call: unknown) => unknown,
  calls: [] as unknown[],
}));

vi.mock('./agentChat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agentChat')>();
  const { trackRun } = await import('../config/runTracker');
  return {
    ...actual,
    summarizeEarlierHistory: async () => '',
    agentChat: async (
      _messages: unknown, systemPrompt: string, _c?: unknown, _s?: unknown, _t?: unknown, _tools?: unknown,
      runtime?: Record<string, any>,
    ) => trackRun(route => {
      const call = { system: systemPrompt, sub: systemPrompt.includes('delegated sub-agent'), runtime: runtime ? { ...runtime } : undefined, route: route ? { ...route } : undefined };
      h.calls.push(call);
      return h.script(call) as never;
    }, runtime?.target?.providerId ?? runtime?.providerId),
  };
});

vi.mock('./verify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./verify')>();
  return { ...actual, runAllVerifications: async () => [] };
});

vi.mock('./keychain', () => {
  const keys = new Map<string, string>();
  return {
    createSecureStorage: () => ({
      getApiKey: async (id: string) => keys.get(id) ?? null,
      setApiKey: async (id: string, key: string) => { keys.set(id, key); },
      deleteApiKey: async (id: string) => { keys.delete(id); },
      hasApiKey: async (id: string) => keys.has(id),
    }),
    migrateApiKeysToKeychain: async () => {},
  };
});

vi.mock('./codeepCloud', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./codeepCloud')>();
  return { ...actual, syncProgress: () => {} };
});

vi.mock('./history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./history')>();
  return {
    ...actual,
    startSession: vi.fn(() => 'session-1'), endSession: vi.fn(),
    recordWrite: vi.fn(() => null), recordEdit: vi.fn(() => null), recordDelete: vi.fn(() => null),
    recordMkdir: vi.fn(() => null), recordCommand: vi.fn(() => null),
  };
});

import { runAgent } from './agent';
import { config } from '../config/index';
import { resetRunTracker, setRunPreflight, type RunRoute } from '../config/runTracker';
import { admitRoute, writeProviderKey, KEY_WRITE_PENDING } from '../renderer/commands/providerCommandState';

const say = (content: string): ChatResponse => ({ content, toolCalls: [], usedNativeTools: true });
const use = (tool: string, parameters: Record<string, unknown>): ChatResponse => ({ content: '', toolCalls: [{ tool, parameters }], usedNativeTools: true });
const calls = () => h.calls as ChatCall[];

let root: string;
const ctx = () => ({ root, name: 'p', type: 'node', structure: '', keyFiles: [], fileCount: 0, summary: '' }) as never;
const ROUTE_CHANGED = 'Provider or protocol changed. Choose it in /provider and submit again; this request was not sent.';

let selectedInTui: RunRoute;
const admitted: Array<string | undefined> = [];
// main.ts installs exactly this: admitRoute over the pair chosen in this TUI
const admit = (overrideProvider?: string): RunRoute => { admitted.push(overrideProvider); return admitRoute(selectedInTui, overrideProvider); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codeep-route-'));
  writeFileSync(join(root, 'a.txt'), 'a');
  h.calls = [];
  admitted.length = 0;
  resetRunTracker();
  config.set('agentConfirmDeleteFile', true);
  config.set('agentConfirmExecuteCommand', true);
  config.set('agentConfirmWriteFile', false);
  config.set('agentAutoReview', false);
  config.set('activePersonality', null as never);
  config.set('provider', 'z.ai');
  config.set('protocol', 'anthropic');
  config.set('model', 'glm-5.2');
  selectedInTui = { providerId: 'z.ai', protocol: 'anthropic' };
  setRunPreflight(null, admit);
});

afterEach(() => {
  resetRunTracker();
  rmSync(root, { recursive: true, force: true });
});

/** Turn 1 lists files and, while it is in flight, another terminal writes the shared selection. */
const switchDuringTurnOne = (then: (call: ChatCall) => ChatResponse = () => say('All done.')) => {
  h.script = ((call: ChatCall) => {
    if (calls().length === 1) { config.set('provider', 'deepseek'); config.set('protocol', 'openai'); return use('list_files', { path: '.' }); }
    return then(call);
  }) as (call: unknown) => unknown;
};

describe('a selection change by another terminal during a run', () => {
  it('lets the run finish on the target pinned at its start; the next submit is refused', async () => {
    switchDuringTurnOne();
    const result = await runAgent('x', ctx(), { autoVerify: false, maxIterations: 5 });
    expect(result.success).toBe(true);
    expect(calls()).toHaveLength(2);
    expect(calls()[1].runtime).toMatchObject({ providerId: 'z.ai', protocol: 'anthropic' });
    // the outer run without a provider of its own, then two pinned turns
    expect(admitted).toEqual([undefined, 'z.ai', 'z.ai']);
    await expect(runAgent('y', ctx(), { autoVerify: false, maxIterations: 5 })).rejects.toThrow(ROUTE_CHANGED);
  });

  it('lets a delegated sub-agent without a model of its own run on the parent target', async () => {
    mkdirSync(join(root, '.codeep', 'agents'), { recursive: true });
    writeFileSync(join(root, '.codeep', 'agents', 'helper.md'), ['---', 'name: helper', '---', 'You help.', ''].join('\n'));
    switchDuringTurnOne((call) => (call.sub ? say('looked') : calls().filter((c) => !c.sub).length === 2 ? use('delegate', { agent: 'helper', task: 'look' }) : say('done')));
    const result = await runAgent('x', ctx(), { autoVerify: false, maxIterations: 6 });
    const sub = calls().find((c) => c.sub);
    expect(sub).toBeDefined();
    expect(sub!.runtime).toMatchObject({ providerId: 'z.ai', protocol: 'anthropic' });
    expect(result.success).toBe(true);
  });

  it('a run that starts after the switch is refused before any request', async () => {
    config.set('protocol', 'openai'); // a protocol-only change is a change too
    h.script = (() => say('never')) as (call: unknown) => unknown;
    await expect(runAgent('x', ctx(), { autoVerify: false, maxIterations: 5 })).rejects.toThrow(ROUTE_CHANGED);
    expect(calls()).toHaveLength(0);
  });
});

describe('the key-write fence', () => {
  it('refuses a pinned call to the provider whose key is still being written, and only that provider', async () => {
    let finish!: () => void;
    const write = writeProviderKey('z.ai', () => new Promise<void>((resolve) => { finish = resolve; }));
    try {
      expect(() => admitRoute(selectedInTui, 'z.ai')).toThrow(KEY_WRITE_PENDING);
      expect(() => admitRoute(selectedInTui)).toThrow(KEY_WRITE_PENDING);
      expect(admitRoute(selectedInTui, 'deepseek')).toBe(selectedInTui);
    } finally {
      finish();
      await write;
    }
    expect(admitRoute(selectedInTui, 'z.ai')).toBe(selectedInTui);
  });
});
