/**
 * Validation of providers.json v1 by hand, repeating providers.schema.json
 * (no JSON Schema library) and applying the table of SCHEMA 18.
 *
 * One traversal serves two callers:
 *  - validateDocument: the STRICT reading, exactly what the JSON Schema accepts
 *    (protocol enum, kind enum, `const: 1`). For writing and importing a file.
 *  - the loader (loader.ts): the LENIENT reading of 18 / 18.1. Every check
 *    reports an Issue with the level the loader gives it, and `schema: true`
 *    when the JSON Schema would also reject it.
 *
 * The functions here never modify the raw JSON and never put a value from the
 * file into a message (header values, keys): messages name fields and paths.
 */
import {
  hasLineBreak,
  isCredentialHeaderName,
  isForbiddenHeaderName,
  isHeaderToken,
  scanPlaceholders,
  singlePlaceholder,
} from './headers';
import { canon, compileFamilies, findEntry } from './matching';
import { isLoopbackHost, isProtocolId, normalizeBaseUrl, PROTOCOL_IDS, DANGEROUS_KEYS, RESERVED_BODY_KEYS } from './protocol';
import { hasPriceWithoutBase, accumulate, isHiddenEntry } from './resolve';
import { isReasoningShape, REASONING_SHAPES } from './reasoning';
import type {
  AuthMode,
  Diagnostic,
  DiagnosticCode,
  FamilyEntry,
  MaxSentAs,
  ModelEntry,
  OutputFloorSpec,
  PriceSpec,
  ProtocolEntry,
  ProtocolId,
  ProviderKind,
  ProviderQuirks,
  ProviderRequest,
  ReasoningSpec,
  ResponsesDialect,
  SupportsSpec,
  Tier,
} from './types';
import {
  MAX_DEPTH,
  closestKey,
  cloneValue,
  codePointLength,
  exceedsDepth,
  hasOwn,
  isFiniteNumber,
  isInteger,
  isPlainObject,
  newObject,
  pointer,
  safeText,
  setOwn,
} from './util';
import type { PlainObject } from './util';

/** A diagnostic plus whether the JSON Schema itself would reject the same thing. */
export interface Issue extends Diagnostic {
  schema: boolean;
}

type Sink = Issue[];

function emit(sink: Sink, level: 'error' | 'warning', path: string, code: DiagnosticCode, message: string, schema = true): void {
  sink.push({ level, path, code, message, schema });
}

function errorCount(sink: Sink): number {
  let n = 0;
  for (const issue of sink) if (issue.level === 'error') n++;
  return n;
}

// ---------------------------------------------------------------- constants of the schema

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
const KEY_URL_PATTERN = /^https:\/\/\S+$/;
const BASE_URL_PATTERN = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/;
const ENDPOINT_PATTERN = /^(\/(?!\/)\S*|https?:\/\/\S+)$/;
const ENDPOINT_DOTDOT = /(^|\/)\.\.(\/|$)/;
const NO_SPACE = /^\S+$/;
const CLIENT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const SHAPE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const PARAM_KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const WELL_FORMED_PROTOCOL = /^[a-z][a-z0-9-]{0,31}$/;

const KINDS: readonly ProviderKind[] = ['generic', 'openrouter', 'ollama', 'google'];
const AUTHS: readonly AuthMode[] = ['bearer', 'x-api-key', 'x-goog-api-key', 'none', 'bearer-optional'];
const DIALECTS: readonly ResponsesDialect[] = ['openai', 'xai'];
const TIERS: readonly Tier[] = ['low', 'medium', 'high', 'max'];
const MAX_SENT_AS: readonly MaxSentAs[] = ['max', 'xhigh', 'high'];
/** Properties the schema forbids on a provider, a protocol entry and `request` (SCHEMA 1). */
const KEY_MATERIAL_PROPS: readonly string[] = ['apiKey', 'key', 'token', 'secret'];

/** Providers per file (SCHEMA 1). */
export const MAX_PROVIDERS = 100;
/** Protocol entries per provider (SCHEMA 3). */
export const MAX_PROTOCOLS = 8;
/** Entries in `models.list` (SCHEMA 8.1). */
export const MAX_MODELS = 1000;
/** Families per provider (SCHEMA 2). */
export const MAX_FAMILIES = 200;
/** Patterns in one family's `match` array, counted before duplicates are removed (SCHEMA 9.3). */
export const MAX_PATTERNS = 50;

const SUPPORTS_KEYS = ['tools', 'images', 'parallelToolCalls', 'temperature', 'toolsOnChat', 'responses'] as const;
const REASONING_KEYS = ['tiers', 'maxSentAs', 'default', 'offWithTools', 'param'] as const;
const PRICE_KEYS = ['in', 'out', 'cacheRead', 'cacheWrite', 'cacheReadRatio', 'cacheWriteRatio', 'longPrompt'] as const;
const LONG_PROMPT_KEYS = ['over', 'in', 'out', 'cacheRead', 'cacheWrite'] as const;
const FLOOR_KEYS = ['default', 'max'] as const;
const COMMON_ENTRY_KEYS = ['contextWindow', 'maxOutputTokens', 'outputFloor', 'requestTimeoutMs', 'supports', 'reasoning', 'price'] as const;
const ALL_ENTRY_KEYS: readonly string[] = [
  'id', 'match', 'name', 'description', 'aliases', 'replacedBy', 'hidden', ...COMMON_ENTRY_KEYS,
];

function q(text: string): string {
  return `'${safeText(text, 40)}'`;
}

/** Warns about unknown keys. `always`: every unknown key; else only a probable typo of a known key. */
function warnUnknownKeys(
  obj: PlainObject,
  known: readonly string[],
  path: string,
  where: string,
  always: boolean,
  sink: Sink,
): void {
  for (const key of Object.keys(obj)) {
    if (known.includes(key)) continue;
    const near = closestKey(key, known);
    if (!always && near === null) continue;
    const hint = near !== null ? `; did you mean ${q(near)}?` : `; known keys: ${known.join(', ')}`;
    emit(sink, 'warning', path + pointer(key), 'unknown-key', `unknown key ${q(key)} in ${where}${hint}`, false);
  }
}

// ---------------------------------------------------------------- rules

type Problem = string | null;

function stringRule(
  value: unknown,
  o: { min?: number; max?: number; pattern?: RegExp; format?: string },
): Problem {
  if (typeof value !== 'string') return 'must be a string';
  if (o.min !== undefined || o.max !== undefined) {
    const n = codePointLength(value);
    if (o.min !== undefined && n < o.min) return `must have at least ${o.min} character${o.min === 1 ? '' : 's'}`;
    if (o.max !== undefined && n > o.max) return `must have at most ${o.max} characters`;
  }
  if (o.pattern && !o.pattern.test(value)) return `must be ${o.format ?? 'in the expected format'}`;
  return null;
}

