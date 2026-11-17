/**
 * Negative controls for identityAllowlist.ts (lesson of 3.3a T-1 and 3.3b R3b-4): each entry's predicate is attacked with
 * synthetic differences that a WIDER predicate would accept. Every control below passes on the tree and fails under the
 * matching widening mutant (evidence/mutate33c.py). Written together with the entries, not after them.
 */
import { describe, expect, it } from 'vitest';
import { acceptsCustomAdvice, ALLOWANCES, classify, CUSTOM_ADVICE_NEW, CUSTOM_ADVICE_OLD, isQueryStripped, PROTOTYPE_NAMES, sameAsUnknownProvider, unknownProviderKey } from './identityAllowlist';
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

describe('36a-custom-address-advice (step 3.6a): the advice of /model for custom, and nothing else', () => {
  const s: ISpec = { kind: 'modelmenu', provider: 'custom', model: '', cls: 'catalogue', scenario: 'offline' };
  const head = 'Could not list models from http://custom.example.test/v1. ';
  const d = (spec: ISpec, old: unknown, now: unknown): CellDifference => ({ key: keyOf(spec), spec, field: 'calls[1][1]', old, new: now, oldCells: {}, newCells: {} });

  it('accepts the real example (before -> after)', () => {
    expect(acceptsCustomAdvice(d(s, head + CUSTOM_ADVICE_OLD, head + CUSTOM_ADVICE_NEW))).toBe(true);
    expect(classify(d(s, head + CUSTOM_ADVICE_OLD, head + CUSTOM_ADVICE_NEW), new Map())).toBe('36a-custom-address-advice');
  });

  it('refuses another provider, another kind, another address in the sentence, an extra word, the advice gone', () => {
    expect(acceptsCustomAdvice(d({ ...s, provider: 'ollama' }, head + CUSTOM_ADVICE_OLD, head + CUSTOM_ADVICE_NEW))).toBe(false);
    expect(acceptsCustomAdvice(d({ ...s, kind: 'login' as Kind }, head + CUSTOM_ADVICE_OLD, head + CUSTOM_ADVICE_NEW))).toBe(false);
    expect(acceptsCustomAdvice(d(s, head + CUSTOM_ADVICE_OLD, head.replace('custom.example.test', 'evil.example') + CUSTOM_ADVICE_NEW))).toBe(false);
    expect(acceptsCustomAdvice(d(s, head + CUSTOM_ADVICE_OLD, head + CUSTOM_ADVICE_NEW + ' x'))).toBe(false);
    expect(acceptsCustomAdvice(d(s, head + CUSTOM_ADVICE_OLD, head))).toBe(false);
    expect(acceptsCustomAdvice(d(s, 'something else', head + CUSTOM_ADVICE_NEW))).toBe(false);
  });
});
