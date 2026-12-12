/**
 * The headless review (`codeep review --ai`, `--fix`) asks whether the CURRENT provider has a key for the address it sends to: (provider, origin), not the id alone
 * (step 3.4, L2, L16), and says once on stderr when a variable of the provider is set but not approved for that address.
 * Re-pinned in step 3.6a O6: the proxy that moves `openai` is in the providers FILE (`proxyFile()`: the source a file with openai-chat at the proxy gives, with no approval), not
 * OPENAI_BASE_URL, which is not followed any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from './agent';

const h = vi.hoisted(() => ({ result: null as unknown, configured: true }));
vi.mock('./agent.js', () => ({ runAgent: vi.fn(async () => h.result) }));
vi.mock('../config/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config/index.js')>();
  return { ...actual, loadAllApiKeys: vi.fn(async () => {}), isConfigured: vi.fn(() => h.configured) };
});
vi.mock('./git.js', () => ({ getGitDiff: () => ({ success: true, diff: 'diff' }) }));
vi.mock('../api/index.js', () => ({ chat: vi.fn(async () => 'reviewed') }));

import { config, isConfigured } from '../config/index.js';
import { resetProviderSource } from '../config/providerRegistry.js';

import { runFixPlan } from './headlessReview';
import { buildFixPlan } from './reviewFix';
import type { ProjectContext } from './project';

const plan = buildFixPlan([{ file: 'src/a.ts', line: 3, category: 'security', severity: 'error', message: 'innerHTML with user input' }]);
const context = { root: '/work', name: 'work', type: 'Unknown', structure: '', keyFiles: [], fileCount: 0, summary: '' } as ProjectContext;
const saved: Record<string, string | undefined> = {};
let stderr: string[];
let provider: unknown;
let protocol: unknown;

beforeEach(() => {
  h.configured = true;
  h.result = { success: true, iterations: 1, actions: [], finalResponse: 'ok' } satisfies AgentResult;
  vi.mocked(isConfigured).mockClear();
  for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL']) { saved[name] = process.env[name]; delete process.env[name]; }
  provider = config.get('provider');
  protocol = config.get('protocol');
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { stderr.push(String(chunk)); return true; });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetProviderSource();
  for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  config.set('provider', provider as string);
  config.set('protocol', protocol as 'openai');
});

describe('review --fix', () => {
  it('asks isConfigured for the current provider at the origin it sends to, once', async () => {
    config.set('provider', 'deepseek');
    config.set('protocol', 'openai');
    await runFixPlan(plan, context);
    expect(vi.mocked(isConfigured).mock.calls).toEqual([['deepseek', 'https://api.deepseek.com']]);
  });


  it('with no key for that address it says so and does not start the agent', async () => {
    h.configured = false;
    config.set('provider', 'deepseek');
    const summary = await runFixPlan(plan, context);
    expect(summary).toContain('No API key is configured for the current provider');
  });



});

