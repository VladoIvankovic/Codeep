/**
 * Addresses and protocol selection (SCHEMA 3, 4.4, 4.6, 5, 8.3). Pure: no
 * environment, no file system, no network.
 */
import type { ClientId, ProtocolEntry, ProtocolId, ProviderKind, ResolvedModel } from './types';
import { isPlainObject } from './util';

/** What each client implements (SCHEMA 4.4). */
export const CLIENT_PROTOCOLS: Readonly<Record<ClientId, readonly ProtocolId[]>> = Object.freeze({
  cli: ['openai-chat', 'openai-responses', 'anthropic'],
  mac: ['openai-chat', 'openai-responses', 'anthropic', 'gemini'],
});

/** The four wire protocols (SCHEMA 3). */
export const PROTOCOL_IDS: readonly ProtocolId[] = ['openai-chat', 'openai-responses', 'anthropic', 'gemini'];

/** Whether a value is one of the four protocol names (SCHEMA 3). */
export function isProtocolId(value: unknown): value is ProtocolId {
  return typeof value === 'string' && (PROTOCOL_IDS as readonly string[]).includes(value);
}

/**
 * `origin(url)` (SCHEMA 16.1): lowercase scheme, `://`, lowercase host, `:port`
 * unless it is the default of the scheme (80 for http, 443 for https). null
 * when the text is not an absolute http(s) URL.
 */
export function origin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.origin.toLowerCase();
}

/** Whether two base URLs have the same origin (SCHEMA 5 step 4, 16.1). */
export function sameOrigin(a: string, b: string): boolean {
  const left = origin(a);
  return left !== null && left === origin(b);
}

/** Loopback hosts of SCHEMA 3: `localhost`, `127.0.0.0/8`, `::1`. Takes a URL hostname (brackets allowed). */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  const parts = host.split('.');
  if (parts.length !== 4 || parts[0] !== '127') return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/**
 * `baseUrl` normalization (SCHEMA 3): trailing `/` characters removed; for
 * `anthropic` a trailing `/v1` segment also removed (the client appends
 * `/v1/messages`). Works on the path only, never into the host. Other
 * protocols keep the URL as written.
 */
export function normalizeBaseUrl(url: string, protocol: ProtocolId): string {
  const schemeEnd = url.indexOf('://');
  const pathStart = schemeEnd === -1 ? -1 : url.indexOf('/', schemeEnd + 3);
  if (pathStart === -1) return url;
  const head = url.slice(0, pathStart);
  let path = url.slice(pathStart).replace(/\/+$/, '');
  if (protocol === 'anthropic' && path.endsWith('/v1')) path = path.slice(0, -3).replace(/\/+$/, '');
  return head + path;
}

/** The protocol entries a client implements, in file order (SCHEMA 5 step 1). */
export function implementedProtocols(
  protocols: readonly ProtocolEntry[],
  client: ClientId,
): ProtocolEntry[] {
  const known = CLIENT_PROTOCOLS[client] ?? [];
  return protocols.filter((p) => known.includes(p.protocol));
}

export interface SelectContext {
  /** The request carries tool definitions (agent turns). */
  carriesTools: boolean;
  /** The user's stored protocol choice (CLI: the `protocol` setting that `/provider use <id> <protocol>` writes; Mac setting). */
  userChoice?: string;
  /** Client kill switch for Responses (CLI `openaiWireApi=chat`, Mac `OpenAIWireAPI=chat`). */
  noResponses?: boolean;
  /**
   * Client "force" for Responses (CLI `openaiWireApi=responses`, SCHEMA 5: a client MAY offer it): step 4 does not ask for
   * `supports.responses`. EVERYTHING else of step 4 stays: the request carries tools, B is `openai-chat`, and an `openai-responses`
   * entry exists on the same origin as B. `noResponses` wins over `force`.
   */
  force?: boolean;
}

/**
 * `selectProtocol(provider, model, client, ctx)` (SCHEMA 5). Returns the chosen
 * entry, or null when the client implements none of the provider's protocols.
 *
 * 1. candidates: valid entries the client implements, in file order.
 * 2. base: candidates without `openai-responses`; if that is empty (a
 *    Responses-only provider) base = candidates and step 4 does not apply.
 * 3. B: `userChoice` if it names an entry of base, else the first base entry
 *    whose `preferredBy` has the client id, else the first base entry.
 * 4. Responses upgrade: `carriesTools`, B is `openai-chat`, an
 *    `openai-responses` entry exists, the model has `supports.responses` (or
 *    the client forces it: `force`), and `noResponses` is not set: the first
 *    `openai-responses` entry on the SAME origin as B; none on that origin
 *    means no upgrade.
 */
export function selectProtocol(
  provider: { readonly protocols: readonly ProtocolEntry[] },
  model: Pick<ResolvedModel, 'supports'>,
  client: ClientId,
  ctx: SelectContext,
): ProtocolEntry | null {
  const candidates = implementedProtocols(provider.protocols, client);
  if (candidates.length === 0) return null;
  const nonResponses = candidates.filter((p) => p.protocol !== 'openai-responses');
  const base = nonResponses.length > 0 ? nonResponses : candidates;
  const chosen =
    (typeof ctx.userChoice === 'string' ? base.find((p) => p.protocol === ctx.userChoice) : undefined) ??
    base.find((p) => Array.isArray(p.preferredBy) && p.preferredBy.includes(client)) ??
    (base[0] as ProtocolEntry);
  if (
    nonResponses.length > 0 &&
    ctx.carriesTools &&
    chosen.protocol === 'openai-chat' &&
    (model.supports.responses === true || ctx.force === true) &&
    ctx.noResponses !== true
  ) {
    const upgrade = candidates.find((p) => p.protocol === 'openai-responses' && sameOrigin(p.baseUrl, chosen.baseUrl));
    if (upgrade) return upgrade;
  }
  return chosen;
}

