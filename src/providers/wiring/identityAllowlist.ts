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
 * Step 3.6a. Entry, RETIRED in step 3.5c1:
 *   36a-custom-address-advice (3.6a O6)                   /model for `custom` that could not list models named `codeep provider set-url custom <address>` instead of "/settings". Since 3.5c1 the
 *                                                         whole /model sentence is the generic one of 35c1-model-menu-fetched, so the entry could accept nothing and went (with its controls)
 * Step 3.5c1 (O1, O7; the corpus is NOT recorded again: each entry is "the new case is exactly the recorded case with this applied"). Entries:
 *   35c1-provider-protocols     (3.5c1 O1, review F11)  /provider: an item of a provider that offers two protocols names them (the names of the file), the one in use marked on the active
 *                                                       provider's item
 *   35c1-model-menu-static      (3.5c1 O7 (e), texts)   /model over a provider without `models.endpoint`: the title names the provider and the count, an item's description is the model's
 *                                                       name (when it is not the id) and its description (3.14.0 left it empty)
 *   35c1-model-menu-fetched     (3.5c1 O7 (a)-(j), texts) /model over the four providers with `models.endpoint`: one set of texts with the provider's name; a failure shows the listed models
 *                                                       (ModelScope, OpenRouter) or one sentence with the URL, the reason and the two ways out (custom, Ollama); the URLs do not move
 *   35c1-model-menu-unavailable (3.5c1 O7, review F09)  /model for a stored provider the source does not have: a sentence instead of an empty picker
 * Step 3.5c3b (L1; the fields of one item, as 20q11-key-link and login-flag-absent, with a field pattern of its own so the three never accept the same difference). Entry:
 *   35c3-login-key-origin       (3.5c3b L1, L2)         a /login item gains `keyOrigin` (the written-out origin of each of the 24 built-ins in the two login cells) and, for the
 *                                                       custom endpoint alone, `keyOptional: true`; nothing else of the case moves
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

// ---- step 3.5c3b: the two fields a login item gains (L1). A field regex and an item reader of their own: the two entries above keep theirs.

const LOGIN_KEY_FIELD = /^calls\[(\d+)\]\[1\]\[(\d+)\]\.(keyOrigin|keyOptional)$/;

/** The id of the login item a `keyOrigin` / `keyOptional` difference is about, from the live cells (the first call only: /login records one showLogin). */
function loginKeyItemId(d: CellDifference): string | null {
  const at = LOGIN_KEY_FIELD.exec(d.field);
  if (!at || at[1] !== '0' || d.spec.kind !== 'login') return null;
  const call: unknown = (Array.isArray(d.newCells.calls) ? d.newCells.calls : [])[0];
  if (!Array.isArray(call) || call[0] !== 'showLogin') return null;
  const items: unknown = call[1];
  const item = Array.isArray(items) ? asRecord(items[Number(at[2])]) : {};
  return typeof item.id === 'string' ? item.id : null;
}

/**
 * The origin a key for each of the 24 built-in providers is bound to in the two login cells (identity.ts: active z.ai or ollama, protocol `openai`, the 3.x settings
 * customBaseUrl http://custom.example.test/v1 and ollamaUrl http://ollama.example.test:11434 migrated into the file), written out: the table of the 3.5c3 facts (B2 H6),
 * measured equal in step35c3b/evidence/corpora/origin-table-measured.txt. Never read from a template or from the code under test.
 */
