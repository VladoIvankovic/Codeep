/**
 * The identity corpus of step 3.3c (C0): what the CLI SHOWS and DECIDES about WHICH providers exist and what each one is.
 *
 * "Identity" is the name, the description, the pickers' order, the default model, the model list of the picker, whether a
 * provider needs a key, whether its models are fetched, the first provider as the fallback, and the link to get a key. A
 * case is (kind, provider, model, class, scenario). Running it drives the REAL callers (`/version`, `/provider`, `/status`,
 * `/login`, `/logout`, `/model`, `getCurrentProvider`, `getConfiguredProviders`, `getModelsForCurrentProvider`, `setProvider`,
 * `codeep account sync|push`, the usage report, the Omarchy record, the sub-agent and personality model readers,
 * `formatModelCost`, `formatStatsReport`, `snapshotRequestTarget`, `agentChat` and `agentChatFallback`) against a config
 * store that lives in a private map, a fake network and invented keys, and records the answers as a flat map of CELLS.
 * identity.json holds the cells recorded from the 3.14.0 code (HEAD fc9f2a2); identity.test.ts compares the live cells.
 *
 * The config spy is as strict as Conf is: `set(key, undefined)` and a function value THROW (node_modules/conf checkValueType),
 * so a caller that tried to write them (the 3.x `setProvider('constructor')` did) shows up as a throw plus the writes that
 * happened before it, not as a success. Every write is a cell.
 *
 * What the matrix leaves out on purpose (also in the 3.3c report): the TUI drawing itself; the five sites of src/renderer/main.ts
 * (status bar name, welcome name, the login list, the two key checks of the startup) because a launch costs a whole module
 * graph per case: they are pinned by main.launch.test.ts, which drives main(); the Mac; any network; the sites of the wire
 * (3.3d, pinned by wire.test.ts) and of the addresses and keys (3.3e, 3.4).
 *
 * This file imports the oracle seam `legacyCatalogueForGolden` to enumerate ids, which is why the matrix can be enumerated
 * only while the seam exists (record mode, the allowance list, the seed test).
 */
import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { formatModelCost, formatStatsReport } from '../../renderer/commands/helpers';
import { clearApiKey, config, getConfiguredProviders, getCurrentProvider, getModelsForCurrentProvider, setProvider } from '../../config/index';
import { isPersonalityModelPreferenceValid, resolvePersonalityRuntimeModel } from '../../utils/personalities';
import type { Personality } from '../../utils/personalities';
import { resolveDelegateModel } from '../../utils/agent';
import { runAccountPush, runAccountSync } from '../../utils/accountSync';
import type { AccountRequests } from '../../utils/accountSync';
import { buildUsageReport } from '../../utils/usageReport';
import { omarchyAgentRecord } from '../../renderer/omarchyAgents';
import { snapshotRequestTarget } from '../../api/requestTarget';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { legacyCatalogueForGolden } from '../../config/providers';
import { fakeFetch, resetState, state as netState } from './corpusMocks';
import { leaveCell, migrateCell } from './migratedRoute';
import { keyState, rateState } from './identityState';
export { keyState, rateState };

export type Kind =
  | 'current' | 'configured' | 'models' | 'set' | 'version' | 'status' | 'provider' | 'login' | 'logout' | 'modelmenu'
  | 'ask' | 'pick' | 'push' | 'usage' | 'omarchy' | 'ratelimit' | 'target' | 'cost' | 'delegate' | 'persona';

export interface ISpec {
  kind: Kind;
  provider: string;
  model: string;
  /** Informational class of the pair; allowances do not trust it. */
  cls: string;
  scenario: string;
}

export const keyOf = (s: ISpec): string => JSON.stringify([s.kind, s.provider, s.model, s.cls, s.scenario]);
export function specOf(key: string): ISpec {
  const [kind, provider, model, cls, scenario] = JSON.parse(key) as [Kind, string, string, string, string];
  return { kind, provider, model, cls, scenario };
}

/** A cell value after normalisation: JSON-safe, no NaN, no function. */
export type Cells = Record<string, unknown>;

// ---------------------------------------------------------------- normalisation and comparison

