/** The starter entries (config/providerSeed.ts): the two providers of Codeep 3 whose address was the user's own. */
import { describe, expect, it } from 'vitest';
import { STARTER_IDS, starterConfig, templateElement } from './providerSeed';

describe('starters', () => {
  it('ollama needs no key and lists its models at /api/tags; custom takes an optional key', () => {
    const ollama = starterConfig('ollama');
    expect(ollama?.kind).toBe('ollama');
    expect(ollama?.protocols[0].baseUrl).toBe('http://localhost:11434/v1');
    expect(ollama?.models.endpoint).toBe('/api/tags');
    const custom = starterConfig('custom');
    expect(custom?.kind).toBe('generic');
    expect(custom?.protocols[0].auth).toBe('bearer-optional');
  });

  it('nothing else is a starter', () => {
    expect([...STARTER_IDS]).toEqual(['ollama', 'custom']);
    for (const id of ['z.ai', 'openai', 'anthropic', '__proto__', '']) {
      expect(templateElement(id)).toBeUndefined();
      expect(starterConfig(id)).toBeNull();
    }
  });
});