function integerRule(value: unknown, min: number, max: number | null, nullable: boolean): Problem {
  if (value === null) return nullable ? null : 'must be an integer';
  if (!isInteger(value)) return nullable ? 'must be an integer or null' : 'must be an integer';
  if (value < min) return `must be at least ${min}`;
  if (max !== null && value > max) return `must be at most ${max}`;
  return null;
}

function numberRule(value: unknown, nullable: boolean): Problem {
  if (value === null) return nullable ? null : 'must be a number';
  if (!isFiniteNumber(value)) return nullable ? 'must be a finite number or null' : 'must be a finite number';
  if (value < 0) return 'must not be negative';
  return null;
}

function booleanRule(value: unknown, nullable: boolean): Problem {
  if (value === null) return nullable ? null : 'must be true or false';
  return typeof value === 'boolean' ? null : nullable ? 'must be true, false or null' : 'must be true or false';
}

function enumRule(value: unknown, allowed: readonly string[], nullable: boolean): Problem {
  if (value === null && nullable) return null;
  if (typeof value === 'string' && allowed.includes(value)) return null;
  return `must be one of ${allowed.map((a) => `"${a}"`).join(', ')}${nullable ? ' or null' : ''}`;
}

// ---------------------------------------------------------------- headers (SCHEMA 4.5)

/**
 * Checks a `headers` object. Returns the sanitized copy, or null when anything in
 * it is invalid (SCHEMA 4.5: the owner of the object is rejected, not just the header).
 * `envKeys`: the names a `${NAME}` may use; null skips that semantic check.
 */
export function checkHeaders(
  raw: unknown,
  path: string,
  sink: Sink,
  envKeys: readonly string[] | null,
): { [name: string]: string } | null {
  if (!isPlainObject(raw)) {
    emit(sink, 'error', path, 'invalid-field', 'must be an object of header names to string values');
    return null;
  }
  const before = errorCount(sink);
  const out = newObject() as { [name: string]: string };
  for (const name of Object.keys(raw)) {
    const at = path + pointer(name);
    const value = raw[name];
    if (!isHeaderToken(name)) {
      emit(sink, 'error', at, 'invalid-header-name', `header name ${q(name)} is not a valid HTTP token`);
      continue;
    }
    if (isForbiddenHeaderName(name)) {
      emit(sink, 'error', at, 'invalid-header-name', `header ${q(name)} cannot be set from the file`);
      continue;
    }
    if (typeof value !== 'string') {
      emit(sink, 'error', at, 'invalid-header-value', `header ${q(name)} must have a string value`);
      continue;
    }
    const scan = scanPlaceholders(value);
    if (!scan.ok) {
      emit(sink, 'error', at, 'invalid-header-value', `header ${q(name)} has an invalid \${...} placeholder; only \${NAME} with NAME like [A-Z_][A-Z0-9_]* is allowed (the value is not shown)`);
      continue;
    }
    if (isCredentialHeaderName(name) && singlePlaceholder(value) === null) {
      emit(sink, 'error', at, 'key-material', `header ${q(name)} looks like a credential header and may only hold a single \${NAME} placeholder, optionally after "Bearer " or "Basic "; a literal value is not allowed (the value is not shown)`);
      continue;
    }
    // SCHEMA 3, 4.5 (revision B): the schema's value pattern excludes CR, LF and NUL, so the strict reading rejects them too.
    if (hasLineBreak(value)) {
      emit(sink, 'error', at, 'invalid-header-value', `header ${q(name)} contains a line break or NUL character (the value is not shown)`);
      continue;
    }
    if (envKeys !== null) {
      const foreign = scan.names.find((n) => !envKeys.includes(n));
      if (foreign !== undefined) {
        emit(sink, 'error', at, 'foreign-env', `header ${q(name)} uses \${${safeText(foreign, 40)}}, which is not listed in the provider's envKey`, false);
        continue;
      }
    }
    setOwn(out, name, value);
  }
  return errorCount(sink) > before ? null : out;
}

// ---------------------------------------------------------------- protocol entry (SCHEMA 3, 4.2)

const PROTOCOL_HINTS = new Map<string, ProtocolId>([
  ['openai', 'openai-chat'], ['chat', 'openai-chat'], ['completions', 'openai-chat'],
  ['openai-completions', 'openai-chat'], ['chat-completions', 'openai-chat'],
  ['responses', 'openai-responses'], ['openai-response', 'openai-responses'],
  ['claude', 'anthropic'], ['anthropic-messages', 'anthropic'],
]);

/** "did you mean" target for an unknown protocol string (SCHEMA 3), or null. */
export function protocolHint(name: string): ProtocolId | null {
  const mapped = PROTOCOL_HINTS.get(name);
  if (mapped) return mapped;
  const near = closestKey(name, PROTOCOL_IDS);
  return near as ProtocolId | null;
}

export interface ProtocolResult {
  /** The sanitized entry; null when it is skipped. */
  entry: ProtocolEntry | null;
  /** A well-formed protocol string this loader does not know (SCHEMA 4.2): skipped, not an error. */
  unknownName: string | null;
}

function checkKeyMaterialProps(raw: PlainObject, path: string, sink: Sink): void {
  for (const key of KEY_MATERIAL_PROPS) {
    if (hasOwn(raw, key)) {
      emit(sink, 'error', path + pointer(key), 'key-material', `property ${q(key)} must not appear in providers.json: API keys are never stored in this file`);
    }
  }
}

/**
 * `protocols[i]` (SCHEMA 3 / `#/$defs/protocol`). `envKeys`: the provider's
 * `envKey` names for the `${NAME}` rule (4.5), null to skip it.
 */
