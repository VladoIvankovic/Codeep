/**
 * The differences between the recorded identity corpus (the 3.14.0 callers) and the live callers that are INTENDED, each with
 * its reason and a predicate over one difference and the CASE it belongs to (the recorded cells, the live cells, and the live
 * cells of every other case, for the relations a predicate checks: "this equals what an unknown provider gave").
 *
 * Rules the corpus test enforces: a difference that no entry accepts fails; a difference that two entries accept fails; an
 * entry that accepts nothing fails; every provider, model and kind an entry lists in `mustHit*` must really occur among the
 * differences it accepts (so dropping the code that makes the difference cannot go unnoticed). identityAllowlist.test.ts holds
 * the negative controls, written WITH each entry: synthetic differences that must NOT be accepted, so a predicate cannot be
 * widened unnoticed (lesson of 3.3a T-1 and 3.3b R3b-4).
 *
 * The facts a predicate uses (the placeholder list of Ollama, the names of Object.prototype, what a link looked like) are
 * written out here or computed from Object.prototype, never read from a template or from the code under test.
 *
 * Step 3.3c. Entries:
 *   15-prototype-providers  SCHEMA 21 #15 (3.3c spec G4)  a stored provider named like a member of Object.prototype is an UNKNOWN provider now
 *   15-prototype-configured SCHEMA 21 #15                 the display name of such an id in the list of configured providers is the id
 *   12-ollama-placeholder   SCHEMA 21 #12                 the picker model list of Ollama has no placeholder
 *   20q11-key-link          SCHEMA 20 Q11 (spec G4)       a link to get a key has no referral or tracking query (exactly z.ai and minimax)
 *   login-flag-absent       (representation)              `noApiKey` of a login item is false where it was absent
 * Step 3.4. Entry:
 *   34-pull-bound-records     (3.4 spec L6, L13)          a key sync no longer re-writes the 3.x index `configuredProviderIds`, and skips (and counts) a pulled key under an id that is no built-in template
 * Step 3.3e. Entries:
 *   12-target-stand-in-key  SCHEMA 21 #12 (3.3e spec E4)  the snapshot of Ollama and of the custom endpoint carries no stand-in key (`ollama`) any more
 *   3-target-no-entry-auth  (3.3e spec E3/H3)             the OpenAI-protocol snapshot of `anthropic`, which has no such entry, carries the auth mode of the entry it starts on
 * Step 3.6a. Entry:
 *   36a-custom-address-advice (3.6a O6)                   /model for `custom` that cannot list models no longer tells the user to set "the base URL in /settings" (the item left /settings with
 *                                                         the setting customBaseUrl: the address is in providers.json) but names `codeep provider set-url custom <address>`; one sentence, one place
 */
import type { CellDifference, Cells, ISpec, Kind } from './identity';
import { KEY_SETS } from './identity';
import { CATALOGUE as BUILT_IN_IDS } from './addressAllowlist';

export interface Allowance {
  id: string;
  /** SCHEMA 21 number, or a note when there is none. */
  schema: string;
  reason: string;
  accepts: (d: CellDifference, live: ReadonlyMap<string, Cells>) => boolean;
  /** Providers that must occur among the accepted differences. */
  mustHitProviders: readonly string[];
  /** Models that must occur among the accepted differences. */
  mustHitModels?: readonly string[];
  /** Kinds of case that must occur among the accepted differences. */
  mustHitKinds?: readonly Kind[];
  /** What a difference is ABOUT when the case's provider is not it (a login item's own id): the labels of the accepted differences must be exactly `expectLabels`. */
  label?: (d: CellDifference) => string | null;
  expectLabels?: readonly string[];
}

/** Every name an object has from Object.prototype (3.x tables were plain objects, so these names found a function or an object). */
export const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

/** The provider id the baseline cases use for "a provider nobody declared". */
export const UNKNOWN_PROVIDER = 'no-such-provider';

const asRecord = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** The key of the case of the same kind, model and scenario for the UNKNOWN provider, if the matrix has one. */
export function unknownProviderKey(spec: ISpec): string {
  return JSON.stringify([spec.kind, UNKNOWN_PROVIDER, spec.model, 'unknown', spec.scenario]);
}

