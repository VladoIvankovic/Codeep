/**
 * The clone proof (step 3.5a V1; see clone.ts for the property and its exceptions, cloneSuite.ts for the matrix, cloneSource.ts for the clones).
 *
 * V1 was run FIRST, on the code of step 3.4 (HEAD 901af00, before any change of this step): 24 providers x 5,250 pairs, and the only difference was the name in the
 * identity sentence; the dump is step35a/evidence/clone-dump-v1-unchanged.json and the list is in step35a/writer-report.txt. What it could not show by comparing a
 * pair is pinned below as PROBES: a probe states what a clone SHOULD do. It was an `it.fails` while the code did something else (V1); the step that fixed it (V5) made
 * it an `it`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@napi-rs/keyring', async () => (await import('./keysMocks')).keyringModule);
vi.mock('../../utils/ratelimit', async () => {
  const { rateState } = await import('./identityState');
  return { checkApiRateLimit: () => { rateState.calls += 1; return { allowed: true }; } };
});
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', async (importOriginal) => {
  const { usageState } = await import('./usageState');
  return {
    ...(await importOriginal<typeof import('../../utils/openrouterPrefs')>()),
    readOpenRouterPreferences: () => { usageState.prefsAsked += 1; return usageState.prefs; },
  };
});
vi.mock('../../utils/tokenTracker', async (importOriginal) => {
  const { usageState } = await import('./usageState');
  return {
    ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
    recordTokenUsage: (...args: unknown[]) => { usageState.calls.push(args); },
  };
});
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
}));
vi.mock('../../utils/usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/usageLedger')>()),
  recordUsageInLedger: () => {},
}));
vi.mock('../../utils/history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/history')>()),
  startSession: () => 'session-1',
  endSession: () => {},
  recordWrite: () => null,
  recordEdit: () => null,
  recordDelete: () => null,
  recordMkdir: () => null,
  recordCommand: () => null,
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
// A refused connection must not wait seconds between the three attempts of chat().
vi.mock('../../utils/retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/retry')>();
  return { ...actual, withRetry: <T>(fn: () => Promise<T>, options: Record<string, unknown> = {}) => actual.withRetry(fn, { ...options, baseDelay: 0 }) };
});
vi.mock('../../api/ollamaNative', async () => {
  const { fakeOllamaNative } = await import('./usageMocks');
  return fakeOllamaNative;
});
vi.mock('node:http', async (importOriginal) => {
  const { cloneHttpRequest } = await import('./cloneMocks');
  const actual = await importOriginal<typeof import('node:http')>();
  const fake = { ...actual, request: cloneHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { cloneHttpRequest } = await import('./cloneMocks');
  const actual = await importOriginal<typeof import('node:https')>();
  const fake = { ...actual, request: cloneHttpRequest('https') };
  return { ...fake, default: fake };
});

import { writeFileSync } from 'node:fs';
import { resetProviderSource, providerFor, setProviderSource } from '../../config/providerRegistry';
import { config, resolveBaseUrl, setProvider } from '../../config/index';
import { resolveDelegateModel } from '../../utils/agent';
import {
  BASE_SCENARIO, differ, harnessStore, maskIdentityName, readAsOriginal, runPair, runScenario, scenarioKey, setupCloneHarness, flatten,
} from './clone';
import type { Cells, Scenario } from './clone';
import { enumerateRecipes, factsOf, modelsFor } from './cloneSuite';
import { BUILT_IN_IDS, baseIdOf, cloneId, isCloneId, makeCloneSource } from './cloneSource';
import { FAKE_KEY } from './corpusMocks';

// The clone run is a few hundred requests: about 0.2 s alone, but 5.5 s against the 5 s default once in a full parallel run of 3.5b2 (an owner item from the writer's report).
vi.setConfig({ testTimeout: 30_000 });

let teardown: () => void;
const source = makeCloneSource();
beforeAll(() => { teardown = setupCloneHarness(); setProviderSource(source); });
afterAll(() => { resetProviderSource(); teardown(); });

const signature = (field: string): string => field.replace(/\[\d+\]/g, '[]');
const ENV_AND_OVERRIDES = ['OPENAI_BASE_URL', 'CODEEP_OPENAI_WIRE_API'];

describe('the clones', () => {
  it('48 providers load through the same loader as a user file, none disabled, no error diagnostic', () => {
    expect(source.problems).toEqual([]);
    expect(source.ids()).toHaveLength(48);
    for (const id of BUILT_IN_IDS) {
      expect(source.config(id)?.id).toBe(id);
      expect(source.config(cloneId(id))?.id).toBe(cloneId(id));
      expect(providerFor(cloneId(id))).not.toBeNull();
    }
  });

  it('a clone is its original with the id and the name changed and nothing else', () => {
    for (const id of BUILT_IN_IDS) {
      const original = JSON.parse(JSON.stringify(providerFor(id))) as Record<string, unknown>;
      const clone = JSON.parse(JSON.stringify(providerFor(cloneId(id)))) as Record<string, unknown>;
      expect(clone.id, id).toBe(cloneId(id));
      expect(clone.name, id).toBe(`${original.name as string} (clone)`);
      delete original.id; delete original.name; delete clone.id; delete clone.name;
      expect(clone, id).toEqual(original);
    }
  });

  it('the id helpers are inverse and a built-in id is not a clone id', () => {
    for (const id of BUILT_IN_IDS) {
      expect(isCloneId(id)).toBe(false);
      expect(isCloneId(cloneId(id))).toBe(true);
      expect(baseIdOf(cloneId(id))).toBe(id);
      expect(baseIdOf(id)).toBe(id);
    }
  });
});

describe('what the registry resolves is the same for a clone', () => {
  it('limits, window, price, reasoning, wire, notes, address and auth: 24 providers x their models', () => {
    let compared = 0;
    for (const id of BUILT_IN_IDS) {
      for (const model of [...modelsFor(id), '', 'constructor']) {
        const original = factsOf(id, model);
        const clone = factsOf(cloneId(id), model);
        const diff = differ(original as Cells, clone as Cells);
        expect(diff.slice(0, 3), `${id} ${model}`).toEqual([]);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(120);
  });

  it('the facts are not empty (the comparison would pass for two empty answers): a known provider has a window, limits and an address', () => {
    const facts = factsOf('z.ai', 'glm-5.3');
    expect(facts.known).toBe(true);
    expect(facts.window).toBe(1_000_000);
    expect(Object.keys(facts.limits as object).length).toBe(15);
    expect(facts.address).toEqual(['https://api.z.ai/api/coding/paas/v4', 'https://api.z.ai/api/anthropic']);
  });
});

describe('choosing a clone, and delegating to it, is what it is for the original', () => {
  it('setProvider stores the same model and protocol, and the same refusal when the provider offers none the CLI can store', () => {
    for (const id of BUILT_IN_IDS) {
      const stored = (providerId: string): unknown => {
        harnessStore.provider = 'before'; harnessStore.model = 'before'; harnessStore.protocol = 'before';
        const ret = setProvider(providerId);
        return { ret, model: config.get('model'), protocol: config.get('protocol'), provider: config.get('provider') };
      };
      const original = stored(id) as Record<string, unknown>;
      const clone = stored(cloneId(id)) as Record<string, unknown>;
      expect(clone.provider, id).toBe(cloneId(id));
      expect({ ...clone, provider: id }, id).toEqual(original);
      expect(original.ret, id).toBe(true);
    }
  });

  it('a sub-agent given `provider/model` runs on the same model and the same protocol', async () => {
    for (const id of BUILT_IN_IDS) {
      for (const current of [{ providerId: 'openai', model: 'm', protocol: 'openai' as const }, { providerId: id, model: 'm', protocol: 'anthropic' as const }]) {
        const original = await resolveDelegateModel(`${id}/zzz-model`, current);
        const clone = await resolveDelegateModel(`${cloneId(id)}/zzz-model`, { ...current, providerId: current.providerId === id ? cloneId(id) : current.providerId });
        expect({ ...clone, providerId: id }, id).toEqual(original);
      }
    }
  });
});

/** The least number of pairs of each recipe that make a request: a recipe whose cases all stop at a refusal would compare nothing. */
const MIN_WITH_REQUESTS: Record<string, number> = { base: 500, keys: 100, net: 700, wire: 250, shapes: 600, kind: 250, history: 100, run: 50, check: 20 };

