/**
 * Where the CLI gets its providers from (Codeep 4.0, phase 3, step 3.3a).
 *
 * Every caller that builds a request, prints `/thinking`, draws the status bar, sizes the context, prices a session or replaces a
 * retired model id asks THIS module for the provider and the resolved model, and then uses the pure functions of src/providers
 * (limits, sampling, reasoning, price) or one of the small answers at the end of this file. Nothing
 * outside this file knows where the providers come from. Today the source is the built-in set of 24 templates (the
 * 3.14.0 catalogue written as providers.json v1 documents, src/config/legacyTemplates/bundle.ts); steps 3.5 and 3.6
 * replace the source by the user's providers.json with `setProviderSource`, and no caller changes.
 *
 * The templates are read with the same `parse` as a user's file (client `cli`): there is no second, trusted way in.
 *
 * Properties the callers rely on:
 *   - `providerFor` and `resolveFor` never throw. An id nobody declared (a stale setting, a custom bot's typo, a name like
 *     `constructor`) gets an EMPTY generic provider: no cap, no quirks, no rules. That is what the 3.14.0 code did for the
 *     provider-level questions; the callers refuse such a provider before they build a body anyway (no base URL).
 *   - A provider is parsed once, lazily. Resolutions are cached per (provider, model) in bounded least-recently-used
 *     maps: model ids come from the user and from provider APIs and are not a closed set.
 *   - Everything returned is deeply frozen, so one caller cannot change what another one reads.
 *   - The import graph is src/providers (node:fs and node:path only) and the bundle: no configuration store, no keychain,
 *     so the compiled package can load this module in a bare directory.
 */
// '../providers/index' and not '../providers': scripts/fix-imports.js appends `.js` to a directory import (its directory test calls
// `require` in an ES module and fails silently), so a bare directory import works under vitest and tsx and breaks in the package.
import { outputLimit, parse, resolveModel } from '../providers/index';
import type { ProviderConfig, ProtocolId, ResolvedModel, TierRequest } from '../providers/index';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';

/** The one interface behind which the providers come from (D3). `get` never throws and returns null for an unknown id. */
export interface ProviderSource {
  get(id: string): ProviderConfig | null;
}

export interface Resolution {
  /** The provider (the empty generic one when `known` is false). */
  readonly provider: ProviderConfig;
  /** The model resolved against that provider (SCHEMA 10). */
  readonly model: ResolvedModel;
  /** False when the provider id is not one the source knows. */
  readonly known: boolean;
}

/** Most resolutions kept per provider; the least recently used one is dropped beyond it. */
export const MAX_RESOLUTIONS_PER_PROVIDER = 128;
/** Most providers kept (a source with more is read again on demand); the unknown ones share one cache. */
export const MAX_CACHED_PROVIDERS = 256;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

const EMPTY_PROVIDER: ProviderConfig = deepFreeze({
  id: '',
  name: '',
  kind: 'generic',
  envKey: [],
  flatFee: false,
  protocols: [],
  quirks: {},
  models: { list: [], endpoint: null },
  families: [],
  request: {},
} as ProviderConfig);

const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

/** The built-in source: parse the bundled text of the id, if there is one. */
export const BUILT_IN_SOURCE: ProviderSource = {
  get(id: string): ProviderConfig | null {
    if (typeof id !== 'string' || !hasOwn(LEGACY_TEMPLATE_TEXTS, id)) return null;
    try {
      const loaded = parse(LEGACY_TEMPLATE_TEXTS[id], { client: 'cli' }).providers[0];
      return loaded?.config && !loaded.disabled && loaded.config.id === id ? loaded.config : null;
    } catch {
      return null;
    }
  },
};

let source: ProviderSource = BUILT_IN_SOURCE;
/** Parsed providers by id; null = the source does not know the id. */
let providers = new Map<string, ProviderConfig | null>();
/** Per provider id: model id -> resolution, in least-recently-used order (the first key is the oldest). */
let resolutions = new Map<string, Map<string, Resolution>>();
const UNKNOWN = '\u0000unknown';

function clearCaches(): void {
  providers = new Map();
  resolutions = new Map();
}

/** Replaces where providers come from (steps 3.5 and 3.6; tests). Drops everything cached. */
export function setProviderSource(next: ProviderSource): void {
  source = next;
  clearCaches();
}

/** Back to the built-in templates. */
export function resetProviderSource(): void {
  setProviderSource(BUILT_IN_SOURCE);
}

function loadProvider(id: string): ProviderConfig | null {
  if (providers.has(id)) return providers.get(id) ?? null;
  let found: ProviderConfig | null = null;
  try {
    found = source.get(id);
  } catch {
    found = null;
  }
  const kept = found ? deepFreeze(found) : null;
  if (providers.size >= MAX_CACHED_PROVIDERS) providers.delete(providers.keys().next().value as string);
  providers.set(id, kept);
  return kept;
}