/**
 * The new cells of the case are exactly the cells of the unknown provider in the same situation (the provider's own id aside,
 * where a text names it). This is what #15 says a prototype-named id is now, and it is the whole claim: any other change of
 * any cell of such a case is not excused.
 */
export function sameAsUnknownProvider(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const baseline = live.get(unknownProviderKey(d.spec));
  if (!baseline) return false;
  // the baseline names the unknown provider where a text names the provider; put the case's own id there
  return JSON.stringify(baseline).split(UNKNOWN_PROVIDER).join(d.spec.provider) === JSON.stringify(d.newCells);
}

function acceptsPrototypeProvider(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (!PROTOTYPE_NAMES.has(d.spec.provider) || d.spec.kind === 'configured') return false;
  return sameAsUnknownProvider(d, live);
}

const CONFIGURED_NAME = /^ret\[(\d+)\]\.name$/;
function acceptsPrototypeConfigured(d: CellDifference): boolean {
  if (d.spec.kind !== 'configured') return false;
  const at = CONFIGURED_NAME.exec(d.field);
  if (!at) return false;
  const entry = asRecord((Array.isArray(d.newCells.ret) ? d.newCells.ret : [])[Number(at[1])]);
  // an id that names a member of Object.prototype used to be shown under the function's name; an unknown id is shown as itself
  return typeof entry.id === 'string' && PROTOTYPE_NAMES.has(entry.id) && d.new === entry.id && d.old !== entry.id;
}

/** 3.14.0's picker list of Ollama, written out: one placeholder model. */
const OLLAMA_PLACEHOLDER: unknown = [['llama3.2', 'Llama 3.2 - Meta Llama 3.2']];
function acceptsOllamaPlaceholder(d: CellDifference): boolean {
  if (d.spec.kind !== 'models' || d.spec.provider !== 'ollama') return false;
  // the whole old answer is the placeholder and the whole new answer is an empty list; nothing else changed
  return JSON.stringify(d.oldCells.ret) === JSON.stringify(OLLAMA_PLACEHOLDER) && Array.isArray(d.newCells.ret) && d.newCells.ret.length === 0;
}

// ---- login items: /login hands the pickers one item per provider

const LOGIN_ITEM_FIELD = /^calls\[(\d+)\]\[1\]\[(\d+)\]\.(subscribeUrl|noApiKey)$/;

/** The id of the login item a difference of kind `login` is about, from the live cells. */
function loginItemId(d: CellDifference): string | null {
  const at = LOGIN_ITEM_FIELD.exec(d.field);
  if (!at || d.spec.kind !== 'login') return null;
  // a recorded call is ['showLogin', items]
  const call: unknown = (Array.isArray(d.newCells.calls) ? d.newCells.calls : [])[Number(at[1])];
  const items: unknown = Array.isArray(call) ? call[1] : null;
  const item = Array.isArray(items) ? asRecord(items[Number(at[2])]) : {};
  return typeof item.id === 'string' ? item.id : null;
}

/** A link loses its query and nothing else: the new link is the old one cut at the first `?`, and it had a query to lose. */
export function isQueryStripped(oldUrl: unknown, newUrl: unknown): boolean {
  if (typeof oldUrl !== 'string' || typeof newUrl !== 'string') return false;
  const at = oldUrl.indexOf('?');
  return at > 0 && newUrl === oldUrl.slice(0, at);
}

function acceptsKeyLink(d: CellDifference): boolean {
  const at = LOGIN_ITEM_FIELD.exec(d.field);
  return at !== null && at[3] === 'subscribeUrl' && loginItemId(d) !== null && isQueryStripped(d.old, d.new);
}

/**
 * Step 3.4 (L6, L13): `codeep account sync --keys` stores each pulled key through `setApiKey`. Two things differ from 3.14.0, and the WHOLE new case must be the old
 * one with exactly these two applied (the exit code, what was asked, every other line and every other write are the same):
 *   - the 3.x index `configuredProviderIds` is no longer written (the slots go to `configuredProviders`, which is not a key of this corpus);
 *   - a pulled key under an id that is no built-in template (an id this version has no address for) is not stored: the count of "synced" keys drops by those, and one line
 *     says how many were skipped ("Skipped N key(s) for providers this version has no address for."), right after the "synced" line.
 */
