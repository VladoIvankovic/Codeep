/**
 * The knowledge corpus of step 3.3b (B0): what the CLI SHOWS and DECIDES about a model, case by case.
 *
 * "Knowledge about a model" is the context window, the price and cache rates, the cost of a call, the report of a
 * session, the flat-fee flag of a provider and the replacement of a retired model id. A case is (kind, provider, model,
 * scenario). Running it feeds synthetic, invented usage records into an isolated record scope and asks the REAL callers
 * (`/usage` and `/usage --detail` through handleCommand, `/rewind`, `applyProfile`, the personality functions, the
 * startup of config/index.ts, `formatModelCost`) plus the facade (knowledgeFacade.ts) for the functions that have no
 * exported caller. The answer is a flat map of CELLS (numbers, short texts, report texts). knowledge.json holds the
 * cells recorded from the 3.14.0 code (HEAD 1b48926); knowledge.test.ts compares the live cells with them.
 *
 * Numbers are compared with a relative tolerance of 1e-12 (the new code multiplies in another order: last-bit
 * differences are not behaviour; every printed figure is still compared as text). A long text is stored in full for the
 * cases with `full: 1` and as a hash for the others (a hash that differs while every number of the case is equal is a
 * failure; when the numbers differ the text is explained by the same allowance).
 *
 * What the matrix leaves out on purpose (also in the 3.3b report): ids of another provider's vendor beyond four fixed
 * ones, the full product of scenarios on every model (the core models of each provider get all 14 scenarios, the rest
 * three), token counts that are not finite positive numbers, the Mac, the telegram text (agentExecution.run.test.ts and
 * costReport.test.ts hold the flat-fee filter of agentExecution.ts), the context warning of agent.ts (agent.test.ts).
 *
 * Nothing here calls a replaced old function by name: the facade does that for the pre-3.3b tree, and the callers do it
 * for themselves. It does import the oracle seams (`legacyCatalogueForGolden`, `legacyTokenTablesForGolden`) to
 * enumerate ids, which is why enumeration works only while those exist (record mode, and the allowance list).
 */
import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { formatModelCost } from '../../renderer/commands/helpers';
import { applyProfile, config } from '../../config/index';
import type { Profile } from '../../config/index';
import { isPersonalityModelPreferenceValid, resolvePersonalityRuntimeModel } from '../../utils/personalities';
import type { Personality } from '../../utils/personalities';
import { createTokenScope, legacyTokenTablesForGolden, recordTokenUsage, runWithTokenScope } from '../../utils/tokenTracker';
import { legacyCatalogueForGolden } from '../../config/providers';
import { facade } from './knowledgeFacade';

export type Kind = 'cost' | 'mixed' | 'context' | 'flat' | 'pricing' | 'profile' | 'rewind' | 'persona' | 'startup';

export interface KSpec {
  kind: Kind;
  provider: string;
  model: string;
  /** Informational class of the pair (own, retired, canonical, foreign, unknown, degenerate, prototype, ...); allowances do not trust it. */
  cls: string;
  scenario: string;
  /** 1: the report texts of this case are stored in full. */
  full: 0 | 1;
}

export const keyOf = (s: KSpec): string => JSON.stringify([s.kind, s.provider, s.model, s.cls, s.scenario, s.full]);
export function specOf(key: string): KSpec {
  const [kind, provider, model, cls, scenario, full] = JSON.parse(key) as [Kind, string, string, string, string, 0 | 1];
  return { kind, provider, model, cls, scenario, full };
}

/** A cell value after normalisation: JSON-safe, no NaN, no function. */
export type Cells = Record<string, unknown>;

// ---------------------------------------------------------------- normalisation and comparison

export function norm(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (typeof value === 'function') return '<function>';
  if (Array.isArray(value)) return value.map(norm);
  if (value !== null && typeof value === 'object') return '<object>';
  return value === undefined ? '<undefined>' : value;
}

const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 10);

