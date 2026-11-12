/**
 * Editing providers.json: the pure half (Codeep 4.0, phase 3, step 3.5b1; SCHEMA 1 "Writing", "Unknown fields", "Disabled entries", 18).
 *
 * Nothing here touches a file. An operation takes the PARSED ROOT of the file (`ParseResult.root`: the JSON exactly as `JSON.parse` produced it), changes ONE provider
 * and gives back a new root; the input is never modified (every result is a JSON copy). `storeFs.ts` is the half that reads and writes the file around these.
 *
 * What an operation promises (and src/providers/store.test.ts / store.properties.test.ts check on generated documents):
 *   - only the provider it names changes. Every other element of `providers` (a disabled one, one with fields this client does not know, a value that is not even an object)
 *     comes back as the SAME JSON, with its keys in the same order; unknown fields on the root and at every level below the touched provider's own edit stay;
 *   - the text of the result, parsed again with the client's own `parse` (client `cli`), shows the touched provider without an error and not disabled, and no other
 *     provider whose state (usable or disabled, and why) differs from before. A change that fails this is REFUSED with a message, never written. That is also how key material
 *     (`apiKey`, a literal in a credential header) is kept out of the file: the loader calls it an error and the result is refused;
 *   - the serialization is 2-space JSON with a trailing newline and is idempotent: parse then serialize then parse then serialize gives the same text.
 *
 * Known limits, on purpose: the file is rewritten from what JSON.parse gave, so (1) a key that appears twice in one object keeps its last value (SCHEMA 1), (2) keys that are
 * integers (`"1"`) come first in ascending order in every JS object, so a file that had them elsewhere has them moved, (3) numbers are the JS doubles the parser made of them
 * (a number the parser reads as Infinity is refused instead of written as null), (4) a byte order mark and the original indentation are not kept.
 *
 * Imports: the loader and node-free helpers only, so the compiled package runs this file in a bare directory.
 */
import { MAX_FILE_BYTES, parse } from './loader';
import type { Diagnostic, LoadedProvider, ParseResult } from './types';
import { MAX_PROVIDERS } from './validate';
import { hasOwn, isPlainObject, safeText } from './util';

/** The parsed root object of a providers.json (see `ParseResult.root`). */
export type JsonRoot = Record<string, unknown>;

export type Operation =
  | { readonly kind: 'add'; readonly element: unknown }
  | { readonly kind: 'replace'; readonly id: string; readonly element: unknown }
  | { readonly kind: 'remove'; readonly id: string }
  /** `protocolIndex` is the position in the RAW `protocols` array of the file (the loader drops invalid and duplicate entries, so it is not the position in the loaded config). */
  | { readonly kind: 'set-base-url'; readonly id: string; readonly protocolIndex: number; readonly url: string };

export type OperationFailureCode =
  | 'bad-root' | 'bad-element' | 'not-json' | 'too-deep' | 'non-finite-number' | 'duplicate-id' | 'not-found' | 'id-changed' | 'bad-protocol-index' | 'bad-url'
  | 'too-many-providers' | 'too-large' | 'invalid-result' | 'neighbour-changed' | 'internal';

export interface OperationFailure {
  readonly ok: false;
  readonly code: OperationFailureCode;
  /** One sentence for the user. Names fields and positions; an id it quotes has gone through safeText. Never another value from the file. */
  readonly message: string;
  /** The loader's errors for the touched provider, when that is why the change was refused. */
  readonly diagnostics?: readonly Diagnostic[];
}

export interface OperationSuccess {
  readonly ok: true;
  readonly root: JsonRoot;
  /** The exact text to write (2-space indent, trailing newline). */
  readonly text: string;
  /** The id of the provider the operation was about. */
  readonly touchedId: string;
  /** What the loader says about the result for the touched provider (warnings only: an error would have refused the change); empty for `remove`. */
  readonly warnings: readonly Diagnostic[];
}

export type OperationResult = OperationSuccess | OperationFailure;

const MAX_JSON_DEPTH = 256;

/** An id as a message shows it: control, bidi and line-separator characters become '?' and it is cut at 60 characters (a caller's id may come from a file somebody else wrote). */
const shown = (id: unknown): string => safeText(String(id), 60);

