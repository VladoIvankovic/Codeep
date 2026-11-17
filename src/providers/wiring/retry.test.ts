/**
 * One retry after a 400 that names a sampling parameter (step 3.3a, A4; SCHEMA 14.1), through the real chat() and
 * agentChat() against the scripted fake network of the corpus (corpusMocks.ts, RETRY_SCRIPTS in corpus.ts).
 *
 * What is pinned: the second request is the first one WITHOUT exactly the named parameter and nothing else; at most
 * two requests per call (a second 400 is an error, never a third request, not even the text-tool fallback); a
 * parameter the request did not carry means no retry; the user is told once; nothing is written to the disk; the next
 * request to the same (provider, origin, model) omits the parameter from the start.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';

vi.mock('../../utils/ratelimit', () => ({ checkApiRateLimit: () => ({ allowed: true }) }));
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', () => ({ readOpenRouterPreferences: () => null }));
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
  return { ...(await importOriginal<typeof import('../../config/index')>()), getApiKey: () => FAKE_KEY };
});
// Ollama requests go through node:http (chat) and its native client; nothing may reach a real socket, not even loopback.
vi.mock('node:http', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const fake = { ...(await importOriginal<typeof import('node:http')>()), request: fakeHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const fake = { ...(await importOriginal<typeof import('node:https')>()), request: fakeHttpRequest('https') };
  return { ...fake, default: fake };
});

import { runCase, setupHarness, DEFAULT_MAX_TOKENS } from './corpus';
import type { CaseSpec, Shape } from './corpus';
import { forgetLearned, onLearnedNotice } from '../../api/selfCorrection';
import { learnedNotice } from '../index';
import { providerFor, resetProviderSource, setProviderSource } from '../../config/providerRegistry';

let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });

const notices: string[] = [];
const stop = onLearnedNotice((text) => notices.push(text));
afterAll(() => stop());
afterEach(() => { forgetLearned(); notices.length = 0; });

const TEMP_NOTICE = learnedNotice({ kind: 'omit-param', param: 'temperature' });

type Path = 'chat-openai' | 'chat-anthropic' | 'agent-openai' | 'agent-anthropic';
const WIRES: Array<[Path, string, string]> = [
  ['chat-openai', 'z.ai', 'glm-5.3'],
  ['chat-anthropic', 'anthropic', 'claude-sonnet-4-6'],
  ['agent-openai', 'z.ai', 'glm-5.3'],
  ['agent-anthropic', 'anthropic', 'claude-sonnet-4-6'],
];

/**
 * The temperature these cases run with: one the USER set (step 3.6b). Until 3.6b they ran with the 3.x default 0.7, which every request carried; since 3.6b the
 * default is not sent (runCase applies the 4.0 migration to a case's 3.x setting), so a request that is to carry a temperature needs one the user chose. 0.9
 * is below the maximum of both protocols (Anthropic 1.0), so the first request carries it as it is.
 */
const USER_TEMPERATURE = 0.9;

function run(path: Path, provider: string, model: string, variant: string, temperature = USER_TEMPERATURE): Promise<Shape> {
  const spec: CaseSpec = { path, provider, model, tier: 'auto', tools: path.startsWith('agent') ? 1 : 0, maxTokens: DEFAULT_MAX_TOKENS, temperature, variant };
  return runCase(spec);
}
const bodyOf = (shape: Shape, i: number): Record<string, unknown> => (shape.r![i].body as Record<string, unknown>);
const withoutTemperature = (body: Record<string, unknown>): Record<string, unknown> => {
  const copy = { ...body };
  delete copy.temperature;
  return copy;
};

