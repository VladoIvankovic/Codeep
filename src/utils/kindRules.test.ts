/**
 * kindRules.ts (step 3.3f K2, K3, K4): the pure decisions by kind. The callers' own files test that they call these (api/index.test.ts, agentChat.*.test.ts,
 * agentStream.test.ts); this file tests the functions, against the oracle (tokenTracker.extractOpenAIUsage with a provider id, which production no longer calls).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { completionWithGap, openRouterBodyFields, reportedCostFor } from './kindRules';
import { extractOpenAIUsage } from './tokenTracker';
import { providerIds, providerKind } from '../config/providerRegistry';
import type { ProviderKind } from '../providers/index';
import { injectProviders, resetProviderSource } from './__fixtures__/kindProviders';

afterEach(() => resetProviderSource());

const KINDS: ProviderKind[] = ['generic', 'openrouter', 'ollama', 'google'];

/** `usage` objects: the gap and its boundaries, odd values, and the shapes with a cost. Raw JSON text so that 1e999 stays itself. */
const USAGE_TEXTS: string[] = [
  '{"prompt_tokens":47,"completion_tokens":7,"total_tokens":207}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":16}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":14}',
  '{"prompt_tokens":10,"completion_tokens":5}',
  '{"total_tokens":30}',
  '{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}',
  '{}',
  '{"prompt_tokens":"10","completion_tokens":5,"total_tokens":99}',
  '{"prompt_tokens":10,"completion_tokens":null,"total_tokens":99}',
  '{"prompt_tokens":-5,"completion_tokens":5,"total_tokens":3}',
  '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":300,"prompt_tokens_details":{"cached_tokens":60,"cache_write_tokens":20}}',
  '{"prompt_tokens":100,"completion_tokens":5,"total_tokens":300,"cached_tokens":60}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":0.0123}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":"0.0123"}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":null}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":1e999}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":-1e999}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":-0.5}',
  '{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"cost":0}',
  '{"prompt_tokens":47,"completion_tokens":7,"total_tokens":207,"cost":1e999}',
];
const REPLIES: unknown[] = [...USAGE_TEXTS.map((t) => ({ usage: JSON.parse(t) as unknown })), {}, null, undefined, { usage: null }, { usage: 'x' }, { usage: [] }, 'text', 7];

/** The two readings of the cost that 3.3e had: `chat()` (finite number) and the agent paths (any number). */
const oldChatCost = (id: string, data: unknown): number | undefined => {
  if (id !== 'openrouter') return undefined;
  const cost = (data as { usage?: { cost?: unknown } } | null)?.usage?.cost;
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : undefined;
};
const oldAgentCost = (id: string, data: unknown): number | undefined =>
  id === 'openrouter' && typeof (data as { usage?: { cost?: number } } | null | undefined)?.usage?.cost === 'number' ? (data as { usage: { cost: number } }).usage.cost : undefined;

describe('reportedCostFor (K3): one reading of the cost a reply reports, for openrouter only', () => {
  it('equals the reading of chat() for every built-in provider and every reply', () => {
    for (const id of [...providerIds(), 'nope', 'constructor', '__proto__']) {
      for (const reply of REPLIES) expect(reportedCostFor(providerKind(id), reply), `${id} ${JSON.stringify(reply)}`).toBe(oldChatCost(id, reply));
    }
  });

  it('equals the reading of the agent paths too, except where the cost is not finite: that is the intended difference (Infinity is not recorded as a cost)', () => {
    const differ: string[] = [];
    for (const id of [...providerIds(), 'nope']) {
      for (const reply of REPLIES) {
        const now = reportedCostFor(providerKind(id), reply);
        const before = oldAgentCost(id, reply);
        if (now !== before) differ.push(`${id} ${JSON.stringify(reply)} ${String(before)} -> ${String(now)}`);
      }
    }
    // JSON.stringify writes Infinity as null, so the lines show the reply as it was parsed; only openrouter can differ, and only for +-Infinity
    // three replies carry a non-finite cost: 1e999, -1e999 and 1e999 next to a gap
    expect(differ.length).toBe(3);
    expect(differ.every((line) => line.startsWith('openrouter ') && /(-?Infinity) -> undefined$/.test(line))).toBe(true);
  });

  it('counts: a finite number is kept (also 0 and negatives), anything else is undefined', () => {
    const kind: ProviderKind = 'openrouter';
    expect(reportedCostFor(kind, { usage: { cost: 0.0123 } })).toBe(0.0123);
    expect(reportedCostFor(kind, { usage: { cost: 0 } })).toBe(0);
    expect(reportedCostFor(kind, { usage: { cost: -0.5 } })).toBe(-0.5);
    for (const bad of ['0.1', null, undefined, NaN, Infinity, -Infinity, {}, [1], true]) expect(reportedCostFor(kind, { usage: { cost: bad } }), String(bad)).toBeUndefined();
    for (const bad of [null, undefined, {}, { usage: null }, 5, 'x']) expect(reportedCostFor(kind, bad), String(bad)).toBeUndefined();
  });

  it('no other kind has a reported cost, whatever the reply says', () => {
    for (const kind of KINDS.filter((k) => k !== 'openrouter')) expect(reportedCostFor(kind, { usage: { cost: 1 } }), kind).toBeUndefined();
  });
});