export const LOGIN_KEY_ORIGINS: Readonly<Record<string, string>> = {
  'anthropic': 'https://api.anthropic.com',
  'custom': 'http://custom.example.test',
  'deepseek': 'https://api.deepseek.com',
  'google': 'https://generativelanguage.googleapis.com',
  'grok': 'https://api.x.ai',
  'kimi': 'https://api.kimi.com',
  'kimi-api': 'https://api.moonshot.ai',
  'kimi-cn': 'https://api.moonshot.cn',
  'minimax': 'https://api.minimax.io',
  'minimax-api': 'https://api.minimax.io',
  'minimax-cn': 'https://api.minimaxi.com',
  'modelscope': 'https://api-inference.modelscope.cn',
  'ollama': 'http://ollama.example.test:11434',
  'openai': 'https://api.openai.com',
  'openrouter': 'https://openrouter.ai',
  'qwen': 'https://coding-intl.dashscope.aliyuncs.com',
  'qwen-api': 'https://dashscope-intl.aliyuncs.com',
  'qwen-cn': 'https://coding.dashscope.aliyuncs.com',
  'qwen-cn-api': 'https://dashscope.aliyuncs.com',
  'qwen-token-plan': 'https://token-plan.ap-southeast-1.maas.aliyuncs.com',
  'z.ai': 'https://api.z.ai',
  'z.ai-api': 'https://api.z.ai',
  'z.ai-cn': 'https://open.bigmodel.cn',
  'z.ai-cn-api': 'https://open.bigmodel.cn',
};
/** The built-in providers whose key is optional (auth `bearer-optional`): the custom endpoint alone, written out. */
const KEY_OPTIONAL_IDS: readonly string[] = ['custom'];

/** 35c3-login-key-origin: a field the item did not have appears, with exactly the written-out value for that item. */
export function acceptsLoginKeyOrigin(d: CellDifference): boolean {
  const at = LOGIN_KEY_FIELD.exec(d.field);
  const id = loginKeyItemId(d);
  if (at === null || id === null || d.old !== '<absent>' || !Object.prototype.hasOwnProperty.call(LOGIN_KEY_ORIGINS, id)) return false;
  if (at[3] === 'keyOrigin') return d.new === LOGIN_KEY_ORIGINS[id];
  return KEY_OPTIONAL_IDS.includes(id) && d.new === true;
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
    id: '35c3-login-key-origin',
    schema: '3.5c3b L1, L2 (the A-1 criterion of 3.5b1)',
    reason: 'A /login item says where a key for its provider is bound (`keyOrigin`, the address the panel shows in both steps and the key is stored for), and the item of a provider whose key is optional says so (`keyOptional: true`, the custom endpoint). Every other field of every item, and every other cell, stays',
    accepts: (d) => acceptsLoginKeyOrigin(d),
    mustHitProviders: ['z.ai', 'ollama'],
    mustHitKinds: ['login'],
    label: loginKeyItemId,
    expectLabels: Object.keys(LOGIN_KEY_ORIGINS),
  },
  {
    id: '35c1-provider-protocols',
    schema: '3.5c1 O1 (review F11)',
    reason: 'The protocol command left the command set, so /provider shows what it showed: an item of a provider that offers two protocols names them in the order of its file (openai-chat, anthropic), and the item of the active provider marks the one in use. Labels, order, the current value and the writes stay',
    accepts: (d) => acceptsProviderProtocols(d),
    mustHitProviders: ['z.ai', 'minimax', 'deepseek', 'anthropic', 'no-such-provider'],
    mustHitKinds: ['provider'],
  },
  {
    id: '35c1-model-menu-static',
    schema: '3.5c1 O7 (e) and its texts',
    reason: '/model over a provider without a model endpoint: the title names the provider and how many models it offers ("Select <name> model (<n>)", one set of texts for every kind), and each item says the model\'s name (when it is not the id) and its description, which 3.14.0 always left empty. The ids, their order and the stored model stay',
    accepts: (d) => acceptsStaticMenu(d),
    mustHitProviders: ['z.ai', 'anthropic', 'openai', 'google', 'kimi', 'deepseek'],
    mustHitKinds: ['modelmenu'],
  },
  {
    id: '35c1-model-menu-fetched',
    schema: '3.5c1 O7 (a)-(j), SCHEMA 8.3',
    reason: '/model over a provider with a model endpoint is one way for every kind: one set of texts with the provider\'s name, the list asked at the same URL, and on a failure the models the provider lists (OpenRouter, ModelScope) or, when it lists none (custom, Ollama), one sentence with the URL, the reason, codeep provider set-url <id> <address> and the config key "model" (for Ollama also its address and OLLAMA_HOST). 3.14.0 had four flows with their own texts, and custom and Ollama stopped with a message',
    accepts: (d) => acceptsFetchedMenu(d),
    mustHitProviders: ['openrouter', 'modelscope', 'custom', 'ollama'],
    mustHitKinds: ['modelmenu'],
  },
  {
    id: '35c1-model-menu-unavailable',
    schema: '3.5c1 O7 (review F09)',
    reason: '/model for a stored provider that the source does not have says so and points at /provider, instead of opening an empty picker',
    accepts: (d) => acceptsUnavailableMenu(d),
    mustHitProviders: ['no-such-provider', '', ' ', 'Z.AI', 'anthropic '],
    mustHitKinds: ['modelmenu'],
  },
];

