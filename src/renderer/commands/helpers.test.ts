import { describe, it, expect } from 'vitest';
import {
  parseKeepRecent,
  joinSessionName,
  parseTaskAddArgs,
  formatTaskList,
  TASK_TYPES,
} from './helpers';

// ─── parseKeepRecent ──────────────────────────────────────────────────────────
describe('parseKeepRecent', () => {
  it('returns the fallback when the arg is undefined', () => {
    expect(parseKeepRecent(undefined)).toBe(4);
  });

  it('returns the parsed integer for a valid numeric arg', () => {
    expect(parseKeepRecent('10')).toBe(10);
  });

  it('clamps to a minimum of 2', () => {
    expect(parseKeepRecent('0')).toBe(2);
    expect(parseKeepRecent('1')).toBe(2);
    expect(parseKeepRecent('-5')).toBe(2);
  });

  it('returns the fallback when the arg is not a number', () => {
    expect(parseKeepRecent('abc')).toBe(4);
  });

  it('respects a custom fallback', () => {
    expect(parseKeepRecent(undefined, 8)).toBe(8);
    expect(parseKeepRecent('abc', 8)).toBe(8);
  });

  it('parses a string that starts with a number', () => {
    // parseInt('5xyz', 10) === 5 — documented behaviour.
    expect(parseKeepRecent('5xyz')).toBe(5);
  });

  it('handles the explicit "2" boundary', () => {
    expect(parseKeepRecent('2')).toBe(2);
  });
});

// ─── joinSessionName ──────────────────────────────────────────────────────────
describe('joinSessionName', () => {
  it('joins args with hyphens', () => {
    expect(joinSessionName(['my', 'session'])).toBe('my-session');
  });

  it('drops empty args', () => {
    expect(joinSessionName(['my', '', 'session', ''])).toBe('my-session');
  });

  it('returns an empty string for no args', () => {
    expect(joinSessionName([])).toBe('');
  });

  it('returns an empty string when all args are empty', () => {
    expect(joinSessionName(['', ''])).toBe('');
  });

  it('preserves a single arg', () => {
    expect(joinSessionName(['solo'])).toBe('solo');
  });

  it('does not collapse hyphens already in the args', () => {
    expect(joinSessionName(['a-b', 'c'])).toBe('a-b-c');
  });
});

// ─── parseTaskAddArgs ─────────────────────────────────────────────────────────
describe('parseTaskAddArgs', () => {
  it('parses a bare title with default type', () => {
    expect(parseTaskAddArgs(['fix', 'login'])).toEqual({
      title: 'fix login',
      description: '',
      type: 'task',
    });
  });

  it('sets the type via --bug', () => {
    expect(parseTaskAddArgs(['--bug', 'crash']).type).toBe('bug');
  });

  it('sets the type via --feature', () => {
    expect(parseTaskAddArgs(['--feature', 'dark mode']).type).toBe('feature');
  });

  it('sets the type via --task explicitly', () => {
    expect(parseTaskAddArgs(['--task', 'thing']).type).toBe('task');
  });

  it('captures --desc as the description', () => {
    const out = parseTaskAddArgs(['title', '--desc', 'a long description here']);
    expect(out.title).toBe('title');
    expect(out.description).toBe('a long description here');
  });

  it('captures --description as the description (alias)', () => {
    const out = parseTaskAddArgs(['title', '--description', 'details']);
    expect(out.description).toBe('details');
  });

  it('ends description capture at the next flag', () => {
    const out = parseTaskAddArgs(['title', '--desc', 'words', '--bug', 'more']);
    expect(out.description).toBe('words');
    expect(out.title).toBe('title more');
    expect(out.type).toBe('bug');
  });

  it('last --type flag wins', () => {
    expect(parseTaskAddArgs(['--bug', '--feature', 'x']).type).toBe('feature');
  });

  it('returns an empty title when only flags are given', () => {
    expect(parseTaskAddArgs(['--bug']).title).toBe('');
  });

  it('returns an empty title and description for no args', () => {
    expect(parseTaskAddArgs([])).toEqual({ title: '', description: '', type: 'task' });
  });

  it('lower-cases flag names', () => {
    expect(parseTaskAddArgs(['--BUG', 'x']).type).toBe('bug');
    expect(parseTaskAddArgs(['--Desc', 'text']).description).toBe('text');
  });

  it('ignores unknown flags but ends description capture', () => {
    const out = parseTaskAddArgs(['title', '--unknown', 'word', '--desc', 'd']);
    expect(out.title).toBe('title word');
    expect(out.description).toBe('d');
  });

  it('TASK_TYPES is task/bug/feature', () => {
    expect(TASK_TYPES).toEqual(['task', 'bug', 'feature']);
  });
});