describe.each(WIRES)('%s: a 400 that names the temperature', (path, provider, model) => {
  it('is answered by ONE more request that is the first one without the temperature and nothing else', async () => {
    const shape = await run(path, provider, model, 'retry:temp');
    expect(shape.r).toHaveLength(2);
    expect(bodyOf(shape, 0).temperature).toBe(USER_TEMPERATURE);
    expect(bodyOf(shape, 1)).not.toHaveProperty('temperature');
    expect(bodyOf(shape, 1)).toEqual(withoutTemperature(bodyOf(shape, 0)));
    expect(shape.r![1].url).toBe(shape.r![0].url);
    expect(shape.r![1].headers).toEqual(shape.r![0].headers);
    expect(shape.x).toBe('ok');
    expect(notices).toEqual([TEMP_NOTICE]);
    // the notice names what to put in the file, and is built from the kind of correction, not from the error text
    expect(TEMP_NOTICE).toContain('supports.temperature: false');
    expect(TEMP_NOTICE).not.toContain('not supported for this model');
  });

  it('is never answered by a third request: a second 400 is the error (with the words "tools" in it as well)', async () => {
    for (const variant of ['retry:temp-twice', 'retry:temp-tools']) {
      forgetLearned();
      notices.length = 0;
      const shape = await run(path, provider, model, variant);
      expect(shape.r, variant).toHaveLength(2);
      expect(shape.x, variant).toMatch(/^throw: .*400|not supported/);
      // a retry that did not cure it has taught nothing: no notice, nothing remembered
      expect(notices, variant).toEqual([]);
      const next = await run(path, provider, model, '');
      expect(bodyOf(next, 0).temperature, variant).toBe(USER_TEMPERATURE);
    }
  });

  it('does nothing when the answer names a parameter the request did not carry (top_p)', async () => {
    const shape = await run(path, provider, model, 'retry:topp');
    expect(notices).toEqual([]);
    if (path.startsWith('chat')) {
      expect(shape.r).toHaveLength(1);
      expect(shape.x).toMatch(/^throw: /);
    } else {
      // an agent turn keeps what it always did on a 400: the text-tool fallback (a second request, without tools)
      expect(shape.r).toHaveLength(2);
      expect(bodyOf(shape, 1)).not.toHaveProperty('tools');
    }
  });

  it('removes only the parameter that was both named and sent (the answer names temperature and top_p)', async () => {
    const shape = await run(path, provider, model, 'retry:temp-and-topp');
    expect(shape.r).toHaveLength(2);
    expect(bodyOf(shape, 1)).toEqual(withoutTemperature(bodyOf(shape, 0)));
    expect(notices).toEqual([TEMP_NOTICE]);
  });

  it('remembers it in this process: the next request omits the temperature from the start and says nothing again', async () => {
    await run(path, provider, model, 'retry:temp');
    notices.length = 0;
    const next = await run(path, provider, model, '');
    expect(next.r).toHaveLength(1);
    expect(bodyOf(next, 0)).not.toHaveProperty('temperature');
    expect(notices).toEqual([]);
  });

  it('remembers it for this model only, on this provider only', async () => {
    await run(path, provider, model, 'retry:temp');
    const other = await run(path, provider, path.endsWith('anthropic') ? 'claude-sonnet-4-5' : 'glm-5.3-flash', '');
    expect(bodyOf(other, 0).temperature).toBe(USER_TEMPERATURE);
    const wire = path.endsWith('anthropic') ? 'anthropic' : 'z.ai';
    const otherProvider = path.endsWith('anthropic') ? 'z.ai' : 'deepseek';
    void wire;
    const elsewhere = await run(path.endsWith('anthropic') ? 'chat-anthropic' : 'chat-openai', otherProvider, path.endsWith('anthropic') ? 'claude-sonnet-4-6' : 'glm-5.3', '');
    expect(bodyOf(elsewhere, 0).temperature).toBe(USER_TEMPERATURE);
  });
});

describe('an agent turn after a rejected request', () => {
  it('retries only a 400: the same words behind a 500 are an error as before, one request', async () => {
    for (const [path, provider, model] of WIRES.filter(([p]) => p.startsWith('agent'))) {
      forgetLearned();
      const shape = await run(path, provider, model, 'retry:temp-500');
      expect(shape.r, path).toHaveLength(1);
      expect(shape.x, path).toMatch(/^throw: .*500/);
      expect(notices, path).toEqual([]);
    }
  });

  it('keeps the tools in the retried request (it is not the text-tool fallback)', async () => {
    for (const [path, provider, model] of WIRES.filter(([p]) => p.startsWith('agent'))) {
      forgetLearned();
      const shape = await run(path, provider, model, 'retry:temp');
      expect(bodyOf(shape, 1).tools, path).toEqual(bodyOf(shape, 0).tools);
      expect(Array.isArray(bodyOf(shape, 1).tools) && (bodyOf(shape, 1).tools as unknown[]).length, path).toBeGreaterThan(0);
    }
  });

  it('still falls back to text tools on a 400 that names nothing we can fix', async () => {
    const shape = await run('agent-openai', 'z.ai', 'glm-5.3', 'retry:other');
    expect(shape.r).toHaveLength(2);
    expect(bodyOf(shape, 0)).toHaveProperty('tools');
    expect(bodyOf(shape, 1)).not.toHaveProperty('tools');
    expect(notices).toEqual([]);
  });

  it('does not retry a request that carried no temperature at all (OpenAI takes none): its 400 goes the old way', async () => {
    const shape = await run('agent-openai', 'openai', 'gpt-5.5', 'retry:temp');
    expect(bodyOf(shape, 0)).not.toHaveProperty('temperature');
    expect(shape.r).toHaveLength(2);
    expect(bodyOf(shape, 1)).not.toHaveProperty('tools'); // the fallback, as before
    expect(notices).toEqual([]);
  });
});

