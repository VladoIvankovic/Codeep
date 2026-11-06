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
 * SHAPE. The five fields are the MINIMUM step 3.2 needs: one provider, one
 * wire protocol of two, one header style of two, one address, one key. They
 * are today's values, and the type is deliberately narrower than what the
 * providers.json schema (snapshots/v4/phase3/SCHEMA.md) describes: src/providers
 * has no such type, `ProtocolId` is four wire protocols ('openai-chat',
 * 'openai-responses', 'anthropic', 'gemini') where the callers here still
 * choose between 'openai' and 'anthropic', and `AuthMode` has five values where
 * they have two header styles.
 *
 * STEP 3.3 MUST WIDEN IT, not just map into it:
 *   - `protocol` and `authHeader` have to carry gemini, openai-responses, and
 *     the header modes `none`, `bearer-optional` and `x-goog-api-key`, plus
 *     request headers with `${NAME}` placeholders (SCHEMA 3, 4.5, 4.6).
 *   - `apiKey` has to be the key stored for (provider id, origin of `baseUrl`)
 *     (SCHEMA 16.1: a stored key is sent only to the origin it was stored for),
 *     and an environment variable (an `envKey`, a `${NAME}`) may be read only
 *     for an approved triple (provider id, origin, variable) (SCHEMA 16.3).
 *     src/providers/headers.ts requires that approval as an input for exactly
 *     this reason; do not bypass it.
 *   - The snapshot then also has to remember which origin the key is bound to.
 *
 * WHAT THIS DOES TODAY, and is not the target design: `snapshotRequestTarget`
 * looks the key up by PROVIDER ID alone (`getApiKey(providerId)`), as 3.x did,
 * and takes whatever base URL its caller worked out. That is what makes the
 * snapshot consistent (one provider's key never goes to another provider's
 * address by way of a switch in mid-request); it does not make the key safe for
 * an address the provider does not own. A base URL that differs from the
 * provider's own origin (OPENAI_BASE_URL, a custom endpoint, `ollamaUrl`)
 * therefore still receives that provider's stored key today, and under 4.0 it
 * must NOT inherit it: a different origin needs the key asked for again
 * (SCHEMA 16.1), never a silent reuse.
 */

import { getApiKey } from '../config/index';
import { getProviderAuthHeader } from '../config/providers';
import { providerInfo } from '../config/providerRegistry';

export interface RequestTarget {
  /** The provider the request is for: what the key, URL and header belong to. */
  readonly providerId: string;
  /** The wire protocol of the request body and path. */
  readonly protocol: 'openai' | 'anthropic';
  /** Base URL, without the endpoint path. */
  readonly baseUrl: string;
  /** How the key is sent: `Authorization: Bearer <key>` or `x-api-key: <key>`. */
  readonly authHeader: 'Bearer' | 'x-api-key';
  /** The key for THIS provider; '' when there is none (and the provider needs none: 'ollama' stands in). */
  readonly apiKey: string;
}

/**
 * Take the snapshot for `providerId` on `protocol` at `baseUrl`.
 *
 * Today's behaviour, not the design to copy (see SHAPE above): the base URL is
 * passed in because the callers still work it out themselves (user overrides
 * for Ollama, a custom endpoint and OPENAI_BASE_URL are applied by
 * `resolveBaseUrl`; the Anthropic table lookup is `getProviderBaseUrl`), and the
 * key and the header are looked up here by provider id, not for whichever
 * provider is active and not for the origin of `baseUrl`. Step 3.3 replaces
 * that lookup: the key must be the one stored for the origin of `baseUrl`
 * (SCHEMA 16.1), an environment key is read only for an approved triple
 * (SCHEMA 16.3), and a base URL that is not the provider's own origin does not
 * get the stored key without asking again.
 */
export function snapshotRequestTarget(
  providerId: string,
  protocol: 'openai' | 'anthropic',
  baseUrl: string,
): RequestTarget {
  return Object.freeze({
    providerId,
    protocol,
    baseUrl,
    authHeader: getProviderAuthHeader(providerId, protocol),
    // The literal 'ollama' is the 3.x stand-in key for a provider that needs none (SCHEMA 21 #12, step 3.3d); only WHICH providers need none moved to the registry
    apiKey: getApiKey(providerId) || (providerInfo(providerId)?.noApiKey === true ? 'ollama' : ''),
  });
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
