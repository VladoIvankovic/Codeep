/**
 * The OLD side of the golden test (step 3.2, deleted in 3.7 with the old catalogue).
 *
 * Every value here is what the 3.14.0 functions answer, obtained by CALLING them: nothing is read from a table. The
 * read-only seam (`legacyCatalogueForGolden`, `legacyTokenTablesForGolden`) is used only to enumerate ids elsewhere.
 * A cell has a name (`floor.max`, `reasoning.params.anthropic.high.true`); the new side (modern.ts) produces the same
 * names, and golden.test.ts compares them one by one.
 */
import {
  availableReasoningTiers,
  chatCompletionsCannotCallTools,
  getEffectiveMaxTokens,
  getProvider,
  getProviderAuthHeader,
  getProviderBaseUrl,
  getProviderModels,
  isDynamicModelsProvider,
  isFlatFeeProvider,
  isNoApiKeyProvider,
  minRequestTimeoutMsFor,
  minResponseTokensFor,
  modelRejectsSamplingParams,
  modelSupportsReasoningEffort,
  openAIWireApi,
  providerNoStreamWithTools,
  reasoningParamsFor,
  replacementModelFor,
  requiresDefaultTemperature,
  resolveReasoningTier,
  responsesDialectFor,
  responsesMaxOutputTokens,
  supportsNativeTools,
  toolsForceReasoningOff,
  usesMaxCompletionTokens,
} from '../../config/providers';
import type { ReasoningTier } from '../../config/providers';
import {
  cacheReadRateFor,
  cacheWriteRateFor,
  createTokenScope,
  extractOpenAIUsage,
  getCostBreakdown,
  getModelContextWindow,
  getPricingTable,
  recordTokenUsage,
  runWithTokenScope,
} from '../../utils/tokenTracker';

export const TIERS: readonly string[] = ['auto', 'low', 'medium', 'high', 'max'];
/** Stored values that are not a tier (an old file, a typo): 3.x treats them as `auto`, SCHEMA 12.1 as well. */
export const GARBLED_TIERS: readonly string[] = ['MAX', ''];
export const LIMIT_TIERS: readonly string[] = ['auto', 'max'];
export const LIMIT_REQUESTS: readonly number[] = [2048, 16384, 40000, 131072, 200000, 500000];
/** A per-call USD amount as OpenRouter reports it in `usage.cost`. */
export const REPORTED_USD = 0.0123;
export const SCENARIOS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  plain: [50000, 2000, 0, 0],
  cached: [120000, 5000, 80000, 10000],
  'at-threshold': [100000, 1000, 0, 0],
  'over-threshold': [100001, 1000, 0, 0],
  // an invented fifth case: a prompt past every tier of every row, with writes only
  huge: [300000, 3000, 0, 250000],
};

/** The protocols of a legacy provider, by their old key. */
export function legacyProtocols(providerId: string): Array<'openai' | 'anthropic'> {
  return Object.keys(getProvider(providerId)?.protocols ?? {}) as Array<'openai' | 'anthropic'>;
}

export function legacyHasResponses(providerId: string): boolean {
  return responsesDialectFor(providerId) !== null;
}

/** USD per scenario, by running the real recording and cost code in a private scope. */
function legacyCost(providerId: string, id: string, usage: readonly [number, number, number, number], reportedUsd?: number): number {
  const [prompt, completion, read, write] = usage;
  const scope = createTokenScope();
  const breakdown = runWithTokenScope(scope, () => {
    recordTokenUsage(
      {
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: prompt + completion,
        cacheReadTokens: read || undefined,
        cacheCreationTokens: write || undefined,
      },
      id,
      providerId,
      reportedUsd,
    );
    return getCostBreakdown();
  });
  return breakdown.length > 0 ? (breakdown[0] as { estimatedCost: number }).estimatedCost : 0;
}

let priceRows: Map<string, { in: number; out: number; long: [number, number, number] | null }> | null = null;
function priceRow(id: string): { in: number; out: number; long: [number, number, number] | null } | undefined {
  if (!priceRows) {
    priceRows = new Map();
    for (const row of getPricingTable()) {
      priceRows.set(row.model, {
        in: row.inputPer1M,
        out: row.outputPer1M,
        long: row.longPrompt ? [row.longPrompt.overTokens, row.longPrompt.inputPer1M, row.longPrompt.outputPer1M] : null,
      });
    }
  }
  return priceRows.get(id);
}

/** Whether the old price table has a row for this exact id (the lookup is raw). */
export function legacyHasPriceRow(id: string): boolean {
  return priceRow(id) !== undefined;
}