export function sanitizeProtocol(raw: unknown, path: string, sink: Sink, envKeys: readonly string[] | null): ProtocolResult {
  if (!isPlainObject(raw)) {
    emit(sink, 'error', path, 'invalid-field', 'a protocol entry must be an object');
    return { entry: null, unknownName: null };
  }
  const before = errorCount(sink);
  checkKeyMaterialProps(raw, path, sink);

  let protocol: ProtocolId | null = null;
  if (!hasOwn(raw, 'protocol')) {
    emit(sink, 'error', path + pointer('protocol'), 'missing-field', 'the protocol entry needs a "protocol" field');
  } else if (typeof raw.protocol !== 'string') {
    emit(sink, 'error', path + pointer('protocol'), 'invalid-field', 'must be a string');
  } else if (isProtocolId(raw.protocol)) {
    protocol = raw.protocol;
  } else if (WELL_FORMED_PROTOCOL.test(raw.protocol)) {
    const hint = protocolHint(raw.protocol);
    emit(
      sink, 'warning', path + pointer('protocol'), 'unknown-protocol',
      `unknown protocol ${q(raw.protocol)}; entry skipped${hint ? `; did you mean '${hint}'?` : ''}`,
    );
    // The header rules of 4.5 hold for an entry this client skips as well, like the key-material properties above: a literal credential in a header of an
    // entry nobody here can use is still a secret in a file that may be synced or shared, and a client that rewrites the file would carry it on (step 3.5b2 review A-1).
    if (hasOwn(raw, 'headers')) checkHeaders(raw.headers, path + pointer('headers'), sink, envKeys);
    return { entry: null, unknownName: raw.protocol };
  } else {
    emit(sink, 'error', path + pointer('protocol'), 'invalid-field', `must be one of ${PROTOCOL_IDS.map((p) => `"${p}"`).join(', ')}`);
  }

  let baseUrl: string | null = null;
  if (!hasOwn(raw, 'baseUrl')) {
    emit(sink, 'error', path + pointer('baseUrl'), 'missing-field', 'the protocol entry needs a "baseUrl" field');
  } else if (typeof raw.baseUrl !== 'string' || !BASE_URL_PATTERN.test(raw.baseUrl)) {
    emit(sink, 'error', path + pointer('baseUrl'), 'invalid-field', 'must be an http:// or https:// URL without query string, fragment or user-info');
  } else {
    let host: string | null = null;
    try {
      host = new URL(raw.baseUrl).hostname;
    } catch {
      emit(sink, 'error', path + pointer('baseUrl'), 'invalid-field', 'is not a URL that can be requested', false);
    }
    if (host !== null) {
      baseUrl = raw.baseUrl;
      if (raw.baseUrl.startsWith('http://') && !isLoopbackHost(host)) {
        emit(sink, 'warning', path + pointer('baseUrl'), 'insecure-url', 'http:// to a host that is not loopback: the API key would travel in clear text', false);
      }
    }
  }

  let auth: AuthMode | undefined;
  if (hasOwn(raw, 'auth')) {
    const problem = enumRule(raw.auth, AUTHS, false);
    if (problem) emit(sink, 'error', path + pointer('auth'), 'invalid-field', problem);
    else auth = raw.auth as AuthMode;
  }
  let nativeTools: boolean | undefined;
  if (hasOwn(raw, 'nativeTools')) {
    const problem = booleanRule(raw.nativeTools, false);
    if (problem) emit(sink, 'error', path + pointer('nativeTools'), 'invalid-field', problem);
    else nativeTools = raw.nativeTools as boolean;
  }
  let headers: { [name: string]: string } | undefined;
  if (hasOwn(raw, 'headers')) {
    const checked = checkHeaders(raw.headers, path + pointer('headers'), sink, envKeys);
    if (checked) headers = checked;
  }
  let responsesDialect: ResponsesDialect | undefined;
  if (hasOwn(raw, 'responsesDialect')) {
    const problem = enumRule(raw.responsesDialect, DIALECTS, false);
    if (problem) emit(sink, 'error', path + pointer('responsesDialect'), 'invalid-field', problem);
    else {
      responsesDialect = raw.responsesDialect as ResponsesDialect;
      if (protocol !== null && protocol !== 'openai-responses') {
        emit(sink, 'warning', path + pointer('responsesDialect'), 'dialect-ignored', 'responsesDialect only applies to the openai-responses protocol and is ignored here', false);
      }
    }
  }
  let preferredBy: string[] | undefined;
  if (hasOwn(raw, 'preferredBy')) {
    const value = raw.preferredBy;
    if (!Array.isArray(value)) {
      emit(sink, 'error', path + pointer('preferredBy'), 'invalid-field', 'must be an array of client ids');
    } else {
      const seen = new Set<string>();
      let bad = false;
      value.forEach((item, i) => {
        const problem = stringRule(item, { pattern: CLIENT_ID_PATTERN, format: 'a client id like "cli" or "mac"' });
        if (problem) {
          bad = true;
          emit(sink, 'error', path + pointer('preferredBy', i), 'invalid-field', problem);
        } else if (seen.has(item as string)) {
          bad = true;
          emit(sink, 'error', path + pointer('preferredBy'), 'invalid-field', 'must not contain duplicates');
        } else {
          seen.add(item as string);
        }
      });
      if (!bad) preferredBy = [...(value as string[])];
    }
  }

  if (errorCount(sink) > before || protocol === null || baseUrl === null) return { entry: null, unknownName: null };
  const entry: ProtocolEntry = { protocol, baseUrl: normalizeBaseUrl(baseUrl, protocol) };
  if (auth !== undefined) entry.auth = auth;
  if (nativeTools !== undefined) entry.nativeTools = nativeTools;
  if (headers !== undefined) entry.headers = headers;
  if (responsesDialect !== undefined) entry.responsesDialect = responsesDialect;
  if (preferredBy !== undefined) entry.preferredBy = preferredBy;
  return { entry, unknownName: null };
}

// ---------------------------------------------------------------- model and family fields (SCHEMA 11 to 15)

function sanitizeSupports(value: unknown, path: string, sink: Sink): SupportsSpec | null | undefined {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    emit(sink, 'warning', path, 'invalid-field', 'must be an object or null; field dropped');
    return undefined;
  }
  const out: SupportsSpec = {};
  for (const key of SUPPORTS_KEYS) {
    if (!hasOwn(value, key)) continue;
    const problem = booleanRule(value[key], true);
    if (problem) emit(sink, 'warning', path + pointer(key), 'invalid-field', `${problem}; this key dropped`);
    else out[key] = value[key] as boolean | null;
  }
  warnUnknownKeys(value, SUPPORTS_KEYS, path, 'supports', true, sink);
  return out;
}

function sanitizeOutputFloor(value: unknown, path: string, sink: Sink): OutputFloorSpec | null | undefined {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    emit(sink, 'warning', path, 'invalid-field', 'must be an object or null; field dropped');
    return undefined;
  }
  let bad = false;
  const out: OutputFloorSpec = {};
  for (const key of FLOOR_KEYS) {
    if (!hasOwn(value, key)) continue;
    const problem = integerRule(value[key], 1, null, true);
    if (problem) {
      bad = true;
      emit(sink, 'warning', path + pointer(key), 'invalid-field', `${problem}; outputFloor dropped`);
    } else out[key] = value[key] as number | null;
  }
  warnUnknownKeys(value, FLOOR_KEYS, path, 'outputFloor', true, sink);
  return bad ? undefined : out;
}