/** The provider with this id, or null when the source does not know it. Parsed on first use, then kept. */
export function providerFor(id: string): ProviderConfig | null {
  return loadProvider(typeof id === 'string' ? id : String(id));
}

/**
 * The provider and the model resolved for it. Never throws. An unknown provider resolves against the empty generic
 * one (`known: false`): nothing is capped, floored or rejected for it.
 */
export function resolveFor(providerId: string, modelId: string): Resolution {
  const id = typeof providerId === 'string' ? providerId : String(providerId);
  const requested = typeof modelId === 'string' ? modelId : '';
  const provider = loadProvider(id);
  const bucketKey = provider ? id : UNKNOWN;
  let bucket = resolutions.get(bucketKey);
  if (!bucket) {
    if (resolutions.size >= MAX_CACHED_PROVIDERS) resolutions.delete(resolutions.keys().next().value as string);
    bucket = new Map();
    resolutions.set(bucketKey, bucket);
  }
  const cached = bucket.get(requested);
  if (cached) {
    bucket.delete(requested);
    bucket.set(requested, cached);
    return cached;
  }
  const config = provider ?? EMPTY_PROVIDER;
  let model: ResolvedModel;
  try {
    model = resolveModel(config, requested);
  } catch {
    model = resolveModel(EMPTY_PROVIDER, requested);
  }
  const made: Resolution = deepFreeze({ provider: config, model, known: provider !== null });
  if (bucket.size >= MAX_RESOLUTIONS_PER_PROVIDER) bucket.delete(bucket.keys().next().value as string);
  bucket.set(requested, made);
  return made;
}

/** What the registry holds right now (for tests: the caches must stay bounded). */
export function registryStats(): { providers: number; resolutions: number } {
  let total = 0;
  for (const bucket of resolutions.values()) total += bucket.size;
  return { providers: providers.size, resolutions: total };
}

/** The wire protocol of a request in the names the callers still use (`openai`, `anthropic`, the Responses API). */
export function protocolIdOf(wire: 'openai' | 'anthropic' | 'responses'): ProtocolId {
  return wire === 'anthropic' ? 'anthropic' : wire === 'responses' ? 'openai-responses' : 'openai-chat';
}

/**
 * The output limit of a request (SCHEMA 13): `max(requested, client minimums, floor)` and, on `openai-responses`, the
 * Responses minimum; then BOTH caps, the provider's `quirks.maxOutputTokens` and the model's `maxOutputTokens`. Every
 * request the CLI builds goes through this: plain chat, agent turns, the Responses API and the planner (SCHEMA 21 #7;
 * 3.14.0 capped agent turns and Responses only). The model cap is SCHEMA 21 #2.
 */
export function outputLimitFor(
  resolution: Resolution,
  input: { requested: number; clientMinimums?: readonly number[]; protocol: ProtocolId; tier: TierRequest },
): number {
  return outputLimit({
    // 3.14.0 passed the configured value through `Math.max`, which turns the string "65536" of a hand-edited config.json
    // or profile into the number 65536; `outputLimit` counts only real numbers, so coerce here (review 3.3a, C-1)
    requested: Number(input.requested),
    clientMinimums: input.clientMinimums,
    protocol: input.protocol,
    tier: input.tier,
    providerMax: resolution.provider.quirks.maxOutputTokens,
    model: resolution.model,
  });
}

// ---------------------------------------------------------------- what the CLI knows about a model (step 3.3b)

/**
 * The context window of the model under this provider, in tokens (SCHEMA 10 and 11; 128000 when nothing says otherwise).
 * Resolution is per provider (SCHEMA 21 #1): the same id under two providers answers independently, and an id that
 * only the vendor's other surfaces list gets the default, where 3.14.0 read one global table.
 */
export function contextWindowFor(providerId: string, modelId: string): number {
  return resolveFor(providerId, modelId).model.contextWindow;
}

/**
 * Whether the provider bills a flat subscription (or is free): its tokens are real, a per-token dollar figure would be
 * invented. False for a provider the source does not know.
 */
export function isFlatFee(providerId: string): boolean {
  return providerFor(providerId)?.flatFee === true;
}

/**
 * The model a retired id was replaced by on this provider, or undefined. One step, never followed further (SCHEMA 8.2):
 * a chain a -> b -> c replaces a by b. Decided by the RAW match of the id only (SCHEMA 9.2, 21 #9), so an id that
 * reached its entry only through its canonical form (`GLM-5.2`) is not replaced, exactly like 3.14.0's exact lookup.
 */
export function replacementFor(providerId: string, modelId: string): string | undefined {
  return resolveFor(providerId, modelId).model.replacedBy;
}
