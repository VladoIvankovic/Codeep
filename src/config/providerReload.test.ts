/**
 * reloadProviders (step 3.5b1 V6a): the one door through which providers.json becomes the source. The source is installed only when no run is going, the saved choice is made
 * coherent again after every applied swap (also a deferred one), and the key cache is refreshed, so that the first request after a swap carries its key (O12).
 * Real configuration module (isolated per worker), real key store over the in-memory keyring, real files in temporary folders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { clearApiKey, config, getApiKey, keyOriginOf, loadAllApiKeys } from './index';
import { overriddenFileProviders, reloadProviders } from './providerReload';
import { providerFileState } from './providerFile';
import { BUILT_IN_SOURCE, currentProviderSource, providerFor, providerIds, resetProviderSource, setProviderSource } from './providerRegistry';
import { activeRunCount, hasDeferredChange, resetRunTracker, trackRun, whenSettled } from './runTracker';
import { createSecureStorage } from '../utils/keychain';
import { chat } from '../api/index';
import { ApiError } from '../api/apiError';

const entry = (host: string): { protocol: string; baseUrl: string } => ({ protocol: 'openai-chat', baseUrl: `https://${host}.example/v1` });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry(id)], defaultModel: `${id}-model`, ...extra });

let dir: string;
const SAVED = ['provider', 'model', 'protocol', 'customBaseUrl', 'ollamaUrl', 'configuredProviders', 'configuredProviderIds', 'apiKeys'] as const;
const saved: Record<string, unknown> = {};
let envBefore: string | undefined;
const writeFile = (...providers: unknown[]): string => {
  const file = join(dir, 'providers.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers }));
  return file;
};
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-reload-'));
  for (const key of SAVED) saved[key] = config.get(key);
  envBefore = process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_BASE_URL;
  resetRunTracker();
  resetProviderSource();
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetRunTracker();
  for (const id of ['acme', 'z.ai', 'openai']) await clearApiKey(id);
  resetProviderSource();
  for (const key of SAVED) config.set(key, saved[key] as never);
  if (envBefore === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = envBefore;
  rmSync(dir, { recursive: true, force: true });
});

describe('reloadProviders: what is installed, and when', () => {
  it('no file and the built-in set already there: nothing is done (no swap, no write, no key read)', async () => {
    config.set('provider', 'kimi');
    config.set('protocol', 'anthropic'); // an incoherent pair on purpose: with nothing swapped, reconcile must not run
    const set = vi.spyOn(config, 'set');
    const before = providerFor('z.ai');
    const result = await reloadProviders(join(dir, 'providers.json'));
    expect(result).toMatchObject({ status: 'unchanged', notice: null });
    expect(result.state.kind).toBe('built-in');
    expect(currentProviderSource()).toBe(BUILT_IN_SOURCE);
    expect(providerFor('z.ai')).toBe(before);
    expect(set).not.toHaveBeenCalled();
    expect(config.get('protocol')).toBe('anthropic');
  });

  it('a file: its providers are the registry now, the state says so, and the saved choice was made coherent', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    const file = writeFile(provider('acme'), provider('beta'));
    const result = await reloadProviders(file);
    expect(result.status).toBe('applied');
    expect(providerIds()).toEqual(['acme', 'beta']);
    expect(providerFileState()).toMatchObject({ kind: 'file', path: file });
    expect([config.get('provider'), config.get('model'), config.get('protocol')]).toEqual(['acme', 'acme-model', 'openai']);
  });

  it('a file that cannot be read: an EMPTY registry, the choice is left as it is, and the notice names the file', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    const file = join(dir, 'providers.json');
    writeFileSync(file, '{ "schemaVersion": 1, "providers": [');
    const result = await reloadProviders(file);
    expect(result.status).toBe('applied');
    expect(providerIds()).toEqual([]);
    expect(result.notice).toContain(file);
    expect(result.notice).toContain('No providers were loaded; Codeep will not change the file.');
    expect([config.get('provider'), config.get('model')]).toEqual(['z.ai', 'glm-5.3']);
    // and the file is untouched
    expect(readFileSync(file, 'utf8')).toBe('{ "schemaVersion": 1, "providers": [');
  });

  it('a source somebody else put into the registry is not replaced', async () => {
    const mine = { ids: () => ['x'], get: () => null };
    setProviderSource(mine);
    const result = await reloadProviders(writeFile(provider('acme')));
    expect(result.status).toBe('foreign-source');
    expect(currentProviderSource()).toBe(mine);
  });

  it('with a run going the swap is deferred: the registry does not change until the run ends, then it does, once, with the choice made coherent', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    const file = writeFile(provider('acme'));
    let end!: () => void;
    const run = trackRun(() => new Promise<void>((resolve) => { end = resolve; }));
    const result = await reloadProviders(file);
    expect(result).toMatchObject({ status: 'deferred', notice: null });
    expect(providerIds()).toContain('z.ai');
    expect(providerFor('acme')).toBeNull();
    expect(config.get('provider')).toBe('z.ai');
    end();
    await run;
    await tick();
    expect(providerIds()).toEqual(['acme']);
    expect(config.get('provider')).toBe('acme');
    expect(providerFileState().kind).toBe('file');
    expect(activeRunCount()).toBe(0);
  });

  it('two reloads during one run: the newest file wins, the older one is never installed', async () => {
    let end!: () => void;
    const run = trackRun(() => new Promise<void>((resolve) => { end = resolve; }));
    await reloadProviders(writeFile(provider('first')));
    await reloadProviders(writeFile(provider('second')));
    expect(providerIds()).toContain('z.ai');
    end();
    await run;
    await tick();
    expect(providerIds()).toEqual(['second']);
  });
});

describe('O12: the key cache is refreshed after a swap, so the first request carries its key', () => {
  const ORIGIN = 'https://acme.example';
  const SLOT = `acme@${ORIGIN}`;
  /** A key stored by ANOTHER program (the Mac app): in the keychain under the slot, with no entry in this configuration's index. */
  async function keyFromElsewhere(): Promise<void> {
    await createSecureStorage(config).setApiKey(SLOT, 'sk-test-acme-0001');
    expect(config.get('configuredProviders')).not.toContain(SLOT);
  }
  function recordingFetch(): Array<{ url: string; auth: string }> {
    const seen: Array<{ url: string; auth: string }> = [];
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      seen.push({ url: String(url), auth: String((init?.headers as Record<string, string>)?.Authorization ?? '') });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    }) as typeof fetch;
    return seen;
  }
  const useAcme = (): void => { config.set('provider', 'acme'); config.set('model', 'acme-model'); config.set('protocol', 'openai'); };

  it('an applied swap: the key of the new provider at ITS address is loaded before reloadProviders returns', async () => {
    await loadAllApiKeys(); // the process has loaded its keys (the TUI did at start): the cache exists
    await keyFromElsewhere();
    useAcme();
    expect(getApiKey('acme', ORIGIN)).toBe('');
    await reloadProviders(writeFile(provider('acme')));
    expect(keyOriginOf('acme')).toBe(ORIGIN);
    expect(getApiKey('acme', ORIGIN)).toBe('sk-test-acme-0001');
    const seen = recordingFetch();
    await chat('hello');
    expect(seen).toEqual([{ url: 'https://acme.example/v1/chat/completions', auth: 'Bearer sk-test-acme-0001' }]);
  });

  it('a DEFERRED swap: the next run waits for the refresh, so its first request carries the key', async () => {
    await loadAllApiKeys();
    await keyFromElsewhere();
    useAcme();
    let end!: () => void;
    const run = trackRun(() => new Promise<void>((resolve) => { end = resolve; }));
    expect((await reloadProviders(writeFile(provider('acme')))).status).toBe('deferred');
    end();
    await run;
    // no pause here: the very next request
    const seen = recordingFetch();
    await chat('hello');
    expect(seen).toEqual([{ url: 'https://acme.example/v1/chat/completions', auth: 'Bearer sk-test-acme-0001' }]);
  });

  it('the control: with no swap, the same key is not found (the cache was never told about it), so the first request is refused', async () => {
    await loadAllApiKeys();
    await keyFromElsewhere();
    setProviderSource({ ids: () => ['acme'], get: (id) => (id === 'acme' ? providerFor('acme') : null) });
    await expect(chat('hello')).rejects.toBeInstanceOf(ApiError);
  });

  it('before any key was loaded the swap reads no key (an entry point loads after it, with the file\'s address)', async () => {
    // a process that has not loaded anything: fresh modules (the keyring and the configuration folder are the same)
    vi.resetModules();
    const fresh = await import('./index');
    const reload = await import('./providerReload');
    const keychain = await import('../utils/keychain');
    await keychain.createSecureStorage(fresh.config).setApiKey(SLOT, 'sk-test-acme-0001');
    fresh.config.set('provider', 'acme');
    fresh.config.set('protocol', 'openai');
    const result = await reload.reloadProviders(writeFile(provider('acme')));
    expect(result.status).toBe('applied');
    // the swap did not read the keychain: nothing is cached yet
    expect(fresh.getApiKey('acme', ORIGIN)).toBe('');
    // what main.ts does next, in this order: the key of the active provider at the address of the FILE
    await fresh.loadAllApiKeys();
    expect(await fresh.loadApiKey('acme', fresh.keyOriginOf('acme'))).toBe('sk-test-acme-0001');
    expect(fresh.getApiKey('acme', ORIGIN)).toBe('sk-test-acme-0001');
    await fresh.clearApiKey('acme');
  });
});

