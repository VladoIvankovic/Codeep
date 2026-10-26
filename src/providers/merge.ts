/**
 * Field-by-field merge of family and entry layers (SCHEMA 10) with the price
 * groups of 15.1. Pure: inputs are never modified and the result shares no
 * object with them. Objects are built without a prototype and keys are written
 * with setOwn, so a key such as `__proto__` is data and nothing else.
 */
import { MAX_DEPTH, cloneValue, hasOwn, isPlainObject, newObject, setOwn } from './util';
import type { PlainObject } from './util';

/** Fields of an entry that no other layer inherits (SCHEMA 10). Top level only. */
export const IDENTITY_KEYS: readonly string[] = ['match', 'id', 'name', 'description', 'aliases', 'replacedBy', 'hidden'];

/** The four price groups, each replaced as a unit (SCHEMA 15.1). */
export const PRICE_GROUPS: ReadonlyArray<readonly string[]> = [
  ['in', 'out'],
  ['cacheRead', 'cacheReadRatio'],
  ['cacheWrite', 'cacheWriteRatio'],
  ['longPrompt'],
];

function mergePriceInto(target: PlainObject, over: unknown): void {
  if (over === null) {
    delete target.price;
    return;
  }
  if (!isPlainObject(over)) return;
  const existing = hasOwn(target, 'price') ? target.price : undefined;
  const price = isPlainObject(existing) ? existing : newObject();
  for (const group of PRICE_GROUPS) {
    if (!group.some((key) => hasOwn(over, key))) continue;
    for (const key of group) delete price[key];
    for (const key of group) {
      if (hasOwn(over, key) && over[key] !== null && over[key] !== undefined) {
        setOwn(price, key, cloneValue(over[key]));
      }
    }
  }
  setOwn(target, 'price', price);
}

function apply(target: PlainObject, over: PlainObject, depth: number): void {
  for (const key of Object.keys(over)) {
    if (depth === 0 && IDENTITY_KEYS.includes(key)) continue;
    const value = over[key];
    if (depth === 0 && key === 'price') {
      mergePriceInto(target, value);
      continue;
    }
    if (value === null) {
      delete target[key];
      continue;
    }
    if (value === undefined) continue;
    if (isPlainObject(value)) {
      const current = hasOwn(target, key) ? target[key] : undefined;
      if (isPlainObject(current) && depth < MAX_DEPTH) {
        apply(current, value, depth + 1);
      } else if (depth < MAX_DEPTH) {
        // Assigning an object onto nothing (or onto a scalar) is a merge into {}: nulls inside it unset, not store.
        const fresh = newObject();
        apply(fresh, value, depth + 1);
        setOwn(target, key, fresh);
      }
      continue;
    }
    const copy = cloneValue(value);
    if (copy !== undefined) setOwn(target, key, copy);
  }
}

/**
 * `merge(base, over)` (SCHEMA 10): for each key of `over`, `null` deletes the
 * key, two plain objects merge recursively, anything else (scalar, array)
 * replaces. `price` merges by groups (15.1). The identity keys of an entry
 * (match, id, name, description, aliases, replacedBy, hidden) are skipped at
 * the top level. Returns a new object.
 */
export function merge(base: PlainObject, over: PlainObject): PlainObject {
  const out = cloneValue(base) as PlainObject;
  apply(out, over, 0);
  return out;
}
