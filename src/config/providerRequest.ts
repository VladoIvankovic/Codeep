/**
 * Where a request goes and how it is signed (Codeep 4.0, phase 3, step 3.3e).
 *
 * Until 3.3d the CLI took the address of a provider from `getProviderBaseUrl`, the header style from `getProviderAuthHeader` and built the
 * other headers by hand at six places (chatOpenAI, chatAnthropic, the key check, the native agent turn, the text-tool turn, the planner). Now all of it is the
 * provider's file read through the registry (src/config/providerRegistry.ts), and this module is the one place that turns the CLI's own
 * inputs (the STORED protocol, a key) into the entry of the file and the headers of the request. The old functions stay in
 * src/config/providers.ts as the oracle of the tests until step 3.7 and nobody in production calls them (src/providers/wiring/guard.ts).
 *
 * Rules (the decisions E1 to E11 of the 3.3e spec):
 *   - The stored protocol is the 3.x name (`openai`, `anthropic`); anything else is NO protocol, and a protocol the provider does not
 *     offer is no entry either (H3 of 3.3d: never ANOTHER entry). Unknown providers and names from Object.prototype are unknown (E11).
 *   - The address is the `baseUrl` of that entry, as the file has it (trailing `/` already removed on load, `/v1` of an Anthropic entry
 *     too). The user's overrides (`ollamaUrl`, `customBaseUrl`, `OPENAI_BASE_URL`) stay in `resolveBaseUrl` (config/index.ts).
 *   - The auth mode is the entry's `auth` after the defaults (`effectiveAuth`). A key is REQUIRED iff the mode is not `none` and not
 *     `bearer-optional`: the same predicate as the rate-limiter bypass (`skipsRateLimiter`), so there is one reading of "this provider
 *     needs no key" (E4). No literal stand-in key (SCHEMA 21 #12): `none` sends no auth header at all, `bearer-optional` sends
 *     `Authorization: Bearer <key>` only when a key exists.
 *   - The headers are built ONCE, by `buildRequestHeaders` (E1): the auth header, the entry's `headers`, `request.headers`, and for the
 *     Anthropic protocol `anthropic-version` (a constant of the protocol, SCHEMA 4.1, not file data). `Content-Type` is the caller's.
 *   - Environment variables and `${NAME}` placeholders are read for an APPROVED triple only (SCHEMA 16.3; E9 closed in step 3.4): the caller gives
 *     `requestHeadersFor` the origin the request goes to, the environment and the approver (`KeyContext`), and this module stays without a store,
 *     an environment of its own or a network. With no origin (an address that has none) nothing is read: the environment is empty and the approver
 *     says no, whatever the caller passed. A header that names a variable the triple does not approve is omitted (`omitted`, reason
 *     `not-approved`); one that names a variable outside the provider's `envKey` is `not-allowed`; an approved variable that is unset or empty is
 *     `unset`; the value is never in `omitted` or in a message. The built-in providers have no `${NAME}` header, so no built-in request changes.
 *
 * Pure: no configuration store, no key store, no environment, no network. The import graph is src/providers and the registry, so the
 * compiled package can load it in a bare directory.
 */
// '../providers/index' and not '../providers': see providerRegistry.ts
import { DEFAULT_SUPPORTS, buildRequestHeaders, effectiveAuth, implementedProtocols, selectProtocol, skipsRateLimiter } from '../providers/index';
import type { AuthMode, OmittedHeader, ProtocolEntry } from '../providers/index';
import { providerFor, storedProtocolId } from './providerRegistry';

/** The version header of the Anthropic Messages API: a constant of the protocol (SCHEMA 4.1), not a field of the file. */
export const ANTHROPIC_VERSION = '2023-06-01';

/**
 * The entry of the provider for a stored protocol, or null: the provider is unknown (also a name like `constructor`), the stored value is
 * no stored protocol, or the provider does not offer that protocol (never another entry in its place, H3 of 3.3d).
 */
export function entryFor(providerId: string, stored: unknown): ProtocolEntry | null {
  const wanted = storedProtocolId(stored);
  const provider = wanted === null ? null : providerFor(providerId);
  if (provider === null || wanted === null) return null;
  return implementedProtocols(provider.protocols, 'cli').find((entry) => entry.protocol === wanted) ?? null;
}

/**
 * The address the file gives the provider for a stored protocol (the entry's `baseUrl`), or null when there is no such entry or the
 * address is empty. The user's overrides are not applied here: `resolveBaseUrl` applies them on top of this.
 */
