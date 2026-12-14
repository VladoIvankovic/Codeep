/** Key presses through App + Input, its actual confirm panel and screen buffer, then the real CLI writer. No real terminal streams. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { defaultProvidersPath } from '../../config/providerFile';
import { reloadProviders } from '../../config/providerReload';
import { resetProviderSource } from '../../config/providerRegistry';
import { App, QUESTION_ARM_MS, type ConfirmOptions } from '../App';
import type { AppCommandContext } from '../commands';
import { handleProviderWizard } from './providerWizard';

const file = defaultProvidersPath();
const before = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'alpha', name: 'Alpha', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://alpha.example' }] }] });
const tick = () => new Promise<void>(r => setImmediate(r));
const saved = Object.getOwnPropertyDescriptors(process.stdout);
function dimensions(width: number, height: number) {
  Object.defineProperty(process.stdout, 'columns', { configurable: true, value: width });
  Object.defineProperty(process.stdout, 'rows', { configurable: true, value: height });
}
let running: App | undefined;
function start(width: number, height: number, command = '/provider remove alpha') {
  writeFileSync(file, before);
  dimensions(width, height);
  let now = 100000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let done: Promise<boolean> | undefined;
  const app = new App({ onSubmit: async () => {}, onExit: () => {},
    onCommand: (command, args) => { if (command === 'provider') done = handleProviderWizard(args, ctx); },
    getStatus: () => ({ version: 'test', provider: 'alpha', model: 'm', agentMode: 'off', projectPath: '/project', hasWriteAccess: false, sessionId: '', messageCount: 0 }),
  });
  const refresh = vi.fn(() => reloadProviders(file, { onlyIfChanged: true, envNotice: false }));
  const ctx = { app, refreshProviderFile: refresh, isAgentRunning: () => false } as unknown as AppCommandContext;
  const ui = app as unknown as {
    input: { feed(s: string): void; start(): void; stop(): void };
    screen: { buffer: { char: string }[][]; resizeHandler(): void; init(): void; cleanup(): void; render(): void };
    confirmOptions: ConfirmOptions | null;
    confirmSelection: string;
  };
  process.stdout.removeListener('resize', ui.screen.resizeHandler);
  for (const method of ['init', 'cleanup', 'render'] as const) vi.spyOn(ui.screen, method).mockImplementation(() => {});
  for (const method of ['start', 'stop'] as const) vi.spyOn(ui.input, method).mockImplementation(() => {});
  app.start();
  running = app;
  const key = (s: string) => { now += QUESTION_ARM_MS + 1; ui.input.feed(s); };
  key(command + '\r');
  return { app, ui, key, done: () => done, refresh, screen: () => ui.screen.buffer.map(row => row.map(c => c.char).join('')).join('\n') };
}
afterEach(async () => {
  await tick();
  running?.stop();
  running = undefined;
  resetProviderSource();
  vi.restoreAllMocks();
  for (const key of ['columns', 'rows'] as const) {
    if (saved[key]) Object.defineProperty(process.stdout, key, saved[key]!);
    else Reflect.deleteProperty(process.stdout, key);
  }
});

describe('native provider write confirmation', () => {
  it.each(['default No', 'explicit Yes'])('%s at the App minimum: every review row and both decision buttons are visible', async choice => {
    const h = start(40, 10);
    const preview: string[] = [];
    for (let page = 0; ; page++) {
      expect(page).toBeLessThan(100);
      await tick();
      const q = h.ui.confirmOptions!;
      const drawn = h.screen();
      expect(h.ui.confirmSelection).toBe('no');
      expect(drawn).toContain('► Cancel');
      for (const line of q.message) { expect(drawn).toContain(line); preview.push(line); }
      expect(readFileSync(file, 'utf8')).toBe(before);
      if (q.confirmLabel === 'Yes') break;
      expect(q.confirmLabel).toBe('Next');
      h.key('y');
      h.key('\r');
    }
    expect(preview.join(' ')).toContain('this removes the last provider');
    expect(preview.join(' ')).toContain('Remove alpha?');
    if (choice === 'explicit Yes') {
      h.key('y');
      await tick();
      expect(h.ui.confirmOptions?.confirmLabel).toBe('Yes'); // not quickAnswer
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    h.key('\r');
    await tick();
    if (choice === 'explicit Yes') {
      expect(JSON.parse(readFileSync(file, 'utf8')).providers).toEqual([]);
      // A valid empty file loaded successfully; this doesn't mean a provider is available.
      const receipt: string[] = [];
      while (h.ui.confirmOptions?.confirmLabel === 'Next') {
        receipt.push(...h.ui.confirmOptions.message);
        h.key('y'); h.key('\r');
        await tick();
      }
      expect(h.ui.confirmOptions?.confirmLabel).toBe('Done');
      receipt.push(...h.ui.confirmOptions!.message);
      expect(receipt.join(' ')).toContain('Codeep is using the current providers.json.');
      h.key('\x1b'); // dismiss the non-writing receipt
    } else expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await h.done()).toBe(true);
    expect(h.refresh).toHaveBeenCalledTimes(choice === 'explicit Yes' ? 1 : 0);
    expect(h.app.getMessages()).toEqual([]);
  });
  it.each([[39, 24], [80, 9]])('never opens a writable prompt below the minimum (%i×%i)', async (w, h) => {
    const host = start(w, h);
    expect(await host.done()).toBe(true);
    expect(host.ui.confirmOptions).toBeNull();
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
  it('a terminal that shrinks after the preview cannot authorize unseen content', async () => {
    const h = start(100, 40);
    await tick();
    expect(h.ui.confirmOptions?.confirmLabel).toBe('Yes');
    dimensions(40, 10);
    h.key('y');
    h.key('\r');
    expect(await h.done()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe('Provider setup', () => {
  it.each([[40, 10], [92, 24]])('keeps fields separate from login at %i×%i', async (width, height) => {
    const h = start(width, height, '/provider add');
    await tick();
    expect(h.screen()).toContain('Choose a server');
    expect(h.screen()).toContain('Ollama on this computer');
    if (width >= 92) expect(h.screen()).toContain('Local models, no key needed');
    for (const char of 'ollama') h.key(char);
    await tick();
    expect(h.screen()).toContain('Filter: ollama');
    h.key('\r');
    await tick();
    await tick();
    expect(h.screen()).toContain('Enter the API base URL');
    expect(h.screen()).toContain('http://localhost:11434/v1');
    expect(h.screen()).toContain('No API keys here');
    h.key('\r');
    await tick();
    await tick();
    expect(h.screen()).toContain('Set a default model');
    expect(h.screen()).toContain('Enter Review');
    expect(h.screen()).not.toContain('Enter your API key');
    h.key('\r');
    await tick();
    await tick();
    expect(h.ui.confirmOptions).not.toBeNull();
    expect(h.ui.confirmSelection).toBe('no');
    h.key('\x1b');
    await tick();
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});
