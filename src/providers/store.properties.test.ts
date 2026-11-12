/**
 * The property of the writer (step 3.5b1 V1): for generated documents with unknown fields at every level, disabled providers, providers that are not even objects and keys
 * such as `__proto__`, `constructor` and `"7"`, every operation (a) leaves the elements it did not touch equal, (b) produces a text that parses again without new errors
 * for the touched provider, (c) serializes idempotently and (d) does not modify its input.
 *
 * The generator is in this file (it must not ship in the package).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { parse } from './loader';
import { applyOperation, indexOfProvider, sameJson, serialize } from './store';
import type { JsonRoot, Operation } from './store';

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8')).providers[0] as Record<string, unknown>;
const BASES = [fixture('zai.json'), fixture('claude.json')];

/** mulberry32: a small seeded generator, so a failing case can be replayed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rnd = () => number;
const pick = <T,>(rnd: Rnd, items: readonly T[]): T => items[Math.floor(rnd() * items.length)];
const chance = (rnd: Rnd, p: number): boolean => rnd() < p;

const ODD_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '0', '7', '42', 'ключ', '"q"', 'a b', 'x-future', 'extra', 'prototype', ''] as const;

/** Own data property, also for `__proto__` (what JSON.parse does). */
function put(object: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
}

function oddValue(rnd: Rnd, depth: number): unknown {
  const kind = Math.floor(rnd() * 7);
  if (kind === 0) return Math.floor(rnd() * 1000);
  if (kind === 1) return `v${Math.floor(rnd() * 100)}`;
  if (kind === 2) return null;
  if (kind === 3) return chance(rnd, 0.5);
  if (kind === 4 && depth < 3) return Array.from({ length: Math.floor(rnd() * 3) }, () => oddValue(rnd, depth + 1));
  if (depth < 3) {
    const out: Record<string, unknown> = {};
    for (let i = 0; i < Math.floor(rnd() * 3); i++) put(out, pick(rnd, ODD_KEYS), oddValue(rnd, depth + 1));
    return out;
  }
  return 'leaf';
}

/** Adds unknown fields with odd names to an object and, with some chance, to the objects inside it. */
function decorate(rnd: Rnd, value: unknown, depth = 0): void {
  if (depth > 3) return;
  if (Array.isArray(value)) {
    for (const item of value) decorate(rnd, item, depth + 1);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  const object = value as Record<string, unknown>;
  for (const key of Object.keys(object)) decorate(rnd, object[key], depth + 1);
  const extra = Math.floor(rnd() * 3);
  for (let i = 0; i < extra; i++) put(object, pick(rnd, ODD_KEYS), oddValue(rnd, 0));
}

function validProvider(rnd: Rnd, id: string): Record<string, unknown> {
  const base = JSON.parse(JSON.stringify(pick(rnd, BASES))) as Record<string, unknown>;
  base.id = id;
  base.name = `Provider ${id}`;
  if (chance(rnd, 0.4)) {
    base.protocols = [{ protocol: 'openai-chat', baseUrl: `https://${id.replace(/[^a-z0-9]/g, 'x')}.example/v1` }];
  }
  if (chance(rnd, 0.7)) decorate(rnd, base);
  return base;
}

/** A document element that is wrong in one of the ways the loader disables or flags. */
function brokenElement(rnd: Rnd, index: number): unknown {
  const kind = Math.floor(rnd() * 8);
  if (kind === 0) return Math.floor(rnd() * 100);
  if (kind === 1) return null;
  if (kind === 2) return [1, 2];
  if (kind === 3) return `text ${index}`;
  const valid = validProvider(rnd, `broken${index}`);
  if (kind === 4) { put(valid, 'apiKey', 'sk-test-0001'); return valid; }
  if (kind === 5) { delete valid.protocols; return valid; }
  if (kind === 6) { valid.protocols = [{ protocol: 'quantum', baseUrl: 'https://q.example' }]; return valid; }
  valid.id = 'Bad Id';
  return valid;
}

function genRoot(rnd: Rnd): JsonRoot {
  const count = Math.floor(rnd() * 7);
  const providers: unknown[] = [];
  const used = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (chance(rnd, 0.25)) { providers.push(brokenElement(rnd, i)); continue; }
    const id = chance(rnd, 0.15) && used.size > 0 ? pick(rnd, [...used]) : `p${i}-${Math.floor(rnd() * 90)}`;
    used.add(id);
    providers.push(validProvider(rnd, id));
  }
  const root: Record<string, unknown> = { schemaVersion: 1 };
  if (chance(rnd, 0.6)) decorate(rnd, root);
  put(root, 'providers', providers);
  // through JSON text, as a file arrives (this is also what puts integer keys first)
  return JSON.parse(JSON.stringify(root)) as JsonRoot;
}