/**
 * A report text as the corpus stores it, in two cells: `name`, the text with every money figure of the report (a `$` and
 * exactly four decimals, the `toFixed(4)` the reports print) replaced by `$#` (whole for the cases with `full`, else a
 * hash), and `name$`, the figures as numbers. The figures are compared with a tolerance of one unit of the last printed
 * digit: the new code multiplies in another order than 3.14.0, a cost of exactly $0.01075 can round to $0.0108 in one and
 * to $0.0107 in the other, and that is float noise at a decimal boundary, not a changed text. Everything else in the text
 * (words, layout, token counts, ratios, every figure with another number of decimals) is compared exactly.
 */
const MONEY = /\$(-?\d+\.\d{4})(?!\d)/g;
function putText(cells: Cells, name: string, text: string, full: boolean): void {
  const figures: number[] = [];
  const skeleton = text.replace(MONEY, (_all, figure: string) => { figures.push(Number(figure)); return '$#'; });
  cells[name] = full ? skeleton : { h: hash(skeleton) };
  cells[`${name}$`] = figures;
}

export function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix] = '[]';
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    for (const k of Object.keys(value)) flatten((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = value;
  }
  return out;
}

export const sameValue = (a: unknown, b: unknown, field = ''): boolean => {
  if (typeof a === 'number' && typeof b === 'number') {
    // a printed money figure: one unit of the fourth decimal (see putText)
    if (/\$\[\d+\]$/.test(field)) return Math.abs(a - b) <= 1.01e-4;
    return Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
};

export interface CellDifference {
  key: string;
  spec: KSpec;
  field: string;
  old: unknown;
  new: unknown;
  oldCells: Cells;
  newCells: Cells;
}

/** Turns the live cells into the form the recorded ones have: a recorded hash replaces the live text. */
function conform(recorded: Cells, live: Cells): Cells {
  const out: Cells = { ...live };
  for (const [k, v] of Object.entries(recorded)) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && 'h' in (v as object) && typeof live[k] === 'string') out[k] = { h: hash(live[k] as string) };
  }
  return out;
}

export function differences(key: string, recorded: Cells, live: Cells): CellDifference[] {
  const spec = specOf(key);
  const a = flatten(recorded);
  const b = flatten(conform(recorded, live));
  const out: CellDifference[] = [];
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (!sameValue(a[field], b[field], field)) out.push({ key, spec, field, old: a[field] ?? '<absent>', new: b[field] ?? '<absent>', oldCells: recorded, newCells: live });
  }
  return out;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) out[k] = sortKeys((value as Record<string, unknown>)[k]);
    return out;
  }
  return value;
}
export const canonicalJson = (cells: Cells): string => JSON.stringify(sortKeys(cells));

// ---------------------------------------------------------------- harness set-up

const store: Record<string, unknown> = {};
const checkpointState: { checkpoint: unknown } = { checkpoint: null };
export { checkpointState };

/** Spies on `config` (reads fall through to the real store; WRITES go to a private map, so no file changes) and the ledger writer. */
export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? store[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => { store[key] = value; }) as never);
  return () => { getSpy.mockRestore(); setSpy.mockRestore(); };
}

function resetStore(values: Record<string, unknown> = {}): void {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, values);
}

// ---------------------------------------------------------------- usage scenarios

interface Rec { prompt: number; completion: number; read?: number; write?: number; reported?: number }
const usageOf = (r: Rec) => ({
  promptTokens: r.prompt,
  completionTokens: r.completion,
  totalTokens: r.prompt + r.completion,
  cacheReadTokens: r.read || undefined,
  cacheCreationTokens: r.write || undefined,
});

