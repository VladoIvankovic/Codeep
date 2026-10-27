/**
 * Canonical ids, entry lookup, family matching and specificity.
 * SCHEMA.md sections 9.1 to 9.4. Pure; no regular expression is built from
 * file text (a glob such as `*a*a*a*b` must not backtrack).
 */
import type { FamilyEntry, ModelEntry } from './types';
import { isPlainObject } from './util';

/**
 * Lowercases the ASCII letters `A` to `Z` and nothing else (SCHEMA 9.1, revision
 * B). Every other character stays exactly as it is: no `toLowerCase()` over the
 * whole string, no special case for U+0130, no final sigma. The Unicode
 * lowercase tables of JavaScript, Swift and Python differ and change with the
 * runtime version; the ids a file has to match are ASCII. An id with a
 * non-ASCII letter still works, but it matches case-sensitively.
 */
export function asciiLowerCase(text: string): string {
  // Linear in the length, no allocation for an id without a capital letter.
  return /[A-Z]/.test(text) ? text.replace(/[A-Z]+/g, (run) => run.toLowerCase()) : text;
}

/**
 * `canon(s)` (SCHEMA 9.1): lowercase the ASCII letters only, drop everything up
 * to and including the last `/`, replace every `.` with `-`.
 * `anthropic/claude-opus-4.8` is `claude-opus-4-8`; `ÉCOLE-X` is `École-x`.
 */
export function canon(text: string): string {
  const lower = asciiLowerCase(text);
  return lower.slice(lower.lastIndexOf('/') + 1).replace(/\./g, '-');
}

export type EntryVia = 'raw' | 'canonical';

export interface EntryHit {
  entry: ModelEntry;
  /** Position in models.list. */
  index: number;
  via: EntryVia;
}

/**
 * `findEntry` (SCHEMA 9.2): (1) the first entry whose `id` or any alias equals
 * the requested id exactly; else (2) the first entry whose canonical id or
 * canonical alias equals canon(id); else null. An entry id does not match
 * dated variants; families do. Entries that are not objects, have a non-string
 * `id`, or list `aliases` that are not an array of strings (shapes the loader
 * drops, but a hand-built config may still carry) are skipped, never thrown on.
 */
export function findEntry(entries: readonly ModelEntry[] | undefined, requestedId: string): EntryHit | null {
  if (!Array.isArray(entries) || typeof requestedId !== 'string') return null;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] as ModelEntry;
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    if (entry.id === requestedId) return { entry, index, via: 'raw' };
    if (Array.isArray(entry.aliases) && entry.aliases.includes(requestedId)) return { entry, index, via: 'raw' };
  }
  const wanted = canon(requestedId);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] as ModelEntry;
    if (!isPlainObject(entry) || typeof entry.id !== 'string') continue;
    if (canon(entry.id) === wanted) return { entry, index, via: 'canonical' };
    if (Array.isArray(entry.aliases) && entry.aliases.some((alias) => typeof alias === 'string' && canon(alias) === wanted)) {
      return { entry, index, via: 'canonical' };
    }
  }
  return null;
}

/**
 * Glob match of an already canonical pattern against an already canonical id
 * (SCHEMA 9.3): each `*` matches any run of characters, everything else is
 * literal (`[`, `?` and `\` included). A pattern without `*` must be equal.
 * Segment search with indexOf, no backtracking.
 */
export function globMatches(canonicalPattern: string, canonicalId: string): boolean {
  if (!canonicalPattern.includes('*')) return canonicalPattern === canonicalId;
  return segmentsMatch(canonicalPattern.split('*'), canonicalId);
}

/** The body of globMatches for a pattern already split at its `*` (at least two segments). */
function segmentsMatch(segments: readonly string[], canonicalId: string): boolean {
  const first = segments[0] as string;
  const last = segments[segments.length - 1] as string;
  if (canonicalId.length < first.length + last.length) return false;
  if (!canonicalId.startsWith(first) || !canonicalId.endsWith(last)) return false;
  let position = first.length;
  const limit = canonicalId.length - last.length;
  for (let i = 1; i < segments.length - 1; i++) {
    const segment = segments[i] as string;
    if (segment === '') continue;
    const at = canonicalId.indexOf(segment, position);
    if (at === -1 || at + segment.length > limit) return false;
    position = at + segment.length;
  }
  return true;
}

/** Whether `pattern` (canonicalised here, `*` kept) matches the requested id (SCHEMA 9.3). */
export function patternMatches(pattern: string, requestedId: string): boolean {
  return globMatches(canon(pattern), canon(requestedId));
}

export interface Specificity {
  /** Number of literal characters (code points, `*` not counted). */
  literal: number;
  /** True for a pattern without `*`. */
  exact: boolean;
  /** File index of the family. */
  index: number;
}

