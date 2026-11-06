/**
 * costReport.ts (step 3.3b): price, cost, cache rates, the session report and the pricing table, all from the resolver and
 * per PROVIDER. The 3.14.0 behaviour these keep is pinned by the knowledge corpus (src/providers/wiring/knowledge.test.ts, which
 * dies with the old functions in 3.7); every rule is pinned here, in the file of the module, as well.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// the ledger on disk is not what these tests are about
vi.mock('./usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./usageLedger')>()),
  recordUsageInLedger: () => {},
}));

import { createTokenScope, recordTokenUsage, runWithTokenScope } from './tokenTracker';
import { formatCostReport, getCacheStats, getCostBreakdown, getPricingTable, getSessionStats } from './costReport';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import type { ProviderConfig } from '../providers/index';

interface Rec { provider: string; model: string; prompt: number; completion: number; read?: number; write?: number; reported?: number }

/** Runs `fn` in a private record scope after writing `records` into it. */
function inScope<T>(records: readonly Rec[], fn: () => T): T {
  return runWithTokenScope(createTokenScope(), () => {
    for (const r of records) {
      recordTokenUsage(
        { promptTokens: r.prompt, completionTokens: r.completion, totalTokens: r.prompt + r.completion, cacheReadTokens: r.read, cacheCreationTokens: r.write },
        r.model, r.provider, r.reported,
      );
    }
    return fn();
  });
}

const opus = (extra: Partial<Rec> = {}): Rec => ({ provider: 'anthropic', model: 'claude-opus-5-5', prompt: 50000, completion: 2000, ...extra });
const haiku = (prompt: number, extra: Partial<Rec> = {}): Rec => ({ provider: 'anthropic', model: 'claude-haiku-5-5', prompt, completion: 1000, ...extra });

afterEach(() => resetProviderSource());

describe('the cost of a record is priced from the model under the PROVIDER the record names', () => {
  it('prices opus 5.5 under anthropic ($4 in, $20 out) and not under a provider that does not list it', () => {
    expect(inScope([opus()], () => getCostBreakdown())[0].estimatedCost).toBeCloseTo((50000 / 1e6) * 4 + (2000 / 1e6) * 20, 12);
    for (const provider of ['z.ai-api', 'openai', 'ollama', 'custom', 'no-such-provider']) {
      expect(inScope([opus({ provider })], () => getCostBreakdown())[0].estimatedCost, provider).toBe(0);
    }
  });

  it('the same model id under two providers is priced independently (injected providers)', () => {
    const entry = (price: { in: number; out: number }) => ({ id: 'm', price });
    const make = (id: string, price: { in: number; out: number }): ProviderConfig => ({
      id, name: id, kind: 'generic', envKey: [], flatFee: false, protocols: [], quirks: {}, models: { list: [entry(price)], endpoint: null }, families: [], request: {},
    }) as ProviderConfig;
    const table: Record<string, ProviderConfig> = { cheap: make('cheap', { in: 1, out: 2 }), dear: make('dear', { in: 10, out: 20 }) };
    setProviderSource({ get: (id) => table[id] ?? null });
    const rows = inScope([
      { provider: 'cheap', model: 'm', prompt: 1_000_000, completion: 1_000_000 },
      { provider: 'dear', model: 'm', prompt: 1_000_000, completion: 1_000_000 },
    ], () => getCostBreakdown());
    expect(rows.map((r) => [r.provider, r.estimatedCost])).toEqual([['cheap', 3], ['dear', 30]]);
  });

  it('a price decided by the RAW id only: the vendor-prefixed spelling of a priced model has none (SCHEMA 9.2, 21 #9)', () => {
    expect(inScope([opus({ model: 'claude-opus-5-5' })], () => getCostBreakdown())[0].estimatedCost).toBeGreaterThan(0);
    expect(inScope([opus({ model: 'anthropic/claude-opus-5.5' })], () => getCostBreakdown())[0].estimatedCost).toBe(0);
    expect(inScope([opus({ model: 'CLAUDE-OPUS-5-5' })], () => getCostBreakdown())[0].estimatedCost).toBe(0);
  });

  it('a model named like a member of Object.prototype is an unknown model: cost 0, no NaN, no throw (SCHEMA 21 #15)', () => {
    for (const model of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const rows = inScope([opus({ model, read: 1000 })], () => getCostBreakdown());
      expect(rows[0].estimatedCost, model).toBe(0);
      expect(() => inScope([opus({ model, read: 1000 })], () => formatCostReport()), model).not.toThrow();
    }
    expect(inScope([opus({ provider: 'constructor' })], () => getCostBreakdown())[0].estimatedCost).toBe(0);
  });

  it('computes the formula of SCHEMA 15.3 with the model\'s own cache ratios (opus 5.5: reads 0.05x, writes 1.25x)', () => {
    const cost = inScope([opus({ prompt: 90000, completion: 5000, read: 50000, write: 10000 })], () => getCostBreakdown()[0].estimatedCost);
    // uncached 30,000 x $4, writes 10,000 x $4 x 1.25, reads 50,000 x $4 x 0.05, completion 5,000 x $20
    expect(cost).toBeCloseTo(0.12 + 0.05 + 0.01 + 0.1, 12);
  });

  it('a write count that is larger than the prompt cannot make the uncached part negative', () => {
    const cost = inScope([opus({ prompt: 1000, completion: 0, read: 50000, write: 10000 })], () => getCostBreakdown()[0].estimatedCost);
    expect(cost).toBeCloseTo((10000 / 1e6) * 4 * 1.25 + (50000 / 1e6) * 4 * 0.05, 12);
  });
});