export function norm(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (typeof value === 'function') return '<function>';
  if (Array.isArray(value)) return value.map(norm);
  if (value !== null && typeof value === 'object') {
    // a plain record of data is kept (the cells are built from them); an Object.prototype itself or a class instance is not data
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(value)) out[k] = norm((value as Record<string, unknown>)[k]);
      return out;
    }
    return '<object>';
  }
  return value === undefined ? '<undefined>' : value;
}

export function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix] = '[]';
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) out[prefix] = '{}';
    for (const k of keys) flatten((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = value;
  }
  return out;
}

export interface CellDifference {
  key: string;
  spec: ISpec;
  field: string;
  old: unknown;
  new: unknown;
  oldCells: Cells;
  newCells: Cells;
}

export function differences(key: string, recorded: Cells, live: Cells): CellDifference[] {
  const spec = specOf(key);
  const a = flatten(recorded);
  const b = flatten(live);
  const out: CellDifference[] = [];
  for (const field of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (a[field] !== b[field]) out.push({ key, spec, field, old: a[field] ?? '<absent>', new: b[field] ?? '<absent>', oldCells: recorded, newCells: live });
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
const writes: Array<[string, unknown]> = [];
/** Every URL the fake network was asked for in the case. */
const urls: string[] = [];

const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

/** Conf's own refusals (node_modules/conf checkValueType and set): an undefined or non-JSON value is an error, not a write. */
function assertWritable(key: string, value: unknown): void {
  if (value === undefined) throw new TypeError('Use `delete()` to clear values');
  const type = typeof value;
  if (type === 'symbol' || type === 'function') {
    throw new TypeError(`Setting a value of type \`${type}\` for key \`${key}\` is not allowed as it's not supported by JSON`);
  }
}

const OFFLINE = 'offline';
type NetMode = typeof OFFLINE | 'online';
let netMode: NetMode = OFFLINE;

async function identityFetch(input: unknown, init?: { method?: string; headers?: unknown; body?: unknown }): Promise<Response> {
  const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? input);
  if (/\/(chat\/completions|messages|responses)$/.test(url)) return fakeFetch(input, init);
  urls.push(url.replace(/\/\/[^/]*@/, '//'));
  if (netMode === OFFLINE) throw new Error('offline');
  const body = url.endsWith('/api/tags') ? { models: [{ name: 'llama-live', size: 2e9 }] } : { data: [{ id: 'live-model' }] };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

/** The env variables that supply a provider key; cleared for the run so a developer's shell cannot change a case. */
const ENV_NAMES = ['ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'CODEEP_NO_KEY_SYNC', 'CI', 'OPENAI_BASE_URL', 'CODEEP_OPENAI_WIRE_API'];

export const CAT = legacyCatalogueForGolden();
export const PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);
export const DISPLAY_ORDER: readonly string[] = CAT.displayOrder;
export const PROBE_PROVIDERS: readonly string[] = [
  'no-such-provider', '', ' ', 'Z.AI', 'z.ai ', 'Z.AI-API', 'anthropic ', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf',
];
export const PROTOTYPE_PROVIDERS: readonly string[] = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
const ENV_OF_PROVIDER: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CAT.providers).filter(([, p]) => p.envKey).map(([id, p]) => [id, p.envKey as string]),
);
const envNames = [...new Set([...ENV_NAMES, ...Object.values(ENV_OF_PROVIDER)])];

/** Spies on `config` (reads fall through to the real store; WRITES go to a private map, as strict as Conf), the fake network, the environment. */
export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? store[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => {
    assertWritable(key, value);
    writes.push([key, norm(value) as unknown]);
    store[key] = value;
  }) as never);
  vi.stubGlobal('fetch', identityFetch);
  const savedEnv: Record<string, string | undefined> = {};
  for (const name of envNames) { savedEnv[name] = process.env[name]; delete process.env[name]; }
  return () => {
    leaveCell();
    getSpy.mockRestore();
    setSpy.mockRestore();
    vi.unstubAllGlobals();
    for (const name of envNames) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  };
}