function genOperation(rnd: Rnd, root: JsonRoot): Operation {
  const providers = root.providers as unknown[];
  const ids = providers.map((p) => (p !== null && typeof p === 'object' && !Array.isArray(p) && typeof (p as { id?: unknown }).id === 'string' ? (p as { id: string }).id : null)).filter((id): id is string => id !== null);
  const existing = (): string => (ids.length > 0 && chance(rnd, 0.9) ? pick(rnd, ids) : 'no-such-provider');
  const kind = Math.floor(rnd() * 4);
  if (kind === 0) {
    const id = chance(rnd, 0.85) ? `new${Math.floor(rnd() * 1000)}` : existing();
    return { kind: 'add', element: chance(rnd, 0.15) ? brokenElement(rnd, 99) : validProvider(rnd, id) };
  }
  if (kind === 1) {
    const id = existing();
    return { kind: 'replace', id, element: chance(rnd, 0.1) ? brokenElement(rnd, 98) : validProvider(rnd, chance(rnd, 0.05) ? 'other' : id) };
  }
  if (kind === 2) return { kind: 'remove', id: existing() };
  return { kind: 'set-base-url', id: existing(), protocolIndex: Math.floor(rnd() * 3), url: chance(rnd, 0.1) ? 'nonsense' : `https://moved${Math.floor(rnd() * 100)}.example/v1` };
}

/** Where the element that was at `index` before the operation is afterwards, or null for the touched one. */
function after(op: Operation, touched: number, index: number): number | null {
  if (op.kind === 'add') return index;
  if (op.kind === 'remove') return index === touched ? null : index > touched ? index - 1 : index;
  return index === touched ? null : index;
}

const SEEDS = 900;

