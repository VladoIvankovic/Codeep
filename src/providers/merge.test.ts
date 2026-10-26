import { describe, expect, it } from 'vitest';
import { IDENTITY_KEYS, PRICE_GROUPS, merge } from './index';

/** Plain copy for comparisons: merge returns null-prototype objects. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
const m = (base: object, over: object): unknown => plain(merge(base as Record<string, unknown>, over as Record<string, unknown>));

describe('merge (SCHEMA 10)', () => {
  it('a scalar or an array replaces', () => {
    expect(m({ a: 1, b: [1, 2] }, { a: 2, b: [3] })).toEqual({ a: 2, b: [3] });
  });

  it('null deletes the inherited key', () => {
    expect(m({ a: 1, b: 2 }, { a: null })).toEqual({ b: 2 });
    expect(m({ a: { x: 1 } }, { a: null })).toEqual({});
  });

  it('null on a key the base does not have does nothing', () => {
    expect(m({ a: 1 }, { zzz: null })).toEqual({ a: 1 });
  });

  it('two plain objects merge recursively, field by field', () => {
    expect(m({ r: { tiers: ['low'], default: 'low' } }, { r: { default: 'high', offWithTools: true } })).toEqual({
      r: { tiers: ['low'], default: 'high', offWithTools: true },
    });
  });

  it('null inside an object unsets only that member', () => {
    expect(m({ r: { tiers: ['low'], maxSentAs: 'max' } }, { r: { tiers: null } })).toEqual({ r: { maxSentAs: 'max' } });
  });

  it('an object over a scalar or over nothing is a merge into {}: nulls inside it unset instead of being stored', () => {
    expect(m({}, { r: { a: 1, b: null } })).toEqual({ r: { a: 1 } });
    expect(m({ r: 5 }, { r: { a: 1, b: null } })).toEqual({ r: { a: 1 } });
  });

  it('a scalar or array over an object replaces it', () => {
    expect(m({ r: { a: 1 } }, { r: 'shape' })).toEqual({ r: 'shape' });
    expect(m({ r: { a: 1 } }, { r: [1] })).toEqual({ r: [1] });
  });

  it('skips the identity keys at the top level, and only there', () => {
    const over = Object.fromEntries(IDENTITY_KEYS.map((k) => [k, 'x']));
    expect(m({ a: 1 }, over)).toEqual({ a: 1 });
    expect(m({ nested: {} }, { nested: { id: 'kept', name: 'kept' } })).toEqual({ nested: { id: 'kept', name: 'kept' } });
  });

  // Review M16: the list comes from the code, so a test built on IDENTITY_KEYS cannot notice a name dropped from it.
  it('the identity keys are exactly the seven of SCHEMA 10, and none of them is inherited', () => {
    const named = ['match', 'id', 'name', 'description', 'aliases', 'replacedBy', 'hidden'];
    expect([...IDENTITY_KEYS].sort()).toEqual([...named].sort());
    for (const key of named) {
      expect(m({ a: 1 }, { [key]: 'x' }), key).toEqual({ a: 1 });
      expect(m({ a: 1, [key]: 'kept' }, { [key]: null }), key).toEqual({ a: 1, [key]: 'kept' }); // not even unset
    }
  });

  it('does not modify its arguments', () => {
    const base = Object.freeze({ a: Object.freeze({ x: 1 }), p: Object.freeze({ in: 1, out: 2 }) });
    const over = Object.freeze({ a: Object.freeze({ y: 2 }), p: Object.freeze({ in: 5, out: 6 }) });
    expect(m(base, over)).toEqual({ a: { x: 1, y: 2 }, p: { in: 5, out: 6 } });
    expect(base).toEqual({ a: { x: 1 }, p: { in: 1, out: 2 } });
  });

  it('the result shares no object or array with its inputs', () => {
    const base = { a: { list: [1] } };
    const over = { b: { list: [2] } };
    const out = merge(base, over) as { a: { list: number[] }; b: { list: number[] } };
    out.a.list.push(99);
    out.b.list.push(99);
    expect(base.a.list).toEqual([1]);
    expect(over.b.list).toEqual([2]);
  });

  it('writes a key called __proto__ as data, never as a prototype', () => {
    const over = JSON.parse('{"__proto__": {"polluted": true}, "x": {"__proto__": {"deep": 1}}}');
    const out = merge({}, over) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBeNull();
    expect(Object.keys(out)).toContain('__proto__');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).deep).toBeUndefined();
  });

  it('keys named constructor and prototype are data too', () => {
    const out = merge({}, { constructor: { a: 1 }, prototype: 2 }) as Record<string, unknown>;
    expect(plain(out)).toEqual({ constructor: { a: 1 }, prototype: 2 });
  });

  it('stops copying beyond a fixed depth instead of overflowing the stack', () => {
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 100_000; i++) deep = { n: deep };
    expect(() => merge({}, deep)).not.toThrow();
    expect(() => merge(deep, {})).not.toThrow();
  });
});

describe('price groups (SCHEMA 15.1)', () => {
  const base = { price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 1.25, longPrompt: { over: 10, in: 3, out: 4 } } };

  it('the four groups are base, read, write and longPrompt', () => {
    expect(PRICE_GROUPS).toEqual([['in', 'out'], ['cacheRead', 'cacheReadRatio'], ['cacheWrite', 'cacheWriteRatio'], ['longPrompt']]);
  });

  it('a layer that sets any member of a group replaces the whole group, and only that group', () => {
    expect(m(base, { price: { in: 5, out: 6 } })).toEqual({
      price: { in: 5, out: 6, cacheRead: 0.1, cacheWrite: 1.25, longPrompt: { over: 10, in: 3, out: 4 } },
    });
    // setting only the ratio drops the absolute read rate of the same group
    expect(m(base, { price: { cacheReadRatio: 0.2 } })).toEqual({
      price: { in: 1, out: 2, cacheReadRatio: 0.2, cacheWrite: 1.25, longPrompt: { over: 10, in: 3, out: 4 } },
    });
    expect(m(base, { price: { cacheWrite: 7 } })).toEqual({
      price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 7, longPrompt: { over: 10, in: 3, out: 4 } },
    });
  });

  it('longPrompt is replaced as a unit, never merged member by member', () => {
    expect(m(base, { price: { longPrompt: { over: 99, in: 9, out: 9 } } })).toEqual({
      price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 1.25, longPrompt: { over: 99, in: 9, out: 9 } },
    });
  });

  it('null on a group member removes it; null for the whole longPrompt removes the group', () => {
    expect(m(base, { price: { longPrompt: null } })).toEqual({ price: { in: 1, out: 2, cacheRead: 0.1, cacheWrite: 1.25 } });
    expect(m(base, { price: { cacheRead: null } })).toEqual({ price: { in: 1, out: 2, cacheWrite: 1.25, longPrompt: { over: 10, in: 3, out: 4 } } });
    expect(m(base, { price: { in: null, out: null } })).toEqual({ price: { cacheRead: 0.1, cacheWrite: 1.25, longPrompt: { over: 10, in: 3, out: 4 } } });
  });

  it('price: null removes the whole price', () => {
    expect(m(base, { price: null })).toEqual({});
  });

  it('a family can give a ratio while an entry gives only in/out', () => {
    const family = { price: { cacheReadRatio: 0.2 } };
    const entry = { price: { in: 3, out: 6 } };
    expect(m(merge({}, family), entry)).toEqual({ price: { cacheReadRatio: 0.2, in: 3, out: 6 } });
  });

  it('price over no price starts a price; a non-object price layer is ignored', () => {
    expect(m({}, { price: { in: 1, out: 2 } })).toEqual({ price: { in: 1, out: 2 } });
    expect(m({ price: { in: 1, out: 2 } }, { price: 'free' })).toEqual({ price: { in: 1, out: 2 } });
    expect(m({ price: { in: 1, out: 2 } }, { price: [] })).toEqual({ price: { in: 1, out: 2 } });
  });

  it('does not treat a nested "price" key as special', () => {
    expect(m({ x: { price: { in: 1 } } }, { x: { price: { out: 2 } } })).toEqual({ x: { price: { in: 1, out: 2 } } });
  });
});
