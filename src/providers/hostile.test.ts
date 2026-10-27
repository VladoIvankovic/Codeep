/**
 * Hostile and extreme inputs (step 3.1 SPEC, "Hostilni ulazi"): ids that are
 * properties of Object.prototype, `request.body` with `__proto__`, very long
 * arrays and strings up to the limits of the schema, `match` with a slash,
 * unicode ids, empty arrays, `null` wherever the schema allows it.
 */
import { describe, expect, it } from 'vitest';
import { buildRequestHeaders, mergeRequestBody, parse, resolveModel, selectProtocol } from './index';
import type { ParseResult } from './index';

const proto = (): Record<string, unknown> => Object.prototype as Record<string, unknown>;
const protocol = { protocol: 'openai-chat', baseUrl: 'https://x.example/v1' };
const doc = (provider: Record<string, unknown>) => JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [protocol], ...provider }] });
const load = (provider: Record<string, unknown>): ParseResult => parse(doc(provider));
const config = (r: ParseResult) => r.providers[0]!.config!;

describe('ids that are properties of Object.prototype', () => {
  const names = ['constructor', 'tostring', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', '__defineGetter__', 'prototype'];

  it.each(names)('provider id %s (valid when it matches the id pattern)', (id) => {
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id, name: 'N', protocols: [protocol] }] }));
    const pattern = /^[a-z0-9][a-z0-9._-]{0,47}$/;
    if (pattern.test(id)) {
      expect(r.providers[0]!.disabled).toBeNull();
      expect(r.providers[0]!.id).toBe(id);
    } else {
      expect(r.providers[0]!.disabled?.code).toBe('invalid-field');
    }
  });

  it('__proto__ as a provider id is rejected by the pattern, not interpreted', () => {
    const r = parse('{"schemaVersion":1,"providers":[{"id":"__proto__","name":"N","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}]}]}');
    expect(r.providers[0]!.disabled?.code).toBe('invalid-field');
    expect(proto().protocols).toBeUndefined();
  });

  it('providers with these ids do not see each other as duplicates of an inherited name', () => {
    const many = ['constructor', 'tostring', 'hasownproperty'].map((id) => ({ id, name: id, protocols: [protocol] }));
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: many }));
    expect(r.providers.map((p) => p.disabled)).toEqual([null, null, null]);
  });

  it('a model whose id, alias, replacement and default are such names', () => {
    const r = load({
      defaultModel: 'constructor',
      models: {
        list: [
          { id: 'constructor', aliases: ['__proto__', 'toString'], name: 'C' },
          { id: 'tostring', replacedBy: 'constructor' },
          { id: 'hasOwnProperty', replacedBy: '__proto__' },
        ],
      },
      families: [{ match: ['constructor', '__proto__', 'tostring-*'], contextWindow: 7 }],
    });
    expect(r.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    expect(r.diagnostics.filter((d) => d.code === 'default-model')).toEqual([]);
    expect(config(r).models.list.map((m) => m.id)).toEqual(['constructor', 'tostring', 'hasOwnProperty']);
    for (const id of ['constructor', '__proto__', 'toString']) {
      const m = resolveModel(config(r), id);
      expect(m.id).toBe('constructor');
      // the family lists "constructor" and "__proto__"; "toString" reaches the entry through its alias only
      expect(m.contextWindow).toBe(id === 'toString' ? 128000 : 7);
    }
    const t = resolveModel(config(r), 'tostring');
    expect(t.replacedBy).toBe('constructor');
    expect(resolveModel(config(r), 'hasOwnProperty').replacedBy).toBe('__proto__');
    expect(resolveModel(config(r), 'tostring-1').contextWindow).toBe(7);
    // a name that is not listed anywhere resolves to the defaults
    expect(resolveModel(config(r), 'valueOf').contextWindow).toBe(128000);
    expect(proto().contextWindow).toBeUndefined();
  });

  it('a reasoning.param map and a supports object with such keys', () => {
    const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"families":[{"match":"*","supports":{"constructor":true,"__proto__":{"tools":false}},"reasoning":{"tiers":["low"],"param":{"constructor":"reasoning.effort","__proto__":"reasoning.effort"}}}]}]}';
    const r = parse(text);
    expect(r.providers[0]!.disabled).toBeNull();
    // `constructor` is a valid protocol key, so the reasoning object stays; `__proto__` is not a valid protocol key (starts with an underscore) and drops it
    const m = resolveModel(config(r), 'anything');
    expect(m.supports.tools).toBe(true);
    expect(proto().tools).toBeUndefined();
    expect(({} as Record<string, unknown>).constructor).toBe(Object);
  });

  it('a protocol-keyed param map entry named constructor does not change the shape for a real protocol', () => {
    const r = load({ families: [{ match: '*', reasoning: { tiers: ['low'], param: { constructor: 'reasoning.effort' } } }] });
    expect(resolveModel(config(r), 'm').reasoning?.param).toEqual({ constructor: 'reasoning.effort' });
  });
});