const fail = (code: OperationFailureCode, message: string, diagnostics?: readonly Diagnostic[]): OperationFailure =>
  diagnostics ? { ok: false, code, message, diagnostics } : { ok: false, code, message };

/** The JSON text of a root: 2-space indent and a trailing newline (SCHEMA 1). */
export function serialize(root: unknown): string {
  return `${JSON.stringify(root, null, 2)}\n`;
}

/**
 * Whether `value` is plain JSON that survives `JSON.stringify` unchanged: null, booleans, finite numbers, strings, arrays and plain objects, nested at most 256 deep
 * (a cycle is deeper than that). Iterative, so a hostile document cannot overflow the stack here. `undefined`, a function, a symbol, a bigint, NaN, Infinity, a Date or a
 * Map would be dropped or turned into something else by the serializer.
 */
export function jsonProblem(value: unknown): 'not-json' | 'too-deep' | 'non-finite-number' | null {
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop() as [unknown, number];
    if (current === null || typeof current === 'boolean' || typeof current === 'string') continue;
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) return 'non-finite-number';
      continue;
    }
    if (depth > MAX_JSON_DEPTH) return 'too-deep';
    if (Array.isArray(current)) {
      for (const item of current) stack.push([item, depth + 1]);
      continue;
    }
    if (typeof current === 'object') {
      const proto = Object.getPrototypeOf(current);
      if (proto !== Object.prototype && proto !== null) return 'not-json';
      for (const key of Object.keys(current)) stack.push([(current as Record<string, unknown>)[key], depth + 1]);
      continue;
    }
    return 'not-json';
  }
  return null;
}

/** A copy made by the JSON round trip: own `__proto__` keys stay own data (JSON.parse defines them), nothing is shared with the input. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Order-sensitive deep equality of two JSON values, own keys only (a `__proto__` key is compared as the data it is). False when deeper than 256. */
export function sameJson(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i], depth + 1)) return false;
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false;
    if (!sameJson((a as Record<string, unknown>)[keysA[i]], (b as Record<string, unknown>)[keysB[i]], depth + 1)) return false;
  }
  return true;
}

function providersOf(root: unknown): unknown[] | null {
  if (!isPlainObject(root) || !hasOwn(root, 'providers') || !Array.isArray(root.providers)) return null;
  return root.providers;
}

/** The position of the first element of `providers` whose own `id` is exactly `id` (the one the loader counts as that provider: later ones are duplicates). -1 for none. */
export function indexOfProvider(root: unknown, id: string): number {
  const list = providersOf(root);
  if (list === null) return -1;
  return list.findIndex((element) => isPlainObject(element) && hasOwn(element, 'id') && element.id === id);
}

/** The raw element of the provider with this id, or undefined. */
export function rawProvider(root: unknown, id: string): unknown {
  const at = indexOfProvider(root, id);
  return at < 0 ? undefined : (root as JsonRoot & { providers: unknown[] }).providers[at];
}

const BAD_ROOT = 'the file does not have a "providers" list that can be edited';

function elementId(element: unknown): string | null {
  return isPlainObject(element) && hasOwn(element, 'id') && typeof element.id === 'string' ? element.id : null;
}

type StepResult = { ok: true; root: JsonRoot; touchedId: string } | OperationFailure;

function checkJson(value: unknown): OperationFailure | null {
  const problem = jsonProblem(value);
  if (problem === null) return null;
  if (problem === 'non-finite-number') return fail(problem, 'the file holds a number the JSON reader turns into infinity; rewriting it would change it, so nothing was written');
  if (problem === 'too-deep') return fail(problem, 'a value is nested too deeply to be rewritten safely');
  return fail(problem, 'the value is not plain JSON');
}

/** Adds `element` at the end of `providers`. Refused when the id is empty, taken (by any element, also a disabled one) or the list would pass 100. */
export function addProvider(root: JsonRoot, element: unknown): StepResult {
  const list = providersOf(root);
  if (list === null) return fail('bad-root', BAD_ROOT);
  const id = elementId(element);
  if (id === null) return fail('bad-element', 'a provider is an object with a text "id"');
  const bad = checkJson(element);
  if (bad) return bad;
  if (indexOfProvider(root, id) >= 0) return fail('duplicate-id', `the file already has a provider with the id "${shown(id)}"`);
  if (list.length + 1 > MAX_PROVIDERS) return fail('too-many-providers', `the file would hold more than ${MAX_PROVIDERS} providers`);
  const next = cloneJson(root);
  (next.providers as unknown[]).push(cloneJson(element));
  return { ok: true, root: next, touchedId: id };
}

