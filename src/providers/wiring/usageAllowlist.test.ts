/**
 * The negative controls of usageAllowlist.ts, written WITH each entry (lesson of 3.3a T-1 and 3.3b R3b-4): synthetic cases that an entry must NOT
 * accept, so a predicate cannot be widened unnoticed. An entry states what the whole case becomes, so each control is a case that is nearly right:
 * the right change plus one more, the right change for the wrong provider, path or protocol, the wrong value.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWANCES, classify } from './usageAllowlist';
import type { Allowance, Cells } from './usageAllowlist';
import { keyOf } from './usage';
import type { CellDifference, Kind, USpec } from './usage';

const allowance = (id: string): Allowance => ALLOWANCES.find((a) => a.id === id)!;
const only = (id: string, d: CellDifference): boolean => allowance(id).accepts(d, new Map());

function spec(kind: Kind, provider: string, scenario: string, model = 'm'): USpec {
  return { kind, provider, model, cls: 'catalogue', scenario };
}
function diff(s: USpec, oldCells: Cells, newCells: Cells, field = 'calls[0][3]'): CellDifference {
  return { key: keyOf(s), spec: s, field, old: 'x', new: 'y', oldCells, newCells };
}
const USAGE = { cacheCreationTokens: '<undefined>', cacheReadTokens: '<undefined>', completionTokens: 5, promptTokens: 10, totalTokens: 15 };
const useCells = (costs: unknown[], extra: Cells = {}): Cells => ({
  ended: 'ok', ret: 'ok', n: costs.length, vias: ['fetch:chat/completions'], calls: costs.map((c) => [{ ...USAGE }, 'm', 'openrouter', c]), ...extra,
});

describe('the list', () => {
  it('has the entries of step 3.3f and the identity name of step 3.5a in order, once each, each with a reason and the providers it must hit', () => {
    expect(ALLOWANCES.map((a) => a.id)).toEqual(['8-default-temperature', '8-default-temperature-native', 'N6-identity-name', '6-native-system', '19-system-history', '19-leading-user', '3-nonfinite-cost']);
    for (const a of ALLOWANCES) {
      expect(a.reason.length, a.id).toBeGreaterThan(60);
      expect(a.mustHitProviders.length, a.id).toBeGreaterThan(0);
      expect(a.mustHitPairs.length, a.id).toBeGreaterThan(0);
    }
  });
});

describe('3-nonfinite-cost: only OpenRouter, only the agent paths, only an Infinity cost turning into no cost', () => {
  const s = (path: string, provider = 'openrouter', stored = 'openai') => spec('use', provider, `${path}|${stored}|json|cost-inf`);

  it('accepts the real shapes (Infinity and -Infinity, one record or several)', () => {
    for (const path of ['agent', 'agentS', 'fallback', 'fallbackS']) {
      expect(only('3-nonfinite-cost', diff(s(path), useCells(['Infinity']), useCells(['<undefined>']))), path).toBe(true);
    }
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['-Infinity']), useCells(['<undefined>'])))).toBe(true);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity', 0.5]), useCells(['<undefined>', 0.5])))).toBe(true);
  });

  it('does not accept chat(), which already asked for a finite number: a difference there is a bug', () => {
    for (const path of ['chat', 'chatS']) expect(only('3-nonfinite-cost', diff(s(path), useCells(['Infinity']), useCells(['<undefined>']))), path).toBe(false);
  });

  it('does not accept another provider, the Anthropic protocol or another kind of case', () => {
    expect(only('3-nonfinite-cost', diff(s('agent', 'google'), useCells(['Infinity']), useCells(['<undefined>'])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent', 'my-router'), useCells(['Infinity']), useCells(['<undefined>'])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent', 'openrouter', 'anthropic'), useCells(['Infinity']), useCells(['<undefined>'])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(spec('body', 'openrouter', 'agent|openai|none'), useCells(['Infinity']), useCells(['<undefined>'])))).toBe(false);
  });

  it('does not accept the right change plus one more (the whole case must equal the expectation)', () => {
    const wrongCount = useCells(['<undefined>'], { n: 2 });
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), wrongCount))).toBe(false);
    const wrongTokens = useCells(['<undefined>']);
    ((wrongTokens.calls as unknown[][])[0][0] as Record<string, unknown>).completionTokens = 6;
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), wrongTokens))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), useCells(['<undefined>'], { ret: 'other' })))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), useCells(['<undefined>'], { ended: 'throw: x' })))).toBe(false);
  });

  it('does not accept the wrong value: a finite cost that changes, a cost that stays Infinity, an Infinity that becomes another number, a record that vanishes', () => {
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells([0.5]), useCells(['<undefined>'])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), useCells(['Infinity'])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), useCells([0])))).toBe(false);
    expect(only('3-nonfinite-cost', diff(s('agent'), useCells(['Infinity']), { ...useCells([]), n: 0 }))).toBe(false);
  });

  it('is the only entry that can accept it (classify needs exactly one)', () => {
    expect(classify(diff(s('agent'), useCells(['Infinity']), useCells(['<undefined>'])), new Map())).toBe('3-nonfinite-cost');
    expect(classify(diff(s('chat'), useCells(['Infinity']), useCells(['<undefined>'])), new Map())).toBeNull();
  });
});

// ---- #6 and K6b: the system prompt of a plain chat() on the Anthropic protocol
describe('6-native-system and 19-system-history: the system prompt moves to the `system` field; system messages of the history follow (negative controls)', () => {
  const PROMPT = '<708:da428460>';
  const CC = { type: 'ephemeral' };
  const block = (text: string, cache = false) => ({ ...(cache ? { cache_control: CC } : {}), text, type: 'text' });
  const bodyOf = (messages: unknown[], system?: unknown[]) => ({ max_tokens: 4096, messages, model: 'm', stream: false, ...(system ? { system } : {}) });
  const wire = (...roles: Array<[string, string]>) => roles.map(([role, content]) => ({ content, role }));
  const cells = (body: Record<string, unknown>, extra: Cells = {}): Cells => ({ ended: 'ok', ret: 'ok', calls: [], requests: [{ via: 'fetch', url: 'https://x.test/v1/messages', body }], facts: [factsOfBody(body)], ...extra });
  const factsOfBody = (b: Record<string, unknown>) => ({
    system: Array.isArray(b.system) ? `blocks:${b.system.length}` : 'absent',
    cacheControls: JSON.stringify(b).split('"cache_control"').length - 1,
    roles: (b.messages as { role: string }[]).map((m) => m.role).join(','),
    messages: (b.messages as unknown[]).length,
  });
  const fakeTurns: Array<[string, string]> = [['user', PROMPT], ['assistant', 'Understood.']];

  it('6 accepts the real shapes: history without a system message, chat and chatS, anth and body cells, the five providers', () => {
    const old = cells(bodyOf(wire(...fakeTurns, ['user', 'U1'], ['assistant', 'A1'], ['user', 'hello'])));
    const next = cells(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true)]));
    for (const provider of ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']) {
      for (const path of ['chat', 'chatS']) expect(only('6-native-system', diff(spec('anth', provider, `${path}|anthropic|user-assistant`), old, next, 'requests[0].body.system')), `${provider} ${path}`).toBe(true);
    }
    const oldBare = cells(bodyOf(wire(...fakeTurns, ['user', 'hello'])));
    const nextBare = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true)]));
    expect(only('6-native-system', diff(spec('body', 'z.ai', 'chat|anthropic|set'), oldBare, nextBare))).toBe(true);
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), oldBare, nextBare))).toBe(true);
  });

  it('6 does not accept anthropic itself, a history with a system message (that is 19), the agent paths, the OpenAI protocol or a wrong result', () => {
    const old = cells(bodyOf(wire(...fakeTurns, ['user', 'hello'])));
    const next = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true)]));
    expect(only('6-native-system', diff(spec('anth', 'anthropic', 'chat|anthropic|empty'), old, next))).toBe(false);
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|sys-start'), old, next))).toBe(false);
    for (const path of ['agent', 'fallback', 'agentS']) expect(only('6-native-system', diff(spec('anth', 'deepseek', `${path}|anthropic|empty`), old, next)), path).toBe(false);
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|openai|empty'), old, next))).toBe(false);
    expect(only('6-native-system', diff(spec('use', 'deepseek', 'chat|anthropic|json|a-plain'), old, next))).toBe(false);
    const bad = (body: Record<string, unknown>) => only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), old, cells(body)));
    expect(bad(bodyOf(wire(['user', 'hello']), [block(PROMPT, false)]))).toBe(false); // no cache marker
    expect(bad(bodyOf(wire(['user', 'hello']), [block(PROMPT, true), block(PROMPT, true)]))).toBe(false); // twice
    expect(bad(bodyOf(wire(...fakeTurns, ['user', 'hello']), [block(PROMPT, true)]))).toBe(false); // made-up turns kept
    expect(bad(bodyOf(wire(['user', 'hello'])))).toBe(false); // no system at all
    expect(bad({ ...bodyOf(wire(['user', 'hello']), [block(PROMPT, true)]), temperature: 0.7 })).toBe(false); // one more change in the body
    // the facts must follow the body
    const staleFacts = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true)]), { facts: old.facts });
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), old, staleFacts))).toBe(false);
    // an old case without the made-up turns, or with a different acknowledgement
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), next, next))).toBe(false);
    const other = cells(bodyOf(wire(['user', PROMPT], ['assistant', 'OK'], ['user', 'hello'])));
    expect(only('6-native-system', diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), other, next))).toBe(false);
  });

  it('19 accepts the real shapes: system messages first, in the middle, at the end, twice, alone; the five and anthropic', () => {
    const cases: Array<[string, Array<[string, string]>, Array<[string, string]>, string[]]> = [
      ['sys-start', [['system', 'S1'], ['user', 'U1'], ['assistant', 'A1']], [['user', 'U1'], ['assistant', 'A1']], ['S1']],
      ['sys-mid', [['user', 'U1'], ['assistant', 'A1'], ['system', 'S1'], ['user', 'U2']], [['user', 'U1'], ['assistant', 'A1'], ['user', 'U2']], ['S1']],
      ['sys-end', [['user', 'U1'], ['assistant', 'A1'], ['system', 'S1']], [['user', 'U1'], ['assistant', 'A1']], ['S1']],
      ['sys-two', [['system', 'S1'], ['user', 'U1'], ['system', 'S2']], [['user', 'U1']], ['S1', 'S2']],
      ['sys-only', [['system', 'S1']], [], ['S1']],
    ];
    for (const [label, history, kept, extras] of cases) {
      const system = [block(PROMPT, true), ...extras.map((t) => block(t))];
      const nativeOld = cells(bodyOf(wire(...history, ['user', 'hello']), [block(PROMPT, true)]));
      const fakeOld = cells(bodyOf(wire(...fakeTurns, ...history, ['user', 'hello'])));
      const next = cells(bodyOf(wire(...kept, ['user', 'hello']), system));
      expect(only('19-system-history', diff(spec('anth', 'anthropic', `chat|anthropic|${label}`), nativeOld, next)), `anthropic ${label}`).toBe(true);
      for (const provider of ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']) {
        for (const path of ['chat', 'chatS']) expect(only('19-system-history', diff(spec('anth', provider, `${path}|anthropic|${label}`), fakeOld, next)), `${provider} ${label} ${path}`).toBe(true);
      }
    }
  });

  it('19 does not accept a history without a system message, the OpenAI protocol, the agent paths, extra cache markers, a lost or reordered message, or an empty system block', () => {
    const history: Array<[string, string]> = [['system', 'S1'], ['user', 'U1'], ['assistant', 'A1']];
    const fakeOld = cells(bodyOf(wire(...fakeTurns, ...history, ['user', 'hello'])));
    const good = cells(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true), block('S1')]));
    expect(only('19-system-history', diff(spec('anth', 'deepseek', 'chat|anthropic|sys-start'), fakeOld, good))).toBe(true);
    expect(only('19-system-history', diff(spec('anth', 'deepseek', 'chat|anthropic|user-assistant'), fakeOld, good))).toBe(false);
    expect(only('19-system-history', diff(spec('anth', 'deepseek', 'chat|openai|sys-start'), fakeOld, good))).toBe(false);
    expect(only('19-system-history', diff(spec('anth', 'deepseek', 'agent|anthropic|sys-start'), fakeOld, good))).toBe(false);
    expect(only('19-system-history', diff(spec('anth', 'openai', 'chat|anthropic|sys-start'), fakeOld, good))).toBe(false);
    const bad = (body: Record<string, unknown>) => only('19-system-history', diff(spec('anth', 'deepseek', 'chat|anthropic|sys-start'), fakeOld, cells(body)));
    expect(bad(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true), block('S1', true)]))).toBe(false); // the extra block must not be cached
    expect(bad(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true)]))).toBe(false); // the system message lost
    expect(bad(bodyOf(wire(['system', 'S1'], ['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true), block('S1')]))).toBe(false); // left in messages too
    expect(bad(bodyOf(wire(['assistant', 'A1'], ['user', 'U1'], ['user', 'hello']), [block(PROMPT, true), block('S1')]))).toBe(false); // reordered
    expect(bad(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block('S1'), block(PROMPT, true)]))).toBe(false); // the cached block must come first
    expect(bad(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true), block('S1'), block('S1')]))).toBe(false); // twice
  });

  it('chat() on the OpenAI protocol keeps system messages in `messages`: neither entry accepts a change there', () => {
    const old = cells(bodyOf(wire(['system', 'S1'], ['user', 'hello'])));
    const next = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true), block('S1')]));
    for (const id of ['6-native-system', '19-system-history']) expect(only(id, diff(spec('anth', 'openai', 'chat|openai|sys-start'), old, next)), id).toBe(false);
  });

  it('exactly one entry accepts each real difference (classify)', () => {
    const nativeOld = cells(bodyOf(wire(['system', 'S1'], ['user', 'hello']), [block(PROMPT, true)]));
    const next = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true), block('S1')]));
    expect(classify(diff(spec('anth', 'anthropic', 'chat|anthropic|sys-only'), nativeOld, next), new Map())).toBe('19-system-history');
    const fakeOld = cells(bodyOf(wire(...fakeTurns, ['user', 'hello'])));
    const nextPlain = cells(bodyOf(wire(['user', 'hello']), [block(PROMPT, true)]));
    expect(classify(diff(spec('anth', 'deepseek', 'chat|anthropic|empty'), fakeOld, nextPlain), new Map())).toBe('6-native-system');
  });
});

// ---- review C-1: a conversation that would start with the assistant gets a user turn first
describe('19-leading-user: a neutral user turn in front of an assistant-first conversation (negative controls)', () => {
  const PROMPT = '<708:da428460>';
  const LEAD = '(continuing an earlier conversation)';
  const CC = { type: 'ephemeral' };
  const block = (text: string, cache = false) => ({ ...(cache ? { cache_control: CC } : {}), text, type: 'text' });
  const wire = (...roles: Array<[string, string]>) => roles.map(([role, content]) => ({ content, role }));
  const bodyOf = (messages: unknown[], system?: unknown[]) => ({ max_tokens: 4096, messages, model: 'm', stream: false, ...(system ? { system } : {}) });
  const factsOfBody = (b: Record<string, unknown>) => ({
    system: Array.isArray(b.system) ? `blocks:${b.system.length}` : 'absent',
    cacheControls: JSON.stringify(b).split('"cache_control"').length - 1,
    roles: (b.messages as { role: string }[]).map((m) => m.role).join(','),
    messages: (b.messages as unknown[]).length,
  });
  const cells = (body: Record<string, unknown>): Cells => ({ ended: 'ok', ret: 'ok', calls: [], requests: [{ via: 'fetch', url: 'https://x.test/v1/messages', body }], facts: [factsOfBody(body)] });
  const fake: Array<[string, string]> = [['user', PROMPT], ['assistant', 'Understood.']];
  const history: Array<[string, string]> = [['assistant', 'A1'], ['user', 'U1']];
  const fakeOld = cells(bodyOf(wire(...fake, ...history, ['user', 'hello'])));
  const nativeOld = cells(bodyOf(wire(...history, ['user', 'hello']), [block(PROMPT, true)]));
  const good = cells(bodyOf(wire(['user', LEAD], ...history, ['user', 'hello']), [block(PROMPT, true)]));
  const s = (provider: string, path = 'chat', label = 'assistant-first') => spec('anth', provider, `${path}|anthropic|${label}`);

  it('accepts the real shapes: the five providers (from the made-up turns) and anthropic (from the native field), chat and chatS', () => {
    for (const provider of ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']) {
      for (const path of ['chat', 'chatS']) expect(only('19-leading-user', diff(s(provider, path), fakeOld, good)), `${provider} ${path}`).toBe(true);
    }
    for (const path of ['chat', 'chatS']) expect(only('19-leading-user', diff(s('anthropic', path), nativeOld, good)), `anthropic ${path}`).toBe(true);
  });

  it('does not accept a conversation that already starts with the user (a user turn there is a bug), or a wrong text, count or role of the turn', () => {
    const userFirst = cells(bodyOf(wire(['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true)]));
    const userFirstOld = cells(bodyOf(wire(...fake, ['user', 'U1'], ['assistant', 'A1'], ['user', 'hello'])));
    const withLead = cells(bodyOf(wire(['user', LEAD], ['user', 'U1'], ['assistant', 'A1'], ['user', 'hello']), [block(PROMPT, true)]));
    expect(only('19-leading-user', diff(s('deepseek', 'chat', 'user-assistant'), userFirstOld, withLead))).toBe(false);
    expect(only('19-leading-user', diff(s('deepseek', 'chat', 'user-assistant'), userFirstOld, userFirst))).toBe(false); // that is #6's
    const bad = (messages: Array<[string, string]>) => only('19-leading-user', diff(s('deepseek'), fakeOld, cells(bodyOf(wire(...messages), [block(PROMPT, true)]))));
    expect(bad([['user', LEAD], ...history, ['user', 'hello']])).toBe(true);
    expect(bad([['user', 'continuing'], ...history, ['user', 'hello']])).toBe(false); // another text
    expect(bad([['user', LEAD], ['user', LEAD], ...history, ['user', 'hello']])).toBe(false); // twice
    expect(bad([['assistant', LEAD], ...history, ['user', 'hello']])).toBe(false); // the wrong role
    expect(bad([...history, ['user', 'hello']])).toBe(false); // no turn at all (that is #6 alone, and not enough for an assistant-first history)
    expect(bad([['user', LEAD], ['user', 'U1'], ['user', 'hello']])).toBe(false); // the assistant turn lost
  });

  it('does not accept the OpenAI protocol, the agent paths, or a second change next to the user turn', () => {
    expect(only('19-leading-user', diff(spec('anth', 'deepseek', 'chat|openai|assistant-first'), fakeOld, good))).toBe(false);
    for (const path of ['agent', 'fallback', 'agentS']) expect(only('19-leading-user', diff(spec('anth', 'deepseek', `${path}|anthropic|assistant-first`), fakeOld, good)), path).toBe(false);
    expect(only('19-leading-user', diff(s('openai'), fakeOld, good))).toBe(false);
    const extra = cells({ ...bodyOf(wire(['user', LEAD], ...history, ['user', 'hello']), [block(PROMPT, true)]), temperature: 0.7 });
    expect(only('19-leading-user', diff(s('deepseek'), fakeOld, extra))).toBe(false);
    const noCache = cells(bodyOf(wire(['user', LEAD], ...history, ['user', 'hello']), [block(PROMPT, false)]));
    expect(only('19-leading-user', diff(s('deepseek'), fakeOld, noCache))).toBe(false);
  });

  it('exactly one entry accepts the real difference (classify)', () => {
    expect(classify(diff(s('deepseek'), fakeOld, good), new Map())).toBe('19-leading-user');
    expect(classify(diff(s('anthropic'), nativeOld, good), new Map())).toBe('19-leading-user');
  });
});

// ---- step 3.6b: SCHEMA 21 #8 (the temperature only when the user set one), with the controls written WITH the two entries
describe('#8: the 3.x default temperature is gone, field by field, and the whole-case entries neither accept nor are blocked by it (negative controls)', () => {
  const req = (body: Record<string, unknown>, url = 'https://x.test/v1/chat/completions', via = 'fetch') => ({ via, url, body });
  const at = (s: USpec, oldCells: Cells, newCells: Cells, field: string, old: unknown, now: unknown): CellDifference => ({ key: keyOf(s), spec: s, field, old, new: now, oldCells, newCells });
  const body = spec('body', 'z.ai', 'chat|openai|none');
  const withT = { ended: 'ok', ret: 'ok', calls: [], requests: [req({ model: 'm', temperature: 0.7 })] };
  const without = { ended: 'ok', ret: 'ok', calls: [], requests: [req({ model: 'm' })] };
  const nativeCell = (temperature: unknown, call = 'stream') => ({ ended: 'ok', ret: 'ok', native: [{ call: 'ctx', model: 'm' }, { call, model: 'm', temperature }], calls: [], requests: [] });
  const ollama = spec('ollama', 'ollama', 'chat|on|up|none|default');

  it('8-default-temperature accepts requests[i].body.temperature 0.7 -> absent in the same request, on every kind of case and path', () => {
    for (const [kind, scenario] of [['body', 'chat|openai|none'], ['body', 'agentS|anthropic|set'], ['anth', 'chat|anthropic|empty'], ['ollama', 'agent|off|up|none|default']] as const) {
      expect(classify(at(spec(kind, 'deepseek', scenario), withT, without, 'requests[0].body.temperature', 0.7, '<absent>'), new Map()), scenario).toBe('8-default-temperature');
    }
  });
  it('8-default-temperature does not accept another value, a temperature that appears or stays, another field, another request or another transport', () => {
    const t = (o: unknown, n: unknown, field = 'requests[0].body.temperature', a: Cells = withT, b: Cells = without) => classify(at(body, a, b, field, o, n), new Map());
    expect(t(0.5, '<absent>')).toBeNull();
    expect(t(0.7, 0.5)).toBeNull();
    expect(t('<absent>', 0.7, 'requests[0].body.temperature', without, withT)).toBeNull();
    expect(t(0.7, '<absent>', 'requests[0].body.top_p')).toBeNull();
    expect(t(0.7, '<absent>', 'requests[0].body.options.temperature')).toBeNull();
    expect(t(0.7, '<absent>', 'requests[1].body.temperature')).toBeNull(); // no such request
    expect(t(0.7, '<absent>', 'requests[0].body.temperature', withT, { ...without, requests: [req({ model: 'm' }, 'https://x.test/v1/messages')] })).toBeNull();
    expect(t(0.7, '<absent>', 'requests[0].body.temperature', withT, { ...without, requests: [req({ model: 'm' }, 'https://x.test/v1/chat/completions', 'http')] })).toBeNull();
  });
  it('8-default-temperature-native accepts native[i].temperature 0.7 -> not passed in the same streamed call of Ollama, and nothing near it', () => {
    expect(classify(at(ollama, nativeCell(0.7), nativeCell('<undefined>'), 'native[1].temperature', 0.7, '<undefined>'), new Map())).toBe('8-default-temperature-native');
    expect(classify(at(ollama, nativeCell(0.7), nativeCell(0.5), 'native[1].temperature', 0.7, 0.5), new Map())).toBeNull();
    expect(classify(at(ollama, nativeCell(0.9), nativeCell('<undefined>'), 'native[1].temperature', 0.9, '<undefined>'), new Map())).toBeNull();
    expect(classify(at(spec('ollama', 'custom', 'chat|on|up|none|default'), nativeCell(0.7), nativeCell('<undefined>'), 'native[1].temperature', 0.7, '<undefined>'), new Map())).toBeNull();
    expect(classify(at(ollama, nativeCell(0.7, 'other'), nativeCell('<undefined>', 'other'), 'native[1].temperature', 0.7, '<undefined>'), new Map())).toBeNull();
    expect(classify(at(ollama, nativeCell(0.7), nativeCell('<undefined>'), 'native[0].temperature', 0.7, '<undefined>'), new Map())).toBeNull(); // the ctx call has none
    expect(classify(at(ollama, nativeCell(0.7), nativeCell('<undefined>'), 'native[1].numCtx', 0.7, '<undefined>'), new Map())).toBeNull();
  });
  it('the whole-case entries never accept a temperature field, and accept their own change in a case where #8 happened too (one entry per field)', () => {
    // N6 (the name in the identity sentence) and #8 in ONE case: the name field is N6's, the temperature field is #8's
    const named = (name: string, temperature?: number) => ({ ended: 'ok', ret: 'ok', calls: [], requests: [req({ model: 'm', messages: [{ role: 'system', content: name }], ...(temperature === undefined ? {} : { temperature }) })] });
    const all = new Map<string, Cells>();
    const nameOnly = at(body, named('<old>', 0.7), named('<old>'), 'requests[0].body.temperature', 0.7, '<absent>');
    expect(classify(nameOnly, all)).toBe('8-default-temperature');
    for (const a of ALLOWANCES.filter((x) => !x.id.startsWith('8-'))) expect(a.accepts(nameOnly, all), a.id).toBe(false);
  });
  it('the expectation of a whole-case entry is taken through #8, the live cells are not: a temperature the live cells still carry, or one they gained, is a change no entry accepts', () => {
    const s = spec('anth', 'deepseek', 'chat|anthropic|empty');
    const PROMPT = '<708:da428460>';
    const oldCells = (t: Record<string, unknown>) => ({ ended: 'ok', ret: 'ok', calls: [], requests: [req({ model: 'm', messages: [{ content: PROMPT, role: 'user' }, { content: 'Understood.', role: 'assistant' }, { content: 'hello', role: 'user' }], ...t }, 'https://x.test/v1/messages')], facts: [{ system: 'absent', cacheControls: 0, roles: 'user,assistant,user', messages: 3 }] });
    const newCells = (t: Record<string, unknown>) => ({ ended: 'ok', ret: 'ok', calls: [], requests: [req({ model: 'm', messages: [{ content: 'hello', role: 'user' }], system: [{ cache_control: { type: 'ephemeral' }, text: PROMPT, type: 'text' }], ...t }, 'https://x.test/v1/messages')], facts: [{ system: 'blocks:1', cacheControls: 1, roles: 'user', messages: 1 }] });
    const sys = (a: Cells, b: Cells) => classify(at(s, a, b, 'requests[0].body.system[0].text', '<absent>', PROMPT), new Map());
    expect(sys(oldCells({ temperature: 0.7 }), newCells({}))).toBe('6-native-system'); // #6 and #8 in one case
    expect(sys(oldCells({}), newCells({}))).toBe('6-native-system'); // #6 alone
    expect(sys(oldCells({ temperature: 0.7 }), newCells({ temperature: 0.7 }))).toBeNull(); // the 0.7 is still sent: #8 did not happen, the case is not #6's expectation
    expect(sys(oldCells({}), newCells({ temperature: 0.7 }))).toBeNull(); // a temperature appeared
    expect(sys(oldCells({ temperature: 0.7 }), newCells({ temperature: 1 }))).toBeNull();
  });
  it('the two entries name the places they must reach', () => {
    const pairs = (id: string) => ALLOWANCES.find((a) => a.id === id)!.mustHitPairs;
    expect(pairs('8-default-temperature')).toEqual(expect.arrayContaining(['deepseek|chat', 'deepseek|chatS', 'deepseek|agent', 'deepseek|agentS', 'deepseek|fallback', 'ollama|chat', 'ollama|agent']));
    expect(pairs('8-default-temperature-native')).toEqual(['ollama|chat', 'ollama|chatS', 'ollama|agent', 'ollama|agentS']);
  });
});
