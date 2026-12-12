/**
 * Which address Ollama is asked at (step 3.5a N5): the address of the provider's OWN entry, through resolveBaseUrl. Re-pinned in step 3.6a O6: the built-in `ollama` too
 * (until then resolveBaseUrl applied the setting `ollamaUrl` to it); the setting is not read any more, the migration wrote it into the entry of `ollama` once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, fetchOllamaModels, ollamaAddressFor, ollamaAddressForActive, ollamaOfferAddress } from './index';
import { sourceOfElements } from './providerFile';
import { migratedElements } from './providerMigration';
import { resetProviderSource, setProviderSource } from './providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';

const text = (id: string, kind: string, protocols: unknown[]): string => JSON.stringify({ schemaVersion: 1, providers: [{ id, name: id, kind, protocols }] });
const saved = { provider: config.get('provider'), ollamaUrl: config.get('ollamaUrl') };
let urls: string[];
const realFetch = globalThis.fetch;

beforeEach(() => {
  urls = [];
  globalThis.fetch = (async (url: unknown) => { urls.push(String(url)); return new Response('{"models":[{"name":"m1","size":1000000000}]}', { status: 200 }); }) as typeof fetch;
  config.set('ollamaUrl', 'http://localhost:11434');
});
afterEach(() => {
  globalThis.fetch = realFetch;
  resetProviderSource();
  config.set('provider', saved.provider);
  config.set('ollamaUrl', saved.ollamaUrl);
  vi.restoreAllMocks();
});

const own = (): void => {
  const source = sourceFromTexts({
    'my-ollama': text('my-ollama', 'ollama', [{ protocol: 'openai-chat', baseUrl: 'http://gpu-box.example.test:11500/v1' }]),
    'also-ollama': text('also-ollama', 'ollama', [{ protocol: 'anthropic', baseUrl: 'http://claude-shim.example.test:9000/v1' }]),
    'not-ollama': text('not-ollama', 'generic', [{ protocol: 'openai-chat', baseUrl: 'http://gen.example.test:8000/v1' }]),
  });
  expect(source.problems).toEqual([]);
  setProviderSource(source);
};

const migratedOllama = (ollamaUrl: string): void => setProviderSource(sourceOfElements(migratedElements({ ollamaUrl, provider: 'ollama' }).elements));

describe('ollamaAddressFor', () => {
  it('the built-in ollama is the address of its entry, without the /v1; the setting ollamaUrl is not read', () => {
    expect(ollamaAddressFor('ollama')).toBe('http://localhost:11434');
    config.set('ollamaUrl', 'http://h:1/');
    expect(ollamaAddressFor('ollama')).toBe('http://localhost:11434');
  });

  it('after a migration the entry holds what the setting said (3.x: + /v1, trailing slashes removed), and that is the address', () => {
    migratedOllama('http://h:1/');
    expect(ollamaAddressFor('ollama')).toBe('http://h:1');
    migratedOllama('http://h:1/v1');
    expect(ollamaAddressFor('ollama')).toBe('http://h:1/v1');
    migratedOllama('');
    expect(ollamaAddressFor('ollama')).toBe('http://localhost:11434');
  });

  it('a provider the user defines is the address of ITS entry, whatever the setting says; an Anthropic-only entry is used when there is no OpenAI one', () => {
    own();
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    expect(ollamaAddressFor('my-ollama')).toBe('http://gpu-box.example.test:11500');
    expect(ollamaAddressFor('also-ollama')).toBe('http://claude-shim.example.test:9000');
  });

  it('null for a provider that is unknown, retired or a name from Object.prototype', () => {
    own();
    for (const id of ['no-such-provider', '', 'constructor', '__proto__', 'toString']) expect(ollamaAddressFor(id), id).toBeNull();
  });
});

describe('ollamaAddressForActive', () => {
  it('an active provider of kind ollama is asked at its own address', () => {
    own();
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    config.set('provider', 'my-ollama');
    expect(ollamaAddressForActive()).toBe('http://gpu-box.example.test:11500');
  });

  it('with any other provider active it asks the provider `ollama` of the file (kind, not the name, decides the active one); never the setting', () => {
    migratedOllama('http://migrated.example.test:11434');
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    for (const active of ['z.ai', 'custom', 'my-ollama-typo']) {
      config.set('provider', active);
      expect(ollamaAddressForActive(), active).toBe('http://migrated.example.test:11434');
    }
  });

  it('a registry with no provider called ollama falls back to the default local daemon, never to the setting', () => {
    setProviderSource(sourceFromTexts({ x: text('x', 'generic', [{ protocol: 'openai-chat', baseUrl: 'http://x.example.test/v1' }]) }));
    config.set('provider', 'x');
    config.set('ollamaUrl', 'http://setting.example.test:11434/');
    expect(ollamaAddressForActive()).toBe('http://localhost:11434');
  });
});

describe('ollamaOfferAddress (the start-up detection "Ollama detected ... Run /provider")', () => {
  it('the address of the provider `ollama` of the file; null when the file has no provider called ollama (3.5a review C-CV6); never the setting', () => {
    expect(ollamaOfferAddress()).toBe('http://localhost:11434');
    migratedOllama('http://migrated.example.test:11434');
    expect(ollamaOfferAddress()).toBe('http://migrated.example.test:11434');
    own();
    expect(ollamaOfferAddress()).toBeNull();
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    expect(ollamaOfferAddress()).toBeNull();
    setProviderSource(sourceFromTexts({ ollama: text('ollama', 'generic', [{ protocol: 'openai-chat', baseUrl: 'http://named-only.example.test/v1' }]) }));
    expect(ollamaOfferAddress()).toBe('http://named-only.example.test');
  });
});

describe('fetchOllamaModels', () => {
  it('with no argument it asks the address of the active provider of kind ollama, not the setting', async () => {
    own();
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    config.set('provider', 'my-ollama');
    expect(await fetchOllamaModels()).toEqual([{ id: 'm1', name: 'm1', description: '1.0 GB' }]);
    expect(urls).toEqual(['http://gpu-box.example.test:11500/api/tags']);
  });

  it('an address handed in wins (the caller named it)', async () => {
    own();
    config.set('provider', 'my-ollama');
    await fetchOllamaModels('http://named.example.test:1/');
    expect(urls).toEqual(['http://named.example.test:1/api/tags']);
  });

  it('with another provider active it asks the provider `ollama` of the file, not the setting', async () => {
    migratedOllama('http://migrated.example.test:11434');
    config.set('provider', 'z.ai');
    config.set('ollamaUrl', 'http://setting.example.test:11434');
    await fetchOllamaModels();
    expect(urls).toEqual(['http://migrated.example.test:11434/api/tags']);
  });
});