const totals = { pairs: 0, requests: 0, rawIdentity: 0, providers: new Set<string>() };
const stats: Record<string, { pairs: number; withRequests: number; rawIdentity: number; differences: number }> = {};

describe('a clone makes the request of its original', () => {
  const recipes = enumerateRecipes();
  for (const [recipe, cases] of Object.entries(recipes)) {
    it(`${recipe}: ${cases.length} pairs`, async () => {
      const unexplained: string[] = [];
      let withRequests = 0;
      let rawIdentity = 0;
      let differences = 0;
      for (const { id, scenario } of cases) {
        const result = await runPair(id, scenario);
        totals.pairs += 1;
        totals.providers.add(id);
        const requests = (result.original.requests as unknown[]).length;
        if (requests > 0) { withRequests += 1; totals.requests += requests; }
        // the clone sends the same number of requests as the original (a retry that happens for one of them only is a difference of its own)
        expect((result.clone.requests as unknown[]).length, `${id} ${scenarioKey(scenario)}`).toBe(requests);
        // every raw difference is a request body (the identity sentence); nothing else may differ before the name is masked
        for (const d of result.raw) {
          if (signature(d.field) !== 'requests[].body') unexplained.push(`${id} ${scenarioKey(scenario)} ${d.field}: ${JSON.stringify(d.original)} -> ${JSON.stringify(d.clone)}`);
          else { totals.rawIdentity += 1; rawIdentity += 1; }
        }
        for (const d of result.differences) { unexplained.push(`${id} ${scenarioKey(scenario)} ${d.field}`); differences += 1; }
      }
      stats[recipe] = { pairs: cases.length, withRequests, rawIdentity, differences };
      expect(unexplained.slice(0, 8), `${unexplained.length} differences between a provider and its clone`).toEqual([]);
      expect(withRequests, `${recipe}: pairs that made a request`).toBeGreaterThanOrEqual(MIN_WITH_REQUESTS[recipe]);
    });
  }

  it('the whole matrix ran: every provider, thousands of pairs, and the identity sentence was seen to differ before it was masked', () => {
    expect(totals.pairs).toBeGreaterThan(5000);
    expect(totals.providers.size).toBe(24);
    expect(totals.requests).toBeGreaterThan(3000);
    expect(totals.rawIdentity).toBeGreaterThan(1000);
    // CLONE_REPORT=<path> writes the numbers of the step report
    if (process.env.CLONE_REPORT) writeFileSync(process.env.CLONE_REPORT, JSON.stringify({ pairs: totals.pairs, requests: totals.requests, rawIdentity: totals.rawIdentity, providers: totals.providers.size, recipes: stats }, null, 1));
  });
});

