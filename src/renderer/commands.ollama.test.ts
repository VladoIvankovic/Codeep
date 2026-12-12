/**
 * `/model pull`, `/model browse` and `/model rm` start `ollama` ON THIS MACHINE, so they need to know whether the server the user talks to is on this machine
 * (step 3.5a N5). Until 3.5a the answer was a text search in the SETTING `ollamaUrl` (`address.includes('localhost')`); now it is the PARSED host of the address of
 * the active provider's own entry (config/ollamaAddress.ts): a provider of kind `ollama` under any id is asked at ITS address, and `http://evil.example/localhost` is not local.
 * Re-pinned in step 3.6a O6: the built-in `ollama` too is asked at the address of its entry in the providers file (`migratedFile`: the migration of an ollamaUrl), no longer at
 * the setting, which is not read any more.
 *
 * `child_process.execFile` is replaced: nothing is ever started. Since step 3.5c1 (O8) the mock also records the OLLAMA_HOST the program would get: it is the address that
 * was checked (scheme://host:port, the default port written out, IPv6 in brackets), so the program talks to that daemon and not to its own default (3.5a E-2). And the
 * three sub-commands are for a provider of kind ollama only; they are checked before a profile name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const started = vi.hoisted(() => ({ finish: null as null | ((error: Error | null) => void), hold: false, calls: [] as Array<[string, string[]]>, hosts: [] as Array<string | undefined>, sameEnv: [] as boolean[] }));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const execFile = vi.fn((file: string, args: string[], options: { env?: Record<string, string | undefined> } | undefined, callback?: (error: Error | null) => void) => {
    started.calls.push([file, args]);
    started.hosts.push(options?.env?.OLLAMA_HOST);
    // the rest of the environment is this process's (PATH, HOME, ...): only OLLAMA_HOST is set
    started.sameEnv.push(options?.env !== undefined && options.env.PATH === process.env.PATH && options.env.HOME === process.env.HOME);
    started.finish = callback ?? null;
    if (!started.hold) callback?.(null);
  });
  return { ...actual, execFile, default: { ...actual, execFile } };
});

import { handleCommand } from './commands';
import type { AppCommandContext } from './commands';
import { config, deleteProfile, saveProfile } from '../config/index';
import { ollamaHostOf } from './commands/modelMenu';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';
import { allTemplateElements } from '../providers/__fixtures__/legacySource';

/** The registry of a providers file migrated from this ollamaUrl (step 3.6a). */
/** The 3.14.0 fixtures with the ollama element a Codeep 4 migration of this ollamaUrl writes (the migration itself carries only ollama and custom). */
const migratedFile = (ollamaUrl: string): void => {
  const ollama = migratedElements({ ollamaUrl, provider: 'ollama' }).elements.find((e) => (e as { id?: string }).id === 'ollama');
  setProviderSource(sourceOfElements(allTemplateElements().map((e) => ((e as { id?: string }).id === 'ollama' && ollama !== undefined ? ollama : e))));
};

const saved = { provider: config.get('provider'), ollamaUrl: config.get('ollamaUrl'), protocol: config.get('protocol'), model: config.get('model') };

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

beforeEach(() => { started.hold = false; started.finish = null; started.calls.length = 0; started.hosts.length = 0; started.sameEnv.length = 0; config.set('protocol', 'openai'); });
afterEach(() => {
  resetProviderSource();
  config.set('provider', saved.provider);
  config.set('ollamaUrl', saved.ollamaUrl);
  config.set('protocol', saved.protocol);
  config.set('model', saved.model);
});

