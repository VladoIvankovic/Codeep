/**
 * Negative controls for allowlist.ts (review of step 3.3a, T-1). The corpus holds no difference that a WIDER allowance would
 * newly accept, so widening one (drop `old > cap`, let a non-Anthropic provider have 128000, let an agent turn be capped)
 * survived every other test. These synthetic differences must NOT be explained.
 */
import { describe, expect, it } from 'vitest';
import { classify, MODEL_CAP, PROVIDER_CAPS } from './allowlist';
import type { FieldDifference } from './corpus';

const diff = (path: string, provider: string, model: string, field: string, old: number, now: number): FieldDifference => ({
  key: 'k', spec: { path, provider, model, tier: 'auto', tools: 0, maxTokens: 1, temperature: 0.7, variant: '' } as never, field, old: String(old), new: String(now),
});
describe('the allowances stay narrow (negative controls)', () => {
  it('#7 explains a cut to the provider cap, never a rise to it, never on an agent turn', () => {
    const cap = PROVIDER_CAPS['z.ai'];
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap))).toBe('7-cap-on-plain-chat');
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap - 1, cap))).toBeNull();
    expect(classify(diff('agent-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap))).toBeNull();
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap - 1))).toBeNull();
  });
  it('#2 explains a cut to 128000 on the three ids of anthropic only', () => {
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBe('2-model-cap-128000');
    expect(classify(diff('chat-anthropic', 'openrouter', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBeNull();
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-sonnet-4-6', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBeNull();
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP - 1, MODEL_CAP))).toBeNull();
  });
});
