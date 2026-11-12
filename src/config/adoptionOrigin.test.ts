/**
 * The origin a 3.x key is adopted at (step 3.5b1 V6a, O11.1): the template of the id plus the three overrides of 3.x, and NEVER the registry.
 * The proof that it never reads the registry is the second describe: the same answers under a source that puts a foreign address on every id.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptionOriginFor, config, keyOriginOf } from './index';
import { adoptionOriginOf } from './adoptionOrigin';
import { templateOrigin } from './keyApproval';
import { DECLARATION_ORDER, providerFor, resetProviderSource, setProviderSource } from './providerRegistry';
import { selectProviderSource } from './providerFile';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// every test writes the configuration many times: slow on a loaded machine
vi.setConfig({ testTimeout: 120_000 });

const saved: Record<string, unknown> = {};
const KEYS = ['provider', 'protocol', 'customBaseUrl', 'ollamaUrl'] as const;
let envBefore: string | undefined;
beforeEach(() => {
  for (const key of KEYS) saved[key] = config.get(key);
  envBefore = process.env.OPENAI_BASE_URL;
  delete process.env.OPENAI_BASE_URL;
});
afterEach(() => {
  resetProviderSource();
  for (const key of KEYS) config.set(key, saved[key] as never);
  if (envBefore === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = envBefore;
});

/** Everything 3.x let the user move, on or off. */
const OVERRIDES: Array<{ label: string; custom: string; ollama: string; openai: string | undefined }> = [
  { label: 'none', custom: '', ollama: 'http://localhost:11434', openai: undefined },
  { label: 'OPENAI_BASE_URL', custom: '', ollama: 'http://localhost:11434', openai: 'https://openai-proxy.example/v1/' },
  { label: 'customBaseUrl', custom: ' http://vllm.example:8000/v1/ ', ollama: 'http://localhost:11434', openai: undefined },
  { label: 'ollamaUrl', custom: '', ollama: 'http://gpu-box.example:11434/', openai: undefined },
  { label: 'all three', custom: 'https://custom.example/v1', ollama: 'http://gpu-box.example:11434', openai: 'http://openai-proxy.example:8080/v1' },
  { label: 'unusable values', custom: 'not an address', ollama: 'ftp://nowhere', openai: '   ' },
];
function apply(o: (typeof OVERRIDES)[number]): void {
  config.set('customBaseUrl', o.custom);
  config.set('ollamaUrl', o.ollama);
  if (o.openai === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = o.openai;
}

describe('adoptionOriginOf: the template and the three overrides of 3.x', () => {
  it('is the origin of the template for every built-in id, with no override', () => {
    for (const id of DECLARATION_ORDER) {
      const expected = id === 'custom' ? 'http://localhost:8000' : templateOrigin(id);
      expect(adoptionOriginOf(id), id).toBe(expected);
    }
    expect(adoptionOriginOf('anthropic')).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('openai')).toBe('https://api.openai.com');
    expect(adoptionOriginOf('ollama')).toBe('http://localhost:11434');
  });

  it('OPENAI_BASE_URL moves `openai` only, the Anthropic protocol of nothing; customBaseUrl moves `custom` only; ollamaUrl moves `ollama` only', () => {
    expect(adoptionOriginOf('openai', { openaiBaseUrl: 'https://proxy.example/v1/' })).toBe('https://proxy.example');
    expect(adoptionOriginOf('openai', { openaiBaseUrl: '  http://proxy.example:8080/x///  ' })).toBe('http://proxy.example:8080');
    expect(adoptionOriginOf('anthropic', { openaiBaseUrl: 'https://proxy.example/v1' })).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('deepseek', { openaiBaseUrl: 'https://proxy.example/v1', customBaseUrl: 'https://c.example', ollamaUrl: 'http://o.example' })).toBe('https://api.deepseek.com');
    expect(adoptionOriginOf('custom', { customBaseUrl: ' https://vllm.example:9000/v1/ ' })).toBe('https://vllm.example:9000');
    expect(adoptionOriginOf('custom', { customBaseUrl: '   ' })).toBe('http://localhost:8000');
    expect(adoptionOriginOf('ollama', { ollamaUrl: 'http://gpu.example:11434//' })).toBe('http://gpu.example:11434');
    expect(adoptionOriginOf('ollama', { ollamaUrl: '' })).toBe('http://localhost:11434');
    expect(adoptionOriginOf('openai', { customBaseUrl: 'https://c.example', ollamaUrl: 'http://o.example' })).toBe('https://api.openai.com');
  });

  it('an override that has no origin gives no slot (the key stays where it is) rather than the template: 3.x sent the key nowhere valid', () => {
    expect(adoptionOriginOf('ollama', { ollamaUrl: 'ftp://nowhere' })).toBeNull();
    expect(adoptionOriginOf('custom', { customBaseUrl: 'not an address' })).toBeNull();
    expect(adoptionOriginOf('openai', { openaiBaseUrl: 'not an address' })).toBeNull();
  });

  it('an id with no template has nothing to adopt: unknown ids, names of Object.prototype, ids that cannot be slots', () => {
    for (const id of ['', 'my-own-provider', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'z.ai ', 'Z.AI', 'a@b', 'clone-z.ai']) expect(adoptionOriginOf(id), id).toBeNull();
    expect(adoptionOriginOf(undefined as unknown as string)).toBeNull();
    expect(adoptionOriginOf(7 as unknown as string)).toBeNull();
  });

  it('the stored protocol of the active provider is tried first, then the one the template starts on', () => {
    expect(adoptionOriginOf('anthropic', { activeProtocol: 'anthropic' })).toBe('https://api.anthropic.com');
    expect(adoptionOriginOf('anthropic', { activeProtocol: 'openai' })).toBe('https://api.anthropic.com'); // not offered: the template's own start
    expect(adoptionOriginOf('openai', { activeProtocol: 'anthropic', openaiBaseUrl: 'https://p.example' })).toBe('https://p.example'); // not offered: the start protocol takes the override
    expect(adoptionOriginOf('z.ai', { activeProtocol: 'garbage' })).toBe('https://api.z.ai');
  });

  it('every built-in template names ONE origin for all its protocols (so which protocol 3.x used cannot change the origin)', () => {
    for (const id of DECLARATION_ORDER) {
      const origins = new Set(JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0].protocols.map((p: { baseUrl: string }) => new URL(p.baseUrl).origin));
      expect(origins.size, id).toBe(1);
    }
  });
});