function acceptsPullBoundRecords(d: CellDifference): boolean {
  // (a prototype-named provider is judged by 15-prototype-providers: its case must equal the unknown provider's, which this entry judges)
  if (d.spec.kind !== 'pick' || d.spec.cls === 'prototype') return false;
  const pulled = KEY_SETS[d.spec.scenario];
  if (!pulled) return false;
  const before = asRecord(d.oldCells);
  const after = asRecord(d.newCells);
  if (!Array.isArray(before.writes) || !Array.isArray(before.lines) || !Array.isArray(after.writes)) return false;
  const usable = pulled.filter((id) => !PROTOTYPE_NAMES.has(id));
  const unbound = usable.filter((id) => !BUILT_IN_IDS.includes(id)).length;
  const writes = before.writes.filter((w) => !(Array.isArray(w) && w[0] === 'configuredProviderIds'));
  const lines = [...(before.lines as string[])];
  const at = lines.findIndex((line) => /^ synced \d+ keys?\.$/.test(line));
  if (at < 0) return false;
  const total = Number(/\d+/.exec(lines[at])![0]);
  if (total !== usable.length) return false;
  const kept = total - unbound;
  lines[at] = ` synced ${kept} key${kept === 1 ? '' : 's'}.`;
  if (unbound > 0) lines.splice(at + 1, 0, `  Skipped ${unbound} key${unbound === 1 ? '' : 's'} for providers this version has no address for.`);
  if (writes.length === before.writes.length && unbound === 0) return false; // nothing to excuse
  const expected = { ...before, writes, lines };
  const sorted = (c: Record<string, unknown>): string => JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k]]));
  return sorted(expected) === sorted(after);
}

function acceptsLoginFlag(d: CellDifference): boolean {
  const at = LOGIN_ITEM_FIELD.exec(d.field);
  // absent before, false now; a key flag that was true, or becomes true, is a real change
  return at !== null && at[3] === 'noApiKey' && loginItemId(d) !== null && d.old === '<undefined>' && d.new === false;
}

/** The snapshot cells of a provider that needs no key: `apiKey` was the literal `ollama`, and is empty now. Nothing else of the case moves. */
export function acceptsTargetStandInKey(d: CellDifference): boolean {
  if (d.spec.kind !== 'target' || !['ollama', 'custom'].includes(d.spec.provider)) return false;
  if (d.field !== 'apiKey' || d.old !== 'ollama' || d.new !== '') return false;
  return d.oldCells.authHeader === d.newCells.authHeader && Object.keys(d.newCells).sort().join(',') === 'apiKey,authHeader';
}