// ─── formatTaskList ───────────────────────────────────────────────────────────
describe('formatTaskList', () => {
  it('renders a header with the scoped project name', () => {
    const out = formatTaskList([{ title: 't' }], 'myproj');
    expect(out.startsWith('## Tasks — myproj')).toBe(true);
  });

  it('renders a bare header when no project name is given', () => {
    const out = formatTaskList([{ title: 't' }]);
    expect(out.startsWith('## Tasks\n')).toBe(true);
  });

  it('numbers tasks starting at 1', () => {
    const out = formatTaskList([{ title: 'a' }, { title: 'b' }, { title: 'c' }]);
    expect(out).toContain('1. [task] a');
    expect(out).toContain('2. [task] b');
    expect(out).toContain('3. [task] c');
  });

  it('uses the type icon when set', () => {
    const out = formatTaskList([
      { title: 'a', type: 'bug' },
      { title: 'b', type: 'feature' },
      { title: 'c', type: 'task' },
    ]);
    expect(out).toContain('[bug] a');
    expect(out).toContain('[feature] b');
    expect(out).toContain('[task] c');
  });

  it('falls back to [task] for unknown types', () => {
    const out = formatTaskList([{ title: 'a', type: 'weird' }]);
    expect(out).toContain('[task] a');
  });

  it('falls back to [task] when type is missing', () => {
    const out = formatTaskList([{ title: 'a' }]);
    expect(out).toContain('[task] a');
  });

  it('renders the description on a new line when present', () => {
    const out = formatTaskList([{ title: 'a', description: 'details here' }]);
    expect(out).toContain('   details here');
  });

  it('omits the description line when description is null', () => {
    const out = formatTaskList([{ title: 'a', description: null }]);
    expect(out).not.toContain('   ');
  });

  it('tags each row with the project name in a global listing', () => {
    const out = formatTaskList([{ title: 'a', project_name: 'proj-x' }]);
    expect(out).toContain('_(proj-x)_');
  });

  it('does not tag rows when scoped to a single project', () => {
    const out = formatTaskList([{ title: 'a', project_name: 'proj-x' }], 'proj-x');
    expect(out).not.toContain('_(proj-x)_');
  });

  it('uses singular "task" for a single pending task', () => {
    const out = formatTaskList([{ title: 'a' }]);
    expect(out).toContain('1 pending task.');
  });

  it('uses plural "tasks" for multiple pending tasks', () => {
    const out = formatTaskList([{ title: 'a' }, { title: 'b' }]);
    expect(out).toContain('2 pending tasks.');
  });

  it('includes the agent-context footer', () => {
    const out = formatTaskList([{ title: 'a' }]);
    expect(out).toContain('Tasks loaded into agent context');
  });
});

// ─── formatMemoryList ─────────────────────────────────────────────────────────
import { formatMemoryList } from './helpers';

describe('formatMemoryList', () => {
  it('renders the header and numbered notes', () => {
    const out = formatMemoryList(['first', 'second']);
    expect(out.startsWith('**Project memory notes:**\n')).toBe(true);
    expect(out).toContain('  1. first');
    expect(out).toContain('  2. second');
  });

  it('numbers notes starting at 1', () => {
    const out = formatMemoryList(['a', 'b', 'c']);
    expect(out).toContain('  1. a');
    expect(out).toContain('  2. b');
    expect(out).toContain('  3. c');
  });

  it('handles a single note', () => {
    expect(formatMemoryList(['solo'])).toContain('  1. solo');
  });

  it('renders an empty body when there are no notes', () => {
    const out = formatMemoryList([]);
    expect(out).toBe('**Project memory notes:**\n');
  });
});

// ─── formatModelCost ──────────────────────────────────────────────────────────
import { formatModelCost } from './helpers';

