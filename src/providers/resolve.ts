/**
 * resolveModel (SCHEMA 10): defaults, then every matching family from least to
 * most specific, then the model entry. A pure function: the provider and the
 * requested id are not modified, and the result shares nothing with them.
 */
import { findEntry, matchCompiled, matchFamilies } from './matching';
import type { CompiledFamilies, EntryHit } from './matching';
import { merge } from './merge';
import type {
  MaxSentAs,
  ModelEntry,
  ReasoningParam,
  ResolvedLongPrompt,
  ResolvedModel,
  ResolvedPrice,
  ResolvedReasoning,
  ResolvedSupports,
  ResolverProvider,
  Tier,
} from './types';
import { canon } from './matching';
import { cloneValue, getOwn, hasOwn, isFiniteNumber, isPlainObject, newObject, setOwn } from './util';
import type { PlainObject } from './util';

/** Defaults of SCHEMA 10. `maxOutputTokens`, `outputFloor`, `reasoning` and `price` default to none. */
export const DEFAULT_CONTEXT_WINDOW = 128000;
/** Defaults of `supports` (SCHEMA 10 table). */
export const DEFAULT_SUPPORTS: Readonly<ResolvedSupports> = Object.freeze({
  tools: true,
  images: false,
  parallelToolCalls: true,
  temperature: true,
  toolsOnChat: true,
  responses: false,
});

/** Rank of each tier, low 1 to max 4 (SCHEMA 12.1). */
export const TIER_RANK: Readonly<Record<Tier, number>> = Object.freeze({ low: 1, medium: 2, high: 3, max: 4 });
const TIERS = Object.keys(TIER_RANK) as Tier[];

function defaultsLayer(): PlainObject {
  const layer = newObject();
  setOwn(layer, 'contextWindow', DEFAULT_CONTEXT_WINDOW);
  setOwn(layer, 'requestTimeoutMs', 0);
  setOwn(layer, 'supports', cloneValue(DEFAULT_SUPPORTS));
  return layer;
}

/**
 * A canonical-only entry match (SCHEMA 9.2) contributes every field except the
 * three decided by the raw match: `replacedBy`, `supports.responses`, `price`.
 * (`replacedBy` is an identity key that merge never takes from a layer; the
 * projection in resolveModel reports it for a raw match only.)
 */
function entryLayer(hit: EntryHit): PlainObject {
  const layer = cloneValue(hit.entry) as PlainObject;
  if (hit.via === 'canonical') {
    delete layer.price;
    if (isPlainObject(layer.supports)) delete layer.supports.responses;
  }
  return layer;
}

/**
 * The merged but not yet typed layers (SCHEMA 10 steps 1 to 3), for callers (the validator) that need to look at them.
 * `compiled`: the provider's families compiled once by the caller that resolves many ids against them.
 */
export function accumulate(
  provider: ResolverProvider,
  requestedId: string,
  compiled?: CompiledFamilies,
): { acc: PlainObject; hit: EntryHit | null; families: number[] } {
  const hit = findEntry(provider.models?.list, requestedId);
  const families = compiled ? matchCompiled(compiled, requestedId) : matchFamilies(provider.families, requestedId);
  let acc = defaultsLayer();
  for (const f of families) acc = merge(acc, f.family as unknown as PlainObject);
  if (hit) acc = merge(acc, entryLayer(hit));
  return { acc, hit, families: families.map((f) => f.index) };
}

function positiveNumber(value: unknown): number | undefined {
  return isFiniteNumber(value) && value > 0 ? value : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return isFiniteNumber(value) && value >= 0 ? value : undefined;
}

