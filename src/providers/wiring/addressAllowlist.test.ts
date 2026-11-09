/**
 * The negative controls of addressAllowlist.ts, written WITH each entry (lesson of 3.3a T-1 and 3.3b R3b-4): synthetic cases that an entry
 * must NOT accept, so a predicate cannot be widened unnoticed. An entry states what the whole case becomes, so each control is a case that is
 * nearly right: the right change plus one more, the right change for the wrong provider, path or key state, the wrong value.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWANCES, UNSENDABLE_TEXT, classify, hasEntry, partsOf } from './addressAllowlist';
import type { Allowance, Cells } from './addressAllowlist';
import { keyOf } from './address';
import type { ASpec, CellDifference, Kind } from './address';

const allowance = (id: string): Allowance => ALLOWANCES.find((a) => a.id === id)!;
const only = (id: string, d: CellDifference, live: ReadonlyMap<string, Cells> = new Map()): boolean => allowance(id).accepts(d, live);
const live = (...entries: Array<[ASpec, Cells]>): Map<string, Cells> => new Map(entries.map(([s, cells]) => [keyOf(s), cells]));

function spec(kind: Kind, provider: string, scenario: string, model = 'm'): ASpec {
  return { kind, provider, model, cls: 'catalogue', scenario };
}
function diff(s: ASpec, oldCells: Cells, newCells: Cells, field = 'requests[0].headers.authorization'): CellDifference {
  return { key: keyOf(s), spec: s, field, old: 'x', new: 'y', oldCells, newCells };
}
type H = Record<string, string>;
const request = (headers: H, extra: Record<string, unknown> = {}) => ({ via: 'fetch', url: 'https://x.test/v1/chat/completions', headers, model: 'm', ...extra });
const reqCells = (headers: H[], extra: Cells = {}): Cells => ({ ended: 'ok', ret: '<none>', rate: 1, requests: headers.map((h) => request(h)), ...extra });
const CT = { 'content-type': 'application/json' };
const KEY = '<KEY>';
const targetCells = (key: string, auth: H): Cells => ({ ret: { providerId: 'p', protocol: 'openai', baseUrl: 'https://x.example.test/v1', key, auth } });

describe('the list', () => {
  it('has the entries of step 3.3e and the one of 3.3f (8-none-no-refusal), once each, each with a reason and the providers it must hit', () => {
    expect(ALLOWANCES.map((a) => a.id)).toEqual([
      '4-no-stand-in-key', '5-zai-anthropic-bearer', '6-openrouter-attribution', '7-keyless-refused', '7-unsendable-refused', '3-no-entry-no-headers', '8-none-no-refusal', '15-prototype-address',
    ]);
    for (const a of ALLOWANCES) {
      expect(a.reason.length, a.id).toBeGreaterThan(60);
      expect(a.mustHitProviders.length, a.id).toBeGreaterThan(0);
      expect(a.mustHitPairs.length, a.id).toBeGreaterThan(0);
    }
  });

  it('the written-out table of entries agrees with the 24 providers: Anthropic has no chat entry, six providers have an Anthropic one', () => {
    expect(hasEntry('anthropic', 'openai')).toBe(false);
    expect(hasEntry('anthropic', 'anthropic')).toBe(true);
    expect(hasEntry('z.ai', 'openai') && hasEntry('z.ai', 'anthropic')).toBe(true);
    expect(hasEntry('ollama', 'anthropic')).toBe(false);
    expect(hasEntry('openai', 'anthropic')).toBe(false);
    expect(hasEntry('no-such-provider', 'openai')).toBe(false);
    expect(hasEntry('z.ai', 'garbage')).toBe(false);
    expect(partsOf({ spec: spec('base', 'z.ai', 'openai|none') })).toBeNull();
  });
});

describe('4-no-stand-in-key: only Ollama (always) and the custom endpoint (without a key), only the Authorization header, only going away', () => {
  const before = (extra: H = {}) => reqCells([{ ...CT, authorization: 'Bearer ollama', ...extra }]);
  const after = (extra: H = {}) => reqCells([{ ...CT, ...extra }]);

  it('accepts the real shapes', () => {
    expect(only('4-no-stand-in-key', diff(spec('req', 'ollama', 'chat|openai|none|none'), before({ connection: 'close' }), after({ connection: 'close' })))).toBe(true);
    // a stored key is not sent to `none` either
    expect(only('4-no-stand-in-key', diff(spec('req', 'ollama', 'agent|openai|keyed|none'), reqCells([{ ...CT, authorization: `Bearer ${KEY}` }]), after()))).toBe(true);
    expect(only('4-no-stand-in-key', diff(spec('req', 'custom', 'planner|openai|none|none'), before(), after()))).toBe(true);
    expect(only('4-no-stand-in-key', diff(spec('target', 'ollama', 'openai|none'), targetCells('ollama', { authorization: 'Bearer ollama' }), targetCells('<empty>', {}), 'ret.key'))).toBe(true);
  });

  it('is about Ollama and the keyless custom endpoint: not another provider, not the custom endpoint WITH a key', () => {
    for (const provider of ['z.ai', 'openai', 'anthropic', 'no-such-provider', 'constructor']) {
      expect(only('4-no-stand-in-key', diff(spec('req', provider, 'chat|openai|none|none'), before(), after())), provider).toBe(false);
    }
    for (const key of ['keyed', 'latin', 'nbsp']) expect(only('4-no-stand-in-key', diff(spec('req', 'custom', `chat|openai|${key}|none`), before(), after())), key).toBe(false);
  });

  it('wants the WHOLE case to be the old one minus the header: another change, a missing request, a second auth header, a kept header are not excused', () => {
    const s = spec('req', 'ollama', 'chat|openai|none|none');
    expect(only('4-no-stand-in-key', diff(s, before(), reqCells([{ authorization: 'Bearer ollama' }])))).toBe(false); // content-type lost, authorization kept
    expect(only('4-no-stand-in-key', diff(s, before(), after({ 'content-type': 'text/plain' })))).toBe(false);
    expect(only('4-no-stand-in-key', diff(s, before(), reqCells([{ ...CT, 'x-api-key': 'ollama' }])))).toBe(false);
    expect(only('4-no-stand-in-key', diff(s, before(), reqCells([])))).toBe(false);
    expect(only('4-no-stand-in-key', diff(s, before(), { ...after(), ended: 'throw: boom' }))).toBe(false);
    expect(only('4-no-stand-in-key', diff(s, before(), reqCells([{ ...CT, authorization: 'Bearer ollama' }])))).toBe(false); // unchanged: no difference to excuse
    expect(only('4-no-stand-in-key', diff(s, reqCells([CT]), after()))).toBe(false); // there was no header to lose
  });

  it('the snapshot of such a provider keeps a STORED key and loses only the literal', () => {
    const s = spec('target', 'ollama', 'openai|keyed');
    expect(only('4-no-stand-in-key', diff(s, targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells(KEY, {}), 'ret.auth.authorization'))).toBe(true);
    expect(only('4-no-stand-in-key', diff(s, targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells('<empty>', {}), 'ret.auth.authorization'))).toBe(false);
    expect(only('4-no-stand-in-key', diff(spec('target', 'ollama', 'openai|none'), targetCells('ollama', { authorization: 'Bearer ollama' }), targetCells('ollama', {}), 'ret.key'))).toBe(false); // literal still there
  });
});

describe('5-zai-anthropic-bearer: z.ai and z.ai-cn, the Anthropic protocol, a key that can be sent, x-api-key becoming Authorization with the same value', () => {
  const before = reqCells([{ ...CT, 'anthropic-version': '2023-06-01', 'x-api-key': KEY }]);
  const after = reqCells([{ ...CT, 'anthropic-version': '2023-06-01', authorization: `Bearer ${KEY}` }]);
  const s = (provider: string, path = 'chat', key = 'keyed', stored = 'anthropic') => spec('req', provider, `${path}|${stored}|${key}|none`);

  it('accepts the real shape on the four paths for both providers, and in the snapshot', () => {
    for (const provider of ['z.ai', 'z.ai-cn']) for (const path of ['chat', 'agent', 'fallback', 'planner']) expect(only('5-zai-anthropic-bearer', diff(s(provider, path), before, after)), `${provider} ${path}`).toBe(true);
    expect(only('5-zai-anthropic-bearer', diff(spec('target', 'z.ai', 'anthropic|keyed'), targetCells(KEY, { 'x-api-key': KEY }), targetCells(KEY, { authorization: `Bearer ${KEY}` })))).toBe(true);
  });

  it('does not touch the providers that keep x-api-key, the OpenAI protocol, or an unsendable or missing key', () => {
    for (const provider of ['minimax', 'minimax-cn', 'deepseek', 'anthropic', 'openai', 'no-such-provider']) expect(only('5-zai-anthropic-bearer', diff(s(provider), before, after)), provider).toBe(false);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai', 'chat', 'keyed', 'openai'), before, after))).toBe(false);
    for (const key of ['none', 'zwsp', 'ctrl']) expect(only('5-zai-anthropic-bearer', diff(s('z.ai', 'agent', key), before, after)), key).toBe(false);
  });

  it('wants exactly one auth header with the old value: both headers, another value, no scheme, a lost version header are not excused', () => {
    const bad = (headers: H) => reqCells([headers]);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai'), before, bad({ ...CT, 'anthropic-version': '2023-06-01', authorization: `Bearer ${KEY}`, 'x-api-key': KEY })))).toBe(false);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai'), before, bad({ ...CT, 'anthropic-version': '2023-06-01', authorization: 'Bearer other' })))).toBe(false);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai'), before, bad({ ...CT, 'anthropic-version': '2023-06-01', authorization: KEY })))).toBe(false);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai'), before, bad({ ...CT, authorization: `Bearer ${KEY}` })))).toBe(false);
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai'), before, { ...after, ended: 'throw: x' }))).toBe(false);
    // one of two requests moved only
    expect(only('5-zai-anthropic-bearer', diff(s('z.ai', 'agent'), reqCells([before.requests ? (before.requests as Array<{ headers: H }>)[0].headers : {}, (before.requests as Array<{ headers: H }>)[0].headers]), reqCells([(after.requests as Array<{ headers: H }>)[0].headers, (before.requests as Array<{ headers: H }>)[0].headers])))).toBe(false);
  });
});

describe('6-openrouter-attribution: OpenRouter, planner / text-tool turn / key check only, both headers with exactly these values', () => {
  const plain = { ...CT, authorization: `Bearer ${KEY}` };
  const branded = { ...plain, 'http-referer': 'https://codeep.dev', 'x-title': 'Codeep' };
  const s = (provider: string, path: string, key = 'keyed') => spec('req', provider, `${path}|openai|${key}|none`);

  it('accepts the three paths that had none', () => {
    for (const path of ['planner', 'fallback', 'validate']) expect(only('6-openrouter-attribution', diff(s('openrouter', path), reqCells([plain]), reqCells([branded]))), path).toBe(true);
  });
  it('is about OpenRouter only, and not about chat() and the native turn, which had the headers already', () => {
    for (const provider of ['z.ai', 'openai', 'ollama', 'custom', 'no-such-provider']) expect(only('6-openrouter-attribution', diff(s(provider, 'planner'), reqCells([plain]), reqCells([branded]))), provider).toBe(false);
    for (const path of ['chat', 'agent']) expect(only('6-openrouter-attribution', diff(s('openrouter', path), reqCells([plain]), reqCells([branded]))), path).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner', 'none'), reqCells([plain]), reqCells([branded])))).toBe(false);
  });
  it('wants both headers and these values, and nothing else new', () => {
    const n = (headers: H) => reqCells([headers]);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([plain]), n({ ...plain, 'x-title': 'Codeep' })))).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([plain]), n({ ...branded, 'x-title': 'Other' })))).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([plain]), n({ ...branded, 'http-referer': 'https://other.test' })))).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([plain]), n({ ...branded, 'x-extra': '1' })))).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([plain]), reqCells([])))).toBe(false);
    expect(only('6-openrouter-attribution', diff(s('openrouter', 'planner'), reqCells([branded]), reqCells([branded])))).toBe(false); // had them already
  });
});

describe('7-keyless-refused: an entry that needs a key and has none, on the agent turns and the key check only', () => {
  const old = reqCells([{ ...CT, authorization: 'Bearer ' }]);
  const refused = (path: string): Cells => (path === 'validate'
    ? { ended: 'ok', ret: { valid: false, error: 'API key not configured' }, rate: 1, requests: [] }
    : { ended: 'throw: API key not configured', ret: '<none>', rate: 1, requests: [] });
  const oldFor = (path: string): Cells => (path === 'validate' ? { ...old, ret: { valid: true } } : old);
  const s = (provider: string, path: string, stored = 'openai') => spec('req', provider, `${path}|${stored}|none|none`);

  it('accepts the real shapes', () => {
    for (const path of ['agent', 'fallback', 'validate']) expect(only('7-keyless-refused', diff(s('z.ai', path), oldFor(path), refused(path))), path).toBe(true);
    expect(only('7-keyless-refused', diff(s('minimax', 'agent', 'anthropic'), reqCells([{ ...CT, 'x-api-key': '' }]), refused('agent')))).toBe(true);
    expect(only('7-keyless-refused', diff(spec('target', 'z.ai', 'openai|none'), targetCells('<empty>', { authorization: 'Bearer ' }), targetCells('<empty>', {}), 'ret.auth.authorization'))).toBe(true);
  });

  it('does not excuse a provider that needs no key, the planner or chat() (which refused before), a key that is present, or a provider without that entry', () => {
    for (const provider of ['ollama', 'custom', 'constructor']) expect(only('7-keyless-refused', diff(s(provider, 'agent'), old, refused('agent'))), provider).toBe(false);
    for (const path of ['planner', 'chat']) expect(only('7-keyless-refused', diff(s('z.ai', path), old, refused(path))), path).toBe(false);
    expect(only('7-keyless-refused', diff(spec('req', 'z.ai', 'agent|openai|keyed|none'), old, refused('agent')))).toBe(false);
    expect(only('7-keyless-refused', diff(s('anthropic', 'agent', 'openai'), old, refused('agent')))).toBe(false); // anthropic has no chat entry
  });

  it('wants the exact refusal: another sentence, a request that still went out, a different answer of the key check are not excused', () => {
    expect(only('7-keyless-refused', diff(s('z.ai', 'agent'), old, { ...refused('agent'), ended: 'throw: something else' }))).toBe(false);
    expect(only('7-keyless-refused', diff(s('z.ai', 'agent'), old, { ...refused('agent'), requests: [request(CT)] }))).toBe(false);
    expect(only('7-keyless-refused', diff(s('z.ai', 'validate'), oldFor('validate'), { ...refused('validate'), ret: { valid: false, error: 'other' } }))).toBe(false);
    expect(only('7-keyless-refused', diff(s('z.ai', 'validate'), oldFor('validate'), { ...refused('validate'), ret: { valid: false } }))).toBe(false);
    expect(only('7-keyless-refused', diff(s('z.ai', 'agent'), reqCells([]), refused('agent')))).toBe(false); // nothing was sent before either
  });
});

describe('7-unsendable-refused: a key the header builder cannot send, refused with the old sentence, before the request', () => {
  const old = reqCells([{ ...CT, authorization: `Bearer ${KEY}​` }]);
  const refusedWith = (ended: string, extra: Cells = {}): Cells => ({ ended, ret: '<none>', rate: 1, requests: [], ...extra });
  const text = `throw: ${UNSENDABLE_TEXT}`;
  const s = (provider: string, path: string, key: string, stored = 'openai') => spec('req', provider, `${path}|${stored}|${key}|none`);

  it('accepts the real shapes: agent and text-tool turns throw, the planner makes a one-task plan, chat() and the key check refuse the control character', () => {
    for (const key of ['zwsp', 'ctrl']) {
      for (const path of ['agent', 'fallback']) expect(only('7-unsendable-refused', diff(s('z.ai', path, key), old, refusedWith(text))), `${path} ${key}`).toBe(true);
      expect(only('7-unsendable-refused', diff(s('z.ai', 'planner', key), old, refusedWith('ok'))), `planner ${key}`).toBe(true);
    }
    expect(only('7-unsendable-refused', diff(s('z.ai', 'chat', 'ctrl'), old, refusedWith(text)))).toBe(true);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'validate', 'ctrl'), { ...old, ret: { valid: true } }, refusedWith(text)))).toBe(true);
    expect(only('7-unsendable-refused', diff(s('custom', 'agent', 'ctrl'), old, refusedWith(text)))).toBe(true); // bearer-optional WITH a key sends it
  });

  it('does not excuse what did not change (U+200B on chat() and the key check was refused in 3.14.0 too), U+00A0, Ollama (no auth header to lose) or a missing provider entry', () => {
    for (const path of ['chat', 'validate']) expect(only('7-unsendable-refused', diff(s('z.ai', path, 'zwsp'), old, refusedWith(text))), path).toBe(false);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'agent', 'nbsp'), old, refusedWith(text)))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('ollama', 'agent', 'ctrl'), old, refusedWith(text)))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('constructor', 'agent', 'ctrl'), old, refusedWith(text)))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('anthropic', 'agent', 'ctrl', 'openai'), old, refusedWith(text)))).toBe(false);
  });

  it('wants the exact sentence and no request: another text, a leaked part of the key, a request that still went out, a throw from the planner are not excused', () => {
    expect(only('7-unsendable-refused', diff(s('z.ai', 'agent', 'ctrl'), old, refusedWith('throw: This API key cannot be used')))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'agent', 'ctrl'), old, refusedWith(`${text} <KEY>`)))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'agent', 'ctrl'), old, refusedWith(text, { requests: [request(CT)] })))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'planner', 'ctrl'), old, refusedWith(text)))).toBe(false);
    expect(only('7-unsendable-refused', diff(s('z.ai', 'agent', 'ctrl'), reqCells([]), refusedWith(text)))).toBe(false);
  });

  it('the snapshot of an unsendable key has no auth header; the entry does not hide a key that stays', () => {
    const t = spec('target', 'z.ai', 'openai|ctrl');
    expect(only('7-unsendable-refused', diff(t, targetCells(`${KEY}\u0001`, { authorization: `Bearer ${KEY}\u0001` }), targetCells(`${KEY}\u0001`, {}), 'ret.auth.authorization'))).toBe(true);
    expect(only('7-unsendable-refused', diff(t, targetCells(`${KEY}\u0001`, { authorization: `Bearer ${KEY}\u0001` }), targetCells(`${KEY}\u0001`, { authorization: 'Bearer x' }), 'ret.auth.authorization'))).toBe(false);
  });
});

describe('3-no-entry-no-headers: the snapshot of a target the provider cannot serve, nothing else', () => {
  const t = (provider: string, scenario: string) => spec('target', provider, scenario);
  it('accepts an unknown provider and a protocol the provider does not offer', () => {
    expect(only('3-no-entry-no-headers', diff(t('no-such-provider', 'openai|keyed'), targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells(KEY, {}), 'ret.auth.authorization'))).toBe(true);
    expect(only('3-no-entry-no-headers', diff(t('anthropic', 'openai|keyed'), targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells(KEY, {}), 'ret.auth.authorization'))).toBe(true);
    expect(only('3-no-entry-no-headers', diff(t('ollama', 'anthropic|none'), targetCells('ollama', { authorization: 'Bearer ollama' }), targetCells('<empty>', {}), 'ret.key'))).toBe(true);
  });
  it('does not excuse a provider that HAS the entry, a prototype name, a request case, or a key that changed', () => {
    expect(only('3-no-entry-no-headers', diff(t('z.ai', 'openai|keyed'), targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells(KEY, {}), 'ret.auth.authorization'))).toBe(false);
    expect(only('3-no-entry-no-headers', diff(t('constructor', 'openai|keyed'), targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells(KEY, {}), 'ret.auth.authorization'))).toBe(false);
    expect(only('3-no-entry-no-headers', diff(spec('req', 'no-such-provider', 'agent|openai|keyed|none'), reqCells([{ authorization: 'Bearer x' }]), reqCells([{}])))).toBe(false);
    expect(only('3-no-entry-no-headers', diff(t('no-such-provider', 'openai|keyed'), targetCells(KEY, { authorization: `Bearer ${KEY}` }), targetCells('other', {}), 'ret.auth.authorization'))).toBe(false);
  });
});

describe('15-prototype-address: a prototype-named provider whose old answer threw and whose new cells are exactly the unknown provider\'s', () => {
  const THROW = "throw: Cannot read properties of undefined (reading 'openai')";
  const unknown = (kind: Kind, scenario: string): ASpec => ({ kind, provider: 'no-such-provider', model: 'gpt-5.5', cls: 'unknown', scenario });
  const proto = (provider: string, kind: Kind, scenario: string): ASpec => ({ kind, provider, model: 'gpt-5.5', cls: 'prototype', scenario });
  const baseline = { ret: null };
  const l = live([unknown('base', 'openai|none'), baseline]);

  it('accepts the real shape', () => {
    for (const provider of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(only('15-prototype-address', diff(proto(provider, 'base', 'openai|none'), { ret: THROW }, { ret: null }, 'ret'), l), provider).toBe(true);
    }
  });
  it('is about names of Object.prototype only, and about a throw of the old lookup', () => {
    for (const provider of ['z.ai', 'no-such-provider', 'Z.AI', '']) expect(only('15-prototype-address', diff(proto(provider, 'base', 'openai|none'), { ret: THROW }, { ret: null }, 'ret'), l), provider).toBe(false);
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|none'), { ret: 'http://x' }, { ret: null }, 'ret'), l)).toBe(false);
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|none'), { ret: 'throw: some other failure' }, { ret: null }, 'ret'), l)).toBe(false);
  });
  it('wants EVERY new cell to be the unknown provider\'s: another answer, an extra cell, and a missing baseline are not excused', () => {
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|none'), { ret: THROW }, { ret: 'https://x.test' }, 'ret'), l)).toBe(false);
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|none'), { ret: THROW }, { ret: null, extra: 1 }, 'ret'), l)).toBe(false);
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|none'), { ret: THROW }, { ret: null }, 'ret'), live())).toBe(false);
    expect(only('15-prototype-address', diff(proto('constructor', 'base', 'openai|garbage'), { ret: THROW }, { ret: null }, 'ret'), l)).toBe(false);
  });
  it('the provider\'s own id in a text is the unknown provider\'s id with the name replaced', () => {
    const lm = live([unknown('req', 'chat|openai|keyed|none'), { ended: 'throw: Provider no-such-provider does not support OpenAI protocol', requests: [] }]);
    const d = diff(proto('constructor', 'req', 'chat|openai|keyed|none'), { ended: THROW, requests: [] }, { ended: 'throw: Provider constructor does not support OpenAI protocol', requests: [] }, 'ended');
    expect(only('15-prototype-address', d, lm)).toBe(true);
    expect(only('15-prototype-address', { ...d, newCells: { ended: 'throw: Provider other does not support OpenAI protocol', requests: [] } }, lm)).toBe(false);
  });
});

describe('the entries are disjoint on the shapes of the real corpus: no case has two explanations', () => {
  it('a keyless Ollama request is explained by 4 alone, not by 7-keyless; an unsendable key on Ollama by 4 alone', () => {
    const s = spec('req', 'ollama', 'agent|openai|none|none');
    const d = diff(s, reqCells([{ ...CT, authorization: 'Bearer ' }]), reqCells([CT]));
    expect(classify(d, new Map())).toBe('4-no-stand-in-key');
    const u = diff(spec('req', 'ollama', 'agent|openai|ctrl|none'), reqCells([{ ...CT, authorization: `Bearer ${KEY}\u0001` }]), reqCells([CT]));
    expect(classify(u, new Map())).toBe('4-no-stand-in-key');
  });
  it('a z.ai Anthropic request with an unsendable key is 7-unsendable, not 5', () => {
    const u = diff(spec('req', 'z.ai', 'agent|anthropic|ctrl|none'), reqCells([{ ...CT, 'x-api-key': `${KEY}\u0001` }]), { ended: `throw: ${UNSENDABLE_TEXT}`, ret: '<none>', rate: 1, requests: [] });
    expect(classify(u, new Map())).toBe('7-unsendable-refused');
  });
});

// Step 3.3f K8: the refusal of a key that is not sent. The entry compares the new cell with the LIVE cell of the same case without a key.
describe('8-none-no-refusal: only Ollama, only chat and the key check, only the keys describeUnsendableKey names, only "as if there were no key" (negative controls)', () => {
  const REFUSAL = 'throw: This API key cannot be used: character 33 of the key is a zero-width space, which cannot be sent in an HTTP header. Re-copy it and run /login to set it again.';
  const refused: Cells = { ended: REFUSAL, ret: '<none>', rate: 1, requests: [] };
  const sent = (via = 'http'): Cells => ({ ended: 'ok', ret: '<none>', rate: 1, requests: [request({ ...CT, connection: 'close' }, { via, url: 'http://localhost:11434/v1/chat/completions' })] });
  const at = (provider: string, path: string, key: string, stored = 'openai') => spec('req', provider, `${path}|${stored}|${key}|none`);
  const run = (provider: string, path: string, key: string, oldCells: Cells, newCells: Cells, baseline: Cells | null = newCells, stored = 'openai'): boolean =>
    only('8-none-no-refusal', diff(at(provider, path, key, stored), oldCells, newCells, 'ended'), baseline === null ? new Map() : live([at(provider, path, 'none', stored), baseline]));

  it('accepts the real shapes: chat and validate, both named keys, both stored protocols of the key check', () => {
    for (const key of ['zwsp', 'nbsp']) {
      expect(run('ollama', 'chat', key, refused, sent()), `chat ${key}`).toBe(true);
      expect(run('ollama', 'validate', key, { ...refused, ret: '<none>' }, sent('fetch'), sent('fetch')), `validate ${key}`).toBe(true);
      expect(run('ollama', 'validate', key, refused, sent('fetch'), sent('fetch'), 'anthropic'), `validate anthropic ${key}`).toBe(true);
    }
  });

  it('does not accept a provider that sends the key: the custom endpoint (bearer-optional) and every provider that needs one keep refusing', () => {
    for (const provider of ['custom', 'z.ai', 'openai', 'anthropic', 'openrouter', 'google', 'no-such-provider', 'constructor']) {
      expect(run(provider, 'chat', 'zwsp', refused, sent()), provider).toBe(false);
      expect(run(provider, 'validate', 'zwsp', refused, sent('fetch'), sent('fetch')), `${provider} validate`).toBe(false);
    }
  });

  it('does not accept another path (the planner and the agent turns never refused), another key state, or a kind of case other than a request', () => {
    for (const path of ['agent', 'fallback', 'planner']) expect(run('ollama', path, 'zwsp', refused, sent()), path).toBe(false);
    for (const key of ['keyed', 'latin', 'ctrl', 'none']) expect(run('ollama', 'chat', key, refused, sent()), key).toBe(false);
    expect(only('8-none-no-refusal', diff(spec('target', 'ollama', 'openai|zwsp'), refused, sent(), 'ended'), live([spec('target', 'ollama', 'openai|none'), sent()]))).toBe(false);
  });

  it('does not accept a case that was not a refusal before, or that still sends nothing, or that is not what the same case without a key does', () => {
    expect(run('ollama', 'chat', 'zwsp', sent(), sent())).toBe(false); // no refusal before
    expect(run('ollama', 'chat', 'zwsp', { ...refused, requests: [request(CT)] }, sent())).toBe(false); // a request left before
    expect(run('ollama', 'chat', 'zwsp', refused, refused)).toBe(false); // still refused
    expect(run('ollama', 'chat', 'zwsp', refused, sent('fetch'), sent('http'))).toBe(false); // another transport than the keyless case
    expect(run('ollama', 'chat', 'zwsp', refused, { ...sent(), requests: [request({ ...CT, connection: 'close', authorization: 'Bearer x' }, { via: 'http', url: 'http://localhost:11434/v1/chat/completions' })] }, sent())).toBe(false); // an auth header went out
    expect(run('ollama', 'chat', 'zwsp', refused, sent(), null)).toBe(false); // no baseline known
    expect(run('ollama', 'chat', 'zwsp', refused, { ...sent(), rate: 2 }, sent())).toBe(false); // one more change next to it
  });
});