function reset(values: Record<string, unknown> = {}, keys: Record<string, string> = {}, mode: NetMode = OFFLINE): void {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, values);
  writes.length = 0;
  urls.length = 0;
  keyState.on = true;
  keyState.map = keys;
  rateState.calls = 0;
  netMode = mode;
  resetState();
  for (const name of envNames) delete process.env[name];
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts); what the migration wrote is not a write of the case
  writes.length = 0;
}

// ---------------------------------------------------------------- running a case

/** Runs `fn`; a thrown error becomes the cell `throw: <message>` (3.x throws for some ids; that is data, not a crash of the corpus). */
function attempt<T>(fn: () => T): T | string {
  try {
    return fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 120)}`;
  }
}
async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try {
    return await fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 120)}`;
  }
}

/** What the commands call on the app: every call is recorded, the callbacks are not invoked. */
function recordingContext() {
  const calls: unknown[][] = [];
  const rec = (name: string) => (...args: unknown[]) => { calls.push([name, ...args.filter((a) => typeof a !== 'function').map(norm)]); };
  const app = {
    notify: rec('notify'), notifyWarn: rec('notifyWarn'), showSelect: rec('showSelect'), showLogin: rec('showLogin'),
    showLogoutPicker: rec('showLogoutPicker'),
    addMessage: (m: { role?: string; content: string }) => { calls.push(['addMessage', m.content]); },
    getMessages: () => [], setMessages: () => {},
  };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj', type: 'node' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  return { ctx, calls };
}

/**
 * The config writes of the case. Only the keys that carry identity: setProvider and the key loading it starts (fire and forget,
 * its own writes `providerApiKeys` and `keysSecured` land whenever the keychain mock answers) must not make a cell depend on timing.
 */
const IDENTITY_KEYS = new Set(['provider', 'model', 'protocol', 'configuredProviderIds', 'syncKeysToCloud']);
const writesCell = (): unknown => writes.filter(([k]) => IDENTITY_KEYS.has(k)).map(([k, v]) => [k, v]);

async function runCommand(spec: ISpec, command: string, args: string[], values: Record<string, unknown>, keys: Record<string, string> = {}, mode: NetMode = OFFLINE): Promise<Cells> {
  reset({ provider: spec.provider, model: 'stored-model', protocol: 'openai', customBaseUrl: 'http://custom.example.test/v1', ollamaUrl: 'http://ollama.example.test:11434', ...values }, keys, mode);
  const { ctx, calls } = recordingContext();
  const ended = await attemptAsync(async () => { await handleCommand(command, args, ctx); return 'ok'; });
  return { ended, calls, writes: writesCell(), urls: [...urls] };
}

const server = (keys: Record<string, unknown>): AccountRequests => ({
  pullKeys: async () => keys as Record<string, string>,
  pullPersonalities: async () => ({ ok: true, count: 0, removed: 0 }),
  pullCommands: async () => ({ ok: true, count: 0, removed: 0 }),
  pullUserProfileResult: async () => ({ ok: true, count: 0, removed: 0 }),
  getLastPersonalityPullBackupCount: () => 0,
  pushKeys: async () => true,
  pushPersonalities: async () => ({ ok: true, count: 0, removed: 0 }),
  pushCommands: async () => ({ ok: true, count: 0, removed: 0 }),
  pushUserProfileResult: async () => ({ ok: true, count: 0, removed: 0 }),
});

/** Provider-id sets used by the account scenarios (names, so a case key stays readable). */
export const KEY_SETS: Readonly<Record<string, readonly string[]>> = {
  none: [],
  'anthropic+openai': ['anthropic', 'openai'],
  'regional-only': ['z.ai-cn-api', 'kimi-cn', 'minimax-cn', 'qwen-cn'],
  'declared-vs-display': ['z.ai-api', 'kimi', 'openrouter'],
  'keyless-and-key': ['ollama', 'custom', 'deepseek'],
  'unknown-only': ['retired-provider', 'no-such-provider'],
  'prototype-and-real': ['constructor', 'toString', 'grok'],
  all: PROVIDER_IDS,
};

