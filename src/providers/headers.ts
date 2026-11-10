/**
 * Header syntax and request headers (SCHEMA 3 `auth`, 4.5, 4.6). Pure: the
 * environment is an argument, nothing reads process.env. No regular expression
 * runs over a header value (values can be a megabyte long).
 */
import type { AuthMode, ProtocolEntry, ProtocolId, ProviderKind } from './types';
import { hasOwn, isPlainObject, newObject, setOwn } from './util';

/**
 * Header names no file may set (SCHEMA 4.5; `content-type` since step 3.5a: the client sets `Content-Type: application/json` itself on every request, and a
 * second key that differs only in case would make `fetch` fold the two into "application/json, text/plain"). Compared in lower case.
 */
export const FORBIDDEN_HEADER_NAMES: readonly string[] = ['host', 'content-length', 'transfer-encoding', 'connection', 'content-type'];

const TOKEN_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** The words that make a header "credential-looking" (SCHEMA 4.5 rule 1), matched anywhere, any case. */
const CREDENTIAL_WORDS: readonly string[] = ['auth', 'key', 'token', 'secret', 'password', 'passwd', 'credential', 'cookie'];

/** RFC 7230 token. */
export function isHeaderToken(name: string): boolean {
  return TOKEN_NAME.test(name);
}

/** Whether a header name may not be set from the file (SCHEMA 4.5): host, content-length, transfer-encoding, connection and content-type. */
export function isForbiddenHeaderName(name: string): boolean {
  return FORBIDDEN_HEADER_NAMES.includes(name.toLowerCase());
}

/** Whether the header name looks like it carries a credential (4.5 rule 1). */
export function isCredentialHeaderName(name: string): boolean {
  const lower = name.toLowerCase();
  return CREDENTIAL_WORDS.some((word) => lower.includes(word));
}

export type PlaceholderScan = { ok: true; names: string[] } | { ok: false };

/**
 * Finds the `${NAME}` placeholders of a header value (SCHEMA 4.5). A `$` not
 * followed by `{` is literal; `${` followed by anything but `NAME}` is invalid.
 */
export function scanPlaceholders(value: string): PlaceholderScan {
  const names: string[] = [];
  let i = 0;
  while (i < value.length) {
    if (value.charCodeAt(i) === 0x24 /* $ */ && value.charCodeAt(i + 1) === 0x7b /* { */) {
      const close = value.indexOf('}', i + 2);
      if (close === -1) return { ok: false };
      const name = value.slice(i + 2, close);
      if (!ENV_NAME.test(name)) return { ok: false };
      names.push(name);
      i = close + 1;
    } else {
      i++;
    }
  }
  return { ok: true, names };
}

/** For a credential-looking header: the NAME when the value is exactly `[Bearer |Basic ]${NAME}`, else null. */
export function singlePlaceholder(value: string): string | null {
  let rest = value;
  if (rest.startsWith('Bearer ')) rest = rest.slice(7);
  else if (rest.startsWith('Basic ')) rest = rest.slice(6);
  if (!rest.startsWith('${') || !rest.endsWith('}')) return null;
  const name = rest.slice(2, -1);
  return ENV_NAME.test(name) ? name : null;
}

/** CR, LF and NUL in a value would split or truncate the header line. */
export function hasLineBreak(value: string): boolean {
  return value.includes('\r') || value.includes('\n') || value.includes('\0');
}

/**
 * Whether a header value, as it would go on the wire, holds a character an HTTP stack refuses or that could split the
 * line (SCHEMA 4.5, revision B.1): a control character other than TAB (U+0000 to U+001F without U+0009), DEL (U+007F)
 * or a character above U+00FF (an HTTP/1.1 header value is Latin-1 bytes). This is the set Node's own check
 * (`http.validateHeaderValue`) rejects. U+0080 to U+009F are Unicode control characters too, but no stack refuses
 * them and the text names DEL alone, so they pass (reported as a SCHEMA ISSUE). The FILE accepts all of these but
 * CR, LF and NUL (`hasLineBreak`); this check runs at request time, after expansion, in `buildRequestHeaders` only.
 * A code-unit loop, no regular expression: a value can be a megabyte long.
 */
function hasUnsendableChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09) || code === 0x7f || code > 0xff) return true;
  }
  return false;
}