describe('/model pull: the built-in ollama, whose address is its entry in the file (migrated from ollamaUrl)', () => {
  // Re-pinned in step 3.5c1 O8: the program gets OLLAMA_HOST = the checked address (it talked to its default daemon before, 3.5a E-2).
  it.each([
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['http://[::1]:11434', 'http://[::1]:11434'],
    ['http://LOCALHOST:11434/', 'http://localhost:11434'],
  ])('%s is this machine: the pull starts, with OLLAMA_HOST %s', async (url, host) => {
    config.set('provider', 'ollama');
    migratedFile(url);
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'qwen3:8b'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'qwen3:8b']]]);
    expect(started.hosts).toEqual([host]);
    expect(started.sameEnv).toEqual([true]);
    expect(notices[0]).toBe('Pulling qwen3:8b... (this may take a while)');
  });

  // Re-pinned in step 3.5c1 O8: a 3.x ollamaUrl that ended in /v1 was migrated as .../v1/v1, so the native root keeps a path (/v1); OLLAMA_HOST cannot carry a path, and
  // the program would talk to another daemon than the one checked: refused with a sentence (3.14.0 started it against its default daemon).
  it('http://localhost:11434/v1 (migrated with a path in front of /v1) is refused with a sentence: OLLAMA_HOST takes no path', async () => {
    config.set('provider', 'ollama');
    migratedFile('http://localhost:11434/v1');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'qwen3:8b'], ctx);
    expect(started.calls).toEqual([]);
    // re-worded after the step 3.5c1 review (C-11, D-1): the address is on THIS machine, and the way out is the provider's address, not "run it there yourself"
    expect(notices).toEqual(['/model pull cannot point the ollama program at http://localhost:11434/v1 on this machine: OLLAMA_HOST takes no path. If the address is wrong, change it with: codeep provider set-url ollama <address>.']);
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
    // re-pinned in step 3.5c1 O8: the remote sentence of rm names the address too
    expect(notices.at(-1)).toBe('Ollama is on a remote server (http://gpu-box.example.test:11500). SSH in and run: ollama rm m');
  });

  it('its address is local while the setting points at a remote server: the pull and the removal start', async () => {
    setProviderSource(sourceFromTexts({ 'my-local': ollamaText('my-local', 'http://127.0.0.1:11999/v1') }));
    config.set('provider', 'my-local');
    config.set('ollamaUrl', 'http://gpu-box.example.test:11434');
    const { ctx } = ctxWith();
    await handleCommand('model', ['pull', 'm'], ctx);
    await handleCommand('model', ['rm', 'm'], ctx);
    expect(started.calls).toEqual([['ollama', ['pull', 'm']], ['ollama', ['rm', 'm']]]);
    // the port of the provider's address, not the program's default 11434 (3.5a E-2 closed)
    expect(started.hosts).toEqual(['http://127.0.0.1:11999', 'http://127.0.0.1:11999']);
  });

  it.each([
    ['a run is going', 'qwen ready \u2014 use /model to select it'],
    ['another model is selected', 'qwen ready \u2014 use /model to select it'],
    ['another provider is selected', 'qwen ready'],
  ])('a pull that ends while %s still says its result, success and failure', async (what, ready) => {
    for (const error of [null, new Error('disk full')]) {
      config.set('provider', 'ollama');
      config.set('model', 'before');
      migratedFile('http://localhost:11434');
      const run = ctxWith();
      let going = false;
      run.ctx.isAgentRunning = () => going;
      started.hold = true;
      await handleCommand('model', ['pull', 'qwen'], run.ctx);
      if (what === 'a run is going') going = true;
      else if (what === 'another model is selected') config.set('model', 'after');
      else config.set('provider', 'anthropic');
      started.finish!(error);
      expect(run.notices.slice(1)).toEqual([error ? 'Pull of qwen failed: disk full' : `\u2713 ${ready}`]);
    }
  });

  it('/model browse rechecks the provider file before acting on a pick; a replaced local daemon gets no pull', async () => {
    const source = (port: number) => sourceFromTexts({ 'my-local': ollamaText('my-local', `http://localhost:${port}/v1`) });
    setProviderSource(source(11999));
    config.set('provider', 'my-local');
    const run = ctxWith();
    let moved = false;
    run.ctx.refreshProviderFile = async () => { if (moved) setProviderSource(source(12000)); };
    await handleCommand('model', ['browse'], run.ctx);
    moved = true;
    await run.selects[0].onPick(run.selects[0].items[0]);
    expect(started.calls).toEqual([]);
    expect(run.notices.at(-1)).toContain('Run /model again.');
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
    expect(started.hosts).toEqual(['http://localhost:11999']);
  });

  // Re-pinned in step 3.5c1 O8 (Q5): pull, browse and rm are for a provider of kind ollama only. With another provider active nothing starts, whatever the provider
  // `ollama` of the file says (3.14.0 judged by that provider's address and started the program).
  it('with a provider that is not of kind ollama active, pull, browse and rm are refused with a sentence, whatever the provider `ollama` of the file says', async () => {
    config.set('provider', 'z.ai');
    migratedFile('http://localhost:11434');
    const { ctx, notices, selects } = ctxWith();
    for (const args of [['pull', 'm'], ['browse'], ['rm', 'm'], ['remove', 'm'], ['delete', 'm']]) await handleCommand('model', args, ctx);
    expect(started.calls).toEqual([]);
    expect(selects).toEqual([]);
    expect(notices).toEqual([
      '/model pull works with a provider of kind ollama; Z.AI (ZhipuAI) is not one. Switch with /provider.',
      '/model browse works with a provider of kind ollama; Z.AI (ZhipuAI) is not one. Switch with /provider.',
      '/model rm works with a provider of kind ollama; Z.AI (ZhipuAI) is not one. Switch with /provider.',
      '/model rm works with a provider of kind ollama; Z.AI (ZhipuAI) is not one. Switch with /provider.',
      '/model rm works with a provider of kind ollama; Z.AI (ZhipuAI) is not one. Switch with /provider.',
    ]);
  });

  it('the sub-commands are checked before a profile name: a profile file named like one of them is not loaded (step 3.5c1 O8, Q6)', async () => {
    // a hand-made profile file named like a sub-command (no command saves profiles any more: /profile is removed); it names another provider and model
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    for (const name of ['pull', 'rm', 'browse']) expect(saveProfile(name), name).toBe(true);
    setProviderSource(sourceFromTexts({ 'my-local': ollamaText('my-local', 'http://127.0.0.1:11999/v1') }));
    config.set('provider', 'my-local');
    config.set('model', 'before');
    try {
      const { ctx, notices } = ctxWith();
      await handleCommand('model', ['rm', 'm'], ctx);
      await handleCommand('model', ['pull'], ctx);
      expect(started.calls).toEqual([['ollama', ['rm', 'm']]]);
      expect(notices).toContain('Usage: /model pull <model-name>');
      expect(config.get('provider')).toBe('my-local');
      expect(config.get('model')).toBe('before');
    } finally {
      for (const name of ['pull', 'rm', 'browse']) deleteProfile(name);
    }
  });

  it('a stored protocol the Ollama provider does not offer: refused with the sentence that names /provider use', async () => {
    setProviderSource(sourceFromTexts({ 'my-local': ollamaText('my-local', 'http://127.0.0.1:11999/v1') }));
    config.set('provider', 'my-local');
    config.set('protocol', 'anthropic');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', ['pull', 'm'], ctx);
    expect(started.calls).toEqual([]);
    expect(notices).toEqual(['my-local does not offer the stored protocol (anthropic). Choose one with /provider use my-local <protocol>.']);
  });
});

