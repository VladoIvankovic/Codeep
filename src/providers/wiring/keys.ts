/**
 * The keys corpus of step 3.4 (V0): WHICH key a provider gets, from which source, and where the old stores are left, as 3.14.0 (HEAD 4a6c153)
 * decided it. Recorded BEFORE any caller moved; compared with the callers as they are now (keys.test.ts); the differences that are intended
 * are the entries of keysAllowlist.ts (SCHEMA 21 #10, SCHEMA 16.1 / P2, and what L1 and L7 of the 3.4 spec imply).
 *
 * A case is (kind, provider, state, env, override, extra). Running it drives the REAL key functions (`loadAllApiKeys`, `loadApiKey`,
 * `loadStoredApiKey`, `envApiKey`, `getApiKey`, `isConfigured*`, `getConfiguredProviders`, `snapshotRequestTarget`) and the REAL callers that
 * sign a request (`chat`, `agentChat`, `agentChatFallback`, `planTasks`, `validateApiKey`) over: a fake keychain (keysMocks.ts), a config
 * store that lives in a private map, a fake network (corpusMocks.ts) and INVENTED values. Every invented key says where it came from
 * (`kc-<id>` keychain, `map-<id>` plaintext fallback map, `arr-<id>` the legacy array, `single-zai` the legacy single field,
 * `env-<VARIABLE>` the environment), so a recorded cell shows which source won without any masking.
 *
 * Kinds:
 *   load    loadAllApiKeys() over state x env x override, then the cache of EVERY provider and what the old stores hold afterwards
 *   one     loadApiKey(id) alone (a fresh cache), then the cache and the stores
 *   stored  loadStoredApiKey(id) and envApiKey(id) (what `codeep account push` reads)
 *   list    getConfiguredProviders(), isConfigured(id), isConfiguredAsync(id) after loadAllApiKeys
 *   target  snapshotRequestTarget(id, stored, address): the key and the auth headers it implies
 *   req     chat / agent / fallback / planner / validate: the auth header that leaves
 *   switch  a key loaded under one address, the address then changed (in the same process, and after a restart): the P2 cases
 *   set     setApiKey(key, id) (what /login and the cloud pull do), then the cache, the stores, and what a restart loads
 *   clear   clearApiKey(id) (/logout), then the cache, the stores, and what a restart loads (a logged-out key must not come back)
 *
 * What the matrix leaves out on purpose (also in the 3.4 report): a keychain that is DOWN (SmartStorage decides that once per process; the
 * plaintext-fallback paths are unit-tested in keychain.test.ts / apiKeys.test.ts), the empty id (`getApiKey('')` meant "the active provider"
 * and the new signature has no such default), streamed answers, models, the Mac, real keys (invented ones only), the cloud (accountSync has
 * its own tests), the hosted tools (mcpIntegration.test.ts), and time (the target is under 20 s).
 */
import { vi } from 'vitest';
import { chat, validateApiKey } from '../../api/index';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { planTasks } from '../../utils/taskPlanner';
import { config, resolveBaseUrl } from '../../config/index';
import { legacyCatalogueForGolden } from '../../config/providers';
import { fakeFetch, resetState, state as netState } from './corpusMocks';
import { addressCell, leaveCell, migrateCell } from './migratedRoute';
import { rateState } from './identityState';
import { codeepAccounts, keyring, resetKeyring } from './keysMocks';
import { facade } from './keysFacade';
export { rateState };

export type Kind = 'load' | 'one' | 'stored' | 'list' | 'target' | 'req' | 'switch' | 'set' | 'clear';

export interface KSpec {
  kind: Kind;
  provider: string;
  state: string;
  env: string;
  over: string;
  extra: string;
}

export const keyOf = (s: KSpec): string => JSON.stringify([s.kind, s.provider, s.state, s.env, s.over, s.extra]);
export function specOf(key: string): KSpec {
  const [kind, provider, state, env, over, extra] = JSON.parse(key) as [Kind, string, string, string, string, string];
  return { kind, provider, state, env, over, extra };
}