describe('the long-prompt tier (SCHEMA 15.2)', () => {
  const cost = (prompt: number) => inScope([haiku(prompt)], () => getCostBreakdown()[0]);

  it('applies strictly above the threshold: 100,000 pays the base rates, 100,001 the long ones, for every token of the request', () => {
    expect(cost(100000).estimatedCost).toBeCloseTo((100000 / 1e6) * 0.1 + (1000 / 1e6) * 0.5, 12);
    expect(cost(100000).longPromptRequests).toBeUndefined();
    expect(cost(100001).estimatedCost).toBeCloseTo((100001 / 1e6) * 0.5 + (1000 / 1e6) * 2.5, 12);
    expect(cost(100001).longPromptRequests).toBe(1);
    expect(cost(99999).longPromptRequests).toBeUndefined();
  });

  it('is decided per record, never on the sum of a session', () => {
    const rows = inScope([haiku(60000), haiku(60000)], () => getCostBreakdown());
    expect(rows).toHaveLength(1);
    expect(rows[0].longPromptRequests).toBeUndefined();
    expect(rows[0].estimatedCost).toBeCloseTo(2 * ((60000 / 1e6) * 0.1 + (1000 / 1e6) * 0.5), 12);
    expect(inScope([haiku(60000), haiku(150000)], () => getCostBreakdown()[0].longPromptRequests)).toBe(1);
  });

  it('counts a cache hit in the prompt, and keeps the cache ratios of the tier it paid', () => {
    const row = inScope([haiku(150000, { read: 100000, write: 20000 })], () => getCostBreakdown()[0]);
    // long tier: $0.50 in; writes 1.25x, reads 0.1x of that tier's input rate
    expect(row.estimatedCost).toBeCloseTo((30000 / 1e6) * 0.5 + (20000 / 1e6) * 0.5 * 1.25 + (100000 / 1e6) * 0.5 * 0.1 + (1000 / 1e6) * 2.5, 12);
  });

  it('is not counted for a request whose cost the provider reported (it was not priced here)', () => {
    expect(inScope([haiku(150000, { reported: 0.25 })], () => getCostBreakdown()[0].longPromptRequests)).toBeUndefined();
  });
});

