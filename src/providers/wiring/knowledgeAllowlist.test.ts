/**
 * Negative controls for knowledgeAllowlist.ts (the lesson of review 3.3a, T-1): the real corpus holds no difference that a
 * WIDER predicate would newly accept, so widening one survives every test that only runs the corpus. These synthetic
 * differences must NOT be explained, and the few that must be are pinned so the controls cannot pass on a predicate that
 * accepts nothing.
 */
import { describe, expect, it } from 'vitest';
import { acceptsRewindUnselectable, classify, expectedPricingLines, isNotOwn, isOwnId, isPrototypePair } from './knowledgeAllowlist';
import type { Allowance } from './knowledgeAllowlist';
import type { CellDifference, Cells, KSpec } from './knowledge';
import { keyOf } from './knowledge';

const spec = (kind: KSpec['kind'], provider: string, model: string, scenario = '', cls = 'x', full: 0 | 1 = 0): KSpec => ({ kind, provider, model, cls, scenario, full });
const diff = (s: KSpec, field: string, old: unknown, now: unknown, oldCells: Cells = {}, newCells: Cells = {}): CellDifference =>
  ({ key: keyOf(s), spec: s, field, old, new: now, oldCells, newCells });
const live = (entries: Array<[KSpec, Cells]> = []): ReadonlyMap<string, Cells> => new Map(entries.map(([s, c]) => [keyOf(s), c]));

/** The cells of a case that moved from a price to none: old cost, new cost 0. */
const moved = (cost: number): { oldCells: Cells; newCells: Cells } => ({
  oldCells: { session: { cost, billable: cost }, bd0: [['p', 'm', 1, 1, 0, 0, cost, '<absent>']] },
  newCells: { session: { cost: 0, billable: 0 }, bd0: [['p', 'm', 1, 1, 0, 0, 0, '<absent>']], 'report$': [0], 'detail$': [0] },
});

describe('the knowledge of the old catalogue the predicates stand on', () => {
  it('knows which ids a provider owns', () => {
    expect(isOwnId('anthropic', 'claude-opus-5-5')).toBe(true);
    expect(isOwnId('z.ai', 'glm-5.2')).toBe(true); // retired, still an own id
    expect(isOwnId('anthropic', 'claude-sonnet-4-6')).toBe(true); // the orphan row parked on anthropic
    expect(isOwnId('z.ai', 'claude-opus-5-5')).toBe(false);
    expect(isOwnId('ollama', 'llama3.2')).toBe(true); // the placeholder of the 3.x list (SCHEMA 21 #12 drops it; it had no price or window)
    expect(isOwnId('ollama', 'gpt-5.5')).toBe(false);
    expect(isNotOwn('openrouter', 'claude-opus-5-5')).toBe(false); // a forwarding provider carries every row
    expect(isNotOwn('no-such-provider', 'gpt-5.5')).toBe(true);
    expect(isPrototypePair('z.ai', 'constructor')).toBe(true);
    expect(isPrototypePair('toString', 'glm-5.3')).toBe(true);
    expect(isPrototypePair('z.ai', 'glm-5.3')).toBe(false);
  });
});

