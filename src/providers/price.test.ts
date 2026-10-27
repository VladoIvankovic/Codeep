import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CACHE_READ_RATIO,
  DEFAULT_CACHE_WRITE_RATIO,
  computeCost,
  costOfCall,
  effectiveRates,
} from './index';
import type { ResolvedPrice } from './index';

const near = (a: number | null, b: number): void => {
  expect(a).not.toBeNull();
  expect(Math.abs((a as number) - b)).toBeLessThan(1e-9);
};

describe('effective rates (SCHEMA 15.2)', () => {
  it('without a price there are no rates', () => {
    expect(effectiveRates(undefined, 1000)).toBeNull();
  });

  it('defaults: read 0.1 and write 1.25 of the input rate', () => {
    expect(DEFAULT_CACHE_READ_RATIO).toBe(0.1);
    expect(DEFAULT_CACHE_WRITE_RATIO).toBe(1.25);
    expect(effectiveRates({ in: 2, out: 10 }, 1)).toEqual({ tier: 'base', inRate: 2, outRate: 10, readRate: 0.2, writeRate: 2.5, readRatio: 0.1, writeRatio: 1.25 });
  });

  it('an absolute cacheRead is used as is and also defines the ratio (Opus 5.5: 0.20 of 4 is 0.05)', () => {
    const r = effectiveRates({ in: 4, out: 20, cacheRead: 0.2 }, 1)!;
    expect(r.readRate).toBe(0.2);
    near(r.readRatio, 0.05);
    expect(r.writeRate).toBe(5);
  });

  it('a ratio field defines the rate', () => {
    const r = effectiveRates({ in: 10, out: 20, cacheReadRatio: 0.25, cacheWriteRatio: 2 }, 1)!;
    expect(r.readRate).toBe(2.5);
    expect(r.writeRate).toBe(20);
    expect(r.readRatio).toBe(0.25);
    expect(r.writeRatio).toBe(2);
  });

  it('cacheRead wins over cacheReadRatio in one object; same for write', () => {
    const r = effectiveRates({ in: 10, out: 20, cacheRead: 3, cacheReadRatio: 0.5, cacheWrite: 7, cacheWriteRatio: 9 }, 1)!;
    expect(r.readRate).toBe(3);
    expect(r.writeRate).toBe(7);
  });

  describe('Haiku 5.5 with a threshold (SCHEMA 15.2 example)', () => {
    const haiku: ResolvedPrice = { in: 0.1, out: 0.5, longPrompt: { over: 100000, in: 0.5, out: 2.5 } };
    it('reads at $0.01 below the threshold and $0.05 above it', () => {
      const below = effectiveRates(haiku, 100000)!;
      expect(below.tier).toBe('base');
      near(below.readRate, 0.01);
      const above = effectiveRates(haiku, 100001)!;
      expect(above.tier).toBe('long');
      near(above.readRate, 0.05);
      expect(above.inRate).toBe(0.5);
      expect(above.outRate).toBe(2.5);
    });
    it('the threshold is strictly greater', () => {
      expect(effectiveRates(haiku, 100000)!.tier).toBe('base');
      expect(effectiveRates(haiku, 100001)!.tier).toBe('long');
      expect(effectiveRates(haiku, 99999)!.tier).toBe('base');
      expect(effectiveRates(haiku, 0)!.tier).toBe('base');
    });
    it('write rate follows the long input rate too (1.25 x 0.5)', () => {
      near(effectiveRates(haiku, 200000)!.writeRate, 0.625);
    });
  });

  it('long-tier cache rates, when given, win over the ratio', () => {
    const p: ResolvedPrice = { in: 1, out: 2, longPrompt: { over: 10, in: 3, out: 4, cacheRead: 0.9, cacheWrite: 8 } };
    const r = effectiveRates(p, 11)!;
    expect(r.readRate).toBe(0.9);
    expect(r.writeRate).toBe(8);
    near(effectiveRates(p, 5)!.readRate, 0.1);
  });

  it('long tier with an absolute base read keeps the base RATIO (not the absolute rate)', () => {
    const p: ResolvedPrice = { in: 4, out: 20, cacheRead: 0.2, longPrompt: { over: 10, in: 8, out: 40 } };
    near(effectiveRates(p, 11)!.readRate, 0.4); // 0.05 x 8
  });

  describe('in = 0, a free-tier row (ModelScope)', () => {
    it('does not divide: the default ratio applies and a derived rate is 0', () => {
      const r = effectiveRates({ in: 0, out: 0 }, 1)!;
      expect(r.readRate).toBe(0);
      expect(r.writeRate).toBe(0);
      expect(r.readRatio).toBe(0.1);
      expect(r.writeRatio).toBe(1.25);
    });
    it('an absolute cacheRead is still used as is; the ratio field comes next, then 0.1', () => {
      expect(effectiveRates({ in: 0, out: 0, cacheRead: 3 }, 1)!.readRate).toBe(3);
      expect(effectiveRates({ in: 0, out: 0, cacheRead: 3 }, 1)!.readRatio).toBe(0.1);
      expect(effectiveRates({ in: 0, out: 0, cacheRead: 3, cacheReadRatio: 0.4 }, 1)!.readRatio).toBe(0.4);
      expect(effectiveRates({ in: 0, out: 0, cacheWrite: 3, cacheWriteRatio: 2 }, 1)!.writeRatio).toBe(2);
    });
    // SCHEMA 15.2 (revision B): with in = 0 an absolute cacheRead does not produce a ratio; the ratio field decides, else 0.1.
    describe('10: an absolute cacheRead or cacheWrite with in = 0', () => {
      it('the base tier uses the absolute rate itself; the ratio is the ratio field when set, else the default', () => {
        const noRatio = effectiveRates({ in: 0, out: 0, cacheRead: 3, cacheWrite: 7 }, 1)!;
        expect([noRatio.readRate, noRatio.writeRate, noRatio.readRatio, noRatio.writeRatio]).toEqual([3, 7, 0.1, 1.25]);
        const withRatio = effectiveRates({ in: 0, out: 0, cacheRead: 3, cacheReadRatio: 0.4, cacheWrite: 7, cacheWriteRatio: 2 }, 1)!;
        expect([withRatio.readRate, withRatio.writeRate, withRatio.readRatio, withRatio.writeRatio]).toEqual([3, 7, 0.4, 2]);
      });

      it('the long tier derives from the ratio that was decided, times the long input rate', () => {
        const long = { over: 5, in: 10, out: 10 };
        const noRatio = effectiveRates({ in: 0, out: 0, cacheRead: 3, cacheWrite: 7, longPrompt: long }, 6)!;
        near(noRatio.readRate, 1); // 0.1 x 10
        near(noRatio.writeRate, 12.5); // 1.25 x 10
        const withRatio = effectiveRates({ in: 0, out: 0, cacheRead: 3, cacheReadRatio: 0.4, cacheWrite: 7, cacheWriteRatio: 2, longPrompt: long }, 6)!;
        near(withRatio.readRate, 4); // 0.4 x 10, NOT 3 / 0
        near(withRatio.writeRate, 20); // 2 x 10
      });

      it('never NaN or Infinity, and the cost uses the absolute rates', () => {
        const price: ResolvedPrice = { in: 0, out: 1, cacheRead: 3, cacheReadRatio: 0.4, cacheWrite: 7 };
        const r = effectiveRates(price, 1)!;
        for (const v of Object.values(r)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
        near(computeCost(price, { promptTokens: 1_000_000, completionTokens: 0, cacheReadTokens: 1_000_000 }), 3);
        near(computeCost(price, { promptTokens: 1_000_000, completionTokens: 0, cacheWriteTokens: 1_000_000 }), 7);
      });

      it('with in above 0 the absolute rate still defines the ratio, and the ratio field is not used (the other side of the rule)', () => {
        const r = effectiveRates({ in: 4, out: 20, cacheRead: 0.2, cacheReadRatio: 0.9, cacheWrite: 5, cacheWriteRatio: 9, longPrompt: { over: 10, in: 8, out: 40 } }, 11)!;
        near(r.readRatio, 0.05);
        near(r.writeRatio, 1.25);
        near(r.readRate, 0.4);
        near(r.writeRate, 10);
      });
    });
    it('the long tier derives from its own input rate', () => {
      const r = effectiveRates({ in: 0, out: 0, longPrompt: { over: 5, in: 10, out: 10 } }, 6)!;
      near(r.readRate, 1);
      near(r.writeRate, 12.5);
    });
  });

  it('ignores a nonsense token count (negative, NaN) as 0', () => {
    expect(effectiveRates({ in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4 } }, NaN)!.tier).toBe('base');
    expect(effectiveRates({ in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4 } }, -10)!.tier).toBe('base');
  });
});