describe('where the cost of a call comes from (SCHEMA 15.4)', () => {
  const costOf = (extra: Partial<Rec>) => inScope([opus(extra)], () => getCostBreakdown()[0].estimatedCost);
  const priced = (50000 / 1e6) * 4 + (2000 / 1e6) * 20;

  it('an amount the provider reported is used as it is, ahead of the price, and 0 is an amount', () => {
    expect(costOf({ reported: 0.0123 })).toBe(0.0123);
    expect(costOf({ reported: 0 })).toBe(0);
  });

  it('an amount that is not a finite number of 0 or more is ignored: the price decides', () => {
    for (const reported of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5]) {
      expect(costOf({ reported }), String(reported)).toBeCloseTo(priced, 12);
    }
  });

  it('a record with neither an amount nor a price costs nothing', () => {
    expect(inScope([opus({ provider: 'custom' })], () => getCostBreakdown()[0].estimatedCost)).toBe(0);
  });
});

describe('the breakdown', () => {
  it('groups by provider and model, adds the tokens raw, and prices a priced model once per record', () => {
    const rows = inScope([opus(), opus({ prompt: 10000, completion: 500, read: 100 }), { provider: 'openai', model: 'gpt-5.5', prompt: 1000, completion: 100 }], () => getCostBreakdown());
    expect(rows.map((r) => `${r.provider}/${r.model}`)).toEqual(['anthropic/claude-opus-5-5', 'openai/gpt-5.5']);
    expect(rows[0]).toMatchObject({ promptTokens: 60000, completionTokens: 2500, cacheCreationTokens: 0, cacheReadTokens: 100 });
  });

  it('startIndex prices only the records appended after the marker; beyond the end it is empty; the scope is not wiped', () => {
    inScope([opus(), opus({ model: 'claude-sonnet-5-5' }), opus({ model: 'claude-haiku-5-5' })], () => {
      expect(getCostBreakdown().map((r) => r.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
      expect(getCostBreakdown(1).map((r) => r.model)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
      expect(getCostBreakdown(2).map((r) => r.model)).toEqual(['claude-haiku-5-5']);
      expect(getCostBreakdown(3)).toEqual([]);
      expect(getCostBreakdown(99)).toEqual([]);
      expect(getCostBreakdown()).toHaveLength(3);
    });
  });

  it('a flat-fee row keeps its notional cost (telemetry gets it); the totals leave it out', () => {
    inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 2000 }, opus()], () => {
      const rows = getCostBreakdown();
      expect(rows[0].estimatedCost).toBeGreaterThan(0);
      const stats = getSessionStats();
      expect(stats.estimatedCost).toBeCloseTo(rows[0].estimatedCost + rows[1].estimatedCost, 12);
      expect(stats.billableCost).toBeCloseTo(rows[1].estimatedCost, 12);
      expect(stats.hasFlatFeeUsage).toBe(true);
    });
  });
});