export type Cells = Record<string, unknown>;

// ---------------------------------------------------------------- normalisation and comparison

export function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix] = '[]';
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) out[prefix] = '{}';
    for (const k of keys) flatten((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = value === undefined ? '<undefined>' : value;
  }
  return out;
}

export interface CellDifference {
  key: string;
  spec: KSpec;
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
    for (const k of Object.keys(value).sort()) Object.defineProperty(out, k, { value: sortKeys((value as Record<string, unknown>)[k]), enumerable: true, writable: true, configurable: true });
    return out;
  }
  return value;
}
export const canonicalJson = (cells: Cells): string => JSON.stringify(sortKeys(cells));

// ---------------------------------------------------------------- the axes

export const CAT = legacyCatalogueForGolden();
export const PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);
/** Names that belong to Object.prototype, an id with other capitals and an id nobody declared. */
export const ODD_IDS: readonly string[] = ['no-such-provider', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
export const ALL_IDS: readonly string[] = [...PROVIDER_IDS, ...ODD_IDS];
const REPRESENTATIVE: readonly string[] = ['z.ai', 'z.ai-api', 'minimax', 'minimax-api', 'openai', 'anthropic', 'openrouter', 'ollama', 'custom', 'deepseek', 'no-such-provider', 'constructor'];
const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

/** The variable(s) the 3.14.0 catalogue names for a provider (a string), written as a list. */
export function oldEnvNames(id: string): string[] {
  const name = hasOwn(CAT.providers, id) ? CAT.providers[id].envKey : undefined;
  return typeof name === 'string' && name ? [name] : [];
}
const ALL_ENV_NAMES: readonly string[] = [...new Set([...PROVIDER_IDS.flatMap(oldEnvNames), 'ZAI_API_KEY', 'ZHIPUAI_API_KEY'])];
const OTHER_ENV: readonly string[] = ['OPENAI_BASE_URL', 'CODEEP_OPENAI_WIRE_API', 'CODEEP_NO_KEY_SYNC', 'CI'];

export const STATES: readonly string[] = ['none', 'kc', 'kc-noindex', 'map', 'map-index', 'array', 'single', 'kc+map', 'array+kc', 'all4', 'other'];
export const ENVS: readonly string[] = ['none', 'own', 'empty', 'zhipu', 'both', 'shared', 'foreign', 'all'];

/** Address overrides, one at a time: `[config values, environment]`. */
export const OVERS: Readonly<Record<string, [Record<string, unknown>, Record<string, string>]>> = {
  none: [{}, {}],
  oai: [{}, { OPENAI_BASE_URL: 'http://proxy.example.test/v1' }],
  custom: [{ customBaseUrl: 'http://custom.example.test:8000/v1' }, {}],
  ollama: [{ ollamaUrl: 'http://ollama.example.test:11434' }, {}],
};

export const modelOf = (provider: string): string => (hasOwn(CAT.providers, provider) ? CAT.providers[provider].models[0]?.id ?? 'zzz-no-such-model' : 'gpt-5.5');
const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const PROJECT = { name: 'proj', type: 'node', structure: '' };
const PATHS = ['chat', 'agent', 'fallback', 'planner', 'validate'] as const;
type Path = (typeof PATHS)[number];

// ---------------------------------------------------------------- harness set-up

const store: Record<string, unknown> = {};
const defineOwn = (object: object, key: string, value: unknown): void => { Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true }); };

export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? structuredClone(store[key]) : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => { store[key] = structuredClone(value); }) as never);
  vi.stubGlobal('fetch', fakeFetch);
  const names = [...ALL_ENV_NAMES, ...OTHER_ENV];
  const saved: Record<string, string | undefined> = {};
  for (const name of names) { saved[name] = process.env[name]; delete process.env[name]; }
  return () => {
    leaveCell();
    getSpy.mockRestore();
    setSpy.mockRestore();
    vi.unstubAllGlobals();
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
}