const PLAIN: Rec = { prompt: 50000, completion: 2000 };
/** Scenario name -> the records one case writes (all for the same provider and model). */
export const SCENARIOS: Readonly<Record<string, readonly Rec[]>> = {
  plain: [PLAIN],
  'cache-read': [{ prompt: 120000, completion: 5000, read: 80000 }],
  'cache-write': [{ prompt: 60000, completion: 3000, write: 40000 }],
  'cache-both': [{ prompt: 90000, completion: 5000, read: 50000, write: 10000 }],
  'long-below': [{ prompt: 99999, completion: 1000 }],
  'long-at': [{ prompt: 100000, completion: 1000 }],
  'long-above': [{ prompt: 100001, completion: 1000 }],
  'long-cached': [{ prompt: 150000, completion: 2000, read: 100000, write: 20000 }],
  // two requests of 60,000: 120,000 on the sum but each under the threshold (the tier is decided per record)
  'per-record': [{ prompt: 60000, completion: 1000 }, { prompt: 60000, completion: 1000 }],
  'rep-0': [{ ...PLAIN, reported: 0 }],
  'rep-pos': [{ ...PLAIN, reported: 0.0123 }],
  'rep-nan': [{ ...PLAIN, reported: Number.NaN }],
  'rep-neg': [{ ...PLAIN, reported: -0.5 }],
  'rep-inf': [{ ...PLAIN, reported: Number.POSITIVE_INFINITY }],
};
export const ALL_SCENARIOS = Object.keys(SCENARIOS);
export const SHORT_SCENARIOS = ['plain', 'cache-both', 'long-above'];
/** Scenarios whose report texts are stored in full. */
export const TEXT_SCENARIOS = ['plain', 'cache-both', 'long-above', 'rep-pos', 'rep-nan', 'rep-neg'];

interface MixRec { provider: string; model: string; rec: Rec }
const mix = (provider: string, model: string, rec: Rec): MixRec => ({ provider, model, rec });
/** Several providers in one scope. The spec's `provider` is the ACTIVE provider (`/usage` prints "free" for ollama). */
export const MIXES: Readonly<Record<string, readonly MixRec[]>> = {
  mix1: [
    mix('anthropic', 'claude-opus-5-5', { prompt: 90000, completion: 5000, read: 50000, write: 10000 }),
    mix('z.ai', 'glm-5.3', PLAIN),
    mix('ollama', 'llama3.2', { prompt: 1000, completion: 100 }),
    mix('openrouter', 'anthropic/claude-opus-5.5', { prompt: 2000, completion: 300, reported: 0.5 }),
    mix('anthropic', 'claude-haiku-5-5', { prompt: 100001, completion: 1000, read: 20000 }),
    mix('no-such-provider', 'gpt-5.5', { prompt: 10000, completion: 1000 }),
    mix('anthropic', 'claude-opus-5-5', { prompt: 10000, completion: 500 }),
  ],
  'mix-flat': [
    mix('z.ai', 'glm-5.3', { prompt: 80000, completion: 3000, read: 40000, write: 5000 }),
    mix('kimi', 'k3', { prompt: 60000, completion: 2000, read: 30000 }),
    mix('qwen-token-plan', 'qwen3.8-max', PLAIN),
  ],
  'mix-rates': [
    mix('deepseek', 'deepseek-v4-pro', { prompt: 70000, completion: 2000, read: 50000, write: 5000 }),
    mix('kimi-api', 'kimi-k3', { prompt: 70000, completion: 2000, read: 40000, write: 8000 }),
    mix('qwen-api', 'qwen3.8-max', { prompt: 60000, completion: 1000, read: 30000 }),
    mix('anthropic', 'claude-opus-5-5', { prompt: 60000, completion: 1000, read: 30000, write: 10000 }),
    mix('openai', 'gpt-5.5', { prompt: 60000, completion: 1000, read: 20000, write: 10000 }),
    mix('z.ai-api', 'glm-5.3', { prompt: 60000, completion: 1000, read: 20000 }),
  ],
  'mix-unpriced': [
    mix('anthropic', 'claude-opus-5-5', PLAIN),
    mix('anthropic', 'zzz-no-such-model', PLAIN),
    mix('openai', 'gpt-5.5', PLAIN),
    mix('custom', 'my-model', PLAIN),
  ],
  'mix-free': [mix('ollama', 'llama3.2', PLAIN), mix('ollama', 'qwen3', { prompt: 3000, completion: 200 })],
};
export const MIX_ACTIVE: Readonly<Record<string, readonly string[]>> = {
  mix1: ['anthropic', 'ollama', 'z.ai'],
  'mix-flat': ['z.ai'],
  'mix-rates': ['anthropic'],
  'mix-unpriced': ['anthropic'],
  'mix-free': ['ollama'],
};
const MIX_STARTS = [0, 1, 2, 6, 7, 99, -1];