describe('the cache statistics', () => {
  it('reports the ratio each priced, metered record read and wrote at (not the dollar rate), and the savings at that ratio', () => {
    inScope([opus({ prompt: 90000, read: 50000, write: 10000 })], () => {
      const cache = getCacheStats();
      expect(cache).toMatchObject({ cacheReadTokens: 50000, cacheCreationTokens: 10000, cacheReadRates: [0.05], cacheWriteRates: [1.25], hasFlatFeeCacheUsage: false, isEntirelyFlatFeeCache: false });
      // reads saved: 50,000 x $4 x (1 - 0.05); writes cost 10,000 x $4 x 0.25 more than a plain token
      expect(cache.estimatedSavingsUsd).toBeCloseTo((50000 / 1e6) * 4 * 0.95 - (10000 / 1e6) * 4 * 0.25, 12);
    });
  });

  it('reads happen on the tier the request paid: a long-prompt record saves against the long input rate', () => {
    inScope([haiku(150000, { read: 100000 })], () => {
      expect(getCacheStats().estimatedSavingsUsd).toBeCloseTo((100000 / 1e6) * 0.5 * 0.9, 12);
    });
  });

  it('records without a price add tokens but no rates and no savings; flat-fee records are counted apart', () => {
    inScope([opus({ provider: 'custom', read: 1000, write: 500 })], () => {
      expect(getCacheStats()).toMatchObject({ cacheReadTokens: 1000, cacheCreationTokens: 500, cacheReadRates: [], cacheWriteRates: [], estimatedSavingsUsd: 0 });
    });
    inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 100, read: 30000 }], () => {
      expect(getCacheStats()).toMatchObject({ cacheReadTokens: 30000, hasFlatFeeCacheUsage: true, isEntirelyFlatFeeCache: true, cacheReadRates: [], estimatedSavingsUsd: 0 });
    });
    inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 100, read: 30000 }, opus({ read: 1000 })], () => {
      expect(getCacheStats()).toMatchObject({ hasFlatFeeCacheUsage: true, isEntirelyFlatFeeCache: false, cacheReadRates: [0.05] });
    });
  });

  it('each provider has its own ratio: kimi-api reads at 0.1 and writes at 1.0, deepseek reads at 0.02', () => {
    inScope([{ provider: 'kimi-api', model: 'kimi-k3', prompt: 70000, completion: 10, read: 40000, write: 8000 }, { provider: 'deepseek', model: 'deepseek-v4-pro', prompt: 70000, completion: 10, read: 50000 }], () => {
      const cache = getCacheStats();
      expect(cache.cacheReadRates[0]).toBeCloseTo(0.1, 12);
      expect(cache.cacheReadRates[1]).toBeCloseTo(0.044 / 1.32, 12);
      expect(cache.cacheWriteRates).toEqual([1]);
    });
  });
});

describe('the cache statistics, the cases the corpus alone used to guard (3.3b review R3b-4/5)', () => {
  it('the write surcharge of the savings is the ratio of the model less one, not a fixed 0.25: kimi writes at 1.0 and loses nothing', () => {
    inScope([{ provider: 'kimi-api', model: 'kimi-k3', prompt: 70000, completion: 10, write: 8000 }], () => {
      const cache = getCacheStats();
      expect(cache.estimatedSavingsUsd).toBe(0);
      expect(cache.cacheWriteRates).toEqual([1]);
    });
    // with reads in the same record the writes are NOT free-by-floor: kimi-k3 ($3 in, reads at 0.1, writes at 1.0) saves exactly the reads
    inScope([{ provider: 'kimi-api', model: 'kimi-k3', prompt: 70000, completion: 10, read: 40000, write: 8000 }], () => {
      expect(getCacheStats().estimatedSavingsUsd).toBeCloseTo((40000 / 1e6) * 3 * 0.9, 12);
    });
    // a model that writes at 1.25 (opus 5.5) and reads at 0.05: the same 8,000 written tokens cost more than they save
    inScope([opus({ prompt: 70000, read: 40000, write: 8000 })], () => {
      expect(getCacheStats().estimatedSavingsUsd).toBeCloseTo((40000 / 1e6) * 4 * 0.95 - (8000 / 1e6) * 4 * 0.25, 12);
    });
  });

  it('savings are never negative: a record that only writes saves nothing, it does not report a loss', () => {
    inScope([opus({ prompt: 70000, write: 20000 })], () => {
      const cache = getCacheStats();
      expect(cache.estimatedSavingsUsd).toBe(0);
      expect(cache.cacheWriteRates).toEqual([1.25]);
    });
  });

  it('a read ratio is listed only for a record that read from the cache', () => {
    inScope([opus({ prompt: 70000, write: 20000 })], () => {
      expect(getCacheStats().cacheReadRates).toEqual([]);
    });
    inScope([opus({ prompt: 70000, read: 20000 })], () => {
      expect(getCacheStats().cacheWriteRates).toEqual([]);
    });
  });

  it('token counts that are not finite positive numbers are 0 in the savings too, as they are in the cost (R3b-2)', () => {
    const odd = [NaN, -100, Infinity, '80000', null, undefined] as unknown as number[];
    for (const read of odd) {
      inScope([opus({ prompt: 100000, read })], () => {
        const cache = getCacheStats();
        expect(cache.estimatedSavingsUsd, String(read)).toBe(0);
        expect(cache.cacheReadRates, String(read)).toEqual([]);
        // the cost counts the same tokens (none), so cost and savings agree
        expect(getCostBreakdown()[0].estimatedCost, String(read)).toBeCloseTo((100000 / 1e6) * 4 + (2000 / 1e6) * 20, 12);
      });
    }
    // the same for write counts: they are 0, so the savings are those of the reads alone
    for (const write of odd) {
      inScope([opus({ prompt: 100000, read: 40000, write })], () => {
        const cache = getCacheStats();
        expect(cache.estimatedSavingsUsd, String(write)).toBeCloseTo((40000 / 1e6) * 4 * 0.95, 12);
        expect(cache.cacheWriteRates, String(write)).toEqual([]);
      });
    }
  });
});

