/**
 * What a session cost, what its cache saved, and the report of it (Codeep 4.0, phase 3, step 3.3b).
 *
 * The production path of price, cost and cache rates. It reads the usage records the session wrote
 * (src/utils/tokenTracker.ts keeps the store: `recordTokenUsage`, `getTokenRecords`, `runWithTokenScope`) and prices every
 * record from the RESOLVER: the price of the model under the PROVIDER the record names
 * (`resolveFor(provider, model).model.price`, SCHEMA 10 and 15), with `effectiveRates`, `computeCost` and `costOfCall` of
 * src/providers/price.ts. tokenTracker.ts still holds the 3.14.0 tables and the functions that read them
 * (getCostBreakdown, getCacheStats, getSessionStats, formatCostReport, getPricingTable, cacheReadRateFor,
 * cacheWriteRateFor): they are the independent oracle of the golden test until step 3.7 and nothing in production calls
 * them (src/providers/wiring/guard.ts). This file is written so that 3.7 only deletes the old ones: it imports from
 * tokenTracker only what stays (the store and the number formatters) and declares its own result types. (One thing outside
 * this file must change then: renderer/commands/helpers.ts still imports the TYPE `LongPromptPrice` from tokenTracker.)
 *
 * The output is the 3.14.0 output with the differences SCHEMA 21 names:
 *   - #1 price and cache rates are per PROVIDER: a record whose provider does not list the model (or is not a provider at
 *     all) has no price, so its cost is 0 and the report says "(no pricing data)" / "have no pricing entry"; 3.x priced it
 *     from one global table. #12: custom and ollama carry no table.
 *   - #9 the price is decided by the RAW id (`GLM-5.2` written differently has none), as in 3.x.
 *   - #15 an id that names a member of Object.prototype is an unknown id (3.x: a NaN cost, and a report that threw).
 *   - the pricing table of `/usage --detail` lists the prices of the ACTIVE provider's visible models (E4), not every row of
 *     every provider.
 *   - 15.4: a provider-reported amount counts when it is a finite number of at least 0 (3.x also took a negative one; no
 *     SCHEMA 21 number covers this yet, it is the SCHEMA ISSUE of the 3.3b review, R3b-1).
 *   - token counts are used as the pure functions of src/providers use them: a count that is not a finite positive number is
 *     0, in the cost AND in the cache savings (3.x used the raw value, so a string or a negative count from a custom endpoint
 *     was concatenated or subtracted; a real provider does not send those; 3.3b review, R3b-2).
 * Cost source order (SCHEMA 15.4): the amount the provider reported for the call, else the resolved price, else nothing.
 * Flat-fee rows keep their notional cost in the breakdown (it is sent to telemetry as before); exclusion happens in the
 * consumers and in the totals below.
 */
import { formatCacheReadRates, formatTokenCount, formatTokenThreshold, getTokenRecords } from './tokenTracker';
import { formatResourceImpactReport } from './resourceImpact';
import { costOfCall, effectiveRates } from '../providers/index';
import type { ResolvedPrice } from '../providers/index';
import { isFlatFee, providerFor, resolveFor } from '../config/providerRegistry';

export interface ProviderCostBreakdown {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** Prompt caching: tokens written to cache. 0 for providers that don't report writes. */
  cacheCreationTokens: number;
  /** Prompt caching: tokens read from cache. 0 for providers that don't report caching. */
  cacheReadTokens: number;
  estimatedCost: number;
  /**
   * How many of these requests were priced at the model's long-prompt rate. Set only when it is more than none, so a model
   * without a tier reports exactly what it did before. Requests whose cost the provider reported are not counted.
   */
  longPromptRequests?: number;
}

export interface CacheStats {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  /** Sum of the savings of the pay-per-use records only. */
  estimatedSavingsUsd: number;
  /** True when some cached tokens came from a flat-fee plan, whose "savings" are not a dollar amount at all. */
  hasFlatFeeCacheUsage: boolean;
  /** True when EVERY cached token came from a flat-fee plan: there is no metered spend to have saved against. */
  isEntirelyFlatFeeCache: boolean;
  /** The read ratio of each metered record that read from cache and has a price, so a report states the rate that applied. */
  cacheReadRates: number[];
  /** Likewise for writes. */
  cacheWriteRates: number[];
}

