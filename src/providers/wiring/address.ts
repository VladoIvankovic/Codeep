/**
 * The address corpus of step 3.3e (V0): WHERE a request goes (the resolved base URL), HOW it is signed (the auth header, the other
 * headers of the entry) and WHICH key stands in for a provider that has none, as 3.14.0 decided it.
 *
 * A case is (kind, provider, model, class, scenario). Running it drives the REAL callers (`resolveBaseUrl`, `snapshotRequestTarget`,
 * `chat`, `agentChat`, `agentChatFallback`, `planTasks`, `validateApiKey`) against a config store that lives in a private map,
 * a fake network (corpusMocks.ts) and invented keys, and records WIRE-LEVEL facts (the URL, each header's name and value with the
 * key masked, the model, how the call ended), never a struct field: the shape of RequestTarget changed in this step (`authHeader`
 * became `auth` and `headers`), so the snapshot is projected through the facade (addressFacade.ts) onto the headers it implies.
 * address.json holds the cells recorded from the 3.14.0 callers (HEAD cf65fa3); address.test.ts compares the live cells.
 *
 * Kinds:
 *   base    resolveBaseUrl(provider, stored protocol) over the user's overrides (ollamaUrl, customBaseUrl, OPENAI_BASE_URL)
 *   target  snapshotRequestTarget(provider, stored protocol, address) over the key states (facade projection)
 *   req     chat / agent / fallback / planner / validate: the requests that leave, over provider x stored protocol x key state
 *           (and over the overrides for ollama, custom and openai)
 *
 * What the matrix leaves out on purpose (also in the 3.3e report): the models (one per provider; the request corpus of 3.3a
 * crosses models), the temperature and token limits (3.3a), the Responses body (3.3d), streamed answers, the Mac, real keys
 * (invented ones only), the stored-key origin (3.4), `ollamaNativeApi`, model-list requests (3.5).
 */
import { vi } from 'vitest';
import { chat, validateApiKey } from '../../api/index';
import { agentChat, agentChatFallback } from '../../utils/agentChat';
import { planTasks } from '../../utils/taskPlanner';
import { config, resolveBaseUrl } from '../../config/index';
import { legacyCatalogueForGolden } from '../../config/providers';
import { FAKE_KEY, fakeFetch, resetState, state as netState } from './corpusMocks';
import { keyState, rateState } from './identityState';
import { facade } from './addressFacade';
import { leaveCell, migrateCell } from './migratedRoute';
export { keyState, rateState };

export type Kind = 'base' | 'target' | 'req';

export interface ASpec {
  kind: Kind;
  provider: string;
  model: string;
  /** Informational class of the provider; allowances do not trust it. */
  cls: string;
  scenario: string;
}

export const keyOf = (s: ASpec): string => JSON.stringify([s.kind, s.provider, s.model, s.cls, s.scenario]);
export function specOf(key: string): ASpec {
  const [kind, provider, model, cls, scenario] = JSON.parse(key) as [Kind, string, string, string, string];
  return { kind, provider, model, cls, scenario };
}

export type Cells = Record<string, unknown>;

// ---------------------------------------------------------------- normalisation and comparison

export function norm(value: unknown): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (typeof value === 'function') return '<function>';
  if (Array.isArray(value)) return value.map(norm);
  if (value !== null && typeof value === 'object') {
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
  spec: ASpec;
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
const hasOwn = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

const ENV_NAMES = ['CODEEP_OPENAI_WIRE_API', 'OPENAI_BASE_URL', 'CODEEP_NO_KEY_SYNC', 'CI'];

export const CAT = legacyCatalogueForGolden();
export const PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);
export const PROTOTYPE_PROVIDERS: readonly string[] = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];
export const PROBE_PROVIDERS: readonly string[] = ['no-such-provider', '', ' ', 'Z.AI', ...PROTOTYPE_PROVIDERS];
export const ALL_PROVIDERS: readonly string[] = [...PROVIDER_IDS, ...PROBE_PROVIDERS];
export const clsOf = (id: string): string => (PROVIDER_IDS.includes(id) ? 'catalogue' : PROTOTYPE_PROVIDERS.includes(id) ? 'prototype' : 'unknown');

