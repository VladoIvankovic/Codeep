/**
 * Step 3.5c1 O12: the `/provider` picker driven with KEYS through the real App (its Input parses the bytes, its inline menu moves and picks), down to the config:
 * the unusable item is refused with its sentence and nothing is written; a usable item is selected. The dispatcher runs as in the TUI (handleCommand with the App
 * as `ctx.app`). Screen and terminal input are stubbed as in App.input.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { handleCommand, type AppCommandContext } from './commands';
import { clearApiKey, config } from '../config/index';
import { resetProviderSource, setProviderSource, UNUSABLE_RESPONSES_ONLY } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';

type Internals = {
  screen: Record<string, (...args: unknown[]) => unknown>;
  input: { feed: (data: string) => void } & Record<string, (...args: unknown[]) => unknown>;
};

const provider = (id: string, protocols: unknown[]): ProviderConfig => ({
  id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols,
  quirks: {}, families: [], request: {}, models: { list: [{ id: `${id}-m` }], endpoint: null }, defaultModel: `${id}-m`,
} as unknown as ProviderConfig);
const chat = [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }];
const LIST = [provider('resp-x', [{ protocol: 'openai-responses', baseUrl: 'https://x.example.test/v1' }]), provider('ok-x', chat), provider('other-x', chat)];

let running: App | null = null;
const saved = { provider: config.get('provider'), model: config.get('model'), protocol: config.get('protocol') };

function startApp() {
  const app = new App({
    onSubmit: vi.fn(async () => {}), onCommand: vi.fn(), onExit: vi.fn(),
    getStatus: () => ({ version: '4.0.0', provider: 'X', model: 'm', agentMode: 'off', projectPath: '/tmp/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
  });
  const internals = app as unknown as Internals;
  process.stdout.removeListener('resize', internals.screen.resizeHandler as () => void);
  for (const method of ['init', 'cleanup', 'render', 'fullRender', 'invalidate']) vi.spyOn(internals.screen, method).mockImplementation(() => {});
  for (const method of ['start', 'stop']) vi.spyOn(internals.input, method).mockImplementation(() => {});
  app.start();
  running = app;
  const notices: string[] = [];
  vi.spyOn(app, 'notify').mockImplementation((m: string) => { notices.push(m); });
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  /** The system messages of the chat (step 3.5c4b B1: a sentence wider than 72 cells goes there instead of the toast). */
  const chat = () => app.getMessages().filter((m) => m.role === 'system').map((m) => m.content);
  return { send: (chunk: string) => internals.input.feed(chunk), notices, ctx, chat };
}

afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  running?.stop();
  running = null;
  vi.restoreAllMocks();
  resetProviderSource();
  for (const id of ['ok-x', 'other-x']) await clearApiKey(id);
  config.set('provider', saved.provider);
  config.set('model', saved.model);
  config.set('protocol', saved.protocol);
});

describe('/provider with keys: Up to the unusable item, Enter; then Down to a usable one, Enter', () => {
  it('the unusable provider is refused with its sentence and nothing is written; the usable one is selected', async () => {
    setProviderSource({ get: (id) => LIST.find((p) => p.id === id) ?? null, ids: () => LIST.map((p) => p.id) });
    config.set('provider', 'ok-x');
    config.set('protocol', 'openai');
    config.set('model', 'kept');
    const { send, notices, ctx, chat } = startApp();

    await handleCommand('provider', [], ctx);
    // the menu opens on the current provider (ok-x, the 2nd item); Up goes to resp-x
    send('\x1b[A');
    send('\r');
    // re-pinned in step 3.5c4b B1: the sentence is 120 cells, so say() puts it in the chat (whole) instead of a toast cut at the status bar
    await vi.waitFor(() => expect(chat()).toEqual([`Name of resp-x cannot be selected: ${UNUSABLE_RESPONSES_ONLY}.`]));
    expect(notices).toEqual([]);
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['ok-x', 'openai', 'kept']);

    await handleCommand('provider', [], ctx);
    send('\x1b[B');
    send('\r');
    // the choice is a toast as before; the sentence about the key is 78 cells, so it is in the chat (step 3.5c4b B1)
    await vi.waitFor(() => expect(chat().slice(1)).toEqual(['No key for Name of other-x at https://x.example.test: run /login to store one.']));
    expect(notices).toEqual(['Provider: Name of other-x (openai-chat)']);
    expect([config.get('provider'), config.get('protocol'), config.get('model')]).toEqual(['other-x', 'openai', 'other-x-m']);
  });
});
