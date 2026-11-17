/**
 * The differences between the recorded corpus (the 3.14.0 callers) and the live callers that are INTENDED, each with
 * its SCHEMA 21 number, its reason and a predicate over (path, provider, model, field, old, new). Every value a
 * predicate names is written out here, not read from a template: a template that drifts cannot widen its own excuse.
 *
 * Rules the corpus test enforces: a difference that no entry accepts fails; a difference that two entries accept
 * fails; an entry that accepts nothing fails; every provider and model an entry lists in `mustHit*` must really occur
 * among the differences it accepts (so dropping the code that makes the difference cannot go unnoticed).
 *
 * Step 3.3d, W4, adds a third: #5, Astra and 6.1 Sol on Chat Completions send no native tools from the first request (see below).
 * Step 3.3e adds three about the HEADERS (#12 no stand-in key for `none`/`bearer-optional`, #4 Z.AI on Anthropic sends a bearer, #18 proposed OpenRouter's
 * attribution headers on every request of the entry). Each states what the WHOLE case must become (the headers are compared as a map by name), so it
 * cannot excuse a second auth header or a changed body; the corpus of addressAllowlist.ts (address.json) has the same entries over the key states.
 *
 * Step 3.3f adds #6 (the native `system` field of a plain chat() on the Anthropic protocol for deepseek, minimax, minimax-cn, z.ai and z.ai-cn). The usage corpus
 * (usageAllowlist.ts, usage.json) has the same entry over histories with and without `system` messages (K6b); this corpus only has the empty history.
 *
 * Step 3.3a, A4. Two entries, both about the output limit:
 *   #7  the provider's output cap now applies to plain chat() as well (3.14.0 capped agent turns and Responses only);
 *   #2  the model-level cap of 128000 on Opus 5.5, Sonnet 5.5 and Haiku 5.5 (SCHEMA 21 #2; the spec of 3.3a does not list
 *       it for this round, but `outputLimit` takes `model.maxOutputTokens`, so every request of those ids has it).
 * The planner's part of #7 is not observable here (2048 is below every real cap); src/utils/taskPlanner.test.ts proves it with an
 * injected provider. #8 (temperature only when the user set one) is NOT done in 3.3a: it waits for 3.6. #8's retry
 * is not a corpus difference either (it needs a rejected request; the retry tests are retry.test.ts and src/api/selfCorrection.test.ts).
 *
 * Step 3.6b adds #8 itself, in six entries (the corpus is NOT recorded again). A recorded case's temperature is a 3.x setting, and corpus.ts `runCase`
 * runs it as a 3.x user runs 4.0, after the one-shot migration of config/temperature.ts (0.7, the 3.x default, becomes Default: not sent). So:
 *   8-default-temperature            the 0.7 of chat(), the agent turn and the text-tool turn (Chat Completions and the Anthropic protocol) is gone
 *   8-default-temperature-responses  the same on the Responses API in the xAI dialect (the `xai` variant of grok)
 *   8-default-temperature-native     the same on Ollama's own API: `options.temperature` goes (and with it `options` and those 30 bytes of the body)
 *   8-planner-temperature            the planner's own 0.3 is gone (Chat Completions branch; the Anthropic branch never sent one)
 *   8-clamp-anthropic                a user's 1.5 goes as 1.0 on the Anthropic protocol (SCHEMA 14, owner decision Q5): not named by the 3.6b spec, which
 *                                    counted only the 0.7 and 0.3 cells; the corpus has 110 requests with 1.5 there
 *   8-planner-completion-tokens      the planner names its limit `max_completion_tokens` for openai and grok (`quirks.useMaxCompletionTokens`), same value
 * Each accepts one field kind with one old and one new value and nothing else of the cell, and names the cells (provider|path|variant, `mustHitCells`)
 * that must occur, one per place that sends: a place left on the raw setting would still match the recording, and its cell would be missing.
 * The case with a user's value (1.5 sent where 3.14.0 sent its own, 1.0 on anthropic, none for `supports.temperature: false` or a model a 400 taught)
 * is not a corpus difference: src/providers/wiring/userTemperature.test.ts (every recorded case again with a user's 1.5), and each place's own test file.
 */