async function runAccount(spec: ISpec): Promise<Cells> {
  const ids = [...PROVIDER_IDS, 'retired-provider', 'no-such-provider'];
  for (const id of ids) await clearApiKey(id);
  const lines: string[] = [];
  const asked: string[] = [];
  const io = {
    log: (line: string) => { lines.push(line); },
    write: (text: string) => { lines.push(text); },
    ask: async (question: string) => { asked.push(question); return null; },
  };
  try {
    switch (spec.kind) {
      case 'ask': {
        // key sync is off, a terminal, no flag: whether the sync asks depends on whether the machine has a key (accountSync machineHasApiKey)
        reset({ provider: 'z.ai', model: 'm', protocol: 'openai', syncToken: 'sync-token', syncKeysToCloud: false }, spec.model === '' ? {} : { [spec.model]: 'sk-0123456789abcdef' });
        const code = await attemptAsync(() => runAccountSync({ ...io, stdinIsTTY: true, stdoutIsTTY: true, requests: server({}) }));
        return { code, lines, asked, writes: writesCell() };
      }
      case 'pick': {
        // --keys: the keys are pulled and stored, then a provider is chosen (accountSync chooseProvider)
        const pulled = Object.fromEntries(KEY_SETS[spec.scenario].map((id) => [id, 'sk-0123456789abcdef']));
        reset({ provider: spec.provider, model: 'm', protocol: 'openai', syncToken: 'sync-token', syncKeysToCloud: false });
        const code = await attemptAsync(() => runAccountSync({ ...io, keys: true, stdinIsTTY: true, stdoutIsTTY: true, requests: server(pulled) }));
        return { code, lines, asked, writes: writesCell() };
      }
      case 'push': {
        // keys read from an environment variable are named and not uploaded, in the order the catalogue declares the providers
        reset({ provider: 'z.ai', model: 'm', protocol: 'openai', syncToken: 'sync-token', syncKeysToCloud: true });
        for (const id of KEY_SETS[spec.scenario]) if (ENV_OF_PROVIDER[id]) process.env[ENV_OF_PROVIDER[id]] = 'sk-env-0123456789';
        const sent: string[][] = [];
        const requests = { ...server({}), pushKeys: async (keys: Record<string, string>) => { sent.push(Object.keys(keys)); return true; } };
        const code = await attemptAsync(() => runAccountPush({ ...io, requests }));
        return { code, lines, sent, writes: writesCell() };
      }
      default:
        throw new Error(`not an account kind: ${spec.kind}`);
    }
  } finally {
    for (const id of ids) await clearApiKey(id);
  }
}

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];

async function runRateLimit(spec: ISpec): Promise<Cells> {
  reset({ provider: spec.provider, model: 'any-model', language: 'en', customBaseUrl: 'https://custom.example.test/v1', maxTokens: 4096 }, {});
  keyState.on = false; // the 3.3a corpus' key: an invented one for everybody except Ollama, which has none
  // the protocol the provider starts on (agentChat refuses a protocol the provider does not offer); an unknown provider has none
  const protocol: 'openai' | 'anthropic' = hasOwn(CAT.providers, spec.provider) ? CAT.providers[spec.provider].defaultProtocol : 'openai';
  const runtime = { providerId: spec.provider, model: 'any-model', protocol };
  const call = spec.scenario === 'fallback'
    ? () => agentChatFallback(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime)
    : () => agentChat(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime);
  const ended = await attemptAsync(async () => { await call(); return 'ok'; });
  return { ended, rateChecks: rateState.calls, requests: netState.requests.length };
}

const personality = (providerId: string, model: string): Personality =>
  ({ name: 'bot', displayName: 'Bot', structured: true, modelPreference: `${providerId}/${model}` } as unknown as Personality);

export const VISIBLE = (providerId: string): string[] => (hasOwn(CAT.providers, providerId) ? CAT.providers[providerId].models.map((m) => m.id) : []);