describe('OLLAMA_HOST of the checked address (step 3.5c1 O8)', () => {
  it.each([
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://localhost', 'http://localhost:80'],
    ['https://localhost', 'https://localhost:443'],
    ['http://[::1]:11434', 'http://[::1]:11434'],
    ['http://[::1]', 'http://[::1]:80'],
    ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080'],
  ])('%s -> %s (the default port written out, IPv6 in brackets)', (root, host) => {
    expect(ollamaHostOf(root)).toBe(host);
  });
  it.each(['http://localhost:11434/v1', 'http://localhost:11434/ollama', 'http://user@localhost:11434', 'http://localhost:11434?x=1', 'ftp://localhost:11434', 'not a url'])('%s has no OLLAMA_HOST form: null', (root) => {
    expect(ollamaHostOf(root)).toBeNull();
  });
});

// Re-pinned in step 3.5c1 O7: the failure of an Ollama list is the generic sentence (the URL asked, the reason, the two ways out) plus the Ollama clause that names the
// provider's address and OLLAMA_HOST (SCHEMA 6 ollama (5)); it still names the address of the ACTIVE provider's own entry and never the setting.
describe('/model for an Ollama that does not answer: the message names the address of the ACTIVE provider\'s own entry (review J-3 of 3.5a)', () => {
  it('a provider of kind ollama at one address while the setting points at another: the message names the provider\'s address, not the setting\'s', async () => {
    // (both are closed ports on this machine: the request is refused at once and nothing leaves the machine)
    // (a model list endpoint makes the models of the provider dynamic, which is what sends /model to Ollama's own flow)
    setProviderSource(sourceFromTexts({ 'gone-box': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'gone-box', name: 'gone-box', kind: 'ollama', models: { list: [], endpoint: '/api/tags' }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:1/v1' }] }] }) }));
    config.set('provider', 'gone-box');
    config.set('ollamaUrl', 'http://127.0.0.1:2');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', [], ctx);
    expect(notices.at(-1)).toBe('Could not list models from http://127.0.0.1:1/api/tags (no answer), and gone-box lists none. Change the address with: codeep provider set-url gone-box <address>, or set the model directly (config key "model"). Is Ollama running at http://127.0.0.1:1/v1? Codeep asks the provider\'s address (codeep provider set-url changes it), not OLLAMA_HOST.');
    expect(notices.join('\n')).not.toContain('127.0.0.1:2');
    expect(started.calls).toEqual([]);
  });

  it('a provider of kind ollama with its OWN models.endpoint (not /api/tags) is asked at the native root plus THAT path (O7 (g); review J-1)', async () => {
    setProviderSource(sourceFromTexts({ 'tags-box': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'tags-box', name: 'tags-box', kind: 'ollama', models: { list: [], endpoint: '/api/models' }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://ollama-box.example.test:11434/v1' }] }] }) }));
    config.set('provider', 'tags-box');
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: unknown) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', size: 5e9 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      const { ctx, selects } = ctxWith();
      await handleCommand('model', [], ctx);
      expect(asked).toEqual(['http://ollama-box.example.test:11434/api/models']);
      expect(selects[0].items.map((i) => i.key)).toEqual(['qwen3:8b']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an Ollama that answers an EMPTY list is running with nothing pulled: the message says so and points at /model pull and /model browse (review A-2)', async () => {
    setProviderSource(sourceFromTexts({ 'empty-box': JSON.stringify({ schemaVersion: 1, providers: [{ id: 'empty-box', name: 'empty-box', kind: 'ollama', models: { list: [], endpoint: '/api/tags' }, protocols: [{ protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:11434/v1' }] }] }) }));
    config.set('provider', 'empty-box');
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ models: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    try {
      const { ctx, notices, selects } = ctxWith();
      await handleCommand('model', [], ctx);
      expect(notices.at(-1)).toBe('empty-box has no models yet (http://127.0.0.1:11434/api/tags answered an empty list): pull one with /model pull <model>, or pick one with /model browse.');
      expect(notices.join('\n')).not.toContain('Is Ollama running');
      expect(selects).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the built-in ollama is asked at the address of its entry in the file (migrated from ollamaUrl), not at the setting', async () => {
    config.set('provider', 'ollama');
    migratedFile('http://127.0.0.1:2');
    config.set('ollamaUrl', 'http://127.0.0.1:3');
    const { ctx, notices } = ctxWith();
    await handleCommand('model', [], ctx);
    expect(notices.at(-1)).toContain('Could not list models from http://127.0.0.1:2/api/tags (no answer), and Ollama (local) lists none.');
    expect(notices.at(-1)).toContain('Is Ollama running at http://127.0.0.1:2/v1?');
    expect(notices.join('\n')).not.toContain('127.0.0.1:3');
  });
});
