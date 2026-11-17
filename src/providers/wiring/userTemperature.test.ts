/**
 * Step 3.6b O8, the test with a USER'S temperature (not a corpus difference: the corpus records the 3.x default). Every case of corpus.json recorded
 * with the 3.x default 0.7 on chat(), an agent turn, a text-tool turn or the planner (both protocols, every variant: stream, a refused tools request, the
 * xAI Responses dialect, Ollama's own API, the OpenAI switch and proxy) is run again as a user who set 1.5. The recording says where 3.x sent its
 * temperature; the live request must carry:
 *   - 1.5 where the recorded request carried one (Chat Completions, the xAI Responses dialect, Ollama's `options`), the planner's 0.3 included;
 *   - 1 on the Anthropic protocol (`/v1/messages`: the protocol maximum, SCHEMA 14, owner decision Q5);
 *   - none where the recorded request carried none (`supports.temperature: false`: OpenAI's `*` family, Fable 5 / Opus 4.7+, the Responses `openai`
 *     dialect), except the planner's Anthropic branch, which 3.x never gave a temperature and 4.0 gives the user's (O6): it carries 1 exactly where the
 *     recorded plain chat() of the same provider and model on the Anthropic protocol carried one.
 * And a model a 400 taught (api/selfCorrection.ts) gets none on every place, Ollama's own API agent turn included (3.14.0 read the setting raw there).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../utils/ratelimit', () => ({ checkApiRateLimit: () => ({ allowed: true }) }));
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', () => ({ readOpenRouterPreferences: () => ({ order: ['fake-upstream'] }) }));
vi.mock('../../utils/tokenTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
  recordTokenUsage: () => {},
}));
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
}));
vi.mock('../../utils/tools', async (importOriginal) => {
  const { state } = await import('./corpusMocks');
  return {
    ...(await importOriginal<typeof import('../../utils/tools')>()),
    getOpenAITools: () => (state.toolsOn ? [{ type: 'function', function: { name: 'tool_a', description: 'd', parameters: { type: 'object' } } }] : []),
    getAnthropicTools: () => (state.toolsOn ? [{ name: 'tool_a', description: 'd', input_schema: { type: 'object' } }] : []),
    formatToolDefinitions: () => 'TOOLS',
  };
});
vi.mock('../../config/index', async (importOriginal) => {
  const { FAKE_KEY } = await import('./corpusMocks');
  return {
    ...(await importOriginal<typeof import('../../config/index')>()),
    getApiKey: (id?: string) => (id === 'ollama' ? '' : FAKE_KEY),
  };
});
vi.mock('node:http', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:http')>();
  const fake = { ...actual, request: fakeHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:https')>();
  const fake = { ...actual, request: fakeHttpRequest('https') };
  return { ...fake, default: fake };
});

import { keyOf, runCase, setupHarness, specOf } from './corpus';
import type { CaseSpec, Shape } from './corpus';
import { forgetLearned } from '../../api/selfCorrection';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = JSON.parse(readFileSync(join(here, 'corpus.json'), 'utf8')) as { shapes: Shape[]; cases: Record<string, number> };

const USER = 1.5;
const PATHS = ['chat-openai', 'chat-anthropic', 'agent-openai', 'agent-anthropic', 'fallback-openai', 'fallback-anthropic', 'planner-openai', 'planner-anthropic'];

type Body = Record<string, unknown>;
const bodyOf = (shape: Shape, i: number): Body => ((shape.r ?? [])[i]?.body ?? {}) as Body;
/** The temperature a request carried: `body.temperature`, or `options.temperature` on Ollama's own API; undefined for none. */
function temperatureOf(shape: Shape, i: number): unknown {
  const body = bodyOf(shape, i);
  if ('temperature' in body) return body.temperature;
  const options = body.options as Body | undefined;
  return options !== undefined && 'temperature' in options ? options.temperature : undefined;
}

let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });
afterEach(() => { forgetLearned(); });