export interface SessionTokenStats {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  requestCount: number;
  estimatedCost: number;
  /** `estimatedCost` minus every flat-fee entry: the only figure that may be shown as a dollar total. */
  billableCost: number;
  /** True when at least one entry came from a flat-fee provider, so callers can say "included in plan". */
  hasFlatFeeUsage: boolean;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
}

/** One row of the pricing table of `/usage --detail` (the shape the report formatter takes). */
export interface PricingTableRow {
  model: string;
  inputPer1M: number;
  outputPer1M: number;
  /** The higher rates for a prompt over a threshold. Absent on the models billed at one rate. */
  longPrompt?: { overTokens: number; inputPer1M: number; outputPer1M: number };
}

/** The price of the model under the provider the record names; undefined when there is none (unknown provider or model). */
function priceOf(provider: string, model: string): ResolvedPrice | undefined {
  return resolveFor(provider, model).model.price;
}

/** A token count as the cost counts it (src/providers/price.ts): a finite number above 0, else 0. */
function positiveCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** A per-1M rate to at least cents, and to more where it has them: 0.5 -> "0.50", 0.125 -> "0.125". */
function formatRate(rate: number): string {
  const decimals = (String(rate).split('.')[1] ?? '').length;
  return rate.toFixed(Math.max(2, decimals));
}

/**
 * Cost breakdown grouped by provider and model, priced per record.
 *
 * `startIndex` prices only the records appended since a marker (see getRecordCount): the delta of one run goes to cloud
 * telemetry without wiping the session totals the status bar and `/usage` read. Defaults to the whole current scope.
 * A prompt over the model's long-prompt threshold pays that tier's rates for every token of THIS request: decided per
 * record, never on the sum of a session.
 */
export function getCostBreakdown(startIndex = 0): ProviderCostBreakdown[] {
  const grouped = new Map<string, ProviderCostBreakdown>();
  for (const record of getTokenRecords(startIndex)) {
    const key = `${record.provider}/${record.model}`;
    const existing = grouped.get(key) ?? {
      provider: record.provider, model: record.model, promptTokens: 0, completionTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, estimatedCost: 0,
    };
    existing.promptTokens += record.promptTokens;
    existing.completionTokens += record.completionTokens;
    existing.cacheCreationTokens += record.cacheCreationTokens ?? 0;
    existing.cacheReadTokens += record.cacheReadTokens ?? 0;

    const price = priceOf(record.provider, record.model);
    const cost = costOfCall({
      price,
      usage: {
        promptTokens: record.promptTokens,
        completionTokens: record.completionTokens,
        cacheReadTokens: record.cacheReadTokens,
        cacheWriteTokens: record.cacheCreationTokens,
      },
      reportedUsd: record.actualCostUsd,
    });
    if (cost.usd !== null) existing.estimatedCost += cost.usd;
    if (cost.source === 'price' && effectiveRates(price, record.promptTokens)?.tier === 'long') {
      existing.longPromptRequests = (existing.longPromptRequests ?? 0) + 1;
    }
    grouped.set(key, existing);
  }
  return Array.from(grouped.values());
}

/**
 * Prompt-caching stats for the current session: the token totals plus an estimate of what the input billing would have
 * been without caching, so a report can say "you saved $X".
 */