function sanitizeReasoning(value: unknown, path: string, sink: Sink): ReasoningSpec | null | undefined {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    emit(sink, 'warning', path, 'invalid-field', 'must be an object or null; field dropped');
    return undefined;
  }
  let bad = false;
  const fail = (at: string, problem: string): void => {
    bad = true;
    emit(sink, 'warning', at, 'invalid-field', `${problem}; reasoning dropped`);
  };
  const out: ReasoningSpec = {};
  if (hasOwn(value, 'tiers')) {
    const tiers = value.tiers;
    if (tiers === null) out.tiers = null;
    else if (!Array.isArray(tiers)) fail(path + pointer('tiers'), 'must be an array of tiers or null');
    else {
      let ok = true;
      tiers.forEach((t, i) => {
        if (typeof t !== 'string' || !TIERS.includes(t as Tier)) {
          ok = false;
          fail(path + pointer('tiers', i), 'must be one of "low", "medium", "high", "max"');
        }
      });
      if (ok && new Set(tiers).size !== tiers.length) {
        ok = false;
        fail(path + pointer('tiers'), 'must not contain duplicates');
      }
      if (ok && tiers.length > 4) {
        ok = false;
        fail(path + pointer('tiers'), 'must have at most 4 entries');
      }
      if (ok) out.tiers = [...(tiers as Tier[])];
    }
  }
  if (hasOwn(value, 'maxSentAs')) {
    const problem = enumRule(value.maxSentAs, MAX_SENT_AS, true);
    if (problem) fail(path + pointer('maxSentAs'), problem);
    else out.maxSentAs = value.maxSentAs as MaxSentAs | null;
  }
  if (hasOwn(value, 'default')) {
    const problem = enumRule(value.default, TIERS, true);
    if (problem) fail(path + pointer('default'), problem);
    else out.default = value.default as Tier | null;
  }
  if (hasOwn(value, 'offWithTools')) {
    const problem = booleanRule(value.offWithTools, true);
    if (problem) fail(path + pointer('offWithTools'), problem);
    else out.offWithTools = value.offWithTools as boolean | null;
  }
  if (hasOwn(value, 'param')) {
    const param = value.param;
    const shapeProblem = (v: unknown): Problem =>
      stringRule(v, { pattern: SHAPE_NAME_PATTERN, format: 'a shape name like "reasoning_effort"' });
    if (param === null) out.param = null;
    else if (typeof param === 'string') {
      const problem = shapeProblem(param);
      if (problem) fail(path + pointer('param'), problem);
      else if (!isReasoningShape(param)) {
        emit(sink, 'warning', path + pointer('param'), 'unknown-shape', `unknown reasoning shape ${q(param)} ignored; known: ${REASONING_SHAPES.join(', ')}`, false);
      } else out.param = param;
    } else if (isPlainObject(param)) {
      const map = newObject() as { [protocol: string]: string };
      for (const key of Object.keys(param)) {
        if (!PARAM_KEY_PATTERN.test(key)) {
          fail(path + pointer('param', key), 'protocol key must be like "anthropic" or "openai-chat"');
          continue;
        }
        const problem = shapeProblem(param[key]);
        if (problem) fail(path + pointer('param', key), problem);
        else if (!isReasoningShape(param[key])) {
          emit(sink, 'warning', path + pointer('param', key), 'unknown-shape', `unknown reasoning shape ${q(param[key] as string)} ignored; known: ${REASONING_SHAPES.join(', ')}`, false);
        } else setOwn(map, key, param[key]);
      }
      if (Object.keys(map).length > 0) out.param = map;
    } else {
      fail(path + pointer('param'), 'must be null, a shape name or a map of protocol to shape name');
    }
  }
  warnUnknownKeys(value, REASONING_KEYS, path, 'reasoning', true, sink);
  if (bad) return undefined;
  if (Array.isArray(out.tiers) && out.maxSentAs && !out.tiers.includes('max')) {
    emit(sink, 'warning', path + pointer('maxSentAs'), 'max-sent-as-without-max', 'maxSentAs has no effect: tiers does not include "max"', false);
  }
  return out;
}

function sanitizePrice(value: unknown, path: string, sink: Sink): PriceSpec | null | undefined {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    emit(sink, 'warning', path, 'invalid-field', 'must be an object or null; field dropped');
    return undefined;
  }
  let bad = false;
  const fail = (at: string, problem: string, code: DiagnosticCode = 'invalid-field'): void => {
    bad = true;
    emit(sink, 'warning', at, code, `${problem}; price dropped`);
  };
  const out: PriceSpec = {};
  for (const key of ['in', 'out', 'cacheRead', 'cacheWrite', 'cacheReadRatio', 'cacheWriteRatio'] as const) {
    if (!hasOwn(value, key)) continue;
    const problem = numberRule(value[key], true);
    if (problem) fail(path + pointer(key), problem);
    else out[key] = value[key] as number | null;
  }
  // dependentRequired: `in` and `out` come together (a base group with one of them is invalid)
  if (hasOwn(value, 'in') !== hasOwn(value, 'out')) {
    fail(path + pointer(hasOwn(value, 'in') ? 'out' : 'in'), 'the base price needs both "in" and "out"', 'missing-field');
  }
  if (hasOwn(value, 'longPrompt')) {
    const long = value.longPrompt;
    if (long === null) out.longPrompt = null;
    else if (!isPlainObject(long)) fail(path + pointer('longPrompt'), 'must be an object or null');
    else {
      const lp: PlainObject = {};
      let ok = true;
      for (const key of ['over', 'in', 'out'] as const) {
        if (!hasOwn(long, key)) {
          ok = false;
          fail(path + pointer('longPrompt', key), `longPrompt needs "${key}"`, 'missing-field');
          continue;
        }
        const problem = key === 'over' ? integerRule(long[key], 1, null, false) : numberRule(long[key], false);
        if (problem) {
          ok = false;
          fail(path + pointer('longPrompt', key), problem);
        } else lp[key] = long[key];
      }
      for (const key of ['cacheRead', 'cacheWrite'] as const) {
        if (!hasOwn(long, key)) continue;
        const problem = numberRule(long[key], true);
        if (problem) {
          ok = false;
          fail(path + pointer('longPrompt', key), problem);
        } else lp[key] = long[key];
      }
      warnUnknownKeys(long, LONG_PROMPT_KEYS, path + pointer('longPrompt'), 'price.longPrompt', true, sink);
      if (ok) out.longPrompt = lp as unknown as PriceSpec['longPrompt'];
    }
  }
  warnUnknownKeys(value, PRICE_KEYS, path, 'price', true, sink);
  if (bad) return undefined;
  for (const [absolute, ratio] of [['cacheRead', 'cacheReadRatio'], ['cacheWrite', 'cacheWriteRatio']] as const) {
    if (typeof out[absolute] === 'number' && typeof out[ratio] === 'number') {
      emit(sink, 'warning', path + pointer(ratio), 'cache-rate-and-ratio', `${absolute} and ${ratio} are both set; ${absolute} wins`, false);
    }
  }
  return out;
}