/** The name of the auth header (SCHEMA 3, `auth`): `Authorization` for bearer and bearer-optional, `x-api-key`, `x-goog-api-key`; null for `none`. */
export function authHeaderName(auth: AuthMode): string | null {
  switch (auth) {
    case 'bearer':
    case 'bearer-optional':
      return 'Authorization';
    case 'x-api-key':
      return 'x-api-key';
    case 'x-goog-api-key':
      return 'x-goog-api-key';
    case 'none':
      return null;
  }
}

/** Default `auth` (SCHEMA 3): by protocol; `none` for `kind: ollama`. */
export function defaultAuth(protocol: ProtocolId, kind: ProviderKind): AuthMode {
  if (kind === 'ollama') return 'none';
  switch (protocol) {
    case 'anthropic':
      return 'x-api-key';
    case 'gemini':
      return 'x-goog-api-key';
    case 'openai-chat':
    case 'openai-responses':
      return 'bearer';
  }
}

/** The auth mode of a protocol entry after defaults (SCHEMA 3, `auth`: by protocol, `none` for `kind: ollama`). */
export function effectiveAuth(entry: Pick<ProtocolEntry, 'protocol' | 'auth'>, kind: ProviderKind): AuthMode {
  return entry.auth ?? defaultAuth(entry.protocol, kind);
}

/** Agent turns skip the client's API rate limiter for `none` and `bearer-optional` (SCHEMA 3, A11). */
export function skipsRateLimiter(auth: AuthMode): boolean {
  return auth === 'none' || auth === 'bearer-optional';
}

export type OmitReason = 'unset' | 'not-approved' | 'not-allowed' | 'invalid-value';

export interface OmittedHeader {
  header: string;
  /**
   * The variable that caused it; '' when no variable did (the `key` argument, or a character of the file's own text
   * around a placeholder). Never a value. The module logs nothing: SCHEMA 4.5's one-time warning, which names the
   * header and this variable, is the caller's, and `omitted` is its data.
   */
  variable: string;
  reason: OmitReason;
}

export interface HeaderInput {
  entry: Pick<ProtocolEntry, 'protocol' | 'auth' | 'headers'>;
  kind: ProviderKind;
  /** `envKey` of the provider: the only variables a placeholder may name (SCHEMA 4.5 rule 2). */
  envKey: readonly string[];
  /** `request.headers` of the provider; wins over the protocol's `headers` (SCHEMA 4.6). */
  requestHeaders?: { readonly [name: string]: string };
  /**
   * The API key to send, for the origin THIS REQUEST GOES TO (SCHEMA 16.1): the key stored for that origin, or the
   * environment key approved for it (16.3). Never the key of another origin of the same provider, whichever protocol
   * entry was selected: a model-list request to `https://claude.example.com/models` takes the key slot of that origin,
   * or none. `null` or absent: no auth header. The module cannot tell which origin a key belongs to, so choosing it
   * is the caller's duty (the recipe for a model-list request is pinned in protocol.test.ts).
   */
  key?: string | null;
  /** The environment, passed in. */
  env: { readonly [name: string]: string | undefined };
  /**
   * Origin approval (SCHEMA 16.3), REQUIRED: called with the name of each `envKey` variable a header references;
   * `true` lets the variable be read and expanded for the origin this request goes to, that is when the triple
   * (provider id, origin, variable) is approved. It is the guard against a pasted file that points
   * `ANTHROPIC_API_KEY` at another host, so there is no default: a caller that passes nothing (a JS caller, an
   * `as any`) gets `not-approved` for every placeholder, never the value.
   *
   * A model-list request (SCHEMA 8.3, B.1) adds the origin rule of `modelsRequest`; it does not replace 16.3. Pass
   *   `approve: (v) => sendCredentials && <the 16.3 approval of (provider id, origin of the request URL, v)>`
   *   `key: sendCredentials ? <key stored for the TARGET origin, or the env key approved for it> : null`.
   * `approve: () => sendCredentials` alone is wrong: for a path endpoint the flag is always true, so every `envKey`
   * variable a header names would be expanded with no approval at all.
   */
  approve: (variable: string) => boolean;
}

