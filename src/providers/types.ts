/**
 * Types of providers.json v1 and of what the resolver returns.
 *
 * The file shapes (ProviderConfig and below) are the SANITIZED form the loader
 * produces: only known fields, only valid values, defaults filled where the
 * schema has one. The untouched JSON stays in LoadedProvider.raw.
 *
 * Specification: SCHEMA.md (frozen 2026-10-26). Section numbers in comments
 * refer to it.
 *
 * Objects keyed by text from the file have NO PROTOTYPE (SCHEMA 18: a key such
 * as `__proto__` or `constructor` is data). That covers `ProtocolEntry.headers`,
 * `ProviderRequest.body` and `.headers`, a `reasoning.param` map, and the objects
 * `reasoningFields` and `buildRequestHeaders` return. They are safe to read with
 * `Object.keys`, `Object.entries`, `in` and bracket access, but they have no
 * `hasOwnProperty`, `toString` or `valueOf`: `String(obj)`, a template literal
 * and `obj.hasOwnProperty(k)` throw. Use `Object.hasOwn(obj, k)` or `JSON.stringify`.
 */

/** Wire protocols (section 3). */
export type ProtocolId = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini';

/** Clients that read the file (section 4.4). `preferredBy` may hold other strings. */
export type ClientId = 'cli' | 'mac';

/** Behaviour templates (section 6). */
export type ProviderKind = 'generic' | 'openrouter' | 'ollama' | 'google';

/** How the key is sent (section 3). */
export type AuthMode = 'bearer' | 'x-api-key' | 'x-goog-api-key' | 'none' | 'bearer-optional';

/** Responses dialect (section 4.3). */
export type ResponsesDialect = 'openai' | 'xai';

/** Thinking-effort levels the file can name (section 12). */
export type Tier = 'low' | 'medium' | 'high' | 'max';

/** What the user asked for: a tier, or `auto` = send nothing. */
export type TierRequest = Tier | 'auto';

/** The wire value of the top tier (section 12). */
export type MaxSentAs = 'max' | 'xhigh' | 'high';

/** The four request shapes of section 12.2. */
export type ReasoningShape =
  | 'output_config.effort'
  | 'reasoning_effort'
  | 'reasoning.effort'
  | 'thinkingConfig.thinkingLevel';

/** Why a diagnostic exists. Stable: callers may switch on it. */
export type DiagnosticCode =
  // file level
  | 'file-too-large' | 'invalid-json' | 'invalid-root' | 'invalid-schema-version'
  | 'schema-version-newer' | 'invalid-providers' | 'too-many-providers'
  // provider level
  | 'invalid-provider' | 'missing-field' | 'invalid-field' | 'key-material'
  | 'duplicate-id' | 'unknown-kind' | 'no-usable-protocol' | 'protocol-not-implemented'
  // protocol level
  | 'unknown-protocol' | 'duplicate-protocol' | 'invalid-header-name' | 'invalid-header-value'
  | 'foreign-env' | 'insecure-url' | 'dialect-ignored'
  // models and families
  | 'invalid-entry' | 'duplicate-model' | 'match-slash' | 'duplicate-pattern'
  | 'unknown-shape' | 'max-sent-as-without-max' | 'cache-rate-and-ratio' | 'price-without-base'
  | 'unknown-key' | 'replaced-by' | 'default-model' | 'reserved-body-key';

export interface Diagnostic {
  level: 'error' | 'warning';
  /**
   * RFC 6901 JSON pointer to the offending value, or to the place where a required value is missing; '' is the root.
   * Display-safe: control and bidi characters in a segment (a key the user wrote) are shown as '?' and a segment is cut
   * after 80 characters, so for such a key the path locates but cannot be followed exactly.
   */
  path: string;
  /** Never contains a header value, a key or any other value from the file. */
  message: string;
  code: DiagnosticCode;
}

// ---------------------------------------------------------------- model and family fields (sections 8 to 15)

export interface SupportsSpec {
  tools?: boolean | null;
  images?: boolean | null;
  parallelToolCalls?: boolean | null;
  temperature?: boolean | null;
  toolsOnChat?: boolean | null;
  responses?: boolean | null;
}

export interface OutputFloorSpec {
  default?: number | null;
  max?: number | null;
}

/** `param` is a shape name, or a protocol-keyed map of shape names (section 12). */
export type ReasoningParam = string | { readonly [protocol: string]: string };

export interface ReasoningSpec {
  tiers?: readonly Tier[] | null;
  maxSentAs?: MaxSentAs | null;
  default?: Tier | null;
  offWithTools?: boolean | null;
  param?: ReasoningParam | null;
}

export interface LongPromptSpec {
  over: number;
  in: number;
  out: number;
  cacheRead?: number | null;
  cacheWrite?: number | null;
}

export interface PriceSpec {
  in?: number | null;
  out?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  cacheReadRatio?: number | null;
  cacheWriteRatio?: number | null;
  longPrompt?: LongPromptSpec | null;
}

/** Fields both ModelEntry and FamilyEntry carry (section 11). */
export interface ModelFields {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  outputFloor?: OutputFloorSpec | null;
  requestTimeoutMs?: number | null;
  supports?: SupportsSpec | null;
  reasoning?: ReasoningSpec | null;
  price?: PriceSpec | null;
}

