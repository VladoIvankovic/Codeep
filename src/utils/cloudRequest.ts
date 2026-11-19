/**
 * Every request Codeep sends to its own cloud (codeep.dev), and its redirects (Codeep 4.0, phase 3, step 3.5c4a; N-7).
 *
 * The rule of every provider request (config/sameOriginFetch.ts, step 3.5c2) holds here too: a redirect is followed only within the origin of the cloud,
 * `https://codeep.dev`. A redirect to another origin is refused: nothing is sent there (not the `x-sync-token`, not the API keys of a key push, not a body),
 * and its answer is never read as the cloud's. Within the origin a GET or HEAD follows every redirect but 300, 305 and 306, and every other method (with or
 * without a body) follows only 307 and 308.
 *
 *   - ONE base: every cloud URL is built here (cloudUrl), from `CLOUD_ORIGIN`; the link `codeep account` prints is built from it too.
 *   - The method is always named (GET when the caller names none) and the request goes through sameOriginFetch, which is used as it is.
 *   - The result is a VALUE, `{ ok: true, response }` or `{ ok: false, refused }`: a refusal is never thrown, because the retry of codeepCloud.ts takes every
 *     throw for a network error and would send the request again. A rejection of the client (no network) comes out as it is.
 *   - A GET handed back 300, 305 or 306 (sameOriginFetch does not follow those, as the Fetch standard does not) is a refusal here too (`handed-back`): the
 *     cloud does not answer a request with a redirect that is not followed.
 *   - The sentences: cloudRefusalSentence (a whole sentence, for a surface that prints it alone) and cloudRefusalClause (the same words without the full stop,
 *     starting with a lower-case letter, for the frames that glue "- <fragment>."). An origin is shown terminal-safe and at most 120 code points long; the
 *     full URL of a request or of a Location is never shown.
 *   - The functions that answered null or a boolean answer `CloudRefused` (a value with a brand JSON cannot make) on a refusal, so a refusal is never taken
 *     for a key list, a profile list or a success.
 *
 * The test seam: setCloudBaseForTest accepts ONLY `http://127.0.0.1:<port>` (or null, back to CLOUD_ORIGIN). Nothing here reads the environment or the config.
 * Pure in the sense of the package proof: it imports sameOriginFetch and the two text helpers it imports, nothing that reads a store, a key or the environment.
 */
import { isRedirectStatus, redirectRefusalSentence, sameOriginFetch, type RedirectRefusal, type RedirectSubject, type SameOriginInit } from '../config/sameOriginFetch';
import { safeText } from '../providers/util';
import { oneLine } from '../config/identityName';

/** The origin of Codeep's cloud. */
export const CLOUD_ORIGIN = 'https://codeep.dev';

/** The base every cloud URL is built from: CLOUD_ORIGIN, or a loopback server of a test (setCloudBaseForTest). */
let base: string = CLOUD_ORIGIN;

/** The only base a test may set: http on 127.0.0.1 with a port, and nothing else (no path, no user, no other host, no other scheme). */
const LOOPBACK_BASE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/;

/**
 * Points every cloud request at a loopback server of a test, or back at CLOUD_ORIGIN with null. Anything but `http://127.0.0.1:<port>` (port 1-65535) is
 * refused with a TypeError, so a test can never send a cloud request to a host that is not this machine. Never called by production code.
 */
export function setCloudBaseForTest(url: string | null): void {
  if (url === null) {
    base = CLOUD_ORIGIN;
    return;
  }
  const match = typeof url === 'string' ? LOOPBACK_BASE.exec(url) : null;
  if (match === null || Number(match[1]) > 65535) throw new TypeError(`setCloudBaseForTest takes only http://127.0.0.1:<port>, not ${String(url)}`);
  base = url;
}

/** A path of the cloud: one leading slash, no query, no fragment, no white space and no backslash (the query goes in `query`). */
const CLOUD_PATH = /^\/(?!\/)[^?#\s\\]*$/;

/** The URL of `path` on the cloud, with `query` (URLSearchParams form) when it has an entry. */
export function cloudUrl(path: string, query?: Readonly<Record<string, string>>): string {
  if (!CLOUD_PATH.test(path)) throw new TypeError(`not a path of Codeep's cloud: ${path}`);
  const search = query === undefined ? '' : new URLSearchParams(query as Record<string, string>).toString();
  return `${base}${path}${search === '' ? '' : `?${search}`}`;
}

/** What a caller hands in: the method (GET when absent), the headers (none when absent), the body string and the query. */
export interface CloudInit {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly query?: Readonly<Record<string, string>>;
}

/** A GET or HEAD that sameOriginFetch handed back with 300, 305 or 306: a redirect Codeep does not follow. */
export interface HandedBackRedirect {
  readonly reason: 'handed-back';
  readonly status: number;
  readonly method: string;
  readonly from: string | null;
  readonly to: null;
}

/** Why a cloud request got no answer of the cloud: a refusal of sameOriginFetch, or a GET handed back a redirect. */
export type CloudRefusal = RedirectRefusal | HandedBackRedirect;

export type CloudResult =
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly refused: CloudRefusal };

