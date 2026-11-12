import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { parse } from './loader';
import {
  addProvider,
  applyOperation,
  indexOfProvider,
  jsonProblem,
  removeProvider,
  replaceProvider,
  rootOf,
  sameJson,
  serialize,
  setProtocolBaseUrl,
  touchedElement,
} from './store';
import type { JsonRoot, Operation } from './store';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
const zai = JSON.parse(fixture('zai.json')).providers[0] as Record<string, unknown>;
const claude = JSON.parse(fixture('claude.json')).providers[0] as Record<string, unknown>;

const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toUpperCase(),
  protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example/v1` }],
  ...extra,
});
const rootOfText = (text: string): JsonRoot => JSON.parse(text) as JsonRoot;
const make = (providers: unknown[], extra: Record<string, unknown> = {}): JsonRoot => rootOfText(JSON.stringify({ schemaVersion: 1, ...extra, providers }));
const list = (root: JsonRoot): unknown[] => root.providers as unknown[];

describe('the pure operations (SCHEMA 1 "Writing", "Unknown fields", "Disabled entries")', () => {
  it('add puts the provider at the end and leaves the input alone', () => {
    const root = make([provider('a')]);
    const before = JSON.stringify(root);
    const result = addProvider(root, provider('b'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(list(result.root).map((p) => (p as { id: string }).id)).toEqual(['a', 'b']);
    expect(JSON.stringify(root)).toBe(before);
    expect(result.root).not.toBe(root);
  });

  it('add refuses an id the file has (a disabled provider counts), a missing id and the 101st provider', () => {
    const root = make([provider('a'), { id: 'broken' }]);
    expect(addProvider(root, provider('a'))).toMatchObject({ ok: false, code: 'duplicate-id' });
    expect(addProvider(root, provider('broken'))).toMatchObject({ ok: false, code: 'duplicate-id' });
    expect(addProvider(root, { name: 'x' })).toMatchObject({ ok: false, code: 'bad-element' });
    expect(addProvider(root, 5)).toMatchObject({ ok: false, code: 'bad-element' });
    const full = make(Array.from({ length: 100 }, (_, i) => provider(`p${i}`)));
    expect(addProvider(full, provider('one-too-many'))).toMatchObject({ ok: false, code: 'too-many-providers' });
    expect(addProvider(make(Array.from({ length: 99 }, (_, i) => provider(`p${i}`))), provider('last')).ok).toBe(true);
  });

  it('replace keeps the place in the list and refuses another id or an absent one', () => {
    const root = make([provider('a'), provider('b'), provider('c')]);
    const result = replaceProvider(root, 'b', provider('b', { description: 'new' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(list(result.root).map((p) => (p as { id: string }).id)).toEqual(['a', 'b', 'c']);
    expect((list(result.root)[1] as { description: string }).description).toBe('new');
    expect(replaceProvider(root, 'b', provider('z'))).toMatchObject({ ok: false, code: 'id-changed' });
    expect(replaceProvider(root, 'q', provider('q'))).toMatchObject({ ok: false, code: 'not-found' });
  });

  it('remove takes the first element that carries the id, and nothing else', () => {
    const root = make([provider('a'), provider('b'), provider('c')]);
    const result = removeProvider(root, 'b');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(list(result.root).map((p) => (p as { id: string }).id)).toEqual(['a', 'c']);
    expect(removeProvider(root, 'nope')).toMatchObject({ ok: false, code: 'not-found' });
  });

  it('set-base-url changes one string of one raw protocol entry and nothing else', () => {
    const root = make([zai]);
    const result = setProtocolBaseUrl(root, 'z.ai', 1, 'https://proxy.example/anthropic');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const edited = list(result.root)[0] as { protocols: Array<Record<string, unknown>> };
    expect(edited.protocols[1].baseUrl).toBe('https://proxy.example/anthropic');
    // put the old address back and the provider is the original again, key order included
    const back = setProtocolBaseUrl(result.root, 'z.ai', 1, (zai.protocols as Array<Record<string, unknown>>)[1].baseUrl as string);
    expect(back.ok && sameJson(back.root, root)).toBe(true);
    expect(setProtocolBaseUrl(root, 'z.ai', 2, 'https://x.example')).toMatchObject({ ok: false, code: 'bad-protocol-index' });
    expect(setProtocolBaseUrl(root, 'z.ai', -1, 'https://x.example')).toMatchObject({ ok: false, code: 'bad-protocol-index' });
    expect(setProtocolBaseUrl(root, 'z.ai', 0.5, 'https://x.example')).toMatchObject({ ok: false, code: 'bad-protocol-index' });
    expect(setProtocolBaseUrl(root, 'z.ai', 0, '')).toMatchObject({ ok: false, code: 'bad-url' });
    expect(setProtocolBaseUrl(root, 'q', 0, 'https://x.example')).toMatchObject({ ok: false, code: 'not-found' });
  });

  it('the position of set-base-url is the RAW one: an invalid entry before it still counts', () => {
    const doc = provider('a', { protocols: [{ protocol: 'quantum', baseUrl: 'https://q.example' }, { protocol: 'openai-chat', baseUrl: 'https://a.example/v1' }] });
    const root = make([doc]);
    const result = applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 1, url: 'https://b.example/v1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const edited = (list(result.root)[0] as { protocols: Array<Record<string, unknown>> }).protocols;
    expect(edited[0]).toEqual({ protocol: 'quantum', baseUrl: 'https://q.example' });
    expect(edited[1].baseUrl).toBe('https://b.example/v1');
  });

  it('own __proto__ keys are data: they survive an operation and never reach Object.prototype', () => {
    const text = '{"schemaVersion":1,"__proto__":{"root":1},"providers":[{"id":"a","name":"A","__proto__":{"x":1},"constructor":{"y":2},"protocols":[{"protocol":"openai-chat","baseUrl":"https://a.example/v1","__proto__":[1]}]},{"id":"b","name":"B","protocols":[{"protocol":"openai-chat","baseUrl":"https://b.example/v1"}]}]}';
    const root = rootOfText(text);
    expect(Object.prototype.hasOwnProperty.call(root, '__proto__')).toBe(true);
    const result = applyOperation(root, { kind: 'set-base-url', id: 'b', protocolIndex: 0, url: 'https://c.example/v1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.prototype.hasOwnProperty.call(result.root, '__proto__')).toBe(true);
    expect(sameJson(list(result.root)[0], list(root)[0])).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(list(result.root)[0], '__proto__')).toBe(true);
    expect(result.text).toContain('"__proto__"');
    expect(({} as Record<string, unknown>).root).toBeUndefined();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('the result is checked before anything is written (applyOperation)', () => {
  it('key material is refused: the loader calls it an error, and the value is not in the message', () => {
    const root = make([provider('a')]);
    const result = applyOperation(root, { kind: 'add', element: provider('b', { apiKey: 'sk-test-0001' }) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid-result');
    expect(JSON.stringify(result)).not.toContain('sk-test-0001');
    // a literal in a header that looks like a credential
    const header = applyOperation(root, { kind: 'add', element: provider('c', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://c.example/v1', headers: { 'X-Api-Key': 'sk-test-0002' } }] }) });
    expect(header.ok).toBe(false);
    expect(JSON.stringify(header)).not.toContain('sk-test-0002');
  });

  it('a provider that would come out disabled is refused (a protocol the client has not got)', () => {
    const root = make([provider('a')]);
    const result = applyOperation(root, { kind: 'add', element: provider('g', { protocols: [{ protocol: 'gemini', baseUrl: 'https://g.example' }] }) });
    expect(result).toMatchObject({ ok: false, code: 'invalid-result' });
  });

  it('set-base-url on a provider that is disabled (and stays so) is refused: nothing is written that could not be used', () => {
    const root = make([{ id: 'a', name: 'A', apiKey: 'sk-test-0004', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://a.example/v1' }] }]);
    const result = applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'https://b.example/v1' });
    expect(result).toMatchObject({ ok: false, code: 'invalid-result' });
    expect(JSON.stringify(result)).not.toContain('sk-test-0004');
  });

  it('an address the loader rejects is refused for set-base-url', () => {
    const root = make([provider('a')]);
    expect(applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'not a url' })).toMatchObject({ ok: false, code: 'invalid-result' });
    expect(applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'ftp://a.example' })).toMatchObject({ ok: false, code: 'invalid-result' });
    expect(applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'https://ok.example/v1' }).ok).toBe(true);
  });

  it('a warning does not refuse (an http address to a remote host loads with a warning)', () => {
    const root = make([provider('a')]);
    const result = applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'http://remote.example/v1' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('other providers that are already in error do not stand in the way, and stay byte for byte', () => {
    const bad1 = { id: 'bad', name: 'Bad', apiKey: 'sk-test-0003', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://bad.example/v1' }] };
    const bad2 = 7;
    const bad3 = { id: 'x y', unknown: { deep: [1, 2, { z: null }] } };
    const root = make([bad1, provider('a'), bad2, bad3, null]);
    const result = applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'https://a2.example/v1' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const out = list(result.root);
    expect(sameJson(out[0], bad1) && sameJson(out[2], bad2) && sameJson(out[3], bad3) && out[4] === null).toBe(true);
    // the text parses again and the disabled ones are still disabled
    const parsed = parse(result.text, { client: 'cli' });
    expect(parsed.providers.map((p) => p.disabled?.code ?? null)).toEqual(['key-material', null, 'invalid-provider', 'invalid-field', 'invalid-provider']);
  });

  it('an existing error of the touched provider is not a NEW error for set-base-url, but a new one is', () => {
    const broken = provider('a', { protocols: [{ protocol: 'openai-chat', baseUrl: 'https://a.example/v1' }, { protocol: 'openai-chat', baseUrl: 'https://dup.example/v1' }] });
    const root = make([broken]);
    // the second entry is a duplicate protocol: an error that was there before
    expect(parse(serialize(root), { client: 'cli' }).diagnostics.some((d) => d.level === 'error')).toBe(true);
    expect(applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'https://b.example/v1' }).ok).toBe(true);
    expect(applyOperation(root, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'nonsense' })).toMatchObject({ ok: false, code: 'invalid-result' });
  });

  it('removing the first of two providers with one id would let the later one take over: refused, with the reason', () => {
    const root = make([provider('a'), provider('a', { description: 'later' }), provider('b')]);
    const before = parse(serialize(root), { client: 'cli' });
    expect(before.providers[1].disabled?.code).toBe('duplicate-id');
    const result = applyOperation(root, { kind: 'remove', id: 'a' });
    expect(result).toMatchObject({ ok: false, code: 'neighbour-changed' });
  });

  it('removing a normal provider works and is the same text as the file without it', () => {
    const root = make([provider('a'), provider('b'), provider('c')]);
    const result = applyOperation(root, { kind: 'remove', id: 'b' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(serialize(make([provider('a'), provider('c')])));
    expect(result.warnings).toEqual([]);
  });

  it('replace may fix a provider that was disabled, and refuses a replacement that is still broken', () => {
    const root = make([{ id: 'a', name: 'A' }, provider('b')]);
    expect(applyOperation(root, { kind: 'replace', id: 'a', element: { id: 'a', name: 'A' } })).toMatchObject({ ok: false, code: 'invalid-result' });
    expect(applyOperation(root, { kind: 'replace', id: 'a', element: provider('a') }).ok).toBe(true);
  });

  it('refuses a root that is not editable, a number the reader turns into infinity, and a value that is not JSON', () => {
    expect(applyOperation({ schemaVersion: 1 }, { kind: 'add', element: provider('a') })).toMatchObject({ ok: false, code: 'bad-root' });
    expect(applyOperation({ schemaVersion: 1, providers: 'x' }, { kind: 'remove', id: 'a' })).toMatchObject({ ok: false, code: 'bad-root' });
    const huge = rootOfText('{"schemaVersion":1,"extra":1e999,"providers":[]}');
    expect(applyOperation(huge, { kind: 'add', element: provider('a') })).toMatchObject({ ok: false, code: 'non-finite-number' });
    expect(applyOperation(make([]), { kind: 'add', element: { id: 'a', name: 'A', protocols: [], when: new Date() } })).toMatchObject({ ok: false, code: 'not-json' });
    expect(applyOperation(make([]), { kind: 'add', element: { id: 'a', name: 'A', protocols: [], n: Number.NaN } })).toMatchObject({ ok: false, code: 'non-finite-number' });
    const cyclic: Record<string, unknown> = { id: 'a', name: 'A', protocols: [] };
    cyclic.self = cyclic;
    expect(applyOperation(make([]), { kind: 'add', element: cyclic })).toMatchObject({ ok: false, code: 'too-deep' });
  });

  it('refuses a result over 1 MiB', () => {
    const big = provider('big', { description: 'x', filler: 'y'.repeat(1024 * 1024) });
    expect(applyOperation(make([provider('a')]), { kind: 'add', element: big })).toMatchObject({ ok: false, code: 'too-large' });
  });

  it('never throws, whatever it is given', () => {
    const things: unknown[] = [null, undefined, 1, 'x', [], {}, { providers: null }, { providers: [null] }, make([provider('a')])];
    const ops: Operation[] = [
      { kind: 'add', element: undefined },
      { kind: 'replace', id: 'a', element: null },
      { kind: 'remove', id: '__proto__' },
      { kind: 'set-base-url', id: 'constructor', protocolIndex: Number.NaN, url: 'x' },
    ];
    for (const thing of things) for (const op of ops) expect(() => applyOperation(thing as JsonRoot, op)).not.toThrow();
  });
});

describe('a provider that already has an error (review S05)', () => {
  const broken = (): Record<string, unknown> => ({
    id: 'q',
    name: 'Q',
    protocols: [{ protocol: 'anthropic', baseUrl: 'https://q.example' }, { protocol: 'openai-chat', baseUrl: 'not a url' }],
  });

  it('replace that keeps the broken entry is refused (only set-base-url may touch a provider that already has errors, and only to mend them)', () => {
    const root = make([broken()]);
    const before = parse(serialize(root), { client: 'cli' });
    // the starting point: the provider is enabled (its good entry works) and the file reports one error
    expect(before.providers[0].disabled).toBeNull();
    expect(before.diagnostics.some((d) => d.level === 'error')).toBe(true);
    const replaced = applyOperation(root, { kind: 'replace', id: 'q', element: { ...broken(), description: 'edited' } });
    expect(replaced.ok).toBe(false);
    if (!replaced.ok) expect(replaced.code).toBe('invalid-result');
    // mending the broken address is accepted
    const mended = applyOperation(root, { kind: 'set-base-url', id: 'q', protocolIndex: 1, url: 'https://q.example/v1' });
    expect(mended.ok).toBe(true);
  });
});

describe('a message quotes an id only through safeText (review C-CV1)', () => {
  const ESC = '\u001b';
  const BEL = '\u0007';
  const hostile = `x${ESC}]52;c;QUFB${BEL}${ESC}[2J${String.fromCharCode(0x202e)}${String.fromCharCode(0x2028)}x`;
  const BAD = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff]');
  const failureOf = (op: Operation, root: JsonRoot): { code: string; message: string } => {
    const result = applyOperation(root, op);
    if (result.ok) throw new Error('expected a refusal');
    return { code: result.code, message: result.message };
  };

  it('duplicate-id, not-found (replace, remove, set-base-url), bad-protocol-index and invalid-result carry a clean id', () => {
    const root = make([provider('a'), { ...provider('a'), id: hostile }]);
    const cases: Array<[Operation, string]> = [
      [{ kind: 'add', element: { ...provider('a'), id: hostile } }, 'duplicate-id'],
      [{ kind: 'replace', id: `${hostile}-nope`, element: { ...provider('a'), id: `${hostile}-nope` } }, 'not-found'],
      [{ kind: 'remove', id: `${hostile}-nope` }, 'not-found'],
      [{ kind: 'set-base-url', id: `${hostile}-nope`, protocolIndex: 0, url: 'https://a.example/v1' }, 'not-found'],
      [{ kind: 'set-base-url', id: hostile, protocolIndex: 9, url: 'https://a.example/v1' }, 'bad-protocol-index'],
      [{ kind: 'add', element: { ...provider('b'), id: `${hostile}b` } }, 'invalid-result'],
    ];
    for (const [op, code] of cases) {
      const failure = failureOf(op, root);
      expect(failure.code, op.kind).toBe(code);
      expect(failure.message, `${op.kind} ${code}`).not.toMatch(BAD);
      expect(failure.message, `${op.kind} ${code}`).toContain('x?]52;c;QUFB');
    }
  });

  it('an id of 300 characters is cut', () => {
    const long = 'z'.repeat(300);
    const failure = failureOf({ kind: 'remove', id: long }, make([provider('a')]));
    expect(failure.message.length).toBeLessThan(200);
    expect(failure.message).toContain('z'.repeat(60));
    expect(failure.message).not.toContain('z'.repeat(61));
  });

  it('control: an ordinary id is quoted as it is', () => {
    expect(failureOf({ kind: 'remove', id: 'my-provider.v2' }, make([provider('a')])).message).toBe('the file has no provider with the id "my-provider.v2"');
  });
});

describe('what the writer keeps of a real document', () => {
  it('a document with Z.AI and Claude, an unknown field at every level, comes back identical but for the edit', () => {
    const decorated = JSON.parse(JSON.stringify({ ...zai, x: 1 })) as Record<string, unknown>;
    (decorated.protocols as Array<Record<string, unknown>>)[0].futureField = { nested: [1, { two: 2 }] };
    (decorated.families as Array<Record<string, unknown>>)[0].futureFamilyField = 'keep';
    (decorated.quirks as Record<string, unknown>).futureQuirk = true;
    const root = make([decorated, claude], { rootFuture: { a: [] } });
    const result = applyOperation(root, { kind: 'set-base-url', id: 'anthropic', protocolIndex: 0, url: 'https://claude-proxy.example' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(sameJson(list(result.root)[0], decorated)).toBe(true);
    expect(result.root.rootFuture).toEqual({ a: [] });
    expect(Object.keys(result.root)).toEqual(Object.keys(root));
    const reparsed = parse(result.text, { client: 'cli' });
    expect(reparsed.providers.map((p) => p.disabled)).toEqual([null, null]);
  });

  it('serialization is 2-space JSON with one trailing newline, and idempotent', () => {
    const root = make([provider('a', { n: [1, { b: null }] })]);
    const text = serialize(root);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text).toContain('\n  "providers": [\n    {\n      "id": "a"');
    const again = serialize(parse(text, { client: 'cli' }).root);
    expect(again).toBe(text);
  });

  it('helpers: indexOfProvider uses an exact own id, touchedElement and rootOf', () => {
    const root = make([provider('a'), 5, provider('b')]);
    expect(indexOfProvider(root, 'b')).toBe(2);
    expect(indexOfProvider(root, 'B')).toBe(-1);
    expect(indexOfProvider(root, 'constructor')).toBe(-1);
    expect(indexOfProvider({ providers: {} }, 'a')).toBe(-1);
    expect(touchedElement(root, { kind: 'remove', id: 'a' })).toEqual(provider('a'));
    expect(touchedElement(root, { kind: 'add', element: provider('a') })).toEqual(provider('a'));
    expect(touchedElement(root, { kind: 'add', element: provider('new') })).toBeUndefined();
    expect(rootOf(parse(serialize(root), { client: 'cli' }))).not.toBeNull();
    expect(rootOf(parse('{', { client: 'cli' }))).toBeNull();
    expect(rootOf(parse('{"schemaVersion":1,"providers":"x"}', { client: 'cli' }))).toBeNull();
  });

  it('jsonProblem and sameJson', () => {
    expect(jsonProblem({ a: [1, 'x', null, true, { b: {} }] })).toBeNull();
    expect(jsonProblem(Number.POSITIVE_INFINITY)).toBe('non-finite-number');
    expect(jsonProblem(undefined)).toBe('not-json');
    expect(jsonProblem(() => 1)).toBe('not-json');
    expect(jsonProblem(Object.create(null))).toBeNull();
    expect(sameJson({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(false); // order matters
    // order and key NAMES matter on their own, also when the values coincide (review K-1: a loop that compares only the values at equal positions passes the line above)
    expect(sameJson({ a: 1, b: 1 }, { b: 1, a: 1 })).toBe(false);
    expect(sameJson({ a: 1 }, { b: 1 })).toBe(false);
    expect(sameJson({ p: { baseUrl: 'x' } }, { p: { other: 'x' } })).toBe(false);
    expect(sameJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameJson([1], { 0: 1 })).toBe(false);
    expect(sameJson(null, {})).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });
});