describe('the long-prompt note prints the rates with at least cents and with every decimal they have (R3b-4/5)', () => {
  const plan = (longPrompt: { in: number; out: number }): ProviderConfig => ({
    id: 'x', name: 'x', kind: 'generic', envKey: [], flatFee: false, protocols: [], quirks: {}, families: [],  request: {},
    models: { endpoint: null, list: [{ id: 'm', price: { in: 1, out: 2, longPrompt: { over: 100, ...longPrompt } } }] },
  }) as unknown as ProviderConfig;
  const note = (longPrompt: { in: number; out: number }) => {
    setProviderSource({ get: (id) => (id === 'x' ? plan(longPrompt) : null) });
    return inScope([{ provider: 'x', model: 'm', prompt: 200, completion: 10 }], () => formatCostReport());
  };

  it('0.125 and 0.0625 keep their decimals, 1.5 gets cents, 5 and 6 get ".00"', () => {
    expect(note({ in: 0.125, out: 0.0625 })).toContain('$0.125 in / $0.0625 out per 1M');
    expect(note({ in: 1.5, out: 2.25 })).toContain('$1.50 in / $2.25 out per 1M');
    expect(note({ in: 5, out: 6 })).toContain('$5.00 in / $6.00 out per 1M');
  });
});

describe('the session statistics', () => {
  it('sum the tokens of the records as they are, and count the requests', () => {
    inScope([opus({ prompt: 100, completion: 10, read: 5, write: 7 }), opus({ prompt: 200, completion: 20 })], () => {
      expect(getSessionStats()).toMatchObject({ totalPromptTokens: 300, totalCompletionTokens: 30, totalTokens: 330, requestCount: 2, totalCacheReadTokens: 5, totalCacheCreationTokens: 7 });
    });
  });

  it('price the totals per provider: a model recorded under a provider that does not list it adds no cost', () => {
    inScope([opus({ provider: 'z.ai-api' })], () => {
      expect(getSessionStats()).toMatchObject({ estimatedCost: 0, billableCost: 0, hasFlatFeeUsage: false });
    });
  });
});

