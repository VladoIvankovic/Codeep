import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_SUPPORTS, isHiddenEntry, resolveModel } from './index';
import type { FamilyEntry, ModelEntry, ResolverProvider } from './index';

const provider = (list: ModelEntry[] = [], families: FamilyEntry[] = []): ResolverProvider => ({ models: { list }, families });

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('defaults (SCHEMA 10 table)', () => {
  it('a model nothing mentions resolves to exactly the defaults', () => {
    const m = resolveModel(provider(), 'whatever');
    expect(m).toEqual({
      requestedId: 'whatever',
      canonicalId: 'whatever',
      entryMatch: null,
      matchedFamilies: [],
      contextWindow: 128000,
      requestTimeoutMs: 0,
      supports: { tools: true, images: false, parallelToolCalls: true, temperature: true, toolsOnChat: true, responses: false },
    });
    expect(m.maxOutputTokens).toBeUndefined();
    expect(m.outputFloor).toBeUndefined();
    expect(m.reasoning).toBeUndefined();
    expect(m.price).toBeUndefined();
    expect(DEFAULT_CONTEXT_WINDOW).toBe(128000);
    expect(DEFAULT_SUPPORTS.images).toBe(false);
  });

  it('works for a provider with no models and no families at all', () => {
    expect(resolveModel({}, 'x').contextWindow).toBe(128000);
  });

  it('reports canonical id and requested id', () => {
    const m = resolveModel(provider(), 'OpenAI/GPT-6.1-Sol');
    expect(m.requestedId).toBe('OpenAI/GPT-6.1-Sol');
    expect(m.canonicalId).toBe('gpt-6-1-sol');
  });
});

