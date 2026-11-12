/**
 * The differences between the recorded wire corpus (the 3.14.0 callers) and the live callers that are INTENDED, each with its
 * reason and a predicate over one difference and the CASE it belongs to.
 *
 * Rules the corpus test enforces: a difference that no entry accepts fails; a difference that two entries accept fails; an
 * entry that accepts nothing fails; every provider, model and kind an entry lists in `mustHit*` must really occur among the
 * differences it accepts. wireAllowlist.test.ts holds the negative controls, written WITH each entry: synthetic differences
 * that must NOT be accepted, so a predicate cannot be widened unnoticed (lesson of 3.3a T-1 and 3.3b R3b-4).
 *
 * Step 3.3d. Entries:
 *   15-prototype-wire              SCHEMA 21 #15 (spec H10)  a provider named like a member of Object.prototype is an UNKNOWN provider now (the pure
 *                                  decisions, the protocols it offers, an agent turn, the key check): 3.14.0 threw ("Cannot read properties of undefined")
 *   15-prototype-run               SCHEMA 21 #15 (H10)       the same for the two inline decisions of runAgent (native-tools prompt, the notice); since 3.3e also the `wire` cell
 *   12-validate-ollama-no-auth     SCHEMA 21 #12 (3.3e, E4)  Ollama's key check carries no Authorization header
 *   15-prototype-stored-protocol   SCHEMA 21 #15 (H10)       a STORED PROTOCOL named like a member of Object.prototype is no protocol the provider has
 *   5-tools-on-chat                SCHEMA 21 #5  (H6)        GPT-6 Astra and 6.1 Sol on Chat Completions send no native tools from the first request
 *
 * Step 3.5b1 (O6(d)). One entry:
 *   35b1-fallback-protocol         (3.5b1 O6(d))             the fallback of getCurrentProvider ("the stored provider no longer exists") puts the stored protocol right for the provider it
 *                                                            falls back to: an ABSENT protocol is written as that provider's own start protocol (3.14.0 left it absent)
 */
import { flatten } from './wire';
import type { CellDifference, Cells, Kind, WSpec } from './wire';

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
  /** What a difference is ABOUT when the case's provider is not it: the labels of the accepted differences must be exactly `expectLabels`. */
  label?: (d: CellDifference) => string | null;
  expectLabels?: readonly string[];
}

/** Every name an object has from Object.prototype (3.x tables were plain objects, so these names found a function or an object). */
export const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

/** The provider id the baseline cases use for "a provider nobody declared". */
export const UNKNOWN_PROVIDER = 'no-such-provider';

/** The key of the case of the same kind, model and scenario for the UNKNOWN provider, if the matrix has one. */
export function unknownProviderKey(spec: WSpec, scenario: string = spec.scenario): string {
  return JSON.stringify([spec.kind, UNKNOWN_PROVIDER, spec.model, 'unknown', scenario]);
}

/** Whether the OLD cells of the case contain a cell that is a throw (3.14.0 failed inside the question). */
export function oldThrew(d: CellDifference): boolean {
  return Object.values(flatten(d.oldCells)).some((v) => typeof v === 'string' && v.startsWith('throw: '));
}

/**
 * The new cells of the case are exactly the cells of the unknown provider in the same situation (the provider's own id aside, where a text
 * names it). This is what #15 says a prototype-named id is now, and it is the whole claim.
 */
export function sameAsUnknownProvider(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const baseline = live.get(unknownProviderKey(d.spec));
  if (!baseline) return false;
  return JSON.stringify(baseline).split(UNKNOWN_PROVIDER).join(d.spec.provider) === JSON.stringify(d.newCells);
}

const WHOLE_CASE_KINDS: readonly Kind[] = ['fn', 'proto', 'agentchat', 'validate'];

function acceptsPrototypeWire(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (!PROTOTYPE_NAMES.has(d.spec.provider) || !WHOLE_CASE_KINDS.includes(d.spec.kind)) return false;
  return oldThrew(d) && sameAsUnknownProvider(d, live);
}

/**
 * runAgent's two decisions (agentwire cells `run`) and, since step 3.3e, the `wire` cell too (agentOpenAIWire asks the address of the OpenAI chain, which is the
 * registry's now and answers `null` for a prototype name instead of throwing): the cell is the unknown provider's.
 */
function acceptsPrototypeRun(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (!PROTOTYPE_NAMES.has(d.spec.provider) || d.spec.kind !== 'agentwire') return false;
  const cell = d.field === 'wire' ? 'wire' : d.field === 'run' || d.field.startsWith('run.') ? 'run' : null;
  if (cell === null) return false;
  const baseline = live.get(unknownProviderKey(d.spec));
  if (!baseline) return false;
  const old = d.oldCells[cell];
  return typeof old === 'string' && old.startsWith('throw: ') && JSON.stringify(d.newCells[cell]) === JSON.stringify(baseline[cell]);
}

