import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const plannerMocks = vi.hoisted(() => ({
  configGet: vi.fn(),
  getApiKey: vi.fn(),
  resolveBaseUrl: vi.fn(),
}));

vi.mock('../config/index', async () => {
  const { validTemperature } = await import('../config/temperature');
  return {
  config: { get: plannerMocks.configGet },
  // step 3.6b: the one reader of the temperature, the real rule (config/temperature.ts) over this mock's own config.get
  userTemperature: () => validTemperature(plannerMocks.configGet('temperature')),
  getApiKey: plannerMocks.getApiKey,
  resolveBaseUrl: plannerMocks.resolveBaseUrl,
  };
});
import { BUILT_IN_SOURCE, outputLimitFor, resetProviderSource, resolveFor, setProviderSource } from '../config/providerRegistry';
import { bodyForRetry, forgetLearned, newCorrectionRun } from '../api/selfCorrection';
import { activeRunCount, applyWhenIdle, resetRunTracker } from '../config/runTracker';
import {
  canStartTask,
  getNextTask,
  formatTaskPlan,
  planTasks,
  type SubTask,
  type TaskPlan,
} from './taskPlanner';

const originalFetch = global.fetch;

beforeEach(() => {
  plannerMocks.configGet.mockReset();
  plannerMocks.getApiKey.mockReset();
  plannerMocks.resolveBaseUrl.mockReset();
});

afterEach(() => {
  global.fetch = originalFetch;
});

function task(overrides: Partial<SubTask> = {}): SubTask {
  return { id: 1, description: 'do something', status: 'pending', ...overrides };
}

describe('canStartTask', () => {
  it('returns true for a task with no dependencies', () => {
    expect(canStartTask(task(), [])).toBe(true);
  });

  it('returns true when all dependencies are completed', () => {
    const t = task({ id: 3, dependencies: [1, 2] });
    const all = [
      task({ id: 1, status: 'completed' }),
      task({ id: 2, status: 'completed' }),
      t,
    ];
    expect(canStartTask(t, all)).toBe(true);
  });

  it('returns false when a dependency is still pending', () => {
    const t = task({ id: 2, dependencies: [1] });
    const all = [task({ id: 1, status: 'pending' }), t];
    expect(canStartTask(t, all)).toBe(false);
  });

  it('returns false when a dependency is in progress', () => {
    const t = task({ id: 2, dependencies: [1] });
    const all = [task({ id: 1, status: 'in_progress' }), t];
    expect(canStartTask(t, all)).toBe(false);
  });

  it('returns false when a dependency failed', () => {
    const t = task({ id: 2, dependencies: [1] });
    const all = [task({ id: 1, status: 'failed' }), t];
    expect(canStartTask(t, all)).toBe(false);
  });

  it('returns false when a dependency id is missing from the list', () => {
    const t = task({ id: 2, dependencies: [99] });
    expect(canStartTask(t, [t])).toBe(false);
  });

  it('returns false when only some dependencies are complete', () => {
    const t = task({ id: 3, dependencies: [1, 2] });
    const all = [
      task({ id: 1, status: 'completed' }),
      task({ id: 2, status: 'pending' }),
      t,
    ];
    expect(canStartTask(t, all)).toBe(false);
  });
});

describe('getNextTask', () => {
  it('returns null for an empty list', () => {
    expect(getNextTask([])).toBeNull();
  });

  it('returns null when no tasks are pending', () => {
    const all = [task({ id: 1, status: 'completed' })];
    expect(getNextTask(all)).toBeNull();
  });

  it('returns the first pending task with no dependencies', () => {
    const a = task({ id: 1, status: 'pending' });
    const b = task({ id: 2, status: 'pending' });
    expect(getNextTask([a, b])).toBe(a);
  });

  it('skips a pending task whose dependencies are not done', () => {
    const a = task({ id: 1, status: 'pending' });
    const b = task({ id: 2, status: 'pending', dependencies: [1] });
    // b can't start, but a can — expect a.
    expect(getNextTask([b, a])).toBe(a);
  });

  it('returns null when the only pending task is blocked', () => {
    const a = task({ id: 1, status: 'in_progress' });
    const b = task({ id: 2, status: 'pending', dependencies: [1] });
    expect(getNextTask([a, b])).toBeNull();
  });

  it('skips in-progress tasks', () => {
    const a = task({ id: 1, status: 'in_progress' });
    const b = task({ id: 2, status: 'pending' });
    expect(getNextTask([a, b])).toBe(b);
  });

  it('respects dependency chains across multiple levels', () => {
    const a = task({ id: 1, status: 'completed' });
    const b = task({ id: 2, status: 'completed' });
    const c = task({ id: 3, status: 'pending', dependencies: [1, 2] });
    const d = task({ id: 4, status: 'pending', dependencies: [3] });
    // c can start (deps done), d can't (c not done).
    expect(getNextTask([a, b, c, d])).toBe(c);
  });
});