describe('layers: defaults, families by specificity, entry (SCHEMA 10)', () => {
  const families: FamilyEntry[] = [
    { match: '*', contextWindow: 1000, supports: { images: true }, reasoning: { tiers: ['low', 'high'], default: 'low' } },
    { match: 'glm-*', contextWindow: 2000, reasoning: { maxSentAs: 'high' } },
    { match: 'glm-5-3', contextWindow: 3000, supports: { temperature: false } },
  ];

  it('a more specific family overrides a less specific one, field by field', () => {
    const m = resolveModel(provider([], families), 'glm-5-3');
    expect(m.matchedFamilies).toEqual([0, 1, 2]);
    expect(m.contextWindow).toBe(3000);
    expect(m.supports).toMatchObject({ images: true, temperature: false });
    expect(m.reasoning).toMatchObject({ tiers: ['low', 'high'], default: 'low', maxSentAs: 'high' });
  });

  it('the file order of the families does not matter when specificity differs', () => {
    const shuffled = [families[2]!, families[0]!, families[1]!];
    expect(resolveModel(provider([], shuffled), 'glm-5-3').contextWindow).toBe(3000);
  });

  it('the entry overrides every family', () => {
    const m = resolveModel(provider([{ id: 'glm-5.3', contextWindow: 9, supports: { images: false } }], families), 'glm-5.3');
    expect(m.contextWindow).toBe(9);
    expect(m.supports.images).toBe(false);
    expect(m.supports.temperature).toBe(false);
  });

  it('null in an entry unsets what a family gave, back to the default', () => {
    const list: ModelEntry[] = [
      { id: 'glm-5.3', contextWindow: null, reasoning: null, supports: { temperature: null, images: null } },
    ];
    const m = resolveModel(provider(list, families), 'glm-5.3');
    expect(m.contextWindow).toBe(128000);
    expect(m.reasoning).toBeUndefined();
    expect(m.supports.temperature).toBe(true);
    expect(m.supports.images).toBe(false);
  });

  // SCHEMA 10 (revision B): a null removes what a lower layer gave; a field with a default then reads as that default.
  it('7: null on a field that has a default reads as the default: contextWindow 128000, supports.tools true, requestTimeoutMs 0', () => {
    const family: FamilyEntry = { match: '*', contextWindow: 200000, requestTimeoutMs: 90000, supports: { tools: false, images: true, parallelToolCalls: false, temperature: false, toolsOnChat: false, responses: true } };
    const nulled: ModelEntry = { id: 'm', contextWindow: null, requestTimeoutMs: null, supports: { tools: null, images: null, parallelToolCalls: null, temperature: null, toolsOnChat: null, responses: null } };
    const m = resolveModel(provider([nulled], [family]), 'm');
    expect(m.contextWindow).toBe(128000);
    expect(m.requestTimeoutMs).toBe(0);
    expect(m.supports).toEqual({ tools: true, images: false, parallelToolCalls: true, temperature: true, toolsOnChat: true, responses: false });
    // the same on a family over a less specific family, and with no lower layer at all
    const over = resolveModel(provider([], [family, { match: 'm', contextWindow: null, supports: { tools: null } }]), 'm');
    expect(over.contextWindow).toBe(128000);
    expect(over.supports.tools).toBe(true);
    expect(over.supports.images).toBe(true); // only the nulled member is unset
    expect(over.requestTimeoutMs).toBe(90000);
    expect(resolveModel(provider([{ id: 'm', contextWindow: null, requestTimeoutMs: null, supports: { tools: null } }]), 'm')).toMatchObject({ contextWindow: 128000, requestTimeoutMs: 0, supports: { tools: true } });
  });

  it('null for one reasoning member unsets only that member', () => {
    const m = resolveModel(provider([{ id: 'glm-5.3', reasoning: { tiers: null } }], families), 'glm-5.3');
    expect(m.reasoning?.tiers).toEqual([]);
    expect(m.reasoning?.default).toBe('low');
  });

  it('with equal specificity the later family wins; with a different field order nothing changes', () => {
    const tied: FamilyEntry[] = [{ match: 'x', contextWindow: 1 }, { match: 'x', contextWindow: 2, maxOutputTokens: 7 }];
    const m = resolveModel(provider([], tied), 'x');
    expect(m.contextWindow).toBe(2);
    expect(m.maxOutputTokens).toBe(7);
    expect(resolveModel(provider([], [tied[1]!, tied[0]!]), 'x').contextWindow).toBe(1);
  });

  it('an exact pattern beats a glob with the same number of literal characters', () => {
    const f: FamilyEntry[] = [{ match: 'ab-cd', contextWindow: 1 }, { match: 'ab-c*', contextWindow: 2 }];
    // "ab-c*" has 4 literal characters, "ab-cd" has 5
    expect(resolveModel(provider([], f), 'ab-cd').contextWindow).toBe(1);
    const g: FamilyEntry[] = [{ match: 'ab-cd*', contextWindow: 2 }, { match: 'ab-cd', contextWindow: 1 }];
    // equal literal count 5; the exact one wins although it is later... and also when it is earlier
    expect(resolveModel(provider([], g), 'ab-cd').contextWindow).toBe(1);
    expect(resolveModel(provider([], [g[1]!, g[0]!]), 'ab-cd').contextWindow).toBe(1);
  });

  it('families apply to ids no entry lists (dated variants, dynamic ids)', () => {
    const f: FamilyEntry[] = [{ match: ['claude-opus-5-5', 'claude-opus-5-5-*'], outputFloor: { default: 32768, max: 65536 } }];
    const m = resolveModel(provider([{ id: 'claude-opus-5-5' }], f), 'anthropic/claude-opus-5.5-20261001');
    expect(m.entryMatch).toBeNull();
    expect(m.outputFloor).toEqual({ default: 32768, max: 65536 });
  });

  it('resolution is per provider: the same id under two providers is independent', () => {
    const a = provider([], [{ match: 'm', contextWindow: 1 }]);
    const b = provider([], [{ match: 'm', contextWindow: 2 }]);
    expect(resolveModel(a, 'm').contextWindow).toBe(1);
    expect(resolveModel(b, 'm').contextWindow).toBe(2);
  });
});

