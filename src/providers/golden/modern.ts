/**
 * The NEW side of the golden test (step 3.2): src/providers fed with a legacy template.
 *
 * Reads the committed file src/config/legacyTemplates/<id>.json through `parse` (never by calling the generator, so a
 * damaged template reaches the test) and answers the same named cells as legacy.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyOutputCaps,
  availableTiers,
  computeCost,
  costOfCall,
  displayTier,
  effectiveAuth,
  effectiveRates,
  isHiddenEntry,
  minRequestTimeoutMs,
  outputFloor,
  outputLimit,
  parse,
  reasoningFields,
  requestTimeoutMs,
  resolveModel,
  selectableTiers,
  selectProtocol,
  skipsRateLimiter,
  usesNativeTools,
} from '../index';
import type { ProtocolEntry, ProtocolId, ProviderConfig, ResolvedModel, TierRequest } from '../index';
import { GARBLED_TIERS, LIMIT_REQUESTS, LIMIT_TIERS, REPORTED_USD, SCENARIOS, TIERS } from './legacy';

export const OLD_TO_NEW: Readonly<Record<'openai' | 'anthropic', ProtocolId>> = { openai: 'openai-chat', anthropic: 'anthropic' };
const NEW_TO_OLD: Readonly<Record<string, string>> = { 'openai-chat': 'openai', anthropic: 'anthropic' };

export function templatePath(providerId: string): string {
  return fileURLToPath(new URL(`../../config/legacyTemplates/${providerId}.json`, import.meta.url));
}

export function templateText(providerId: string): string {
  return readFileSync(templatePath(providerId), 'utf8');
}

/** The provider of a stored template, through the real loader. Throws when it does not load. */
export function loadTemplate(providerId: string): ProviderConfig {
  const result = parse(templateText(providerId), { client: 'cli' });
  const loaded = result.providers[0];
  if (!result.fileValid || !loaded || !loaded.config || loaded.disabled) {
    throw new Error(`template ${providerId} did not load: ${JSON.stringify(result.diagnostics.slice(0, 3))}`);
  }
  return loaded.config;
}

function entryFor(config: ProviderConfig, protocol: ProtocolId): ProtocolEntry | undefined {
  return config.protocols.find((p) => p.protocol === protocol);
}

