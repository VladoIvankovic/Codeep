/**
 * The saved choice and the requests when providers.json HAS a provider that the loader disabled, has none, or cannot be read (step 3.5b1 review E-1, E-2).
 *
 * E-1: one typo in the entry of the provider the user chose makes the loader disable it. That is not "gone": the user fixes the file and it is back. The saved provider, model and
 * protocol must stay as they are (a model the user typed would be lost for good otherwise), also when something only READS the current provider (the status line), and a request says why
 * it cannot be served. E-2: that sentence names the file and the reason; "API key not configured" and "does not support X protocol" named neither.
 * A provider that is really absent from the file is still replaced, as the spec says (O6 a).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { applyProfile, config, getCurrentProvider, keyMissingMessage } from './index';
import { disabledInFile, providerFileState, unavailableProviderSentence } from './providerFile';
import { reloadProviders } from './providerReload';
import { coherentSelection } from './selection';
import { resetProviderSource } from './providerRegistry';
import { resetRunTracker } from './runTracker';
import { chat } from '../api/index';
import { ApiError } from '../api/apiError';
import { resolveAgentRequestTarget } from '../utils/agentChat';

const entry = (host: string): { protocol: string; baseUrl: string } => ({ protocol: 'openai-chat', baseUrl: `https://${host}.example/v1` });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry(id)], defaultModel: `${id}-model`, ...extra });
/** `mine`, with one typo in its protocol: the loader disables it. */
const typoed = (): Record<string, unknown> => provider('mine', { protocols: [{ protocol: 'openai-chatt', baseUrl: 'https://mine.example/v1' }] });

let dir: string;
let file: string;
const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
const write = (...providers: unknown[]): void => writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers }));
const choice = (): string => `${config.get('provider')}|${config.get('protocol')}|${config.get('model')}`;
const KEPT = 'mine|openai|my-typed-model';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-choice-'));
  file = join(dir, 'providers.json');
  for (const key of SAVED) saved[key] = config.get(key);
  resetRunTracker();
  resetProviderSource();
  config.set('provider', 'mine');
  config.set('protocol', 'openai');
  config.set('model', 'my-typed-model');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetRunTracker();
  resetProviderSource();
  for (const key of SAVED) config.set(key, saved[key] as never);
  rmSync(dir, { recursive: true, force: true });
});

const messageOf = async (run: () => unknown): Promise<{ message: string; status: number | undefined }> => {
  try {
    await run();
  } catch (error) {
    return { message: (error as Error).message, status: error instanceof ApiError ? error.status : undefined };
  }
  throw new Error('expected a failure');
};

