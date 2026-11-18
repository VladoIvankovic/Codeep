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
 * provider A cannot be in a request to provider B. (The one thing read later is the
 * SENTENCE of a refusal: `keyNotConfigured` asks `keyMissingMessage` for the snapshot's
 * own provider and origin, which looks at the environment, the approvals and the key
 * store to say WHY there is no key. It decides nothing; the refusal itself was already
 * made from the snapshot.)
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
 * runs (3.3). It stays so in 3.5b, by ONE rule instead of a snapshot that carries `kind`, `quirks`, the limits and the rest: the file as the source of the providers is
 * replaced only when no run is going (step 3.5b), so nothing a request reads from the registry can change between two of its attempts.
 *
 * KEYS (step 3.4, SCHEMA 16). The snapshot carries the ORIGIN of its address (`originOf(baseUrl)`, config/keyOrigin.ts) and the key of (provider id, THAT origin) and of no
 * other origin: a stored key is sent only to the origin it was stored for (P2), so a provider whose address changed (in the providers file; until step 3.6a also by OPENAI_BASE_URL,
 * `customBaseUrl` or `ollamaUrl`) does not carry the key it had for its own address to the new one; a different origin needs the key asked for again. An address with
 * no origin (not http or https) has no key. An environment variable (an `envKey`, a `${NAME}` placeholder) is read for an APPROVED triple only (SCHEMA 16.3): `requestHeadersFor`
 * is given the origin, `process.env` and an approver (`isEnvReadable`: approved, and not withheld by the shell's own OPENAI_BASE_URL, review B-1 of 3.6a), which closed E9 of 3.3e.
 *
 * ANY VALID FILE (step 3.5a). The path of a request is the same for a provider a user wrote as for the 24 built-in ones (the clone proof, providers/wiring/clone.ts: 5,250 pairs
 * of a provider and its copy under another id make the same requests). What 3.5a added to this file:
 *   - N1  a request is signed by the entry that SENDS it. The snapshot also holds what the provider's `openai-responses` entry would send (`responses`: its own `auth` and
 *         `headers`, taken with the same key, origin, environment and approver), and `targetForEntry(target, selection.entry)` gives agentChat the target to sign a Responses
 *         turn with. The URL, the key, the origin and the body are not touched: a Responses entry is an upgrade only where it names the same ADDRESS as the chat entry
 *         (providerWire.ts `chooseEntry`, review C-1), so the address the turn goes to is the entry's own and still the snapshot's.
 *   - N3  `assertAuthHeaderSent` answers per cause (a key that cannot be sent: 400; a `${VAR}` header that replaces the auth header and whose variable is not approved or not
 *         set: 401 naming the variable, the address and what to do), and "key missing" is judged by `keyMissing` (config/providerRequest.ts): a header of the file that stands in for
 *         the key counts. A header that is NOT the auth header and had to be left out does not stop the request; `warnOmittedOnce` logs it once per process.
 *   - N4  ONE sentence for "no key for this (provider, origin)": `keyNotConfigured` asks `keyMissingMessage` (config/index.ts) with the snapshot's own provider and origin:
 *         a variable that is set and not approved, else a key stored for another origin, else "API key not configured" (config/keyApproval.ts `missingKeySentence`).
 *   - `Content-Type`: the file may not set it (the list of forbidden header names has `content-type` since 3.5a), so `requestHeaders` puts the one `Content-Type` and the snapshot's
 *         headers never hold a second.
 *   - After the independent review: the opt-in native Ollama transport is signed by the entry too (it was given neither the auth nor the headers; `/api/show` as well); the stored protocol
 *         a provider does not offer is an ApiError 400, not a bare Error that runAgent retried; the file's `request.body` is merged into every body the client builds, last, where each builder
 *         finishes its body (`withRequestBody`, config/providerRequest.ts; SCHEMA 4.6; not on the native Ollama transport, whose body is Ollama's own shape); the command a sentence tells the
 *         user to paste prints a placeholder instead of an address that is not plain (`approveCommand`); a model id from a file goes into the prompts on one line.
 *
 * THE FILE AS THE SOURCE (step 3.5b1). The one rule promised above is in place: the registry's source is replaced only when no tracked run is going (config/runTracker.ts; `chat`,
 * `runAgent`, `agentChat`, `agentChatFallback` and `planTasks` are the tracked runs), so nothing a request reads from the registry (`kind`, `quirks`, the limits, the wire) can change
 * between two of its attempts, and the snapshot still carries none of them. `providers.json` is the source when it exists (config/providerFile.ts, installed by config/providerReload.ts
 * at the start of the program); the saved (provider, protocol) pair is made coherent after every replacement, and by `applyProfile` and the fallback of `getCurrentProvider`
 * (config/selection.ts); a provider that has ONLY a Responses entry is `ProviderInfo.unusable`. The file is an untrusted source: nothing that decides what a key may be sent to
 * reads it (config/adoptionOrigin.ts, config/keyApproval.ts).
 *
 * DONE SINCE: `codeep provider list|show|add|import|remove|set-url` (3.5b2), the migration that writes the file (3.6a), `/provider` with `use <id> [protocol]` and `/model` from
 * `models.endpoint` (3.5c1). STILL TO COME: a running TUI that reads the file again (3.5c2); the wizard and the question "use the key of <other origin>?" / "move the key to the
 * new address?" (SCHEMA 16.1, step 3.5d): until then a key does not move.
 */

