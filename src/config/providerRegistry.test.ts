/**
 * The provider registry (step 3.3a, A1): the built-in templates behind one interface, parsed lazily with the same
 * `parse` as a user's file, resolutions cached in bounded maps, nothing thrown, nothing shared by accident.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILT_IN_SOURCE, contextWindowFor, DEFAULT_PROVIDER_ID, declaredProviders, defaultStoredProtocol, firstUsableProviderId, isFlatFee, listProviders, MAX_CACHED_PROVIDERS, MAX_RESOLUTIONS_PER_PROVIDER, offeredStoredProtocols, outputLimitFor, protocolIdOf, providerFor, providerIds, providerInfo, providerKind, registryStats, replacementFor, resetProviderSource, resolveFor, setBuiltInProvidersForTests, setProviderSource, storedProtocolId } from './providerRegistry';
import { DECLARATION_ORDER, DISPLAY_ORDER } from '../providers/__fixtures__/legacySource';
import type { ProviderSource } from './providerRegistry';
import { LEGACY_PROVIDER_IDS } from '../providers/__fixtures__/legacyTemplates/generate';
import { getProviderList, legacyCatalogueForGolden } from '../providers/__fixtures__/legacyCatalogue';
import { parse, resolveModel } from '../providers';
import type { ProviderConfig } from '../providers';

const dir = fileURLToPath(new URL('../providers/__fixtures__/legacyTemplates/', import.meta.url));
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


// ---------------------------------------------------------------- what a provider IS (step 3.3c)

/** The seed: the 3.14.0 catalogue, deep-copied, read as the independent witness of every derived value. */
const SEED = legacyCatalogueForGolden();

describe('the orders of the built-in providers are literals that equal the seed (G1)', () => {
  it('DECLARATION_ORDER is Object.keys(PROVIDERS) of 3.14.0, in that order', () => {
    expect([...DECLARATION_ORDER]).toEqual(Object.keys(SEED.providers));
  });

  it('DISPLAY_ORDER is the DISPLAY_ORDER of 3.14.0, in that order', () => {
    expect([...DISPLAY_ORDER]).toEqual(SEED.displayOrder);
  });

  it('both name each of the 24 bundled templates exactly once (a template added without the literals fails here)', () => {
    expect(new Set(DECLARATION_ORDER).size).toBe(24);
    expect([...DECLARATION_ORDER].sort()).toEqual([...LEGACY_PROVIDER_IDS].sort());
    expect([...DISPLAY_ORDER].sort()).toEqual([...LEGACY_PROVIDER_IDS].sort());
  });

  it('the two orders differ, as they did: the first declared is z.ai, the first displayed is anthropic', () => {
    expect(providerIds()[0]).toBe('z.ai');
    expect(listProviders()[0].id).toBe('anthropic');
    expect(declaredProviders()[0].id).toBe('z.ai');
  });

  it('providerIds() and declaredProviders() are the declaration order; listProviders() is the display order', () => {
    expect([...providerIds()]).toEqual(Object.keys(SEED.providers));
    expect(declaredProviders().map((p) => p.id)).toEqual(Object.keys(SEED.providers));
    expect(listProviders().map((p) => p.id)).toEqual(SEED.displayOrder);
  });
});

