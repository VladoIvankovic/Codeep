/**
 * Token and cost tracking for API usage
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { isFlatFee as isFlatFeeProvider } from '../config/providerRegistry';
import { formatResourceImpactReport } from './resourceImpact';
import { recordUsageInLedger } from './usageLedger';

// Step 3.3b: the record store below (recordTokenUsage, getTokenRecords, getRecordCount, runWithTokenScope) and the formatters
// are shared. The tables and the functions that read them (getModelContextWindow, getPricingTable, cacheReadRateFor,
// cacheWriteRateFor, getCostBreakdown, getCacheStats, getSessionStats' cost fields, formatCostReport) are the independent
// oracle of the golden test until step 3.7 and are NOT called by production code: price, cost, cache and the report come from
// src/utils/costReport.ts, the context window from src/config/providerRegistry.ts (src/providers/wiring/guard.ts enforces it).

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Prompt caching: tokens written to the cache on this call — Anthropic's
   *  cache_creation_input_tokens, or OpenAI-protocol
   *  prompt_tokens_details.cache_write_tokens (GPT-5.6+, Kimi K3). Billed at
   *  cacheWriteRateFor(). Undefined when the provider reports none. */
  cacheCreationTokens?: number;
  /** Anthropic prompt caching: tokens read from cache on this call
   *  (billed at ~0.1× input rate — the big savings live here). */
  cacheReadTokens?: number;
  /** Reasoning tokens the provider reports for this call (Responses API
   *  `output_tokens_details.reasoning_tokens`). Informational: OpenAI already
   *  counts them inside completionTokens, which is what gets billed. */
  reasoningTokens?: number;
}

export interface SessionTokenStats {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  requestCount: number;
  estimatedCost: number;
  /** `estimatedCost` minus every flat-fee entry — the only figure we may show
   *  as a dollar total, since flat-fee tokens carry no per-token charge. */
  billableCost: number;
  /** True when at least one entry came from a flat-fee provider, so callers can
   *  say "included in plan" instead of silently dropping that usage. */
  hasFlatFeeUsage: boolean;
  /** Anthropic prompt caching: total tokens written to cache this session. */
  totalCacheCreationTokens: number;
  /** Anthropic prompt caching: total tokens read from cache this session. */
  totalCacheReadTokens: number;
}

// Per-message tracking
interface TokenRecord {
  timestamp: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Anthropic prompt caching breakdown — see TokenUsage. */
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** See TokenUsage.reasoningTokens — already inside completionTokens. */
  reasoningTokens?: number;
  model: string;
  provider: string;
  /** Authoritative per-call USD from the provider (OpenRouter), if available. */
  actualCostUsd?: number;
}

// Context window sizes per model (in tokens). Primarily mirrors providers.ts;
// retired aliases remain only where restored historical sessions still need a
// meaningful context/cost display.
const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  // Z.AI / ZhipuAI
  'glm-5.3':            1_000_000,
  'glm-5.3-flash':      1_000_000,
  'glm-5.3-flashx':     1_000_000,
  'glm-5.2':            1_000_000,
  'glm-5.1':              200_000,
  'glm-5-turbo':          202_752,
  // OpenAI — every 5.6 and GPT-6 page gives a 1,050,000 window with a
  // "Maximum input tokens: 922,000"; this sizes the context meter only, and
  // compaction is character-based, so the window figure is what belongs here.
  // GPT-6.1 Sol too ("1,050,000 context window", models/gpt-6.1-sol); its own
  // row, since `gpt-6-1-sol` is not a `gpt-6-sol` id.
  'gpt-6.1-sol':          1_050_000,
  'gpt-6-sol':            1_050_000,
  'gpt-6-luna':           1_050_000,
  'gpt-6-astra':          1_050_000,
  'gpt-5.6-sol':          1_050_000,
  'gpt-5.6-terra':        1_050_000,
  'gpt-5.6-luna':         1_050_000,
  'gpt-5.5':              1_200_000,
  'gpt-5.4':              1_050_000,
  'gpt-5.4-mini':         400_000,
  // Anthropic
  'claude-fable-5-1':             1_000_000,
  'claude-fable-5':               1_000_000,
  'claude-opus-5-5':              1_000_000,
  'claude-opus-5':                1_000_000,
  'claude-sonnet-4-6':            1_000_000,
  'claude-sonnet-5-5':            1_000_000,
  'claude-sonnet-5':              1_000_000,
  // 1M context and 128K output (Haiku 5.5 overview); Haiku 4.5 has 200K. The
  // window is not tiered: only the price is, by prompt length (below).
  'claude-haiku-5-5':             1_000_000,
  'claude-haiku-4-5-20251001':    200_000,
  // DeepSeek
  'deepseek-flash':       1_000_000,
  'deepseek-v4-pro':      1_000_000,
  'deepseek-v4-flash':    1_000_000,
  // Google
  // Gemini 4 Argon: "Input, thinking, and output share one window of 1,048,576
  // tokens" (What's new in Gemini 4 Argon).
  'gemini-4-argon':                1_048_576,
  'gemini-3.1-pro-preview':        1_048_576,
  'gemini-3.8-flash':              1_048_576,
  // 3.7 Flash and 3.5 Flash left the picker on 2026-10-08 (deprecated; Google
  // routes them to 3.8 and 3.6 Flash); the rows stay for old session exports.
  'gemini-3.7-flash':              1_048_576,
  'gemini-3.6-flash':              1_048_576,
  'gemini-3.5-flash':              1_048_576,
  'gemini-3.5-flash-lite':         1_048_576,
  'gemini-3-flash-preview':        1_048_576,
  // MiniMax — "Supported Models" (platform.minimax.io/docs/guides/text-generation),
  // read 2026-10-20: 1,000,000 for both.
  'MiniMax-M3.1-Flash':   1_000_000,
  'MiniMax-M3':           1_000_000,
  // Kimi (Moonshot) — 1M on K3, 256K across K2.x
  'kimi-k3':                   1_048_576,
  'kimi-k2.7-code':            262_144,
  'kimi-k2.7-code-highspeed':  262_144,
  'kimi-k2.6':                 262_144,
  // K2.8 Preview since 2026-09-11: 1,048,576 on every Kimi Code tier.
  'kimi-for-coding':           1_048_576,
  'kimi-for-coding-highspeed': 262_144,
  // 1,048,576 on Pro/Allegretto and above, 262,144 on Plus/Moderato. Codeep
  // cannot see the plan, so this carries the plan-independent window of the id;
  // a Plus user past 256K gets Kimi's 401 (3.x's ACP server worded that as a
  // plan limit rather than a missing key; the terminal does not).
  'k3':                        1_048_576,
  'k3-256k':                   262_144,
  // Grok (xAI)
  'grok-4.7':                  500_000,
  'grok-4.6':                  500_000,
  'grok-4.5':                  500_000,
  'grok-build-0.1':            256_000,
  'grok-4.3':                  1_000_000,
  'grok-code-fast-1':          256_000,
  'grok-4-fast-reasoning':     2_000_000,
  // Qwen (Alibaba) — current hosted generation
  'qwen3.8-max':               1_000_000,
  'qwen3.8-flash':               1_000_000,
  'qwen3.7-max':               1_000_000,
  // Retired on the Token Plan (routed to qwen3.8-max); kept for old sessions.
  'qwen3.8-max-preview':       1_000_000,
  'qwen3.7-plus':              1_000_000,
  'qwen3.6-plus':              1_000_000,
  'qwen3.5-plus':              1_000_000,
  'qwen3.6-flash':             1_000_000,
  // ModelScope fallback default: 262,144 native, per its model card.
  'Qwen/Qwen3.5-397B-A17B':    262_144,
  // The previous ModelScope fallback, no longer served there.
  'Qwen/Qwen3-Coder-480B-A35B-Instruct': 262_144,
  // OpenRouter ids reach the rows above through the canonical-id fallback in
  // getModelContextWindow (`anthropic/claude-sonnet-5.5` → `claude-sonnet-5-5`).
  // An exact row is needed only where OpenRouter serves less than the vendor:
  // an overstated window holds the 80% warning back past the real limit.
  // OpenRouter /api/v1/models `context_length`, read 2026-09-29.
  'openai/gpt-5.5':            1_050_000,
  // OpenRouter's dated or renamed ids that no vendor row reaches through the
  // canonical id, so they fell to the 128K default. Same source, read 2026-12-11.
  'deepseek/deepseek-v4.1-flash':  1_048_576,
  'deepseek/deepseek-v4-pro-0813': 1_048_576,
  'qwen/qwen3.8-max-0902':         1_000_000,
};

