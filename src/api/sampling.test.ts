/**
 * api/sampling.ts `requestSampling` (step 3.6b O2): the user's temperature (config/index.ts `userTemperature`, the real configuration of this worker),
 * through providers/sampling.ts `samplingFields` (the protocol maximum, `supports.temperature: false`, the Responses `openai` dialect), minus what a
 * 400 taught (api/selfCorrection.ts `learnedOmissions`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../config/index';
import { requestSampling } from './sampling';
import { bodyForRetry, forgetLearned, newCorrectionRun } from './selfCorrection';

const accepts = { supports: { temperature: true } } as never;
const rejects = { supports: { temperature: false } } as never;
const site = (over: Record<string, unknown> = {}) => ({ providerId: 'z.ai', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-5.3', resolved: accepts, protocol: 'openai-chat' as const, ...over });

afterEach(() => { config.set('temperature', null); forgetLearned(); });

describe('requestSampling', () => {
  it('sends nothing by default (Default = null)', () => {
    config.set('temperature', null);
    for (const protocol of ['openai-chat', 'anthropic', 'openai-responses'] as const) expect(requestSampling(site({ protocol, dialect: 'xai' }))).toEqual({});
  });

  it('sends the user\'s value, clamped to 1.0 on the Anthropic protocol and to 2.0 elsewhere; 0 is a value', () => {
    config.set('temperature', 1.5);
    expect(requestSampling(site())).toEqual({ temperature: 1.5 });
    expect(requestSampling(site({ protocol: 'anthropic' }))).toEqual({ temperature: 1 });
    expect(requestSampling(site({ protocol: 'openai-responses', dialect: 'xai' }))).toEqual({ temperature: 1.5 });
    config.set('temperature', 2);
    expect(requestSampling(site())).toEqual({ temperature: 2 });
    config.set('temperature', 0);
    expect(requestSampling(site())).toEqual({ temperature: 0 });
    expect(requestSampling(site({ protocol: 'anthropic' }))).toEqual({ temperature: 0 });
    config.set('temperature', 0.7);
    expect(requestSampling(site({ protocol: 'anthropic' }))).toEqual({ temperature: 0.7 });
  });

  it('sends nothing for a stored value that is not a valid temperature', () => {
    for (const junk of ['0.5', 'hot', -1, 3, true]) {
      config.set('temperature', junk as unknown as number);
      expect(requestSampling(site()), String(junk)).toEqual({});
      expect(requestSampling(site({ protocol: 'anthropic' })), String(junk)).toEqual({});
    }
  });

  it('sends nothing on the Responses API in the openai dialect (the default dialect), nor for a model that says supports.temperature: false', () => {
    config.set('temperature', 1.5);
    expect(requestSampling(site({ protocol: 'openai-responses' }))).toEqual({});
    expect(requestSampling(site({ protocol: 'openai-responses', dialect: 'openai' }))).toEqual({});
    for (const protocol of ['openai-chat', 'anthropic'] as const) expect(requestSampling(site({ protocol, resolved: rejects }))).toEqual({});
    expect(requestSampling(site({ protocol: 'openai-responses', dialect: 'xai', resolved: rejects }))).toEqual({});
  });

  it('leaves out what a 400 taught for this (provider, origin, model), on every protocol, and nowhere else', () => {
    config.set('temperature', 1.5);
    bodyForRetry(newCorrectionRun(), {
      providerId: 'z.ai', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-5.3', protocol: 'openai-chat', status: 400,
      text: 'temperature is not supported for this model', body: { temperature: 1.5 }, carriesTools: false, streaming: false,
    })!.confirm();
    expect(requestSampling(site())).toEqual({});
    expect(requestSampling(site({ protocol: 'anthropic', baseUrl: 'https://api.z.ai/api/anthropic' }))).toEqual({}); // the same origin
    expect(requestSampling(site({ protocol: 'openai-responses', dialect: 'xai' }))).toEqual({});
    expect(requestSampling(site({ model: 'GLM-5.3' }))).toEqual({}); // the canonical id
    expect(requestSampling(site({ model: 'glm-5.3-flash' }))).toEqual({ temperature: 1.5 });
    expect(requestSampling(site({ providerId: 'z.ai-api' }))).toEqual({ temperature: 1.5 });
    expect(requestSampling(site({ baseUrl: 'https://open.bigmodel.cn/api/paas/v4' }))).toEqual({ temperature: 1.5 });
  });

  it('reads the setting on every call (a change in /settings applies to the next request)', () => {
    config.set('temperature', 0.2);
    expect(requestSampling(site())).toEqual({ temperature: 0.2 });
    config.set('temperature', 1.8);
    expect(requestSampling(site())).toEqual({ temperature: 1.8 });
    config.set('temperature', null);
    expect(requestSampling(site())).toEqual({});
  });
});
