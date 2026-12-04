/**
 * The model list of a provider fetched from its `models.endpoint` (Codeep 4.0, phase 3, step 3.5c1 O7; SCHEMA 8.3, 6).
 *
 * One way for every provider: WHERE the request goes, HOW it is signed and WHAT the answer looks like are decided by the provider's entry and its `kind`, never by
 * its name. Until 3.5c1 `/model` had four flows (OpenRouter by kind, ModelScope and custom by id, Ollama by kind), each with its own address and its own headers.
 *
 *   - The address is `modelsRequest` (providers/protocol.ts): a path is appended to the `baseUrl` of the SELECTED entry (the native root for `kind: ollama`), an
 *     absolute URL is used as is and credentials may go only to an origin of one of the provider's entries (`sendCredentials`).
 *   - The entry that SIGNS (its auth scheme and headers, SCHEMA 8.3): for a path the selected entry; for an absolute URL the selected entry when it has the URL's
 *     origin, else the first entry in file order that has it; at a foreign origin the selected entry, with no key and no `${NAME}` header (only its plain headers).
 *   - The key and the approver are INPUTS. The caller applies the binding recipe of SCHEMA 16.3 (pinned in providers/protocol.test.ts): the key is
 *     `sendCredentials ? <the key of (provider, origin of the URL)> : none`, and `approve(v) = sendCredentials && <16.3 approval of (provider, origin of the URL, v)>`.
 *     This module gates both once more on `sendCredentials`, so a foreign origin gets neither whatever the caller passes.
 *   - The answer by `kind`: `generic` and `google` `{data:[{id}]}`; `openrouter` the same plus `name`, `context_length`, `pricing` (shown, never used as a limit:
 *     SCHEMA 20 #13); `ollama` `{models:[{name,size}]}`.
 *   - What comes back is data of a remote server (3.5a C3): an id is kept only when it has 1 to 200 characters and no white space, control or invisible character;
 *     names and descriptions go through `oneLine` and `safeText`; an id equal to a listed entry that is `hidden` or has `replacedBy` is not offered (SCHEMA 8.2);
 *     duplicates are dropped; at most 5000 ids and 8 MB are read. Every id left out is counted.
 *   - Timeouts: 5 s, OpenRouter 10 s (SCHEMA 8.3). A cache of 5 minutes for `kind: openrouter` only, only for a list that was fetched, keyed by (provider, URL,
 *     signing protocol, whether credentials went along); `resetModelListCache` empties it when keys or the installed source change.
 *
 * Pure in the sense of the package proof: no configuration store, no key store, no keychain, no `process.env` (the environment is an argument), and the network
 * only through the helper of every provider request (config/sameOriginFetch.ts, since step 3.5c2) with the `fetch` the caller passes (the global one by default).
 * The imports are src/providers, the registry's request signer, the one-line helper and that helper, so the compiled package can run it in a bare directory.
 */
import { isHiddenEntry, modelsRequest, origin, safeText } from '../providers/index';
import type { ModelEntry, ProtocolEntry, ProviderConfig, ProviderKind } from '../providers/index';
import { oneLine } from './identityName';
import { requestHeadersForEntry } from './providerRequest';
import { MAX_PROVIDER_REDIRECTS, sameOriginFetch } from './sameOriginFetch';
import type { RedirectRefusal, SameOriginFetchImpl, SameOriginResult } from './sameOriginFetch';

/** How long a model list may take (SCHEMA 8.3: CLI 5 s, OpenRouter 10 s). */
export const MODEL_LIST_TIMEOUT_MS = 5_000;
export const OPENROUTER_MODEL_LIST_TIMEOUT_MS = 10_000;
/** How long a fetched OpenRouter list is kept (SCHEMA 8.3). */
export const MODEL_LIST_CACHE_MS = 5 * 60 * 1000;
/** At most this many fetched ids are offered; the rest are counted. */
export const MAX_FETCHED_MODELS = 5000;
/** A longer answer is not read. */
export const MAX_MODEL_LIST_BYTES = 8 * 1024 * 1024;
/** The longest fetched id that is kept (SCHEMA rev D line of step 3.5c1). */
export const MAX_MODEL_ID_LENGTH = 200;

