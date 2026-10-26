import { describe, expect, it } from 'vitest';
import { maxTemperature, resolveModel, samplingFields } from './index';

describe('sampling (SCHEMA 14, 14.1)', () => {
  const supports = (temperature: boolean) => resolveModel({ families: [{ match: '*', supports: { temperature } }] }, 'm');

  it('supports.temperature false removes temperature, top_p and top_k on every protocol', () => {
    for (const protocol of ['anthropic', 'openai-chat', 'openai-responses', 'gemini'] as const) {
      expect(samplingFields({ model: supports(false), protocol, dialect: 'xai', temperature: 0.7, topP: 0.9, topK: 40 })).toEqual({});
    }
  });

  it('nothing is sent unless the user set it (14.1)', () => {
    expect(samplingFields({ model: supports(true), protocol: 'openai-chat' })).toEqual({});
    expect(samplingFields({ model: supports(true), protocol: 'anthropic', temperature: null, topP: undefined })).toEqual({});
  });

  it('what the user set is sent, temperature clamped to the protocol maximum', () => {
    expect(maxTemperature('anthropic')).toBe(1);
    expect(maxTemperature('openai-chat')).toBe(2);
    expect(samplingFields({ model: supports(true), protocol: 'anthropic', temperature: 1.7, topP: 0.5, topK: 20 })).toEqual({ temperature: 1, top_p: 0.5, top_k: 20 });
    expect(samplingFields({ model: supports(true), protocol: 'openai-chat', temperature: 1.7 })).toEqual({ temperature: 1.7 });
    expect(samplingFields({ model: supports(true), protocol: 'gemini', temperature: 5 })).toEqual({ temperature: 2 });
    expect(samplingFields({ model: supports(true), protocol: 'openai-chat', temperature: 0 })).toEqual({ temperature: 0 });
  });

  it('openai-responses in dialect openai never sends sampling parameters; dialect xai does', () => {
    const m = supports(true);
    expect(samplingFields({ model: m, protocol: 'openai-responses', temperature: 0.5, topP: 0.5 })).toEqual({});
    expect(samplingFields({ model: m, protocol: 'openai-responses', dialect: 'openai', temperature: 0.5 })).toEqual({});
    expect(samplingFields({ model: m, protocol: 'openai-responses', dialect: 'xai', temperature: 0.5 })).toEqual({ temperature: 0.5 });
  });

  it('ignores non-finite values', () => {
    expect(samplingFields({ model: supports(true), protocol: 'openai-chat', temperature: NaN, topP: Infinity })).toEqual({});
  });
});
