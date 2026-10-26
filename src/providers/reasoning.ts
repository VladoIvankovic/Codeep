/**
 * Thinking effort: tier resolution (SCHEMA 12.1), the tier a UI shows as
 * active, and the request fields (12.2). Pure.
 */
import { TIER_RANK } from './resolve';
import type { ProtocolId, ProviderKind, ReasoningShape, ResolvedModel, ResolvedReasoning, Tier, TierRequest } from './types';
import { hasOwn, isPlainObject, newObject, setOwn } from './util';

/** The four request shapes (SCHEMA 12.2). */
export const REASONING_SHAPES: readonly ReasoningShape[] = [
  'output_config.effort',
  'reasoning_effort',
  'reasoning.effort',
  'thinkingConfig.thinkingLevel',
];

/** Whether a value is one of the four request shape names (SCHEMA 12.2). */
export function isReasoningShape(value: unknown): value is ReasoningShape {
  return typeof value === 'string' && (REASONING_SHAPES as readonly string[]).includes(value);
}

/** The tiers a model distinguishes, ascending by rank; empty = no control (SCHEMA 12). */
export function availableTiers(model: Pick<ResolvedModel, 'reasoning'>): readonly Tier[] {
  return model.reasoning?.tiers ?? [];
}

/** What a picker lists: `auto` plus the tiers, or nothing when the model has no control (SCHEMA 12: `auto` is always available once a control exists). */
export function selectableTiers(model: Pick<ResolvedModel, 'reasoning'>): readonly TierRequest[] {
  const tiers = availableTiers(model);
  return tiers.length > 0 ? ['auto', ...tiers] : [];
}

/**
 * Tier resolution (SCHEMA 12.1) for a requested tier other than `auto`: the
 * tier itself if the model has it, else the lowest higher tier, else the
 * highest. null for `auto`, for a model without tiers, and for anything that is
 * not one of the four tier names: a garbled stored value (`"MAX"`, `""`,
 * `undefined`, `"constructor"`) is treated as `auto` and sends nothing, as the
 * 3.x code does (`!REASONING_TIERS.includes(tier)` returns no parameter). The
 * text of 12.1 types `t` as one of low/medium/high/max and is silent on this.
 */
export function resolveTier(tiers: readonly Tier[], requested: TierRequest): Tier | null {
  if (requested === 'auto' || tiers.length === 0) return null;
  if (typeof requested !== 'string' || !hasOwn(TIER_RANK, requested)) return null;
  if (tiers.includes(requested)) return requested;
  let higher: Tier | null = null;
  let highest: Tier | null = null;
  for (const tier of tiers) {
    if (!highest || TIER_RANK[tier] > TIER_RANK[highest]) highest = tier;
    if (TIER_RANK[tier] > TIER_RANK[requested] && (!higher || TIER_RANK[tier] < TIER_RANK[higher])) higher = tier;
  }
  return higher ?? highest;
}

/** The tier a UI shows as active: the resolved tier, or `auto` (SCHEMA 12.1, last sentence). */
export function displayTier(model: Pick<ResolvedModel, 'reasoning'>, requested: TierRequest): TierRequest {
  return resolveTier(availableTiers(model), requested) ?? 'auto';
}

/** The wire value of a resolved tier: `maxSentAs` for `max`, else the name (SCHEMA 12.1). */
export function wireValue(reasoning: Pick<ResolvedReasoning, 'maxSentAs'>, resolved: Tier): string {
  return resolved === 'max' ? reasoning.maxSentAs : resolved;
}

/** The default request shape of a protocol and kind (SCHEMA 12.2 step 4). */
export function defaultShape(protocol: ProtocolId, kind: ProviderKind): ReasoningShape {
  switch (protocol) {
    case 'anthropic':
      return 'output_config.effort';
    case 'openai-chat':
      return kind === 'openrouter' ? 'reasoning.effort' : 'reasoning_effort';
    case 'openai-responses':
      return 'reasoning.effort';
    case 'gemini':
      return 'thinkingConfig.thinkingLevel';
  }
}

/**
 * The shape for a protocol: `param[P]` if param is an object that has P, `param`
 * if it is a string, else the default. An unknown shape name is ignored (SCHEMA 12).
 */
export function reasoningShape(
  reasoning: Pick<ResolvedReasoning, 'param'> | undefined,
  protocol: ProtocolId,
  kind: ProviderKind,
): ReasoningShape {
  const param = reasoning?.param;
  let named: unknown;
  if (typeof param === 'string') named = param;
  else if (isPlainObject(param) && hasOwn(param, protocol)) named = param[protocol];
  return isReasoningShape(named) ? named : defaultShape(protocol, kind);
}

function emit(shape: ReasoningShape, value: string): Record<string, unknown> {
  const out = newObject();
  switch (shape) {
    case 'output_config.effort':
      setOwn(out, 'output_config', { effort: value });
      break;
    case 'reasoning_effort':
      setOwn(out, 'reasoning_effort', value);
      break;
    case 'reasoning.effort':
      setOwn(out, 'reasoning', { effort: value });
      break;
    case 'thinkingConfig.thinkingLevel':
      setOwn(out, 'generationConfig', { thinkingConfig: { thinkingLevel: value } });
      break;
  }
  return out;
}

/**
 * `reasoningFields(model, P, K, T, carriesTools)` (SCHEMA 12.2). Returns the
 * fields to merge into the request body, or `{}` when nothing is sent. The
 * result is nested (`{reasoning:{effort}}`, `{generationConfig:{thinkingConfig:{...}}}`),
 * so merge it DEEPLY into the client's body: SCHEMA 12.2 says the Gemini shape
 * is merged into the client's `generationConfig`, and a shallow merge (such as
 * `mergeRequestBody`) would replace it. The returned object has no prototype.
 *
 * 1. `openai-chat` + tools + `offWithTools`: value `none`, whatever the tier
 *    (auto included), then straight to the shape.
 * 2. `auto`, or no tiers: nothing.
 * 3. Value of 12.1.  4. Shape.  5. Emit.
 */
export function reasoningFields(
  model: Pick<ResolvedModel, 'reasoning'>,
  protocol: ProtocolId,
  kind: ProviderKind,
  tier: TierRequest,
  carriesTools: boolean,
): Record<string, unknown> {
  const reasoning = model.reasoning;
  let value: string;
  if (protocol === 'openai-chat' && carriesTools && reasoning?.offWithTools === true) {
    value = 'none';
  } else {
    if (!reasoning) return {};
    const resolved = resolveTier(reasoning.tiers, tier);
    if (resolved === null) return {};
    value = wireValue(reasoning, resolved);
  }
  return emit(reasoningShape(reasoning, protocol, kind), value);
}