export function getCacheStats(): CacheStats {
  let cacheCreate = 0;
  let cacheRead = 0;
  let savings = 0;
  let flatFeeCached = 0;
  let meteredCached = 0;
  const readRates: number[] = [];
  const writeRates: number[] = [];
  for (const record of getTokenRecords()) {
    const cached = (record.cacheCreationTokens ?? 0) + (record.cacheReadTokens ?? 0);
    cacheCreate += record.cacheCreationTokens ?? 0;
    cacheRead += record.cacheReadTokens ?? 0;
    // A plan bills a flat fee, so caching saves latency but not money: count the tokens (measured), skip the arithmetic.
    if (isFlatFee(record.provider)) {
      flatFeeCached += cached;
      continue;
    }
    meteredCached += cached;
    // Savings = what the cache-read tokens would have cost at the full input rate, minus what they cost at the model's own
    // read ratio, less what cache creation costs above a plain input token. All on the tier this request paid.
    const rates = effectiveRates(priceOf(record.provider, record.model), record.promptTokens);
    if (rates) {
      // the same rule as the cost (src/providers/price.ts): a count that is not a finite positive number is 0
      const readTokens = positiveCount(record.cacheReadTokens);
      const writeTokens = positiveCount(record.cacheCreationTokens);
      if (readTokens > 0) readRates.push(rates.readRatio);
      if (writeTokens > 0) writeRates.push(rates.writeRatio);
      const cReadSaved = (readTokens / 1_000_000) * rates.inRate * (1 - rates.readRatio);
      const cCreateCost = (writeTokens / 1_000_000) * rates.inRate * (rates.writeRatio - 1);
      savings += cReadSaved - cCreateCost;
    }
  }
  return {
    cacheCreationTokens: cacheCreate,
    cacheReadTokens: cacheRead,
    estimatedSavingsUsd: Math.max(0, savings),
    hasFlatFeeCacheUsage: flatFeeCached > 0,
    isEntirelyFlatFeeCache: flatFeeCached > 0 && meteredCached === 0,
    cacheReadRates: readRates,
    cacheWriteRates: writeRates,
  };
}

/** Session totals: tokens from the records, cost from the per-provider breakdown above. */
export function getSessionStats(): SessionTokenStats {
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalCacheReadTokens = 0;
  const records = getTokenRecords();
  for (const record of records) {
    totalPromptTokens += record.promptTokens;
    totalCompletionTokens += record.completionTokens;
    totalTokens += record.totalTokens;
    totalCacheCreationTokens += record.cacheCreationTokens ?? 0;
    totalCacheReadTokens += record.cacheReadTokens ?? 0;
  }
  const breakdown = getCostBreakdown();
  const estimatedCost = breakdown.reduce((s, b) => s + b.estimatedCost, 0);
  const billableCost = breakdown.filter((b) => !isFlatFee(b.provider)).reduce((s, b) => s + b.estimatedCost, 0);
  const hasFlatFeeUsage = breakdown.some((b) => isFlatFee(b.provider));
  return {
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    requestCount: records.length,
    estimatedCost,
    billableCost,
    hasFlatFeeUsage,
    totalCacheCreationTokens,
    totalCacheReadTokens,
  };
}

/**
 * The prices of the provider's models for the table of `/usage --detail` (E4): the VISIBLE entries of its model list
 * (not hidden, not replaced), in the order of the list, each with the price the resolver gives its id. A model without a
 * price has no row; a provider without a price at all (openrouter keeps its prices on hidden entries, custom and ollama
 * have none, an unknown id has no list) gives an empty table. 3.x listed every row of every provider's table.
 */
export function getPricingTable(providerId: string): PricingTableRow[] {
  const provider = providerFor(providerId);
  if (!provider) return [];
  const rows: PricingTableRow[] = [];
  for (const entry of provider.models.list) {
    if (entry.hidden === true || typeof entry.replacedBy === 'string') continue;
    const price = priceOf(providerId, entry.id);
    if (!price) continue;
    rows.push({
      model: entry.id,
      inputPer1M: price.in,
      outputPer1M: price.out,
      ...(price.longPrompt ? { longPrompt: { overTokens: price.longPrompt.over, inputPer1M: price.longPrompt.in, outputPer1M: price.longPrompt.out } } : {}),
    });
  }
  return rows;
}