describe('formatModelCost', () => {
  it('returns "free" for ollama regardless of cost', () => {
    expect(formatModelCost('ollama', 1.5)).toBe('free');
    expect(formatModelCost('ollama', 0)).toBe('free');
  });

  it('returns a formatted cost string when estimatedCost > 0', () => {
    expect(formatModelCost('openai', 0.00123)).toBe('~$0.0012');
  });

  it('returns "no pricing data" when cost is 0 for a non-ollama provider', () => {
    expect(formatModelCost('anthropic', 0)).toBe('(no pricing data)');
  });

  it('rounds to 4 decimal places', () => {
    expect(formatModelCost('x', 0.123456)).toBe('~$0.1235');
  });

  it('says "included in plan" for flat-fee providers instead of a dollar figure', () => {
    expect(formatModelCost('z.ai', 0.0031)).toBe('included in plan');
    expect(formatModelCost('kimi', 0.0029)).toBe('included in plan');
    expect(formatModelCost('modelscope', 0)).toBe('included in plan');
    // The pay-per-use twins keep their price.
    expect(formatModelCost('z.ai-api', 0.0031)).toBe('~$0.0031');
  });

  // The flat-fee flag is the provider's (registry, step 3.3b): an id that is no provider, or only looks like a key of an
  // object, is not a plan.
  // Only the registry can say this: the old catalogue does not know a provider called `plan-x`.
  it('takes a provider the source declares flat-fee for a plan, in the line and in the totals of the detail', async () => {
    const { setProviderSource, resetProviderSource } = await import('../../config/providerRegistry');
    const plan = { id: 'plan-x', name: 'x', kind: 'generic', envKey: [], flatFee: true, protocols: [], quirks: {}, families: [], request: {}, models: { list: [], endpoint: null } };
    setProviderSource({ get: (id) => (id === 'plan-x' ? (plan as never) : null) });
    try {
      expect(formatModelCost('plan-x', 0.0031)).toBe('included in plan');
      const text = formatStatsReport({
        totals: { requestCount: 1, totalTokens: 10, totalPromptTokens: 5, totalCompletionTokens: 5, estimatedCost: 1 },
        breakdown: [{ model: 'm', provider: 'plan-x', promptTokens: 5, completionTokens: 5, estimatedCost: 1 }],
        cache: { cacheReadTokens: 0, cacheCreationTokens: 0, estimatedSavingsUsd: 0 },
        pricing: [], currentProvider: 'plan-x', fmt: (n) => String(n),
      });
      expect(text).toContain('**Total: included in plan · 10 tokens**');
    } finally {
      resetProviderSource();
    }
    expect(formatModelCost('plan-x', 0.0031)).toBe('~$0.0031');
  });

  // "free" belongs to the KIND ollama (SCHEMA 6: cost label is free), not to the id 'ollama' (step 3.3c)
  it('says "free" for a provider of kind ollama under any id, in the line and in the total, and not for one called ollama that is not', async () => {
    const { setProviderSource, resetProviderSource, BUILT_IN_SOURCE } = await import('../../config/providerRegistry');
    const local = { id: 'local-x', name: 'x', kind: 'ollama', envKey: [], flatFee: false, protocols: [], quirks: {}, families: [], request: {}, models: { list: [], endpoint: null } };
    const generic = { ...BUILT_IN_SOURCE.get('ollama')!, kind: 'generic' };
    setProviderSource({ get: (id) => (id === 'local-x' ? (local as never) : id === 'ollama' ? (generic as never) : null) });
    const report = (currentProvider: string) => formatStatsReport({
      totals: { requestCount: 1, totalTokens: 10, totalPromptTokens: 5, totalCompletionTokens: 5, estimatedCost: 1 },
      breakdown: [{ model: 'm', provider: 'openai', promptTokens: 5, completionTokens: 5, estimatedCost: 1 }],
      cache: { cacheReadTokens: 0, cacheCreationTokens: 0, estimatedSavingsUsd: 0 },
      pricing: [], currentProvider, fmt: (n) => String(n),
    });
    try {
      expect(formatModelCost('local-x', 1.5)).toBe('free');
      expect(formatModelCost('local-x', 0)).toBe('free');
      expect(report('local-x')).toContain('**Total: free · 10 tokens**');
      // the id is not what decides
      expect(formatModelCost('ollama', 1.5)).toBe('~$1.5000');
      expect(report('ollama')).not.toContain('Total: free');
    } finally {
      resetProviderSource();
    }
    expect(formatModelCost('local-x', 1.5)).toBe('~$1.5000'); // no source, no provider, no "free"
    expect(formatModelCost('ollama', 1.5)).toBe('free');
  });

  it('does not take a name that is not exactly a provider of kind ollama for one (case, spaces, Object.prototype members)', () => {
    for (const id of ['Ollama', 'OLLAMA', 'ollama ', ' ollama', 'constructor', '__proto__', '']) expect(formatModelCost(id, 0.5), JSON.stringify(id)).toBe('~$0.5000');
  });

  it('does not take an unknown provider, or a name of Object.prototype, for a plan', () => {
    for (const id of ['no-such-provider', 'Z.AI', '', 'constructor', '__proto__', 'toString']) {
      expect(formatModelCost(id, 0.0031), id).toBe('~$0.0031');
      expect(formatModelCost(id, 0), id).toBe('(no pricing data)');
    }
  });
});

// ─── formatStatsReport ────────────────────────────────────────────────────────
import {
  formatStatsReport,
  type StatsTotals,
  type StatsModelRow,
  type StatsCache,
  type PricingRow,
} from './helpers';

const idFmt = (n: number) => String(n);

const emptyTotals: StatsTotals = {
  requestCount: 0,
  totalTokens: 0,
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  estimatedCost: 0,
};

const emptyCache: StatsCache = {
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  estimatedSavingsUsd: 0,
};

const samplePricing: PricingRow[] = [
  { model: 'gpt-4', inputPer1M: 30, outputPer1M: 60 },
  { model: 'claude-3', inputPer1M: 15, outputPer1M: 75 },
];