export async function runCase(spec: ISpec): Promise<Cells> {
  const { kind, provider } = spec;
  switch (kind) {
    case 'current': {
      reset({ provider });
      const ret = attempt(() => norm(getCurrentProvider()));
      return { ret, writes: writesCell() };
    }
    case 'configured': {
      reset({ configuredProviderIds: [...(KEY_SETS[spec.scenario] ?? [])] });
      return { ret: attempt(() => norm(getConfiguredProviders())) };
    }
    case 'models': {
      reset({ provider });
      const ret = attempt(() => Object.entries(getModelsForCurrentProvider()).map(([id, text]) => [id, text]));
      return { ret };
    }
    case 'set': {
      reset({ provider: 'anthropic', model: 'before', protocol: 'anthropic' });
      const ret = attempt(() => setProvider(provider));
      // the key load setProvider starts is fire-and-forget; let it settle before the next case resets anything
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { ret, writes: writesCell(), provider: norm(store.provider), model: norm(store.model), protocol: norm(store.protocol) };
    }
    case 'version':
      return runCommand(spec, 'version', [], {});
    case 'status':
      return runCommand(spec, 'status', [], {});
    case 'provider':
      return runCommand(spec, 'provider', [], {});
    case 'login':
      return runCommand(spec, 'login', [], {});
    case 'logout':
      return runCommand(spec, 'logout', [], {}, Object.fromEntries((KEY_SETS[spec.scenario] ?? []).map((id) => [id, 'sk-0123456789abcdef'])));
    case 'modelmenu':
      return runCommand(spec, 'model', [], {}, { openrouter: 'sk-or-0123456789', modelscope: 'sk-ms-0123456789', custom: 'sk-c-0123456789' }, spec.scenario === 'online' ? 'online' : OFFLINE);
    case 'ask':
    case 'pick':
    case 'push':
      return runAccount(spec);
    case 'usage': {
      const summary = { totalPrompts: 0, totalSessions: 0, activeDates: [], activeDays: 0, modelUsage: {}, lastProvider: provider };
      const report = attempt(() => buildUsageReport({ summary, days: new Map() } as never, { now: Date.UTC(2026, 10, 6, 12) }));
      return typeof report === 'string' ? { ret: report } : { lastProvider: report.lastProvider, name: norm(report.lastProviderName) };
    }
    case 'omarchy': {
      const summary = { totalPrompts: 0, totalSessions: 0, activeDates: [], activeDays: 0, modelUsage: {}, lastProvider: provider === '' ? null : provider };
      const record = attempt(() => omarchyAgentRecord(summary as never, new Date(Date.UTC(2026, 10, 6, 12))));
      return typeof record === 'string' ? { ret: record } : { tierLabel: norm(record.tierLabel) };
    }
    case 'ratelimit':
      return runRateLimit(spec);
    case 'target': {
      reset({ provider }, {});
      keyState.on = true; // no key anywhere: the sentinel a keyless provider gets shows
      const target = attempt(() => snapshotRequestTarget(provider, 'openai', 'https://x.example.test/v1'));
      return typeof target === 'string' ? { ret: target } : { apiKey: norm(target.apiKey), authHeader: norm(target.auth === 'x-api-key' ? 'x-api-key' : 'Bearer') };
    }
    case 'cost': {
      const row = { provider: 'anthropic', model: 'm', promptTokens: 1000, completionTokens: 100, estimatedCost: 0.01 };
      const totals = { requestCount: 1, totalTokens: 1100, totalPromptTokens: 1000, totalCompletionTokens: 100, estimatedCost: 0.01 };
      const cache = { cacheReadTokens: 0, cacheCreationTokens: 0, estimatedSavingsUsd: 0 };
      const detail = attempt(() => formatStatsReport({ totals, breakdown: [row] as never, cache: cache as never, pricing: [], currentProvider: provider, fmt: (n) => String(n) }));
      const totalLine = typeof detail === 'string' ? (detail.split('\n').find((l) => l.startsWith('**Total')) ?? '<no total line>') : detail;
      return { zero: attempt(() => formatModelCost(provider, 0)), positive: attempt(() => formatModelCost(provider, 0.5)), totalLine };
    }
    case 'delegate': {
      reset({}, {});
      keyState.on = true;
      const current = spec.scenario === 'cross'
        ? { providerId: 'openai', model: 'm', protocol: 'openai' as const }
        : { providerId: provider, model: 'm', protocol: spec.scenario === 'same-anthropic' ? 'anthropic' as const : 'openai' as const };
      const ret = await attemptAsync(async () => norm(await resolveDelegateModel(`${provider}/${spec.model}`, current)));
      return { ret };
    }
    case 'persona': {
      const bot = personality(provider, spec.model);
      const current = spec.scenario === 'cross'
        ? { providerId: 'openai', model: 'x', protocol: 'openai' as const }
        : { providerId: provider, model: 'x', protocol: spec.scenario === 'same-anthropic' ? 'anthropic' as const : 'openai' as const };
      return {
        valid: attempt(() => isPersonalityModelPreferenceValid(bot)),
        runtime: attempt(() => norm(resolvePersonalityRuntimeModel(bot, current))),
      };
    }
  }
}