/** Ollama needs no key (`auth: none`): the key check's one request has no Authorization header; 3.14.0 sent `Bearer <candidate>` (step 3.3e, SCHEMA 21 #12). */
function acceptsValidateNoAuth(d: CellDifference): boolean {
  if (d.spec.kind !== 'validate' || d.spec.provider !== 'ollama' || d.field !== 'requests[0].auth') return false;
  if (d.old !== 'authorization' || d.new !== '') return false;
  // nothing else moved: the same request (url, method, keys, model) and the same answer
  const strip = (cells: Cells): unknown => ({ ...cells, requests: Array.isArray(cells.requests) ? cells.requests.map((r) => (r !== null && typeof r === 'object' ? { ...(r as Record<string, unknown>), auth: '' } : r)) : cells.requests });
  return JSON.stringify(strip(d.oldCells)) === JSON.stringify(strip(d.newCells));
}

/** A stored protocol that is a member of Object.prototype used to be "offered" by every provider (`protocols['constructor']` is a function). */
function acceptsPrototypeStoredProtocol(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (d.spec.kind !== 'delegate' && d.spec.kind !== 'persona') return false;
  if (d.spec.scenario !== 'same|constructor') return false;
  const field = d.spec.kind === 'delegate' ? 'ret.protocol' : 'runtime.protocol';
  if (d.field !== field || d.old !== 'constructor') return false;
  // the new answer is the one for ANY protocol the provider does not offer: the case of the same provider with the stored protocol `garbage`
  const reference = live.get(JSON.stringify([d.spec.kind, d.spec.provider, d.spec.model, d.spec.cls, 'same|garbage']));
  if (!reference) return false;
  return JSON.stringify(reference) === JSON.stringify(d.newCells);
}

// ---- SCHEMA 21 #5: Astra and 6.1 Sol on Chat Completions

/**
 * The models whose agent turns cannot call tools on Chat Completions, WRITTEN OUT (the rule of 3.14.0's chatCompletionsCannotCallTools: the
 * canonical id, that is lower case, no `vendor/`, `.` as `-`, is the name or the name and a `-` suffix). Not read from a template.
 */
export function cannotCallToolsOnChat(model: string): boolean {
  let id = model.toLowerCase();
  const slash = id.lastIndexOf('/');
  if (slash !== -1) id = id.slice(slash + 1);
  id = id.replace(/\./g, '-');
  return ['gpt-6-astra', 'gpt-6-1-sol'].some((prefix) => id === prefix || id.startsWith(`${prefix}-`));
}

const TOOL_KEYS = new Set(['tools', 'tool_choice', 'stream_options']);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The cell `<prefix>.native` of an `fn` case: the prefix is `<address>.<setting>`, and the same prefix has a `.wire` cell. */
const FN_NATIVE = /^(.+\.(?:auto|chat|responses|undefined|garbage))\.native$/;

/** Direct OpenAI, an Astra / 6.1 Sol id, stored protocol openai, and (old and new) the Chat Completions wire: the only place where #5 applies. */
function onChatWire(d: CellDifference, wireCell: unknown, oldWireCell: unknown): boolean {
  return d.spec.provider === 'openai' && cannotCallToolsOnChat(d.spec.model) && wireCell === 'chat' && oldWireCell === 'chat';
}

function acceptsToolsOnChat(d: CellDifference): boolean {
  if (d.spec.provider !== 'openai' || !cannotCallToolsOnChat(d.spec.model)) return false;
  if (d.spec.kind === 'fn') {
    const at = FN_NATIVE.exec(d.field);
    if (!at || d.spec.scenario !== 'openai' || d.old !== true || d.new !== false) return false;
    return onChatWire(d, d.newCells[`${at[1]}.wire`], d.oldCells[`${at[1]}.wire`]);
  }
  if (d.spec.kind === 'agentwire') {
    if (d.field !== 'run.useNative' || !d.spec.scenario.startsWith('openai|') || d.old !== true || d.new !== false) return false;
    return onChatWire(d, d.newCells.wire, d.oldCells.wire);
  }
  if (d.spec.kind === 'agentchat') {
    const at = /^requests\[(\d+)\]\.(tools|keys)$/.exec(d.field);
    if (!at || !d.spec.scenario.startsWith('openai|')) return false;
    const oldRequests = Array.isArray(d.oldCells.requests) ? d.oldCells.requests : [];
    const newRequests = Array.isArray(d.newCells.requests) ? d.newCells.requests : [];
    if (oldRequests.length !== newRequests.length) return false;
    const before = oldRequests[Number(at[1])];
    const after = newRequests[Number(at[1])];
    if (!isRecord(before) || !isRecord(after)) return false;
    // the same call to Chat Completions, streamed or not as before, that carried tools and now is the text-tool request: the three keys of the
    // tools request are gone and nothing is added
    if (before.path !== '/chat/completions' || after.path !== '/chat/completions' || before.stream !== after.stream || before.auth !== after.auth) return false;
    if (typeof before.tools !== 'number' || before.tools < 1 || after.tools !== 0) return false;
    const beforeKeys = String(before.keys).split(',');
    const expected = beforeKeys.filter((key) => !TOOL_KEYS.has(key)).join(',');
    return beforeKeys.includes('tools') && after.keys === expected;
  }
  return false;
}