describe('formatTaskPlan', () => {
  const plan: TaskPlan = {
    originalPrompt: 'build it',
    tasks: [
      task({ id: 1, description: 'first', status: 'completed' }),
      task({ id: 2, description: 'second', status: 'in_progress' }),
      task({ id: 3, description: 'third', status: 'pending', dependencies: [1, 2] }),
      task({ id: 4, description: 'fourth', status: 'failed' }),
    ],
    estimatedIterations: 12,
  };

  it('renders a header and the iteration estimate', () => {
    const out = formatTaskPlan(plan);
    expect(out).toContain('Task Plan:');
    expect(out).toContain('Estimated iterations: ~12');
  });

  it('renders a status icon per task', () => {
    const out = formatTaskPlan(plan);
    expect(out).toContain('✓ 1. first');
    expect(out).toContain('⏳ 2. second');
    expect(out).toContain('⏸ 3. third');
    expect(out).toContain('✗ 4. fourth');
  });

  it('lists dependencies in parentheses when present', () => {
    const out = formatTaskPlan(plan);
    expect(out).toContain('(after: 1, 2)');
  });

  it('omits the dependency suffix for tasks without deps', () => {
    const out = formatTaskPlan(plan);
    expect(out).not.toMatch(/first\(after/);
  });

  it('handles an empty task list', () => {
    const out = formatTaskPlan({
      originalPrompt: '',
      tasks: [],
      estimatedIterations: 0,
    });
    expect(out).toContain('Task Plan:');
    expect(out).toContain('Estimated iterations: ~0');
  });
});

describe('planTasks runtime', () => {
  it('uses the custom-bot provider, model, protocol, and matching API key for planning', async () => {
    plannerMocks.getApiKey.mockReturnValue('bot-provider-key');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://bot-provider.invalid/v1');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({
          tasks: [{ id: 1, description: 'Use the selected model', dependencies: [] }],
        }) } }],
      }),
    } as Response);

    const plan = await planTasks('Build the requested feature', {
      name: 'Codeep',
      type: 'typescript',
      structure: 'src/',
    }, {
      providerId: 'z.ai',
      model: 'glm-5.3',
      protocol: 'openai',
    });

    // the key of the provider the bot names, at the ORIGIN of the address the request goes to, once (step 3.4)
    expect(plannerMocks.getApiKey.mock.calls).toEqual([['z.ai', 'https://bot-provider.invalid']]);
    expect(plannerMocks.resolveBaseUrl).toHaveBeenCalledWith('z.ai', 'openai');
    // the bot's provider, model and protocol, never the configuration's; the one setting read is the user's temperature (step 3.6b O6, as chat() and the agent turn)
    expect(plannerMocks.configGet.mock.calls).toEqual([['temperature']]);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://bot-provider.invalid/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer bot-provider-key');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'glm-5.3' });
    expect(plan.tasks[0].description).toBe('Use the selected model');
  });

  it('uses the Anthropic endpoint and auth contract for an Anthropic custom bot', async () => {
    plannerMocks.getApiKey.mockReturnValue('anthropic-bot-key');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://api.anthropic.invalid');
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [{ type: 'text', text: JSON.stringify({
          tasks: [{ id: 1, description: 'Plan with Claude', dependencies: [] }],
        }) }],
      }),
    } as Response);

    const plan = await planTasks('Implement this complex feature', {
      name: 'Codeep',
      type: 'typescript',
      structure: 'src/',
    }, {
      providerId: 'anthropic',
      model: 'claude-sonnet-4-6',
      protocol: 'anthropic',
    });

    expect(plannerMocks.getApiKey.mock.calls).toEqual([['anthropic', 'https://api.anthropic.invalid']]);
    const [url, init] = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('https://api.anthropic.invalid/v1/messages');
    expect(init.headers['x-api-key']).toBe('anthropic-bot-key');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'claude-sonnet-4-6' });
    expect(plan.tasks[0].description).toBe('Plan with Claude');
  });
});

