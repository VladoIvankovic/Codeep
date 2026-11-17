/**
 * The differences between the recorded usage corpus (the 3.3e callers) and the live callers that are INTENDED. Each entry says, for the cases it
 * is about, what the NEW cells of the case must be as a function of the OLD cells: the whole case, not a field. A difference is accepted only when
 * the live cells equal that expectation exactly, so an entry cannot excuse an extra change next to the one it names, and it accepts nothing outside
 * its predicate. The rules are those of addressAllowlist.ts (3.3e): a difference that no entry accepts fails; a difference that two entries accept
 * fails; an entry that accepts nothing fails; every provider and every (provider|path) pair an entry lists must really occur among the differences
 * it accepts. usageAllowlist.test.ts holds the negative controls, written WITH each entry.
 *
 * Step 3.3f. Entries (the baseline at V0 had none; each sub-step that changes a request adds its own):
 *   6-native-system   SCHEMA 21 #6 (decision Q3 of the owner): a plain chat() on the Anthropic protocol of deepseek, minimax, minimax-cn, z.ai and z.ai-cn sends the system
 *                      prompt in the top-level `system` field with one cache marker, not as two made-up turns at the head of `messages` (the agent turn already did)
 *   19-system-history  K6b (proposed SCHEMA 21 #19): `system` messages of the history leave `messages` and go into the `system` field as further blocks, on all six
 *                      Anthropic-protocol providers (3.3e sent them as turns with the role `system`, which the Messages API refuses)
 *   19-leading-user    review C-1 (shares the proposed #19): when the conversation of a plain chat() on the Anthropic protocol would START with an assistant turn (the
 *                      tail of `/compact`, an MCP sampling request), a neutral user turn goes first, on all six providers. The five of #6 used to get one for free
 *                      (the made-up prompt turn); without it the change of #6 would have let the assistant-first history through
 *   3-nonfinite-cost   K3 (new minor difference, no SCHEMA number): OpenRouter on the AGENT paths (native turn, stream, text-tool turn) no longer records a
 *                      `usage.cost` that is not finite (JSON `1e999` parses to Infinity) as the cost of the call; it falls back to the local price list,
 *                      as `chat()` always did. One reading of the reported cost (utils/kindRules.ts `reportedCostFor`) replaced the three.
 *
 * Step 3.6b, SCHEMA 21 #8 (the temperature only when the user set one). The cells were recorded with the 3.x default 0.7, and usage.ts `reset` runs them
 * as a 3.x user runs 4.0, after the one-shot migration of config/temperature.ts: no temperature. Two entries take exactly those fields, field by field:
 *   8-default-temperature          `requests[i].body.temperature` 0.7 -> absent (chat, agent, text-tool turn, both protocols, Ollama's /v1 too)
 *   8-default-temperature-native   `native[i].temperature` 0.7 -> not passed, in the calls of Ollama's own transport
 * The temperature fields are theirs alone: the whole-case entries above never accept one (`exact` refuses them), and the expectation they compute is taken
 * through #8 before it is compared (`withoutDefaultTemperature`: what #8 makes of the recorded cells), so a case in which #6 or N6 and #8 both happened
 * is still accepted, field by field, by exactly one entry each; the live cells are compared as they are (a temperature they carry is a change).
 */
import { HISTORIES, canonicalJson, factsOf } from './usage';
import { CHANGED_PROVIDERS, undoIdentityNames } from './identityNames';
import type { CellDifference } from './usage';

export type Cells = Record<string, unknown>;

export interface Allowance {
  id: string;
  /** SCHEMA 21 number, or a note when there is none. */
  schema: string;
  reason: string;
  accepts: (d: CellDifference, live: ReadonlyMap<string, Cells>) => boolean;
  /** Providers that must occur among the accepted differences. */
  mustHitProviders: readonly string[];
  /** `provider|path` pairs that must occur (the path of a case is the first word of its scenario). */
  mustHitPairs: readonly string[];
  /** The path of the case a difference belongs to. */
  pathOf: (d: CellDifference) => string;
}

