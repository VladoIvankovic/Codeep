/**
 * Properties (seeded, no extra dependency): specificity is a total order,
 * resolveModel is pure, the order of families in the file changes the outcome
 * only on a complete tie, tier resolution obeys its laws, parse never throws.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import {
  canon,
  compareSpecificity,
  compileFamilies,
  computeCost,
  effectiveRates,
  familyPatterns,
  matchCompiled,
  matchFamilies,
  merge,
  parse,
  patternMatches,
  patternSpecificity,
  resolveModel,
  resolveTier,
  validateDocument,
} from './index';
import type { FamilyEntry, ModelEntry, ResolverProvider, Tier } from './index';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');

/** mulberry32 */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rnd: () => number, items: readonly T[]): T => items[Math.floor(rnd() * items.length)] as T;
const int = (rnd: () => number, n: number): number => Math.floor(rnd() * n);

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const ALPHABET = ['a', 'b', 'c', '-', '1', '.', 'X'];
const word = (rnd: () => number, max = 6): string => Array.from({ length: 1 + int(rnd, max) }, () => pick(rnd, ALPHABET)).join('');
const pattern = (rnd: () => number): string => {
  const parts: string[] = [];
  for (let i = 0, n = 1 + int(rnd, 3); i < n; i++) parts.push(word(rnd, 3));
  return parts.join(pick(rnd, ['*', '', '*', '/']).replace('/', '')) + (rnd() < 0.4 ? '*' : '');
};

function randomFields(rnd: () => number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (rnd() < 0.5) out.contextWindow = rnd() < 0.15 ? null : 1 + int(rnd, 1000);
  if (rnd() < 0.3) out.maxOutputTokens = 1 + int(rnd, 100);
  if (rnd() < 0.4) out.supports = { ...(rnd() < 0.5 ? { tools: rnd() < 0.5 } : {}), ...(rnd() < 0.5 ? { temperature: rnd() < 0.5 ? null : false } : {}), ...(rnd() < 0.3 ? { responses: true } : {}) };
  if (rnd() < 0.4) out.reasoning = rnd() < 0.1 ? null : { ...(rnd() < 0.7 ? { tiers: pick(rnd, [['low'], ['low', 'high'], ['high', 'max'], ['low', 'medium', 'high', 'max']]) } : {}), ...(rnd() < 0.3 ? { maxSentAs: 'xhigh' } : {}), ...(rnd() < 0.2 ? { offWithTools: true } : {}) };
  if (rnd() < 0.4) out.price = rnd() < 0.1 ? null : pick(rnd, [{ in: 1, out: 2 }, { cacheReadRatio: 0.3 }, { cacheWrite: 4 }, { in: 3, out: 4, longPrompt: { over: 50, in: 5, out: 6 } }, { longPrompt: null }]);
  if (rnd() < 0.2) out.outputFloor = { default: 1 + int(rnd, 50), ...(rnd() < 0.5 ? { max: 60 + int(rnd, 50) } : {}) };
  return out;
}

function randomProvider(rnd: () => number): { provider: ResolverProvider; ids: string[] } {
  const ids = Array.from({ length: 4 }, () => word(rnd, 5));
  const list: ModelEntry[] = ids.slice(0, 3).map((id) => ({ id, ...(randomFields(rnd) as object) }) as ModelEntry);
  const families: FamilyEntry[] = Array.from({ length: 1 + int(rnd, 6) }, () => ({ match: rnd() < 0.3 ? [pattern(rnd), pattern(rnd)] : pattern(rnd), ...(randomFields(rnd) as object) }) as FamilyEntry);
  return { provider: { models: { list }, families }, ids };
}

describe('specificity is a total order', () => {
  it('on random patterns: comparing is consistent with a strict sort, ties only for the same family', () => {
    const rnd = random(1);
    for (let round = 0; round < 200; round++) {
      const { provider, ids } = randomProvider(rnd);
      for (const id of ids) {
        const hits = matchFamilies(provider.families, id);
        for (let i = 1; i < hits.length; i++) {
          expect(compareSpecificity(hits[i - 1]!.specificity, hits[i]!.specificity), `${id}`).toBeLessThan(0);
        }
        const reversed = [...hits].reverse().sort((a, b) => compareSpecificity(a.specificity, b.specificity));
        expect(reversed.map((h) => h.index)).toEqual(hits.map((h) => h.index));
      }
    }
  });

  it('antisymmetric and transitive on random triples', () => {
    const rnd = random(2);
    const spec = () => ({ ...patternSpecificity(pattern(rnd)), index: int(rnd, 5) });
    for (let i = 0; i < 2000; i++) {
      const a = spec();
      const b = spec();
      const c = spec();
      expect(Math.sign(compareSpecificity(a, b))).toBe(-Math.sign(compareSpecificity(b, a)) || 0);
      if (compareSpecificity(a, b) <= 0 && compareSpecificity(b, c) <= 0) expect(compareSpecificity(a, c)).toBeLessThanOrEqual(0);
    }
  });
});