import type { FieldDifference } from './corpus';
import { CHANGED_PROVIDERS, nameChanged, undoIdentityNames } from './identityNames';

export interface Allowance {
  id: string;
  /** SCHEMA 21 number, or a note when the spec has none. */
  schema: string;
  reason: string;
  accepts: (d: FieldDifference) => boolean;
  /** Providers that must occur among the accepted differences. */
  mustHitProviders: readonly string[];
  /** Models that must occur among the accepted differences. */
  mustHitModels?: readonly string[];
  /** `provider|path` pairs that must occur (3.3e): a path that still builds its headers by hand cannot hide behind another path of the same provider. */
  mustHitPairs?: readonly string[];
  /** `provider|path|variant` cells that must occur (3.6b): a variant (Ollama's own API, the xAI Responses dialect) is a place of its own. */
  mustHitCells?: readonly string[];
}

/** `quirks.maxOutputTokens` of the 14 providers that have one in 3.14.0 (providers.ts, LEDGER B07), written out. */
export const PROVIDER_CAPS: Readonly<Record<string, number>> = {
  'z.ai': 131072, 'z.ai-api': 131072, 'z.ai-cn': 131072, 'z.ai-cn-api': 131072,
  deepseek: 384000,
  kimi: 32768, 'kimi-api': 131072, 'kimi-cn': 131072,
  qwen: 65536, 'qwen-api': 65536, 'qwen-cn': 65536, 'qwen-cn-api': 65536, 'qwen-token-plan': 131072,
  modelscope: 65536,
};

/** The ids that carry `maxOutputTokens: 128000` in the Anthropic template (SCHEMA 21 #2). */
export const MODEL_CAP_IDS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export const MODEL_CAP = 128000;

const TOKEN_FIELD = /^r\[\d+\]\.body\.(max_tokens|max_completion_tokens)$/;

const num = (text: string): number => Number(text);

// ---- SCHEMA 21 #5 (step 3.3d, W4)

/**
 * GPT-6 Astra and GPT-6.1 Sol: the two model families whose agent turns cannot call tools on Chat Completions, written out. The canonical id
 * (lower case, no `vendor/`, `.` as `-`) is the name or the name and a `-` suffix. Not read from a template.
 */
export function isToolsOnChatModel(model: string): boolean {
  let id = model.toLowerCase();
  const slash = id.lastIndexOf('/');
  if (slash !== -1) id = id.slice(slash + 1);
  id = id.replace(/\./g, '-');
  return ['gpt-6-astra', 'gpt-6-1-sol'].some((prefix) => id === prefix || id.startsWith(`${prefix}-`));
}

/** The raw ids of the `openai` catalogue among them: on the default switch at the official address these go over Responses, so the corpus meets them on chat only with the variants below. */
const RAW_TOOLS_ON_CHAT_IDS: readonly string[] = ['gpt-6-astra', 'gpt-6.1-sol'];
/** The corpus variants that put an OpenAI agent turn on Chat Completions: the switch on `chat`, and an OPENAI_BASE_URL proxy. */
const CHAT_VARIANTS: readonly string[] = ['wire:chat', 'proxy'];

/** The fields in which a tools request on Chat Completions differs from the text-tool request that replaces it (the corpus' tool is `tool_a`, its system text 'SYS' + 'TOOLS'). */
const TOOL_FIELD = /^r\[\d+\]\.body\.(tools\[\d+\]\.(function\.(name|description|parameters\.type)|type)|tools|tool_choice|messages\[0\]\.content)$/;

function acceptsToolsOnChat(d: FieldDifference): boolean {
  if (d.spec.path !== 'agent-openai' || d.spec.provider !== 'openai' || !isToolsOnChatModel(d.spec.model)) return false;
  // Responses is untouched: a raw catalogue id is on Chat Completions only under the variants that put it there; an id the catalogue does not list
  // (the canonical form `gpt-6-1-sol`) is on chat by default
  if (RAW_TOOLS_ON_CHAT_IDS.includes(d.spec.model) && !CHAT_VARIANTS.includes(d.spec.variant)) return false;
  const at = TOOL_FIELD.exec(d.field);
  if (!at) return false;
  if (d.field.endsWith('.body.messages[0].content')) return d.old === '"SYS"' && d.new === '"SYS\\n\\nTOOLS"';
  if (d.field.endsWith('.body.tools')) return d.old === '[]' && d.new === '<absent>';
  if (d.field.endsWith('.body.tool_choice')) return d.old === '"auto"' && d.new === '<absent>';
  return d.new === '<absent>' && d.old !== '<absent>';
}