describe('the notice also names the providers of the file whose address a 3.x setting decides (C-CV6)', () => {
  it('OPENAI_BASE_URL, customBaseUrl and a non-default ollamaUrl against what the file says', async () => {
    const file = writeFile(
      provider('openai', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://api.openai.com/v1' }] }),
      provider('ollama', { kind: 'ollama', protocols: [{ protocol: 'openai-chat', baseUrl: 'http://gpu-box:11434/v1', auth: 'none' }] }),
      provider('custom', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://custom.example/v1', auth: 'bearer-optional' }] }),
      provider('acme'),
    );
    config.set('ollamaUrl', 'http://localhost:11434');
    config.set('customBaseUrl', '');
    let result = await reloadProviders(file);
    // the default ollamaUrl is not the file's address: that is an override too; openai and custom agree with the file
    expect(overriddenFileProviders()).toEqual(['ollama']);
    expect(result.notice).toMatch(/"ollama"/);
    expect(result.notice).not.toMatch(/"openai"|"custom"/);

    process.env.OPENAI_BASE_URL = 'https://proxy.example/v1';
    config.set('customBaseUrl', 'https://my-vllm.example/v1');
    config.set('ollamaUrl', 'http://gpu-box:11434');
    resetProviderSource();
    result = await reloadProviders(file);
    expect(overriddenFileProviders()).toEqual(['openai', 'custom']);
    expect(result.notice).toContain('"openai", "custom"');
    expect(result.notice).not.toContain('"ollama"');
    expect(result.notice).toMatch(/OPENAI_BASE_URL, ollamaUrl or customBaseUrl/);
  });

  it('a clean file gives no notice, and the built-in set none either', async () => {
    config.set('provider', 'acme'); // the saved choice is in the file: nothing is replaced, so there is nothing to say
    config.set('model', 'acme-model');
    config.set('protocol', 'openai');
    expect((await reloadProviders(writeFile(provider('acme')))).notice).toBeNull();
    resetProviderSource();
    expect((await reloadProviders(join(dir, 'nothing.json'))).notice).toBeNull();
  });
});

describe('reloadProviders: the newest request wins, the launch decides whether the saved choice is touched, and a replaced provider is said (reviews D-1, F-2, E-1)', () => {
  it('D-1: a swap that waits for a run is dropped when the next reload finds no file and the built-in set installed', async () => {
    let release!: () => void;
    const run = trackRun(() => new Promise<void>((resolve) => { release = resolve; }));
    const file = writeFile(provider('acme'));
    expect((await reloadProviders(file)).status).toBe('deferred');
    expect(hasDeferredChange()).toBe(true);
    rmSync(file);
    expect((await reloadProviders(file)).status).toBe('unchanged');
    expect(hasDeferredChange()).toBe(false);
    release();
    await run;
    await whenSettled();
    expect(currentProviderSource()).toBe(BUILT_IN_SOURCE);
    expect(providerFileState().kind).toBe('built-in');
    expect(providerFor('acme')).toBeNull();
  });

  it('F-2: with reconcile false the source is swapped and the saved provider, model and protocol are not touched', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'my-typed-model');
    config.set('protocol', 'anthropic');
    const set = vi.spyOn(config, 'set');
    const result = await reloadProviders(writeFile(provider('acme')), { reconcile: false });
    expect(result.status).toBe('applied');
    expect(providerIds()).toEqual(['acme']);
    expect(result.switched).toBeNull();
    expect(result.notice).toBeNull();
    expect(set.mock.calls.filter((call) => typeof call[0] === 'string' && ['provider', 'model', 'protocol'].includes(call[0]))).toEqual([]);
    expect([config.get('provider'), config.get('model'), config.get('protocol')]).toEqual(['z.ai', 'my-typed-model', 'anthropic']);
  });

  it('F-2: reconcile defaults to true (the TUI and `review --ai` rely on it)', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    await reloadProviders(writeFile(provider('acme')));
    expect(config.get('provider')).toBe('acme');
  });

  it('E-1: a provider that is really gone is replaced AND the notice says so, with the old and the new provider and model', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    const file = writeFile(provider('acme'));
    const result = await reloadProviders(file);
    expect(result.switched).toEqual({ from: { provider: 'z.ai', model: 'glm-5.3' }, to: { provider: 'acme', model: 'acme-model' } });
    expect(result.notice).toBe(`Codeep switched from z.ai (glm-5.3) to acme (acme-model): z.ai is not in ${file}.`);
  });

  it('E-1: the switch sentence follows the notice about the file, on its own line', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    const broken = { id: 'broken', name: 'Broken', protocols: [{ protocol: 'no-such-protocol', baseUrl: 'https://b.example/v1' }] };
    const result = await reloadProviders(writeFile(broken, provider('acme')));
    const lines = (result.notice ?? '').split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^1 provider in .* cannot be used: broken/);
    expect(lines[1]).toMatch(/^Codeep switched from z\.ai \(glm-5\.3\) to acme \(acme-model\): z\.ai is not in /);
  });

  it('E-1: a model the user typed, with control characters, is shown through safeText in the sentence (and a long one is cut)', async () => {
    config.set('provider', 'z.ai');
    config.set('model', `typed\u001b]52;c;QUFB\u0007\u001b[2J${'x'.repeat(200)}`);
    config.set('protocol', 'openai');
    const result = await reloadProviders(writeFile(provider('acme')));
    const text = result.notice ?? '';
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(text).toContain('typed?]52;c;QUFB??[2J');
    expect(text.length).toBeLessThan(400);
  });

  it('E-1: only a changed PROVIDER is news: a protocol the provider does not offer is put right without a word', async () => {
    config.set('provider', 'acme');
    config.set('model', 'acme-model');
    config.set('protocol', 'anthropic');
    const result = await reloadProviders(writeFile(provider('acme')));
    expect(config.get('protocol')).toBe('openai');
    expect(result.switched).toBeNull();
    expect(result.notice).toBeNull();
  });

  it('E-1: a provider that is in the file but that this version cannot use (Responses only) is replaced, and the sentence says why', async () => {
    config.set('provider', 'resp');
    config.set('model', 'resp-model');
    config.set('protocol', 'openai');
    const responsesOnly = { id: 'resp', name: 'Resp', protocols: [{ protocol: 'openai-responses', baseUrl: 'https://resp.example/v1' }], defaultModel: 'resp-model' };
    const result = await reloadProviders(writeFile(responsesOnly, provider('acme')));
    expect(providerIds()).toContain('resp');
    expect(config.get('provider')).toBe('acme');
    expect(result.notice).toBe('Codeep switched from resp (resp-model) to acme (acme-model): resp cannot be used by this version of Codeep.');
  });

  it('E-1: the file that held the choice is gone and the built-in set is back: the sentence says the provider is not available (there is no file to name)', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    const file = writeFile(provider('acme'));
    await reloadProviders(file);
    expect(config.get('provider')).toBe('acme');
    rmSync(file);
    const result = await reloadProviders(file);
    expect(result.status).toBe('applied');
    expect(currentProviderSource()).toBe(BUILT_IN_SOURCE);
    expect(result.notice).toBe('Codeep switched from acme (acme-model) to z.ai (glm-5.3): acme is not available.');
    expect(config.get('provider')).toBe('z.ai');
  });

  it('a deferred swap says nothing yet (the sentence belongs to the reload that applied the swap)', async () => {
    config.set('provider', 'z.ai');
    config.set('model', 'glm-5.3');
    config.set('protocol', 'openai');
    let release!: () => void;
    const run = trackRun(() => new Promise<void>((resolve) => { release = resolve; }));
    const result = await reloadProviders(writeFile(provider('acme')));
    expect(result).toMatchObject({ status: 'deferred', notice: null, switched: null });
    release();
    await run;
    await whenSettled();
    expect(config.get('provider')).toBe('acme');
  });
});