/** Replaces the provider `id` by `element`, at the same place in the list. The element keeps the id (a different id is a remove and an add). */
export function replaceProvider(root: JsonRoot, id: string, element: unknown): StepResult {
  const list = providersOf(root);
  if (list === null) return fail('bad-root', BAD_ROOT);
  if (elementId(element) === null) return fail('bad-element', 'a provider is an object with a text "id"');
  if (elementId(element) !== id) return fail('id-changed', 'the new provider has another id than the one it replaces; remove one and add the other');
  const bad = checkJson(element);
  if (bad) return bad;
  const at = indexOfProvider(root, id);
  if (at < 0) return fail('not-found', `the file has no provider with the id "${shown(id)}"`);
  const next = cloneJson(root);
  (next.providers as unknown[])[at] = cloneJson(element);
  return { ok: true, root: next, touchedId: id };
}

/** Removes the provider `id` (the first element that carries it). */
export function removeProvider(root: JsonRoot, id: string): StepResult {
  if (providersOf(root) === null) return fail('bad-root', BAD_ROOT);
  const at = indexOfProvider(root, id);
  if (at < 0) return fail('not-found', `the file has no provider with the id "${shown(id)}"`);
  const next = cloneJson(root);
  (next.providers as unknown[]).splice(at, 1);
  return { ok: true, root: next, touchedId: id };
}

/** Sets `baseUrl` of one protocol entry of the provider `id` (by position in the raw `protocols` array); nothing else changes. */
export function setProtocolBaseUrl(root: JsonRoot, id: string, protocolIndex: number, url: string): StepResult {
  if (providersOf(root) === null) return fail('bad-root', BAD_ROOT);
  if (typeof url !== 'string' || url === '') return fail('bad-url', 'the address must be a non-empty text');
  const at = indexOfProvider(root, id);
  if (at < 0) return fail('not-found', `the file has no provider with the id "${shown(id)}"`);
  const next = cloneJson(root);
  const provider = (next.providers as unknown[])[at];
  const protocols = isPlainObject(provider) && hasOwn(provider, 'protocols') ? provider.protocols : undefined;
  if (!Array.isArray(protocols) || !Number.isInteger(protocolIndex) || protocolIndex < 0 || protocolIndex >= protocols.length || !isPlainObject(protocols[protocolIndex])) {
    return fail('bad-protocol-index', `the provider "${shown(id)}" has no protocol entry at that position`);
  }
  (protocols[protocolIndex] as Record<string, unknown>).baseUrl = url;
  return { ok: true, root: next, touchedId: id };
}

function runStep(root: JsonRoot, op: Operation): StepResult {
  switch (op.kind) {
    case 'add': return addProvider(root, op.element);
    case 'replace': return replaceProvider(root, op.id, op.element);
    case 'remove': return removeProvider(root, op.id);
    case 'set-base-url': return setProtocolBaseUrl(root, op.id, op.protocolIndex, op.url);
    default: return fail('internal', 'unknown operation');
  }
}

/** Positions after the operation of the elements that were at `before` positions, or null for the touched one. */
function mapIndex(op: Operation, touchedAt: number, index: number): number | null {
  if (op.kind === 'add') return index;
  if (op.kind === 'remove') return index === touchedAt ? null : index > touchedAt ? index - 1 : index;
  return index === touchedAt ? null : index;
}

const errorsUnder = (diagnostics: readonly Diagnostic[], index: number): Diagnostic[] => {
  const base = `/providers/${index}`;
  return diagnostics.filter((d) => d.level === 'error' && (d.path === base || d.path.startsWith(`${base}/`)));
};
const warningsUnder = (diagnostics: readonly Diagnostic[], index: number): Diagnostic[] => {
  const base = `/providers/${index}`;
  return diagnostics.filter((d) => d.level === 'warning' && (d.path === base || d.path.startsWith(`${base}/`)));
};
const sameDiagnostic = (a: Diagnostic, b: Diagnostic): boolean => a.code === b.code && a.message === b.message && a.path === b.path;
const statusOf = (p: LoadedProvider | undefined): string => (p === undefined ? '' : `${p.id ?? ''}|${p.disabled ? p.disabled.code : ''}`);

