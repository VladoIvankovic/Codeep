/**
 * SCHEMA 14.1, "The error names" table. The sample texts are written from what
 * the APIs are known to say; they are NOT recordings. The live check of the real
 * 400 texts (Anthropic, OpenAI, Qwen) is owner decision Q16 and is open.
 */
import { describe, expect, it } from 'vitest';
import { correctionField, correctionsFor, learnedNotice } from './index';
import type { Correction, CorrectionContext } from './index';

const ctx = (extra: Partial<CorrectionContext> = {}): CorrectionContext => ({ status: 400, protocol: 'openai-chat', carriesTools: false, streaming: false, ...extra });
const omit = (param: 'temperature' | 'top_p' | 'top_k'): Correction => ({ kind: 'omit-param', param });

describe('temperature, top_p or top_k named as unsupported or deprecated: omit the named parameter', () => {
  it.each<[string, Correction[]]>([
    ["Unsupported parameter: 'temperature' is not supported with this model.", [omit('temperature')]],
    ["Unsupported value: 'temperature' does not support 0.7 with this model. Only the default (1) value is supported.", [omit('temperature')]],
    ['`temperature` is deprecated for this model.', [omit('temperature')]],
    ['temperature is no longer supported on this model', [omit('temperature')]],
    ['top_p is not supported for this model', [omit('top_p')]],
    ['Invalid request: top_k is deprecated', [omit('top_k')]],
    ['`temperature` and `top_p` are deprecated for this model.', [omit('temperature'), omit('top_p')]],
    ['{"error":{"message":"Unsupported parameter: top_p","param":"top_p"}}', [omit('top_p')]],
    ['TEMPERATURE IS NOT SUPPORTED WITH THIS MODEL', [omit('temperature')]],
  ])('%s', (text, expected) => {
    expect(correctionsFor(text, ctx())).toEqual(expected);
  });

  it('applies on every protocol', () => {
    for (const protocol of ['anthropic', 'openai-chat', 'openai-responses', 'gemini'] as const) {
      expect(correctionsFor('`temperature` is deprecated for this model.', ctx({ protocol }))).toEqual([omit('temperature')]);
    }
  });

  it.each([
    'temperature and top_p cannot both be specified for this model',
    'invalid temperature: must be between 0 and 2',
    'temperature must be a number',
    'unsupported media type',
    'rate limit exceeded; try again later',
    'unsupported parameter: temperature_scale',
    'unsupported parameter: my_temperature',
    'unsupported parameter: top_pp',
    '',
  ])('does not react to %j', (text) => {
    expect(correctionsFor(text, ctx())).toEqual([]);
  });

  it('the phrase must be close to the parameter, not anywhere in a long text', () => {
    const far = 'temperature is 0.5. ' + 'x'.repeat(400) + ' unsupported media type';
    expect(correctionsFor(far, ctx())).toEqual([]);
    const near = 'temperature is 0.5. ' + 'x'.repeat(60) + ' not supported';
    expect(correctionsFor(near, ctx())).toEqual([omit('temperature')]);
  });
});

describe('max_tokens with max_completion_tokens on offer: send max_completion_tokens on openai-chat', () => {
  const text = "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.";
  it('openai-chat', () => {
    expect(correctionsFor(text, ctx())).toEqual([{ kind: 'use-max-completion-tokens' }]);
  });
  it('not on another protocol', () => {
    expect(correctionsFor(text, ctx({ protocol: 'anthropic' }))).toEqual([]);
    expect(correctionsFor(text, ctx({ protocol: 'openai-responses' }))).toEqual([]);
  });
  it('needs both names', () => {
    expect(correctionsFor("Unsupported parameter: 'max_tokens'.", ctx())).toEqual([]);
    expect(correctionsFor('use max_completion_tokens', ctx())).toEqual([]);
    expect(correctionsFor('max_tokens must be at most 4096', ctx())).toEqual([]);
  });
  it('max_output_tokens is a different field', () => {
    expect(correctionsFor('max_output_tokens is unsupported; use max_completion_tokens', ctx())).toEqual([]);
  });
});