export interface ModelEntry extends ModelFields {
  id: string;
  name?: string;
  description?: string;
  aliases?: readonly string[];
  replacedBy?: string | null;
  hidden?: boolean | null;
}

export interface FamilyEntry extends ModelFields {
  match: string | readonly string[];
}

// ---------------------------------------------------------------- provider

export interface ProtocolEntry {
  protocol: ProtocolId;
  /** Normalized by the loader (section 3): no trailing '/', and for `anthropic` no trailing '/v1'. */
  baseUrl: string;
  auth?: AuthMode;
  nativeTools?: boolean;
  headers?: { readonly [name: string]: string };
  responsesDialect?: ResponsesDialect;
  preferredBy?: readonly string[];
}

export interface ProviderQuirks {
  noStreamWithTools?: boolean;
  useMaxCompletionTokens?: boolean;
  maxOutputTokens?: number | null;
}

export interface ProviderRequest {
  /** Prototype-less copy of the file's `request.body` (SCHEMA 4.6); apply it with `mergeRequestBody`. */
  body?: { readonly [key: string]: unknown };
  /** Prototype-less; header names keep the case the file gave them. */
  headers?: { readonly [name: string]: string };
}

/** What the resolver needs of a provider (section 10). A ProviderConfig satisfies it. */
export interface ResolverProvider {
  models?: { list?: readonly ModelEntry[] } | undefined;
  families?: readonly FamilyEntry[] | undefined;
}

/** A provider after loading: valid parts only, defaults filled. */
export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  description?: string;
  hint?: string;
  keyUrl?: string;
  /** Always an array; the schema's single string becomes a one-element array. */
  envKey: readonly string[];
  flatFee: boolean;
  protocols: readonly ProtocolEntry[];
  quirks: ProviderQuirks;
  models: { list: readonly ModelEntry[]; endpoint: string | null };
  families: readonly FamilyEntry[];
  defaultModel?: string;
  request: ProviderRequest;
}

// ---------------------------------------------------------------- resolver output

export interface ResolvedSupports {
  tools: boolean;
  images: boolean;
  parallelToolCalls: boolean;
  temperature: boolean;
  toolsOnChat: boolean;
  responses: boolean;
}

export interface ResolvedReasoning {
  /** Sorted by rank, no duplicates; empty means "no control". */
  tiers: readonly Tier[];
  maxSentAs: MaxSentAs;
  default?: Tier;
  offWithTools: boolean;
  /** A shape name, or a prototype-less map of protocol to shape name. */
  param?: ReasoningParam;
}

export interface ResolvedLongPrompt {
  over: number;
  in: number;
  out: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** A price with a complete base group (`in` and `out`); anything else resolves to no price. */
export interface ResolvedPrice {
  in: number;
  out: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheReadRatio?: number;
  cacheWriteRatio?: number;
  longPrompt?: ResolvedLongPrompt;
}

export interface ResolvedModel {
  requestedId: string;
  /** canon(requestedId), section 9.1. */
  canonicalId: string;
  /** How the model entry was found (section 9.2); null when the id has no entry. */
  entryMatch: 'raw' | 'canonical' | null;
  /** File indices of the families that matched, in merge order (least specific first). */
  matchedFamilies: readonly number[];

  // identity: from the entry only (section 10); replacedBy only on a raw match
  id?: string;
  /** The entry's `name`, or its `id` when it has none (section 11); absent when no entry matched: show `requestedId`. */
  name?: string;
  description?: string;
  hidden?: boolean;
  replacedBy?: string;
  aliases?: readonly string[];

  contextWindow: number;
  maxOutputTokens?: number;
  outputFloor?: { default?: number; max?: number };
  requestTimeoutMs: number;
  supports: ResolvedSupports;
  reasoning?: ResolvedReasoning;
  price?: ResolvedPrice;
}

// ---------------------------------------------------------------- loader output

export interface DisabledInfo {
  /** One line, safe to show; never contains a value from the file. */
  reason: string;
  code: DiagnosticCode;
}

export interface LoadedProvider {
  /** Position in the file's `providers` array. */
  index: number;
  /** The id when it is a valid string, else null. */
  id: string | null;
  /** Best effort display name (control characters replaced, at most 80 characters), else null. */
  name: string | null;
  /** The element exactly as JSON.parse produced it. Never modified; for read-modify-write (section 1). */
  raw: unknown;
  /** Sanitized provider; null when the entry could not be listed. May be set on a disabled provider (no usable protocol). */
  config: ProviderConfig | null;
  /** Non-null when the provider is listed but not usable. */
  disabled: DisabledInfo | null;
  /** Protocol names of entries that were well formed but not known to this loader (kept in `raw`). */
  unknownProtocols: readonly string[];
}

export interface ParseResult {
  providers: readonly LoadedProvider[];
  diagnostics: readonly Diagnostic[];
  /** schemaVersion above the supported one: the client must not write the file (section 1). */
  readOnly: boolean;
  /** False when the file as a whole is unusable (invalid JSON, bad root); no providers then. */
  fileValid: boolean;
  schemaVersion: number | null;
  /** The parsed root object, untouched; null when the file was unusable. */
  root: unknown;
}