function projectSupports(value: unknown): ResolvedSupports {
  const out: ResolvedSupports = { ...DEFAULT_SUPPORTS };
  if (!isPlainObject(value)) return out;
  for (const key of Object.keys(DEFAULT_SUPPORTS) as Array<keyof ResolvedSupports>) {
    const v = getOwn(value, key);
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

function projectParam(value: unknown): ReasoningParam | undefined {
  if (typeof value === 'string') return value;
  if (!isPlainObject(value)) return undefined;
  const out: { [protocol: string]: string } = newObject() as { [protocol: string]: string };
  let any = false;
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (typeof v === 'string') {
      setOwn(out, key, v);
      any = true;
    }
  }
  return any ? out : undefined;
}

function projectReasoning(value: unknown): ResolvedReasoning | undefined {
  if (!isPlainObject(value)) return undefined;
  const rawTiers = getOwn(value, 'tiers');
  const tiers: Tier[] = [];
  if (Array.isArray(rawTiers)) {
    for (const t of rawTiers) if (TIERS.includes(t as Tier) && !tiers.includes(t as Tier)) tiers.push(t as Tier);
  }
  tiers.sort((a, b) => TIER_RANK[a] - TIER_RANK[b]);
  const sentAs = getOwn(value, 'maxSentAs');
  const maxSentAs: MaxSentAs = sentAs === 'xhigh' || sentAs === 'high' || sentAs === 'max' ? sentAs : 'max';
  const out: ResolvedReasoning = { tiers, maxSentAs, offWithTools: getOwn(value, 'offWithTools') === true };
  const def = getOwn(value, 'default');
  if (TIERS.includes(def as Tier)) out.default = def as Tier;
  const param = projectParam(getOwn(value, 'param'));
  if (param !== undefined) out.param = param;
  return out;
}

function projectLongPrompt(value: unknown): ResolvedLongPrompt | undefined {
  if (!isPlainObject(value)) return undefined;
  const over = positiveNumber(getOwn(value, 'over'));
  const inRate = nonNegative(getOwn(value, 'in'));
  const outRate = nonNegative(getOwn(value, 'out'));
  if (over === undefined || inRate === undefined || outRate === undefined) return undefined;
  const out: ResolvedLongPrompt = { over, in: inRate, out: outRate };
  const read = nonNegative(getOwn(value, 'cacheRead'));
  const write = nonNegative(getOwn(value, 'cacheWrite'));
  if (read !== undefined) out.cacheRead = read;
  if (write !== undefined) out.cacheWrite = write;
  return out;
}

function projectPrice(value: unknown): ResolvedPrice | undefined {
  if (!isPlainObject(value)) return undefined;
  const inRate = nonNegative(getOwn(value, 'in'));
  const outRate = nonNegative(getOwn(value, 'out'));
  if (inRate === undefined || outRate === undefined) return undefined;
  const out: ResolvedPrice = { in: inRate, out: outRate };
  for (const key of ['cacheRead', 'cacheWrite', 'cacheReadRatio', 'cacheWriteRatio'] as const) {
    const v = nonNegative(getOwn(value, key));
    if (v !== undefined) out[key] = v;
  }
  const long = projectLongPrompt(getOwn(value, 'longPrompt'));
  if (long) out.longPrompt = long;
  return out;
}

/** Whether a merged `price` object exists but has no complete base group (SCHEMA 15.1: "no price", the validator warns). */
export function hasPriceWithoutBase(acc: PlainObject): boolean {
  return hasOwn(acc, 'price') && isPlainObject(acc.price) && projectPrice(acc.price) === undefined &&
    Object.keys(acc.price).length > 0;
}

/**
 * `resolveModel(provider, requestedId)` (SCHEMA 10). Identity fields (`id`,
 * `name`, `description`, `hidden`, `aliases`) come from the entry only;
 * `replacedBy`, `supports.responses` and `price` only from a raw entry match
 * (9.2). Resolution is per provider. `name` is the entry's name or, when the
 * entry has none, its id (SCHEMA 11, "default: the id"); an id with no entry
 * (a dynamic id, a dated variant) has no `name`, `id`, `description`, `hidden`
 * or `aliases`: show `requestedId`.
 *
 * Takes the sanitized config the loader returns (`ResolverProvider`). It also
 * survives raw JSON shapes the loader would have dropped (null or non-object
 * entries, a non-string id or alias, a `match` with non-strings), but not a
 * `provider` that is itself null or undefined.
 */
export function resolveModel(provider: ResolverProvider, requestedId: string): ResolvedModel {
  const id = typeof requestedId === 'string' ? requestedId : '';
  const { acc, hit, families } = accumulate(provider, id);
  const result: ResolvedModel = {
    requestedId: id,
    canonicalId: canon(id),
    entryMatch: hit ? hit.via : null,
    matchedFamilies: families,
    contextWindow: positiveNumber(getOwn(acc, 'contextWindow')) ?? DEFAULT_CONTEXT_WINDOW,
    requestTimeoutMs: nonNegative(getOwn(acc, 'requestTimeoutMs')) ?? 0,
    supports: projectSupports(getOwn(acc, 'supports')),
  };
  const maxOut = positiveNumber(getOwn(acc, 'maxOutputTokens'));
  if (maxOut !== undefined) result.maxOutputTokens = maxOut;
  const floor = getOwn(acc, 'outputFloor');
  if (isPlainObject(floor)) {
    const f: { default?: number; max?: number } = {};
    const d = positiveNumber(getOwn(floor, 'default'));
    const m = positiveNumber(getOwn(floor, 'max'));
    if (d !== undefined) f.default = d;
    if (m !== undefined) f.max = m;
    if (d !== undefined || m !== undefined) result.outputFloor = f;
  }
  const reasoning = projectReasoning(getOwn(acc, 'reasoning'));
  if (reasoning) result.reasoning = reasoning;
  const price = projectPrice(getOwn(acc, 'price'));
  if (price) result.price = price;
  if (hit) {
    const entry: ModelEntry = hit.entry;
    result.id = entry.id;
    result.name = typeof entry.name === 'string' ? entry.name : entry.id; // SCHEMA 11: the display name defaults to the id
    if (typeof entry.description === 'string') result.description = entry.description;
    if (typeof entry.hidden === 'boolean') result.hidden = entry.hidden;
    if (Array.isArray(entry.aliases)) result.aliases = [...entry.aliases];
    if (hit.via === 'raw' && typeof entry.replacedBy === 'string') result.replacedBy = entry.replacedBy;
  }
  return result;
}

/** Whether pickers hide an entry: `hidden: true`, or implicitly any entry with `replacedBy` (SCHEMA 8.2). */
export function isHiddenEntry(entry: Pick<ModelEntry, 'hidden' | 'replacedBy'>): boolean {
  return entry.hidden === true || (typeof entry.replacedBy === 'string' && entry.replacedBy.length > 0);
}