describe('request.body with __proto__ (SCHEMA 4.6, 18)', () => {
  const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"request":{"body":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"prototype":1,"top_k":5}}}]}';

  it('loads, warns once per ignored key, and pollutes nothing', () => {
    const r = parse(text);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.diagnostics.filter((d) => d.code === 'reserved-body-key').map((d) => d.path.split('/').pop())).toEqual(['__proto__', 'constructor', 'prototype']);
    expect(proto().polluted).toBeUndefined();
    expect(proto().polluted2).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('the merge leaves them out and keeps the real key', () => {
    const r = parse(text);
    const body = config(r).request.body!;
    expect(Object.keys(body)).toContain('__proto__'); // kept as data in the sanitized copy
    const merged = mergeRequestBody({ model: 'm' }, body);
    expect(merged.ignored).toEqual(['__proto__', 'constructor', 'prototype']);
    expect(merged.body).toEqual({ model: 'm', top_k: 5 });
    expect(Object.getPrototypeOf(merged.body)).toBe(Object.prototype);
    expect(JSON.stringify(merged.body)).toBe('{"model":"m","top_k":5}');
    expect(proto().polluted).toBeUndefined();
  });

  it('the sanitized body is a copy: changing it leaves raw alone', () => {
    const r = parse(text);
    const body = config(r).request.body as Record<string, unknown>;
    body.top_k = 99;
    expect((r.providers[0]!.raw as any).request.body.top_k).toBe(5);
  });

  it('a request.body nested beyond 64 levels is not used, with a warning', () => {
    const deep = '['.repeat(65) + ']'.repeat(65);
    const r = parse(`{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"request":{"body":{"deep":${deep}}}}]}`);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(config(r).request.body).toBeUndefined();
    expect(r.diagnostics.map((d) => d.path)).toContain('/providers/0/request/body');
    const ok = parse(`{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"request":{"body":{"deep":${'['.repeat(40) + ']'.repeat(40)}}}}]}`);
    expect(config(ok).request.body).toBeDefined();
  });
});

describe('headers named after prototype properties', () => {
  it('__proto__ and constructor are legal header names (RFC 7230 tokens) and are carried as data', () => {
    const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example","headers":{"__proto__":"a","constructor":"b","toString":"c"}}]}]}';
    const r = parse(text);
    expect(r.diagnostics).toEqual([]);
    const entry = config(r).protocols[0]!;
    expect(Object.keys(entry.headers!)).toEqual(['__proto__', 'constructor', 'toString']);
    const built = buildRequestHeaders({ entry, kind: 'generic', envKey: [], env: {}, approve: () => true });
    expect(Object.keys(built.headers)).toEqual(['__proto__', 'constructor', 'toString']);
    expect(Object.getPrototypeOf(built.headers)).toBeNull();
    expect(proto().a).toBeUndefined();
  });
});