// ---- 3.3e: the headers (#12, #4, #18 proposed)

const asRecord = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The recorded cells with `edit` applied to every request's header map; `touched` says how many requests the edit changed. Null for a case without requests. */
function editHeaders(shape: unknown, edit: (headers: Record<string, string>) => boolean): { shape: unknown; touched: number } | null {
  const next = asRecord(clone(shape));
  if (next === null || !Array.isArray(next.r) || next.r.length === 0) return null;
  let touched = 0;
  for (const request of next.r as unknown[]) {
    const headers = asRecord(asRecord(request)?.headers);
    if (headers !== null && edit(headers as Record<string, string>)) touched += 1;
  }
  return { shape: next, touched };
}

/**
 * The HEADERS of the new shape are those of the old one with the edit applied to every request, and the edit touched at least one request. Only the headers
 * are compared (the other fields of the case are other differences and need their own entry: a plain chat with a cap differs in both), but all of them: a
 * second auth header, a dropped one or a changed value makes the case unexplained.
 */
function wholeCase(d: FieldDifference, edit: (headers: Record<string, string>) => boolean): boolean {
  if (d.oldShape === undefined || d.newShape === undefined) return false;
  const edited = editHeaders(d.oldShape, edit);
  if (edited === null || edited.touched === 0) return false;
  const headersOf = (shape: unknown): unknown => {
    const requests = asRecord(shape)?.r;
    return Array.isArray(requests) ? requests.map((request) => sortDeep(asRecord(request)?.headers)) : null;
  };
  const now = headersOf(d.newShape);
  const expected = headersOf(edited.shape);
  return now !== null && JSON.stringify(expected) === JSON.stringify(now);
}
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = sortDeep((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}

const OPENAI_PATHS = ['chat-openai', 'agent-openai', 'fallback-openai', 'planner-openai', 'validate'];
const ANTHROPIC_PATHS = ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic', 'planner-anthropic'];
const HEADER_FIELD = /^r\[\d+\]\.headers\.[^.]+$/;

/** #12: Ollama's requests carry no Authorization header (3.14.0: `Bearer ollama`; the corpus' Ollama has no stored key). */
function acceptsNoStandInKey(d: FieldDifference): boolean {
  if (d.spec.provider !== 'ollama' || !OPENAI_PATHS.includes(d.spec.path) || !HEADER_FIELD.test(d.field)) return false;
  return wholeCase(d, (headers) => {
    if (typeof headers.authorization !== 'string') return false;
    delete headers.authorization;
    return true;
  });
}

/** #4: Z.AI (global and CN) on its Anthropic protocol sends `Authorization: Bearer <key>` where it sent `x-api-key: <key>`, on all four paths. */
function acceptsZaiBearer(d: FieldDifference): boolean {
  if (!['z.ai', 'z.ai-cn'].includes(d.spec.provider) || !ANTHROPIC_PATHS.includes(d.spec.path) || !HEADER_FIELD.test(d.field)) return false;
  return wholeCase(d, (headers) => {
    const key = headers['x-api-key'];
    if (typeof key !== 'string') return false;
    delete headers['x-api-key'];
    headers.authorization = `Bearer ${key}`;
    return true;
  });
}

/** #18 proposed: OpenRouter's two attribution headers, now on the requests that had none (the planner, the text-tool turn, the key check). */
function acceptsOpenRouterAttribution(d: FieldDifference): boolean {
  if (d.spec.provider !== 'openrouter' || !['planner-openai', 'fallback-openai', 'agent-openai', 'validate'].includes(d.spec.path) || !HEADER_FIELD.test(d.field)) return false;
  return wholeCase(d, (headers) => {
    if ('http-referer' in headers || 'x-title' in headers) return false;
    headers['http-referer'] = 'https://codeep.dev';
    headers['x-title'] = 'Codeep';
    return true;
  });
}

// ---- 3.3f: SCHEMA 21 #6, the native system field of a plain chat() on the Anthropic protocol

/** The five providers that got two made-up turns instead of a `system` field in 3.3e (`anthropic` already had the field), written out. */
export const FAKE_TURN_PROVIDERS: readonly string[] = ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn'];
const SYSTEM_FIELD = /^r\[\d+\]\.body\.(messages|system)(\.|\[|$)/;

/**
 * #6: for every request of the case the new `messages` are the old ones without the first two (the made-up turns "user: <prompt>", "assistant: Understood.")
 * and the new `system` is exactly one cached text block holding that prompt. Only these two fields of the body are compared (the others are other differences
 * and need their own entry), but both completely.
 */
function acceptsNativeSystem(d: FieldDifference): boolean {
  if (!FAKE_TURN_PROVIDERS.includes(d.spec.provider) || d.spec.path !== 'chat-anthropic' || !SYSTEM_FIELD.test(d.field)) return false;
  const before = asRecord(d.oldShape)?.r;
  const after = asRecord(d.newShape)?.r;
  if (!Array.isArray(before) || !Array.isArray(after) || before.length === 0 || before.length !== after.length) return false;
  return before.every((request, i) => {
    const old = asRecord(asRecord(request)?.body);
    const now = asRecord(asRecord(after[i])?.body);
    const oldMessages = old?.messages;
    if (old === null || now === null || !Array.isArray(oldMessages) || oldMessages.length < 3 || old.system !== undefined) return false;
    const [prompt, ack] = [asRecord(oldMessages[0]), asRecord(oldMessages[1])];
    if (prompt?.role !== 'user' || ack?.role !== 'assistant' || ack.content !== 'Understood.') return false;
    const expected = { messages: oldMessages.slice(2), system: [{ cache_control: { type: 'ephemeral' }, text: prompt.content, type: 'text' }] };
    // the prompt may carry the provider's NEW name (step 3.5a N6): put the old one back before comparing (identityNames.ts), so everything else of the prompt must hash the same
    return JSON.stringify(sortDeep({ messages: now.messages, system: undoIdentityNames(now.system, d.spec.provider) })) === JSON.stringify(sortDeep(expected));
  });
}

// ---- 3.5a: the NAME in the identity sentence of a plain chat() (N6)

const PROMPT_FIELD = /^r\[\d+\]\.body\.(messages\[0\]\.content|system\[0\]\.text)$/;
const parsedToken = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * N6: the system prompt of a plain chat() says `via <name>`; the name is the provider's own since 3.5a (the registry's) and was a table's or the raw id before. The prompt is the
 * only thing that changed: with the OLD name put back, the live token is the recorded one (so the language, the chat-mode text, the project context all hash the same).
 */
function acceptsIdentityName(d: FieldDifference): boolean {
  if (!nameChanged(d.spec.provider) || !['chat-openai', 'chat-anthropic'].includes(d.spec.path) || !PROMPT_FIELD.test(d.field)) return false;
  const before = parsedToken(d.old);
  const after = parsedToken(d.new);
  return typeof before === 'string' && typeof after === 'string' && before !== after && undoIdentityNames(after, d.spec.provider) === before;
}

// ---- 3.6b: SCHEMA 21 #8, the temperature only when the user set one

/** The 3.x default, the planner's own value and the value of the COMBOS cells, written out (corpus.ts DEFAULT_TEMPERATURE and the recorded 1.5). */
const DEFAULT_TEMPERATURE_3X = 0.7;
const PLANNER_TEMPERATURE_3X = 0.3;
const USER_TEMPERATURE_CELLS = 1.5;
const ANTHROPIC_MAX = 1;

const BODY_TEMPERATURE = /^r\[(\d+)\]\.body\.temperature$/;
const NATIVE_TEMPERATURE = /^r\[(\d+)\]\.body\.options\.temperature$/;
const NATIVE_LENGTH = /^r\[(\d+)\]\.headers\.content-length$/;
const PLANNER_TOKENS = /^r\[(\d+)\]\.body\.(max_tokens|max_completion_tokens)$/;
const CHAT_AND_AGENT_PATHS = ['chat-openai', 'chat-anthropic', 'agent-openai', 'agent-anthropic', 'fallback-openai', 'fallback-anthropic'];
const ANTHROPIC_PROTOCOL_PATHS = ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic'];

/** Request `i` of a shape (headers already a map: withHeaderMaps), or null. */
function requestOf(shape: unknown, i: number): { url: string; body: Record<string, unknown> | null; headers: Record<string, unknown> | null } | null {
  const requests = asRecord(shape)?.r;
  if (!Array.isArray(requests) || i >= requests.length) return null;
  const request = asRecord(requests[i]);
  if (request === null || typeof request.url !== 'string') return null;
  return { url: request.url, body: asRecord(request.body), headers: asRecord(request.headers) };
}
const indexOf = (at: RegExpExecArray): number => Number(at[1]);
/** The same request in both shapes (same URL), so that a field of request `i` is compared with itself. */
function sameRequest(d: FieldDifference, i: number) {
  const old = requestOf(d.oldShape, i);
  const now = requestOf(d.newShape, i);
  return old !== null && now !== null && old.url === now.url ? { old, now } : null;
}

/** 0.7 -> absent in the body of a Chat Completions or Anthropic request of chat(), an agent turn or a text-tool turn, in a case recorded with the 3.x default. */
function acceptsDefaultTemperature(d: FieldDifference, responses: boolean): boolean {
  const at = BODY_TEMPERATURE.exec(d.field);
  if (!at || d.spec.temperature !== DEFAULT_TEMPERATURE_3X || !CHAT_AND_AGENT_PATHS.includes(d.spec.path)) return false;
  if (d.old !== String(DEFAULT_TEMPERATURE_3X) || d.new !== '<absent>') return false;
  const pair = sameRequest(d, indexOf(at));
  if (pair === null) return false;
  if (responses) return d.spec.provider === 'grok' && d.spec.variant === 'xai' && d.spec.path === 'agent-openai' && pair.old.url.endsWith('/responses');
  return pair.old.url.endsWith('/chat/completions') || pair.old.url.endsWith('/v1/messages');
}

/** The body Ollama's own API sent with the 3.x default: `options` was exactly `{temperature: 0.7}` and is gone, the rest of the body unchanged in length. */
const NATIVE_OPTIONS_BYTES = Buffer.byteLength(`,"options":${JSON.stringify({ temperature: DEFAULT_TEMPERATURE_3X })}`);
function acceptsNativeDefaultTemperature(d: FieldDifference): boolean {
  if (d.spec.provider !== 'ollama' || d.spec.variant !== 'native' || d.spec.temperature !== DEFAULT_TEMPERATURE_3X) return false;
  if (d.spec.path !== 'chat-openai' && d.spec.path !== 'agent-openai') return false;
  const at = NATIVE_TEMPERATURE.exec(d.field) ?? NATIVE_LENGTH.exec(d.field);
  if (!at) return false;
  const pair = sameRequest(d, indexOf(at));
  if (pair === null || !pair.old.url.endsWith('/api/chat') || pair.old.body === null || pair.now.body === null) return false;
  if (JSON.stringify(pair.old.body.options) !== JSON.stringify({ temperature: DEFAULT_TEMPERATURE_3X }) || 'options' in pair.now.body) return false;
  if (NATIVE_TEMPERATURE.test(d.field)) return d.old === String(DEFAULT_TEMPERATURE_3X) && d.new === '<absent>';
  return Number(JSON.parse(d.old)) - Number(JSON.parse(d.new)) === NATIVE_OPTIONS_BYTES;
}

/** The planner's own 0.3 -> absent (Chat Completions branch). */
function acceptsPlannerTemperature(d: FieldDifference): boolean {
  const at = BODY_TEMPERATURE.exec(d.field);
  if (!at || d.spec.path !== 'planner-openai' || d.spec.temperature !== DEFAULT_TEMPERATURE_3X) return false;
  if (d.old !== String(PLANNER_TEMPERATURE_3X) || d.new !== '<absent>') return false;
  const pair = sameRequest(d, indexOf(at));
  return pair !== null && pair.old.url.endsWith('/chat/completions');
}

/** A user's 1.5 -> 1 on the Anthropic protocol (chat(), agent turn, text-tool turn). */
function acceptsAnthropicClamp(d: FieldDifference): boolean {
  const at = BODY_TEMPERATURE.exec(d.field);
  if (!at || d.spec.temperature !== USER_TEMPERATURE_CELLS || !ANTHROPIC_PROTOCOL_PATHS.includes(d.spec.path)) return false;
  if (d.old !== String(USER_TEMPERATURE_CELLS) || d.new !== String(ANTHROPIC_MAX)) return false;
  const pair = sameRequest(d, indexOf(at));
  return pair !== null && pair.old.url.endsWith('/v1/messages');
}

/** The planner's limit, same value, under the other name: `max_tokens` gone and `max_completion_tokens` there, for openai and grok only. */
const COMPLETION_TOKEN_PROVIDERS: readonly string[] = ['openai', 'grok'];
function acceptsPlannerCompletionTokens(d: FieldDifference): boolean {
  const at = PLANNER_TOKENS.exec(d.field);
  if (!at || d.spec.path !== 'planner-openai' || !COMPLETION_TOKEN_PROVIDERS.includes(d.spec.provider)) return false;
  const pair = sameRequest(d, indexOf(at));
  if (pair === null || pair.old.body === null || pair.now.body === null || !pair.old.url.endsWith('/chat/completions')) return false;
  const { old, now } = { old: pair.old.body, now: pair.now.body };
  const renamed = typeof old.max_tokens === 'number' && !('max_completion_tokens' in old) && !('max_tokens' in now) && now.max_completion_tokens === old.max_tokens;
  if (!renamed) return false;
  return at[2] === 'max_tokens' ? d.new === '<absent>' : d.old === '<absent>';
}

/** The providers that recorded the 3.x default 0.7 on chat(), the agent turn or the text-tool turn (measured from corpus.json; openai sends none: `*` says false). */
const DEFAULT_TEMPERATURE_PROVIDERS: readonly string[] = [
  'anthropic', 'custom', 'deepseek', 'google', 'grok', 'kimi', 'kimi-api', 'kimi-cn', 'minimax', 'minimax-api', 'minimax-cn', 'modelscope', 'ollama', 'openrouter',
  'qwen', 'qwen-api', 'qwen-cn', 'qwen-cn-api', 'qwen-token-plan', 'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api',
];
/** The same without `anthropic`: the planner's Anthropic branch sent no temperature, and anthropic has no Chat Completions entry. */
const PLANNER_TEMPERATURE_PROVIDERS: readonly string[] = DEFAULT_TEMPERATURE_PROVIDERS.filter((p) => p !== 'anthropic');
/** The six providers with an Anthropic-protocol entry. */
const ANTHROPIC_PROTOCOL_PROVIDERS: readonly string[] = ['anthropic', 'deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn'];

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '8-default-temperature',
    schema: '8 (3.6b O2, O3; owner decision Q1)',
    reason: 'The temperature goes only when the user set one (SCHEMA 14.1). A 3.x configuration held the default 0.7 (conf wrote it at the first start), and the one-shot 4.0 migration makes it Default, so chat(), the agent turn and the text-tool turn send no temperature where 3.14.0 sent 0.7, on Chat Completions and on the Anthropic protocol, streamed or not, after a refused tools request too',
    accepts: (d) => acceptsDefaultTemperature(d, false),
    mustHitProviders: DEFAULT_TEMPERATURE_PROVIDERS,
    mustHitCells: [
      'deepseek|chat-openai|', 'deepseek|chat-anthropic|', 'deepseek|agent-openai|', 'deepseek|agent-anthropic|', 'deepseek|fallback-openai|', 'deepseek|fallback-anthropic|',
      'anthropic|chat-anthropic|', 'anthropic|agent-anthropic|', 'anthropic|fallback-anthropic|',
      'ollama|chat-openai|', 'ollama|agent-openai|', 'ollama|fallback-openai|', 'custom|chat-openai|', 'openrouter|agent-openai|', 'google|chat-openai|',
      'z.ai|chat-openai|stream', 'z.ai|agent-openai|stream', 'z.ai|chat-anthropic|stream', 'z.ai|agent-anthropic|stream',
      'z.ai|agent-openai|err400-tools', 'z.ai|agent-anthropic|err400-tools', 'grok|agent-openai|xai',
    ],
  },
  {
    id: '8-default-temperature-responses',
    schema: '8 (3.6b O2, O3)',
    reason: 'The same on the Responses API in the xAI dialect: the agent turn of the `xai` variant sends no temperature where 3.14.0 sent 0.7 (the `openai` dialect never sent one)',
    accepts: (d) => acceptsDefaultTemperature(d, true),
    mustHitProviders: ['grok'],
    mustHitCells: ['grok|agent-openai|xai'],
  },
  {
    id: '8-default-temperature-native',
    schema: '8 (3.6b O2, O3)',
    reason: 'The same on Ollama\'s own API (opt-in): chat() and the agent turn send no `options.temperature` where 3.14.0 sent 0.7; `options` held nothing else, so it goes, and the body is those bytes shorter (its content-length)',
    accepts: acceptsNativeDefaultTemperature,
    mustHitProviders: ['ollama'],
    mustHitCells: ['ollama|chat-openai|native', 'ollama|agent-openai|native'],
  },
  {
    id: '8-planner-temperature',
    schema: '8 (3.6b O6; owner decision Q4)',
    reason: 'The task planner sends the user\'s temperature or none, like every other request; 3.14.0 sent its own 0.3 on the Chat Completions branch',
    accepts: acceptsPlannerTemperature,
    mustHitProviders: PLANNER_TEMPERATURE_PROVIDERS,
    mustHitCells: ['grok|planner-openai|', 'deepseek|planner-openai|', 'ollama|planner-openai|', 'openrouter|planner-openai|'],
  },
  {
    id: '8-clamp-anthropic',
    schema: '8 / SCHEMA 14 (3.6b O2; owner decision Q5)',
    reason: 'The user\'s temperature is clamped to the protocol maximum: 1.0 on the Anthropic protocol (2.0 elsewhere). The corpus cells with a user value of 1.5 send 1 on chat(), the agent turn and the text-tool turn of the six Anthropic-protocol providers, where 3.14.0 sent 1.5 (and got a 400 from Anthropic)',
    accepts: acceptsAnthropicClamp,
    mustHitProviders: ANTHROPIC_PROTOCOL_PROVIDERS,
    mustHitCells: ANTHROPIC_PROTOCOL_PROVIDERS.flatMap((p) => ANTHROPIC_PROTOCOL_PATHS.map((path) => `${p}|${path}|`)),
  },
  {
    id: '8-planner-completion-tokens',
    schema: '8 / 14.1 row 2 (3.6b O6; owner decision Q4)',
    reason: 'The planner\'s Chat Completions branch names its output limit `max_completion_tokens` where the provider says `quirks.useMaxCompletionTokens` (openai and grok), as chat() and the agent turn already did; 3.14.0 sent `max_tokens`. The value is the same',
    accepts: acceptsPlannerCompletionTokens,
    mustHitProviders: COMPLETION_TOKEN_PROVIDERS,
    mustHitCells: ['openai|planner-openai|', 'grok|planner-openai|'],
  },
  {
    id: 'N6-identity-name',
    schema: 'A03 (SCHEMA 2 `name`), step 3.5a N6',
    reason: 'The identity sentence of the system prompt of a plain chat() names the provider as its FILE does (the registry), on one line; until 3.5a a table keyed by id in api/index.ts gave a name to 13 ids and the raw id to the rest. 18 of the 24 built-in providers are called something else in the sentence now (Z.AI -> "Z.AI (ZhipuAI)", the raw id "qwen" -> "Qwen (Alibaba) — Coding Plan"). The prompt differs in that word and in nothing else',
    accepts: acceptsIdentityName,
    mustHitProviders: [...CHANGED_PROVIDERS],
    mustHitPairs: CHANGED_PROVIDERS.map((p) => `${p}|chat-openai`),
  },
  {
    id: '6-native-system',
    schema: '6 (3.3f, decision Q3 of the owner)',
    reason: 'A plain chat() on the Anthropic protocol sends the system prompt in the top-level `system` field with one cache_control marker for deepseek, minimax, minimax-cn, z.ai and z.ai-cn too (3.3e: two made-up turns at the head of `messages`, for the provider `anthropic` alone the field). The agent turn already sent the field to all of them',
    accepts: acceptsNativeSystem,
    mustHitProviders: [...FAKE_TURN_PROVIDERS],
    mustHitPairs: FAKE_TURN_PROVIDERS.map((p) => `${p}|chat-anthropic`),
  },
  {
    id: '7-cap-on-plain-chat',
    schema: '7',
    reason: 'The provider output cap applies to every request, plain chat included (3.14.0 applied it to agent turns and Responses only)',
    accepts: (d) =>
      (d.spec.path === 'chat-openai' || d.spec.path === 'chat-anthropic') &&
      Object.prototype.hasOwnProperty.call(PROVIDER_CAPS, d.spec.provider) &&
      TOKEN_FIELD.test(d.field) &&
      num(d.new) === PROVIDER_CAPS[d.spec.provider] &&
      num(d.old) > PROVIDER_CAPS[d.spec.provider],
    mustHitProviders: Object.keys(PROVIDER_CAPS),
  },
  {
    id: '2-model-cap-128000',
    schema: '2',
    reason: 'Model-level maxOutputTokens 128000 on Opus 5.5, Sonnet 5.5 and Haiku 5.5 caps every request that asked for more',
    accepts: (d) =>
      d.spec.provider === 'anthropic' &&
      (MODEL_CAP_IDS as readonly string[]).includes(d.spec.model) &&
      TOKEN_FIELD.test(d.field) &&
      num(d.new) === MODEL_CAP &&
      num(d.old) > MODEL_CAP,
    mustHitProviders: ['anthropic'],
    mustHitModels: [...MODEL_CAP_IDS],
  },
  {
    id: '5-tools-on-chat',
    schema: '5 (3.3d, spec H6)',
    reason: 'GPT-6 Astra and GPT-6.1 Sol cannot call tools on Chat Completions: where an agent turn of theirs goes over Chat Completions (a proxy, the switch on `chat`, an id the catalogue does not list) the request is the text-tool request from the start: no `tools`, no `tool_choice`, the tool definitions are in the system text. 3.14.0 sent the tools first, was refused with a 400 and fell back',
    accepts: acceptsToolsOnChat,
    mustHitProviders: ['openai'],
    mustHitModels: ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-1-sol'],
  },
  {
    id: '12-no-stand-in-key',
    schema: '12 (3.3e, spec E4)',
    reason: 'A provider that needs no key sends none: Ollama (`auth: none`) has no Authorization header at all. 3.14.0 sent the literal `Bearer ollama` so that a header was valid',
    accepts: acceptsNoStandInKey,
    mustHitProviders: ['ollama'],
    mustHitPairs: ['ollama|chat-openai', 'ollama|agent-openai', 'ollama|fallback-openai', 'ollama|planner-openai', 'ollama|validate'],
  },
  {
    id: '4-zai-anthropic-bearer',
    schema: '4 (3.3e, spec E5)',
    reason: 'The Z.AI templates say `auth: bearer` on their Anthropic protocol; 3.14.0 sent `x-api-key`. Every path now sends `Authorization: Bearer <key>` and no `x-api-key`',
    accepts: acceptsZaiBearer,
    mustHitProviders: ['z.ai', 'z.ai-cn'],
    mustHitPairs: ['z.ai|chat-anthropic', 'z.ai|agent-anthropic', 'z.ai|fallback-anthropic', 'z.ai|planner-anthropic', 'z.ai-cn|chat-anthropic', 'z.ai-cn|agent-anthropic', 'z.ai-cn|fallback-anthropic', 'z.ai-cn|planner-anthropic'],
  },
  {
    id: '18-openrouter-attribution',
    schema: '18 proposed (3.3e, spec E6)',
    reason: 'OpenRouter\'s `HTTP-Referer` and `X-Title` are headers of the entry (SCHEMA 6), so every request of that protocol carries them. 3.14.0 added them to chat() and the native agent turn only; the planner, the text-tool turn (also the one after a refused tools request) and the key check now have them too',
    accepts: acceptsOpenRouterAttribution,
    mustHitProviders: ['openrouter'],
    mustHitPairs: ['openrouter|planner-openai', 'openrouter|fallback-openai', 'openrouter|agent-openai', 'openrouter|validate'],
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: FieldDifference): string | null {
  const hits = ALLOWANCES.filter((a) => a.accepts(d));
  return hits.length === 1 ? hits[0].id : null;
}
