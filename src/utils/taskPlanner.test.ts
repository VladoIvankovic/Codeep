import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const plannerMocks = vi.hoisted(() => ({
  configGet: vi.fn(),
  getApiKey: vi.fn(),
  resolveBaseUrl: vi.fn(),
}));

vi.mock('../config/index', () => ({
  config: { get: plannerMocks.configGet },
  getApiKey: plannerMocks.getApiKey,
  resolveBaseUrl: plannerMocks.resolveBaseUrl,
}));
import { BUILT_IN_SOURCE, resetProviderSource, setProviderSource } from '../config/providerRegistry';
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
    expect(plannerMocks.configGet).not.toHaveBeenCalled();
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

    // The other Gemini keep the planner's 2048, and 3.6 Flash its temperature.
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'google', model: 'gemini-3.6-flash', protocol: 'openai' });
    expect(body().max_tokens).toBe(2048);
    expect(body().temperature).toBe(0.3);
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
  // 0.3 to models that reject any non-default value.
  it('sends no temperature to a model that rejects it, on any provider', async () => {
    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'anthropic/claude-opus-5.5', protocol: 'openai' });
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'openrouter', model: 'openai/gpt-6-sol', protocol: 'openai' });
    expect(body()).not.toHaveProperty('temperature');

    answer('openai');
    await planTasks('Build the feature', project, { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' });
    expect(body().temperature).toBe(0.3);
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