describe('identity fields (SCHEMA 10 step 4)', () => {
  it('come from the entry only, never from a family', () => {
    const f = [{ match: '*', name: 'F', description: 'D', hidden: true, replacedBy: 'r', aliases: ['q'], id: 'fam' }] as unknown as FamilyEntry[];
    const m = resolveModel(provider([], f), 'x');
    expect(m.name).toBeUndefined();
    expect(m.description).toBeUndefined();
    expect(m.hidden).toBeUndefined();
    expect(m.replacedBy).toBeUndefined();
    expect(m.aliases).toBeUndefined();
    expect(m.id).toBeUndefined();
  });

  // Review m16: SCHEMA 11 says the display name defaults to the id. An id with no entry has no name (show requestedId).
  it('`name` defaults to the entry id when the entry has none; an id with no entry has no name', () => {
    const list: ModelEntry[] = [{ id: 'plain' }, { id: 'named', name: 'Named' }];
    expect(resolveModel(provider(list), 'plain').name).toBe('plain');
    expect(resolveModel(provider(list), 'named').name).toBe('Named');
    expect(resolveModel(provider(list), 'unlisted').name).toBeUndefined();
    // the entry id, not the requested spelling, when the entry is found canonically or through an alias
    expect(resolveModel(provider([{ id: 'claude-opus-4-8', aliases: ['old-alias'] }]), 'Anthropic/claude-opus-4.8').name).toBe('claude-opus-4-8');
    expect(resolveModel(provider([{ id: 'claude-opus-4-8', aliases: ['old-alias'] }]), 'old-alias').name).toBe('claude-opus-4-8');
  });

  it('are taken from the entry, and `id` is the entry id, not the requested one', () => {
    const list: ModelEntry[] = [{ id: 'glm-5.3', name: 'GLM', description: 'd', hidden: true, aliases: ['old'], replacedBy: 'glm-6' }];
    const m = resolveModel(provider(list), 'old');
    expect(m).toMatchObject({ id: 'glm-5.3', name: 'GLM', description: 'd', hidden: true, aliases: ['old'], replacedBy: 'glm-6', entryMatch: 'raw' });
  });

  it('isHiddenEntry: hidden, or implicitly hidden by replacedBy (SCHEMA 8.2)', () => {
    expect(isHiddenEntry({ hidden: true })).toBe(true);
    expect(isHiddenEntry({ replacedBy: 'x' })).toBe(true);
    expect(isHiddenEntry({ hidden: false })).toBe(false);
    expect(isHiddenEntry({})).toBe(false);
    expect(isHiddenEntry({ replacedBy: null })).toBe(false);
    expect(isHiddenEntry({ replacedBy: '' })).toBe(false);
  });
});

describe('raw versus canonical entry match (SCHEMA 9.2)', () => {
  const list: ModelEntry[] = [
    {
      id: 'gpt-6-sol',
      contextWindow: 400000,
      replacedBy: 'gpt-7',
      supports: { responses: true, tools: false },
      price: { in: 5, out: 25 },
      reasoning: { tiers: ['low', 'high'] },
    },
  ];

  it('a raw hit contributes everything, including replacedBy, supports.responses and price', () => {
    const m = resolveModel(provider(list), 'gpt-6-sol');
    expect(m.entryMatch).toBe('raw');
    expect(m.replacedBy).toBe('gpt-7');
    expect(m.supports.responses).toBe(true);
    expect(m.price).toEqual({ in: 5, out: 25 });
  });

  it('an alias hit is a raw hit', () => {
    const m = resolveModel(provider([{ ...list[0]!, aliases: ['Old-Sol'] }]), 'Old-Sol');
    expect(m.entryMatch).toBe('raw');
    expect(m.replacedBy).toBe('gpt-7');
  });

  it('a canonical-only hit keeps every other field but not replacedBy, supports.responses or price', () => {
    const m = resolveModel(provider(list), 'openai/GPT-6-SOL');
    expect(m.entryMatch).toBe('canonical');
    expect(m.contextWindow).toBe(400000);
    expect(m.supports.tools).toBe(false);
    expect(m.reasoning?.tiers).toEqual(['low', 'high']);
    expect(m.id).toBe('gpt-6-sol');
    expect(m.replacedBy).toBeUndefined();
    expect(m.supports.responses).toBe(false);
    expect(m.price).toBeUndefined();
  });

  it('families are unaffected: a family may still give price and supports.responses on a canonical hit', () => {
    const families: FamilyEntry[] = [{ match: 'gpt-6-*', price: { in: 1, out: 2 }, supports: { responses: true } }];
    const m = resolveModel(provider(list, families), 'GPT-6-SOL');
    expect(m.entryMatch).toBe('canonical');
    expect(m.price).toEqual({ in: 1, out: 2 });
    expect(m.supports.responses).toBe(true);
  });

  it('a canonical entry with price: null does not erase a family price (the whole price key is ignored)', () => {
    const l: ModelEntry[] = [{ id: 'gpt-6-sol', price: null, supports: { responses: false } }];
    const families: FamilyEntry[] = [{ match: 'gpt-6-sol', price: { in: 1, out: 2 }, supports: { responses: true } }];
    const canonical = resolveModel(provider(l, families), 'GPT-6-SOL');
    expect(canonical.price).toEqual({ in: 1, out: 2 });
    expect(canonical.supports.responses).toBe(true);
    const raw = resolveModel(provider(l, families), 'gpt-6-sol');
    expect(raw.price).toBeUndefined();
    expect(raw.supports.responses).toBe(false);
  });

  it('the entry id is not inherited by dated variants', () => {
    const m = resolveModel(provider(list), 'gpt-6-sol-20260922');
    expect(m.entryMatch).toBeNull();
    expect(m.price).toBeUndefined();
  });
});

