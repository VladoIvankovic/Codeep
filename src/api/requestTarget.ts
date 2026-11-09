/**
 * Where a request goes, and with which key — decided once (4.0 security
 * round, point 4).
 *
 * A request used to be assembled from the CURRENT configuration at every
 * step: chat() took the key once, but chatOpenAI re-read `config.get('provider')`,
 * the base URL and the auth header on every call — so on every retry of
 * `withRetry`. Switching provider with `/provider` while the first attempt
 * was failing sent the second attempt, still carrying provider A's key, to
 * provider B's address. Likewise a second request inside one agent turn (the
 * text-tool fallback after a rejected tools request) and the usage a stream
 * recorded at its end.
 *
 * The cure is one value, resolved at the start of the entry (chat(),
 * agentChat(), the task planner) and handed to every attempt and every
 * request builder below it. After that nothing in an attempt reads the active
 * provider, the key store or the URL settings again: the URL, the header and
 * the key of one request all come from the same snapshot, and the key of
 * provider A cannot be in a request to provider B.
 *
 * SHAPE (step 3.3e). One provider, one stored protocol of two (`openai`, `anthropic`: the names 3.x keeps in its settings; the
 * entry of the provider's file for it is found through the registry, src/config/providerRequest.ts), one address, one key, and now
 * also HOW the request is signed: the entry's `auth` mode and the headers, built once by `buildRequestHeaders` (src/providers/headers.ts)
 * when the snapshot is taken. The six places that used to assemble headers by hand (chatOpenAI, chatAnthropic, the native agent turn,
 * the text-tool turn, the planner) take them from `requestHeaders(target)` (the snapshot's headers plus `Content-Type`, and the refusals
 * below) and build nothing themselves; the sixth, the key check (`validateApiKey`), signs the CANDIDATE key it was handed with
 * `requestHeadersFor`, because it checks a key that is not stored yet.
 *
 * KIND (step 3.3f). What the CLI does differently per kind of provider (OpenRouter's body fields and cost, Ollama's transport, Google's token rule) is read from the
 * registry by the id in the snapshot (`providerKind`, src/config/providerRegistry.ts), NOT carried in it: the source of the providers does not change while a process
 * runs (3.3). LIMIT FOR STEP 3.5: when provider files can be loaded again in the middle of a run, the snapshot has to carry the `kind` of the provider it was taken for,
 * like its address and key, or a reload between two attempts of one request could change what an attempt does.
 *
 * KEYS (step 3.4, SCHEMA 16). The snapshot carries the ORIGIN of its address (`originOf(baseUrl)`, config/keyOrigin.ts) and the key of (provider id, THAT origin) and of no
 * other origin: a stored key is sent only to the origin it was stored for (P2), so a provider whose address was overridden (OPENAI_BASE_URL for `openai`, `customBaseUrl` of
 * the custom endpoint, `ollamaUrl`) does not carry the key it had for its own address to the new one; a different origin needs the key asked for again (L12 words that:
 * "A key is stored for <id> at <other origin>, not for <origin>. Run /login ..."; an ApiError 401 like "API key not configured", or runAgent would retry it). An address with
 * no origin (not http or https) has no key. An environment variable (an `envKey`, a `${NAME}` placeholder) is read for an APPROVED triple only (SCHEMA 16.3): `requestHeadersFor`
 * is given the origin, `process.env` and an approver (`isEnvApproved`), which closes E9 of 3.3e; the built-in providers have no `${NAME}` header, so no request of theirs changed.
 *
 * STILL TO COME (step 3.5), neither reachable with the 24 built-ins:
 *   - The Responses entry of a provider has its own `auth` and `headers` in a file; the snapshot carries those of the entry of the STORED protocol (`openai-chat`), which is
 *     right for all 24 built-ins because their Responses entry has the same ones (E10). Step 3.5 must carry the headers of the entry in USE (`selection.entry`) before it lets
 *     a file make them differ.
 *   - `requestHeaders` puts `Content-Type` first and spreads the snapshot's headers after it, and the header builder forbids `host`, `content-length`, `transfer-encoding` and
 *     `connection` but not `content-type`: a file with `"content-type"` would send two keys that differ only in case (fetch folds them into "application/json, text/plain").
 *     Drop the default when the snapshot has one, or forbid the name.
 *   - `assertAuthHeaderSent` answers with the sentence about a character in the key whatever the reason the auth header was left out; a `${VAR}` that is not approved or not set is
 *     a different cause (`not-approved`, `unset`) and needs its own sentence.
 *   - The question "use the key of <other origin>?" and moving a key to a new origin (SCHEMA 16.1) are the user's, in the /provider flow (3.5); until then a key does not move.
 */

import { getApiKey, isEnvApproved, storedKeyOrigins } from '../config/index';
import { originOf } from '../config/keyOrigin';
import { keyRequired, omittedAuthHeader, requestHeadersFor } from '../config/providerRequest';
import type { AuthMode, OmittedHeader } from '../providers/index';
import { ApiError } from './apiError';