describe('planTasks request budget and sampling', () => {
  function answer(protocol: 'openai' | 'anthropic') {
    const tasks = JSON.stringify({ tasks: [{ id: 1, description: 'step', dependencies: [] }] });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => (protocol === 'anthropic'
        ? { content: [{ type: 'text', text: tasks }] }
        : { choices: [{ message: { content: tasks } }] }),
    } as Response);
  }
  const body = () => JSON.parse(String((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body));
  const project = { name: 'Codeep', type: 'typescript', structure: 'src/' };

  beforeEach(() => {
    plannerMocks.getApiKey.mockReturnValue('key');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://planner.invalid');
  });

  // Opus 5.5 thinks on every request inside the same max_tokens; 2048 could go
  // on the thinking alone and leave no JSON.
  it('gives Opus 5.5 room to think before the plan, and nobody else more than 2048', async () => {
    answer('anthropic');
    await planTasks('Build the feature', project, { providerId: 'anthropic', model: 'claude-opus-5-5', protocol: 'anthropic' });
    expect(body().max_tokens).toBe(32_768);

    answer('anthropic');
    await planTasks('Build the feature', project, { providerId: 'anthropic', model: 'claude-sonnet-5', protocol: 'anthropic' });
    expect(body().max_tokens).toBe(2048);
  });

  // Sonnet 5.5 thinks by default at effort high, inside the same max_tokens.
  it('gives Sonnet 5.5 the same room, directly and on OpenRouter, without a temperature', async () => {
    answer('anthropic');
    await planTasks('Build the feature', project, { providerId: 'anthropic', model: 'claude-sonnet-5-5', protocol: 'anthropic' });
    expect(body().max_tokens).toBe(32_768);
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'anthropic/claude-sonnet-5.5', protocol: 'openai' });
    expect(body().max_tokens).toBe(32_768);
    expect(body()).not.toHaveProperty('temperature');
  });

  // Gemini 4 Argon's thinking counts inside max_output_tokens ("a hard limit"),
  // and Google says to raise a limit under 32,768 for it — the planner's 2048 is
  // exactly that case. It also ignores sampling parameters, so none is sent.
  it('gives Gemini 4 Argon the same room, directly and on OpenRouter, without a temperature', async () => {
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'google', model: 'gemini-4-argon', protocol: 'openai' });
    expect(body().max_tokens).toBe(32_768);
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'google/gemini-4-argon', protocol: 'openai' });
    expect(body().max_tokens).toBe(32_768);
    expect(body()).not.toHaveProperty('temperature');

    // The other Gemini keep the planner's 2048, and 3.6 Flash takes a temperature: the user's (step 3.6b O6; 3.14.0 sent its own 0.3), none by default.
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'google', model: 'gemini-3.6-flash', protocol: 'openai' });
    expect(body().max_tokens).toBe(2048);
    expect(body()).not.toHaveProperty('temperature');
    plannerMocks.configGet.mockImplementation((key: string) => (key === 'temperature' ? 1.5 : undefined));
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'google', model: 'gemini-3.6-flash', protocol: 'openai' });
    expect(body().temperature).toBe(1.5);
  });

  // The plan used to be read from content[0], which is the thinking block on a
  // model that thinks first — so a real plan parsed as "" and fell back.
  it('reads the plan after a leading thinking block', async () => {
    const plan = JSON.stringify({ tasks: [
      { id: 1, description: 'first step', dependencies: [] },
      { id: 2, description: 'second step', dependencies: [1] },
    ] });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'text', text: plan },
        ],
        stop_reason: 'end_turn',
      }),
    } as Response);

    const result = await planTasks('Build the feature', project, { providerId: 'anthropic', model: 'claude-sonnet-5-5', protocol: 'anthropic' });
    expect(result.tasks.map(t => t.description)).toEqual(['first step', 'second step']);
  });

  // The temperature used to be gated on the provider alone, so OpenRouter sent
  // 0.3 to models that reject any non-default value. Since step 3.6b the value is the user's (here 1.5), never the planner's own.
  it('sends no temperature to a model that rejects it, on any provider', async () => {
    plannerMocks.configGet.mockImplementation((key: string) => (key === 'temperature' ? 1.5 : undefined));
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'anthropic/claude-opus-5.5', protocol: 'openai' });
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'openai/gpt-6-sol', protocol: 'openai' });
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' });
    expect(body().temperature).toBe(1.5);
  });
});