export function setupHarness(): () => void {
  const realGet = config.get.bind(config) as (key: string) => unknown;
  const getSpy = vi.spyOn(config, 'get').mockImplementation(((key: string) => (key in store ? store[key] : realGet(key))) as never);
  const setSpy = vi.spyOn(config, 'set').mockImplementation(((key: string, value: unknown) => { store[key] = value; }) as never);
  vi.stubGlobal('fetch', fakeFetch);
  const savedEnv: Record<string, string | undefined> = {};
  for (const name of ENV_NAMES) { savedEnv[name] = process.env[name]; delete process.env[name]; }
  return () => {
    leaveCell();
    getSpy.mockRestore();
    setSpy.mockRestore();
    vi.unstubAllGlobals();
    for (const name of ENV_NAMES) {
      if (savedEnv[name] === undefined) delete process.env[name];
      else process.env[name] = savedEnv[name];
    }
  };
}

function reset(values: Record<string, unknown> = {}, env: Record<string, string> = {}): void {
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, { language: 'en', maxTokens: 4096, temperature: 0.7, reasoningEffort: 'auto', apiTimeout: 30000, ...values });
  keyState.on = false;
  keyState.map = {};
  rateState.calls = 0;
  resetState();
  for (const name of ENV_NAMES) delete process.env[name];
  for (const [name, value] of Object.entries(env)) process.env[name] = value;
  migrateCell(); // step 3.6a O11: a cell with a 3.x address override runs as a migrated user runs (migratedRoute.ts)
}