// ---------------------------------------------------------------- running a case

const rows = (list: readonly object[]): unknown[] =>
  list.map((b) => {
    const r = b as Record<string, unknown>;
    return norm([r.provider, r.model, r.promptTokens, r.completionTokens, r.cacheCreationTokens, r.cacheReadTokens, r.estimatedCost, r.longPromptRequests ?? '<absent>']);
  });

/** Runs `fn`; a thrown error becomes the cell `throw: <message>` (the 3.x code throws for some prototype-named ids; that is data, not a crash of the corpus). */
function attempt<T>(fn: () => T): T | string {
  try {
    return fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 100)}`;
  }
}
async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try {
    return await fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 100)}`;
  }
}

/** Short, readable keys (the corpus is large): the fields of getCacheStats() and getSessionStats(). */
const CACHE_KEYS: Readonly<Record<string, string>> = {
  cacheCreationTokens: 'create', cacheReadTokens: 'read', estimatedSavingsUsd: 'savings', hasFlatFeeCacheUsage: 'hasFlat',
  isEntirelyFlatFeeCache: 'allFlat', cacheReadRates: 'readRates', cacheWriteRates: 'writeRates',
};
const SESSION_KEYS: Readonly<Record<string, string>> = {
  totalPromptTokens: 'prompt', totalCompletionTokens: 'completion', totalTokens: 'total', requestCount: 'requests', estimatedCost: 'cost',
  billableCost: 'billable', hasFlatFeeUsage: 'hasFlat', totalCacheCreationTokens: 'create', totalCacheReadTokens: 'read',
};
/** The object with its keys renamed; a key that is not in the table keeps its name (so a new field cannot go unseen). */
function renamed(value: object, names: Readonly<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[names[k] ?? k] = norm(v);
  return out;
}

function statsCells(): Cells {
  return {
    cache: attempt(() => renamed(facade.getCacheStats(), CACHE_KEYS)),
    session: attempt(() => renamed(facade.getSessionStats(), SESSION_KEYS)),
  };
}

const PRICING_HEADER = '\n### Pricing (per 1M tokens)';

function usageContext() {
  const messages: string[] = [];
  const notices: string[] = [];
  const app = {
    notify: (m: string) => { notices.push(m); },
    notifyWarn: (m: string) => { notices.push(m); },
    addMessage: (m: { content: string }) => { messages.push(m.content); },
    getMessages: () => [],
    setMessages: () => {},
  };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, messages, notices };
}

function write(rec: MixRec): void {
  recordTokenUsage(usageOf(rec.rec), rec.model, rec.provider, rec.rec.reported);
}