import { getApiKey, isEnvReadable, keyMissingMessage, withheldEnvReason } from '../config/index';
import { originOf } from '../config/keyOrigin';
import { approveCommand, shownName } from '../config/keyApproval';
import { identityNameFor } from '../config/identityName';
import { ollamaRootOf } from '../config/ollamaAddress';
import { entryFor, keyMissing, omittedAuthHeader, requestHeadersFor, requestHeadersForResponses } from '../config/providerRequest';
import type { SignedRequest } from '../config/providerRequest';
import { providerFor, providerInfo } from '../config/providerRegistry';
import { redirectRefusalSentence } from '../config/sameOriginFetch';
import type { RedirectRefusal, RedirectSubject } from '../config/sameOriginFetch';
import type { AuthMode, OmittedHeader, ProtocolEntry } from '../providers/index';
import { logger } from '../utils/logger';
import { ApiError, RedirectRefusedError } from './apiError';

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
  /**
   * The same request signed by the provider's `openai-responses` entry (`auth`, `headers`, `omitted`), or null when there is none or the stored protocol is not
   * `openai` (step 3.5a N1). Taken at the same moment, with the same key, origin, environment and approver as everything above, so a request that goes over the
   * Responses API (`targetForEntry`) is signed by the entry that sends it and reads no environment variable and no approval after the snapshot. Optional only so
   * that a test can build a target by hand; a snapshot always sets it.
   */
  readonly responses?: SignedRequest | null;
}

/**
 * Take the snapshot for `providerId` on `protocol` at `baseUrl`.
 *
 * The base URL is passed in because the callers work it out themselves (`resolveBaseUrl`: the provider's entry in the providers file; since step 3.6a
 * no setting moves it); the key is the one of (this provider, the origin of `baseUrl`), not for whichever provider is active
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
  const context = {
    origin,
    env: process.env,
    approve: (variable: string) => isEnvReadable(providerId, origin, variable),
  };
  const signed = requestHeadersFor(providerId, protocol, apiKey, context);
  // N1: the Responses entry signs its own requests. Only the OpenAI protocol can be upgraded to it (providerWire.ts chooseEntry).
  const responses = protocol === 'openai' ? requestHeadersForResponses(providerId, apiKey, context) : null;
  return Object.freeze({ providerId, protocol, baseUrl, origin, auth: signed.auth, apiKey, headers: signed.headers, omitted: signed.omitted, responses });
}

/**
 * The target to sign a request with, given the entry that SENDS it (step 3.5a N1, E10): `entry` is `selection.entry` of providerWire.ts, the entry the turn
 * goes over after the Responses upgrade. For a Responses entry the `auth`, `headers` and `omitted` are those of that entry (the snapshot's `responses`); for
 * every other entry, and for no entry, the target is returned as it is (the snapshot was taken for the entry of the stored protocol). The address, the key and
 * the origin never change: they are the snapshot's.
 */
export function targetForEntry(target: RequestTarget, entry: Pick<ProtocolEntry, 'protocol'> | null): RequestTarget {
  if (entry === null || entry.protocol !== 'openai-responses' || target.responses === undefined || target.responses === null) return target;
  return Object.freeze({ ...target, auth: target.responses.auth, headers: target.responses.headers, omitted: target.responses.omitted });
}

/**
 * The headers of a request to `target`, with `Content-Type` (E1, E7): the one place the six request builders get theirs from. It refuses,
 * before anything leaves, a request that would go without the auth header its entry asks for:
 *   - the entry needs a key and there is none, and no header of the file stands in for it (`API key not configured`, or the sentence that says why: see
 *     `keyNotConfigured`; an ApiError 401);
 *   - the auth header was left out for a reason (`assertAuthHeaderSent`): a key that cannot be sent (400), or a `${NAME}` header that replaces the auth header
 *     and whose variable is not approved or not set (401 naming the variable, the address and what to do).
 * The refusals come first, before any timer or abort listener of the caller exists (3.3e A-2). A header of the file other than the auth header that had to be
 * left out does not stop the request; it is logged once (`warnOmittedOnce`).
 */
