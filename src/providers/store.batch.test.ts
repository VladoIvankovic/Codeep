/**
 * What step 3.5b2 adds to the pure half of the writer (store.ts): `remove-at` (the way to the second of two elements with one id, review C-CV3), `batch` (one result for many
 * operations, all or nothing, review C-CV6), `rawProtocolIndex` (the raw position of the entry the loader keeps, review C-CV4), and `touchedElement` for both new kinds.
 * The properties of 3.5b1 (store.properties.test.ts) are extended to batches on generated documents: a batch of operations that all pass has exactly the outcome of the same
 * operations applied one by one; one refused operation refuses the batch and names it; the input is never modified; the text is idempotent.
 * The generator is in this file (it must not ship in the package).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { parse } from './loader';
import { applyOperation, MAX_BATCH, rawProtocolIndex, removeAt, sameJson, serialize, touchedElement } from './store';
import type { JsonRoot, Operation, SingleOperation } from './store';

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8')).providers[0] as Record<string, unknown>;
const BASES = [fixture('zai.json'), fixture('claude.json')];

const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toUpperCase(),
  protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id.replace(/[^a-z0-9]/g, 'x')}.example/v1` }],
  ...extra,
});
const rootOf = (...providers: unknown[]): JsonRoot => JSON.parse(JSON.stringify({ schemaVersion: 1, providers })) as JsonRoot;
const idsIn = (root: JsonRoot): unknown[] => (root.providers as Array<{ id?: unknown }>).map((p) => (p !== null && typeof p === 'object' ? p.id : p));
const states = (text: string): string[] => parse(text, { client: 'cli' }).providers.map((p) => `${p.id ?? '-'}:${p.disabled?.code ?? 'ok'}`);

describe('remove-at: the element at a raw position, only when it carries the id the caller saw there', () => {
  // a file where `twin` appears twice: the first one is the provider in use, the second is a disabled duplicate that no operation of 3.5b1 could reach
  const twins = (): JsonRoot => rootOf(provider('a'), provider('twin'), provider('b'), provider('twin', { name: 'Shadow' }), { id: 'dead', name: 'D', protocols: [] });

  it('removes the shadowed duplicate (nothing else changes state), and only that element', () => {
    const root = twins();
    const result = applyOperation(root, { kind: 'remove-at', index: 3, id: 'twin' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(idsIn(result.root)).toEqual(['a', 'twin', 'b', 'dead']);
    expect((result.root.providers as Array<{ name: string }>)[1].name).toBe('TWIN'); // the one in use stayed
    expect(states(result.text)).toEqual(['a:ok', 'twin:ok', 'b:ok', 'dead:invalid-field']);
    expect(result.touchedId).toBe('twin');
    expect(result.touchedIds).toEqual(['twin']);
    expect(result.warnings).toEqual([]);
  });

  it('removing the FIRST of the two is still refused (the later one would take over): the way out is to remove the later one first', () => {
    const root = twins();
    const first = applyOperation(root, { kind: 'remove-at', index: 1, id: 'twin' });
    expect(first).toMatchObject({ ok: false, code: 'neighbour-changed' });
    // and `remove` by id (the first element with the id) the same, as in 3.5b1
    expect(applyOperation(root, { kind: 'remove', id: 'twin' })).toMatchObject({ ok: false, code: 'neighbour-changed' });
    // after the shadow is gone the first one can go
    const shadowGone = applyOperation(root, { kind: 'remove-at', index: 3, id: 'twin' });
    expect(shadowGone.ok).toBe(true);
    if (!shadowGone.ok) return;
    const both = applyOperation(shadowGone.root, { kind: 'remove-at', index: 1, id: 'twin' });
    expect(both.ok).toBe(true);
    if (both.ok) expect(idsIn(both.root)).toEqual(['a', 'b', 'dead']);
  });

  it('a stale position is refused and nothing is removed: another id there, past the end, negative, not an integer, an element without a text id', () => {
    const root = rootOf(provider('a'), 7, provider('b'), { id: 42, name: 'n', protocols: [] });
    for (const [index, id] of [[0, 'b'], [2, 'a'], [9, 'a'], [-1, 'a'], [1.5, 'b'], [Number.NaN, 'a'], [1, '7'], [3, '42'], [0, '']] as const) {
      const result = applyOperation(root, { kind: 'remove-at', index, id });
      expect(result, `${index} ${id}`).toMatchObject({ ok: false, code: 'position-mismatch' });
      if (!result.ok) expect(result.message).toMatch(/list the providers again/);
    }
    expect(removeAt(root, 2, 'b').ok).toBe(true);
    expect(idsIn(root)).toEqual(['a', 7, 'b', 42]); // the input is never modified
  });

  it('the refusal does not carry a hostile id raw (escape, bidi, line separator)', () => {
    const hostile = 'x\u001b]52;c;QUFB\u0007\u202e\u2028y';
    const result = applyOperation(rootOf(provider('a')), { kind: 'remove-at', index: 0, id: hostile });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      for (const ch of ['\u001b', '\u0007', '\u202e', '\u2028']) expect(result.message).not.toContain(ch);
    }
  });

  it('touchedElement of remove-at is the element AT the position (not the first one with that id)', () => {
    const root = twins();
    expect((touchedElement(root, { kind: 'remove-at', index: 3, id: 'twin' }) as { name: string }).name).toBe('Shadow');
    expect(touchedElement(root, { kind: 'remove-at', index: 9, id: 'twin' })).toBeUndefined();
    expect(touchedElement(root, { kind: 'remove-at', index: 1.5, id: 'twin' })).toBeUndefined();
  });
});

describe('batch: in order, every step checked, one result, all or nothing', () => {
  it('three adds give the text of the three adds applied one by one; touchedIds in order', () => {
    const root = rootOf(provider('a'));
    const ops: SingleOperation[] = [{ kind: 'add', element: provider('x') }, { kind: 'add', element: provider('y') }, { kind: 'add', element: provider('z') }];
    const batch = applyOperation(root, { kind: 'batch', operations: ops });
    let current = root;
    for (const op of ops) {
      const single = applyOperation(current, op);
      expect(single.ok).toBe(true);
      if (single.ok) current = single.root;
    }
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.text).toBe(serialize(current));
    expect(idsIn(batch.root)).toEqual(['a', 'x', 'y', 'z']);
    expect(batch.touchedIds).toEqual(['x', 'y', 'z']);
    expect(batch.touchedId).toBe('x');
    expect(idsIn(root)).toEqual(['a']);
  });

  it('one refused step refuses the whole batch, says which one, and the root is untouched', () => {
    const root = rootOf(provider('a'));
    const before = JSON.stringify(root);
    const ops: SingleOperation[] = [
      { kind: 'add', element: provider('x') },
      { kind: 'add', element: provider('y', { apiKey: 'sk-test-batch-0001' }) },
      { kind: 'add', element: provider('z') },
    ];
    const result = applyOperation(root, { kind: 'batch', operations: ops });
    expect(result).toMatchObject({ ok: false, code: 'invalid-result', step: 1 });
    if (!result.ok) expect(result.message).not.toContain('sk-test-batch-0001');
    expect(JSON.stringify(root)).toBe(before);
    // a duplicate inside the batch is the second step's own refusal
    expect(applyOperation(root, { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'add', element: provider('x') }] }))
      .toMatchObject({ ok: false, code: 'duplicate-id', step: 1 });
    // a later step that would break what an earlier one added is refused too
    expect(applyOperation(root, { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'set-base-url', id: 'x', protocolIndex: 0, url: 'not a url' }] }))
      .toMatchObject({ ok: false, step: 1 });
  });

  it('an empty batch, one over the limit and a batch inside a batch are refused', () => {
    const root = rootOf(provider('a'));
    expect(applyOperation(root, { kind: 'batch', operations: [] })).toMatchObject({ ok: false, code: 'bad-batch' });
    const many: SingleOperation[] = Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ kind: 'add', element: provider(`n${i}`) }));
    expect(applyOperation(root, { kind: 'batch', operations: many })).toMatchObject({ ok: false, code: 'bad-batch' });
    expect(MAX_BATCH).toBe(100);
    const nested = { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'batch', operations: [] }] } as unknown as Operation;
    expect(applyOperation(root, nested)).toMatchObject({ ok: false, code: 'bad-batch', step: 1 });
    const notAList = { kind: 'batch', operations: 'add' } as unknown as Operation;
    expect(applyOperation(root, notAList)).toMatchObject({ ok: false, code: 'bad-batch' });
  });

  it('100 operations are allowed when the file can hold the result; the 101st provider is refused as in a single add', () => {
    const empty = rootOf();
    const hundred: SingleOperation[] = Array.from({ length: 100 }, (_, i) => ({ kind: 'add', element: provider(`n${i}`) }));
    const ok = applyOperation(empty, { kind: 'batch', operations: hundred });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect((ok.root.providers as unknown[]).length).toBe(100);
    const full = rootOf(provider('a'));
    expect(applyOperation(full, { kind: 'batch', operations: hundred })).toMatchObject({ ok: false, code: 'too-many-providers', step: 99 });
  }, 60_000);

  it('the elements are carried through removes and adds: a removed shadow, then an add, keeps a later disabled element as it was', () => {
    // dead is disabled before and after; after the remove-at it moves from #4 to #3 and the add puts z behind it
    const root = rootOf(provider('a'), provider('twin'), provider('b'), provider('twin', { name: 'Shadow' }), { id: 'dead', name: 'D', protocols: [] });
    const result = applyOperation(root, { kind: 'batch', operations: [{ kind: 'remove-at', index: 3, id: 'twin' }, { kind: 'add', element: provider('z') }, { kind: 'remove', id: 'a' }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(idsIn(result.root)).toEqual(['twin', 'b', 'dead', 'z']);
    expect(states(result.text)).toEqual(['twin:ok', 'b:ok', 'dead:invalid-field', 'z:ok']);
    expect(result.touchedIds).toEqual(['twin', 'z', 'a']);
    expect(sameJson((result.root.providers as unknown[])[2], (root.providers as unknown[])[4])).toBe(true);
  });

  it('an add and a remove of the same id in one batch leave the file as it was (one touched id)', () => {
    const root = rootOf(provider('a'), provider('b'));
    const result = applyOperation(root, { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'remove', id: 'x' }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(serialize(root));
    expect(result.touchedIds).toEqual(['x']);
  });

  it('the warnings of a batch are those of the touched providers that are in the result', () => {
    const root = rootOf(provider('a'));
    const insecure = provider('plain', { protocols: [{ protocol: 'openai-chat', baseUrl: 'http://plain.example/v1' }] });
    const result = applyOperation(root, { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'add', element: insecure }] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.map((w) => w.code)).toEqual(['insecure-url']);
    expect(result.warnings[0].path.startsWith('/providers/2/')).toBe(true);
  });

  it('touchedElement of a batch lists the element of every step as it is in the given root', () => {
    const root = rootOf(provider('a'), provider('b'));
    const op: Operation = { kind: 'batch', operations: [{ kind: 'remove', id: 'b' }, { kind: 'add', element: provider('a') }, { kind: 'remove-at', index: 0, id: 'a' }] };
    expect(touchedElement(root, op)).toEqual([(root.providers as unknown[])[1], (root.providers as unknown[])[0], (root.providers as unknown[])[0]]);
  });
});

describe('rawProtocolIndex: the raw position of the entry the loader keeps for a protocol', () => {
  const entry = (protocol: string, host: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ protocol, baseUrl: `https://${host}.example/v1`, ...extra });

  it('the first entry of that protocol, by exact name', () => {
    const raw = provider('p', { protocols: [entry('anthropic', 'a'), entry('openai-chat', 'b'), entry('openai-responses', 'c')] });
    expect(rawProtocolIndex(raw, 'openai-chat')).toBe(1);
    expect(rawProtocolIndex(raw, 'anthropic')).toBe(0);
    expect(rawProtocolIndex(raw, 'openai-responses')).toBe(2);
    expect(rawProtocolIndex(raw, 'gemini')).toBeNull();
    expect(rawProtocolIndex(raw, 'OPENAI-CHAT')).toBeNull();
    expect(rawProtocolIndex(raw, 'openai')).toBeNull();
  });

  it('a protocol this client does not know has no entry the loader keeps: null, so a command never edits a skipped entry (review E-1)', () => {
    const raw = provider('p', { protocols: [entry('openai-chat', 'a'), { protocol: 'future-proto', baseUrl: 'https://f.example/v1' }] });
    expect(rawProtocolIndex(raw, 'future-proto')).toBeNull();
    expect(rawProtocolIndex(raw, 'openai-chat')).toBe(0);
  });

  it('an EARLIER entry of the same protocol that the loader skips (bad address, credential literal, bad header) is not the one: the later valid entry is', () => {
    const cases: unknown[] = [
      entry('openai-chat', 'x', { baseUrl: 'ftp://nowhere' }),
      entry('openai-chat', 'x', { baseUrl: 'https://user:pw@x.example/v1' }),
      entry('openai-chat', 'x', { headers: { Authorization: 'Bearer sk-test-literal-0001' } }),
      entry('openai-chat', 'x', { headers: { 'X-Ok': 'a\r\nb' } }),
      entry('openai-chat', 'x', { auth: 'magic' }),
      7,
      'text',
    ];
    for (const broken of cases) {
      const raw = provider('p', { protocols: [entry('anthropic', 'a'), broken, entry('openai-chat', 'good')] });
      expect(rawProtocolIndex(raw, 'openai-chat'), JSON.stringify(broken)).toBe(2);
    }
  });

  it('a LATER duplicate of a protocol is skipped by the loader: the first one is the entry in use', () => {
    const raw = provider('p', { protocols: [entry('openai-chat', 'first'), entry('openai-chat', 'second')] });
    expect(rawProtocolIndex(raw, 'openai-chat')).toBe(0);
    // and the loader agrees: the loaded entry is the first
    const loaded = parse(serialize({ schemaVersion: 1, providers: [raw] }), { client: 'cli' }).providers[0];
    expect(loaded.config?.protocols[0].baseUrl).toBe('https://first.example/v1');
  });

  it('the position always points at the entry whose address the loader reports (checked over every template-like provider of the fixtures)', () => {
    for (const base of BASES) {
      for (const loaded of parse(serialize({ schemaVersion: 1, providers: [base] }), { client: 'cli' }).providers[0].config?.protocols ?? []) {
        const at = rawProtocolIndex(base, loaded.protocol);
        expect(at).not.toBeNull();
        const raw = (base.protocols as Array<{ baseUrl: string }>)[at as number];
        expect(raw.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')).toBe(loaded.baseUrl.replace(/\/v1$/, ''));
      }
    }
  });

  it('null for what is not a provider element', () => {
    for (const raw of [null, 7, 'p', [], {}, { protocols: 'x' }, { protocols: [entry('openai-chat', 'a')] }]) {
      const at = rawProtocolIndex(raw, 'openai-chat');
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray((raw as { protocols?: unknown }).protocols)) expect(at).toBe(0);
      else expect(at).toBeNull();
    }
    expect(rawProtocolIndex(provider('p'), undefined as unknown as string)).toBeNull();
  });
});

// ---------------------------------------------------------------- property over generated documents

/** mulberry32, as in store.properties.test.ts, so a failing case can be replayed. */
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
const ODD_KEYS = ['__proto__', 'constructor', 'toString', '0', '7', 'x-future', 'extra', 'prototype', ''] as const;
function put(object: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
}
function decorate(rnd: Rnd, value: unknown, depth = 0): void {
  if (depth > 2 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) { for (const item of value) decorate(rnd, item, depth + 1); return; }
  const object = value as Record<string, unknown>;
  for (const key of Object.keys(object)) decorate(rnd, object[key], depth + 1);
  for (let i = 0; i < Math.floor(rnd() * 2); i++) put(object, pick(rnd, ODD_KEYS), chance(rnd, 0.5) ? `v${Math.floor(rnd() * 9)}` : { n: Math.floor(rnd() * 9) });
}
function validProvider(rnd: Rnd, id: string): Record<string, unknown> {
  const base = JSON.parse(JSON.stringify(pick(rnd, BASES))) as Record<string, unknown>;
  base.id = id;
  base.name = `Provider ${id}`;
  if (chance(rnd, 0.5)) base.protocols = [{ protocol: 'openai-chat', baseUrl: `https://${id.replace(/[^a-z0-9]/g, 'x')}.example/v1` }];
  if (chance(rnd, 0.5)) decorate(rnd, base);
  return base;
}
function brokenElement(rnd: Rnd, index: number): unknown {
  const kind = Math.floor(rnd() * 6);
  if (kind === 0) return Math.floor(rnd() * 100);
  if (kind === 1) return null;
  const valid = validProvider(rnd, `broken${index}`);
  if (kind === 2) { put(valid, 'apiKey', 'sk-test-0001'); return valid; }
  if (kind === 3) { delete valid.protocols; return valid; }
  if (kind === 4) { valid.protocols = [{ protocol: 'quantum', baseUrl: 'https://q.example' }]; return valid; }
  valid.id = 'Bad Id';
  return valid;
}
function genRoot(rnd: Rnd): JsonRoot {
  const providers: unknown[] = [];
  const used: string[] = [];
  for (let i = 0; i < Math.floor(rnd() * 7); i++) {
    if (chance(rnd, 0.2)) { providers.push(brokenElement(rnd, i)); continue; }
    // duplicates on purpose: remove-at of a shadowed one must be reachable
    const id = chance(rnd, 0.25) && used.length > 0 ? pick(rnd, used) : `p${i}-${Math.floor(rnd() * 90)}`;
    used.push(id);
    providers.push(validProvider(rnd, id));
  }
  const root: Record<string, unknown> = { schemaVersion: 1 };
  if (chance(rnd, 0.5)) decorate(rnd, root);
  put(root, 'providers', providers);
  return JSON.parse(JSON.stringify(root)) as JsonRoot;
}
function genOperation(rnd: Rnd, root: JsonRoot): SingleOperation {
  const providers = root.providers as unknown[];
  const idAt = (i: number): string | null => {
    const p = providers[i];
    return p !== null && typeof p === 'object' && !Array.isArray(p) && typeof (p as { id?: unknown }).id === 'string' ? (p as { id: string }).id : null;
  };
  const ids = providers.map((_, i) => idAt(i)).filter((id): id is string => id !== null);
  const existing = (): string => (ids.length > 0 && chance(rnd, 0.9) ? pick(rnd, ids) : 'no-such-provider');
  const kind = Math.floor(rnd() * 5);
  if (kind === 0) return { kind: 'add', element: chance(rnd, 0.1) ? brokenElement(rnd, 99) : validProvider(rnd, chance(rnd, 0.9) ? `new${Math.floor(rnd() * 1000)}` : existing()) };
  if (kind === 1) { const id = existing(); return { kind: 'replace', id, element: validProvider(rnd, id) }; }
  if (kind === 2) return { kind: 'remove', id: existing() };
  if (kind === 3) {
    const index = providers.length > 0 ? Math.floor(rnd() * providers.length) : 0;
    return { kind: 'remove-at', index, id: chance(rnd, 0.85) ? (idAt(index) ?? 'nothing') : existing() };
  }
  return { kind: 'set-base-url', id: existing(), protocolIndex: Math.floor(rnd() * 2), url: chance(rnd, 0.1) ? 'nonsense' : `https://moved${Math.floor(rnd() * 100)}.example/v1` };
}