// SCHEMA 21 #7: the output cap applies to the planner too (3.14.0 never capped it). No real cap is below the planner's
// 2048, so the cases below inject providers: the only way to see it.
describe('planTasks output caps (SCHEMA 21 #7 and #2)', () => {
  const project = { name: 'Codeep', type: 'typescript', structure: 'src/' };
  const body = () => JSON.parse(String((global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][1].body));
  const answer = () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content: '{"tasks":[]}' } }] }) } as Response);
  };

  beforeEach(() => {
    plannerMocks.getApiKey.mockReturnValue('key');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://planner.invalid');
  });
  afterEach(() => resetProviderSource());

  function inject(quirks: Record<string, unknown>, models: unknown[] = []): void {
    const base = BUILT_IN_SOURCE.get('deepseek')!; // not providerFor: a second inject() in one test replaces the source, and the planner now reads the entry of the injected provider
    setProviderSource({
      get: (id) => (id === 'capped'
        ? { ...base, id: 'capped', quirks, models: { list: models as never, endpoint: null }, families: [] }
        : null),
    });
  }

  it('caps the plan at the provider cap when it is below 2048', async () => {
    inject({ maxOutputTokens: 1000 });
    answer();
    await planTasks('Build', project, { providerId: 'capped', model: 'any', protocol: 'openai' });
    expect(body().max_tokens).toBe(1000);
  });

  it('caps the plan at the model cap when it is below 2048', async () => {
    inject({}, [{ id: 'small', maxOutputTokens: 1500 }]);
    answer();
    await planTasks('Build', project, { providerId: 'capped', model: 'small', protocol: 'openai' });
    expect(body().max_tokens).toBe(1500);
  });

  it('takes the smaller of the two caps, and leaves 2048 alone when there is none', async () => {
    inject({ maxOutputTokens: 1800 }, [{ id: 'small', maxOutputTokens: 1500 }]);
    answer();
    await planTasks('Build', project, { providerId: 'capped', model: 'small', protocol: 'openai' });
    expect(body().max_tokens).toBe(1500);
    inject({});
    answer();
    await planTasks('Build', project, { providerId: 'capped', model: 'small', protocol: 'openai' });
    expect(body().max_tokens).toBe(2048);
  });
});

