import { afterEach, describe, expect, it } from 'vitest';
import { OLLAMA_HEALTH_INTERVAL_MS, shouldCheckOllamaHealth, shouldOfferOllama } from './ollamaWatch';
import { injectProviders, resetProviderSource } from '../utils/__fixtures__/kindProviders';
import { providerIds } from '../config/providerRegistry';

afterEach(() => resetProviderSource());

describe('ollamaWatch (step 3.3f K5): the startup offer and the health check follow the kind of the active provider', () => {
  it('for the 24 built-in providers: the built-in ollama is watched and not offered, all others are offered and not watched (as with the name)', () => {
    for (const id of providerIds()) {
      expect(shouldOfferOllama(id), id).toBe(id !== 'ollama');
      expect(shouldCheckOllamaHealth(id), id).toBe(id === 'ollama');
    }
  });

  it('a provider of kind ollama under another id is watched; a generic provider CALLED ollama is not (and is offered one)', () => {
    injectProviders([{ id: 'my-local', from: 'ollama' }, { id: 'ollama', from: 'ollama', kind: 'generic' }]);
    expect(shouldCheckOllamaHealth('my-local')).toBe(true);
    expect(shouldOfferOllama('my-local')).toBe(false);
    expect(shouldCheckOllamaHealth('ollama')).toBe(false);
    expect(shouldOfferOllama('ollama')).toBe(true);
  });

  it('an unknown provider and the names of Object.prototype are generic: offered one, never watched, no exception', () => {
    for (const id of ['', 'nope', 'constructor', '__proto__', 'toString']) {
      expect(shouldOfferOllama(id), id).toBe(true);
      expect(shouldCheckOllamaHealth(id), id).toBe(false);
    }
  });

  it('the pause between two checks is the 30 seconds of 3.14.0', () => {
    expect(OLLAMA_HEALTH_INTERVAL_MS).toBe(30_000);
  });
});
