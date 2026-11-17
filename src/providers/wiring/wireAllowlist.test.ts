/**
 * The negative controls of wireAllowlist.ts, written WITH each entry (lesson of 3.3a T-1 and 3.3b R3b-4): synthetic differences
 * that an entry must NOT accept, so a predicate cannot be widened unnoticed, and a corpus difference can only ever be explained by
 * exactly one entry.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWANCES, acceptsForcedResponsesProxy, acceptsRefusedBase, cannotCallToolsOnChat, classify, oldThrew, sameAsUnknownProvider, unknownProviderKey, PROTOCOL_REDIRECT, PROTOTYPE_NAMES } from './wireAllowlist';
import { removedCommandMessage } from '../../renderer/commands/removed';
import type { Cells, CellDifference, Kind, WSpec } from './wire';
import { keyOf } from './wire';

const THROW = 'throw: Cannot read properties of undefined (reading \'openai\')';

function diff(spec: WSpec, field: string, old: unknown, now: unknown, oldCells: Cells, newCells: Cells): CellDifference {
  return { key: keyOf(spec), spec, field, old, new: now, oldCells, newCells };
}
const spec = (kind: Kind, provider: string, model: string, scenario: string, cls = 'prototype'): WSpec => ({ kind, provider, model, cls, scenario });
const live = (entries: Array<[WSpec, Cells]>): Map<string, Cells> => new Map(entries.map(([s, cells]) => [keyOf(s), cells]));
const allowance = (id: string) => ALLOWANCES.filter((a) => a.id === id);
const classifyWith = (id: string, d: CellDifference, map: ReadonlyMap<string, Cells>) => classify(d, map, allowance(id));

describe('the list', () => {
  // re-pinned in step 3.5c1: 35b1-fallback-protocol retired (it could accept nothing once /protocol was removed), 35c1-protocol-removed in its place
  it('has the four entries of step 3.3d, the one of 3.3e, the one of 3.5c1 and the two of 3.6a, once each', () => {
    expect(ALLOWANCES.map((a) => a.id)).toEqual(['15-prototype-wire', '15-prototype-run', '12-validate-ollama-no-auth', '15-prototype-stored-protocol', '5-tools-on-chat', '35c1-protocol-removed', '36a-refused-base', '36a-forced-responses-proxy']);
  });
  it('every entry names its reason and at least one provider it must hit', () => {
    for (const a of ALLOWANCES) {
      expect(a.reason.length, a.id).toBeGreaterThan(40);
      expect(a.mustHitProviders.length, a.id).toBeGreaterThan(0);
    }
  });
});

describe('15-prototype-wire: whole cases of a prototype-named provider whose old answer threw and whose new answer is the unknown provider\'s', () => {
  const baseline = (kind: Kind) => spec(kind, 'no-such-provider', 'zzz-no-such-model', 'openai', 'unknown');
  const cellsUnknown: Cells = { 'official.auto.wire': 'chat', noStream: false };
  const of = (provider: string, kind: Kind = 'fn') => spec(kind, provider, 'zzz-no-such-model', 'openai');
  const oldCells: Cells = { 'official.auto.wire': THROW, noStream: false };

  it('accepts the real shape: old threw, new equals the unknown provider\'s cells', () => {
    const s = of('constructor');
    const d = diff(s, 'official.auto.wire', THROW, 'chat', oldCells, cellsUnknown);
    expect(classifyWith('15-prototype-wire', d, live([[baseline('fn'), cellsUnknown]]))).toBe('15-prototype-wire');
  });
  it('is about names of Object.prototype only: an ordinary provider, an unknown one and a catalogue one are not excused', () => {
    for (const provider of ['z.ai', 'no-such-provider', 'openai', 'Z.AI', '']) {
      const s = { ...of(provider), cls: 'catalogue' };
      const d = diff(s, 'official.auto.wire', THROW, 'chat', oldCells, cellsUnknown);
      expect(classifyWith('15-prototype-wire', d, live([[baseline('fn'), cellsUnknown]])), provider).toBeNull();
    }
    expect(PROTOTYPE_NAMES.has('constructor') && PROTOTYPE_NAMES.has('__proto__') && !PROTOTYPE_NAMES.has('z.ai')).toBe(true);
  });
  it('does not excuse a case whose new cells are NOT the unknown provider\'s (one cell moved the other way)', () => {
    const s = of('toString');
    const wrong: Cells = { ...cellsUnknown, noStream: true };
    const d = diff(s, 'official.auto.wire', THROW, 'chat', oldCells, wrong);
    expect(classifyWith('15-prototype-wire', d, live([[baseline('fn'), cellsUnknown]]))).toBeNull();
  });
  it('does not excuse a case whose old answer did not throw (3.14.0 gave a real answer there)', () => {
    const s = of('constructor');
    const d = diff(s, 'noStream', true, false, { noStream: true }, cellsUnknown);
    expect(classifyWith('15-prototype-wire', d, live([[baseline('fn'), cellsUnknown]]))).toBeNull();
  });
  it('needs the baseline: without the unknown provider\'s case nothing is excused', () => {
    const s = of('constructor');
    const d = diff(s, 'official.auto.wire', THROW, 'chat', oldCells, cellsUnknown);
    expect(classifyWith('15-prototype-wire', d, live([]))).toBeNull();
  });
  it('is limited to the four kinds that threw: a thinking, set, protocol or persona case is not excused', () => {
    for (const kind of ['thinking', 'set', 'protocol', 'persona', 'delegate', 'agentwire', 'setting'] as Kind[]) {
      const s = of('constructor', kind);
      const d = diff(s, 'x', THROW, 'chat', { x: THROW }, cellsUnknown);
      expect(classifyWith('15-prototype-wire', d, live([[baseline(kind), cellsUnknown]])), kind).toBeNull();
    }
  });
  it('puts the provider\'s own id where the baseline names the unknown provider (a text that names it)', () => {
    const s = of('__proto__', 'validate');
    const unknown: Cells = { ret: { error: 'Unknown provider: no-such-provider', valid: false } };
    const now: Cells = { ret: { error: 'Unknown provider: __proto__', valid: false } };
    expect(sameAsUnknownProvider(diff(s, 'ret.error', THROW, 'x', { ret: THROW }, now), live([[baseline('validate'), unknown]]))).toBe(true);
    const other: Cells = { ret: { error: 'Unknown provider: toString', valid: false } };
    expect(sameAsUnknownProvider(diff(s, 'ret.error', THROW, 'x', { ret: THROW }, other), live([[baseline('validate'), unknown]]))).toBe(false);
    expect(unknownProviderKey(s)).toBe(keyOf(baseline('validate')));
  });
  it('oldThrew sees a throw anywhere in the old cells, and nothing else', () => {
    const s = of('constructor');
    expect(oldThrew(diff(s, 'a', 1, 2, { deep: { a: [THROW] } }, {}))).toBe(true);
    expect(oldThrew(diff(s, 'a', 1, 2, { a: 'a throw: inside text' }, {}))).toBe(false);
  });
});

describe('15-prototype-run: only the `run` cell of an agentwire case', () => {
  const unknownCase = spec('agentwire', 'no-such-provider', 'zzz-no-such-model', 'openai|auto|unset|unset', 'unknown');
  const run = { notice: null, useNative: false };
  const base = live([[unknownCase, { run, wire: 'chat' }]]);
  const of = (provider: string) => spec('agentwire', provider, 'zzz-no-such-model', 'openai|auto|unset|unset');

  it('accepts the real shape: old run was a throw, new run is the unknown provider\'s', () => {
    const d = diff(of('constructor'), 'run.useNative', '<absent>', false, { run: THROW, wire: THROW }, { run, wire: THROW });
    expect(classifyWith('15-prototype-run', d, base)).toBe('15-prototype-run');
    expect(classifyWith('15-prototype-run', { ...d, field: 'run' }, base)).toBe('15-prototype-run');
  });
  it('excuses the wire cell too since 3.3e (the address is the registry\'s: a prototype name is an unknown provider), but only when it is the unknown provider\'s', () => {
    const d = diff(of('constructor'), 'wire', THROW, 'chat', { run: THROW, wire: THROW }, { run, wire: 'chat' });
    expect(classifyWith('15-prototype-run', d, base)).toBe('15-prototype-run');
    expect(classifyWith('15-prototype-run', { ...d, field: 'runner' }, base)).toBeNull();
    // the unknown provider answers `chat`: any other wire for a prototype name is a real change
    expect(classifyWith('15-prototype-run', diff(of('constructor'), 'wire', THROW, 'responses', { run: THROW, wire: THROW }, { run, wire: 'responses' }), base)).toBeNull();
    // and an old wire that was a real answer is not a throw
    expect(classifyWith('15-prototype-run', diff(of('constructor'), 'wire', 'responses', 'chat', { run, wire: 'responses' }, { run, wire: 'chat' }), base)).toBeNull();
  });
  it('does not excuse a run that is not the unknown provider\'s, or whose old value was a real answer', () => {
    expect(classifyWith('15-prototype-run', diff(of('constructor'), 'run.useNative', '<absent>', true, { run: THROW }, { run: { notice: null, useNative: true } }), base)).toBeNull();
    expect(classifyWith('15-prototype-run', diff(of('constructor'), 'run.useNative', true, false, { run: { notice: null, useNative: true } }, { run }), base)).toBeNull();
  });
  it('is about prototype names of the agentwire kind only', () => {
    expect(classifyWith('15-prototype-run', diff(of('z.ai'), 'run', THROW, run, { run: THROW }, { run }), base)).toBeNull();
    expect(classifyWith('15-prototype-run', diff({ ...of('constructor'), kind: 'fn' }, 'run', THROW, run, { run: THROW }, { run }), base)).toBeNull();
  });
});

describe('15-prototype-stored-protocol: `constructor` as a stored protocol is treated like any protocol the provider does not offer', () => {
  const garbage = spec('delegate', 'z.ai', 'glm-5.3', 'same|garbage', 'catalogue');
  const constructorCase = spec('delegate', 'z.ai', 'glm-5.3', 'same|constructor', 'catalogue');
  const answer: Cells = { ret: { model: 'glm-5.3', protocol: 'openai', providerId: 'z.ai' } };
  const map = live([[garbage, answer]]);
  const d = diff(constructorCase, 'ret.protocol', 'constructor', 'openai', { ret: { model: 'glm-5.3', protocol: 'constructor', providerId: 'z.ai' } }, answer);

  it('accepts the real shape', () => {
    expect(classifyWith('15-prototype-stored-protocol', d, map)).toBe('15-prototype-stored-protocol');
  });
  it('wants the answer of the `garbage` case to be the same: a different protocol, provider or model is not excused', () => {
    const different = live([[garbage, { ret: { model: 'glm-5.3', protocol: 'anthropic', providerId: 'z.ai' } }]]);
    expect(classifyWith('15-prototype-stored-protocol', d, different)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', d, live([]))).toBeNull();
  });
  it('accepts only the protocol field, only the old value `constructor`, only the scenario `same|constructor`, only delegate and persona', () => {
    expect(classifyWith('15-prototype-stored-protocol', { ...d, field: 'ret.model' }, map)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', { ...d, old: 'garbage' }, map)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', { ...d, old: 'anthropic' }, map)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', { ...d, spec: { ...constructorCase, scenario: 'same|openai' } }, map)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', { ...d, spec: { ...constructorCase, kind: 'fn' } }, map)).toBeNull();
    expect(classifyWith('15-prototype-stored-protocol', { ...d, spec: { ...constructorCase, scenario: 'cross' } }, map)).toBeNull();
  });
  it('the persona kind reads runtime.protocol', () => {
    const pGarbage = spec('persona', 'z.ai', 'glm-5.3', 'same|garbage', 'catalogue');
    const pCase = spec('persona', 'z.ai', 'glm-5.3', 'same|constructor', 'catalogue');
    const pAnswer: Cells = { runtime: { model: 'glm-5.3', protocol: 'openai', providerId: 'z.ai' }, valid: true };
    const pd = diff(pCase, 'runtime.protocol', 'constructor', 'openai', { runtime: { protocol: 'constructor' } }, pAnswer);
    expect(classifyWith('15-prototype-stored-protocol', pd, live([[pGarbage, pAnswer]]))).toBe('15-prototype-stored-protocol');
    expect(classifyWith('15-prototype-stored-protocol', { ...pd, field: 'ret.protocol' }, live([[pGarbage, pAnswer]]))).toBeNull();
  });
});

describe('the entries are disjoint: one difference has at most one explanation', () => {
  it('a prototype-named whole case is never also a `run` or a stored-protocol difference', () => {
    const s = spec('fn', 'constructor', 'zzz-no-such-model', 'openai');
    const unknownCells: Cells = { noStream: false };
    const d = diff(s, 'noStream', THROW, false, { noStream: THROW }, unknownCells);
    const map = live([[spec('fn', 'no-such-provider', 'zzz-no-such-model', 'openai', 'unknown'), unknownCells]]);
    expect(ALLOWANCES.filter((a) => a.accepts(d, map)).map((a) => a.id)).toEqual(['15-prototype-wire']);
  });
});


describe('5-tools-on-chat: Astra and 6.1 Sol on the Chat Completions wire of direct OpenAI, nothing else', () => {
  const ID = '5-tools-on-chat';
  const request = (over: Record<string, unknown> = {}) => ({ path: '/chat/completions', tools: 1, stream: true, auth: 'authorization', keys: 'max_completion_tokens,messages,model,stream,stream_options,tool_choice,tools', ...over });
  const fnCase = (model: string, over: { provider?: string; scenario?: string; oldWire?: string; newWire?: string; old?: unknown; now?: unknown; field?: string } = {}) => {
    const s = spec('fn', over.provider ?? 'openai', model, over.scenario ?? 'openai', 'catalogue');
    const d = diff(s, over.field ?? 'official.chat.native', over.old ?? true, over.now ?? false,
      { 'official.chat.wire': over.oldWire ?? 'chat', 'official.chat.native': true }, { 'official.chat.wire': over.newWire ?? 'chat', 'official.chat.native': false });
    return classifyWith(ID, d, live([]));
  };

  describe('fn cells', () => {
    it('accepts a native flag that went true -> false for the two families (any spelling) when the wire is chat before and after', () => {
      for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'GPT-6-ASTRA', 'gpt-6-1-sol', 'openai/gpt-6.1-sol', 'gpt-6-astra-2026-09-01']) expect(fnCase(model), model).toBe(ID);
    });
    it('not for another model, another provider, another stored protocol, or the other direction', () => {
      for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-4.1', 'zzz', 'gpt-6']) expect(fnCase(model), model).toBeNull();
      for (const provider of ['openrouter', 'z.ai', 'no-such-provider']) expect(fnCase('gpt-6-astra', { provider }), provider).toBeNull();
      expect(fnCase('gpt-6-astra', { scenario: 'anthropic' })).toBeNull();
      expect(fnCase('gpt-6-astra', { old: false, now: true })).toBeNull();
      expect(fnCase('gpt-6-astra', { old: true, now: true })).toBeNull();
    });
    it('not when the entry in use is the Responses one (Astra calls tools there): wire responses before or after, or a cell that is not a native flag', () => {
      expect(fnCase('gpt-6-astra', { newWire: 'responses' })).toBeNull();
      expect(fnCase('gpt-6-astra', { oldWire: 'responses' })).toBeNull();
      expect(fnCase('gpt-6-astra', { newWire: '<absent>' })).toBeNull();
      expect(fnCase('gpt-6-astra', { field: 'official.chat.wire' })).toBeNull();
      expect(fnCase('gpt-6-astra', { field: 'official.chat.dialect' })).toBeNull();
      expect(fnCase('gpt-6-astra', { field: 'noStream' })).toBeNull();
    });
  });

  describe('agentwire cells', () => {
    const wireCase = (model: string, over: { scenario?: string; field?: string; old?: unknown; now?: unknown; oldWire?: unknown; newWire?: unknown; provider?: string } = {}) => {
      const s = spec('agentwire', over.provider ?? 'openai', model, over.scenario ?? 'openai|chat|unset|unset', 'catalogue');
      const d = diff(s, over.field ?? 'run.useNative', over.old ?? true, over.now ?? false, { wire: over.oldWire ?? 'chat' }, { wire: over.newWire ?? 'chat' });
      return classifyWith(ID, d, live([]));
    };
    it('accepts run.useNative true -> false for the families on a chat wire with the stored protocol openai', () => {
      for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'GPT-6-ASTRA']) expect(wireCase(model), model).toBe(ID);
    });
    it('not the notice (it does not change), not another model or provider, not another stored protocol, not on Responses', () => {
      expect(wireCase('gpt-6-astra', { field: 'run.notice' })).toBeNull();
      expect(wireCase('gpt-6-astra', { field: 'run' })).toBeNull();
      expect(wireCase('gpt-6-sol')).toBeNull();
      expect(wireCase('gpt-6-astra', { provider: 'openrouter' })).toBeNull();
      expect(wireCase('gpt-6-astra', { scenario: 'anthropic|auto|unset|unset' })).toBeNull();
      expect(wireCase('gpt-6-astra', { newWire: 'responses' })).toBeNull();
      expect(wireCase('gpt-6-astra', { oldWire: 'responses' })).toBeNull();
      expect(wireCase('gpt-6-astra', { old: false, now: true })).toBeNull();
    });
  });

  describe('agentchat cells', () => {
    const chatCase = (model: string, before: Record<string, unknown>, after: Record<string, unknown>, field: string, over: { provider?: string; scenario?: string; extraAfter?: Record<string, unknown>[] } = {}) => {
      const s = spec('agentchat', over.provider ?? 'openai', model, over.scenario ?? 'openai|chat|official|stream', 'catalogue');
      const d = diff(s, field, 1, 0, { requests: [before] }, { requests: [after, ...(over.extraAfter ?? [])] });
      return classifyWith(ID, d, live([]));
    };
    const textRequest = request({ tools: 0, keys: 'max_completion_tokens,messages,model,stream' });
    it('accepts the real shape: the same chat call, the three keys of the tools request gone, no tools', () => {
      for (const field of ['requests[0].tools', 'requests[0].keys']) expect(chatCase('gpt-6-astra', request(), textRequest, field), field).toBe(ID);
      // a plain (not streamed) request has no stream_options
      const plainBefore = request({ stream: false, keys: 'max_completion_tokens,messages,model,stream,tool_choice,tools' });
      const plainAfter = request({ stream: false, tools: 0, keys: 'max_completion_tokens,messages,model,stream' });
      expect(chatCase('gpt-6.1-sol', plainBefore, plainAfter, 'requests[0].keys', { scenario: 'openai|auto|foreign|plain' })).toBe(ID);
    });
    it('not on Responses, not another path, not a changed stream flag or auth header', () => {
      expect(chatCase('gpt-6-astra', request({ path: '/responses' }), { ...textRequest, path: '/responses' }, 'requests[0].tools')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), { ...textRequest, path: '/responses' }, 'requests[0].tools')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), { ...textRequest, stream: false }, 'requests[0].tools')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), { ...textRequest, auth: 'x-api-key' }, 'requests[0].keys')).toBeNull();
    });
    it('not when anything else changed in the body: a key added, a key lost besides the three, tools still there, or tools that never were', () => {
      expect(chatCase('gpt-6-astra', request(), request({ tools: 0, keys: 'max_completion_tokens,messages,model,stream,temperature' }), 'requests[0].keys')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), request({ tools: 0, keys: 'messages,model,stream' }), 'requests[0].keys')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), request({ tools: 1, keys: 'max_completion_tokens,messages,model,stream' }), 'requests[0].tools')).toBeNull();
      expect(chatCase('gpt-6-astra', request({ tools: 0, keys: 'max_completion_tokens,messages,model,stream,tool_choice' }), textRequest, 'requests[0].keys')).toBeNull();
      expect(chatCase('gpt-6-astra', request({ keys: 'max_completion_tokens,messages,model,stream,stream_options,tool_choice' }), textRequest, 'requests[0].keys')).toBeNull();
    });
    it('not when the number of requests changed (a fallback that now needs a second request is a real change), nor another cell of the request', () => {
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[0].tools', { extraAfter: [textRequest] })).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[0].path')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[0].stream')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'ended')).toBeNull();
    });
    it('not for another model, another provider, another stored protocol, or an index that does not exist', () => {
      expect(chatCase('gpt-6-sol', request(), textRequest, 'requests[0].tools')).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[0].tools', { provider: 'openrouter' })).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[0].tools', { scenario: 'anthropic|auto|official|stream' })).toBeNull();
      expect(chatCase('gpt-6-astra', request(), textRequest, 'requests[1].tools')).toBeNull();
    });
  });

  it('is limited to the three kinds that carry it: a thinking, set or delegate case is not excused', () => {
    for (const kind of ['thinking', 'set', 'protocol', 'delegate', 'persona', 'validate', 'proto', 'setting'] as Kind[]) {
      const s = spec(kind, 'openai', 'gpt-6-astra', 'openai', 'catalogue');
      expect(classifyWith(ID, diff(s, 'official.chat.native', true, false, { 'official.chat.wire': 'chat' }, { 'official.chat.wire': 'chat' }), live([])), kind).toBeNull();
    }
  });
  it('the family rule is the written-out one', () => {
    expect(cannotCallToolsOnChat('gpt-6-astra')).toBe(true);
    expect(cannotCallToolsOnChat('GPT-6.1-SOL')).toBe(true);
    expect(cannotCallToolsOnChat('openai/gpt-6.1-sol-2026-09-01')).toBe(true);
    for (const model of ['gpt-6-sol', 'gpt-6', 'gpt-6-astra2', 'gpt-6-astronaut', 'gpt-6-1-sold', 'x-gpt-6-astra', '']) expect(cannotCallToolsOnChat(model), model).toBe(false);
  });
  it('is disjoint from the three prototype entries over a prototype-named provider', () => {
    const s = spec('fn', 'constructor', 'gpt-6-astra', 'openai');
    const d = diff(s, 'official.chat.native', true, false, { 'official.chat.wire': 'chat' }, { 'official.chat.wire': 'chat' });
    expect(ALLOWANCES.filter((a) => a.accepts(d, live([]))).map((a) => a.id)).toEqual([]);
  });
});

describe('12-validate-ollama-no-auth: Ollama\'s key check has no Authorization header, nothing else changes', () => {
  const of = (provider: string) => spec('validate', provider, '', '', 'catalogue');
  const request = { url: 'http://localhost:11434/v1/chat/completions', method: 'POST', auth: 'authorization', keys: 'max_tokens,messages,model', model: 'llama3.2' };
  const old: Cells = { ret: { valid: true }, requests: [request] };
  const now: Cells = { ret: { valid: true }, requests: [{ ...request, auth: '' }] };
  const d = diff(of('ollama'), 'requests[0].auth', 'authorization', '', old, now);

  it('accepts the real shape', () => {
    expect(classifyWith('12-validate-ollama-no-auth', d, live([]))).toBe('12-validate-ollama-no-auth');
  });
  it('is about Ollama, the validate kind, the auth cell and the header going away', () => {
    for (const provider of ['custom', 'z.ai', 'openai', 'no-such-provider']) expect(classifyWith('12-validate-ollama-no-auth', { ...d, spec: of(provider) }, live([])), provider).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', { ...d, spec: { ...of('ollama'), kind: 'agentchat' } }, live([]))).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', { ...d, field: 'requests[0].url' }, live([]))).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', { ...d, old: 'x-api-key' }, live([]))).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', { ...d, new: 'x-api-key' }, live([]))).toBeNull();
  });
  it('does not excuse a case where anything else moved (another URL, a changed answer, a lost request)', () => {
    const other = (cells: Cells) => ({ ...d, newCells: cells });
    expect(classifyWith('12-validate-ollama-no-auth', other({ ret: { valid: true }, requests: [{ ...request, auth: '', url: 'http://x/v1/chat/completions' }] }), live([]))).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', other({ ret: { valid: false }, requests: [{ ...request, auth: '' }] }), live([]))).toBeNull();
    expect(classifyWith('12-validate-ollama-no-auth', other({ ret: { valid: true }, requests: [] }), live([]))).toBeNull();
  });
});

// Step 3.5c1: 35b1-fallback-protocol was RETIRED (/protocol is a removed command and calls getCurrentProvider no more, so the entry could accept nothing; its cells are
// 35c1-protocol-removed's). Its negative controls went with it; the controls below are those of the entry that replaced it.
describe('35c1-protocol-removed: every /protocol case answers with the removed-command sentence and writes nothing (step 3.5c1 O4, O10)', () => {
  const select: unknown[] = [['showSelect', 'Select Protocol', [{ key: 'openai', label: 'OpenAI Compatible' }, { key: 'anthropic', label: 'Anthropic Protocol' }], 'openai']];
  const only: unknown[] = [['notify', 'Grok (xAI) only supports OpenAI Compatible protocol']];
  const newCells: Cells = { calls: [['notify', PROTOCOL_REDIRECT]], ended: 'ok', writes: [] };
  const s = (provider: string, scenario = 'openai', cls = 'catalogue', kind: Kind = 'protocol'): WSpec => ({ kind, provider, model: '', cls, scenario });
  const run = (spec_: WSpec, before: Cells, after: Cells = newCells, field = 'calls[0][1]') => classifyWith('35c1-protocol-removed', diff(spec_, field, 'x', 'y', before, after), live([]));

  it('the sentence written out here is the one of the removed-command table, and it names /provider use with an example', () => {
    expect(removedCommandMessage('protocol')).toBe(PROTOCOL_REDIRECT);
    expect(PROTOCOL_REDIRECT).toContain('/provider use <id> <protocol>');
    expect(PROTOCOL_REDIRECT).toContain('/provider use z.ai anthropic');
  });
  it('accepts the real shapes: the picker or "only supports", with no write or with the fallback write of a provider that does not exist', () => {
    expect(run(s('z.ai'), { calls: select, ended: 'ok', writes: [] })).toBe('35c1-protocol-removed');
    expect(run(s('grok'), { calls: only, ended: 'ok', writes: [] })).toBe('35c1-protocol-removed');
    expect(run(s('no-such-provider', 'undefined', 'unknown'), { calls: select, ended: 'ok', writes: [['provider', 'z.ai']] }, newCells, 'writes[0][1]')).toBe('35c1-protocol-removed');
    expect(run(s('constructor', 'anthropic', 'prototype'), { calls: select, ended: 'ok', writes: [['provider', 'z.ai']] })).toBe('35c1-protocol-removed');
  });
  it('accepts only the exact new case: another sentence, an "Unknown command", a write, an extra call or an error are not excused', () => {
    const before: Cells = { calls: select, ended: 'ok', writes: [] };
    expect(run(s('z.ai'), before, { ...newCells, calls: [['notify', 'Unknown command: /protocol']] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, calls: [['notify', `${PROTOCOL_REDIRECT} `]] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, calls: [] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, calls: [['notify', PROTOCOL_REDIRECT], ['notify', PROTOCOL_REDIRECT]] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, writes: [['provider', 'z.ai']] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, writes: [['protocol', 'openai']] })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, ended: 'throw: boom' })).toBeNull();
    expect(run(s('z.ai'), before, { ...newCells, calls: [['showSelect', 'Select Protocol', [], 'openai']] })).toBeNull();
  });
  it('is about recorded /protocol answers only: another recorded shape or another recorded write is not excused', () => {
    expect(run(s('z.ai'), { calls: [['notify', 'something else']], ended: 'ok', writes: [] })).toBeNull();
    expect(run(s('z.ai'), { calls: [['showSelect', 'Select Provider', [], 'z.ai']], ended: 'ok', writes: [] })).toBeNull();
    expect(run(s('z.ai'), { calls: [...select, ...select], ended: 'ok', writes: [] })).toBeNull();
    expect(run(s('z.ai'), { calls: select, ended: 'ok', writes: [['provider', 'kimi']] })).toBeNull();
    expect(run(s('z.ai'), { calls: select, ended: 'ok', writes: [['provider', 'z.ai'], ['protocol', 'openai']] })).toBeNull();
    expect(run(s('z.ai'), { calls: select, ended: 'throw: x', writes: [] })).toBeNull();
  });
  it('is limited to the kind protocol: a set, fn, thinking or persona case with the same cells is not excused', () => {
    const before: Cells = { calls: select, ended: 'ok', writes: [] };
    for (const kind of ['set', 'fn', 'persona', 'delegate', 'validate', 'thinking'] as Kind[]) expect(run(s('z.ai', 'openai', 'catalogue', kind), before), kind).toBeNull();
  });
});

// ---------------------------------------------------------------- step 3.6a: the two entries of the migration, with their negative controls

describe('36a-refused-base and 36a-forced-responses-proxy (step 3.6a): the answer of the same case without the thing named, and nothing else', () => {
  const RESP: Cells = { wire: 'responses', run: { useNative: true, notice: '<absent>' } };
  const CHAT: Cells = { wire: 'chat', run: { useNative: false, notice: 'gpt-6-astra cannot call tools over Chat Completions ...' } };
  const caps = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|auto|unset|official-caps', 'catalogue');
  const capsBaseline = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|auto|unset|unset', 'catalogue');
  const forcedProxy = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|responses|unset|foreign', 'catalogue');
  const forcedBaseline = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|auto|unset|foreign', 'catalogue');

  it('a real example of each (before -> after): official-caps chat -> responses as with no variable; forced through foreign responses -> chat as unforced', () => {
    const map = live([[caps, RESP], [capsBaseline, RESP], [forcedProxy, CHAT], [forcedBaseline, CHAT]]);
    expect(classify(diff(caps, 'wire', 'chat', 'responses', CHAT, RESP), map)).toBe('36a-refused-base');
    expect(classify(diff(forcedProxy, 'wire', 'responses', 'chat', RESP, CHAT), map)).toBe('36a-forced-responses-proxy');
    const thinking = spec('thinking', 'openai', 'gpt-6-sol', 'high|openai|responses|unset|foreign', 'catalogue');
    const thinkingBaseline = spec('thinking', 'openai', 'gpt-6-sol', 'high|openai|auto|unset|foreign', 'catalogue');
    const text: Cells = { calls: [['notify', 'Thinking effort: high']] };
    expect(acceptsForcedResponsesProxy(diff(thinking, 'calls[0][1]', 'x', 'Thinking effort: high', {}, text), live([[thinkingBaseline, text]]))).toBe(true);
  });

  it('refuses an answer that is not the baseline\'s (one cell differs), a missing baseline, another provider, another base, an unforced case', () => {
    const other: Cells = { ...RESP, run: { useNative: false, notice: '<absent>' } };
    expect(acceptsRefusedBase(diff(caps, 'wire', 'chat', 'responses', CHAT, RESP), live([[capsBaseline, other]]))).toBe(false);
    expect(acceptsRefusedBase(diff(caps, 'wire', 'chat', 'responses', CHAT, RESP), live([]))).toBe(false);
    const zai = spec('agentwire', 'z.ai', 'glm-5.3', 'openai|auto|unset|official-caps', 'catalogue');
    expect(acceptsRefusedBase(diff(zai, 'wire', 'chat', 'responses', CHAT, RESP), live([[spec('agentwire', 'z.ai', 'glm-5.3', 'openai|auto|unset|unset', 'catalogue'), RESP]]))).toBe(false);
    const foreignCaps = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|auto|unset|foreign', 'catalogue');
    expect(acceptsRefusedBase(diff(foreignCaps, 'wire', 'chat', 'responses', CHAT, RESP), live([[capsBaseline, RESP]]))).toBe(false);
    expect(acceptsForcedResponsesProxy(diff(forcedProxy, 'wire', 'responses', 'chat', RESP, CHAT), live([[forcedBaseline, other]]))).toBe(false);
    expect(acceptsForcedResponsesProxy(diff(forcedProxy, 'wire', 'responses', 'chat', RESP, CHAT), live([]))).toBe(false);
    // an UNFORCED case whose answer is its own (the baseline itself): nothing names a force there
    expect(acceptsForcedResponsesProxy(diff(forcedBaseline, 'wire', 'responses', 'chat', RESP, CHAT), live([[forcedBaseline, CHAT]]))).toBe(false);
    const notForced = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|chat|unset|foreign', 'catalogue');
    expect(acceptsForcedResponsesProxy(diff(notForced, 'wire', 'responses', 'chat', RESP, CHAT), live([[notForced, CHAT], [forcedBaseline, CHAT]]))).toBe(false);
    const official = spec('agentwire', 'openai', 'gpt-6-astra', 'openai|responses|unset|official', 'catalogue');
    expect(acceptsForcedResponsesProxy(diff(official, 'wire', 'responses', 'chat', RESP, CHAT), live([[spec('agentwire', 'openai', 'gpt-6-astra', 'openai|auto|unset|official', 'catalogue'), CHAT]]))).toBe(false);
    const anthropic = spec('agentwire', 'anthropic', 'claude-opus-5-5', 'openai|responses|unset|foreign', 'catalogue');
    expect(acceptsForcedResponsesProxy(diff(anthropic, 'wire', 'responses', 'chat', RESP, CHAT), live([[spec('agentwire', 'anthropic', 'claude-opus-5-5', 'openai|auto|unset|foreign', 'catalogue'), CHAT]]))).toBe(false);
  });
});