describe('formatStatsReport', () => {
  it('is headed as the detail section: /usage prints the short "Session Cost" report right above it', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: samplePricing,
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out.startsWith('## Session detail\n')).toBe(true);
    expect(out).not.toContain('## Session Cost');
  });

  it('shows the "no calls" message when requestCount is 0', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: samplePricing,
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('*No API calls made yet this session.*');
  });

  it('always renders the pricing table even with no requests', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: samplePricing,
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('### Pricing (per 1M tokens)');
    expect(out).toContain('| gpt-4 | $30.000 | $60.000 |');
    expect(out).toContain('| claude-3 | $15.000 | $75.000 |');
  });

  it('shows request and token totals when requestCount > 0', () => {
    const out = formatStatsReport({
      totals: { requestCount: 5, totalTokens: 1000, totalPromptTokens: 700, totalCompletionTokens: 300, estimatedCost: 0.05 },
      breakdown: [],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('Requests: 5');
    expect(out).toContain('Tokens: 1000 total (700 in / 300 out)');
  });

  it('renders the per-model breakdown with cost', () => {
    const breakdown: StatsModelRow[] = [
      { model: 'gpt-4', provider: 'openai', promptTokens: 100, completionTokens: 50, estimatedCost: 0.02 },
    ];
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 150, totalPromptTokens: 100, totalCompletionTokens: 50, estimatedCost: 0.02 },
      breakdown,
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('### By model');
    expect(out).toContain('**gpt-4** (openai): 100 in / 50 out — ~$0.0200');
    expect(out).toContain('**Total: ~$0.0200**');
  });

  it('totals only the pay-per-use rows when a session mixes billing models', () => {
    const breakdown: StatsModelRow[] = [
      { model: 'glm-5.2', provider: 'z.ai', promptTokens: 1000, completionTokens: 500, estimatedCost: 0.0036 },
      { model: 'gpt-4', provider: 'openai', promptTokens: 100, completionTokens: 50, estimatedCost: 0.02 },
    ];
    const out = formatStatsReport({
      // totals.estimatedCost still carries the raw sum — the report must not use it.
      totals: { requestCount: 2, totalTokens: 1650, totalPromptTokens: 1100, totalCompletionTokens: 550, estimatedCost: 0.0236 },
      breakdown,
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('**glm-5.2** (z.ai): 1000 in / 500 out — included in plan');
    expect(out).toContain('**gpt-4** (openai): 100 in / 50 out — ~$0.0200');
    expect(out).toContain('**Total: ~$0.0200 + usage included in plan**');
    expect(out).not.toContain('0.0236');
  });

  it('shows a plan total when every row is flat-fee', () => {
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 1500, totalPromptTokens: 1000, totalCompletionTokens: 500, estimatedCost: 0.0036 },
      breakdown: [{ model: 'glm-5.2', provider: 'z.ai', promptTokens: 1000, completionTokens: 500, estimatedCost: 0.0036 }],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'z.ai',
      fmt: idFmt,
    });
    expect(out).toContain('**Total: included in plan · 1500 tokens**');
    expect(out).not.toContain('0.0036');
  });

  it('shows "free" total for ollama provider', () => {
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 150, totalPromptTokens: 100, totalCompletionTokens: 50, estimatedCost: 0 },
      breakdown: [{ model: 'llama3', provider: 'ollama', promptTokens: 100, completionTokens: 50, estimatedCost: 0 }],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'ollama',
      fmt: idFmt,
    });
    expect(out).toContain('**Total: free · 150 tokens**');
    expect(out).toContain('— free');
  });

  it('omits the total line when estimatedCost is 0 and provider is not ollama', () => {
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 150, totalPromptTokens: 100, totalCompletionTokens: 50, estimatedCost: 0 },
      breakdown: [{ model: 'x', provider: 'openai', promptTokens: 100, completionTokens: 50, estimatedCost: 0 }],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).not.toContain('**Total:');
  });

  it('renders the caching section only when there are cache tokens', () => {
    const withCache: StatsCache = { cacheReadTokens: 500, cacheCreationTokens: 200, estimatedSavingsUsd: 0.01 };
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 700, totalPromptTokens: 500, totalCompletionTokens: 200, estimatedCost: 0.01 },
      breakdown: [],
      cache: withCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('### Prompt caching');
    expect(out).toContain('Cache reads: 500 tokens');
    expect(out).toContain('Cache writes: 200 tokens');
    expect(out).toContain('Estimated savings vs no caching: $0.0100');
  });

  /// The detailed session view (/usage --detail) said "billed at 0.1× input rate" for every provider — wrong for
  /// DeepSeek (0.02), Kimi and Qwen (0.2), and Fable 5.1 (0.025).
  it('the detailed view quotes the cache rate that applied, never a hardcoded 0.1×', () => {
    const base = {
      totals: { requestCount: 1, totalTokens: 700, totalPromptTokens: 500, totalCompletionTokens: 200, estimatedCost: 0.01 },
      breakdown: [], pricing: [], currentProvider: 'deepseek', fmt: idFmt,
    };
    const deepseek = formatStatsReport({ ...base, cache: { cacheReadTokens: 500, cacheCreationTokens: 0, estimatedSavingsUsd: 0, cacheReadRates: [0.02] } });
    expect(deepseek).toContain('Cache reads: 500 tokens (billed at 0.02× input rate)');
    expect(deepseek).not.toContain('0.1×');
    // No rates supplied → say nothing about the rate rather than guess one.
    const unknown = formatStatsReport({ ...base, cache: { cacheReadTokens: 500, cacheCreationTokens: 0, estimatedSavingsUsd: 0 } });
    expect(unknown).toContain('Cache reads: 500 tokens\n');
  });

  it('omits the caching section when there are no cache tokens', () => {
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 100, totalPromptTokens: 50, totalCompletionTokens: 50, estimatedCost: 0.01 },
      breakdown: [],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).not.toContain('### Prompt caching');
  });

  it('omits the cache-writes line when only reads are present', () => {
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 500, totalPromptTokens: 400, totalCompletionTokens: 100, estimatedCost: 0.01 },
      breakdown: [],
      cache: { cacheReadTokens: 400, cacheCreationTokens: 0, estimatedSavingsUsd: 0 },
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('Cache reads: 400 tokens');
    expect(out).not.toContain('Cache writes:');
  });

  it('uses the injected token formatter', () => {
    const commaFmt = (n: number) => n.toLocaleString('en-US');
    const out = formatStatsReport({
      totals: { requestCount: 1, totalTokens: 12345, totalPromptTokens: 10000, totalCompletionTokens: 2345, estimatedCost: 0 },
      breakdown: [],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: commaFmt,
    });
    expect(out).toContain('Tokens: 12,345 total');
  });

  it('formats pricing rows to 3 decimal places', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: [{ model: 'x', inputPer1M: 3.14159, outputPer1M: 6.28318 }],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('| x | $3.142 | $6.283 |');
  });

  // Claude Haiku 5.5 is priced by prompt length: the table quotes both rates,
  // or it would show only the one most requests pay.
  it('adds a row for the long-prompt rate of a model that has one, and for no other', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: [
        { model: 'tiered', inputPer1M: 0.1, outputPer1M: 0.5, longPrompt: { overTokens: 100_000, inputPer1M: 0.5, outputPer1M: 2.5 } },
        { model: 'flat', inputPer1M: 2, outputPer1M: 10 },
      ],
      currentProvider: 'anthropic',
      fmt: idFmt,
    });
    const rows = out.split('\n').filter((l) => l.startsWith('| ') && l !== '| Model | Input | Output |');
    expect(rows).toEqual([
      '| tiered | $0.100 | $0.500 |',
      '| tiered · prompt over 100K tokens | $0.500 | $2.500 |',
      '| flat | $2.000 | $10.000 |',
    ]);
  });

  it('handles an empty pricing table', () => {
    const out = formatStatsReport({
      totals: emptyTotals,
      breakdown: [],
      cache: emptyCache,
      pricing: [],
      currentProvider: 'openai',
      fmt: idFmt,
    });
    expect(out).toContain('### Pricing (per 1M tokens)');
    expect(out).toContain('| Model | Input | Output |');
    // No data rows beyond the header.
    const tableRows = out.split('\n').filter((l) => l.startsWith('| ') && l !== '| Model | Input | Output |' && l !== '|---|---|---|');
    expect(tableRows).toHaveLength(0);
  });
});