export function requestHeaders(target: RequestTarget): Record<string, string> {
  if (keyMissing(target, target.apiKey)) throw keyNotConfigured(target);
  assertAuthHeaderSent(target, target);
  warnOmittedOnce(target.providerId, target.origin, target.auth, target.omitted);
  return { 'Content-Type': 'application/json', ...target.headers };
}

/**
 * The refusal of a request whose entry needs a key that is not there: an ApiError with status 401, the status the server would have answered
 * (3.14.0 sent the empty header and got that 401). It is NOT a bare Error: runAgent stops at once on a 4xx ApiError and retries every other
 * error, so a bare Error turned "I logged out and typed a prompt" into a retry loop (5 s + 10 s per iteration, 25 iterations) that ended with a
 * wrong "safety limit" text (3.3e review A-1). One function, so chat() (which checks first) and the header builder say it the same way.
 */
export function keyNotConfigured(target?: Pick<RequestTarget, 'providerId' | 'origin'>): ApiError {
  // N4 (the order is in keyApproval.ts `missingKeySentence`): a variable that is set but not approved for this address, else a key stored for ANOTHER origin of this
  // provider, else "API key not configured". The request's own provider and origin, never the active provider (nothing reads it after the snapshot). Every one is an
  // ApiError 401, or runAgent would retry it; the sentence names variables, addresses and commands, never a key or a value.
  if (target === undefined) return new ApiError('API key not configured', 401);
  try {
    return new ApiError(keyMissingMessage(target.providerId, target.origin), 401);
  } catch {
    return new ApiError('API key not configured', 401); // a store that cannot be asked gives the plain sentence, still an ApiError 401
  }
}

/**
 * Refuses a request whose entry asks for an auth header that the header builder had to leave out, with a sentence for each cause (step 3.5a N3). Never a value, and
 * no part of a key. `who` names the provider and the origin the request goes to (a sentence needs both to say what to approve); a caller without them gets the
 * same refusal in plain words.
 *   - `invalid-value`: the key (or the variable's value) holds a character that cannot be sent in an HTTP header: ApiError 400, the sentence 3.3e wrote.
 *   - `not-approved`: the file says the credential comes from `${VAR}` and the user has not approved VAR for this address: ApiError 401 that names VAR, the address and
 *     the command that approves it. 401 because the user, not the program, can mend it, and `runAgent` stops at once on a 4xx ApiError.
 *   - `unset`: the same, and VAR is not set (or is empty) in the environment: ApiError 401 that says to set it.
 *   - `not-allowed`: the header uses a variable the provider's `envKey` does not list. The loader refuses such a file, so this is a request nobody should be able to
 *     make: ApiError 400.
 * The stored key is NEVER used instead of a header the file said comes from the environment (SCHEMA 3, `auth`).
 */
export function assertAuthHeaderSent(signed: Pick<RequestTarget, 'auth' | 'omitted'>, who?: Pick<RequestTarget, 'providerId' | 'origin'>): void {
  const left = omittedAuthHeader(signed);
  if (left === undefined) return;
  // Names are cut where they are SHOWN (the loader checks the shape of a header or variable name, not its length); a name inside a COMMAND is never cut, or the
  // command could not work (review C-CV5). Never a value.
  const variable = shownName(left.variable);
  const header = shownName(left.header);
  const provider = who?.providerId ?? 'this provider';
  switch (left.reason) {
    case 'not-approved': {
      // approved but WITHHELD in this shell (review B-1 of 3.6a; verification VB-3): an approval would change nothing, so say why instead of advising one
      const withheld = who !== undefined ? withheldEnvReason(left.variable, who.origin) : null;
      if (withheld !== null) {
        throw new ApiError(`The ${header} header of ${provider} is read from ${variable}, which is not used for ${who?.origin ?? 'this address'}: ${withheld}. Unset it, change the address in providers.json, or run /login to store a key for this address.`, 401);
      }
      const how = who !== undefined && who.origin !== null
        ? `Approve it with \`${approveCommand(who.providerId, who.origin, left.variable)}\`.`
        : 'This provider has no http or https address to approve it for.';
      const where = who?.origin ? ` for ${who.origin}` : '';
      throw new ApiError(`The ${header} header of ${provider} is read from ${variable}, which is not approved${where}. ${how}`, 401);
    }
    case 'unset':
      throw new ApiError(`The ${header} header of ${provider} is read from ${variable}, which is not set (or is empty) in the environment${who?.origin ? ` (address ${who.origin})` : ''}. Set ${variable} and run again.`, 401);
    case 'not-allowed':
      throw new ApiError(`The ${header} header of ${provider} uses an environment variable that the provider does not list in its envKey, so it cannot be sent.`, 400);
    case 'invalid-value':
      // the value of a VARIABLE that fills the header holds the character: /login cannot help, the variable can (review D-1); a stored KEY keeps the 3.3e sentence
      if (left.variable !== '') {
        throw new ApiError(`The ${header} header of ${provider} is read from ${variable}, whose value holds a character that cannot be sent in an HTTP header. Fix ${variable} and run again.`, 400);
      }
      throw new ApiError('This API key cannot be used: it holds a character that cannot be sent in an HTTP header. Re-copy it and run /login to set it again.', 400);
  }
}