describe('completionWithGap (K4): Google\'s thinking tokens, by kind', () => {
  it('equals extractOpenAIUsage(data, providerId) of the oracle for every built-in provider and every reply (the oracle is called with the id, production with one argument)', () => {
    for (const id of [...providerIds(), 'nope', 'constructor']) {
      for (const reply of REPLIES) {
        const oracle = extractOpenAIUsage(reply, id);
        const now = completionWithGap(providerKind(id), extractOpenAIUsage(reply));
        expect(now, `${id} ${JSON.stringify(reply)}`).toEqual(oracle);
      }
    }
  });

  it('the gap goes into the completion count for google and only there: the real example of 2026-10-14', () => {
    const usage = extractOpenAIUsage({ usage: { completion_tokens: 7, prompt_tokens: 47, total_tokens: 207 } })!;
    expect(usage).toMatchObject({ promptTokens: 47, completionTokens: 7, totalTokens: 207 });
    expect(completionWithGap('google', usage)).toMatchObject({ promptTokens: 47, completionTokens: 160, totalTokens: 207 });
    for (const kind of KINDS.filter((k) => k !== 'google')) expect(completionWithGap(kind, usage), kind).toBe(usage);
  });

  it('the boundary is strict: a total equal to prompt + completion adds nothing, one more adds exactly one', () => {
    const at = (total: number) => extractOpenAIUsage({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: total } })!;
    expect(completionWithGap('google', at(14))).toEqual(at(14));
    expect(completionWithGap('google', at(15))).toEqual(at(15));
    // nothing to add: the SAME object comes back, not a copy (the contract in the doc comment; `>=` would build a copy)
    const equal = at(15);
    expect(completionWithGap('google', equal)).toBe(equal);
    const below = at(14);
    expect(completionWithGap('google', below)).toBe(below);
    expect(completionWithGap('google', at(15))!.completionTokens).toBe(5);
    expect(completionWithGap('google', at(16))!.completionTokens).toBe(6);
  });

  it('keeps the other fields (cache counts) and does not change its argument', () => {
    const usage = extractOpenAIUsage({ usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 300, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 20 } } })!;
    const copy = JSON.parse(JSON.stringify(usage)) as typeof usage;
    const out = completionWithGap('google', usage)!;
    expect(out).toMatchObject({ completionTokens: 200, cacheReadTokens: 60, cacheCreationTokens: 20 });
    expect(usage).toEqual(copy);
    expect(out).not.toBe(usage);
  });

  it('null stays null', () => {
    for (const kind of KINDS) expect(completionWithGap(kind, null), kind).toBeNull();
  });
});

describe('openRouterBodyFields (K2): usage and the routing preferences, for openrouter only', () => {
  it('openrouter gets usage:{include:true}, and provider when preferences are set', () => {
    expect(openRouterBodyFields('openrouter', null)).toEqual({ usage: { include: true } });
    expect(Object.keys(openRouterBodyFields('openrouter', null))).toEqual(['usage']);
    expect(openRouterBodyFields('openrouter', { order: ['a'] })).toEqual({ usage: { include: true }, provider: { order: ['a'] } });
    expect(Object.keys(openRouterBodyFields('openrouter', { order: ['a'] }))).toEqual(['usage', 'provider']);
  });

  it('no other kind gets anything, preferences or not', () => {
    for (const kind of KINDS.filter((k) => k !== 'openrouter')) {
      expect(openRouterBodyFields(kind, null), kind).toEqual({});
      expect(openRouterBodyFields(kind, { order: ['a'] }), kind).toEqual({});
    }
  });
});

describe('the rules follow the kind of the entry, not the id (K11, at the function level)', () => {
  it('a provider with another id and kind openrouter / google is one; one called openrouter / google that is generic is not', () => {
    injectProviders([
      { id: 'my-router', from: 'openrouter' },
      { id: 'openrouter', from: 'openrouter', kind: 'generic' },
      { id: 'my-gemini', from: 'google' },
      { id: 'google', from: 'google', kind: 'generic' },
    ]);
    const reply = { usage: { prompt_tokens: 47, completion_tokens: 7, total_tokens: 207, cost: 0.5 } };
    expect(reportedCostFor(providerKind('my-router'), reply)).toBe(0.5);
    expect(reportedCostFor(providerKind('openrouter'), reply)).toBeUndefined();
    expect(completionWithGap(providerKind('my-gemini'), extractOpenAIUsage(reply))!.completionTokens).toBe(160);
    expect(completionWithGap(providerKind('google'), extractOpenAIUsage(reply))!.completionTokens).toBe(7);
    expect(openRouterBodyFields(providerKind('my-router'), null)).toEqual({ usage: { include: true } });
    expect(openRouterBodyFields(providerKind('openrouter'), null)).toEqual({});
  });
});