// ─── parsePromptArgs ──────────────────────────────────────────────────────────
import { parsePromptArgs } from './helpers';

describe('parsePromptArgs', () => {
  it('parses key=value tokens', () => {
    expect(parsePromptArgs(['k1=v1', 'k2=v2'])).toEqual({ k1: 'v1', k2: 'v2' });
  });

  it('parses a single token', () => {
    expect(parsePromptArgs(['only=me'])).toEqual({ only: 'me' });
  });

  it('returns an empty object for no tokens', () => {
    expect(parsePromptArgs([])).toEqual({});
  });

  it('skips tokens without an =', () => {
    expect(parsePromptArgs(['nope', 'k=v'])).toEqual({ k: 'v' });
  });

  it('skips tokens with = at position 0', () => {
    expect(parsePromptArgs(['=val', 'k=v'])).toEqual({ k: 'v' });
  });

  it('captures values containing =', () => {
    expect(parsePromptArgs(['url=http://x?a=b'])).toEqual({ url: 'http://x?a=b' });
  });

  it('allows empty values', () => {
    expect(parsePromptArgs(['k='])).toEqual({ k: '' });
  });

  it('last value wins on duplicate keys', () => {
    expect(parsePromptArgs(['k=1', 'k=2'])).toEqual({ k: '2' });
  });
});

// ─── pluralTools ──────────────────────────────────────────────────────────────
import { pluralTools } from './helpers';

describe('pluralTools', () => {
  it('returns "tool" for 1', () => {
    expect(pluralTools(1)).toBe('tool');
  });
  it('returns "tools" for 0', () => {
    expect(pluralTools(0)).toBe('tools');
  });
  it('returns "tools" for 2+', () => {
    expect(pluralTools(2)).toBe('tools');
    expect(pluralTools(100)).toBe('tools');
  });
});

// ─── groupToolsByServer ───────────────────────────────────────────────────────
import { groupToolsByServer } from './helpers';

describe('groupToolsByServer', () => {
  it('returns an empty array for no tools', () => {
    expect(groupToolsByServer([])).toEqual([]);
  });

  it('groups tools by serverName', () => {
    const tools = [
      { serverName: 'a', x: 1 },
      { serverName: 'b', x: 2 },
      { serverName: 'a', x: 3 },
    ];
    const out = groupToolsByServer(tools);
    expect(out).toHaveLength(2);
    expect(out[0].serverName).toBe('a');
    expect(out[0].serverTools).toEqual([{ serverName: 'a', x: 1 }, { serverName: 'a', x: 3 }]);
    expect(out[1].serverName).toBe('b');
    expect(out[1].serverTools).toEqual([{ serverName: 'b', x: 2 }]);
  });

  it('preserves first-seen order', () => {
    const tools = [
      { serverName: 'z' },
      { serverName: 'a' },
      { serverName: 'z' },
    ];
    const out = groupToolsByServer(tools);
    expect(out.map((g) => g.serverName)).toEqual(['z', 'a']);
  });

  it('keeps a single server as one group', () => {
    const tools = [{ serverName: 'only' }, { serverName: 'only' }];
    expect(groupToolsByServer(tools)).toHaveLength(1);
    expect(out0(tools).serverTools).toHaveLength(2);
  });
});
const out0 = <T extends { serverName: string }>(t: T[]) => groupToolsByServer(t)[0];

// ─── formatMcpServerList ──────────────────────────────────────────────────────
import { formatMcpServerList } from './helpers';

