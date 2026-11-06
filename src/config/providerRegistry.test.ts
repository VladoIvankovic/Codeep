/**
 * The provider registry (step 3.3a, A1): the built-in templates behind one interface, parsed lazily with the same
 * `parse` as a user's file, resolutions cached in bounded maps, nothing thrown, nothing shared by accident.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BUILT_IN_SOURCE, contextWindowFor, isFlatFee, MAX_CACHED_PROVIDERS, MAX_RESOLUTIONS_PER_PROVIDER, outputLimitFor, protocolIdOf, providerFor, registryStats,
  replacementFor, resetProviderSource, resolveFor, setProviderSource,
} from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import { LEGACY_PROVIDER_IDS } from './legacyTemplates/generate';
import { parse, resolveModel } from '../providers';
import type { ProviderConfig } from '../providers';

const dir = fileURLToPath(new URL('./legacyTemplates/', import.meta.url));
const fileText = (id: string): string => readFileSync(`${dir}${id}.json`, 'utf8');

afterEach(() => resetProviderSource());

describe('providerFor', () => {
  it.each(LEGACY_PROVIDER_IDS)('%s: is the template, read by the loader that reads a user file (client cli)', (id) => {
    const provider = providerFor(id);
    expect(provider).not.toBeNull();
    expect(provider!.id).toBe(id);
    const direct = parse(fileText(id), { client: 'cli' }).providers[0]!.config!;
    expect(JSON.parse(JSON.stringify(provider))).toEqual(JSON.parse(JSON.stringify(direct)));
  });

  it('parses a provider once: the second answer is the same object', () => {
    expect(providerFor('z.ai')).toBe(providerFor('z.ai'));
    expect(providerFor('z.ai')).not.toBe(providerFor('z.ai-cn'));
  });

  it('answers null, and never throws, for an id nobody declared (names of Object.prototype members included)', () => {
    for (const id of ['', 'nope', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'a'.repeat(5000)]) {
      expect(providerFor(id), id).toBeNull();
    }
    for (const odd of [undefined, null, 42, {}, []]) expect(() => providerFor(odd as unknown as string)).not.toThrow();
  });

  it('returns frozen data: one caller cannot change what the next reads', () => {
    const provider = providerFor('anthropic')!;
    expect(Object.isFrozen(provider)).toBe(true);
    expect(Object.isFrozen(provider.protocols)).toBe(true);
    expect(() => { (provider.quirks as { maxOutputTokens?: number }).maxOutputTokens = 1; }).toThrow();
  });
});

describe('resolveFor', () => {
  it('is resolveModel of the provider, for every id of every template', () => {
    for (const id of LEGACY_PROVIDER_IDS) {
      const provider = providerFor(id)!;
      for (const model of ['', 'zzz-no-such-model', provider.defaultModel ?? '', ...provider.models.list.map((m) => m.id)]) {
        expect(resolveFor(id, model).model, `${id} ${model}`).toEqual(resolveModel(provider, model));
      }
    }
  });

  it('keeps the providers apart: the same model id resolves differently for two providers (no cache keyed by model alone)', () => {
    const onAnthropic = resolveFor('anthropic', 'claude-opus-5-5');
    const onZai = resolveFor('z.ai', 'claude-opus-5-5');
    expect(onAnthropic.model.maxOutputTokens).toBe(128000);
    expect(onZai.model.maxOutputTokens).toBeUndefined();
    expect(onAnthropic.provider.id).toBe('anthropic');
    expect(onZai.provider.id).toBe('z.ai');
    // and the other way round, after both are cached
    expect(resolveFor('anthropic', 'claude-opus-5-5').model.maxOutputTokens).toBe(128000);
    expect(resolveFor('z.ai', 'claude-opus-5-5').model.maxOutputTokens).toBeUndefined();
  });

  it('gives the same object for the same pair, and frozen', () => {
    const first = resolveFor('openai', 'gpt-6-sol');
    expect(resolveFor('openai', 'gpt-6-sol')).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.model)).toBe(true);
    expect(() => { (first.model.supports as { temperature: boolean }).temperature = true; }).toThrow();
  });

  it('an unknown provider resolves against an empty generic one: no cap, no floor, no rule, known false', () => {
    for (const id of ['nope', '', 'constructor', '__proto__']) {
      const r = resolveFor(id, 'claude-opus-5-5');
      expect(r.known, id).toBe(false);
      expect(r.provider.protocols).toEqual([]);
      expect(r.provider.quirks).toEqual({});
      expect(r.model.outputFloor).toBeUndefined();
      expect(r.model.reasoning).toBeUndefined();
      expect(r.model.supports.temperature).toBe(true);
      expect(r.model.contextWindow).toBe(128000);
    }
    expect(resolveFor('z.ai', 'glm-5.3').known).toBe(true);
  });

  it('never throws, whatever it is given', () => {
    for (const p of [undefined, null, 7, {}, 'z.ai']) for (const m of [undefined, null, 7, {}, '', 'x']) {
      expect(() => resolveFor(p as unknown as string, m as unknown as string)).not.toThrow();
    }
  });

  it('is bounded: ids from a user or an API do not grow it without limit, and the oldest unused one goes first', () => {
    for (let i = 0; i < MAX_RESOLUTIONS_PER_PROVIDER * 4; i++) resolveFor('openrouter', `vendor/model-${i}`);
    expect(registryStats().resolutions).toBeLessThanOrEqual(MAX_RESOLUTIONS_PER_PROVIDER);
    const keep = resolveFor('openrouter', 'vendor/keep');
    for (let i = 0; i < MAX_RESOLUTIONS_PER_PROVIDER * 2; i++) {
      resolveFor('openrouter', `vendor/fill-${i}`);
      resolveFor('openrouter', 'vendor/keep'); // used again and again: it stays, however many others come and go
    }
    expect(resolveFor('openrouter', 'vendor/keep')).toBe(keep);
    for (let i = 0; i < MAX_RESOLUTIONS_PER_PROVIDER; i++) resolveFor('openrouter', `vendor/evict-${i}`);
    expect(resolveFor('openrouter', 'vendor/keep')).not.toBe(keep); // dropped once it was the oldest
  });

  it('is bounded in providers too: many unknown ids share one cache', () => {
    for (let i = 0; i < MAX_CACHED_PROVIDERS * 3; i++) resolveFor(`ghost-${i}`, 'm');
    expect(registryStats().providers).toBeLessThanOrEqual(MAX_CACHED_PROVIDERS);
    expect(registryStats().resolutions).toBeLessThanOrEqual(MAX_CACHED_PROVIDERS * MAX_RESOLUTIONS_PER_PROVIDER);
  });
});

describe('the provider source is the only seam', () => {
  const synthetic: ProviderSource = {
    get: (id) => (id === 'z.ai'
      ? { ...providerFor('z.ai')!, quirks: { maxOutputTokens: 4242 }, id: 'z.ai' }
      : null),
  };

  it('setProviderSource replaces where providers come from and drops what was cached', () => {
    const before = resolveFor('z.ai', 'glm-5.3');
    expect(before.provider.quirks.maxOutputTokens).toBe(131072);
    setProviderSource(synthetic);
    const after = resolveFor('z.ai', 'glm-5.3');
    expect(after.provider.quirks.maxOutputTokens).toBe(4242);
    expect(providerFor('anthropic')).toBeNull();
    resetProviderSource();
    expect(resolveFor('z.ai', 'glm-5.3').provider.quirks.maxOutputTokens).toBe(131072);
    expect(providerFor('anthropic')).not.toBeNull();
  });

  it('a source that throws or lies is an unknown provider, not an exception', () => {
    setProviderSource({ get: () => { throw new Error('boom'); } });
    expect(providerFor('z.ai')).toBeNull();
    expect(resolveFor('z.ai', 'glm-5.3').known).toBe(false);
  });

  it('the built-in source does not answer to a template under another id', () => {
    expect(BUILT_IN_SOURCE.get('z.ai')!.id).toBe('z.ai');
    expect(BUILT_IN_SOURCE.get('toString')).toBeNull();
  });
});

describe('protocolIdOf', () => {
  it('maps the names the callers use to the names of the schema', () => {
    expect(protocolIdOf('openai')).toBe('openai-chat');
    expect(protocolIdOf('anthropic')).toBe('anthropic');
    expect(protocolIdOf('responses')).toBe('openai-responses');
  });
});

describe('outputLimitFor (SCHEMA 13, 21 #7 and #2)', () => {
  const limit = (provider: string, model: string, over: Partial<Parameters<typeof outputLimitFor>[1]> = {}) =>
    outputLimitFor(resolveFor(provider, model), { requested: 4096, protocol: 'openai-chat', tier: 'auto', ...over });

  it('is the requested value when nothing raises or caps it', () => {
    expect(limit('deepseek', 'deepseek-flash')).toBe(4096);
    expect(limit('nope', 'x')).toBe(4096);
  });

  it('raises it to the floor of the model, and to the Max floor only when the USER chose max', () => {
    expect(limit('anthropic', 'claude-opus-5-5', { protocol: 'anthropic' })).toBe(32768);
    expect(limit('anthropic', 'claude-opus-5-5', { protocol: 'anthropic', tier: 'max' })).toBe(128000);
    expect(limit('anthropic', 'claude-opus-5-5', { protocol: 'anthropic', tier: 'high' })).toBe(32768);
  });

  it('takes the client minimums into account (the agent budget 16384) and ignores a number that is not positive', () => {
    expect(limit('deepseek', 'deepseek-flash', { clientMinimums: [16384] })).toBe(16384);
    expect(limit('deepseek', 'deepseek-flash', { requested: 99999, clientMinimums: [16384] })).toBe(99999);
    expect(limit('deepseek', 'deepseek-flash', { requested: Number.NaN, clientMinimums: [16384] })).toBe(16384);
  });

  it('reads a numeric STRING as the number it spells, as 3.14.0 did through Math.max (review 3.3a, C-1)', () => {
    // a hand-edited config.json or profile can hold "65536"; the agent minimum must not be all that survives
    expect(limit('z.ai', 'glm-5.3', { requested: '65536' as unknown as number, clientMinimums: [16384] })).toBe(65536);
    expect(limit('deepseek', 'deepseek-flash', { requested: '4096' as unknown as number })).toBe(4096);
    expect(limit('deepseek', 'deepseek-flash', { requested: '32768' as unknown as number, clientMinimums: [16384] })).toBe(32768);
    // not a number at all: nothing raises it above the minimums
    expect(limit('deepseek', 'deepseek-flash', { requested: 'lots' as unknown as number, clientMinimums: [16384] })).toBe(16384);
    expect(limit('deepseek', 'deepseek-flash', { requested: undefined as unknown as number, clientMinimums: [16384] })).toBe(16384);
  });

  it('raises a Responses request to 32768, 65536 for max, and not a Chat Completions one', () => {
    expect(limit('openai', 'gpt-6-sol', { protocol: 'openai-responses', requested: 1000 })).toBe(32768);
    expect(limit('openai', 'gpt-6-sol', { protocol: 'openai-responses', requested: 1000, tier: 'max' })).toBe(65536);
    expect(limit('openai', 'gpt-6-sol', { protocol: 'openai-chat', requested: 1000 })).toBe(1000);
  });

  it('applies the provider cap to every request (#7) and the model cap (#2), whichever is smaller', () => {
    expect(limit('z.ai', 'glm-5.3', { requested: 200000 })).toBe(131072);
    expect(limit('deepseek', 'deepseek-flash', { requested: 500000 })).toBe(384000);
    expect(limit('anthropic', 'claude-opus-5-5', { protocol: 'anthropic', requested: 200000 })).toBe(128000);
    expect(limit('anthropic', 'claude-sonnet-5-5', { protocol: 'anthropic', requested: 200000 })).toBe(128000);
    expect(limit('anthropic', 'claude-haiku-5-5', { protocol: 'anthropic', requested: 200000 })).toBe(128000);
    expect(limit('anthropic', 'claude-sonnet-4-6', { protocol: 'anthropic', requested: 200000 })).toBe(200000);
    expect(limit('kimi', 'kimi-for-coding', { requested: 200000, clientMinimums: [16384] })).toBe(32768);
  });
});

// ---------------------------------------------------------------- what the CLI knows about a model (step 3.3b)

/** A provider with the given model entries, for tests that need a source the templates do not give. */
function injected(id: string, list: object[], flatFee = false): ProviderSource {
  const provider = {
    id, name: id, kind: 'generic', envKey: [], flatFee, protocols: [], quirks: {}, families: [], request: {}, models: { list, endpoint: null },
  } as unknown as ProviderConfig;
  return { get: (wanted) => (wanted === id ? provider : null) };
}