/** What the new resolver answers for (provider, model id). `resolved` may be passed to avoid resolving twice. */
export function modernPair(config: ProviderConfig, id: string, resolved?: ResolvedModel): Record<string, unknown> {
  const m = resolved ?? resolveModel(config, id);
  const r: Record<string, unknown> = {};
  const kind = config.kind;
  const tiers = [...TIERS, ...GARBLED_TIERS];
  const oldProtocols = (['openai', 'anthropic'] as const).filter((p) => entryFor(config, OLD_TO_NEW[p]));
  const responsesEntry = entryFor(config, 'openai-responses');
  const cli = selectProtocol(config, m, 'cli', { carriesTools: false });
  const cliProtocol: ProtocolId = cli ? cli.protocol : 'openai-chat';
  const providerMax = config.quirks.maxOutputTokens;

  r.contextWindow = m.contextWindow;
  r.temperatureRejected = !m.supports.temperature;
  for (const t of TIERS) r[`floor.${t}`] = outputFloor(m, t as TierRequest);
  r.timeout = minRequestTimeoutMs(m);
  r['timeout.plain60000'] = requestTimeoutMs(60000, m);
  r['timeout.plain600000'] = requestTimeoutMs(600000, m);
  r['reasoning.gate'] = availableTiers(m).length > 0;
  r['reasoning.tiers'] = selectableTiers(m);
  for (const t of tiers) r[`reasoning.display.${t}`] = displayTier(m, t as TierRequest);
  for (const proto of oldProtocols) {
    for (const t of tiers) {
      for (const tools of [false, true]) {
        r[`reasoning.params.${proto}.${t}.${tools}`] = reasoningFields(m, OLD_TO_NEW[proto], kind, t as TierRequest, tools);
      }
    }
  }
  if (responsesEntry) {
    for (const t of tiers) {
      for (const tools of [false, true]) {
        r[`reasoning.responses.${t}.${tools}`] = reasoningFields(m, 'openai-responses', kind, t as TierRequest, tools);
      }
    }
  }
  r.offWithTools = m.reasoning?.offWithTools === true;
  r.cannotCallToolsOnChat = !m.supports.toolsOnChat;
  for (const proto of oldProtocols) {
    r[`nativeTools.${proto}`] = usesNativeTools(entryFor(config, OLD_TO_NEW[proto]) as ProtocolEntry, m);
  }
  if (responsesEntry) r['nativeTools.responses'] = usesNativeTools(responsesEntry, m);

  for (const t of LIMIT_TIERS) {
    for (const req of LIMIT_REQUESTS) {
      r[`limit.agent.${t}.${req}`] = outputLimit({ requested: req, clientMinimums: [16384], protocol: cliProtocol, tier: t as TierRequest, providerMax, model: m });
      r[`limit.chat.${t}.${req}`] = outputLimit({ requested: req, protocol: cliProtocol, tier: t as TierRequest, providerMax, model: m });
      if (responsesEntry) r[`limit.responses.${t}.${req}`] = outputLimit({ requested: req, protocol: 'openai-responses', tier: t as TierRequest, providerMax, model: m });
    }
  }
  r['limit.planner'] = outputLimit({ requested: 2048, protocol: cliProtocol, tier: 'auto', providerMax, model: m });
  r['cap.32768'] = applyOutputCaps(32768, { providerMax, modelMax: m.maxOutputTokens });
  r['cap.200000'] = applyOutputCaps(200000, { providerMax, modelMax: m.maxOutputTokens });

  const base = effectiveRates(m.price, 0);
  r['price.base'] = m.price ? [m.price.in, m.price.out] : null;
  r['price.long'] = m.price?.longPrompt ? [m.price.longPrompt.over, m.price.longPrompt.in, m.price.longPrompt.out] : null;
  r['cache.read'] = base ? base.readRatio : null;
  r['cache.write'] = base ? base.writeRatio : null;
  for (const [name, [prompt, completion, read, write]] of Object.entries(SCENARIOS)) {
    r[`cost.${name}`] = computeCost(m.price, { promptTokens: prompt, completionTokens: completion, cacheReadTokens: read, cacheWriteTokens: write }) ?? 0;
  }

  const plain = SCENARIOS.plain as readonly [number, number, number, number];
  const plainUsage = { promptTokens: plain[0], completionTokens: plain[1], cacheReadTokens: plain[2], cacheWriteTokens: plain[3] };
  r['cost.reported'] = costOfCall({ price: m.price, usage: plainUsage, reportedUsd: REPORTED_USD, flatFee: config.flatFee }).usd ?? 0;
  r['cost.reportedNaN'] = costOfCall({ price: m.price, usage: plainUsage, reportedUsd: Number.NaN, flatFee: config.flatFee }).usd ?? 0;

  r.replacedBy = m.replacedBy ?? null;
  const upgraded = selectProtocol(config, m, 'cli', { carriesTools: true });
  r['wire.auto'] = upgraded?.protocol === 'openai-responses' ? 'responses' : 'chat';
  const forcedChat = selectProtocol(config, m, 'cli', { carriesTools: true, noResponses: true });
  r['wire.chat'] = forcedChat?.protocol === 'openai-responses' ? 'responses' : 'chat';
  return r;
}

/** What the new side answers about the provider itself. */
export function modernProvider(config: ProviderConfig): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  const first = selectProtocol(config, resolveModel(config, ''), 'cli', { carriesTools: false });
  const responsesEntry = entryFor(config, 'openai-responses');
  r.name = config.name;
  r.description = config.description ?? '';
  r.hint = config.hint ?? null;
  r.keyUrlStripped = config.keyUrl ?? null;
  r.envKeyFirst = config.envKey[0] ?? null;
  r.flatFee = config.flatFee;
  r.useMaxCompletionTokens = config.quirks.useMaxCompletionTokens === true;
  r.noStreamWithTools = config.quirks.noStreamWithTools === true;
  r.providerCap = applyOutputCaps(Number.MAX_SAFE_INTEGER, { providerMax: config.quirks.maxOutputTokens });
  r.usageGapRule = config.kind === 'google';
  r.dynamicModels = config.models.endpoint !== null;
  r.noApiKey = first ? skipsRateLimiter(effectiveAuth(first, config.kind)) : false;
  r.defaultModel = config.defaultModel ?? null;
  r.defaultProtocol = first ? (NEW_TO_OLD[first.protocol] ?? first.protocol) : null;
  r.responsesDialect = responsesEntry ? (responsesEntry.responsesDialect ?? 'openai') : null;
  r['models.list'] = config.models.list.filter((e) => !isHiddenEntry(e)).map((e) => [e.id, e.name ?? e.id, e.description ?? '']);
  for (const proto of ['openai', 'anthropic'] as const) {
    const entry = entryFor(config, OLD_TO_NEW[proto]);
    if (!entry) continue;
    r[`baseUrl.${proto}`] = entry.baseUrl;
    const auth = effectiveAuth(entry, config.kind);
    r[`authScheme.${proto}`] = skipsRateLimiter(auth) ? 'keyless' : auth === 'x-api-key' ? 'x-api-key' : 'bearer';
  }
  return r;
}