/** `anthropic` (the only provider without an OpenAI-protocol entry): its snapshot's header style is the Anthropic one, not the Bearer default. */
export function acceptsTargetNoEntryAuth(d: CellDifference): boolean {
  if (d.spec.kind !== 'target' || d.spec.provider !== 'anthropic') return false;
  if (d.field !== 'authHeader' || d.old !== 'Bearer' || d.new !== 'x-api-key') return false;
  return d.oldCells.apiKey === d.newCells.apiKey && Object.keys(d.newCells).sort().join(',') === 'apiKey,authHeader';
}

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '15-prototype-providers',
    schema: '15 (3.3c spec G4)',
    reason: 'A stored provider named like a member of Object.prototype (constructor, __proto__, toString, ...) found a function or an object in the 3.x plain-object catalogue and was treated as a provider (shown as "Object", a model list that threw, a setProvider that wrote half of its settings and threw); it is an unknown provider now, and every cell equals that of an unknown one',
    accepts: acceptsPrototypeProvider,
    mustHitProviders: ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'],
    mustHitKinds: ['current', 'models', 'set', 'version', 'status', 'provider', 'modelmenu', 'logout'],
  },
  {
    id: '15-prototype-configured',
    schema: '15',
    reason: 'The configured-providers list showed an id that names a member of Object.prototype under the name of that function ("Object"); like any unknown id it is shown as itself',
    accepts: (d) => acceptsPrototypeConfigured(d),
    mustHitProviders: [''],
    mustHitKinds: ['configured'],
  },
  {
    id: '12-ollama-placeholder',
    schema: '12',
    reason: 'Ollama loses its placeholder model list (llama3.2): its models come from the running server, not from the file',
    accepts: (d) => acceptsOllamaPlaceholder(d),
    mustHitProviders: ['ollama'],
    mustHitKinds: ['models'],
  },
  {
    id: '20q11-key-link',
    schema: '20 Q11 (3.3c spec G4)',
    reason: 'The link to get a key has no referral or tracking query: the owner removed the referral on 26. 10. 2026 (no referral anywhere in 4.0). The new link is exactly the old one without its query',
    accepts: (d) => acceptsKeyLink(d),
    mustHitProviders: [],
    mustHitKinds: ['login'],
    label: loginItemId,
    expectLabels: ['z.ai', 'minimax'],
  },
  {
    id: '12-target-stand-in-key',
    schema: '12 (3.3e, spec E4)',
    reason: 'A provider that needs no key (Ollama, the custom endpoint) has no stand-in key: the snapshot of a request carries the stored key or nothing. 3.14.0 put the literal `ollama` there so that a Bearer header was valid',
    accepts: (d) => acceptsTargetStandInKey(d),
    mustHitProviders: ['ollama', 'custom'],
    mustHitKinds: ['target'],
  },
  {
    id: '3-target-no-entry-auth',
    schema: '3.3e spec E3/H3',
    reason: 'The Anthropic provider has no OpenAI-protocol entry; the snapshot of such a target carries the auth mode of the entry the provider starts on (x-api-key) where 3.14.0 defaulted to Bearer. No request is ever built from it (the address is missing); it only decides whether a key is needed, as before',
    accepts: (d) => acceptsTargetNoEntryAuth(d),
    mustHitProviders: ['anthropic'],
    mustHitKinds: ['target'],
  },
  {
    id: '34-pull-bound-records',
    schema: '3.4 spec L6, L13',
    reason: 'A key sync that stores the pulled keys no longer re-writes the 3.x index `configuredProviderIds` (SCHEMA 16.2: the index of slots `configuredProviders` replaces it as the source of truth), and stores a pulled key only for a built-in template, at its origin (SCHEMA 16.2, Q9): a key under an id this version has no address for is skipped and counted on one line. The rest of the case is the same',
    accepts: (d) => acceptsPullBoundRecords(d),
    mustHitProviders: ['z.ai'],
    mustHitKinds: ['pick'],
  },
  {
    id: 'login-flag-absent',
    schema: 'representation',
    reason: 'A login item says `noApiKey: false` where 3.14.0 left the field out for a provider that needs a key; every reader tests it for truth (loginFlow.ts, handlers.ts), so nothing a user sees changes',
    accepts: (d) => acceptsLoginFlag(d),
    mustHitProviders: [],
    mustHitKinds: ['login'],
  },
  {
    id: '36a-custom-address-advice',
    schema: '3.6a O6',
    reason: '/model for the custom endpoint, when the list cannot be fetched, no longer says "Set the base URL in /settings" (step 3.6a took customBaseUrl out of /settings: the address is in providers.json since the migration) but names the command that changes it, codeep provider set-url custom <address>; nothing else of the sentence or the case changes',
    accepts: (d) => acceptsCustomAdvice(d),
    mustHitProviders: ['custom'],
    mustHitKinds: ['modelmenu'],
  },
];

/** The two texts of 36a-custom-address-advice, written out: the old advice and the new one. */
export const CUSTOM_ADVICE_OLD = 'Set the base URL in /settings, or set the model directly (config key "model").';
export const CUSTOM_ADVICE_NEW = 'Change the address with: codeep provider set-url custom <address>, or set the model directly (config key "model").';

/** 36a-custom-address-advice: a `modelmenu` case of `custom`, one notice text, whose new value is the old one with exactly the advice replaced. */
export function acceptsCustomAdvice(d: CellDifference): boolean {
  if (d.spec.kind !== 'modelmenu' || d.spec.provider !== 'custom') return false;
  if (typeof d.old !== 'string' || typeof d.new !== 'string' || !d.old.endsWith(CUSTOM_ADVICE_OLD)) return false;
  return d.new === `${d.old.slice(0, d.old.length - CUSTOM_ADVICE_OLD.length)}${CUSTOM_ADVICE_NEW}`;
}

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