/** The fields model entries and families share (SCHEMA 11). Invalid ones are dropped with a warning (18, "Model or family field"). */
function sanitizeCommonFields(raw: PlainObject, path: string, sink: Sink, out: PlainObject): void {
  const intField = (key: string, min: number, max: number): void => {
    if (!hasOwn(raw, key)) return;
    const problem = integerRule(raw[key], min, max, true);
    if (problem) emit(sink, 'warning', path + pointer(key), 'invalid-field', `${problem}; field dropped`);
    else setOwn(out, key, raw[key] === 0 ? 0 : raw[key]);
  };
  intField('contextWindow', 1, 100_000_000);
  intField('maxOutputTokens', 1, 10_000_000);
  intField('requestTimeoutMs', 0, 3_600_000);
  const objectField = (key: string, sanitize: (v: unknown, p: string, s: Sink) => unknown): void => {
    if (!hasOwn(raw, key)) return;
    const result = sanitize(raw[key], path + pointer(key), sink);
    if (result !== undefined) setOwn(out, key, result);
  };
  objectField('outputFloor', sanitizeOutputFloor);
  objectField('supports', sanitizeSupports);
  objectField('reasoning', sanitizeReasoning);
  objectField('price', sanitizePrice);
}

/** `models.list[i]` (SCHEMA 11 / `#/$defs/modelEntry`). null: the entry is ignored with a warning. */
export function sanitizeModelEntry(raw: unknown, path: string, sink: Sink): ModelEntry | null {
  if (!isPlainObject(raw)) {
    emit(sink, 'warning', path, 'invalid-entry', 'a model entry must be an object; entry ignored');
    return null;
  }
  let fatal = false;
  const ignore = (at: string, code: DiagnosticCode, message: string): void => {
    fatal = true;
    emit(sink, 'warning', at, code, `${message}; entry ignored`);
  };
  let id = '';
  if (!hasOwn(raw, 'id')) ignore(path + pointer('id'), 'missing-field', 'a model entry needs an "id"');
  else {
    const problem = stringRule(raw.id, { min: 1, pattern: NO_SPACE, format: 'a non-empty id without whitespace' });
    if (problem) ignore(path + pointer('id'), 'invalid-field', problem);
    else id = raw.id as string;
  }
  if (hasOwn(raw, 'match')) ignore(path + pointer('match'), 'invalid-entry', 'a model entry has "id", not "match" (that is for families)');

  const out: PlainObject = {};
  if (hasOwn(raw, 'aliases')) {
    const value = raw.aliases;
    let ok = Array.isArray(value);
    if (!ok) emit(sink, 'warning', path + pointer('aliases'), 'invalid-field', 'must be an array of ids; field dropped');
    else {
      (value as unknown[]).forEach((alias, i) => {
        const problem = stringRule(alias, { min: 1, pattern: NO_SPACE, format: 'a non-empty id without whitespace' });
        if (problem) {
          ok = false;
          emit(sink, 'warning', path + pointer('aliases', i), 'invalid-field', `${problem}; aliases dropped`);
        }
      });
      if (ok && new Set(value as unknown[]).size !== (value as unknown[]).length) {
        ok = false;
        emit(sink, 'warning', path + pointer('aliases'), 'invalid-field', 'must not contain duplicates; aliases dropped');
      }
      if (ok) out.aliases = [...(value as string[])];
    }
  }
  if (hasOwn(raw, 'replacedBy')) {
    const value = raw.replacedBy;
    const problem = value === null ? null : stringRule(value, { min: 1 });
    if (problem) emit(sink, 'warning', path + pointer('replacedBy'), 'invalid-field', `${problem} or null; field dropped`);
    else out.replacedBy = value;
  }
  if (hasOwn(raw, 'hidden')) {
    const problem = booleanRule(raw.hidden, true);
    if (problem) emit(sink, 'warning', path + pointer('hidden'), 'invalid-field', `${problem}; field dropped`);
    else out.hidden = raw.hidden;
  }
  if (hasOwn(raw, 'name')) {
    const problem = stringRule(raw.name, { min: 1, max: 80 });
    if (problem) emit(sink, 'warning', path + pointer('name'), 'invalid-field', `${problem}; field dropped`);
    else out.name = raw.name;
  }
  if (hasOwn(raw, 'description')) {
    const problem = stringRule(raw.description, { max: 200 });
    if (problem) emit(sink, 'warning', path + pointer('description'), 'invalid-field', `${problem}; field dropped`);
    else out.description = raw.description;
  }
  sanitizeCommonFields(raw, path, sink, out);
  warnUnknownKeys(raw, ALL_ENTRY_KEYS, path, 'a model entry', false, sink);
  if (fatal) return null;
  return { id, ...out } as unknown as ModelEntry;
}