export interface HeaderResult {
  /** Header name to value. Null-prototype object; names keep the case the file gave them. */
  headers: { [name: string]: string };
  /** Headers left out of this request (SCHEMA 4.5: one warning naming header and variable, never the value). */
  omitted: OmittedHeader[];
}

function expand(
  value: string,
  input: HeaderInput,
): { value: string } | { omit: OmitReason; variable: string } {
  const scan = scanPlaceholders(value);
  if (!scan.ok) return { omit: 'invalid-value', variable: '' };
  if (scan.names.length === 0) return hasUnsendableChar(value) ? { omit: 'invalid-value', variable: '' } : { value };
  let out = '';
  let i = 0;
  while (i < value.length) {
    if (value.charCodeAt(i) === 0x24 && value.charCodeAt(i + 1) === 0x7b) {
      const close = value.indexOf('}', i + 2);
      const name = value.slice(i + 2, close);
      if (!input.envKey.includes(name)) return { omit: 'not-allowed', variable: name };
      if (typeof input.approve !== 'function' || !input.approve(name)) return { omit: 'not-approved', variable: name };
      const replacement = hasOwn(input.env, name) ? input.env[name] : undefined;
      if (replacement === undefined || replacement === '') return { omit: 'unset', variable: name };
      if (hasUnsendableChar(replacement)) return { omit: 'invalid-value', variable: name };
      out += replacement;
      i = close + 1;
    } else {
      out += value[i];
      i++;
    }
  }
  // SCHEMA 4.5 (B.1): the value as it would go out. The replacements were checked one by one above (so the variable is
  // named); this catches what the file's own text next to a placeholder brings, a literal line break included.
  if (hasUnsendableChar(out)) return { omit: 'invalid-value', variable: '' };
  return { value: out };
}

/**
 * The headers of one request (SCHEMA 3 `auth`, 4.5, 4.6):
 * 1. the auth header for the protocol's `auth` (`bearer`, `x-api-key`,
 *    `x-goog-api-key`; `bearer-optional` only with a key; `none` nothing);
 * 2. `protocols[].headers`, then `request.headers` over them, by lowercase name,
 *    the later one winning; a user header replaces the auth header of the same name,
 *    and when that header is then omitted (its variable unset, empty or not approved)
 *    the request has no auth header at all: the stored `key` is NOT used instead
 *    (SCHEMA 3, `auth`: a silent fallback to another credential would be worse than a clear 401);
 * 3. `${NAME}` expanded from `env`, only for names in `envKey` AND approved by
 *    `approve` (16.3; no approver means nothing is expanded). A header whose
 *    variable is unset, empty or not approved is omitted and listed in `omitted`;
 *    so is one whose value, AFTER expansion, still holds a control character other
 *    than TAB, DEL or a character above U+00FF (SCHEMA 4.5, B.1: reason
 *    `invalid-value`; the same for the auth header built from `key`).
 */
export function buildRequestHeaders(input: HeaderInput): HeaderResult {
  const omitted: OmittedHeader[] = [];
  const slots = new Map<string, { name: string; value: string; user: boolean }>();
  const auth = effectiveAuth(input.entry, input.kind);
  const authName = authHeaderName(auth);
  const key = input.key;
  if (authName && typeof key === 'string' && key !== '') {
    if (hasUnsendableChar(key)) {
      omitted.push({ header: authName, variable: '', reason: 'invalid-value' });
    } else {
      slots.set(authName.toLowerCase(), {
        name: authName,
        value: auth === 'x-api-key' || auth === 'x-goog-api-key' ? key : `Bearer ${key}`,
        user: false,
      });
    }
  }
  for (const layer of [input.entry.headers, input.requestHeaders]) {
    if (!isPlainObject(layer)) continue;
    for (const name of Object.keys(layer)) {
      const value = layer[name];
      if (typeof value !== 'string') continue;
      slots.set(name.toLowerCase(), { name, value, user: true });
    }
  }
  const headers = newObject() as { [name: string]: string };
  for (const slot of slots.values()) {
    if (!slot.user) {
      setOwn(headers, slot.name, slot.value);
      continue;
    }
    const expanded = expand(slot.value, input);
    if ('omit' in expanded) {
      omitted.push({ header: slot.name, variable: expanded.variable, reason: expanded.omit });
    } else {
      setOwn(headers, slot.name, expanded.value);
    }
  }
  return { headers, omitted };
}