describe('contextWindowFor: the window is a fact of the (provider, model) pair', () => {
  it('reads the window of the entry under the provider that lists it', () => {
    expect(contextWindowFor('anthropic', 'claude-opus-5-5')).toBe(1_000_000);
    expect(contextWindowFor('openai', 'gpt-6-sol')).toBe(1_050_000);
    expect(contextWindowFor('z.ai', 'glm-5.3')).toBe(1_000_000);
    expect(contextWindowFor('kimi-api', 'kimi-k3')).toBe(1_048_576);
  });

  it('is the default 128,000 for an id the provider does not list, though another provider sells it (SCHEMA 21 #1)', () => {
    expect(contextWindowFor('z.ai', 'claude-opus-5-5')).toBe(128_000);
    expect(contextWindowFor('ollama', 'claude-opus-5-5')).toBe(128_000);
    expect(contextWindowFor('anthropic', 'zzz-no-such-model')).toBe(128_000);
    expect(contextWindowFor('no-such-provider', 'claude-opus-5-5')).toBe(128_000);
  });

  it('reaches an entry through its canonical form (context is not a raw-only field), but not a dated id', () => {
    expect(contextWindowFor('anthropic', 'CLAUDE-OPUS-5-5')).toBe(1_000_000);
    expect(contextWindowFor('openrouter', 'anthropic/claude-opus-5.5')).toBe(1_000_000);
    expect(contextWindowFor('anthropic', 'claude-opus-5-5-20261001')).toBe(128_000);
  });

  it('answers a number for names of Object.prototype members and for odd input, and never throws', () => {
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '', 'a'.repeat(4000)]) {
      expect(contextWindowFor('anthropic', id), id).toBe(128_000);
      expect(contextWindowFor(id, 'claude-opus-5-5'), id).toBe(128_000);
    }
    expect(() => contextWindowFor(undefined as unknown as string, null as unknown as string)).not.toThrow();
  });

  it('follows the source: an injected window is read, and a family window applies to every id it matches', () => {
    setProviderSource(injected('x', [{ id: 'big', contextWindow: 2_000_000 }]));
    expect(contextWindowFor('x', 'big')).toBe(2_000_000);
    expect(contextWindowFor('x', 'other')).toBe(128_000);
  });
});