describe('E-1: a provider the file has but the loader disabled is not gone', () => {
  it('the choice stays exactly as it was: reload, a plain read of the current provider, and the way back after the typo is fixed', async () => {
    write(provider('other'), typoed());
    const result = await reloadProviders(file);
    expect(result.status).toBe('applied');
    expect(providerFileState().disabled.map((p) => p.id)).toEqual(['mine']);
    expect(choice()).toBe(KEPT);
    expect(result.switched).toBeNull();
    // the status line only READS: it must not write
    const set = vi.spyOn(config, 'set');
    expect(getCurrentProvider()).toEqual({ id: 'mine', name: 'mine' });
    expect(set).not.toHaveBeenCalled();
    expect(choice()).toBe(KEPT);
    // the user fixes the typo: the provider is back, and the choice was never lost
    write(provider('other'), provider('mine'));
    await reloadProviders(file);
    expect(choice()).toBe(KEPT);
    expect(disabledInFile('mine')).toBeNull();
    expect(getCurrentProvider()).toEqual({ id: 'mine', name: 'MINE' });
  });

  it('the pure rule: no change for a disabled provider, a replacement for an absent one', async () => {
    write(provider('other'), typoed());
    await reloadProviders(file, { reconcile: false });
    expect(coherentSelection('mine', 'my-typed-model', 'openai')).toBeNull();
    expect(coherentSelection('absent', 'm', 'openai')).toMatchObject({ provider: 'other', model: 'other-model', providerChanged: true });
  });

  it('control: a provider that is simply absent from the file is replaced as the spec says (and the notice says so)', async () => {
    write(provider('other'));
    const result = await reloadProviders(file);
    expect(choice()).toBe('other|openai|other-model');
    expect(result.notice).toContain('Codeep switched from mine (my-typed-model) to other (other-model)');
  });

  it('control: another provider being disabled does not stop the switch away from an absent one', async () => {
    write(typoed(), provider('third'));
    config.set('provider', 'absent');
    await reloadProviders(file);
    expect(config.get('provider')).toBe('third');
  });

  it('control: two entries with the same id, the first one fine and the second broken: the provider IS held, so a protocol it does not offer is still put right', async () => {
    write(provider('mine'), typoed());
    config.set('protocol', 'anthropic');
    await reloadProviders(file);
    expect(providerFileState().disabled.map((p) => p.id)).toEqual(['mine']);
    expect(disabledInFile('mine')).toBeNull();
    expect(choice()).toBe('mine|openai|my-typed-model');
  });

  it('control: with no file, a stored provider the built-in set does not know is still replaced when it is READ (3.x behaviour)', () => {
    config.set('provider', 'no-such-provider');
    expect(getCurrentProvider().id).not.toBe('no-such-provider');
  });

  it('a profile that names a disabled provider is written as it stands (the user fixes the file); one that names a provider the file does not have is put right', async () => {
    write(provider('other'), typoed());
    await reloadProviders(file, { reconcile: false });
    const profile = { name: 'p', provider: 'mine', model: 'm1', protocol: 'openai', temperature: 0.7, maxTokens: 100, language: 'en', agentMode: 'off', agentConfirmation: 'dangerous', agentAutoCommit: false };
    applyProfile(profile as never);
    expect([config.get('provider'), config.get('model')]).toEqual(['mine', 'm1']);
    applyProfile({ ...profile, provider: 'absent' } as never);
    expect(config.get('provider')).toBe('other');
  });

  it('the reason is not forgotten when the state of an OLD file is still around: after the source is reset the provider is just unknown', async () => {
    write(provider('other'), typoed());
    await reloadProviders(file, { reconcile: false });
    expect(disabledInFile('mine')).not.toBeNull();
    resetProviderSource();
    expect(disabledInFile('mine')).toBeNull();
    expect(unavailableProviderSentence('mine')).toBeNull();
    expect(coherentSelection('mine', 'my-typed-model', 'openai')).toMatchObject({ providerChanged: true });
  });
});