const DEFAULT_CONTEXT_WINDOW = 128_000;

/**
 * The rule of `canonicalModelId` in config/providers.ts — lowercase, drop any
 * `vendor/` prefix, dots to dashes — inlined because tests mock
 * config/providers wholesale while agent.ts sizes every run through here (a
 * test pins the two together).
 */
export function canonicalContextKey(model: string): string {
  let id = model.toLowerCase();
  const slash = id.lastIndexOf('/');
  if (slash !== -1) id = id.slice(slash + 1);
  return id.replace(/\./g, '-');
}

// First row wins where two keys share a canonical id, so a later exact-only
// row (the OpenRouter one above) never changes what its twin resolves to.
const CONTEXT_WINDOW_BY_CANONICAL_ID = new Map<string, number>();
for (const [id, window] of Object.entries(MODEL_CONTEXT_WINDOWS)) {
  const key = canonicalContextKey(id);
  if (!CONTEXT_WINDOW_BY_CANONICAL_ID.has(key)) CONTEXT_WINDOW_BY_CANONICAL_ID.set(key, window);
}

/**
 * Get context window size for a model (falls back to 128k if unknown).
 *
 * The exact id first, then its canonical id against the canonical table keys:
 * OpenRouter sends `anthropic/claude-opus-5.5`, `z-ai/glm-5.3`, and an exact
 * lookup alone sized every one of them at the 128K default — "Context at 80%"
 * warnings at ~100K on a 1M model. Dated snapshots (`…-0813`) are not
 * matched to their base row; they keep the default.
 */
export function getModelContextWindow(model: string): number {
  return MODEL_CONTEXT_WINDOWS[model]
    ?? CONTEXT_WINDOW_BY_CANONICAL_ID.get(canonicalContextKey(model))
    ?? DEFAULT_CONTEXT_WINDOW;
}

/**
 * A higher price for a request whose prompt is longer than `overTokens`.
 *
 * The whole request pays it — input, cache reads and writes, and output — not
 * only the tokens past the line, and "prompt" is everything sent in, cache
 * reads and writes included ("a request over the threshold pays the higher
 * prices even when part of its prompt is a cache hit", Anthropic pricing). A
 * prompt of exactly `overTokens` is still the lower tier ("up to 100,000
 * tokens"). Cache reads and writes keep their usual multiples of whichever
 * input rate applies.
 */
export interface LongPromptPrice {
  overTokens: number;
  inputPer1M: number;
  outputPer1M: number;
}

export interface ModelPrice {
  inputPer1M: number;
  outputPer1M: number;
  /** Absent for the models billed at one rate whatever the prompt length. */
  longPrompt?: LongPromptPrice;
}