// ---- step 3.5b1 O6(d): the fallback of getCurrentProvider corrects the stored protocol too

/**
 * `/protocol` (kind `protocol`) starts with getCurrentProvider(). When the stored provider does not exist it falls back to the first provider the registry holds that the CLI can use:
 * `z.ai` (WRITTEN OUT, as the first one declared) and, since step 3.5b1, also writes the protocol that provider starts on (`openai`, the first entry of z.ai) when the stored one is
 * not one it offers. Only the case where the stored protocol is ABSENT (`undefined`) shows it in this corpus: a stored `openai` or `anthropic` is offered by z.ai and is left alone. A real
 * configuration always holds a protocol (the default is `openai`), so this is the repair of a hand-edited file made visible; the extra write is the only thing that moved.
 */
function acceptsFallbackProtocol(d: CellDifference): boolean {
  if (d.spec.kind !== 'protocol' || d.spec.scenario !== 'undefined') return false;
  if (d.spec.cls !== 'unknown' && d.spec.cls !== 'prototype') return false; // the stored provider does not exist
  if (!Array.isArray(d.oldCells.writes) || !Array.isArray(d.newCells.writes)) return false;
  if (JSON.stringify(d.oldCells.writes) !== '[["provider","z.ai"]]') return false;
  if (JSON.stringify(d.newCells.writes) !== '[["provider","z.ai"],["protocol","openai"]]') return false;
  // nothing else moved: the same select, the same ending
  return JSON.stringify({ ...d.oldCells, writes: null }) === JSON.stringify({ ...d.newCells, writes: null });
}

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '15-prototype-wire',
    schema: '21 #15 (spec H10)',
    reason: 'A provider named like a member of Object.prototype (constructor, __proto__, toString, ...) found a function in the 3.x plain-object catalogue and was treated as a provider: supportsNativeTools, the protocols it offers and the key check threw "Cannot read properties of undefined". It is an unknown provider now, and every cell equals that of an unknown one',
    accepts: acceptsPrototypeWire,
    mustHitProviders: ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'],
    mustHitKinds: ['fn', 'proto', 'agentchat', 'validate'],
  },
  {
    id: '15-prototype-run',
    schema: '21 #15 (spec H10)',
    reason: 'runAgent decided "native tools or text-tool prompt" and the one-time notice with supportsNativeTools, which threw for a provider named like a member of Object.prototype; now the answer is the one for an unknown provider (the `wire` cell of the same case still throws: the address is the old catalogue until step 3.3e)',
    accepts: acceptsPrototypeRun,
    mustHitProviders: ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'],
    mustHitKinds: ['agentwire'],
  },
  {
    id: '12-validate-ollama-no-auth',
    schema: '21 #12 (3.3e, spec E4)',
    reason: 'The key check of Ollama (`auth: none`) sends no Authorization header; 3.14.0 sent `Bearer <candidate>` to a server that needs none',
    accepts: acceptsValidateNoAuth,
    mustHitProviders: ['ollama'],
    mustHitKinds: ['validate'],
  },
  {
    id: '15-prototype-stored-protocol',
    schema: '21 #15 (spec H10)',
    reason: 'A stored protocol named `constructor` was "offered" by every provider (the 3.x table lookup found Object\'s function), so a sub-agent or a custom bot kept it as its protocol; it is no protocol now and the provider\'s own start protocol is taken, exactly as for any name the provider does not offer',
    accepts: acceptsPrototypeStoredProtocol,
    mustHitProviders: ['z.ai', 'minimax', 'openai', 'anthropic'],
    mustHitKinds: ['delegate', 'persona'],
  },
  {
    id: '5-tools-on-chat',
    schema: '21 #5 (spec H6)',
    reason: 'GPT-6 Astra and GPT-6.1 Sol cannot call tools on Chat Completions ("tool calling requires Responses"); the model\'s `supports.toolsOnChat` is false, so on that wire (an OPENAI_BASE_URL proxy, or the switch on `chat`) the CLI uses the text-tool format from the first request. 3.14.0 sent the tools, got a 400 and fell back to the text-tool format (and told the user once). Over Responses nothing changes: the entry in use is the Responses one',
    accepts: acceptsToolsOnChat,
    mustHitProviders: ['openai'],
    mustHitModels: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-astra-2026-09-01', 'gpt-6.1-sol-2026-09-01', 'GPT-6-ASTRA', 'gpt-6-1-sol', 'openai/gpt-6.1-sol'],
    mustHitKinds: ['fn', 'agentwire', 'agentchat'],
  },
  {
    id: '35b1-fallback-protocol',
    schema: '3.5b1 O6(d)',
    reason: 'When the stored provider no longer exists, getCurrentProvider falls back to the first provider the CLI can use (z.ai) and now also writes the protocol that provider starts on if the stored one is not offered by it; an absent stored protocol (a hand-edited configuration) was left absent by 3.14.0, so /protocol then showed a protocol nobody had stored',
    accepts: acceptsFallbackProtocol,
    mustHitProviders: ['no-such-provider', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'],
    mustHitKinds: ['protocol'],
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