describe('price through the layers (SCHEMA 15.1)', () => {
  it('a family ratio and an entry in/out combine; the entry can override one group', () => {
    const families: FamilyEntry[] = [{ match: 'kimi-*', price: { cacheReadRatio: 0.2 } }];
    const list: ModelEntry[] = [{ id: 'kimi-k3', price: { in: 1, out: 4 } }, { id: 'kimi-k3-x', price: { in: 1, out: 4, cacheRead: 0.5 } }];
    expect(resolveModel(provider(list, families), 'kimi-k3').price).toEqual({ in: 1, out: 4, cacheReadRatio: 0.2 });
    expect(resolveModel(provider(list, families), 'kimi-k3-x').price).toEqual({ in: 1, out: 4, cacheRead: 0.5 });
  });

  it('a price with no complete base group is "no price", also when other groups are present', () => {
    expect(resolveModel(provider([{ id: 'a', price: { cacheRead: 0.1 } }]), 'a').price).toBeUndefined();
    expect(resolveModel(provider([{ id: 'a', price: { longPrompt: { over: 1, in: 1, out: 1 } } }]), 'a').price).toBeUndefined();
    expect(resolveModel(provider([{ id: 'a', price: { in: 1, out: null } }]), 'a').price).toBeUndefined();
  });

  it('a base group can be removed by a later layer with null', () => {
    const families: FamilyEntry[] = [{ match: '*', price: { in: 1, out: 2 } }];
    expect(resolveModel(provider([{ id: 'a', price: { in: null, out: null } }], families), 'a').price).toBeUndefined();
    expect(resolveModel(provider([{ id: 'a', price: null }], families), 'a').price).toBeUndefined();
    expect(resolveModel(provider([{ id: 'a' }], families), 'a').price).toEqual({ in: 1, out: 2 });
  });
});

describe('reasoning projection', () => {
  it('sorts tiers by rank, drops duplicates and unknown tiers, defaults maxSentAs to max', () => {
    const m = resolveModel(
      provider([], [{ match: '*', reasoning: { tiers: ['max', 'low', 'low', 'bogus', 'high'] as never } }]),
      'x',
    );
    expect(m.reasoning).toEqual({ tiers: ['low', 'high', 'max'], maxSentAs: 'max', offWithTools: false });
  });

  it('keeps default, maxSentAs, offWithTools and param', () => {
    const m = resolveModel(
      provider([], [{ match: '*', reasoning: { tiers: ['low'], maxSentAs: 'xhigh', default: 'low', offWithTools: true, param: { anthropic: 'reasoning_effort' } } }]),
      'x',
    );
    expect(m.reasoning).toEqual({ tiers: ['low'], maxSentAs: 'xhigh', default: 'low', offWithTools: true, param: { anthropic: 'reasoning_effort' } });
  });

  it('reasoning with only offWithTools still exists (it acts without tiers)', () => {
    const m = resolveModel(provider([], [{ match: '*', reasoning: { offWithTools: true } }]), 'x');
    expect(m.reasoning).toEqual({ tiers: [], maxSentAs: 'max', offWithTools: true });
  });
});