/** `families[i]` (SCHEMA 9.3, 11 / `#/$defs/familyEntry`). null: the entry is ignored with a warning. */
export function sanitizeFamilyEntry(raw: unknown, path: string, sink: Sink): FamilyEntry | null {
  if (!isPlainObject(raw)) {
    emit(sink, 'warning', path, 'invalid-entry', 'a family must be an object; entry ignored');
    return null;
  }
  let fatal = false;
  const ignore = (at: string, code: DiagnosticCode, message: string): void => {
    fatal = true;
    emit(sink, 'warning', at, code, `${message}; entry ignored`);
  };
  let match: string | string[] | null = null;
  const patternProblem = (value: unknown, at: string): boolean => {
    if (typeof value !== 'string' || value.length === 0) {
      ignore(at, 'invalid-field', 'a pattern must be a non-empty string');
      return true;
    }
    if (value.includes('/')) {
      ignore(at, 'match-slash', "a pattern must not contain '/': canon() drops everything up to the last '/', so such a pattern would become a catch-all");
      return true;
    }
    return false;
  };
  if (!hasOwn(raw, 'match')) ignore(path + pointer('match'), 'missing-field', 'a family needs a "match"');
  else if (typeof raw.match === 'string') {
    if (!patternProblem(raw.match, path + pointer('match'))) match = raw.match;
  } else if (Array.isArray(raw.match)) {
    if (raw.match.length === 0) ignore(path + pointer('match'), 'invalid-field', '"match" must not be an empty array');
    else if (raw.match.length > MAX_PATTERNS) {
      // SCHEMA 9.3, 18 (revision B): counted on the array as written, before duplicates are removed. One warning for
      // the array; the patterns are not walked (a hostile family would otherwise warn once per pattern) and not quoted.
      ignore(path + pointer('match'), 'invalid-field', `"match" has more than ${MAX_PATTERNS} patterns (the limit is counted before duplicates are removed; use a glob instead)`);
    } else {
      let bad = false;
      raw.match.forEach((pattern, i) => {
        if (patternProblem(pattern, path + pointer('match', i))) bad = true;
      });
      if (!bad) {
        const seen = new Set<string>();
        const kept: string[] = [];
        (raw.match as string[]).forEach((pattern, i) => {
          const key = canon(pattern);
          if (seen.has(key)) {
            emit(sink, 'warning', path + pointer('match', i), 'duplicate-pattern', 'duplicate pattern in the same family removed', false);
          } else {
            seen.add(key);
            kept.push(pattern);
          }
        });
        match = kept;
      }
    }
  } else {
    ignore(path + pointer('match'), 'invalid-field', '"match" must be a string or an array of strings');
  }
  for (const key of ['id', 'aliases', 'replacedBy', 'hidden']) {
    if (hasOwn(raw, key)) ignore(path + pointer(key), 'invalid-entry', `a family has no ${q(key)} (that is for model entries)`);
  }
  const out: PlainObject = {};
  sanitizeCommonFields(raw, path, sink, out);
  warnUnknownKeys(raw, ALL_ENTRY_KEYS, path, 'a family', false, sink);
  if (fatal || match === null) return null;
  return { match, ...out } as unknown as FamilyEntry;
}

// ---------------------------------------------------------------- provider (SCHEMA 2, 7, 8, 18.1 step 2)

export interface ProviderShell {
  id: string;
  name: string;
  kind: ProviderKind;
  description?: string;
  hint?: string;
  keyUrl?: string;
  envKey: string[];
  flatFee: boolean;
  quirks: ProviderQuirks;
  endpoint: string | null;
  defaultModel?: string;
  request: ProviderRequest;
  /** The three arrays 18.1 step 2 does not descend into, as found in the file. */
  protocols: unknown[];
  modelList: unknown[];
  families: unknown[];
}

/**
 * The provider object WITHOUT descending into `protocols`, `models.list` and
 * `families` (SCHEMA 18.1 step 2), but with their length limits. Returns null
 * when it has an error (the provider is disabled). An unknown `kind` is only a
 * warning (the provider behaves as `generic`).
 */