export const pathOfCase = (d: CellDifference): string => (d.spec.kind === 'warn' ? 'warn' : d.spec.scenario.split('|')[0]);

/** Every name an object has from Object.prototype. */
export const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

export const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const same = (a: unknown, b: unknown): boolean => canonicalJson(a as Cells) === canonicalJson(b as Cells);

/**
 * The accepted form: the new cells must equal the expectation computed from the old ones. The system prompt of a plain chat() may carry the provider's NEW name in its
 * identity sentence (step 3.5a N6): the name is put back as it was before the comparison (identityNames.ts), so the rest of every prompt must still hash the same as the recording.
 */
export const exact = (expect: (d: CellDifference) => Cells | null) => (d: CellDifference): boolean => {
  if (TEMPERATURE_FIELD.test(d.field)) return false;
  const expected = expect(d);
  return expected !== null && same(withoutDefaultTemperature(expected), undoIdentityNames(d.newCells, d.spec.provider));
};

// ---- 3.6b: SCHEMA 21 #8

/** The 3.x default temperature, written out. */
export const DEFAULT_TEMPERATURE_3X = 0.7;
/** How usage.ts records "no temperature was passed" in a call of the native transport (`norm(undefined)`). */
const NOT_PASSED = '<undefined>';
/** The fields of the cells that carry a temperature: a request body, a call of Ollama's own transport. */
export const TEMPERATURE_FIELD = /^(requests\[\d+\]\.body|native\[\d+\])\.temperature$/;
const BODY_TEMPERATURE_FIELD = /^requests\[(\d+)\]\.body\.temperature$/;
const NATIVE_TEMPERATURE_FIELD = /^native\[(\d+)\]\.temperature$/;

/**
 * What #8 makes of recorded cells: `temperature: 0.7` is taken out of every request body, and every call of the native transport that was passed 0.7 is
 * passed none. Applied to the EXPECTATION of a whole-case entry (computed from the recorded cells), never to the live cells.
 */
export function withoutDefaultTemperature(cells: Cells): Cells {
  const next = clone(cells);
  if (Array.isArray(next.requests)) {
    for (const request of next.requests as unknown[]) {
      if (isRecord(request) && isRecord(request.body) && request.body.temperature === DEFAULT_TEMPERATURE_3X) delete request.body.temperature;
    }
  }
  if (Array.isArray(next.native)) {
    for (const call of next.native as unknown[]) {
      if (isRecord(call) && call.temperature === DEFAULT_TEMPERATURE_3X) call.temperature = NOT_PASSED;
    }
  }
  return next;
}

/** Element `i` of a list cell in both cells, or null. */
function pairAt(d: CellDifference, list: 'requests' | 'native', i: number): { old: Record<string, unknown>; now: Record<string, unknown> } | null {
  const a = d.oldCells[list];
  const b = d.newCells[list];
  if (!Array.isArray(a) || !Array.isArray(b) || i >= a.length || i >= b.length || !isRecord(a[i]) || !isRecord(b[i])) return null;
  return { old: a[i] as Record<string, unknown>, now: b[i] as Record<string, unknown> };
}

/** `requests[i].body.temperature` 0.7 -> absent, the same request (same transport and URL) in both cells. */
export function acceptsDefaultTemperature(d: CellDifference): boolean {
  const at = BODY_TEMPERATURE_FIELD.exec(d.field);
  if (!at || d.old !== DEFAULT_TEMPERATURE_3X || d.new !== '<absent>') return false;
  const pair = pairAt(d, 'requests', Number(at[1]));
  return pair !== null && typeof pair.old.url === 'string' && pair.old.url === pair.now.url && pair.old.via === pair.now.via;
}