/**
 * Whether native tool definitions are sent (SCHEMA 5, last paragraph): iff the
 * protocol entry has `nativeTools` (default true), the model `supports.tools`,
 * and not (the protocol in use is `openai-chat` and `supports.toolsOnChat` is
 * false). Pass the entry that is actually used, after any Responses upgrade.
 */
export function usesNativeTools(entry: Pick<ProtocolEntry, 'protocol' | 'nativeTools'>, model: Pick<ResolvedModel, 'supports'>): boolean {
  if (entry.nativeTools === false) return false;
  if (!model.supports.tools) return false;
  if (entry.protocol === 'openai-chat' && !model.supports.toolsOnChat) return false;
  return true;
}

/** `request.body` keys the client owns (SCHEMA 4.6): ignored with a warning. */
export const RESERVED_BODY_KEYS: readonly string[] = [
  'model', 'messages', 'input', 'contents', 'system', 'systemInstruction', 'tools', 'tool_choice', 'stream',
];

/** Keys that are never copied (SCHEMA 4.6, 18). */
export const DANGEROUS_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

export interface BodyMerge {
  body: Record<string, unknown>;
  /** Keys that were not applied: reserved or dangerous. The caller shows one warning. */
  ignored: string[];
}

/**
 * Shallow merge of `request.body` into the body the client built (SCHEMA 4.6):
 * own enumerable keys of `extra` replace the client's value, except the
 * reserved keys and `__proto__`, `constructor`, `prototype`. Values are used by
 * reference (shallow): a nested object in the result IS the one in the provider's
 * `request.body`, so do not edit the result in place below the top level. `body`
 * is not modified. Reasoning fields (`reasoningFields`) are NOT merged with this:
 * the Gemini and Responses shapes are nested and need a deep merge into the
 * client's `generationConfig` / `reasoning` (SCHEMA 12.2).
 */
export function mergeRequestBody(body: Record<string, unknown>, extra: unknown): BodyMerge {
  const out: Record<string, unknown> = { ...body };
  const ignored: string[] = [];
  if (!isPlainObject(extra)) return { body: out, ignored };
  for (const key of Object.keys(extra)) {
    if (RESERVED_BODY_KEYS.includes(key) || DANGEROUS_KEYS.includes(key)) {
      ignored.push(key);
      continue;
    }
    Object.defineProperty(out, key, { value: extra[key], enumerable: true, writable: true, configurable: true });
  }
  return { body: out, ignored };
}

/** Base of the native Ollama API: `baseUrl` without a trailing `/v1` (SCHEMA 6, `ollama`). */
export function ollamaNativeRoot(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed;
}

export interface ModelsRequest {
  url: string;
  /**
   * The origin rule of SCHEMA 8.3: the provider's credentials MAY go to this URL, the key AND the `${NAME}` placeholder
   * headers of the protocol (an expanded `${KEY}` is the key). One decision for both: true for a path (same host),
   * for an absolute URL only when its origin is the origin of one of the provider's `baseUrl`s. When false, send
   * neither the auth header nor any header that references a variable.
   *
   * It is an ADDITIONAL condition, never a replacement for the origin approval of 16.3 or the origin binding of 16.1
   * (SCHEMA 8.3, B.1). This module only DECIDES; it builds no headers. The caller applies the decision to
   * `buildRequestHeaders` together with those two rules, where `target` is `origin(url)`:
   *   `approve: (v) => sendCredentials && <approval of the triple (provider id, target, v) from 16.3>`
   *   `key: sendCredentials ? <key stored for the TARGET origin, or the env key approved for it> : null`
   * and not `approve: () => sendCredentials` (for a path that is always true: every `envKey` variable would be
   * expanded unapproved) nor the key of the selected protocol when the URL's origin is another one of the provider's.
   * The plain headers, `HTTP-Referer` and `X-Title`, are not credentials and go either way. protocol.test.ts pins
   * the recipe with a real approver.
   */
  sendCredentials: boolean;
}

/**
 * URL of the model list (SCHEMA 8.3): a path starting with `/` is appended to
 * the protocol's `baseUrl` (to the native root for `kind: ollama`); an absolute
 * `http(s)://` URL is used as is, and the credentials (key and `${NAME}` headers)
 * may go only to an origin that is the origin of one of the provider's `baseUrl`s
 * (`sendCredentials`: a necessary condition, not a grant; 16.1 and 16.3 still decide
 * which key and which variables). Concatenation, never URL resolution.
 */
export function modelsRequest(
  provider: { readonly kind: ProviderKind; readonly protocols: readonly ProtocolEntry[] },
  entry: Pick<ProtocolEntry, 'baseUrl'>,
  endpoint: string,
): ModelsRequest {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    const target = origin(endpoint);
    const known = target !== null && provider.protocols.some((p) => origin(p.baseUrl) === target);
    return { url: endpoint, sendCredentials: known };
  }
  const root = provider.kind === 'ollama' ? ollamaNativeRoot(entry.baseUrl) : entry.baseUrl;
  return { url: root + endpoint, sendCredentials: true };
}