function literalLength(canonicalPattern: string): number {
  let count = 0;
  for (const ch of canonicalPattern) if (ch !== '*') count++;
  return count;
}

/** Specificity of one pattern, without the family index: literal characters and the exact flag (SCHEMA 9.4). */
export function patternSpecificity(pattern: string): { literal: number; exact: boolean } {
  const canonical = canon(pattern);
  return { literal: literalLength(canonical), exact: !canonical.includes('*') };
}

/**
 * Total order (SCHEMA 9.4): literal characters, then exact beats glob, then the
 * later family in the file. Negative when `a` is less specific than `b`.
 */
export function compareSpecificity(a: Specificity, b: Specificity): number {
  if (a.literal !== b.literal) return a.literal - b.literal;
  if (a.exact !== b.exact) return a.exact ? 1 : -1;
  return a.index - b.index;
}

/** The patterns of a family as an array (`match` may be a string); non-string members are left out (SCHEMA 9.3, 11). */
export function familyPatterns(family: FamilyEntry): readonly string[] {
  const match = isPlainObject(family) ? family.match : undefined;
  if (typeof match === 'string') return [match];
  return Array.isArray(match) ? (match as readonly string[]).filter((p) => typeof p === 'string') : [];
}

export interface FamilyHit {
  /** File index of the family. */
  index: number;
  family: FamilyEntry;
  specificity: Specificity;
}

/** A family list with its patterns canonicalised once (see compileFamilies). Opaque to callers. */
export interface CompiledFamilies {
  readonly families: readonly FamilyEntry[];
  /** Canonical pattern without `*` to the positions of the families that carry it. */
  readonly exact: ReadonlyMap<string, readonly number[]>;
  /** Canonical patterns with `*`, split at the stars, with their literal length. */
  readonly globs: ReadonlyArray<{ position: number; segments: readonly string[]; literal: number }>;
}

/**
 * Canonicalises every pattern of every family once (SCHEMA 9.3). Matching a
 * request against the result costs the glob patterns only (exact ones are a map
 * lookup), so a caller that resolves many ids against the same families, as the
 * validator does, does not pay `canon` for every pattern each time. Entries that
 * are not objects are skipped. The result is only a cache of `families`: it does
 * not follow later changes to them.
 */
export function compileFamilies(families: readonly FamilyEntry[] | undefined): CompiledFamilies {
  const exact = new Map<string, number[]>();
  const globs: Array<{ position: number; segments: readonly string[]; literal: number }> = [];
  const list = Array.isArray(families) ? families : [];
  for (let position = 0; position < list.length; position++) {
    for (const pattern of familyPatterns(list[position] as FamilyEntry)) {
      const canonical = canon(pattern);
      if (canonical.includes('*')) {
        globs.push({ position, segments: canonical.split('*'), literal: literalLength(canonical) });
      } else {
        const at = exact.get(canonical);
        if (at) at.push(position);
        else exact.set(canonical, [position]);
      }
    }
  }
  return { families: list, exact, globs };
}

/** `matchFamilies` (SCHEMA 9.3, 9.4: every matching family, ascending by specificity) over families compiled with compileFamilies. */
export function matchCompiled(compiled: CompiledFamilies, requestedId: string): FamilyHit[] {
  if (typeof requestedId !== 'string') return [];
  const wanted = canon(requestedId);
  const best = new Map<number, { literal: number; exact: boolean }>();
  const offer = (position: number, candidate: { literal: number; exact: boolean }): void => {
    const current = best.get(position);
    if (!current || compareSpecificity({ ...candidate, index: 0 }, { ...current, index: 0 }) > 0) best.set(position, candidate);
  };
  const same = compiled.exact.get(wanted);
  if (same) for (const position of same) offer(position, { literal: literalLength(wanted), exact: true });
  for (const glob of compiled.globs) {
    if (segmentsMatch(glob.segments, wanted)) offer(glob.position, { literal: glob.literal, exact: false });
  }
  const hits: FamilyHit[] = [];
  for (const [index, specificity] of best) {
    hits.push({ index, family: compiled.families[index] as FamilyEntry, specificity: { ...specificity, index } });
  }
  hits.sort((x, y) => compareSpecificity(x.specificity, y.specificity));
  return hits;
}

/**
 * Every family with a matching pattern, ascending by specificity (merge order,
 * SCHEMA 10 step 2). A family's specificity is the best of its matching patterns.
 */
export function matchFamilies(families: readonly FamilyEntry[] | undefined, requestedId: string): FamilyHit[] {
  if (!Array.isArray(families) || typeof requestedId !== 'string') return [];
  return matchCompiled(compileFamilies(families), requestedId);
}
