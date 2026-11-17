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
import { sourceOfElements } from '../config/providerFile.js';
import { migratedElements } from '../config/providerMigration.js';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry.js';

/** openai at a proxy, as a providers.json says it (no approval for its variable there: the user wrote the address, nobody approved OPENAI_API_KEY for it). */
const proxyFile = (): void => setProviderSource(sourceOfElements(migratedElements({ openaiBaseUrl: 'http://proxy.example.test/v1' }).elements));
import { runFixPlan, runHeadlessReview } from './headlessReview';
import { buildFixPlan } from './reviewFix';
import type { ProjectContext } from './project';

const plan = buildFixPlan([{ file: 'src/a.ts', line: 3, category: 'security', severity: 'error', message: 'innerHTML with user input' }]);
const context = { root: '/work', name: 'work', type: 'Unknown', structure: '', keyFiles: [], fileCount: 0, summary: '' } as ProjectContext;
const SECRET = 'sk-FAKE-headless-0123456789';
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

  it('follows the address of the file: a proxy in the openai-chat entry moves the origin of `openai` (the variable alone does not)', async () => {
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_BASE_URL = 'http://proxy.example.test/v1';
    await runFixPlan(plan, context);
    expect(vi.mocked(isConfigured).mock.calls).toEqual([['openai', 'https://api.openai.com']]);
    vi.mocked(isConfigured).mockClear();
    delete process.env.OPENAI_BASE_URL;
    proxyFile();
    await runFixPlan(plan, context);
    expect(vi.mocked(isConfigured).mock.calls).toEqual([['openai', 'http://proxy.example.test']]);
  });

  it('with no key for that address it says so and does not start the agent', async () => {
    h.configured = false;
    config.set('provider', 'deepseek');
    const summary = await runFixPlan(plan, context);
    expect(summary).toContain('No API key is configured for the current provider');
  });

  it('names an unapproved variable once on stderr, with the command, and never its value', async () => {
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    await runFixPlan(plan, context);
    const text = stderr.join('');
    expect(text.match(/is set but is not approved/g)).toHaveLength(1);
    expect(text).toContain('codeep review --fix: OPENAI_API_KEY is set but is not approved for http://proxy.example.test. Approve it with `codeep keys approve openai http://proxy.example.test OPENAI_API_KEY`, or run /login to store a key for this address.');
    expect(text).not.toContain(SECRET);
  });

  it('with no key at all it says why on stderr with the one sentence of the run error (J-4): the plain sentence, or the unapproved variable, once', async () => {
    h.configured = false;
    config.set('provider', 'deepseek');
    await runFixPlan(plan, context);
    expect(stderr.join('')).toBe('codeep review --fix: API key not configured.\n');
    stderr.length = 0;
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    await runFixPlan(plan, context);
    const text = stderr.join('');
    expect(text).toBe('codeep review --fix: OPENAI_API_KEY is set but is not approved for http://proxy.example.test. Approve it with `codeep keys approve openai http://proxy.example.test OPENAI_API_KEY`, or run /login to store a key for this address.\n');
    expect(text).not.toContain(SECRET);
  });

  it('says nothing when the provider sends to its own address (the variable is approved there)', async () => {
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_API_KEY = SECRET;
    await runFixPlan(plan, context);
    expect(stderr.join('')).toBe('');
  });
});

describe('review --ai', () => {
  it('asks isConfigured at the origin too, and says the same notice on stderr', async () => {
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    const dir = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'codeep-hr-keys-'));
    try {
      await runHeadlessReview(['--ai', '--path', dir]).catch(() => 0);
    } finally {
      (await import('node:fs')).rmSync(dir, { recursive: true, force: true });
    }
    expect(vi.mocked(isConfigured).mock.calls).toContainEqual(['openai', 'http://proxy.example.test']);
    const text = stderr.join('');
    expect(text).toContain('codeep review --ai: OPENAI_API_KEY is set but is not approved for http://proxy.example.test. Approve it with `codeep keys approve openai http://proxy.example.test OPENAI_API_KEY`, or run /login to store a key for this address.');
    expect(text).not.toContain(SECRET);
  });

  it('with no key it says why on stderr with the sentence of the run error and skips the AI pass', async () => {
    h.configured = false;
    config.set('provider', 'openai');
    config.set('protocol', 'openai');
    process.env.OPENAI_API_KEY = SECRET;
    proxyFile();
    const dir = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'codeep-hr-keys-'));
    try {
      await runHeadlessReview(['--ai', '--path', dir]).catch(() => 0);
    } finally {
      (await import('node:fs')).rmSync(dir, { recursive: true, force: true });
    }
    const text = stderr.join('');
    expect(text.match(/is set but is not approved/g)).toHaveLength(1);
    expect(text).toContain('codeep review --ai: OPENAI_API_KEY is set but is not approved for http://proxy.example.test. Approve it with `codeep keys approve openai http://proxy.example.test OPENAI_API_KEY`, or run /login to store a key for this address. Skipping the AI pass (deterministic results below).');
    expect(text).not.toContain(SECRET);
  });
});