export function checkProviderShell(raw: PlainObject, path: string, sink: Sink): ProviderShell | null {
  const before = errorCount(sink);
  checkKeyMaterialProps(raw, path, sink);
  const field = (key: string, rule: (v: unknown) => Problem): boolean => {
    if (!hasOwn(raw, key)) return false;
    const problem = rule(raw[key]);
    if (problem) {
      emit(sink, 'error', path + pointer(key), 'invalid-field', problem);
      return false;
    }
    return true;
  };
  const required = (key: string, rule: (v: unknown) => Problem): boolean => {
    if (!hasOwn(raw, key)) {
      emit(sink, 'error', path + pointer(key), 'missing-field', `the provider needs a "${key}" field`);
      return false;
    }
    return field(key, rule);
  };

  const idOk = required('id', (v) => stringRule(v, { pattern: ID_PATTERN, format: 'lowercase letters, digits, ".", "_" or "-" (1 to 48 characters), starting with a letter or digit' }));
  const nameOk = required('name', (v) => stringRule(v, { min: 1, max: 80 }));

  let kind: ProviderKind = 'generic';
  if (hasOwn(raw, 'kind')) {
    if (typeof raw.kind === 'string' && (KINDS as readonly string[]).includes(raw.kind)) kind = raw.kind as ProviderKind;
    else emit(sink, 'warning', path + pointer('kind'), 'unknown-kind', `unknown kind; the provider behaves as "generic" (known: ${KINDS.join(', ')})`);
  }
  const descriptionOk = field('description', (v) => stringRule(v, { max: 200 }));
  const hintOk = field('hint', (v) => stringRule(v, { max: 200 }));
  const keyUrlOk = field('keyUrl', (v) => stringRule(v, { pattern: KEY_URL_PATTERN, format: 'an https:// URL without whitespace' }));

  let envKey: string[] = [];
  let envKeyOk = true;
  if (hasOwn(raw, 'envKey')) {
    const value = raw.envKey;
    const nameProblem = (v: unknown): Problem => stringRule(v, { pattern: ENV_NAME_PATTERN, format: 'an environment variable name like ZAI_API_KEY' });
    if (typeof value === 'string') {
      const problem = nameProblem(value);
      if (problem) envKeyOk = false;
      else envKey = [value];
      if (problem) emit(sink, 'error', path + pointer('envKey'), 'invalid-field', problem);
    } else if (Array.isArray(value)) {
      if (value.length === 0) {
        envKeyOk = false;
        emit(sink, 'error', path + pointer('envKey'), 'invalid-field', 'must not be an empty array');
      } else {
        value.forEach((item, i) => {
          const problem = nameProblem(item);
          if (problem) {
            envKeyOk = false;
            emit(sink, 'error', path + pointer('envKey', i), 'invalid-field', problem);
          }
        });
        if (envKeyOk && new Set(value).size !== value.length) {
          envKeyOk = false;
          emit(sink, 'error', path + pointer('envKey'), 'invalid-field', 'must not contain duplicates');
        }
        if (envKeyOk) envKey = [...(value as string[])];
      }
    } else {
      envKeyOk = false;
      emit(sink, 'error', path + pointer('envKey'), 'invalid-field', 'must be an environment variable name or an array of names');
    }
  }
  let flatFee = false;
  if (field('flatFee', (v) => booleanRule(v, false))) flatFee = raw.flatFee as boolean;

  let protocols: unknown[] = [];
  if (!hasOwn(raw, 'protocols')) {
    emit(sink, 'error', path + pointer('protocols'), 'missing-field', 'the provider needs a "protocols" array');
  } else if (!Array.isArray(raw.protocols)) {
    emit(sink, 'error', path + pointer('protocols'), 'invalid-field', 'must be an array');
  } else if (raw.protocols.length === 0) {
    emit(sink, 'error', path + pointer('protocols'), 'invalid-field', 'needs at least one protocol entry');
  } else if (raw.protocols.length > MAX_PROTOCOLS) {
    emit(sink, 'error', path + pointer('protocols'), 'invalid-field', `has more than ${MAX_PROTOCOLS} entries`);
  } else protocols = raw.protocols;

  const quirks: ProviderQuirks = {};
  if (hasOwn(raw, 'quirks')) {
    const value = raw.quirks;
    if (!isPlainObject(value)) emit(sink, 'error', path + pointer('quirks'), 'invalid-field', 'must be an object');
    else {
      for (const key of ['noStreamWithTools', 'useMaxCompletionTokens'] as const) {
        if (!hasOwn(value, key)) continue;
        const problem = booleanRule(value[key], false);
        if (problem) emit(sink, 'error', path + pointer('quirks', key), 'invalid-field', problem);
        else quirks[key] = value[key] as boolean;
      }
      if (hasOwn(value, 'maxOutputTokens')) {
        const problem = integerRule(value.maxOutputTokens, 1, 10_000_000, true);
        if (problem) emit(sink, 'error', path + pointer('quirks', 'maxOutputTokens'), 'invalid-field', problem);
        else quirks.maxOutputTokens = value.maxOutputTokens as number | null;
      }
    }
  }

  let endpoint: string | null = null;
  let modelList: unknown[] = [];
  if (hasOwn(raw, 'models')) {
    const models = raw.models;
    if (!isPlainObject(models)) emit(sink, 'error', path + pointer('models'), 'invalid-field', 'must be an object');
    else {
      if (hasOwn(models, 'list')) {
        if (!Array.isArray(models.list)) emit(sink, 'error', path + pointer('models', 'list'), 'invalid-field', 'must be an array');
        else if (models.list.length > MAX_MODELS) {
          emit(sink, 'error', path + pointer('models', 'list'), 'invalid-field', `has more than ${MAX_MODELS} entries`);
        } else modelList = models.list;
      }
      if (hasOwn(models, 'endpoint') && models.endpoint !== null) {
        const value = models.endpoint;
        if (typeof value !== 'string' || !ENDPOINT_PATTERN.test(value)) {
          emit(sink, 'error', path + pointer('models', 'endpoint'), 'invalid-field', 'must be a path starting with a single "/" or an http(s):// URL');
        } else if (ENDPOINT_DOTDOT.test(value)) {
          emit(sink, 'error', path + pointer('models', 'endpoint'), 'invalid-field', 'must not contain a ".." path segment');
        } else endpoint = value;
      }
    }
  }
  let families: unknown[] = [];
  if (hasOwn(raw, 'families')) {
    if (!Array.isArray(raw.families)) emit(sink, 'error', path + pointer('families'), 'invalid-field', 'must be an array');
    else if (raw.families.length > MAX_FAMILIES) {
      emit(sink, 'error', path + pointer('families'), 'invalid-field', `has more than ${MAX_FAMILIES} entries`);
    } else families = raw.families;
  }
  const defaultModelOk = field('defaultModel', (v) => stringRule(v, { min: 1 }));

  const request: ProviderRequest = {};
  if (hasOwn(raw, 'request')) {
    const value = raw.request;
    if (!isPlainObject(value)) emit(sink, 'error', path + pointer('request'), 'invalid-field', 'must be an object');
    else {
      checkKeyMaterialProps(value, path + pointer('request'), sink);
      if (hasOwn(value, 'body')) {
        if (!isPlainObject(value.body)) emit(sink, 'error', path + pointer('request', 'body'), 'invalid-field', 'must be an object');
        else {
          if (exceedsDepth(value.body, MAX_DEPTH)) {
            emit(sink, 'warning', path + pointer('request', 'body'), 'invalid-field', `request.body is nested deeper than ${MAX_DEPTH} levels; it is not used`, false);
          } else {
            // a copy: the sanitized config never shares an object with the raw JSON
            request.body = cloneValue(value.body) as { readonly [key: string]: unknown };
          }
          for (const key of Object.keys(value.body)) {
            if (RESERVED_BODY_KEYS.includes(key)) {
              emit(sink, 'warning', path + pointer('request', 'body', key), 'reserved-body-key', `request.body key ${q(key)} is reserved for the client and ignored`, false);
            } else if (DANGEROUS_KEYS.includes(key)) {
              emit(sink, 'warning', path + pointer('request', 'body', key), 'reserved-body-key', `request.body key ${q(key)} is never copied and ignored`, false);
            }
          }
        }
      }
      if (hasOwn(value, 'headers')) {
        const checked = checkHeaders(value.headers, path + pointer('request', 'headers'), sink, envKeyOk ? envKey : null);
        if (checked) request.headers = checked;
      }
    }
  }

  if (errorCount(sink) > before || !idOk || !nameOk) return null;
  const shell: ProviderShell = {
    id: raw.id as string,
    name: raw.name as string,
    kind,
    envKey,
    flatFee,
    quirks,
    endpoint,
    request,
    protocols,
    modelList,
    families,
  };
  if (descriptionOk) shell.description = raw.description as string;
  if (hintOk) shell.hint = raw.hint as string;
  if (keyUrlOk) shell.keyUrl = raw.keyUrl as string;
  if (defaultModelOk) shell.defaultModel = raw.defaultModel as string;
  return shell;
}

// ---------------------------------------------------------------- semantic checks (SCHEMA 18, "Warning only")

export interface Indexed<T> {
  value: T;
  /** Position in the file's array (before ignored entries were removed). */
  index: number;
}

/**
 * The warnings that need more than one entry: the same pattern in two families
 * (9.4), `replacedBy` targets (8.2), an unreachable `defaultModel` (2), and a
 * resolved `price` without a base group (15.1). All level warning.
 */
