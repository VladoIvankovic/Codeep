/**
 * Where the CLI gets its providers from (Codeep 4.0, phase 3, step 3.3a).
 *
 * Every caller that builds a request, prints `/thinking`, draws the status bar, sizes the context, prices a session or replaces a
 * retired model id asks THIS module for the provider and the resolved model, and then uses the pure functions of src/providers
 * (limits, sampling, reasoning, price) or one of the small answers at the end of this file. Nothing
 * outside this file knows where the providers come from. The source is the built-in set of 24 templates (the
 * 3.14.0 catalogue written as providers.json v1 documents, src/config/legacyTemplates/bundle.ts) until there is a
 * user's providers.json; since step 3.5b1 `reloadProviders` (config/providerReload.ts) replaces it by the file with
 * `setProviderSource`, and no caller changes. Step 3.6 makes the file the only source (the migration writes it).
 *
 * The templates are read with the same `parse` as a user's file (client `cli`): there is no second, trusted way in.
 *
 * Since step 3.3c the registry also answers WHICH providers exist and what each one is (`providerInfo`, `listProviders`,
 * `declaredProviders`, `providerIds`): the name, the description, the picker order, the default model, the models of a
 * picker, whether a key is needed, whether the models are fetched. Since step 3.3d it also answers which protocols the CLI offers
 * for a provider and the one it starts on, in the names the CLI stores (`offeredStoredProtocols`, `defaultStoredProtocol`), so
 * `setProvider` and the two readers of a provider's model (`resolveDelegateModel`, `resolvePersonalityRuntimeModel`) no longer ask the
 * old catalogue (src/config/providers.ts) about anything. That catalogue stays as the oracle of the golden test until 3.7. The choice
 * of the wire for one request (chat, Responses, anthropic; native tools) is src/config/providerWire.ts.
 *
 * Properties the callers rely on:
 *   - `providerFor` and `resolveFor` never throw. An id nobody declared (a stale setting, a custom bot's typo, a name like
 *     `constructor`) gets an EMPTY generic provider: no cap, no quirks, no rules. That is what the 3.14.0 code did for the
 *     provider-level questions; the callers refuse such a provider before they build a body anyway (no base URL).
 *   - A provider is parsed once, lazily. Resolutions are cached per (provider, model) in bounded least-recently-used
 *     maps: model ids come from the user and from provider APIs and are not a closed set.
 *   - Everything returned is deeply frozen, so one caller cannot change what another one reads.
 *   - The import graph is src/providers (node:fs, node:path and node:crypto only) and the bundle: no configuration store, no keychain,
 *     so the compiled package can load this module in a bare directory.
 */
// '../providers/index' and not '../providers': scripts/fix-imports.js appends `.js` to a directory import (its directory test calls
// `require` in an ES module and fails silently), so a bare directory import works under vitest and tsx and breaks in the package.
import { DEFAULT_SUPPORTS, effectiveAuth, implementedProtocols, isHiddenEntry, outputLimit, parse, resolveModel, selectProtocol, skipsRateLimiter } from '../providers/index';
import type { ProviderConfig, ProviderKind, ProtocolId, ResolvedModel, TierRequest } from '../providers/index';
import { oneLine } from './identityName';
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';

/**
 * The one interface behind which the providers come from (D3). `get` never throws and returns null for an unknown id.
 *
 * `ids` and `displayOrder` are what the pickers need (step 3.3c, G1): `ids()` names every id the source holds in the order of
 * the SOURCE (the declaration order of the built-in catalogue; the order of the file for a user's providers.json), and
 * `displayOrder()` the order the pickers show them in (the built-in catalogue floats the headline providers to the top; a file
 * has one order, so it need not implement it). Both are optional so that a test can inject a source with `get` alone: a source
 * that cannot enumerate lists nothing. An id the source names but `get` does not answer is skipped; an id `displayOrder` omits
 * follows in `ids()` order; an id twice counts once.
 */