/** What the old code answers for (provider, model id). */
export function legacyPair(providerId: string, id: string): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  const protocols = legacyProtocols(providerId);
  const responses = legacyHasResponses(providerId);
  const tiers = [...TIERS, ...GARBLED_TIERS];

  r.contextWindow = getModelContextWindow(id);
  r.temperatureRejected = requiresDefaultTemperature(providerId) || modelRejectsSamplingParams(id);
  for (const t of TIERS) r[`floor.${t}`] = minResponseTokensFor(id, t as ReasoningTier);
  const timeout = minRequestTimeoutMsFor(id);
  r.timeout = timeout;
  r['timeout.plain60000'] = Math.max(60000, timeout); // api/index.ts:436 and :770
  r['timeout.plain600000'] = Math.max(600000, timeout);
  r['reasoning.gate'] = modelSupportsReasoningEffort(providerId, id);
  r['reasoning.tiers'] = availableReasoningTiers(providerId, id);
  for (const t of tiers) r[`reasoning.display.${t}`] = resolveReasoningTier(providerId, id, t as ReasoningTier);
  for (const proto of protocols) {
    for (const t of tiers) {
      for (const tools of [false, true]) {
        r[`reasoning.params.${proto}.${t}.${tools}`] = reasoningParamsFor(providerId, id, t as ReasoningTier, { protocol: proto, tools });
      }
    }
  }
  if (responses) {
    for (const t of tiers) {
      for (const tools of [false, true]) {
        r[`reasoning.responses.${t}.${tools}`] = reasoningParamsFor(providerId, id, t as ReasoningTier, { wire: 'responses', tools });
      }
    }
  }
  r.offWithTools = toolsForceReasoningOff(providerId, id, 'chat');
  r.cannotCallToolsOnChat = chatCompletionsCannotCallTools(providerId, id, 'chat');
  for (const proto of protocols) r[`nativeTools.${proto}`] = supportsNativeTools(providerId, proto);
  if (responses) r['nativeTools.responses'] = supportsNativeTools(providerId, 'openai') && !chatCompletionsCannotCallTools(providerId, id, 'responses');

  // output limits: the four request builders of 3.14.0
  for (const t of LIMIT_TIERS) {
    for (const req of LIMIT_REQUESTS) {
      r[`limit.agent.${t}.${req}`] = getEffectiveMaxTokens(providerId, Math.max(req, 16384, minResponseTokensFor(id, t as ReasoningTier))); // agentChat.ts:550,560
      r[`limit.chat.${t}.${req}`] = Math.max(req, minResponseTokensFor(id, t as ReasoningTier)); // api/index.ts:456,795: no cap
      if (responses) r[`limit.responses.${t}.${req}`] = getEffectiveMaxTokens(providerId, responsesMaxOutputTokens(req, t as ReasoningTier)); // agentChat.ts:772
    }
  }
  r['limit.planner'] = Math.max(2048, minResponseTokensFor(id, 'auto')); // taskPlanner.ts:95: no cap
  r['cap.32768'] = getEffectiveMaxTokens(providerId, 32768);
  r['cap.200000'] = getEffectiveMaxTokens(providerId, 200000);

  const row = priceRow(id);
  r['price.base'] = row ? [row.in, row.out] : null;
  r['price.long'] = row?.long ?? null;
  r['cache.read'] = row ? cacheReadRateFor(id, providerId) : null;
  r['cache.write'] = row ? cacheWriteRateFor(id, providerId) : null;
  for (const [name, usage] of Object.entries(SCENARIOS)) r[`cost.${name}`] = legacyCost(providerId, id, usage);
  // SCHEMA 15.4: a provider-reported USD amount comes first; one that is not a finite number is ignored (tokenTracker.ts:877)
  r['cost.reported'] = legacyCost(providerId, id, SCENARIOS.plain as readonly [number, number, number, number], REPORTED_USD);
  r['cost.reportedNaN'] = legacyCost(providerId, id, SCENARIOS.plain as readonly [number, number, number, number], Number.NaN);

  r.replacedBy = replacementModelFor(providerId, id) ?? null;
  const base = getProviderBaseUrl(providerId, 'openai');
  r['wire.auto'] = openAIWireApi(providerId, id, base, 'auto');
  r['wire.chat'] = openAIWireApi(providerId, id, base, 'chat');
  return r;
}

/** What the old code answers about the provider itself. */
export function legacyProvider(providerId: string): Record<string, unknown> {
  const p = getProvider(providerId);
  if (!p) throw new Error(`no legacy provider ${providerId}`);
  const r: Record<string, unknown> = {};
  r.name = p.name;
  r.description = p.description;
  r.hint = p.hint ?? null;
  r.keyUrlStripped = p.subscribeUrl ? p.subscribeUrl.replace(/[?#].*$/, '') : null;
  r.envKeyFirst = p.envKey ?? null;
  r.flatFee = isFlatFeeProvider(providerId);
  r.useMaxCompletionTokens = usesMaxCompletionTokens(providerId);
  r.noStreamWithTools = providerNoStreamWithTools(providerId);
  r.providerCap = getEffectiveMaxTokens(providerId, Number.MAX_SAFE_INTEGER);
  r.dynamicModels = isDynamicModelsProvider(providerId);
  r.noApiKey = isNoApiKeyProvider(providerId);
  // tokenTracker.ts:568: thinking tokens exist only as the gap `total - prompt` for provider `google`
  r.usageGapRule = extractOpenAIUsage({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 40 } }, providerId)?.completionTokens === 30;
  r.defaultModel = p.defaultModel === '' ? null : p.defaultModel;
  r.defaultProtocol = p.defaultProtocol;
  r.responsesDialect = responsesDialectFor(providerId);
  r['models.list'] = getProviderModels(providerId).map((m) => [m.id, m.name, m.description]);
  for (const proto of legacyProtocols(providerId)) {
    r[`baseUrl.${proto}`] = getProviderBaseUrl(providerId, proto);
    r[`authScheme.${proto}`] = isNoApiKeyProvider(providerId) ? 'keyless' : getProviderAuthHeader(providerId, proto) === 'x-api-key' ? 'x-api-key' : 'bearer';
  }
  return r;
}