export function checkSemantics(
  input: {
    path: string;
    models: ReadonlyArray<Indexed<ModelEntry>>;
    families: ReadonlyArray<Indexed<FamilyEntry>>;
    defaultModel: string | undefined;
    hasEndpoint: boolean;
  },
  sink: Sink,
): void {
  const { path } = input;
  const list = input.models.map((m) => m.value);
  // The same pattern in two families matters only where both set the same field: then "later wins" decides
  // (SCHEMA 9.4). claude.json repeats patterns across families with disjoint fields; that is not a conflict.
  // One warning per PAIR (later family, earlier family), however many patterns they share (SCHEMA 9.4, B.1): for each
  // pattern of the later family only the NEAREST earlier family that has the pattern and sets one of the same
  // top-level fields counts, and the distinct earlier families found that way each get one warning.
  const seenPatterns = new Map<string, Array<{ index: number; fields: Set<string> }>>();
  for (const { value, index } of input.families) {
    const fields = new Set(Object.keys(value).filter((k) => k !== 'match'));
    const fieldList = [...fields];
    const patterns = typeof value.match === 'string' ? [value.match] : [...value.match];
    const collidesWith = new Set<number>();
    for (const pattern of patterns) {
      const key = canon(pattern);
      const earlier = seenPatterns.get(key) ?? [];
      for (let i = earlier.length - 1; i >= 0; i--) {
        const e = earlier[i] as { index: number; fields: Set<string> };
        if (e.index !== index && fieldList.some((f) => e.fields.has(f))) {
          collidesWith.add(e.index);
          break;
        }
      }
      if (!earlier.some((e) => e.index === index)) earlier.push({ index, fields });
      seenPatterns.set(key, earlier);
    }
    for (const other of [...collidesWith].sort((a, b) => a - b)) {
      emit(sink, 'warning', path + pointer('families', index, 'match'), 'duplicate-pattern', `a pattern is shared with family ${other} and both set the same field; the later family wins`, false);
    }
  }
  for (const { value, index } of input.models) {
    if (typeof value.replacedBy !== 'string') continue;
    const at = path + pointer('models', 'list', index, 'replacedBy');
    const target = findEntry(list, value.replacedBy);
    if (!target) emit(sink, 'warning', at, 'replaced-by', 'the replacement is not an entry of this provider', false);
    else if (typeof target.entry.replacedBy === 'string') {
      emit(sink, 'warning', at, 'replaced-by', 'the replacement is itself replaced (chains are not followed)', false);
    } else if (target.entry.hidden === true) {
      emit(sink, 'warning', at, 'replaced-by', 'the replacement is a hidden entry, not a visible one', false);
    }
  }
  if (input.defaultModel !== undefined && !input.hasEndpoint) {
    const hit = findEntry(list, input.defaultModel);
    if (!hit || isHiddenEntry(hit.entry)) {
      emit(sink, 'warning', path + pointer('defaultModel'), 'default-model', 'defaultModel does not name a visible entry of models.list (and models.endpoint is not set)', false);
    }
  }
  // Every listed model is resolved against the same families, so their patterns are canonicalised once. Matching
  // each model against freshly canonicalised patterns cost models x patterns x canon: 1000 x 88,000, which fits in
  // the 1 MiB limit, took 5 to 13 seconds to load (review m1).
  const provider = { models: { list }, families: input.families.map((f) => f.value) };
  const compiled = compileFamilies(provider.families);
  for (const { value, index } of input.models) {
    if (hasPriceWithoutBase(accumulate(provider, value.id, compiled).acc)) {
      emit(sink, 'warning', path + pointer('models', 'list', index, 'price'), 'price-without-base', 'the resolved price has no base group ("in" and "out"), so it counts as no price', false);
    }
  }
}

// ---------------------------------------------------------------- strict document validation

export interface DocumentValidation {
  valid: boolean;
  /** Every violation of providers.schema.json, as errors. */
  errors: Diagnostic[];
}

/**
 * The strict reading (SCHEMA 18.1, "the schema is the definition of v1"): does
 * `doc` satisfy providers.schema.json? Mirrors the schema property by property,
 * including what the loader later downgrades (unknown kind, unknown protocol,
 * schemaVersion other than 1).
 *
 * It is the SCHEMA reading only, not the whole check of a file about to be
 * written or imported. It accepts documents the loader rejects or degrades: a
 * `${NAME}` outside `envKey`, a duplicate provider id or protocol, a `baseUrl`
 * that matches the schema pattern but that `new URL()` refuses (`https://x:99999`,
 * `https://:80`: a pattern cannot express that, SCHEMA 3), duplicate model ids,
 * and every warning (unreachable `defaultModel`, `replacedBy` chains, unknown
 * keys...). It does reject what the schema's patterns and limits reject, since
 * revision B a header value with CR, LF or NUL (`protocols[].headers` and
 * `request.headers`) and a `match` of more than 50 patterns. For write or
 * import, also run `parse(JSON.stringify(doc))` and look at its diagnostics and
 * disabled providers (step 3.5 composes the two).
 */
export function validateDocument(doc: unknown): DocumentValidation {
  const sink: Sink = [];
  if (!isPlainObject(doc)) {
    emit(sink, 'error', '', 'invalid-root', 'the document must be an object');
  } else {
    if (!hasOwn(doc, 'schemaVersion')) emit(sink, 'error', pointer('schemaVersion'), 'missing-field', 'schemaVersion is required');
    else if (doc.schemaVersion !== 1) emit(sink, 'error', pointer('schemaVersion'), 'invalid-schema-version', 'schemaVersion must be 1');
    if (!hasOwn(doc, 'providers')) emit(sink, 'error', pointer('providers'), 'missing-field', 'providers is required');
    else if (!Array.isArray(doc.providers)) emit(sink, 'error', pointer('providers'), 'invalid-providers', 'providers must be an array');
    else {
      if (doc.providers.length > MAX_PROVIDERS) {
        emit(sink, 'error', pointer('providers'), 'too-many-providers', `providers has more than ${MAX_PROVIDERS} entries`);
      }
      doc.providers.forEach((provider, i) => {
        const path = pointer('providers', i);
        if (!isPlainObject(provider)) {
          emit(sink, 'error', path, 'invalid-provider', 'a provider must be an object');
          return;
        }
        const shell = checkProviderShell(provider, path, sink);
        const envKeys = shell ? shell.envKey : null;
        const lists = {
          protocols: Array.isArray(provider.protocols) ? provider.protocols : [],
          models: isPlainObject(provider.models) && Array.isArray(provider.models.list) ? provider.models.list : [],
          families: Array.isArray(provider.families) ? provider.families : [],
        };
        lists.protocols.forEach((entry, j) => {
          sanitizeProtocol(entry, path + pointer('protocols', j), sink, envKeys);
        });
        lists.models.forEach((entry, j) => {
          sanitizeModelEntry(entry, path + pointer('models', 'list', j), sink);
        });
        lists.families.forEach((entry, j) => {
          sanitizeFamilyEntry(entry, path + pointer('families', j), sink);
        });
      });
    }
  }
  const errors: Diagnostic[] = sink
    .filter((issue) => issue.schema)
    .map((issue) => ({ level: 'error' as const, path: issue.path, message: issue.message, code: issue.code }));
  return { valid: errors.length === 0, errors };
}