describe('formatMcpServerList', () => {
  it('shows the empty-state message when there are no tools and no errors', () => {
    const out = formatMcpServerList([], []);
    expect(out).toContain('_No MCP servers connected to this session._');
    expect(out).toContain('/mcp add');
    expect(out).toContain('/mcp install');
  });

  it('lists servers and their tools', () => {
    const tools = [
      { serverName: 'fs', agentName: 'read_file', description: 'Reads a file' },
      { serverName: 'fs', agentName: 'write_file' },
      { serverName: 'git', agentName: 'git_status' },
    ];
    const out = formatMcpServerList(tools, []);
    expect(out).toContain('## MCP servers');
    expect(out).toContain('**fs** — 2 tools');
    expect(out).toContain('- `read_file` — Reads a file');
    expect(out).toContain('- `write_file`');
    expect(out).toContain('**git** — 1 tool');
    expect(out).toContain('- `git_status`');
  });

  it('uses singular "tool" for a single tool', () => {
    const tools = [{ serverName: 'x', agentName: 't' }];
    expect(formatMcpServerList(tools, [])).toContain('**x** — 1 tool');
  });

  it('lists failed servers', () => {
    const errors = [{ server: 'broken', error: 'ENOENT' }];
    const out = formatMcpServerList([], errors);
    expect(out).toContain('### Failed servers');
    expect(out).toContain('**broken** — `ENOENT`');
  });

  it('shows both tools and errors when both are present', () => {
    const tools = [{ serverName: 'ok', agentName: 't' }];
    const errors = [{ server: 'bad', error: 'x' }];
    const out = formatMcpServerList(tools, errors);
    expect(out).toContain('**ok**');
    expect(out).toContain('### Failed servers');
  });
});

// ─── formatMcpReloadReport ────────────────────────────────────────────────────
import { formatMcpReloadReport } from './helpers';

describe('formatMcpReloadReport', () => {
  it('shows the tool and server counts', () => {
    const out = formatMcpReloadReport(5, 2, []);
    expect(out).toContain('## MCP reloaded');
    expect(out).toContain('**5** tools from **2** servers.');
  });

  it('uses singular forms for 1', () => {
    const out = formatMcpReloadReport(1, 1, []);
    expect(out).toContain('**1** tool from **1** server.');
  });

  it('lists failed servers', () => {
    const out = formatMcpReloadReport(1, 2, [{ server: 'bad', error: 'boom' }]);
    expect(out).toContain('### Failed servers');
    expect(out).toContain('**bad** — `boom`');
  });

  it('omits the failed-servers section when there are no errors', () => {
    expect(formatMcpReloadReport(1, 1, [])).not.toContain('### Failed servers');
  });
});

// ─── formatMcpResourcesList ───────────────────────────────────────────────────
import { formatMcpResourcesList } from './helpers';

describe('formatMcpResourcesList', () => {
  it('shows the empty-state message when there are no groups', () => {
    expect(formatMcpResourcesList([])).toBe('_No MCP server in this session exposes resources._');
  });

  it('lists resources with their URI, name, mime, and description', () => {
    const groups = [
      {
        serverName: 'fs',
        resources: [
          { uri: 'file:///a', name: 'A', mimeType: 'text/plain', description: 'The A file' },
          { uri: 'file:///b' },
        ],
      },
    ];
    const out = formatMcpResourcesList(groups);
    expect(out).toContain('## MCP resources');
    expect(out).toContain('**fs** — 2 resources');
    expect(out).toContain('- A — `file:///a` (text/plain) — The A file');
    expect(out).toContain('- `file:///b`');
    expect(out).toContain('Read one with `/mcp read <uri>`.');
  });

  it('uses singular "resource" for one', () => {
    const out = formatMcpResourcesList([{ serverName: 'x', resources: [{ uri: 'u' }] }]);
    expect(out).toContain('**x** — 1 resource');
  });
});

// ─── formatMcpResourceRead ────────────────────────────────────────────────────
import { formatMcpResourceRead } from './helpers';

describe('formatMcpResourceRead', () => {
  it('shows the empty-state message when contents is empty', () => {
    expect(formatMcpResourceRead('file:///x', [])).toBe('_No content returned for `file:///x`._');
  });

  it('renders text content in a fenced block', () => {
    const out = formatMcpResourceRead('file:///x', [{ text: 'hello' }]);
    expect(out).toContain('## Resource: `file:///x`');
    expect(out).toContain('```\nhello\n```');
  });

  it('uses the json fence when mimeType includes json', () => {
    const out = formatMcpResourceRead('u', [{ text: '{}', mimeType: 'application/json' }]);
    expect(out).toContain('```json\n{}\n```');
  });

  it('uses the markdown fence when mimeType includes markdown', () => {
    const out = formatMcpResourceRead('u', [{ text: '# hi', mimeType: 'text/markdown' }]);
    expect(out).toContain('```markdown\n# hi\n```');
  });

  it('renders blobs as a non-rendered note', () => {
    const out = formatMcpResourceRead('u', [{ blob: 'AAAA', mimeType: 'image/png' }]);
    expect(out).toContain('(image/png blob, 4 base64 chars — not rendered)');
  });

  it('defaults blob mime to "binary"', () => {
    const out = formatMcpResourceRead('u', [{ blob: 'QQ==' }]);
    expect(out).toContain('(binary blob, 4 base64 chars — not rendered)');
  });
});

// ─── formatMcpPromptsList ─────────────────────────────────────────────────────
import { formatMcpPromptsList } from './helpers';