export interface RequestTarget {
  /** The provider the request is for: what the key, URL and header belong to. */
  readonly providerId: string;
  /** The stored protocol of the request: the 3.x name, the wire protocol of the body and path. */
  readonly protocol: 'openai' | 'anthropic';
  /** Base URL, without the endpoint path. */
  readonly baseUrl: string;
  /**
   * How the key is sent, as the entry of the provider's file says (`bearer`, `x-api-key`, `x-goog-api-key`, `none`, `bearer-optional`).
   * `none` and `bearer-optional` need no key (the one predicate: `keyRequired`).
   */
  readonly auth: AuthMode;
  /**
   * The origin of `baseUrl` (config/keyOrigin.ts `originOf`): the origin the key is bound to. Null when the address has none (then there is no key).
   * The key below is the key of (providerId, THIS origin) and of no other origin (SCHEMA 16.1, P2).
   */
  readonly origin: string | null;
  /** The key for (this provider, this origin); '' when there is none. No stand-in key (SCHEMA 21 #12): a provider that needs none sends none. */
  readonly apiKey: string;
  /**
   * Every header of the request EXCEPT `Content-Type`, ready to send (E1): the auth header, `anthropic-version` on the Anthropic protocol, the
   * headers of the entry and of the provider's `request`. Frozen.
   */
  readonly headers: Readonly<Record<string, string>>;
  /** Headers the entry asks for that this request does not carry (an unsendable key: `invalid-value`). Never a value. */
  readonly omitted: readonly OmittedHeader[];
}

/**
 * Take the snapshot for `providerId` on `protocol` at `baseUrl`.
 *
 * The base URL is passed in because the callers work it out themselves (the user's overrides for Ollama, a custom endpoint and
 * OPENAI_BASE_URL are applied by `resolveBaseUrl`); the key is the one of (this provider, the origin of `baseUrl`), not for whichever provider is active
 * and not for another origin of this one (step 3.4); the auth mode and the headers are the registry's entry for (provider, protocol). Never
 * throws for an unknown provider or one of Object.prototype's names: it has no entry, so no headers (the caller refuses it for its address).
 */
export function snapshotRequestTarget(
  providerId: string,
  protocol: 'openai' | 'anthropic',
  baseUrl: string,
): RequestTarget {
  const origin = originOf(baseUrl);
  const apiKey = getApiKey(providerId, origin);
  const signed = requestHeadersFor(providerId, protocol, apiKey, {
    origin,
    env: process.env,
    approve: (variable) => isEnvApproved(providerId, origin, variable),
  });
  return Object.freeze({ providerId, protocol, baseUrl, origin, auth: signed.auth, apiKey, headers: signed.headers, omitted: signed.omitted });
}

/**
 * The headers of a request to `target`, with `Content-Type` (E1, E7): the one place the six request builders get theirs from. It refuses,
 * before anything leaves, a request that would go without the auth header its entry asks for:
 *   - the entry needs a key and there is none (`API key not configured`, the sentence chat() has always used, as an ApiError 401: see `keyNotConfigured`);
 *   - the key cannot be sent (the header builder left it out: a control character, DEL, a character above U+00FF): an ApiError 400 that
 *     names no part of the key. chat() and the key check refuse the keys `describeUnsendableKey` knows first, with their own sentence.
 */
export function requestHeaders(target: RequestTarget): Record<string, string> {
  if (keyRequired(target.auth) && target.apiKey === '') throw keyNotConfigured(target);
  assertAuthHeaderSent(target);
  return { 'Content-Type': 'application/json', ...target.headers };
}

/**
 * The refusal of a request whose entry needs a key that is not there: an ApiError with status 401, the status the server would have answered
 * (3.14.0 sent the empty header and got that 401). It is NOT a bare Error: runAgent stops at once on a 4xx ApiError and retries every other
 * error, so a bare Error turned "I logged out and typed a prompt" into a retry loop (5 s + 10 s per iteration, 25 iterations) that ended with a
 * wrong "safety limit" text (3.3e review A-1). One function, so chat() (which checks first) and the header builder say it the same way.
 */
export function keyNotConfigured(target?: Pick<RequestTarget, 'providerId' | 'origin'>): ApiError {
  // L12: a key stored for ANOTHER origin of this provider (an overridden address, usually) is a different message from "no key at all". Both are
  // ApiError 401 (a bare Error would be retried by runAgent). The names of the origins are in the message, never a key.
  if (target !== undefined && target.origin !== null) {
    try {
      const other = storedKeyOrigins(target.providerId).find((origin) => origin !== target.origin);
      if (other !== undefined) {
        return new ApiError(`A key is stored for ${target.providerId} at ${other}, not for ${target.origin}. Run /login to store one for this address.`, 401);
      }
    } catch { /* the plain sentence below */ }
  }
  return new ApiError('API key not configured', 401);
}

/** Refuses (ApiError 400, no part of the key in the text) a request whose entry asks for an auth header that the header builder had to leave out. */
export function assertAuthHeaderSent(signed: Pick<RequestTarget, 'auth' | 'omitted'>): void {
  if (omittedAuthHeader(signed) !== undefined) {
    throw new ApiError('This API key cannot be used: it holds a character that cannot be sent in an HTTP header. Re-copy it and run /login to set it again.', 400);
  }
}

/**
 * The base of Ollama's native API for a target on the OpenAI-compatible
 * address: the base URL without its trailing `/v1`. What the opt-in native
 * transport (`ollamaNativeApi`) is given in place of a second read of the
 * `ollamaUrl` setting.
 */
export function ollamaNativeBase(target: Pick<RequestTarget, 'baseUrl'>): string {
  return target.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}