/**
 * Applies one operation to a parsed root and checks the outcome the way SCHEMA 1 and 18 ask (see the header). Never throws; the input is not modified.
 *
 * The check parses the text of the result with the client's own `parse` (client `cli`) and compares it with the parse of the input:
 *   - the file as a whole stays valid and writable (no read-only version, at most 100 providers, at most 1 MiB);
 *   - the touched provider comes out usable (not disabled) and without an error (add, replace); for set-base-url without an error it did not have before;
 *   - every other provider keeps its id and its state (usable or the same disabled reason). Removing the first of two providers with one id would let the later one take over: refused.
 */
export function applyOperation(root: JsonRoot, op: Operation): OperationResult {
  try {
    if (providersOf(root) === null) return fail('bad-root', BAD_ROOT);
    const problem = checkJson(root);
    if (problem) return problem;
    const step = runStep(root, op);
    if (!step.ok) return step;
    const text = serialize(step.root);
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) return fail('too-large', 'the file would be larger than 1 MiB');
    if ((step.root.providers as unknown[]).length > MAX_PROVIDERS) return fail('too-many-providers', `the file would hold more than ${MAX_PROVIDERS} providers`);

    const before = parse(serialize(root), { client: 'cli' });
    const after = parse(text, { client: 'cli' });
    if (!after.fileValid || after.readOnly) return fail('invalid-result', 'the result would not be a file this client can read', after.diagnostics.filter((d) => d.level === 'error'));
    const touchedAt = op.kind === 'add' ? -1 : indexOfProvider(root, step.touchedId);

    // every other provider keeps its id and its state
    for (let i = 0; i < before.providers.length; i++) {
      const to = mapIndex(op, touchedAt, i);
      if (to === null) continue;
      if (statusOf(before.providers[i]) !== statusOf(after.providers[to])) {
        const name = before.providers[i].id ?? `#${i}`;
        return fail('neighbour-changed', `the change would alter another provider (${name}): its state in the file would no longer be the same; fix or remove that one first`);
      }
    }

    if (op.kind === 'remove') return { ok: true, root: step.root, text, touchedId: step.touchedId, warnings: [] };

    const afterAt = op.kind === 'add' ? (step.root.providers as unknown[]).length - 1 : touchedAt;
    const afterProvider = after.providers[afterAt];
    const afterErrors = errorsUnder(after.diagnostics, afterAt);
    const strict = op.kind !== 'set-base-url';
    const beforeErrors = strict || touchedAt < 0 ? [] : errorsUnder(before.diagnostics, touchedAt);
    const newErrors = afterErrors.filter((e) => !beforeErrors.some((b) => sameDiagnostic(b, e)));
    // a provider that comes out disabled is refused whatever it was before: nothing is written that the client could not use (SCHEMA 1, 18)
    if (newErrors.length > 0 || afterProvider === undefined || afterProvider.disabled !== null) {
      const reason = newErrors[0]?.message ?? afterProvider?.disabled?.reason ?? 'the provider could not be loaded';
      return fail('invalid-result', `the provider "${shown(step.touchedId)}" would not load: ${reason}`, newErrors);
    }
    return { ok: true, root: step.root, text, touchedId: step.touchedId, warnings: warningsUnder(after.diagnostics, afterAt) };
  } catch {
    return fail('internal', 'the change could not be applied');
  }
}

/** The element of the touched provider as the operation sees it in `root` (undefined when absent). `add` is about an id that must be ABSENT. */
export function touchedElement(root: unknown, op: Operation): unknown {
  return rawProvider(root, op.kind === 'add' ? (elementId(op.element) ?? '') : op.id);
}

/** For a caller that already has a `ParseResult`: its root as an editable root, or null when the file did not parse to one. */
export function rootOf(result: Pick<ParseResult, 'root' | 'fileValid'>): JsonRoot | null {
  return result.fileValid && providersOf(result.root) !== null ? (result.root as JsonRoot) : null;
}