describe('the pricing table of /usage --detail (E4): the active provider\'s visible, priced models', () => {
  it('lists the visible models of the provider in the order of its list, with the long-prompt tier', () => {
    const table = getPricingTable('anthropic');
    expect(table.map((r) => r.model)).toEqual([
      'claude-fable-5-1', 'claude-opus-5-5', 'claude-fable-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001',
    ]);
    expect(table.find((r) => r.model === 'claude-opus-5-5')).toEqual({ model: 'claude-opus-5-5', inputPer1M: 4, outputPer1M: 20 });
    expect(table.find((r) => r.model === 'claude-haiku-5-5')).toEqual({
      model: 'claude-haiku-5-5', inputPer1M: 0.1, outputPer1M: 0.5, longPrompt: { overTokens: 100000, inputPer1M: 0.5, outputPer1M: 2.5 },
    });
  });

  it('is not the table of the other providers: no gpt row under anthropic, no claude row under openai', () => {
    expect(getPricingTable('anthropic').some((r) => r.model.startsWith('gpt'))).toBe(false);
    expect(getPricingTable('openai').some((r) => r.model.startsWith('claude'))).toBe(false);
    expect(getPricingTable('openai').length).toBeGreaterThan(5);
  });

  it('leaves out a retired model (hidden, replaced), however well it is priced', () => {
    expect(getPricingTable('z.ai').map((r) => r.model)).toEqual(['glm-5.3', 'glm-5.3-flash']);
    expect(getPricingTable('z.ai-api').map((r) => r.model)).not.toContain('glm-5.1');
  });

  it('is an empty table, not an error, for a provider with no price: openrouter (prices sit on hidden entries), custom, ollama, unknown', () => {
    for (const id of ['openrouter', 'custom', 'ollama', 'no-such-provider', 'constructor', '__proto__']) expect(getPricingTable(id), id).toEqual([]);
  });

  it('follows an injected provider: visible entries with a price only, in list order', () => {
    const provider = {
      id: 'x', name: 'x', kind: 'generic', envKey: [], flatFee: false, protocols: [], quirks: {}, families: [], request: {},
      models: { endpoint: null, list: [
        { id: 'b', price: { in: 2, out: 4 } },
        { id: 'hidden', hidden: true, price: { in: 1, out: 1 } },
        { id: 'moved', replacedBy: 'b', price: { in: 1, out: 1 } },
        { id: 'free' },
        { id: 'a', price: { in: 1, out: 3, longPrompt: { over: 10, in: 5, out: 6 } } },
      ] },
    } as unknown as ProviderConfig;
    setProviderSource({ get: (id) => (id === 'x' ? provider : null) });
    expect(getPricingTable('x')).toEqual([
      { model: 'b', inputPer1M: 2, outputPer1M: 4 },
      { model: 'a', inputPer1M: 1, outputPer1M: 3, longPrompt: { overTokens: 10, inputPer1M: 5, outputPer1M: 6 } },
    ]);
  });
});