interface Saved { accounts: [string, string][]; store: Record<string, unknown> }
const STORE_KEYS = ['apiKeys', 'providerApiKeys', 'apiKey', 'configuredProviderIds', 'configuredProviders', 'approvedEnvKeys', 'keysSecured'];
const save = (): Saved => ({ accounts: [...keyring.accounts.entries()], store: structuredClone(Object.fromEntries(STORE_KEYS.map((k) => [k, store[k]]))) });
function restore(saved: Saved): void {
  resetKeyring();
  for (const [k, v] of saved.accounts) keyring.accounts.set(k, v);
  for (const k of STORE_KEYS) store[k] = structuredClone(saved.store[k]);
}

/** Empty every store, drop every cached key (the only way the callers offer is `clearApiKey`, which empties the stores too: they are empty). */
async function emptyEverything(): Promise<void> {
  resetKeyring();
  store.apiKeys = {}; store.providerApiKeys = []; store.apiKey = ''; store.configuredProviderIds = []; store.configuredProviders = []; store.approvedEnvKeys = []; store.keysSecured = false;
  for (const id of ALL_IDS) await facade.forget(id);
}

function setEnv(env: Record<string, string>): void {
  for (const name of [...ALL_ENV_NAMES, ...OTHER_ENV]) delete process.env[name];
  for (const [name, value] of Object.entries(env)) process.env[name] = value;
}

function reset(values: Record<string, unknown>): void {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, { language: 'en', maxTokens: 4096, temperature: 0.7, reasoningEffort: 'auto', apiTimeout: 30000, ollamaUrl: 'http://localhost:11434', customBaseUrl: '', ...values });
  rateState.calls = 0;
  resetState();
}

/** The environment a label stands for, for provider `id`. */
export function envFor(label: string, id: string): Record<string, string> {
  const set = (names: readonly string[]): Record<string, string> => Object.fromEntries(names.map((n) => [n, `env-${n}`]));
  switch (label) {
    case 'none': return {};
    case 'own': return set(oldEnvNames(id));
    case 'empty': return Object.fromEntries(oldEnvNames(id).map((n) => [n, '']));
    case 'zhipu': return set(['ZHIPUAI_API_KEY']);
    case 'both': return set(['ZAI_API_KEY', 'ZHIPUAI_API_KEY']);
    case 'shared': return set(['MINIMAX_API_KEY', 'ZAI_CN_API_KEY']);
    case 'foreign': return set(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']);
    case 'all': return set(ALL_ENV_NAMES);
    default: throw new Error(`unknown env label ${label}`);
  }
}

/** Puts the stored state a label names into the stores (keychain, the plaintext map, the legacy fields, the index). */
function installState(label: string, id: string): void {
  const other = id === 'openrouter' ? 'deepseek' : 'openrouter';
  const parts = label === 'all4' ? ['kc', 'map', 'array', 'single'] : label === 'kc+map' ? ['kc', 'map'] : label === 'array+kc' ? ['array', 'kc'] : label === 'map+array' ? ['map', 'array'] : [label];
  const map: Record<string, string> = {};
  const index: string[] = [];
  for (const part of parts) {
    switch (part) {
      case 'kc': keyring.accounts.set(`codeep::api-key-${id}`, `kc-${id}`); index.push(id); break;
      case 'kc-noindex': keyring.accounts.set(`codeep::api-key-${id}`, `kc-${id}`); break;
      case 'map': defineOwn(map, id, `map-${id}`); break;
      case 'map-index': defineOwn(map, id, `map-${id}`); index.push(id); break;
      case 'array': store.providerApiKeys = [{ providerId: id, apiKey: `arr-${id}` }]; break;
      case 'single': store.apiKey = 'single-zai'; break;
      case 'other': keyring.accounts.set(`codeep::api-key-${other}`, `kc-${other}`); index.push(other); break;
      case 'none': break;
      default: throw new Error(`unknown state ${label}`);
    }
  }
  store.apiKeys = map;
  store.configuredProviderIds = index;
}

const sorted = (list: string[]): string[] => [...new Set(list)].sort();

/**
 * What the stores hold now, with OLD records (`api-key-<id>`, `apiKeys[<id>]`, `configuredProviderIds`) and BOUND records (`<id>@<origin>`, the
 * `configuredProviders` index, the approvals) in separate fields: an adoption that deletes the old record and one that keeps it must not look alike.
 */
function left(): Cells {
  const array = Array.isArray(store.providerApiKeys) ? (store.providerApiKeys as { providerId?: string }[]).map((e) => String(e?.providerId)) : [];
  const accounts = codeepAccounts().map((a) => a.replace(/^api-key-/, ''));
  const mapKeys = Object.keys((store.apiKeys as object) ?? {});
  const list = (key: string): string[] => (Array.isArray(store[key]) ? (store[key] as unknown[]).map((v) => (typeof v === 'string' ? v : JSON.stringify(v))) : []);
  return {
    array: sorted(array),
    single: Boolean(store.apiKey),
    map: sorted(mapKeys.filter((k) => !k.includes('@'))),
    mapBound: sorted(mapKeys.filter((k) => k.includes('@'))),
    kc: sorted(accounts.filter((a) => !a.includes('@'))),
    kcBound: sorted(accounts.filter((a) => a.includes('@'))),
    index: sorted(list('configuredProviderIds')),
    indexBound: sorted(list('configuredProviders')),
    approvals: sorted(list('approvedEnvKeys')),
    secured: Boolean(store.keysSecured),
  };
}

function cacheOf(except?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ALL_IDS) {
    if (id === except) continue;
    const key = facade.get(id);
    if (key) defineOwn(out, id, key);
  }
  return out;
}