// ---------------------------------------------------------------- headers left out that are not the auth header

const REASONS: Readonly<Record<OmittedHeader['reason'], (variable: string, who: string) => string>> = {
  unset: (variable) => `${variable} is not set in the environment (or is empty)`,
  'not-approved': (variable, who) => `${variable} is not approved for this address${who}`,
  'not-allowed': () => 'it uses a variable the provider does not list in its envKey',
  'invalid-value': () => 'its value holds a character that cannot be sent in an HTTP header',
};

const warned = new Set<string>();

/** For tests: forget which omissions have been logged (the memory is per process). */
export function resetOmittedWarnings(): void {
  warned.clear();
}

/**
 * One `logger.warn` per process per (provider, header, reason) for a header of the file that had to be left out of a request and is not the auth header (the auth
 * header stops the request instead: `assertAuthHeaderSent`). The line names the provider, the header and the variable, never a value (SCHEMA 4.5: "a one-time
 * warning names the header and the variable"). The request goes out without the header.
 */
export function warnOmittedOnce(providerId: string, origin: string | null, auth: AuthMode, omitted: readonly OmittedHeader[]): void {
  const authLeft = omittedAuthHeader({ auth, omitted });
  for (const left of omitted) {
    if (left === authLeft) continue;
    const header = shownName(left.header);
    const key = JSON.stringify([providerId, header.toLowerCase(), left.reason]);
    if (warned.has(key)) continue;
    warned.add(key);
    const variable = left.variable === '' ? '' : shownName(left.variable);
    // a variable withheld in this shell gets the reason, never the approve hint (an approval would change nothing: verification VB-4)
    const withheld = left.reason === 'not-approved' && left.variable !== '' ? withheldEnvReason(left.variable, origin) : null;
    const hint = withheld !== null ? ` (not used here: ${withheld})` : left.reason === 'not-approved' && origin !== null ? ` (approve it with \`${approveCommand(providerId, origin, left.variable)}\`)` : '';
    logger.warn(`The ${header} header of ${providerId} was left out of the request: ${REASONS[left.reason](variable, origin ? ` ${origin}` : '')}${hint}.`);
  }
}

// ---------------------------------------------------------------- redirects that were not followed (step 3.5c2 O2)

/**
 * The provider a refused redirect names: its name as the registry gives it (the identity rule: the file's name on one line, else the id), its id, and the protocol
 * and address of the entry that SENT the request (`entry`; else the entry of `stored`, the stored protocol) for the `set-url` way out, which names `--protocol` when
 * the provider has more than one entry. Reads the registry only: the source is not replaced while a tracked run is going (config/runTracker.ts).
 */
export function redirectSubject(providerId: string, entry: Pick<ProtocolEntry, 'protocol' | 'baseUrl'> | null, stored?: unknown): RedirectSubject {
  const sent = entry ?? (stored === undefined ? null : entryFor(providerId, stored));
  return Object.freeze({
    name: identityNameFor(providerId, providerInfo(providerId)?.name),
    id: providerId,
    protocol: sent?.protocol ?? null,
    baseUrl: sent?.baseUrl ?? null,
    entries: providerFor(providerId)?.protocols.length ?? 0,
  });
}

/** The error of a refused redirect: the sentence of `redirectRefusalSentence` for `subject`, with the 3xx status. Never retried (api/apiError.ts). */
export function redirectRefusedError(subject: RedirectSubject, refusal: RedirectRefusal): RedirectRefusedError {
  return new RedirectRefusedError(redirectRefusalSentence(refusal, subject), refusal);
}

/** The same for a request of a snapshot: the provider of the target, the entry that sent it (`entry`, a Responses turn's own) or the entry of its stored protocol. */
export function targetRedirectRefused(target: Pick<RequestTarget, 'providerId' | 'protocol'>, refusal: RedirectRefusal, entry?: Pick<ProtocolEntry, 'protocol' | 'baseUrl'> | null): RedirectRefusedError {
  return redirectRefusedError(redirectSubject(target.providerId, entry ?? null, target.protocol), refusal);
}

/**
 * The base of Ollama's native API for a target on the OpenAI-compatible
 * address: the base URL without its trailing `/v1`. What the opt-in native
 * transport (`ollamaNativeApi`) is given in place of a second read of the
 * `ollamaUrl` setting.
 */
export function ollamaNativeBase(target: Pick<RequestTarget, 'baseUrl'>): string {
  return ollamaRootOf(target.baseUrl);
}
