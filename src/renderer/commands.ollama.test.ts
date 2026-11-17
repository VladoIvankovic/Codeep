/**
 * `/model pull`, `/model browse` and `/model rm` start `ollama` ON THIS MACHINE, so they need to know whether the server the user talks to is on this machine
 * (step 3.5a N5). Until 3.5a the answer was a text search in the SETTING `ollamaUrl` (`address.includes('localhost')`); now it is the PARSED host of the address of
 * the active provider's own entry (config/ollamaAddress.ts): a provider of kind `ollama` under any id is asked at ITS address, and `http://evil.example/localhost` is not local.
 * Re-pinned in step 3.6a O6: the built-in `ollama` too is asked at the address of its entry in the providers file (`migratedFile`: the migration of an ollamaUrl), no longer at
 * the setting, which is not read any more.
 *
 * `child_process.execFile` is replaced: nothing is ever started.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const started = vi.hoisted(() => ({ calls: [] as Array<[string, string[]]> }));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const execFile = vi.fn((file: string, args: string[], _options: unknown, callback?: (error: Error | null) => void) => { started.calls.push([file, args]); callback?.(null); });
  return { ...actual, execFile, default: { ...actual, execFile } };
});

import { handleCommand } from './commands';
import type { AppCommandContext } from './commands';
import { config } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';

/** The registry of a providers file migrated from this ollamaUrl (step 3.6a). */
const migratedFile = (ollamaUrl: string): void => setProviderSource(sourceOfElements(migratedElements({ ollamaUrl }).elements));

const saved = { provider: config.get('provider'), ollamaUrl: config.get('ollamaUrl') };

function ctxWith(): { ctx: AppCommandContext; notices: string[]; selects: Array<{ items: Array<{ key: string }>; onPick: (item: { key: string }) => void }> } {
  const notices: string[] = [];
  const selects: Array<{ items: Array<{ key: string }>; onPick: (item: { key: string }) => void }> = [];
  const app = {
    notify: (m: string) => { notices.push(m); },
    notifyWarn: (m: string) => { notices.push(m); },
    addMessage: () => {},
    showSelect: (_title: string, items: Array<{ key: string }>, _current: string, onPick: (item: { key: string }) => void) => { selects.push({ items, onPick }); },
    getMessages: () => [],
    setMessages: () => {},
  };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, notices, selects };
}

const ollamaText = (id: string, baseUrl: string): string => JSON.stringify({ schemaVersion: 1, providers: [{ id, name: id, kind: 'ollama', protocols: [{ protocol: 'openai-chat', baseUrl }] }] });

beforeEach(() => { started.calls.length = 0; });
afterEach(() => {
  resetProviderSource();
  config.set('provider', saved.provider);
  config.set('ollamaUrl', saved.ollamaUrl);
});

describe('/model pull: the built-in ollama, whose address is its entry in the file (migrated from ollamaUrl)', () => {
  it.each(['http://localhost:11434', 'http://127.0.0.1:11434', 'http://[::1]:11434', 'http://LOCALHOST:11434/', 'http://localhost:11434/v1'])('%s is this machine: the pull starts', async (url) => {
    config.set('provider', 'ollama');
    migratedFile(url);
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'qwen3:8b'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'qwen3:8b']]]);
    expect(notices[0]).toBe('Pulling qwen3:8b... (this may take a while)');
  });

  it.each([
    'http://evil.example/localhost',
    'http://localhost.evil.example:11434',
    'http://127.0.0.1.evil.example:11434',
    'http://gpu-box.example.test:11434',
    'http://192.168.1.10:11434',
  ])('%s is NOT this machine: nothing starts, the user is told to run it where the server is', async (url) => {
    config.set('provider', 'ollama');
    migratedFile(url);
    config.set('ollamaUrl', 'http://localhost:11434'); // the setting is not read
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'qwen3:8b'], ctx);
    expect(started.calls).toEqual([]);
    expect(notices[0]).toContain('Ollama is on a remote server');
    expect(notices[0]).toContain('ollama pull qwen3:8b');
  });
});

describe('/model pull: an ollamaUrl the migration refused (a user name in it) leaves the template address, and that is what counts (3.6a, a named difference)', () => {
  it('http://localhost@evil.example:11434 never reaches the file: ollama keeps http://localhost:11434, which is this machine', async () => {
    expect(migratedElements({ ollamaUrl: 'http://localhost@evil.example:11434' }).applied).toEqual({ ollama: 'rejected' });
    config.set('provider', 'ollama');
    migratedFile('http://localhost@evil.example:11434');
    const { ctx } = ctxWith();
    await handleCommand('model', ['pull', 'qwen3:8b'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'qwen3:8b']]]);
  });
});