async function runUsage(spec: KSpec, records: readonly MixRec[], starts: readonly number[]): Promise<Cells> {
  resetStore({ provider: spec.provider });
  return runWithTokenScope(createTokenScope(), async () => {
    for (const r of records) write(r);
    const cells: Cells = {};
    for (const s of starts) cells[`bd${s}`] = attempt(() => rows(facade.getCostBreakdown(s)));
    Object.assign(cells, statsCells());
    const direct = attempt(() => facade.formatCostReport());
    const { ctx, messages } = usageContext();
    cells.command = await attemptAsync(async () => { await handleCommand('usage', ['--detail'], ctx); return 'ok'; });
    // messages[0] is the ledger of the day (time-dependent, not knowledge about a model)
    const report = messages[1] ?? '<missing>';
    const detail = messages[2] ?? '<missing>';
    const at = detail.indexOf(PRICING_HEADER);
    cells.messages = messages.length;
    putText(cells, 'report', report, spec.full === 1);
    // formatCostReport() called through the facade is the text `/usage` printed
    cells.directIsReport = direct === report;
    putText(cells, 'detail', at >= 0 ? detail.slice(0, at) : detail, spec.full === 1);
    cells.hasPricingHeader = at >= 0;
    return cells;
  });
}

async function runPricing(spec: KSpec): Promise<Cells> {
  resetStore({ provider: spec.provider });
  return runWithTokenScope(createTokenScope(), async () => {
    const { ctx, messages } = usageContext();
    const ended = await attemptAsync(async () => { await handleCommand('usage', ['--detail'], ctx); return 'ok'; });
    const detail = messages[2] ?? '';
    const at = detail.indexOf(PRICING_HEADER);
    return { command: ended, pricing: at >= 0 ? detail.slice(at + PRICING_HEADER.length).split('\n').filter((l) => l !== '') : ['<no pricing section>'] };
  });
}

const personality = (providerId: string, model: string): Personality =>
  ({ name: 'bot', displayName: 'Bot', structured: true, modelPreference: `${providerId}/${model}` } as unknown as Personality);

const PROFILE_BASE = {
  name: 'p', createdAt: '2026-11-05T00:00:00.000Z', protocol: 'openai', temperature: 0.7, maxTokens: 32768, language: 'en',
  agentMode: 'off', agentConfirmation: 'dangerous', agentAutoCommit: false,
} as const;

async function runReplacement(spec: KSpec): Promise<Cells> {
  switch (spec.kind) {
    case 'profile': {
      resetStore({ provider: 'anthropic', model: 'before' });
      applyProfile({ ...PROFILE_BASE, provider: spec.provider, model: spec.model } as Profile);
      return { model: norm(store.model), provider: norm(store.provider) };
    }
    case 'rewind': {
      // scenario: `same` (the checkpoint's provider is the active one), `switch` (another one), `unknown` (the checkpoint names a provider that does not exist)
      const active = spec.scenario === 'same' ? spec.provider : spec.provider === 'z.ai' ? 'anthropic' : 'z.ai';
      resetStore({ provider: active, model: 'before' });
      checkpointState.checkpoint = { id: 'ck-2026-11-05-abcdef12', createdAt: 'x', sessionId: 's', provider: spec.provider, model: spec.model, messages: [], filesTouched: [] };
      const { ctx, messages } = usageContext();
      await handleCommand('rewind', ['ck-2026-11-05-abcdef12'], ctx);
      const text = messages[0] ?? '<no message>';
      const at = text.indexOf('Provider:');
      return { model: norm(store.model), provider: norm(store.provider), shown: at >= 0 ? text.slice(at).split('\n')[0] : text };
    }
    case 'persona': {
      const bot = personality(spec.provider, spec.model);
      const runtime = resolvePersonalityRuntimeModel(bot, { providerId: 'anthropic', model: 'x', protocol: 'anthropic' });
      return { valid: isPersonalityModelPreferenceValid(bot), runtime: norm(runtime === null ? null : [runtime.providerId, runtime.model, runtime.protocol]) };
    }
    default:
      throw new Error(`not a replacement kind: ${spec.kind}`);
  }
}