export function defaultBaseUrlFor(providerId: string, stored: unknown): string | null {
  return entryFor(providerId, stored)?.baseUrl || null;
}

/**
 * The auth mode of the request to (provider, stored protocol). For a target the provider cannot serve (no entry) it is the mode of the
 * entry the provider STARTS ON (and `bearer` for a provider nobody declared): such a request is refused for its address, but the key check
 * that comes first in chat() must answer as it always did, and it did so by "does this provider need a key at all" (Ollama and the custom
 * endpoint do not, whatever protocol is stored).
 */
export function authModeFor(providerId: string, stored: unknown): AuthMode {
  const entry = entryFor(providerId, stored);
  if (entry !== null) return effectiveAuth(entry, providerFor(providerId)!.kind);
  const provider = providerFor(providerId);
  if (provider === null) return 'bearer';
  const first = selectProtocol(provider, { supports: DEFAULT_SUPPORTS }, 'cli', { carriesTools: false });
  return first === null ? 'bearer' : effectiveAuth(first, provider.kind);
}

/** Whether a request with this auth mode needs a key: the one predicate (E4). `none` and `bearer-optional` need none. */
export function keyRequired(auth: AuthMode): boolean {
  return !skipsRateLimiter(auth);
}

export interface SignedRequest {
  /** The auth mode of the entry (see `authModeFor`). */
  readonly auth: AuthMode;
  /** Every header of the request except `Content-Type`, ready to send. Frozen. Names keep the case of their source. */
  readonly headers: Readonly<Record<string, string>>;
  /** Headers left out of the request (an unsendable key, a header whose variable is not approved). Never carries a value. */
  readonly omitted: readonly OmittedHeader[];
}

/**
 * What a request needs to know to read an environment variable (SCHEMA 16.3): where it goes, the environment, and who approves a variable for
 * (provider, that origin). All three are ARGUMENTS: this module reads no store and no `process.env`. There is no default, so a caller that forgets
 * them does not compile.
 */
export interface KeyContext {
  /** The origin the request goes to (config/keyOrigin.ts `originOf`), null when its address has none: then no variable is read. */
  readonly origin: string | null;
  /** The environment variables a header or the key may be read from (the caller's `process.env`). */
  readonly env: { readonly [name: string]: string | undefined };
  /** Whether the triple (this provider, `origin`, the variable) is approved. Called only for a variable the provider's `envKey` lists. */
  readonly approve: (variable: string) => boolean;
}

/**
 * The headers of one request for (provider, stored protocol) with THIS key (a candidate key to check, or the one stored): the whole of
 * E1. A provider or protocol without an entry has no headers. `apiKey` of '' or null sends no auth header. `context` decides which `${NAME}`
 * placeholders of the entry's headers can be expanded (E9, closed in step 3.4).
 */
export function requestHeadersFor(providerId: string, stored: unknown, apiKey: string | null | undefined, context: KeyContext): SignedRequest {
  const auth = authModeFor(providerId, stored);
  const entry = entryFor(providerId, stored);
  const provider = providerFor(providerId);
  if (entry === null || provider === null) return Object.freeze({ auth, headers: Object.freeze({}), omitted: Object.freeze([]) });
  const built = buildRequestHeaders({
    entry,
    kind: provider.kind,
    envKey: provider.envKey,
    requestHeaders: provider.request.headers,
    key: apiKey,
    // E9: the environment and the approver are the caller's, for the origin of THIS request; without an origin nothing is read
    env: context.origin === null ? {} : context.env,
    approve: context.origin === null ? () => false : context.approve,
  });
  const headers: Record<string, string> = Object.fromEntries(Object.entries(built.headers));
  if (entry.protocol === 'anthropic' && !Object.keys(headers).some((name) => name.toLowerCase() === 'anthropic-version')) {
    headers['anthropic-version'] = ANTHROPIC_VERSION;
  }
  return Object.freeze({ auth, headers: Object.freeze(headers), omitted: Object.freeze(built.omitted.map((o) => Object.freeze({ ...o }))) });
}

/** The auth header the entry asks for but the request does not carry (the key cannot be sent: SCHEMA 4.5, reason `invalid-value`), or undefined. */
export function omittedAuthHeader(signed: Pick<SignedRequest, 'auth' | 'omitted'>): OmittedHeader | undefined {
  const name = signed.auth === 'x-api-key' ? 'x-api-key' : signed.auth === 'x-goog-api-key' ? 'x-goog-api-key' : signed.auth === 'none' ? null : 'authorization';
  return name === null ? undefined : signed.omitted.find((o) => o.header.toLowerCase() === name);
}