// Step 3.3e: the planner's headers are the snapshot's, and a key is asked for only where the entry asks for one
describe('planTasks signs its request from the snapshot of the entry (step 3.3e)', () => {
  const project = { name: 'Codeep', type: 'typescript', structure: 'src/' };
  let sent: Array<{ url: string; headers: Record<string, string> }>;
  const answer = (content = '{"tasks":[{"id":1,"description":"a","dependencies":[]}]}') => {
    sent = [];
    global.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      sent.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
      return { ok: true, json: async () => ({ choices: [{ message: { content } }], content: [{ type: 'text', text: content }] }) } as Response;
    }) as typeof fetch;
  };
  beforeEach(() => { plannerMocks.resolveBaseUrl.mockReturnValue('https://planner.invalid'); });

  it('sends Authorization: Bearer for an entry that says bearer, x-api-key and the version for an Anthropic one, and Z.AI\'s Anthropic entry is a bearer (SCHEMA 21 #4)', async () => {
    plannerMocks.getApiKey.mockReturnValue('key-1');
    answer();
    await planTasks('Build', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' });
    expect(sent[0].headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer key-1' });
    answer();
    await planTasks('Build', project, { providerId: 'anthropic', model: 'claude-opus-5-5', protocol: 'anthropic' });
    expect(sent[0].headers).toEqual({ 'Content-Type': 'application/json', 'x-api-key': 'key-1', 'anthropic-version': '2023-06-01' });
    answer();
    await planTasks('Build', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'anthropic' });
    expect(sent[0].headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer key-1', 'anthropic-version': '2023-06-01' });
  });

  it('OpenRouter\'s attribution headers are on the planner\'s request too (SCHEMA 6; 3.14.0 sent none)', async () => {
    plannerMocks.getApiKey.mockReturnValue('key-1');
    answer();
    await planTasks('Build', project, { providerId: 'openrouter', model: 'openrouter/auto', protocol: 'openai' });
    expect(sent[0].headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer key-1', 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
  });

  it('plans for a provider that needs no key without one, and sends no Authorization header (SCHEMA 21 #12); with a key the custom endpoint sends it, Ollama does not', async () => {
    plannerMocks.getApiKey.mockReturnValue('');
    for (const id of ['ollama', 'custom']) {
      answer();
      const plan = await planTasks('Build', project, { providerId: id, model: 'm', protocol: 'openai' });
      expect(plan.tasks[0].description, id).toBe('a');
      expect(sent[0].headers, id).toEqual({ 'Content-Type': 'application/json' });
    }
    plannerMocks.getApiKey.mockReturnValue('stored');
    answer();
    await planTasks('Build', project, { providerId: 'custom', model: 'm', protocol: 'openai' });
    expect(sent[0].headers.Authorization).toBe('Bearer stored');
    answer();
    await planTasks('Build', project, { providerId: 'ollama', model: 'm', protocol: 'openai' });
    expect(sent[0].headers.Authorization).toBeUndefined();
  });

  it('plans nothing, and sends nothing, when the entry needs a key and there is none, or the key cannot be sent (a one-task plan)', async () => {
    for (const key of ['', 'abc\u0001def']) {
      plannerMocks.getApiKey.mockReturnValue(key);
      answer();
      const plan = await planTasks('Build', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' });
      expect(plan.tasks).toHaveLength(1);
      expect(plan.tasks[0].description).toBe('Build');
      expect(sent, JSON.stringify(key)).toHaveLength(0);
    }
  });

  it('takes the headers of a snapshot it is handed as they are', async () => {
    plannerMocks.getApiKey.mockReturnValue('other-key');
    answer();
    const target = { providerId: 'z.ai', protocol: 'openai' as const, baseUrl: 'https://snap.invalid', origin: 'https://snap.invalid', auth: 'bearer' as const, apiKey: 'snap-key', headers: { Authorization: 'Bearer snap-key' }, omitted: [] };
    await planTasks('Build', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai', target });
    expect(sent[0]).toEqual({ url: 'https://snap.invalid/chat/completions', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer snap-key' } });
  });
});

describe('planTasks is a tracked run (step 3.5b1 O5)', () => {
  beforeEach(() => { resetRunTracker(); });
  afterEach(() => { resetRunTracker(); });

  const asking = { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' as const };
  const project = { name: 'Codeep', type: 'typescript', structure: 'src/' };

  it('holds the count from the call to the end of the answer; a swap asked for meanwhile waits and happens once', async () => {
    plannerMocks.getApiKey.mockReturnValue('planner-key-0001');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://planner.invalid/v1');
    let answer!: (r: Response) => void;
    global.fetch = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; })) as typeof fetch;
    const run = planTasks('Build the requested feature', project, asking);
    expect(activeRunCount()).toBe(1);
    await vi.waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const swap = vi.fn();
    expect(applyWhenIdle({ swap })).toBe('deferred');
    answer({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ tasks: [{ id: 1, description: 'one', dependencies: [] }] }) } }] }) } as Response);
    await run;
    expect(swap).toHaveBeenCalledTimes(1);
    expect(activeRunCount()).toBe(0);
  });

  it('a planner that fails early (no key) leaves no count behind', async () => {
    plannerMocks.getApiKey.mockReturnValue('');
    plannerMocks.resolveBaseUrl.mockReturnValue('https://planner.invalid/v1');
    global.fetch = vi.fn() as typeof fetch;
    const run = planTasks('Build the requested feature', project, asking);
    expect(activeRunCount()).toBe(1);
    await run.catch(() => undefined);
    expect(activeRunCount()).toBe(0);
  });
});