// Pricing table — USD per 1M tokens. Same rule as MODEL_CONTEXT_WINDOWS:
// Primarily mirrors `providers.ts`. A few retired aliases remain so restored
// historical sessions still show the rate that applied when they were created.
const MODEL_PRICING: Record<string, ModelPrice> = {
  // Z.AI / ZhipuAI
  // Coding Plan is flat-fee; these official rates apply to pay-per-use.
  // GLM-5.3 reached the standalone API on 2026-08-19 and is listed at the same
  // rate as GLM-5.2 (docs.z.ai/guides/overview/pricing). Verified there, not
  // inferred from the match — the two being equal today is a coincidence of the
  // price list, not a rule.
  'glm-5.3':           { inputPer1M: 1.40,  outputPer1M: 4.40 },
  // Flash lists at $0.15/$0.50. It launched with a promotion that the
  // international page no longer shows; the list price is what belongs here
  // either way, since a promotional rate understates every session the day it
  // ends.
  'glm-5.3-flash':     { inputPer1M: 0.15,  outputPer1M: 0.50 },
  'glm-5.3-flashx':    { inputPer1M: 0.37,  outputPer1M: 1.25 },
  'glm-5.2':           { inputPer1M: 1.40,  outputPer1M: 4.40 },
  'glm-5.1':           { inputPer1M: 1.40,  outputPer1M: 4.40 },
  // Turbo's last international list price (2026-07-31); it has since left that
  // list. China still sells it at CNY 5/22 below 32K input, which this
  // over-estimates.
  'glm-5-turbo':       { inputPer1M: 1.20,  outputPer1M: 4.00 },
  // OpenAI
  // GPT-6.1 Sol, released 2026-09-30 and the OpenAI default: $2/$10 like GPT-6
  // Sol, but its cached input is $0.10 — "5% of the uncached input token
  // rate" (models/gpt-6.1-sol) — so it has a row in MODEL_CACHE_READ_RATE.
  // Its cache writes are the 1.25x default ($2.50).
  'gpt-6.1-sol':   { inputPer1M: 2.00,  outputPer1M: 10.00 },
  // GPT-6 Sol and Luna, released 2026-09-22. Cached reads are 0.1x input and
  // cache writes 1.25x — the defaults below — so no rate rows are needed.
  // Above 272K input a request bills $4/$15 (Sol and 6.1 Sol) or $0.20/$0.75
  // (Luna) — 2x input and cache, 1.5x output, on every GPT-6 model; like
  // every row here, these hold the standard short-context tier.
  'gpt-6-sol':     { inputPer1M: 2.00,  outputPer1M: 10.00 },
  'gpt-6-luna':    { inputPer1M: 0.10,  outputPer1M: 0.50 },
  // Offered again since agent turns moved to the Responses API (2026-09-26).
  // 2.5x 5.6 Sol at its promotional rate. Above 272K input: $20/$75.
  'gpt-6-astra':   { inputPer1M: 10.00, outputPer1M: 50.00 },
  // Promotional rate "available at least through 2026-11-21" per OpenAI's
  // pricing page. Carried because it is what users are billed now, and no end
  // date is written ahead of time — the Sonnet 5 lesson. Long-context requests
  // bill 8/30; like every row here this holds the standard short-context tier.
  'gpt-5.6-sol':   { inputPer1M: 4.00,  outputPer1M: 20.00 },
  'gpt-5.6-terra': { inputPer1M: 2.00,  outputPer1M: 12.00 },
  'gpt-5.6-luna':  { inputPer1M: 0.20,  outputPer1M: 1.20 },
  'gpt-5.5':      { inputPer1M: 5.00,  outputPer1M: 30.00 },
  'gpt-5.4':      { inputPer1M: 2.50,  outputPer1M: 15.00 },
  'gpt-5.4-mini': { inputPer1M: 0.75,  outputPer1M: 4.50 },
  // Anthropic
  'claude-fable-5-1':             { inputPer1M: 10.00, outputPer1M: 50.00 },
  'claude-fable-5':               { inputPer1M: 10.00, outputPer1M: 50.00 },
  // No long-context tier: 4.6+ models bill the full 1M at these rates.
  'claude-opus-5-5':              { inputPer1M: 4.00,  outputPer1M: 20.00 },
  'claude-opus-5':                { inputPer1M: 5.00,  outputPer1M: 25.00 },
  'claude-sonnet-4-6':            { inputPer1M: 3.00,  outputPer1M: 15.00 },
  // "Claude Sonnet 5.5 has the same prices as Claude Sonnet 5, including prompt
  // caching" (What's new). Its cache read is $0.20 against $2 input and its
  // 5-minute write $2.50 — the 0.1× and 1.25× defaults, so unlike Opus 5.5
  // (the same $0.20, but against $4) it needs no row in the rate tables below.
  // The $4 one-hour write never applies: Codeep sends no cache `ttl`.
  'claude-sonnet-5-5':            { inputPer1M: 2.00,  outputPer1M: 10.00 },
  'claude-sonnet-5':              { inputPer1M: 2.00,  outputPer1M: 10.00 },
  // Claude Haiku 5.5 (released 2026-10-07) is the one Claude model here priced
  // by prompt length: $0.10/$0.50 for a prompt up to 100,000 tokens, $0.50/$2.50 for one
  // over it (platform.claude.com pricing, read 2026-10-09). "Claude 4.6 and later
  // models (except Claude Haiku 5.5)" bill the full 1M at one rate. Cache reads
  // are 0.1× and 5-minute writes 1.25× of the tier's input rate — $0.01/$0.125
  // and $0.05/$0.625 — the defaults, so it needs no row in the rate tables. The
  // 1-hour write (2×) never applies: Codeep sends no cache `ttl`.
  'claude-haiku-5-5': {
    inputPer1M: 0.10, outputPer1M: 0.50,
    longPrompt: { overTokens: 100_000, inputPer1M: 0.50, outputPer1M: 2.50 },
  },
  'claude-haiku-4-5-20251001':    { inputPer1M: 1.00,  outputPer1M: 5.00 },
  // DeepSeek (cache-miss input pricing)
  // DeepSeek moved to peak / off-peak billing on 2026-08-16, with off-peak at
  // half these rates. This table holds one rate per model and has no notion of
  // wall-clock time, so it keeps the PEAK figures: an over-estimate is the
  // honest direction for a cost estimate, and rule 5 of the catalogue policy
  // allows a clearly-labelled conservative approximation but never an invented
  // number. Cache-miss input; cache hits are ~1/50th and not modelled here.
  // DeepSeek bills peak / off-peak (off-peak is half), and this table holds one
  // rate, so it carries PEAK — an over-estimate by design. The previous rows
  // (0.435/0.87 and 0.14/0.28) were two to four and a half times below today's
  // peak and so under-reported, which is the one direction this table must not
  // err in. Cache hits are read (DeepSeek reports them both nested as
  // `prompt_tokens_details.cached_tokens` and top-level as
  // `prompt_cache_hit_tokens`) and billed at DeepSeek's own hit rate — see
  // CACHE_READ_RATE below.
  'deepseek-flash':    { inputPer1M: 0.30, outputPer1M: 1.20 },
  // Retired V4 Flash is served by V4.1 Flash and billed at its price.
  'deepseek-v4-flash': { inputPer1M: 0.30, outputPer1M: 1.20 },
  // Pro's own peak rate. DeepSeek cancelled its routing to Flash, so this is a
  // live, separately billed model again (off-peak halves it).
  'deepseek-v4-pro':   { inputPer1M: 1.32, outputPer1M: 3.96 },
  // Google
  // Gemini 3.6/3.7/3.8 Flash carry PROMOTIONAL rates that run through 2026-12-31
  // and are scheduled to step up to 1.50/7.50 on 2027-01-01 — revisit all three
  // rows on that date. Deliberately NOT written ahead of time: Anthropic
  // cancelled exactly such a scheduled rise for Sonnet 5, and the pre-entered
  // figure over-reported every run by 50% until someone noticed by hand.
  // Gemini 4 Argon is an INTRODUCTORY $2.00/$10.00 (cached input $0.10) through
  // 2026-11-30, scheduled to double to $4.00/$20.00 (cached $0.20) on
  // 2026-12-01 (pricing page, read 2026-10-14). The row carries what is billed
  // now, and the step is deliberately NOT written ahead of time — the Sonnet 5
  // lesson above. Revisit on 2026-12-01, not before; docs/MODEL_MAINTENANCE.md
  // "Known pricing quirks". One rate whatever the prompt length (no long-prompt
  // tier on the Standard rows), and the output price includes thinking tokens.
  // Its cache read is $0.10 against $2.00 — 0.05x, not the 0.1 default — see
  // MODEL_CACHE_READ_RATE; the ratio survives the step.
  'gemini-4-argon':                { inputPer1M: 2.00, outputPer1M: 10.00 },
  'gemini-3.1-pro-preview':        { inputPer1M: 2.00, outputPer1M: 12.00 },
  'gemini-3.8-flash':              { inputPer1M: 0.75, outputPer1M: 3.75 },
  'gemini-3.7-flash':              { inputPer1M: 0.75, outputPer1M: 3.75 },
  'gemini-3.6-flash':              { inputPer1M: 0.75, outputPer1M: 3.75 },
  'gemini-3.5-flash':              { inputPer1M: 1.50, outputPer1M: 9.00 },
  'gemini-3.5-flash-lite':         { inputPer1M: 0.30, outputPer1M: 2.50 },
  'gemini-3-flash-preview':        { inputPer1M: 0.50, outputPer1M: 3.00 },
  // MiniMax
  // "Permanent 50% off" list price for prompts up to 512K tokens; above that,
  // 0.60/2.40. The old 0.60/2.40 row was the long-context tier and doubled the
  // estimate for virtually every real request.
  'MiniMax-M3':             { inputPer1M: 0.30,  outputPer1M: 1.20 },
  // M3.1 Flash: $0.15 / $0.60, cache read $0.015 (pricing-paygo, read
  // 2026-10-20) — a single tier, with no long-prompt step like M3's. That is
  // the Standard rate; Priority (`service_tier: priority`, 1.5x) is something
  // Codeep never asks for. MiniMax retired `MiniMax-M3.1-Flash-Preview` and
  // serves that name with this model (M Plan overview); Codeep never offered
  // the Preview id, so it has no row.
  'MiniMax-M3.1-Flash':     { inputPer1M: 0.15,  outputPer1M: 0.60 },
  // Kimi (Moonshot) — pay-per-use cache-miss rates. `kimi-for-coding` is the
  // subscription alias: flat-fee, so this figure is never shown as a cost. It
  // is now K2.8 Preview, which has no pay-per-use price at all; the row keeps
  // the K2.7 Code rate it was given so old exports read the same.
  'kimi-k3':                   { inputPer1M: 3.00, outputPer1M: 15.00 },
  'kimi-k2.7-code':            { inputPer1M: 0.95, outputPer1M: 4.00 },
  // Highspeed is the same model served faster, at exactly double the rate
  // across every token category (platform.kimi.ai/docs/pricing/chat).
  'kimi-k2.7-code-highspeed':  { inputPer1M: 1.90, outputPer1M: 8.00 },
  'kimi-k2.6':                 { inputPer1M: 0.95, outputPer1M: 4.00 },
  'kimi-for-coding':           { inputPer1M: 0.95, outputPer1M: 4.00 },
  'kimi-for-coding-highspeed': { inputPer1M: 0.95, outputPer1M: 4.00 },
  'k3':                        { inputPer1M: 3.00, outputPer1M: 15.00 },
  'k3-256k':                   { inputPer1M: 3.00, outputPer1M: 15.00 },
  // Grok (xAI) — base-tier rates. EVERY Grok text model (4.7, 4.6, 4.5,
  // build-0.1, 4.3) doubles once a prompt reaches 200K tokens, and then bills
  // all tokens in that request at the higher rate, not just those past 200K
  // (docs.x.ai pricing). This table stores one rate per model, so it shows the
  // base tier and under-states those long requests.
  'grok-4.7':                  { inputPer1M: 2.00, outputPer1M: 6.00 },
  'grok-4.6':                  { inputPer1M: 2.00, outputPer1M: 6.00 },
  'grok-4.5':                  { inputPer1M: 2.00, outputPer1M: 6.00 },
  'grok-build-0.1':            { inputPer1M: 1.00, outputPer1M: 2.00 },
  'grok-4.3':                  { inputPer1M: 1.25, outputPer1M: 2.50 },
  'grok-code-fast-1':          { inputPer1M: 0.20, outputPer1M: 1.50 },
  'grok-4-fast-reasoning':     { inputPer1M: 0.20, outputPer1M: 0.50 },
  // Qwen (Alibaba) — list prices for the first context tier. Coding Plan
  // variants are flat-fee; these rates describe pay-per-use calls.
  // `qwen3.8-max-preview` was Token-Plan-only with no published per-token
  // price; it is retired there now and stays unpriced.
  'qwen3.8-max':               { inputPer1M: 2.00, outputPer1M: 6.00 },
  'qwen3.8-flash':             { inputPer1M: 0.15, outputPer1M: 0.47 },
  'qwen3.7-max':               { inputPer1M: 2.50, outputPer1M: 7.50 },
  'qwen3.7-plus':              { inputPer1M: 0.40, outputPer1M: 1.60 },
  // $0.5/$3 up to 256K, $2/$6 above (model-pricing, 2026-09-22). This row
  // used to carry 3.5 Plus's $0.40/$2.40, 20% low.
  'qwen3.6-plus':              { inputPer1M: 0.50, outputPer1M: 3.00 },
  'qwen3.5-plus':              { inputPer1M: 0.40, outputPer1M: 2.40 },
  'qwen3.6-flash':             { inputPer1M: 0.25, outputPer1M: 1.50 },
  // ModelScope free tier — no per-token charge.
  'Qwen/Qwen3.5-397B-A17B':    { inputPer1M: 0, outputPer1M: 0 },
  'Qwen/Qwen3-Coder-480B-A35B-Instruct': { inputPer1M: 0, outputPer1M: 0 },
};