describe('very long arrays and strings, up to the limits of the schema', () => {
  const time = <T>(fn: () => T): { value: T; ms: number } => {
    const started = Date.now();
    const value = fn();
    return { value, ms: Date.now() - started };
  };

  it('100 providers, 8 protocols, 1000 models, 200 families: all accepted, and resolution stays fast', () => {
    const models = new Array(1000).fill(0).map((_, i) => ({ id: `model-${i}`, contextWindow: 1000 + i }));
    const families = new Array(200).fill(0).map((_, i) => ({ match: [`fam${i}-*`, `model-${i}*`], maxOutputTokens: i + 1 }));
    const protocols = ['openai-chat', 'openai-responses', 'anthropic', 'gemini'].map((p) => ({ protocol: p, baseUrl: `https://${p}.example` }));
    const r = time(() => load({ protocols, models: { list: models }, families }));
    expect(r.value.providers[0]!.disabled).toBeNull();
    expect(config(r.value).models.list).toHaveLength(1000);
    expect(config(r.value).families).toHaveLength(200);
    expect(r.ms).toBeLessThan(5000);
    const res = time(() => {
      for (let i = 0; i < 1000; i++) resolveModel(config(r.value), `model-${i}`);
    });
    expect(res.ms).toBeLessThan(5000);
    expect(resolveModel(config(r.value), 'model-7').contextWindow).toBe(1007);
  });

  it('one over each limit disables the provider (arrays) with an error that names the limit', () => {
    expect(load({ models: { list: new Array(1001).fill({ id: 'a' }) } }).providers[0]!.disabled).not.toBeNull();
    expect(load({ families: new Array(201).fill({ match: 'a' }) }).providers[0]!.disabled).not.toBeNull();
    expect(load({ protocols: new Array(9).fill(protocol) }).providers[0]!.disabled).not.toBeNull();
    expect(load({ models: { list: new Array(1001).fill({ id: 'a' }) } }).diagnostics[0]!.message).toContain('1000');
  });

  it('strings at their limits are accepted and one over is not', () => {
    expect(load({ description: 'x'.repeat(200), hint: 'y'.repeat(200) }).providers[0]!.disabled).toBeNull();
    expect(load({ description: 'x'.repeat(201) }).providers[0]!.disabled).not.toBeNull();
    const huge = load({ description: 'x'.repeat(1_000_000) });
    expect(huge.providers[0]!.disabled).not.toBeNull();
    expect(JSON.stringify(huge.diagnostics).length).toBeLessThan(2000); // the message does not repeat the string
  });

  it('a model id, a header value and a base URL of a hundred thousand characters and more', () => {
    const longId = 'm'.repeat(200_000);
    const r = time(() =>
      load({
        models: { list: [{ id: longId, contextWindow: 9 }] },
        families: [{ match: `${'m'.repeat(199_999)}*`, maxOutputTokens: 3 }],
        protocols: [{ protocol: 'openai-chat', baseUrl: `https://x.example/${'p'.repeat(100_000)}`, headers: { 'X-Long': 'v'.repeat(100_000) } }],
      }),
    );
    expect(r.value.providers[0]!.disabled).toBeNull();
    expect(r.ms).toBeLessThan(5000);
    const m = time(() => resolveModel(config(r.value), longId));
    expect(m.value.contextWindow).toBe(9);
    expect(m.value.maxOutputTokens).toBe(3);
    expect(m.ms).toBeLessThan(2000);
  });

  // SCHEMA 9.3 (revision B): `match` has at most 50 patterns per family; aliases still have no count limit.
  it('aliases have no count limit; patterns are limited to 50 per family, 200 families: ten thousand patterns still work', () => {
    const aliases = new Array(20_000).fill(0).map((_, i) => `alias-${i}`);
    const families = new Array(200).fill(0).map((_, f) => ({
      match: new Array(50).fill(0).map((_, k) => `pattern-${f * 50 + k}-*`),
      contextWindow: 5 + f,
    }));
    const r = time(() => load({ models: { list: [{ id: 'a', aliases }] }, families }));
    expect(r.value.providers[0]!.disabled).toBeNull();
    expect(r.value.diagnostics).toEqual([]);
    expect(config(r.value).families).toHaveLength(200);
    expect(r.ms).toBeLessThan(5000);
    const t = time(() => [resolveModel(config(r.value), 'alias-19999'), resolveModel(config(r.value), 'pattern-9999-x'), resolveModel(config(r.value), 'pattern-0-x')]);
    expect(t.value[0]!.id).toBe('a');
    expect(t.value[1]!.contextWindow).toBe(5 + 199);
    expect(t.value[2]!.contextWindow).toBe(5);
    expect(t.ms).toBeLessThan(2000);
  });

  it('one family with twenty thousand patterns is ignored with ONE warning, not one per pattern, and the rest of the file loads', () => {
    const patterns = new Array(20_000).fill(0).map((_, i) => `pattern-${i}-*`);
    const r = time(() => load({ families: [{ match: patterns, contextWindow: 5 }, { match: 'ok', contextWindow: 6 }] }));
    expect(r.value.providers[0]!.disabled).toBeNull();
    expect(config(r.value).families.map((f) => f.match)).toEqual(['ok']);
    expect(r.value.diagnostics).toHaveLength(1);
    expect(r.value.diagnostics[0]).toMatchObject({ level: 'warning', path: '/providers/0/families/0/match' });
    expect(r.value.diagnostics[0]!.message).not.toContain('pattern-19999');
    expect(r.ms).toBeLessThan(2000);
    expect(resolveModel(config(r.value), 'pattern-5-x').contextWindow).toBe(128000);
  });

  // Review m1: models x patterns. Revision B caps `match` at 50 patterns, so the largest legal shape is 200 families of
  // 50 patterns (10,000 patterns) against 1000 models. Before the patterns were canonicalised once, the same load took 5 to 13
  // seconds with 88,000 patterns; the old 88,000-pattern shape is no longer a legal file (each family would be ignored).
  it.each([
    ['without a price anywhere', false],
    ['with a price on every family (the price check has to match every model)', true],
  ])('1000 models against 200 families of 50 patterns load fast, %s', (_label, withPrice) => {
    const families = Array.from({ length: 200 }, (_, f) => ({
      match: Array.from({ length: 50 }, (_, k) => (k % 3 === 0 ? `v${f}-${k}-*` : `m${f}x${k}`)),
      contextWindow: 1000 + f,
      ...(withPrice ? { price: { in: 1, out: 2 } } : {}),
    }));
    const list = Array.from({ length: 1000 }, (_, i) => ({ id: `m${i % 200}x${i}` }));
    const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'big', name: 'Big', protocols: [protocol], models: { list }, families }] });
    expect(text.length).toBeLessThan(1024 * 1024);
    const started = Date.now();
    const r = parse(text);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(r.diagnostics).toEqual([]);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(config(r).families.every((f) => (f.match as string[]).length === 50)).toBe(true);
    expect(resolveModel(config(r), 'm5x5').contextWindow).toBe(1005);
  });

  // Counted, not timed: a timing bound has to leave room for a slow machine, and 10 million canonicalisations
  // (every pattern for every model) still fit under it (about 1.4 s against 0.06 s). The count does not depend on the machine.
  it('the patterns are canonicalised once, not once per model: the work does not grow with models x patterns', () => {
    const families = Array.from({ length: 200 }, (_, f) => ({
      match: Array.from({ length: 50 }, (_, k) => `Model${f}X${k}.V1`),
      contextWindow: 1000 + f,
    }));
    const list = Array.from({ length: 1000 }, (_, i) => ({ id: `m${i % 200}x${i}` }));
    const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'big', name: 'Big', protocols: [protocol], models: { list }, families }] });
    const realReplace = String.prototype.replace;
    let canonCalls = 0; // canon() ends with .replace(/\./g, '-'); nothing else in the module runs that expression
    // plain wrapper, not vi.spyOn: a mock records every call and its arguments
    String.prototype.replace = function (this: string, ...args: unknown[]): string {
      const first = args[0];
      if (first instanceof RegExp && first.source === '\\.' && first.flags === 'g') canonCalls++;
      return (realReplace as (...a: unknown[]) => string).apply(this, args);
    } as typeof String.prototype.replace;
    let parsed: ParseResult;
    try {
      parsed = parse(text);
    } finally {
      String.prototype.replace = realReplace;
    }
    expect(parsed.diagnostics).toEqual([]);
    expect(canonCalls).toBeGreaterThanOrEqual(10_000); // at least every pattern once: the probe is looking at the right thing
    expect(canonCalls).toBeLessThan(100_000); // patterns + ids a few times over; 10,000,000 when it is done per model
  });

  it('the same shape with 51 patterns in every family: all 200 families are ignored, with 200 warnings, and the load stays fast', () => {
    const families = Array.from({ length: 200 }, (_, f) => ({ match: Array.from({ length: 51 }, (_, k) => `m${f}x${k}`), contextWindow: 1000 + f }));
    const list = Array.from({ length: 1000 }, (_, i) => ({ id: `m${i % 200}x${i}` }));
    const started = Date.now();
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'big', name: 'Big', protocols: [protocol], models: { list }, families }] }));
    expect(Date.now() - started).toBeLessThan(3000);
    expect(config(r).families).toHaveLength(0);
    expect(r.diagnostics).toHaveLength(200);
    expect(resolveModel(config(r), 'm5x5').contextWindow).toBe(128000);
  });

  it('a long envKey list', () => {
    const envKey = new Array(5_000).fill(0).map((_, i) => `KEY_${i}`);
    expect(load({ envKey }).providers[0]!.disabled).toBeNull();
  });

  it('a long unknown field is kept in raw', () => {
    const big = 'z'.repeat(900_000);
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [protocol], notes: big }] }));
    expect((r.providers[0]!.raw as any).notes).toHaveLength(900_000);
  });

  it('a thousand pattern stars and a megabyte id in a family do not stall resolution', () => {
    const r = load({ families: [{ match: '*a'.repeat(1000) + '*b', contextWindow: 5 }] });
    const started = Date.now();
    expect(resolveModel(config(r), 'a'.repeat(1_000_000)).contextWindow).toBe(128000);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('match with a slash (SCHEMA 9.3)', () => {
  it.each(['anthropic/*', '*/x', '/', 'a/b/c', 'meta-llama/Llama-3.3-70B'])('%s ignores the family with a warning that explains it', (pattern) => {
    const r = load({ families: [{ match: pattern, contextWindow: 5 }, { match: 'ok', contextWindow: 6 }] });
    expect(config(r).families).toHaveLength(1);
    expect(r.diagnostics.filter((d) => d.code === 'match-slash')).toHaveLength(1);
    expect(r.diagnostics[0]!.message).toMatch(/catch-all/);
    // the dangerous consequence the rule prevents: it must not have become "*"
    expect(resolveModel(config(r), 'something-else').contextWindow).toBe(128000);
  });
});

describe('unicode ids (SCHEMA 9.1, revision B: canon lowercases ASCII letters only)', () => {
  it('model ids, aliases and patterns in other scripts', () => {
    const r = load({
      models: { list: [{ id: '模型-é-\u{1f600}', aliases: ['École'], contextWindow: 11 }, { id: 'Straße', contextWindow: 12 }] },
      families: [{ match: '模型-*', maxOutputTokens: 4 }],
    });
    expect(r.providers[0]!.disabled).toBeNull();
    const m = resolveModel(config(r), '模型-é-\u{1f600}');
    expect(m).toMatchObject({ contextWindow: 11, maxOutputTokens: 4, entryMatch: 'raw' });
    // an alias with a non-ASCII capital matches itself (raw) and nothing else: `école` is a different canonical id now
    expect(resolveModel(config(r), 'École')).toMatchObject({ contextWindow: 11, entryMatch: 'raw' });
    expect(resolveModel(config(r), 'école').entryMatch).toBeNull();
    // the ASCII capitals around a non-ASCII letter are still folded: Straße is found as STRAßE, ß is not a capital
    expect(resolveModel(config(r), 'STRAßE')).toMatchObject({ contextWindow: 12, entryMatch: 'canonical' });
    expect(resolveModel(config(r), 'vendor/模型-X').maxOutputTokens).toBe(4);
  });

  // SPEC 3.1B, S1: an id with a non-ASCII letter still works, but it matches case-sensitively.
  it('an id with a non-ASCII capital: `École-x` hits ÉCOLE-X through the canonical branch, `école-x` does not', () => {
    const r = load({ models: { list: [{ id: 'ÉCOLE-X', contextWindow: 21 }] } });
    expect(r.diagnostics).toEqual([]);
    expect(resolveModel(config(r), 'ÉCOLE-X')).toMatchObject({ contextWindow: 21, entryMatch: 'raw' });
    expect(resolveModel(config(r), 'École-x')).toMatchObject({ contextWindow: 21, entryMatch: 'canonical', id: 'ÉCOLE-X' });
    expect(resolveModel(config(r), 'vendor/École-X')).toMatchObject({ contextWindow: 21, entryMatch: 'canonical' });
    const lower = resolveModel(config(r), 'école-x'); // é, U+00E9
    expect(lower.entryMatch).toBeNull();
    expect(lower.contextWindow).toBe(128000);
  });

  it('a family pattern with a non-ASCII capital is case-sensitive in the same way', () => {
    const r = load({ families: [{ match: 'ÉCOLE-*', contextWindow: 22 }] });
    expect(resolveModel(config(r), 'École-x').contextWindow).toBe(22); // pattern canon: École-*
    expect(resolveModel(config(r), 'école-x').contextWindow).toBe(128000);
  });

  it('the dotted capital I of Turkish and the Greek capitals are not lowercased at all', () => {
    const r = load({ models: { list: [{ id: 'istanbul' }, { id: 'ασ' }, { id: 'İSTANBUL' }, { id: 'ΣΑΣ' }] } });
    // İSTANBUL (U+0130) is not istanbul, and Greek capitals are not the small letters
    expect(resolveModel(config(r), 'İSTANBUL')).toMatchObject({ id: 'İSTANBUL', entryMatch: 'raw' });
    expect(resolveModel(config(r), 'İstanbul')).toMatchObject({ id: 'İSTANBUL', entryMatch: 'canonical' });
    expect(resolveModel(config(r), 'İstanbul').id).not.toBe('istanbul');
    expect(resolveModel(config(r), 'ΑΣ').entryMatch).toBeNull(); // ΑΣ is not the entry ασ
    expect(resolveModel(config(r), 'ΣΑΣ')).toMatchObject({ entryMatch: 'raw' });
    expect(resolveModel(config(r), 'σας').entryMatch).toBeNull(); // σας
    // and no capital I, dotted or dotless, folds to a plain i
    expect(resolveModel(config(r), 'ISTANBUL')).toMatchObject({ id: 'istanbul', entryMatch: 'canonical' }); // ASCII I does
  });

  it('whitespace of any kind in an id is refused; invisible non-whitespace is not', () => {
    for (const id of ['a b', 'a\u00a0b', 'a\u2003b', 'a\u3000b', 'a\ufeffb']) {
      expect(load({ models: { list: [{ id }] } }).diagnostics.some((d) => d.code === 'invalid-field'), JSON.stringify(id)).toBe(true);
    }
    expect(load({ models: { list: [{ id: 'a\u200bb' }] } }).diagnostics).toEqual([]);
  });

  it('control, bidi and zero-width characters in text that reaches a message or a path are made harmless', () => {
    const nasty = ['\u001b[2J\u001b[31m', '\u202e', '\u2066', '\u200b', '\u200f', '\u2028', '\u0085', '\ufeff', '\u0007'];
    const r = load({
      models: { list: [{ id: 'm', suports: 1, [`vend${nasty.join('')}or`]: 1 }] },
      families: [{ match: 'a', price: { in: 1, out: 2, [`ev${nasty.join('')}il`]: 1 } }],
    });
    expect(r.diagnostics.some((d) => d.code === 'unknown-key')).toBe(true);
    const text = r.diagnostics.map((d) => d.message + d.path).join('\n');
    for (const bad of nasty) expect(text.includes(bad), JSON.stringify(bad)).toBe(false);
    expect(text).toContain('ev');
  });
});

describe('empty arrays and objects', () => {
  it('everywhere the schema allows one', () => {
    const r = load({
      aliases: [],
      models: { list: [{ id: 'a', aliases: [], reasoning: { tiers: [], param: {} }, supports: {}, price: {}, outputFloor: {} }], endpoint: null },
      families: [],
      quirks: {},
      request: { body: {}, headers: {} },
      protocols: [{ ...protocol, headers: {}, preferredBy: [] }],
    });
    expect(r.diagnostics).toEqual([]);
    const m = resolveModel(config(r), 'a');
    expect(m.reasoning?.tiers).toEqual([]);
    expect(m.price).toBeUndefined();
    expect(m.supports.tools).toBe(true);
  });

  it('where the schema does not allow one: protocols [], match [], envKey []', () => {
    expect(load({ protocols: [] }).providers[0]!.disabled).not.toBeNull();
    expect(load({ envKey: [] }).providers[0]!.disabled).not.toBeNull();
    expect(load({ families: [{ match: [] }] }).diagnostics.some((d) => d.level === 'warning')).toBe(true);
    expect(config(load({ families: [{ match: [] }] })).families).toHaveLength(0);
  });

  it('an empty file, an empty providers list', () => {
    expect(parse('').fileValid).toBe(false);
    expect(parse('{"schemaVersion":1,"providers":[]}').providers).toEqual([]);
  });
});

describe('null wherever the schema allows it', () => {
  const nullEntry = {
    id: 'm',
    replacedBy: null,
    hidden: null,
    contextWindow: null,
    maxOutputTokens: null,
    requestTimeoutMs: null,
    outputFloor: { default: null, max: null },
    supports: { tools: null, images: null, parallelToolCalls: null, temperature: null, toolsOnChat: null, responses: null },
    reasoning: { tiers: null, maxSentAs: null, default: null, offWithTools: null, param: null },
    price: { in: null, out: null, cacheRead: null, cacheWrite: null, cacheReadRatio: null, cacheWriteRatio: null, longPrompt: null },
  };

  it('a model entry full of nulls loads without a single diagnostic and resolves to the defaults', () => {
    const r = load({ models: { list: [nullEntry], endpoint: null }, quirks: { maxOutputTokens: null }, families: [{ match: '*', ...JSON.parse(JSON.stringify({ ...nullEntry, id: undefined, replacedBy: undefined, hidden: undefined })) }] });
    expect(r.diagnostics).toEqual([]);
    const m = resolveModel(config(r), 'm');
    expect(m).toEqual({
      requestedId: 'm', canonicalId: 'm', entryMatch: 'raw', matchedFamilies: [0], id: 'm', name: 'm',
      contextWindow: 128000, requestTimeoutMs: 0,
      supports: { tools: true, images: false, parallelToolCalls: true, temperature: true, toolsOnChat: true, responses: false },
      reasoning: { tiers: [], maxSentAs: 'max', offWithTools: false },
    });
  });

  it('nulls in the entry unset what a family gave, member by member', () => {
    const family = { match: '*', contextWindow: 5, maxOutputTokens: 6, requestTimeoutMs: 7, outputFloor: { default: 1, max: 2 }, supports: { tools: false, temperature: false }, reasoning: { tiers: ['low', 'max'], default: 'low', offWithTools: true, maxSentAs: 'high' }, price: { in: 1, out: 2, cacheRead: 3, longPrompt: { over: 9, in: 8, out: 7 } } };
    const entry = { id: 'm', contextWindow: null, maxOutputTokens: null, requestTimeoutMs: null, outputFloor: { default: null }, supports: { tools: null }, reasoning: { tiers: null, default: null }, price: { cacheRead: null, longPrompt: null } };
    const r = load({ models: { list: [entry] }, families: [family] });
    expect(r.diagnostics).toEqual([]);
    const m = resolveModel(config(r), 'm');
    expect(m.contextWindow).toBe(128000);
    expect(m.maxOutputTokens).toBeUndefined();
    expect(m.requestTimeoutMs).toBe(0);
    expect(m.outputFloor).toEqual({ max: 2 });
    expect(m.supports.tools).toBe(true);
    expect(m.supports.temperature).toBe(false);
    expect(m.reasoning).toEqual({ tiers: [], maxSentAs: 'high', offWithTools: true });
    expect(m.price).toEqual({ in: 1, out: 2 });
  });

  it('and null at the whole-object level', () => {
    const family = { match: '*', outputFloor: { default: 1 }, supports: { tools: false }, reasoning: { tiers: ['low'] }, price: { in: 1, out: 2 } };
    const entry = { id: 'm', outputFloor: null, supports: null, reasoning: null, price: null };
    const m = resolveModel(config(load({ models: { list: [entry] }, families: [family] })), 'm');
    expect(m.outputFloor).toBeUndefined();
    expect(m.supports.tools).toBe(true);
    expect(m.reasoning).toBeUndefined();
    expect(m.price).toBeUndefined();
  });

  it('null where the schema does not allow it is reported, never thrown', () => {
    for (const patch of [{ id: null }, { name: null }, { protocols: null }, { kind: null }, { models: null }, { families: null }, { quirks: null }, { request: null }, { envKey: null }, { flatFee: null }, { defaultModel: null }, { description: null }]) {
      const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [protocol], ...patch }] });
      expect(() => parse(text)).not.toThrow();
      expect(parse(text).diagnostics.length, JSON.stringify(patch)).toBeGreaterThan(0);
    }
  });

  it('null inside the arrays the loader walks', () => {
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [null, { id: 'x', name: 'X', protocols: [null, protocol], models: { list: [null, { id: 'a' }] }, families: [null, { match: 'a' }] }] }));
    expect(r.providers[0]!.disabled?.code).toBe('invalid-provider');
    expect(r.providers[1]!.disabled).toBeNull();
    expect(config({ ...r, providers: [r.providers[1]!] } as ParseResult).models.list).toHaveLength(1);
  });
});

describe('selection with hostile protocol lists', () => {
  it('an empty provider, entries with weird preferredBy', () => {
    const model = resolveModel({}, 'm');
    expect(selectProtocol({ protocols: [] }, model, 'cli', { carriesTools: true })).toBeNull();
    const weird = { protocol: 'openai-chat' as const, baseUrl: 'https://x.example', preferredBy: 'cli' as unknown as string[] };
    expect(selectProtocol({ protocols: [weird] }, model, 'cli', { carriesTools: false })).toBe(weird);
  });
});
