/**
 * Every request Codeep sends to a provider, and its redirects (Codeep 4.0, phase 3, step 3.5c2 O1; SCHEMA rev D line 37).
 *
 * An HTTP client that follows redirects itself (fetch's default `redirect: 'follow'`) drops only `Authorization` on a hop to another origin: `x-api-key`,
 * `x-goog-api-key`, every `${NAME}` header of the file and the body (the user's prompt, an image) would go to the new origin (measured in step 3.5c1,
 * step35c1/evidence/fixes/redirect-manual-probe.log; the model list was fixed there, B-1). So every provider request asks the client NOT to follow
 * (`redirect: 'manual'`), and a redirect is followed HERE, by hand, only within the ORIGIN of the request (scheme, host and port):
 *   - a GET or HEAD follows every redirect status except 300, 305 and 306, which are handed back as they are (the Fetch standard does not follow them either:
 *     the caller sees an answer that is not ok);
 *   - a request with a body follows only 307 and 308, with the same method and the same body; any other redirect of such a request (300, 301, 302, 303, 305,
 *     306) is refused: Codeep never turns a POST into a GET that drops the prompt, as fetch's own `follow` does on 301, 302 and 303;
 *   - at most MAX_PROVIDER_REDIRECTS hops;
 *   - the Location is resolved against the URL that answered, so a relative and a protocol-relative (`//host/x`) Location work.
 * A redirect is an INTEGER status from 300 to 399 other than 304 (a 304 is an answer; an answer without a numeric status, as the fakes of some tests have, is
 * not a redirect).
 *
 * The contract the callers rely on:
 *   - the caller's headers object, body string and signal go to EVERY hop as the same objects (`===`): nothing is copied, nothing is added but
 *     `redirect: 'manual'`, and no timer is made here (a caller's timeout is its own signal);
 *   - a rejection of the client (no network, AbortError, TimeoutError) comes out as it is: the callers tell them apart;
 *   - the body of a redirect answer is cancelled (one that is handed back is not touched);
 *   - nothing at all is sent to another origin.
 * The result is `{ ok: true, response }` or `{ ok: false, refused }` (the reason, the 3xx status, the method, the origin of the request and the origin the
 * redirect named); `redirectRefusalSentence` says a refusal in one sentence.
 *
 * Pure in the sense of the package proof: it imports the terminal-safe text helper of src/providers and the one-line helper, nothing that reads a store, a key
 * or the environment, and it sends only through the `fetch` handed in (by default the global one, looked up when the request is made, never when this module
 * is loaded).
 */
import { safeText } from '../providers/util';
import { oneLine } from './identityName';

/** The redirects one request follows within its origin. */
export const MAX_PROVIDER_REDIRECTS = 5;

/** What a caller hands in: the method, the headers object and the body string it sends, and its signal. */
export interface SameOriginInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

/** What every request of a hop carries: the caller's objects and `redirect: 'manual'`. */
export interface ManualRedirectInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect: 'manual';
}

export type SameOriginFetchImpl = (url: string, init: ManualRedirectInit) => Promise<Response>;

/**
 * Why a redirect was not followed:
 *   - `foreign`: its Location is another origin (a change of scheme or port too);
 *   - `method`: a request with a body got a redirect other than 307 or 308 (following it would turn the request into another one);
 *   - `no-location`: there is no Location, it cannot be read, it has no origin (data:, blob:), or it carries a user name or a password;
 *   - `too-many`: more than MAX_PROVIDER_REDIRECTS hops;
 *   - `not-followed`: a path that follows no redirect at all (the node:http transports of Ollama).
 */
export type RedirectRefusalReason = 'foreign' | 'method' | 'no-location' | 'too-many' | 'not-followed';

export interface RedirectRefusal {
  readonly reason: RedirectRefusalReason;
  /** The 3xx status of the answer. */
  readonly status: number;
  readonly method: string;
  /** The origin of the request (the provider's address), null when it has none. */
  readonly from: string | null;
  /** The origin the Location names, null when there is none that can be read. */
  readonly to: string | null;
}

export type SameOriginResult =
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly refused: RedirectRefusal };

/** Whether `status` is a redirect: an integer from 300 to 399 other than 304. */
export function isRedirectStatus(status: unknown): status is number {
  return typeof status === 'number' && Number.isInteger(status) && status >= 300 && status <= 399 && status !== 304;
}

/** A request without a body. */
const isBodiless = (method: string): boolean => {
  const m = method.toUpperCase();
  return m === 'GET' || m === 'HEAD';
};