export type PricingTableRow = { model: string } & ModelPrice;

/**
 * Every priced model, for `/usage --detail` and `npm run export:catalogue`. `longPrompt`
 * is present only on a model that has one, so a row without it is exactly what
 * this returned before the tier existed.
 */
export function getPricingTable(): PricingTableRow[] {
  return Object.entries(MODEL_PRICING).map(([model, p]) => ({
    model,
    inputPer1M: p.inputPer1M,
    outputPer1M: p.outputPer1M,
    // Copied, so a caller cannot edit the table through the row it was given.
    ...(p.longPrompt ? { longPrompt: { ...p.longPrompt } } : {}),
  }));
}

/**
 * The long-prompt tier a request falls in, or undefined when it pays the base
 * rates. `promptTokens` is the whole prompt as the provider counts it: every
 * extractor (extractAnthropicUsage adds Anthropic's separate cache fields
 * back in; OpenAI-protocol and Responses counts include theirs) hands over a
 * figure that already includes cache reads and writes, which is exactly how
 * Anthropic measures the threshold. Strictly over — a prompt of exactly
 * `overTokens` is still the lower tier.
 */
function longPromptTierFor(price: ModelPrice, promptTokens: number): LongPromptPrice | undefined {
  const tier = price.longPrompt;
  return tier && promptTokens > tier.overTokens ? tier : undefined;
}

/** A token threshold as people say it: 100000 → "100K", 1000000 → "1M". */
export function formatTokenThreshold(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens >= 1_000 && tokens % 1_000 === 0) return `${tokens / 1_000}K`;
  return String(tokens);
}

/** A per-1M rate to at least cents, and to more where it has them: 0.5 → "0.50", 0.125 → "0.125". */
function formatRate(rate: number): string {
  const decimals = (String(rate).split('.')[1] ?? '').length;
  return rate.toFixed(Math.max(2, decimals));
}

// Session-level accumulator.
//
// Usage is recorded deep in the API layer (api/index.ts, agentStream.ts) which
// has no session context, so we can't thread a scope id through every call
// site. Instead we scope the record buffer per async execution flow with
// AsyncLocalStorage: the single-session TUI (and anything that never enters a
// scope) reads/writes `defaultRecords`, exactly as before. Its only
// caller was the ACP server (removed in 4.0), which multiplexed many sessions
// on one process and ran each session's prompts inside `runWithTokenScope`
// with that session's own buffer. Nothing enters a scope now.

/** An isolated token-record buffer for one scope (e.g. one session). */
export type TokenScope = TokenRecord[];

const defaultRecords: TokenScope = [];
const recordsStore = new AsyncLocalStorage<TokenScope>();

/** The record buffer for the current async flow (a scope's buffer inside
 *  runWithTokenScope, otherwise the process-wide default). */
function currentRecords(): TokenScope {
  return recordsStore.getStore() ?? defaultRecords;
}

/** Create a fresh, empty scope buffer. */
export function createTokenScope(): TokenScope {
  return [];
}

/**
 * Run `fn` with `scope` as the active token-record buffer. Every
 * recordTokenUsage() call made within `fn`'s async flow (including across
 * awaits) accumulates into `scope`, and reads (getCostBreakdown/…) made in the
 * same flow see only `scope`. Isolates per-session usage without threading
 * a session id through the deep API layer.
 */
export function runWithTokenScope<T>(scope: TokenScope, fn: () => T): T {
  return recordsStore.run(scope, fn);
}

/**
 * Record token usage from an API response. The optional `actualCostUsd`
 * argument lets aggregator providers (OpenRouter) pass through the
 * authoritative per-call cost they returned in `usage.cost`, instead of
 * forcing us to look it up in `MODEL_PRICING` (which we don't maintain
 * for every OpenRouter-listed model — there are 100+).
 */
export function recordTokenUsage(
  usage: TokenUsage,
  model: string,
  provider: string,
  actualCostUsd?: number,
): void {
  currentRecords().push({
    timestamp: Date.now(),
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    cacheReadTokens: usage.cacheReadTokens,
    ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
    model,
    provider,
    actualCostUsd,
  });
  // And to the usage ledger on disk (usageLedger.ts), which outlives this
  // process: every model call, from every surface, passes through here. It
  // never throws, so a full disk costs the ledger a line and not the request.
  recordUsageInLedger(usage, model, provider);
}

/**
 * Extract token usage from OpenAI-format API response.
 *
 * `providerId` is optional and only changes the answer for `google`. Google's
 * OpenAI-compatible endpoint leaves thinking OUT of `completion_tokens` and
 * has no `completion_tokens_details`: the owner's run of Gemini 4 Argon on
 * 2026-10-14 returned `{"completion_tokens":7,"prompt_tokens":47,
 * "total_tokens":207}`, i.e. 153 thinking tokens that exist only as the gap
 * in the total, and Google bills them as output ("response pricing is the sum
 * of output tokens and thinking tokens"). Counting `completion_tokens` alone
 * priced that call at 7 output tokens instead of 160. That reply was NOT
 * streamed; the final `include_usage` chunk of a streamed one (what chat and
 * agent turns read) has not been observed, so this rests on its carrying the
 * same total.
 *
 * Why an argument and not a rule for every provider: `total_tokens` may
 * legitimately differ from prompt + completion elsewhere, and OpenRouter
 * already folds reasoning into `completion_tokens` (its totals have no gap).
 * The argument mirrors `extractResponsesUsage`'s `dialect`; every call site
 * that holds a provider id passes it, and the gap rule is self-limiting — if
 * Google ever folds thinking into `completion_tokens`, total equals the sum,
 * the gap is 0 and nothing is added twice.
 */