/** Where one model-list request goes and which entry signs it. */
export interface ModelListTarget {
  readonly url: string;
  /** The origin of `url` (SCHEMA 16.1), null when it has none. */
  readonly origin: string | null;
  /** SCHEMA 8.3: the key and the `${NAME}` headers MAY go to this URL (a path, or an origin of the provider). A necessary condition, never a grant. */
  readonly sendCredentials: boolean;
  /** The entry whose auth scheme and headers the request carries. */
  readonly signer: ProtocolEntry;
  readonly timeoutMs: number;
}

/** The timeout of a model list of this kind. */
export function modelListTimeoutMs(kind: ProviderKind): number {
  return kind === 'openrouter' ? OPENROUTER_MODEL_LIST_TIMEOUT_MS : MODEL_LIST_TIMEOUT_MS;
}

const isAbsolute = (endpoint: string): boolean => endpoint.startsWith('http://') || endpoint.startsWith('https://');

/** The request of the model list of `provider` over the SELECTED entry (the entry of the stored protocol) for its `models.endpoint`. */
export function modelListTarget(provider: ProviderConfig, selected: ProtocolEntry, endpoint: string): ModelListTarget {
  const request = modelsRequest(provider, selected, endpoint);
  const target = origin(request.url);
  let signer = selected;
  if (isAbsolute(endpoint) && request.sendCredentials && origin(selected.baseUrl) !== target) {
    // the auth scheme and the headers of the entry whose baseUrl has the endpoint's origin: the first one in file order (z.ai and deepseek have two on one origin)
    signer = provider.protocols.find((entry) => origin(entry.baseUrl) === target) ?? selected;
  }
  return Object.freeze({ url: request.url, origin: target, sendCredentials: request.sendCredentials, signer, timeoutMs: modelListTimeoutMs(provider.kind) });
}

export interface ModelListHeaders {
  /** Every header of the GET; never `Content-Type` (there is no body). */
  readonly headers: Readonly<Record<string, string>>;
  /** Whether the key or an expanded `${NAME}` header went along (part of the cache key). */
  readonly credentialsSent: boolean;
}

const sortedJson = (headers: Readonly<Record<string, string>>): string => JSON.stringify(Object.keys(headers).sort().map((name) => [name, headers[name]]));

/**
 * The headers of the request: `signer` signs it with `key` and `approve` (the caller's recipe, see the header of this file), both gated on `sendCredentials` here too.
 * Nothing else is added (SCHEMA 8.3: the auth header of the entry plus its headers; `request.headers` and `anthropic-version` come with the signer).
 */
export function modelListHeaders(
  provider: ProviderConfig,
  target: ModelListTarget,
  key: string | null,
  approve: (variable: string) => boolean,
  env: { readonly [name: string]: string | undefined },
): ModelListHeaders {
  const allowed = target.sendCredentials;
  const signed = requestHeadersForEntry(provider, target.signer, allowed ? key : null, { origin: target.origin, env, approve: (variable) => allowed && approve(variable) });
  const bare = requestHeadersForEntry(provider, target.signer, null, { origin: target.origin, env: {}, approve: () => false });
  const headers: Record<string, string> = { ...signed.headers };
  return Object.freeze({ headers: Object.freeze(headers), credentialsSent: sortedJson(signed.headers) !== sortedJson(bare.headers) });
}