/** The redirects of a GET or HEAD that are not followed but handed back (not redirects to follow by the Fetch standard). */
const HANDED_BACK = new Set([300, 305, 306]);

/**
 * The origin of a URL as the URL parser gives it, null for none (an unparsable URL, a scheme without one). A `blob:` URL has none here: the parser gives it the
 * origin of the URL inside it, but it is another scheme (same origin = scheme, host and port), and a client cannot send a provider request to it (review C-1).
 */
function originOfUrl(url: string, base?: string): string | null {
  try {
    const parsed = new URL(url, base);
    if (parsed.protocol === 'blob:') return null;
    const value = parsed.origin;
    return value === 'null' ? null : value;
  } catch {
    return null;
  }
}

/**
 * Sends `init` to `url` with `redirect: 'manual'` and follows a redirect only within the origin of `url` (see the header of this file). Never throws for a redirect:
 * a refusal is a result. Rejects only as the client rejects.
 */
export async function sameOriginFetch(url: string, init: SameOriginInit, fetchImpl?: SameOriginFetchImpl): Promise<SameOriginResult> {
  const send: SameOriginFetchImpl = fetchImpl ?? ((target, request) => globalThis.fetch(target, request));
  // ONE init for every hop: the caller's headers object, body string and signal, by identity
  const request: ManualRedirectInit = { method: init.method, headers: init.headers, redirect: 'manual' };
  if (init.body !== undefined) request.body = init.body;
  if (init.signal !== undefined) request.signal = init.signal;
  const method = init.method.toUpperCase();
  let current = url;
  for (let hops = 0; ; hops++) {
    const response = await send(current, request);
    const status = (response as { status?: unknown } | null | undefined)?.status;
    if (!isRedirectStatus(status)) return { ok: true, response };
    // a GET or HEAD is handed 300, 305 and 306 back untouched, as fetch's own `follow` does
    if (isBodiless(method) && HANDED_BACK.has(status)) return { ok: true, response };
    await response.body?.cancel().catch(() => {});
    const start = originOfUrl(url);
    const location = response.headers?.get?.('location') ?? null;
    let next: URL | null = null;
    try {
      next = location === null ? null : new URL(location, current);
    } catch {
      next = null;
    }
    const to = next === null ? null : originOfUrl(next.href);
    const refuse = (reason: RedirectRefusalReason, named: string | null = to): SameOriginResult =>
      ({ ok: false, refused: Object.freeze({ reason, status, method, from: start, to: named }) });
    if (next === null || start === null || to === null) return refuse('no-location');
    if (to !== start) return refuse('foreign');
    // a Location of the same origin with a user name or a password is not usable (review C-1): the parser gives it the origin without the user part, but the
    // client cannot request it, and its TypeError would pass for "no network" and be retried (or, naming "function", reach the text-tool fallback)
    if (next.username !== '' || next.password !== '') return refuse('no-location', null);
    if (!isBodiless(method) && status !== 307 && status !== 308) return refuse('method');
    if (hops + 1 > MAX_PROVIDER_REDIRECTS) return refuse('too-many');
    current = next.href;
  }
}

/**
 * The refusal of a path that follows no redirect (the node:http transports): `not-followed` with the origin the Location names, or `no-location` when there is no
 * Location that can be read (a 304 has none).
 */
export function unfollowedRedirect(status: number, method: string, url: string, location: unknown): RedirectRefusal {
  const to = typeof location === 'string' ? originOfUrl(location, url) : null;
  return Object.freeze({ reason: to === null ? 'no-location' : 'not-followed', status, method: method.toUpperCase(), from: originOfUrl(url), to });
}

/**
 * The provider a refusal names: its name (shown on one line, terminal-safe), and for the way out (step 3.5c2 O2) its id, the protocol and the address of the entry
 * that sent the request and how many entries the provider has. `id: null` gives no way out (an address that is not from providers.json: the hosted tools).
 */
export interface RedirectSubject {
  readonly name: string;
  readonly id: string | null;
  readonly protocol: string | null;
  readonly baseUrl: string | null;
  readonly entries: number;
}

/** A provider id that can be printed inside a command a user pastes (the loader's id shape; config/index.ts PASTABLE_ID). */
const PASTABLE_ID = /^[a-z0-9][a-z0-9._-]{0,47}$/;
/** A protocol name that can be printed inside a command (the loader's shape of a protocol string). */
const PASTABLE_PROTOCOL = /^[a-z][a-z0-9-]{0,31}$/;
/** An origin that can be pasted into a shell as it stands (config/keyOrigin.ts PLAIN_ORIGIN). */
const PLAIN_ORIGIN = /^https?:\/\/(?:[a-z0-9_.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/;
/** A path that can be pasted into a shell as it stands. */
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._~-]+)*$/;