describe('providerInfo equals what the 3.14.0 catalogue says, for every provider (G2: the seed test)', () => {
  /** SCHEMA 21 #12: the placeholder model list of Ollama is gone. The one named exception to "models equal". */
  const NO_PLACEHOLDER = new Set(['ollama']);
  const withoutQuery = (url: string | undefined): string | undefined => url?.replace(/[?#].*$/, '');

  it.each(Object.keys(SEED.providers))('%s: name, description, hint, flags, default model, picker models, link', (id) => {
    const old = SEED.providers[id];
    const info = providerInfo(id)!;
    expect(info, id).not.toBeNull();
    expect(info.id).toBe(id);
    expect(info.name).toBe(old.name);
    expect(info.description).toBe(old.description);
    expect(info.hint).toBe(old.hint);
    expect(info.flatFee).toBe(old.flatFee === true);
    expect(info.noApiKey).toBe(old.noApiKey === true);
    expect(info.dynamicModels).toBe(old.dynamicModels === true);
    // 'custom' has an empty default model in 3.14.0 ('') and setProvider writes it into a store that refuses undefined
    expect(info.defaultModel).toBe(old.defaultModel);
    expect(typeof info.defaultModel).toBe('string');
    if (NO_PLACEHOLDER.has(id)) {
      expect(old.models.map((m) => m.id)).toEqual(['llama3.2']);
      expect(info.models).toEqual([]);
    } else {
      expect(info.models.map((m) => [m.id, m.name, m.description])).toEqual(old.models.map((m) => [m.id, m.name, m.description]));
    }
    // the link: equal, except for a referral or tracking query (G4, SCHEMA 20 Q11)
    expect(info.keyUrl).toBe(withoutQuery(old.subscribeUrl));
  });

  it('TEMPLATE ISSUE: none. Of the 24 links exactly two change, z.ai and minimax, by losing their query and nothing else', () => {
    const changed = Object.keys(SEED.providers).filter((id) => providerInfo(id)!.keyUrl !== SEED.providers[id].subscribeUrl);
    expect(changed).toEqual(['z.ai', 'minimax']);
    expect(SEED.providers['z.ai'].subscribeUrl).toBe('https://z.ai/subscribe?ic=NXYNXZOV14');
    expect(providerInfo('z.ai')!.keyUrl).toBe('https://z.ai/subscribe');
    expect(SEED.providers.minimax.subscribeUrl).toBe('https://platform.minimax.io/subscribe/coding-plan?code=2lWvoWUhrp&source=link');
    expect(providerInfo('minimax')!.keyUrl).toBe('https://platform.minimax.io/subscribe/coding-plan');
  });

  it('a provider with no link has no keyUrl key at all (anthropic, ollama, custom)', () => {
    for (const id of ['anthropic', 'ollama', 'custom']) expect('keyUrl' in providerInfo(id)!, id).toBe(false);
  });

  it('listProviders() is the old getProviderList(): ids, names, descriptions, key flag, in the same order', () => {
    const old = getProviderList();
    const now = listProviders();
    expect(now.map((p) => p.id)).toEqual(old.map((p) => p.id));
    expect(now.map((p) => p.name)).toEqual(old.map((p) => p.name));
    expect(now.map((p) => p.description)).toEqual(old.map((p) => p.description));
    expect(now.map((p) => p.noApiKey)).toEqual(old.map((p) => p.noApiKey === true));
    expect(now.map((p) => p.keyUrl)).toEqual(old.map((p) => withoutQuery(p.subscribeUrl)));
  });

  it('the picker models of every provider are the visible ones: never hidden, retired or orphan entries', () => {
    for (const id of Object.keys(SEED.providers)) {
      const visible = providerFor(id)!.models.list.filter((e) => !e.hidden && !e.replacedBy).map((e) => e.id);
      expect(providerInfo(id)!.models.map((m) => m.id), id).toEqual(visible);
    }
    // glm-5.2 is retired on z.ai, modelscope's Coder is replaced, openrouter carries 60+ hidden rows
    expect(providerInfo('z.ai')!.models.map((m) => m.id)).toEqual(['glm-5.3', 'glm-5.3-flash']);
    expect(providerInfo('openrouter')!.models.length).toBeLessThan(providerFor('openrouter')!.models.list.length);
  });
});

describe('providerInfo: unknown providers', () => {
  it('is null for an unknown id, a degenerate one and a name of Object.prototype (3.14.0 found a function or an object, SCHEMA 21 #15)', () => {
    for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'z.ai ', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(providerInfo(id), JSON.stringify(id)).toBeNull();
    }
    expect(providerInfo(undefined as unknown as string)).toBeNull();
    expect(providerInfo(null as unknown as string)).toBeNull();
  });

  it('is the same frozen object on every call, and nobody can change what another caller reads', () => {
    const a = providerInfo('anthropic')!;
    expect(providerInfo('anthropic')).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.models)).toBe(true);
    expect(Object.isFrozen(a.models[0])).toBe(true);
    expect(Object.isFrozen(listProviders())).toBe(false); // a fresh array each time is fine; its entries are the frozen ones
    expect(listProviders()[0]).toBe(a);
  });
});

// ---- providers the templates do not have: every rule is proven on an id that is NOT the literal the old code compared