// Step 3.6b O6 (owner decision Q4): the planner's sampling is the one rule of every request (api/sampling.ts), on BOTH branches: the user's temperature or
// none, at most 1.0 on the Anthropic protocol, none for `supports.temperature: false` or where a 400 taught it; 3.14.0 sent its own 0.3 on the Chat
// Completions branch and nothing on the Anthropic one. The Chat Completions branch names its limit as the provider asks (`quirks.useMaxCompletionTokens`).
describe('planTasks sampling and the name of its limit (step 3.6b O6)', () => {
  const project = { name: 'Codeep', type: 'typescript', structure: 'src/' };
  const ADDRESS = 'https://planner.invalid';
  let bodies: Record<string, unknown>[] = [];
  const answer = () => {
    global.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"tasks":[]}' } }], content: [{ type: 'text', text: '{"tasks":[]}' }] }) } as Response;
    }) as typeof fetch;
  };
  const plan = async (providerId: string, model: string, protocol: 'openai' | 'anthropic'): Promise<Record<string, unknown>> => {
    bodies = [];
    answer();
    await planTasks('Build', project, { providerId, model, protocol });
    expect(bodies, `${providerId} ${model} ${protocol}`).toHaveLength(1);
    return bodies[0];
  };
  const userSets = (value: unknown) => plannerMocks.configGet.mockImplementation((key: string) => (key === 'temperature' ? value : undefined));

  beforeEach(() => {
    plannerMocks.getApiKey.mockReturnValue('key');
    plannerMocks.resolveBaseUrl.mockReturnValue(ADDRESS);
    forgetLearned();
  });
  afterEach(() => { forgetLearned(); resetProviderSource(); });

  it('sends no temperature by default on either branch (no 0.3, no 0.7)', async () => {
    for (const [id, model, protocol] of [['z.ai', 'glm-5.3', 'openai'], ['deepseek', 'deepseek-v4', 'openai'], ['grok', 'grok-4.6', 'openai'], ['z.ai', 'glm-5.3', 'anthropic'], ['anthropic', 'claude-sonnet-4-6', 'anthropic']] as const) {
      expect(await plan(id, model, protocol), `${id} ${protocol}`).not.toHaveProperty('temperature');
    }
  });

  it('sends the user temperature on the Chat Completions branch as it is, at most 1.0 on the Anthropic branch, and 0 and a 4.0 user\'s 0.7 too', async () => {
    userSets(1.5);
    expect((await plan('z.ai', 'glm-5.3', 'openai')).temperature).toBe(1.5);
    expect((await plan('grok', 'grok-4.6', 'openai')).temperature).toBe(1.5);
    expect((await plan('z.ai', 'glm-5.3', 'anthropic')).temperature).toBe(1);
    expect((await plan('anthropic', 'claude-sonnet-4-6', 'anthropic')).temperature).toBe(1);
    userSets(2);
    expect((await plan('z.ai', 'glm-5.3', 'openai')).temperature).toBe(2);
    userSets(0);
    expect((await plan('z.ai', 'glm-5.3', 'openai')).temperature).toBe(0);
    expect((await plan('z.ai', 'glm-5.3', 'anthropic')).temperature).toBe(0);
    userSets(0.7);
    expect((await plan('z.ai', 'glm-5.3', 'openai')).temperature).toBe(0.7);
    expect((await plan('anthropic', 'claude-sonnet-4-6', 'anthropic')).temperature).toBe(0.7);
  });

  it('sends none for a stored value that is not a valid temperature (a text, below 0, above 2, not finite)', async () => {
    for (const junk of ['0.5', -1, 3, Number.NaN, Number.POSITIVE_INFINITY, true, null]) {
      userSets(junk);
      expect(await plan('z.ai', 'glm-5.3', 'openai'), String(junk)).not.toHaveProperty('temperature');
      expect(await plan('z.ai', 'glm-5.3', 'anthropic'), String(junk)).not.toHaveProperty('temperature');
    }
  });

  it('sends none for a model whose entry says supports.temperature: false, on either branch', async () => {
    userSets(1.5);
    expect(await plan('openai', 'gpt-5.5', 'openai')).not.toHaveProperty('temperature');
    expect(await plan('anthropic', 'claude-opus-5-5', 'anthropic')).not.toHaveProperty('temperature');
    expect(await plan('openrouter', 'anthropic/claude-opus-5.5', 'openai')).not.toHaveProperty('temperature');
  });

  it('leaves the temperature out where a 400 taught it for this provider, address and model (both branches), and only there', async () => {
    userSets(1.5);
    const taught = bodyForRetry(newCorrectionRun(), {
      providerId: 'z.ai', baseUrl: ADDRESS, model: 'glm-5.3', protocol: 'openai-chat', status: 400,
      text: 'temperature is not supported for this model', body: { model: 'glm-5.3', temperature: 1.5 }, carriesTools: false, streaming: false,
    });
    taught!.confirm();
    expect(await plan('z.ai', 'glm-5.3', 'openai')).not.toHaveProperty('temperature');
    expect(await plan('z.ai', 'glm-5.3', 'anthropic')).not.toHaveProperty('temperature');
    expect((await plan('z.ai', 'glm-5.3-flash', 'openai')).temperature).toBe(1.5);
    expect((await plan('deepseek', 'glm-5.3', 'openai')).temperature).toBe(1.5);
    plannerMocks.resolveBaseUrl.mockReturnValue('https://elsewhere.invalid');
    expect((await plan('z.ai', 'glm-5.3', 'openai')).temperature).toBe(1.5);
  });

  it('names the limit max_completion_tokens where the provider says useMaxCompletionTokens (openai, grok), with the same value, and max_tokens elsewhere and on the Anthropic branch', async () => {
    const limit = (id: string, model: string, protocol: 'openai-chat' | 'anthropic') => outputLimitFor(resolveFor(id, model), { requested: 2048, protocol, tier: 'auto' });
    for (const [id, model] of [['openai', 'gpt-5.5'], ['grok', 'grok-4.6']] as const) {
      const body = await plan(id, model, 'openai');
      expect(body, id).not.toHaveProperty('max_tokens');
      expect(body.max_completion_tokens, id).toBe(limit(id, model, 'openai-chat'));
    }
    for (const [id, model] of [['z.ai', 'glm-5.3'], ['deepseek', 'deepseek-v4'], ['openrouter', 'openai/gpt-5.5']] as const) {
      const body = await plan(id, model, 'openai');
      expect(body, id).not.toHaveProperty('max_completion_tokens');
      expect(body.max_tokens, id).toBe(limit(id, model, 'openai-chat'));
    }
    const anthropic = await plan('anthropic', 'claude-sonnet-4-6', 'anthropic');
    expect(anthropic).not.toHaveProperty('max_completion_tokens');
    expect(anthropic.max_tokens).toBe(2048);
    // the quirk decides, not the name: a provider of another id with the quirk gets the other name
    const base = BUILT_IN_SOURCE.get('deepseek')!;
    setProviderSource({ get: (id) => (id === 'quirky' ? { ...base, id: 'quirky', quirks: { useMaxCompletionTokens: true } } : null) });
    const quirky = await plan('quirky', 'any', 'openai');
    expect(quirky).not.toHaveProperty('max_tokens');
    expect(quirky.max_completion_tokens).toBe(2048);
    // the quirk is an openai-chat rule: the same provider's Anthropic branch still says max_tokens (/v1/messages requires it)
    const quirkyAnthropic = await plan('quirky', 'any', 'anthropic');
    expect(quirkyAnthropic).not.toHaveProperty('max_completion_tokens');
    expect(quirkyAnthropic.max_tokens).toBe(2048);
  });
});