const shownOrigin = (value: string | null): string => (value === null ? 'an address with no origin' : safeText(oneLine(value, 120), 120));

/**
 * The address the way out suggests: for a redirect from `http://` to `https://` of the SAME host (a proxy that upgrades; step 3.5c2 Q2b) the entry's own address
 * with the scheme and the port of the Location; else the placeholder (another origin is not trusted to be the provider's new address).
 */
function suggestedAddress(subject: RedirectSubject, refusal: RedirectRefusal): string {
  const placeholder = '"<address>"';
  if (refusal.from === null || refusal.to === null || subject.baseUrl === null) return placeholder;
  try {
    const from = new URL(refusal.from);
    const to = new URL(refusal.to);
    const base = new URL(subject.baseUrl);
    if (from.protocol !== 'http:' || to.protocol !== 'https:' || from.hostname !== to.hostname || base.hostname !== from.hostname) return placeholder;
    const path = base.pathname.replace(/\/+$/, '');
    if (!PLAIN_ORIGIN.test(to.origin) || !PLAIN_PATH.test(path)) return placeholder;
    return `${to.origin}${path}`;
  } catch {
    return placeholder;
  }
}

/**
 * The way out of a refusal (step 3.5c2 O2, built like the sentence of config/index.ts:690 and :706-710): the `set-url` command, with `--protocol` of the entry that
 * sent the request when the provider has more than one entry; for an id (or a protocol) that cannot be pasted, the file to edit instead; nothing for an address
 * that is not from providers.json. '' or a clause that starts with a space.
 */
export function redirectWayOut(subject: RedirectSubject, refusal: RedirectRefusal): string {
  if (subject.id === null) return '';
  const which = subject.entries > 1 ? (subject.protocol !== null && PASTABLE_PROTOCOL.test(subject.protocol) ? ` --protocol ${subject.protocol}` : null) : '';
  if (!PASTABLE_ID.test(subject.id) || which === null) return ' If the provider moved, change its address in providers.json.';
  return ` If the provider moved, change its address with: codeep provider set-url ${subject.id}${which} ${suggestedAddress(subject, refusal)}`;
}

/** The end of a sentence whose way out is the `set-url` command of redirectWayOut: the command is the last thing in it, with no full stop. */
const WAY_OUT_END = / provider set-url [a-z0-9._-]+(?: --protocol [a-z0-9-]+)? (?:"<address>"|https?:\/\/\S+)$/;

/**
 * Whether `text` ends with the way-out command (review N-2, C-11). Nothing may be glued to such a sentence: a full stop after the address is pasted with it, and
 * `set-url <id> https://host/v1.` stores that path. Whatever a surface says after it starts on a new line.
 */
export function endsWithWayOut(text: string): boolean {
  return WAY_OUT_END.test(text);
}

/** One sentence per reason (step 3.5c2 O2): the provider's name and the origins terminal-safe, and the way out where there is one. */
export function redirectRefusalSentence(refusal: RedirectRefusal, subject: RedirectSubject): string {
  const named = safeText(oneLine(String(subject.name ?? ''), 80), 80);
  const name = named === '' ? 'The provider' : named;
  const status = refusal.status;
  switch (refusal.reason) {
    case 'foreign':
      return `${name} answered HTTP ${status} with a redirect to ${shownOrigin(refusal.to)}; Codeep follows a redirect only within the provider's address (${shownOrigin(refusal.from)}), so nothing was sent there.${redirectWayOut(subject, refusal)}`;
    case 'method':
      return `${name} answered HTTP ${status} to a ${safeText(oneLine(refusal.method, 16), 16)}; Codeep does not turn a request into another method, so it was not followed.${redirectWayOut(subject, refusal)}`;
    case 'no-location':
      return `${name} answered HTTP ${status} without a usable Location.`;
    case 'too-many':
      return `${name} redirected more than ${MAX_PROVIDER_REDIRECTS} times; stopped.`;
    case 'not-followed':
      return `${name} answered HTTP ${status} (a redirect to ${shownOrigin(refusal.to)}); Codeep does not follow redirects on this path.${redirectWayOut(subject, refusal)}`;
  }
}