export function extractOpenAIUsage(data: any, providerId?: string): TokenUsage | null {
  if (data?.usage) {
    // OpenAI-protocol `prompt_tokens` is INCLUSIVE of cached prompt tokens.
    // Surface them so getCostBreakdown bills cache reads at the discounted
    // rate instead of the full cache-miss input rate.
    //
    // Two shapes are in the wild. OpenAI, DeepSeek and Qwen's text models nest
    // it under prompt_tokens_details; Kimi returns it at the top level, and
    // Alibaba's own docs say some Qwen models still do and will be migrated
    // later. Reading only the nested form zeroed every Kimi cache hit, so the
    // cached portion of a run billed at the full cache-miss rate — five times
    // what it costs — with nothing anywhere to say so.
    // DeepSeek sends the same number twice — nested `cached_tokens` and
    // top-level `prompt_cache_hit_tokens` — so the nested read already covers
    // it; the top-level field is a last resort, never added to the other.
    const nested = data.usage.prompt_tokens_details?.cached_tokens;
    const topLevel = data.usage.cached_tokens ?? data.usage.prompt_cache_hit_tokens;
    const cached = (typeof nested === 'number' ? nested : topLevel) || 0;
    // Cache WRITES, reported by OpenAI from GPT-5.6 on ("For GPT-5.6 and later,
    // cache writes cost 1.25× the standard, uncached input-token rate") and by
    // Kimi K3. Like cached_tokens they are part of prompt_tokens — OpenAI's own
    // formula is input_tokens - cached_tokens - cache_write_tokens — so the
    // cost maths subtracts them from the uncached remainder rather than adding
    // them. Unread, they billed at 1.0× and every estimate erred low.
    const written = data.usage.prompt_tokens_details?.cache_write_tokens;
    const promptTokens = data.usage.prompt_tokens || 0;
    let completionTokens = data.usage.completion_tokens || 0;
    const totalTokens = data.usage.total_tokens || 0;
    if (providerId === 'google' && totalTokens > promptTokens + completionTokens) {
      // Thinking tokens, reported only as the gap (see the doc comment above).
      completionTokens = totalTokens - promptTokens;
    }
    return {
      promptTokens,
      completionTokens,
      totalTokens,
      cacheCreationTokens: (typeof written === 'number' && written > 0) ? written : undefined,
      cacheReadTokens: cached || undefined,
    };
  }
  return null;
}

/** A usage count as a non-negative integer, or 0 for anything else. */
function usageCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Extract token usage from a Responses API response (the `response` object of
 * `response.completed` / `response.incomplete`, or a non-streamed reply).
 *
 * Responses names the fields differently from Chat Completions —
 * `input_tokens`/`output_tokens`, details under `input_tokens_details` /
 * `output_tokens_details` — so extractOpenAIUsage, which reads `prompt_tokens`,
 * would record zero for every turn. Semantics match it, though:
 *   - `input_tokens` INCLUDES cached reads and cache writes (OpenAI's hit rate
 *     is cached_tokens ÷ input_tokens), so they are surfaced, not added;
 *   - `output_tokens` already counts reasoning on OpenAI, which is billed as
 *     output — reasoning_tokens is carried for information only.
 * Missing details count as 0: OpenAI's own `response.completed` example omits
 * `input_tokens_details`. `usage: null` (created, failed) returns null.
 *
 * xAI (dialect 'xai', not switched on yet): its examples disagree on whether
 * `output_tokens` includes reasoning. When `total_tokens` equals input +
 * output + reasoning, reasoning was reported separately and is added to the
 * completion count; otherwise `output_tokens` is taken as the whole. Chat-style
 * `prompt_tokens`/`completion_tokens` keys are read if they appear instead.
 */
export function extractResponsesUsage(response: any, dialect: 'openai' | 'xai' = 'openai'): TokenUsage | null {
  const usage = response?.usage;
  if (!usage || typeof usage !== 'object') return null;
  const input = usageCount(usage.input_tokens ?? usage.prompt_tokens);
  const output = usageCount(usage.output_tokens ?? usage.completion_tokens);
  const reasoning = usageCount(usage.output_tokens_details?.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens);
  const cached = usageCount(usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens);
  const written = usageCount(usage.input_tokens_details?.cache_write_tokens ?? usage.prompt_tokens_details?.cache_write_tokens);
  const reportedTotal = usageCount(usage.total_tokens);
  let completion = output;
  if (dialect === 'xai' && reasoning > 0 && reportedTotal === input + output + reasoning) {
    completion = output + reasoning;
  }
  return {
    promptTokens: input,
    completionTokens: completion,
    totalTokens: reportedTotal || input + completion,
    cacheCreationTokens: written || undefined,
    cacheReadTokens: cached || undefined,
    reasoningTokens: reasoning || undefined,
  };
}

/**
 * The per-call USD a Responses reply reports itself, or undefined. xAI puts it
 * in `usage.cost_in_usd_ticks` (1 tick = 1e-10 USD); OpenAI reports none, so
 * its turns are priced from MODEL_PRICING like every other call.
 */
export function responsesReportedCost(response: any, dialect: 'openai' | 'xai' = 'openai'): number | undefined {
  if (dialect !== 'xai') return undefined;
  const ticks = response?.usage?.cost_in_usd_ticks;
  return typeof ticks === 'number' && Number.isFinite(ticks) && ticks >= 0 ? ticks / 1e10 : undefined;
}

/**
 * Extract token usage from Anthropic-format API response
 */
export function extractAnthropicUsage(data: any): TokenUsage | null {
  if (data?.usage) {
    const inputTokens = data.usage.input_tokens || 0;
    const outputTokens = data.usage.output_tokens || 0;
    const cacheCreation = data.usage.cache_creation_input_tokens || 0;
    const cacheRead = data.usage.cache_read_input_tokens || 0;
    // Anthropic returns input_tokens EXCLUSIVE of cache creation and cache
    // read tokens — they're reported separately. Total prompt = sum of all
    // three so our context window math doesn't undercount.
    return {
      promptTokens: inputTokens + cacheCreation + cacheRead,
      completionTokens: outputTokens,
      totalTokens: inputTokens + cacheCreation + cacheRead + outputTokens,
      cacheCreationTokens: cacheCreation || undefined,
      cacheReadTokens: cacheRead || undefined,
    };
  }
  return null;
}

export interface ProviderCostBreakdown {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** Prompt caching: tokens written to cache (billed at cacheWriteRateFor()).
   *  0 for providers that don't report writes. */
  cacheCreationTokens: number;
  /** Anthropic prompt caching: tokens read from cache (billed ~0.1× input).
   *  0 for providers that don't report caching. */
  cacheReadTokens: number;
  estimatedCost: number;
  /** How many of these requests were priced at the model's long-prompt rate
   *  (see LongPromptPrice). Set only when it is more than none, so a model
   *  without a tier reports exactly what it did before. Requests whose cost the
   *  provider reported are not counted: they were not priced here. */
  longPromptRequests?: number;
}