describe('formatMcpPromptsList', () => {
  it('shows the empty-state message when there are no groups', () => {
    expect(formatMcpPromptsList([])).toBe('_No MCP server in this session exposes prompt templates._');
  });

  it('lists prompts with their arguments', () => {
    const groups = [
      {
        serverName: 'git',
        prompts: [
          {
            name: 'commit',
            description: 'Make a commit',
            arguments: [
              { name: 'msg', required: true },
              { name: 'scope' },
            ],
          },
        ],
      },
    ];
    const out = formatMcpPromptsList(groups);
    expect(out).toContain('## MCP prompt templates');
    expect(out).toContain('**git** — 1 prompt');
    expect(out).toContain('- `commit` (msg, [scope]) — Make a commit');
  });

  it('omits the arg list when there are no arguments', () => {
    const out = formatMcpPromptsList([{ serverName: 'x', prompts: [{ name: 'p' }] }]);
    expect(out).toContain('- `p`');
    expect(out).not.toContain('(');
  });

  it('uses singular "prompt" for one', () => {
    const out = formatMcpPromptsList([{ serverName: 'x', prompts: [{ name: 'p' }] }]);
    expect(out).toContain('**x** — 1 prompt');
  });
});

// ─── formatMcpPromptResult ────────────────────────────────────────────────────
import { formatMcpPromptResult } from './helpers';

describe('formatMcpPromptResult', () => {
  it('renders the header and message list', () => {
    const out = formatMcpPromptResult('srv', 'greet', 'A greeting', [
      { role: 'user', content: { text: 'hi' } },
      { role: 'assistant', content: { text: 'hello' } },
    ]);
    expect(out).toContain('## Prompt `srv/greet`');
    expect(out).toContain('_A greeting_');
    expect(out).toContain('**user:** hi');
    expect(out).toContain('**assistant:** hello');
  });

  it('omits the description line when description is undefined', () => {
    const out = formatMcpPromptResult('s', 'n', undefined, [{ role: 'user', content: { text: 'x' } }]);
    expect(out).not.toContain('_undefined_');
    expect(out).toContain('**user:** x');
  });

  it('falls back to JSON when content.text is not a string', () => {
    const out = formatMcpPromptResult('s', 'n', undefined, [
      { role: 'user', content: { foo: 'bar' } as unknown as { text?: string } },
    ]);
    expect(out).toContain('**user:** {"foo":"bar"}');
  });

  it('trims trailing blank lines', () => {
    const out = formatMcpPromptResult('s', 'n', undefined, [{ role: 'user', content: { text: 'x' } }]);
    expect(out.endsWith('x')).toBe(true);
  });
});

// ─── formatCloudSessionLabel ──────────────────────────────────────────────────
import { formatCloudSessionLabel } from './helpers';

describe('formatCloudSessionLabel', () => {
  const base = {
    sessionId: 'abc123def456',
    updatedAt: '2024-01-15T10:00:00Z',
    messageCount: 12,
  };

  it('uses the sessionName when present', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: 'My Session', projectName: null });
    expect(out.startsWith('My Session')).toBe(true);
  });

  it('falls back to the first 8 chars of sessionId when sessionName is null', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: null, projectName: null });
    expect(out.startsWith('abc123de')).toBe(true);
  });

  it('includes the message count', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: 's', projectName: null });
    expect(out).toContain('12 msg');
  });

  it('appends the project tag when projectName is set', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: 's', projectName: 'myproj' });
    expect(out).toContain('· myproj');
  });

  it('omits the project tag when projectName is null', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: 's', projectName: null });
    expect(out).not.toMatch(/· myproj/);
  });

  it('formats the date as "Mon D"', () => {
    const out = formatCloudSessionLabel({ ...base, sessionName: 's', projectName: null });
    // Jan 15 2024 → "Jan 15"
    expect(out).toContain('Jan 15');
  });
});

// ─── formatMeSyncReport ───────────────────────────────────────────────────────
import { formatMeSyncReport, formatUndoAllReport } from './helpers';
import type { FailedSync, SyncFailure, SyncResult } from '../../utils/codeepCloud';

describe('formatMeSyncReport', () => {
  const moved: SyncResult = { ok: true, count: 1, removed: 0 };
  const nothing: SyncResult = { ok: true, count: 0, removed: 0 };
  // describeSyncFailure takes the whole failure since 3.5c4a (a refused redirect carries its refusal): the fake takes it too, same words
  const failed = (reason: Exclude<SyncFailure, 'redirected'>): SyncResult => ({ ok: false, reason });
  const describe_ = (failure: FailedSync) => `because ${failure.reason}`;

  it('shows both push and pull lines on full success', () => {
    const out = formatMeSyncReport(moved, moved, describe_);
    expect(out).toContain('✓ Profile pushed to the dashboard');
    expect(out).toContain('✓ Profile pulled to this machine');
  });

  it('shows only the push line when nothing was pulled', () => {
    const out = formatMeSyncReport(moved, nothing, describe_);
    expect(out).toContain('✓ Profile pushed to the dashboard');
    expect(out).not.toContain('pulled');
    expect(out).not.toContain('✗');
  });

  it('shows the empty-state hint when there is no profile anywhere', () => {
    const out = formatMeSyncReport(nothing, nothing, describe_);
    expect(out).toContain('Nothing to sync yet');
    expect(out).not.toContain('✗');
  });

  it('reports a failed push with its reason instead of asking for /me init', () => {
    for (const pulled of [failed('unreachable'), nothing]) {
      const out = formatMeSyncReport(failed('rejected'), pulled, describe_);
      expect(out).toContain('✗ Could not push your profile to the dashboard — because rejected');
      expect(out).not.toContain('/me init');
    }
  });

  it('reports a failed pull with its reason even with nothing to push', () => {
    const out = formatMeSyncReport(nothing, failed('unreachable'), describe_);
    expect(out).toContain('✗ Could not fetch your profile from the dashboard — because unreachable');
    expect(out).not.toContain('✗ Could not push');
    expect(out).not.toContain('Nothing to sync yet');
  });

  it('includes the header', () => {
    expect(formatMeSyncReport(moved, moved, describe_)).toContain('## Profile sync');
  });
});