describe('tools together with streaming rejected: send stream:false for requests with tools', () => {
  const streamingTools = ctx({ carriesTools: true, streaming: true });
  it.each([
    'Tool calls are not supported in streaming mode.',
    'tools is not supported when stream is true',
    'This model does not support function calling with stream=true',
    'parameter error: tools cannot be used with streaming',
  ])('%s', (text) => {
    expect(correctionsFor(text, streamingTools)).toEqual([{ kind: 'no-stream-with-tools' }]);
  });
  it('only when the rejected request carried tools AND was streamed', () => {
    const text = 'Tool calls are not supported in streaming mode.';
    expect(correctionsFor(text, ctx({ carriesTools: false, streaming: true }))).toEqual([]);
    expect(correctionsFor(text, ctx({ carriesTools: true, streaming: false }))).toEqual([]);
  });
  it('an unrelated streaming error is not a correction', () => {
    expect(correctionsFor('stream_options.include_usage is not supported', streamingTools)).toEqual([]);
    expect(correctionsFor('invalid tools schema', streamingTools)).toEqual([]);
    expect(correctionsFor('streaming is unavailable right now', streamingTools)).toEqual([]);
  });
});

describe('only an HTTP 400 is corrected, once per call', () => {
  const text = "Unsupported parameter: 'temperature' is not supported with this model.";
  it.each([200, 401, 403, 404, 429, 500, 503, 0, NaN])('status %s', (status) => {
    expect(correctionsFor(text, ctx({ status }))).toEqual([]);
  });
  it('several corrections from one answer come back together (one retry applies them all)', () => {
    const all = correctionsFor(
      "Unsupported parameter: 'temperature'. Unsupported parameter: 'max_tokens' is not supported; use 'max_completion_tokens'. Tool calls are not supported in streaming mode.",
      ctx({ carriesTools: true, streaming: true }),
    );
    expect(all).toEqual([omit('temperature'), { kind: 'use-max-completion-tokens' }, { kind: 'no-stream-with-tools' }]);
  });
  it('is robust against nonsense input and huge texts', () => {
    expect(correctionsFor(undefined as unknown as string, ctx())).toEqual([]);
    expect(correctionsFor(null as unknown as string, ctx())).toEqual([]);
    const started = Date.now();
    expect(correctionsFor('a'.repeat(5_000_000), ctx())).toEqual([]);
    expect(correctionsFor('temperature '.repeat(500_000), ctx())).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it('only the first 4000 characters are read', () => {
    expect(correctionsFor('x'.repeat(4000) + text, ctx())).toEqual([]);
  });
});

describe('the notice (SCHEMA 14.1, last paragraph)', () => {
  it('names what was learned and the providers.json field that makes it permanent', () => {
    expect(learnedNotice(omit('temperature'))).toBe('learned: this model does not accept temperature; add supports.temperature: false to providers.json to make it permanent');
    expect(learnedNotice(omit('top_k'))).toBe('learned: this model does not accept top_k; add supports.temperature: false to providers.json to make it permanent');
    expect(learnedNotice({ kind: 'use-max-completion-tokens' })).toBe('learned: this model wants max_completion_tokens instead of max_tokens; add quirks.useMaxCompletionTokens: true to providers.json to make it permanent');
    expect(learnedNotice({ kind: 'no-stream-with-tools' })).toBe('learned: this endpoint cannot stream requests that carry tools; add quirks.noStreamWithTools: true to providers.json to make it permanent');
  });
  it('correctionField', () => {
    expect(correctionField(omit('top_p'))).toBe('supports.temperature: false');
    expect(correctionField({ kind: 'use-max-completion-tokens' })).toBe('quirks.useMaxCompletionTokens: true');
    expect(correctionField({ kind: 'no-stream-with-tools' })).toBe('quirks.noStreamWithTools: true');
  });
});