/**
 * What a provider charges to read a cached token, as a fraction of its own
 * cache-miss input rate.
 *
 * 0.1 is Anthropic's ratio and used to be applied to everyone. Kimi lists
 * $0.19 against a $0.95 cache-miss rate, and Alibaba prices Qwen's implicit
 * cache at 20% of input — both 0.2, so every cached token on those two was
 * billed at half what it actually costs.
 */
/**
 * Models whose cache-read rate is not their provider's usual one.
 *
 * Fable 5.1 reads a cached token at 0.025× the base input price, where every
 * other Anthropic model charges 0.1×. Checked before the provider map, because
 * this is a property of the model and not of the account it runs under.
 */
const MODEL_CACHE_READ_RATE: Record<string, number> = {
  'claude-fable-5-1': 0.025,
  // "On Claude Opus 5.5, a cache hit costs 5% of the standard input price
  // ($0.20 USD per million tokens)" — half the 0.1× every other Opus pays.
  'claude-opus-5-5': 0.05,
  // "Cached input tokens are priced at 5% of the uncached input token rate"
  // ($0.10 against $2 — models/gpt-6.1-sol). GPT-6 Sol, at the same $2, reads
  // at 10% ($0.20), the default, so it has no row: don't copy this one there.
  'gpt-6.1-sol': 0.05,
  // M3's cache read is $0.06 against $0.30 input (≤512K tier; $0.12 against
  // $0.60 above it), so 0.2 — the 0.1 default billed every cached token at
  // half its price. M3.1 Flash reads at $0.015 against $0.15, which IS 0.1, so
  // it has no row: don't copy this one there.
  'MiniMax-M3': 0.2,
  // "Implicit caching discounts cached input by 95%, to $0.10 per 1M tokens"
  // against $2.00 ($0.20 against $4.00 from 2026-12-01 — the ratio holds). The
  // 0.1 default would bill every cache hit at twice its price. Implicit
  // caching only: explicit caching (cachedContents) is not supported on it, and
  // Codeep never creates one.
  'gemini-4-argon': 0.05,
  // V4 Pro's own ratio: $0.044 hit against $1.32 miss (peak; off-peak halves
  // both, so the ratio holds).
  'deepseek-v4-pro': 0.044 / 1.32,
  // K3's cached input is one tenth of a miss ($0.30 against $3.00; CNY 2
  // against 20) and has been since launch. The provider-level 0.2 below is
  // K2.7 Code's ratio and billed every K3 hit at twice its price. `k3` and
  // `k3-256k` are the Kimi Code aliases for the same model.
  'kimi-k3': 0.1,
  'k3': 0.1,
  'k3-256k': 0.1,
  // xAI's cached-input price over its input price, below 200K prompt tokens
  // (docs.x.ai models / pricing, 2026-09-21). None is Anthropic's 0.1, so
  // every Grok cache hit used to bill below its cost.
  'grok-4.7': 0.50 / 2.00,
  'grok-4.6': 0.50 / 2.00,
  'grok-4.5': 0.30 / 2.00,
  'grok-build-0.1': 0.20 / 1.00,
  'grok-4.3': 0.20 / 1.25,
};

/**
 * Surface-specific read rates, checked first: the same GLM id has a different
 * cached/uncached ratio on Z.AI's international API and on BigModel China, so
 * neither a model row nor a provider row can hold both. Read off each
 * platform's own price table (docs.z.ai/guides/overview/pricing in USD,
 * docs.bigmodel.cn/cn/guide/start/pricing in CNY). The two Coding Plans are
 * flat-fee and need none.
 */
const SURFACE_CACHE_READ_RATE: Record<string, Record<string, number>> = {
  'z.ai-api': {
    'glm-5.3': 0.26 / 1.4,
    'glm-5.2': 0.26 / 1.4,
    'glm-5.3-flash': 0.03 / 0.15,
    'glm-5.3-flashx': 0.075 / 0.37,
    // Its last international listing (2026-07-31): $0.24 against $1.2.
    'glm-5-turbo': 0.24 / 1.2,
  },
  'z.ai-cn-api': {
    'glm-5.3': 2 / 8,
    'glm-5.2': 2 / 8,
    'glm-5.3-flash': 0.23 / 0.8,
    'glm-5.3-flashx': 0.57 / 2,
    'glm-5-turbo': 1.2 / 5,
  },
};

const CACHE_READ_RATE: Record<string, number> = {
  // V4.1 Flash: $0.006 hit against $0.30 miss at peak, $0.003 against $0.15
  // off-peak — 0.02 either way. Without an entry DeepSeek fell to the 0.1
  // default and every cached token billed at five times its price.
  'deepseek': 0.02,
  // K2.7 Code (and HighSpeed): $0.19 against $0.95, ¥1.30 against ¥6.50. China
  // had no entry and fell to 0.1, billing its K2.x hits at half their cost.
  'kimi': 0.2,
  'kimi-api': 0.2,
  'kimi-cn': 0.2,
  'qwen': 0.2,
  'qwen-api': 0.2,
  'qwen-cn': 0.2,
  'qwen-cn-api': 0.2,
  'qwen-token-plan': 0.2,
};

/** Anthropic's ratio, and the safest guess for a provider we have not priced. */
const DEFAULT_CACHE_READ_RATE = 0.1;

/**
 * What a cached prompt token costs, as a fraction of the model's input rate.
 * Model first (a property of the model), then provider, then the default.
 *
 * One lookup for everything that needs it. Cost used this chain while savings
 * hardcoded 0.1, so every provider priced differently from Anthropic had a
 * cost and a "saved" figure that disagreed with each other.
 */
export function cacheReadRateFor(model: string, provider: string | undefined): number {
  const surface = provider?.trim().toLowerCase() ?? '';
  return SURFACE_CACHE_READ_RATE[surface]?.[model]
    ?? MODEL_CACHE_READ_RATE[model]
    ?? CACHE_READ_RATE[surface]
    ?? DEFAULT_CACHE_READ_RATE;
}

/**
 * Models that write to the cache at their plain input rate. GPT-5.5 and
 * earlier have "No additional cache-write charge" (OpenAI prompt-caching
 * guide); only GPT-5.6 and later bill writes at 1.25×.
 */
const MODEL_CACHE_WRITE_RATE: Record<string, number> = {
  'gpt-5.5': 1,
  'gpt-5.4': 1,
  'gpt-5.4-mini': 1,
  // Implicit caching has no write charge and no storage price on Gemini 4
  // Argon (pricing page: "Implicit caching only"). No write count is reported
  // either, so this is for any that ever is: a plain input token.
  'gemini-4-argon': 1,
};

/**
 * Kimi K3 reports writes in the same field as OpenAI, but its default
 * 5-minute write costs exactly a cache-miss input token ($3.00 against $3.00;
 * the 1-hour TTL, which Codeep never asks for, is 2×).
 */
const CACHE_WRITE_RATE: Record<string, number> = {
  'kimi': 1,
  'kimi-api': 1,
  'kimi-cn': 1,
};

/** Anthropic's 5-minute write and OpenAI's GPT-5.6+ write both cost 1.25×. */
const DEFAULT_CACHE_WRITE_RATE = 1.25;

/**
 * What writing a prompt token into the cache costs, as a multiple of the
 * model's input rate. Same order as reads: model, then provider, then default.
 */
export function cacheWriteRateFor(model: string, provider: string | undefined): number {
  return MODEL_CACHE_WRITE_RATE[model]
    ?? CACHE_WRITE_RATE[provider?.trim().toLowerCase() ?? '']
    ?? DEFAULT_CACHE_WRITE_RATE;
}

/**
 * The rate note for a report. One rate reads as "0.02×"; a session mixing
 * providers reads as a range, because any single number there would be wrong
 * for part of it.
 */
