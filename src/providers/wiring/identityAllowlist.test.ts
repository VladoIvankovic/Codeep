/**
 * Negative controls for identityAllowlist.ts (lesson of 3.3a T-1 and 3.3b R3b-4): each entry's predicate is attacked with
 * synthetic differences that a WIDER predicate would accept. Every control below passes on the tree and fails under the
 * matching widening mutant (evidence/mutate33c.py). Written together with the entries, not after them.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWANCES, classify, expectedFetchedMenu, isQueryStripped, PART, PROTOTYPE_NAMES, providerItemDescription, recordedCells, sameAsUnknownProvider, staticMenuItems, TWO_PROTOCOLS, unknownProviderKey, useModelsCellsForTests } from './identityAllowlist';
import type { Allowance } from './identityAllowlist';
import { differences, keyOf, specOf } from './identity';
import type { CellDifference, Cells, ISpec, Kind } from './identity';

const allowance = (id: string): Allowance => ALLOWANCES.find((a) => a.id === id)!;

/** A difference of one field of a case, with the recorded and the live cells given whole. */
function diff(spec: ISpec, field: string, oldValue: unknown, newValue: unknown, oldCells: Cells, newCells: Cells): CellDifference {
  return { key: keyOf(spec), spec, field, old: oldValue, new: newValue, oldCells, newCells };
}
const spec = (kind: Kind, provider: string, scenario = '', model = '', cls = 'prototype'): ISpec => ({ kind, provider, model, cls, scenario });
const live = (...entries: Array<[ISpec, Cells]>): Map<string, Cells> => new Map(entries.map(([s, cells]) => [keyOf(s), cells]));

const FALLBACK: Cells = { ret: { id: 'z.ai', name: 'Z.AI (ZhipuAI)' }, writes: [['provider', 'z.ai']] };
const OLD_CONSTRUCTOR: Cells = { ret: { id: 'constructor', name: 'Object' }, writes: [] };

describe('15-prototype-providers accepts a prototype-named provider only when EVERY live cell is the unknown provider\'s', () => {
  const a = allowance('15-prototype-providers');
  const base = spec('current', 'no-such-provider', '', '', 'unknown');
  const proto = spec('current', 'constructor');

  it('accepts the real thing: the fallback to z.ai, with the write that makes it', () => {
    const l = live([base, FALLBACK]);
    expect(a.accepts(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), l)).toBe(true);
    expect(classify(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), l)).toBe('15-prototype-providers');
  });

  it('does not accept a prototype-named case when ANY cell differs from the unknown provider\'s (the R3b-4 fix)', () => {
    const l = live([base, FALLBACK]);
    const wrongName = { ret: { id: 'z.ai', name: 'something else' }, writes: [['provider', 'z.ai']] };
    const noWrite = { ret: { id: 'z.ai', name: 'Z.AI (ZhipuAI)' }, writes: [] };
    const otherProvider = { ret: { id: 'anthropic', name: 'Anthropic' }, writes: [['provider', 'anthropic']] };
    const extra = { ...FALLBACK, extra: 1 };
    for (const cells of [wrongName, noWrite, otherProvider, extra]) {
      expect(a.accepts(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, cells), l), JSON.stringify(cells)).toBe(false);
    }
  });

  it('does not accept a provider that is not named like a member of Object.prototype, even with the unknown provider\'s cells', () => {
    for (const provider of ['anthropic', 'Z.AI', 'z.ai ', '', 'constructors', 'tostring', 'no-such-provider']) {
      const s = spec('current', provider, '', '', 'catalogue');
      expect(a.accepts(diff(s, 'ret.id', 'old', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), live([base, FALLBACK])), JSON.stringify(provider)).toBe(false);
    }
  });

  it('does not accept without a baseline case of the unknown provider, or with a baseline of another kind or scenario', () => {
    expect(a.accepts(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), live())).toBe(false);
    expect(a.accepts(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), live([spec('models', 'no-such-provider', '', '', 'unknown'), FALLBACK]))).toBe(false);
    const withScenario = spec('logout', 'constructor', 'all');
    expect(a.accepts(diff(withScenario, 'writes', '[]', '<absent>', OLD_CONSTRUCTOR, FALLBACK), live([spec('logout', 'no-such-provider', 'none', '', 'unknown'), FALLBACK]))).toBe(false);
  });

  it('does not take a baseline of a case whose class is not "unknown" (the key is exact)', () => {
    expect(unknownProviderKey(proto)).toBe(keyOf(spec('current', 'no-such-provider', '', '', 'unknown')));
    expect(a.accepts(diff(proto, 'ret.id', 'constructor', 'z.ai', OLD_CONSTRUCTOR, FALLBACK), live([spec('current', 'no-such-provider', '', '', 'catalogue'), FALLBACK]))).toBe(false);
  });

  it('where a text names the provider the unknown one\'s id is replaced by the provider\'s own (also when a model has the same name)', () => {
    const textBase: Cells = { ended: 'throw: Provider no-such-provider does not support openai protocol' };
    const textNew: Cells = { ended: 'throw: Provider constructor does not support openai protocol' };
    const s = spec('ratelimit', 'constructor', 'agent');
    expect(sameAsUnknownProvider(diff(s, 'ended', 'x', 'y', {}, textNew), live([spec('ratelimit', 'no-such-provider', 'agent', '', 'unknown'), textBase]))).toBe(true);
    expect(sameAsUnknownProvider(diff(s, 'ended', 'x', 'y', {}, { ended: 'throw: something else' }), live([spec('ratelimit', 'no-such-provider', 'agent', '', 'unknown'), textBase]))).toBe(false);
  });

  it('does not take the configured-providers list (it has its own, narrower entry)', () => {
    const s = spec('configured', 'constructor', 'prototype-and-real', '', 'set');
    expect(a.accepts(diff(s, 'ret[0].name', 'Object', 'constructor', {}, FALLBACK), live([spec('configured', 'no-such-provider', 'prototype-and-real', '', 'unknown'), FALLBACK]))).toBe(false);
  });

  it('knows every member of Object.prototype by name (computed, not listed)', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) expect(PROTOTYPE_NAMES.has(name), name).toBe(true);
    for (const name of ['anthropic', 'name', 'length', 'prototype', '']) expect(PROTOTYPE_NAMES.has(name), name).toBe(false);
  });
});

