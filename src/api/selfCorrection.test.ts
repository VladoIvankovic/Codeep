/**
 * The retry planner of A4 (SCHEMA 14.1) on its own: when there is a retry, what it removes, what is remembered and for whom.
 * The requests themselves are in src/providers/wiring/retry.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bodyForRetry, forgetLearned, learnedOmissions, MAX_LEARNED, newCorrectionRun, onLearnedNotice } from './selfCorrection';
import type { RejectedRequest } from './selfCorrection';

afterEach(() => forgetLearned());

const base = (over: Partial<RejectedRequest> = {}): RejectedRequest => ({
  providerId: 'z.ai', baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.3', protocol: 'openai-chat', status: 400,
  text: '{"error":{"message":"temperature is not supported for this model"}}',
  body: { model: 'glm-5.3', temperature: 0.7, max_tokens: 100 }, carriesTools: false, streaming: false, ...over,
});

describe('bodyForRetry', () => {
  it('removes exactly the parameter that was named and sent, and keeps everything else', () => {
    const retry = bodyForRetry(newCorrectionRun(), base())!;
    expect(retry.body).toEqual({ model: 'glm-5.3', max_tokens: 100 });
  });

  it('does not touch the body it was given', () => {
    const rejected = base();
    bodyForRetry(newCorrectionRun(), rejected);
    expect(rejected.body).toEqual({ model: 'glm-5.3', temperature: 0.7, max_tokens: 100 });
  });

  it('gives one retry per run: the second rejection of the same run has none', () => {
    const run = newCorrectionRun();
    expect(bodyForRetry(run, base())).not.toBeNull();
    expect(run.used).toBe(true);
    expect(bodyForRetry(run, base())).toBeNull();
  });

  it('has none for a status other than 400, and does not spend the run on it', () => {
    const run = newCorrectionRun();
    for (const status of [200, 401, 429, 500, 503]) expect(bodyForRetry(run, base({ status }))).toBeNull();
    expect(run.used).toBe(false);
  });

  it('has none when the answer names nothing, or names a parameter the body did not carry, and does not spend the run', () => {
    const run = newCorrectionRun();
    expect(bodyForRetry(run, base({ text: 'invalid request' }))).toBeNull();
    expect(bodyForRetry(run, base({ text: 'top_p is not supported for this model' }))).toBeNull();
    expect(bodyForRetry(run, base({ text: 'top_k is deprecated' }))).toBeNull();
    expect(run.used).toBe(false);
  });

  it('removes every named parameter that was sent and no other (temperature and top_p both sent, top_k not named)', () => {
    const retry = bodyForRetry(newCorrectionRun(), base({
      text: 'temperature and top_p are not supported for this model',
      body: { model: 'm', temperature: 1, top_p: 0.9, top_k: 5, max_tokens: 1 },
    }))!;
    expect(retry.body).toEqual({ model: 'm', top_k: 5, max_tokens: 1 });
  });

  it('applies only omit-param corrections: a max_tokens or streaming-with-tools complaint is not acted on in this step', () => {
    const run = newCorrectionRun();
    expect(bodyForRetry(run, base({ text: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.", body: { max_tokens: 1 } }))).toBeNull();
    expect(bodyForRetry(run, base({ text: 'tools cannot be used with streaming; stream is not supported with tools', carriesTools: true, streaming: true, body: { tools: [1], stream: true } }))).toBeNull();
    expect(run.used).toBe(false);
  });
});

describe('what is learned, and when', () => {
  it('nothing is remembered or announced until the retried request is accepted', () => {
    const said: string[] = [];
    const stop = onLearnedNotice((t) => said.push(t));
    try {
      const retry = bodyForRetry(newCorrectionRun(), base())!;
      expect(learnedOmissions('z.ai', base().baseUrl, 'glm-5.3').size).toBe(0);
      expect(said).toEqual([]);
      retry.confirm();
      expect([...learnedOmissions('z.ai', base().baseUrl, 'glm-5.3')]).toEqual(['temperature']);
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^learned: .*temperature.*supports\.temperature: false/);
    } finally {
      stop();
    }
  });

  it('is kept per provider, per origin and per canonical model id', () => {
    bodyForRetry(newCorrectionRun(), base())!.confirm();
    const url = base().baseUrl;
    expect(learnedOmissions('z.ai', url, 'glm-5.3').has('temperature')).toBe(true);
    expect(learnedOmissions('z.ai', url, 'GLM-5.3').has('temperature')).toBe(true); // canonical id
    expect(learnedOmissions('z.ai', `${url}/`, 'glm-5.3').has('temperature')).toBe(true); // same origin, trailing slash
    expect(learnedOmissions('z.ai-cn', url, 'glm-5.3').size).toBe(0); // another provider
    expect(learnedOmissions('z.ai', 'https://proxy.example.test/v1', 'glm-5.3').size).toBe(0); // another origin
    expect(learnedOmissions('z.ai', url, 'glm-5.3-flash').size).toBe(0); // another model
  });

  it('is bounded, and forgetLearned empties it', () => {
    for (let i = 0; i < MAX_LEARNED + 20; i++) bodyForRetry(newCorrectionRun(), base({ model: `m-${i}` }))!.confirm();
    expect(learnedOmissions('z.ai', base().baseUrl, 'm-0').size).toBe(0);
    expect(learnedOmissions('z.ai', base().baseUrl, `m-${MAX_LEARNED + 19}`).size).toBe(1);
    forgetLearned();
    expect(learnedOmissions('z.ai', base().baseUrl, `m-${MAX_LEARNED + 19}`).size).toBe(0);
  });

  it('a listener that throws does not break the request, and a stopped listener hears nothing', () => {
    const heard: string[] = [];
    const stopBad = onLearnedNotice(() => { throw new Error('boom'); });
    const stopGood = onLearnedNotice((t) => heard.push(t));
    expect(() => bodyForRetry(newCorrectionRun(), base())!.confirm()).not.toThrow();
    expect(heard).toHaveLength(1);
    stopBad();
    stopGood();
    bodyForRetry(newCorrectionRun(), base({ model: 'another' }))!.confirm();
    expect(heard).toHaveLength(1);
  });
});