/** The session cost report as a Markdown block (`/usage`). "No usage yet" when the session has made no API call. */
export function formatCostReport(): string {
  const stats = getSessionStats();
  if (stats.requestCount === 0) {
    return '_No API requests in this session yet._';
  }

  const breakdown = getCostBreakdown();
  // Flat-fee providers (subscriptions / free tiers) bill nothing per token, so their notional cost is never shown and never
  // folded into the total. A session can mix them with pay-per-use models, so decide per entry.
  const planEntries = breakdown.filter((b) => isFlatFee(b.provider));
  const costLine = planEntries.length === breakdown.length
    ? '**Estimated cost:** included in plan'
    : `**Estimated cost:** $${stats.billableCost.toFixed(4)}${planEntries.length > 0 ? ' + usage included in plan' : ''}`;
  const lines: string[] = [
    '## Session Cost',
    '',
    `**Requests:** ${stats.requestCount}  ·  **Input:** ${formatTokenCount(stats.totalPromptTokens)}  ·  **Output:** ${formatTokenCount(stats.totalCompletionTokens)}  ·  **Total:** ${formatTokenCount(stats.totalTokens)}`,
    costLine,
    '',
  ];

  if (breakdown.length > 1 || (breakdown.length === 1 && (breakdown[0].estimatedCost > 0 || planEntries.length > 0))) {
    lines.push('| Provider / Model | Input | Output | Cost |');
    lines.push('|---|---:|---:|---:|');
    for (const b of breakdown) {
      const cost = isFlatFee(b.provider) ? 'included in plan' : `$${b.estimatedCost.toFixed(4)}`;
      lines.push(`| \`${b.provider}\` / \`${b.model}\` | ${formatTokenCount(b.promptTokens)} | ${formatTokenCount(b.completionTokens)} | ${cost} |`);
    }
  }

  // A request over a model's long-prompt threshold pays the higher rate for every token of it (Claude Haiku 5.5, past 100K
  // prompt tokens: five times the listed price). Without a word, that row would look like a mistake.
  for (const b of breakdown) {
    const tier = priceOf(b.provider, b.model)?.longPrompt;
    const n = b.longPromptRequests ?? 0;
    if (!tier || n === 0 || isFlatFee(b.provider)) continue;
    lines.push('', `_Note: ${n} request${n === 1 ? '' : 's'} on \`${b.model}\` had a prompt over ${formatTokenThreshold(tier.over)} tokens, so ${n === 1 ? 'it was' : 'they were'} priced at that model's long-prompt rate for every token — $${formatRate(tier.in)} in / $${formatRate(tier.out)} out per 1M._`);
  }

  // Prompt caching summary: only shown if at least one cached call landed.
  const cache = getCacheStats();
  if (cache.cacheReadTokens > 0 || cache.cacheCreationTokens > 0) {
    lines.push('', '### Prompt caching');
    // The billing multipliers only describe a metered account. On a plan nothing is billed per token, so quoting a rate
    // there would be as invented as the per-model prices this report already refuses to show.
    const readNote = cache.isEntirelyFlatFeeCache ? '' : formatCacheReadRates(cache.cacheReadRates);
    // The same wording fits writes: a rate against the input price.
    const writeNote = cache.isEntirelyFlatFeeCache ? '' : formatCacheReadRates(cache.cacheWriteRates);
    lines.push(`**Cache reads:** ${formatTokenCount(cache.cacheReadTokens)} tokens${readNote}`);
    if (cache.cacheCreationTokens > 0) {
      lines.push(`**Cache writes:** ${formatTokenCount(cache.cacheCreationTokens)} tokens${writeNote}`);
    }
    if (cache.isEntirelyFlatFeeCache) {
      lines.push('**Savings:** caching saves latency, not money — this session is on a plan');
    } else if (cache.estimatedSavingsUsd > 0) {
      // Name the partial coverage rather than letting one figure look total.
      const scope = cache.hasFlatFeeCacheUsage ? ' (pay-per-use models only)' : '';
      lines.push(`**Estimated savings vs no caching:** $${cache.estimatedSavingsUsd.toFixed(4)}${scope}`);
    }
  }

  lines.push('', ...formatResourceImpactReport(stats.totalTokens));

  // Models with no price don't contribute to cost: flag it so users aren't surprised the total looks low.
  const untracked = breakdown.filter((b) => b.estimatedCost === 0 && (b.promptTokens + b.completionTokens) > 0 && !isFlatFee(b.provider));
  if (untracked.length > 0) {
    lines.push('', `_Note: ${untracked.length} model${untracked.length === 1 ? '' : 's'} (${untracked.map((u) => `\`${u.model}\``).join(', ')}) have no pricing entry — token counts are tracked but not priced._`);
  }

  return lines.join('\n');
}
