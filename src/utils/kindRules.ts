/**
 * What the CLI does differently per KIND of provider (SCHEMA 6: `openrouter`, `ollama`, `google`, else `generic`), as pure functions of the kind
 * (Codeep 4.0, phase 3, step 3.3f). Until 3.3e these were comparisons with the NAME of the provider (`providerId === 'openrouter'`) at a dozen
 * places; the callers now ask the registry for the kind of the provider they hold (`providerKind`, src/config/providerRegistry.ts) and hand it here.
 * A provider a user defines with `kind: "openrouter"` is treated as OpenRouter; one that is merely CALLED openrouter and is `generic` is not.
 *
 * Why a module of its own: the decisions are the same on five paths (chat, the native agent turn, the text-tool turn, the two streams), and one copy
 * of each decision replaces the eleven that existed. It has NO runtime import (the one import is a type), so the compiled package can load it in a
 * bare directory; it reads no configuration, no key and no file.
 *
 * The oracle (src/utils/tokenTracker.ts `extractOpenAIUsage(data, providerId)`) keeps its own `providerId === 'google'` branch until step 3.7 and
 * production never reaches it: the callers call `extractOpenAIUsage(data)` with ONE argument and apply `completionWithGap` to the answer (guard.ts).
 */
import type { ProviderKind } from '../providers/index';

/**
 * The per-call USD an OpenRouter reply reports itself (`usage.cost`, asked for with `usage: {include: true}`), or undefined: for every other kind, for a
 * reply without the field and for a value that is not a FINITE number (a string, null, `1e999` in the JSON, which parses to Infinity). One reading for
 * the five places that had three (step 3.3f K3): the old agent paths accepted any number, so an Infinity there was recorded as the cost of the call;
 * it falls back to the local price list now, as `chat()` always did.
 */
export function reportedCostFor(kind: ProviderKind, data: unknown): number | undefined {
  if (kind !== 'openrouter') return undefined;
  const cost = (data as { usage?: { cost?: unknown } } | null | undefined)?.usage?.cost;
  return typeof cost === 'number' && Number.isFinite(cost) ? cost : undefined;
}

/** The three counts the rule reads and the one it may change. */
interface Counts {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * Google's OpenAI-compatible endpoint leaves thinking OUT of `completion_tokens` and reports it only as the gap in `total_tokens` (the owner's run of
 * Gemini 4 Argon on 2026-10-14: `{"completion_tokens":7,"prompt_tokens":47,"total_tokens":207}` is 153 thinking tokens that Google bills as output).
 * For a provider of kind `google`, a usage whose total is above prompt + completion has the gap added to the completion count; for every other kind
 * (OpenRouter already folds reasoning into `completion_tokens`, and elsewhere `total_tokens` may legitimately differ) it is returned as it is, the same
 * object. Only for usage read from the OpenAI protocol: the Anthropic protocol has no `total_tokens` of the provider's own, and the callers do not pass
 * it here. `null` (a reply without usage) stays `null`.
 *
 * Self-limiting: if Google ever folds thinking into `completion_tokens`, the total equals the sum, the gap is 0 and nothing is added twice. The rule is the
 * one of `extractOpenAIUsage`'s google branch, character for character (strict `>`, `total - prompt`).
 */
export function completionWithGap<T extends Counts>(kind: ProviderKind, usage: T | null): T | null {
  if (usage === null || kind !== 'google') return usage;
  if (usage.totalTokens > usage.promptTokens + usage.completionTokens) {
    return { ...usage, completionTokens: usage.totalTokens - usage.promptTokens };
  }
  return usage;
}

/**
 * The two fields only OpenRouter takes in the body of an `openai-chat` request: `usage: {include: true}` (the reply then carries the authoritative
 * cost) and `provider`, the routing preferences the user set in the OpenRouter rows of /settings (they are a setting of the CLIENT, LEDGER B20; `null` means none
 * set, and the field is then left out, since OpenRouter prefers no field to an empty one). Any other kind gets nothing, whatever the provider is called.
 * The preferences are passed in, not read here, so the callers read them only for OpenRouter (as they always did).
 */
export function openRouterBodyFields(kind: ProviderKind, preferences: unknown): Record<string, unknown> {
  if (kind !== 'openrouter') return {};
  return { usage: { include: true }, ...(preferences ? { provider: preferences } : {}) };
}