describe('cost formula (SCHEMA 15.3)', () => {
  const opus55: ResolvedPrice = { in: 4, out: 20, cacheRead: 0.2 };

  it('no price, no cost', () => {
    expect(computeCost(undefined, { promptTokens: 1, completionTokens: 1 })).toBeNull();
  });

  it('plain request', () => {
    near(computeCost(opus55, { promptTokens: 50000, completionTokens: 2000 }), 0.24);
  });

  it('cached request: uncached + write + read + completion', () => {
    // uncached 30000 x 4 + write 10000 x 5 + read 80000 x 0.2 + completion 5000 x 20, per million
    near(computeCost(opus55, { promptTokens: 120000, completionTokens: 5000, cacheReadTokens: 80000, cacheWriteTokens: 10000 }), 0.286);
  });

  it('uncached never goes below zero', () => {
    near(computeCost({ in: 1, out: 1 }, { promptTokens: 10, completionTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 }), 1.35);
  });

  it('threshold requests (Haiku 5.5)', () => {
    const haiku: ResolvedPrice = { in: 0.1, out: 0.5, longPrompt: { over: 100000, in: 0.5, out: 2.5 } };
    near(computeCost(haiku, { promptTokens: 100000, completionTokens: 1000 }), 0.0105);
    near(computeCost(haiku, { promptTokens: 100001, completionTokens: 1000 }), 0.0525005);
  });

  it('decided per request: two requests under the threshold are never summed into the long tier', () => {
    const haiku: ResolvedPrice = { in: 0.1, out: 0.5, longPrompt: { over: 100000, in: 0.5, out: 2.5 } };
    const one = computeCost(haiku, { promptTokens: 60000, completionTokens: 0 })!;
    near(one * 2, 0.012);
  });

  it('nonsense tokens count as 0', () => {
    near(computeCost({ in: 1, out: 1 }, { promptTokens: -5, completionTokens: NaN, cacheReadTokens: Infinity }), 0);
  });

  // Review B42: with everything else zero the test above passes even when a negative count is used as it is.
  it('a negative count never reduces or adds anything: it is 0, next to counts that are real', () => {
    const price: ResolvedPrice = { in: 2, out: 4 };
    near(computeCost(price, { promptTokens: 1000, completionTokens: 1000, cacheReadTokens: -500 }), 0.002 + 0.004);
    near(computeCost(price, { promptTokens: 1000, completionTokens: 1000, cacheWriteTokens: -500 }), 0.002 + 0.004);
    near(computeCost(price, { promptTokens: 1000, completionTokens: -1000 }), 0.002);
    near(computeCost(price, { promptTokens: -1000, completionTokens: 1000 }), 0.004);
  });
});