describe('1-not-own stays narrow', () => {
  const foreign = spec('cost', 'z.ai-api', 'claude-opus-5-5', 'plain');

  it('explains the cost of another vendor\'s id going to zero (pinned, so the controls below mean something)', () => {
    const { oldCells, newCells } = moved(0.24);
    expect(classify(diff(foreign, 'bd0[0][6]', 0.24, 0, oldCells, newCells), live())).toBe('1-not-own');
    expect(classify(diff(foreign, 'session.cost', 0.24, 0, oldCells, newCells), live())).toBe('1-not-own');
  });

  it('does not explain an OWN id losing its price, or a forwarding provider doing so', () => {
    const { oldCells, newCells } = moved(0.24);
    expect(classify(diff(spec('cost', 'anthropic', 'claude-opus-5-5', 'plain'), 'bd0[0][6]', 0.24, 0, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(spec('cost', 'openrouter', 'claude-opus-5-5', 'plain'), 'bd0[0][6]', 0.24, 0, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(spec('cost', 'modelscope', 'glm-5.3', 'plain'), 'bd0[0][6]', 0.24, 0, oldCells, newCells), live())).toBeNull();
  });

  it('explains only a fall to zero from a positive cost', () => {
    const { oldCells, newCells } = moved(0.24);
    expect(classify(diff(foreign, 'bd0[0][6]', 0.24, 0.1, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(foreign, 'bd0[0][6]', 0.24, 0.24 * 1.5, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(foreign, 'bd0[0][6]', 0, 0.24, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(foreign, 'session.cost', 0.24, 0.0001, oldCells, newCells), live())).toBeNull();
  });

  it('explains a changed report only when nothing was priced any more and the numbers moved', () => {
    const { oldCells, newCells } = moved(0.24);
    expect(classify(diff(foreign, 'report.h', 'aaaa', 'bbbb', oldCells, newCells), live())).toBe('1-not-own');
    expect(classify(diff(foreign, 'report$[0]', 0.24, 0, oldCells, newCells), live())).toBe('1-not-own');
    // money is still printed: the numbers did not explain it
    expect(classify(diff(foreign, 'report.h', 'aaaa', 'bbbb', oldCells, { ...newCells, 'report$': [0.24] }), live())).toBeNull();
    // the cost did not move: a text that changed alone is a text bug
    const still = { oldCells: { session: { cost: 0.24 } }, newCells: { session: { cost: 0.24 }, 'report$': [0.24] } };
    expect(classify(diff(foreign, 'report.h', 'aaaa', 'bbbb', still.oldCells, still.newCells), live())).toBeNull();
  });

  it('never explains a change of the command, the message count or the layout flags of a case with no 3.x defect', () => {
    const { oldCells, newCells } = moved(0.24);
    for (const field of ['command', 'messages', 'directIsReport', 'hasPricingHeader']) {
      expect(classify(diff(foreign, field, 'ok', 'throw: x', oldCells, newCells), live()), field).toBeNull();
    }
  });

  it('explains the window of another vendor\'s id only when it falls to what the provider answers for an unknown id', () => {
    const s = spec('context', 'z.ai', 'claude-opus-5-5');
    const baselineKey = spec('context', 'z.ai', 'zzz-no-such-model', '', 'unknown');
    expect(classify(diff(s, 'ctx', 1_000_000, 128_000), live([[baselineKey, { ctx: 128_000 }]]))).toBe('1-not-own');
    expect(classify(diff(s, 'ctx', 1_000_000, 200_000), live([[baselineKey, { ctx: 128_000 }]]))).toBeNull();
    expect(classify(diff(s, 'ctx', 1_000_000, 128_000), live())).toBeNull();
    // an own id, and a forwarding provider
    expect(classify(diff(spec('context', 'anthropic', 'claude-opus-5-5'), 'ctx', 1_000_000, 128_000), live([[spec('context', 'anthropic', 'zzz-no-such-model', '', 'unknown'), { ctx: 128_000 }]]))).toBeNull();
    expect(classify(diff(spec('context', 'openrouter', 'claude-opus-5-5'), 'ctx', 1_000_000, 128_000), live([[spec('context', 'openrouter', 'zzz-no-such-model', '', 'unknown'), { ctx: 128_000 }]]))).toBeNull();
  });

  it('a mixed scope: only the rows of ids the provider does not list, and the totals fall by exactly their old cost', () => {
    const s = spec('mixed', 'anthropic', '', 'mix1', 'mix', 1);
    const oldCells: Cells = {
      bd0: [
        ['anthropic', 'claude-opus-5-5', 1, 1, 0, 0, 0.3, '<absent>'],
        ['no-such-provider', 'gpt-5.5', 1, 1, 0, 0, 0.06, '<absent>'],
      ],
      session: { cost: 0.36, billable: 0.36 },
    };
    const newCells: Cells = { ...oldCells, session: { cost: 0.3, billable: 0.3 }, report: 'x have no pricing entry', bd0: [oldCells.bd0 && (oldCells.bd0 as unknown[][])[0], ['no-such-provider', 'gpt-5.5', 1, 1, 0, 0, 0, '<absent>']] };
    expect(classify(diff(s, 'bd0[1][6]', 0.06, 0, oldCells, newCells), live())).toBe('1-not-own');
    expect(classify(diff(s, 'session.cost', 0.36, 0.3, oldCells, newCells), live())).toBe('1-not-own');
    // the row of an own id, a total that fell by more, and a row that went somewhere else
    expect(classify(diff(s, 'bd0[0][6]', 0.3, 0, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(s, 'session.cost', 0.36, 0.2, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(s, 'bd0[1][6]', 0.06, 0.01, oldCells, newCells), live())).toBeNull();
    expect(classify(diff(s, 'bd0[1][0]', 'no-such-provider', 'other', oldCells, newCells), live())).toBeNull();
  });
});

describe('15-prototype-names stays narrow', () => {
  const defective: Cells = { session: { cost: 'NaN' }, command: 'throw: r.toFixed is not a function' };
  const clean: Cells = { session: { cost: 0 }, command: 'ok' };

  it('explains the old defect gone: a NaN cost to zero, a function window to the default, a function "replacement" to the model itself (pinned)', () => {
    const s = spec('cost', 'z.ai', 'constructor', 'plain');
    expect(classify(diff(s, 'session.cost', 'NaN', 0, defective, clean), live())).toBe('15-prototype-names');
    const c = spec('context', 'z.ai', 'constructor');
    expect(classify(diff(c, 'ctx', '<function>', 128_000), live([[spec('context', 'z.ai', 'zzz-no-such-model', '', 'unknown'), { ctx: 128_000 }]]))).toBe('15-prototype-names');
    expect(classify(diff(spec('profile', 'z.ai', 'constructor'), 'model', '<function>', 'constructor'), live())).toBe('15-prototype-names');
    expect(classify(diff(spec('persona', 'modelscope', 'toString'), 'runtime[1]', '<function>', 'toString'), live())).toBe('15-prototype-names');
    expect(classify(diff(spec('startup', 'constructor', 'name'), 'model', 'Object', 'name'), live())).toBe('15-prototype-names');
  });

  it('does not explain an ordinary pair, or a defect that is still there', () => {
    expect(classify(diff(spec('cost', 'z.ai', 'glm-5.3', 'plain'), 'session.cost', 'NaN', 0, defective, clean), live())).toBeNull();
    const still: Cells = { session: { cost: 'NaN' }, command: 'throw: still' };
    expect(classify(diff(spec('cost', 'z.ai', 'constructor', 'plain'), 'session.cost', 'NaN', 0, defective, still), live())).toBeNull();
    // a cost that went to something other than zero
    expect(classify(diff(spec('cost', 'z.ai', 'constructor', 'plain'), 'session.cost', 'NaN', 0.5, defective, { ...clean, session: { cost: 0.5 } }), live())).toBeNull();
    // a window that did not become the provider's answer for an unknown id
    expect(classify(diff(spec('context', 'z.ai', 'constructor'), 'ctx', '<function>', 999, {}, {}), live([[spec('context', 'z.ai', 'zzz-no-such-model', '', 'unknown'), { ctx: 128_000 }]]))).toBeNull();
  });

  it('does not explain a replacement of an id that IS a retired id, or one that did not become the model itself', () => {
    expect(classify(diff(spec('profile', 'z.ai', 'glm-5.2'), 'model', 'glm-5.3', 'glm-5.2'), live())).toBeNull();
    expect(classify(diff(spec('profile', 'z.ai', 'constructor'), 'model', '<function>', 'something else'), live())).toBeNull();
    expect(classify(diff(spec('rewind', 'z.ai', 'glm-5.2'), 'model', 'glm-5.3', 'glm-5.2'), live())).toBeNull();
    expect(classify(diff(spec('startup', 'z.ai', 'glm-5.2'), 'model', 'glm-5.3', 'glm-5.2'), live())).toBeNull();
    // a retired id of a provider named like a prototype member would still be a retired id: none exists, so the controls use a real one
    expect(classify(diff(spec('persona', 'z.ai', 'glm-5.2'), 'runtime[1]', 'glm-5.3', 'glm-5.2'), live())).toBeNull();
  });

  it('explains the shown text only when the model is printed as it is and no "no longer offered" remains', () => {
    const s = spec('rewind', 'z.ai', 'constructor', 'switch');
    expect(classify(diff(s, 'shown', 'Provider: `z.ai` · Model: `function Object() {}` (the checkpoint\'s `constructor` is no longer offered)', 'Provider: `z.ai` · Model: `constructor`'), live())).toBe('15-prototype-names');
    expect(classify(diff(s, 'shown', 'a', 'Provider: `z.ai` · Model: `constructor` (the checkpoint\'s `constructor` is no longer offered)'), live())).toBeNull();
    expect(classify(diff(s, 'shown', 'a', 'Provider: `z.ai` · Model: `other`'), live())).toBeNull();
  });
});

describe('15-prototype-names: a changed text or layout flag is the unknown id\'s, nothing else (review 3.3b, R3b-4)', () => {
  const s = spec('cost', 'z.ai', 'constructor', 'plain');
  const unknown = spec('cost', 'z.ai', 'zzz-no-such-model', 'plain', 'unknown');
  const baseline: Cells = { command: 'ok', messages: 3, directIsReport: true, hasPricingHeader: false, report: 'Cost of zzz-no-such-model: $0.0000', 'report$': [0], detail: 'detail of zzz-no-such-model', 'detail$': [0] };
  const was: Cells = { session: { cost: 'NaN' }, command: 'throw: x', report: 'r', 'report$': ['NaN'], detail: 'd', 'detail$': ['NaN'] };
  const now: Cells = { ...baseline, report: 'Cost of constructor: $0.0000', detail: 'detail of constructor' };
  const withBaseline = live([[unknown, baseline]]);

  it('explains a report, a detail, the command and the layout flags that equal the unknown id\'s (pinned)', () => {
    expect(classify(diff(s, 'report', 'r', now.report, was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'detail', 'd', now.detail, was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'report$[0]', 'NaN', 0, was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'command', 'throw: x', 'ok', was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'messages', 1, 3, was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'directIsReport', false, true, was, now), withBaseline)).toBe('15-prototype-names');
    expect(classify(diff(s, 'hasPricingHeader', true, false, was, now), withBaseline)).toBe('15-prototype-names');
  });

  it('does not explain a text, flag or count that is NOT the unknown id\'s, nor any of them without an unknown-id case to compare with', () => {
    expect(classify(diff(s, 'report', 'r', 'Cost of constructor: $0.1000', was, { ...now, report: 'Cost of constructor: $0.1000' }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'report', 'r', now.report, was, { ...now, 'report$': [0.5] }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'detail', 'd', 'another text', was, { ...now, detail: 'another text' }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'messages', 1, 4, was, { ...now, messages: 4 }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'directIsReport', false, false, was, { ...now, directIsReport: false }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'hasPricingHeader', false, true, was, { ...now, hasPricingHeader: true }), withBaseline)).toBeNull();
    expect(classify(diff(s, 'command', 'throw: x', 'throw: y', was, { ...now, command: 'throw: y' }), withBaseline)).toBeNull();
    for (const field of ['report', 'detail', 'command', 'messages', 'directIsReport', 'hasPricingHeader']) {
      expect(classify(diff(s, field, 'x', now[field], was, now), live()), field).toBeNull();
    }
  });
});

describe('15.4-negative-reported stays narrow', () => {
  const s = spec('cost', 'anthropic', 'claude-opus-5-5', 'rep-neg');
  const plain = spec('cost', 'anthropic', 'claude-opus-5-5', 'plain');
  const plainCells: Cells = { bd0: [['anthropic', 'claude-opus-5-5', 50000, 2000, 0, 0, 0.24, '<absent>']], session: { cost: 0.24, billable: 0.24 } };
  const oldCells: Cells = { bd0: [['anthropic', 'claude-opus-5-5', 50000, 2000, 0, 0, -0.5, '<absent>']], session: { cost: -0.5, billable: -0.5 } };

  it('explains a negative reported amount giving way to the cost `plain` gives (pinned)', () => {
    expect(classify(diff(s, 'bd0[0][6]', -0.5, 0.24, oldCells, plainCells), live([[plain, plainCells]]))).toBe('15.4-negative-reported');
    expect(classify(diff(s, 'session.cost', -0.5, 0.24, oldCells, plainCells), live([[plain, plainCells]]))).toBe('15.4-negative-reported');
  });

  it('does not explain any other scenario, any other old figure, or a cost that is not the plain one', () => {
    expect(classify(diff({ ...s, scenario: 'rep-pos' }, 'bd0[0][6]', -0.5, 0.24, oldCells, plainCells), live([[plain, plainCells]]))).toBeNull();
    expect(classify(diff(s, 'bd0[0][6]', 0.5, 0.24, oldCells, plainCells), live([[plain, plainCells]]))).toBeNull();
    expect(classify(diff(s, 'bd0[0][6]', -0.5, 0.25, oldCells, plainCells), live([[plain, plainCells]]))).toBeNull();
    expect(classify(diff(s, 'bd0[0][6]', -0.5, 0.24, oldCells, plainCells), live())).toBeNull(); // no plain case to compare with
  });

  it('explains a text only if it is the plain text, and not for a case with a 3.x defect', () => {
    const texts: Cells = { ...plainCells, report: 'r', 'report$': [0.24] };
    const was: Cells = { ...oldCells, report: 'r', 'report$': [-0.5] };
    expect(classify(diff(s, 'report$[0]', -0.5, 0.24, was, texts), live([[plain, texts]]))).toBe('15.4-negative-reported');
    expect(classify(diff(s, 'report$[0]', -0.5, 0.24, was, { ...texts, 'report$': [0.25] }), live([[plain, texts]]))).toBeNull();
    expect(classify(diff(s, 'report$[0]', -0.5, 0.24, { ...was, command: 'throw: x' }, texts), live([[plain, texts]]))).toBeNull();
  });
});

describe('15.4-negative-reported: the billable total and the text, and the way it meets 1-not-own (review 3.3b, R3b-4)', () => {
  const s = spec('cost', 'anthropic', 'claude-opus-5-5', 'rep-neg');
  const plain = spec('cost', 'anthropic', 'claude-opus-5-5', 'plain');
  const plainCells: Cells = { bd0: [['anthropic', 'claude-opus-5-5', 50000, 2000, 0, 0, 0.24, '<absent>']], session: { cost: 0.24, billable: 0.24 }, report: 'r', 'report$': [0.24] };
  const was: Cells = { bd0: [['anthropic', 'claude-opus-5-5', 50000, 2000, 0, 0, -0.5, '<absent>']], session: { cost: -0.5, billable: -0.5 }, report: 'r', 'report$': [-0.5] };
  const withPlain = live([[plain, plainCells]]);

  it('explains the billable total only when the OLD cost was the negative amount and the new one is the plain one (pinned)', () => {
    expect(classify(diff(s, 'session.billable', -0.5, 0.24, was, plainCells), withPlain)).toBe('15.4-negative-reported');
    expect(classify(diff(s, 'session.billable', -0.5, 0.24, { ...was, session: { cost: 0.3, billable: -0.5 } }, plainCells), withPlain)).toBeNull();
    expect(classify(diff(s, 'session.billable', -0.5, 0.25, was, plainCells), withPlain)).toBeNull();
  });

  it('explains the text only when the OLD cost was the negative amount', () => {
    expect(classify(diff(s, 'report$[0]', -0.5, 0.24, was, plainCells), withPlain)).toBe('15.4-negative-reported');
    expect(classify(diff(s, 'report$[0]', -0.5, 0.24, { ...was, session: { cost: 0.1, billable: 0.1 } }, plainCells), withPlain)).toBeNull();
  });

  it('a negative amount on another vendor\'s id falls to zero: exactly ONE allowance explains it, and a plain 0 to 0 is no difference to explain', () => {
    const foreign = spec('cost', 'z.ai-api', 'claude-opus-5-5', 'rep-neg');
    const zeroPlain: Cells = { bd0: [['z.ai-api', 'claude-opus-5-5', 50000, 2000, 0, 0, 0, '<absent>']], session: { cost: 0, billable: 0 } };
    const foreignWas: Cells = { bd0: [['z.ai-api', 'claude-opus-5-5', 50000, 2000, 0, 0, -0.5, '<absent>']], session: { cost: -0.5, billable: -0.5 } };
    const withZero = live([[spec('cost', 'z.ai-api', 'claude-opus-5-5', 'plain'), zeroPlain]]);
    expect(classify(diff(foreign, 'bd0[0][6]', -0.5, 0, foreignWas, zeroPlain), withZero)).toBe('15.4-negative-reported');
    expect(classify(diff(foreign, 'bd0[0][6]', 0, 0, foreignWas, zeroPlain), withZero)).toBeNull();
  });
});

describe('classify demands exactly one allowance (review 3.3b, R3b-4: the overlap control the real list cannot give)', () => {
  const yes = (id: string): Allowance => ({ id, schema: 'x', reason: 'x', accepts: () => true, mustHitProviders: [] });
  const no = (id: string): Allowance => ({ id, schema: 'x', reason: 'x', accepts: () => false, mustHitProviders: [] });
  const d = diff(spec('cost', 'p', 'm', 's'), 'session.cost', 1, 0);

  it('one match is its id; none and two or more are null', () => {
    expect(classify(d, live(), [no('a'), yes('b')])).toBe('b');
    expect(classify(d, live(), [no('a'), no('b')])).toBeNull();
    expect(classify(d, live(), [yes('a'), yes('b')])).toBeNull();
    expect(classify(d, live(), [yes('a'), no('b'), yes('c')])).toBeNull();
  });
});

describe('e4-pricing-per-provider stays narrow', () => {
  const global = Array.from({ length: 62 }, (_, i) => `| model-${i} | $1.000 | $2.000 |`);
  const s = spec('pricing', 'z.ai', '');
  const expected = expectedPricingLines('z.ai');
  const newWith = (lines: string[], command = 'ok'): Cells => ({ command, pricing: lines });

  it('knows the table: the header and the visible, priced models of the old list, in its order, with the long-prompt row', () => {
    expect(expected).toEqual(['| Model | Input | Output |', '|---|---|---|', '| glm-5.3 | $1.400 | $4.400 |', '| glm-5.3-flash | $0.150 | $0.500 |']);
    expect(expectedPricingLines('anthropic').slice(-3)).toEqual([
      '| claude-haiku-5-5 | $0.100 | $0.500 |', '| claude-haiku-5-5 · prompt over 100K tokens | $0.500 | $2.500 |', '| claude-haiku-4-5-20251001 | $1.000 | $5.000 |',
    ]);
    for (const none of ['openrouter', 'custom', 'ollama', 'no-such-provider', 'constructor']) expect(expectedPricingLines(none), none).toHaveLength(2);
  });

  it('explains exactly the provider\'s own table (pinned)', () => {
    expect(classify(diff(s, 'pricing[2]', global[0], expected[2], { pricing: global }, newWith(expected)), live())).toBe('e4-pricing-per-provider');
  });

  it('does not explain the global table, a row too many, a row too few, rows in another order, another provider\'s table, or a table printed after a failure', () => {
    const old = { pricing: global };
    const check = (lines: string[], command = 'ok') => classify(diff(s, 'pricing[2]', global[0], lines[2] ?? '<absent>', old, newWith(lines, command)), live());
    expect(check(global)).toBeNull();
    expect(check([...expected, '| extra | $1.000 | $2.000 |'])).toBeNull();
    expect(check(expected.slice(0, -1))).toBeNull();
    expect(check([expected[0], expected[1], expected[3], expected[2]])).toBeNull();
    expect(check(expectedPricingLines('anthropic'))).toBeNull();
    expect(check(expected, 'throw: x')).toBeNull();
    // the old side must have been the long global table
    expect(classify(diff(s, 'pricing[2]', 'x', expected[2], { pricing: expected }, newWith(expected)), live())).toBeNull();
  });
});

describe('every difference needs exactly one allowance', () => {
  it('two allowances never accept the same difference of the shapes above', () => {
    // a cost difference of a prototype-named model on a provider the catalogue does not list: the defect decides, not both
    const s = spec('cost', 'no-such-provider', 'constructor', 'plain');
    const oldCells: Cells = { session: { cost: 'NaN' }, command: 'throw: x', bd0: [['no-such-provider', 'constructor', 1, 1, 0, 0, 'NaN', '<absent>']] };
    const newCells: Cells = { session: { cost: 0 }, command: 'ok', bd0: [['no-such-provider', 'constructor', 1, 1, 0, 0, 0, '<absent>']] };
    expect(classify(diff(s, 'session.cost', 'NaN', 0, oldCells, newCells), live())).toBe('15-prototype-names');
    // and the same pair with a model that has a price in 3.x and no defect: the other allowance
    const t = spec('cost', 'no-such-provider', 'gpt-5.5', 'plain');
    const moved55 = moved(0.5);
    expect(classify(diff(t, 'session.cost', 0.5, 0, moved55.oldCells, moved55.newCells), live())).toBe('1-not-own');
  });
});

describe('15-rewind-prototype-provider stays narrow (added in 3.3c, with the entry)', () => {
  const s = spec('rewind', 'constructor', 'glm-5.2', 'switch', 'foreign');
  const baseKey = spec('rewind', 'no-such-provider', 'glm-5.2', 'switch', 'foreign');
  const baseline: Cells = { model: 'glm-5.3', provider: 'z.ai', shown: 'Provider: `no-such-provider` · Model: `glm-5.3` (the checkpoint\'s `glm-5.2` is no longer offered)' };
  const now: Cells = { model: 'glm-5.3', provider: 'z.ai', shown: 'Provider: `constructor` · Model: `glm-5.3` (the checkpoint\'s `glm-5.2` is no longer offered)' };
  const was: Cells = { model: 'glm-5.2', provider: 'constructor', shown: 'Provider: `constructor` · Model: `glm-5.2`' };
  const withBaseline = live([[baseKey, baseline]]);

  it('explains a prototype-named checkpoint provider restored exactly like the unknown provider\'s (pinned)', () => {
    expect(classify(diff(s, 'provider', 'constructor', 'z.ai', was, now), withBaseline)).toBe('15-rewind-prototype-provider');
    expect(classify(diff(s, 'model', 'glm-5.2', 'glm-5.3', was, now), withBaseline)).toBe('15-rewind-prototype-provider');
    expect(classify(diff(s, 'shown', was.shown, now.shown, was, now), withBaseline)).toBe('15-rewind-prototype-provider');
  });

  it('does not explain it when any live cell differs from the unknown provider\'s', () => {
    for (const cells of [{ ...now, model: 'glm-5.2' }, { ...now, provider: 'constructor' }, { ...now, provider: 'anthropic' }, { ...now, shown: 'something else' }, { ...now, extra: 1 }]) {
      expect(classify(diff(s, 'provider', 'constructor', 'z.ai', was, cells), withBaseline), JSON.stringify(cells)).toBeNull();
    }
  });

  it('does not explain a provider that is not named like a member of Object.prototype, the other scenarios, or a case without a baseline', () => {
    for (const provider of ['anthropic', 'z.ai', 'Z.AI', 'constructors']) {
      expect(classify(diff(spec('rewind', provider, 'glm-5.2', 'switch', 'foreign'), 'provider', 'a', 'z.ai', was, now), withBaseline), provider).toBeNull();
    }
    expect(classify(diff(spec('rewind', 'constructor', 'glm-5.2', 'same', 'foreign'), 'provider', 'constructor', 'z.ai', was, now), withBaseline)).toBeNull();
    expect(classify(diff(spec('rewind', 'constructor', 'glm-5.2', 'unknown', 'foreign'), 'provider', 'constructor', 'z.ai', was, now), withBaseline)).toBeNull();
    expect(classify(diff(s, 'provider', 'constructor', 'z.ai', was, now), live())).toBeNull();
    expect(classify(diff(spec('profile', 'constructor', 'glm-5.2'), 'provider', 'constructor', 'z.ai', was, now), withBaseline)).toBeNull();
  });

  it('with a model that is a prototype name too it explains the PROVIDER cell only (the model and the text have their own entry, so no difference has two)', () => {
    // 'name' and 'length' are not members of Object.prototype, but 3.x found a value in the function Object under them
    for (const model of ['toString', 'name', 'length']) {
      const both = spec('rewind', 'constructor', model, 'switch', 'prototype');
      const base = spec('rewind', 'no-such-provider', model, 'switch', 'prototype');
      const baseCells: Cells = { model, provider: 'z.ai', shown: `Provider: \`no-such-provider\` · Model: \`${model}\`` };
      const nowCells: Cells = { model, provider: 'z.ai', shown: `Provider: \`constructor\` · Model: \`${model}\`` };
      const l = live([[base, baseCells]]);
      expect(classify(diff(both, 'provider', 'constructor', 'z.ai', {}, nowCells), l), model).toBe('15-rewind-prototype-provider');
      expect(classify(diff(both, 'model', '<function>', model, {}, nowCells), l), model).toBe('15-prototype-names');
      expect(classify(diff(both, 'shown', 'x', nowCells.shown, {}, nowCells), l), model).toBe('15-prototype-names');
    }
  });
});

describe('15-persona-prototype-provider stays narrow (added in 3.3c, with the entry)', () => {
  const s = spec('persona', 'constructor', 'glm-5.2', '', 'foreign');
  const baseKey = spec('persona', 'no-such-provider', 'glm-5.2', '', 'foreign');
  const baseline: Cells = { valid: false, runtime: null };
  const was: Cells = { thrown: "throw: Cannot read properties of undefined (reading 'some')" };
  const withBaseline = live([[baseKey, baseline]]);

  it('explains a bot pinned to a prototype-named provider: threw before, not valid and without a runtime now (pinned)', () => {
    for (const field of ['thrown', 'valid', 'runtime']) expect(classify(diff(s, field, 'x', 'y', was, baseline), withBaseline), field).toBe('15-persona-prototype-provider');
  });

  it('does not explain it when the old cells did not show the throw (the defect), or when any live cell differs from the unknown provider\'s', () => {
    expect(classify(diff(s, 'valid', true, false, { valid: true }, baseline), withBaseline)).toBeNull();
    expect(classify(diff(s, 'valid', 'x', 'y', { thrown: 'throw: another error' }, baseline), withBaseline)).toBeNull();
    for (const cells of [{ valid: true, runtime: null }, { valid: false, runtime: { providerId: 'constructor' } }, { valid: false, runtime: null, extra: 1 }]) {
      expect(classify(diff(s, 'valid', 'x', 'y', was, cells), withBaseline), JSON.stringify(cells)).toBeNull();
    }
  });

  it('does not explain a provider that is not a member of Object.prototype, another kind of case, or a case without a baseline', () => {
    for (const provider of ['anthropic', 'z.ai', 'constructors', 'Constructor']) {
      expect(classify(diff(spec('persona', provider, 'glm-5.2', '', 'foreign'), 'valid', 'x', 'y', was, baseline), withBaseline), provider).toBeNull();
    }
    expect(classify(diff(spec('profile', 'constructor', 'glm-5.2', '', 'foreign'), 'valid', 'x', 'y', was, baseline), withBaseline)).toBeNull();
    expect(classify(diff(s, 'valid', 'x', 'y', was, baseline), live())).toBeNull();
  });
});

// Step 3.3e (E13): /rewind of a checkpoint whose provider cannot be selected, with the controls written WITH the entry
describe('13-rewind-unselectable-provider: the active provider and model stay, nothing else', () => {
  const s = (provider: string, scenario = 'switch') => spec('rewind', provider, 'glm-5.2', scenario, 'foreign');
  const SHOWN = 'Provider: `z.ai` · Model: `before`';
  const oldCells: Cells = { model: 'glm-5.3', provider: 'z.ai', shown: "Provider: `no-such-provider` · Model: `glm-5.3` (the checkpoint's `glm-5.2` is no longer offered)" };
  const newCells: Cells = { model: 'before', provider: 'z.ai', shown: SHOWN };
  const d = (c: Cells = newCells, scenario = 'switch', provider = 'no-such-provider') => diff(s(provider, scenario), 'model', 'glm-5.3', 'before', oldCells, c);

  it('accepts the real shape in both scenarios', () => {
    expect(classify(d(), live())).toBe('13-rewind-unselectable-provider');
    expect(classify(d(newCells, 'unknown'), live())).toBe('13-rewind-unselectable-provider');
  });
  it('is about the unknown provider only: not a catalogue provider, not a prototype name, not the `same` scenario', () => {
    for (const provider of ['z.ai', 'anthropic', 'constructor', 'retired-provider']) expect(acceptsRewindUnselectable(d(newCells, 'switch', provider)), provider).toBe(false);
    expect(acceptsRewindUnselectable(d(newCells, 'same'))).toBe(false);
  });
  it('wants the active model kept and the active provider named: the checkpoint\'s model written, the checkpoint\'s provider shown, a note, another provider are not excused', () => {
    expect(acceptsRewindUnselectable(d({ ...newCells, model: 'glm-5.2' }))).toBe(false);
    expect(acceptsRewindUnselectable(d({ ...newCells, shown: "Provider: `no-such-provider` · Model: `before`" }))).toBe(false);
    expect(acceptsRewindUnselectable(d({ ...newCells, shown: `${SHOWN} (the checkpoint's \`glm-5.2\` is no longer offered)` }))).toBe(false);
    expect(acceptsRewindUnselectable(d({ ...newCells, provider: 'anthropic' }))).toBe(false);
    expect(acceptsRewindUnselectable(d({ ...newCells, extra: 1 }))).toBe(false);
  });
});

describe('35b1-profile-unknown-provider: the pair a profile names is put right when its provider is not held (O6(c))', () => {
  const s = (provider: string, model = 'gpt-5.5', kind: KSpec['kind'] = 'profile') => spec(kind, provider, model, '', 'foreign');
  const oldCells = (provider: string, model = 'gpt-5.5'): Cells => ({ model, provider });
  const newCells: Cells = { model: 'glm-5.3', provider: 'z.ai' };
  const d = (provider: string, field: 'provider' | 'model', cells: Cells = newCells, model = 'gpt-5.5', kind: KSpec['kind'] = 'profile') =>
    diff(s(provider, model, kind), field, field === 'provider' ? provider : model, field === 'provider' ? 'z.ai' : 'glm-5.3', oldCells(provider, model), cells);

  it('accepts the real shape for a provider nobody holds (both fields), also the prototype names', () => {
    for (const provider of ['no-such-provider', 'constructor', '__proto__', 'toString', 'Z.AI', ' ']) {
      expect(classify(d(provider, 'provider'), live()), provider).toBe('35b1-profile-unknown-provider');
      expect(classify(d(provider, 'model'), live()), provider).toBe('35b1-profile-unknown-provider');
    }
  });
  it('is not about a provider the catalogue holds (nothing moves for those)', () => {
    for (const provider of ['z.ai', 'anthropic', 'openai', 'ollama']) {
      expect(classify(d(provider, 'provider'), live()), provider).toBeNull();
      expect(classify(d(provider, 'model'), live()), provider).toBeNull();
    }
  });
  it('wants exactly the first usable provider and its default model: another provider, another model, an extra cell are not excused', () => {
    expect(classify(d('no-such-provider', 'provider', { model: 'glm-5.3', provider: 'anthropic' }), live())).toBeNull();
    expect(classify(d('no-such-provider', 'provider', { model: 'before', provider: 'z.ai' }), live())).toBeNull();
    expect(classify(d('no-such-provider', 'model', { model: 'glm-5.2', provider: 'z.ai' }), live())).toBeNull();
    expect(classify(d('no-such-provider', 'provider', { ...newCells, protocol: 'openai' }), live())).toBeNull();
    expect(classify(d('no-such-provider', 'provider', { provider: 'z.ai' }), live())).toBeNull();
  });
  it('needs the old provider to be the profile\'s own, and the field to be one of the two', () => {
    const wrongOld = diff(s('no-such-provider'), 'provider', 'before', 'z.ai', { model: 'gpt-5.5', provider: 'before' }, newCells);
    expect(classify(wrongOld, live())).toBeNull();
    const otherField = diff(s('no-such-provider'), 'shown', 'a', 'b', oldCells('no-such-provider'), newCells);
    expect(classify(otherField, live())).toBeNull();
  });
  it('is limited to applyProfile: a persona, rewind or startup case with the same cells is not excused', () => {
    for (const kind of ['persona', 'rewind', 'startup', 'cost'] as KSpec['kind'][]) {
      expect(classify(d('no-such-provider', 'provider', newCells, 'gpt-5.5', kind), live()), kind).toBeNull();
    }
  });
});