/** A provider with a protocol entry (or none), for the rules of the identity view. */
function shaped(id: string, extra: Record<string, unknown> = {}, protocols: object[] = [{ protocol: 'openai-chat', baseUrl: 'https://x.example.test/v1' }]): ProviderConfig {
  return { id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols, quirks: {}, families: [], request: {}, models: { list: [], endpoint: null }, ...extra } as unknown as ProviderConfig;
}
function sourceOf(list: ProviderConfig[], order?: { ids?: () => readonly string[]; displayOrder?: () => readonly string[] }): ProviderSource {
  const byId = new Map(list.map((p) => [p.id, p]));
  return { get: (id) => byId.get(id) ?? null, ids: order?.ids ?? (() => list.map((p) => p.id)), ...(order?.displayOrder ? { displayOrder: order.displayOrder } : {}) };
}

describe('providerInfo: the rules, on injected providers', () => {
  it('noApiKey comes from the auth of the protocol the CLI starts on: none and bearer-optional need no key, bearer and x-api-key do', () => {
    setProviderSource(sourceOf([
      shaped('keyless-x', {}, [{ protocol: 'openai-chat', baseUrl: 'https://a.example.test/v1', auth: 'none' }]),
      shaped('optional-x', {}, [{ protocol: 'openai-chat', baseUrl: 'https://b.example.test/v1', auth: 'bearer-optional' }]),
      shaped('bearer-x', {}, [{ protocol: 'openai-chat', baseUrl: 'https://c.example.test/v1', auth: 'bearer' }]),
      shaped('default-x', {}, [{ protocol: 'openai-chat', baseUrl: 'https://d.example.test/v1' }]),
      shaped('xkey-x', {}, [{ protocol: 'anthropic', baseUrl: 'https://e.example.test', auth: 'x-api-key' }]),
      shaped('noproto-x', {}, []),
    ]));
    expect(providerInfo('keyless-x')!.noApiKey).toBe(true);
    expect(providerInfo('optional-x')!.noApiKey).toBe(true);
    expect(providerInfo('bearer-x')!.noApiKey).toBe(false);
    expect(providerInfo('default-x')!.noApiKey).toBe(false);
    expect(providerInfo('xkey-x')!.noApiKey).toBe(false);
    expect(providerInfo('noproto-x')!.noApiKey).toBe(false);
  });

  it('the auth that counts is the one of the FIRST protocol the CLI would start on, not any entry', () => {
    setProviderSource(sourceOf([
      shaped('first-keyless', {}, [
        { protocol: 'openai-chat', baseUrl: 'https://a.example.test/v1', auth: 'none' },
        { protocol: 'anthropic', baseUrl: 'https://a.example.test', auth: 'x-api-key' },
      ]),
      shaped('second-keyless', {}, [
        { protocol: 'openai-chat', baseUrl: 'https://b.example.test/v1', auth: 'bearer' },
        { protocol: 'anthropic', baseUrl: 'https://b.example.test', auth: 'none' },
      ]),
    ]));
    expect(providerInfo('first-keyless')!.noApiKey).toBe(true);
    expect(providerInfo('second-keyless')!.noApiKey).toBe(false);
  });

  it('a provider of kind ollama needs no key by default even under another id (the auth default of the kind, SCHEMA 3)', () => {
    setProviderSource(sourceOf([shaped('local-x', { kind: 'ollama' })]));
    expect(providerInfo('local-x')!.noApiKey).toBe(true);
    expect(providerInfo('local-x')!.kind).toBe('ollama');
  });

  it('dynamicModels is whether models.endpoint is set, whatever the provider is called', () => {
    setProviderSource(sourceOf([
      shaped('live-x', { models: { list: [], endpoint: '/models' } }),
      shaped('static-x', { models: { list: [{ id: 'm' }], endpoint: null } }),
    ]));
    expect(providerInfo('live-x')!.dynamicModels).toBe(true);
    expect(providerInfo('static-x')!.dynamicModels).toBe(false);
  });

  it('defaultModel is the field of the file, else the first VISIBLE entry, else the empty string', () => {
    setProviderSource(sourceOf([
      shaped('field-x', { defaultModel: 'second', models: { list: [{ id: 'first' }, { id: 'second' }], endpoint: null } }),
      shaped('first-x', { models: { list: [{ id: 'old', hidden: true }, { id: 'gone', replacedBy: 'new' }, { id: 'new' }, { id: 'other' }], endpoint: null } }),
      shaped('none-x', { models: { list: [], endpoint: '/models' } }),
    ]));
    expect(providerInfo('field-x')!.defaultModel).toBe('second'); // not the first of the list (3.14.0: "the default model is not always the first")
    expect(providerInfo('first-x')!.defaultModel).toBe('new');
    expect(providerInfo('none-x')!.defaultModel).toBe('');
  });

  it('models lists visible entries with name and description (id and empty text when the entry has none), in list order', () => {
    setProviderSource(sourceOf([shaped('m-x', { models: { list: [
      { id: 'a', name: 'Alpha', description: 'first' }, { id: 'b' }, { id: 'c', hidden: true, name: 'C' }, { id: 'd', replacedBy: 'a' }, { id: 'e', name: 'Echo' },
    ], endpoint: null } })]));
    expect(providerInfo('m-x')!.models).toEqual([
      { id: 'a', name: 'Alpha', description: 'first' }, { id: 'b', name: 'b', description: '' }, { id: 'e', name: 'Echo', description: '' },
    ]);
  });

  it('description is empty text when absent; hint and keyUrl are absent keys when the file has none', () => {
    setProviderSource(sourceOf([shaped('bare-x'), shaped('full-x', { description: 'D', hint: 'H', keyUrl: 'https://keys.example.test/new' })]));
    const bare = providerInfo('bare-x')!;
    expect(bare.description).toBe('');
    expect('hint' in bare).toBe(false);
    expect('keyUrl' in bare).toBe(false);
    expect(providerInfo('full-x')).toMatchObject({ description: 'D', hint: 'H', keyUrl: 'https://keys.example.test/new' });
  });

  it('flatFee is the flag of the file', () => {
    setProviderSource(sourceOf([shaped('plan-x', { flatFee: true }), shaped('pay-x', { flatFee: false })]));
    expect(providerInfo('plan-x')!.flatFee).toBe(true);
    expect(providerInfo('pay-x')!.flatFee).toBe(false);
  });
});