describe('the session report', () => {
  it('says so when the session made no request', () => {
    expect(runWithTokenScope(createTokenScope(), () => formatCostReport())).toBe('_No API requests in this session yet._');
  });

  it('prints the cost of a priced session, with a table once a model has a cost, and no table for one unpriced model', () => {
    const text = inScope([opus()], () => formatCostReport());
    expect(text).toContain('## Session Cost');
    expect(text).toContain('**Requests:** 1  ·  **Input:** 50.0K  ·  **Output:** 2.0K  ·  **Total:** 52.0K');
    expect(text).toContain('**Estimated cost:** $0.2400');
    expect(text).toContain('| `anthropic` / `claude-opus-5-5` | 50.0K | 2.0K | $0.2400 |');
    expect(text).not.toContain('no pricing entry');
    // one model with no cost and no plan: the line says so and no table is drawn
    expect(inScope([opus({ provider: 'custom' })], () => formatCostReport())).not.toContain('| Provider / Model |');
  });

  it('says "included in plan" for a flat-fee provider and "+ usage included in plan" beside a metered one', () => {
    const plan = inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 2000 }], () => formatCostReport());
    expect(plan).toContain('**Estimated cost:** included in plan');
    expect(plan).toContain('| `z.ai` / `glm-5.3` | 50.0K | 2.0K | included in plan |');
    const mixed = inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 2000 }, opus()], () => formatCostReport());
    expect(mixed).toContain('**Estimated cost:** $0.2400 + usage included in plan');
    expect(mixed).toContain('| `anthropic` / `claude-opus-5-5` | 50.0K | 2.0K | $0.2400 |');
  });

  it('flags a model with no price, counted under the PROVIDER: opus under z.ai-api has none', () => {
    const text = inScope([opus({ provider: 'z.ai-api' })], () => formatCostReport());
    expect(text).toContain('_Note: 1 model (`claude-opus-5-5`) have no pricing entry — token counts are tracked but not priced._');
    expect(text).toContain('**Estimated cost:** $0.0000');
  });

  it('does not flag a model with no price on a plan, nor an ollama model, as missing a price', () => {
    const plan = inScope([{ provider: 'z.ai', model: 'glm-not-listed', prompt: 1000, completion: 100 }], () => formatCostReport());
    expect(plan).toContain('included in plan');
    expect(plan).not.toContain('no pricing entry');
  });

  it('explains a long-prompt request, with the tier\'s rates from the resolved price', () => {
    const text = inScope([haiku(150000), haiku(1000)], () => formatCostReport());
    expect(text).toContain("_Note: 1 request on `claude-haiku-5-5` had a prompt over 100K tokens, so it was priced at that model's long-prompt rate for every token — $0.50 in / $2.50 out per 1M._");
    const none = inScope([haiku(1000)], () => formatCostReport());
    expect(none).not.toContain('long-prompt rate');
  });

  // No real flat-fee provider has a long-prompt tier, so a provider is injected: the same model and prices, once billed per
  // token and once on a plan. The first explains the long-prompt request, the second says "included in plan" and nothing else.
  it('writes no long-prompt note for a plan row (injected provider, flat fee on and off)', () => {
    const make = (flatFee: boolean): ProviderConfig => ({
      id: 'x', name: 'x', kind: 'generic', envKey: [], flatFee, protocols: [], quirks: {}, families: [], request: {},
      models: { endpoint: null, list: [{ id: 'm', price: { in: 1, out: 2, longPrompt: { over: 100, in: 5, out: 6 } } }] },
    }) as unknown as ProviderConfig;
    const record = [{ provider: 'x', model: 'm', prompt: 200, completion: 10 }];
    setProviderSource({ get: (id) => (id === 'x' ? make(false) : null) });
    expect(inScope(record, () => formatCostReport())).toContain('had a prompt over 100 tokens');
    setProviderSource({ get: (id) => (id === 'x' ? make(true) : null) });
    const plan = inScope(record, () => formatCostReport());
    expect(plan).toContain('included in plan');
    expect(plan).not.toContain('long-prompt rate');
    // the breakdown still counts the request (telemetry), the report just does not explain a price nobody pays
    expect(inScope(record, () => getCostBreakdown()[0].longPromptRequests)).toBe(1);
  });

  it('prints the cache section with the ratios that applied', () => {
    const text = inScope([opus({ prompt: 90000, read: 50000, write: 10000 })], () => formatCostReport());
    expect(text).toContain('### Prompt caching');
    expect(text).toContain('**Cache reads:** 50.0K tokens (billed at 0.05× input rate)');
    expect(text).toContain('**Cache writes:** 10.0K tokens (billed at 1.25× input rate)');
    expect(text).toContain('**Estimated savings vs no caching:** $');
    const range = inScope([opus({ prompt: 90000, read: 50000 }), { provider: 'deepseek', model: 'deepseek-v4-pro', prompt: 70000, completion: 10, read: 50000 }], () => formatCostReport());
    expect(range).toContain('(billed at 0.033×–0.05× input rate, by model)');
  });

  it('says caching saves latency on a plan', () => {
    const text = inScope([{ provider: 'z.ai', model: 'glm-5.3', prompt: 50000, completion: 100, read: 30000 }], () => formatCostReport());
    expect(text).toContain('**Savings:** caching saves latency, not money — this session is on a plan');
    expect(text).not.toContain('billed at');
  });
});