function attempt<T>(fn: () => T): T | string {
  try {
    return fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 160)}`;
  }
}
async function attemptAsync<T>(fn: () => Promise<T>): Promise<T | string> {
  try {
    return await fn();
  } catch (error) {
    return `throw: ${String((error as Error)?.message ?? error).slice(0, 160)}`;
  }
}

// ---------------------------------------------------------------- the axes

/** The stored protocol values the callers get: the two 3.x names, nothing, plain garbage, a member of Object.prototype. */
export const STORED: Readonly<Record<string, unknown>> = { openai: 'openai', anthropic: 'anthropic', undefined: undefined, garbage: 'garbage', constructor: 'constructor' };

/** Key states. `none` is no key at all (the store answers ''); the others are the key the store holds for the provider. */
export const KEYS: Readonly<Record<string, string>> = {
  keyed: FAKE_KEY,
  none: '',
  latin: 'déjà',
  zwsp: `${FAKE_KEY}​`,
  nbsp: `${FAKE_KEY} `,
  ctrl: `${FAKE_KEY}\u0001`,
};
export const KEY_LABELS = Object.keys(KEYS);

/** Overrides the user can set, applied one at a time: `[config values, environment]`. */
export const OVERRIDES: Readonly<Record<string, [Record<string, unknown>, Record<string, string>]>> = {
  none: [{}, {}],
  'ollama-empty': [{ ollamaUrl: '' }, {}],
  'ollama-slash': [{ ollamaUrl: 'http://h:1/' }, {}],
  'ollama-v1': [{ ollamaUrl: 'http://h:1/v1' }, {}],
  'custom-empty': [{ customBaseUrl: '' }, {}],
  'custom-blank': [{ customBaseUrl: '   ' }, {}],
  'custom-slash': [{ customBaseUrl: 'http://h:1/v1/' }, {}],
  'oai-empty': [{}, { OPENAI_BASE_URL: '' }],
  'oai-blank': [{}, { OPENAI_BASE_URL: '   ' }],
  'oai-slashes': [{}, { OPENAI_BASE_URL: 'http://p/v1//' }],
  all: [{ ollamaUrl: 'http://h:1', customBaseUrl: 'http://c:1/v1', }, { OPENAI_BASE_URL: 'http://p/v1' }],
};
const OVERRIDE_LABELS = Object.keys(OVERRIDES);

export const modelOf = (provider: string): string => (hasOwn(CAT.providers, provider) ? CAT.providers[provider].models[0]?.id ?? 'zzz-no-such-model' : 'gpt-5.5');

const MESSAGES = [{ role: 'user' as const, content: 'hello' }];
const PROJECT = { name: 'proj', type: 'node', structure: '' };
const PATHS = ['chat', 'agent', 'fallback', 'planner', 'validate'] as const;
type Path = (typeof PATHS)[number];

/** The requests the fake network saw, reduced to what this step moves: where, with which headers (lower-case name -> masked value), for which model. */
function requestCells(): unknown[] {
  return netState.requests.map((r) => {
    const headers: Record<string, string> = {};
    for (const [name, value] of r.headers) {
      const k = name.toLowerCase();
      headers[k] = hasOwn(headers, k) ? `${headers[k]}, ${value}` : value;
    }
    const body = (r.body !== null && typeof r.body === 'object' ? r.body : {}) as Record<string, unknown>;
    return { via: r.via, url: r.url, headers, model: body.model };
  });
}

export async function runCase(spec: ASpec): Promise<Cells> {
  const { kind, provider, scenario } = spec;
  switch (kind) {
    case 'base': {
      // scenario: `<stored>|<override>`
      const [storedLabel, overrideLabel] = scenario.split('|');
      const [values, env] = OVERRIDES[overrideLabel];
      reset(values, env);
      return { ret: attempt(() => norm(resolveBaseUrl(provider, STORED[storedLabel] as 'openai'))) };
    }
    case 'target': {
      // scenario: `<stored>|<key state>`
      const [storedLabel, keyLabel] = scenario.split('|');
      reset({ provider }, {});
      keyState.on = true;
      keyState.map = keyLabel === 'none' ? {} : { [provider]: KEYS[keyLabel] };
      return { ret: attempt(() => norm(facade.snapshot(provider, STORED[storedLabel] as 'openai', 'https://x.example.test/v1'))) };
    }
    case 'req': {
      // scenario: `<path>|<stored>|<key state>|<override>`
      const [path, storedLabel, keyLabel, overrideLabel] = scenario.split('|') as [Path, string, string, string];
      const [values, env] = OVERRIDES[overrideLabel];
      const stored = STORED[storedLabel] as 'openai';
      reset({ provider, model: spec.model, protocol: stored, ...values }, env);
      keyState.on = true;
      keyState.map = keyLabel === 'none' ? {} : { [provider]: KEYS[keyLabel] };
      const runtime = { providerId: provider, model: spec.model, protocol: stored };
      let ret: unknown = '<none>';
      const ended = await attemptAsync(async () => {
        switch (path) {
          case 'chat': await chat('hello', []); break;
          case 'agent': await agentChat(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
          case 'fallback': await agentChatFallback(MESSAGES, 'SYS', undefined, undefined, undefined, undefined, runtime); break;
          case 'planner': await planTasks('task', PROJECT, runtime); break;
          case 'validate': ret = norm(await validateApiKey(KEYS[keyLabel], provider)); break;
        }
        return 'ok';
      });
      return { ended, ret, requests: requestCells(), rate: rateState.calls };
    }
  }
}

// ---------------------------------------------------------------- the matrix

export function enumerateCases(): ASpec[] {
  const out: ASpec[] = [];
  const seen = new Set<string>();
  const push = (kind: Kind, provider: string, model: string, cls: string, scenario: string) => {
    const spec = { kind, provider, model, cls, scenario };
    if (!seen.has(keyOf(spec))) { seen.add(keyOf(spec)); out.push(spec); }
  };
  for (const id of ALL_PROVIDERS) {
    const cls = clsOf(id);
    const model = modelOf(id);
    for (const stored of ['openai', 'anthropic', 'undefined', 'garbage', 'constructor']) {
      for (const override of OVERRIDE_LABELS) push('base', id, '', cls, `${stored}|${override}`);
    }
    for (const stored of ['openai', 'anthropic']) {
      for (const key of KEY_LABELS) {
        push('target', id, '', cls, `${stored}|${key}`);
        for (const path of PATHS) push('req', id, model, cls, `${path}|${stored}|${key}|none`);
      }
    }
  }
  // the overrides on the three providers they belong to (and on one that they must not touch), through every caller
  for (const id of ['ollama', 'custom', 'openai', 'z.ai']) {
    for (const override of OVERRIDE_LABELS) {
      for (const path of PATHS) push('req', id, modelOf(id), clsOf(id), `${path}|openai|keyed|${override}`);
    }
  }
  return out;
}

void facade;
