/**
 * The body of the task planner's one request (utils/taskPlanner.ts), built here so that it is pure: this module reaches neither the configuration
 * store nor the key store (the packed form of step 3.6b executes it).
 *
 * Step 3.6b O6 (owner decision Q4): both branches send the sampling fields the caller computed for THIS request (api/sampling.ts: the temperature
 * the user set, at most the protocol maximum, none by default, none for `supports.temperature: false` - direct OpenAI's `*` family and the ids
 * that reach the Chat Completions branch through OpenRouter, anthropic/claude-opus-5.5 or openai/gpt-6-*, which 400 on a temperature - and none
 * where a 400 taught it). 3.14.0 sent its own 0.3 on the Chat Completions branch and nothing on the Anthropic one. The Chat Completions branch
 * names its output limit `max_completion_tokens` when the provider says `quirks.useMaxCompletionTokens` (openai, grok), as chat() and the agent
 * turn do; 3.14.0 sent `max_tokens` there.
 */
import { withRequestBody } from '../config/providerRequest';
import type { Resolution } from '../config/providerRegistry';
import type { SamplingFields } from '../providers/index';

/** The system text of the planner's request. */
export const PLANNER_SYSTEM_TEXT = 'You are a task planning assistant. Respond with JSON only.';

export interface PlannerBodyInput {
  /** The stored protocol of the request. */
  protocol: 'openai' | 'anthropic';
  model: string;
  /** `resolveFor(provider, model)`: the provider's `quirks` and `request.body` come from it. */
  resolution: Resolution;
  /** The output limit (`outputLimitFor`). */
  maxTokens: number;
  messages: { role: string; content: string }[];
  /** What api/sampling.ts `requestSampling` gave for this request. */
  sampling: SamplingFields;
}

export function plannerRequestBody(input: PlannerBodyInput): Record<string, unknown> {
  const { protocol, model, resolution, maxTokens, messages, sampling } = input;
  if (protocol === 'anthropic') {
    return withRequestBody(resolution.provider, {
      model,
      max_tokens: maxTokens,
      messages,
      system: PLANNER_SYSTEM_TEXT,
      ...sampling,
    });
  }
  const tokens = resolution.provider.quirks.useMaxCompletionTokens === true ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens };
  return withRequestBody(resolution.provider, {
    model,
    messages: [{ role: 'system', content: PLANNER_SYSTEM_TEXT }, ...messages],
    ...sampling,
    ...tokens,
  });
}