/** The startup migration of config/index.ts, as it runs for real: the module is loaded fresh over a config.json that holds the pair. */
async function runStartup(spec: KSpec): Promise<Cells> {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'codeep-know-startup-'));
  const saved = process.env.CODEEP_CONFIG_DIR;
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ migrationVersion: 4, provider: spec.provider, model: spec.model }));
    process.env.CODEEP_CONFIG_DIR = dir;
    // the test file mocks config/index (saveSession); the fresh load must be the real module
    vi.doUnmock('../../config/index');
    vi.resetModules();
    const fresh = await import('../../config/index');
    // step 3.6a O9: the replacement of a retired model runs once the source is chosen (reloadProviders), no longer at the import; with no file there, the built-in set
    await (await import('../../config/providerReload')).reloadProviders(join(dir, 'providers.json'), { reconcile: false });
    return { model: norm(fresh.config.get('model')), provider: norm(fresh.config.get('provider')) };
  } finally {
    if (saved === undefined) delete process.env.CODEEP_CONFIG_DIR;
    else process.env.CODEEP_CONFIG_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runCase(spec: KSpec): Promise<Cells> {
  switch (spec.kind) {
    case 'cost':
      return runUsage(spec, (SCENARIOS[spec.scenario] ?? []).map((rec) => mix(spec.provider, spec.model, rec)), [0, 1, 99]);
    case 'mixed':
      return runUsage(spec, MIXES[spec.scenario] ?? [], MIX_STARTS);
    case 'context':
      return { ctx: attempt(() => norm(facade.contextWindow(spec.provider, spec.model))) };
    case 'flat':
      return {
        flat: attempt(() => facade.isFlat(spec.provider)),
        costZero: attempt(() => formatModelCost(spec.provider, 0)),
        costPositive: attempt(() => formatModelCost(spec.provider, 0.5)),
      };
    case 'pricing':
      return runPricing(spec);
    case 'startup': {
      const r = await attemptAsync(() => runStartup(spec));
      return typeof r === 'string' ? { thrown: r } : r;
    }
    default: {
      const r = await attemptAsync(() => runReplacement(spec));
      return typeof r === 'string' ? { thrown: r } : r;
    }
  }
}

// ---------------------------------------------------------------- the matrix (record mode, allowance list)

export const CAT = legacyCatalogueForGolden();
export const TABLES = legacyTokenTablesForGolden();
export const PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);
export const EXTRA_PROVIDERS: readonly string[] = ['no-such-provider', 'Z.AI-API', 'anthropic ', 'constructor', '__proto__', 'toString'];
export const PROTOTYPE_NAMES: readonly string[] = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
export const FOREIGN_IDS: readonly string[] = ['claude-opus-5-5', 'gpt-5.5', 'glm-5.3', 'kimi-k3'];

export function visibleIds(providerId: string): string[] {
  return (CAT.providers[providerId]?.models ?? []).map((m) => m.id);
}
export function retiredIds(providerId: string): string[] {
  return Object.keys(CAT.retired[providerId] ?? {});
}

const upper = (id: string): string => id.toUpperCase();

/** Ids tried for a provider, with a class label each. Order and content are deterministic. */
export function modelsOf(providerId: string): Array<{ model: string; cls: string }> {
  const out: Array<{ model: string; cls: string }> = [];
  const seen = new Set<string>();
  const add = (model: string, cls: string) => { if (!seen.has(model)) { seen.add(model); out.push({ model, cls }); } };
  const visible = visibleIds(providerId);
  const retired = retiredIds(providerId);
  visible.slice(0, 5).forEach((m) => add(m, 'own'));
  retired.slice(0, 2).forEach((m) => add(m, 'retired'));
  const base = visible[0] ?? retired[0];
  if (base) { add(upper(base), 'canonical'); add(`acme/${base}`, 'canonical'); add(`${base}-20261001`, 'dated'); }
  for (const f of FOREIGN_IDS) add(f, 'foreign');
  add('zzz-no-such-model', 'unknown');
  add('', 'degenerate');
  for (const p of PROTOTYPE_NAMES) add(p, 'prototype');
  return out;
}