describe('property: an operation changes the touched provider and nothing else', () => {
  it(`on ${SEEDS} generated documents`, () => {
    const outcomes = { ok: 0, refused: 0 } as Record<string, number>;
    const kinds = { add: 0, replace: 0, remove: 0, 'set-base-url': 0 } as Record<string, number>;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = rng(seed);
      const root = genRoot(rnd);
      const op = genOperation(rnd, root);
      const snapshot = JSON.stringify(root);
      const frozenCopy = JSON.parse(snapshot) as JsonRoot;
      const result = applyOperation(root, op);
      // (d) the input is not modified
      expect(JSON.stringify(root), `seed ${seed}: input modified`).toBe(snapshot);
      expect(sameJson(root, frozenCopy), `seed ${seed}: input changed`).toBe(true);
      if (!result.ok) { outcomes.refused++; continue; }
      outcomes.ok++;
      kinds[op.kind]++;

      const beforeList = root.providers as unknown[];
      const afterList = result.root.providers as unknown[];
      const touchedAt = op.kind === 'add' ? -1 : indexOfProvider(root, result.touchedId);

      // (a) every element that was not touched is the same JSON (keys, their order, odd keys included), and the root's other fields too
      for (let i = 0; i < beforeList.length; i++) {
        const to = after(op, touchedAt, i);
        if (to === null) continue;
        expect(sameJson(beforeList[i], afterList[to]), `seed ${seed}: element ${i} changed (${op.kind})`).toBe(true);
      }
      const rest = (r: JsonRoot): string[] => Object.keys(r).filter((k) => k !== 'providers');
      expect(rest(result.root), `seed ${seed}: root keys`).toEqual(rest(root));
      for (const key of rest(root)) expect(sameJson(root[key], result.root[key]), `seed ${seed}: root field ${key}`).toBe(true);
      if (op.kind === 'add') expect(afterList.length).toBe(beforeList.length + 1);
      if (op.kind === 'remove') expect(afterList.length).toBe(beforeList.length - 1);
      if (op.kind === 'replace' || op.kind === 'set-base-url') expect(afterList.length).toBe(beforeList.length);

      // set-base-url: putting the old address back restores the element exactly
      if (op.kind === 'set-base-url') {
        const old = ((beforeList[touchedAt] as { protocols: Array<{ baseUrl: string }> }).protocols)[op.protocolIndex].baseUrl;
        const back = applyOperation(result.root, { ...op, url: old });
        // the old address may have been a value the loader dislikes (a refusal is allowed), but when it is accepted the element is the original
        if (back.ok) expect(sameJson((back.root.providers as unknown[])[touchedAt], beforeList[touchedAt]), `seed ${seed}: set-base-url is not undone`).toBe(true);
      }

      // (b) the text parses again; the touched provider has no error and is not disabled; nothing else changed its state
      const parsed = parse(result.text, { client: 'cli' });
      expect(parsed.fileValid, `seed ${seed}: file valid`).toBe(true);
      expect(parsed.readOnly).toBe(false);
      if (op.kind !== 'remove') {
        const at = op.kind === 'add' ? afterList.length - 1 : touchedAt;
        expect(parsed.providers[at].id).toBe(result.touchedId);
        expect(parsed.providers[at].disabled, `seed ${seed}: touched provider disabled`).toBeNull();
        if (op.kind !== 'set-base-url') {
          const errors = parsed.diagnostics.filter((d) => d.level === 'error' && (d.path === `/providers/${at}` || d.path.startsWith(`/providers/${at}/`)));
          expect(errors, `seed ${seed}: errors under the touched provider`).toEqual([]);
        }
      }
      const was = parse(serialize(root), { client: 'cli' });
      for (let i = 0; i < beforeList.length; i++) {
        const to = after(op, touchedAt, i);
        if (to === null) continue;
        expect(parsed.providers[to].disabled?.code ?? null, `seed ${seed}: state of element ${i}`).toBe(was.providers[i].disabled?.code ?? null);
      }

      // (c) idempotent: parse then serialize then parse then serialize
      const once = serialize(parse(result.text, { client: 'cli' }).root);
      expect(once, `seed ${seed}: not idempotent`).toBe(result.text);
      expect(serialize(parse(once, { client: 'cli' }).root)).toBe(once);
      // and the returned root is the one the text says
      expect(sameJson(result.root, JSON.parse(result.text)), `seed ${seed}: root vs text`).toBe(true);
    }
    // the property is not vacuous: most generated operations succeed, every kind is exercised, and some are refused
    expect(outcomes.ok).toBeGreaterThan(SEEDS * 0.4);
    expect(outcomes.refused).toBeGreaterThan(10);
    for (const kind of Object.keys(kinds)) expect(kinds[kind], `kind ${kind} exercised`).toBeGreaterThan(30);
  }, 120_000);

  it('a refused operation leaves the root alone too, and says why without a value from the file', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = rng(seed * 7919);
      const root = genRoot(rnd);
      const snapshot = JSON.stringify(root);
      const op = genOperation(rnd, root);
      const result = applyOperation(root, op);
      expect(JSON.stringify(root)).toBe(snapshot);
      if (!result.ok) {
        expect(result.message.length).toBeGreaterThan(0);
        expect(result.message).not.toContain('sk-test-0001');
        expect(JSON.stringify(result.diagnostics ?? [])).not.toContain('sk-test-0001');
      }
    }
  });
});