const attempt = <T>(fn: () => T): T | string => {
  try { return fn(); } catch (error) { return `throw: ${String((error as Error)?.message ?? error).slice(0, 160)}`; }
};
async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try { return await fn(); } catch (error) { return `throw: ${String((error as Error)?.message ?? error).slice(0, 160)}`; }
}

/** The auth headers of the requests the fake network saw, and where they went. */
function requestCells(): unknown[] {
  return netState.requests.map((r) => {
    const auth: Record<string, string> = {};
    for (const [name, value] of r.headers) {
      const k = name.toLowerCase();
      if (k === 'authorization' || k === 'x-api-key') auth[k] = hasOwn(auth, k) ? `${auth[k]}, ${value}` : value;
    }
    return { via: r.via, url: r.url, auth };
  });
}

/** Brings the world to the state a spec names: empty stores, the state installed, the environment set. */
async function boot(spec: KSpec, extra: Record<string, unknown> = {}): Promise<void> {
  const [values, env] = OVERS[spec.over];
  await emptyEverything();
  reset({ provider: spec.provider, model: modelOf(spec.provider), protocol: 'openai', ...values, ...extra });
  installState(spec.state, spec.provider);
  setEnv({ ...envFor(spec.env, spec.provider), ...env });
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts)
}

const baseOf = (provider: string, stored: 'openai' | 'anthropic'): string => attempt(() => resolveBaseUrl(provider, stored)) as string | null ?? 'https://x.example.test/v1';