export interface ProviderSource {
  get(id: string): ProviderConfig | null;
  /**
   * The ids the source offers, in ITS order (the order of a file; for the built-in set `DECLARATION_ORDER`). Optional in the type
   * only because many tests inject `{ get }` alone: a source WITHOUT it lists nothing (every picker, the account-sync key
   * question and `codeep account push` are empty, and nothing says why). A production source must implement it; use
   * `EnumerableProviderSource` as the type of one (3.3c review, R3c-2).
   */
  ids?(): readonly string[];
  displayOrder?(): readonly string[];
}

/** A source that can be listed: what the built-in set is and what the loader of steps 3.5 and 3.6 must return. */
export type EnumerableProviderSource = ProviderSource & { ids(): readonly string[] };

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

/**
 * The built-in providers in the order the 3.14.0 catalogue declares them (`Object.keys(PROVIDERS)`). A LITERAL: the old catalogue
 * dies in 3.7, and a user's file brings its own order. providerRegistry.test.ts compares it with the seed
 * (`legacyCatalogueForGolden`) and with the bundled texts. The fallback provider (the first one) and the loop of
 * `codeep account push` follow this order.
 */
export const DECLARATION_ORDER: readonly string[] = Object.freeze([
  'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'minimax', 'minimax-api', 'minimax-cn', 'deepseek', 'kimi', 'kimi-api', 'kimi-cn', 'grok',
  'qwen', 'qwen-api', 'qwen-token-plan', 'qwen-cn', 'qwen-cn-api', 'modelscope', 'openai', 'anthropic', 'google', 'openrouter', 'ollama', 'custom',
]);

/**
 * The order the first-run login, `/provider` and `/login` list the built-in providers (the `DISPLAY_ORDER` of providers.ts:955,
 * written out): the headline providers first, the regional and parameter variants last. A LITERAL, compared with the seed by
 * providerRegistry.test.ts.
 */
export const DISPLAY_ORDER: readonly string[] = Object.freeze([
  'anthropic', 'openai', 'openrouter', 'z.ai', 'z.ai-api', 'kimi', 'kimi-api', 'qwen', 'qwen-token-plan', 'qwen-api', 'grok', 'deepseek',
  'google', 'minimax', 'minimax-api', 'modelscope', 'ollama', 'custom', 'z.ai-cn', 'z.ai-cn-api', 'kimi-cn', 'qwen-cn', 'qwen-cn-api', 'minimax-cn',
]);