// ---------------------------------------------------------------- the matrix (record mode, allowance list)

export function enumerateCases(): ISpec[] {
  const out: ISpec[] = [];
  const seen = new Set<string>();
  const push = (kind: Kind, provider: string, model: string, cls: string, scenario: string) => {
    const spec = { kind, provider, model, cls, scenario };
    // a provider with no visible model asks for the unknown model twice: one case
    if (!seen.has(keyOf(spec))) { seen.add(keyOf(spec)); out.push(spec); }
  };
  const all = [...PROVIDER_IDS, ...PROBE_PROVIDERS];
  const clsOf = (id: string): string => (PROVIDER_IDS.includes(id) ? 'catalogue' : PROTOTYPE_PROVIDERS.includes(id) ? 'prototype' : 'unknown');

  for (const id of all) {
    const cls = clsOf(id);
    push('current', id, '', cls, '');
    push('models', id, '', cls, '');
    push('set', id, '', cls, '');
    push('version', id, '', cls, '');
    push('status', id, '', cls, '');
    push('provider', id, '', cls, '');
    push('modelmenu', id, '', cls, 'offline');
    push('usage', id, '', cls, '');
    push('omarchy', id, '', cls, '');
    push('target', id, '', cls, '');
    push('cost', id, '', cls, '');
    push('ratelimit', id, '', cls, 'agent');
    push('ratelimit', id, '', cls, 'fallback');
    // sub-agent and personality model readers: a model the provider lists, a model it does not, and the same provider asked for another protocol
    const own = VISIBLE(id)[0] ?? 'zzz-no-such-model';
    for (const scenario of ['cross', 'same-openai', 'same-anthropic']) {
      push('delegate', id, own, cls, scenario);
      push('persona', id, own, cls, scenario);
    }
    push('persona', id, 'zzz-no-such-model', cls, 'cross');
    push('delegate', id, 'zzz-no-such-model', cls, 'cross');
  }
  // the model menu with a network that answers, once per kind of provider
  for (const id of ['openrouter', 'modelscope', 'custom', 'ollama', 'anthropic', 'z.ai', 'no-such-provider']) push('modelmenu', id, '', clsOf(id), 'online');
  push('login', 'z.ai', '', 'catalogue', '');
  push('login', 'ollama', '', 'catalogue', '');
  for (const scenario of Object.keys(KEY_SETS)) {
    for (const active of ['anthropic', 'ollama', 'constructor', 'no-such-provider']) push('logout', active, '', clsOf(active), scenario);
    push('configured', '', '', 'set', scenario);
  }
  // codeep account: who asks for a key (holder of the only key), who is chosen after a pull, which environment keys are named
  push('ask', 'z.ai', '', 'none', '');
  for (const id of [...PROVIDER_IDS, 'retired-provider', 'constructor']) push('ask', 'z.ai', id, 'holder', '');
  for (const scenario of Object.keys(KEY_SETS)) {
    for (const current of ['z.ai', 'ollama', 'custom', 'anthropic', 'constructor', 'no-such-provider']) push('pick', current, '', clsOf(current), scenario);
    push('push', 'z.ai', '', 'env', scenario);
  }
  return out;
}

/** Hash of the case list, for the "the recorded corpus is the one the matrix describes" check. */
export const matrixDigest = (): string => createHash('sha1').update(enumerateCases().map(keyOf).join('\n')).digest('hex').slice(0, 12);