/** `native[i].temperature` 0.7 -> not passed, in the same streamed call of Ollama's own transport. */
export function acceptsNativeDefaultTemperature(d: CellDifference): boolean {
  const at = NATIVE_TEMPERATURE_FIELD.exec(d.field);
  if (!at || d.spec.provider !== 'ollama' || d.old !== DEFAULT_TEMPERATURE_3X || d.new !== NOT_PASSED) return false;
  const pair = pairAt(d, 'native', Number(at[1]));
  return pair !== null && pair.old.call === 'stream' && pair.now.call === 'stream';
}

/** The providers whose recorded requests carried the 3.x default 0.7 (measured from usage.json; openai, anthropic, google, kimi* send none in these cells). */
const DEFAULT_TEMPERATURE_PROVIDERS: readonly string[] = [
  'custom', 'deepseek', 'grok', 'minimax', 'minimax-api', 'minimax-cn', 'modelscope', 'ollama', 'openrouter', 'qwen', 'qwen-api', 'qwen-cn', 'qwen-cn-api', 'qwen-token-plan',
  'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api',
];

/**
 * N6 on its own: a case in which nothing changed but the name in the identity sentence. The expectation is the recorded cells; the live cells with the old name put back
 * must equal them, and they must not already equal them (a difference exists).
 */
export function expectNameOnly(d: CellDifference): Cells | null {
  // step 3.6b: a difference besides the one #8 makes (a case in which only the 3.x default temperature went is #8's alone)
  return !same(withoutDefaultTemperature(d.oldCells), d.newCells) ? d.oldCells : null;
}

// ---- K3: the cost a reply reports must be a finite number on every path

/** The paths that read the cost with `typeof === 'number'` at 8c56370 (chat() already required a finite number). */
const AGENT_PATHS = ['agent', 'agentS', 'fallback', 'fallbackS'];
const NON_FINITE = ['Infinity', '-Infinity'];

export function expectNonFiniteCostDropped(d: CellDifference): Cells | null {
  if (d.spec.kind !== 'use' || d.spec.provider !== 'openrouter') return null;
  const [path, stored] = d.spec.scenario.split('|');
  if (!AGENT_PATHS.includes(path) || stored !== 'openai' || !Array.isArray(d.oldCells.calls)) return null;
  const next = clone(d.oldCells);
  let changed = 0;
  for (const call of next.calls as unknown[]) {
    if (Array.isArray(call) && NON_FINITE.includes(String(call[3]))) { call[3] = '<undefined>'; changed++; }
  }
  return changed > 0 ? next : null;
}

// ---- SCHEMA 21 #6 and K6b: the system prompt of a plain chat() on the Anthropic protocol

/** The five providers that got fake turns in 3.3e, written out; `anthropic` already had the native field. */
export const FAKE_TURN_PROVIDERS: readonly string[] = ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn'];
export const NATIVE_SYSTEM_PROVIDERS: readonly string[] = ['anthropic', ...FAKE_TURN_PROVIDERS];
const CHAT_PATHS = ['chat', 'chatS'];

interface WireMessage { role?: unknown; content?: unknown }

/** The history a case passed to chat() (`anth` cases name it; `body` cases have none). */
function historyOf(d: CellDifference): { role: string; content: string }[] | null {
  const [path, stored, history] = d.spec.scenario.split('|');
  if (!CHAT_PATHS.includes(path) || stored !== 'anthropic') return null;
  if (d.spec.kind === 'body') return [];
  if (d.spec.kind === 'anth' && Object.prototype.hasOwnProperty.call(HISTORIES, history)) return HISTORIES[history] as { role: string; content: string }[];
  return null;
}

/**
 * The cells of a plain chat() on the Anthropic protocol as they must be now, from the recorded ones: the system prompt is the first block of `system`
 * (cached), the `system` messages of the history are further blocks (not cached), `messages` holds the other messages in their order and loses the two
 * made-up turns, the `facts` follow from the body. `withSystemMessages` says which of the two entries asks (a history with a `system` message is K6b's).
 */
/** The user turn that goes first when the conversation would start with the assistant. Written out here on purpose: api/index.ts LEADING_USER_TURN must say the same. */
export const LEADING_USER_TURN = '(continuing an earlier conversation)';