describe('isFlatFee', () => {
  it('is true for the nine providers that bill a plan or nothing, false for the others', () => {
    const flat = LEGACY_PROVIDER_IDS.filter((id) => isFlatFee(id));
    expect(flat.sort()).toEqual(['kimi', 'minimax', 'minimax-cn', 'modelscope', 'qwen', 'qwen-cn', 'qwen-token-plan', 'z.ai', 'z.ai-cn']);
    expect(isFlatFee('anthropic')).toBe(false);
    expect(isFlatFee('ollama')).toBe(false);
  });

  it('is false for a provider the source does not know, and for names of Object.prototype members', () => {
    for (const id of ['no-such-provider', '', 'constructor', '__proto__', 'toString', 'Z.AI']) expect(isFlatFee(id), id).toBe(false);
    expect(() => isFlatFee(undefined as unknown as string)).not.toThrow();
  });

  it('follows the flatFee field of the source\'s provider', () => {
    setProviderSource(injected('plan', [], true));
    expect(isFlatFee('plan')).toBe(true);
    setProviderSource(injected('plan', [], false));
    expect(isFlatFee('plan')).toBe(false);
  });
});

describe('replacementFor: the retired id and what replaced it, on this provider, in one step', () => {
  it('replaces the retired ids of the old map and nothing else', () => {
    expect(replacementFor('z.ai', 'glm-5.2')).toBe('glm-5.3');
    expect(replacementFor('z.ai', 'glm-5-turbo')).toBe('glm-5.3-flash');
    expect(replacementFor('openai', 'gpt-5.5')).toBe('gpt-5.6-sol');
    expect(replacementFor('google', 'gemini-3.7-flash')).toBe('gemini-3.8-flash');
    expect(replacementFor('modelscope', 'Qwen/Qwen3-Coder-480B-A35B-Instruct')).toBe('Qwen/Qwen3.5-397B-A17B');
    expect(replacementFor('z.ai', 'glm-5.3')).toBeUndefined();
    expect(replacementFor('anthropic', 'claude-opus-5-5')).toBeUndefined();
  });

  it('is decided on this provider: the same id under another provider is not replaced', () => {
    expect(replacementFor('z.ai', 'glm-5.2')).toBe('glm-5.3');
    expect(replacementFor('z.ai-api', 'glm-5.2')).toBeUndefined(); // pay-per-use still sells 5.2
    expect(replacementFor('anthropic', 'glm-5.2')).toBeUndefined();
    expect(replacementFor('no-such-provider', 'glm-5.2')).toBeUndefined();
  });

  it('is decided by the RAW id: a canonical spelling, a prefix or a date does not match (SCHEMA 9.2, 21 #9)', () => {
    for (const id of ['GLM-5.2', 'z-ai/glm-5.2', 'glm-5-2', 'glm-5.2-20261001', ' glm-5.2']) expect(replacementFor('z.ai', id), id).toBeUndefined();
  });

  it('follows ONE step, never the chain: a -> b -> c replaces a by b and b by c', () => {
    setProviderSource(injected('x', [
      { id: 'a', hidden: true, replacedBy: 'b' },
      { id: 'b', hidden: true, replacedBy: 'c' },
      { id: 'c' },
    ]));
    expect(replacementFor('x', 'a')).toBe('b');
    expect(replacementFor('x', 'b')).toBe('c');
    expect(replacementFor('x', 'c')).toBeUndefined();
  });

  it('is undefined, not a function, for names of Object.prototype members as model or provider (SCHEMA 21 #15)', () => {
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'name', 'length', '']) {
      expect(replacementFor('z.ai', id), id).toBeUndefined();
      expect(replacementFor(id, 'name'), id).toBeUndefined();
    }
    expect(() => replacementFor(undefined as unknown as string, undefined as unknown as string)).not.toThrow();
  });
});