describe('a user who set 1.5, on every recorded case of the 3.x default (step 3.6b O8)', () => {
  const keys = Object.keys(corpus.cases).filter((k) => { const s = specOf(k); return s.temperature === 0.7 && PATHS.includes(s.path); });

  it('carries 1.5 where 3.x carried a temperature, 1 on the Anthropic protocol, none where 3.x carried none; the planner as O6 says', async () => {
    const wrong: string[] = [];
    const counts: Record<string, number> = {};
    const count = (what: string) => { counts[what] = (counts[what] ?? 0) + 1; };
    let misaligned = 0;
    for (const key of keys) {
      const spec = specOf(key);
      const recorded = corpus.shapes[corpus.cases[key]];
      const live = await runCase({ ...spec, temperature: USER });
      forgetLearned();
      const before = recorded.r ?? [];
      const after = live.r ?? [];
      if (before.length !== after.length || before.some((r, i) => r.url !== after[i].url)) {
        // the request sequence itself changed (SCHEMA 21 #5: Astra/6.1 Sol on Chat Completions go straight to the text-tool request); compared as a list below
        misaligned += 1;
        const expectedSet = after.map((r) => (r.url.endsWith('/v1/messages') ? 1 : USER));
        const got = after.map((_r, i) => temperatureOf(live, i));
        const anyRecorded = before.some((_r, i) => temperatureOf(recorded, i) !== undefined);
        if (anyRecorded ? got.some((t, i) => t !== expectedSet[i]) : got.some((t) => t !== undefined)) wrong.push(`${key} (sequence changed) ${JSON.stringify(got)}`);
        continue;
      }
      for (let i = 0; i < after.length; i++) {
        const was = temperatureOf(recorded, i);
        const now = temperatureOf(live, i);
        const url = after[i].url;
        let expected: unknown;
        if (spec.path === 'planner-anthropic') {
          const chat = corpus.cases[keyOf({ ...spec, path: 'chat-anthropic', tier: 'auto', tools: 0, variant: '' } as CaseSpec)];
          const chatTook = chat !== undefined && temperatureOf(corpus.shapes[chat], 0) !== undefined;
          expected = chatTook ? 1 : undefined;
          count(chatTook ? 'planner-anthropic: 1 (new, O6)' : 'planner-anthropic: none');
        } else if (was === undefined) {
          expected = undefined;
          count('none where 3.x sent none');
        } else {
          expected = url.endsWith('/v1/messages') ? 1 : USER;
          count(url.endsWith('/v1/messages') ? '1 on the Anthropic protocol' : url.endsWith('/responses') ? '1.5 on Responses (xAI)' : url.endsWith('/api/chat') ? '1.5 on Ollama options' : spec.path === 'planner-openai' ? '1.5 where the planner sent 0.3' : '1.5 on Chat Completions');
        }
        if (now !== expected) wrong.push(`${key} r[${i}] ${url}: 3.x ${String(was)}, expected ${String(expected)}, got ${String(now)}`);
      }
    }
    // USER_TEMPERATURE_REPORT=<path> writes the counts (the numbers of the step report)
    if (process.env.USER_TEMPERATURE_REPORT) writeFileSync(process.env.USER_TEMPERATURE_REPORT, JSON.stringify({ cases: keys.length, misaligned, wrong: wrong.length, counts }, null, 1));
    expect(wrong.slice(0, 12), `${wrong.length} requests`).toEqual([]);
    // every kind of place was reached
    for (const what of ['1.5 on Chat Completions', '1 on the Anthropic protocol', '1.5 on Responses (xAI)', '1.5 on Ollama options', '1.5 where the planner sent 0.3', 'none where 3.x sent none', 'planner-anthropic: 1 (new, O6)', 'planner-anthropic: none']) {
      expect(counts[what] ?? 0, what).toBeGreaterThan(0);
    }
    expect(misaligned).toBeLessThan(100);
    expect(keys.length).toBeGreaterThan(5000);
  }, 120_000);
});