export function formatCacheReadRates(rates: readonly number[]): string {
  const fmt = (r: number) => `${Number(r.toFixed(3))}×`;
  const distinct = [...new Set(rates.map(r => Number(r.toFixed(4))))].sort((a, b) => a - b);
  if (distinct.length === 0) return '';
  if (distinct.length === 1) return ` (billed at ${fmt(distinct[0])} input rate)`;
  return ` (billed at ${fmt(distinct[0])}–${fmt(distinct[distinct.length - 1])} input rate, by model)`;
}

/**
 * Get cost breakdown grouped by provider/model.
 *
 * `startIndex` lets callers price only the records appended since a marker (see
 * getRecordCount) — used to report a single run/prompt's delta to cloud
 * telemetry WITHOUT wiping the session-cumulative store the status bar and
 * `/usage` read. Defaults to 0 (the whole current scope).
 */
export function getCostBreakdown(startIndex = 0): ProviderCostBreakdown[] {
  const grouped = new Map<string, ProviderCostBreakdown>();
  for (const record of currentRecords().slice(startIndex)) {
    const key = `${record.provider}/${record.model}`;
    const existing = grouped.get(key) ?? { provider: record.provider, model: record.model, promptTokens: 0, completionTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, estimatedCost: 0 };
    existing.promptTokens += record.promptTokens;
    existing.completionTokens += record.completionTokens;
    existing.cacheCreationTokens += record.cacheCreationTokens ?? 0;
    existing.cacheReadTokens += record.cacheReadTokens ?? 0;

    // Cost source priority:
    //   1. Provider-reported USD (OpenRouter, MaxiCloud, etc.) — most accurate.
    //   2. Our MODEL_PRICING table — for built-in providers we maintain rates for.
    //   3. Zero — model isn't in our table; flag in formatCostReport.
    if (typeof record.actualCostUsd === 'number' && Number.isFinite(record.actualCostUsd)) {
      existing.estimatedCost += record.actualCostUsd;
    } else {
      const pricing = MODEL_PRICING[record.model];
      if (pricing) {
        // A prompt over the model's long-prompt threshold pays that tier's
        // rates for every token of THIS request. It is decided per record —
        // never on the sum of a session — because Anthropic prices each
        // request on its own; a session of fifty 60K-token prompts is all
        // base rate.
        const longTier = longPromptTierFor(pricing, record.promptTokens);
        const rates = longTier ?? pricing;
        if (longTier) existing.longPromptRequests = (existing.longPromptRequests ?? 0) + 1;
        // Cache writes and cache reads each bill at the fraction of the input
        // rate the model's provider charges for them (writes: 1.25× on
        // Anthropic and GPT-5.6+, 1.0× on Kimi and older GPT). The remaining
        // (uncached) prompt tokens bill at the standard 1.0× rate. The fraction
        // is of the tier's input rate, so Haiku 5.5's read is $0.01 below the
        // threshold and $0.05 above it.
        const cacheCreate = record.cacheCreationTokens ?? 0;
        const cacheRead = record.cacheReadTokens ?? 0;
        const cacheReadRate = cacheReadRateFor(record.model, record.provider);
        const cacheWriteRate = cacheWriteRateFor(record.model, record.provider);
        const uncachedPrompt = Math.max(0, record.promptTokens - cacheCreate - cacheRead);
        existing.estimatedCost +=
          (uncachedPrompt / 1_000_000) * rates.inputPer1M
          + (cacheCreate / 1_000_000) * rates.inputPer1M * cacheWriteRate
          + (cacheRead / 1_000_000) * rates.inputPer1M * cacheReadRate
          + (record.completionTokens / 1_000_000) * rates.outputPer1M;
      }
    }
    grouped.set(key, existing);
  }
  return Array.from(grouped.values());
}

/**
 * Aggregate Anthropic prompt-caching stats for the current session.
 * Returns the breakdown plus an estimate of what the input billing would
 * have been *without* caching, so we can surface "you saved $X" to the
 * user.
 */
export interface CacheStats {
  cacheCreationTokens: number;
  cacheReadTokens: number;
  /** Sum of estimatedSavings across pay-per-use records only. */
  estimatedSavingsUsd: number;
  /** True when some cached tokens came from a flat-fee plan, whose "savings"
   *  are not a dollar amount at all. Lets the report say so instead of quoting
   *  a figure that silently covers only part of the session. */
  hasFlatFeeCacheUsage: boolean;
  /** True when EVERY cached token came from a flat-fee plan — there is no
   *  metered spend to have saved against. */
  isEntirelyFlatFeeCache: boolean;
  /** The read rate of each metered record that read from cache, so a report
   *  can state the rate that actually applied instead of assuming 0.1×. */
  cacheReadRates: number[];
  /** Likewise for writes, which are not 1.25× everywhere (Kimi: 1.0×). */
  cacheWriteRates: number[];
}