// A hand-built config can carry what the loader drops; the projection keeps the valid members only.
describe('projection of reasoning.param and price.longPrompt from untyped input', () => {
  const fam = (extra: Record<string, unknown>): ResolverProvider => ({ families: [{ match: '*', ...extra }] as unknown as FamilyEntry[] });

  it('a param map keeps its string members; with none left there is no param; a non-string non-map is no param', () => {
    const mixed = resolveModel(fam({ reasoning: { tiers: ['low'], param: { anthropic: 'reasoning_effort', gemini: 5, 'openai-chat': null } } }), 'x');
    expect({ ...(mixed.reasoning!.param as object) }).toEqual({ anthropic: 'reasoning_effort' });
    expect(resolveModel(fam({ reasoning: { tiers: ['low'], param: { anthropic: 5 } } }), 'x').reasoning!.param).toBeUndefined();
    expect(resolveModel(fam({ reasoning: { tiers: ['low'], param: 5 } }), 'x').reasoning!.param).toBeUndefined();
    expect(resolveModel(fam({ reasoning: { tiers: ['low'], param: ['anthropic'] } }), 'x').reasoning!.param).toBeUndefined();
    expect(resolveModel(fam({ reasoning: { tiers: ['low'], param: 'reasoning_effort' } }), 'x').reasoning!.param).toBe('reasoning_effort');
  });

  it('a longPrompt needs a positive over and non-negative in and out; cacheRead and cacheWrite only when non-negative numbers', () => {
    const price = (longPrompt: unknown) => resolveModel(fam({ price: { in: 1, out: 2, longPrompt } }), 'x').price;
    expect(price({ over: 100, in: 3, out: 4 })!.longPrompt).toEqual({ over: 100, in: 3, out: 4 });
    expect(price({ over: 100, in: 3, out: 4, cacheRead: 0.5, cacheWrite: 0 })!.longPrompt).toEqual({ over: 100, in: 3, out: 4, cacheRead: 0.5, cacheWrite: 0 });
    expect(price({ over: 100, in: 3, out: 4, cacheRead: -1, cacheWrite: 'x' })!.longPrompt).toEqual({ over: 100, in: 3, out: 4 });
    for (const bad of [{ over: 0, in: 3, out: 4 }, { over: -5, in: 3, out: 4 }, { over: 100, in: -3, out: 4 }, { over: 100, in: 3 }, { in: 3, out: 4 }, 'long', 5, [], null]) {
      expect(price(bad)!.longPrompt, JSON.stringify(bad)).toBeUndefined();
      expect(price(bad), JSON.stringify(bad)).toMatchObject({ in: 1, out: 2 }); // the base group is unaffected
    }
  });
});

describe('purity', () => {
  const families: FamilyEntry[] = [
    { match: '*', contextWindow: 10, supports: { images: true }, reasoning: { tiers: ['low', 'high'], param: { anthropic: 'x' } }, price: { in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4 } } },
    { match: 'm*', outputFloor: { default: 5 } },
  ];
  const list: ModelEntry[] = [{ id: 'm1', aliases: ['m-old'], supports: { tools: false } }];

  it('same input, same output, and a frozen input does not throw', () => {
    const frozen = deepFreeze(provider(structuredClone(list), structuredClone(families)));
    const first = resolveModel(frozen, 'm1');
    const second = resolveModel(frozen, 'm1');
    expect(second).toEqual(first);
    expect(first).not.toBe(second);
  });

  it('does not modify the provider', () => {
    const p = provider(structuredClone(list), structuredClone(families));
    const before = JSON.stringify(p);
    resolveModel(p, 'm1');
    resolveModel(p, 'm-old');
    resolveModel(p, 'M1');
    expect(JSON.stringify(p)).toBe(before);
  });

  it('the result shares nothing with the provider: changing it changes nothing', () => {
    const p = provider(structuredClone(list), structuredClone(families));
    const before = JSON.stringify(p);
    const m = resolveModel(p, 'm1') as any;
    m.supports.tools = 'changed';
    m.reasoning.tiers.push('max');
    m.reasoning.param.anthropic = 'changed';
    m.price.longPrompt.over = 1;
    m.aliases.push('x');
    m.outputFloor.default = 1;
    expect(JSON.stringify(p)).toBe(before);
    const again = resolveModel(p, 'm1');
    expect(again.supports.tools).toBe(false);
    expect(again.reasoning?.tiers).toEqual(['low', 'high']);
    expect(again.price?.longPrompt?.over).toBe(5);
  });

  it('the shared default supports object is never handed out', () => {
    const a = resolveModel(provider(), 'x') as any;
    a.supports.tools = false;
    expect(resolveModel(provider(), 'x').supports.tools).toBe(true);
    expect(DEFAULT_SUPPORTS.tools).toBe(true);
  });
});

