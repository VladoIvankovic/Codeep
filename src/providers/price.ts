/**
 * Price and cost (SCHEMA 15). All prices are USD per 1,000,000 tokens. Pure.
 */
import type { ResolvedPrice } from './types';

export interface EffectiveRates {
  /** Which tier applied: the long-prompt tier needs prompt strictly greater than `over` (15.2). */
  tier: 'base' | 'long';
  inRate: number;
  outRate: number;
  readRate: number;
  writeRate: number;
  /** The base ratios (15.2); the cache-write note in reports prints the resolved ratio (15.4). */
  readRatio: number;
  writeRatio: number;
}

/** Cache read rate as a fraction of the input rate when nothing says otherwise (SCHEMA 15.2). */
export const DEFAULT_CACHE_READ_RATIO = 0.1;
/** Cache write rate as a fraction of the input rate when nothing says otherwise (SCHEMA 15.2). */
export const DEFAULT_CACHE_WRITE_RATIO = 1.25;

function tokens(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The base ratio of one cache direction (15.2): absolute rate divided by `in`
 * when the base sets it absolutely and `in` is above 0, else the ratio field,
 * else the default. `in = 0` never divides.
 */
function baseRatio(absolute: number | undefined, ratio: number | undefined, inRate: number, fallback: number): number {
  if (absolute !== undefined && inRate > 0) return absolute / inRate;
  if (ratio !== undefined) return ratio;
  return fallback;
}

/**
 * Effective rates for a request with `promptTokens` in total (cache reads and
 * writes included), SCHEMA 15.2. null when there is no price.
 */
export function effectiveRates(price: ResolvedPrice | undefined, promptTokens: number): EffectiveRates | null {
  if (!price) return null;
  const long = price.longPrompt;
  const useLong = long !== undefined && tokens(promptTokens) > long.over;
  const readRatio = baseRatio(price.cacheRead, price.cacheReadRatio, price.in, DEFAULT_CACHE_READ_RATIO);
  const writeRatio = baseRatio(price.cacheWrite, price.cacheWriteRatio, price.in, DEFAULT_CACHE_WRITE_RATIO);
  if (useLong && long) {
    return {
      tier: 'long',
      inRate: long.in,
      outRate: long.out,
      readRate: long.cacheRead ?? readRatio * long.in,
      writeRate: long.cacheWrite ?? writeRatio * long.in,
      readRatio,
      writeRatio,
    };
  }
  return {
    tier: 'base',
    inRate: price.in,
    outRate: price.out,
    readRate: price.cacheRead ?? readRatio * price.in,
    writeRate: price.cacheWrite ?? writeRatio * price.in,
    readRatio,
    writeRatio,
  };
}

export interface Usage {
  /** Total prompt tokens, cache reads and writes included. */
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/**
 * The cost formula (SCHEMA 15.3):
 * `uncached = max(0, prompt - write - read)`;
 * `cost = uncached*in + write*writeRate + read*readRate + completion*out`, per million.
 * null when there is no price.
 */
export function computeCost(price: ResolvedPrice | undefined, usage: Usage): number | null {
  const rates = effectiveRates(price, usage.promptTokens);
  if (!rates) return null;
  const prompt = tokens(usage.promptTokens);
  const write = tokens(usage.cacheWriteTokens);
  const read = tokens(usage.cacheReadTokens);
  const uncached = Math.max(0, prompt - write - read);
  return (
    (uncached / 1e6) * rates.inRate +
    (write / 1e6) * rates.writeRate +
    (read / 1e6) * rates.readRate +
    (tokens(usage.completionTokens) / 1e6) * rates.outRate
  );
}

export interface CostInput {
  price?: ResolvedPrice;
  usage: Usage;
  /** USD reported by the provider for this call (OpenRouter `usage.cost`; Responses `xai` ticks converted). */
  reportedUsd?: number | null;
  /** `flatFee` of the provider. */
  flatFee?: boolean;
}

export interface CostResult {
  /** Dollar amount, or null when there is nothing to show (tokens only). */
  usd: number | null;
  source: 'reported' | 'price' | 'none';
  /** False for a flat-fee provider: "included in plan"; totals exclude it, reports may still use `usd`. */
  shown: boolean;
}

/**
 * Priority (SCHEMA 15.4): a provider-reported USD amount is used as is, else
 * the resolved price, else no cost. `flatFee` only decides whether it is shown.
 */
export function costOfCall(input: CostInput): CostResult {
  const shown = input.flatFee !== true;
  const reported = input.reportedUsd;
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) {
    return { usd: reported, source: 'reported', shown };
  }
  const computed = computeCost(input.price, input.usage);
  if (computed !== null) return { usd: computed, source: 'price', shown };
  return { usd: null, source: 'none', shown };
}