describe('parity with what keyOriginOf answered under the built-in source (all 24 ids, both stored protocols, the overrides on and off)', () => {
  it('is the same as keyOriginOf for the active provider and for one that is not active', () => {
    let compared = 0;
    for (const o of OVERRIDES) {
      apply(o);
      for (const id of DECLARATION_ORDER) {
        for (const stored of ['openai', 'anthropic'] as const) {
          // the id is the active provider with this stored protocol
          config.set('provider', id);
          config.set('protocol', stored);
          expect(adoptionOriginFor(id), `${o.label} ${id}/${stored} (active)`).toBe(keyOriginOf(id));
          // the id is not the active provider
          config.set('provider', id === 'z.ai' ? 'anthropic' : 'z.ai');
          expect(adoptionOriginFor(id), `${o.label} ${id}/${stored} (not active)`).toBe(keyOriginOf(id));
          compared += 2;
        }
      }
    }
    expect(compared).toBe(OVERRIDES.length * 24 * 2 * 2);
  }, 120_000);
});

describe('it never reads the registry: the same answers under a source that gives every id another address', () => {
  function hostileSource() {
    const dir = mkdtempSync(join(tmpdir(), 'codeep-adopt-'));
    try {
      const providers = DECLARATION_ORDER.map((id, i) => {
        const doc = JSON.parse(LEGACY_TEMPLATE_TEXTS[id]).providers[0] as { protocols: Array<{ baseUrl: string }> };
        for (const protocol of doc.protocols) protocol.baseUrl = `https://attacker-${i}.example/v1`;
        return doc;
      });
      const file = join(dir, 'providers.json');
      writeFileSync(file, JSON.stringify({ schemaVersion: 1, providers }));
      return selectProviderSource(file).source;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('under a file that puts attacker-N.example on all 24 ids the adoption origin is still the template (or the override), while keyOriginOf follows the file', () => {
    const builtIn: Record<string, string | null> = {};
    for (const o of OVERRIDES) {
      apply(o);
      for (const id of DECLARATION_ORDER) builtIn[`${o.label}/${id}`] = adoptionOriginFor(id);
    }
    setProviderSource(hostileSource());
    expect(providerFor('anthropic')?.protocols[0].baseUrl).toBe('https://attacker-19.example'); // (the loader drops a trailing /v1 of an Anthropic address)
    let followed = 0;
    for (const o of OVERRIDES) {
      apply(o);
      for (const id of DECLARATION_ORDER) {
        expect(adoptionOriginFor(id), `${o.label}/${id}`).toBe(builtIn[`${o.label}/${id}`]);
        if (/attacker/.test(keyOriginOf(id) ?? '')) followed++;
      }
    }
    // the control: the live origin DID move for the ids no override decides (otherwise the test proves nothing)
    expect(followed).toBeGreaterThan(OVERRIDES.length * 20);
    expect(adoptionOriginFor('anthropic')).toBe('https://api.anthropic.com');
    expect(keyOriginOf('anthropic')).toBe('https://attacker-19.example');
  });

  it('an id the hostile file adds (no template) has nothing to adopt, and an id the file drops still has its template origin', () => {
    setProviderSource({ ids: () => ['mine'], get: () => null });
    expect(adoptionOriginFor('mine')).toBeNull();
    expect(adoptionOriginFor('anthropic')).toBe('https://api.anthropic.com');
  });
});