describe('E-2: the request says what is wrong with providers.json', () => {
  const noFetch = (): { calls: number } => {
    const seen = { calls: 0 };
    vi.stubGlobal('fetch', async () => { seen.calls++; throw new Error('no network in this test'); });
    return seen;
  };

  it('a disabled provider: chat() and the agent path refuse with a 400 that names the file, the provider and the reason; nothing is sent', async () => {
    write(provider('other'), typoed());
    await reloadProviders(file);
    const seen = noFetch();
    const viaChat = await messageOf(() => chat('hi'));
    expect(viaChat.status).toBe(400);
    expect(viaChat.message).toMatch(/^Provider mine is disabled in .*providers\.json: .*openai-chatt/);
    expect(viaChat.message).toContain(file);
    expect(viaChat.message).toContain('Fix the file, then reopen /provider in the TUI when no run is active, or restart Codeep.');
    const viaAgent = await messageOf(() => resolveAgentRequestTarget());
    expect(viaAgent).toEqual(viaChat);
    expect(keyMissingMessage('mine', null)).toBe(viaChat.message);
    expect(seen.calls).toBe(0);
  });

  it('a file nobody can read: the sentence names the file and the parse problem, not "API key not configured"', async () => {
    writeFileSync(file, '{ "schemaVersion": 1, "providers": [');
    await reloadProviders(file);
    noFetch();
    const result = await messageOf(() => chat('hi'));
    expect(result.status).toBe(400);
    expect(result.message).toMatch(/^Codeep could not read .*providers\.json: .*No providers were loaded, so there is no provider to send this to\. Fix the file, then reopen \/provider in the TUI when no run is active, or restart Codeep\.$/);
    expect(choice()).toBe(KEPT);
  });

  it('a file that lists no provider ("providers": []): the sentence says so and what to do', async () => {
    write();
    const result = await reloadProviders(file);
    expect(result.notice).toBeNull();
    noFetch();
    const said = await messageOf(() => chat('hi'));
    expect(said.status).toBe(400);
    expect(said.message).toBe(`${file} lists no provider that Codeep can use. Add one to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`);
    expect(choice()).toBe(KEPT);
  });

  it('a provider that is not in the file while the saved choice was not put right (a launch that does not use it): the sentence says it is not there', async () => {
    write(provider('other'));
    await reloadProviders(file, { reconcile: false });
    expect(choice()).toBe(KEPT);
    noFetch();
    const said = await messageOf(() => chat('hi'));
    expect(said.status).toBe(400);
    expect(said.message).toBe(`Provider mine is not in ${file}. Choose a listed provider with /login. To use this one, add it to the file, then reopen /provider in the TUI when no run is active, or restart Codeep.`);
  });

  it('the id, the path and the loader reason go through safeText: nothing from the file reaches the sentence raw', async () => {
    const hostile = join(dir, 'x\u001b]52;c;QUFB\u0007\u001b[2J\u202ey', 'providers.json');
    const readerFor = () => ({ status: 'unreadable' as const, path: hostile, diagnostics: [{ level: 'error' as const, path: '', message: 'bad \u001b[2J\u0007 value', code: 'invalid-json' as const }] });
    const { selectProviderSource, applyProviderSourceWhenIdle } = await import('./providerFile');
    applyProviderSourceWhenIdle(selectProviderSource(hostile, readerFor));
    const sentence = unavailableProviderSentence('mine\u001b[2J') ?? '';
    // eslint-disable-next-line no-control-regex
    expect(sentence).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e]/);
    expect(sentence).toContain('could not read');
  });

  it('the id the sentence quotes goes through safeText too (a stored id can be anything)', async () => {
    write(provider('other'));
    await reloadProviders(file, { reconcile: false });
    const sentence = unavailableProviderSentence('mine\u001b]52;c;QUFB\u0007\u001b[2J') ?? '';
    // eslint-disable-next-line no-control-regex
    expect(sentence).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(sentence).toContain('Provider mine?]52;c;QUFB??[2J is not in ');
  });

  it('control: a fresh process that has selected no file yet (or found none) has no sentence and no disabled provider to speak of', async () => {
    vi.resetModules();
    const fresh = await import('./providerFile');
    const freshReload = await import('./providerReload');
    expect(fresh.unavailableProviderSentence('whatever')).toBeNull();
    expect(fresh.disabledInFile('whatever')).toBeNull();
    expect((await freshReload.reloadProviders(join(dir, 'nothing.json'))).status).toBe('unchanged');
    expect(fresh.unavailableProviderSentence('whatever')).toBeNull();
    expect(fresh.disabledInFile('whatever')).toBeNull();
  });

  it('control: a provider the file holds, with no key, still gets the plain sentence of 3.x; and with no file nothing changes at all', async () => {
    write(provider('other'));
    await reloadProviders(file);
    expect(unavailableProviderSentence('other')).toBeNull();
    expect(keyMissingMessage('other', 'https://other.example')).toMatch(/API key not configured/);
    resetProviderSource();
    expect(unavailableProviderSentence('whatever')).toBeNull();
    expect(keyMissingMessage('whatever', null)).toMatch(/API key not configured/);
  });
});