export function expectNativeSystem(d: CellDifference, withSystemMessages: boolean | 'either', leadingAssistant = false): Cells | null {
  const history = historyOf(d);
  if (history === null || !NATIVE_SYSTEM_PROVIDERS.includes(d.spec.provider)) return null;
  if (withSystemMessages !== 'either' && history.some((m) => m.role === 'system') !== withSystemMessages) return null;
  if (!Array.isArray(d.oldCells.requests) || d.oldCells.requests.length === 0) return null;
  const next = clone(d.oldCells);
  const fake = FAKE_TURN_PROVIDERS.includes(d.spec.provider);
  for (const request of next.requests as unknown[]) {
    if (!isRecord(request) || !isRecord(request.body) || !Array.isArray(request.body.messages)) return null;
    const body = request.body;
    const messages = body.messages as WireMessage[];
    let promptText: unknown;
    let rest: WireMessage[];
    if (fake) {
      // 3.3e: messages = [user: <prompt>, assistant: 'Understood.', ...history, user: <message>], no `system`
      if (body.system !== undefined || messages.length < 3 || messages[0].role !== 'user' || messages[1].role !== 'assistant' || messages[1].content !== 'Understood.') return null;
      promptText = messages[0].content;
      rest = messages.slice(2);
    } else {
      // 3.3e: `anthropic` already had `system: [{prompt, cache_control}]`
      const system = body.system;
      if (!Array.isArray(system) || system.length !== 1 || !isRecord(system[0])) return null;
      promptText = system[0].text;
      rest = messages;
    }
    const extra = rest.filter((m) => m.role === 'system' && typeof m.content === 'string' && m.content.trim() !== '');
    const turns = rest.filter((m) => m.role !== 'system');
    // each entry owns one of the two kinds of case: a conversation that starts with the assistant is 19-leading-user's, every other is #6's or K6b's
    if ((turns[0]?.role === 'assistant') !== leadingAssistant) return null;
    body.messages = leadingAssistant ? [{ content: LEADING_USER_TURN, role: 'user' }, ...turns] : turns;
    body.system = [
      { cache_control: { type: 'ephemeral' }, text: promptText, type: 'text' },
      ...extra.map((m) => ({ text: m.content, type: 'text' })),
    ];
  }
  if (Array.isArray(next.facts)) next.facts = (next.requests as { body: unknown }[]).map((r) => factsOf(r.body));
  return next;
}

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '8-default-temperature',
    schema: '21 #8 (3.6b O2, O3; owner decision Q1)',
    reason: 'The temperature goes only when the user set one (SCHEMA 14.1). The cells hold the 3.x default 0.7, which the one-shot 4.0 migration makes Default: chat(), the agent turn and the text-tool turn send no temperature, on both protocols, streamed or not, Ollama\'s /v1 included. Only that field of the request: nothing else of the case is accepted here',
    accepts: acceptsDefaultTemperature,
    mustHitProviders: DEFAULT_TEMPERATURE_PROVIDERS,
    mustHitPairs: ['deepseek|chat', 'deepseek|chatS', 'deepseek|agent', 'deepseek|agentS', 'deepseek|fallback', 'z.ai-api|chat', 'z.ai-api|agent', 'ollama|chat', 'ollama|agent', 'openrouter|chat', 'openrouter|agent'],
    pathOf: pathOfCase,
  },
  {
    id: '8-default-temperature-native',
    schema: '21 #8 (3.6b O2, O3)',
    reason: 'The same on Ollama\'s own API: chat() and the agent turn pass no temperature to the native transport where 3.3e passed 0.7',
    accepts: acceptsNativeDefaultTemperature,
    mustHitProviders: ['ollama'],
    mustHitPairs: ['ollama|chat', 'ollama|chatS', 'ollama|agent', 'ollama|agentS'],
    pathOf: pathOfCase,
  },
  {
    id: 'N6-identity-name',
    schema: 'A03 (SCHEMA 2 `name`), step 3.5a N6',
    reason: 'The identity sentence of the system prompt of a plain chat() names the provider as its FILE does (the registry), on one line; until 3.5a a table keyed by id in api/index.ts gave a name to 13 ids and the raw id to the rest. 18 of the 24 built-in providers are called something else in the sentence now. Nothing else of the case changed: with the old name put back, every cell equals the recording',
    accepts: exact(expectNameOnly),
    mustHitProviders: [...CHANGED_PROVIDERS],
    mustHitPairs: CHANGED_PROVIDERS.map((p) => `${p}|chat`),
    pathOf: pathOfCase,
  },
  {
    id: '6-native-system',
    schema: '21 #6 (decision Q3 of the owner)',
    reason: 'A plain chat() on the Anthropic protocol sends the system prompt in the top-level `system` field with one cache_control marker, for deepseek, minimax, minimax-cn, z.ai and z.ai-cn too. 3.3e sent it only for the provider `anthropic` and gave the others two made-up turns at the head of `messages` ("user: <prompt>", "assistant: Understood."). The agent turn already sent the field to all of them. The request has two messages fewer and one `system` block',
    accepts: exact((d) => expectNativeSystem(d, false)),
    mustHitProviders: [...FAKE_TURN_PROVIDERS],
    mustHitPairs: FAKE_TURN_PROVIDERS.flatMap((p) => [`${p}|chat`, `${p}|chatS`]),
    pathOf: pathOfCase,
  },
  {
    id: '19-system-history',
    schema: 'K6b, proposed 21 #19',
    reason: 'A `system` message in the history of a plain chat() on the Anthropic protocol (the session-title and the earlier-summary calls pass one) is not a turn: the Messages API takes only user and assistant in `messages`. It leaves `messages` and goes into the `system` field as a further text block after the cached one, in the order it appeared, on all six Anthropic-protocol providers; the other messages keep their order. For the five providers of #6 the made-up turns go as well',
    accepts: exact((d) => expectNativeSystem(d, true)),
    mustHitProviders: [...NATIVE_SYSTEM_PROVIDERS],
    mustHitPairs: NATIVE_SYSTEM_PROVIDERS.flatMap((p) => [`${p}|chat`, `${p}|chatS`]),
    pathOf: pathOfCase,
  },
  {
    id: '19-leading-user',
    schema: 'review C-1, proposed 21 #19',
    reason: 'The Messages API wants the conversation to start with a user turn. A plain chat() on the Anthropic protocol whose history starts with the assistant (the tail of /compact with an odd number of kept messages, an MCP sampling request that opens with an assistant turn) puts a short neutral user turn in front, on all six Anthropic-protocol providers. The five providers of #6 used to get a user turn first from the made-up prompt turn; without this the change of #6 would have let the assistant-first history through, and `anthropic` itself sent it as it was',
    accepts: exact((d) => expectNativeSystem(d, 'either', true)),
    mustHitProviders: [...NATIVE_SYSTEM_PROVIDERS],
    mustHitPairs: NATIVE_SYSTEM_PROVIDERS.flatMap((p) => [`${p}|chat`, `${p}|chatS`]),
    pathOf: pathOfCase,
  },
  {
    id: '3-nonfinite-cost',
    schema: 'K3 (no SCHEMA number)',
    reason: 'OpenRouter reports the cost of a call in usage.cost. The agent paths (native turn, stream, text-tool turn) accepted any number, so a JSON 1e999 (Infinity) was recorded as the cost of the call; chat() required a finite number. One reading for all five places (reportedCostFor) asks for a finite number, so an Infinity falls back to the local price list',
    accepts: exact(expectNonFiniteCostDropped),
    mustHitProviders: ['openrouter'],
    mustHitPairs: ['openrouter|agent', 'openrouter|agentS', 'openrouter|fallback'],
    pathOf: pathOfCase,
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