// ---------------------------------------------------------------- step 3.5c1: /provider and /model (the facts are written out; nothing is read from a template or from the code under test)

/** The separator of the parts of a picker description (U+00B7 with a space on each side). */
export const PART = ' · ';

/** The names of the 24 built-in providers as the corpus records them (the labels of /provider), written out. */
export const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  'z.ai': 'Z.AI (ZhipuAI)',
  'z.ai-api': 'Z.AI API (pay-per-use)',
  'z.ai-cn': 'Z.AI China (ZhipuAI)',
  'z.ai-cn-api': 'Z.AI China API (pay-per-use)',
  'minimax': 'MiniMax',
  'minimax-api': 'MiniMax API (pay-per-use)',
  'minimax-cn': 'MiniMax China',
  'deepseek': 'DeepSeek',
  'kimi': 'Kimi (Moonshot) — Coding Plan',
  'kimi-api': 'Kimi (Moonshot) API (pay-per-use)',
  'kimi-cn': 'Kimi China (Moonshot)',
  'grok': 'Grok (xAI)',
  'qwen': 'Qwen (Alibaba) — Coding Plan',
  'qwen-api': 'Qwen (Alibaba) API (pay-per-use)',
  'qwen-token-plan': 'Qwen (Alibaba) — Token Plan',
  'qwen-cn': 'Qwen China — Coding Plan',
  'qwen-cn-api': 'Qwen China API (pay-per-use)',
  'modelscope': 'ModelScope (free Qwen)',
  'openai': 'OpenAI',
  'anthropic': 'Anthropic',
  'google': 'Google AI',
  'openrouter': 'OpenRouter',
  'ollama': 'Ollama (local)',
  'custom': 'Custom (OpenAI-compatible)',
};

/** The built-in providers that offer two protocols the CLI can store, in the order of their files (the wire corpus' `proto` cells say the same set), written out. */
export const TWO_PROTOCOLS: Readonly<Record<string, readonly string[]>> = {
  'z.ai': ['openai-chat', 'anthropic'],
  'z.ai-cn': ['openai-chat', 'anthropic'],
  'deepseek': ['openai-chat', 'anthropic'],
  'minimax': ['anthropic', 'openai-chat'],
  'minimax-cn': ['anthropic', 'openai-chat'],
};

/** The protocol every /provider and /model case of identity.ts stores (`protocol: 'openai'`), in the name of the file. */
const STORED_IN_CORPUS = 'openai-chat';

/** JSON with the keys of every object sorted: how a live cell is compared with the one an entry expects (the corpus cells are canonical). */
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(sort(value));
}

const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const notPrototype = (d: CellDifference): boolean => d.spec.cls !== 'prototype' && !PROTOTYPE_NAMES.has(d.spec.provider);

/** 35c1-provider-protocols: the description an item of /provider gets, from its recorded description, for the active provider `active`. */
export function providerItemDescription(id: string, recorded: string, active: string): string {
  const parts = recorded === '' ? [] : [recorded];
  const offered = Object.prototype.hasOwnProperty.call(TWO_PROTOCOLS, id) ? TWO_PROTOCOLS[id] : [];
  if (offered.length > 1) parts.push(`protocols: ${offered.map((p) => (id === active && p === STORED_IN_CORPUS ? `${p} (in use)` : p)).join(', ')}`);
  return parts.join(PART);
}

/** 35c1-provider-protocols: a non-prototype /provider case whose whole new case is the recorded one with every item's description as `providerItemDescription` says. */
export function acceptsProviderProtocols(d: CellDifference): boolean {
  if (d.spec.kind !== 'provider' || !notPrototype(d)) return false;
  const calls = d.oldCells.calls;
  if (!isList(calls) || calls.length !== 1 || !isList(calls[0]) || calls[0].length !== 4) return false;
  const [what, title, items, active] = calls[0] as [unknown, unknown, unknown, unknown];
  if (what !== 'showSelect' || title !== 'Select Provider' || !isList(items) || typeof active !== 'string') return false;
  const expectedItems = items.map((item) => {
    const it = asRecord(item);
    return { ...it, description: providerItemDescription(String(it.key), String(it.description), active) };
  });
  if (canonical(expectedItems) === canonical(items)) return false; // nothing to excuse
  return canonical({ ...d.oldCells, calls: [['showSelect', title, expectedItems, active]] }) === canonical(d.newCells);
}