// ─── formatUndoAllReport ──────────────────────────────────────────────────────

describe('formatUndoAllReport', () => {
  it('lists every action, including the ones that could not be undone', () => {
    const out = formatUndoAllReport({
      success: true,
      results: ['Cannot undo command: npm test', 'Restored: /p/a.ts'],
    });
    expect(out).toBe('## Undo all\n\n- Cannot undo command: npm test\n- Restored: /p/a.ts');
  });

  it('says nothing was undone when no action could be', () => {
    const out = formatUndoAllReport({ success: false, results: ['Cannot undo command: a', 'Cannot undo command: b'] });
    expect(out.startsWith('## Nothing was undone')).toBe(true);
  });

  it('handles an empty result', () => {
    expect(formatUndoAllReport({ success: false, results: [] })).toBe('Nothing to undo');
  });
});

// ─── formatMeLearnResult ──────────────────────────────────────────────────────
import { formatMeLearnResult } from './helpers';

describe('formatMeLearnResult', () => {
  it('renders the "updated" message when facts were written', () => {
    const out = formatMeLearnResult('global', '~/.codeep/profile.learned.md', { updated: true, facts: '- likes TS' });
    expect(out).toContain('Updated your global learned profile');
    expect(out).toContain('~/.codeep/profile.learned.md');
    expect(out).toContain('- likes TS');
    expect(out).toContain('/me forget');
  });

  it('renders the "no changes" message when already covered', () => {
    const out = formatMeLearnResult('project', '.codeep/profile.learned.md', { updated: false, facts: '- x' });
    expect(out).toContain('No changes');
    expect(out).toContain('project');
    expect(out).toContain('- x');
  });
});

// ─── formatMeInitResult ───────────────────────────────────────────────────────
import { formatMeInitResult } from './helpers';

describe('formatMeInitResult', () => {
  it('renders the "created" message', () => {
    const out = formatMeInitResult('global', { created: true, path: '~/.codeep/profile.md' });
    expect(out).toContain('Created global profile');
    expect(out).toContain('~/.codeep/profile.md');
  });

  it('renders the "already exists" message for global scope', () => {
    const out = formatMeInitResult('global', { created: false, path: '~/.codeep/profile.md' });
    expect(out).toContain('Global profile already exists');
  });

  it('renders the "already exists" message for project scope', () => {
    const out = formatMeInitResult('project', { created: false, path: '.codeep/profile.md' });
    expect(out).toContain('Project profile already exists');
  });
});

// ─── formatSkillsShow ─────────────────────────────────────────────────────────
import { formatSkillsShow } from './helpers';

describe('formatSkillsShow', () => {
  it('renders the bundle detail view', () => {
    const out = formatSkillsShow({ name: 'commit', description: 'Commits changes', source: 'builtin', body: 'Run git commit' });
    expect(out).toContain('# commit');
    expect(out).toContain('_Commits changes_');
    expect(out).toContain('**Source:** builtin');
    expect(out).toContain('---');
    expect(out).toContain('Run git commit');
  });
});

// ─── formatSkillsBrowseEmpty ──────────────────────────────────────────────────
import { formatSkillsBrowseEmpty } from './helpers';

describe('formatSkillsBrowseEmpty', () => {
  it('shows the "no matches" message when a query is given', () => {
    expect(formatSkillsBrowseEmpty('git')).toBe('_No public skills matching "git"._');
  });

  it('shows the generic empty message when no query', () => {
    expect(formatSkillsBrowseEmpty('')).toBe('_No public skills published yet._');
  });
});

// ─── formatSkillsPublishResult ────────────────────────────────────────────────
import { formatSkillsPublishResult } from './helpers';

describe('formatSkillsPublishResult', () => {
  it('includes the slug and visibility', () => {
    const out = formatSkillsPublishResult('myskill', true, 'alice');
    expect(out).toContain('`myskill`');
    expect(out).toContain('public');
    expect(out).toContain('/skills install alice/myskill');
  });

  it('uses "private" when isPublic is false', () => {
    expect(formatSkillsPublishResult('s', false, 'bob')).toContain('private');
  });

  it('falls back to "<you>" when owner is undefined', () => {
    expect(formatSkillsPublishResult('s', true, undefined)).toContain('<you>/s');
  });

  it('falls back to "<you>" when owner is null', () => {
    expect(formatSkillsPublishResult('s', true, null)).toContain('<you>/s');
  });
});