export async function runCase(spec: KSpec): Promise<Cells> {
  const { kind, provider, extra } = spec;
  switch (kind) {
    case 'load': {
      await boot(spec);
      const ended = await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      return { ended, cache: cacheOf(), left: left() };
    }
    case 'one': {
      await boot(spec);
      const ret = await attemptAsync(() => facade.loadOne(provider));
      return { ret, get: facade.get(provider), others: cacheOf(provider), left: left() };
    }
    case 'stored': {
      await boot(spec);
      return { stored: await attemptAsync(() => facade.stored(provider)), env: attempt(() => facade.env(provider)), left: left() };
    }
    case 'list': {
      await boot(spec);
      await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      return { configured: facade.configured(), is: facade.isConfigured(provider), isAsync: await attemptAsync(() => facade.isConfiguredAsync(provider)) };
    }
    case 'target': {
      await boot(spec);
      await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      const stored = extra as 'openai' | 'anthropic';
      return { ret: attempt(() => facade.snapshot(provider, stored, baseOf(provider, stored))) };
    }
    case 'req': {
      const [path, storedLabel] = extra.split('|') as [Path, 'openai' | 'anthropic'];
      await boot(spec, { protocol: storedLabel });
      await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      const runtime = { providerId: provider, model: modelOf(provider), protocol: storedLabel };
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => {
        switch (path) {
          case 'chat': await chat('hello', []); break;
          case 'agent': await agentChat(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
          case 'fallback': await agentChatFallback(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
          case 'planner': await planTasks('task', PROJECT, runtime); break;
          case 'validate': ret = await validateApiKey(`cand-${provider}`, provider); break;
        }
        return 'ok';
      });
      return { ended, ret: typeof ret === 'object' ? JSON.parse(JSON.stringify(ret)) : ret, requests: requestCells(), rate: rateState.calls };
    }
    case 'set': {
      await boot(spec);
      const ended = await attemptAsync(async () => { await facade.set(`new-${provider}`, provider); return 'ok'; });
      const now = { get: facade.get(provider), left: left() };
      const saved = save();
      await emptyEverything();
      restore(saved);
      const restarted = await attemptAsync(async () => { await facade.loadAll(); return cacheOf(); });
      return { ended, ...now, restarted };
    }
    case 'clear': {
      await boot(spec);
      await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      const ret = await attemptAsync(() => facade.forget(provider));
      const now = { get: facade.get(provider), others: cacheOf(provider), left: left() };
      const saved = save();
      await emptyEverything();
      restore(saved);
      const restarted = await attemptAsync(async () => { await facade.loadAll(); return cacheOf(); });
      const restartedOne = await attemptAsync(() => facade.loadOne(provider));
      return { ret, ...now, restarted, restartedOne };
    }
    case 'switch': {
      // extra: `<from>><to>`: the key is loaded under override <from>; the address then changes to <to>, in the same process and after a restart
      const [from, to] = extra.split('>');
      await boot({ ...spec, over: from });
      await attemptAsync(async () => { await facade.loadAll(); return 'ok'; });
      const at = (over: string): unknown => {
        const [values, env] = OVERS[over];
        Object.assign(store, { ollamaUrl: 'http://localhost:11434', customBaseUrl: '' }, values);
        setEnv({ ...envFor(spec.env, provider), ...env });
        // step 3.6a: the address moves because the FILE now says it (the user changed it after the migration), not because a setting changed: no record, no approval
        addressCell();
        return attempt(() => facade.snapshot(provider, 'openai', baseOf(provider, 'openai')));
      };
      const before = at(from);
      const sameProcess = at(to);
      const saved = save();
      await emptyEverything();
      restore(saved);
      const restarted = await attemptAsync(async () => { await facade.loadAll(); return at(to); });
      return { before, sameProcess, restarted, left: left() };
    }
  }
}

// ---------------------------------------------------------------- the matrix

export type Mode = 'up' | 'down';

export function enumerateCases(mode: Mode = 'up'): KSpec[] {
  const out: KSpec[] = [];
  const seen = new Set<string>();
  const push = (kind: Kind, provider: string, state: string, env: string, over: string, extra = '') => {
    const spec = { kind, provider, state, env, over, extra };
    if (!seen.has(keyOf(spec))) { seen.add(keyOf(spec)); out.push(spec); }
  };
  if (mode === 'down') { enumerateDown(push); return out; }
  const addressed = ['openai', 'custom', 'ollama', 'anthropic'];
  for (const kind of ['load', 'one'] as const) {
    for (const id of REPRESENTATIVE) for (const state of STATES) for (const env of ENVS) push(kind, id, state, env, 'none');
    for (const id of ALL_IDS) for (const state of STATES) push(kind, id, state, 'none', 'none');
    for (const id of ALL_IDS) for (const env of ENVS) push(kind, id, 'none', env, 'none');
    for (const id of addressed) for (const over of ['oai', 'custom', 'ollama']) for (const state of ['none', 'kc', 'map', 'array', 'other']) for (const env of ['none', 'own']) push(kind, id, state, env, over);
  }
  for (const id of REPRESENTATIVE) for (const state of ['none', 'kc', 'map', 'array', 'kc+map']) for (const env of ENVS) push('stored', id, state, env, 'none');
  for (const id of ALL_IDS) for (const state of STATES) push('list', id, state, 'none', 'none');
  for (const id of ALL_IDS) {
    for (const stored of ['openai', 'anthropic']) {
      for (const state of ['none', 'kc', 'map']) for (const env of ['none', 'own']) push('target', id, state, env, 'none', stored);
      for (const path of PATHS) for (const state of ['none', 'kc']) for (const env of ['none', 'own']) push('req', id, state, env, 'none', `${path}|${stored}`);
    }
  }
  for (const id of addressed) {
    for (const over of ['oai', 'custom', 'ollama']) {
      push('target', id, 'kc', 'own', over, 'openai');
      for (const path of PATHS) for (const state of ['none', 'kc']) for (const env of ['none', 'own']) push('req', id, state, env, over, `${path}|openai`);
    }
  }
  for (const id of ['openai', 'custom', 'ollama', 'anthropic', 'z.ai']) {
    for (const state of ['kc', 'map', 'array']) for (const env of ['none', 'own']) {
      for (const move of ['none>oai', 'oai>none', 'none>custom', 'custom>none', 'none>ollama', 'ollama>none', 'oai>custom', 'none>none']) push('switch', id, state, env, 'none', move);
    }
  }
  for (const id of REPRESENTATIVE) for (const state of ['none', 'kc', 'map', 'array', 'kc+map']) { push('set', id, state, 'none', 'none'); push('clear', id, state, 'none', 'none'); }
  for (const id of ['openai', 'custom']) for (const state of ['kc', 'map']) for (const over of ['oai', 'custom']) { push('set', id, state, 'none', over); push('clear', id, state, 'none', over); }
  return out;
}

type Push = (kind: Kind, provider: string, state: string, env: string, over: string, extra?: string) => void;
const DOWN_IDS: readonly string[] = ['z.ai', 'minimax', 'openai', 'anthropic', 'openrouter', 'custom', 'ollama', 'constructor', 'no-such-provider'];
const DOWN_STATES: readonly string[] = ['none', 'map', 'map-index', 'array', 'single', 'map+array', 'other'];

/** The matrix for a machine whose keychain is DOWN (Omarchy without libsecret): the plaintext map is the only store. */
function enumerateDown(push: Push): void {
  for (const kind of ['load', 'one', 'list'] as const) for (const id of DOWN_IDS) for (const state of DOWN_STATES) for (const env of ['none', 'own']) push(kind, id, state, env, 'none');
  for (const id of DOWN_IDS) {
    for (const state of ['none', 'map', 'array']) {
      push('stored', id, state, 'own', 'none');
      push('target', id, state, 'none', 'none', 'openai');
      for (const path of ['chat', 'agent']) push('req', id, state, 'none', 'none', `${path}|openai`);
      push('set', id, state, 'none', 'none');
      push('clear', id, state, 'none', 'none');
    }
  }
  for (const id of ['openai', 'custom']) for (const over of ['oai', 'custom']) for (const state of ['map', 'array']) push('switch', id, state, 'none', 'none', `none>${over}`);
}