describe('15-prototype-configured', () => {
  const a = allowance('15-prototype-configured');
  const s = spec('configured', '', 'prototype-and-real', '', 'set');
  const now: Cells = { ret: [{ id: 'constructor', name: 'constructor' }, { id: 'grok', name: 'Grok (xAI)' }] };

  it('accepts the name of a prototype-named id becoming the id itself', () => {
    expect(a.accepts(diff(s, 'ret[0].name', 'Object', 'constructor', {}, now), live())).toBe(true);
  });

  it('does not accept an id that is not a member of Object.prototype, a name that is not the id, or an unchanged name', () => {
    expect(a.accepts(diff(s, 'ret[1].name', 'Grok', 'Grok (xAI)', {}, now), live())).toBe(false);
    const other: Cells = { ret: [{ id: 'constructor', name: 'something' }] };
    expect(a.accepts(diff(s, 'ret[0].name', 'Object', 'something', {}, other), live())).toBe(false);
    expect(a.accepts(diff(s, 'ret[0].name', 'constructor', 'constructor', {}, now), live())).toBe(false);
  });

  it('does not excuse a REAL provider whose name became its id (a failed providerInfo would show "z.ai" instead of "Z.AI (ZhipuAI)") (3.3c review, A12/A10)', () => {
    for (const id of ['grok', 'z.ai', 'ollama', 'custom', 'anthropic']) {
      const broken: Cells = { ret: [{ id, name: id }] };
      expect(a.accepts(diff(s, 'ret[0].name', 'The real name', id, {}, broken), live()), id).toBe(false);
    }
    // and none of the built-in ids is a member of Object.prototype
    for (const id of ['z.ai', 'ollama', 'custom', 'grok', 'anthropic', 'openrouter']) expect(PROTOTYPE_NAMES.has(id), id).toBe(false);
  });

  it('does not accept another field of the entry, another index, or another kind', () => {
    expect(a.accepts(diff(s, 'ret[0].id', 'x', 'constructor', {}, now), live())).toBe(false);
    expect(a.accepts(diff(s, 'ret[5].name', 'Object', 'constructor', {}, now), live())).toBe(false);
    expect(a.accepts(diff(spec('models', ''), 'ret[0].name', 'Object', 'constructor', {}, now), live())).toBe(false);
  });
});

describe('12-ollama-placeholder', () => {
  const a = allowance('12-ollama-placeholder');
  const placeholder: Cells = { ret: [['llama3.2', 'Llama 3.2 - Meta Llama 3.2']] };
  const empty: Cells = { ret: [] };
  const s = spec('models', 'ollama', '', '', 'catalogue');

  it('accepts exactly the placeholder going away: the whole old answer and an empty new one', () => {
    expect(a.accepts(diff(s, 'ret', '<absent>', '[]', placeholder, empty), live())).toBe(true);
    expect(a.accepts(diff(s, 'ret[0][0]', 'llama3.2', '<absent>', placeholder, empty), live())).toBe(true);
  });

  it('does not accept another provider with the same change, a different old list, or a non-empty new one', () => {
    expect(a.accepts(diff(spec('models', 'custom'), 'ret', '<absent>', '[]', placeholder, empty), live())).toBe(false);
    expect(a.accepts(diff(spec('models', 'openrouter'), 'ret', '<absent>', '[]', placeholder, empty), live())).toBe(false);
    expect(a.accepts(diff(s, 'ret', '<absent>', '[]', { ret: [['llama3.2', 'Llama 3.2 - Meta Llama 3.2'], ['qwen3', 'Qwen3']] }, empty), live())).toBe(false);
    expect(a.accepts(diff(s, 'ret', '<absent>', '[]', { ret: [['llama3.3', 'Llama 3.3 - Meta Llama 3.3']] }, empty), live())).toBe(false);
    expect(a.accepts(diff(s, 'ret[0][0]', 'llama3.2', 'qwen3', placeholder, { ret: [['qwen3', 'Qwen3 - x']] }), live())).toBe(false);
  });

  it('does not accept the same change in another kind of case', () => {
    for (const kind of ['current', 'set', 'modelmenu', 'persona'] as const) expect(a.accepts(diff(spec(kind, 'ollama'), 'ret', '<absent>', '[]', placeholder, empty), live()), kind).toBe(false);
  });
});

describe('classification', () => {
  it('a difference accepted by two entries is accepted by none (classify returns null)', () => {
    const twin: Allowance = { ...allowance('12-ollama-placeholder'), id: 'twin' };
    const d = diff(spec('models', 'ollama', '', '', 'catalogue'), 'ret', '<absent>', '[]', { ret: [['llama3.2', 'Llama 3.2 - Meta Llama 3.2']] }, { ret: [] });
    expect(classify(d, live())).toBe('12-ollama-placeholder');
    expect(classify(d, live(), [allowance('12-ollama-placeholder'), twin])).toBeNull();
  });

  it('the entries do not overlap on a prototype-named case and the configured list', () => {
    const s = spec('configured', '', 'prototype-and-real', '', 'set');
    const now: Cells = { ret: [{ id: 'constructor', name: 'constructor' }] };
    expect(classify(diff(s, 'ret[0].name', 'Object', 'constructor', {}, now), live())).toBe('15-prototype-configured');
  });

  it('the compare sees a cell that exists only in the live run, and one that only the recorded run had (3.3c review, R3c-9)', () => {
    const key = keyOf(spec('models', 'z.ai', '', '', 'own'));
    expect(differences(key, { a: [1] }, { a: [1, 2] }).map((d) => [d.field, d.old, d.new])).toEqual([['a[1]', '<absent>', 2]]);
    expect(differences(key, { a: [1, 2] }, { a: [1] }).map((d) => [d.field, d.old, d.new])).toEqual([['a[1]', 2, '<absent>']]);
    expect(differences(key, { a: 1 }, { a: 1, b: 2 }).map((d) => d.field)).toEqual(['b']);
    expect(differences(key, { a: 1 }, { a: 1 })).toEqual([]);
  });

  it('specOf and keyOf are inverse', () => {
    const s = spec('logout', 'constructor', 'all');
    expect(specOf(keyOf(s))).toEqual(s);
  });
});


// ---- the login items: the G4 link and the representation of the key flag