/** One model of a fetched list, ready to show: an id that passed the rules, a display name ('' when the server gave none or it is the id) and a description. */
export interface FetchedModel {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface CleanedList {
  readonly models: readonly FetchedModel[];
  /** Ids left out because they are not usable as an id (empty, longer than 200, white space, control or invisible characters, not a string). */
  readonly unusable: number;
  readonly duplicates: number;
  /** Ids equal to a listed entry that is hidden or replaced (SCHEMA 8.2). */
  readonly hidden: number;
  /** Ids beyond the first `MAX_FETCHED_MODELS`. */
  readonly beyondCap: number;
}

/** Whether a fetched value can be a model id: a string of 1 to 200 characters without white space, control or invisible characters (3.5a F-1; SCHEMA rev D line 4). */
export function isUsableModelId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const length = Array.from(value).length;
  if (length < 1 || length > MAX_MODEL_ID_LENGTH) return false;
  if (/\s/u.test(value)) return false;
  // characters that draw nothing (default-ignorable, the Hangul fillers, the Braille blank): an id holding one looks like another id (step 3.5c1 review B-2)
  if (/[\p{Default_Ignorable_Code_Point}\u115F\u1160\u2800\u3164\uFFA0]/u.test(value)) return false;
  return safeText(value, Number.MAX_SAFE_INTEGER) === value;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Display text of a remote server: one line, terminal-safe, at most `max` characters. */
function shown(value: unknown, max: number): string {
  return typeof value === 'string' ? safeText(oneLine(value, max), max) : '';
}

/** The price and the context of an OpenRouter entry, for the picker only (never a limit: SCHEMA 20 #13). */
function openRouterFacts(entry: Record<string, unknown>): string[] {
  const out: string[] = [];
  const pricing = isRecord(entry.pricing) ? entry.pricing : null;
  const perMillion = (value: unknown): number | null => {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : typeof value === 'number' ? value : NaN;
    return Number.isFinite(n) && n >= 0 ? n * 1_000_000 : null;
  };
  const input = pricing ? perMillion(pricing.prompt) : null;
  const output = pricing ? perMillion(pricing.completion) : null;
  if (input !== null && output !== null) out.push(`$${input.toFixed(2)} in / $${output.toFixed(2)} out per 1M`);
  const context = entry.context_length;
  if (typeof context === 'number' && Number.isInteger(context) && context > 0) out.push(`${Math.round(context / 1000)}K ctx`);
  return out;
}

/** The entries of an answer by `kind` (SCHEMA 8.3), or null when the answer has not that shape. */
export function modelListEntries(kind: ProviderKind, body: unknown): readonly unknown[] | null {
  if (!isRecord(body)) return null;
  const list = kind === 'ollama' ? body.models : body.data;
  return Array.isArray(list) ? list : null;
}

/** The fetched entries as models to offer: cleaned, without hidden or replaced ids of the list, without duplicates, at most `MAX_FETCHED_MODELS`; the rest counted. */
export function cleanModelList(kind: ProviderKind, entries: readonly unknown[], listed: readonly ModelEntry[]): CleanedList {
  const hiddenIds = new Set(listed.filter((entry) => isHiddenEntry(entry)).map((entry) => entry.id));
  const seen = new Set<string>();
  const models: FetchedModel[] = [];
  let unusable = 0;
  let duplicates = 0;
  let hidden = 0;
  let beyondCap = 0;
  for (const entry of entries) {
    const id = isRecord(entry) ? (kind === 'ollama' ? entry.name : entry.id) : undefined;
    if (!isRecord(entry) || !isUsableModelId(id)) { unusable++; continue; }
    if (hiddenIds.has(id)) { hidden++; continue; }
    if (seen.has(id)) { duplicates++; continue; }
    if (models.length >= MAX_FETCHED_MODELS) { beyondCap++; continue; }
    seen.add(id);
    if (kind === 'openrouter') {
      const name = shown(entry.name, 80);
      const description = [shown(entry.description, 80), ...openRouterFacts(entry)].filter((part) => part !== '').join(' · ');
      models.push(Object.freeze({ id, name: name === id ? '' : name, description }));
    } else {
      models.push(Object.freeze({ id, name: '', description: '' }));
    }
  }
  return Object.freeze({ models: Object.freeze(models), unusable, duplicates, hidden, beyondCap });
}

/** What a fetch answered: the cleaned list, or why there is none (a few words, never text of the server). */
export type ModelListResult =
  | { readonly ok: true; readonly list: CleanedList; readonly fromCache: boolean }
  | { readonly ok: false; readonly reason: string };

/** The fetch a model list is sent with: the one every provider request goes through (config/sameOriginFetch.ts; here a GET with no body and a timeout signal). */
export type ModelListFetch = SameOriginFetchImpl;

/** The redirects of one model list that are followed (same origin only): the limit of every provider request since step 3.5c2. */
export const MAX_MODEL_LIST_REDIRECTS = MAX_PROVIDER_REDIRECTS;

/** The reason of an answer that holds no model at all (an Ollama with nothing pulled says this). */
export const EMPTY_LIST_REASON = 'the list is empty';

/** Reads at most `max` bytes of the answer; null when it is longer. */
async function readCapped(response: Response, max: number): Promise<string | null> {
  const declared = Number(response.headers?.get?.('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const all = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
    return new TextDecoder().decode(all);
  }
  const text = await response.text();
  return new TextEncoder().encode(text).byteLength > max ? null : text;
}

const cache = new Map<string, { readonly at: number; readonly list: CleanedList }>();
let generation = 0;
/** Also invalidates a picker or request for the same id/URL when its credentials changed. */
export const modelListGeneration = (): number => generation;

/** Retire the whole cache on a source or key change, including writes from fetches still in flight. */
export function resetModelListCache(): void {
  generation++;
  cache.clear();
}

/**
 * Fetches, reads and cleans the model list of `target` with these `headers` (modelListHeaders). GET, no body. A fetched list of a `kind: openrouter` provider is kept
 * for 5 minutes under (provider, URL, signing protocol, whether credentials went along); a failure is never kept.
 */
export async function fetchModelList(
  provider: ProviderConfig,
  target: ModelListTarget,
  headers: ModelListHeaders,
  fetchImpl?: ModelListFetch,
  now: () => number = Date.now,
): Promise<ModelListResult> {
  return (await fetchModelListAnswer(provider, target, headers, { fetchImpl, now })).result;
}

/** What `fetchModelList` answered, and the redirect it did not follow (null when none): the Ollama health check says a refused redirect in its own sentence (step 3.5c2 O6). */
export interface ModelListAnswer {
  readonly result: ModelListResult;
  readonly refused: RedirectRefusal | null;
}

/** `fetchModelList` with the refused redirect beside the result (the result is the same, byte for byte). */
export async function fetchModelListAnswer(
  provider: ProviderConfig,
  target: ModelListTarget,
  headers: ModelListHeaders,
  { fetchImpl, now = Date.now, cacheIf }: { fetchImpl?: ModelListFetch; now?: () => number; cacheIf?: () => boolean } = {},
): Promise<ModelListAnswer> {
  const answer = (result: ModelListResult, refused: RedirectRefusal | null = null): ModelListAnswer => ({ result, refused });
  const started = generation;
  const cacheKey = JSON.stringify([provider.id, target.url, target.signer.protocol, headers.credentialsSent]);
  if (provider.kind === 'openrouter') {
    const hit = cache.get(cacheKey);
    if (hit !== undefined && now() - hit.at < MODEL_LIST_CACHE_MS) return answer({ ok: true, list: hit.list, fromCache: true });
  }
  // Redirects are followed by hand and only within the origin of the request (config/sameOriginFetch.ts, the helper of every provider request since step 3.5c2):
  // fetch's own 'follow' drops Authorization on a hop to another origin but sends x-api-key, x-goog-api-key and every ${NAME} header there (step 3.5c1 review B-1).
  // A hop to another origin is a failure that names it.
  try {
    new URL(target.url);
  } catch {
    return answer({ ok: false, reason: 'no answer' });
  }
  const signal = AbortSignal.timeout(target.timeoutMs);
  let sent: SameOriginResult;
  try {
    sent = await sameOriginFetch(target.url, { method: 'GET', headers: { ...headers.headers }, signal }, fetchImpl);
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    return answer({ ok: false, reason: name === 'TimeoutError' || name === 'AbortError' ? `no answer within ${target.timeoutMs / 1000} s` : 'no answer' });
  }
  if (!sent.ok) {
    const { refused } = sent;
    if (refused.reason === 'foreign') return answer({ ok: false, reason: `HTTP ${refused.status} to ${safeText(oneLine(String(refused.to), 120), 120)}, not followed` }, refused);
    if (refused.reason === 'too-many') return answer({ ok: false, reason: 'too many redirects' }, refused);
    return answer({ ok: false, reason: `HTTP ${refused.status}` }, refused);
  }
  const response = sent.response;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return answer({ ok: false, reason: `HTTP ${response.status}` });
  }
  let text: string | null;
  try {
    text = await readCapped(response, MAX_MODEL_LIST_BYTES);
  } catch {
    return answer({ ok: false, reason: 'the answer could not be read' });
  }
  if (text === null) return answer({ ok: false, reason: `the answer is larger than ${MAX_MODEL_LIST_BYTES / (1024 * 1024)} MB` });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return answer({ ok: false, reason: 'the answer is not a model list' });
  }
  const entries = modelListEntries(provider.kind, body);
  if (entries === null) return answer({ ok: false, reason: 'the answer is not a model list' });
  const list = cleanModelList(provider.kind, entries, provider.models.list);
  if (list.models.length === 0) return answer({ ok: false, reason: entries.length === 0 ? EMPTY_LIST_REASON : 'no usable model id in the list' });
  if (provider.kind === 'openrouter' && started === generation && (cacheIf?.() ?? true)) cache.set(cacheKey, { at: now(), list });
  return answer({ ok: true, list, fromCache: false });
}