// Review m1: the validator matches every listed model against the same families, so the patterns are canonicalised
// once (compileFamilies). Both routes must give exactly what the definition of 9.3 and 9.4 gives, pattern by pattern.
describe('matchFamilies is its definition, also with the families compiled once (SCHEMA 9.3, 9.4)', () => {
  type Row = [index: number, literal: number, exact: boolean];
  const definition = (families: readonly unknown[], id: string): Row[] => {
    const hits: Array<{ index: number; literal: number; exact: boolean }> = [];
    families.forEach((family, index) => {
      if (typeof family !== 'object' || family === null || Array.isArray(family)) return;
      let best: { literal: number; exact: boolean } | null = null;
      for (const p of familyPatterns(family as FamilyEntry)) {
        if (!patternMatches(p, id)) continue;
        const candidate = patternSpecificity(p);
        if (!best || compareSpecificity({ ...candidate, index: 0 }, { ...best, index: 0 }) > 0) best = candidate;
      }
      if (best) hits.push({ index, ...best });
    });
    hits.sort((a, b) => compareSpecificity({ literal: a.literal, exact: a.exact, index: a.index }, { literal: b.literal, exact: b.exact, index: b.index }));
    return hits.map((h) => [h.index, h.literal, h.exact]);
  };
  const rows = (hits: ReadonlyArray<{ index: number; specificity: { literal: number; exact: boolean } }>): Row[] =>
    hits.map((h) => [h.index, h.specificity.literal, h.specificity.exact]);

  it('on random families and ids: direct, compiled, and compiled-and-reused all equal the definition', () => {
    const rnd = random(31);
    for (let round = 0; round < 300; round++) {
      const families: unknown[] = Array.from({ length: 1 + int(rnd, 8) }, () => {
        const roll = rnd();
        if (roll < 0.08) return null;
        if (roll < 0.12) return 5;
        if (roll < 0.16) return { match: [5, pattern(rnd), null] };
        const patterns = rnd() < 0.4 ? [pattern(rnd), pattern(rnd), pattern(rnd)] : pattern(rnd);
        return { match: patterns, contextWindow: 1 + int(rnd, 99) };
      });
      const compiled = compileFamilies(families as FamilyEntry[]);
      const ids = [word(rnd, 5), word(rnd, 5), word(rnd, 8), 'A-B.c', 'x/' + word(rnd, 4), '*', 'a*b', '', 'İ-ς', ...families.flatMap((f) => (f && typeof f === 'object' ? familyPatterns(f as FamilyEntry) : [])).map((p) => p.replace(/\*/g, pick(rnd, ['', 'a', 'bc-'])))];
      for (const id of ids) {
        const expected = definition(families, id);
        expect(rows(matchFamilies(families as FamilyEntry[], id)), `direct ${JSON.stringify(id)}`).toEqual(expected);
        expect(rows(matchCompiled(compiled, id)), `compiled ${JSON.stringify(id)}`).toEqual(expected);
      }
    }
  });

  it('a compiled list does not change when it is used: the same answer twice, in any order of ids', () => {
    const families: FamilyEntry[] = [{ match: ['a-*', 'a-b'] }, { match: '*' }, { match: 'a-b' }, { match: '*b' }];
    const compiled = compileFamilies(families);
    const first = rows(matchCompiled(compiled, 'a-b'));
    matchCompiled(compiled, 'zzz');
    matchCompiled(compiled, 'a-c');
    expect(rows(matchCompiled(compiled, 'a-b'))).toEqual(first);
    // family 0 matches through its exact pattern (3 literal), family 2 is the same exact pattern later in the file
    expect(first).toEqual([[1, 0, false], [3, 1, false], [0, 3, true], [2, 3, true]]);
  });

  it('a hit carries its family and the file index, also when earlier entries are not families', () => {
    const families = [null, { match: 'x', contextWindow: 7 }] as unknown as FamilyEntry[];
    const hits = matchCompiled(compileFamilies(families), 'x');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.index).toBe(1);
    expect(hits[0]!.family).toBe(families[1]);
    expect(hits[0]!.specificity).toEqual({ literal: 1, exact: true, index: 1 });
  });

  it('nothing compiled from no families or from something that is not a list; no string request: nothing', () => {
    expect(matchCompiled(compileFamilies(undefined), 'x')).toEqual([]);
    expect(matchCompiled(compileFamilies({ match: '*' } as unknown as FamilyEntry[]), 'x')).toEqual([]);
    expect(matchCompiled(compileFamilies([{ match: '*' }]), 5 as unknown as string)).toEqual([]);
  });
});

