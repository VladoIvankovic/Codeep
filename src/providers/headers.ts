/**
 * Header syntax and request headers (SCHEMA 3 `auth`, 4.5, 4.6). Pure: the
 * environment is an argument, nothing reads process.env. No regular expression
 * runs over a header value (values can be a megabyte long).
 */
import type { AuthMode, ProtocolEntry, ProtocolId, ProviderKind } from './types';
import { hasOwn, isPlainObject, newObject, setOwn } from './util';

/** Header names no file may set (SCHEMA 4.5). */
export const FORBIDDEN_HEADER_NAMES: readonly string[] = ['host', 'content-length', 'transfer-encoding', 'connection'];

const TOKEN_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** The words that make a header "credential-looking" (SCHEMA 4.5 rule 1), matched anywhere, any case. */
const CREDENTIAL_WORDS: readonly string[] = ['auth', 'key', 'token', 'secret', 'password', 'passwd', 'credential', 'cookie'];

/** RFC 7230 token. */
export function isHeaderToken(name: string): boolean {
  return TOKEN_NAME.test(name);
}

/** Whether a header name may not be set from the file (SCHEMA 4.5): host, content-length, transfer-encoding, connection. */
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
  /** The variable that caused it; '' when the key argument was the cause. Never a value. */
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
  /** The API key for the origin of this protocol, from the caller's key store. */
  key?: string | null;
  /** The environment, passed in. */
  env: { readonly [name: string]: string | undefined };
  /**
   * Origin approval (SCHEMA 16.3), REQUIRED: called with the name of each `envKey` variable a header
   * references; `true` lets the variable be read for this origin. It is the only guard against a pasted
   * file that points `ANTHROPIC_API_KEY` at another host, so there is no default: a caller that passes
   * nothing (a JS caller, an `as any`) gets `not-approved` for every placeholder, never the value.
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
  if (scan.names.length === 0) return hasLineBreak(value) ? { omit: 'invalid-value', variable: '' } : { value };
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
      if (hasLineBreak(replacement)) return { omit: 'invalid-value', variable: name };
      out += replacement;
      i = close + 1;
    } else {
      out += value[i];
      i++;
    }
  }
  return { value: out };
}

/**
 * The headers of one request (SCHEMA 3 `auth`, 4.5, 4.6):
 * 1. the auth header for the protocol's `auth` (`bearer`, `x-api-key`,
 *    `x-goog-api-key`; `bearer-optional` only with a key; `none` nothing);
 * 2. `protocols[].headers`, then `request.headers` over them, by lowercase name,
 *    the later one winning; a user header replaces the auth header of the same name;
 * 3. `${NAME}` expanded from `env`, only for names in `envKey` AND approved by
 *    `approve` (16.3; no approver means nothing is expanded). A header whose
 *    variable is unset, empty or not approved, or whose value would contain a
 *    line break, is omitted and listed in `omitted`.
 */
export function buildRequestHeaders(input: HeaderInput): HeaderResult {
  const omitted: OmittedHeader[] = [];
  const slots = new Map<string, { name: string; value: string; user: boolean }>();
  const auth = effectiveAuth(input.entry, input.kind);
  const authName = authHeaderName(auth);
  const key = input.key;
  if (authName && typeof key === 'string' && key !== '') {
    if (hasLineBreak(key)) {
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