describe('the order of the providers of a source (G1)', () => {
  const a = shaped('a-x');
  const b = shaped('b-x');
  const c = shaped('c-x');

  it('the display order is displayOrder first, then what it leaves out in the order of the source; the declared order is ids()', () => {
    setProviderSource(sourceOf([a, b, c], { displayOrder: () => ['c-x', 'a-x'] }));
    expect([...providerIds()]).toEqual(['a-x', 'b-x', 'c-x']);
    expect(declaredProviders().map((p) => p.id)).toEqual(['a-x', 'b-x', 'c-x']);
    expect(listProviders().map((p) => p.id)).toEqual(['c-x', 'a-x', 'b-x']);
  });

  it('without displayOrder the pickers list in the order of the source (a providers.json has one order)', () => {
    setProviderSource(sourceOf([c, a, b]));
    expect(listProviders().map((p) => p.id)).toEqual(['c-x', 'a-x', 'b-x']);
    expect(providerIds()[0]).toBe('c-x');
  });

  it('the first declared provider is the fallback and is not the first displayed one when the orders differ', () => {
    setProviderSource(sourceOf([a, b, c], { displayOrder: () => ['b-x'] }));
    expect(providerIds()[0]).toBe('a-x');
    expect(listProviders()[0].id).toBe('b-x');
  });

  it('skips ids the source does not answer, drops duplicates, ignores what is not text, and never throws', () => {
    setProviderSource(sourceOf([a, b], {
      ids: () => ['a-x', 'ghost', 'a-x', 7 as unknown as string, 'b-x'],
      displayOrder: () => ['ghost', 'b-x', 'b-x', 'a-x', null as unknown as string],
    }));
    expect([...providerIds()]).toEqual(['a-x', 'b-x']);
    expect(listProviders().map((p) => p.id)).toEqual(['b-x', 'a-x']);
    setProviderSource({ get: () => null, ids: () => { throw new Error('boom'); }, displayOrder: () => { throw new Error('boom'); } });
    expect([...providerIds()]).toEqual([]);
    expect([...listProviders()]).toEqual([]);
    setProviderSource({ get: (id) => (id === 'a-x' ? a : null), ids: () => ['a-x'], displayOrder: () => { throw new Error('boom'); } });
    expect(listProviders().map((p) => p.id)).toEqual(['a-x']);
  });

  it('an id that displayOrder names and ids() does not offer is not listed (a display order cannot add a provider), 3.3c review R15', () => {
    setProviderSource({ get: (id) => (id === 'a-x' ? a : id === 'b-x' ? b : null), ids: () => ['a-x'], displayOrder: () => ['b-x', 'a-x'] });
    expect(listProviders().map((p) => p.id)).toEqual(['a-x']);
  });

  it('a config that names another id than the one asked for is not that provider: an alias neither answers nor lists (3.3c review R3c-2)', () => {
    setProviderSource({ get: (id) => (id === 'alias-x' ? a : null), ids: () => ['alias-x'] });
    expect(providerFor('alias-x')).toBeNull();
    expect(providerInfo('alias-x')).toBeNull();
    expect([...listProviders()]).toEqual([]);
    expect(resolveFor('alias-x', 'm').known).toBe(false);
  });

  it('the built-in source is enumerable and every id it offers answers get() with a config of that id (what the 3.5 loader must also be)', () => {
    const ids = BUILT_IN_SOURCE.ids();
    expect(ids).toBe(DECLARATION_ORDER);
    expect(ids).toHaveLength(24);
    for (const id of ids) expect(BUILT_IN_SOURCE.get(id)?.id, id).toBe(id);
  });

  it('a source that cannot enumerate lists nothing, and still answers providerInfo by id', () => {
    setProviderSource({ get: (id) => (id === 'a-x' ? a : null) });
    expect([...providerIds()]).toEqual([]);
    expect([...listProviders()]).toEqual([]);
    expect([...declaredProviders()]).toEqual([]);
    expect(providerInfo('a-x')!.name).toBe('Name of a-x');
  });

  it('resetProviderSource brings the built-in lists back', () => {
    setProviderSource(sourceOf([a]));
    expect(listProviders()).toHaveLength(1);
    resetProviderSource();
    expect(listProviders()).toHaveLength(24);
    expect(BUILT_IN_SOURCE.ids()).toBe(DECLARATION_ORDER);
    expect(BUILT_IN_SOURCE.displayOrder!()).toBe(DISPLAY_ORDER);
  });
});


