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
 *
 * Step 3.3a, A4. Two entries, both about the output limit:
 *   #7  the provider's output cap now applies to plain chat() as well (3.14.0 capped agent turns and Responses only);
 *   #2  the model-level cap of 128000 on Opus 5.5, Sonnet 5.5 and Haiku 5.5 (SCHEMA 21 #2; the spec of 3.3a does not list
 *       it for this round, but `outputLimit` takes `model.maxOutputTokens`, so every request of those ids has it).
 * The planner's part of #7 is not observable here (2048 is below every real cap); src/utils/taskPlanner.test.ts proves it with an
 * injected provider. #8 (temperature only when the user set one) is NOT done in 3.3a: it waits for 3.6. #8's retry
 * is not a corpus difference either (it needs a rejected request; the retry tests are retry.test.ts and src/api/selfCorrection.test.ts).
 */
import type { FieldDifference } from './corpus';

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

export const ALLOWANCES: readonly Allowance[] = [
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
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: FieldDifference): string | null {
  const hits = ALLOWANCES.filter((a) => a.accepts(d));
  return hits.length === 1 ? hits[0].id : null;
}