const originOf = (url: string): string | null => {
  try {
    const value = new URL(url).origin;
    return value === 'null' ? null : value;
  } catch {
    return null;
  }
};

/**
 * Sends `init` to `path` of the cloud through sameOriginFetch. Never throws for a redirect (see the header); rejects only as the client rejects, or with a
 * TypeError for a path that is not a cloud path (a programming error).
 */
export async function cloudFetch(path: string, init: CloudInit = {}): Promise<CloudResult> {
  const url = cloudUrl(path, init.query);
  const method = init.method ?? 'GET';
  const request: SameOriginInit = init.body === undefined
    ? { method, headers: init.headers ?? {} }
    : { method, headers: init.headers ?? {}, body: init.body };
  const sent = await sameOriginFetch(url, request);
  if (!sent.ok) return sent;
  const status = (sent.response as { status?: unknown } | null | undefined)?.status;
  if (isRedirectStatus(status)) {
    await sent.response.body?.cancel().catch(() => {});
    const refused: HandedBackRedirect = { reason: 'handed-back', status, method: method.toUpperCase(), from: originOf(url), to: null };
    return { ok: false, refused: Object.freeze(refused) };
  }
  return sent;
}

/** The brand of a CloudRefused: a symbol, which no JSON answer of a server can carry, in the global registry so that every copy of this module agrees. */
const BRAND = Symbol.for('codeep.cloudRequest.refused');

/** The answer of a cloud function that has no answer of the cloud to give: the request was refused (see isCloudRefused). */
export interface CloudRefused {
  readonly refused: CloudRefusal;
}

/** A CloudRefused for `refused`, branded. */
export function cloudRefused(refused: CloudRefusal): CloudRefused {
  const value = { refused };
  Object.defineProperty(value, BRAND, { value: true, enumerable: false });
  return Object.freeze(value);
}

/** Whether `value` is a CloudRefused made by cloudRefused (a plain object with a `refused` field, as a server can send one, is not). */
export function isCloudRefused(value: unknown): value is CloudRefused {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[BRAND] === true;
}

/** The name the sentences give the cloud. */
const CLOUD_NAME = "Codeep's cloud";

/** The subject of sameOriginFetch's sentences: the cloud's name, and no way out (id null: the cloud's address is not in providers.json). */
const CLOUD_SUBJECT: RedirectSubject = Object.freeze({ name: CLOUD_NAME, id: null, protocol: null, baseUrl: null, entries: 0 });

/**
 * An origin as sameOriginFetch's sentences show it (its private shownOrigin, sameOriginFetch.ts:180; that file does not change in this step): on one line,
 * terminal-safe, at most 120 code points, cut without a mark (oneLine cuts first, so safeText never adds its "..."), and "an address with no origin" for none.
 */
const shownOrigin = (value: string | null): string => (value === null ? 'an address with no origin' : safeText(oneLine(value, 120), 120));

/** The sentence of a refusal, whole (A3 of step 3.5c4a; the owner's words). */
export function cloudRefusalSentence(refused: CloudRefusal): string {
  switch (refused.reason) {
    case 'foreign':
      return `${CLOUD_NAME} answered HTTP ${refused.status} with a redirect to ${shownOrigin(refused.to)}; Codeep follows a redirect only within ${CLOUD_ORIGIN}, so nothing was sent there.`;
    case 'handed-back':
      return `${CLOUD_NAME} answered HTTP ${refused.status}, a redirect Codeep does not follow.`;
    default:
      // method, no-location, too-many (and not-followed, which sameOriginFetch never gives): its own words with the cloud's name and no way out
      return redirectRefusalSentence(refused, CLOUD_SUBJECT);
  }
}

/** The same sentence as a clause: without its full stop, starting with a lower-case letter, for a frame that glues "- <fragment>." */
export function cloudRefusalClause(refused: CloudRefusal): string {
  const sentence = cloudRefusalSentence(refused);
  const bare = sentence.endsWith('.') ? sentence.slice(0, -1) : sentence;
  return bare.charAt(0).toLowerCase() + bare.slice(1);
}