/** The key of the `models` case of a provider (identity.ts: the registry's picker list, `[id, "name - description"]`), whose RECORDED cells give the items of a menu. */
const modelsKey = (provider: string): string => JSON.stringify(['models', provider, '', 'catalogue', '']);

let recorded: ReadonlyMap<string, Cells> | null = null;
/**
 * The RECORDED cells of identity.json (3.14.0), read once. The menu allowances take the expected items from here, never from the live cells of the code under test, so
 * a change that moved the registry's model list could not drag the menu expectation along with it (step 3.5c1 review F-1, coverage D16).
 */
export function recordedCells(): ReadonlyMap<string, Cells> {
  if (recorded === null) {
    const corpus = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'identity.json'), 'utf8')) as { shapes: Cells[]; cases: Record<string, number> };
    recorded = new Map(Object.entries(corpus.cases).map(([key, shape]) => [key, corpus.shapes[shape]]));
  }
  return recorded;
}

let injected: ReadonlyMap<string, Cells> | null = null;
/** Tests of this file's predicates only: the `models` cells the menu allowances read instead of the recording (null restores the recording). */
export function useModelsCellsForTests(cells: ReadonlyMap<string, Cells> | null): void {
  injected = cells;
}

/** The static picker items of a provider from its RECORDED `models` case: label = id, description = the name when it is not the id, then the description; null without it. */
export function staticMenuItems(provider: string, cells: ReadonlyMap<string, Cells> = injected ?? recordedCells()): Array<{ description: string; key: string; label: string }> | null {
  const cell = cells.get(modelsKey(provider));
  if (cell === undefined || !isList(cell.ret)) return null;
  const out: Array<{ description: string; key: string; label: string }> = [];
  for (const row of cell.ret) {
    if (!isList(row) || typeof row[0] !== 'string' || typeof row[1] !== 'string') return null;
    const id = row[0];
    const at = row[1].indexOf(' - '); // "name - description": no model NAME holds " - " (checked by the predictor of step 3.5c1)
    if (at < 0) return null;
    const name = row[1].slice(0, at);
    const description = row[1].slice(at + 3);
    out.push({ description: [name !== id ? name : '', description].filter((part) => part !== '').join(PART), key: id, label: id });
  }
  return out;
}

/** The recorded static picker of 3.14.0: one `showSelect` "Select Model" of `[{description: '', key, label: key}]` and the stored model. Its ids, or null. */
function recordedStaticIds(cells: Cells): string[] | null {
  const calls = cells.calls;
  if (!isList(calls) || calls.length !== 1 || !isList(calls[0])) return null;
  const [what, title, items, current] = calls[0] as [unknown, unknown, unknown, unknown];
  if (what !== 'showSelect' || title !== 'Select Model' || !isList(items) || current !== 'stored-model') return null;
  const ids: string[] = [];
  for (const item of items) {
    const it = asRecord(item);
    if (typeof it.key !== 'string' || it.label !== it.key || it.description !== '') return null;
    ids.push(it.key);
  }
  return ids;
}

const STATIC_WRAP = (calls: unknown[], urls: unknown[] = []): Cells => ({ calls, ended: 'ok', urls, writes: [] });
const menuTitle = (provider: string, count: number): string => `Select ${PROVIDER_NAMES[provider]} model (${count})`;

/** 35c1-model-menu-static: a catalogue provider without a model endpoint (its recorded answer was the static picker), and the whole new case is the new static picker. */
export function acceptsStaticMenu(d: CellDifference): boolean {
  if (d.spec.kind !== 'modelmenu' || d.spec.cls !== 'catalogue' || !Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, d.spec.provider)) return false;
  if (Object.prototype.hasOwnProperty.call(FETCHED_MENUS, d.spec.provider)) return false;
  const ids = recordedStaticIds(d.oldCells);
  const items = staticMenuItems(d.spec.provider);
  if (ids === null || items === null || canonical(items.map((i) => i.key)) !== canonical(ids)) return false;
  if (canonical(d.oldCells.urls) !== '[]' || canonical(d.oldCells.writes) !== '[]' || d.oldCells.ended !== 'ok') return false;
  return canonical(STATIC_WRAP([['showSelect', menuTitle(d.spec.provider, items.length), items, 'stored-model']])) === canonical(d.newCells);
}

