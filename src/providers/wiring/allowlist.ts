/**
 * The differences between the recorded corpus (the 3.14.0 callers) and the live callers that are INTENDED, each with
 * its SCHEMA 21 number, its reason and a predicate over (path, provider, model, field, old, new). Every value a
 * predicate names is written out here, not read from a template: a template that drifts cannot widen its own excuse.
 *
 * Rules the corpus test enforces: a difference that no entry accepts fails; a difference that two entries accept
 * fails; an entry that accepts nothing fails; every provider and model an entry lists in `mustHit*` must really occur
 * among the differences it accepts (so dropping the code that makes the difference cannot go unnoticed).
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
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: FieldDifference): string | null {
  const hits = ALLOWANCES.filter((a) => a.accepts(d));
  return hits.length === 1 ? hits[0].id : null;
}