describe('resolveModel is pure', () => {
  it('same input, same output; the input is not modified (a deep-frozen provider would throw)', () => {
    const rnd = random(3);
    for (let round = 0; round < 300; round++) {
      const { provider, ids } = randomProvider(rnd);
      const snapshot = JSON.stringify(provider);
      const frozen = deepFreeze(JSON.parse(snapshot) as ResolverProvider);
      for (const id of [...ids, canon(ids[0]!).toUpperCase(), `vendor/${ids[1]}`]) {
        const first = resolveModel(frozen, id);
        const second = resolveModel(frozen, id);
        expect(second).toEqual(first);
        expect(JSON.stringify(resolveModel(provider, id))).toBe(JSON.stringify(first));
      }
      expect(JSON.stringify(provider)).toBe(snapshot);
    }
  });
});

describe('the order of the families in the file changes the outcome only on a complete tie', () => {
  const ID = 'abcdefgh';
  // five patterns that all match ID with five different specificities
  const ladder = ['a*', 'ab*', '*efgh', 'abcdefg*', 'abcdefgh'];

  const without = (r: ReturnType<typeof resolveModel>) => {
    const { matchedFamilies: _ignored, ...rest } = r;
    return JSON.stringify(rest);
  };

  it('no tie: every permutation of the file gives the same result', () => {
    const rnd = random(4);
    for (let round = 0; round < 200; round++) {
      const families = ladder.map((match) => ({ match, ...(randomFields(rnd) as object) }) as FamilyEntry);
      const reference = without(resolveModel({ families }, ID));
      for (let k = 0; k < 6; k++) {
        const shuffled = [...families];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const j = int(rnd, i + 1);
          [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
        }
        expect(without(resolveModel({ families: shuffled }, ID))).toBe(reference);
      }
    }
  });

  it('a complete tie with conflicting values: the later family wins, so the order matters', () => {
    const a: FamilyEntry = { match: 'abc', contextWindow: 1 };
    const b: FamilyEntry = { match: 'abc', contextWindow: 2 };
    expect(resolveModel({ families: [a, b] }, 'abc').contextWindow).toBe(2);
    expect(resolveModel({ families: [b, a] }, 'abc').contextWindow).toBe(1);
  });

  it('a complete tie with disjoint fields: the order does not matter either', () => {
    const a: FamilyEntry = { match: 'abc', contextWindow: 1 };
    const b: FamilyEntry = { match: 'abc', maxOutputTokens: 2 };
    expect(without(resolveModel({ families: [a, b] }, 'abc'))).toBe(without(resolveModel({ families: [b, a] }, 'abc')));
  });

  it('a tie of two globs with equal literal count', () => {
    const a: FamilyEntry = { match: 'ab*', contextWindow: 1 };
    const b: FamilyEntry = { match: '*bc', contextWindow: 2 };
    expect(resolveModel({ families: [a, b] }, 'abc').contextWindow).toBe(2);
    expect(resolveModel({ families: [b, a] }, 'abc').contextWindow).toBe(1);
  });
});

describe('merge laws', () => {
  it('applying the same layer twice is the same as applying it once', () => {
    const rnd = random(5);
    for (let i = 0; i < 500; i++) {
      const base = randomFields(rnd);
      const over = randomFields(rnd);
      const once = JSON.stringify(merge(base, over));
      expect(JSON.stringify(merge(merge(base, over) as Record<string, unknown>, over))).toBe(once);
    }
  });
  it('an empty layer changes nothing', () => {
    const rnd = random(6);
    for (let i = 0; i < 300; i++) {
      const base = randomFields(rnd);
      expect(JSON.stringify(merge(base, {}))).toBe(JSON.stringify(base));
    }
  });
  it('merging a layer into {} leaves no null behind (a null can only unset, never be stored)', () => {
    const rnd = random(10);
    for (let i = 0; i < 300; i++) {
      expect(JSON.stringify(merge({}, randomFields(rnd)))).not.toContain('null');
    }
  });
});

describe('tier resolution laws', () => {
  const ALL: Tier[] = ['low', 'medium', 'high', 'max'];
  const subsets: Tier[][] = [];
  for (let mask = 1; mask < 16; mask++) subsets.push(ALL.filter((_, i) => mask & (1 << i)));
  const rank = (t: Tier) => ALL.indexOf(t);

  it.each(subsets)('for tiers %j', (...tiers) => {
    let previous = -1;
    for (const requested of ALL) {
      const resolved = resolveTier(tiers, requested);
      expect(resolved).not.toBeNull();
      expect(tiers).toContain(resolved);
      // monotone: asking for more never gives less
      expect(rank(resolved!)).toBeGreaterThanOrEqual(previous);
      previous = rank(resolved!);
      // idempotent: a resolved tier resolves to itself
      expect(resolveTier(tiers, resolved!)).toBe(resolved);
      // a tier the model has is taken as it is
      if (tiers.includes(requested)) expect(resolved).toBe(requested);
      // never below the request unless nothing higher exists
      if (rank(resolved!) < rank(requested)) expect(Math.max(...tiers.map(rank))).toBe(rank(resolved!));
    }
  });
});