/** The four built-in providers with a model endpoint: what each answers offline, written out (`url` is the recorded one; `listed` = it falls back to its listed models). */
const FETCHED_MENUS: Readonly<Record<string, { listed: boolean; ollama: boolean }>> = {
  openrouter: { listed: true, ollama: false },
  modelscope: { listed: true, ollama: false },
  custom: { listed: false, ollama: false },
  ollama: { listed: false, ollama: true },
};
/** The address of the ollama entry in the corpus (identity.ts sets ollamaUrl to http://ollama.example.test:11434; the migration writes it with /v1). */
const CORPUS_OLLAMA_BASE = 'http://ollama.example.test:11434/v1';

/** The whole new case of /model for a provider with a model endpoint (35c1-model-menu-fetched), or null when the case is not one. */
export function expectedFetchedMenu(provider: string, scenario: string, url: string): Cells | null {
  if (!Object.prototype.hasOwnProperty.call(FETCHED_MENUS, provider)) return null;
  const facts = FETCHED_MENUS[provider];
  const name = PROVIDER_NAMES[provider];
  const calls: unknown[] = [['notify', `Fetching models from ${name}…`]];
  if (scenario === 'online') {
    const id = facts.ollama ? 'llama-live' : 'live-model'; // what identity.ts' fake network answers
    calls.push(['showSelect', menuTitle(provider, 1), [{ description: '', key: id, label: id }], 'stored-model']);
    return STATIC_WRAP(calls, [url]);
  }
  if (scenario !== 'offline') return null;
  const clause = facts.ollama ? ` Is Ollama running at ${CORPUS_OLLAMA_BASE}? Codeep asks the provider's address (codeep provider set-url changes it), not OLLAMA_HOST.` : '';
  if (facts.listed) {
    const items = staticMenuItems(provider);
    if (items === null || items.length === 0) return null;
    calls.push(['notify', `Could not list models from ${url} (no answer); showing the models ${name} lists.${clause}`]);
    calls.push(['showSelect', menuTitle(provider, items.length), items, 'stored-model']);
  } else {
    calls.push(['notify', `Could not list models from ${url} (no answer), and ${name} lists none. Change the address with: codeep provider set-url ${provider} <address>, or set the model directly (config key "model").${clause}`]);
  }
  return STATIC_WRAP(calls, [url]);
}

/** 35c1-model-menu-fetched: one of the four, the recorded case asked ONE URL, and the whole new case is `expectedFetchedMenu` at that same URL. */
export function acceptsFetchedMenu(d: CellDifference): boolean {
  if (d.spec.kind !== 'modelmenu' || d.spec.cls !== 'catalogue') return false;
  const urls = d.oldCells.urls;
  if (!isList(urls) || urls.length !== 1 || typeof urls[0] !== 'string' || canonical(d.oldCells.writes) !== '[]') return false;
  const expected = expectedFetchedMenu(d.spec.provider, d.spec.scenario, urls[0]);
  return expected !== null && canonical(expected) === canonical(d.newCells);
}

/** 35c1-model-menu-unavailable: a stored provider the source does not have (class unknown; a prototype name is 15-prototype-providers'), recorded as the EMPTY static picker. */
export function acceptsUnavailableMenu(d: CellDifference): boolean {
  if (d.spec.kind !== 'modelmenu' || d.spec.cls !== 'unknown' || !notPrototype(d)) return false;
  const ids = recordedStaticIds(d.oldCells);
  if (ids === null || ids.length !== 0 || canonical(d.oldCells.urls) !== '[]' || canonical(d.oldCells.writes) !== '[]') return false;
  return canonical(STATIC_WRAP([['notify', `Provider "${d.spec.provider}" is not available: choose one with /provider.`]])) === canonical(d.newCells);
}

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