// ─── the stored protocol (step 3.3d, H3 and H9) ───────────────────────────────

describe('storedProtocolId: the 3.x name of the stored protocol, STRICT (H3, review 3.3a N-2)', () => {
  it('maps the two stored names to their entries', () => {
    expect(storedProtocolId('openai')).toBe('openai-chat');
    expect(storedProtocolId('anthropic')).toBe('anthropic');
  });
  it('everything else is no protocol: protocolIdOf would have said openai-chat for it', () => {
    for (const value of [undefined, null, '', 'garbage', 'openai-chat', 'openai-responses', 'responses', 'gemini', 'OPENAI', ' openai', 'openai ', 'constructor', '__proto__', 'toString', 0, 5, true, {}, [], ['openai']]) {
      expect(storedProtocolId(value), String(value)).toBeNull();
    }
    // the trap: the lenient mapping accepts the same values
    expect(protocolIdOf('garbage' as unknown as 'openai')).toBe('openai-chat');
    expect(protocolIdOf('responses')).toBe('openai-responses');
  });
});

describe('offeredStoredProtocols and defaultStoredProtocol against the seed (H9)', () => {
  const cat = legacyCatalogueForGolden();
  it.each(LEGACY_PROVIDER_IDS)('%s: the same protocols and the same one to start on as the 3.x entry', (id) => {
    const old = cat.providers[id];
    expect([...offeredStoredProtocols(id)].sort()).toEqual(Object.keys(old.protocols).sort());
    expect(defaultStoredProtocol(id)).toBe(old.defaultProtocol);
    // the start protocol is the first the CLI offers
    expect(offeredStoredProtocols(id)[0]).toBe(old.defaultProtocol);
  });
  it('the order is the order of the FILE: MiniMax lists anthropic first (the first entry is what the CLI starts on), while the 3.x keys said openai first', () => {
    expect(offeredStoredProtocols('minimax')).toEqual(['anthropic', 'openai']);
    expect(offeredStoredProtocols('minimax-cn')).toEqual(['anthropic', 'openai']);
    expect(Object.keys(cat.providers.minimax.protocols)).toEqual(['openai', 'anthropic']);
    expect(defaultStoredProtocol('minimax')).toBe('anthropic');
    expect(offeredStoredProtocols('z.ai')).toEqual(['openai', 'anthropic']);
    expect(offeredStoredProtocols('deepseek')).toEqual(['openai', 'anthropic']);
    expect(offeredStoredProtocols('anthropic')).toEqual(['anthropic']);
  });
  it('openai-responses is not a stored protocol and is never offered; neither is gemini (the CLI does not implement it)', () => {
    expect(offeredStoredProtocols('openai')).toEqual(['openai']);
    expect(offeredStoredProtocols('google')).toEqual(['openai']);
    for (const id of LEGACY_PROVIDER_IDS) for (const name of offeredStoredProtocols(id)) expect(['openai', 'anthropic']).toContain(name);
  });
  it('an unknown provider and the names of Object.prototype members offer nothing and start on nothing (H10)', () => {
    for (const id of ['nope', '', ' ', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(offeredStoredProtocols(id), id).toEqual([]);
      expect(defaultStoredProtocol(id), id).toBeUndefined();
    }
    expect(() => offeredStoredProtocols(undefined as unknown as string)).not.toThrow();
  });
  it('a provider of a source follows ITS entries: a duplicate counts once, Responses-only and Gemini-only offer nothing, the first entry is the start', () => {
    const base = providerFor('z.ai')!;
    const chat = base.protocols.find((p) => p.protocol === 'openai-chat')!;
    const claude = base.protocols.find((p) => p.protocol === 'anthropic')!;
    const make = (id: string, protocols: ProviderConfig['protocols']): ProviderSource => ({ ids: () => [id], get: (asked) => (asked === id ? ({ ...base, id, protocols } as ProviderConfig) : null) });
    setProviderSource(make('dup', [chat, { ...chat, baseUrl: 'https://other.example.test/v1' }, claude]));
    expect(offeredStoredProtocols('dup')).toEqual(['openai', 'anthropic']);
    setProviderSource(make('claude-first', [claude, chat]));
    expect(offeredStoredProtocols('claude-first')).toEqual(['anthropic', 'openai']);
    expect(defaultStoredProtocol('claude-first')).toBe('anthropic');
    setProviderSource(make('resp-only', [{ ...chat, protocol: 'openai-responses' }]));
    expect(offeredStoredProtocols('resp-only')).toEqual([]);
    expect(defaultStoredProtocol('resp-only')).toBeUndefined();
    setProviderSource(make('gem-only', [{ ...chat, protocol: 'gemini' }]));
    expect(offeredStoredProtocols('gem-only')).toEqual([]);
    setProviderSource(make('resp-then-chat', [{ ...chat, protocol: 'openai-responses' }, chat]));
    expect(offeredStoredProtocols('resp-then-chat')).toEqual(['openai']);
  });
});

describe('providerKind (step 3.3f K1, K12): the kind of a provider from the registry, by id', () => {
  it('the three built-in kinds are read from the entry, the other 21 are generic', () => {
    const kinds = Object.fromEntries(LEGACY_PROVIDER_IDS.map((id) => [id, providerKind(id)]));
    expect(kinds.openrouter).toBe('openrouter');
    expect(kinds.ollama).toBe('ollama');
    expect(kinds.google).toBe('google');
    expect(LEGACY_PROVIDER_IDS.filter((id) => kinds[id] !== 'generic').sort()).toEqual(['google', 'ollama', 'openrouter']);
    for (const id of LEGACY_PROVIDER_IDS) expect(providerKind(id), id).toBe(providerFor(id)!.kind);
  });

  it('an unknown provider, an empty id and the members of Object.prototype are generic: never undefined, never an exception', () => {
    for (const id of ['', ' ', 'nope', 'Z.AI', 'OpenRouter', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'a'.repeat(5000)]) {
      expect(() => providerKind(id), id).not.toThrow();
      expect(providerKind(id), id).toBe('generic');
    }
    // not a string at all (a stale setting): the same answer
    for (const odd of [undefined, null, 5, {}, []]) expect(providerKind(odd as never)).toBe('generic');
  });

  it('follows the source: an injected provider has the kind of ITS entry whatever its id, and a name that is not the entry has none', () => {
    const template = BUILT_IN_SOURCE.get('openai')!;
    const entry = (id: string, kind: string) => ({ ...template, id, kind }) as never;
    setProviderSource({
      ids: () => ['my-router', 'openrouter', 'ollama'],
      get: (id) => (id === 'my-router' ? entry(id, 'openrouter') : id === 'openrouter' ? entry(id, 'generic') : id === 'ollama' ? entry(id, 'ollama') : null),
    });
    expect(providerKind('my-router')).toBe('openrouter');
    expect(providerKind('openrouter')).toBe('generic');
    expect(providerKind('ollama')).toBe('ollama');
    expect(providerKind('google')).toBe('generic');
  });

  it('a source that throws, or answers another id, gives generic (the same safety as providerFor)', () => {
    setProviderSource({ get: (id) => { if (id === 'boom') throw new Error('x'); return id === 'alias' ? ({ ...BUILT_IN_SOURCE.get('ollama')!, id: 'ollama' } as never) : null; } });
    expect(providerKind('boom')).toBe('generic');
    expect(providerKind('alias')).toBe('generic');
  });
});

describe('firstUsableProviderId: the first usable provider of the source', () => {
  afterEach(() => resetProviderSource());
  const textOf = (id: string, protocols: unknown[]): string => JSON.stringify({ schemaVersion: 1, providers: [{ id, name: id, protocols }] });
  const usable = [{ protocol: 'openai-chat', baseUrl: 'https://u.example/v1' }];
  const responsesOnly = [{ protocol: 'openai-responses', baseUrl: 'https://r.example/v1' }];
  const sourceOf = (order: Array<[string, unknown[]]>): ProviderSource => {
    const configs = new Map(order.map(([id, protocols]) => [id, parse(textOf(id, protocols), { client: 'cli' }).providers[0].config as ProviderConfig]));
    return { ids: () => order.map(([id]) => id), get: (id) => configs.get(id) ?? null };
  };

  it('Codeep 4 has no default provider: the first usable one of the file, whatever its id', () => {
    expect(DEFAULT_PROVIDER_ID).toBe('');
    setProviderSource(sourceOf([['anthropic', usable], ['openai', usable], ['z.ai', usable]]));
    expect(firstUsableProviderId()).toBe('anthropic');
  });

  it('else the first usable one in the order of the source: z.ai absent, or z.ai there but unusable (Responses only)', () => {
    setProviderSource(sourceOf([['acme', responsesOnly], ['beta', usable], ['gamma', usable]]));
    expect(firstUsableProviderId()).toBe('beta');
    setProviderSource(sourceOf([['acme', usable], ['z.ai', responsesOnly], ['beta', usable]]));
    expect(firstUsableProviderId()).toBe('acme');
    setProviderSource(sourceOf([['z.ai', responsesOnly]]));
    expect(firstUsableProviderId()).toBeUndefined();
  });
});

describe('Codeep 4 ships no providers: the built-in source is empty', () => {
  afterEach(() => {
    setBuiltInProvidersForTests((globalThis as Record<string, unknown>).__codeepTestBuiltInProviders as Parameters<typeof setBuiltInProvidersForTests>[0]);
    resetProviderSource();
  });

  it('without a providers.json the registry knows no provider, no model and no default', () => {
    setBuiltInProvidersForTests(null);
    resetProviderSource();
    expect(BUILT_IN_SOURCE.ids()).toEqual([]);
    expect(providerIds()).toEqual([]);
    expect(listProviders()).toEqual([]);
    expect(firstUsableProviderId()).toBeUndefined();
    expect(DEFAULT_PROVIDER_ID).toBe('');
    for (const id of ['z.ai', 'openai', 'anthropic', 'ollama', 'custom', '']) {
      expect(providerFor(id), id).toBeNull();
      expect(providerInfo(id), id).toBeNull();
    }
  });

  it('the program itself never fills it: only the test setup does (the fixtures of 3.14.0)', async () => {
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(new URL('./providerRegistry.ts', import.meta.url), 'utf8');
    expect(text).not.toMatch(/^\s*(import|export)\b[^\n]*(__fixtures__|legacyTemplates)/m);
    expect(text).not.toMatch(/(require|import)\(\s*['"`][^'"`]*(__fixtures__|legacyTemplates)/);
  });
});