describe('the exceptions, each on its own', () => {
  // Re-pinned in step 3.6a O6: until then the built-in ids received the three overrides of resolveBaseUrl and a clone did not (the one id-dependence of the address). The overrides
  // are gone from the path of a request (the migration writes them into the file once), so the original and its clone now get the SAME address: that exception is closed.
  it('neither the built-in ids nor their clones receive ollamaUrl, customBaseUrl or OPENAI_BASE_URL any more: the same address for both', () => {
    harnessStore.ollamaUrl = 'http://h:1/';
    harnessStore.customBaseUrl = 'http://c:1/v1';
    process.env.OPENAI_BASE_URL = 'http://p/v1';
    try {
      expect(resolveBaseUrl('ollama', 'openai')).toBe('http://localhost:11434/v1');
      expect(resolveBaseUrl(cloneId('ollama'), 'openai')).toBe('http://localhost:11434/v1');
      expect(resolveBaseUrl('custom', 'openai')).toBe('http://localhost:8000/v1');
      expect(resolveBaseUrl(cloneId('custom'), 'openai')).toBe('http://localhost:8000/v1');
      expect(resolveBaseUrl('openai', 'openai')).toBe('https://api.openai.com/v1');
      expect(resolveBaseUrl(cloneId('openai'), 'openai')).toBe('https://api.openai.com/v1');
    } finally {
      delete process.env.OPENAI_BASE_URL;
      harnessStore.ollamaUrl = 'http://localhost:11434';
      harnessStore.customBaseUrl = '';
    }
  });

  it('an environment variable is read for a built-in provider at its own address, and for a clone only once approved', async () => {
    const scenario: Scenario = { ...BASE_SCENARIO, path: 'chat', stored: 'openai', model: 'glm-5.3', key: 'env-unapproved' };
    const original = await runScenario('z.ai', scenario);
    const clone = await runScenario(cloneId('z.ai'), scenario);
    expect((original.requests as { headers: string[][] }[])[0].headers).toContainEqual(['Authorization', 'Bearer <KEY>']);
    expect(clone.requests).toEqual([]);
    expect(clone.ended).toMatch(/^throw: ApiError 401 /);
    // once approved, the same request
    const approved = await runScenario(cloneId('z.ai'), { ...scenario, key: 'env' });
    expect((approved.requests as { headers: string[][] }[])[0].headers).toContainEqual(['Authorization', 'Bearer <KEY>']);
  });

  it('the name in the identity sentence is the only place a provider name appears in a plain chat request', async () => {
    const scenario: Scenario = { ...BASE_SCENARIO, path: 'chat', stored: 'openai', model: 'glm-5.3' };
    const original = await runScenario('z.ai', scenario);
    const clone = await runScenario(cloneId('z.ai'), scenario);
    const a = (original.requests as { url: string; headers: string[][]; body: string }[])[0];
    const b = (clone.requests as { url: string; headers: string[][]; body: string }[])[0];
    expect(b.url).toBe(a.url);
    expect(b.headers).toEqual(a.headers);
    expect(b.body).not.toBe(a.body);
    expect(maskIdentityName(b.body)).toBe(maskIdentityName(a.body));
    expect(JSON.stringify(b)).toContain('via Z.AI (ZhipuAI) (clone).'); // N6: the name is the one the file gives
    expect(JSON.stringify(a)).not.toContain('(clone)');
    expect(a.body).toContain('via Z.AI (ZhipuAI).');
  });
});