/** The built-in source: parse the bundled text of the id, if there is one. */
export const BUILT_IN_SOURCE: EnumerableProviderSource = {
  ids: () => DECLARATION_ORDER,
  displayOrder: () => DISPLAY_ORDER,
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

/** The source the registry reads now (step 3.5b1: `reloadProviders` replaces only a source it installed itself, so a test that injected one keeps it). */
export function currentProviderSource(): ProviderSource {
  return source;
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
  // a config that names another id than the one asked for is not that provider (an alias must not list or answer as its target)
  const kept = found && found.id === id ? deepFreeze(found) : null;
  if (providers.size >= MAX_CACHED_PROVIDERS) providers.delete(providers.keys().next().value as string);
  providers.set(id, kept);
  return kept;
}

/** The provider with this id, or null when the source does not know it. Parsed on first use, then kept. */
export function providerFor(id: string): ProviderConfig | null {
  return loadProvider(typeof id === 'string' ? id : String(id));
}

/**
 * What the provider IS, for the few things the CLI does differently per kind of provider (SCHEMA 6: `openrouter`, `ollama`, `google`, else
 * `generic`): the fields only OpenRouter takes, the transport and the warnings of Ollama, the token rule of Google's compat endpoint (step 3.3f).
 * Read from the provider's entry by id, never from a name. An unknown provider, an empty id and a name like `constructor` have no entry: they are
 * `generic` (SCHEMA 21 #15), never `undefined` and never an exception.
 *
 * Not stored in a RequestTarget: nobody but this module knows it better, and the source of the providers does not change while a run is going. Step 3.5b1 keeps it so by ONE
 * rule (config/runTracker.ts: the source is replaced only when no tracked run is going) rather than by a snapshot that carries `kind`, `quirks`, the limits and everything else
 * a request reads here.
 */
export function providerKind(providerId: string): ProviderKind {
  return providerFor(providerId)?.kind ?? 'generic';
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

// ---------------------------------------------------------------- the stored protocol (step 3.3d)

/**
 * The protocol names the CLI keeps in its settings (`protocol`): the 3.x names, not `ProtocolId`s. `openai` is the chat completions
 * entry (`openai-chat`), `anthropic` is `anthropic`. The Responses API is not a stored protocol: it is an upgrade the wire choice
 * makes on top of `openai`.
 */
export type StoredProtocol = 'openai' | 'anthropic';
const STORED_PROTOCOLS: readonly StoredProtocol[] = ['openai', 'anthropic'];

/**
 * The entry name a stored protocol stands for, or null when the value is not one of the two stored names. STRICT, unlike
 * `protocolIdOf` (which maps everything that is not `anthropic` or `responses` to `openai-chat`): an undefined setting, a ProtocolId
 * in the stored slot (`openai-chat`), `responses` or a member of Object.prototype (`constructor`) are no protocol, so they can never
 * reach `selectProtocol` as a `userChoice` that quietly picks another entry (review 3.3a N-2).
 */
export function storedProtocolId(stored: unknown): ProtocolId | null {
  return stored === 'openai' || stored === 'anthropic' ? protocolIdOf(stored) : null;
}

/**
 * The inverse of `storedProtocolId`: the stored name of an entry, or null for the entries that are not stored protocols (Responses, Gemini). Exported in step 3.5c1 for
 * `/provider use <id> <protocol>`, which takes the names of the file (`openai-chat`, `anthropic`) and stores the 3.x name.
 */
export function storedNameOf(protocol: ProtocolId): StoredProtocol | null {
  return STORED_PROTOCOLS.find((name) => protocolIdOf(name) === protocol) ?? null;
}

/**
 * The stored protocols the CLI offers for a provider, in the order of its file: the entries the CLI implements that have a stored
 * name (Responses and Gemini have none), each name once. Empty for a provider the source does not know (and for `constructor`).
 * The order is the file's, which is not always the order of the 3.x catalogue's keys (MiniMax lists `anthropic` first).
 */
export function offeredStoredProtocols(providerId: string): readonly StoredProtocol[] {
  const provider = providerFor(providerId);
  return provider ? offeredFrom(provider) : [];
}

/**
 * The same protocols in the names of the FILE (`openai-chat`, `anthropic`), in the order of the file (step 3.5c1): what `/provider` shows for a provider with more than one
 * and what `/provider use <id> <protocol>` accepts. Empty for a provider the source does not know.
 */
export function offeredProtocolIds(providerId: string): readonly ProtocolId[] {
  return offeredStoredProtocols(providerId).map((stored) => protocolIdOf(stored));
}

/** The stored protocols of a provider's own protocol list (what `offeredStoredProtocols` answers for its id). */
function offeredFrom(provider: ProviderConfig): StoredProtocol[] {
  const out: StoredProtocol[] = [];
  for (const entry of implementedProtocols(provider.protocols, 'cli')) {
    const name = storedNameOf(entry.protocol);
    if (name !== null && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * The entry the CLI starts on when the user chose none (SCHEMA 5 step 3 without (a)): (b) the first entry whose `preferredBy` names the client `cli`, else (c) the first entry,
 * among the entries the CLI implements other than the Responses API (`selectProtocol` of a plain request). ONE reading for the stored protocol a provider starts on
 * (`defaultStoredProtocol`) and for whether it needs a key (`ProviderInfo.noApiKey`): until step 3.5c1 the first ignored (b) and the second honoured it (B section 3 of the 3.5c facts).
 */
function startEntryOf(config: ProviderConfig): ReturnType<typeof selectProtocol> {
  return selectProtocol(config, { supports: DEFAULT_SUPPORTS }, 'cli', { carriesTools: false });
}

/**
 * The stored protocol a provider starts on: the stored name of its start entry (SCHEMA 5 step 3 (b), then (c); step 3.5c1 O3), or undefined when that entry has no stored
 * name (a provider that offers only the Responses API) or the source does not know the provider. For the 24 built-in templates this is the first entry, as before
 * (their `preferredBy` names only `mac`).
 */
export function defaultStoredProtocol(providerId: string): StoredProtocol | undefined {
  const provider = providerFor(providerId);
  if (provider === null) return undefined;
  const start = startEntryOf(provider);
  return start === null ? undefined : storedNameOf(start.protocol) ?? undefined;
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

// ---------------------------------------------------------------- what a provider IS (step 3.3c)

/** One entry of a provider's model picker: a listed model that is neither hidden nor replaced (SCHEMA 8.2). */
export interface ProviderModelInfo {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

/**
 * What the CLI shows and decides about a provider as such: the view the callers used to take from the old `ProviderConfig`.
 * Everything here is a plain answer of the template (SCHEMA 2); the address and the headers of a request are src/config/providerRequest.ts (3.3e), the key is step 3.4, the wire is src/config/providerWire.ts.
 */
export interface ProviderInfo {
  readonly id: string;
  readonly name: string;
  /** '' when the provider has none. */
  readonly description: string;
  readonly hint?: string;
  /** Where a user gets a key (the old `subscribeUrl`, without a referral or tracking query: SCHEMA 20 Q11). */
  readonly keyUrl?: string;
  readonly kind: ProviderKind;
  /** The protocol the CLI starts on needs no key (`auth` is `none` or `bearer-optional`, SCHEMA 3): Ollama, custom. Derived, not a field of the file. */
  readonly noApiKey: boolean;
  /** The provider lists its models over the network (`models.endpoint` is set): the picker fetches them. */
  readonly dynamicModels: boolean;
  readonly flatFee: boolean;
  /** `defaultModel` of the file, else the first visible entry, else '' (a provider whose models come only from the network). */
  readonly defaultModel: string;
  /** The picker's models: visible entries only, in the order of the list. Hidden, retired and orphan entries are not here. */
  readonly models: readonly ProviderModelInfo[];
  /**
   * Why this CLI cannot use the provider, or null when it can (step 3.5b1 O7). A provider that offers NO protocol the CLI can store (`openai` or `anthropic`; the Responses API is an
   * upgrade on top of the chat entry, not a stored protocol) exists in the file and in the lists, but cannot be selected: `setProvider` refuses it and the fallback never picks it.
   * `/provider` lists it with this sentence and refuses it with the same one (step 3.5c1 O1). None of the 24 built-in providers is like that.
   */
  readonly unusable: string | null;
}

/** The sentence for a provider that offers only the Responses protocol (the CLI stores no such protocol). A proposal for the owner's wording. */
export const UNUSABLE_RESPONSES_ONLY = 'this version of Codeep cannot use a provider that offers only the Responses protocol';

const infos = new WeakMap<ProviderConfig, ProviderInfo>();

function infoOf(config: ProviderConfig): ProviderInfo {
  const cached = infos.get(config);
  if (cached) return cached;
  const models = config.models.list
    .filter((entry) => !isHiddenEntry(entry))
    .map((entry): ProviderModelInfo => ({ id: entry.id, name: oneLine(entry.name ?? entry.id, 80), description: oneLine(entry.description ?? '', 200) }));
  // the protocol the CLI starts on decides whether a key is needed (the same reading the golden test proved equal to the 3.14.0 flag, and the one `defaultStoredProtocol` makes)
  const first = startEntryOf(config);
  const info: ProviderInfo = deepFreeze({
    id: config.id,
    // DISPLAY text of a file that anybody can write (O11): the loader keeps it as written and says so (src/providers/util.ts `safeText`), so it is put on one line here, once, for every
    // consumer (login picker, status line, `usage`, `account push`, the Omarchy label): no escape, bell, bidi override or line separator reaches a terminal (step 3.5b1 review F-1).
    // The ids (`id`, `defaultModel`, model ids) are identifiers, not display text: the loader's rule for them is a resolver issue (src/providers/validate.ts).
    name: oneLine(config.name, 80) || config.id,
    description: oneLine(config.description ?? '', 200),
    ...(config.hint !== undefined ? { hint: oneLine(config.hint, 200) } : {}),
    ...(config.keyUrl !== undefined ? { keyUrl: config.keyUrl } : {}),
    kind: config.kind,
    noApiKey: first !== null && skipsRateLimiter(effectiveAuth(first, config.kind)),
    dynamicModels: typeof config.models.endpoint === 'string',
    flatFee: config.flatFee === true,
    defaultModel: config.defaultModel ?? models[0]?.id ?? '',
    models,
    unusable: offeredFrom(config).length > 0 ? null : UNUSABLE_RESPONSES_ONLY,
  });
  infos.set(config, info);
  return info;
}

/** The identity of the provider with this id, or null when the source does not know it (`constructor` and `__proto__` are not providers). */
export function providerInfo(id: string): ProviderInfo | null {
  const config = providerFor(id);
  return config ? infoOf(config) : null;
}

function sourceList(read: (() => readonly string[]) | undefined): string[] {
  if (!read) return [];
  try {
    const list = read();
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The ids the source holds and answers for, in the order of the SOURCE (SCHEMA 1: the file order; the built-in catalogue's
 * declaration order). The first of them is the fallback provider when the stored one is gone. Each id once.
 */
export function providerIds(): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of sourceList(source.ids?.bind(source))) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (providerFor(id) !== null) out.push(id);
  }
  return out;
}

/**
 * The provider a fresh install starts on (config/index.ts `DEFAULT_PROVIDER` is this value) and the one the fallback prefers (step 3.6a O3). Here, and not in config/index.ts,
 * because this module must not import the configuration.
 */
export const DEFAULT_PROVIDER_ID = 'z.ai';

/**
 * The provider the saved choice falls back to when the stored one is gone: `DEFAULT_PROVIDER_ID` when the source has it and this CLI can use it (step 3.6a O3: a migrated file is in
 * the order of the 3.x menus, which starts with anthropic, and the fallback stays z.ai as it was), else the first provider of the source (in ITS order) that this CLI can use
 * (`unusable` is null), or undefined when the source has none. A provider that offers no storable protocol would be refused by `setProvider` and the choice would stay as it was
 * (step 3.5b1 O6).
 */
export function firstUsableProviderId(): string | undefined {
  const ids = providerIds();
  if (ids.includes(DEFAULT_PROVIDER_ID) && providerInfo(DEFAULT_PROVIDER_ID)?.unusable === null) return DEFAULT_PROVIDER_ID;
  for (const id of ids) {
    if (providerInfo(id)?.unusable === null) return id;
  }
  return undefined;
}

function infosOf(ids: readonly string[]): ProviderInfo[] {
  const out: ProviderInfo[] = [];
  for (const id of ids) {
    const info = providerInfo(id);
    if (info) out.push(info);
  }
  return out;
}

/** Every provider in the order of the source (declaration order): what `codeep account push` walks and where the fallback comes from. */
export function declaredProviders(): readonly ProviderInfo[] {
  return infosOf(providerIds());
}

/**
 * Every provider in the order the pickers show them: the source's `displayOrder` first (ids it names that the source does not
 * know are skipped), then whatever it left out in the order of the source. Like 3.14.0's list: a provider added without
 * touching the display order still shows up.
 */
export function listProviders(): readonly ProviderInfo[] {
  const known = providerIds();
  const knownSet = new Set(known);
  const ordered: string[] = [];
  const placed = new Set<string>();
  for (const id of sourceList(source.displayOrder?.bind(source))) {
    if (knownSet.has(id) && !placed.has(id)) { placed.add(id); ordered.push(id); }
  }
  for (const id of known) if (!placed.has(id)) ordered.push(id);
  return infosOf(ordered);
}