describe('cost laws', () => {
  it('never negative, and not decreasing with more output', () => {
    const rnd = random(7);
    for (let i = 0; i < 500; i++) {
      const price = { in: rnd() * 10, out: rnd() * 50, ...(rnd() < 0.5 ? { cacheRead: rnd() } : {}), ...(rnd() < 0.5 ? { longPrompt: { over: 1 + int(rnd, 1000), in: rnd() * 10, out: rnd() * 50 } } : {}) };
      const usage = { promptTokens: int(rnd, 2000), completionTokens: int(rnd, 2000), cacheReadTokens: int(rnd, 500), cacheWriteTokens: int(rnd, 500) };
      const base = computeCost(price, usage)!;
      expect(base).toBeGreaterThanOrEqual(0);
      expect(computeCost(price, { ...usage, completionTokens: usage.completionTokens + 100 })!).toBeGreaterThanOrEqual(base);
    }
  });
  it('the long tier starts exactly above the threshold', () => {
    const price = { in: 1, out: 2, longPrompt: { over: 77, in: 3, out: 4 } };
    expect(effectiveRates(price, 77)!.tier).toBe('base');
    expect(effectiveRates(price, 78)!.tier).toBe('long');
  });
});

describe('parse on damaged files', () => {
  const sources = [fixture('zai.json'), fixture('claude.json')];

  /** Replaces, removes or duplicates a random node of the parsed document. */
  function damage(text: string, rnd: () => number): string {
    const doc = JSON.parse(text);
    const nodes: Array<{ parent: any; key: string | number }> = [];
    const visit = (value: any): void => {
      if (typeof value !== 'object' || value === null) return;
      for (const key of Object.keys(value)) {
        nodes.push({ parent: value, key: Array.isArray(value) ? Number(key) : key });
        visit(value[key]);
      }
    };
    visit(doc);
    const junk: unknown[] = [null, 0, -1, 1.5, 1e999 === Infinity ? 1e308 : 0, '', 'x', 'x'.repeat(300), true, [], {}, [null], { a: null }, '${A}', 'Bearer sk-secret', '__proto__', 'constructor', 'a/b', ['low', 'low'], { in: 1 }];
    for (let k = 1 + int(rnd, 3); k > 0; k--) {
      const node = pick(rnd, nodes);
      const op = int(rnd, 3);
      if (op === 0) node.parent[node.key] = pick(rnd, junk);
      else if (op === 1) {
        if (Array.isArray(node.parent)) node.parent.splice(node.key as number, 1);
        else delete node.parent[node.key];
      } else if (!Array.isArray(node.parent)) node.parent[`x${int(rnd, 9)}`] = pick(rnd, junk);
    }
    return JSON.stringify(doc);
  }

  it('never throws, keeps raw untouched, and a document the strict reading rejects always gets a diagnostic', () => {
    const rnd = random(8);
    let rejected = 0;
    for (let i = 0; i < 1500; i++) {
      const text = damage(sources[i % 2]!, rnd);
      let result: ReturnType<typeof parse>;
      expect(() => (result = parse(text))).not.toThrow();
      result = parse(text);
      const fresh = JSON.parse(text);
      expect(result.providers.map((p) => p.raw)).toEqual(result.fileValid ? fresh.providers : []);
      const strict = validateDocument(fresh);
      if (!strict.valid) {
        rejected++;
        expect(result.diagnostics.length, text.slice(0, 200)).toBeGreaterThan(0);
      }
      for (const p of result.providers) {
        expect(p.disabled === null ? p.config !== null : true).toBe(true);
        if (p.config) {
          // the resolver copes with whatever survived
          expect(() => resolveModel(p.config!, 'anything')).not.toThrow();
          for (const m of p.config.models.list) expect(() => resolveModel(p.config!, m.id)).not.toThrow();
        }
      }
    }
    expect(rejected).toBeGreaterThan(300); // the damage really exercised the validator
  });

  it('every message and path is free of control characters', () => {
    const rnd = random(9);
    // eslint-disable-next-line no-control-regex
    const control = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028-\\u202e]');
    for (let i = 0; i < 400; i++) {
      for (const d of parse(damage(sources[i % 2]!, rnd)).diagnostics) {
        expect(control.test(d.message), d.message).toBe(false);
        expect(control.test(d.path), d.path).toBe(false);
      }
    }
  });
});