describe('the harness sees what it is meant to see (negative controls)', () => {
  const sample: Cells = {
    ended: 'ok', ret: 'ok', streamed: '', rate: 1, timers: [30000], usage: [], notices: [],
    requests: [{ via: 'fetch', method: 'POST', url: 'https://api.z.ai/x/chat/completions', headers: [['Authorization', 'Bearer <KEY>'], ['Content-Type', 'application/json']], body: '{"model":"m","messages":[{"role":"system","content":"You are Codeep, an AI coding assistant. You are running on the `m` model via Z.AI. If asked which model or provider you are, answer truthfully."}]}' }],
  };
  const changed = (edit: (c: Cells) => void): Cells => { const copy = JSON.parse(JSON.stringify(sample)) as Cells; edit(copy); return copy; };
  const first = (c: Cells): Record<string, unknown> => (c.requests as Record<string, unknown>[])[0];

  it('a different URL, method, header name, header value, extra header, body byte, status text, class, limiter count, timer, usage or notice is a difference', () => {
    const edits: Array<[string, (c: Cells) => void]> = [
      ['url', (c) => { first(c).url = 'https://api.z.ai/x/other'; }],
      ['method', (c) => { first(c).method = 'PUT'; }],
      ['header name', (c) => { (first(c).headers as string[][])[0][0] = 'authorization'; }],
      ['header value', (c) => { (first(c).headers as string[][])[0][1] = 'Bearer <KEY>x'; }],
      ['extra header', (c) => { (first(c).headers as string[][]).push(['X-Name', 'z.ai']); }],
      ['body byte', (c) => { first(c).body = (first(c).body as string).replace('"model":"m"', '"model":"n"'); }],
      ['ended', (c) => { c.ended = 'throw: ApiError 401 x'; }],
      ['rate', (c) => { c.rate = 2; }],
      ['timers', (c) => { c.timers = [30000, 30000.5]; }],
      ['usage', (c) => { c.usage = [[{ promptTokens: 1 }, 'm', 'z.ai']]; }],
      ['notices', (c) => { c.notices = ['x']; }],
      ['one request more', (c) => { (c.requests as unknown[]).push(first(c)); }],
    ];
    for (const [name, edit] of edits) expect(differ(sample, changed(edit)).length, name).toBeGreaterThan(0);
    expect(differ(sample, changed(() => {}))).toEqual([]);
  });

  it('the identity mask rewrites the name and nothing else: another word in the sentence, the model, a header or the URL still differs', () => {
    const named = (name: string): string => `{"c":"x You are running on the \`m\` model via ${name}. If asked which model or provider you are, answer truthfully."}`;
    expect(maskIdentityName(named('Z.AI'))).toBe(maskIdentityName(named('clone-z.ai')));
    expect(maskIdentityName(named('Z.AI'))).not.toBe(maskIdentityName(named('Z.AI').replace('running on', 'served on')));
    expect(maskIdentityName(named('Z.AI'))).not.toBe(maskIdentityName(named('Z.AI').replace('`m`', '`n`')));
    expect(maskIdentityName('a via b. If asked something else')).toBe('a via b. If asked something else');
    expect(maskIdentityName('(via z.ai). If asked which model or provider you are')).toBe('(via <NAME>). If asked which model or provider you are');
    // a name anywhere else is untouched, so a leak into a header value or the URL is not masked
    expect(maskIdentityName('https://api.clone-z.ai/v1')).toBe('https://api.clone-z.ai/v1');
  });

  it('readAsOriginal reads the clone id as the base id in an error and in the provider argument of a usage record, and nowhere else', () => {
    const cloneCells = changed((c) => {
      c.ended = 'throw: ApiError 401 a key for clone-z.ai';
      c.usage = [[{ promptTokens: 1 }, 'clone-z.ai', 'clone-z.ai']];
      first(c).url = 'https://api.clone-z.ai/x';
    });
    const read = readAsOriginal(cloneCells, 'z.ai');
    expect(read.ended).toBe('throw: ApiError 401 a key for z.ai');
    expect((read.usage as unknown[][])[0][2]).toBe('z.ai');
    expect((read.usage as unknown[][])[0][1]).toBe('clone-z.ai');
    expect(first(read).url).toBe('https://api.clone-z.ai/x');
  });

  it('flatten lists every leaf, including empty containers', () => {
    expect(flatten({ a: [], b: {}, c: [1, { d: 2 }] })).toEqual({ a: '[]', b: '{}', 'c[0]': 1, 'c[1].d': 2 });
  });

  it('the key is masked in a recorded header, and the invented key never appears in a recorded request', async () => {
    const result = await runScenario('z.ai', { ...BASE_SCENARIO, path: 'chat', model: 'glm-5.3' });
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(result)).toContain('<KEY>');
  });

  it('ENV names the harness clears are really clear before a pair (a developer\'s shell cannot change a case)', () => {
    for (const name of ENV_AND_OVERRIDES) expect(process.env[name]).toBeUndefined();
  });
});

describe('PROBES: what a clone should do where comparing it with its original cannot say', () => {
  // (V1 pinned this as `it.fails`; step 3.5a N5, V5, fixed it.) A provider of kind `ollama` that is not called `ollama` is asked for its models at ITS address; the
  // setting `ollamaUrl` is read by nobody since step 3.6a (the migration wrote it into the entry of the built-in `ollama` once).
  it('the list of models of an active provider of kind ollama is asked at the address of that provider, not at the setting ollamaUrl', async () => {
    const { fetchOllamaModels } = await import('../../config/index');
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { urls.push(String(url)); return new Response('{"models":[]}', { status: 200 }); });
    harnessStore.provider = cloneId('ollama');
    harnessStore.ollamaUrl = 'http://other.example.test:11434';
    try {
      await fetchOllamaModels();
    } finally {
      vi.stubGlobal('fetch', (await import('./cloneMocks')).cloneFetch);
      harnessStore.ollamaUrl = 'http://localhost:11434';
    }
    expect(urls).toEqual(['http://localhost:11434/api/tags']);
  });
});