describe('/model pull, browse and rm: a provider the user defines is judged by ITS address (kind ollama, any id)', () => {
  it('its address is remote while the setting says localhost: nothing starts', async () => {
    setProviderSource(sourceFromTexts({ 'gpu-box': ollamaText('gpu-box', 'http://gpu-box.example.test:11500/v1') }));
    config.set('provider', 'gpu-box');
    config.set('ollamaUrl', 'http://localhost:11434');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'm'], ctx);
    expect(started.calls).toEqual([]);
    expect(notices[0]).toBe('Ollama is on a remote server (http://gpu-box.example.test:11500).\nSSH into that machine and run: ollama pull m');
    await handleCommand('model', ['rm', 'm'], ctx);
    expect(started.calls).toEqual([]);
    expect(notices.at(-1)).toBe('Ollama is on a remote server. SSH in and run: ollama rm m');
  });

  it('its address is local while the setting points at a remote server: the pull and the removal start', async () => {
    setProviderSource(sourceFromTexts({ 'my-local': ollamaText('my-local', 'http://127.0.0.1:11999/v1') }));
    config.set('provider', 'my-local');
    config.set('ollamaUrl', 'http://gpu-box.example.test:11434');
    const { ctx } = ctxWith();
    await handleCommand('model', ['pull', 'm'], ctx);
    await handleCommand('model', ['rm', 'm'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'm']], ['ollama', ['rm', 'm']]]);
  });

  it('/model browse: picking a model pulls it on this machine only when the address is local', async () => {
    setProviderSource(sourceFromTexts({ 'gpu-box': ollamaText('gpu-box', 'http://evil.example/localhost/v1'), 'my-local': ollamaText('my-local', 'http://localhost:11999/v1') }));
    config.set('ollamaUrl', 'http://localhost:11434');
    config.set('provider', 'gpu-box');
    let run = ctxWith();
    await handleCommand('model', ['browse'], run.ctx);
    run.selects[0].onPick(run.selects[0].items[0]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started.calls).toEqual([]);
    expect(run.notices.at(-1)).toContain('Ollama is on a remote server');
    config.set('provider', 'my-local');
    run = ctxWith();
    await handleCommand('model', ['browse'], run.ctx);
    run.selects[0].onPick(run.selects[0].items[0]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started.calls).toHaveLength(1);
    expect(started.calls[0][0]).toBe('ollama');
    expect(started.calls[0][1][0]).toBe('pull');
  });

  it('with a provider that is not of kind ollama active, the pull is judged by the provider `ollama` of the file, never by the setting', async () => {
    config.set('provider', 'z.ai');
    migratedFile('http://gpu-box.example.test:11434');
    config.set('ollamaUrl', 'http://localhost:11434');
    const { ctx } = ctxWith();
    await handleCommand('model', ['pull', 'm'], ctx);
    expect(started.calls).toEqual([]);
    migratedFile('http://localhost:11434');
    config.set('ollamaUrl', 'http://gpu-box.example.test:11434');
    await handleCommand('model', ['pull', 'm'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'm']]]);
  });
});

describe('/model for an Ollama that does not answer: the message names the address of the ACTIVE provider\'s own entry (review J-3 of 3.5a)', () => {
  it('a provider of kind ollama at one address while the setting points at another: the message names the provider\'s address, not the setting\'s', async () => {
    // (both are closed ports on this machine: the request is refused at once and nothing leaves the machine)
    // (a model list endpoint makes the models of the provider dynamic, which is what sends /model to Ollama's own flow)
    setProviderSource(sourceFromTexts({ 'gone-box': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'gone-box', name: 'gone-box', kind: 'ollama', models: { list: [], endpoint: '/api/tags' }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:1/v1' }] }] }) }));
    config.set('provider', 'gone-box');
    config.set('ollamaUrl', 'http://127.0.0.1:2');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', [], ctx);
    expect(notices).toContain('Could not reach Ollama at http://127.0.0.1:1. Is it running?');
    expect(notices.join('\n')).not.toContain('127.0.0.1:2');
    expect(started.calls).toEqual([]);
  });

  it('the built-in ollama is asked at the address of its entry in the file (migrated from ollamaUrl), not at the setting', async () => {
    config.set('provider', 'ollama');
    migratedFile('http://127.0.0.1:2');
    config.set('ollamaUrl', 'http://127.0.0.1:3');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', [], ctx);
    expect(notices).toContain('Could not reach Ollama at http://127.0.0.1:2. Is it running?');
    expect(notices.join('\n')).not.toContain('127.0.0.1:3');
  });
});