/** The live cells of /login: one showLogin call with these items. */
const loginCells = (items: object[]): Cells => ({ calls: [['showLogin', items]], ended: 'ok', urls: [], writes: [] });
const ITEMS = [
  { id: 'anthropic', name: 'Anthropic', description: 'd', noApiKey: false },
  { id: 'z.ai', name: 'Z.AI', description: 'd', noApiKey: false, subscribeUrl: 'https://z.ai/subscribe' },
  { id: 'ollama', name: 'Ollama', description: 'd', noApiKey: true },
  { id: 'kimi', name: 'Kimi', description: 'd', noApiKey: false, subscribeUrl: 'https://www.kimi.com/code' },
];
const loginSpec = spec('login', 'z.ai', '', '', 'catalogue');
const link = (i: number, oldUrl: unknown, newUrl: unknown, cells: Cells = loginCells(ITEMS)) =>
  diff(loginSpec, `calls[0][1][${i}].subscribeUrl`, oldUrl, newUrl, {}, cells);

describe('isQueryStripped: a link loses its query and nothing else', () => {
  it('is true for the two real changes (z.ai and minimax)', () => {
    expect(isQueryStripped('https://z.ai/subscribe?ic=NXYNXZOV14', 'https://z.ai/subscribe')).toBe(true);
    expect(isQueryStripped('https://platform.minimax.io/subscribe/coding-plan?code=2lWvoWUhrp&source=link', 'https://platform.minimax.io/subscribe/coding-plan')).toBe(true);
  });

  it('is false when the host, the path or the scheme changed too, or the query was kept or only shortened', () => {
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', 'https://z.example/subscribe')).toBe(false); // another host
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', 'https://z.ai/other')).toBe(false); // another path
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', 'http://z.ai/subscribe')).toBe(false); // another scheme
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe?ic=Y')).toBe(false); // a query is still there
    expect(isQueryStripped('https://z.ai/subscribe?a=1&b=2', 'https://z.ai/subscribe?a=1')).toBe(false); // part of the query is still there
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe/')).toBe(false); // an added slash
    expect(isQueryStripped('https://z.ai/subscribe?ic=X', '')).toBe(false);
  });

  it('is false for a link that had no query to lose, and for anything that is not text', () => {
    expect(isQueryStripped('https://z.ai/subscribe', 'https://z.ai/subscribe')).toBe(false);
    expect(isQueryStripped('https://z.ai/subscribe', 'https://z.ai')).toBe(false);
    expect(isQueryStripped('?x=1', '')).toBe(false);
    expect(isQueryStripped('<undefined>', 'https://z.ai/subscribe')).toBe(false);
    expect(isQueryStripped(undefined, undefined)).toBe(false);
    expect(isQueryStripped(1, 1)).toBe(false);
  });
});