export function enumerateCases(): KSpec[] {
  const out: KSpec[] = [];
  const push = (kind: Kind, provider: string, model: string, cls: string, scenario: string, full: 0 | 1 = 0) => out.push({ kind, provider, model, cls, scenario, full });

  // cost, context, flat, pricing
  for (const provider of [...PROVIDER_IDS, ...EXTRA_PROVIDERS]) {
    const extra = EXTRA_PROVIDERS.includes(provider);
    const models = extra
      ? [['claude-opus-5-5', 'foreign'], ['gpt-5.5', 'foreign'], ['glm-5.3', 'foreign'], ['name', 'prototype'], ['zzz-no-such-model', 'unknown']].map(([model, cls]) => ({ model, cls }))
      : modelsOf(provider);
    const core = new Set<string>();
    if (!extra) {
      for (const cls of ['own', 'retired', 'foreign', 'unknown']) {
        const hit = models.filter((m) => m.cls === cls).slice(0, cls === 'own' ? 2 : 1);
        hit.forEach((m) => core.add(m.model));
      }
    }
    for (const { model, cls } of models) {
      const isCore = core.has(model);
      for (const scenario of isCore ? ALL_SCENARIOS : SHORT_SCENARIOS) {
        push('cost', provider, model, cls, scenario, isCore && TEXT_SCENARIOS.includes(scenario) ? 1 : 0);
      }
      push('context', provider, model, cls, '');
    }
    push('flat', provider, '', 'provider', '');
    push('pricing', provider, '', 'provider', '');
  }
  for (const [name, active] of Object.entries(MIX_ACTIVE)) for (const provider of active) push('mixed', provider, '', 'mix', name, 1);

  // replacements: every retired id of every provider and probes
  const replacementIds = (providerId: string): Array<{ model: string; cls: string }> => {
    const ids: Array<{ model: string; cls: string }> = [];
    const seen = new Set<string>();
    const add = (model: string, cls: string) => { if (!seen.has(model)) { seen.add(model); ids.push({ model, cls }); } };
    const retired = retiredIds(providerId);
    const visible = visibleIds(providerId);
    retired.forEach((m) => add(m, 'retired'));
    if (visible[0]) add(visible[0], 'own');
    const sample = retired[0] ?? visible[0];
    if (sample) { add(upper(sample), 'canonical'); add(`${sample}-20261001`, 'dated'); add(`acme/${sample}`, 'canonical'); }
    add('glm-5.2', 'foreign'); add('gpt-5.5', 'foreign');
    add('zzz-no-such-model', 'unknown'); add('', 'degenerate');
    for (const p of [...PROTOTYPE_NAMES, 'name', 'length']) add(p, 'prototype');
    return ids;
  };
  const allProviders = [...PROVIDER_IDS, 'no-such-provider', 'constructor', '__proto__', 'toString'];
  for (const provider of allProviders) {
    for (const { model, cls } of replacementIds(provider)) {
      push('profile', provider, model, cls, '');
      push('persona', provider, model, cls, '');
      push('rewind', provider, model, cls, 'switch');
      if (PROVIDER_IDS.includes(provider)) push('rewind', provider, model, cls, 'same');
    }
  }
  // a checkpoint of a provider that does not exist: the active provider decides the lookup
  for (const model of ['glm-5.2', 'glm-5.1', 'gpt-5.5', 'zzz-no-such-model']) push('rewind', 'no-such-provider', model, 'foreign', 'unknown');
  // the startup migration reloads the whole configuration module: retired ids and a few probes only; always last
  for (const provider of PROVIDER_IDS) {
    for (const model of retiredIds(provider)) push('startup', provider, model, 'retired', '');
    const first = visibleIds(provider)[0];
    if (first) push('startup', provider, first, 'own', '');
    push('startup', provider, 'zzz-no-such-model', 'unknown', '');
  }
  for (const provider of ['constructor', 'no-such-provider']) push('startup', provider, 'name', 'prototype', '');
  push('startup', 'z.ai', 'constructor', 'prototype', '');
  push('startup', 'z.ai', 'GLM-5.2', 'canonical', '');
  return out;
}