describe('a model a 400 taught gets no temperature on any place (step 3.6b O2)', () => {
  const run = (spec: Partial<CaseSpec> & Pick<CaseSpec, 'path' | 'provider' | 'model'>): Promise<Shape> =>
    runCase({ tier: 'auto', tools: spec.path.startsWith('agent') ? 1 : 0, maxTokens: 32768, temperature: USER, variant: '', ...spec });
  /** Teaches (provider, origin, model) through the real path: a 400 naming the temperature, one corrected retry that is accepted. */
  async function teach(path: 'chat-openai' | 'chat-anthropic' | 'agent-openai', provider: string, model: string): Promise<void> {
    const shape = await run({ path, provider, model, variant: 'retry:temp' });
    expect(shape.r, `${provider} taught`).toHaveLength(2);
    expect(temperatureOf(shape, 0), `${provider} first request`).toBe(path === 'chat-anthropic' ? 1 : USER);
  }

  it('Chat Completions: chat(), the agent turn, the text-tool turn and the planner of the same provider and model', async () => {
    await teach('chat-openai', 'z.ai', 'glm-5.3');
    for (const path of ['chat-openai', 'agent-openai', 'fallback-openai', 'planner-openai'] as const) {
      const shape = await run({ path, provider: 'z.ai', model: 'glm-5.3' });
      expect(shape.r!.length, path).toBeGreaterThan(0);
      for (let i = 0; i < shape.r!.length; i++) expect(temperatureOf(shape, i), `${path} r[${i}]`).toBeUndefined();
    }
    // another model, another provider: the user's value
    expect(temperatureOf(await run({ path: 'agent-openai', provider: 'z.ai', model: 'glm-5.3-flash' }), 0)).toBe(USER);
    expect(temperatureOf(await run({ path: 'agent-openai', provider: 'deepseek', model: 'glm-5.3' }), 0)).toBe(USER);
  });

  it('the Anthropic protocol: chat(), the agent turn, the text-tool turn and the planner', async () => {
    await teach('chat-anthropic', 'deepseek', 'deepseek-v4');
    for (const path of ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic', 'planner-anthropic'] as const) {
      const shape = await run({ path, provider: 'deepseek', model: 'deepseek-v4' });
      expect(shape.r!.length, path).toBeGreaterThan(0);
      for (let i = 0; i < shape.r!.length; i++) expect(temperatureOf(shape, i), `${path} r[${i}]`).toBeUndefined();
    }
    expect(temperatureOf(await run({ path: 'agent-anthropic', provider: 'minimax', model: 'deepseek-v4' }), 0)).toBe(1);
  });

  it('Ollama\'s own API: chat() and the agent turn (the agent turn read the setting raw in 3.14.0)', async () => {
    const before = await run({ path: 'agent-openai', provider: 'ollama', model: 'llama3.2', variant: 'native' });
    expect(temperatureOf(before, before.r!.findIndex((r) => r.url.endsWith('/api/chat')))).toBe(USER);
    await teach('agent-openai', 'ollama', 'llama3.2'); // through the agent turn: chat() on Ollama goes through node:http, which has no retry (api/selfCorrection.ts)
    for (const path of ['chat-openai', 'agent-openai'] as const) {
      const shape = await run({ path, provider: 'ollama', model: 'llama3.2', variant: 'native' });
      const at = shape.r!.findIndex((r) => r.url.endsWith('/api/chat'));
      expect(at, path).toBeGreaterThanOrEqual(0);
      expect(temperatureOf(shape, at), path).toBeUndefined();
    }
  });

  it('the Responses API in the xAI dialect', async () => {
    const before = await run({ path: 'agent-openai', provider: 'grok', model: 'grok-4.6', variant: 'xai-forced' });
    expect(before.r![0].url).toMatch(/\/responses$/);
    expect(temperatureOf(before, 0)).toBe(USER);
    await teach('chat-openai', 'grok', 'grok-4.6');
    const after = await run({ path: 'agent-openai', provider: 'grok', model: 'grok-4.6', variant: 'xai-forced' });
    expect(after.r![0].url).toMatch(/\/responses$/);
    expect(temperatureOf(after, 0)).toBeUndefined();
  });
});