// resolveModel takes the sanitized config (ResolverProvider). Scalar fields of the wrong type fall back to the
// defaults, and entries or families of the wrong shape are skipped. A provider that is itself null or undefined is
// a programming error and is not covered (nor are samplingFields / canon / requestTimeoutMs with untyped input).
describe('tolerates values the loader would have dropped', () => {
  it('wrong types fall back to the defaults instead of throwing', () => {
    const f = [{ match: '*', contextWindow: '5', requestTimeoutMs: -1, supports: 5, reasoning: 'x', price: { in: 'a', out: 1 }, maxOutputTokens: 0, outputFloor: 'y' }] as unknown as FamilyEntry[];
    const m = resolveModel(provider([], f), 'x');
    expect(m.contextWindow).toBe(128000);
    expect(m.requestTimeoutMs).toBe(0);
    expect(m.supports).toEqual(DEFAULT_SUPPORTS);
    expect(m.reasoning).toBeUndefined();
    expect(m.price).toBeUndefined();
    expect(m.maxOutputTokens).toBeUndefined();
    expect(m.outputFloor).toBeUndefined();
  });

  // Review m9: these threw a TypeError before findEntry / matchFamilies skipped what is not an entry or a family.
  it.each<[string, unknown]>([
    ['models.list with null', { models: { list: [null] } }],
    ['models.list with a number', { models: { list: [5, 'x', [], true] } }],
    ['models.list with an entry whose id is a number', { models: { list: [{ id: 5 }] } }],
    ['models.list with an entry without an id', { models: { list: [{ name: 'x' }] } }],
    ['models.list that is not an array', { models: { list: { id: 'x' } } }],
    ['aliases that is a number', { models: { list: [{ id: 'x', aliases: 5 }] } }],
    ['aliases that is a string', { models: { list: [{ id: 'x', aliases: 'y' }] } }],
    ['aliases with a number', { models: { list: [{ id: 'x', aliases: [5, null] }] } }],
    ['families with null', { families: [null] }],
    ['families with a number and a string', { families: [5, 'a'] }],
    ['families that is not an array', { families: { match: '*' } }],
    ['models that is null', { models: null }],
  ])('a hand-built config with %s resolves without throwing', (_label, raw) => {
    expect(() => resolveModel(raw as ResolverProvider, 'x')).not.toThrow();
    expect(resolveModel(raw as ResolverProvider, 'y').contextWindow).toBe(128000);
  });

  it('a valid entry and a valid family still apply next to malformed ones', () => {
    const raw = {
      models: { list: [null, { id: 5 }, { id: 'x', aliases: [5, 'y'], contextWindow: 9 }, 'text'] },
      families: [null, 5, { match: [5, null, 'x'], requestTimeoutMs: 3 }],
    } as unknown as ResolverProvider;
    const byId = resolveModel(raw, 'x');
    expect(byId).toMatchObject({ entryMatch: 'raw', id: 'x', contextWindow: 9, requestTimeoutMs: 3, matchedFamilies: [2] });
    expect(resolveModel(raw, 'y')).toMatchObject({ entryMatch: 'raw', id: 'x', contextWindow: 9, requestTimeoutMs: 0, matchedFamilies: [] });
    expect(resolveModel(raw, 'Y')).toMatchObject({ entryMatch: 'canonical', id: 'x' }); // the alias 'y' by canonical form
  });

  it('a request that is not a string resolves like the empty id', () => {
    expect(resolveModel(provider([], [{ match: '*', contextWindow: 7 }]), undefined as unknown as string).contextWindow).toBe(7);
  });

  it('non-finite numbers are not used', () => {
    const f: FamilyEntry[] = [{ match: '*', contextWindow: Infinity, price: { in: Infinity, out: 1 } }];
    const m = resolveModel(provider([], f), 'x');
    expect(m.contextWindow).toBe(128000);
    expect(m.price).toBeUndefined();
  });
});

describe('ids that are properties of Object.prototype', () => {
  it.each(['constructor', '__proto__', 'tostring', 'toString', 'hasOwnProperty', 'valueOf', 'prototype'])('%s resolves like any id', (id) => {
    const withEntry = resolveModel(provider([{ id, contextWindow: 5 }]), id);
    expect(withEntry.contextWindow).toBe(5);
    expect(withEntry.entryMatch).toBe('raw');
    expect(withEntry.id).toBe(id);
    const without = resolveModel(provider([{ id: 'other', contextWindow: 5 }]), id);
    expect(without.contextWindow).toBe(128000);
    expect(without.entryMatch).toBeNull();
    const fam = resolveModel(provider([], [{ match: id, contextWindow: 6 }]), id);
    expect(fam.contextWindow).toBe(6);
  });

  it('a polluting family does not leak into later resolutions or into Object.prototype', () => {
    const f = JSON.parse('[{"match":"*","__proto__":{"contextWindow":1},"supports":{"__proto__":{"tools":false}},"reasoning":{"__proto__":{"tiers":["low"]}}}]');
    const m = resolveModel(provider([], f), 'x');
    expect(m.contextWindow).toBe(128000);
    expect(m.supports.tools).toBe(true);
    expect(m.reasoning?.tiers ?? []).toEqual([]);
    expect((Object.prototype as Record<string, unknown>).contextWindow).toBeUndefined();
    expect(({} as Record<string, unknown>).tools).toBeUndefined();
  });
});
