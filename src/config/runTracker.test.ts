/**
 * The one rule for replacing the source of the providers (step 3.5b1 V5, O5): never while a tracked run is going; a deferred swap is applied exactly once when the count
 * falls to 0; the newest deferred swap wins; a run that throws leaves no count behind; the work that follows a swap is done before the next run starts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTLE_LIMIT_MS, activeRunCount, applyWhenIdle, cancelDeferredChange, hasDeferredChange, resetRunTracker, setRunPreflight, trackRun, whenSettled } from './runTracker';

beforeEach(() => { resetRunTracker(); });
afterEach(() => { resetRunTracker(); });

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Gate { promise: Promise<string>; open: (value?: string) => void; fail: (message?: string) => void }
function gate(): Gate {
  let open!: (value?: string) => void;
  let fail!: (message?: string) => void;
  const promise = new Promise<string>((resolve, reject) => {
    open = (value = 'ok') => resolve(value);
    fail = (message = 'boom') => reject(new Error(message));
  });
  return { promise, open, fail };
}

describe('trackRun', () => {
  it('counts a run from the moment it is called (synchronously) to the moment it ends', async () => {
    const g = gate();
    const run = trackRun(() => g.promise);
    expect(activeRunCount()).toBe(1);
    g.open();
    await expect(run).resolves.toBe('ok');
    expect(activeRunCount()).toBe(0);
  });

  it('returns what the function returns, also a plain value, and passes a rejection on', async () => {
    await expect(trackRun(() => 5)).resolves.toBe(5);
    await expect(trackRun(async () => 'x')).resolves.toBe('x');
    await expect(trackRun(() => { throw new Error('sync'); })).rejects.toThrow('sync');
    await expect(trackRun(async () => { throw new Error('async'); })).rejects.toThrow('async');
    expect(activeRunCount()).toBe(0);
  });

  it('a run that throws leaves the count where it was (also a throw before the first await)', async () => {
    const g = gate();
    const outer = trackRun(() => g.promise);
    expect(activeRunCount()).toBe(1);
    await expect(trackRun(() => { throw new Error('early'); })).rejects.toThrow('early');
    expect(activeRunCount()).toBe(1);
    const failing = gate();
    const second = trackRun(() => failing.promise);
    expect(activeRunCount()).toBe(2);
    failing.fail();
    await expect(second).rejects.toThrow('boom');
    expect(activeRunCount()).toBe(1);
    g.open();
    await outer;
    expect(activeRunCount()).toBe(0);
  });

  it('nested runs count once each: 2 while both are going, 0 only when both are over', async () => {
    const inner = gate();
    let seenInside = -1;
    const run = trackRun(async () => {
      await trackRun(async () => { seenInside = activeRunCount(); return inner.promise; });
      return 'outer done';
    });
    await tick();
    expect(seenInside).toBe(2);
    expect(activeRunCount()).toBe(2);
    inner.open();
    await run;
    expect(activeRunCount()).toBe(0);
  });

  it('a run that never settles keeps the count (and so keeps a swap waiting): that is the rule, not a leak', async () => {
    const never = new Promise<string>(() => {});
    void trackRun(() => never);
    expect(activeRunCount()).toBe(1);
    let swapped = 0;
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('deferred');
    await tick();
    expect(swapped).toBe(0);
  });
});

describe('interactive preflight', () => {
  it('runs while idle; concurrent callers await the same check and nested turns retain that source', async () => {
    const read = gate();
    let source = 'old';
    const check = vi.fn(async () => {
      expect(activeRunCount()).toBe(0);
      expect(applyWhenIdle({ swap: () => { source = 'reviewed'; } })).toBe('applied');
      await read.promise;
    });
    setRunPreflight(check);
    const turn = vi.fn(() => source);
    const outer = trackRun(() => trackRun(turn));
    const concurrent = trackRun(turn);
    expect(activeRunCount()).toBe(2);
    expect(applyWhenIdle({ swap: () => { source = 'next'; } })).toBe('deferred');
    expect(turn).not.toHaveBeenCalled();
    read.open();
    await expect(Promise.all([outer, concurrent])).resolves.toEqual(['reviewed', 'reviewed']);
    expect(check).toHaveBeenCalledOnce();
    expect(source).toBe('next');
  });

  it('admits each destination separately after the shared registry and key-cache waits', async () => {
    const keys = gate();
    const preflight = vi.fn(async () => { applyWhenIdle({ swap() {}, after: async () => { await keys.promise; } }); });
    const route = { providerId: 'approved', protocol: 'openai' } as const;
    const admit = vi.fn((override?: string) => {
      if (override === 'blocked') throw new Error('key change pending');
      return route;
    });
    setRunPreflight(preflight, admit);
    const send = vi.fn();
    const ready = trackRun(send);
    const blocked = trackRun(send, 'blocked');
    const outcomes = Promise.allSettled([ready, blocked]);
    await tick();
    expect(admit).not.toHaveBeenCalled();
    keys.open();
    expect(await outcomes).toMatchObject([{ status: 'fulfilled' }, { status: 'rejected', reason: new Error('key change pending') }]);
    expect(preflight).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(route);
    expect(activeRunCount()).toBe(0);
  });

  it('a failed preflight admits none of its waiters and a later idle run can retry', async () => {
    const read = gate();
    const check = vi.fn<() => Promise<void>>().mockImplementationOnce(async () => { await read.promise; }).mockResolvedValue(undefined);
    setRunPreflight(check);
    const send = vi.fn();
    const results = Promise.allSettled([trackRun(send), trackRun(send)]);
    read.fail('selection changed');
    expect(await results).toEqual(Array(2).fill({ status: 'rejected', reason: new Error('selection changed') }));
    expect(send).not.toHaveBeenCalled();
    expect(activeRunCount()).toBe(0);
    await trackRun(send);
    expect(send).toHaveBeenCalledOnce();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('a synchronous admission refusal never reserves the registry', async () => {
    setRunPreflight(() => { throw new Error('provider update in progress'); });
    const send = vi.fn();
    const run = trackRun(send);
    expect(activeRunCount()).toBe(0);
    expect(applyWhenIdle({ swap() {} })).toBe('applied');
    await expect(run).rejects.toThrow('provider update in progress');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('applyWhenIdle', () => {
  it('with no run going the swap happens at once, synchronously, and the answer is "applied"', () => {
    let swapped = 0;
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('applied');
    expect(swapped).toBe(1);
    expect(hasDeferredChange()).toBe(false);
  });

  it('with a run going nothing changes; the swap happens when the last run ends, exactly once', async () => {
    const a = gate();
    const b = gate();
    const runA = trackRun(() => a.promise);
    const runB = trackRun(() => b.promise);
    let swapped = 0;
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('deferred');
    expect(hasDeferredChange()).toBe(true);
    a.open();
    await runA;
    expect(swapped).toBe(0);
    expect(activeRunCount()).toBe(1);
    b.open();
    await runB;
    expect(swapped).toBe(1);
    expect(hasDeferredChange()).toBe(false);
    await tick();
    const c = trackRun(async () => 'later run');
    await c;
    expect(swapped).toBe(1); // not again
  });

  it('the newest deferred change wins; the older one never runs (swap or after)', async () => {
    const g = gate();
    const run = trackRun(() => g.promise);
    const log: string[] = [];
    applyWhenIdle({ swap: () => log.push('swap-1'), after: () => { log.push('after-1'); } });
    applyWhenIdle({ swap: () => log.push('swap-2'), after: () => { log.push('after-2'); } });
    applyWhenIdle({ swap: () => log.push('swap-3'), after: () => { log.push('after-3'); } });
    g.open();
    await run;
    await whenSettled();
    expect(log).toEqual(['swap-3', 'after-3']);
  });

  it('a change applied now drops a deferred one (it is older)', async () => {
    const log: string[] = [];
    const g = gate();
    const run = trackRun(() => g.promise);
    applyWhenIdle({ swap: () => log.push('old') });
    g.open();
    await run;
    expect(log).toEqual(['old']);
    // and in the other order: nothing deferred is left to run after an immediate one
    expect(applyWhenIdle({ swap: () => log.push('now') })).toBe('applied');
    await tick();
    expect(log).toEqual(['old', 'now']);
  });

  it('a swap that throws is dropped, not retried, and does not break the run that was ending', async () => {
    const g = gate();
    const run = trackRun(() => g.promise);
    let tries = 0;
    applyWhenIdle({ swap: () => { tries++; throw new Error('bad swap'); } });
    g.open();
    await expect(run).resolves.toBe('ok');
    expect(tries).toBe(1);
    expect(hasDeferredChange()).toBe(false);
    expect(activeRunCount()).toBe(0);
    expect(() => applyWhenIdle({ swap: () => { throw new Error('now'); } })).toThrow('now');
  });
});

describe('the work that follows a swap (the key cache)', () => {
  it('`after` runs after the swap, `whenSettled` waits for it', async () => {
    const log: string[] = [];
    const slow = gate();
    applyWhenIdle({ swap: () => log.push('swap'), after: async () => { log.push('after-start'); await slow.promise; log.push('after-end'); } });
    expect(log).toEqual(['swap', 'after-start']);
    let settled = false;
    void whenSettled().then(() => { settled = true; });
    await tick();
    expect(settled).toBe(false);
    slow.open();
    await tick();
    expect(settled).toBe(true);
    expect(log).toEqual(['swap', 'after-start', 'after-end']);
  });

  it('the next run does not start until the work of the last swap is done, and a swap cannot slip in meanwhile', async () => {
    const log: string[] = [];
    const slow = gate();
    applyWhenIdle({ swap: () => log.push('swap-1'), after: async () => { await slow.promise; log.push('after-1'); } });
    const run = trackRun(async () => { log.push('run-starts'); return 'x'; });
    expect(activeRunCount()).toBe(1); // counted at once
    expect(applyWhenIdle({ swap: () => log.push('swap-2') })).toBe('deferred');
    await tick();
    expect(log).toEqual(['swap-1']);
    slow.open();
    await run;
    await whenSettled();
    expect(log).toEqual(['swap-1', 'after-1', 'run-starts', 'swap-2']);
  });

  it('the work of a deferred swap is also waited for by the next run', async () => {
    const log: string[] = [];
    const slow = gate();
    const g = gate();
    const first = trackRun(() => g.promise);
    applyWhenIdle({ swap: () => log.push('swap'), after: async () => { await slow.promise; log.push('after'); } });
    g.open();
    await first;
    const second = trackRun(async () => { log.push('second-run'); });
    await tick();
    expect(log).toEqual(['swap']);
    slow.open();
    await second;
    expect(log).toEqual(['swap', 'after', 'second-run']);
  });

  it('an `after` that throws is swallowed and does not hold the next run back', async () => {
    applyWhenIdle({ swap: () => {}, after: async () => { throw new Error('refresh failed'); } });
    await expect(trackRun(async () => 'ran')).resolves.toBe('ran');
    await expect(whenSettled()).resolves.toBeUndefined();
  });

  it('two swaps in a row run their work one after the other', async () => {
    const log: string[] = [];
    const first = gate();
    applyWhenIdle({ swap: () => log.push('swap-1'), after: async () => { log.push('a1-start'); await first.promise; log.push('a1-end'); } });
    applyWhenIdle({ swap: () => log.push('swap-2'), after: async () => { log.push('a2-start'); } });
    await tick();
    expect(log).toEqual(['swap-1', 'a1-start', 'swap-2']);
    first.open();
    await whenSettled();
    await tick();
    expect(log).toEqual(['swap-1', 'a1-start', 'swap-2', 'a1-end', 'a2-start']);
  });
});

/** mulberry32 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('cancelDeferredChange: the newest request can say "keep what is installed" (review D-1)', () => {
  it('drops the change that is waiting: it is not applied when the run ends; the answer says whether there was one', async () => {
    const g = gate();
    const run = trackRun(() => g.promise);
    let swapped = 0;
    let followed = 0;
    expect(applyWhenIdle({ swap: () => { swapped++; }, after: () => { followed++; } })).toBe('deferred');
    expect(hasDeferredChange()).toBe(true);
    expect(cancelDeferredChange()).toBe(true);
    expect(hasDeferredChange()).toBe(false);
    expect(cancelDeferredChange()).toBe(false);
    g.open();
    await run;
    await whenSettled();
    expect(swapped).toBe(0);
    expect(followed).toBe(0);
  });

  it('with nothing waiting it changes nothing, and a change that comes after is applied as always', async () => {
    expect(cancelDeferredChange()).toBe(false);
    let swapped = 0;
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('applied');
    expect(swapped).toBe(1);
    const g = gate();
    const run = trackRun(() => g.promise);
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('deferred');
    g.open();
    await run;
    expect(swapped).toBe(2);
  });
});

describe('a follow-up that never settles does not hold every later run for ever (review D-2)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('the next run starts at SETTLE_LIMIT_MS, and not a moment before; the late follow-up may still end afterwards', async () => {
    vi.useFakeTimers();
    let endLate!: () => void;
    let lateEnded = false;
    applyWhenIdle({ swap: () => {}, after: () => new Promise<void>((resolve) => { endLate = () => { lateEnded = true; resolve(); }; }) });
    let started = false;
    const run = trackRun(async () => { started = true; return 'x'; });
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(started).toBe(false);
    expect(activeRunCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(run).resolves.toBe('x');
    expect(started).toBe(true);
    expect(activeRunCount()).toBe(0);
    expect(lateEnded).toBe(false);
    endLate();
    await vi.advanceTimersByTimeAsync(0);
    expect(lateEnded).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('whenSettled and a swap that waited behind the stuck follow-up also go on after the limit', async () => {
    vi.useFakeTimers();
    let swapped = 0;
    applyWhenIdle({ swap: () => {}, after: () => new Promise<void>(() => {}) });
    let settled = false;
    void whenSettled().then(() => { settled = true; });
    const g = gate();
    const run = trackRun(() => g.promise);
    expect(applyWhenIdle({ swap: () => { swapped++; } })).toBe('deferred');
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS);
    expect(settled).toBe(true);
    g.open();
    await run;
    expect(swapped).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a follow-up that ends in time, or throws, leaves no timer behind', async () => {
    vi.useFakeTimers();
    applyWhenIdle({ swap: () => {}, after: async () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    applyWhenIdle({ swap: () => {}, after: () => { throw new Error('sync'); } });
    applyWhenIdle({ swap: () => {}, after: async () => { throw new Error('async'); } });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(trackRun(async () => 'still works')).resolves.toBe('still works');
  });

  it('the second follow-up waits for the first (in order), and the first one stuck holds it only for the limit', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    applyWhenIdle({ swap: () => {}, after: () => new Promise<void>(() => {}) });
    applyWhenIdle({ swap: () => {}, after: () => { order.push('second'); } });
    await vi.advanceTimersByTimeAsync(SETTLE_LIMIT_MS - 1);
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(['second']);
  });
});

describe('model: runs and swaps interleaved at random', () => {
  it('the registry never changes while a run is going; a deferred swap is applied exactly once when the count falls to 0; the newest wins; a throwing run leaves no count', async () => {
    for (let seed = 1; seed <= 250; seed++) {
      resetRunTracker();
      const rnd = rng(seed);
      let registry = 0; // the version of the source the "registry" holds
      const applied: number[] = [];
      let counter = 0;
      const open: Array<{ gate: Gate; run: Promise<unknown>; nested: boolean }> = [];
      // the model
      let count = 0;
      let pending: number | null = null;
      let expected = 0;
      let lastRequested = 0;
      const check = (label: string): void => {
        expect(registry, `seed ${seed} ${label}: registry version`).toBe(expected);
        expect(activeRunCount(), `seed ${seed} ${label}: count`).toBe(count);
        expect(hasDeferredChange(), `seed ${seed} ${label}: deferred`).toBe(pending !== null);
      };
      for (let step = 0; step < 40; step++) {
        const roll = rnd();
        if (roll < 0.35) {
          const g = gate();
          const nested = rnd() < 0.3;
          const run = nested
            ? trackRun(async () => { await trackRun(() => g.promise); return 'n'; })
            : trackRun(() => g.promise);
          void run.catch(() => {});
          open.push({ gate: g, run, nested });
          count += nested ? 2 : 1;
          check(`begin${nested ? ' nested' : ''}`);
        } else if (roll < 0.65 && open.length > 0) {
          const index = Math.floor(rnd() * open.length);
          const [one] = open.splice(index, 1);
          const failing = rnd() < 0.3;
          if (failing) one.gate.fail(); else one.gate.open();
          await one.run.catch(() => {});
          await tick();
          count -= one.nested ? 2 : 1;
          if (count === 0 && pending !== null) { expected = pending; pending = null; }
          check(failing ? 'end (throws)' : 'end');
        } else {
          const version = ++counter;
          lastRequested = version;
          const status = applyWhenIdle({ swap: () => { registry = version; applied.push(version); } });
          if (count === 0) {
            expect(status, `seed ${seed}: idle swap is applied`).toBe('applied');
            expected = version;
            pending = null;
          } else {
            expect(status, `seed ${seed}: busy swap is deferred`).toBe('deferred');
            pending = version;
          }
          check('swap');
        }
      }
      for (const one of open.splice(0)) {
        one.gate.open();
        await one.run.catch(() => {});
        await tick();
        count -= one.nested ? 2 : 1;
        if (count === 0 && pending !== null) { expected = pending; pending = null; }
      }
      check('end of schedule');
      // every swap that ran, ran once and in the order requested; the newest requested one is in the registry (or nothing was requested)
      expect(new Set(applied).size, `seed ${seed}: applied twice`).toBe(applied.length);
      expect([...applied].sort((a, b) => a - b), `seed ${seed}: order`).toEqual(applied);
      if (lastRequested > 0) expect(registry, `seed ${seed}: the newest wins`).toBe(lastRequested);
      expect(activeRunCount()).toBe(0);
    }
  });
});