describe('20q11-key-link', () => {
  const a = allowance('20q11-key-link');

  it('accepts the link of a login item losing its query, and says whose link it is', () => {
    const d = link(1, 'https://z.ai/subscribe?ic=NXYNXZOV14', 'https://z.ai/subscribe');
    expect(a.accepts(d, live())).toBe(true);
    expect(a.label!(d)).toBe('z.ai');
  });

  it('does not accept a link that changed for any other reason (the control for each way to widen it)', () => {
    expect(a.accepts(link(1, 'https://z.ai/subscribe?ic=X', 'https://elsewhere.example/subscribe'), live())).toBe(false); // the host
    expect(a.accepts(link(1, 'https://z.ai/subscribe?ic=X', 'https://z.ai/pricing'), live())).toBe(false); // the path
    expect(a.accepts(link(1, 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe?ic=Y'), live())).toBe(false); // the query kept
    expect(a.accepts(link(3, 'https://www.kimi.com/code', 'https://www.kimi.com/new'), live())).toBe(false); // a provider that never had a query
    expect(a.accepts(link(3, '<absent>', 'https://www.kimi.com/code'), live())).toBe(false); // a link that appeared
    expect(a.accepts(link(3, 'https://www.kimi.com/code', '<absent>'), live())).toBe(false); // a link that disappeared
  });

  it('does not accept the same change in another field, in another kind of case, or for an item the live cells do not have', () => {
    expect(a.accepts(diff(loginSpec, 'calls[0][1][1].name', 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe', {}, loginCells(ITEMS)), live())).toBe(false);
    expect(a.accepts(diff(spec('provider', 'z.ai'), 'calls[0][1][1].subscribeUrl', 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe', {}, loginCells(ITEMS)), live())).toBe(false);
    expect(a.accepts(link(9, 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe'), live())).toBe(false);
  });

  it('is about exactly z.ai and minimax in the real corpus (expectLabels), and a third provider would be a different set', () => {
    expect(a.expectLabels).toEqual(['z.ai', 'minimax']);
    const third = link(2, 'https://x.example/k?ref=1', 'https://x.example/k');
    expect(a.label!(third)).toBe('ollama');
    expect(a.expectLabels!.includes(a.label!(third)!)).toBe(false);
  });
});

describe('login-flag-absent', () => {
  const a = allowance('login-flag-absent');
  const flag = (i: number, oldValue: unknown, newValue: unknown) => diff(loginSpec, `calls[0][1][${i}].noApiKey`, oldValue, newValue, {}, loginCells(ITEMS));

  it('accepts absent -> false', () => {
    expect(a.accepts(flag(0, '<undefined>', false), live())).toBe(true);
  });

  it('does not accept a key flag that really changed: true -> false, absent -> true, false -> true, true -> absent', () => {
    expect(a.accepts(flag(2, true, false), live())).toBe(false);
    expect(a.accepts(flag(0, '<undefined>', true), live())).toBe(false);
    expect(a.accepts(flag(0, false, true), live())).toBe(false);
    expect(a.accepts(flag(2, true, '<absent>'), live())).toBe(false);
    expect(a.accepts(flag(0, '<absent>', false), live())).toBe(false);
  });

  it('does not accept the change in another field or kind of case', () => {
    expect(a.accepts(diff(loginSpec, 'calls[0][1][0].name', '<undefined>', false, {}, loginCells(ITEMS)), live())).toBe(false);
    expect(a.accepts(diff(spec('provider', 'z.ai'), 'calls[0][1][0].noApiKey', '<undefined>', false, {}, loginCells(ITEMS)), live())).toBe(false);
  });

  it('the two login entries do not overlap: no difference is accepted by both', () => {
    expect(classify(flag(0, '<undefined>', false), live())).toBe('login-flag-absent');
    expect(classify(link(1, 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe'), live())).toBe('20q11-key-link');
  });
});

// Step 3.5c3b: the two new fields of a login item. Each control below fails under a mutant that widens the entry (another origin, another field, another kind
// of case, keyOptional on an item that is not custom or with the value false, an old value that was there, another call, an item the table does not hold).
describe('35c3-login-key-origin', () => {
  const a = allowance('35c3-login-key-origin');
  const KEYED = [
    { id: 'z.ai', name: 'Z.AI', description: 'd', noApiKey: false, keyOrigin: 'https://api.z.ai' },
    { id: 'custom', name: 'Custom', description: 'd', noApiKey: true, keyOptional: true, keyOrigin: 'http://custom.example.test' },
    { id: 'anthropic', name: 'Anthropic', description: 'd', noApiKey: false, keyOrigin: 'https://api.anthropic.com' },
    { id: 'not-built-in', name: 'N', description: 'd', noApiKey: false, keyOrigin: 'https://n.example.test' },
    { id: 'ollama', name: 'Ollama', description: 'd', noApiKey: true, keyOrigin: 'http://ollama.example.test:11434' },
  ];
  const field = (i: number, name: string, oldValue: unknown, newValue: unknown, s: ISpec = loginSpec, cells: Cells = loginCells(KEYED), call = 0) =>
    diff(s, `calls[${call}][1][${i}].${name}`, oldValue, newValue, {}, cells);

  it('accepts the real thing: keyOrigin appearing with the item\'s written-out origin, keyOptional true appearing on custom; the label is the item\'s id', () => {
    for (const [i, origin] of [[0, 'https://api.z.ai'], [1, 'http://custom.example.test'], [2, 'https://api.anthropic.com'], [4, 'http://ollama.example.test:11434']] as const) {
      const d = field(i, 'keyOrigin', '<absent>', origin);
      expect(a.accepts(d, live()), origin).toBe(true);
      expect(classify(d, live()), origin).toBe('35c3-login-key-origin');
      expect(a.label!(d)).toBe(KEYED[i].id);
    }
    expect(classify(field(1, 'keyOptional', '<absent>', true), live())).toBe('35c3-login-key-origin');
    expect(classify(field(1, 'keyOrigin', '<absent>', 'http://custom.example.test', spec('login', 'ollama', '', '', 'catalogue')), live())).toBe('35c3-login-key-origin');
  });

  it('does not accept another origin: a foreign host, another item\'s origin, the origin with a path, a null origin', () => {
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://evil.example'), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.anthropic.com'), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.z.ai/v1'), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', null), live())).toBe(false);
    expect(a.accepts(field(1, 'keyOrigin', '<absent>', 'http://localhost:8000'), live())).toBe(false); // the template's own address, not the migrated one
  });

  it('does not accept a field that was there before (the old value a string, undefined or false), nor one that disappears', () => {
    expect(a.accepts(field(0, 'keyOrigin', 'https://api.z.ai.evil', 'https://api.z.ai'), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<undefined>', 'https://api.z.ai'), live())).toBe(false);
    expect(a.accepts(field(1, 'keyOptional', false, true), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', 'https://api.z.ai', '<absent>'), live())).toBe(false);
  });

  it('does not accept keyOptional on an item that is not custom, or with any value but true', () => {
    expect(a.accepts(field(0, 'keyOptional', '<absent>', true), live())).toBe(false);
    expect(a.accepts(field(4, 'keyOptional', '<absent>', true), live())).toBe(false); // Ollama takes no key: none, not optional
    expect(a.accepts(field(1, 'keyOptional', '<absent>', false), live())).toBe(false);
    expect(a.accepts(field(1, 'keyOptional', '<absent>', 'true'), live())).toBe(false);
    expect(a.accepts(field(1, 'keyOptional', '<absent>', '<undefined>'), live())).toBe(false);
  });

  it('does not accept another field, another kind of case, another call, or an item the table does not hold', () => {
    for (const other of ['refusal', 'noApiKey', 'subscribeUrl', 'name', 'description', 'keyOrigins', 'keyorigin']) {
      expect(a.accepts(field(0, other, '<absent>', 'https://api.z.ai'), live()), other).toBe(false);
    }
    expect(a.accepts(field(1, 'refusal', '<absent>', true), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.z.ai', spec('provider', 'z.ai', '', '', 'catalogue')), live())).toBe(false);
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.z.ai', spec('logout', 'z.ai', 'all', '', 'catalogue')), live())).toBe(false);
    const twoCalls: Cells = { calls: [['showLogin', KEYED], ['showLogin', KEYED]], ended: 'ok', urls: [], writes: [] };
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.z.ai', loginSpec, twoCalls, 1), live())).toBe(false);
    expect(a.accepts(field(3, 'keyOrigin', '<absent>', 'https://n.example.test'), live())).toBe(false);
    expect(a.accepts(field(9, 'keyOrigin', '<absent>', 'https://api.z.ai'), live())).toBe(false);
    const notLogin: Cells = { calls: [['showSelect', KEYED]], ended: 'ok', urls: [], writes: [] };
    expect(a.accepts(field(0, 'keyOrigin', '<absent>', 'https://api.z.ai', loginSpec, notLogin), live())).toBe(false);
  });

  it('is about exactly the 24 built-in providers (expectLabels), and it never accepts a difference the two older login entries accept, nor they one of its', () => {
    expect([...a.expectLabels!].sort()).toEqual(['anthropic', 'custom', 'deepseek', 'google', 'grok', 'kimi', 'kimi-api', 'kimi-cn', 'minimax', 'minimax-api', 'minimax-cn', 'modelscope',
      'ollama', 'openai', 'openrouter', 'qwen', 'qwen-api', 'qwen-cn', 'qwen-cn-api', 'qwen-token-plan', 'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api']);
    expect(a.mustHitKinds).toEqual(['login']);
    const theirs = [diff(loginSpec, 'calls[0][1][0].noApiKey', '<undefined>', false, {}, loginCells(ITEMS)), link(1, 'https://z.ai/subscribe?ic=X', 'https://z.ai/subscribe')];
    for (const d of theirs) expect(a.accepts(d, live()), d.field).toBe(false);
    const ours = [field(0, 'keyOrigin', '<absent>', 'https://api.z.ai'), field(1, 'keyOptional', '<absent>', true)];
    for (const d of ours) {
      expect(allowance('20q11-key-link').accepts(d, live()), d.field).toBe(false);
      expect(allowance('login-flag-absent').accepts(d, live()), d.field).toBe(false);
    }
  });
});

// Step 3.3e: the two snapshot entries, with their controls
describe('12-target-stand-in-key and 3-target-no-entry-auth: the snapshot cells of a keyless provider and of the provider without an OpenAI entry', () => {
  const target = (provider: string) => spec('target', provider, '', '', 'catalogue');
  const cells = (apiKey: string, authHeader: string): Cells => ({ apiKey, authHeader });
  it('12 accepts the literal `ollama` becoming empty for Ollama and the custom endpoint, nothing else', () => {
    for (const provider of ['ollama', 'custom']) {
      expect(classify(diff(target(provider), 'apiKey', 'ollama', '', cells('ollama', 'Bearer'), cells('', 'Bearer')), live()), provider).toBe('12-target-stand-in-key');
    }
    for (const provider of ['z.ai', 'openai', 'anthropic', 'no-such-provider', 'constructor']) {
      expect(classify(diff(target(provider), 'apiKey', 'ollama', '', cells('ollama', 'Bearer'), cells('', 'Bearer')), live()), provider).toBeNull();
    }
    expect(classify(diff(target('ollama'), 'apiKey', 'ollama', 'other', cells('ollama', 'Bearer'), cells('other', 'Bearer')), live())).toBeNull();
    expect(classify(diff(target('ollama'), 'apiKey', 'sk-real', '', cells('sk-real', 'Bearer'), cells('', 'Bearer')), live())).toBeNull();
    expect(classify(diff(target('ollama'), 'apiKey', 'ollama', '', cells('ollama', 'Bearer'), cells('', 'x-api-key')), live())).toBeNull();
    expect(classify(diff(target('ollama'), 'apiKey', 'ollama', '', cells('ollama', 'Bearer'), { apiKey: '', authHeader: 'Bearer', extra: 1 }), live())).toBeNull();
    expect(classify(diff({ ...target('ollama'), kind: 'current' }, 'apiKey', 'ollama', '', cells('ollama', 'Bearer'), cells('', 'Bearer')), live())).toBeNull();
  });
  it('3 accepts Bearer becoming x-api-key for `anthropic` only', () => {
    expect(classify(diff(target('anthropic'), 'authHeader', 'Bearer', 'x-api-key', cells('', 'Bearer'), cells('', 'x-api-key')), live())).toBe('3-target-no-entry-auth');
    for (const provider of ['z.ai', 'minimax', 'ollama', 'no-such-provider']) {
      expect(classify(diff(target(provider), 'authHeader', 'Bearer', 'x-api-key', cells('', 'Bearer'), cells('', 'x-api-key')), live()), provider).toBeNull();
    }
    expect(classify(diff(target('anthropic'), 'authHeader', 'x-api-key', 'Bearer', cells('', 'x-api-key'), cells('', 'Bearer')), live())).toBeNull();
    expect(classify(diff(target('anthropic'), 'authHeader', 'Bearer', 'x-api-key', cells('', 'Bearer'), cells('ollama', 'x-api-key')), live())).toBeNull();
  });
});

// Step 3.4: the sync no longer re-writes the 3.x index, and skips a pulled key under an id that is no built-in template
describe('34-pull-bound-records: the writes of a key sync lose the 3.x index, a key under an unknown id is skipped and counted, nothing else changes', () => {
  const a = allowance('34-pull-bound-records');
  const pick = (provider = 'z.ai', scenario = 'anthropic+openai') => spec('pick', provider, scenario, '', 'catalogue');
  const OLD: Cells = { code: 0, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Using Anthropic'], asked: [], writes: [['syncKeysToCloud', true], ['configuredProviderIds', ['anthropic']], ['configuredProviderIds', ['anthropic', 'openai']], ['provider', 'anthropic']] };
  const NEW: Cells = { code: 0, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Using Anthropic'], asked: [], writes: [['syncKeysToCloud', true], ['provider', 'anthropic']] };
  const OLD_UNKNOWN: Cells = { code: 0, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Agents already up to date.'], asked: [], writes: [['syncKeysToCloud', true], ['configuredProviderIds', ['retired-provider']]] };
  const NEW_UNKNOWN: Cells = { code: 0, lines: ['  Pulling keys from codeep.dev...', ' synced 0 keys.', '  Skipped 2 keys for providers this version has no address for.', '  Agents already up to date.'], asked: [], writes: [['syncKeysToCloud', true]] };

  it('accepts exactly the old case without its writes to the old index', () => {
    expect(a.accepts(diff(pick(), 'writes[1][0]', 'configuredProviderIds', 'provider', OLD, NEW), live())).toBe(true);
    expect(classify(diff(pick('ollama'), 'writes[1][0]', 'configuredProviderIds', 'provider', OLD, NEW), live())).toBe('34-pull-bound-records');
    expect(a.mustHitProviders).toEqual(['z.ai']);
  });

  it('accepts a key under an id with no template becoming "skipped", with the count and the line, and the index not written', () => {
    expect(a.accepts(diff(pick('z.ai', 'unknown-only'), 'lines[1]', ' synced 2 keys.', ' synced 0 keys.', OLD_UNKNOWN, NEW_UNKNOWN), live())).toBe(true);
    // one skipped, singular
    const oldOne: Cells = { ...OLD_UNKNOWN, lines: ['  Pulling keys from codeep.dev...', ' synced 3 keys.', 'x'], writes: [['configuredProviderIds', ['a']]] };
    const newOne: Cells = { ...NEW_UNKNOWN, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Skipped 1 key for providers this version has no address for.', 'x'], writes: [] };
    expect(a.accepts(diff(pick('z.ai', 'prototype-and-real'), 'lines[1]', 'a', 'b', oldOne, newOne), live())).toBe(false); // (the scenario decides how many are unknown: grok is real, two names are prototype ones)
  });

  it('does not accept it with one more change: another write dropped, a line changed, the exit code, a write added, a different kind of case', () => {
    const dropped = { ...NEW, writes: [['syncKeysToCloud', true]] };
    const lines = { ...NEW, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Using OpenAI'] };
    const code = { ...NEW, code: 1 };
    const added = { ...NEW, writes: [...(NEW.writes as unknown[]), ['protocol', 'anthropic']] };
    for (const wrong of [dropped, lines, code, added]) expect(a.accepts(diff(pick(), 'writes[1][0]', 'a', 'b', OLD, wrong), live())).toBe(false);
    expect(a.accepts(diff({ ...pick(), kind: 'ask' }, 'writes[1][0]', 'a', 'b', OLD, NEW), live())).toBe(false);
    // the unknown-id case with the count NOT lowered, or the skipped line missing, is not excused
    expect(a.accepts(diff(pick('z.ai', 'unknown-only'), 'lines[1]', 'a', 'b', OLD_UNKNOWN, { ...NEW_UNKNOWN, lines: ['  Pulling keys from codeep.dev...', ' synced 2 keys.', '  Skipped 2 keys for providers this version has no address for.', '  Agents already up to date.'] }), live())).toBe(false);
    expect(a.accepts(diff(pick('z.ai', 'unknown-only'), 'lines[1]', 'a', 'b', OLD_UNKNOWN, { ...NEW_UNKNOWN, lines: ['  Pulling keys from codeep.dev...', ' synced 0 keys.', '  Agents already up to date.'] }), live())).toBe(false);
  });

  it('does not accept a case where the old one had nothing to excuse, an unknown scenario, or a prototype-named provider', () => {
    expect(a.accepts(diff(pick(), 'writes[0][0]', 'a', 'b', NEW, NEW), live())).toBe(false);
    expect(a.accepts(diff(pick('z.ai', 'no-such-scenario'), 'writes[1][0]', 'a', 'b', OLD, NEW), live())).toBe(false);
    expect(a.accepts(diff(spec('pick', 'constructor', 'anthropic+openai', '', 'prototype'), 'writes[1][0]', 'a', 'b', OLD, NEW), live())).toBe(false);
    expect(a.accepts(diff(pick(), 'writes[1][0]', 'a', 'b', { code: 0 }, NEW), live())).toBe(false);
  });
});

// Step 3.5c1: 36a-custom-address-advice was RETIRED (the /model sentence for custom is now the generic one of 35c1-model-menu-fetched; the entry could accept nothing).
// Its controls went with it. Below: the controls of the four entries of step 3.5c1, each attacked with the ways a predicate could be widened.

const SEL = 'Select Provider';
const providerItem = (key: string, description: string, label = `Name ${key}`) => ({ description, key, label });

describe('35c1-provider-protocols: /provider names the two protocols of a provider, the one in use on the active item, nothing else', () => {
  const s = (provider = 'z.ai', cls = 'catalogue', kind: Kind = 'provider'): ISpec => ({ kind, provider, model: '', cls, scenario: '' });
  const oldItems = [providerItem('anthropic', 'Claude AI models'), providerItem('z.ai', 'GLM Coding Plan'), providerItem('minimax', 'MiniMax Coding Plan'), providerItem('grok', '')];
  const oldCells = (active = 'z.ai', writes: unknown[] = []): Cells => ({ calls: [['showSelect', SEL, oldItems, active]], ended: 'ok', urls: [], writes });
  const newItems = (active = 'z.ai') => [
    providerItem('anthropic', 'Claude AI models'),
    providerItem('z.ai', `GLM Coding Plan${PART}protocols: openai-chat${active === 'z.ai' ? ' (in use)' : ''}, anthropic`),
    providerItem('minimax', `MiniMax Coding Plan${PART}protocols: anthropic, openai-chat${active === 'minimax' ? ' (in use)' : ''}`),
    providerItem('grok', ''),
  ];
  const newCells = (active = 'z.ai', items = newItems(active), writes: unknown[] = []): Cells => ({ calls: [['showSelect', SEL, items, active]], ended: 'ok', urls: [], writes });
  const run = (spec_: ISpec, before: Cells, after: Cells) => classify(diff(spec_, 'calls[0][2][1].description', 'x', 'y', before, after), new Map(), [allowance('35c1-provider-protocols')]);

  it('accepts the real shape, for the active provider and for a probe id whose fallback is z.ai (with its write kept)', () => {
    expect(run(s(), oldCells(), newCells())).toBe('35c1-provider-protocols');
    expect(run(s('minimax'), oldCells('minimax'), newCells('minimax'))).toBe('35c1-provider-protocols');
    expect(run(s('no-such-provider', 'unknown'), oldCells('z.ai', [['provider', 'z.ai']]), newCells('z.ai', newItems('z.ai'), [['provider', 'z.ai']]))).toBe('35c1-provider-protocols');
  });
  it('does not accept a protocol list on a provider with one protocol, a wrong order, a missing or misplaced "(in use)", or another separator', () => {
    const items = newItems();
    const withGrok = items.map((i) => (i.key === 'grok' ? { ...i, description: 'protocols: openai-chat' } : i));
    expect(run(s(), oldCells(), newCells('z.ai', withGrok))).toBeNull();
    const reordered = items.map((i) => (i.key === 'minimax' ? { ...i, description: `MiniMax Coding Plan${PART}protocols: openai-chat, anthropic` } : i));
    expect(run(s(), oldCells(), newCells('z.ai', reordered))).toBeNull();
    const notInUse = items.map((i) => (i.key === 'z.ai' ? { ...i, description: `GLM Coding Plan${PART}protocols: openai-chat, anthropic` } : i));
    expect(run(s(), oldCells(), newCells('z.ai', notInUse))).toBeNull();
    const elsewhere = items.map((i) => (i.key === 'minimax' ? { ...i, description: `MiniMax Coding Plan${PART}protocols: anthropic, openai-chat (in use)` } : i));
    expect(run(s(), oldCells(), newCells('z.ai', elsewhere))).toBeNull();
    const dash = items.map((i) => (i.key === 'z.ai' ? { ...i, description: 'GLM Coding Plan - protocols: openai-chat (in use), anthropic' } : i));
    expect(run(s(), oldCells(), newCells('z.ai', dash))).toBeNull();
  });
  it('does not accept anything else of the case moving: a label, the current value, a write, an extra call, the title', () => {
    const items = newItems();
    expect(run(s(), oldCells(), newCells('z.ai', items.map((i) => ({ ...i, label: `${i.label}!` }))))).toBeNull();
    expect(run(s(), oldCells(), { ...newCells(), calls: [['showSelect', SEL, items, 'anthropic']] })).toBeNull();
    expect(run(s(), oldCells(), newCells('z.ai', items, [['provider', 'z.ai']]))).toBeNull();
    expect(run(s(), oldCells(), { ...newCells(), calls: [['showSelect', SEL, items, 'z.ai'], ['notify', 'x']] })).toBeNull();
    expect(run(s(), oldCells(), { ...newCells(), calls: [['showSelect', 'Select provider', items, 'z.ai']] })).toBeNull();
    expect(run(s(), oldCells(), oldCells())).toBeNull(); // nothing to excuse
  });
  it('is about /provider cases of a provider that is not prototype-named (those are 15-prototype-providers\')', () => {
    expect(run(s('constructor', 'prototype'), oldCells(), newCells())).toBeNull();
    expect(run(s('toString', 'unknown'), oldCells(), newCells())).toBeNull();
    expect(run(s('z.ai', 'catalogue', 'login'), oldCells(), newCells())).toBeNull();
    expect(run(s('z.ai', 'catalogue', 'modelmenu'), oldCells(), newCells())).toBeNull();
  });
  it('providerItemDescription: the two-protocol providers are exactly the five of the templates; the stored protocol of the corpus is openai-chat', () => {
    expect(Object.keys(TWO_PROTOCOLS).sort()).toEqual(['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']);
    expect(providerItemDescription('deepseek', 'D', 'deepseek')).toBe(`D${PART}protocols: openai-chat (in use), anthropic`);
    expect(providerItemDescription('deepseek', '', 'z.ai')).toBe('protocols: openai-chat, anthropic');
    expect(providerItemDescription('openai', 'GPT models', 'openai')).toBe('GPT models');
    expect(providerItemDescription('constructor', 'x', 'constructor')).toBe('x');
  });
});

describe('35c1-model-menu-static, -fetched and -unavailable: /model, one case shape each, nothing else', () => {
  const s = (provider: string, scenario = 'offline', cls = 'catalogue'): ISpec => ({ kind: 'modelmenu', provider, model: '', cls, scenario });
  const models = (provider: string, rows: Array<[string, string]>): [ISpec, Cells] => [{ kind: 'models', provider, model: '', cls: 'catalogue', scenario: '' }, { ret: rows }];
  const recordedStatic = (ids: string[]): Cells => ({ calls: [['showSelect', 'Select Model', ids.map((id) => ({ description: '', key: id, label: id })), 'stored-model']], ended: 'ok', urls: [], writes: [] });
  const wrap = (calls: unknown[], urls: unknown[] = []): Cells => ({ calls, ended: 'ok', urls, writes: [] });
  const zaiRows: Array<[string, string]> = [['glm-5.3', 'GLM-5.3 - Flagship'], ['glm-x', 'glm-x - ']];
  const zaiItems = [{ description: `GLM-5.3${PART}Flagship`, key: 'glm-5.3', label: 'glm-5.3' }, { description: '', key: 'glm-x', label: 'glm-x' }];
  const zaiNew = wrap([['showSelect', 'Select Z.AI (ZhipuAI) model (2)', zaiItems, 'stored-model']]);
  // the menu allowances read the RECORDED models cells (review F-1); these predicate tests give them their own rows instead, and restore the recording after
  const run = (id: string, spec_: ISpec, before: Cells, after: Cells, map: Map<string, Cells> = live(models('z.ai', zaiRows))) => {
    useModelsCellsForTests(map);
    try {
      return classify(diff(spec_, 'calls[0][1]', 'x', 'y', before, after), new Map(), [allowance(id)]);
    } finally {
      useModelsCellsForTests(null);
    }
  };

  it('static: accepts the title with the name and the count and the descriptions from the live models case', () => {
    expect(run('35c1-model-menu-static', s('z.ai'), recordedStatic(['glm-5.3', 'glm-x']), zaiNew)).toBe('35c1-model-menu-static');
    expect(staticMenuItems('z.ai', live(models('z.ai', zaiRows)))).toEqual(zaiItems);
  });
  it('static: refuses another count, another name, a description that is not the model\'s, other ids, a moved order, an extra call, a fetch, a write', () => {
    const recorded = recordedStatic(['glm-5.3', 'glm-x']);
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, wrap([['showSelect', 'Select Z.AI (ZhipuAI) model (3)', zaiItems, 'stored-model']]))).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, wrap([['showSelect', 'Select Z.AI model (2)', zaiItems, 'stored-model']]))).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, wrap([['showSelect', 'Select Z.AI (ZhipuAI) model (2)', [{ ...zaiItems[0], description: 'evil' }, zaiItems[1]], 'stored-model']]))).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recordedStatic(['glm-x', 'glm-5.3']), zaiNew)).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recordedStatic(['glm-5.3']), zaiNew)).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, wrap([['notify', 'x'], ['showSelect', 'Select Z.AI (ZhipuAI) model (2)', zaiItems, 'stored-model']]))).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, wrap([['showSelect', 'Select Z.AI (ZhipuAI) model (2)', zaiItems, 'stored-model']], ['http://x/models']))).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, { ...zaiNew, writes: [['model', 'glm-5.3']] })).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), recorded, zaiNew, new Map())).toBeNull(); // no live models case: no baseline
  });
  it('static: is not about a provider with a model endpoint, an unknown id or a prototype name', () => {
    expect(run('35c1-model-menu-static', s('openrouter'), recordedStatic(['glm-5.3', 'glm-x']), zaiNew, live(models('openrouter', zaiRows)))).toBeNull();
    expect(run('35c1-model-menu-static', s('no-such-provider', 'offline', 'unknown'), recordedStatic(['glm-5.3', 'glm-x']), zaiNew)).toBeNull();
    expect(run('35c1-model-menu-static', s('constructor', 'offline', 'prototype'), recordedStatic(['glm-5.3', 'glm-x']), zaiNew)).toBeNull();
  });

  const CUSTOM_URL = 'http://custom.example.test/v1/models';
  const customOld: Cells = wrap([['notify', 'Fetching models from http://custom.example.test/v1\u2026'], ['notify', 'Could not list models ...']], [CUSTOM_URL]);
  const customNew: Cells = wrap([
    ['notify', 'Fetching models from Custom (OpenAI-compatible)\u2026'],
    ['notify', `Could not list models from ${CUSTOM_URL} (no answer), and Custom (OpenAI-compatible) lists none. Change the address with: codeep provider set-url custom <address>, or set the model directly (config key "model").`],
  ], [CUSTOM_URL]);
  it('fetched: accepts the custom sentence at the recorded URL, the online list, and the OpenRouter fallback to its listed models', () => {
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, customNew)).toBe('35c1-model-menu-fetched');
    const online = wrap([['notify', 'Fetching models from Custom (OpenAI-compatible)\u2026'], ['showSelect', 'Select Custom (OpenAI-compatible) model (1)', [{ description: '', key: 'live-model', label: 'live-model' }], 'stored-model']], [CUSTOM_URL]);
    expect(run('35c1-model-menu-fetched', s('custom', 'online'), customOld, online)).toBe('35c1-model-menu-fetched');
    const OR = 'https://openrouter.ai/api/v1/models';
    const orRows: Array<[string, string]> = [['openrouter/auto', 'Auto-route - picks']];
    const orNew = wrap([
      ['notify', 'Fetching models from OpenRouter\u2026'],
      ['notify', `Could not list models from ${OR} (no answer); showing the models OpenRouter lists.`],
      ['showSelect', 'Select OpenRouter model (1)', [{ description: `Auto-route${PART}picks`, key: 'openrouter/auto', label: 'openrouter/auto' }], 'stored-model'],
    ], [OR]);
    expect(run('35c1-model-menu-fetched', s('openrouter'), wrap([['notify', 'old']], [OR]), orNew, live(models('openrouter', orRows)))).toBe('35c1-model-menu-fetched');
  });
  it('fetched: refuses another URL, a second URL, another reason, a sentence without the ways out, a key or a write, and a provider that is not one of the four', () => {
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, urls: ['http://evil.example/models'] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, urls: [CUSTOM_URL, CUSTOM_URL] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom'), { ...customOld, urls: [CUSTOM_URL, CUSTOM_URL] }, customNew)).toBeNull();
    const calls = customNew.calls as unknown[][];
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, calls: [calls[0], ['notify', String(calls[1][1]).replace('(no answer)', '(HTTP 401)')]] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, calls: [calls[0], ['notify', String(calls[1][1]).split(' Change the address')[0]]] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, calls: [calls[0]] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom'), customOld, { ...customNew, writes: [['model', 'x']] })).toBeNull();
    expect(run('35c1-model-menu-fetched', s('modelscope'), customOld, customNew)).toBeNull();
    expect(run('35c1-model-menu-fetched', s('z.ai'), customOld, customNew)).toBeNull();
    expect(run('35c1-model-menu-fetched', s('custom', 'offline', 'unknown'), customOld, customNew)).toBeNull();
  });
  it('fetched: the Ollama sentence names its address and OLLAMA_HOST', () => {
    const URL = 'http://ollama.example.test:11434/api/tags';
    const expected = expectedFetchedMenu('ollama', 'offline', URL);
    expect(JSON.stringify(expected)).toContain('Is Ollama running at http://ollama.example.test:11434/v1?');
    expect(JSON.stringify(expected)).toContain('not OLLAMA_HOST');
    expect(expectedFetchedMenu('z.ai', 'offline', URL)).toBeNull();
    expect(expectedFetchedMenu('ollama', 'elsewhere', URL)).toBeNull();
  });

  it('static and fetched take the expected items from the RECORDED models case, not from the live one: a live list that moved cannot drag them along (review F-1)', () => {
    const items = staticMenuItems('z.ai', recordedCells());
    expect(items !== null && items.length > 0).toBe(true);
    const fromRecording = wrap([['showSelect', `Select Z.AI (ZhipuAI) model (${items!.length})`, items, 'stored-model']]);
    const recordedIds = recordedStatic(items!.map((i) => i.key));
    const fakeLive = live(models('z.ai', zaiRows));
    // no injection: the recording decides, whatever the live map holds
    expect(classify(diff(s('z.ai'), 'calls[0][1]', 'x', 'y', recordedIds, fromRecording), fakeLive, [allowance('35c1-model-menu-static')])).toBe('35c1-model-menu-static');
    expect(classify(diff(s('z.ai'), 'calls[0][1]', 'x', 'y', recordedIds, zaiNew), fakeLive, [allowance('35c1-model-menu-static')])).toBeNull();
  });

  it('static: refuses a recorded case that asked a URL, wrote, or did not end ok, even when the new case is the expected picker (review J-2)', () => {
    const recorded = recordedStatic(['glm-5.3', 'glm-x']);
    expect(run('35c1-model-menu-static', s('z.ai'), { ...recorded, urls: ['http://x/models'] }, zaiNew)).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), { ...recorded, writes: [['model', 'glm-5.3']] }, zaiNew)).toBeNull();
    expect(run('35c1-model-menu-static', s('z.ai'), { ...recorded, ended: 'threw' }, zaiNew)).toBeNull();
  });

  const emptyOld = recordedStatic([]);
  const unavailable = (id: string): Cells => wrap([['notify', `Provider "${id}" is not available: choose one with /provider.`]]);
  it('unavailable: accepts the sentence for an unknown id, with that id', () => {
    for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'anthropic ']) expect(run('35c1-model-menu-unavailable', s(id, 'offline', 'unknown'), emptyOld, unavailable(id)), id).toBe('35c1-model-menu-unavailable');
  });
  it('unavailable: refuses another id in the sentence, a catalogue or prototype case, a recorded picker that was not empty, an extra call', () => {
    expect(run('35c1-model-menu-unavailable', s('no-such-provider', 'offline', 'unknown'), emptyOld, unavailable('z.ai'))).toBeNull();
    expect(run('35c1-model-menu-unavailable', s('z.ai', 'offline', 'catalogue'), emptyOld, unavailable('z.ai'))).toBeNull();
    expect(run('35c1-model-menu-unavailable', s('constructor', 'offline', 'prototype'), emptyOld, unavailable('constructor'))).toBeNull();
    expect(run('35c1-model-menu-unavailable', s('valueOf', 'offline', 'unknown'), emptyOld, unavailable('valueOf'))).toBeNull();
    expect(run('35c1-model-menu-unavailable', s('no-such-provider', 'offline', 'unknown'), recordedStatic(['a']), unavailable('no-such-provider'))).toBeNull();
    const two = unavailable('no-such-provider');
    expect(run('35c1-model-menu-unavailable', s('no-such-provider', 'offline', 'unknown'), emptyOld, { ...two, calls: [...(two.calls as unknown[]), ['notify', 'x']] })).toBeNull();
  });
  it('the four entries and 15-prototype-providers never accept the same difference', () => {
    const d = diff(s('constructor', 'offline', 'prototype'), 'calls[0][1]', 'x', 'y', emptyOld, unavailable('constructor'));
    const map = live([s('no-such-provider', 'offline', 'unknown'), unavailable('no-such-provider')]);
    expect(ALLOWANCES.filter((a) => a.accepts(d, map)).map((a) => a.id)).toEqual(['15-prototype-providers']);
  });
});