const SEEDS = 500;

describe('property: a batch is the same as its operations one by one; one refusal refuses all', () => {
  it(`on ${SEEDS} generated documents with 1 to 5 operations each`, () => {
    const counts = { allPassed: 0, refused: 0, removeAt: 0, removeAtOk: 0 };
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rnd = rng(seed * 104729);
      const root = genRoot(rnd);
      const snapshot = JSON.stringify(root);
      const ops: SingleOperation[] = [];
      let current = root;
      let refusedAt = -1;
      let refusal: string | null = null;
      const length = 1 + Math.floor(rnd() * 5);
      for (let k = 0; k < length; k++) {
        const op = genOperation(rnd, current);
        ops.push(op);
        if (op.kind === 'remove-at') counts.removeAt++;
        const single = applyOperation(current, op);
        if (!single.ok) { refusedAt = k; refusal = single.code; break; }
        if (op.kind === 'remove-at') counts.removeAtOk++;
        current = single.root;
      }
      const batch = applyOperation(root, { kind: 'batch', operations: ops });
      expect(JSON.stringify(root), `seed ${seed}: input modified`).toBe(snapshot);
      if (refusedAt >= 0) {
        counts.refused++;
        expect(batch, `seed ${seed}: one refusal refuses the batch`).toMatchObject({ ok: false, code: refusal, step: refusedAt });
        continue;
      }
      counts.allPassed++;
      expect(batch.ok, `seed ${seed}: all steps pass, the batch passes`).toBe(true);
      if (!batch.ok) continue;
      expect(batch.text, `seed ${seed}: the same text as one by one`).toBe(serialize(current));
      expect(sameJson(batch.root, current)).toBe(true);
      const parsed = parse(batch.text, { client: 'cli' });
      expect(parsed.fileValid).toBe(true);
      // idempotent
      expect(serialize(parse(batch.text, { client: 'cli' }).root)).toBe(batch.text);
      // root fields other than providers are the same
      for (const key of Object.keys(root).filter((k) => k !== 'providers')) expect(sameJson(root[key], batch.root[key]), `seed ${seed}: root field ${key}`).toBe(true);
    }
    expect(counts.allPassed).toBeGreaterThan(SEEDS * 0.25);
    expect(counts.refused).toBeGreaterThan(20);
    expect(counts.removeAtOk).toBeGreaterThan(20);
  }, 120_000);
});