export function getCacheStats(): CacheStats {
  let cacheCreate = 0;
  let cacheRead = 0;
  let savings = 0;
  let flatFeeCached = 0;
  let meteredCached = 0;
  const readRates: number[] = [];
  const writeRates: number[] = [];
  for (const record of currentRecords()) {
    const cached = (record.cacheCreationTokens ?? 0) + (record.cacheReadTokens ?? 0);
    cacheCreate += record.cacheCreationTokens ?? 0;
    cacheRead += record.cacheReadTokens ?? 0;
    // A plan bills a flat fee, so caching saves latency but not money — pricing
    // its cached tokens would invent a dollar figure the same way the per-model
    // cost lines used to. Count the tokens (measured), skip the arithmetic.
    if (isFlatFeeProvider(record.provider)) {
      flatFeeCached += cached;
      continue;
    }
    meteredCached += cached;
    // Savings = what cache-read tokens would have cost at full input rate,
    // minus what they cost at the model's own read rate. This hardcoded 0.9
    // (a 0.1 read) for every provider, so Kimi and Qwen (0.2) over-reported
    // savings while DeepSeek (0.02) and Fable 5.1 (0.025) under-reported them.
    // Cache creation costs whatever its write rate is above a plain input
    // token — 0.25× where writes bill at 1.25×, nothing on Kimi — netted in.
    const pricing = MODEL_PRICING[record.model];
    if (pricing) {
      const readRate = cacheReadRateFor(record.model, record.provider);
      const writeRate = cacheWriteRateFor(record.model, record.provider);
      if ((record.cacheReadTokens ?? 0) > 0) readRates.push(readRate);
      if ((record.cacheCreationTokens ?? 0) > 0) writeRates.push(writeRate);
      // What a plain input token cost on THIS request: the long-prompt rate
      // when its prompt was over the threshold, as getCostBreakdown billed it.
      const inputRate = (longPromptTierFor(pricing, record.promptTokens) ?? pricing).inputPer1M;
      const cReadSaved = ((record.cacheReadTokens ?? 0) / 1_000_000) * inputRate * (1 - readRate);
      const cCreateCost = ((record.cacheCreationTokens ?? 0) / 1_000_000) * inputRate * (writeRate - 1);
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

/**
 * Get session stats
 */
export function getSessionStats(): SessionTokenStats {
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalTokens = 0;
  let totalCacheCreationTokens = 0;
  let totalCacheReadTokens = 0;

  for (const record of currentRecords()) {
    totalPromptTokens += record.promptTokens;
    totalCompletionTokens += record.completionTokens;
    totalTokens += record.totalTokens;
    totalCacheCreationTokens += record.cacheCreationTokens ?? 0;
    totalCacheReadTokens += record.cacheReadTokens ?? 0;
  }

  const breakdown = getCostBreakdown();
  const estimatedCost = breakdown.reduce((s, b) => s + b.estimatedCost, 0);
  const billableCost = breakdown
    .filter(b => !isFlatFeeProvider(b.provider))
    .reduce((s, b) => s + b.estimatedCost, 0);
  const hasFlatFeeUsage = breakdown.some(b => isFlatFeeProvider(b.provider));

  return {
    totalPromptTokens,
    totalCompletionTokens,
    totalTokens,
    requestCount: currentRecords().length,
    estimatedCost,
    billableCost,
    hasFlatFeeUsage,
    totalCacheCreationTokens,
    totalCacheReadTokens,
  };
}

/**
 * Get last request usage
 */
export function getLastUsage(): TokenRecord | null {
  const records = currentRecords();
  return records.length > 0 ? records[records.length - 1] : null;
}

/**
 * Format token count for display (e.g., 1234 -> "1.2K")
 */
export function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return tokens.toString();
  if (tokens < 1000000) return (tokens / 1000).toFixed(1) + 'K';
  return (tokens / 1000000).toFixed(2) + 'M';
}

/**
 * Number of records in the current scope. Capture before a run/prompt and pass
 * it to getCostBreakdown(startIndex) to price just that run's delta (for cloud
 * telemetry) without wiping the cumulative store the status bar and `/usage`
 * read.
 */
export function getRecordCount(): number {
  return currentRecords().length;
}

/** A usage record as the scope holds it (step 3.3b: readers outside this module, src/utils/costReport.ts). */
export type UsageRecord = TokenRecord;

/**
 * The records of the current scope from `startIndex` on, in a NEW array (the record objects themselves are the live ones; do
 * not mutate them). Same meaning as in getCostBreakdown: the scope the current async flow is in, `slice` semantics. The reader of src/utils/costReport.ts, which prices them per provider
 * from the resolver; this module's own aggregation below prices them from the global tables and stays as the oracle
 * of the golden test until step 3.7.
 */
export function getTokenRecords(startIndex = 0): readonly UsageRecord[] {
  return currentRecords().slice(startIndex);
}

/**
 * Reset the current scope's tracking. Production run/prompt paths no longer
 * call this (they use getRecordCount + getCostBreakdown(startIndex) so the
 * session-cumulative totals survive); retained for the test suite, which uses
 * it to isolate the process-wide default buffer between cases.
 */
export function resetTokenTracking(): void {
  currentRecords().length = 0;
}

/**
 * Format a session cost report as a Markdown block. Used by `/usage`. Returns a "no usage yet" message if the
 * session hasn't made any API calls.
 */
export function formatCostReport(): string {
  const stats = getSessionStats();
  if (stats.requestCount === 0) {
    return '_No API requests in this session yet._';
  }

  const breakdown = getCostBreakdown();
  // Flat-fee providers (subscriptions / free tiers) bill nothing per token, so
  // their notional cost is never shown and never folded into the total. A
  // session can mix them with pay-per-use models, so decide per entry.
  const planEntries = breakdown.filter(b => isFlatFeeProvider(b.provider));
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
      const cost = isFlatFeeProvider(b.provider) ? 'included in plan' : `$${b.estimatedCost.toFixed(4)}`;
      lines.push(`| \`${b.provider}\` / \`${b.model}\` | ${formatTokenCount(b.promptTokens)} | ${formatTokenCount(b.completionTokens)} | ${cost} |`);
    }
  }

  // A request over a model's long-prompt threshold pays the higher rate for
  // every token of it (Claude Haiku 5.5, past 100K prompt tokens: five times
  // the listed price). Without a word, that row would look like a mistake.
  for (const b of breakdown) {
    const tier = MODEL_PRICING[b.model]?.longPrompt;
    const n = b.longPromptRequests ?? 0;
    if (!tier || n === 0 || isFlatFeeProvider(b.provider)) continue;
    lines.push('', `_Note: ${n} request${n === 1 ? '' : 's'} on \`${b.model}\` had a prompt over ${formatTokenThreshold(tier.overTokens)} tokens, so ${n === 1 ? 'it was' : 'they were'} priced at that model's long-prompt rate for every token — $${formatRate(tier.inputPer1M)} in / $${formatRate(tier.outputPer1M)} out per 1M._`);
  }

  // Prompt caching summary — only shown if at least one cached call landed.
  const cache = getCacheStats();
  if (cache.cacheReadTokens > 0 || cache.cacheCreationTokens > 0) {
    lines.push('', '### Prompt caching');
    // The billing multipliers only describe a metered account. On a plan
    // nothing is billed per token, so quoting a rate there would be as invented
    // as the per-model prices this report already refuses to show.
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

  // Models with no pricing entry don't contribute to cost — flag so users
  // aren't surprised the total looks low.
  const untracked = breakdown.filter(b => b.estimatedCost === 0 && (b.promptTokens + b.completionTokens) > 0 && !isFlatFeeProvider(b.provider));
  if (untracked.length > 0) {
    lines.push('', `_Note: ${untracked.length} model${untracked.length === 1 ? '' : 's'} (${untracked.map(u => `\`${u.model}\``).join(', ')}) have no pricing entry — token counts are tracked but not priced._`);
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Read-only seam for the golden test of step 3.2, deleted in 3.7.
//
// The tables above are private, and the generator of the legacy templates
// (scripts/generate-legacy-templates.ts) and the golden test (src/providers/golden)
// must be able to enumerate every key of them. This returns COPIES of the
// tables as they stand; nothing here changes behaviour and nothing reads it
// in production code.
// ---------------------------------------------------------------------------

export interface LegacyTokenTables {
  /** MODEL_CONTEXT_WINDOWS, key order as declared. */
  contextWindows: Record<string, number>;
  /** MODEL_PRICING, key order as declared (a long-prompt tier is copied too). */
  prices: Record<string, ModelPrice>;
  /** MODEL_CACHE_READ_RATE (a multiple of the input rate, by model id). */
  cacheReadByModel: Record<string, number>;
  /** SURFACE_CACHE_READ_RATE (provider id, then model id). */
  cacheReadBySurface: Record<string, Record<string, number>>;
  /** CACHE_READ_RATE (by provider id). */
  cacheReadByProvider: Record<string, number>;
  /** MODEL_CACHE_WRITE_RATE (by model id). */
  cacheWriteByModel: Record<string, number>;
  /** CACHE_WRITE_RATE (by provider id). */
  cacheWriteByProvider: Record<string, number>;
  defaultCacheReadRate: number;
  defaultCacheWriteRate: number;
  defaultContextWindow: number;
}

export function legacyTokenTablesForGolden(): LegacyTokenTables {
  const copyPrices: Record<string, ModelPrice> = {};
  for (const [id, p] of Object.entries(MODEL_PRICING)) {
    copyPrices[id] = { inputPer1M: p.inputPer1M, outputPer1M: p.outputPer1M, ...(p.longPrompt ? { longPrompt: { ...p.longPrompt } } : {}) };
  }
  const copySurface: Record<string, Record<string, number>> = {};
  for (const [surface, rates] of Object.entries(SURFACE_CACHE_READ_RATE)) copySurface[surface] = { ...rates };
  return {
    contextWindows: { ...MODEL_CONTEXT_WINDOWS },
    prices: copyPrices,
    cacheReadByModel: { ...MODEL_CACHE_READ_RATE },
    cacheReadBySurface: copySurface,
    cacheReadByProvider: { ...CACHE_READ_RATE },
    cacheWriteByModel: { ...MODEL_CACHE_WRITE_RATE },
    cacheWriteByProvider: { ...CACHE_WRITE_RATE },
    defaultCacheReadRate: DEFAULT_CACHE_READ_RATE,
    defaultCacheWriteRate: DEFAULT_CACHE_WRITE_RATE,
    defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
  };
}