describe('priority and display (SCHEMA 15.4)', () => {
  const price: ResolvedPrice = { in: 1, out: 2 };
  const usage = { promptTokens: 1_000_000, completionTokens: 1_000_000 };

  it('a provider-reported amount is used as is, over any price', () => {
    expect(costOfCall({ price, usage, reportedUsd: 0.5 })).toEqual({ usd: 0.5, source: 'reported', shown: true });
    expect(costOfCall({ usage, reportedUsd: 0 })).toEqual({ usd: 0, source: 'reported', shown: true });
  });
  it('else the resolved price', () => {
    expect(costOfCall({ price, usage })).toEqual({ usd: 3, source: 'price', shown: true });
    expect(costOfCall({ price, usage, reportedUsd: null })).toMatchObject({ source: 'price' });
  });
  it('else no cost: tokens only, not 0 dollars', () => {
    expect(costOfCall({ usage })).toEqual({ usd: null, source: 'none', shown: true });
  });
  it('an unusable reported amount is ignored', () => {
    expect(costOfCall({ price, usage, reportedUsd: -1 })).toMatchObject({ source: 'price' });
    expect(costOfCall({ price, usage, reportedUsd: NaN })).toMatchObject({ source: 'price' });
  });
  it('flatFee: the cost is never shown, though the amount is still there for reports', () => {
    expect(costOfCall({ price, usage, flatFee: true })).toEqual({ usd: 3, source: 'price', shown: false });
    expect(costOfCall({ usage, flatFee: true })).toEqual({ usd: null, source: 'none', shown: false });
    expect(costOfCall({ price, usage, flatFee: false }).shown).toBe(true);
  });
});