describe('one correction per chat() call, however many attempts withRetry makes', () => {
  // 400 (temperature) -> the corrected retry gets a 503 -> withRetry runs a second attempt (after its backoff) -> that attempt is
  // rejected for the temperature again. The call's one correction is spent: it is the error, 3 requests in all, never a 4th.
  it('a 400 after a 5xx attempt is the error, not another correction', async () => {
    const shape = await run('chat-openai', 'z.ai', 'glm-5.3', 'retry:temp-503-temp');
    expect(shape.r).toHaveLength(3);
    expect(shape.x).toMatch(/^throw: .*400/);
    expect(notices).toEqual([]);
  }, 20_000);
});

describe('nothing is written for it', () => {
  it('leaves no providers.json and no new file under the home directory', async () => {
    const before = existsSync(homedir()) ? readdirSync(homedir()).sort() : [];
    await run('chat-openai', 'z.ai', 'glm-5.3', 'retry:temp');
    await run('agent-anthropic', 'anthropic', 'claude-sonnet-4-6', 'retry:temp');
    const after = existsSync(homedir()) ? readdirSync(homedir()).sort() : [];
    expect(after).toEqual(before);
    const source = readFileSync(new URL('../../api/selfCorrection.ts', import.meta.url), 'utf8');
    expect(/from 'node:fs'|from 'fs'|writeFile|appendFile|require\('fs'\)/.test(source)).toBe(false);
  });
});

describe("Ollama's own API (the opt-in transport) honours the entry's sampling rule too", () => {
  afterEach(() => resetProviderSource());

  it('leaves the temperature out for a model whose entry says false, in chat() and in an agent turn, and sends it for the others', async () => {
    const ollama = providerFor('ollama')!;
    setProviderSource({
      get: (id) => (id === 'ollama' ? { ...ollama, families: [{ match: 'no-sampling*', supports: { temperature: false } }] } : null),
    });
    const chatBody = (shape: Shape): Record<string, unknown> => {
      const request = shape.r!.find((r) => r.url.endsWith('/api/chat'));
      expect(request, 'a request to /api/chat').toBeDefined();
      return (request!.body as Record<string, unknown>);
    };
    for (const path of ['chat-openai', 'agent-openai'] as const) {
      const rejects = await run(path, 'ollama', 'no-sampling-1', 'native', 0.9);
      expect((chatBody(rejects).options as Record<string, unknown> | undefined) ?? {}, path).not.toHaveProperty('temperature');
      const accepts = await run(path, 'ollama', 'llama3.2', 'native', 0.9);
      expect((chatBody(accepts).options as Record<string, unknown>).temperature, path).toBe(0.9);
    }
  });
});

describe('sampling on the Responses API (xAI dialect keeps the temperature, unless the model rejects it)', () => {
  afterEach(() => resetProviderSource());

  it('sends the configured temperature for a model that accepts it, and none for one whose entry says false', async () => {
    const grok = providerFor('grok')!;
    setProviderSource({
      get: (id) => (id === 'grok'
        ? { ...grok, families: [...grok.families, { match: 'grok-no-sampling*', supports: { temperature: false } }] }
        : null),
    });
    const accepts = await run('agent-openai', 'grok', 'grok-4.6', 'xai-forced', 0.9);
    expect(accepts.r![0].url).toMatch(/\/responses$/);
    expect(bodyOf(accepts, 0).temperature).toBe(0.9);
    const rejects = await run('agent-openai', 'grok', 'grok-no-sampling-1', 'xai-forced', 0.9);
    expect(rejects.r![0].url).toMatch(/\/responses$/);
    expect(bodyOf(rejects, 0)).not.toHaveProperty('temperature');
  });
});
